#include "race_core.h"

#include <string.h>

namespace race {

void Core::reserve() {
    if (laps_) return;
    laps_ = (Lap*)malloc(sizeof(Lap) * (cap_ = kMaxLaps));
    if (!laps_) laps_ = (Lap*)malloc(sizeof(Lap) * (cap_ = kFewLaps));
    if (!laps_) cap_ = 0;
}

Core& Core::operator=(const Core& o) {
    if (this == &o) return *this;
    lapMode = o.lapMode, cooldownMs = o.cooldownMs, totalLaps = o.totalLaps;
    timeLimitMs = o.timeLimitMs, countLastLap = o.countLastLap;
    running_ = o.running_, startMs_ = o.startMs_, pauseStart_ = o.pauseStart_;
    for (int s = 0; s < kSlots; ++s) slots_[s] = o.slots_[s];
    lapCount_ = 0;
    if (o.lapCount_) {
        reserve();
        lapCount_ = o.lapCount_ < cap_ ? o.lapCount_ : cap_;
        if (lapCount_) memcpy(laps_, o.laps_, sizeof(Lap) * lapCount_);
    }
    return *this;
}

void Core::start(uint32_t now) {
    reserve();
    running_ = true;
    startMs_ = now;
    pauseStart_ = 0;
    lapCount_ = 0;
    for (auto& s : slots_) s = SlotState();
}

void Core::stop(uint32_t now) {
    if (running_) pauseStart_ = now ? now : 1;
    running_ = false;
}

bool Core::resume(uint32_t now) {
    if (running_ || pauseStart_ == 0) return false;
    // Shift every stored reference forward by the pause, so the lap that
    // straddles the pause is measured as if the race never stopped.
    uint32_t dur = now - pauseStart_;
    startMs_ += dur;
    for (auto& s : slots_) {
        if (s.lastLapTs) s.lastLapTs += dur;
        if (s.hsTs) s.hsTs += dur;
    }
    pauseStart_ = 0;
    running_ = true;
    return true;
}

void Core::clear() {
    running_ = false;
    pauseStart_ = 0;
    lapCount_ = 0;
    for (auto& s : slots_) s = SlotState();
}

uint32_t Core::elapsed(uint32_t now) const {
    if (running_) return now - startMs_;
    if (pauseStart_) return pauseStart_ - startMs_;
    return 0;
}

bool Core::pass(int slot, int rosterIdx, uint32_t ts, int rssi, PassResult* out) {
    if (!running_ || slot < 0 || slot >= kSlots) return false;
    SlotState& s = slots_[slot];
    // A pilot who completed totalLaps is done: flying through the gate to
    // land must not add laps, best laps or change the placings.
    if (s.finished) return false;
    // Cooldown on pass (peak) times. Signed difference: an out-of-order or
    // repeated ts is inside the cooldown, never a ~49-day "gap".
    if (s.lastLapTs && (int32_t)(ts - s.lastLapTs) < (int32_t)cooldownMs) return false;
    // Timed race over: the pass either ends the pilot's race or doesn't count.
    bool overtime = timeLimitMs && (int32_t)(ts - startMs_) >= (int32_t)timeLimitMs;
    if (overtime && !countLastLap) return false;

    // Guard the unsigned subtraction: a peak timed before the reference
    // (pilot already in the gate at the start) gives 0, not ~2^32.
    uint32_t ref = s.lastLapTs ? s.lastLapTs : startMs_;
    uint32_t lapMs = ((int32_t)(ts - ref) > 0) ? ts - ref : 0;
    if (lapMs > kMaxLapMs) lapMs = 0;

    s.lapCount++;
    s.lastLapTs = ts;
    bool holeshot = lapMode == LapMode::Holeshot && s.lapCount == 1;
    if (holeshot) s.hsTs = ts;

    bool newBest = false;
    if (!holeshot && lapMs > 0 && (s.bestLapMs == 0 || lapMs < s.bestLapMs)) {
        s.bestLapMs = lapMs;
        newBest = true;
    }

    uint32_t base = lapMode == LapMode::Holeshot ? s.hsTs : startMs_;
    uint32_t total = ((int32_t)(ts - base) > 0) ? ts - base : 0;
    s.totalMs = total;

    if (lapCount_ < cap_) laps_[lapCount_++] = {(int8_t)slot, (int16_t)rosterIdx, lapMs, ts, (int16_t)rssi};

    int done = laps(slot);
    bool justFinished = false;
    if ((totalLaps > 0 && done >= (int)totalLaps) || overtime) {
        s.finished = true;
        justFinished = true;
    }

    if (out) {
        out->slot = slot;
        out->ts = ts;
        out->lapMs = lapMs;
        out->lapCount = s.lapCount;
        out->laps = done;
        out->holeshot = holeshot;
        out->newBest = newBest;
        out->bestLapMs = s.bestLapMs;
        out->totalMs = total;
        out->justFinished = justFinished;
    }
    return true;
}

bool Core::finishSlot(int slot) {
    if (slot < 0 || slot >= kSlots) return false;
    SlotState& s = slots_[slot];
    if (s.finished || s.lapCount == 0) return false;
    s.finished = true;
    return true;
}

bool Core::deleteLap(int slot, int index, uint32_t expectLapMs) {
    if (slot < 0 || slot >= kSlots || index < 0) return false;
    // Where the pass and the slot's next one are in laps_.
    int n = 0, atDel = -1, atNext = -1;
    for (int i = 0; i < lapCount_; ++i) {
        if (laps_[i].slot != slot) continue;
        if (n == index) atDel = i;
        else if (n == index + 1) atNext = i;
        ++n;
    }
    if (atDel < 0) return false;
    const Lap& del = laps_[atDel];
    if (expectLapMs && del.lapMs != expectLapMs) return false;
    SlotState& s = slots_[slot];
    uint32_t delMs = del.lapMs;
    if (index < n - 1) {
        // The next lap now runs from the pass before the deleted one.
        Lap& next = laps_[atNext];
        uint32_t nextMs = next.lapMs;
        if (delMs && nextMs) next.lapMs = nextMs + delMs;
        // Holeshot mode: the next pass becomes the holeshot, later by its lap.
        if (lapMode == LapMode::Holeshot && index == 0 && s.hsTs) s.hsTs += nextMs;
    } else {
        // The last pass: the cooldown and the next lap count from the pass
        // before (these times are already moved past any pause, as lapMs).
        s.lastLapTs = (n > 1 && s.lastLapTs) ? s.lastLapTs - delMs : 0;
    }
    for (int i = atDel; i + 1 < lapCount_; ++i) laps_[i] = laps_[i + 1];
    --lapCount_;
    s.lapCount = (uint32_t)(n - 1);
    if (s.lapCount == 0) s.hsTs = s.lastLapTs = 0;
    // Best lap and total from the laps that are left (holeshot mode: the
    // holeshot is no lap, and the total counts from it).
    s.bestLapMs = 0;
    uint32_t total = 0;
    int k = 0;
    for (int i = 0; i < lapCount_; ++i) {
        if (laps_[i].slot != slot) continue;
        bool hs = lapMode == LapMode::Holeshot && k++ == 0;
        if (hs) continue;
        uint32_t ms = laps_[i].lapMs;
        total += ms;
        if (ms && (s.bestLapMs == 0 || ms < s.bestLapMs)) s.bestLapMs = ms;
    }
    s.totalMs = total;
    // Back under the total laps: racing again (a timed race's finish stays).
    if (s.finished && totalLaps > 0 && !timeLimitMs && laps(slot) < (int)totalLaps) s.finished = false;
    return true;
}

uint32_t Core::passTime(int slot, int index) const {
    uint32_t t = 0;
    int k = 0;
    for (int i = 0; i < lapCount_; ++i) {
        if (laps_[i].slot != slot) continue;
        t += laps_[i].lapMs;
        if (k++ == index) return t;
    }
    return 0;
}

int Core::replaceSlot(int slot, int rosterIdx, const uint32_t* atMs, const uint16_t* rssi, int n, uint32_t now) {
    if ((!running_ && pauseStart_ == 0) || slot < 0 || slot >= kSlots) return -1;
    uint32_t end = elapsed(now);
    // The other pilots' passes with their race times (sums of lap times).
    struct Timed { Lap lap; uint32_t t; };
    Timed* all = (Timed*)malloc(sizeof(Timed) * (cap_ ? cap_ : 1));
    if (!all) return -1;
    int m = 0;
    uint32_t sum[kSlots] = {};
    for (int i = 0; i < lapCount_; ++i) {
        const Lap& l = laps_[i];
        sum[l.slot] += l.lapMs;
        if (l.slot != slot) all[m++] = {l, sum[l.slot]};
    }
    // This pilot's passes again, by the rules of pass().
    SlotState& s = slots_[slot];
    s = SlotState();
    uint32_t last = 0;
    int kept = 0;
    for (int i = 0; i < n && m < cap_; ++i) {
        uint32_t t = atMs[i];
        if (t == 0 || t >= end || s.finished) continue;
        if (s.lapCount && t - last < cooldownMs) continue;
        bool overtime = timeLimitMs && t >= timeLimitMs;
        if (overtime && !countLastLap) break;
        uint32_t lapMs = t - last;
        s.lapCount++;
        last = t;
        s.lastLapTs = startMs_ + t;   // moved past pauses, as resume() keeps it
        bool holeshot = lapMode == LapMode::Holeshot && s.lapCount == 1;
        if (holeshot) s.hsTs = startMs_ + t;
        if (!holeshot && (s.bestLapMs == 0 || lapMs < s.bestLapMs)) s.bestLapMs = lapMs;
        s.totalMs = t - (lapMode == LapMode::Holeshot ? s.hsTs - startMs_ : 0);
        all[m++] = {{(int8_t)slot, (int16_t)rosterIdx, lapMs, startMs_ + t, (int16_t)(rssi ? rssi[i] : 0)}, t};
        ++kept;
        if ((totalLaps > 0 && laps(slot) >= (int)totalLaps) || overtime) s.finished = true;
    }
    // Back into laps_ in race-time order (stable: same times keep their order).
    for (int i = 1; i < m; ++i) {
        Timed x = all[i];
        int j = i - 1;
        while (j >= 0 && all[j].t > x.t) all[j + 1] = all[j], --j;
        all[j + 1] = x;
    }
    for (int i = 0; i < m; ++i) laps_[i] = all[i].lap;
    free(all);
    lapCount_ = m;
    return kept;
}

int Core::laps(int slot) const {
    const SlotState& s = slots_[slot];
    if (lapMode == LapMode::Holeshot) return s.lapCount ? (int)s.lapCount - 1 : 0;
    return (int)s.lapCount;
}

int Core::position(int slot) const {
    if (slots_[slot].lapCount == 0) return 0;
    int mine = laps(slot);
    int pos = 1;
    for (int i = 0; i < kSlots; ++i) {
        if (i == slot || slots_[i].lapCount == 0) continue;
        int other = laps(i);
        if (other > mine) ++pos;
        else if (other == mine && (int32_t)(slots_[i].lastLapTs - slots_[slot].lastLapTs) < 0) ++pos;
    }
    return pos;
}

}  // namespace race
