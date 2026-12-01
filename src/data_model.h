#pragma once
#include <Arduino.h>
#include <ESPAsyncWebServer.h>
#include <DNSServer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include "config.h"
#include "osd_engine.h"
#include "race_core.h"
#include "msp_v2.h"

// A pilot in the roster. Pilots are identified by their VTX frequency
// (the C5 measures one frequency per slot), not by a beacon MAC.
struct PilotRoster {
    char     name[32];
    char     yomi[32];       // reading for Japanese TTS
    uint16_t freqMhz;        // VTX frequency, 0 = not set
    char     bind[33];       // ELRS bind phrase; empty = use the name (as vrxc_elrs)
    bool     osd;            // send ELRS OSD to this pilot's goggles
};

// A pilot registered by their radio's UID (a radio bound without a bind
// phrase, picked from the unregistered radios): used instead of the phrase.
// Its own NVS key per pilot ("u<i>"), so PilotRoster's stored layout stays.
struct PilotUid {
    bool    set;
    uint8_t uid[6];
};

struct CalibConfig {
    int enterRssi;
    int exitRssi;
};

struct Settings {
    uint8_t  lapMode    = 0;      // 0 holeshot, 1 immediate
    uint32_t cooldownMs = 3000;
    uint8_t  sdLogMode  = 0;      // 0 always, 1 rotate, 2 off
    uint16_t totalLaps  = 0;      // 0 = unlimited
    uint8_t  gain       = C5_DEFAULT_GAIN;
};

// How the race is ranked (web UI ranking panel) and the timed race.
// Stored under its own key, so Settings' stored layout stays the same.
struct RaceRules {
    uint8_t  rankMode     = 0;     // 0 laps then total time, 1 best lap, 2 laps in a time limit
    uint16_t timeLimitSec = 120;   // rankMode 2: race length (30 .. 1800 s)
    bool     countLastLap = true;  // rankMode 2: the lap flown when time runs out counts
};

// How many browsers may connect (web UI). Admins (logged in) keep their
// connection; viewers (not logged in) get the light spectator screen and the
// oldest viewer is disconnected when there are too many. Limits per WiFi mode
// leave headroom: admins get 10 Hz RSSI telemetry, viewers only race events.
//   host mode (our access point, 10 stations at most): admins 1-4 and
//     viewers 1-8, together at most 9 so the netpack XIAO always has the
//     10th (the netpack is not counted, and a full access point makes room
//     for it: ws_handler);
//   client mode (a router): admins 1-4, viewers 1-8 (lwIP has 16 TCP
//     connections: admins + viewers + netpack + page loads).
struct ConnLimits {
    uint8_t adminMax   = 2;
    uint8_t viewHost   = 3;
    uint8_t viewClient = 6;
};
constexpr uint8_t CONN_ADMIN_MAX = 4, CONN_VIEW_HOST_MAX = 8, CONN_VIEW_CLIENT_MAX = 8;
constexpr int     AP_MAX_STATIONS = 10;   // ESP32-S3 access point
constexpr uint8_t CONN_HOST_TOTAL = AP_MAX_STATIONS - 1;   // admins + viewers in host mode (1 for the netpack)
// Host mode viewer places for this many admin places.
inline uint8_t viewHostLimitFor(uint8_t admins) {
    int n = (int)CONN_HOST_TOTAL - admins;
    return (uint8_t)(n < 1 ? 1 : n > CONN_VIEW_HOST_MAX ? CONN_VIEW_HOST_MAX : n);
}
// How long a login is held after its last browser left (closed, phone
// screen off): seconds, one of these (settings).
constexpr uint16_t LOGIN_HOLD_CHOICES[] = {15, 30, 60, 180, 300, 600, 1800};
constexpr uint16_t LOGIN_HOLD_DEFAULT   = 60;
inline bool loginHoldValid(int s) {
    for (uint16_t c : LOGIN_HOLD_CHOICES) if (c == s) return true;
    return false;
}
extern uint16_t loginHoldSec;

// Client mode: the timer's address. DHCP (default) or fixed. Addresses as
// IPAddress's uint32 (network byte order, as lwIP keeps them).
struct StaIpConfig {
    uint8_t  fixed = 0;
    uint32_t ip = 0, mask = 0, gw = 0, dns = 0;
};
extern StaIpConfig staIp;

struct ElrsSettings {
    bool     enabled   = false;
    uint8_t  transport = 1;       // 1 UART straight to the ESP-NOW bridge (default), 0 TCP (elrs-netpack XIAO)
    char     host[64]  = "auto";  // "auto" = find the netpack among AP clients
    uint16_t port      = ELRS_TCP_PORT;
    char     rdBind[33] = "";     // race director's goggles (optional)
    char     eventName[33] = "";
    osd::Options opt;
};

