#include "notify.h"
#include "event_log.h"
#include <Preferences.h>
#include "c5_link.h"
#include "config.h"
#include "data_model.h"
#include "elrs.h"
#include "race.h"
#include "sys_diag.h"
#include "wifi_mgr.h"

namespace {

constexpr int BUZZER_PIN = 6;   // D5: buzzer +, − to GND
constexpr int LED_PIN    = 1;   // D0: notification LED
constexpr int VBAT_PIN   = 3;   // D2: battery through a divider (ADC1)

// Events, one bit each in the buzzer and LED masks.
enum : uint8_t { EV_START = 1, EV_WIFI = 2, EV_C5 = 4, EV_NETPACK = 8, EV_BATTERY = 16, EV_GATE = 32 };
constexpr uint8_t EV_ALL  = 63;
constexpr uint8_t EV_TEST = 0xFF;   // the test button: the parts that are on, whatever the events

// Settings (NVS "notify").
bool    buzzerOn = true, ledOn = true;   // the parts as a whole
uint8_t evBuz = EV_ALL, evLed = EV_ALL;  // which events use them
bool    vbatOn = false;                  // measure the battery (off: nothing on D2)
float   vbatRatio = 2.0f;                // divider: battery = pin voltage × this
float   vbatAlarmV = 3.5f;               // alarm below this (0: no alarm)

float    vbat = 0;          // the battery, V (0: not measured)
bool     vbatLow = false;   // below the alarm voltage
uint32_t vbatAt = 0, vbatBeepAt = 0;

bool buzFor(uint8_t ev) { return buzzerOn && (ev == EV_TEST || (evBuz & ev)); }
bool ledFor(uint8_t ev) { return ledOn && (ev == EV_TEST || (evLed & ev)); }

void buzz(bool on) { digitalWrite(BUZZER_PIN, on ? HIGH : LOW); }
int  ledDuty = -1;   // the last duty written (the LED is updated every loop)
void led(uint8_t duty) {
    if (duty == ledDuty) return;
    ledDuty = duty;
    analogWrite(LED_PIN, duty);
}

// ── Beeps: never blocking; one asked for while another sounds waits ──────
struct Beep { uint8_t pulses; uint16_t onMs, gapMs; bool buz, led, gate; };
struct {
    bool     active = false, phaseOn = false, buz = false, led = false, gate = false;
    uint8_t  left = 0;
    uint16_t onMs = 0, gapMs = 0;
    uint32_t at = 0;
} cur;
constexpr uint16_t BETWEEN_MS = 250;   // pause between two queued beeps
Beep     queue[4];
uint8_t  queued = 0;
uint32_t nextAt = 0;

void phase(bool on) {
    if (cur.buz) buzz(on);
    if (cur.led) led(on ? 255 : 0);
}

void play(const Beep& b) {
    if (cur.active) { buzz(false); led(0); }   // a gate beep cutting the last gate beep
    cur.active = true;
    cur.phaseOn = true;
    cur.left = b.pulses;
    cur.onMs = b.onMs;
    cur.gapMs = b.gapMs;
    cur.buz = b.buz;
    cur.led = b.led;
    cur.gate = b.gate;
    cur.at = millis();
    phase(true);
}

void beep(uint8_t ev, uint8_t pulses, uint16_t onMs, uint16_t gapMs) {
    Beep b{pulses, onMs, gapMs, buzFor(ev), ledFor(ev), ev == EV_GATE};
    if (!b.buz && !b.led) return;
    if (b.gate) {   // now, or not at all (a late gate beep would mislead)
        if (!cur.active || cur.gate) play(b);
        return;
    }
    if (!cur.active && !queued && (int32_t)(millis() - nextAt) >= 0) { play(b); return; }
    if (queued < 4) queue[queued++] = b;   // full: dropped
}
void beepShort(uint8_t ev)  { beep(ev, 1, 80, 0); }
void beepDouble(uint8_t ev) { beep(ev, 2, 80, 120); }
void beepLong5(uint8_t ev)  { beep(ev, 5, 500, 200); }

void updateBeep(uint32_t now) {
    if (!cur.active) {
        if (queued && (int32_t)(now - nextAt) >= 0) {
            Beep b = queue[0];
            for (int i = 1; i < queued; i++) queue[i - 1] = queue[i];
            queued--;
            play(b);
        }
        return;
    }
    if (cur.phaseOn) {
        if (now - cur.at < cur.onMs) return;
        phase(false);
        if (--cur.left == 0) {
            cur.active = false;
            nextAt = cur.gate ? 0 : (now + BETWEEN_MS) | 1;
            return;
        }
        cur.phaseOn = false;
        cur.at = now;
    } else {
        if (now - cur.at < cur.gapMs) return;
        cur.phaseOn = true;
        cur.at = now;
        phase(true);
    }
}

// ── What is watched ───────────────────────────────────────────────────────
constexpr uint32_t WIFI_ALARM_MS = 5000;   // client mode: lost this long before the warning
constexpr uint32_t ALARM_BUZZ_MS = 5000;   // the warning's buzzer
constexpr uint32_t SETTLE_MS     = 3000;   // after start: the receiver coming up is not news
bool     wasJoined = false, wasAp = false, everJoined = false;
uint32_t wifiLostAt = 0;
bool     wifiAlarmed = false;
uint32_t alarmUntil = 0;
bool     c5Was = false, c5Ever = false, c5Lost = false;
bool     npWas = false, npLost = false;
bool     started = false;
uint32_t watchAt = 0, gateAt = 0;
NetStatus net{};   // the last look at the WiFi (watch(), 10 times a second)
volatile bool testAsked = false;   // from the web server's task, played in loop()
uint16_t gateEn[MAX_ACTIVE], gateEx[MAX_ACTIVE];
bool     gateKnown[MAX_ACTIVE];   // the slot's counters were read last time (a new pilot: not a pass)
bool     inGate = false;

void watch(uint32_t now) {
    NetStatus ns = net = netStatus();
    bool joined = ns.connected;
    bool hostUp = ns.ap && !ns.connected;
    if (joined && !wasJoined) {
        if (!everJoined || wifiAlarmed) beepDouble(EV_WIFI);   // a short drop passes without a sound
        if (wifiAlarmed) logEvent(LOG_S3, LOG_BACK, "WiFi 再接続");
        everJoined = true;
        wifiLostAt = 0;
        wifiAlarmed = false;
        alarmUntil = 0;
        if (!cur.active) buzz(false);
    }
    if (hostUp && !wasAp) {
        beepDouble(EV_WIFI);
        if (ns.fallback) logEvent(LOG_S3, LOG_WARN, "WiFi 本体の電波に切替");
    }
    if (!joined && wasJoined && netModeNow == NET_STA) { wifiLostAt = now | 1; wifiAlarmed = false; }
    if (!joined && wifiLostAt && !wifiAlarmed && !hostUp && now - wifiLostAt >= WIFI_ALARM_MS) {
        wifiAlarmed = true;
        if (buzFor(EV_WIFI)) alarmUntil = (now + ALARM_BUZZ_MS) | 1;
        Serial.println("[Notify] WiFi still lost: warning");
        char d[48];
        snprintf(d, sizeof d, "WiFi 切断が続いている (%u)", ns.reason);   // the driver's reason
        logEvent(LOG_S3, LOG_FAULT, d);
        sysLogHeap();   // was it short of memory?
    }
    if (hostUp) { wifiLostAt = 0; wifiAlarmed = false; }   // fell back: the access point is ours
    wasJoined = joined;
    wasAp = hostUp;

    bool c5 = c5Status().online;
    if (c5 && !c5Was) { if (now >= SETTLE_MS || c5Ever) beepShort(EV_C5); c5Ever = true; c5Lost = false; }
    if (!c5 && c5Was) { beepLong5(EV_C5); c5Lost = true; }
    c5Was = c5;
    bool np = elrsCfg.enabled && elrsStatus().connected;
    if (np && !npWas) {
        beepShort(EV_NETPACK);
        if (npLost) logEvent(LOG_S3, LOG_BACK, "netpack 再接続");
        npLost = false;
    }
    if (!np && npWas && elrsCfg.enabled) {
        beepLong5(EV_NETPACK);
        npLost = true;
        char d[48];
        snprintf(d, sizeof d, "netpack 切断 (%s)", elrsLostWhy());
        logEvent(LOG_S3, LOG_FAULT, d);
        sysLogHeap();
    }
    if (!elrsCfg.enabled) npLost = false;
    npWas = np;
}

// Gate entries and exits (the counters the web UI plays its tones from),
// during a race: entering 1 short, leaving 2 quick; the LED lit while a
// pilot is in the gate.
void watchGate() {
    bool racing = raceActive();
    bool any = false;
    for (int s = 0; s < MAX_ACTIVE; s++) {
        if (!rosterValid(activePilots[s])) { gateKnown[s] = false; continue; }
        C5SlotLive l = c5Live(s);
        if (l.signal && l.inside) any = true;
        bool en = gateKnown[s] && l.enters != gateEn[s];
        bool ex = gateKnown[s] && l.exits != gateEx[s];
        gateEn[s] = l.enters;
        gateEx[s] = l.exits;
        gateKnown[s] = true;
        if (!racing) continue;
        if (ex) beep(EV_GATE, 2, 35, 45);
        else if (en) beep(EV_GATE, 1, 60, 0);
    }
    inGate = racing && any;
}

// The battery, once a second (16 readings averaged).
void watchBattery(uint32_t now) {
    if (!vbatOn) { vbat = 0; vbatLow = false; return; }
    if (vbatAt && now - vbatAt < 1000) return;
    vbatAt = now | 1;
    uint32_t sum = 0;
    for (int i = 0; i < 16; i++) sum += analogReadMilliVolts(VBAT_PIN);
    vbat = sum / 16.0f / 1000.0f * vbatRatio;
    bool low = vbatAlarmV > 0 && vbat >= 0.5f && vbat < vbatAlarmV;
    if (low && !vbatLow) {
        Serial.printf("[Notify] battery low: %.2f V\n", vbat);
        char d[48];
        snprintf(d, sizeof d, "バッテリー低下 %.2f V", vbat);
        logEvent(LOG_S3, LOG_WARN, d);
        vbatBeepAt = now;   // at once, then every 30 s
    }
    vbatLow = low;
    if (vbatLow && (int32_t)(now - vbatBeepAt) >= 0) {
        vbatBeepAt = now + 30000;
        beep(EV_BATTERY, 3, 500, 200);
    }
}

// ── The LED when no beep is lighting it ──────────────────────────────────
void updateLed(uint32_t now) {
    if (cur.active && cur.led) return;
    if (!ledOn) { led(0); return; }
    const NetStatus& ns = net;
    if (inGate && ledFor(EV_GATE)) { led(255); return; }                                       // a pilot in the gate
    if (ns.fallback && ns.ap && ledFor(EV_WIFI)) { led(now % 1000 < 500 ? 255 : 0); return; }  // fell back: slow
    if (wifiAlarmed && ledFor(EV_WIFI)) { led(now % 160 < 80 ? 255 : 0); return; }            // WiFi lost: fast
    if ((c5Lost && ledFor(EV_C5)) || (npLost && ledFor(EV_NETPACK))) {                         // a link lost: medium
        led(now % 600 < 300 ? 255 : 0);
        return;
    }
    if (vbatLow && ledFor(EV_BATTERY)) { led(255); return; }                                   // battery low: on
    // All well: a faint double pulse every 2 s.
    const uint8_t PEAK = 10;
    uint32_t ph = now % 2000;
    uint8_t b = 0;
    if (ph < 100)      b = ph * PEAK / 100;
    else if (ph < 350) b = (350 - ph) * PEAK / 250;
    else if (ph < 450) b = 0;
    else if (ph < 550) b = (ph - 450) * PEAK / 100;
    else if (ph < 800) b = (800 - ph) * PEAK / 250;
    led(b);
}

void save() {
    Preferences p;
    p.begin("notify", false);
    p.putBool("buzzer", buzzerOn);
    p.putBool("led", ledOn);
    p.putUChar("evBuz", evBuz);
    p.putUChar("evLed", evLed);
    p.putBool("vbatOn", vbatOn);
    p.putFloat("vbatRatio", vbatRatio);
    p.putFloat("vbatAlarm", vbatAlarmV);
    p.end();
}

float readPinV() {
    uint32_t sum = 0;
    for (int i = 0; i < 16; i++) sum += analogReadMilliVolts(VBAT_PIN);
    return sum / 16.0f / 1000.0f;
}

}  // namespace

