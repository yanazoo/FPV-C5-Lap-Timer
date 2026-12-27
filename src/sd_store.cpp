#include <ArduinoJson.h>
#include <SD.h>
#include <SPI.h>
#include <sys/time.h>
#include <time.h>
#include "ff.h"
#include "diskio_impl.h"
#include "sd_store.h"
#include "uid_text.h"
#include "race_files.h"
#include "utf8.h"
#include "data_model.h"
#include "nvs_store.h"
#include "race.h"
#include "ws_handler.h"
#include "tour_store.h"

bool sdPresent     = false;
bool sdPollEnabled = false;

// SD is used from the web server task and loop(). Lock order: gLock, then
// sdMutex; code holding sdMutex never takes gLock.
static SemaphoreHandle_t sdMutex;
// A format (sdEraseStart) is running: the card is left to it, and every
// other SD call returns at once (a web request waiting for the lock would
// set off the AsyncTCP watchdog, as the format itself used to).
static volatile bool eraseRunning = false;
struct SdGuard {
    SdGuard()  { xSemaphoreTakeRecursive(sdMutex, portMAX_DELAY); }
    ~SdGuard() { xSemaphoreGiveRecursive(sdMutex); }
};

static SPIClass sdSpi(FSPI);

// The card's FATFS drive number (0xFF: not mounted), for sdListJson().
static uint8_t sdDrive = 0xFF;

static bool mount() {
    SD.end();
    sdDrive = 0xFF;
    // SD.begin() takes the first free FATFS drive: this one.
    BYTE pdrv = 0xFF;
    if (ff_diskio_get_drive(&pdrv) != ESP_OK) pdrv = 0xFF;
    bool ok = SD.begin(SD_CS_PIN, sdSpi, 4000000);
    if (ok) sdDrive = pdrv;
    return ok;
}

static void sendStatus() {
    char buf[48];
    snprintf(buf, sizeof buf, R"({"type":"sd_status","present":%s})", sdPresent ? "true" : "false");
    wsText(buf);
}

static void sdHotplugTask(void*);

void sdInit() {
    sdMutex = xSemaphoreCreateRecursiveMutex();
    sdSpi.begin(SD_SCK_PIN, SD_MISO_PIN, SD_MOSI_PIN, SD_CS_PIN);
    SdGuard g;
    sdPresent = mount();
    if (sdPresent) Serial.printf("[SD] card OK  %lluMB\n", SD.cardSize() / (1024ULL * 1024ULL));
    else Serial.println("[SD] no card");
    xTaskCreatePinnedToCore(sdHotplugTask, "sdplug", 8192, nullptr, 1, nullptr, 1);
}

void sdShutdown() {
    SdGuard g;
    if (sdPresent) SD.end();
    sdPresent = false;
    sdDrive = 0xFF;
}

// Is the card still there / has one been put in? The only way to tell is
// to mount it again, which takes a while (longer with no card). So this
// runs in a task of its own, not in loop(): there it held up the race loop
// (start requests, telemetry, the microphone) every time it ran. Only while
// an admin has the settings or SD tab open, and never during a race or a
// start (the card is left alone then).
static void sdCheckHotplug(uint32_t now) {
    static uint32_t last = 0;
    if (now - last < (sdPresent ? 3000UL : 1000UL)) return;
    last = now;
    if (eraseRunning) return;   // formatting: the card is busy (never wait for it)
    SdGuard g;
    if (raceActive()) return;   // a start came while waiting for the card
    bool present = mount();
    if (present != sdPresent) {
        sdPresent = present;
        Serial.printf("[SD] %s\n", present ? "inserted" : "removed");
        sendStatus();
    }
}

static void sdHotplugTask(void*) {
    for (;;) {
        if (sdPollEnabled && !raceActive()) sdCheckHotplug(millis());
        tourstore::service(millis());   // the tournament, after a save
        vTaskDelay(pdMS_TO_TICKS(100));
    }
}

// Race files: race_NNN.csv, or race_NNN_YYYYMMDD_HHMM.csv once the timer
// knew the date (racefiles:: in timer_core). The oldest is found by the date
// in the name, so numbers can start again at 000 after 999.
static int raceNum(const char* name) { return racefiles::number(name); }

