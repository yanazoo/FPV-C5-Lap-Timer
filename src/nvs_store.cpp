#include <Preferences.h>
#include <nvs.h>
#include "utf8.h"
#include "nvs_store.h"
#include "data_model.h"
#include "wifi_mgr.h"
#include "pilot_link.h"

PilotRoster  roster[MAX_REGISTERED];
CalibConfig  rosterCal[MAX_REGISTERED];
PilotUid     rosterUid[MAX_REGISTERED];
int          rosterCount = 0;
int          activePilots[MAX_ACTIVE];
Settings     settings;
RaceRules    raceRules;
ConnLimits   connLimits;
bool         startDelayOn = false;
uint16_t     startDelaySec = 10;
uint16_t     loginHoldSec = LOGIN_HOLD_DEFAULT;
StaIpConfig  staIp;
MicSettings  micCfg;
ElrsSettings elrsCfg;
uint8_t      elrsRdSwitch = 0;
uint16_t     recMinutes = REC_MIN_DEFAULT;
String       adminPassword = "admin";   // public default; changed from the Config tab
String       apSsid = AP_DEFAULT_SSID, apPass = AP_DEFAULT_PASS;
uint8_t      netMode = 0;   // NET_AP until configured
bool         netModeSw = false;
int8_t       netSwClosed = -1;
uint8_t      netModeNow = 0;
String       staSsid, staPass;
StaNet       staNets[STA_NETS];
uint8_t      staSel = 0;
uint8_t      staAuto = 0;
uint8_t      apChannel = AP_CHANNEL;
uint16_t     netFallbackSec = NET_FALLBACK_DEFAULT_S;
uint16_t     netRaceHoldSec = NET_RACE_HOLD_DEFAULT_S;

static Preferences prefs;

template <size_t N> static void terminate(char (&s)[N]) { s[N - 1] = '\0'; }

static void sanitizePos(osd::Pos& p, osd::Pos dflt) {
    if (p.row < 0 || p.row >= osd::kRows || p.col >= osd::kCols) p = dflt;
}

// Settings read back as raw bytes: every string terminated, every value in
// the range the web API would accept.
static void sanitizeElrs(ElrsSettings& e) {
    const ElrsSettings d;
    e.transport = e.transport == 1 ? 1 : 0;
    terminate(e.host);
    if (!e.host[0]) strlcpy(e.host, "auto", sizeof e.host);
    if (!e.port) e.port = ELRS_TCP_PORT;
    terminate(e.rdBind);
    terminate(e.eventName);
    osd::Options& o = e.opt;
    terminate(o.stageMsg);
    terminate(o.startMsg);
    terminate(o.pilotDoneMsg);
    terminate(o.raceStopMsg);
    // Text stored cut in the middle of a character: drop the half character.
    utf8::copy(e.rdBind, e.rdBind, sizeof e.rdBind);
    utf8::copy(e.eventName, e.eventName, sizeof e.eventName);
    utf8::copy(o.stageMsg, o.stageMsg, sizeof o.stageMsg);
    utf8::copy(o.startMsg, o.startMsg, sizeof o.startMsg);
    utf8::copy(o.pilotDoneMsg, o.pilotDoneMsg, sizeof o.pilotDoneMsg);
    utf8::copy(o.raceStopMsg, o.raceStopMsg, sizeof o.raceStopMsg);
    for (uint16_t* u : {&o.startUptimeDs, &o.finishUptimeDs, &o.resultsUptimeDs, &o.announceUptimeDs})
        *u = constrain(*u, (uint16_t)1, (uint16_t)600);
    sanitizePos(o.eventName, d.opt.eventName);
    sanitizePos(o.announcement, d.opt.announcement);
    sanitizePos(o.status, d.opt.status);
    sanitizePos(o.currentLap, d.opt.currentLap);
    sanitizePos(o.lapResults, d.opt.lapResults);
    sanitizePos(o.bestLap, d.opt.bestLap);
    sanitizePos(o.totalTime, d.opt.totalTime);
    sanitizePos(o.raceClock, d.opt.raceClock);
    if (o.results.row < 0 || o.results.row + 1 >= osd::kRows || o.results.col >= osd::kCols) o.results = d.opt.results;
}
static const uint32_t kElrsVer = 1;   // bump when ElrsSettings' layout changes

