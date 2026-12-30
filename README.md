# FPV C5 Lap Timer

🌐 **日本語** | [English](README.en.md)

> [!TIP]
> **書き込み・更新はここから**
> - **Web 書き込みページ**（PC の Chrome / Edge と USB。PlatformIO 不要）：https://yanazoo.github.io/FPV-C5-Lap-Timer/
> - **最新リリース**（リリースノート・ビルド済みファイル）：https://github.com/yanazoo/FPV-C5-Lap-Timer/releases/latest
> - **今までの情報は SD 保存でバックアップしてからバージョン UP してください。** SD カードがない場合、パイロット情報は消えます。
> - タイマーは設定タブの「⬆️ ファーム更新」からも更新できます（ネットから・ファイルから）。詳しくは「[ファームの更新](docs/manual/update.md#ファームの更新)」。

> [!NOTE]
> 🔰 **初めて使う人は「[はじめてガイド](docs/manual/beginner.md)」から。** 電源を入れてから 1 レース計るまでを、画面写真つきで順番に説明しています。

## 動画

画像を押すと YouTube が開きます。

| **初心者向けの使い方** | **全機能の解説** | **タイマーの作り方** |
|:---:|:---:|:---:|
| <a href="https://youtu.be/W9dqsFDhcII"><img src="https://img.youtube.com/vi/W9dqsFDhcII/hqdefault.jpg" width="260" alt="初心者向けの使い方"></a> | <a href="https://youtu.be/k0m4nX4WqqA"><img src="https://img.youtube.com/vi/k0m4nX4WqqA/hqdefault.jpg" width="260" alt="全機能の解説"></a> | <a href="https://youtu.be/s94yQA-Gw-g"><img src="https://img.youtube.com/vi/s94yQA-Gw-g/hqdefault.jpg" width="260" alt="タイマーの作り方"></a> |
| はじめてのFPV C5 Lap Timer｜接続から計測まで | FPV C5 Lap Timer 全機能ガイド | FPV C5 Lap Timer の作り方｜配線と書き込み |

[ELRS-NETpack](https://github.com/yanazoo/elrs-netpack)（タイマーと WiFi でつなぐ netpack）の動画：

| **netpack の紹介** | **netpack の作り方** |
|:---:|:---:|
| <a href="https://youtu.be/xqHjiv-NJxo"><img src="https://img.youtube.com/vi/xqHjiv-NJxo/hqdefault.jpg" width="260" alt="netpack の紹介"></a> | <a href="https://youtu.be/gVAyy5HO1og"><img src="https://img.youtube.com/vi/gVAyy5HO1og/hqdefault.jpg" width="260" alt="netpack の作り方"></a> |
| Wi-Fiをもっと遠くまで｜FPV C5 Lap Timer × netpack 紹介 | netpack（ELRS-NETpack）の作り方｜配線から設定まで |

## 使用時のイメージ

モバイルバッテリーの上に載せて使います（3D モデルで作ったイメージ画像です）。

| アンテナ側から | USB 側から |
|:---:|:---:|
| <img src="hardware/case_patch/images/in_use_front.png" width="400" alt="使用時のイメージ（アンテナ側から）"> | <img src="hardware/case_patch/images/in_use_usb.png" width="400" alt="使用時のイメージ（USB 側から）"> |

ケースの作り方は [基板なしケース](hardware/case_patch/README.md) を見てください（3D プリント用。試し刷り前です）。

## 最大 8 機を同時に計測

- **受信機 1 台で、最大 8 機のドローンを同時に計測**できます（8 チャンネル。各機の VTX の電波を周波数で見分けます）。
- 機体側には何も載せないので、**いつもの機体のまま 8 人でレース**ができます。トランスポンダーやビーコンの準備は不要です。
- パイロットは **40 人まで登録**でき、レースごとに 8 チャンネルへ割り当てるだけで入れ替えられます。
- 8 人分のラップ・順位を、**Web 画面・音声の読み上げ・各パイロットの HDZero ゴーグル（OSD）**にリアルタイムで表示します。

**FPV ドローン用ラップ計測装置**です。
機体側のビーコンは不要で、**各パイロットの 5.8GHz VTX 電波そのもの**の RSSI ピークで計測ラインの通過を検出し、ラップタイムを **ELRSバックパック-ブリッジ → ELRS バックパック経由で HDZero ゴーグルの OSD に表示**します。

> [!IMPORTANT]
> **ゴーグル OSD は HDZero ゴーグル（ELRS バックパック搭載）のみ対応**しています。それ以外のゴーグルでは OSD は表示されません（ラップ計測・Web UI・読み上げは使えます）。

- **ゲート受信機**：XIAO ESP32-C5 + [FPVGate C5MK](https://github.com/yanazoo/FPVGateC5MK)（5GHz VTX の RSSI を 1 パイロットあたり約 1kHz で測定）
- **機体側**：何も載せません（VTX の周波数でパイロットを分けます）
- **本体**：XIAO ESP32-S3（通過判定・ラップ計算・Web UI・読み上げ・SD 記録）
- **ゴーグル表示**：[vrxc_elrs](https://github.com/yanazoo/vrxc_elrs) の OSD ロジックを S3 に移植し、[elrs-netpack](https://github.com/yanazoo/elrs-netpack) の ELRSバックパック-ブリッジ経由で HDZero ゴーグルへ送ります

> [!TIP]
> **姉妹プロジェクト：[ESP-NOW Lap Timer](https://github.com/yanazoo/ESP-NOW-Lap-Timer)** もあります。こちらは機体に小さなビーコン（XIAO ESP32-C3/C6）を載せて計測する方式です。違いは「[姉妹プロジェクト：ESP-NOW Lap Timer](#姉妹プロジェクトesp-now-lap-timer)」を参照してください。

## 主な機能

| 機能 | できること | マニュアル |
|---|---|---|
| レース | スタート（ボタン・ディレクターのスイッチ・マイク）、ラップと順位の表示・読み上げ、ラップの削除、RSSI の記録から取りこぼしを数え直し | [レース](docs/manual/race.md) |
| 大会 | ライフ制（ライフ 1〜5・ハンデ制あり）で予選から決勝まで自動で進行、最終順位を SD に保存 | [大会](docs/manual/tournament.md) |
| パイロット | 40 人まで登録、8 チャンネルへの割り当て、ELRS のリンクで自動割り当て | [パイロット](docs/manual/pilots.md) |
| ゴーグル OSD | HDZero ゴーグルに ARM NOW・3-2-1・ラップ・順位・BEST・FINISHED! | [OSD](docs/manual/osd.md) |
| WiFi | ホスト（タイマーがアクセスポイント）／クライアント（ルーター）、モード切り替えスイッチ、固定 IP | [WiFi](docs/manual/wifi.md) |
| 観戦 | ログインなしの観戦画面、同時に開ける台数の設定 | [接続台数と観戦](docs/manual/connections.md) |
| キャリブレーション | パイロットごとの RSSI 波形を見ながら入・出の閾値を調整 | [キャリブレーション](docs/manual/calibration.md) |
| ブザー・LED・バッテリー | お知らせごとに鳴らす・光らせる、ゲート通過で反応、バッテリー電圧の表示とアラーム | [ブザー・LED・バッテリー](docs/manual/notify.md) |
| マイク | 拍手などの音でスタート、フライング検知（Sense のマイク） | [マイク](docs/manual/mic.md) |
| SD カード | レース結果の保存と見返し、パイロット別の集計と推移、設定・パイロットのバックアップ | [SD カード](docs/manual/sd.md) |
| 更新 | タイマーの画面からネット・ファイルで更新 | [ファームの更新](docs/manual/update.md) |

## 画面イメージ（Web UI）

ブラウザ（スマホ・PC）で開く画面です。下の画像は、サンプルのパイロットとラップを入れて表示したものです。

**レース（PC）**：上から、レースタイマーと操作ボタン（スタート・ストップ・クリア・音声テスト）、**順位表**、割り当てたチャンネルのカードです（PC ではカードが人数に合わせて画面の幅いっぱいに広がり、スマホ横向きで 4 列、縦向きで 2 列）。順位表には全員の最速ラップ・周回数・トータルタイムが並び、設定した「順位の決め方」で並べ替わります。各カードに RSSI、ベストラップ、ラップタイムと累計が出ます。ヘッダーには、C5 受信機と OSD の接続ランプ（緑：接続、赤：未接続）、CPU 温度とタイマーの WiFi の電波（ホストモードではつながっている台数）、バッテリー電圧（測るとき）が出ます。

![レース画面（PC）](docs/images/race-pc.png)

| レース（スマホ縦向き） | 設定（🏁 レース内容・C5 受信機・パイロット情報） |
|---|---|
| <img src="docs/images/race-phone.png" alt="レース画面（スマホ）" width="320"> | <img src="docs/images/settings-pc.png" alt="設定画面" width="480"> |

**キャリブレーション**：パイロットごとの RSSI 波形と Enter（緑の点線）／Exit（赤の点線）の閾値です。ゲートを通過した山が、Enter を超えて Exit より下に戻るように調整します。

![キャリブレーション画面](docs/images/calib-pc.png)

### 💾 SD カード：過去のレースを見返す

クリアしたレースは SD カードに保存され、**SD タブでいつでも見返せます**（ファイル名にレースの日時が入ります）。保存したファイルは Excel でも開けます。

- **📜 レース結果**：新しい順の一覧です。日時・優勝者・イベント名・人数・周回・最速ラップが一目で分かります。
- **結果**：タップしたレースの順位表とラップ表です。各パイロットの最速ラップは緑で表示します。
- **グラフ**：周ごとのラップタイムの推移と、安定度（平均とばらつき）です。凡例をタップすると表示を切り替えられます。

| レース結果の一覧 | 結果（順位表・ラップ表） | グラフ（推移・安定度） |
|---|---|---|
| <img src="docs/images/sd-list.png" alt="レース結果の一覧" width="260"> | <img src="docs/images/sd-race.png" alt="1 レースの結果" width="260"> | <img src="docs/images/sd-graph.png" alt="ラップタイムのグラフ" width="260"> |

- **👤 パイロット別**：保存されている全レースを集計して、出走数・1 位の回数・周回・飛行時間・平均ラップ・自己ベストを表示します。「期間」ですべての日か 1 日を選べ、パイロットをタップすると**最速ラップ・周回数・トータルタイムの推移**（「推移」で切り替え）を表示します。全ファイルを読むので、先に**件数とかかる時間の目安**を表示し、確認してから始めます。

| 読み込む前の確認 | パイロット別の成績と推移 |
|---|---|
| <img src="docs/images/sd-pilots-confirm.png" alt="読み込み前の確認" width="300"> | <img src="docs/images/sd-pilots.png" alt="パイロット別の成績" width="300"> |

SD カードの使い方（保存の方式・フォーマット）は「[microSD（任意）](docs/manual/sd.md#microsd任意)」を参照してください。

---

## 書き込み・更新

PC の Chrome / Edge で [Web 書き込みページ](https://yanazoo.github.io/FPV-C5-Lap-Timer/) を開き、機器を USB でつないで「書き込む」を押します。タイマー（S3）・受信機（C5：XIAO / 汎用をハードで選択）・ELRS-NETpack（S3、配線：通常 / タイマー流用）・ELRSバックパック-ブリッジ（XIAO C3 / XIAO C5 / XIAO C5（タイマー流用）/ ESP32-C5 汎用 / Wrover-E をハードで選択）の最新リリースを書き込めます。「デバイスを消去する」にチェックを入れなければ、設定とパイロット情報は残ります。同じページの「**ファイルを指定して書き込む**」では、試験版や前の版の .bin（またはリリースの zip）を選んで書き込めます。書き込み先のアドレスはファイル名から自動で入り（変更可）、firmware.bin には「最初のアプリから起動」（otadata）が自動で付きます。

- 部品と配線、PlatformIO での書き込み、初期設定は [作り方](docs/BUILD.md) を見てください。
- 書き込んだあとの更新は、タイマーの設定タブ「⬆️ ファーム更新」からもできます（[ファームの更新](docs/manual/update.md)）。

## ドキュメント

| | |
|---|---|
| 🔰 [はじめてガイド](docs/manual/beginner.md) | 初めての人向け。1 レース計るまでの手順、当日のチェックリスト、よくある「あれ？」、言葉の説明 |
| [作り方](docs/BUILD.md) | 部品・配線と端子・書き込み・初期設定・キャリブレーション |
| [基板の発注とケース](hardware/README.md) | キャリア基板の発注手順（JLCPCB）・部品・ケースの完成イメージと印刷 |
| [基板なしケース](hardware/case_patch/README.md) | 基板を使わず配線した人向け。パッチアンテナも収納できるケース |
| [使い方マニュアル](docs/manual/README.md) | レース・大会・パイロット・OSD・WiFi・ブザーと LED・マイク・SD・更新・困ったとき（機能ごと） |
| [ELRS ブリッジの UART 直結](docs/ELRS_UART_SETUP.md) | ゴーグル OSD 用ブリッジの配線と設定 |
| [リリースノート](docs/releases/) | 版ごとの変更点 |

## 姉妹プロジェクト：ESP-NOW Lap Timer

[ESP-NOW Lap Timer](https://github.com/yanazoo/ESP-NOW-Lap-Timer) は、同じ作者による姉妹プロジェクトです。計測の方式が違い、Web UI・読み上げ・SD 記録などの使い方は共通です。使う機材や目的に合わせて選んでください。

| | FPV C5 Lap Timer（このリポジトリ） | ESP-NOW Lap Timer |
|---|---|---|
| 計測に使う電波 | 各パイロットの **5.8GHz VTX** の RSSI | 機体に載せた **ESP-NOW ビーコン**の RSSI |
| 機体側 | **何も載せない**（VTX の周波数でパイロットを識別） | XIAO ESP32-C3/C6 のビーコンを載せる |
| ゲート受信機 | XIAO ESP32-C5 + FPVGate C5MK | ESP32-WROVER-E |
| 通過判定 | XIAO ESP32-S3（C5 の生 RSSI からピーク検出） | ゲートノード |
| ゴーグル表示 | HDZero ゴーグルに OSD 表示（ELRS バックパック経由） | なし |
| Web UI / 読み上げ / SD 記録 | あり | あり |

## ライセンスについて

- FPVGate C5MK（`third_party/FPVGateC5MK`、`c5host` を含む）：**CC BY-NC-SA 4.0（非商用）**。商用利用には別途ライセンスが必要です。
- vrxc_elrs・elrs-netpack：**GPL-3.0**。`osd_engine` はその移植です。
- QR コードの表示（`data/js/qrcode.js`）：[qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)（Kazuhiko Arase、**MIT**）。
- 上記を組み合わせたファームウェアは**個人・非商用での利用**を前提としています。配布・販売する場合は各ライセンスを確認してください。
