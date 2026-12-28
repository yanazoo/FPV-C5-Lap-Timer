#include "c5_link.h"
#include "c5host.h"
#include "config.h"
#include "event_log.h"
#include "gate_tracker.h"

namespace {

QueueHandle_t passQ;
portMUX_TYPE  mux = portMUX_INITIALIZER_UNLOCKED;

// Requested configuration, written by any task under mux, applied by the link task.
uint16_t wantMhz[8], wantEnter[8], wantExit[8];
int      wantGain = C5_DEFAULT_GAIN;
bool     cfgDirty = false, gainDirty = true, resetReq = false;

// Owned by the link task; read (racily but harmlessly) for telemetry.
gate::Tracker     trackers[8];
uint16_t          curMhz[8];
volatile uint32_t lastSampleMs[8];
volatile uint32_t counts[8];
volatile uint16_t enterCounts[8], exitCounts[8];   // the ones heard (tones)
gate::ToneGate    tones[8];
volatile uint32_t cooldown = 3000;
// Manual laps on their way to tones[] (under mux).
uint32_t          manualTs[8];
uint8_t           manualMask = 0;
volatile uint16_t rates[8];
// Online and state as the link task last saw them (under mux). Asked from
// another task, c5.online(micros()) read micros() first; the link task
// could then hear the C5 (a later time) before online() read it back, and
// the C5 counted as gone for that look: the buzzer's "C5 lost" and "back"
// and OFFLINE on the pages, now and then, for no reason.
bool linkOnline = false;
char linkState[12] = "OFFLINE";

// Batched slot list (link task only): the list waiting to go to the C5,
// since when it has been unchanged, and when the last one went.
uint16_t pendMhz[8];
bool     pendSlots = false;
uint32_t pendSinceMs = 0, lastSlotsMs = 0;
bool     slotsEverSent = false;
// Times of the slot lists sent (for "how many in the last minute").
constexpr int kSentLog = 32;
uint32_t sentAt[kSentLog];
int      sentN = 0, sentHead = 0;

// C5 faults seen by the link task: the C5 leaving SCAN (ERR_RF, OFFLINE,
// a reboot) while it has channels to scan. Read under mux.
uint32_t faultCount = 0, faultAtMs = 0, faultSentMin = 0;
char     faultState[12] = "";
uint16_t faultMhz[8];
char     prevState[12] = "OFFLINE";

uint32_t sentLastMinute(uint32_t now) {
    int n = 0;
    for (int k = 0; k < sentN; k++)
        if (now - sentAt[(sentHead - 1 - k + kSentLog) % kSentLog] < 60000UL) n++;
    return (uint32_t)n;
}

void writeToC5(void*, const uint8_t* data, size_t len) { Serial1.write(data, len); }

// RSSI recording for the race (to find a missed pass afterwards): per slot
// the highest filtered reading of every C5_REC_MS of race time (pauses left
// out, as the lap times), in PSRAM. Written by the link task, read by the
// web task; a sample is one 16-bit store, so a torn read can't happen.
uint16_t*         recBuf = nullptr;    // [8][recCap]
uint32_t          recCap = 0;          // samples per channel the buffer holds
volatile bool     recOn = false;
volatile uint32_t recStart = 0;        // millis() of race time 0 (moved past pauses)
volatile uint32_t recEnd = 0;          // race time recorded so far, ms
// Cells below this are cleared for the race being recorded. A new race
// clears as it goes (here, on the link task) instead of all at once at the
// start: up to 5.8 MB of PSRAM, which held up the web server (and the WiFi
// buffers, also in PSRAM) for a moment at every start.
volatile uint32_t recClean = 0;
volatile bool     recFresh = false;    // a new race: clear from 0 again

// Clear every channel's cells up to and including index i.
void recClear(uint32_t i) {
    if (recFresh) recClean = 0, recFresh = false;
    if (i >= recCap) i = recCap - 1;
    for (uint32_t k = recClean; k <= i; k++)
        for (int s = 0; s < 8; s++) recBuf[s * recCap + k] = 0;
    if (i + 1 > recClean) recClean = i + 1;
}

void record(uint8_t slot, uint16_t v) {
    if (!recOn || !recBuf) return;
    uint32_t t = millis() - recStart;
    uint32_t i = t / C5_REC_MS;
    if (i >= recCap) return;
    if (recFresh || i >= recClean) recClear(i);
    uint16_t& cell = recBuf[slot * recCap + i];
    if (v > cell) cell = v;
    if (t > recEnd) recEnd = t;
}

// A time on the C5's clock, mapped by c5host onto micros(), moved onto
// millis() so the race logic works on one clock. A time mapped a moment
// past now is now (not 71 minutes ago).
uint32_t usToMs(uint32_t us) {
    int32_t agoUs = (int32_t)(micros() - us);
    return millis() - (agoUs > 0 ? (uint32_t)agoUs / 1000 : 0);
}

void onSample(void*, const c5host::Sample& s) {
    if (s.slot >= 8) return;
    lastSampleMs[s.slot] = millis();
    counts[s.slot] = counts[s.slot] + 1;
    uint32_t passUs;
    uint16_t peak;
    bool wasInside = trackers[s.slot].inside();
    bool passEnded = trackers[s.slot].push(s.rssi, s.timeUs, &passUs, &peak);
    record(s.slot, trackers[s.slot].filtered());
    bool isInside = trackers[s.slot].inside();
    if (!wasInside && isInside && tones[s.slot].enter(usToMs(s.timeUs), cooldown))
        enterCounts[s.slot] = enterCounts[s.slot] + 1;
    if (!passEnded) return;
    C5Pass p = {s.slot, usToMs(passUs), peak};
    if (tones[s.slot].leave(p.tsMs, cooldown)) exitCounts[s.slot] = exitCounts[s.slot] + 1;
    xQueueSend(passQ, &p, 0);   // never block the UART reader
}

c5host::Link c5(writeToC5, onSample, nullptr);

void applyConfig() {
    uint16_t mhz[8], en[8], ex[8];
    bool dirty, gDirty, reset;
    int gain;
    portENTER_CRITICAL(&mux);
    dirty = cfgDirty, gDirty = gainDirty, reset = resetReq, gain = wantGain;
    memcpy(mhz, wantMhz, sizeof mhz);
    memcpy(en, wantEnter, sizeof en);
    memcpy(ex, wantExit, sizeof ex);
    cfgDirty = gainDirty = resetReq = false;
    uint32_t manual[8];
    uint8_t manualNow = manualMask;
    memcpy(manual, manualTs, sizeof manual);
    manualMask = 0;
    portEXIT_CRITICAL(&mux);

    uint32_t now = millis();
    if (dirty) {
        // Thresholds take effect at once (S3 only); the frequencies wait
        // until the changes stop (see C5_SLOTS_SETTLE_MS).
        for (int i = 0; i < 8; i++) trackers[i].setThresholds(en[i], ex[i]);
        if (memcmp(mhz, pendSlots ? pendMhz : curMhz, sizeof mhz) != 0) {
            memcpy(pendMhz, mhz, sizeof pendMhz);
            pendSlots = memcmp(mhz, curMhz, sizeof mhz) != 0;
            pendSinceMs = now;
        }
    }
    if (pendSlots && now - pendSinceMs >= C5_SLOTS_SETTLE_MS &&
        (!slotsEverSent || now - lastSlotsMs >= C5_SLOTS_GAP_MS)) {
        pendSlots = false;
        if (c5.setSlots(pendMhz)) {
            for (int i = 0; i < 8; i++)
                if (pendMhz[i] != curMhz[i]) trackers[i].reset(), tones[i].reset();
            memcpy(curMhz, pendMhz, sizeof curMhz);
            lastSlotsMs = now;
            slotsEverSent = true;
            sentAt[sentHead] = now;
            sentHead = (sentHead + 1) % kSentLog;
            if (sentN < kSentLog) sentN++;
            logEvent(LOG_C5, LOG_CHANNELS, "", curMhz, sentLastMinute(now));
        } else {
            Serial.println("[C5] slot list rejected (frequency out of 5180-5917 MHz)");
        }
    }
    if (gDirty) c5.setGain(gain);
    if (reset)
        for (int i = 0; i < 8; i++) trackers[i].reset(), tones[i].reset();
    for (int i = 0; i < 8; i++)
        if (manualNow & (1u << i)) tones[i].pass(manual[i]);
}

// Log the C5 leaving SCAN (and coming back) with the channels it had and
// how many slot lists went to it in the minute before: to see which
// channel changes, how often, a crash follows.
void noteState(const char* state) {
    if (!strcmp(state, prevState)) return;
    uint32_t now = millis();
    bool hasSlots = false;
    for (int i = 0; i < 8; i++) hasSlots |= curMhz[i] != 0;
    bool wasScan = !strcmp(prevState, "SCAN"), isScan = !strcmp(state, "SCAN");
    if (wasScan && !isScan && hasSlots && strcmp(state, "UPDATE") != 0) {
        uint32_t sent = sentLastMinute(now);
        portENTER_CRITICAL(&mux);
        faultCount++;
        faultAtMs = now;
        faultSentMin = sent;
        strlcpy(faultState, state, sizeof faultState);
        memcpy(faultMhz, curMhz, sizeof faultMhz);
        portEXIT_CRITICAL(&mux);
        char d[48];
        snprintf(d, sizeof d, "SCAN -> %s", state);
        logEvent(LOG_C5, LOG_FAULT, d, curMhz, sent);
    } else if (!wasScan && isScan && faultCount) {
        char d[48];
        snprintf(d, sizeof d, "%s -> SCAN", prevState);
        logEvent(LOG_C5, LOG_BACK, d, curMhz, sentLastMinute(now));
    }
    strlcpy(prevState, state, sizeof prevState);
}

void linkTask(void*) {
    uint8_t buf[256];
    uint32_t lastRate = millis();
    for (;;) {
        applyConfig();
        int avail = Serial1.available();
        while (avail > 0) {
            size_t got = Serial1.read(buf, avail < (int)sizeof buf ? avail : sizeof buf);
            if (!got) break;
            c5.feed(buf, got, micros());
            avail -= (int)got;
        }
        c5.tick(micros());
        bool on = c5.online(micros());
        char state[sizeof linkState];
        strlcpy(state, on ? c5.state() : "OFFLINE", sizeof state);
        noteState(state);
        portENTER_CRITICAL(&mux);
        linkOnline = on;
        memcpy(linkState, state, sizeof state);
        portEXIT_CRITICAL(&mux);
        // Channels without readings: their cells are cleared here too.
        if (recOn && recBuf) {
            uint32_t i = (millis() - recStart) / C5_REC_MS;
            if (i < recCap && (recFresh || i >= recClean)) recClear(i);
        }
        uint32_t now = millis();
        if (now - lastRate >= 1000) {
            for (int i = 0; i < 8; i++) {
                rates[i] = (uint16_t)counts[i];
                counts[i] = 0;
            }
            lastRate = now;
        }
        vTaskDelay(1);
    }
}

}  // namespace

