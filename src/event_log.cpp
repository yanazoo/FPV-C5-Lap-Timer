#include "event_log.h"
#include <ArduinoJson.h>
#include <time.h>
#include "data_model.h"
#include "sd_store.h"

namespace {

struct Entry {
    uint32_t seq;
    uint32_t ms;        // millis() at the event
    time_t   utc;       // 0: the timer didn't know the date
    uint16_t mhz[8];
    uint16_t sentMin;   // channel lists sent in the 60 s before
    LogSrc   src;
    LogKind  kind;
    char     detail[48];
};

Entry*       ring = nullptr;   // LOG_LINES, PSRAM when there is some
uint32_t     nextSeq = 1;      // seq of the next entry
uint32_t     sdDoneSeq = 1;    // entries below this were written (or skipped) for the SD
uint32_t     clearSeq = 1;     // the page's view starts here
portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;

const char* srcName(LogSrc s) { return s == LOG_C5 ? "C5" : "S3"; }

const char* kindName(LogKind k) {
    switch (k) {
        case LOG_INFO: return "情報";
        case LOG_FAULT: return "異常";
        case LOG_BACK: return "復帰";
        case LOG_WARN: return "警告";
        case LOG_CHANNELS: return "チャネル送信";
    }
    return "?";
}

bool ensureRing() {
    if (ring) return true;
    ring = (Entry*)heap_caps_calloc(LOG_LINES, sizeof(Entry), MALLOC_CAP_SPIRAM);
    if (!ring) ring = (Entry*)calloc(LOG_LINES, sizeof(Entry));
    return ring != nullptr;
}

// Copy of the entries still in the ring from seq `from`, oldest first.
int snapshot(uint32_t from, Entry* out, int cap, bool view) {
    if (!ring) return 0;
    portENTER_CRITICAL(&mux);
    uint32_t first = nextSeq > LOG_LINES ? nextSeq - LOG_LINES : 1;
    if (from < first) from = first;
    if (view && from < clearSeq) from = clearSeq;
    int n = 0;
    for (uint32_t s = from; s < nextSeq && n < cap; s++) out[n++] = ring[s % LOG_LINES];
    portEXIT_CRITICAL(&mux);
    return n;
}

bool hasMhz(const Entry& e) {
    for (int i = 0; i < 8; i++)
        if (e.mhz[i]) return true;
    return e.src == LOG_C5;
}

void csvLine(const Entry& e, String& out) {
    char when[24];
    sdLocalTime(e.utc, when, sizeof when);
    char line[224];
    // The detail never holds a comma or quote (fixed texts), so no quoting.
    int k = snprintf(line, sizeof line, "%s,%lu.%03lu,%s,%s,%s", when, (unsigned long)(e.ms / 1000),
                     (unsigned long)(e.ms % 1000), srcName(e.src), kindName(e.kind), e.detail);
    bool ch = hasMhz(e);
    for (int i = 0; i < 8; i++) k += ch ? snprintf(line + k, sizeof line - k, ",%u", e.mhz[i])
                                        : snprintf(line + k, sizeof line - k, ",");
    if (ch) snprintf(line + k, sizeof line - k, ",%u\r\n", e.sentMin);
    else snprintf(line + k, sizeof line - k, ",\r\n");
    out += line;
}

const char kHeader[] =
    "\xEF\xBB\xBF日時,起動後秒,機器,種類,内容,Ch1,Ch2,Ch3,Ch4,Ch5,Ch6,Ch7,Ch8,直前60秒のチャネル送信\r\n";

}  // namespace

void logEvent(LogSrc src, LogKind kind, const char* detail, const uint16_t* mhz, uint32_t sentMin) {
    if (!ensureRing()) return;
    time_t now = sdClockKnown() ? time(nullptr) : 0;
    uint32_t ms = millis();
    portENTER_CRITICAL(&mux);
    Entry& e = ring[nextSeq % LOG_LINES];
    e.seq = nextSeq++;
    e.ms = ms;
    e.utc = now;
    for (int i = 0; i < 8; i++) e.mhz[i] = mhz ? mhz[i] : 0;
    e.sentMin = (uint16_t)(sentMin > 65535 ? 65535 : sentMin);
    e.src = src;
    e.kind = kind;
    strlcpy(e.detail, detail ? detail : "", sizeof e.detail);
    portEXIT_CRITICAL(&mux);
    Serial.printf("[Log] %s %s %s\n", srcName(src), kindName(kind), detail ? detail : "");
}

void logLoop() {
    static uint32_t lastTry = 0;
    uint32_t now = millis();
    if (now - lastTry < 1000) return;   // at most once a second
    lastTry = now;
    if (sdDoneSeq >= nextSeq) return;
    if (!sdPresent) {
        sdDoneSeq = nextSeq;   // no card: these stay in RAM only
        return;
    }
    static Entry batch[16];
    int n = snapshot(sdDoneSeq, batch, 16, false);
    if (!n) {
        sdDoneSeq = nextSeq;
        return;
    }
    int32_t size = sdFileSize(LOG_FILE);
    if (size >= (int32_t)LOG_SD_MAX) {
        sdReplaceFile(LOG_FILE, LOG_OLD);   // replaces the old one
        size = -1;
    }
    String out;
    if (size <= 0) out += kHeader;
    for (int i = 0; i < n; i++) csvLine(batch[i], out);
    // A failed write (card busy or pulled) is not retried: the RAM log keeps it.
    sdAppendFile(LOG_FILE, (const uint8_t*)out.c_str(), out.length(), size <= 0);
    sdDoneSeq = batch[n - 1].seq + 1;
}

String logJson() {
    Entry* all = (Entry*)heap_caps_malloc(sizeof(Entry) * LOG_LINES, MALLOC_CAP_SPIRAM);
    if (!all) all = (Entry*)malloc(sizeof(Entry) * LOG_LINES);
    if (!all) return R"({"rows":[]})";
    int n = snapshot(0, all, LOG_LINES, true);
    JsonDocument d;
    d["sd"] = sdPresent;
    d["file"] = LOG_FILE;
    d["max"] = LOG_LINES;
    JsonArray rows = d["rows"].to<JsonArray>();
    char when[24];
    for (int i = n - 1; i >= 0; i--) {
        const Entry& e = all[i];
        JsonObject r = rows.add<JsonObject>();
        sdLocalTime(e.utc, when, sizeof when);
        r["t"] = when;
        r["ms"] = e.ms;
        r["src"] = srcName(e.src);
        r["kind"] = (int)e.kind;
        r["detail"] = e.detail;
        if (hasMhz(e)) {
            JsonArray m = r["mhz"].to<JsonArray>();
            for (int k = 0; k < 8; k++) m.add(e.mhz[k]);
            r["sent"] = e.sentMin;
        }
    }
    free(all);
    String s;
    serializeJson(d, s);
    return s;
}

String logCsv() {
    Entry* all = (Entry*)heap_caps_malloc(sizeof(Entry) * LOG_LINES, MALLOC_CAP_SPIRAM);
    if (!all) all = (Entry*)malloc(sizeof(Entry) * LOG_LINES);
    if (!all) return String(kHeader);
    int n = snapshot(0, all, LOG_LINES, true);
    String out;
    out.reserve(sizeof kHeader + n * 100);
    out += kHeader;
    for (int i = 0; i < n; i++) csvLine(all[i], out);
    free(all);
    return out;
}

void logClear() {
    portENTER_CRITICAL(&mux);
    clearSeq = nextSeq;
    portEXIT_CRITICAL(&mux);
}
