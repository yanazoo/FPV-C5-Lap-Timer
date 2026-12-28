#include "pilot_link.h"
#include "auto_assign.h"
#include "data_model.h"
#include "elrs.h"
#include "msp_v2.h"
#include "nvs_store.h"
#include "race.h"
#include "ws_handler.h"

uint8_t assignMode = ASSIGN_MANUAL;
bool    vtxAuto = true;

static_assert(autoassign::kSlots == MAX_ACTIVE, "slot count");

namespace {

// Radios heard, by UID. Written by the ELRS task, read by raceLoop / web.
constexpr int      kRadios      = 48;      // the roster (40), the race director and some strangers
constexpr uint32_t kCandidateMs = 60000;   // an unregistered radio is listed this long after last heard
constexpr uint32_t kVtxAskMs    = 20000;   // ask a linked radio for its VTX this often
// ... and at most this many times. More than a few: a radio whose goggles are
// off has its ESP-NOW queue full of unanswered telemetry, and its backpack
// drops the answer about every other time.
constexpr uint8_t  kVtxAsks     = 10;
struct Radio {
    bool             used;
    uint8_t          uid[6];
    uint32_t         heardAt;   // any report
    autoassign::Link link;
    uint16_t         vtx;       // MHz from its VTX Administrator, 0 = not heard
    bool             vtxNew;    // vtx just arrived, not yet taken for a pilot (vtxAuto)
    uint32_t         vtxAskAt;
    uint8_t          vtxAsks;
};
Radio        radios[kRadios];
portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
uint32_t     lastReportAt = 0;   // any link report (0: none since boot)

// Per roster entry, from the last pilotLinkLoop (for the status).
struct PilotState {
    bool     heard;    // a radio with this pilot's UID reported
    bool     linked;
    uint8_t  lq;
    uint8_t  wait;     // autoassign::Wait
    uint16_t vtx;      // the radio's VTX setting (0: not heard)
};
PilotState pstate[MAX_REGISTERED];
uint32_t   lastLoop = 0;
// When ESP-NOW reception (elrsLinkWatch) last began, 0 = off. Assignment
// waits kSettleMs after it comes back, until the radios have reported again
// (else pilots not heard during the outage would leave their channels).
uint32_t   watchSince = 0;
// Auto in races: whose slot each is in this race (autoassign::planRace):
// roster index, -1 nobody's yet, autoassign::kBlocked laps of someone
// unknown. A slot stays its pilot's after they leave it (their laps are
// there), and their name stays on it. Cleared when the race is. Under gLock.
int        raceOwner[MAX_ACTIVE] = {-1, -1, -1, -1, -1, -1, -1, -1};
constexpr uint32_t kSettleMs = autoassign::kSeenMs + 1000;

int findRadio(const uint8_t uid[6]) {
    for (int i = 0; i < kRadios; i++)
        if (radios[i].used && memcmp(radios[i].uid, uid, 6) == 0) return i;
    return -1;
}

// Under mux: the entry for this UID, made if new (a free one, else the one
// heard longest ago).
Radio& radioFor(const uint8_t uid[6], uint32_t now) {
    int i = findRadio(uid);
    if (i < 0) {
        for (int k = 0; k < kRadios; k++) {
            if (!radios[k].used) { i = k; break; }
            if (i < 0 || (int32_t)(radios[k].heardAt - radios[i].heardAt) < 0) i = k;
        }
        radios[i] = Radio{};
        radios[i].used = true;
        memcpy(radios[i].uid, uid, 6);
    }
    radios[i].heardAt = now;
    return radios[i];
}

// Roster UIDs and the race director's (caller holds gLock).
int rosterUids(uint8_t uids[][6], uint8_t rd[6], bool& rdOn) {
    rdOn = elrsCfg.rdBind[0];
    if (rdOn) msp::bindPhraseUid(elrsCfg.rdBind, rd);
    for (int i = 0; i < rosterCount; i++)
        rosterUidOf(i, uids[i]);
    return rosterCount;
}

// A UID's first 3 bytes as 6 hex digits: enough to tell radios apart and
// to check a typed bind phrase. Browsers (viewers too) get only this: the
// whole UID is what an ELRS receiver binds to.
void uidTag(const uint8_t uid[6], char out[7]) {
    for (int k = 0; k < 3; k++) snprintf(out + 2 * k, 3, "%02x", uid[k]);
}

}  // namespace

void pilotLinkReport(const uint8_t uid[6], uint8_t lq) {
    uint32_t now = millis();
    if (!now) now = 1;
    portENTER_CRITICAL(&mux);
    autoassign::report(radioFor(uid, now).link, now, lq);
    lastReportAt = now;
    portEXIT_CRITICAL(&mux);
}

