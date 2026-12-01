#include "notify.h"
#include <Preferences.h>
#include "c5_link.h"
#include "data_model.h"
#include "elrs.h"
#include "wifi_mgr.h"

namespace {

constexpr int BUZZER_PIN = 6;   // D5: buzzer +, − to GND
constexpr int LED_PIN    = 1;   // D0: notification LED

bool buzzerOn = true, ledOn = true;   // settings (NVS "notify")

void buzz(bool on) { digitalWrite(BUZZER_PIN, on ? HIGH : LOW); }
void led(uint8_t duty) { analogWrite(LED_PIN, duty); }

// ── Beeps: never blocking; one asked for while another sounds waits ──────
struct Beep { uint8_t pulses; uint16_t onMs, gapMs; };
struct {
    bool     active = false, phaseOn = false;
    uint8_t  left = 0;
    uint16_t onMs = 0, gapMs = 0;
    uint32_t at = 0;
} cur;
constexpr uint16_t BETWEEN_MS = 250;   // pause between two queued beeps
Beep     queue[4];
uint8_t  queued = 0;
uint32_t nextAt = 0;

void play(const Beep& b) {
    cur.active = true;
    cur.phaseOn = true;
    cur.left = b.pulses;
    cur.onMs = b.onMs;
    cur.gapMs = b.gapMs;
    cur.at = millis();
    if (buzzerOn) buzz(true);
    if (ledOn) led(255);
}

void beep(uint8_t pulses, uint16_t onMs, uint16_t gapMs) {
    if (!pulses || (!buzzerOn && !ledOn)) return;
    Beep b{pulses, onMs, gapMs};
    if (!cur.active && !queued && (int32_t)(millis() - nextAt) >= 0) { play(b); return; }
    if (queued < 4) queue[queued++] = b;   // full: dropped
}
void beepShort()  { beep(1, 80, 0); }
void beepDouble() { beep(2, 80, 120); }
void beepLong5()  { beep(5, 500, 200); }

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
        buzz(false);
        led(0);
        if (--cur.left == 0) {
            cur.active = false;
            nextAt = (now + BETWEEN_MS) | 1;
            return;
        }
        cur.phaseOn = false;
        cur.at = now;
    } else {
        if (now - cur.at < cur.gapMs) return;
        cur.phaseOn = true;
        cur.at = now;
        if (buzzerOn) buzz(true);
        if (ledOn) led(255);
    }
}

// ── What is watched ───────────────────────────────────────────────────────
constexpr uint32_t WIFI_ALARM_MS  = 5000;   // client mode: lost this long before the warning
constexpr uint32_t ALARM_BUZZ_MS  = 5000;   // the warning's buzzer
constexpr uint32_t SETTLE_MS      = 3000;   // after start: links coming up are not news yet
bool     wasJoined = false, wasAp = false, everJoined = false;
uint32_t wifiLostAt = 0;
bool     wifiAlarmed = false;
uint32_t alarmUntil = 0;
bool     c5Was = false, c5Ever = false, c5Lost = false;
bool     npWas = false, npEver = false, npLost = false;
bool     started = false;
uint32_t watchAt = 0;
volatile bool testAsked = false;   // from the web server's task, played in loop()
NetStatus net{};   // the last look at the WiFi (watch(), 10 times a second)

void watch(uint32_t now) {
    NetStatus ns = net = netStatus();
    // WiFi: client mode joined, or host mode's access point up.
    bool joined = ns.connected;
    bool hostUp = ns.ap && !ns.connected;
    if (joined && !wasJoined) {
        if (!everJoined || wifiAlarmed) beepDouble();   // a short drop passes without a sound
        everJoined = true;
        wifiLostAt = 0;
        wifiAlarmed = false;
        alarmUntil = 0;
        if (!cur.active) buzz(false);
    }
    if (hostUp && !wasAp) beepDouble();
    if (!joined && wasJoined && netMode == NET_STA) { wifiLostAt = now | 1; wifiAlarmed = false; }
    if (!joined && wifiLostAt && !wifiAlarmed && !hostUp && now - wifiLostAt >= WIFI_ALARM_MS) {
        wifiAlarmed = true;
        if (buzzerOn) alarmUntil = (now + ALARM_BUZZ_MS) | 1;
        Serial.println("[Notify] WiFi still lost: warning");
    }
    if (hostUp) { wifiLostAt = 0; wifiAlarmed = false; }   // fell back: the access point is ours
    wasJoined = joined;
    wasAp = hostUp;

    bool settled = now >= SETTLE_MS;
    // The C5 receiver.
    bool c5 = c5Status().online;
    if (c5 && !c5Was) { if (settled || c5Ever) beepShort(); c5Ever = true; c5Lost = false; }
    if (!c5 && c5Was) { beepLong5(); c5Lost = true; }
    c5Was = c5;
    // The netpack (only when ELRS is on).
    bool np = elrsCfg.enabled && elrsStatus().connected;
    if (np && !npWas) { beepShort(); npEver = true; npLost = false; }
    if (!np && npWas && elrsCfg.enabled) { beepLong5(); npLost = true; }
    if (!elrsCfg.enabled) npLost = false;
    npWas = np;
}

// ── The LED when no beep is lighting it ──────────────────────────────────
void updateLed(uint32_t now) {
    if (cur.active) return;
    if (!ledOn) { led(0); return; }
    const NetStatus& ns = net;
    if (ns.fallback && ns.ap) { led(now % 1000 < 500 ? 255 : 0); return; }   // fell back: slow
    if (wifiAlarmed) { led(now % 160 < 80 ? 255 : 0); return; }               // WiFi lost: fast
    if (c5Lost || npLost) { led(now % 600 < 300 ? 255 : 0); return; }         // a link lost: medium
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
    p.end();
}

}  // namespace

void notifyBegin() {
    Preferences p;
    p.begin("notify", true);
    buzzerOn = p.getBool("buzzer", true);
    ledOn = p.getBool("led", true);
    p.end();
    pinMode(BUZZER_PIN, OUTPUT);
    buzz(false);
    led(0);
}

void notifyLoop(uint32_t now) {
    if (!started) { started = true; beepShort(); }   // the timer is up
    if (testAsked) { testAsked = false; beepDouble(); }
    if (now - watchAt >= 100) { watchAt = now; watch(now); }
    updateBeep(now);
    // The WiFi warning: the buzzer for 5 s (beeps sound over it).
    if (alarmUntil) {
        if ((int32_t)(now - alarmUntil) >= 0 || !buzzerOn) { alarmUntil = 0; if (!cur.active) buzz(false); }
        else if (!cur.active) buzz(true);
    }
    updateLed(now);
}

void notifyTest() { testAsked = true; }

void notifyToJson(JsonObject o) {
    o["buzzer"] = buzzerOn;
    o["led"] = ledOn;
}

void notifyFromJson(JsonVariantConst d) {
    if (!d["buzzer"].isNull()) buzzerOn = d["buzzer"] | true;
    if (!d["led"].isNull()) ledOn = d["led"] | true;
    if (!buzzerOn) { alarmUntil = 0; buzz(false); }
    if (!ledOn) led(0);
    save();
}