void notifyBegin() {
    Preferences p;
    p.begin("notify", false);   // read-write: a new timer has no namespace yet (read-only would log an error)
    buzzerOn = p.getBool("buzzer", true);
    ledOn = p.getBool("led", true);
    evBuz = p.getUChar("evBuz", EV_ALL) & EV_ALL;
    evLed = p.getUChar("evLed", EV_ALL) & EV_ALL;
    vbatOn = p.getBool("vbatOn", false);
    vbatRatio = p.getFloat("vbatRatio", 2.0f);
    vbatAlarmV = p.getFloat("vbatAlarm", 3.5f);
    p.end();
    if (!(vbatRatio >= 1.0f && vbatRatio <= 10.0f)) vbatRatio = 2.0f;
    pinMode(BUZZER_PIN, OUTPUT);
    buzz(false);
    led(0);
    analogSetPinAttenuation(VBAT_PIN, ADC_11db);
}

void notifyLoop(uint32_t now) {
    if (!started) { started = true; beepShort(EV_START); }   // the timer is up
    if (testAsked) { testAsked = false; beep(EV_TEST, 2, 80, 120); }
    if (now - gateAt >= 10) { gateAt = now; watchGate(); }
    if (now - watchAt >= 100) { watchAt = now; watch(now); }
    watchBattery(now);
    updateBeep(now);
    // The WiFi warning: the buzzer for 5 s (beeps sound over it).
    if (alarmUntil) {
        if ((int32_t)(now - alarmUntil) >= 0 || !buzFor(EV_WIFI)) { alarmUntil = 0; if (!cur.active) buzz(false); }
        else if (!cur.active) buzz(true);
    }
    updateLed(now);
}