void pilotVtxReport(const uint8_t uid[6], uint16_t mhz) {
    if (!mhz) return;
    uint32_t now = millis();
    if (!now) now = 1;
    portENTER_CRITICAL(&mux);
    Radio& r = radioFor(uid, now);
    r.vtx = mhz;
    r.vtxNew = true;
    portEXIT_CRITICAL(&mux);
}

bool pilotVtxWanted(uint8_t uid[6], uint32_t now) {
    bool found = false;
    portENTER_CRITICAL(&mux);
    for (Radio& r : radios) {
        if (!r.used || r.vtx || r.vtxAsks >= kVtxAsks || !autoassign::linked(r.link, now)) continue;
        if (r.vtxAsks && now - r.vtxAskAt < kVtxAskMs) continue;
        r.vtxAsks++;
        r.vtxAskAt = now;
        memcpy(uid, r.uid, 6);
        found = true;
        break;
    }
    portEXIT_CRITICAL(&mux);
    return found;
}

static bool raceBusy() {
    if (raceActive()) return true;
    Guard g;
    return raceCore.running() || raceCore.paused() || raceCore.lapCount() > 0;
}

// vtxAuto: VTX settings just received from a registered pilot's radio become
// the pilot's VTX frequency. Not during a race or with laps not cleared (the
// channel measured would change under the race): kept until after Clear.
// Not for a UID two pilots share, nor outside the C5's 5180-5917 MHz.
// A frequency another pilot on a channel still uses is kept too, and taken
// once that pilot has moved off it (both slots would count each other's
// passes meanwhile). Changes that arrive together are checked together, so
// two pilots swapping channels both move.
static void applyRadioVtx() {
    if (!vtxAuto || !elrsLinkWatch() || raceBusy()) return;
    struct New { uint8_t uid[6]; uint16_t mhz; int8_t who; bool done; } got[kRadios];
    int nGot = 0;
    portENTER_CRITICAL(&mux);
    for (Radio& r : radios)
        if (r.used && r.vtxNew) {
            memcpy(got[nGot].uid, r.uid, 6);
            got[nGot].mhz = r.vtx;
            got[nGot].who = -1;
            got[nGot++].done = true;
        }
    portEXIT_CRITICAL(&mux);
    if (!nGot) return;
    int8_t changed[kRadios];   // roster indices (MAX_REGISTERED is 40)
    int    nChanged = 0;
    {
        Guard g;
        uint8_t uids[MAX_REGISTERED][6], rd[6];
        bool rdOn;
        int n = rosterUids(uids, rd, rdOn);
        // Where each pilot is going: the frequency just received, else theirs.
        uint16_t want[MAX_REGISTERED];
        for (int i = 0; i < MAX_REGISTERED; i++) want[i] = rosterValid(i) ? roster[i].freqMhz : 0;
        for (int k = 0; k < nGot; k++) {
            uint16_t mhz = got[k].mhz;
            if (mhz < 5180 || mhz > 5917) continue;
            int who = -1, count = 0;
            for (int i = 0; i < n; i++)
                if (memcmp(uids[i], got[k].uid, 6) == 0) who = i, count++;
            if (count != 1 || roster[who].freqMhz == mhz) continue;
            got[k].who = (int8_t)who;
            want[who] = mhz;
        }
        for (int k = 0; k < nGot; k++) {
            int who = got[k].who;
            if (who < 0) continue;
            uint16_t mhz = got[k].mhz;
            bool clash = false;
            for (int s = 0; s < MAX_ACTIVE; s++) {
                int a = activePilots[s];
                if (rosterValid(a) && a != who && want[a] == mhz) clash = true;
            }
            if (clash) {
                got[k].done = false;   // kept: tried again every loop
                continue;
            }
            Serial.printf("[Link] pilot %d VTX %u -> %u MHz (from the radio)\n", who, roster[who].freqMhz, mhz);
            roster[who].freqMhz = mhz;
            saveRosterPilot(who);
            changed[nChanged++] = (int8_t)who;
        }
    }
    // Taken (or not to be taken): no longer new, unless a newer setting
    // arrived meanwhile.
    portENTER_CRITICAL(&mux);
    for (int k = 0; k < nGot; k++) {
        if (!got[k].done) continue;
        int i = findRadio(got[k].uid);
        if (i >= 0 && radios[i].vtx == got[k].mhz) radios[i].vtxNew = false;
    }
    portEXIT_CRITICAL(&mux);
    if (!nChanged) return;
    applyGateConfig();
    wsActiveUpdate();
    for (int k = 0; k < nChanged; k++) {
        JsonDocument d;
        d["type"] = "vtx_auto";
        d["id"] = changed[k];
        {
            Guard g;
            d["freq"] = roster[changed[k]].freqMhz;
        }
        String msg;
        serializeJson(d, msg);
        wsText(msg);
    }
}