extern PilotRoster  roster[MAX_REGISTERED];
extern CalibConfig  rosterCal[MAX_REGISTERED];
extern PilotUid     rosterUid[MAX_REGISTERED];
extern int          rosterCount;
extern int          activePilots[MAX_ACTIVE];
extern Settings     settings;
extern RaceRules    raceRules;
extern ConnLimits   connLimits;
// Wait before the start sequence (Start button or the race director's
// switch), seconds; 0 = start at once. Its own NVS key.
constexpr uint16_t START_DELAY_MAX = 600;
extern bool         startDelayOn;    // wait before the start (settings switch)
extern uint16_t     startDelaySec;   // that wait, 1..START_DELAY_MAX s
// The Sense board's microphone (mic.h): start the race on a set number of
// sounds over the start threshold, clear a stopped race on three, and call a
// false start on a loud sound between ARM NOW and GO. Levels 0-100.
struct MicSettings {
    uint8_t  start      = 0;     // startCount threshold crossings while idle start the race
    uint8_t  startCount = 2;     // crossings in a row (1-9), each lasting startHoldMs
    uint8_t  startNow   = 0;     // 1: the signal itself is GO (no start delay, no countdown)
    uint8_t  clapClear  = 0;     // three crossings after a stop clear the race
    uint8_t  falseStart = 0;     // a loud sound in the countdown stops it
    uint8_t  startLvl   = 80;
    uint8_t  fsLvl      = 80;
    uint16_t startHoldMs = 100;  // how long the sound must last: start
    uint16_t fsHoldMs    = 100;  // and false start
};
constexpr uint16_t MIC_HOLD_CHOICES[] = {20, 60, 100, 200, 300, 500};
inline bool micHoldValid(int ms) {
    for (uint16_t c : MIC_HOLD_CHOICES) if (c == ms) return true;
    return false;
}
extern MicSettings micCfg;
extern ElrsSettings elrsCfg;
// Race director's TX switch: 0 toggle (on = start, off = stop), 1 push
// (each press starts or stops). Its own NVS key, so ElrsSettings' stored
// layout stays the same.
extern uint8_t      elrsRdSwitch;
extern String       adminPassword;
// RSSI recorded for the race, minutes of race time (5/10/30/60/120/180/240):
// the race stops when the record is full.
extern uint16_t     recMinutes;
inline bool recMinutesValid(int m) {
    return m == 5 || m == 10 || m == 30 || m == 60 || m == 120 || m == 180 || m == 240;
}
extern String       apSsid, apPass;     // host mode: our access point
extern uint8_t      netMode;            // NetMode (wifi_mgr.h), as saved
// The mode switch (optional, as the netpack's): D1 / GPIO2 to GND, read at
// start-up when netModeSw is on. Closed (ON) = host, open (OFF) = client.
// netModeNow: the mode this start runs in (the switch's, or netMode).
extern bool         netModeSw;
extern int8_t       netSwClosed;        // the switch at start-up: 1 closed, 0 open, -1 not read
extern uint8_t      netModeNow;
extern String       staSsid, staPass;   // client mode: the network being joined (chosen at boot)
// Client mode: up to STA_NETS networks. staAuto: join the strongest one in
// range; else staNets[staSel].
struct StaNet { String ssid, pass; };
extern StaNet       staNets[STA_NETS];
extern uint8_t      staSel;
extern uint8_t      staAuto;
extern uint8_t      apChannel;          // host mode: WiFi channel (AP_CHANNEL_MIN..MAX)
extern uint16_t     netFallbackSec;     // client mode: seconds without a link before the AP starts (15 s .. 10 min)
extern uint16_t     netRaceHoldSec;     // client mode, link lost during a race: seconds before the AP starts (0: never)

extern race::Core   raceCore;
extern bool         sdPresent;
extern bool         sdPollEnabled;

extern AsyncWebServer server;
extern AsyncWebSocket ws;
extern DNSServer      dnsServer;

// One recursive mutex for roster, settings and race state: they are touched
// from loop(), the async web server task and the ELRS task.
extern SemaphoreHandle_t gLock;
struct Guard {
    Guard()  { xSemaphoreTakeRecursive(gLock, portMAX_DELAY); }
    ~Guard() { xSemaphoreGiveRecursive(gLock); }
};

inline bool rosterValid(int ri) { return ri >= 0 && ri < rosterCount; }

// The ELRS UID of roster entry i: its stored UID, else from its bind phrase,
// else from its name (as vrxc_elrs). Caller holds gLock.
inline void rosterUidOf(int i, uint8_t uid[6]) {
    if (rosterUid[i].set) memcpy(uid, rosterUid[i].uid, 6);
    else msp::bindPhraseUid(roster[i].bind[0] ? roster[i].bind : roster[i].name, uid);
}
