#include "sys_diag.h"
#include "event_log.h"
#include "fw_update.h"
#include <ArduinoJson.h>
#include <Preferences.h>
#include <WiFi.h>
#include <esp_ota_ops.h>
#include <esp_sleep.h>
#include <esp_system.h>
#include <esp_wifi.h>
#include <driver/temperature_sensor.h>
#include "data_model.h"
#include "sd_store.h"
#include "tour_store.h"
#include "wifi_mgr.h"

namespace {

esp_reset_reason_t bootReason = ESP_RST_UNKNOWN;
uint32_t crashes = 0, boots = 0, lastCrashBoot = 0;
uint8_t  lastCrash = 0;
volatile uint32_t restartAt = 0;   // millis(), 0 = none

// The chip temperature sensor, in one of two ranges (see sysCpuTemp()).
temperature_sensor_handle_t tsens = nullptr;
bool tsensHigh = true;   // 20-100 C, else -10-80 C

bool tsensOpen(bool high) {
    if (tsens) {
        temperature_sensor_disable(tsens);
        temperature_sensor_uninstall(tsens);
        tsens = nullptr;
    }
    temperature_sensor_config_t cfg = high ? (temperature_sensor_config_t)TEMPERATURE_SENSOR_CONFIG_DEFAULT(20, 100)
                                           : (temperature_sensor_config_t)TEMPERATURE_SENSOR_CONFIG_DEFAULT(-10, 80);
    if (temperature_sensor_install(&cfg, &tsens) != ESP_OK) { tsens = nullptr; return false; }
    if (temperature_sensor_enable(tsens) != ESP_OK) {
        temperature_sensor_uninstall(tsens);
        tsens = nullptr;
        return false;
    }
    tsensHigh = high;
    return true;
}

bool isCrash(esp_reset_reason_t r) {
    return r == ESP_RST_PANIC || r == ESP_RST_INT_WDT || r == ESP_RST_TASK_WDT || r == ESP_RST_WDT ||
           r == ESP_RST_BROWNOUT;
}

const char* reasonName(int r) {
    switch (r) {
        case ESP_RST_POWERON:   return "poweron";
        case ESP_RST_SW:        return "sw";
        case ESP_RST_DEEPSLEEP: return "restart";   // our restart (deep sleep 2 s)
        case ESP_RST_PANIC:     return "panic";
        case ESP_RST_INT_WDT:
        case ESP_RST_TASK_WDT:
        case ESP_RST_WDT:       return "watchdog";
        case ESP_RST_BROWNOUT:  return "brownout";
        case ESP_RST_EXT:       return "reset";
        case ESP_RST_USB:       return "usb";
        default:                return "other";
    }
}

}  // namespace

void sysBootNote() {
    bootReason = esp_reset_reason();
    Preferences p;
    p.begin("diag", false);
    boots = p.getUInt("boots", 0) + 1;
    p.putUInt("boots", boots);
    crashes = p.getUInt("crashes", 0);
    lastCrash = p.getUChar("last", 0);
    lastCrashBoot = p.getUInt("lastAt", 0);
    if (isCrash(bootReason)) {
        crashes++;
        lastCrash = (uint8_t)bootReason;
        lastCrashBoot = boots;
        p.putUInt("crashes", crashes);
        p.putUChar("last", lastCrash);
        p.putUInt("lastAt", lastCrashBoot);
    }
    p.end();
    Serial.printf("[Sys] start #%lu, reason: %s%s\n", (unsigned long)boots, reasonName(bootReason),
                  isCrash(bootReason) ? "  (after a crash)" : "");
    char d[48];
    snprintf(d, sizeof d, "%s #%lu (%s)", isCrash(bootReason) ? "クラッシュ後の起動" : "起動", (unsigned long)boots,
             reasonName(bootReason));
    logEvent(LOG_S3, isCrash(bootReason) ? LOG_FAULT : LOG_INFO, d);
}

void sysClearCrashes() {
    Preferences p;
    p.begin("diag", false);
    p.putUInt("crashes", 0);
    p.remove("last");
    p.remove("lastAt");
    p.end();
    crashes = 0;
    lastCrash = 0;
    lastCrashBoot = 0;
    Serial.println("[Sys] crash count cleared");
}

void sysRequestRestart(uint32_t inMs) { restartAt = millis() + (inMs ? inMs : 1); }

