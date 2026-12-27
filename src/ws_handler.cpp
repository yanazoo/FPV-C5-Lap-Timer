#include <ArduinoJson.h>
#include <memory>
#include <vector>
#include "ws_handler.h"
#include "pilot_link.h"
#include "c5_link.h"
#include "data_model.h"
#include "race.h"
#include <esp_netif.h>
#include <esp_wifi.h>
#include <WiFi.h>
#include "elrs.h"
#include "sd_store.h"
#include "tour_store.h"
#include "wifi_mgr.h"

AsyncWebServer server(80);
AsyncWebSocket ws("/ws");
DNSServer      dnsServer;

void wsText(const String& msg) { ws.textAll(msg); }

// ── Clients and admin logins ──────────────────────────────────────────────
// Every WebSocket client is a viewer until it says hello with the token of a
// logged-in admin. Admins get the 10 Hz telemetry and are never disconnected
// for space; viewers get race events only, and when there are more viewers
// than allowed the oldest one is closed (code 4001, so it does not reconnect
// by itself). Admin logins are limited too: a login past the limit is
// refused. A login stays held while one of its browsers is connected and for
// loginHoldSec after (settings; a page reload or a phone screen turned off
// for a while keeps it).
static constexpr int      kMaxClients     = 24;
static constexpr int      kMaxSessions    = CONN_ADMIN_MAX;
static constexpr uint32_t kHelloGraceMs   = 3000;   // time a new client has to say who it is

struct WsClient {
    uint32_t id;
    uint32_t since;
    uint32_t ip;        // the browser's address (taken as it connected)
    int8_t   session;   // -1 viewer, else index into sessions
    uint32_t tele;      // the last telemetry frame sent to it (0: none)
};
struct Session {
    bool     used;
    char     token[17];
    uint32_t lastSeen;
};
static portMUX_TYPE idMux = portMUX_INITIALIZER_UNLOCKED;
static WsClient wsClients[kMaxClients];
static int      wsIdCount = 0;
static Session  sessions[kMaxSessions];

static void rememberClient(uint32_t id, bool on, uint32_t ip = 0) {
    portENTER_CRITICAL(&idMux);
    int i = 0;
    while (i < wsIdCount && wsClients[i].id != id) ++i;
    if (on && i == wsIdCount && wsIdCount < kMaxClients) wsClients[wsIdCount++] = {id, millis(), ip, -1, 0};
    if (!on && i < wsIdCount) {
        int8_t sess = wsClients[i].session;
        if (sess >= 0) sessions[sess].lastSeen = millis();   // grace starts now
        wsClients[i] = wsClients[--wsIdCount];
    }
    portEXIT_CRITICAL(&idMux);
}

// ── The library's client list, held ────────────────────────────────────────
// A client found with ws.client(id) is a plain pointer into the library's
// list, and the network task (the other core) deletes a client from that
// list the moment it disconnects: used afterwards from this task (loop) it
// was memory already freed, a crash now and then over a long day. Sending
// and closing by id (ws.text(id, ...), ws.close(id, ...)) holds the list's
// lock. The telemetry also needs each client's queue length, which has no
// call by id: it holds that lock itself. The lock is private; an explicit
// template instantiation may name a private member (C++ [temp.spec]), and
// that gives this file its address. The library's version is pinned
// (platformio.ini): a change there is a build error here, not a surprise.
namespace {
using WsLockPtr = asyncsrv::mutex_type AsyncWebSocket::*;
struct WsLockTag {
    friend WsLockPtr wsLockPtr(WsLockTag);
};
template <WsLockPtr P> struct WsLockOf {
    friend WsLockPtr wsLockPtr(WsLockTag) { return P; }
};
template struct WsLockOf<&AsyncWebSocket::_ws_clients_lock>;
}  // namespace

static int findSession(const char* token) {
    if (!token || strlen(token) != 16) return -1;
    for (int i = 0; i < kMaxSessions; i++)
        if (sessions[i].used && strcmp(sessions[i].token, token) == 0) return i;
    return -1;
}

