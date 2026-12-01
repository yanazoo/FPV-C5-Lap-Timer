// Buzzer, notification LED and battery voltage, as elrs-netpack's (optional
// parts).
//
// Wiring (elrs-netpack's "timer wiring" pins, free on the timer): buzzer +
// on D5 / GPIO6 (− to GND), notification LED on D0 / GPIO1, battery through
// a divider (e.g. 100k / 100k) on D2 / GPIO3. The same board then works as a
// timer or as a netpack.
//
// Each event can sound the buzzer and / or light the LED (settings):
//   start      1 short
//   wifi       joined / host mode up 2 short; client mode, lost 5 s: the
//              buzzer for 5 s and the LED blinking fast until back
//   c5         the receiver connected 1 short, lost 5 long (LED medium blink)
//   netpack    the same for the netpack
//   battery    below the alarm voltage: 3 long every 30 s, the LED on
//   gate       during a race, a pilot entering the gate 1 short, leaving 2
//              quick; the LED lit while one is in the gate
// A beep asked for while another sounds waits its turn (gate beeps don't
// wait: they sound now or not at all). With all well the LED pulses faintly
// every 2 s; it blinks slowly when client mode fell back to host mode.
#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>

void notifyBegin();               // in setup(), after loadAll()
void notifyLoop(uint32_t now);    // from loop()
void notifyToJson(JsonObject o);  // the settings and the battery reading
// Settings from the page; "test": 2 short; "cal": the battery's measured
// voltage, to set the divider ratio. Returns "" or what was wrong.
String notifyFromJson(JsonVariantConst d);
// For the 1 Hz status: the battery voltage (when measured) and its alarm.
void notifyStatus(JsonObject o);
