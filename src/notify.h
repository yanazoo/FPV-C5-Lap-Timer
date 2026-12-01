// Buzzer and notification LED, as elrs-netpack's (optional parts).
//
// Wiring (the pins elrs-netpack's "timer wiring" build uses, free on the
// timer): buzzer + on D5 / GPIO6 (− to GND), notification LED on D0 / GPIO1.
// The same board then works as a timer or as a netpack.
//
// Beeps: started (1 short); WiFi joined, or host mode up (2 short); the C5
// receiver or the netpack connected (1 short), lost (5 long); WiFi lost for
// 5 s in client mode (the buzzer for 5 s); back (2 short). A beep asked for
// while another sounds waits its turn.
// LED: a faint double pulse every 2 s when all is well; fast blink with the
// WiFi lost; medium blink with the receiver or the netpack lost; slow blink
// when client mode fell back to the access point. Each beep lights it too.
#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>

void notifyBegin();               // in setup(), after loadAll()
void notifyLoop(uint32_t now);    // from loop()
void notifyTest();                // the settings page's test button: 2 short
void notifyToJson(JsonObject o);  // {buzzer, led}
void notifyFromJson(JsonVariantConst d);
