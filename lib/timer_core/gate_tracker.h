// Per-pilot gate pass detection on C5MK readings.
//
// Same algorithm as FPVGateC5MK's c5host::GateDetector (and FPVGate):
// smooth f = (3f + value) / 4, enter at f >= enter, leave at f <= exit,
// and time the pass at its highest f. It also keeps what the web UI and
// lap records need: the peak value, the live filtered value and when the
// pilot was last heard. The pipeline test checks it against GateDetector.
//
// Readings are on the C5's 0..1023 scale (16 counts per dB).
#pragma once

#include <stdint.h>

namespace gate {

class Tracker {
public:
    void setThresholds(uint16_t enter, uint16_t exit) { enter_ = enter, exit_ = exit; }
    uint16_t enter() const { return enter_; }
    uint16_t exit() const { return exit_; }
    // Forget the filter and any pass in progress (race start, new frequency).
    void reset() { valid_ = false, inside_ = false; }

    // Feed every reading. Returns true when a pass ends; *passUs is then
    // the time of its peak and *peak the peak's filtered value.
    bool push(uint16_t rssi, uint32_t timeUs, uint32_t* passUs, uint16_t* peak);

    uint16_t filtered() const { return f_; }
    uint16_t raw() const { return raw_; }
    bool inside() const { return inside_; }
    bool valid() const { return valid_; }

private:
    uint16_t enter_ = 600, exit_ = 500;
    uint16_t f_ = 0, raw_ = 0;
    bool valid_ = false, inside_ = false;
    uint16_t peak_ = 0;
    uint32_t peakUs_ = 0;
};

// Which gate entries and exits are heard (the tones of the web UI, the
// buzzer): none for cooldownMs after a pass, as the passes in that time
// aren't laps either (race::Core::pass, the same rule on the same peak
// times). One per pilot; times in ms.
class ToneGate {
public:
    // The pilot came into the gate: heard?
    bool enter(uint32_t ts, uint32_t cooldownMs) { return heard_ = over(ts, cooldownMs); }
    // Left it, the pass's peak at ts: heard? An exit is heard whenever its
    // entry was, and when the pass counts although the entry was too early.
    bool leave(uint32_t ts, uint32_t cooldownMs) {
        bool counts = over(ts, cooldownMs);
        if (counts) pass(ts);
        return counts || heard_;
    }
    // A pass from elsewhere (the manual lap button): the cooldown runs from it.
    void pass(uint32_t ts) { last_ = ts, any_ = true; }
    void reset() { any_ = heard_ = false; }

private:
    bool over(uint32_t ts, uint32_t cd) const { return !any_ || (int32_t)(ts - last_) >= (int32_t)cd; }
    uint32_t last_ = 0;
    bool any_ = false, heard_ = false;
};

// The passes in a recorded RSSI trace (the highest filtered reading of
// each stepMs, 0 = nothing heard), with the tracker's rule: enter at
// v >= enter, leave at v <= exit, the pass timed at its highest sample
// (the middle of that step). For working a race's laps out again with
// other thresholds. Fills up to maxOut race times (ms) and peaks; returns
// how many were found (a pass still open at the end isn't one).
int findPasses(const uint16_t* v, int n, uint32_t stepMs, uint16_t enter, uint16_t exit,
               uint32_t* outMs, uint16_t* outPeak, int maxOut);

}  // namespace gate
