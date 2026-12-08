// Event log of the timer (S3) and the C5 receiver, for tracking down faults:
//   S3: start (with the reset reason; a crash, watchdog or brown-out is a
//       fault), WiFi lost / back, netpack lost / back, battery low, memory low
//   C5: channel lists sent, the C5 leaving SCAN (a fault) and coming back
// The latest LOG_LINES in RAM for the web page (Log tab) and its CSV
// download; with an SD card each event is also appended to LOG_FILE, moved
// to LOG_OLD at LOG_SD_MAX bytes.
#pragma once
#include <Arduino.h>

#define LOG_LINES   300          // ~20 KB of RAM: days of normal use, hours of trouble
#define LOG_SD_MAX  1000000UL    // ~10,000 lines per file
#define LOG_FILE    "/timer_log.csv"
#define LOG_OLD     "/timer_log_old.csv"

enum LogSrc : uint8_t { LOG_S3 = 0, LOG_C5 = 1 };
enum LogKind : uint8_t { LOG_INFO = 0, LOG_FAULT = 1, LOG_BACK = 2, LOG_WARN = 3, LOG_CHANNELS = 4 };

// Any task; never blocks. mhz: the C5's channels (nullptr: none).
void logEvent(LogSrc src, LogKind kind, const char* detail, const uint16_t* mhz = nullptr, uint32_t sentMin = 0);
void logLoop();        // loop(): new events to the SD card
String logJson();      // {"sd":bool,"file":..,"rows":[...]} newest first
String logCsv();       // the RAM log as CSV (UTF-8 with BOM, for Excel)
void logClear();       // the page's view only (the SD file stays)
