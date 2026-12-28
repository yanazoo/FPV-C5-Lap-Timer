# 開発者向け

[← 使い方マニュアルの目次](README.md) ・ [README（トップ）](../../README.md) ・ [作り方](../BUILD.md)

リポジトリの構成、動作の仕組み、PC テストです。

このリポジトリが S3 のタイマーファームウェア本体です。構成要素の各リポジトリは **git サブモジュール**としてバージョンを固定しています。

```
platformio.ini                XIAO ESP32-S3 タイマーのビルド設定
check_submodules.py           ビルド前にサブモジュールを取得（ZIP ダウンロードにも対応）
src/                          Arduino 側（C5 リンク・WiFi・Web・SD・NVS・OSD 送信）
lib/timer_core/               プラットフォーム非依存のコア（PC でテスト可能）
  race_core.*                 ラップ計算（HS/計測モード・クールダウン・一時停止・順位・完走）
  gate_tracker.*              ゲート通過検出（FPVGate と同じアルゴリズム＋ピーク値）
  osd_engine.*                ELRS OSD（vrxc_elrs の移植）
  msp_v2.*, md5.*             MSP v2 フレーム・バインドフレーズ→UID
data/                         Web UI（LittleFS）
test/                         PC テスト（run.sh）
tools/mock_server.py          Web UI 開発用のモック API サーバー
third_party/                  サブモジュール（変更なしで使用）
  FPVGateC5MK/                C5 ファームウェア（multipilot）と UART ホストライブラリ（host/c5host）
  elrs-netpack/               netpack の XIAO（elrs-xiao-webui）と ELRSバックパック-ブリッジ（elrs-espnow-bridge：Wrover-E / XIAO C3 / XIAO C5）
  vrxc_elrs/                  OSD ロジックの移植元（RotorHazard プラグイン）
.github/workflows/ci.yml      CI（テスト＋S3 / C5 / ELRSバックパック-ブリッジのビルド）
```

```bash
git clone --recurse-submodules https://github.com/yanazoo/FPV-C5-Lap-Timer.git
## 既に clone 済みなら
git submodule update --init --recursive
```

ファームウェアを更新したとき（`git pull` 後）は、サブモジュールも更新してから S3（`upload` と `uploadfs`）と、UART 直結ならブリッジにも書き込み直してください。

```bash
git pull
git submodule update --init --recursive
```

サブモジュールを新しいバージョンに上げるとき：

```bash
cd third_party/FPVGateC5MK && git fetch && git checkout <tag or commit> && cd ../..
bash test/run.sh                 # テストが通ることを確認
git add third_party/FPVGateC5MK && git commit -m "Bump FPVGate C5MK to <version>"
```

---

## 動作の仕組み

- **C5 リンク**（`src/c5_link.cpp`）：FPVGate C5MK のホストライブラリ `c5host`（サブモジュールを無改変で使用）が UART を解析し、C5 のタイムスタンプを S3 の時計に変換します。S3 は専用タスクで UART を一括読み出しし、全サンプル（約1kHz/人）でゲート検出を行います。
- **ゲート検出**（`gate_tracker`）：`f = (3f + 値) / 4` で平滑化し、`f ≥ Enter` で通過開始、`f ≤ Exit` で終了、**通過時刻はピーク時刻**。FPVGate / c5host::GateDetector と同じアルゴリズムで、テストで一致を確認しています。
- **ラップ計算**（`race_core`）：HS モード / 計測モード（姉妹プロジェクトの ESP-NOW Lap Timer と同じ考え方）、クールダウン、一時停止・再開、ベストラップ（HS は対象外）、順位、完走判定（完走後の通過は数えません）。
- **ELRS OSD**（`osd_engine` + `src/elrs.cpp`）：vrxc_elrs の各イベント処理を移植。パイロットごとの UID はバインドフレーズの MD5（ExpressLRS と同じ）。MSP v2 フレームを TCP（netpack XIAO）または UART（ELRSバックパック-ブリッジ：Wrover-E / XIAO C3 / XIAO C5）へ送ります。OSD を送り終えるたびにブリッジをレースディレクターの UID に戻し、送信機のスイッチ（`MSP_ELRS_BACKPACK_SET_RECORDING_STATE`）を受け取ります。スイッチは切り替えたときに 1 回だけ送られるため、ブリッジ（elrs-netpack v2.12 以降）は OSD を送っている間も受信モニター（promiscuous）でスイッチを聞き取ります。v2.3.11 以降はさらに、WiFi の 2 つ目のインターフェース（アクセスポイント側。名前は非公開・起動ごとにランダムな鍵・その先のネットワークなし）の MAC をディレクターの UID にして、OSD を送っている間もディレクターの送信機に受信応答（ACK）を返し続けます。応答が無いと、Telemetry が On の送信機は同じフレームを送り直し続け、中の送信待ちがいっぱいになって、次に切り替えたスイッチを捨ててしまうためです。ブリッジに何ができるかは `0x0F01` の返事の 2 バイト目で分かります（bit0：`0x0F06` に返事をする、bit1：ディレクターの送信機に常に応答中）。ブリッジ（v2.3.11 以降。UART でも netpack 経由でも）とは送信のペースを合わせます：1 人分の OSD ごとに `0x0F06` を送り、電波に出し終えた返事を待つ間は、次の分をタイマー側に置いておきます（送る回数は減らしません。遅れた送り直しや、待っている間に抜けた秒の時計も後で送ります）。新しいラップは順番待ちの先頭に入り、表示を消す更新がその次です。残りは時計が先で、送り直しが 1 秒以上待っているときは時計と交互に送ります（送り直しだけを先にすると、混んだ電波で時計が止まって見えました）。画面全体を送るときは、時計を必ず今の時刻に直して載せます。netpack 経由では WiFi の遅れも加わるので、OSD と一緒に netpack のバージョンを尋ね（netpack が自分で答えます）、答えが遅れた分だけ多く（最大 14 人分）先に送っておきます。
- **スタートの流れ**（`src/race.cpp`）：Web のボタンでもレースディレクターのスイッチでも、本体が `race_ready`（全ブラウザが「レディ」）→ 1.5 秒後に `race_stage`（ARM NOW・3-2-1）→ 3.3 秒後に `race_start` の順に進めます。
- **ブラウザの同期**（`data/js/`）：レース時間は、0.1 秒ごとのテレメトリに入っている本体の時刻から求めます。本体は 1 秒ごとにレースの状態（走行中・停止・経過時間・ラップ数）を送り、取りこぼしたブラウザはそれで追いつきます。

### PC テスト

```bash
bash test/run.sh
```

- `timer_core` の単体テスト（ラップ計算・OSD の表示と時間制御・MSP）
- C5MK の UART バイト列を模擬 → `c5host` → ゲート検出 → ラップ計算 の一連の流れ（ピーク時刻の精度、c5host::GateDetector との一致）
- **vrxc_elrs 本体の Python コードを読み込み**、バインドフレーズ UID と OSD 送信バイト列が**バイト単位で一致**することを確認

Web UI はモックサーバーで実機なしに確認できます：`python3 tools/mock_server.py` → `http://localhost:8000`（`http://localhost:8000/mock/seed` を開くと、サンプルのパイロットとレース結果を読み込みます）

---