// One pass over the card's root: how many race files, the newest one's
// number and the oldest one's path.
//
// Names only (getNextFileName). openNextFile() opened every entry, each a
// search of the directory from its top (twice: stat, then open), over SPI
// at 4 MHz: the time grew with the square of the files on the card. With a
// day or two of races saved (the default keeps every race), saving one
// (Clear) took seconds, holding the race lock and the web server, and past
// 5 s the web server's watchdog restarted the timer.
struct RaceFiles {
    int count = 0, newestN = -1;
    String newest, oldest;
};
static RaceFiles scanRaceFiles() {
    RaceFiles r;
    File root = SD.open("/");
    if (!root) return r;
    bool isDir = false;
    for (String path = root.getNextFileName(&isDir); path.length(); path = root.getNextFileName(&isDir)) {
        const char* name = path.c_str() + path.lastIndexOf('/') + 1;
        if (isDir || raceNum(name) < 0) continue;
        r.count++;
        if (r.newest.isEmpty() || racefiles::older(r.newest.c_str(), name)) r.newest = name, r.newestN = raceNum(name);
        if (r.oldest.isEmpty() || racefiles::older(name, r.oldest.c_str() + 1)) r.oldest = path;
    }
    root.close();
    return r;
}

// Next number: one past the newest race's, 999 -> 000.
static int findNextRaceNum() {
    RaceFiles r = scanRaceFiles();
    return (r.newestN + 1) % racefiles::kNumbers;
}

// Rotate mode: delete the oldest race (by the date in its name) until fewer
// than keep remain.
static void pruneRaceFiles(int keep) {
    for (int guard = 0; guard < 1000; guard++) {
        RaceFiles r = scanRaceFiles();
        if (r.count < keep || r.oldest.isEmpty()) break;
        Serial.printf("[SD] rotate: delete %s\n", r.oldest.c_str());
        if (!SD.remove(r.oldest)) break;
    }
}

// ── Wall clock ─────────────────────────────────────────────────────────────
static bool   clockValid = false;
static int    clockTzMin = 0;
static time_t raceStartUtc = 0;    // 0 = clock unknown when the race started
static int    raceStartTz = 0;
static uint8_t raceStartRank = 0, raceStartLastLap = 1;

void sdSetClock(int64_t epochMs, int tzMin) {
    if (epochMs < 1600000000000LL) return;   // not a real date
    struct timeval tv;
    tv.tv_sec  = (time_t)(epochMs / 1000);
    tv.tv_usec = (suseconds_t)((epochMs % 1000) * 1000);
    settimeofday(&tv, nullptr);
    clockTzMin = constrain(tzMin, -14 * 60, 14 * 60);
    if (!clockValid) Serial.printf("[Clock] set from browser (UTC%+d min)\n", clockTzMin);
    clockValid = true;
}

bool sdClockKnown() { return clockValid; }

void sdLocalTime(time_t utc, char* out, size_t cap) {
    if (!cap) return;
    out[0] = 0;
    if (!clockValid || !utc) return;
    time_t local = utc + (time_t)clockTzMin * 60;
    struct tm lt = {};
    gmtime_r(&local, &lt);
    snprintf(out, cap, "%04d-%02d-%02d %02d:%02d:%02d", lt.tm_year + 1900, lt.tm_mon + 1, lt.tm_mday, lt.tm_hour,
             lt.tm_min, lt.tm_sec);
}

void sdNoteRaceStart() {
    raceStartUtc     = clockValid ? time(nullptr) : 0;
    raceStartTz      = clockTzMin;
    raceStartRank    = raceRules.rankMode;
    raceStartLastLap = raceRules.countLastLap ? 1 : 0;
}

// CSV cells: commas and line breaks would break the columns.
static String cell(const char* s) {
    String o(s);
    o.replace(",", " ");
    o.replace("\n", " ");
    o.replace("\r", " ");
    return o;
}

// The local time of the race's start (zeros if the timer didn't know it).
static struct tm raceStartLocal() {
    struct tm lt = {};
    if (raceStartUtc) {
        time_t local = raceStartUtc + (time_t)raceStartTz * 60;
        gmtime_r(&local, &lt);
    }
    return lt;
}

