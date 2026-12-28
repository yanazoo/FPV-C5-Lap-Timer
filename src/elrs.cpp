#include <ESPmDNS.h>
#include <WiFi.h>
#include <esp_netif.h>
#include <esp_wifi.h>
#include <lwip/sockets.h>
#include "elrs.h"
#include "data_model.h"
#include "msp_v2.h"
#include "wifi_mgr.h"
#include "race.h"
#include "pilot_link.h"
#include "auto_assign.h"
#include "event_log.h"

namespace {

enum class Ev : uint8_t { Config, Reconnect, Stage, Start, Lap, Position, Done, Stop, Clear, Announce, Test, LapEdit };

struct Event {
    Ev           kind;
    int8_t       slot;
    int16_t      position;
    int16_t      laps;
    uint32_t     value;
    uint32_t     at;      // millis() when posted: the OSD clock is set from
                          // this, not from when the task got round to it
    osd::LapInfo lap;
    char         text[41];
};

QueueHandle_t evQ;
WiFiClient    client;
msp::Parser   parser;
bool          uartOpen = false;
bool          readBridge();   // below: the bridge's frames, from the UART or the netpack

// Diagnostics for the race director's switch (status and the log tab).
// Bytes from the UART bridge lost because its receive buffer was full (the
// UART's event task counts them): a switch frame among them is gone.
volatile uint32_t uartRxLost = 0;
uint32_t uartRxLostLogged = 0;
// Switch frames dropped because the bridge doesn't filter for the RD and
// was on a pilot's UID (OSD going out) when the frame came.
volatile uint32_t rdIgnored = 0;
// Every switch frame that reached the timer (taken or not), its time and
// state: at a meeting, flip the switch and see if the timer heard it.
volatile uint32_t rdHeard = 0;
volatile uint32_t rdHeardAt = 0;
volatile uint8_t  rdHeardState = 0;
uint32_t rdIgnoredLogged = 0;
uint32_t rdIgnoredLogAt = 0;

// Snapshot of the settings the task works with (copied under gLock).
bool     enabled = false;
uint8_t  transport = 0;
char     host[64] = "auto";
uint16_t port = ELRS_TCP_PORT;

uint32_t  lastAttempt = 0;
const uint32_t ELRS_RETRY_MS = 2000;   // between attempts to reach the netpack
IPAddress lastGood;
volatile uint32_t netpackAddr = 0;   // lastGood, for the web task

// Race director: the bridge only hears what is sent to the MAC it has at
// the moment, and a TX backpack sends its DVR-record switch to the
// bind-phrase UID. So once a round of OSD bursts is done, the bridge is
// switched to the race director's UID and left there while idle, where it
// can hear the RD's switch (the way a RotorHazard timer's own backpack,
// bound to the RD's phrase, does).
bool    rdValid = false;
uint8_t rdUid[6];
bool    rdListenDue = false;   // OSD went out since the bridge last listened
bool    rdListening = false;   // the bridge is on the RD's UID right now
uint32_t rdListenAt = 0;       // when the bridge was last pointed at the RD
// The bridge said it passes on only frames from the RD's UID (MSP
// kBridgeSetListen answered). Then a switch frame is the RD's whenever it
// arrives: over netpack it can take tens of ms to come back, by which time
// the next OSD burst has already moved the bridge to a pilot's UID.
bool    bridgeFilter = false;
// Pacing (bridge v2.3.11+, on the UART or behind the netpack: kBridgeCapSync
// in its kBridgeSetListen answer): each pilot's burst ends with kBridgeSync,
// answered once it has gone out over the radio. On a busy channel (a meeting
// with 20 radios on) the bridge takes longer for a burst than the UART: sent
// on regardless, the OSD piled up in the netpack and the bridge until its
// buffer overflowed, and rows were lost or shown to the wrong pilot. Now the
// bridge has the burst it is sending and the next one; the others wait here,
// where a new lap can still go first.
const uint8_t  kSyncAhead = 2;
const uint32_t SYNC_WAIT_MS = 500;   // no answer for this long: go on without it
bool     bridgeSync = false;
bool     bridgeAnswersRd = false;    // kBridgeCapRdAnswer
uint8_t  syncSent = 0, syncSeen = 0;
uint8_t  syncMissed = 0;             // answers that didn't come, in a row
bool     syncLost = false;           // it paced, and stopped answering
// Just connected, the OSD waits until the bridge has said whether it paces, at
// most CAPS_WAIT_MS (an older bridge, or none). Sent at once, all that was due
// in a race got into the netpack ahead of the question, and the bridge's
// buffer overflowed before its answer came.
const uint32_t CAPS_WAIT_MS = 1000;
bool     capsWait = false;
uint32_t capsWaitAt = 0;
// Behind the netpack the WiFi's delays come on top, and with two bursts ahead
// the bridge ran dry each time: fewer bursts went out. So with a burst the
// netpack is asked for its version (it answers by itself, once the burst is
// through its UART), and for every kLateBurstMs that the answer is late, one
// more burst may go ahead, for a while after it as well: the next delay then
// finds enough of them in the bridge.
const uint32_t kLateBurstMs = 35;    // what a burst takes on the UART
const uint32_t kLateMaxMs   = 450;   // 14 bursts: they fit the bridge's buffer (8 KB)
bool     echoAsked = false;          // the netpack hasn't answered yet
uint32_t echoDue = 0;                // when it should have, had the WiFi taken no time
uint32_t wifiLate = 0;               // how late it was lately [ms]
// The bridge answered kBridgeLinkWatch: it reports pilots' radio links. It
// answers every request (one each LISTEN_CFG_MS), so an answer older than
// WATCH_ACK_MS means the bridge is gone (a UART bridge unplugged or
// rebooting says nothing else).
volatile bool     bridgeLinkWatch = false;
volatile uint32_t watchAckAt = 0;
// A bridge older than v2.11 doesn't answer the watch and passes it on over
// ESP-NOW like any MSP: after 3 unanswered requests, ask once a minute.
uint8_t  watchTries = 0;
uint32_t watchTryAt = 0;
const uint32_t WATCH_RETRY_MS = 60000;
const uint32_t    WATCH_ACK_MS = 12000;
bool     listenCfgDue = false;
uint32_t listenCfgAt = 0;
const uint32_t RD_RELISTEN_MS = 2000;   // idle: point the bridge at the RD again
const uint32_t LISTEN_CFG_MS  = 5000;   // resend the filter (a rebooted bridge)
const uint32_t LISTEN_LOST_MS = 1000;   // the same while syncLost
uint32_t uartParkAt = 0;
bool     uartMode = false;   // the UART bridge is the selected transport

portMUX_TYPE stMux = portMUX_INITIALIZER_UNLOCKED;
ElrsStatus   st = {};
char         lostWhy[24] = "";   // why the netpack connection ended (event log)

// The netpack holds its next frame back until this side has acknowledged the
// last one (Nagle's algorithm), and lwIP sends the acknowledgement along with
// the next data, or up to 0.25 s later: the race director's switch and the
// bridge's answers (pacing, above) came that late. So after a frame from
// there, with nothing else to send, a single 0 takes it along; the netpack's
// MSP parser skips it (a frame starts with '$').
bool ackDue = false;
void ackNetpack() {
    if (!ackDue) return;
    ackDue = false;
    int fd = client.fd();
    const uint8_t skip = 0;
    if (transport != 1 && fd >= 0) send(fd, &skip, 1, MSG_DONTWAIT);
}

// Send over TCP without giving up the connection when lwIP is short of
// buffers. WiFiClient::write() closes the socket on any error but EAGAIN,
// and ENOMEM (the send queue full of small segments) is what a burst of OSD
// frames used to hit during a race: the netpack connection dropped and came
// back every few seconds. Here a full queue is waited out (up to 1 s, then
// the rest of this burst is dropped and the connection kept).
bool tcpSend(const uint8_t* d, size_t n) {
    int fd = client.fd();
    if (fd < 0) return false;
    uint32_t start = millis();
    while (n) {
        int r = send(fd, d, n, MSG_DONTWAIT);
        if (r > 0) {
            ackDue = false;   // went along
            d += r;
            n -= (size_t)r;
            continue;
        }
        if (r < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != ENOMEM) {
            snprintf(lostWhy, sizeof lostWhy, "送信 %d", errno);
            Serial.printf("[ELRS] netpack send error %d\n", errno);
            client.stop();
            return false;
        }
        if (millis() - start > 1000) return false;
        vTaskDelay(pdMS_TO_TICKS(2));
    }
    return true;
}

// Frames are collected and sent once per burst: one TCP segment instead of
// a dozen tiny ones (or one UART write).
struct TransportOut : osd::Output {
    uint8_t buf[1536];
    size_t  len = 0;

