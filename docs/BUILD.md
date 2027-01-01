# 作り方

[← README（トップ）](../README.md) ・ [使い方マニュアル](manual/README.md)

組み立てと書き込みが終わったら、使い方は [はじめてガイド](manual/beginner.md) が分かりやすいです。

タイマーを組んで、書き込み、初期設定とキャリブレーションをするまでの手順です。

## システム構成

```
 パイロットの VTX (5.8GHz)
        │  電波
        ▼
┌──────────────────────┐ UART 921600bps ┌──────────────────────────┐
│ XIAO ESP32-C5        │ ─────────────▶ │ XIAO ESP32-S3（本FW）     │
│ FPVGate C5MK         │ ◀───────────── │ ・ゲート通過検出（ピーク）│
│ 8ch を ~1kHz で測定  │  周波数・ゲイン  │ ・ラップ計算/HS/順位      │
└──────────────────────┘                │ ・Web UI（WiFi AP/STA）   │
                                        │ ・ELRS OSD（vrxc_elrs移植）│
                                        │ ・microSD（CSV記録）      │
                                        └─────┬────────────────────┘
                                              │ MSP v2
                          ┌───────────────────┴───────────────────┐
                          │ B. WiFi (TCP 8080)                    │ A. UART 115200bps
                          ▼                                       │    (direct, 推奨)
              elrs-netpack XIAO (TCP->UART)                       │
                          │ UART                                  │
                          ▼                                       ▼
                    ELRSバックパック-ブリッジ（elrs-espnow-bridge）
                    ESP32 Wrover-E・XIAO ESP32-C3・XIAO ESP32-C5
                                    │ ESP-NOW (2.4GHz ch1)
                                    ▼
                     各パイロットの HDZero ゴーグル（ELRS バックパック）
                     → ARM NOW / GO! / LAP・順位 / ラップタイム / BEST / FINISHED!
```

スマホ・PC は S3 の WiFi（ホストモードでは既定 SSID `FPV-C5-LT`）に接続し、`http://20.0.0.1` を開きます（クライアントモードでは `http://fpv-c5-lt.local`）。

## 必要なハードウェア

| 部品 | 用途 |
|---|---|
| Seeed Studio **XIAO ESP32-C5** ＋ 5.8GHz 対応アンテナ | ゲート受信機（FPVGate C5MK） |
| Seeed Studio **XIAO ESP32-S3**（SD を使う場合は **Sense**） | タイマー本体（本ファームウェア） |
| **ELRSバックパック-ブリッジ**（elrs-netpack の elrs-espnow-bridge：XIAO ESP32-C3・XIAO ESP32-C5・ESP32 Wrover-E） | ゴーグルへの OSD 送信（S3 と UART で直結） |
| （WiFi 接続にする場合のみ）elrs-netpack の XIAO ESP32-S3 | タイマーの WiFi からブリッジへの中継 |
| 5V 電源（モバイルバッテリー等） | C5 と S3 |
| **HDZero ゴーグル**（ELRS バックパック搭載） | OSD 表示（**HDZero のみ対応**） |

### 配線図

![タイマーの配線図](images/wiring.png)