// loop() (laps, telemetry, status) held up: into the event log, the longest
// of each minute, to see what a slow timer was doing at the time.
static void watchStall(uint32_t now) {
    static uint32_t last = 0, worst = 0, saidAt = 0;
    uint32_t took = last ? now - last : 0;
    last = now;
    if (now > 10000 && took > 700 && took > worst) worst = took;   // not while starting up
    if (!worst || (saidAt && now - saidAt < 60000)) return;
    char d[48];
    snprintf(d, sizeof d, "処理の停滞 %lu ms", (unsigned long)worst);
    logEvent(LOG_S3, LOG_WARN, d);
    worst = 0;
    saidAt = now | 1;
}

void sysLogHeap() {
    char d[48];
    snprintf(d, sizeof d, "メモリ %lu KB（最小 %lu・連続 %lu）", (unsigned long)(ESP.getFreeHeap() / 1024),
             (unsigned long)(ESP.getMinFreeHeap() / 1024), (unsigned long)(ESP.getMaxAllocHeap() / 1024));
    logEvent(LOG_S3, LOG_INFO, d);
}

// Free memory running low (and recovering), into the event log; and every
// 15 minutes how much there is, the least so far and the largest block.
static void watchHeap(uint32_t now) {
    static uint32_t lastLook = 0;
    static bool low = false;
    if (now - lastLook < 5000) return;
    lastLook = now;
    uint32_t free = ESP.getFreeHeap();
    char d[48];
    static uint32_t noteAt = 0;
    if (now - noteAt >= 15 * 60000UL) {
        noteAt = now;
        sysLogHeap();
    }
    if (!low && free < 30000) {
        low = true;
        snprintf(d, sizeof d, "メモリ不足 %lu KB", (unsigned long)(free / 1024));
        logEvent(LOG_S3, LOG_WARN, d);
    } else if (low && free > 45000) {
        low = false;
        snprintf(d, sizeof d, "メモリ回復 %lu KB", (unsigned long)(free / 1024));
        logEvent(LOG_S3, LOG_BACK, d);
    }
}

void sysLoop(uint32_t now) {
    watchHeap(now);
    watchStall(now);
    uint32_t at = restartAt;
    if (!at || (int32_t)(now - at) < 0) return;
    restartAt = 0;
    Serial.println("[Sys] restarting");
    tourstore::flush(10000);   // a tournament just saved, still on its way to the flash (a large one takes seconds)
    ws.closeAll(1001, "restart");
    if (netIsAp()) esp_wifi_deauth_sta(0);   // every phone on our access point
    else {
        WiFi.setAutoReconnect(false);
        WiFi.disconnect(false);   // the router forgets us now, not after a timeout
    }
    delay(300);   // the frames go out
    sdShutdown();
    Serial.flush();
    // A new firmware written to the other app slot (update from the page):
    // reset instead. Waking from deep sleep, the bootloader starts the app it
    // started last time (it skips reading the OTA data), so the new firmware
    // would only run after a power cycle.
    if (esp_ota_get_boot_partition() != esp_ota_get_running_partition()) {
        delay(2000);   // as long as the sleep below: the router sees us gone
        esp_restart();
    }
    esp_sleep_enable_timer_wakeup(2000 * 1000);   // 2 s: off long enough for the router to see us gone
    esp_deep_sleep_start();
}

String sysJson() {
    JsonDocument d;
    d["uptime"]   = (uint32_t)(millis() / 1000);
    d["reason"]   = reasonName(bootReason);
    d["boots"]    = boots;
    d["crashes"]  = crashes;
    if (crashes) {
        d["lastCrash"]    = reasonName(lastCrash);
        d["lastCrashAgo"] = boots - lastCrashBoot;   // starts since then (0: this one)
    }
    d["heap"]     = ESP.getFreeHeap();
    d["heapMin"]  = ESP.getMinFreeHeap();
    d["heapMax"]  = ESP.getMaxAllocHeap();
    d["psram"]    = ESP.getFreePsram();
#ifndef FW_BUILD
#define FW_BUILD "?"
#endif
    d["build"]    = FW_BUILD;   // git commit (build_info.py)
    d["version"]  = fwVersion();
    String s;
    serializeJson(d, s);
    return s;
}

float sysCpuTemp() {
    if (!tsens && !tsensOpen(true)) return NAN;
    float t;
    if (temperature_sensor_get_celsius(tsens, &t) == ESP_OK) {
        // Near the range's edge: the other range next time (each is most
        // accurate inside its own span).
        if (tsensHigh && t < 22) tsensOpen(false);
        else if (!tsensHigh && t > 75) tsensOpen(true);
        return t;
    }
    // Out of this range: read again in the other one.
    if (!tsensOpen(!tsensHigh) || temperature_sensor_get_celsius(tsens, &t) != ESP_OK) return NAN;
    return t;
}