    void write(const uint8_t* d, size_t n) override {
        if (!enabled) return;
        rdListenDue = true;
        rdListening = false;
        if (len + n > sizeof buf) flush();
        if (n > sizeof buf) return;
        memcpy(buf + len, d, n);
        len += n;
    }
    void flush() {
        if (!len) return;
        size_t n = len;
        len = 0;
        if (transport == 1) {
            if (!uartOpen) return;
            Serial2.write(buf, n);
        } else if (!client.connected() || !tcpSend(buf, n)) {
            return;
        }
        portENTER_CRITICAL(&stMux);
        st.bytesSent += n;
        portEXIT_CRITICAL(&stMux);
    }
    // One recipient's burst: send it, and let the bridge switch UID (it
    // re-inits ESP-NOW on a new UID) before the next one arrives.
    // The bridge's frames are read during the wait: with every pilot on
    // OSD (a race meeting), a round of bursts is over 100 ms, and the race
    // director's switch must not sit in (or overflow) the UART buffer.
    void burstDone() override {
        if (bridgeSync) {
            waitForBridge();
            return;
        }
        flush();
        uint32_t t0 = millis();
        do {
            readBridge();
            ackNetpack();
            vTaskDelay(pdMS_TO_TICKS(3));
        } while (millis() - t0 < 15);
    }
    // The bridge paces: go on when fewer than kSyncAhead bursts are there.
    void waitForBridge() {
        uint8_t f[msp::kMaxFrame];
        syncSent++;
        size_t n = msp::encode(msp::kBridgeSync, &syncSent, 1, f, sizeof f);
        write(f, n);
        uint32_t t0 = millis();
        if (transport != 1) {
            if ((int32_t)(relayedAt - t0) < 0) relayedAt = t0;
            relayedAt += len * 1000 / (ELRS_UART_BAUD / 10);
            if (!echoAsked) {
                n = msp::encode(msp::kElrsGetBackpackVersion, nullptr, 0, f, sizeof f);
                write(f, n);
                echoAsked = true;
                echoDue = relayedAt;
            }
            if (wifiLate) wifiLate--;
        }
        flush();
        do {
            vTaskDelay(pdMS_TO_TICKS(2));
            if (!readBridge()) break;   // the netpack is gone: nobody will answer
            if ((uint8_t)(syncSent - syncSeen) < kSyncAhead + lateBursts()) return;
            ackNetpack();
        } while (millis() - t0 < SYNC_WAIT_MS);
        // Unplugged, rebooting, or an answer got lost: don't hold up the
        // others, one burst goes ahead. After a few, back to the fixed wait
        // until it answers again (kBridgeSetListen, every LISTEN_LOST_MS). Not
        // when the netpack doesn't answer either: that is the WiFi, and OSD
        // sent without pacing would pile up behind it.
        syncSeen++;
        if (echoAsked || ++syncMissed < 3) return;
        bridgeSync = false;
        syncLost = true;
        Serial.println("[ELRS] no answer from the bridge: OSD pacing off");
    }
    // More of them for the WiFi's delays (wifiLate).
    uint32_t relayedAt = 0;   // when the netpack is through with all of them
    uint32_t lateBursts() {
        if (transport == 1) return 0;
        int32_t late = echoAsked ? (int32_t)(millis() - echoDue) : 0;
        if (late > (int32_t)kLateMaxMs) late = kLateMaxMs;
        if (late > (int32_t)wifiLate) wifiLate = late;
        return wifiLate / kLateBurstMs;
    }
};

TransportOut out;
osd::Engine  engine(out);

void setStatus(bool connected, const char* peer) {
    portENTER_CRITICAL(&stMux);
    st.connected = connected;
    snprintf(st.peer, sizeof st.peer, "%s", peer);
    if (!connected) st.version[0] = '\0';
    portEXIT_CRITICAL(&stMux);
}

void post(const Event& e) {
    if (evQ) xQueueSend(evQ, &e, 0);
}

Event ev(Ev k, int slot = -1) {
    Event e = {};
    e.kind = k;
    e.slot = (int8_t)slot;
    e.at = millis();
    return e;
}

void refreshConfig() {
    Guard g;
    enabled = elrsCfg.enabled;
    transport = elrsCfg.transport;
    snprintf(host, sizeof host, "%s", elrsCfg.host);
    port = elrsCfg.port ? elrsCfg.port : ELRS_TCP_PORT;
    engine.options() = elrsCfg.opt;
    uint8_t uid[6];
    for (int s = 0; s < MAX_ACTIVE; s++) {
        int ri = activePilots[s];
        bool on = enabled && rosterValid(ri) && roster[ri].osd;
        if (on) rosterUidOf(ri, uid);
        engine.setRecipient(s, on, uid);
    }
    bool rd = enabled && elrsCfg.rdBind[0];
    if (rd) msp::bindPhraseUid(elrsCfg.rdBind, uid);
    engine.setRecipient(osd::kRd, rd, uid);
    rdValid = rd;
    if (rd) memcpy(rdUid, uid, 6);
    rdListenDue = rd;
    listenCfgDue = true;   // the RD's UID may have changed
}

// Point the bridge at the race director's UID (see rdValid). Also again
// every RD_RELISTEN_MS while idle: a bridge that was rebooted or powered up
// after the timer would otherwise stay deaf to the switch until the next OSD.
// And tell the bridge to pass on only frames from the RD (kBridgeSetListen).
void listenForRd(uint32_t now) {
    if (!st.connected) return;
    if (listenCfgDue || now - listenCfgAt >= (syncLost ? LISTEN_LOST_MS : LISTEN_CFG_MS)) {
        uint8_t f[msp::kMaxFrame];
        size_t n = msp::encode(msp::kBridgeSetListen, rdUid, rdValid ? 6 : 0, f, sizeof f);
        out.write(f, n);
        out.flush();
        // And keep the bridge watching for pilots' radio links (it stops by
        // itself 20 s after the last request).
        if (bridgeLinkWatch || watchTries < 3 || now - watchTryAt >= WATCH_RETRY_MS) {
            uint8_t on = 1;
            n = msp::encode(msp::kBridgeLinkWatch, &on, 1, f, sizeof f);
            out.write(f, n);
            out.flush();
            if (!bridgeLinkWatch && watchTries < 255) watchTries++;
            watchTryAt = now;
        }
        listenCfgDue = false;
        listenCfgAt = now;
        rdListenDue = rdValid;   // write() cleared listening; point it back
    }
    if (rdValid && rdListening && now - rdListenAt >= RD_RELISTEN_MS) rdListenDue = true;
    if (!rdValid || !rdListenDue) return;
    uint8_t p[7] = {0x01};
    memcpy(p + 1, rdUid, 6);
    uint8_t f[msp::kMaxFrame];
    size_t n = msp::encode(msp::kElrsSetSendUid, p, sizeof p, f, sizeof f);
    out.write(f, n);
    out.flush();
    rdListenDue = false;
    rdListening = true;
    rdListenAt = now;
}

// A linked radio whose VTX setting is not known yet (the timer started after
// the pilot's radio linked): ask its backpack to send it again, as the
// goggles' backpack does at power-up. From the pilot's UID (the backpack
// takes requests only from there); the answer goes to that UID, where the
// bridge's link watch hears it. Between races only, once a second at most.
uint32_t vtxAskAt = 0;
void askVtx(uint32_t now) {
    if (!st.connected || !elrsLinkWatch() || now - vtxAskAt < 1000 || raceActive()) return;
    vtxAskAt = now;
    {
        Guard g;
        if (raceCore.running() || raceCore.paused()) return;
    }
    uint8_t uid[6];
    if (!pilotVtxWanted(uid, now)) return;
    uint8_t p[7] = {0x01};
    memcpy(p + 1, uid, 6);
    uint8_t f[msp::kMaxFrame];
    size_t n = msp::encode(msp::kElrsSetSendUid, p, sizeof p, f, sizeof f);
    out.write(f, n);
    n = msp::encode(msp::kElrsReqVtxPkt, nullptr, 0, f, sizeof f);
    out.write(f, n);
    // Back to the bind-phrase UID, as every OSD burst ends: the bridge sends
    // the request (under the pilot's UID) when its UID changes.
    p[0] = 0x00;
    n = msp::encode(msp::kElrsSetSendUid, p, 1, f, sizeof f);
    out.write(f, n);
    out.burstDone();   // write() set rdListenDue: the bridge goes back to the RD next
}

// A bridge wired to the UART while the netpack (WiFi) is selected: park it,
// so it doesn't sit on the RD's or a pilot's UID next to the netpack's own
// bridge, and passes nothing on (it would hear every broadcast OSD). Every
// LISTEN_CFG_MS, in case it reboots. Its output is read and dropped.
const uint8_t kParkUid[6] = {0x02, 0x00, 0x46, 0x43, 0x35, 0x4C};   // locally administered
void parkUartBridge(uint32_t now) {
    if (!uartOpen) {
        Serial2.setRxBufferSize(1024);
        Serial2.begin(ELRS_UART_BAUD, SERIAL_8N1, ELRS_UART_RX_PIN, ELRS_UART_TX_PIN);
        uartOpen = true;
        uartParkAt = now - LISTEN_CFG_MS;
    }
    while (Serial2.available()) Serial2.read();
    if (now - uartParkAt < LISTEN_CFG_MS) return;
    uartParkAt = now;
    uint8_t f[msp::kMaxFrame];
    size_t n = msp::encode(msp::kBridgeSetListen, kParkUid, 6, f, sizeof f);
    Serial2.write(f, n);
    uint8_t p[7] = {0x01};
    memcpy(p + 1, kParkUid, 6);
    n = msp::encode(msp::kElrsSetSendUid, p, sizeof p, f, sizeof f);
    Serial2.write(f, n);
}

// A frame from the bridge / netpack: the backpack version, or the race
// director's TX switch.
void onFrame() {
    if (parser.function() == msp::kElrsGetBackpackVersion && parser.size() >= 2) {
        portENTER_CRITICAL(&stMux);
        snprintf(st.version, sizeof st.version, "%u.%u", parser.payload()[0], parser.payload()[1]);
        portEXIT_CRITICAL(&stMux);
        echoAsked = false;
    } else if (parser.function() == msp::kBridgeSetListen) {
        bool on = parser.size() >= 1 && parser.payload()[0] == 1;
        if (on != bridgeFilter) Serial.printf("[ELRS] bridge listen filter %s\n", on ? "on" : "off");
        bridgeFilter = on;
        bool sync = parser.size() >= 2 && (parser.payload()[1] & msp::kBridgeCapSync);
        if (sync && !bridgeSync) syncSeen = syncSent, syncMissed = 0;
        syncLost = capsWait = false;
        if (sync != bridgeSync) Serial.printf("[ELRS] bridge OSD pacing %s\n", sync ? "on" : "off");
        bridgeSync = sync;
        bool ans = parser.size() >= 2 && (parser.payload()[1] & msp::kBridgeCapRdAnswer);
        if (ans != bridgeAnswersRd) Serial.printf("[ELRS] bridge answers the RD's radio %s\n", ans ? "all the time" : "between the OSD only");
        bridgeAnswersRd = ans;
    } else if (parser.function() == msp::kBridgeSync && parser.size() >= 1) {
        syncSeen = parser.payload()[0];
        syncMissed = 0;
    } else if (parser.function() == msp::kBridgeLinkWatch) {
        bool on = parser.size() >= 1 && parser.payload()[0] == 1;
        if (on != bridgeLinkWatch) Serial.printf("[ELRS] bridge link watch %s\n", on ? "on" : "off");
        bridgeLinkWatch = on;
        watchAckAt = millis();
        watchTries = 0;
    } else if (parser.function() == msp::kBridgeLinkReport && parser.size() >= 8) {
        pilotLinkReport(parser.payload(), parser.payload()[6]);
    } else if (parser.function() == msp::kBridgeVtxReport && parser.size() >= 8) {
        const uint8_t* p = parser.payload();
        pilotVtxReport(p, autoassign::vtxConfigMhz(p[6], p[7]));
    } else if (parser.function() == msp::kElrsBackpackSetRecordingState && parser.size() >= 1) {
        rdHeardState = parser.payload()[0] ? 1 : 0;
        rdHeardAt = millis();
        rdHeard = rdHeard + 1;
        // A filtering bridge passes on only the RD's frames. An older one
        // passes on everything it hears: then only while it is on the RD's
        // UID, since on a pilot's UID it would hear that pilot's DVR switch.
        if (rdValid && (bridgeFilter || rdListening)) raceDirectorSwitch(parser.payload()[0]);
        else if (rdValid) rdIgnored = rdIgnored + 1;   // see noteRdTrouble()
    }
}

// All that has come in from the bridge, over the UART or through the netpack.
// false: there is no way to it (the netpack's connection is gone).
bool readBridge() {
    if (transport == 1) {
        if (!uartOpen) return false;
        while (Serial2.available())
            if (parser.feed((uint8_t)Serial2.read())) onFrame();
        return true;
    }
    if (!client.connected()) return false;
    while (client.available()) {
        ackDue = true;
        if (parser.feed((uint8_t)client.read())) onFrame();
    }
    return true;
}

// What went wrong for the switch, to the serial log and the log tab (at
// most once every 10 s each).
void noteRdTrouble(uint32_t now) {
    uint32_t lost = uartRxLost;
    if (lost != uartRxLostLogged) {
        uartRxLostLogged = lost;
        Serial.printf("[ELRS] UART receive buffer full %lu time(s): frames from the bridge lost\n", (unsigned long)lost);
        char d[48];
        snprintf(d, sizeof d, "ブリッジ受信あふれ %lu回", (unsigned long)lost);
        logEvent(LOG_S3, LOG_WARN, d);
    }
    uint32_t ign = rdIgnored;
    if (ign != rdIgnoredLogged && now - rdIgnoredLogAt >= 10000) {
        rdIgnoredLogged = ign;
        rdIgnoredLogAt = now;
        Serial.printf("[RD] %lu switch frame(s) ignored: the bridge doesn't filter for the RD "
                      "and was on a pilot's UID (update the bridge)\n", (unsigned long)ign);
        char d[48];
        snprintf(d, sizeof d, "RDスイッチ無視 %lu回 ブリッジ要更新", (unsigned long)ign);
        logEvent(LOG_S3, LOG_WARN, d);
    }
}

// What was known of the bridge is of the connection before.
void forgetBridge() {
    bridgeFilter = false;
    bridgeSync = false;
    syncLost = false;
    bridgeAnswersRd = false;
    bridgeLinkWatch = false;
    watchTries = 0;
}

// Connected: what it can do is asked first of all (listenForRd()).
void askBridge() {
    forgetBridge();
    rdListenDue = rdValid;
    listenCfgDue = true;
    capsWait = true;
    capsWaitAt = millis();
}

void disconnect() {
    if (client.connected()) client.stop();
    if (uartOpen) Serial2.end(), uartOpen = false;
    uartMode = false;
    forgetBridge();
    setStatus(false, "");
}

// timeoutMs: 1.5 s for the netpack's own address (a weak link may need the
// SYN sent again; 400 ms gave up on a netpack that was there), 400 ms when
// trying every device on the timer's access point (phones refuse at once).
bool tryConnect(IPAddress ip, int timeoutMs = 1500) {
    if (!client.connect(ip, port, timeoutMs)) return false;
    client.setNoDelay(true);
    // TCP keepalive (10 s idle, 4 probes 3 s apart, ~22 s): a netpack gone
    // without a word is noticed and the connection made again. Not
    // shorter: on a weak link a few lost probes dropped a good connection
    // (the timer sends something every 5 s anyway; the WiFi link itself
    // going is seen at once, netLinkEpoch()).
    int fd = client.fd(), on = 1, idle = 10, intvl = 3, cnt = 4;
    setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &on, sizeof on);
    setsockopt(fd, IPPROTO_TCP, TCP_KEEPIDLE, &idle, sizeof idle);
    setsockopt(fd, IPPROTO_TCP, TCP_KEEPINTVL, &intvl, sizeof intvl);
    setsockopt(fd, IPPROTO_TCP, TCP_KEEPCNT, &cnt, sizeof cnt);
    lastGood = ip;
    netpackAddr = (uint32_t)ip;
    char peer[40];
    snprintf(peer, sizeof peer, "%s:%u", ip.toString().c_str(), port);
    lostWhy[0] = '\0';
    setStatus(true, peer);
    askBridge();
    echoAsked = false;
    wifiLate = 0;
    Serial.printf("[ELRS] connected to elrs-netpack %s\n", peer);
    uint8_t f[msp::kMaxFrame];
    size_t n = msp::encode(msp::kElrsGetBackpackVersion, nullptr, 0, f, sizeof f);
    client.write(f, n);
    return true;
}