// Pilots 1-20 as before ("p" / "c" / "u": firmware before v3.0.0 reads
// them, so going back keeps them). Pilots 21-40 in one record each ("q"):
// about half the NVS entries (the NVS partition, 20 KB, also holds the
// WiFi calibration and every other setting).
constexpr int kLegacyPilots = 20;
struct PilotRec {
    PilotRoster p;
    CalibConfig c;
    PilotUid    u;
};

int nvsPilotEntries(int i) { return i < kLegacyPilots ? 12 : 6; }

int nvsFreeEntries() {
    nvs_stats_t st;
    if (nvs_get_stats(nullptr, &st) != ESP_OK) return -1;
    return (int)st.available_entries;
}

static bool putPilot(int i) {
    char key[16];
    if (i >= kLegacyPilots) {
        PilotRec r{roster[i], rosterCal[i], rosterUid[i]};
        snprintf(key, sizeof key, "q%d", i);
        if (prefs.putBytes(key, &r, sizeof r) != sizeof r) return false;
        for (const char* k : {"p%d", "c%d", "u%d"}) {   // a v3.0.0 test build's keys: free them
            snprintf(key, sizeof key, k, i);
            if (prefs.isKey(key)) prefs.remove(key);
        }
        return true;
    }
    bool ok = true;
    snprintf(key, sizeof key, "p%d", i);
    ok &= prefs.putBytes(key, &roster[i], sizeof roster[i]) == sizeof roster[i];
    snprintf(key, sizeof key, "c%d", i);
    ok &= prefs.putBytes(key, &rosterCal[i], sizeof rosterCal[i]) == sizeof rosterCal[i];
    snprintf(key, sizeof key, "u%d", i);
    if (rosterUid[i].set) ok &= prefs.putBytes(key, rosterUid[i].uid, 6) == 6;
    else if (prefs.isKey(key)) prefs.remove(key);
    return ok;
}

bool saveRosterPilot(int i) {
    if (i < 0 || i >= rosterCount) return false;
    prefs.begin("pilots", false);
    bool ok = putPilot(i);
    // A new pilot not saved: the count stays (the caller takes it back).
    if (ok) ok = prefs.putInt("count", rosterCount) == sizeof(int32_t);
    prefs.end();
    if (!ok) Serial.printf("[NVS] pilot %d not saved: NVS full? (%d entries free)\n", i + 1, nvsFreeEntries());
    return ok;
}

bool saveRosterAll() {
    prefs.begin("pilots", false);
    prefs.clear();
    bool ok = true;
    int saved = 0;
    for (int i = 0; i < rosterCount && ok; i++) ok = putPilot(i), saved += ok;
    // Full: keep the pilots that went in (a later restart shows those).
    prefs.putInt("count", saved);
    prefs.end();
    if (!ok) {
        Serial.printf("[NVS] only %d of %d pilots saved: NVS full\n", saved, rosterCount);
        rosterCount = saved;   // what a restart would show
        for (int s = 0; s < MAX_ACTIVE; s++)
            if (activePilots[s] >= saved) activePilots[s] = -1;
    }
    return ok;
}

void saveActive() {
    prefs.begin("active", false);
    prefs.putBytes("slots", activePilots, sizeof activePilots);
    prefs.end();
}

void saveSettings() {
    prefs.begin("settings", false);
    prefs.putBytes("s", &settings, sizeof settings);
    prefs.putBytes("r", &raceRules, sizeof raceRules);
    prefs.putUShort("sdly", startDelaySec);
    prefs.putBool("sdlyon", startDelayOn);
    prefs.putUChar("amode", assignMode);
    prefs.putBool("avtx", vtxAuto);
    prefs.putUShort("recmin", recMinutes);
    prefs.end();
}

void saveConnLimits() {
    prefs.begin("settings", false);
    prefs.putBytes("c", &connLimits, sizeof connLimits);
    prefs.putUShort("hold", loginHoldSec);
    prefs.end();
}

void saveMic() {
    prefs.begin("mic", false);
    prefs.putBytes("cfg", &micCfg, sizeof micCfg);
    prefs.end();
}

void saveElrs() {
    prefs.begin("elrs", false);
    prefs.putUInt("ver", kElrsVer);
    prefs.putBytes("cfg", &elrsCfg, sizeof elrsCfg);
    prefs.putUChar("rdsw", elrsRdSwitch);
    prefs.end();
}

void saveAdminPassword(const String& pw) {
    adminPassword = pw;
    prefs.begin("auth", false);
    prefs.putString("pw", pw);
    prefs.end();
}

void saveStaIp() {
    prefs.begin("net", false);
    prefs.putBytes("ipcfg", &staIp, sizeof staIp);
    prefs.end();
}