// One race's CSV (SD lock held by the caller): the #FPVC5 line, then a row
// per pass. Over any file of that name.
static bool writeRace(const char* path, const race::Core& c, uint32_t elapsedMs) {
    struct tm lt = raceStartLocal();
    File f = SD.open(path, FILE_WRITE);
    if (!f) return false;
    f.print("\xEF\xBB\xBF");   // UTF-8 BOM so Excel shows Japanese names
    // One "#FPVC5" line with when the race started and its rules, for the
    // results viewer (older files have none; readers skip lines with "#").
    char when[40] = "";
    if (raceStartUtc) {
        const struct tm& t = lt;
        int tz = raceStartTz < 0 ? -raceStartTz : raceStartTz;
        snprintf(when, sizeof when, "%04d-%02d-%02dT%02d:%02d:%02d%c%02d:%02d", t.tm_year + 1900, t.tm_mon + 1,
                 t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec, raceStartTz < 0 ? '-' : '+', tz / 60, tz % 60);
    }
    f.printf("#FPVC5,v=1,start=%s,mode=%s,laps=%u,rank=%u,limit_s=%lu,lastlap=%u,elapsed_ms=%lu,event=%s\n", when,
             c.lapMode == race::LapMode::Holeshot ? "holeshot" : "immediate", c.totalLaps,
             raceStartRank, (unsigned long)(c.timeLimitMs / 1000), raceStartLastLap,
             (unsigned long)elapsedMs, cell(elrsCfg.eventName).c_str());
    f.println("Slot,Name,FreqMHz,Lap,LapTime_ms,PeakRSSI,Timestamp_ms");
    int perSlot[MAX_ACTIVE] = {0};
    // Holeshot mode: the first pass is the holeshot, lap 0 (as on the race tab).
    int first = c.lapMode == race::LapMode::Holeshot ? 0 : 1;
    for (int i = 0; i < c.lapCount(); i++) {
        const race::Lap& l = c.lap(i);
        int lapNo = (l.slot >= 0 && l.slot < MAX_ACTIVE) ? first + perSlot[l.slot]++ : 0;
        bool known = rosterValid(l.rosterIdx);
        f.printf("%d,%s,%u,%d,%lu,%d,%lu\n", l.slot, known ? cell(roster[l.rosterIdx].name).c_str() : "---",
                 known ? roster[l.rosterIdx].freqMhz : 0, lapNo, (unsigned long)l.lapMs, l.rssi,
                 (unsigned long)l.ts);
    }
    f.close();
    Serial.printf("[SD] saved %s\n", path);
    return true;
}

bool sdSaveRace(String* savedPath) {
    if (eraseRunning) return false;   // formatting: the card is busy (never wait for it)
    SdGuard g;
    if (!sdPresent) return false;
    if (settings.sdLogMode == 1) pruneRaceFiles(SD_MAX_RACE_FILES);
    // The race's local start time, when the timer knew the date: in the
    // file name (race_012_20261108_1432.csv) and on the #FPVC5 line.
    struct tm lt = raceStartLocal();
    char path[48];
    int no = findNextRaceNum();
    if (raceStartUtc)
        snprintf(path, sizeof path, "/race_%03d_%04d%02d%02d_%02d%02d.csv", no, lt.tm_year + 1900, lt.tm_mon + 1,
                 lt.tm_mday, lt.tm_hour, lt.tm_min);
    else
        snprintf(path, sizeof path, "/race_%03d.csv", no);
    // A file of that name already there (numbers restart at 000): take the
    // next free number instead of overwriting it.
    for (int i = 0; i < racefiles::kNumbers && SD.exists(path); i++) {
        no = (no + 1) % racefiles::kNumbers;
        if (raceStartUtc)
            snprintf(path, sizeof path, "/race_%03d_%04d%02d%02d_%02d%02d.csv", no, lt.tm_year + 1900,
                     lt.tm_mon + 1, lt.tm_mday, lt.tm_hour, lt.tm_min);
        else
            snprintf(path, sizeof path, "/race_%03d.csv", no);
    }
    if (!writeRace(path, raceCore, raceCore.elapsed(millis()))) return false;
    if (savedPath) *savedPath = path;
    return true;
}