void notifyToJson(JsonObject o) {
    o["buzzer"] = buzzerOn;
    o["led"] = ledOn;
    o["evBuz"] = evBuz;
    o["evLed"] = evLed;
    o["vbatOn"] = vbatOn;
    o["vbatRatio"] = serialized(String(vbatRatio, 3));
    o["vbatAlarm"] = serialized(String(vbatAlarmV, 2));
    if (vbatOn) o["vbat"] = serialized(String(vbat, 2));
}

String notifyFromJson(JsonVariantConst d) {
    if (d["test"] | false) testAsked = true;
    if (!d["cal"].isNull()) {   // the battery's voltage measured with a meter
        float actual = d["cal"] | 0.0f;
        if (actual < 0.5f || actual > 30.0f) return "measured voltage 0.5-30 V";
        float pinV = readPinV();
        if (pinV < 0.2f) return "no voltage on D2 (check the wiring)";
        float ratio = actual / pinV;
        if (ratio < 1.0f || ratio > 10.0f) return "divider ratio out of range (1-10)";
        vbatRatio = ratio;
        vbatAt = 0;
        Serial.printf("[Notify] battery calibrated: %.2f V, pin %.3f V, ratio %.3f\n", actual, pinV, ratio);
        save();
        return "";
    }
    if (!d["buzzer"].isNull()) buzzerOn = d["buzzer"] | true;
    if (!d["led"].isNull()) ledOn = d["led"] | true;
    if (!d["evBuz"].isNull()) evBuz = (d["evBuz"] | (int)EV_ALL) & EV_ALL;
    if (!d["evLed"].isNull()) evLed = (d["evLed"] | (int)EV_ALL) & EV_ALL;
    if (!d["vbatOn"].isNull()) { vbatOn = d["vbatOn"] | false; vbatAt = 0; }
    if (!d["vbatRatio"].isNull()) {
        float r = d["vbatRatio"] | 2.0f;
        if (!(r >= 1.0f && r <= 10.0f)) return "divider ratio 1-10";
        vbatRatio = r;
        vbatAt = 0;
    }
    if (!d["vbatAlarm"].isNull()) {
        float a = d["vbatAlarm"] | 0.0f;
        if (!(a >= 0.0f && a <= 30.0f)) return "alarm voltage 0-30 V";
        vbatAlarmV = a;
        vbatAt = 0;
    }
    if (!buzzerOn) { alarmUntil = 0; buzz(false); }
    if (!ledOn) led(0);
    save();
    return "";
}

void notifyStatus(JsonObject o) {
    if (!vbatOn) return;
    o["vbat"] = serialized(String(vbat, 2));
    if (vbatLow) o["low"] = true;
}