// A session counts while one of its browsers is connected or within the grace.
static bool sessionLive(int i, uint32_t now) {
    if (!sessions[i].used) return false;
    for (int c = 0; c < wsIdCount; c++)
        if (wsClients[c].session == i) return true;
    return now - sessions[i].lastSeen < (uint32_t)loginHoldSec * 1000u;
}

static int liveSessions(uint32_t now) {
    int n = 0;
    for (int i = 0; i < kMaxSessions; i++) n += sessionLive(i, now);
    return n;
}

bool wsLogin(String& token) {
    uint32_t now = millis();
    char t[17];
    snprintf(t, sizeof t, "%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
    bool ok = false;
    portENTER_CRITICAL(&idMux);
    if (liveSessions(now) < connLimits.adminMax) {
        for (int i = 0; i < kMaxSessions; i++) {
            if (!sessionLive(i, now)) {
                sessions[i].used = true;
                memcpy(sessions[i].token, t, sizeof t);
                sessions[i].lastSeen = now;
                ok = true;
                break;
            }
        }
    }
    portEXIT_CRITICAL(&idMux);
    if (ok) token = t;
    return ok;
}

void wsLogout(const String& token) {
    uint32_t ids[kMaxClients];
    int n = 0;
    portENTER_CRITICAL(&idMux);
    int s = findSession(token.c_str());
    if (s >= 0) {
        sessions[s].used = false;
        for (int c = 0; c < wsIdCount; c++)
            if (wsClients[c].session == s) wsClients[c].session = -1, ids[n++] = wsClients[c].id;
    }
    portEXIT_CRITICAL(&idMux);
    for (int i = 0; i < n; i++) ws.text(ids[i], R"({"type":"hello","admin":false})");
}

bool wsTokenValid(const String& token) {
    portENTER_CRITICAL(&idMux);
    bool ok = findSession(token.c_str()) >= 0 && sessionLive(findSession(token.c_str()), millis());
    portEXIT_CRITICAL(&idMux);
    return ok;
}

void wsCounts(int& admins, int& viewers) {
    admins = viewers = 0;
    portENTER_CRITICAL(&idMux);
    for (int c = 0; c < wsIdCount; c++) (wsClients[c].session >= 0 ? admins : viewers)++;
    portEXIT_CRITICAL(&idMux);
}

int wsAdminLogins() {
    portENTER_CRITICAL(&idMux);
    int n = liveSessions(millis());
    portEXIT_CRITICAL(&idMux);
    return n;
}

int wsViewerLimit() { return netIsAp() ? connLimits.viewHost : connLimits.viewClient; }

// {"type":"hello","token":"...","epoch":ms,"tz":min}: a browser says whether
// it is logged in; an admin's clock sets the timer's date.
static void onHello(AsyncWebSocketClient* client, JsonDocument& d) {
    const char* token = d["token"] | "";
    bool admin = false;
    portENTER_CRITICAL(&idMux);
    int s = findSession(token);
    if (s >= 0 && !sessionLive(s, millis())) s = -1;
    for (int c = 0; c < wsIdCount; c++)
        if (wsClients[c].id == client->id()) {
            wsClients[c].session = s;
            admin = s >= 0;
            if (admin) sessions[s].lastSeen = millis();
        }
    portEXIT_CRITICAL(&idMux);
    if (admin) sdSetClock(d["epoch"] | (int64_t)0, d["tz"] | 0);
    client->text(admin ? R"({"type":"hello","admin":true})" : R"({"type":"hello","admin":false})");
}

static void keepRoomForNetpack(uint32_t now);

// Called from loop(): keep logins of connected admins fresh and close the
// oldest viewers over the limit.
void wsLoop(uint32_t now) {
    keepRoomForNetpack(now);
    static uint32_t last = 0;
    if (now - last < 500) return;
    last = now;
    int limit = wsViewerLimit();
    uint32_t kick[kMaxClients];
    int nKick = 0;
    portENTER_CRITICAL(&idMux);
    // The time again, here: a browser that connected (the network task)
    // after `now` was taken has `since` later than it, and its age came
    // out huge: counted as a viewer past its hello grace, and one viewer
    // too many closed.
    now = millis();
    for (int c = 0; c < wsIdCount; c++)
        if (wsClients[c].session >= 0) sessions[wsClients[c].session].lastSeen = now;
    // Viewers that had time to say hello, oldest first.
    int viewers = 0;
    for (int c = 0; c < wsIdCount; c++)
        if (wsClients[c].session < 0 && now - wsClients[c].since >= kHelloGraceMs) viewers++;
    while (viewers > limit) {
        int oldest = -1;
        for (int c = 0; c < wsIdCount; c++) {
            const WsClient& w = wsClients[c];
            if (w.session >= 0 || now - w.since < kHelloGraceMs) continue;
            bool taken = false;
            for (int k = 0; k < nKick; k++) taken |= kick[k] == w.id;
            if (!taken && (oldest < 0 || (int32_t)(w.since - wsClients[oldest].since) < 0)) oldest = c;
        }
        if (oldest < 0) break;
        kick[nKick++] = wsClients[oldest].id;
        viewers--;
    }
    portEXIT_CRITICAL(&idMux);
    for (int i = 0; i < nKick; i++) {
        Serial.printf("[WS] viewer #%lu closed (more than %d viewers)\n", (unsigned long)kick[i], limit);
        ws.close(kick[i], 4001, "viewers full");
    }
}

// Host mode with the netpack over WiFi: the netpack XIAO must always be able
// to join this access point. When it is not connected and all stations are
// taken, one station is sent off: never the netpack's last address or an
// admin's device; first a device with no page open, else a viewer.
//
// A phone that is sent off joins again within seconds and would take the
// place back before the netpack. So a station sent off is kept out for
// kHoldOffMs (sent off again as soon as it joins) while the netpack is still
// missing.
static constexpr uint32_t kHoldOffMs = 30000;
static constexpr int      kHeldMax   = 4;
struct HeldStation {
    uint8_t  mac[6];
    uint32_t since;
    bool     used;
};
static HeldStation held[kHeldMax];
static portMUX_TYPE heldMux = portMUX_INITIALIZER_UNLOCKED;

static void holdOff(const uint8_t mac[6]) {
    portENTER_CRITICAL(&heldMux);
    int slot = 0;
    for (int i = 0; i < kHeldMax; i++) {   // a free place, else the oldest
        if (!held[i].used) { slot = i; break; }
        if ((int32_t)(held[i].since - held[slot].since) < 0) slot = i;
    }
    memcpy(held[slot].mac, mac, 6);
    held[slot].since = millis();
    held[slot].used = true;
    portEXIT_CRITICAL(&heldMux);
}

// WiFi event (event task): a held station joined again. Send it off again
// while the hold lasts and the netpack is still missing.
static void onStationJoined(arduino_event_id_t, arduino_event_info_t info) {
    const uint8_t* mac = info.wifi_ap_staconnected.mac;
    uint16_t aid = info.wifi_ap_staconnected.aid;
    bool keepOut = false;
    portENTER_CRITICAL(&heldMux);
    // The time in here: a station held (loop task) after it was taken
    // outside was "in the future", its hold taken as over.
    uint32_t now = millis();
    for (int i = 0; i < kHeldMax; i++) {
        if (!held[i].used) continue;
        if (now - held[i].since >= kHoldOffMs) { held[i].used = false; continue; }
        if (memcmp(held[i].mac, mac, 6) == 0) keepOut = true;
    }
    portEXIT_CRITICAL(&heldMux);
    if (keepOut && elrsWantsNetpack()) {
        Serial.printf("[WiFi] station %u kept out (room held for the netpack)\n", aid);
        esp_wifi_deauth_sta(aid);
    }
}

static void keepRoomForNetpack(uint32_t now) {
    static uint32_t last = 0;
    if (now - last < 3000 || !netIsAp() || !elrsWantsNetpack()) return;
    last = now;
    wifi_sta_list_t sl;
    if (esp_wifi_ap_get_sta_list(&sl) != ESP_OK || sl.num < AP_MAX_STATIONS) return;
    esp_netif_pair_mac_ip_t pairs[ESP_WIFI_MAX_CONN_NUM] = {};
    int n = sl.num < ESP_WIFI_MAX_CONN_NUM ? sl.num : ESP_WIFI_MAX_CONN_NUM;
    for (int i = 0; i < n; i++) memcpy(pairs[i].mac, sl.sta[i].mac, 6);
    esp_netif_t* ap = esp_netif_get_handle_from_ifkey("WIFI_AP_DEF");
    if (!ap || esp_netif_dhcps_get_clients_by_mac(ap, n, pairs) != ESP_OK) return;
    // Browser addresses: admins (kept) and viewers.
    uint32_t adminIp[kMaxClients], viewerIp[kMaxClients];
    int na = 0, nv = 0;
    portENTER_CRITICAL(&idMux);
    for (int c = 0; c < wsIdCount; c++) {
        if (!wsClients[c].ip) continue;
        if (wsClients[c].session >= 0) adminIp[na++] = wsClients[c].ip;
        else viewerIp[nv++] = wsClients[c].ip;
    }
    portEXIT_CRITICAL(&idMux);
    uint32_t netpack = elrsNetpackIp();
    int pick = -1;
    bool pickIsViewer = true;
    for (int i = 0; i < n; i++) {
        uint32_t ip = pairs[i].ip.addr;
        if (ip == 0 || ip == netpack) continue;
        bool isAdmin = false, isViewer = false;
        for (int k = 0; k < na; k++) isAdmin |= adminIp[k] == ip;
        for (int k = 0; k < nv; k++) isViewer |= viewerIp[k] == ip;
        if (isAdmin) continue;
        if (pick < 0 || (pickIsViewer && !isViewer)) pick = i, pickIsViewer = isViewer;
    }
    if (pick < 0) return;
    uint16_t aid = 0;
    if (esp_wifi_ap_get_sta_aid(pairs[pick].mac, &aid) == ESP_OK && aid) {
        Serial.printf("[WiFi] access point full: station %u sent off for %lu s to make room for the netpack\n", aid,
                      (unsigned long)(kHoldOffMs / 1000));
        holdOff(pairs[pick].mac);
        esp_wifi_deauth_sta(aid);
    }
}

static AsyncWebSocketSharedBuffer shared(const String& msg) {
    return std::make_shared<std::vector<uint8_t>>(msg.begin(), msg.end());
}

// The 10 Hz telemetry goes only to admins (viewers see the light screen)
// and only to browsers that are keeping up. A client's queue holds 32
// messages and, once full, drops whatever comes next; a phone that fell
// behind for a few seconds had its queue filled with telemetry, so
// race_stop / race_clear / laps were the ones dropped and that browser fell
// out of step. Telemetry is the one message that can be skipped: with two
// messages still on their way (sent or waiting), this frame waits for the
// next one, which then carries the readings missed (build(n): n missed
// frames before this one). Queued instead, old readings held up the new
// ones, and the calibration waveform ran late.
void wsTelemetry(uint32_t frame, int maxMissed, String (*build)(int missed)) {
    struct To { uint32_t id, tele; } to[kMaxClients];
    int n = 0;
    portENTER_CRITICAL(&idMux);
    for (int c = 0; c < wsIdCount; c++)
        if (wsClients[c].session >= 0) to[n++] = {wsClients[c].id, wsClients[c].tele};
    portEXIT_CRITICAL(&idMux);
    if (!n) return;
    AsyncWebSocketSharedBuffer now;   // the usual one: nothing missed
    uint32_t sent[kMaxClients];
    int nSent = 0;
    {
        // The list held (see WsLockOf): no client is deleted while it is used.
        asyncsrv::lock_guard_type lock(ws.*wsLockPtr(WsLockTag{}));
        for (AsyncWebSocketClient& c : ws.getClients()) {
            int i = 0;
            while (i < n && to[i].id != c.id()) ++i;
            if (i == n || c.status() != WS_CONNECTED || c.queueLen() >= 2) continue;
            uint32_t missed = to[i].tele ? frame - to[i].tele - 1 : 0;
            if (missed > (uint32_t)maxMissed) missed = maxMissed;
            bool ok;
            if (missed) ok = c.text(shared(build((int)missed)));
            else {
                if (!now) now = shared(build(0));
                ok = c.text(now);
            }
            if (ok) sent[nSent++] = c.id();
        }
    }
    portENTER_CRITICAL(&idMux);
    for (int k = 0; k < nSent; k++)
        for (int c = 0; c < wsIdCount; c++)
            if (wsClients[c].id == sent[k]) wsClients[c].tele = frame;
    portEXIT_CRITICAL(&idMux);
}

// The 1 Hz status: the whole of it to admins, the short one to viewers.
// Skipped for a browser far behind (the next one says it all again).
void wsStatus(const String& admin, const String& viewer) {
    uint32_t ids[kMaxClients];
    int n = 0;
    portENTER_CRITICAL(&idMux);
    for (int c = 0; c < wsIdCount; c++)
        if (wsClients[c].session >= 0) ids[n++] = wsClients[c].id;
    portEXIT_CRITICAL(&idMux);
    AsyncWebSocketSharedBuffer a = shared(admin), v = shared(viewer);
    asyncsrv::lock_guard_type lock(ws.*wsLockPtr(WsLockTag{}));
    for (AsyncWebSocketClient& c : ws.getClients()) {
        if (c.status() != WS_CONNECTED || c.queueLen() >= 8) continue;
        bool isAdmin = false;
        for (int i = 0; i < n && !isAdmin; ++i) isAdmin = ids[i] == c.id();
        c.text(isAdmin ? a : v);
    }
}
void wsText(const char* msg)   { ws.textAll(msg); }

// A number that changes with the roster (names, VTX, thresholds): in init and
// active_update, so a browser reads /api/pilots again only when it changed.
// Every heat of a tournament changes the channels: each browser used to
// fetch the whole roster every time, all at once. Call under the lock.
static uint32_t rosterRev() {
    uint32_t h = 2166136261u;
    auto add = [&h](const void* p, size_t n) {
        for (const uint8_t* b = (const uint8_t*)p; n--; b++) h = (h ^ *b) * 16777619u;
    };
    add(&rosterCount, sizeof rosterCount);
    for (int i = 0; i < rosterCount; i++) {
        const PilotRoster& p = roster[i];
        add(p.name, strlen(p.name) + 1);
        add(p.yomi, strlen(p.yomi) + 1);
        add(p.bind, strlen(p.bind) + 1);
        add(&p.freqMhz, sizeof p.freqMhz);
        add(&p.osd, sizeof p.osd);
        add(&rosterCal[i], sizeof rosterCal[i]);
        if (rosterUid[i].set) add(rosterUid[i].uid, 6);
    }
    return h;
}

static void addSlots(JsonArray pa, bool withRace) {
    for (int s = 0; s < MAX_ACTIVE; s++) {
        JsonObject o = pa.add<JsonObject>();
        int ri = activePilots[s];
        bool ok = rosterValid(ri);
        o["slot"]      = s;
        o["rosterIdx"] = ri;
        o["name"]      = activeName(s);
        // Left the slot during the race (auto in races): laps stay on it.
        if (!ok && raceCore.slot(s).lapCount > 0) o["gone"] = true;
        o["yomi"]      = ok ? roster[ri].yomi : "";
        o["freq"]      = ok ? roster[ri].freqMhz : 0;
        o["enter"]     = ok ? rosterCal[ri].enterRssi : DEFAULT_ENTER;
        o["exit"]      = ok ? rosterCal[ri].exitRssi : DEFAULT_EXIT;
        if (withRace) {
            const race::SlotState& st = raceCore.slot(s);
            C5SlotLive l = c5Live(s);
            o["lapCount"] = st.lapCount;
            o["bestLap"]  = st.bestLapMs;
            o["rssi"]     = l.filtered;
            o["crossing"] = l.inside;
        }
    }
}

// Race settings, as in GET /api/settings (call under the lock).
static void addSettings(JsonDocument& d) {
    d["lapMode"]    = settings.lapMode;
    d["cooldownMs"] = settings.cooldownMs;
    d["sdLogMode"]  = settings.sdLogMode;
    d["totalLaps"]  = settings.totalLaps;
    d["gain"]       = settings.gain;
    d["rankMode"]     = raceRules.rankMode;
    d["timeLimitSec"] = raceRules.timeLimitSec;
    d["countLastLap"] = raceRules.countLastLap;
    d["startDelayOn"]  = startDelayOn;
    d["startDelaySec"] = startDelaySec;
    d["assignMode"]    = assignMode;
    d["vtxAuto"]       = vtxAuto;
    // The RSSI record's length: missing here, a page that took its settings
    // from the WebSocket (init) never set its select, which showed its
    // first choice (5 min) whatever was saved.
    d["recMin"]        = recMinutes;
    d["recMinNow"]     = c5RecCapMs() / 60000;
    d["recShort"]      = (c5RecAskedMin() == recMinutes && c5RecCapMs() / 60000 < recMinutes);
}

void wsSettings() {
    JsonDocument d;
    d["type"] = "settings";
    {
        Guard g;
        addSettings(d);
    }
    String s;
    serializeJson(d, s);
    wsText(s);
}

void wsActiveUpdate() {
    JsonDocument d;
    d["type"] = "active_update";
    {
        Guard g;
        d["rr"] = rosterRev();
        addSlots(d["pilots"].to<JsonArray>(), false);
    }
    String s;
    serializeJson(d, s);
    wsText(s);
}

// A number for this start of the timer. A page that sees it change (the
// timer restarted, or got a new web UI) reloads itself, so nothing from
// before the restart (clock offset, state, an old page) stays behind.
static uint32_t bootId() {
    static uint32_t id = 0;
    while (!id) id = esp_random();
    return id;
}

static void onWsEvent(AsyncWebSocket*, AsyncWebSocketClient* client, AwsEventType evType, void* arg, uint8_t* data,
                      size_t len) {
    if (evType == WS_EVT_DISCONNECT) rememberClient(client->id(), false);
    if (evType == WS_EVT_DATA) {
        // Only small single-frame text messages (hello) come from browsers.
        AwsFrameInfo* info = (AwsFrameInfo*)arg;
        if (info->final && info->index == 0 && info->len == len && info->opcode == WS_TEXT && len < 256) {
            JsonDocument d;
            if (!deserializeJson(d, data, len) && strcmp(d["type"] | "", "hello") == 0) onHello(client, d);
        }
        return;
    }
    if (evType != WS_EVT_CONNECT) return;
    rememberClient(client->id(), true, (uint32_t)client->remoteIP());
    // This runs with the library's client list locked, and takes gLock
    // below: nothing may send on the WebSocket (ws.*) while holding gLock,
    // or that task and this one would wait for each other for good.
    JsonDocument doc;
    {
        Guard g;
        uint32_t now = millis();
        doc["type"]          = "init";
        doc["raceRunning"]   = raceCore.running();
        doc["racePaused"]    = raceCore.paused();
        doc["raceStartMs"]   = raceCore.startMs();
        // Authoritative elapsed time so a reloaded client restores the timer
        // (running: keeps counting; paused: frozen at the pause point).
        doc["raceElapsedMs"] = raceCore.elapsed(now);
        doc["now"]           = now;   // the browser's race clock follows this clock
        doc["boot"]          = bootId();   // changes when the timer restarts: pages reload
        doc["sdPresent"]     = sdPresent;
        doc["rr"]            = rosterRev();
        doc["tourRev"]       = tourstore::rev();
        addSettings(doc);
        addSlots(doc["pilots"].to<JsonArray>(), true);
    }
    String msg;
    serializeJson(doc, msg);
    client->text(msg);
}

void initWsHandler() {
    bootId();
    WiFi.onEvent(onStationJoined, ARDUINO_EVENT_WIFI_AP_STACONNECTED);
    ws.onEvent(onWsEvent);
    server.addHandler(&ws);
}