bool sdRewriteRace(const String& path, const race::Core& c, uint32_t elapsedMs) {
    if (eraseRunning) return false;   // formatting: the card is busy (never wait for it)
    SdGuard g;
    if (!sdPresent || !path.length() || !SD.exists(path)) return false;
    return writeRace(path.c_str(), c, elapsedMs);
}

String sdStampedName(const char* base, const char* ext) {
    char p[48];
    if (!clockValid) {
        snprintf(p, sizeof p, "/%s%s", base, ext);
        return p;
    }
    time_t local = time(nullptr) + (time_t)clockTzMin * 60;
    struct tm lt = {};
    gmtime_r(&local, &lt);
    snprintf(p, sizeof p, "/%s_%04d%02d%02d_%02d%02d%s", base, lt.tm_year + 1900, lt.tm_mon + 1, lt.tm_mday,
             lt.tm_hour, lt.tm_min, ext);
    return p;
}

bool sdBackupName(const String& path, const char* base, const char* ext) {
    String head = String("/") + base, tail = ext;
    if (!path.startsWith(head) || !path.endsWith(tail)) return false;
    String mid = path.substring(head.length(), path.length() - tail.length());
    if (!mid.length()) return true;   // pilots.csv
    if (mid.length() != 14 || mid[0] != '_' || mid[9] != '_') return false;   // _YYYYMMDD_HHMM
    for (int i = 1; i < 14; i++)
        if (i != 9 && !isdigit((unsigned char)mid[i])) return false;
    return true;
}

bool sdBackupRoster(String& path) {
    path = sdStampedName("pilots", ".csv");
    String csv = "\xEF\xBB\xBFname,yomi,freq,enter,exit,slot,bind,osd,uid\n";
    {
        Guard g;
        for (int i = 0; i < rosterCount; i++) {
            // The UID as six numbers with spaces (a spreadsheet keeps it as
            // text; hex digits only, as older files had, could turn into 0).
            char line[220], uid[24] = "";
            if (rosterUid[i].set) uidText(rosterUid[i].uid, uid, ' ');
            snprintf(line, sizeof line, "%s,%s,%u,%d,%d,%d,%s,%d,%s\n", cell(roster[i].name).c_str(),
                     cell(roster[i].yomi).c_str(), roster[i].freqMhz, rosterCal[i].enterRssi,
                     rosterCal[i].exitRssi, activeSlotOf(i), cell(roster[i].bind).c_str(), roster[i].osd ? 1 : 0, uid);
            csv += line;
        }
    }
    if (eraseRunning) return false;   // formatting: the card is busy (never wait for it)
    SdGuard g;
    if (!sdPresent) return false;
    File f = SD.open(path, FILE_WRITE);
    if (!f) return false;
    f.print(csv);
    f.close();
    return true;
}

static String field(const String& line, int idx) {
    int start = 0;
    for (int i = 0; i < idx; i++) {
        start = line.indexOf(',', start);
        if (start < 0) return "";
        start++;
    }
    int end = line.indexOf(',', start);
    return line.substring(start, end < 0 ? line.length() : end);
}

int sdRestoreRoster(const String& path) {
    if (!sdBackupName(path, "pilots", ".csv")) return -1;
    String csv;
    if (!sdReadFile(path, csv)) return -1;
    Guard g;
    rosterCount = 0;
    for (int s = 0; s < MAX_ACTIVE; s++) activePilots[s] = -1;
    int pos = 0;
    bool header = true;
    while (pos < (int)csv.length() && rosterCount < MAX_REGISTERED) {
        int nl = csv.indexOf('\n', pos);
        String line = csv.substring(pos, nl < 0 ? csv.length() : nl);
        pos = nl < 0 ? csv.length() : nl + 1;
        line.trim();
        if (!line.length()) continue;
        if (header) { header = false; continue; }
        if (line.indexOf(',') < 0) continue;
        int id = rosterCount++;
        PilotRoster& p = roster[id];
        memset(&p, 0, sizeof p);
        utf8::copy(p.name, field(line, 0).c_str(), sizeof p.name);
        utf8::copy(p.yomi, field(line, 1).c_str(), sizeof p.yomi);
        p.freqMhz = (uint16_t)field(line, 2).toInt();
        rosterCal[id].enterRssi = field(line, 3).length() ? field(line, 3).toInt() : DEFAULT_ENTER;
        rosterCal[id].exitRssi  = field(line, 4).length() ? field(line, 4).toInt() : DEFAULT_EXIT;
        int slot = field(line, 5).length() ? field(line, 5).toInt() : -1;
        if (slot >= 0 && slot < MAX_ACTIVE) activePilots[slot] = id;
        utf8::copy(p.bind, field(line, 6).c_str(), sizeof p.bind);
        p.osd = field(line, 7).toInt() != 0;
        // A pilot registered by the radio's UID: six numbers, or 12 hex
        // digits (files from v2.2.3); older files: none.
        String u = field(line, 8);
        u.trim();
        rosterUid[id] = {};
        if (u.length() && parseUid(u.c_str(), rosterUid[id].uid)) rosterUid[id].set = true;
    }
    bool ok = saveRosterAll();
    saveActive();
    return ok ? rosterCount : -2;   // -2: NVS full, not every pilot saved
}

