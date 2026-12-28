#include "tour_store.h"
#include <LittleFS.h>
#include "data_model.h"
#include "event_log.h"
#include "race.h"
#include "sd_store.h"

namespace tourstore {
namespace {

const char* const kFile  = "/tour.json";
const char* const kTmp   = "/tour.tmp";            // until it is all written
const char* const kSdTmp = "/tour_progress.tmp";

SemaphoreHandle_t mtx;
SemaphoreHandle_t fsMtx;            // LittleFS being written or unmounted
bool              fsOff = false;    // under fsMtx
BufPtr            cur;              // under mtx
char              sdPath[40] = "";  // under mtx
volatile uint32_t revNow  = 1;
volatile uint32_t revFile = 1;      // the revision in LittleFS
volatile uint32_t sdDueAt = 0;      // when the last save came in (0: on the card)
volatile bool     hurry   = false;  // a restart waits for the write (flush())

struct Lock {
    Lock() { xSemaphoreTake(mtx, portMAX_DELAY); }
    ~Lock() { xSemaphoreGive(mtx); }
};

bool writeFile(const BufPtr& b) {
    if (!b) return !LittleFS.exists(kFile) || LittleFS.remove(kFile);
    File f = LittleFS.open(kTmp, "w");
    if (!f) return false;
    size_t put = 0;
    while (put < b->len) {   // a flash block (4 KB) at a time
        size_t n = min((size_t)4096, b->len - put);
        if (f.write(b->data + put, n) != n) break;
        put += n;
        // Erasing a block (some 45 ms) stops both cores: the C5's readings of
        // that time are lost, and the web server waits for the file system. A
        // short pause lets a page being opened (and all the others with it) go
        // on. With the race's clock running, one block now and then: the pass
        // times stay right (the largest tournament takes a minute that way).
        if (put < b->len) vTaskDelay(pdMS_TO_TICKS(raceCore.running() && !hurry ? 400 : 10));
    }
    f.close();
    if (put != b->len) { LittleFS.remove(kTmp); return false; }
    return LittleFS.rename(kTmp, kFile);   // nobody else opens it
}

// r: the revision copied. A newer one saved meanwhile ends it: that one goes
// into LittleFS first and is copied after. A large tournament takes the card
// a while, and a power cut in that time brought back the version before.
bool copyToSd(const BufPtr& b, const char* dest, uint32_t r) {
    size_t off = 0;
    while (off < b->len) {   // piece by piece: the card is free in between
        if (revNow != r && sdDueAt) return true;   // (the next one starts the file afresh)
        // Each piece opens the file and finds its end again: not too small.
        size_t n = min((size_t)16384, b->len - off);
        if (!sdAppendFile(kSdTmp, b->data + off, n, off == 0)) break;
        off += n;
        // loop() runs on this core at this priority: without a pause the card
        // was taken again before it got its turn, and it stood still (no race
        // start, no RSSI) until all of the tournament was copied.
        vTaskDelay(2);
    }
    if (off == b->len && sdReplaceFile(kSdTmp, dest)) return true;
    if (off) sdDeleteFile(kSdTmp);
    return false;
}

}  // namespace

Buf::Buf(size_t n) : data((uint8_t*)ps_malloc(n)), len(n) {
    if (!data) data = (uint8_t*)malloc(n);
}

void begin() {
    mtx = xSemaphoreCreateMutex();
    fsMtx = xSemaphoreCreateMutex();
    if (!LittleFS.exists(kFile)) return;
    File f = LittleFS.open(kFile, "r");
    size_t n = f ? f.size() : 0;
    if (!n || n > kMax) return;
    auto b = std::make_shared<Buf>(n);
    if (b->data && f.read(b->data, n) == n) cur = b;
    Serial.printf("[Tour] loaded, %u bytes\n", (unsigned)n);
}

BufPtr get() {
    Lock l;
    return cur;
}

uint32_t rev() { return revNow; }

void set(BufPtr b, const char* path) {
    if (b && !b->len) b = nullptr;
    {
        Lock l;
        cur.swap(b);   // the old one is freed once nobody is sending it
        if (cur) strlcpy(sdPath, path, sizeof sdPath);
        sdDueAt = cur ? (millis() | 1) : 0;
        revNow = revNow + 1;
    }
}

void service(uint32_t now) {
    static uint32_t retryAt = 0;
    static bool failed = false;
    if (revFile != revNow && (!retryAt || (int32_t)(now - retryAt) >= 0)) {
        BufPtr b;
        uint32_t r;
        {
            Lock l;
            b = cur;
            r = revNow;
        }
        xSemaphoreTake(fsMtx, portMAX_DELAY);
        bool off = fsOff, ok = !off && writeFile(b);
        xSemaphoreGive(fsMtx);
        if (off) retryAt = (now + 1000) | 1;   // a new web UI is being written
        else if (ok) {
            revFile = r;
            retryAt = 0;
            failed = false;
        } else {
            retryAt = (now + 2000) | 1;
            if (!failed) logEvent(LOG_S3, LOG_WARN, "大会の内部保存に失敗（再試行中）");
            failed = true;
        }
    }
    // Onto the SD card a little after a save (saves come in bursts), not
    // during a race (the card is the race's). A save meanwhile: copied next.
    uint32_t due = sdDueAt;
    if (!due || millis() - due < 2000) return;
    // Saved again while the flash was being written: that one goes there
    // first, too (the card is slower and the flash is what a restart reads).
    if (revFile != revNow && !retryAt) return;
    {
        Guard g;
        if (raceCore.running() || raceCore.paused()) return;
    }
    BufPtr b;
    uint32_t r;
    char dest[sizeof sdPath];
    {
        Lock l;
        b = cur;
        r = revNow;
        memcpy(dest, sdPath, sizeof dest);
        if (sdDueAt == due) sdDueAt = 0;
    }
    if (b && !copyToSd(b, dest, r)) Serial.println("[Tour] not copied to the SD card");
}

void flush(uint32_t ms) {
    hurry = true;
    for (uint32_t t0 = millis(); revFile != revNow && millis() - t0 < ms;) delay(20);
    hurry = false;
}

void fsEnd() {
    xSemaphoreTake(fsMtx, portMAX_DELAY);
    fsOff = true;
    LittleFS.end();
    xSemaphoreGive(fsMtx);
}

void fsBegin() {
    xSemaphoreTake(fsMtx, portMAX_DELAY);
    fsOff = !LittleFS.begin();
    if (!fsOff) revFile = 0;   // gone with the old web UI: write it again
    xSemaphoreGive(fsMtx);
}

}  // namespace tourstore
