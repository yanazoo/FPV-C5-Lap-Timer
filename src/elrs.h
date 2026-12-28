// ELRS backpack OSD over elrs-netpack: the firmware side of vrxc_elrs.
//
// An osd::Engine (lib/timer_core) runs in its own task and sends MSP to
//   * TCP: the elrs-netpack XIAO (elrs-xiao-webui, port 8080), which joins
//     this timer's WiFi AP, exactly as RotorHazard + vrxc_elrs would, or
//   * UART: the elrs-netpack ESP-NOW bridge (Wrover-E / XIAO ESP32-C3)
//     wired to the S3.
// Race code posts events with the elrs*() calls below; they never block.
#pragma once
#include <Arduino.h>
#include "osd_engine.h"

struct ElrsStatus {
    bool connected;
    char peer[40];       // "20.0.0.2:8080" / "UART"
    char version[16];    // backpack version reported over TCP, if any
    uint32_t bytesSent;
};

// The race director's switch path: does the bridge filter for the RD (it
// passes on only the RD's frames), switch frames dropped because it didn't
// and was on a pilot's UID, and UART receive buffer overflows.
struct ElrsRdDiag {
    bool     filter;
    uint32_t ignored;
    uint32_t uartLost;
    uint32_t heard;        // switch frames that reached the timer
    uint32_t heardAgoMs;   // the last one, ms ago (heard > 0)
    bool     heardOn;      // its state
    // The UART bridge paces the OSD (v2.3.11+, for a channel full of radios):
    // 1 yes, 0 no (an older one), -1 the netpack is in use instead.
    int8_t   pace;
    // The bridge's radio answers the RD's all the time (v2.3.11+): 1 yes,
    // 0 only between the OSD (an older bridge), 2 the same with a new one
    // (its second address didn't come up), -1 no RD phrase, or no bridge yet.
    int8_t   answers;
};
ElrsRdDiag elrsRdDiag();

void elrsBegin();
// Roster, active slots or ELRS settings changed: recompute recipients.
void elrsConfigChanged();
// Transport settings changed: drop the connection and reconnect.
void elrsReconnect();
const char* elrsLostWhy();   // why the netpack connection last ended ("WiFi", "送信 104", "相手側")

void elrsRaceStage();
// countdownSec > 0: timed race, the goggles' race clock counts down.
// The race clock had run elapsedMs at millis() == at. resumed: a paused race
// goes on (the goggles keep their lap rows); otherwise a new race.
void elrsRaceStart(uint32_t elapsedMs, uint32_t countdownSec, bool resumed, uint32_t at);
void elrsLap(int slot, const osd::LapInfo& lap);
void elrsPosition(int slot, int laps, int position);
void elrsPilotDone(int slot, int position, uint32_t totalMs);
// elapsedMs: the race time it stopped on (shown on the race clock row).
void elrsRaceStop(uint32_t elapsedMs);
void elrsLapsClear();
void elrsAnnounce(const char* text);
void elrsTest(int slot);
// A lap was deleted: the pilot's lap count, position and best lap again.
void elrsLapEdit(int slot, int laps, int position, uint32_t bestMs, bool finished);   // -1 = every OSD recipient

ElrsStatus elrsStatus();
// ESP-NOW can be received: ELRS on and the bridge watching for pilots'
// radios (elrs-netpack v2.11+; it answered within the last 12 s). Without
// it, automatic assignment and taking VTX settings are off (manual).
bool elrsLinkWatch();
// WiFi transport chosen but the netpack XIAO not connected (it may need a
// free place on this timer's access point), and its last address (0: none).
bool     elrsWantsNetpack();
uint32_t elrsNetpackIp();