String sdListJson() {
    JsonDocument doc;
    JsonArray arr = doc.to<JsonArray>();
    {
        if (eraseRunning) return "[]";   // formatting: the card is busy (never wait for it)
        SdGuard g;
        // Name, size and time straight from the directory (FATFS), in one
        // pass: through SD.open() every entry was opened and looked up
        // three times (see scanRaceFiles), seconds for a card with a few
        // hundred files, in the web server's task (its watchdog: 5 s).
        char root[4] = {(char)('0' + sdDrive), ':', '/', 0};
        FF_DIR dir;
        if (sdPresent && sdDrive != 0xFF && f_opendir(&dir, root) == FR_OK) {
            FILINFO fi;
            while (f_readdir(&dir, &fi) == FR_OK && fi.fname[0]) {
                if (fi.fattrib & AM_DIR) continue;
                JsonObject o = arr.add<JsonObject>();
                o["name"] = fi.fname;
                o["size"] = (uint32_t)fi.fsize;
                // As the VFS's stat() gives it (st_mtime).
                struct tm tm = {};
                tm.tm_mday = fi.fdate & 0x1f;
                tm.tm_mon  = ((fi.fdate >> 5) & 0xf) - 1;
                tm.tm_year = ((fi.fdate >> 9) & 0x7f) + 80;
                tm.tm_sec  = (fi.ftime & 0x1f) * 2;
                tm.tm_min  = (fi.ftime >> 5) & 0x3f;
                tm.tm_hour = (fi.ftime >> 11) & 0x1f;
                tm.tm_isdst = -1;
                time_t t = mktime(&tm);
                if (t > 1600000000) o["t"] = (uint32_t)t;   // only with the clock set
            }
            f_closedir(&dir);
        }
    }
    String s;
    serializeJson(doc, s);
    return s;
}

static bool safePath(const String& p) { return p.startsWith("/") && p.indexOf("..") < 0 && p.length() < 64; }

bool sdReadFile(const String& path, String& out) {
    if (!safePath(path)) return false;
    if (eraseRunning) return false;   // formatting: the card is busy (never wait for it)
    SdGuard g;
    if (!sdPresent) return false;
    File f = SD.open(path, FILE_READ);
    if (!f) return false;
    if (f.size() > 200000) { f.close(); return false; }   // race files are a few tens of KB
    out.reserve(f.size());
    out = f.readString();
    f.close();
    return true;
}

bool sdAppendFile(const String& path, const uint8_t* data, size_t len, bool first) {
    if (!safePath(path)) return false;
    if (eraseRunning) return false;   // formatting: the card is busy (never wait for it)
    SdGuard g;
    if (!sdPresent) return false;
    File f = SD.open(path, first ? FILE_WRITE : FILE_APPEND);
    if (!f) return false;
    size_t put = f.write(data, len);
    f.close();
    return put == len;
}

size_t sdReadAt(const String& path, size_t offset, uint8_t* out, size_t len) {
    if (!safePath(path)) return 0;
    if (eraseRunning) return 0;   // formatting: the card is busy (never wait for it)
    SdGuard g;
    if (!sdPresent) return 0;
    File f = SD.open(path, FILE_READ);
    if (!f) return 0;
    size_t n = f.seek(offset) ? f.read(out, len) : 0;
    f.close();
    return n;
}