// "auto": the netpack's XIAO is one of this AP's DHCP clients; try each on
// the netpack port (phones refuse at once). The last good address first.
bool connectAuto() {
    if (!(lastGood == IPAddress()) && tryConnect(lastGood)) return true;
    if (!netIsAp()) {
        // Client mode: the netpack is on the same network; it advertises mDNS.
        IPAddress ip = MDNS.queryHost("elrs-netpack", 1000);
        return !(ip == IPAddress()) && tryConnect(ip);
    }
    wifi_sta_list_t sl;
    if (esp_wifi_ap_get_sta_list(&sl) != ESP_OK || sl.num == 0) return false;
    esp_netif_pair_mac_ip_t pairs[ESP_WIFI_MAX_CONN_NUM] = {};
    int n = sl.num < ESP_WIFI_MAX_CONN_NUM ? sl.num : ESP_WIFI_MAX_CONN_NUM;
    for (int i = 0; i < n; i++) memcpy(pairs[i].mac, sl.sta[i].mac, 6);
    esp_netif_t* ap = esp_netif_get_handle_from_ifkey("WIFI_AP_DEF");
    if (!ap || esp_netif_dhcps_get_clients_by_mac(ap, n, pairs) != ESP_OK) return false;
    for (int i = 0; i < n; i++) {
        IPAddress ip(pairs[i].ip.addr);
        if (ip == IPAddress() || ip == lastGood) continue;
        if (tryConnect(ip, 400)) return true;
    }
    return false;
}