void pilotLinkLoop(uint32_t now) {
    if (now - lastLoop < 500) return;
    lastLoop = now;
    bool watching = elrsLinkWatch();
    if (!watching) watchSince = 0;
    else if (!watchSince) watchSince = now ? now : 1;
    bool settled = watching && now - watchSince >= kSettleMs;
    applyRadioVtx();

    autoassign::Pilot pilots[MAX_REGISTERED];
    autoassign::Link  links[MAX_REGISTERED];
    uint16_t          vtx[MAX_REGISTERED] = {};
    uint8_t           uids[MAX_REGISTERED][6];
    bool              heard[MAX_REGISTERED] = {};
    int               active[MAX_ACTIVE], before[MAX_ACTIVE];
    int               n;
    uint8_t           mode;
    uint8_t           rd[6];
    bool              rdOn;
    {
        Guard g;
        n = rosterUids(uids, rd, rdOn);
        mode = assignMode;
        memcpy(active, activePilots, sizeof active);
        memcpy(before, activePilots, sizeof before);
        for (int i = 0; i < n; i++) {
            pilots[i].valid = true;
            pilots[i].freq = roster[i].freqMhz;
            // The race director flying with the same radio is fine: only a UID
            // two pilots share leaves the radio's pilot unknown.
            pilots[i].distinct = true;
        }
    }
    for (int i = 0; i < n; i++)
        for (int j = 0; j < n; j++)
            if (i != j && memcmp(uids[i], uids[j], 6) == 0) pilots[i].distinct = false;
    portENTER_CRITICAL(&mux);
    for (int i = 0; i < n; i++) {
        int r = findRadio(uids[i]);
        if (r >= 0) links[i] = radios[r].link, vtx[i] = radios[r].vtx, heard[i] = true;
    }
    // The links are judged at a time no report copied here is later than.
    // `now` was taken before the work above; a report the ELRS task (the
    // other core) stored meanwhile was "in the future", its age a huge
    // number: the pilot counted as unlinked, was taken off the channel and
    // put back half a second later (in a race, its passes meanwhile lost).
    uint32_t linkNow = millis();
    portEXIT_CRITICAL(&mux);

    uint8_t wait[MAX_REGISTERED] = {};
    autoassign::Result res;
    autoassign::RaceResult rr;
    bool busy = raceBusy();
    int owner[MAX_ACTIVE];
    {
        Guard g;
        for (int s = 0; s < MAX_ACTIVE; s++) {
            owner[s] = busy ? raceOwner[s] : -1;
            if (!busy) continue;
            // Laps on a slot nobody owns (a pilot put there by hand, then
            // taken off): not for anyone else in this race.
            if (owner[s] == -1 && activePilots[s] < 0 && raceCore.slot(s).lapCount > 0) owner[s] = autoassign::kBlocked;
            if (owner[s] == -1 && rosterValid(activePilots[s])) owner[s] = activePilots[s];
        }
        memcpy(raceOwner, owner, sizeof owner);
    }
    bool changed = false;
    // No ESP-NOW (ELRS off, no bridge, or one too old to watch): manual.
    // Otherwise every pilot would leave their channel, their links unheard.
    if (settled && mode != ASSIGN_MANUAL) {
        if (!busy) {
            changed = autoassign::plan(linkNow, pilots, links, n, active, wait, res);
        } else if (mode == ASSIGN_AUTO_RACE) {
            // No "some radio reports" condition here: a radio whose aircraft
            // is off stops reporting, and with nobody else on the air that
            // kept the pilot on the channel. The bridge itself is known to
            // be there from its watch answers (settled).
            changed = autoassign::planRace(linkNow, pilots, links, n, active, owner, wait, rr);
        }
    }
    for (int i = 0; i < n; i++) {
        pstate[i].heard = heard[i];
        pstate[i].linked = autoassign::linked(links[i], linkNow);
        pstate[i].lq = links[i].lq;
        pstate[i].wait = wait[i];
        pstate[i].vtx = vtx[i];
    }
    if (!changed) return;
    {
        Guard g;
        // The same test as raceBusy(): the start under way (the start delay,
        // レディ, 3-2-1) counts as the race. It didn't here, so every change
        // planned then was dropped until the clock started.
        bool nowBusy = raceActive() || raceCore.running() || raceCore.paused() || raceCore.lapCount() > 0;
        // A browser changed the channels or the roster meanwhile: theirs
        // stands, plan again. Or a race began / was cleared since.
        if (rosterCount != n || memcmp(activePilots, before, sizeof before) != 0) return;
        if (nowBusy != busy) return;
        memcpy(activePilots, active, sizeof active);
        if (busy) memcpy(raceOwner, owner, sizeof owner);
        saveActive();
    }
    applyGateConfig();
    wsActiveUpdate();
    JsonDocument d;
    d["type"] = "auto_assign";
    d["race"] = busy;
    JsonArray j = d["joined"].to<JsonArray>();
    for (int k = 0; k < res.nJoined; k++) j.add(res.joined[k]);
    for (int k = 0; k < rr.nJoined; k++) j.add(rr.joined[k]);
    JsonArray l = d["left"].to<JsonArray>();
    for (int k = 0; k < res.nLeft; k++) l.add(res.left[k]);
    for (int k = 0; k < rr.nLeft; k++) l.add(rr.left[k]);
    String msg;
    serializeJson(d, msg);
    wsText(msg);
    for (int k = 0; k < res.nJoined; k++) Serial.printf("[Link] pilot %d linked: on a channel\n", res.joined[k]);
    for (int k = 0; k < rr.nJoined; k++) Serial.printf("[Link] pilot %d linked: on a channel (race)\n", rr.joined[k]);
    for (int k = 0; k < res.nLeft; k++) Serial.printf("[Link] pilot %d unlinked: off its channel\n", res.left[k]);
    for (int k = 0; k < rr.nLeft; k++) Serial.printf("[Link] pilot %d unlinked: off its channel (race)\n", rr.left[k]);
}

