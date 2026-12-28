#include "osd_engine.h"

#include <stdio.h>
#include <string.h>

#include "msp_v2.h"

namespace osd {

namespace {

// Goggle fonts are ASCII; lower case letters are symbols (vrxc_elrs uses
// "w"/"x" as flags in its messages), so user text is upper-cased.
void sanitize(const char* in, char* out, size_t cap, bool upper) {
    size_t n = 0;
    for (const char* p = in; *p && n + 1 < cap; ++p) {
        unsigned char c = (unsigned char)*p;
        if (c < 0x20 || c >= 0x7F) continue;   // drop UTF-8 (e.g. Japanese names) and controls
        if (upper && c >= 'a' && c <= 'z') c = (unsigned char)(c - 'a' + 'A');
        out[n++] = (char)c;
    }
    out[n] = '\0';
}

}  // namespace

void Engine::formatTime(uint32_t ms, char* buf, size_t cap) {
    snprintf(buf, cap, "%lu:%02lu.%lu", (unsigned long)(ms / 60000), (unsigned long)((ms / 1000) % 60),
             (unsigned long)((ms % 1000) / 100));
}

int Engine::centerCol(size_t len) {
    int c = kCols / 2 - (int)(len / 2);
    return c > 0 ? c : 0;
}

void Engine::setRecipient(int idx, bool enabled, const uint8_t uid[6]) {
    if (idx < 0 || idx >= kRecipients) return;
    bool changed = enabled != rcpt_[idx].enabled || (enabled && memcmp(uid, rcpt_[idx].uid, 6) != 0);
    rcpt_[idx].enabled = enabled;
    if (enabled) memcpy(rcpt_[idx].uid, uid, 6);
    // A different recipient (new pilot in the slot) starts from a blank screen.
    if (changed) {
        clearFrame(idx);
        memset(shown_[idx], 0, sizeof shown_[idx]);
        memset(blankUntil_[idx], 0, sizeof blankUntil_[idx]);
        memset(sentHash_[idx], 0, sizeof sentHash_[idx]);
        refreshLeft_[idx] = 0;
        settleLeft_[idx] = 0;
    }
}

bool Engine::isBroadcast(int r) const { return rcpt_[r].enabled; }

// ── frame editing ──────────────────────────────────────────────────────────

void Engine::clearFrame(int r) { memset(&frames_[r], 0, sizeof frames_[r]); }

void Engine::clearRow(int r, int row) {
    if (row < 0 || row >= kRows) return;
    frames_[r].rows[row].n = 0;
}

void Engine::setText(int r, Pos pos, const char* text) {
    if (pos.row < 0 || pos.row >= kRows) return;
    char clean[kTextMax + 1];
    sanitize(text, clean, sizeof clean, false);
    int col = pos.col < 0 ? centerCol(strlen(clean)) : pos.col;
    Row& row = frames_[r].rows[pos.row];
    Cell* cell = nullptr;
    for (int i = 0; i < row.n; ++i)
        if (row.cells[i].col == col) cell = &row.cells[i];
    if (!cell) cell = row.n < kCellsPerRow ? &row.cells[row.n++] : &row.cells[kCellsPerRow - 1];
    cell->col = (int8_t)col;
    strncpy(cell->text, clean, kTextMax);
    cell->text[kTextMax] = '\0';
}

void Engine::sendMsp(uint16_t func, const uint8_t* payload, size_t len) {
    uint8_t frame[msp::kMaxFrame];
    size_t n = msp::encode(func, payload, len, frame, sizeof frame);
    if (n) out_.write(frame, n);
}

void Engine::composeRow(int r, int row, char* line) const {
    memset(line, ' ', kCols);
    line[kCols] = '\0';
    const Row& rw = frames_[r].rows[row];
    for (int i = 0; i < rw.n; ++i) {
        int col = rw.cells[i].col;
        for (const char* c = rw.cells[i].text; *c && col < kCols; ++c, ++col) line[col] = *c;
    }
}

static uint32_t rowHash(const char* line) {
    uint32_t h = 2166136261u;   // FNV-1a
    for (; *line; ++line) h = (h ^ (uint8_t)*line) * 16777619u;
    return h;
}

void Engine::flushClock(int r) {
    if (!rcpt_[r].enabled) return;
    int row = opt_.raceClock.row;
    if (row < 0 || row >= kRows) return;
    uint8_t p[msp::kMaxPayload];
    p[0] = 0x01;
    memcpy(p + 1, rcpt_[r].uid, 6);
    sendMsp(msp::kElrsSetSendUid, p, 7);
    char line[kCols + 1];
    composeRow(r, row, line);
    sentHash_[r][row] = rowHash(line);
    shown_[r][row] = frames_[r].rows[row].n != 0;
    p[0] = 0x03;
    p[1] = (uint8_t)row;
    p[2] = 0;
    p[3] = 0;
    memcpy(p + 4, line, kCols);
    sendMsp(msp::kElrsSetOsd, p, 4 + kCols);
    p[0] = 0x04;   // display
    sendMsp(msp::kElrsSetOsd, p, 1);
    p[0] = 0x00;
    sendMsp(msp::kElrsSetSendUid, p, 1);
    out_.burstDone();
}

void Engine::flush(int r, bool hard, bool clockTick) {
    if (!rcpt_[r].enabled) return;
    // Every whole screen carries the time as it is now: on a busy channel the
    // clock's own ticks may be a while in coming.
    if (clockRunning_ && !clockTick) drawClock(r, realNow_);
    bool changed = hard;
    bool cleared = hard;   // something was taken off the screen
    uint8_t p[msp::kMaxPayload];
    p[0] = 0x01;
    memcpy(p + 1, rcpt_[r].uid, 6);
    sendMsp(msp::kElrsSetSendUid, p, 7);
    if (hard) {
        p[0] = 0x02;   // clear
        sendMsp(msp::kElrsSetOsd, p, 1);
    }
    for (int row = 0; row < kRows; ++row) {
        char line[kCols + 1];
        composeRow(r, row, line);
        uint32_t h = rowHash(line);
        if (h != sentHash_[r][row]) {
            sentHash_[r][row] = h;
            if (row != opt_.raceClock.row || !(clockTick || clockRunning_)) changed = true;
        }
        bool empty = frames_[r].rows[row].n == 0;
        if (empty) {
            if (shown_[r][row]) {
                blankUntil_[r][row] = now_ + kBlankKeepMs;
                cleared = true;
            }
            shown_[r][row] = false;
            if ((int32_t)(blankUntil_[r][row] - now_) <= 0) continue;
            if (hard) continue;   // "clear" already blanks it this time
        } else {
            shown_[r][row] = true;
            blankUntil_[r][row] = now_;   // nothing to keep blanking
        }
        p[0] = 0x03;   // write text: the whole row, so it replaces what was there
        p[1] = (uint8_t)row;
        p[2] = 0;
        p[3] = 0;
        memcpy(p + 4, line, kCols);
        sendMsp(msp::kElrsSetOsd, p, 4 + kCols);
    }
    p[0] = 0x04;   // display
    sendMsp(msp::kElrsSetOsd, p, 1);
    p[0] = 0x00;   // back to the bind-phrase UID
    sendMsp(msp::kElrsSetSendUid, p, 1);
    out_.burstDone();
    lastFull_[r] = realNow_;
    // The quick repeats (within a second) always go out. The slow settle
    // repeats wait while the race clock runs: its ticks resend the whole
    // screen every kFullFrameMs anyway.
    if (changed) {
        bool pending = refreshLeft_[r] > 0;
        int want = (cleared ? kClearRepeats : kRefreshRepeats) + lateRefreshes(r);
        if (want > kMaxOwed) want = kMaxOwed;
        if (refreshLeft_[r] < want) refreshLeft_[r] = (uint8_t)want;
        if (!pending) schedule(now_ + kRefreshMs, Act::Refresh, r, -1, -1, -1);
        bool settling = settleLeft_[r] > 0;
        settleLeft_[r] = kSettleRepeats;   // still due once the clock stops
        if (!settling) schedule(now_ + kSettleFirstMs, Act::Settle, r, -1, -1, -1);
    }
}

// The quick repeats of an earlier change that should have gone out by now but
// still wait (a busy channel, the transport paces): they are sent as well as
// the new change's, so that a busy channel doesn't make the bursts fewer.
int Engine::lateRefreshes(int r) const {
    if (!paced_ || !refreshLeft_[r]) return 0;
    for (auto& a : actions_) {
        if (!a.used || a.kind != Act::Refresh || a.rcpt != r) continue;
        int32_t late = (int32_t)(now_ - a.due);
        if (late < 0) return 0;
        int n = 1 + (int)(late / (int32_t)kRefreshMs);
        return n < refreshLeft_[r] ? n : refreshLeft_[r];
    }
    return 0;
}

// ── timed actions ──────────────────────────────────────────────────────────

void Engine::schedule(uint32_t due, Act kind, int rcpt, int8_t r0, int8_t r1, int8_t r2, uint32_t token,
                      uint8_t repeat) {
    Action* slot = nullptr;
    for (auto& a : actions_)
        if (!a.used) { slot = &a; break; }
    if (!slot) {   // full: replace the one due soonest (it is the most overdue)
        slot = &actions_[0];
        for (auto& a : actions_)
            if ((int32_t)(a.due - slot->due) < 0) slot = &a;
    }
    *slot = {true, due, kind, (int8_t)rcpt, {r0, r1, r2}, token, repeat};
}

void Engine::runAction(uint32_t now, Action& a) {
    a.used = false;
    int r = a.rcpt;
    switch (a.kind) {
    case Act::ClearRows:
    case Act::ClearStart:
        for (int8_t row : a.rows) clearRow(r, row);
        flush(r);
        break;
    case Act::LapRedraw: {
        if (lap_[r].token != a.token) break;   // a newer lap took over
        if (clockRunning_) break;   // the clock's whole-screen ticks repair it
        drawLap(r, false);
        uint32_t uptime = opt_.resultsUptimeDs * 100u;
        uint32_t next = (uint32_t)(a.repeat + 1) * kLapRepeatMs;
        if (a.repeat < kLapRepeats && next < uptime)
            schedule(now + kLapRepeatMs, Act::LapRedraw, r, -1, -1, -1, a.token, (uint8_t)(a.repeat + 1));
        break;
    }
    case Act::Refresh:
        if (refreshLeft_[r] == 0) break;
        --refreshLeft_[r];
        flush(r);   // unchanged, so it schedules nothing itself
        if (refreshLeft_[r] > 0) schedule(now_ + kRefreshMs, Act::Refresh, r, -1, -1, -1);   // from when it was due
        break;
    case Act::Settle:
        if (settleLeft_[r] == 0) break;
        --settleLeft_[r];
        // While the race clock runs, its ticks resend the whole screen.
        if (!clockRunning_) flush(r);
        if (settleLeft_[r] > 0) schedule(now_ + kSettleMs, Act::Settle, r, -1, -1, -1);
        break;
    case Act::Count:
        if (a.token != stageToken_ || clockRunning_) break;   // started or stopped meanwhile
        showCount(a.repeat);
        break;
    case Act::ClearLapRow:
        // A newer lap has already redrawn the row: don't wipe it.
        if (lap_[r].token != a.token) break;
        clearRow(r, opt_.lapResults.row);
        flush(r);
        break;
    }
}

// The race clock for `ms` of race time, in whole seconds as the web UI
// would show them (it cuts off the hundredths): counting up, or in a timed
// race the time left down to 00:00 and then the time over as -mm:ss.
void Engine::clockText(uint32_t ms, char* buf, size_t cap) const {
    uint32_t show = ms / 1000;
    const char* sign = "";
    if (clockDownSec_) {
        uint32_t limit = clockDownSec_ * 1000u;
        if (ms <= limit) show = (limit - ms) / 1000;
        else show = (ms - limit) / 1000, sign = "-";
    }
    snprintf(buf, cap, "%s%02lu:%02lu", sign, (unsigned long)(show / 60), (unsigned long)(show % 60));
}

void Engine::showCount(uint32_t n) {
    char msg[12];
    snprintf(msg, sizeof msg, "%lu", (unsigned long)n);
    for (int r = 0; r < kRecipients; ++r) {
        if (!isBroadcast(r)) continue;
        clearRow(r, opt_.raceClock.row);
        setText(r, opt_.raceClock, msg);
        flush(r, false, true);   // like a clock tick: no extra repeats
    }
}

void Engine::tick(uint32_t now) {
    paced_ = false;
    while (runNext(now)) {}
}

bool Engine::step(uint32_t now) {
    paced_ = true;
    return runNext(now);
}

// The most urgent burst that is due, if any.
bool Engine::runNext(uint32_t now) {
    setNow(now);
    // The clock moved on: a round of it, one recipient a step. Each gets the
    // time as it is then. The next round starts when this one is through, so
    // everybody's clock runs even if a round takes over a second.
    if (clockRunning_) {
        char msg[12];
        clockText(now - clockBase_, msg, sizeof msg);
        if (!clockLeft_ && strcmp(msg, lastClock_) != 0) {
            strcpy(lastClock_, msg);
            clockLeft_ = kRecipients;
            // Seconds that had no round (the transport held the last one up):
            // still owed, so that the bursts don't get fewer.
            uint32_t sec = (now - clockBase_) / 1000;
            if (paced_ && sec > clockSec_ + 1) clockOwed_ += sec - clockSec_ - 1;
            if (clockOwed_ > kMaxOwed) clockOwed_ = kMaxOwed;
            clockSec_ = sec;
        }
    } else {
        clockLeft_ = 0;
        clockOwed_ = 0;
    }
    // What changes a screen (a clear) before the repeats; of each the earliest
    // first, so redraws and clears of one recipient keep their order.
    auto repeats = [](const Action& a) { return a.kind == Act::Refresh || a.kind == Act::Settle; };
    Action* next = nullptr;
    for (auto& a : actions_) {
        if (!a.used || (int32_t)(now - a.due) < 0) continue;
        if (!next || (repeats(a) == repeats(*next) ? (int32_t)(a.due - next->due) < 0 : repeats(*next))) next = &a;
    }
    // Nothing is due: time for what is owed, a round of the clock or a whole
    // screen.
    if (paced_ && clockRunning_ && !next && !clockLeft_) {
        if (clockOwed_) {
            --clockOwed_;
            clockLeft_ = kRecipients;
        } else {
            for (int r = 0; r < kRecipients; ++r) {
                if (!fullOwed_[r]) continue;
                --fullOwed_[r];
                flush(r);
                return true;
            }
        }
    }
    while (clockLeft_ && !isBroadcast(kRecipients - clockLeft_)) --clockLeft_;
    // Then the clock, before the repeats. Once those have waited long, the two
    // take turns: a channel too busy for both would leave one of them waiting
    // for good (repeats first, some goggles' clocks stood still).
    bool busy = next && repeats(*next) && now - next->due >= kClockFirstMs;
    if (clockLeft_ && (!next || (repeats(*next) && (!busy || clockTurn_)))) {
        clockTurn_ = false;
        clockTick(kRecipients - clockLeft_--, now, busy);
        return true;
    }
    if (!next) return false;
    if (repeats(*next)) clockTurn_ = true;
    now_ = next->due;   // refreshes scheduled from here count from when it was due
    runAction(now, *next);
    now_ = now;
    return true;
}

void Engine::drawClock(int r, uint32_t now) {
    char msg[12];
    clockText(now - clockBase_, msg, sizeof msg);
    clearRow(r, opt_.raceClock.row);   // "100:00" centres one column left
    setText(r, opt_.raceClock, msg);
}

void Engine::clockTick(int r, uint32_t now, bool busy) {
    drawClock(r, now);
    // The whole screen for a few seconds after a change (the settle window:
    // repairs a lost write within a second) and every kFullFrameMs; otherwise
    // just the clock row.
    int32_t since = (int32_t)(now - lastFull_[r]);
    bool full = !lightClock_ || settleLeft_[r] > 0 || since >= (int32_t)kFullFrameMs;
    // Repeats are waiting, and these goggles had a whole screen just now (a
    // repeat is one, too): the row, which takes a third of the time, so that
    // the clock gets round to everybody. The whole screen is owed.
    if (full && busy && paced_ && lightClock_ && since < (int32_t)kBusyFullMs) {
        full = false;
        if (fullOwed_[r] < kMaxOwed) ++fullOwed_[r];
    }
    if (!full) flushClock(r);
    else flush(r, false, true);
}

// ── race events ────────────────────────────────────────────────────────────

void Engine::posMessage(int laps, int position, char* buf, size_t cap) const {
    if (opt_.positionMode && position > 0) snprintf(buf, cap, "POSN: %d | LAP: %d", position, laps);
    else snprintf(buf, cap, "LAP: %d", laps);
}

void Engine::onRaceStage(uint32_t now, const char* eventName, uint32_t countdownSec) {
    setNow(now);
    ++stageToken_;
    // Fresh race: drop pending clears and every per-pilot cache.
    for (auto& a : actions_) a.used = false;
    memset(refreshLeft_, 0, sizeof refreshLeft_);
    memset(settleLeft_, 0, sizeof settleLeft_);
    for (int s = 0; s < kPilots; ++s) {
        lap_[s].token++;
        finished_[s] = false;
        lastPos_[s][0] = '\0';
    }
    clockRunning_ = false;
    char ev[kTextMax + 1] = "";
    if (eventName) sanitize(eventName, ev, sizeof ev, true);
    for (int r = 0; r < kRecipients; ++r) {
        if (!isBroadcast(r)) continue;
        clearFrame(r);
        setText(r, opt_.status, opt_.stageMsg);
        if (ev[0]) setText(r, opt_.eventName, ev);
        if (countdownSec) {
            char n[12];
            snprintf(n, sizeof n, "%lu", (unsigned long)countdownSec);
            setText(r, opt_.raceClock, n);
        }
        flush(r, true);
    }
    // 3, 2, 1 a second apart, as the browsers count down.
    for (uint32_t i = 1; i < countdownSec; ++i)
        schedule(now + i * 1000u, Act::Count, -1, -1, -1, -1, stageToken_, (uint8_t)(countdownSec - i));
}

void Engine::onRaceStart(uint32_t now, uint32_t elapsedMs, uint32_t countdownSec, bool resumed) {
    setNow(now);
    ++stageToken_;
    clockDownSec_ = countdownSec;
    clockLeft_ = 0;
    if (opt_.showRaceClock) {
        clockRunning_ = true;
        clockBase_ = now - elapsedMs;
        clockSec_ = elapsedMs / 1000;
        clockOwed_ = 0;
        memset(fullOwed_, 0, sizeof fullOwed_);
    }
    // A pending "GO!" clear from an earlier start must not cut this one short.
    for (auto& a : actions_)
        if (a.used && a.kind == Act::ClearStart) a.used = false;
    char clock[12] = "";
    if (opt_.showRaceClock) {
        clockText(elapsedMs, clock, sizeof clock);
        strcpy(lastClock_, clock);
    }
    for (int r = 0; r < kRecipients; ++r) {
        if (!isBroadcast(r)) continue;
        if (!resumed) clearFrame(r);   // a resumed race keeps its lap rows
        clearRow(r, opt_.status.row);
        setText(r, opt_.status, opt_.startMsg);
        clearRow(r, opt_.raceClock.row);   // the 3-2-1 countdown, if any
        if (clock[0]) setText(r, opt_.raceClock, clock);
        flush(r);
        schedule(now + opt_.startUptimeDs * 100u, Act::ClearStart, r, opt_.status.row, -1, -1);
    }
}

void Engine::drawLap(int slot, bool clearFirst) {
    const LapInfo& li = lap_[slot].info;
    bool showPos = clearFirst || !finished_[slot];
    if (clearFirst) clearRow(slot, opt_.currentLap.row);
    if (showPos) setText(slot, opt_.currentLap, lastPos_[slot]);
    char t[16], msg[kTextMax + 1];
    formatTime(li.lapMs, t, sizeof t);
    setText(slot, opt_.lapResults, t);
    if (opt_.showBestLap && li.bestMs) {
        formatTime(li.bestMs, t, sizeof t);
        snprintf(msg, sizeof msg, "BEST: %s", t);
        setText(slot, opt_.bestLap, msg);
    }
    if (opt_.showTotalTime) {
        formatTime(li.totalMs, t, sizeof t);
        snprintf(msg, sizeof msg, "TOTAL: %s", t);
        setText(slot, opt_.totalTime, msg);
    }
    flush(slot);
}

void Engine::onLap(uint32_t now, int slot, const LapInfo& lap) {
    setNow(now);
    if (slot < 0 || slot >= kPilots || !rcpt_[slot].enabled || finished_[slot]) return;
    if (lap.holeshot || lap.laps <= 0) {   // RotorHazard: holeshot is lap 0, position only
        onPosition(now, slot, 0, lap.position);
        return;
    }
    SlotLap& sl = lap_[slot];
    sl.token++;
    sl.info = lap;
    sl.drawnAt = now;
    posMessage(lap.laps, lap.position, lastPos_[slot], sizeof lastPos_[slot]);
    drawLap(slot, true);
    uint32_t uptime = opt_.resultsUptimeDs * 100u;
    if (kLapRepeats > 0 && kLapRepeatMs < uptime)
        schedule(now + kLapRepeatMs, Act::LapRedraw, slot, -1, -1, -1, sl.token, 1);
    schedule(now + uptime, Act::ClearLapRow, slot, -1, -1, -1, sl.token);
}

void Engine::onPosition(uint32_t now, int slot, int laps, int position) {
    setNow(now);
    if (slot < 0 || slot >= kPilots || !rcpt_[slot].enabled || finished_[slot]) return;
    char msg[kTextMax + 1];
    posMessage(laps, position, msg, sizeof msg);
    if (strcmp(msg, lastPos_[slot]) == 0) return;   // unchanged: skip the RF traffic
    strcpy(lastPos_[slot], msg);
    clearRow(slot, opt_.currentLap.row);
    setText(slot, opt_.currentLap, msg);
    flush(slot);
}

void Engine::onLapEdit(uint32_t now, int slot, int laps, int position, uint32_t bestMs, bool finished) {
    setNow(now);
    if (slot < 0 || slot >= kPilots || !rcpt_[slot].enabled) return;
    lap_[slot].token++;   // pending redraws / clears of the old last lap
    lap_[slot].info.bestMs = bestMs;
    if (!finished && finished_[slot]) {
        finished_[slot] = false;
        clearRow(slot, opt_.status.row);
        clearRow(slot, opt_.results.row);
        clearRow(slot, opt_.results.row + 1);
    }
    clearRow(slot, opt_.lapResults.row);
    clearRow(slot, opt_.currentLap.row);
    if (position > 0) {
        posMessage(laps, position, lastPos_[slot], sizeof lastPos_[slot]);
        setText(slot, opt_.currentLap, lastPos_[slot]);
    } else {
        lastPos_[slot][0] = '\0';
    }
    clearRow(slot, opt_.bestLap.row);
    if (opt_.showBestLap && bestMs) {
        char t[16], msg[kTextMax + 1];
        formatTime(bestMs, t, sizeof t);
        snprintf(msg, sizeof msg, "BEST: %s", t);
        setText(slot, opt_.bestLap, msg);
    }
    flush(slot);
}

void Engine::onPilotDone(uint32_t now, int slot, int position, uint32_t totalMs) {
    setNow(now);
    if (slot < 0 || slot >= kPilots || !rcpt_[slot].enabled) return;
    finished_[slot] = true;
    clearRow(slot, opt_.currentLap.row);
    clearRow(slot, opt_.status.row);
    setText(slot, opt_.status, opt_.pilotDoneMsg);
    int8_t r1 = -1, r2 = -1;
    if (opt_.resultsMode) {
        char msg[kTextMax + 1], t[16];
        snprintf(msg, sizeof msg, "PLACEMENT: %d", position);
        setText(slot, opt_.results, msg);
        formatTime(totalMs, t, sizeof t);
        snprintf(msg, sizeof msg, "TOTAL TIME: %s", t);
        Pos second = {(int8_t)(opt_.results.row + 1), opt_.results.col};
        setText(slot, second, msg);
        r1 = opt_.results.row;
        r2 = second.row;
    }
    flush(slot);
    schedule(now + opt_.finishUptimeDs * 100u, Act::ClearRows, slot, opt_.status.row, r1, r2);
}

void Engine::onRaceStop(uint32_t now, int32_t finalMs) {
    setNow(now);
    ++stageToken_;   // stopped during the 3-2-1: no more digits
    bool hadClock = clockRunning_;
    char final[12] = "";
    if (hadClock) clockText(finalMs >= 0 ? (uint32_t)finalMs : now - clockBase_, final, sizeof final);
    clockRunning_ = false;
    // A pending "GO!" clear would wipe LAND NOW! off the status row.
    for (auto& a : actions_)
        if (a.used && a.kind == Act::ClearStart) a.used = false;
    for (int r = 0; r < kRecipients; ++r) {
        if (!isBroadcast(r)) continue;
        // The clock stops on the final time (the 3-2-1 goes, if stopped then).
        clearRow(r, opt_.raceClock.row);
        if (final[0]) setText(r, opt_.raceClock, final);
        if (r == kRd || !finished_[r]) setText(r, opt_.status, opt_.raceStopMsg);
        flush(r);
    }
}

void Engine::onLapsClear(uint32_t now) {
    setNow(now);
    ++stageToken_;
    for (auto& a : actions_) a.used = false;
    memset(refreshLeft_, 0, sizeof refreshLeft_);
    memset(settleLeft_, 0, sizeof settleLeft_);
    for (int s = 0; s < kPilots; ++s) {
        lap_[s].token++;
        finished_[s] = false;
        lastPos_[s][0] = '\0';
    }
    clockRunning_ = false;
    clearAll();
}

void Engine::onAnnounce(uint32_t now, const char* text) {
    setNow(now);
    char msg[kTextMax + 1];
    sanitize(text, msg, sizeof msg, true);
    if (!msg[0]) return;
    for (int r = 0; r < kRecipients; ++r) {
        if (!isBroadcast(r)) continue;
        setText(r, opt_.announcement, msg);
        flush(r);
        schedule(now + opt_.announceUptimeDs * 100u, Act::ClearRows, r, opt_.announcement.row, -1, -1);
    }
}

void Engine::test(uint32_t now, int idx) {
    setNow(now);
    for (int r = 0; r < kRecipients; ++r) {
        if (!rcpt_[r].enabled || (idx >= 0 && r != idx)) continue;
        Pos a = {5, -1}, b = {7, -1};
        setText(r, a, "OSD TEST");
        setText(r, b, "FPV C5 LAP TIMER");
        flush(r);
        schedule(now + 5000, Act::ClearRows, r, 5, 7, -1);
    }
}

void Engine::clearAll() {
    for (int r = 0; r < kRecipients; ++r) {
        if (!rcpt_[r].enabled) continue;
        clearFrame(r);
        flush(r, true);
    }
}

}  // namespace osd