ケースに入れる構成（S3 ＋ C5 ＋ C3 ＋ ブザー・LED・スイッチ）の全体図です。図の下に、電池の電圧を測る分圧回路（任意）も載せています。モバイルバッテリーで動かす時は、分圧回路は要りません。ピンごとの表は、この下と[ゴーグル OSD の接続方法](#ゴーグル-osd-の接続方法)、[ブザー・LED・スイッチ・分圧回路](manual/notify.md)にあります。

### 配線：XIAO ESP32-S3（タイマー）⇔ XIAO ESP32-C5（受信機）

| XIAO ESP32-S3 | 方向 | XIAO ESP32-C5 | ESP32-C5 汎用ボード・モジュール |
|---|---|---|---|
| D3 / GPIO4（TX） | → | D4 / GPIO23（RX） | GPIO4（RX） |
| D4 / GPIO5（RX） | ← | D5 / GPIO24（TX） | GPIO5（TX） |
| 5V（VUSB） | — | 5V（VUSB） | 5V |
| GND | — | GND | GND |

**XIAO 以外のボード**（v2.3.8）
- **S3**：ESP32-S3-WROOM-1(U)-N16R8 など、**PSRAM 8MB（オクタル）・フラッシュ 8MB 以上**の ESP32-S3 モジュール・ボードにも、XIAO と同じファームをそのまま書き込めます。配線は XIAO と同じ **GPIO 番号**です（C5 は GPIO4・GPIO5、SD は CS 21・SCK 7・MISO 8・MOSI 9、ELRS ブリッジは GPIO43・GPIO44）。マイク（Sense の PDM マイク、GPIO42・41）が無いボードでは、マイクの機能は出ません。
- **C5**：XIAO ではない ESP32-C5 のボード・モジュール（ESP32-C5-WROOM-1、Waveshare ESP32-C5-Zero など、フラッシュ 4MB 以上）は、Web 書き込みページの受信機のハードで「**ESP32-C5 汎用ボード・モジュール**」を選び、上の表のとおり **GPIO4（RX）・GPIO5（TX）**でつなぎます（FPVGate C5MK の汎用版 `c5zero`）。同じ C5 をブリッジにする場合（タイマーを netpack にするなど）は、ブリッジのハードで「ESP32-C5 汎用ボード・モジュール」（同じ GPIO4/5）を選びます。

> [!IMPORTANT]
> **C5 は必ず 5V から給電してください。** S3 の 3V3 ピンから給電すると、C5 の無線起動時の電流に耐えられず起動しません（FPVGate C5MK の検証結果）。信号線は 3.3V ロジックです。

## 追加の部品（ブザー・LED・バッテリー・モード切り替えスイッチ）

すべて任意です。配線と使い方は [使い方マニュアル：ブザー・通知 LED・バッテリー電圧](manual/notify.md) にまとめています。

## microSD（任意）

XIAO ESP32-S3 **Sense** の拡張ボードの SD スロットをそのまま使います（CS=GPIO21, SCK=GPIO7, MISO=GPIO8, MOSI=GPIO9）。使い方は [使い方マニュアル：SD カード](manual/sd.md)。

## ゴーグル OSD の接続方法

**A. UART 直結（推奨・基本の構成）** — ELRSバックパック-ブリッジ（**XIAO ESP32-C3**・**XIAO ESP32-C5**・ESP32 Wrover-E）を S3 に直接つなぎます。netpack の XIAO も WiFi の設定も不要で、部品が少なく遅延も最小です。手順の詳細は **[docs/ELRS_UART_SETUP.md](ELRS_UART_SETUP.md)** を参照してください。

| XIAO ESP32-S3（タイマー） | 方向 | XIAO ESP32-C3 | XIAO ESP32-C5 | ESP32 Wrover-E |
|---|---|---|---|---|
| D6 / GPIO43（TX） | → | D7 / GPIO20（RX） | D7 / GPIO12（RX） | GPIO26（RX） |
| D7 / GPIO44（RX） | ← | D6 / GPIO21（TX） | D6 / GPIO11（TX） | GPIO27（TX） |
| GND | — | GND | GND | GND |

**B. WiFi 接続（次の手段）** — ブリッジを S3 の近くに置けない場合などに、elrs-netpack 一式（netpack の XIAO ＋ ELRSバックパック-ブリッジ）を使います。netpack の XIAO を本タイマーの WiFi（ホストモードなら AP、クライアントモードなら同じルーター）に接続させます。タイマーとの配線はありません。UART 直結のブリッジをつないだまま WiFi 接続に切り替えても構いません（タイマーがそのブリッジを待機させ、netpack 側の邪魔をしないようにします）。

電源ピン同士はつながず、GND のみ共通にします。

---

## セットアップ

PlatformIO（VS Code 拡張または CLI）を使います。Windows では PowerShell / cmd から実行してください（Git Bash 不可）。

### 1. XIAO ESP32-C5 に FPVGate C5MK を書き込む

```bash
cd third_party/FPVGateC5MK/multipilot
pio run -e xiaoc5 -t upload --upload-port <C5のポート>
```

[FPVGate のウェブフラッシャー](https://fpvgate.xyz/c5.html#flasher) で「Multi Pilot / XIAO ESP32-C5」を書き込んでも構いません。初回ビルドは ESP-IDF のダウンロードで数分かかります。

### 2. XIAO ESP32-S3 にタイマーを書き込む

**かんたんな方法：Web 書き込みページ**（PlatformIO も git も不要）

PC の Chrome / Edge で [Web 書き込みページ](https://yanazoo.github.io/FPV-C5-Lap-Timer/) を開き、機器を USB でつないで「書き込む」を押します。タイマー（S3）・受信機（C5：XIAO / 汎用をハードで選択）・ELRS-NETpack（S3、配線：通常 / タイマー流用）・ELRSバックパック-ブリッジ（XIAO C3 / XIAO C5 / XIAO C5（タイマー流用）/ ESP32-C5 汎用 / Wrover-E をハードで選択）の最新リリースを書き込めます。「デバイスを消去する」にチェックを入れなければ、設定とパイロット情報は残ります。同じページの「**ファイルを指定して書き込む**」では、試験版や前の版の .bin（またはリリースの zip）を選んで書き込めます。書き込み先のアドレスはファイル名から自動で入り（変更可）、firmware.bin には「最初のアプリから起動」（otadata）が自動で付きます。

**PlatformIO で書き込む場合**

```bash
pio run -e xiao_esp32s3 -t upload       # ファームウェア（リポジトリのルートで）
pio run -e xiao_esp32s3 -t uploadfs     # Web UI（data/）
```

CI（GitHub Actions）の成果物にもビルド済みバイナリがあります：`fpv_c5-xiao_esp32s3`（`firmware.bin` / `littlefs.bin`）、`fpvgate_c5mk-xiaoc5`（C5 用）、`elrs-espnow-bridge`（Wrover-E / XIAO C3 用。XIAO C5 用はリリースか Web 書き込みページ）。

> [!TIP]
> 書き込み先のポートが自動で選ばれない・違うポートになる場合は `--upload-port COMx` を付けてください。ポートが見つからない場合は、BOOT ボタンを押しながら RESET（または USB を挿し直し）してから再実行します。Windows で `pio` コマンドが見つからない場合は `C:\Users\<ユーザー名>\.platformio\penv\Scripts\platformio.exe` を使ってください。

> [!NOTE]
> `c5host.h: No such file or directory` になる場合はサブモジュールが未取得です。リポジトリのルートで `git submodule update --init --recursive` を実行してください（ビルド時にも自動で取得します。ZIP でダウンロードした場合も、git がインストールされていれば固定バージョンを自動で取得します）。

### 3. ELRSバックパック-ブリッジ（elrs-netpack）を準備する

- **UART 直結の場合（推奨）**：netpack の XIAO は不要です。[docs/ELRS_UART_SETUP.md](ELRS_UART_SETUP.md) のとおりブリッジ（XIAO ESP32-C3 / XIAO ESP32-C5 / Wrover-E）に書き込み・配線し、設定の接続方式は初期値の「UART」のままで使えます。
- **WiFi 接続の場合**：`third_party/elrs-netpack` の README に従い、ELRSバックパック-ブリッジ（Wrover-E は環境 `esp32dev`、XIAO ESP32-C3 は `xiao_esp32c3`、XIAO ESP32-C5 は `xiao_esp32c5`）に `elrs-espnow-bridge`、netpack の XIAO に `elrs-xiao-webui` を書き込みます。netpack のキャプティブポータル（`ELRS-NETpack-Setup` / `http://192.168.4.1`）で、接続先 WiFi を **本タイマーの SSID とパスワード**（既定 `FPV-C5-LT` / `fpv-c5-lt`）に設定します（タイマーをクライアントモードで使う場合は、タイマーと同じルーターの SSID / パスワード）。タイマーは接続してきた機器（クライアントモードでは `elrs-netpack.local`）から netpack（TCP 8080）を自動で見つけます（設定の「netpack アドレス」= `auto`）。IP や `elrs-netpack.local` を直接指定することもできます。
- **2 台目のタイマーを netpack にする場合**：ブリッジなしで組んだ FPV C5 Lap Timer（S3 ＋ C5）は、**配線を変えずに** netpack ＋ブリッジにできます。Web 書き込みページで、S3 に ELRS-NETpack の配線「**タイマー流用**」、C5 に ELRSバックパック-ブリッジの「**XIAO ESP32-C5（タイマー流用）**」を書き込みます（詳しくは elrs-netpack の README「FPV C5 Lap Timer を netpack にする」）。タイマーに戻すときは、S3 にタイマー、C5 に受信機を書き込みます。

### 4. 初期設定（Web UI）

工場出荷時（初回起動時）の設定値です。

| 項目 | 初期値 |
|---|---|
| WiFi（ホストモード）の SSID | `FPV-C5-LT` |
| WiFi（ホストモード）のパスワード | `fpv-c5-lt` |
| Web UI の URL | `http://20.0.0.1`（クライアントモードでは `http://fpv-c5-lt.local`） |
| 管理者パスワード（ログイン） | `admin` |
| netpack XIAO の設定用 AP（WiFi 接続で使う場合） | SSID `ELRS-NETpack-Setup` / パスワード `elrs-netpack` / `http://192.168.4.1` |
| パイロット情報 | `R2`〜`R5` の 4 人（Raceband R2 5695 / R3 5732 / R4 5769 / R5 5806 を Ch1〜Ch4 に割り当て、よみかたは「あーるつー」など、バインドフレーズは空欄＝名前、ゴーグル OSD は OFF） |

初期のパイロット情報が入るのは、パイロット情報を一度も保存していないタイマー（新品、またはフラッシュを消去したもの）だけです。今のパイロット情報は書き込みで上書きされません（全員削除した場合も、空のままです）。名前は公開用の初期値なので、パイロット情報の「編集」で変えてください。初期状態に戻したいときは、`pio run -e xiao_esp32s3 -t erase` でフラッシュを消してから `upload` と `uploadfs` を書き込みます（WiFi などの設定もすべて初期値に戻ります）。

1. スマホ / PC で WiFi `FPV-C5-LT`（パスワード `fpv-c5-lt`）に接続 → `http://20.0.0.1`
2. 右上の「ログイン」（既定パスワード `admin`）
3. **設定 → 📶 WiFi（ホストの SSID / パスワード）と 🔒 管理者パスワード を必ず変更**してください（公開リポジトリに載っている既定値のため）。変更値は本体の NVS にのみ保存され、リポジトリには含まれません。既存のルーターにつなぎたい場合は、同じ 📶 WiFi 欄でモードを「クライアント」にしてルーターの SSID / パスワードを保存し、再起動後に `http://fpv-c5-lt.local` を開きます（IP アドレスに自動で切り替わります。PC の Chrome は、`.local` の名前のままだとローカルネットワークの保護機能で画面の読み込みを止めるためです）。
4. **設定 → C5 受信機**：状態が `SCAN` になっていることを確認（`OFFLINE` なら配線・電源を確認）
5. **設定 → パイロット情報 → ＋追加**：名前・よみかた・**VTX チャンネル**（例 R1 5658）・**ELRS バインドフレーズ**（空欄ならパイロット名）・OSD 有無
6. 各パイロットを **Ch1〜Ch8** に割り当て（C5 の測定スロット。同じ周波数を2人に割り当てると警告が出ます）。レースタブには割り当て済みの Ch だけが表示されます
7. **設定 → 🏁 レース内容**（設定タブの一番上）：**総周回数**（0 = 無制限）と**順位の決め方**を選びます
   - **トータルタイム**：周回数の多い順、同じ周回数ならタイムの速い順
   - **最速ラップ**：ベストラップの速い順
   - **時間内の周回数**：**制限時間**（30 秒〜30 分）内に何周できたか。時間切れ後の最終周を数えるかどうかも選べます
   - **スタートの待ち時間**：スイッチで ON / OFF（初期値 OFF）。待ち時間は 10・15・30・60 秒・任意（1〜600 秒）。ON のとき、スタートボタンやディレクターのスイッチで始めると、この時間待ってから「レディ → 3-2-1」に入ります。待っている間はタイマーに残り時間をオレンジで表示し、最初と 10 秒ごとに「ポーン」の後「レーススタートまで残り○秒です。」と読み上げます（音声オン時）。待っている間にストップ（スイッチを戻す）でスタートを取りやめます
8. **設定 → 🥽 ELRS OSD**：「ELRS OSD を有効にする」をオン、接続方式（UART 直結なら「UART」＝初期値、WiFi 接続なら「WiFi」）を選んで保存 → 「🥽 OSDテスト」で HDZero ゴーグルに `OSD TEST` が出ることを確認
9. （任意）**レースディレクターの送信機のスイッチ**でスタート・ストップする場合：同じ 🥽 ELRS OSD 欄の「**ディレクターバインドフレーズ**」にレースディレクターの送信機のバインドフレーズを入れ、「レースディレクターのスイッチ」を選んで保存します
   - **トグル**：倒したままのスイッチ用。ON に倒すとスタート、OFF でストップ
   - **プッシュ**：押しボタン用。押すたびにスタート／ストップ（1.5 秒以内に続けて押した分は 1 回）
   - 送信機側は、ELRS の Lua → Backpack → **DVR Rec** にそのスイッチ（AUX）を割り当てます
   - Lua → Backpack → **Telemetry** は、ディレクターの送信機もパイロットと同じ **On（ESPNOW）のまま**で使えます。ELRSバックパック-ブリッジは **v2.3.11 以降**にしてください（古いブリッジでは、OSD を送っている間、ディレクターの送信機の中が送り直しのテレメトリーで詰まり、1 回だけ送られるスイッチが消えることがありました）。設定タブの状態に「RD送信機への応答 常時」と出れば効いています
   - ディレクターと同じバインドフレーズの**ゴーグルは電源を切っておく**ほうが確実です（ゴーグルがスイッチを先に受け取ると、ブリッジが聞き逃したときに送り直されません）

## 5. キャリブレーション

RSSI は C5 のスケール（0〜1023、**16 = 1dB**）です。受信ゲインの既定は 15 です。

1. **キャリブ**タブで、機体を離れた所に置いた時の値（フロア）と、ゲートを通過した時のピークを確認
2. **Enter** をフロアとピークの間、**Exit** を Enter より少し下に設定（既定 300 / 280。パイロットを登録したときもこの値）。カードの**パイロット名をタップ**すると全画面の拡大表示になり、大きなグラフ・今の RSSI・約 20 秒のピークとフロアを見ながら、±1 / ±10 のボタンや、グラフ上の緑（入）・赤（出）の線のドラッグで調整できます
3. 何周か飛んで、1回の通過が1回だけ数えられることを確認
4. 近距離でピークが頭打ちになる場合は **設定 → 受信ゲイン** を下げ（既定 15）、閾値を再調整

## 別構成：RotorHazard で使う場合

FPVGate C5MK は USB 接続で **RotorHazard のノード8個**としても動作します。RotorHazard を使う場合は S3 タイマーの代わりに

1. C5 を RotorHazard の PC / Raspberry Pi に USB 接続（C5MK の `docs/USB_ROTORHAZARD.md`）
2. RotorHazard に **vrxc_elrs** プラグインをインストール（`third_party/vrxc_elrs` の README）
3. vrxc_elrs の接続タイプを SOCKET にして **elrs-netpack** を指定

という構成でも同じ OSD が表示されます。本ファームウェアは、RotorHazard なしで S3 1台で完結させるための構成です。

---

## 実機確認チェックリスト

PC 上のテストと CI ビルドは通っていますが、初回は以下を実機で確認してください。

- [ ] C5 を 5V 給電で起動し、設定画面の C5 状態が `SCAN`、各 Ch のレートが約 1000/s
- [ ] VTX をオンにすると、そのチャンネルの RSSI だけが数百カウント上がる
- [ ] キャリブ後、1回の通過が1ラップとして記録される（クールダウン既定 3秒）
- [ ] UART 直結の場合：ブリッジの USB シリアル（115200bps）に `[boot] ready` が表示される
- [ ] WiFi 接続の場合：netpack の XIAO がタイマーの WiFi に接続し、設定画面（C5 受信機欄）に「ELRS netpack 接続中」と表示される
- [ ] 「OSDテスト」でゴーグルに `OSD TEST` が表示される
- [ ] レースで ARM NOW → GO! → ラップタイム → (総周回数設定時) FINISHED! が表示される
- [ ] ラップタイムが通過から約 5 秒表示されて消え、その間に順位・クロック・BEST が消えたりちらついたりしない
- [ ] ゴーグルのクロックがブラウザのタイマーと同じ秒を表示し、ストップで止まった時間のまま残る
- [ ] ほかのパイロットのゴーグルに、自分宛てでない OSD が出ない
- [ ] （使う場合）レースディレクターのスイッチでスタート・ストップできる
- [ ] （使う場合）時間内の周回数レースで、残り時間の読み上げと 0 秒のファンファーレが鳴る
- [ ] SD に `race_NNN.csv` が保存され、SD タブからダウンロードできる
