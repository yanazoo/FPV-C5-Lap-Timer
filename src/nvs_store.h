#pragma once
#include <Arduino.h>

void loadAll();                 // roster, active slots, settings, ELRS, auth, AP
// false: NVS is full (the pilot is not saved).
bool saveRosterPilot(int i);
bool saveRosterAll();           // after a delete or restore (rewrites every pilot)
// NVS entries free for new data (-1: unknown), and what one more pilot takes.
int  nvsFreeEntries();
int  nvsPilotEntries(int i);
void saveActive();
void saveSettings();
void saveElrs();
void saveConnLimits();
void saveMic();
void saveStaIp();             // client mode address (applied after a reboot)
void saveAdminPassword(const String& pw);
// WiFi mode and both credential sets (applied after a reboot).
// staNets / staSel / staAuto / apChannel are set by the caller first.
void saveNet(uint8_t mode, const String& apS, const String& apP, uint16_t fallbackSec, uint16_t raceHoldSec);