void c5Begin() {
    passQ = xQueueCreate(32, sizeof(C5Pass));

    for (int i = 0; i < 8; i++) wantEnter[i] = 600, wantExit[i] = 500;
    Serial1.setRxBufferSize(C5_RX_BUFFER);   // before begin()
    Serial1.begin(c5host::kBaud, SERIAL_8N1, C5_RX_PIN, C5_TX_PIN);
    c5.begin(micros());
    // Above loop()'s priority so a busy loop() can't overflow the UART buffer.
    xTaskCreatePinnedToCore(linkTask, "c5link", 4096, nullptr, 3, nullptr, 1);
    Serial.printf("[C5] UART1 %lu baud  TX=GPIO%d RX=GPIO%d\n", (unsigned long)c5host::kBaud, C5_TX_PIN, C5_RX_PIN);
}

void c5Configure(const uint16_t mhz[8], const uint16_t enter[8], const uint16_t exit[8]) {
    portENTER_CRITICAL(&mux);
    memcpy(wantMhz, mhz, sizeof wantMhz);
    memcpy(wantEnter, enter, sizeof wantEnter);
    memcpy(wantExit, exit, sizeof wantExit);
    cfgDirty = true;
    portEXIT_CRITICAL(&mux);
}

void c5SetGain(int gain) {
    portENTER_CRITICAL(&mux);
    wantGain = constrain(gain, 0, c5host::kMaxGain);
    gainDirty = true;
    portEXIT_CRITICAL(&mux);
}

