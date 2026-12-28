# ELRS OSD — UART 接続のセットアップ

FPV C5 Lap Timer（XIAO ESP32-S3）から、elrs-netpack の **ELRSバックパック-ブリッジ**を UART で直接つなぎ、**HDZero ゴーグル**の ELRS バックパックへラップタイムを表示する手順です。ゴーグル OSD の**基本（推奨）の構成**です。

> ゴーグル OSD は **HDZero ゴーグルのみ対応**しています。

WiFi 接続（netpack の XIAO を経由する方式）と違い、**netpack の XIAO も WiFi 設定も不要**です。ブリッジには次のどれかを使います。

| ブリッジ用ボード | PlatformIO 環境 | 備考 |
|---|---|---|
| ESP32 Wrover-E（ESP32 開発ボード） | `esp32dev` | elrs-netpack 標準のボード |
| **Seeed Studio XIAO ESP32-C3** | `xiao_esp32c3` | Wrover-E の代わりに使える小型ボード |
| **Seeed Studio XIAO ESP32-C5** | `xiao_esp32c5` | 小型ボード（elrs-netpack v2.2.1 以降）。2.4 GHz の ch 1 だけを使います |

```
XIAO ESP32-S3（タイマー） ──UART 115200bps── ELRSバックパック-ブリッジ（Wrover-E / XIAO C3 / XIAO C5）
                                                    │ ESP-NOW（2.4GHz ch 1）
                                                    ▼
                                         ゴーグルの ELRS バックパック
```

---

## 1. ブリッジにファームウェアを書き込む

ブリッジのファームウェアは、このリポジトリのサブモジュール `third_party/elrs-netpack/elrs-espnow-bridge` にあります。リポジトリのルート（`FPV-C5-Lap-Timer`）で実行してください。`COMx` はブリッジのポート番号に置き換えます。

**XIAO ESP32-C3 の場合**

```powershell
pio run -d third_party/elrs-netpack/elrs-espnow-bridge -e xiao_esp32c3 -t upload --upload-port COMx
```

**XIAO ESP32-C5 の場合**

```powershell
pio run -d third_party/elrs-netpack/elrs-espnow-bridge -e xiao_esp32c5 -t upload --upload-port COMx
```

**ESP32 Wrover-E の場合**

```powershell
pio run -d third_party/elrs-netpack/elrs-espnow-bridge -e esp32dev -t upload --upload-port COMx
```