bool connectHost() {
    IPAddress ip;
    if (ip.fromString(host)) return tryConnect(ip);
    String name(host);
    if (name.endsWith(".local")) name.remove(name.length() - 6);
    ip = MDNS.queryHost(name, 1000);
    if (ip == IPAddress() && WiFi.hostByName(host, ip) != 1) return false;
    return tryConnect(ip);
}

void serviceTransport(uint32_t now) {
    if (!enabled) {
        if (st.connected || uartOpen) disconnect();
        return;
    }
    if (transport == 1) {   // UART straight to the netpack ESP-NOW bridge
        if (client.connected()) client.stop();
        if (!uartOpen) {
            // 4 KB: ~0.35 s of the bridge at full rate (1 KB overflowed
            // while the web server kept this task waiting at a meeting).
            Serial2.setRxBufferSize(4096);
            Serial2.onReceiveError([](hardwareSerial_error_t e) {
                if (e == UART_BUFFER_FULL_ERROR || e == UART_FIFO_OVF_ERROR) uartRxLost = uartRxLost + 1;
            });
            Serial2.begin(ELRS_UART_BAUD, SERIAL_8N1, ELRS_UART_RX_PIN, ELRS_UART_TX_PIN);
            uartOpen = true;
        }
        if (!uartMode) {   // just opened, or switched over from the netpack
            uartMode = true;
            setStatus(true, "UART");
            askBridge();
            out.len = 0;
        }
        readBridge();
        noteRdTrouble(now);
        return;
    }
    if (uartMode) {   // switched over from the UART bridge: park it now
        uartMode = false;
        setStatus(false, "");
        uartParkAt = now - LISTEN_CFG_MS;
    }
    parkUartBridge(now);
    // The WiFi link went or came back (client mode): the connection from
    // before is dead; the netpack (host mode) dropped it when the timer
    // left its WiFi. Make it again at once rather than finding out at the
    // next write and waiting for the retry.
    static uint32_t epoch = 0;
    uint32_t e = netLinkEpoch();
    if (e != epoch) {
        epoch = e;
        if (client.connected() || st.connected) {
            Serial.println("[ELRS] WiFi link changed: netpack connection made again");
            client.stop();
            strlcpy(lostWhy, "WiFi", sizeof lostWhy);
            setStatus(false, "");
        }
        lastAttempt = now - ELRS_RETRY_MS;
    }
    if (!client.connected()) {
        if (st.connected) {
            Serial.println("[ELRS] netpack connection lost");
            client.stop();
            if (!lostWhy[0]) strlcpy(lostWhy, "相手側", sizeof lostWhy);
            setStatus(false, "");
        }
        // No WiFi link (client mode, rejoining): nothing to try, and a
        // name lookup would hold this task (the OSD) for a second.
        if (!netUp() || now - lastAttempt < ELRS_RETRY_MS) return;
        lastAttempt = now;
        if (strcmp(host, "auto") == 0 || !host[0]) connectAuto();
        else connectHost();
        return;
    }
    readBridge();
}