void c5SetCooldown(uint32_t ms) { cooldown = ms; }

void c5NoteManualPass(int slot, uint32_t tsMs) {
    if (slot < 0 || slot >= 8) return;
    portENTER_CRITICAL(&mux);
    manualTs[slot] = tsMs;
    manualMask |= (uint8_t)(1u << slot);
    portEXIT_CRITICAL(&mux);
}

void c5ResetDetectors() {
    portENTER_CRITICAL(&mux);
    resetReq = true;
    portEXIT_CRITICAL(&mux);
}

bool c5PopPass(C5Pass* out) { return xQueueReceive(passQ, out, 0) == pdTRUE; }

void c5RecStart(uint32_t raceStartMs, bool fresh) {
    if (!recBuf) return;
    recOn = false;
    if (fresh) {
        recEnd = 0;
        recFresh = true;   // the link task clears as the race goes
    }
    recStart = raceStartMs;
    recOn = true;
}

void c5RecStop() { recOn = false; }

static uint32_t recAskedMin = 0;   // the length last asked of c5RecSize()

uint32_t c5RecAskedMin() { return recAskedMin; }

uint32_t c5RecSize(uint32_t minutes) {
    recAskedMin = minutes;
    uint32_t want = minutes * 60000u / C5_REC_MS;
    if (recBuf && want == recCap) return minutes;
    recOn = false;
    if (recBuf) heap_caps_free(recBuf), recBuf = nullptr, recCap = 0;
    recEnd = 0;
    // Shorter if PSRAM can't hold it (halving, down to 5 min).
    for (uint32_t cap = want; cap >= 5u * 60000u / C5_REC_MS; cap /= 2) {
        recBuf = (uint16_t*)heap_caps_calloc(8 * cap, sizeof(uint16_t), MALLOC_CAP_SPIRAM);
        if (recBuf) { recCap = cap; recClean = 0; recFresh = false; break; }
    }
    uint32_t got = recCap * C5_REC_MS / 60000u;
    if (!recBuf) Serial.println("[C5] no PSRAM: no RSSI recording for the race");
    else Serial.printf("[C5] RSSI record: %lu min (%lu KB of PSRAM, %lu KB free)\n", (unsigned long)got,
                       (unsigned long)(8 * recCap * 2 / 1024), (unsigned long)(ESP.getFreePsram() / 1024));
    return got;
}