// Client network i's NVS keys: the first keeps the keys of the single
// network older firmware stored.
static String staKey(const char* base, int i) { return i ? String(base) + i : String(base); }

void saveNet(uint8_t mode, const String& apS, const String& apP, uint16_t fallbackSec, uint16_t raceHoldSec) {
    netMode = mode;
    netFallbackSec = fallbackSec;
    netRaceHoldSec = raceHoldSec;
    apSsid = apS, apPass = apP;
    prefs.begin("net", false);
    prefs.putUChar("mode", mode);
    prefs.putBool("modesw", netModeSw);
    prefs.putString("ssid", apS);
    prefs.putString("pass", apP);
    for (int i = 0; i < STA_NETS; i++) {
        prefs.putString(staKey("stassid", i).c_str(), staNets[i].ssid);
        prefs.putString(staKey("stapass", i).c_str(), staNets[i].pass);
    }
    prefs.putUChar("stasel", staSel);
    prefs.putUChar("staauto", staAuto);
    prefs.putUChar("apch", apChannel);
    // "fbwait" (2 bytes, up to 10 min); "fbsec" (1 byte) is what older
    // firmware stored, kept for going back to it (60 s at most there).
    prefs.putUShort("fbwait", fallbackSec);
    prefs.putUChar("fbsec", fallbackSec > 60 ? 60 : fallbackSec);
    prefs.putUShort("rhold", raceHoldSec);
    prefs.end();
}

// The roster of a new timer: Raceband R2-R5 (the usual four-pilot spread)
// on channels 1-4, named after their channel (public defaults, edit them on
// the pilot list). The bind phrase is empty (the name is used, as vrxc_elrs)
// and the goggle OSD off.
static void seedDefaultPilots() {
    static const struct { const char* name; const char* yomi; uint16_t mhz; } kDefaults[] = {
        {"R2", "あーるつー", 5695},
        {"R3", "あーるすりー", 5732},
        {"R4", "あーるふぉー", 5769},
        {"R5", "あーるふぁいぶ", 5806},
    };
    rosterCount = 0;
    for (const auto& d : kDefaults) {
        int i = rosterCount++;
        memset(&roster[i], 0, sizeof roster[i]);
        utf8::copy(roster[i].name, d.name, sizeof roster[i].name);
        utf8::copy(roster[i].yomi, d.yomi, sizeof roster[i].yomi);
        roster[i].freqMhz = d.mhz;
        roster[i].osd = false;   // goggle OSD off until the pilot's real bind phrase is set
        rosterCal[i] = {DEFAULT_ENTER, DEFAULT_EXIT};
        rosterUid[i] = {};
    }
    for (int s = 0; s < MAX_ACTIVE; s++) activePilots[s] = s < rosterCount ? s : -1;
    saveRosterAll();
    saveActive();
    Serial.println("[NVS] new timer: default pilots R2-R5 on channels 1-4");
}