void handle(const Event& e, uint32_t now) {
    switch (e.kind) {
    case Ev::Config:    refreshConfig(); break;
    case Ev::Reconnect: refreshConfig(); disconnect(); lastAttempt = now - ELRS_RETRY_MS; break;
    // Stage: 3-2-1 on the race clock row, with the browsers' countdown.
    case Ev::Stage:     engine.onRaceStage(now, e.text, 3); break;
    // The race has been running since e.at: start the clock that far in.
    case Ev::Start:     engine.onRaceStart(now, e.value + (now - e.at), (uint16_t)e.laps, e.position != 0); break;
    case Ev::Lap:       engine.onLap(now, e.slot, e.lap); break;
    case Ev::Position:  engine.onPosition(now, e.slot, e.laps, e.position); break;
    case Ev::Done:      engine.onPilotDone(now, e.slot, e.position, e.value); break;
    case Ev::Stop:      engine.onRaceStop(now, (int32_t)e.value); break;
    case Ev::Clear:     engine.onLapsClear(now); break;
    case Ev::Announce:  engine.onAnnounce(now, e.text); break;
    case Ev::Test:      engine.test(now, e.slot); break;
    case Ev::LapEdit:   engine.onLapEdit(now, e.slot, e.laps, e.position, e.value, e.lap.holeshot); break;
    }
}