int pilotRaceOwner(int slot) {   // caller holds gLock
    return slot >= 0 && slot < MAX_ACTIVE ? raceOwner[slot] : -1;
}

void pilotLinkToJson(JsonObject el, JsonArray links, JsonArray cand) {
    uint32_t now;
    uint8_t uids[MAX_REGISTERED][6], rd[6];
    bool rdOn;
    int n;
    {
        Guard g;
        n = rosterUids(uids, rd, rdOn);
        for (int i = 0; i < n; i++) {
            const PilotState& p = pstate[i];
            if (!p.heard) continue;
            JsonObject o = links.add<JsonObject>();
            o["id"] = i;
            o["lq"] = p.linked ? p.lq : 0;
            o["on"] = p.linked;
            if (p.wait) o["wait"] = p.wait;
            if (p.vtx) o["vtx"] = p.vtx;
        }
    }
    // Radios heard lately that are nobody's on the roster (nor the race
    // director's): candidates for a new pilot. Linked ones first.
    struct Heard { uint8_t uid[6]; uint16_t vtx; uint8_t lq; bool on; uint16_t age; } copy[kRadios];
    int      nCopy = 0;
    uint32_t at;
    portENTER_CRITICAL(&mux);
    at = lastReportAt;
    now = millis();   // with the copy: no report in it is later (see pilotLinkLoop)
    for (const Radio& r : radios) {
        if (!r.used || now - r.heardAt > kCandidateMs) continue;
        Heard& h = copy[nCopy++];
        memcpy(h.uid, r.uid, 6);
        h.vtx = r.vtx;
        h.lq = r.link.lq;
        h.on = autoassign::linked(r.link, now);
        h.age = (uint16_t)((now - r.heardAt) / 1000);
    }
    portEXIT_CRITICAL(&mux);
    // Seconds since the bridge last reported a radio (-1: never).
    el["linkAge"] = at ? (int)((now - at) / 1000) : -1;
    int listed = 0;
    for (int pass = 0; pass < 2 && listed < 8; pass++) {
        for (int k = 0; k < nCopy; k++) {
            const Heard& r = copy[k];
            if (r.on != (pass == 0)) continue;
            bool known = rdOn && memcmp(r.uid, rd, 6) == 0;
            for (int i = 0; i < n && !known; i++) known = memcmp(r.uid, uids[i], 6) == 0;
            if (known) continue;
            char tag[7];
            uidTag(r.uid, tag);
            JsonObject o = cand.add<JsonObject>();
            o["tag"] = tag;
            o["on"] = r.on;
            o["lq"] = r.on ? r.lq : 0;
            if (r.vtx) o["vtx"] = r.vtx;
            o["age"] = r.age;
            if (++listed >= 8) break;
        }
    }
}

bool pilotRadioByTag(const char* tag, uint8_t uid[6]) {
    bool found = false;
    portENTER_CRITICAL(&mux);
    for (const Radio& r : radios) {
        if (!r.used) continue;
        char t[7];
        uidTag(r.uid, t);
        if (strcmp(t, tag) == 0) { memcpy(uid, r.uid, 6); found = true; break; }
    }
    portEXIT_CRITICAL(&mux);
    return found;
}

String bindUidTag(const char* phrase) {
    uint8_t uid[6];
    msp::bindPhraseUid(phrase, uid);
    char tag[7];
    uidTag(uid, tag);
    return String(tag);
}