void loadAll() {
    // The certificate an earlier build kept for its https:// redirect: gone
    // with that feature, free its NVS space.
    prefs.begin("tls", false);
    if (prefs.isKey("crt")) prefs.clear();
    prefs.end();
    prefs.begin("pilots", true);
    // Never saved a roster (a new or erased timer): start with the default
    // pilots below. A roster emptied by hand has its count (0) and stays empty.
    bool freshRoster = !prefs.isKey("count");
    rosterCount = constrain(prefs.getInt("count", 0), 0, MAX_REGISTERED);
    for (int i = 0; i < rosterCount; i++) {
        char key[16];
        PilotRec rec;
        snprintf(key, sizeof key, "q%d", i);
        if (i >= kLegacyPilots && prefs.isKey(key) && prefs.getBytes(key, &rec, sizeof rec) == sizeof rec) {
            roster[i] = rec.p, rosterCal[i] = rec.c, rosterUid[i] = rec.u;
            roster[i].name[sizeof roster[i].name - 1] = '\0';
            roster[i].yomi[sizeof roster[i].yomi - 1] = '\0';
            roster[i].bind[sizeof roster[i].bind - 1] = '\0';
            utf8::copy(roster[i].name, roster[i].name, sizeof roster[i].name);
            utf8::copy(roster[i].yomi, roster[i].yomi, sizeof roster[i].yomi);
            utf8::copy(roster[i].bind, roster[i].bind, sizeof roster[i].bind);
            continue;
        }
        // (Pilots 21-40 from a v3.0.0 test build: the "p" / "c" / "u" keys.)
        snprintf(key, sizeof key, "p%d", i);
        if (prefs.getBytes(key, &roster[i], sizeof roster[i]) != sizeof roster[i]) {
            memset(&roster[i], 0, sizeof roster[i]);
            snprintf(roster[i].name, sizeof roster[i].name, "Pilot %d", i + 1);
        }
        roster[i].name[sizeof roster[i].name - 1] = '\0';
        roster[i].yomi[sizeof roster[i].yomi - 1] = '\0';
        roster[i].bind[sizeof roster[i].bind - 1] = '\0';
        // A name stored cut in the middle of a character (older firmware):
        // drop the half character, or no browser can keep its WebSocket.
        utf8::copy(roster[i].name, roster[i].name, sizeof roster[i].name);
        utf8::copy(roster[i].yomi, roster[i].yomi, sizeof roster[i].yomi);
        utf8::copy(roster[i].bind, roster[i].bind, sizeof roster[i].bind);
        snprintf(key, sizeof key, "c%d", i);
        if (prefs.getBytes(key, &rosterCal[i], sizeof rosterCal[i]) != sizeof rosterCal[i])
            rosterCal[i] = {DEFAULT_ENTER, DEFAULT_EXIT};
        snprintf(key, sizeof key, "u%d", i);
        rosterUid[i].set = prefs.isKey(key) && prefs.getBytes(key, rosterUid[i].uid, 6) == 6;
    }
    prefs.end();

    for (int s = 0; s < MAX_ACTIVE; s++) activePilots[s] = -1;
    prefs.begin("active", true);
    int tmp[MAX_ACTIVE];
    if (prefs.getBytes("slots", tmp, sizeof tmp) == sizeof tmp)
        for (int s = 0; s < MAX_ACTIVE; s++) activePilots[s] = rosterValid(tmp[s]) ? tmp[s] : -1;
    prefs.end();
    if (freshRoster) seedDefaultPilots();

    prefs.begin("settings", true);
    Settings st;
    if (prefs.getBytes("s", &st, sizeof st) == sizeof st) settings = st;
    RaceRules rr;
    if (prefs.getBytes("r", &rr, sizeof rr) == sizeof rr) raceRules = rr;
    // Before the switch, 0 s meant off.
    uint16_t sd = min(prefs.getUShort("sdly", 0), START_DELAY_MAX);
    startDelayOn = prefs.isKey("sdlyon") ? prefs.getBool("sdlyon", false) : sd > 0;
    startDelaySec = sd ? sd : 10;
    assignMode = assignModeValid(prefs.getUChar("amode", ASSIGN_MANUAL));
    vtxAuto = prefs.getBool("avtx", true);
    recMinutes = prefs.getUShort("recmin", REC_MIN_DEFAULT);
    if (!recMinutesValid(recMinutes)) recMinutes = REC_MIN_DEFAULT;
    ConnLimits cl;
    if (prefs.getBytes("c", &cl, sizeof cl) == sizeof cl) connLimits = cl;
    loginHoldSec = prefs.getUShort("hold", LOGIN_HOLD_DEFAULT);
    if (!loginHoldValid(loginHoldSec)) loginHoldSec = LOGIN_HOLD_DEFAULT;
    prefs.end();
    connLimits.adminMax   = constrain(connLimits.adminMax, (uint8_t)1, CONN_ADMIN_MAX);
    // At least one viewer place: with none, a browser could never stay long
    // enough to log in.
    connLimits.viewHost   = constrain(connLimits.viewHost, (uint8_t)1, CONN_VIEW_HOST_MAX);
    connLimits.viewClient = constrain(connLimits.viewClient, (uint8_t)1, CONN_VIEW_CLIENT_MAX);
    connLimits.viewHost   = min(connLimits.viewHost, viewHostLimitFor(connLimits.adminMax));
    raceRules.rankMode     = raceRules.rankMode <= 2 ? raceRules.rankMode : 0;
    raceRules.timeLimitSec = constrain(raceRules.timeLimitSec, (uint16_t)30, (uint16_t)1800);
    // Raw bytes from flash: keep them in the ranges the API enforces.
    settings.lapMode    = settings.lapMode == 1 ? 1 : 0;
    settings.cooldownMs = constrain(settings.cooldownMs, 500u, 30000u);
    settings.sdLogMode  = settings.sdLogMode <= 2 ? settings.sdLogMode : 0;
    settings.totalLaps  = settings.totalLaps <= 99 ? settings.totalLaps : 0;
    settings.gain       = settings.gain <= 89 ? settings.gain : C5_DEFAULT_GAIN;

    prefs.begin("mic", true);
    MicSettings mc;
    if (prefs.getBytes("cfg", &mc, sizeof mc) == sizeof mc) micCfg = mc;
    prefs.end();
    micCfg.start      = micCfg.start ? 1 : 0;
    micCfg.falseStart = micCfg.falseStart ? 1 : 0;
    micCfg.startCount = constrain(micCfg.startCount, (uint8_t)1, (uint8_t)9);
    micCfg.startNow   = micCfg.startNow ? 1 : 0;
    micCfg.clapClear  = micCfg.clapClear ? 1 : 0;
    micCfg.startLvl   = min(micCfg.startLvl, (uint8_t)100);
    micCfg.fsLvl      = min(micCfg.fsLvl, (uint8_t)100);
    if (!micHoldValid(micCfg.startHoldMs)) micCfg.startHoldMs = 100;
    if (!micHoldValid(micCfg.fsHoldMs)) micCfg.fsHoldMs = 100;

    prefs.begin("elrs", true);
    if (prefs.getUInt("ver", 0) == kElrsVer) {
        ElrsSettings e;
        if (prefs.getBytes("cfg", &e, sizeof e) == sizeof e) elrsCfg = e;
    }
    elrsRdSwitch = prefs.getUChar("rdsw", 0) == 1 ? 1 : 0;
    prefs.end();
    sanitizeElrs(elrsCfg);

    prefs.begin("auth", true);
    adminPassword = prefs.getString("pw", "admin");
    prefs.end();

    prefs.begin("net", true);
    apSsid = prefs.getString("ssid", AP_DEFAULT_SSID);
    apPass = prefs.getString("pass", AP_DEFAULT_PASS);
    netMode = prefs.getUChar("mode", 0);
    netModeSw = prefs.getBool("modesw", false);
    netModeNow = netMode;
    if (netModeSw) {   // the mode switch decides (read once, at start-up)
        pinMode(NET_MODE_SW_PIN, INPUT_PULLUP);
        delay(2);
        int low = 0;
        for (int i = 0; i < 5; i++) { low += digitalRead(NET_MODE_SW_PIN) == LOW; delay(5); }
        netSwClosed = low >= 3 ? 1 : 0;
        netModeNow = netSwClosed ? 0 : 1;   // closed: host (NET_AP), open: client (NET_STA)
        Serial.printf("[WiFi] mode switch %s: %s mode\n", netSwClosed ? "ON" : "OFF", netSwClosed ? "host" : "client");
    }
    for (int i = 0; i < STA_NETS; i++) {
        // isKey first: reading a missing key logs an NVS error.
        String k = staKey("stassid", i), kp = staKey("stapass", i);
        staNets[i].ssid = prefs.isKey(k.c_str()) ? prefs.getString(k.c_str(), "") : String();
        staNets[i].pass = prefs.isKey(kp.c_str()) ? prefs.getString(kp.c_str(), "") : String();
    }
    staSel = prefs.getUChar("stasel", 0);
    if (staSel >= STA_NETS) staSel = 0;
    staAuto = prefs.getUChar("staauto", 0) ? 1 : 0;
    apChannel = prefs.getUChar("apch", AP_CHANNEL);
    if (apChannel < AP_CHANNEL_MIN || apChannel > AP_CHANNEL_MAX) apChannel = AP_CHANNEL;
    staSsid = staNets[staSel].ssid;   // netBegin picks again in automatic mode
    staPass = staNets[staSel].pass;
    netFallbackSec = prefs.isKey("fbwait") ? prefs.getUShort("fbwait", NET_FALLBACK_DEFAULT_S)
                                           : prefs.getUChar("fbsec", NET_FALLBACK_DEFAULT_S);
    netRaceHoldSec = prefs.getUShort("rhold", NET_RACE_HOLD_DEFAULT_S);
    StaIpConfig ipc;
    if (prefs.getBytes("ipcfg", &ipc, sizeof ipc) == sizeof ipc) staIp = ipc;
    if (staIp.fixed && (!staIp.ip || !staIp.mask)) staIp.fixed = 0;
    if (!netFallbackValid(netFallbackSec)) netFallbackSec = NET_FALLBACK_DEFAULT_S;
    if (!netRaceHoldValid(netRaceHoldSec)) netRaceHoldSec = NET_RACE_HOLD_DEFAULT_S;
    prefs.end();
}