void elrsTask(void*) {
    refreshConfig();
    bool     more = false;    // OSD that is due already still has to go out
    uint32_t idleAt = 0;
    for (;;) {
        serviceTransport(millis());
        // Sleep until an event arrives (a lap goes out at once) or 20 ms
        // pass (race clock, delayed clears, transport).
        Event e;
        if (xQueueReceive(evQ, &e, more ? 0 : pdMS_TO_TICKS(20)) == pdTRUE) {
            do handle(e, millis());
            while (xQueueReceive(evQ, &e, 0) == pdTRUE);
        }
        // A bridge that paces: one pilot's burst at a time. A round of the
        // race clock and of the repeats takes most of a second on a busy
        // channel, and a lap that comes in meanwhile goes out next, not after
        // it. Any other: all that is due.
        if (capsWait && millis() - capsWaitAt >= CAPS_WAIT_MS) capsWait = false;
        if (capsWait) more = false;
        else if (bridgeSync) more = engine.step(millis());
        else engine.tick(millis()), more = false;
        if (!more || millis() - idleAt >= 1000) {   // at least once a second
            idleAt = millis();
            askVtx(idleAt);
            listenForRd(idleAt);
        }
        out.flush();
        ackNetpack();
    }
}

}  // namespace

void elrsBegin() {
    evQ = xQueueCreate(48, sizeof(Event));
    xTaskCreatePinnedToCore(elrsTask, "elrs", 6144, nullptr, 2, nullptr, 0);
}