uint32_t c5RecCapMs() { return recCap * C5_REC_MS; }

uint32_t c5RecMs() { return recBuf ? recEnd : 0; }

const uint16_t* c5RecData(int slot, int* n) {
    *n = 0;
    if (!recBuf || slot < 0 || slot >= 8) return nullptr;
    uint32_t k = recEnd / C5_REC_MS + 1;
    *n = (int)(k < recCap ? k : recCap);
    return recBuf + slot * recCap;
}

size_t c5RecRead(int slot, size_t from, uint8_t* out, size_t maxBytes) {
    if (!recBuf || slot < 0 || slot >= 8) return 0;
    size_t total = (size_t)(recEnd / C5_REC_MS + 1) * 2;
    if (total > recCap * 2) total = recCap * 2;
    if (from >= total) return 0;
    size_t n = total - from < maxBytes ? total - from : maxBytes;
    memcpy(out, (const uint8_t*)(recBuf + slot * recCap) + from, n);   // little-endian
    return n;
}

C5SlotLive c5Live(int slot) {
    C5SlotLive l;
    const gate::Tracker& t = trackers[slot];
    l.filtered = t.filtered();
    l.inside = t.inside();
    l.enters = enterCounts[slot];
    l.exits = exitCounts[slot];
    uint32_t last = lastSampleMs[slot];   // read before millis(): never "in the future"
    l.signal = curMhz[slot] && t.valid() && millis() - last < SIGNAL_LOST_MS;
    return l;
}

C5Status c5Status() {
    C5Status s;
    portENTER_CRITICAL(&mux);
    s.online = linkOnline;
    memcpy(s.state, linkState, sizeof s.state);
    portEXIT_CRITICAL(&mux);
    s.scanning = c5.scanning();
    s.firmware = c5.firmware();
    s.gain = c5.reportedGain();
    const c5host::Counters& n = c5.counters();
    s.records = n.records, s.seqGaps = n.seqGaps, s.badRecords = n.badRecords, s.badLines = n.badLines;
    for (int i = 0; i < 8; i++) s.rate[i] = rates[i];
    uint32_t now = millis();
    portENTER_CRITICAL(&mux);
    s.faults = faultCount;
    s.faultAgoS = faultCount ? (now - faultAtMs) / 1000 : 0;
    s.faultSentMin = faultSentMin;
    memcpy(s.faultState, faultState, sizeof s.faultState);
    memcpy(s.faultMhz, faultMhz, sizeof s.faultMhz);
    portEXIT_CRITICAL(&mux);
    s.sentMin = sentLastMinute(now);   // racy read of the link task's log: telemetry only
    return s;
}