int32_t sdFileSize(const String& path) {
    if (!safePath(path)) return -1;
    if (eraseRunning) return -1;   // formatting: the card is busy (never wait for it)
    SdGuard g;
    if (!sdPresent) return -1;
    File f = SD.open(path, FILE_READ);
    if (!f || f.isDirectory()) { if (f) f.close(); return -1; }
    int32_t n = (int32_t)f.size();
    f.close();
    return n;
}

bool sdReplaceFile(const String& from, const String& to) {
    if (!safePath(from) || !safePath(to)) return false;
    if (eraseRunning) return false;   // formatting: the card is busy (never wait for it)
    SdGuard g;
    if (!sdPresent) return false;
    if (SD.exists(to)) SD.remove(to);
    bool ok = SD.rename(from, to);
    if (ok) Serial.printf("[SD] wrote %s\n", to.c_str());
    return ok;
}

bool sdWriteFile(const String& path, const uint8_t* data, size_t len) {
    if (!safePath(path)) return false;
    if (eraseRunning) return false;   // formatting: the card is busy (never wait for it)
    SdGuard g;
    if (!sdPresent) return false;
    File f = SD.open(path, FILE_WRITE);
    if (!f) return false;
    size_t put = f.write(data, len);
    f.close();
    if (put != len) { SD.remove(path); return false; }
    Serial.printf("[SD] wrote %s (%u bytes)\n", path.c_str(), (unsigned)len);
    return true;
}

bool sdDeleteFile(const String& path) {
    if (!safePath(path)) return false;
    if (eraseRunning) return false;   // formatting: the card is busy (never wait for it)
    SdGuard g;
    return sdPresent && SD.remove(path);
}

// Remove a folder's contents (and the folder, unless it is the root).
// Names are collected a few at a time with the folder closed before
// deleting: removing entries while iterating skips some on FAT.
static int eraseDir(const String& dir) {
    int n = 0;
    for (;;) {
        String names[16];
        bool isDir[16];
        int k = 0;
        File d = SD.open(dir);
        if (!d) break;
        bool dirEntry = false;
        for (String path = d.getNextFileName(&dirEntry); path.length() && k < 16; path = d.getNextFileName(&dirEntry)) {
            names[k] = path;
            isDir[k] = dirEntry;
            k++;
        }
        d.close();
        if (!k) break;
        int removed = 0;
        for (int i = 0; i < k; i++) {
            int before = n;
            if (isDir[i]) n += eraseDir(names[i]);
            else if (SD.remove(names[i])) n++;
            if (!SD.exists(names[i])) removed++;
            else if (n == before) Serial.printf("[SD] could not delete %s\n", names[i].c_str());
        }
        if (!removed) break;   // stuck (read-only card?): stop instead of looping
    }
    if (dir != "/" && SD.rmdir(dir)) n++;
    return n;
}

// Format: deleting every file takes from a moment to minutes (a card with
// many races). It used to run in the web request (the AsyncTCP task),
// whose watchdog restarted the timer before it was done: the card was left
// as it was. Now its own task does it and tells the browsers when done.

static void eraseTask(void*) {
    int n;
    {
        SdGuard g;
        n = sdPresent ? eraseDir("/") : -1;
    }
    Serial.printf("[SD] format: erased %d entries\n", n);
    char b[64];
    snprintf(b, sizeof b, R"({"type":"sd_erased","ok":%s,"removed":%d})", n >= 0 ? "true" : "false", n < 0 ? 0 : n);
    wsText(b);
    eraseRunning = false;
    vTaskDelete(nullptr);
}

int sdEraseStart() {
    if (!sdPresent) return -1;
    if (eraseRunning) return 0;
    eraseRunning = true;
    // A deep stack: eraseDir goes down folder by folder, 16 names a level.
    if (xTaskCreate(eraseTask, "sdErase", 12288, nullptr, 1, nullptr) != pdPASS) {
        eraseRunning = false;
        return -1;
    }
    return 1;
}

bool sdErasing() { return eraseRunning; }