void elrsConfigChanged() { post(ev(Ev::Config)); }

bool elrsWantsNetpack() { return enabled && transport == 0 && !elrsStatus().connected; }
uint32_t elrsNetpackIp() { return netpackAddr; }
const char* elrsLostWhy() { return lostWhy[0] ? lostWhy : "設定"; }
void elrsReconnect()     { post(ev(Ev::Reconnect)); }

void elrsRaceStage() {
    Event e = ev(Ev::Stage);
    {
        Guard g;
        snprintf(e.text, sizeof e.text, "%s", elrsCfg.eventName);
    }
    post(e);
}

void elrsRaceStart(uint32_t elapsedMs, uint32_t countdownSec, bool resumed, uint32_t at) {
    Event e = ev(Ev::Start);
    e.value = elapsedMs;
    e.at = at;   // the race clock had run elapsedMs at this time
    e.laps = (int16_t)countdownSec;   // timed race length (<= 1800 s)
    e.position = resumed ? 1 : 0;
    post(e);
}

void elrsLap(int slot, const osd::LapInfo& lap) {
    Event e = ev(Ev::Lap, slot);
    e.lap = lap;
    post(e);
}

void elrsPosition(int slot, int laps, int position) {
    Event e = ev(Ev::Position, slot);
    e.laps = (int16_t)laps;
    e.position = (int16_t)position;
    post(e);
}

