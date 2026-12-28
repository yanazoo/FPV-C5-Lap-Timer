#pragma once
#include <Arduino.h>
#include <memory>

// The tournament (the web UI runs it; the timer only keeps it), held in
// PSRAM and written to LittleFS and the SD card in the background.
//
// It used to live in LittleFS alone, each GET streaming the file. LittleFS
// refuses to replace a file that is open: with any browser still reading the
// last version, the next save failed. The file grows with every round and
// more people watch, so past the first rounds saves failed more and more,
// and the browsers and the timer fell out of step.
namespace tourstore {

// The most a tournament may be. 40 pilots with every setting at its largest
// (8 to a heat, 7 going through, 5 lives, 8 minute heats) reaches about
// 400 KB; past the limit every save failed and the tournament was stuck.
// LittleFS (1.5 MB) holds it twice while saving. The web UI keeps under it
// (TOUR_MAX in tour.js: the same number).
constexpr size_t kMax = 512 * 1024;

struct Buf {
    uint8_t* data;
    size_t   len;
    explicit Buf(size_t n);
    ~Buf() { free(data); }
    Buf(const Buf&) = delete;
    Buf& operator=(const Buf&) = delete;
};
using BufPtr = std::shared_ptr<Buf>;

void     begin();                              // after LittleFS.begin()
BufPtr   get();                                // null: no tournament
uint32_t rev();                                // goes up with every save
// Null or empty: no tournament. sdPath: its copy on the SD card.
void     set(BufPtr b, const char* sdPath);
// Writes what is not saved yet. From the SD task (sd_store.cpp), so neither
// loop() nor the web server waits for the flash and the card.
void     service(uint32_t now);
// Before a restart: waits (up to ms) for a save still to be written.
void     flush(uint32_t ms);

// Around writing a new web UI, which takes the place of all of LittleFS:
// fsEnd() waits for a write under way and unmounts; fsBegin() mounts again
// and has the tournament written into the new one.
void     fsEnd();
void     fsBegin();

}  // namespace tourstore
