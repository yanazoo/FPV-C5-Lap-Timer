# FPV C5 Lap Timer

🌐 [日本語](README.md) | **English**

> [!TIP]
> **Flashing and updating**
> - **Web flasher** (Chrome / Edge on a PC, USB; no PlatformIO): https://yanazoo.github.io/FPV-C5-Lap-Timer/
> - **Latest release** (notes, prebuilt files): https://github.com/yanazoo/FPV-C5-Lap-Timer/releases/latest
> - The timer also updates itself from Settings → "⬆️ ファーム更新" (online or from files); see [Build and flash](#build-and-flash).

> [!NOTE]
> 🔰 **First time here?** Start with [Quick start](#quick-start).

### Up to 8 quads timed at once

- **One receiver times up to 8 quads at the same time** (8 channels; each quad is told apart by its VTX frequency).
- Nothing goes on the quads, so **8 pilots can race with the quads they already fly**: no transponders or beacons to fit.
- **Register up to 40 pilots** and assign 8 of them to the channels for each race.
- Laps and positions for all 8 show live **in the web UI, in voice announcements and on each pilot's HDZero goggles (OSD)**.

An FPV drone lap timer. No transponder on the
quad: a **XIAO ESP32-C5 running [FPVGate C5MK](https://github.com/yanazoo/FPVGateC5MK)**
measures each pilot's own 5.8 GHz VTX at ~1 kHz, a **XIAO ESP32-S3** detects
gate passes at the RSSI peak, and lap times go to the pilots' **HDZero**
goggles through the ELRS Backpack bridge of
**[elrs-netpack](https://github.com/yanazoo/elrs-netpack)** and the goggles'
ELRS backpack, using a firmware port of
**[vrxc_elrs](https://github.com/yanazoo/vrxc_elrs)**'s OSD logic.

> [!IMPORTANT]
> **The goggle OSD works with HDZero goggles (with an ELRS backpack) only.**
> Other goggles show no OSD; lap timing, the web UI and voice announcements
> still work.

> [!TIP]
> **Sister project: [ESP-NOW Lap Timer](https://github.com/yanazoo/ESP-NOW-Lap-Timer)**,
> which times a small beacon (XIAO ESP32-C3/C6) carried on each quad. See
> [Sister project](#sister-project-esp-now-lap-timer) for the differences.

```
VTX 5.8 GHz ─▶ XIAO ESP32-C5 (C5MK) ─UART 921600─▶ XIAO ESP32-S3 (this firmware)
                                                    gate detection, laps, Web UI, SD,
                                                    ELRS OSD (vrxc_elrs port)
                                                        │ MSP v2: A. UART 115200 direct (recommended),
                                                        │ or B. WiFi TCP 8080 via the netpack XIAO
                                                        ▼
               ELRS Backpack bridge (XIAO ESP32-C3 / C5 or ESP32 Wrover-E) ─ESP-NOW ch1─▶ HDZero goggles
```

## Screenshots (web UI)

The web UI in a phone or PC browser, shown here with sample pilots and laps.

**Race (PC)**: from the top, the race clock with Start / Stop / Clear /
voice test, the **ranking table**, and one card per assigned channel (on a PC
the cards share the full width, 4 per row on a phone in landscape, 2 in
portrait). The ranking table lists every pilot's best lap, laps and total
time, ordered by the ranking rule in Settings. Each card shows RSSI, best
lap, lap times and totals. The header shows the C5 receiver and OSD lamps
(green: connected, red: not connected), the CPU temperature with the
timer's WiFi signal (host mode: the devices on it), and the battery voltage
when measured.

![Race tab (PC)](docs/images/race-pc.png)

| Race (phone, portrait) | Settings (🏁 race content, C5 receiver, pilots) |
|---|---|
| <img src="docs/images/race-phone.png" alt="Race tab (phone)" width="320"> | <img src="docs/images/settings-pc.png" alt="Settings tab" width="480"> |

**Calibration**: each pilot's RSSI trace with the Enter (green dashed) and
Exit (red dashed) thresholds. Set them so a gate pass rises above Enter and
falls back below Exit. Defaults: gain 15, Enter 300, Exit 280 (new pilots
get them too). **Tap a pilot's name** on a card for a full-screen close-up:
a big chart, the live RSSI and the peak / floor of the last ~20 s, ±1 / ±10
buttons, and the green / red lines can be dragged on the chart.

![Calibration tab](docs/images/calib-pc.png)

**🎤 Microphone (optional)**: the microphone on the XIAO ESP32-S3 **Sense**
board (no wiring). It only works, and only shows, when the microphone is
found (nothing appears without the Sense board). At the bottom of the
Calibration tab, a loudness graph
(0–100) with the thresholds as dashed lines, set like a pilot's.

- **Start by sound** (マイクでスタート): with no race on (after Clear), sounds
  above the green line, each lasting at least the start detection time, the
  **set number of times** (閾値越えカウント回数, 1–9, default 2; at most 0.8 s
  between them) start the race like the Start button (start delay → ready →
  3-2-1). Only an exact count does, so 2 or more rarely starts by mistake.
  Not within 5 s of a stop or clear. For example two claps = 2 times,
  0.02 s; one whistle or air horn = 1 time, 0.2 s.
  With **即スタート** (start now) on, the signal itself is GO: no start
  delay, no ready, no 3-2-1; the clock runs from when the last sound began,
  as soon as the count is reached.
- **Three to clear** (閾値越え 3 回でクリア): after a stop, three such sounds
  clear the race like the Clear button (saved to SD the same way).
- **False start** (フライング検知): a sound above the red line (a quad
  throttling up) lasting its own set time between ARM NOW and GO **stops the race, announces
  "フライングです。レースを中止します。" and clears the count**; the goggles
  show FALSE START.
- Keep the thresholds above the 3-2-1 tones and the phones' announcements.
  The level is relative to the microphone's maximum (not a sound-level meter's
  dB), so set it on site. All of them are off by default, and are part of the
  settings backup.

### 💾 SD card: look back at past races

Every race is saved on the SD card when you press Clear (the file name holds
the race's date and time), and the **SD tab** shows them any time. The files
also open in Excel.

- **📜 Race results**: newest first, with date, winner, event, pilots, laps
  and best lap.
- **Results** (結果): the ranking and lap table of one race; each pilot's best
  lap in green.
- **Graph** (グラフ): lap times lap by lap, and consistency (mean and spread);
  tap the legend to show or hide a pilot.

| Race list | Results | Graph |
|---|---|---|
| <img src="docs/images/sd-list.png" alt="Race list" width="260"> | <img src="docs/images/sd-race.png" alt="One race" width="260"> | <img src="docs/images/sd-graph.png" alt="Lap-time graph" width="260"> |

- **👤 Per pilot** (パイロット別): totals over every saved race (races, wins,
  laps, flying time, average lap, personal best), for every day or one day
  ("期間"); tap a pilot for the trend of best lap, laps or total time
  ("推移"). It reads every file, so it first shows how many and **about how
  long that takes**.

| Before reading | Per-pilot stats and trend |
|---|---|
| <img src="docs/images/sd-pilots-confirm.png" alt="Confirmation" width="300"> | <img src="docs/images/sd-pilots.png" alt="Per-pilot stats" width="300"> |

## Wiring

| XIAO ESP32-S3 | | XIAO ESP32-C5 | generic ESP32-C5 board / module |
|---|---|---|---|
| D3 / GPIO4 (TX) | → | D4 / GPIO23 (RX) | GPIO4 (RX) |
| D4 / GPIO5 (RX) | ← | D5 / GPIO24 (TX) | GPIO5 (TX) |
| 5V | — | 5V (**power the C5 from 5 V**, not the S3's 3V3) | 5V |
| GND | — | GND | GND |

Boards other than the XIAO (v2.3.8):
- **S3**: an ESP32-S3 module or board with **8 MB octal PSRAM and 8 MB+ flash**
  (ESP32-S3-WROOM-1(U)-N16R8 and the like) takes the same firmware. Wire by
  the same **GPIO numbers** (C5 on GPIO4/5, SD CS 21 / SCK 7 / MISO 8 /
  MOSI 9, ELRS bridge GPIO43/44). Without the Sense's PDM microphone
  (GPIO42/41) the microphone features stay hidden.
- **C5**: a non-XIAO ESP32-C5 board or module (ESP32-C5-WROOM-1, Waveshare
  ESP32-C5-Zero and the like; 4 MB+ flash): pick the receiver board
  "**ESP32-C5 汎用ボード・モジュール**" (generic) in the web flasher and wire
  **GPIO4 (RX), GPIO5 (TX)** as above (FPVGate C5MK's `c5zero` build). The
  same C5 as a bridge (a timer made into a netpack): the bridge board
  "ESP32-C5 汎用ボード・モジュール" (the same GPIO4/5).

- microSD: XIAO ESP32-S3 Sense slot (CS 21, SCK 7, MISO 8, MOSI 9).
  - **Races**: each race is saved on Clear as `race_NNN_YYYYMMDD_HHMM.csv`
    (number, start date and time; `race_NNN.csv` when the timer has no date
    yet). Numbers go 000–999 and start again; rotate mode keeps the last 20
    races and deletes the one with the oldest date in its name. The browser's
    clock is passed to the timer, so each file starts with a `#FPVC5,...` line
    holding the race's start time and rules.
  - **SD tab**: the races, newest first; one race as results and a lap-time
    graph; per-pilot stats across all races (after an estimate of how long
    reading them takes); formatting the card (under "⚠ その他の操作": deletes
    every file, the admin password is asked again).
  - **Backups** (Settings → 💾 SDカード): **pilots** (`pilots_YYYYMMDD_HHMM.csv`)
    and **every other setting** (`settings_YYYYMMDD_HHMM.json`: race content,
    detection, ELRS OSD, microphone, WiFi, fixed IP, connection limits, login hold, admin
    password), each with Save and Restore. Restore lists the saved files,
    newest first, to pick from. Settings can't be restored during a race, and
    restored WiFi settings take effect after a restart.
  - **Connection QR image** (same box): the connection QR codes as one PNG to
    print (`qr_host_YYYYMMDD_HHMM.png` / `qr_client_YYYYMMDD_HHMM.png`).
  - Settings backups and QR images hold the WiFi password, so only a
    logged-in admin can download them.
- Goggle OSD, option A (recommended, the base setup): the ELRS Backpack bridge
  (`elrs-espnow-bridge` on a XIAO ESP32-C3, XIAO ESP32-C5 or ESP32 Wrover-E) is wired
  straight to the S3 over UART; no netpack XIAO and no WiFi setup — see
  [docs/ELRS_UART_SETUP.md](docs/ELRS_UART_SETUP.md) (Japanese). Connect GND only, not the power pins.

  | XIAO ESP32-S3 | | XIAO ESP32-C3 (`xiao_esp32c3`) | XIAO ESP32-C5 (`xiao_esp32c5`) | ESP32 Wrover-E (`esp32dev`) |
  |---|---|---|---|---|
  | D6 / GPIO43 (TX) | → | D7 / GPIO20 (RX) | D7 / GPIO12 (RX) | GPIO26 (RX) |
  | D7 / GPIO44 (RX) | ← | D6 / GPIO21 (TX) | D6 / GPIO11 (TX) | GPIO27 (TX) |
  | GND | — | GND | GND | GND |

- Option B (the next choice, WiFi): the full elrs-netpack (netpack XIAO +
  ELRS Backpack bridge); the netpack XIAO joins the same WiFi as the timer (its AP
  in host mode, or the same router in client mode) and the timer finds it on
  port 8080 automatically (`auto` scans AP clients, or looks up
  `elrs-netpack.local` in client mode). A bridge wired to the UART may stay
  connected: while WiFi is selected the timer parks it so it doesn't get in
  the netpack's way.
- A second timer made into a netpack: an FPV C5 Lap Timer built without a
  bridge (S3 + C5) becomes a netpack + bridge with no rewiring. From the web
  flasher, write ELRS-NETpack with wiring "タイマー流用" (timer's) to the S3
  and the bridge "XIAO ESP32-C5（タイマー流用）" to the C5 (elrs-netpack's
  README, "An FPV C5 Lap Timer made into a netpack"). Back to a timer: the
  timer to the S3, the receiver to the C5.

### Buzzer, notification LED, battery voltage and mode switch (optional)

The same parts as elrs-netpack, on the same pins as its timer-wiring build,
so one board works as a timer or as a netpack.

| S3 | Connect |
|---|---|
| D5 / GPIO6 | buzzer + (− to GND) |
| D0 / GPIO1 | notification LED (through a resistor to GND) |
| D2 / GPIO3 | battery through a divider (battery + — R1 — D2 — 100 kΩ — GND) |
| D1 / GPIO2 | mode switch (to GND, no resistor) |

- Settings → "🔔 Buzzer / LED / battery": buzzer and LED each on or off, and
  for each event which one it uses; a test button.

  | Event | Beep / light |
  |---|---|
  | start | 1 short |
  | WiFi | joined 2 short; lost 5 s (client mode) 5 s of buzzer, fast blink; fell back to host: slow blink |
  | receiver (C5), netpack | connected 1 short; lost 5 long, blink |
  | battery low | 3 long every 30 s, LED on |
  | gate pass (racing) | enter 1 short, leave 2 quick; LED on while in the gate |

- Battery: when measured, shown in the header (red below the alarm
  voltage). For R1: 1S 68 kΩ, 2S 240 kΩ, 3S 430 kΩ, 4S 680 kΩ (with 100 kΩ
  to GND and 0.1 µF from D2 to GND); calibrate with a meter's reading.
- Mode switch (Settings → 📶 WiFi): read at start-up, closed = host, open =
  client (over the mode setting). Client mode by the switch waits for the
  router as long as it takes and never falls back to host mode.

## Build and flash

```bash
git clone --recurse-submodules https://github.com/yanazoo/FPV-C5-Lap-Timer.git
cd FPV-C5-Lap-Timer
# C5 receiver (FPVGate C5MK, from the submodule)
pio run -d third_party/FPVGateC5MK/multipilot -e xiaoc5 -t upload
# S3 timer + web UI
pio run -e xiao_esp32s3 -t upload
pio run -e xiao_esp32s3 -t uploadfs
# ELRS Backpack bridge (xiao_esp32c3 or esp32dev)
pio run -d third_party/elrs-netpack/elrs-espnow-bridge -e xiao_esp32c3 -t upload
```

Add `--upload-port COMx` if the wrong port is picked; if the port is not
found, hold BOOT while pressing RESET and retry. Prebuilt binaries are in the
CI artifacts `fpv_c5-xiao_esp32s3`, `fpvgate_c5mk-xiaoc5` and
`elrs-espnow-bridge`.

**Without PlatformIO: the web flasher.** Open the
[web flasher](https://yanazoo.github.io/FPV-C5-Lap-Timer/) in Chrome or Edge
on a PC, plug the device in by USB and press "書き込む": the latest release
for the timer (S3), the receiver (C5: XIAO / generic), ELRS-NETpack (S3;
wiring standard / timer's) and the ESP-NOW bridge (pick XIAO C3 / XIAO C5 /
XIAO C5 timer's wiring / generic ESP32-C5 / Wrover-E). Leave "Erase device" unticked to
keep settings and pilots. "ファイルを指定して書き込む" (your own files) on the
same page writes .bin files of a test build or an older release (or a release
zip): addresses come from the file names (editable), and a firmware.bin gets
the otadata that starts the first app slot. It is
published to GitHub Pages with every release (once: Settings → Pages →
Source: GitHub Actions).

**Updating the timer from its own page** (no USB): Settings → "⬆️ ファーム更新".
- *Online*: in client mode with internet, "最新版を確認" then "vX.Y.Z に更新":
  the timer downloads the latest release from GitHub (certificates checked),
  writes it and restarts.
- *From files*: pick `firmware.bin` and `littlefs.bin` (web UI) from the
  release zip; works in host mode too.
- Settings and pilots are kept; not during a race or with laps not cleared.
  If a web UI write is cut off, a rescue page in the firmware lets you write
  it again.
- The online update reaches releases from v2.2.1 on (the first with these
  files); flash a v2.2.0 or older timer once with the web flasher or
  PlatformIO.

Defaults on first boot:

| Setting | Default |
|---|---|
| WiFi (host mode) SSID | `FPV-C5-LT` |
| WiFi (host mode) password | `fpv-c5-lt` |
| Web UI | `http://20.0.0.1` (client mode: `http://fpv-c5-lt.local`) |
| Admin password (login) | `admin` |
| netpack XIAO setup AP (WiFi link only) | SSID `ELRS-NETpack-Setup`, password `elrs-netpack`, `http://192.168.4.1` |
| Pilots | `R2`–`R5` (Raceband R2 5695 / R3 5732 / R4 5769 / R5 5806 on Ch1–Ch4, readings like "あーるつー", bind phrase empty = the name, goggle OSD off) |

The default pilots come only on a timer that never saved a roster (new, or
its flash erased): flashing never replaces your pilots, and a roster emptied
by hand stays empty. The names are public defaults: edit them in the pilot
list. To start over, `pio run -e xiao_esp32s3 -t erase`, then `upload` and
`uploadfs` (every setting, WiFi included, goes back to its default).

Then join WiFi `FPV-C5-LT` (password `fpv-c5-lt`), open `http://20.0.0.1`,
log in (`admin`), **change the WiFi (host AP) and admin passwords** in
Settings (the defaults are public), add pilots with their VTX channel and ELRS bind phrase, assign them
to Ch1–8, enable ELRS OSD (connection: UART for the direct bridge, WiFi for
the netpack XIAO) and calibrate Enter/Exit in the Calib tab
(C5 scale 0..1023, 16 counts per dB). The race tab shows only the assigned
channels.

**🏁 レース内容** (race content, top of the Settings tab): total laps (0 =
no limit) and the ranking rule: total time (most laps, then fastest), best
lap, or **laps within a time limit** (30 s to 30 min; choose whether the last
lap after time-up counts). **Start delay** (スタートの待ち時間): an ON/OFF switch (off by
default) and 10, 15, 30, 60 s or any 1–600 s. With it on, a start from the button or the director's switch
waits this long before "ready → 3-2-1"; the timer shows the time left in
orange, and at the start and every 10 s a chime is followed by the call-out
"レーススタートまで残り○秒です。" (with voice on). Stop (or switching back)
during the wait cancels the start.

**Race director's switch** (optional): in 🥽 ELRS OSD, enter the race
director's bind phrase ("ディレクターバインドフレーズ") and pick the switch
kind: **toggle** (a switch that stays put: on starts, off stops) or **push**
(a button: each press starts or stops; presses within 1.5 s count once). On
the TX, assign the switch to Lua → Backpack → **DVR Rec**. The radio sends
the switch once per flip: use the newest ELRS Backpack bridge (elrs-netpack
**v2.3.11+**). It also hears the switch while sending the OSD on a pilot's UID, and
answers the director's radio all the time, so everybody, the director included,
can leave **Backpack → Telemetry** on (with older bridges that radio filled up
with telemetry nobody answered and dropped flips). Settings says
"RD送信機への応答 常時" when it does. Goggles on the director's bind phrase are
better left off: if they take the switch first, the radio doesn't send it again
for a bridge that missed it.

## Quick start

From power-on to a first timed race. The web UI is in Japanese; the button names are given as shown. ([Full guide with pictures, in Japanese](docs/manual/beginner.md))

1. **Open the page.** Put the timer right beside the gate and power it. Join the WiFi `FPV-C5-LT` (password `fpv-c5-lt`), then open `http://20.0.0.1`. If the phone says there is no internet, stay connected; that is normal.
2. **Log in** with **Login** at the top right (first password: `admin`). The **C5** lamp should be green. Change both passwords in the settings before using the timer in public.
3. **Add a pilot**: 設定 (settings) → 👥 パイロット情報 → **＋ 追加**. Enter the name, choose the quad's video channel under **VTX**, press **登録**, then change 未割当 to one of **Ch1–Ch8** in the list. Everybody flying together needs a different video channel.
4. **Set the gate levels**: open **Calib** and tap the pilot's name. The low part of the graph is the floor, the top of a pass is the peak. Put **Enter** about halfway between them and **Exit** 20–50 below Enter, but above the floor. (Floor 120, peak 509: Enter 310, Exit 280.)
5. **Race**: on the Race tab press **▶ スタート** (start), fly, **■ ストップ** (stop), then **クリア** (clear) for the next race. The first pass is the holeshot and starts lap 1. Clearing saves the race if an SD card is in; without one the result is gone.

| Problem | Try |
|---|---|
| No laps at all | Same video channel in the pilot's entry and on the quad? No peak above Enter: lower Enter |
| Laps missed now and then | Lower Enter |
| One pass counted twice | Lower Exit, then lengthen クールダウン (cooldown) in the settings |
| Laps without passing the gate | Raise Enter; keep waiting quads off or away from the gate |

## Racing

- **Start** (or the race director's switch): after the start delay, if it is
  on, "レディ" is said, then a 3 s
  countdown (**ARM NOW** and 3, 2, 1 on the goggles), then **GO!**. The timer
  runs this sequence, so every open browser and every goggle follow it at the
  same moment.
- Each gate pass records a lap: tones, Japanese TTS, the OSD, and the ranking
  table update at once.
- **Stop** pauses (**LAND NOW!**); the clock stays on the stopped time on the
  timer and the goggles. **Start** again resumes (the pause is left out of
  the laps).
- **Laps within a time limit**: the timer and the goggles count the time left;
  "残り30秒" / "残り20秒", then every second from 10, and a fanfare at 0 (ticks
  with voice off). After time-up the clock shows the time over in red (minus)
  until Stop.
- **Deleting a wrong lap** (a shortcut): logged in, tap the lap's row on a race
  card and confirm. The pass is taken out and its time joins the next lap (the
  total stays); the last lap is just dropped, and deleting the holeshot makes
  the next pass the holeshot. Every browser, the ranking, the goggles and the
  SD record follow.
- **Counting again for a missed lap** ("RSSI" button): during a race the timer records
  every channel's RSSI (the highest reading of every 40 ms; not while paused).
  How long is set in Settings → "RSSI の記録時間": 5, 10 or 30 min, 1, 2, 3 or 4 h
  (default 30 min; 4 h uses about 5.8 MB of PSRAM; a new length applies from the next start). When it is full the race
  stops by itself: the laps stay and can be counted again, but that race
  can't be carried on (Start is off, so no lap past the record's end could be
  lost to a count); Clear and start a new race. The **"RSSI" button** at the end of a race card's RSSI row (logged in) shows
  the pilot's RSSI over the whole race, full screen ("🔍 詳細" zooms to 20 s
  around the point tapped, "全体" goes back).
  - A strip above the chart shows one block per lap with its time; the white edges are the passes counted now; green line Enter, red line Exit.
  - Move the Enter / Exit lines (numbers, ±1 / ±10 buttons, or drag them on
    the chart) until the missed peak counts. As you go, the passes those
    values would give show as **▼ yellow (added)** and **✕ red (gone)**, with
    "今の計測 n 周 → この値だと m 周".
  - "この値で数え直す" counts the pilot's laps again from the record with
    those values (cooldown, total laps and time limit as in the race). Passes
    counted before keep their exact times; only the added ones take the
    record's (40 ms). Best lap, positions, every browser, the goggles and the
    SD record follow.
  - **The values are saved to the pilot** (calibration): the next race counts
    with them. "元の値" goes back to the pilot's current values.
  - Under the chart, the laps those values give (lap, time, total); **▼
    yellow** marks the laps that come in.
  - Tap a counted pass on the chart to delete it ("選んだ通過を削除").
  - Works **during a race** too, and between Stop and Clear. While racing,
    the record is fetched again every 2 s and the count uses the record up
    to that moment (a pass still in the gate is left to the race). Clear
    saves the race as corrected to SD.
  - **After Clear, until the next start**, the RSSI view still shows that race
    and can correct it; counting again or deleting rewrites the race's file on
    SD. (The RSSI record goes at the next start.)
- **Clear** saves the race to SD as CSV and clears every browser and goggle.
- "音声テスト" plays the gate tone and a sample call (voice settings are in
  the Settings tab). Tap the page once after opening it so the browser may
  play sound.
- PC and phone browsers show the same race time: it runs on the timer's
  clock, every button reaches every browser, and a browser that missed a
  message catches up within a second.

After `git pull`, run `git submodule update --init --recursive` and flash the
S3 (`upload` and `uploadfs`) and, for the UART link, the ELRS Backpack bridge again.

### 📶 Automatic channels from the pilots' ELRS links (optional)

Settings → 👥 パイロット情報 → "チャンネルの割り当て": with **自動（ELRS のリンクで）**,
a pilot whose radio links to their quad (quad powered up) **joins a free
channel by itself**, and leaves it when the link is gone (quad off). The
default is manual.

- Pilots are told apart by their radio's bind phrase (the pilot's bind phrase,
  or the name when it is empty, as for the goggle OSD).
- Linked for **2 s**: the lowest free channel. Not linked for **10 s**: off
  its channel (a crash's short dropout doesn't count).
- Two automatic modes:
  - **レースの合間だけ** (between races): nothing changes during a race or
    while laps are not cleared; it all happens after Clear.
  - **レース中も** (also in races): a pilot not linked for 10 s **leaves the
    channel during the race too**; their race card and place stay as
    "📴 離脱" with their laps (saved to SD as well). The channel is kept for
    them: linked again in the same race, they go back to it and their laps
    go on. Newcomers join a channel not used yet in this race (laps never
    mix).
- A pilot can't join with no VTX frequency, the same frequency as a pilot
  already on a channel, no free channel, or a bind phrase shared with another
  pilot (the race director's is fine: the RD may fly with the same radio).
- Each pilot shows "📶 LQ 95" (linked) or "📴 リンクなし" (radio heard, no link
  to the quad), in manual mode too, with the reason when it can't join. The
  UID isn't shown in the list.
- Pilots without a backpack are never moved: they keep the channel picked by
  hand, so manual and automatic pilots can mix.

**More than 8 pilots** (8 channels: the C5 receiver measures 8 frequencies at once)

- From the 9th on, a linked pilot gets no channel and **waits**: the pilot list
  shows "📶 LQ ○○ · 空きチャンネルなし". Nobody is swapped out; waiting pilots
  join in the order they linked.
- One pilot leaves while a 9th waits:
  - **Between races** (either automatic mode): 10 s after the link went,
    that pilot leaves and the 9th joins the channel at once (about 0.5 s).
  - **In a race, "レースの合間だけ"**: nothing changes during the race; at
    Clear the one who left goes and the 9th joins.
  - **In a race, "レース中も"**: the one who left goes off the channel, but
    the channel holds their laps, so it is **kept for them until the race
    ends**; the 9th waits ("空きチャンネルなし") and joins **at Clear**. If the
    one who left links again before that, they get their channel back and
    the 9th keeps waiting.
- Between races, a channel freed by hand ("未割当", "全チャンネル解除") also goes to
  a waiting pilot.
- Tip: the next group keeps their quads off until the current group has
  powered down; then they come in in order. Up to 40 pilots can be registered.

**Unregistered radios**: radios heard that are not on the roster (nor the race
director's) are listed under "📡 未登録の送信機" for a minute after they were
last heard. "＋ 登録" opens the add form with the radio's VTX filled in; the
bind phrase (or the name) typed is checked against the radio as you type (a
bind phrase cannot be worked out from the radio's UID, so it has to be typed).

**VTX settings**: a TX whose Lua **VTX Administrator** has a band and channel
sends them when it links and on **Send VTx**. The timer shows them for
unregistered radios. With "送信機の VTX 設定でパイロットの VTX を自動で変える" on
(the default), a registered pilot's VTX becomes the frequency their radio
sent (not during a race or with laps not cleared: after Clear; not for a
bind phrase two pilots share, nor outside 5180–5917 MHz). "VTX が送信機と違うとき":
自動で反映 (the above) or タップで反映 (a difference shows "⚠ 機体の VTX は R5 5806 ▶
合わせる"; tap to take it).

**Radios without a bind phrase** (bound with the Lua Bind button): tick
"UID" next to the pilot's ELRS field and type the radio's UID there (the six
numbers the ELRS configurator shows, e.g. `210,141,145,12,34,56`, or 12 hex
digits). Links and the goggle OSD use it just like a bind phrase; untick and
type a phrase to switch back. From an unregistered radio's "＋ 登録", the form opens with
that radio's UID in the field and "UID" ticked (untick it to type a bind
phrase instead). Full-width digits and commas (Japanese input) are fine. The SD roster backup
(`pilots.csv`, column `uid`, as `210 141 145 12 34 56`) saves and restores it.

**No ESP-NOW** (ELRS OSD off, no bridge, or no answer from it / an older
bridge): automatic assignment and taking VTX settings are off and the timer
works as manual (the selects are greyed out with the reason; nobody leaves
their channel). Once ESP-NOW is back it waits a few seconds for the radios
to report before assigning again. Started after the radios linked,
the timer asks linked radios for their VTX settings (between races only).
Radios without the VTX Administrator say nothing about their VTX.

Needs: the pilot's ELRS 3.4+ TX with a backpack, Lua **Backpack → Telemetry =
ESPNOW** (3.4.x: **On**; telemetry to the handset is unchanged); the ESP-NOW
bridge from elrs-netpack **v2.11+** (UART or through the netpack; the newest,
**v2.3.11+**, for a meeting with everybody's Telemetry on or for the director's
switch); ELRS OSD on in the timer's settings. With Telemetry on, the TX backpack sends the TX's
link statistics (LQ) by ESP-NOW to its own bind-phrase address; the bridge
listens for them and tells the timer which pilots are linked.

### 🏆 Tournament (lives)

The "大会" tab runs qualifying and the main event for you. Every pilot has
**lives**: not finishing in the top places of a heat costs one, at 0 the
pilot is out (1 life = single, 2 = double, 3 = triple elimination).

1. **Create**: name, pilots (up to 40), lives, pilots per heat (2–8), how
   many go through, qualifying rounds (none to 3), the qualifying rule
   (laps then total time / best lap / best 3 consecutive laps) and the heat
   format (3–5 laps, or laps in 2 or 3 minutes). It estimates the heats and
   the time.
2. **Qualifying** splits everyone into heats (pilots on the same frequency
   kept apart where possible) and seeds them.
3. **Main event**: each round puts pilots with the same lives together, by
   seed; with one heat's worth left, they fly the final.
4. **A heat**: "このヒートを開始" puts its pilots on the Race tab (and sets
   the laps), then start, stop and "結果を取り込む" takes the finishing order
   into the tournament and clears the race. The last one can be undone.
5. **Final standings**: the final's order, then the others by how late they
   went out. "SD に保存" writes `tour_YYYYMMDD_HHMM.csv`.

The tournament is kept on the timer: every browser sees it, it survives a
restart, and spectators can watch the tab too.

### Goggle OSD

Rows are written at their full width. The OSD "clear" command is only sent
at ARM NOW and when laps are cleared, so a packet lost on the ESP-NOW hop
leaves the previous text up instead of blanking the row. The lap time stays
up for 5 s after the pass. The race clock shows 3, 2, 1 during ARM NOW,
starts at GO! (the time left in a timed race, then `-mm:ss`), and stays on
the stopped time until the laps are cleared. Passes after a pilot completes
the total laps don't count.

To cover lost packets:

- **Changes**: the whole screen goes out, again 0.2 s apart (2 times, 4 for
  something removed), and 4 more times over 1–5.5 s. An emptied row is sent
  as spaces for 8 s.
- **Race clock**: each second only the clock row; the whole screen for a few
  seconds after a change and every 2 s.
- **ELRS Backpack bridge**: **connectionless** (broadcast, no ACK wait, no retries),
  each update sent **3 times** at least 3 ms apart. Goggles that are off
  don't delay anyone; two goggles on one bind phrase both show the OSD.
- **A channel full of radios** (20 or so with Telemetry on): with a bridge
  v2.3.11+, on the UART or behind the netpack (timer v3.1.5+), the timer hands
  over one pilot's OSD at a time, the next when it has gone out on the air
  (Settings: "OSD 混雑対策 有効"). A new lap goes to the front. Nothing is sent
  less often; repeats that got late still go out. Behind the netpack, a WiFi
  that is slow for a moment lets as many more go ahead, so the bridge doesn't
  run dry. The race clock and late repeats take turns, so everybody's clock
  keeps running (in v3.1.4 it could lag or seem to stop on a busy channel).
- In client mode, put the router on 2.4 GHz **channel 6–11** (ESP-NOW is
  fixed to channel 1).

### WiFi modes (Settings → 📶 WiFi)

- **Host** (default): the timer is an access point, `http://20.0.0.1`. Its
  WiFi channel is picked in "チャンネル", 6–11 (default 6; ESP-NOW for the
  goggle OSD is on channel 1, so 5 and below aren't offered; 12 and 13 aren't
  allowed everywhere, and the timer's WiFi runs in world safe mode, 1–11).
- **Client networks**: up to **5** can be stored. "接続先の選び方" **automatic**
  joins the strongest stored network in range at boot (say, the home router
  and the field's pocket WiFi); **select** joins the one marked ●.
- **Band and power**: the ESP32-S3 has 2.4 GHz WiFi only (802.11 b/g/n). The
  access point is 20 MHz wide at the ESP32-S3's full power (about 20 dBm);
  in client mode the router decides the channel and width.
- **Client**: the timer joins an existing 2.4 GHz router and is reachable at
  `http://fpv-c5-lt.local` (it redirects to the IP address: Chrome's Local
  Network Access blocks a plain-http page on a .local name from loading its
  scripts). If it cannot connect for the chosen time (15 s,
  30 s, 1, 3, 5 or 10 min, default 30 s; "ホストに切替" in the WiFi card), at boot or after
  losing the link, it falls back to host mode, and the WiFi card says why
  (not found, wrong password, security not supported...). While nobody is
  on its access point, it keeps looking for the router and restarts into
  client mode once the router is back (a router that started later than the
  timer); not during a race or with laps not cleared, and not after a wrong
  password. Losing the link during a race (or with laps not cleared), it
  waits for the router for the time set in "レース中に切れたら" (15 s,
  30 s, 1, 3, 5 or 10 min, or as long as it takes; default 1 min) before it
  starts the access point; timing goes on meanwhile. The router password is stored on the device only and never
  sent back to the browser.

## Restart and a fixed IP address

- Settings → "🔄 再起動" → "タイマーを再起動": pulling the plug, remotely, for when something is wrong. The timer (XIAO ESP32-S3) closes the browsers' connections, tells the router (or the phones on its access point) it is leaving, unmounts the SD card, **stops for 2 s** and starts much like a power-on. The C5 receiver and the ELRS Backpack bridge keep running and the links come back after the restart; the page reopens by itself (log in again).
- Settings → "🔄 再起動" → "🔁 全員の画面を再読み込み" (admins): every open page (viewers too) reloads; the timer keeps running.
- When the timer has restarted (the button, a power cycle, `uploadfs`), open pages reload themselves on reconnecting.
- Under Settings → "🔄 再起動": the uptime, why the timer last started (power-on, the restart button, a crash...), free memory, and how many starts followed a crash (kept across power cycles).
- "+LAP" on a race card (admins, during a race), next to BEST: records a lap for that pilot now (a pass the receiver missed), like a gate pass; ignored within the cooldown.
- Settings → "📱 接続用 QR コード": scan to open the page. Host mode: join the timer's WiFi, then open the page; client mode: join the router's WiFi, then open the page by IP address (the router password reaches logged-in admins only). "大きく表示" shows them large.
- Settings → WiFi → "IP アドレス" (client mode): DHCP by default, or fixed (address, subnet mask, gateway, optional DNS). Saving restarts the timer.

## Connections and the spectator screen

Browsers are **admins** (logged in) or **viewers**. Limits are in Settings → "👥 接続台数".

- Admins: 1–4 (default 2). A login past the limit is refused with a message; admins are never disconnected. A login is released when no browser has used it for the hold time (15 s, 30 s, 1, 3, 5, 10 or 30 min, default 1 min; "ログインの保持"), or at once on logout; coming back within it keeps the login.
- Viewers: the light spectator screen (race clock, laps, ranking; no RSSI). Host mode 1–8 (default 3; admins + viewers at most 9, so the netpack always has the 10th place on the access point: with 4 admins, 5 viewers), client mode 1–8 (default 6); past the limit the oldest viewer is disconnected (a "再接続" button reconnects).
- The netpack (WiFi) is not counted and never disconnected. In host mode, when the timer's WiFi is full (10 stations) and the netpack is not connected, one station is sent off to make room: a device with no page open first, then a viewer, never an admin. That device is kept out for 30 s (until the netpack is back).
- The timer's date (race file names) comes from logged-in browsers only.
- A viewer closed for being past the limit is told how many viewer places
  there are (e.g. "ホストモード：3 台").

## Layout

- `lib/timer_core/` — platform-independent core: `race_core` (laps,
  holeshot, cooldown, pause, positions, finish), `gate_tracker` (FPVGate's
  pass detection), `osd_engine` (vrxc_elrs port), `msp_v2` (MSP v2 + bind
  phrase UID).
- `src/` — Arduino glue: C5 UART task, web server, SD, NVS, OSD transport.
- `data/` — web UI.
- `third_party/` — FPVGateC5MK, elrs-netpack and vrxc_elrs as pinned submodules.

## Tests

`bash test/run.sh` runs the core unit tests, a simulated C5MK UART →
c5host → gate detection → laps pipeline, and a cross-check that loads the real
vrxc_elrs Python source and compares bind-phrase UIDs and OSD bytes with the
firmware's, byte for byte. The web UI runs against a mock server with no
hardware: `python3 tools/mock_server.py`, then `http://localhost:8000`
(`/mock/seed` loads sample pilots and a race). CI (`.github/workflows/ci.yml`) runs them and
builds the S3 timer, the C5 firmware, the netpack XIAO and the ELRS Backpack bridge
(Wrover-E, XIAO ESP32-C3 and XIAO ESP32-C5).

## Sister project: ESP-NOW Lap Timer

[ESP-NOW Lap Timer](https://github.com/yanazoo/ESP-NOW-Lap-Timer) is a sister
project by the same author. It times passes differently; the web UI, voice
announcements and SD logging work the same way. Pick the one that suits your
gear.

| | FPV C5 Lap Timer (this repository) | ESP-NOW Lap Timer |
|---|---|---|
| Signal timed | each pilot's **5.8 GHz VTX** (RSSI) | an **ESP-NOW beacon** on the quad (RSSI) |
| On the quad | **nothing** (pilots told apart by VTX frequency) | a XIAO ESP32-C3/C6 beacon |
| Gate receiver | XIAO ESP32-C5 + FPVGate C5MK | ESP32-WROVER-E |
| Pass detection | XIAO ESP32-S3 (peak of the C5's raw RSSI) | the gate node |
| Goggle display | OSD on HDZero goggles (via the ELRS backpack) | none |
| Web UI / voice / SD log | yes | yes |

## Licences

FPVGate C5MK (including `c5host`) is CC BY-NC-SA 4.0 (non-commercial);
vrxc_elrs and elrs-netpack are GPL-3.0; the QR code library
(`data/js/qrcode.js`, qrcode-generator by Kazuhiko Arase) is MIT. The combined firmware is meant for
personal, non-commercial use.