void elrsPilotDone(int slot, int position, uint32_t totalMs) {
    Event e = ev(Ev::Done, slot);
    e.position = (int16_t)position;
    e.value = totalMs;
    post(e);
}

void elrsRaceStop(uint32_t elapsedMs) {
    Event e = ev(Ev::Stop);
    e.value = elapsedMs;
    post(e);
}
void elrsLapsClear() { post(ev(Ev::Clear)); }

void elrsAnnounce(const char* text) {
    Event e = ev(Ev::Announce);
    snprintf(e.text, sizeof e.text, "%s", text);
    post(e);
}

void elrsTest(int slot) { post(ev(Ev::Test, slot)); }

void elrsLapEdit(int slot, int laps, int position, uint32_t bestMs, bool finished) {
    Event e = ev(Ev::LapEdit, slot);
    e.laps = (int16_t)laps;
    e.position = (int16_t)position;
    e.value = bestMs;
    e.lap.holeshot = finished;   // "still finished"
    post(e);
}

// The answer's time first, then the clock: from another task, an answer
// that came in between would otherwise be "in the future" (a huge age).
ElrsRdDiag elrsRdDiag() {
    ElrsRdDiag d;
    d.filter = bridgeFilter;
    d.ignored = rdIgnored;
    d.uartLost = uartRxLost;
    uint32_t at = rdHeardAt;   // before millis(): never "in the future"
    d.heard = rdHeard;
    d.heardAgoMs = d.heard ? millis() - at : 0;
    d.heardOn = rdHeardState != 0;
    d.pace = bridgeSync;
    d.answers = !rdValid || !bridgeFilter ? -1 : bridgeAnswersRd ? 1 : bridgeSync ? 2 : 0;
    return d;
}

bool elrsLinkWatch() {
    uint32_t at = watchAckAt;
    return enabled && bridgeLinkWatch && millis() - at < WATCH_ACK_MS;
}

ElrsStatus elrsStatus() {
    portENTER_CRITICAL(&stMux);
    ElrsStatus s = st;
    portEXIT_CRITICAL(&stMux);
    return s;
}