> Windows で `pio` が見つからない場合は `C:\Users\<ユーザー名>\.platformio\penv\Scripts\platformio.exe` を使ってください。
> PlatformIO を使わない場合は、[Web 書き込みページ](https://yanazoo.github.io/FPV-C5-Lap-Timer/)の「ELRSバックパック-ブリッジ」でハード（XIAO C3 / XIAO C5 / Wrover-E）を選んで書き込めます。

書き込み後、ブリッジの USB シリアル（115200bps）に次のように表示されれば正常です。

```
[boot] ESP-NOW bridge (UART RX=GPIO20 TX=GPIO21)     ← XIAO C3 の場合（XIAO C5 は GPIO12 / GPIO11、Wrover-E は GPIO26 / GPIO27）
[wifi] channel fixed to 1
[espnow] (re)initialized
[boot] ready
```

---

## 2. 配線

TX と RX は**交差**させます（タイマーの TX → ブリッジの RX、ブリッジの TX → タイマーの RX）。

**XIAO ESP32-C3 の場合**

| XIAO ESP32-S3（タイマー） | 向き | XIAO ESP32-C3（ブリッジ） |
|---|---|---|
| D6 / GPIO43（TX） | → | D7 / GPIO20（RX） |
| D7 / GPIO44（RX） | ← | D6 / GPIO21（TX） |
| GND | — | GND |

**XIAO ESP32-C5 の場合**（XIAO C3 と同じ D7 / D6）

| XIAO ESP32-S3（タイマー） | 向き | XIAO ESP32-C5（ブリッジ） |
|---|---|---|
| D6 / GPIO43（TX） | → | D7 / GPIO12（RX） |
| D7 / GPIO44（RX） | ← | D6 / GPIO11（TX） |
| GND | — | GND |

**ESP32 Wrover-E の場合**

| XIAO ESP32-S3（タイマー） | 向き | ESP32 Wrover-E（ブリッジ） |
|---|---|---|
| D6 / GPIO43（TX） | → | GPIO26（RX） |
| D7 / GPIO44（RX） | ← | GPIO27（TX） |
| GND | — | GND |

- **タイマーとブリッジの電源ピン（3V3 / 5V）同士は直接つながない**でください。信号線と一緒につなぐのは GND だけです。ブリッジは USB などで別に給電します。
- タイマーと同じ 5V 電源（モバイルバッテリー等）からまとめて給電する場合は、その電源から各ボードの 5V / GND へ配線します。このとき PC の USB をどちらかにつなぐと逆流するおそれがあるので、書き込み・ログ確認時は外部 5V を外してください。
- タイマー側の D6 / D7 は、C5 受信機（D3 / D4）や microSD（D8〜D10）とは別のピンなので同時に使えます。

---

## 3. タイマーの設定（Web UI → 設定タブ）

1. **パイロット情報**
   - OSD を出したいパイロットの「ELRS」欄に、そのパイロットの **ELRS バインドフレーズ**を入力します（送信機・ゴーグルのバックパックと同じフレーズ）。空欄の場合はパイロット名がバインドフレーズとして使われます。
   - 「OSD」にチェックを入れ、Ch1〜8 のどれかに割り当てます。
2. **ELRS OSD**
   - 「ELRS OSD を有効にする」をオン
   - 接続方式：**「UART（ELRSバックパック-ブリッジに直結：XIAO C3 / C5 / Wrover）推奨」**（初期値）
   - 「保存」
3. **「🥽 OSDテスト」** を押し、ゴーグルに `OSD TEST` / `FPV C5 LAP TIMER` が 5 秒間表示されれば完了です。

レース中は、ARM NOW → GO!（同時にレースクロック）→ 順位・ラップ数／ラップタイム（通過から約 5 秒）／ベストラップ → （総周回数を設定した場合）FINISHED! と表示されます。

> **送信方式（UDP のようなコネクションレス）**：ブリッジはパイロットの UID を自分の MAC にして ESP-NOW のブロードキャストで送り、ゴーグルからの受信確認は待ちません。そのかわり、1 回分の画面更新を**続けて 3 回**送ります。同じパケットのコピー同士は最低 3 ミリ秒あけます（各パイロットの ELRS 2.4GHz 送信機は数ミリ秒ごとに周波数を変えるので、少し後のコピーは別の周波数のタイミングに当たり、届きやすくなります）。
> - 電源の入っていないゴーグル（何台あっても）を待たないので、他のパイロットの表示が遅れません。
> - 同じバインドフレーズのゴーグルが 2 台あれば、2 台とも同じ表示になります。
> - さらにタイマーが時間をずらして送り直します（表示：0.2 / 0.4 秒後と 1〜5.5 秒の間に 4 回、削除：0.2〜0.8 秒に 4 回と、消した行は 8 秒間空白を送り続ける）。レースクロックは毎秒（時計の行）と 2 秒ごとに画面全体を送ります。
> - ESP-NOW でパケットが落ちても、その行は直前の表示のまま残ります（画面全体の消去は ARM NOW とクリアのときだけ）。

---

## 4. うまく表示されないとき

ブリッジの USB シリアル（115200bps）のログで、どこまで届いているか確認できます。ブリッジは通常、起動時のログしか出しません。調べるときは `platformio.ini` の `build_flags` に `-DBRIDGE_VERBOSE` を足してビルドすると、`[uid] set to ...`（宛先の切り替え）と `[espnow] burst of N sent x3`（送信）が出ます。

| 症状 | 確認すること |
|---|---|
| OSDテストを押してもブリッジのログに何も出ない | タイマー TX（GPIO43）→ ブリッジ RX の配線、GND が共通か、ELRS OSD が「有効」「UART」で保存されているか |
| レースディレクターのスイッチが効かない | タイマーのシリアルログに `[ELRS] bridge listen filter on` が出ているか（出ない場合はブリッジを最新のファームウェアに）。出ていれば、ブリッジはディレクターの送信機から届いたスイッチだけをタイマーに渡しています。`[RD] switch on` が出ない場合は、ディレクターバインドフレーズと送信機の DVR Rec の割り当てを確認。出たり出なかったりする場合は、ブリッジを v2.3.11 以降に（送信機の Telemetry は、ディレクターも On のままで使えます）。タイマーのシリアルログに `[ELRS] bridge answers the RD's radio all the time`、設定タブに「RD送信機への応答 常時」と出れば効いています |
| `[uid] set to ...` は出るがゴーグルに表示されない | バインドフレーズがゴーグル側と完全に一致しているか（大文字・小文字・空白も区別）、ゴーグルのバックパックの電源が入っているか |
| `[espnow] no peer yet, drop MSP` が出る | パイロットの OSD チェック・Ch 割り当てを確認（宛先 UID が設定されていない） |
| 表示が抜ける・遅れる（クライアントモード） | ルーターの 2.4GHz チャンネルを 6〜11 にしてください。ESP-NOW は ch 1 固定なので、ルーターが ch 1〜4 だと電波を取り合います（ホストモードのタイマーは ch 6） |
| 表示が抜ける・遅れる | ゴーグルまでの距離、ブリッジのアンテナ（XIAO C3 / C5 は付属アンテナを接続）、ESP-NOW チャンネル（ch 1 固定）。ブリッジも最新のファームウェアに書き込み直してください（古い版は受信確認を待つ方式で、電源の入っていないゴーグルがあると遅れました） |
| 送信機が多いと、表示が遅れる・別の人のラップが出る | タイマーのシリアルログに `[ELRS] bridge OSD pacing on` が出ているか（設定タブでは「OSD 混雑対策 有効」）。出ない場合はブリッジを v2.3.11 以降に。タイマーは、ブリッジが 1 人分を電波に出し終えるのを確かめてから次を送ります |
| 表示された行が一瞬消える・ちらつく | タイマー（S3）とブリッジの両方を最新のファームウェアに書き込み直してください（古い版はパケットが 1 つ落ちると行が消えました）。`git pull` の後に `git submodule update --init --recursive` を忘れずに |

> UART 方式は線がつながっていることを確認できないため、設定画面の「ELRS netpack」欄は配線前でも「接続中 UART」と表示されます。実際に届いているかはブリッジのログで確認してください。
