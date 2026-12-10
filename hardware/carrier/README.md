# キャリア基板 v1.1（XIAO ×3 直付け）

XIAO ESP32C5 / ESP32S3 Sense / ESP32C3 の3枚を直付けするキャリア基板です。
サイズは **63.4 × 39.8 mm**（前端にスイッチ用のタブ）、2層、1.6 mm 厚です。
付属のケース（`../case/`）に収まる大きさで（前に 0.8 mm、組み立て時のスライド分のすき間）、XIAO の USB 端は基板の後端から 1.4 mm はみ出し、USB-C がケースの背面と面一になります。

![top](images/carrier_top.svg)
![bottom](images/carrier_bottom.svg)

## ファイル

| ファイル | 内容 |
|---|---|
| `carrier-gerber.zip` | **発注用**。ガーバー（9層）とドリル（PTH/NPTH）一式 |
| `bom.csv` | 部品表 |
| `carrier.kicad_pcb` | KiCad 7 の基板データ |
| `gen_pcb.py` | 基板を生成するスクリプト（配置と配線をすべて記述） |
| `build.py` | 生成 → ベタ塗り → DRC → ガーバー/ドリル/BOM/画像の出力 |
| `drc.rpt` | DRC 結果（未接続 0、クリアランス違反 0） |

再生成するには KiCad 7 を入れて `python3 build.py` を実行します。

## JLCPCB への発注

1. https://jlcpcb.com/ で「Add gerber file」から `carrier-gerber.zip` をアップロード。
2. 設定は以下。それ以外はデフォルトのままで構いません。

| 項目 | 設定 |
|---|---|
| Base Material | FR-4 |
| Layers | 2 |
| Dimensions | 63.4 × 41.9 mm（タブ込み。自動で読み込まれます） |
| PCB Thickness | 1.6 mm |
| Surface Finish | HASL（鉛フリーなら LeadFree HASL） |
| PCB Color | 自由 |
| Remove Order Number | 「Specify a location」（裏面の `JLCJLCJLCJLC` の位置に印字されます） |

## 組み立て

- **XIAO 3枚**：端面のキャスタレーションを基板パッドに合わせ、**平置きではんだ付け**します。USB-C は奥向きで、XIAO の USB 端は基板の後端から 1.4 mm はみ出します（XIAO の前端を基板のシルクの線に合わせます）。XIAO 裏面のパッド（S3 の BAT など）は使いません。
- 先に裏面・小さい部品（0603 抵抗、C3、C4、Q1、D1/D2、SW1）を付け、最後に XIAO を付けると楽です。
- **R3** は電池電圧測定用で、セル数に合わせて選びます：1S 68k / 2S 240k / 3S 430k / 4S 680k。電池を測らないなら R3/R4/C3/J2 は省略可。J2 はピンヘッダを立てず電線を直付けします。
- **SW1** は D1(GPIO2)–GND のモード切替スイッチです。電源スイッチではありません。前端のタブに載せ、レバーがケースの前面から外へ出ます。
- **SMA エリア**（前端の左、x 6.7–15.1 mm、前端から 7 mm）は部品高さ 2 mm 以下にしてください。
- **電源**は S3 の USB-C から入り、D1/D2 (SS14) を通って C5 と C3 に分配されます。C1/C2 (100 µF) と C4 (10 µF) はハブ中央のバルクコンデンサです。
- TP1 (5V) と TP2 (GND) は測定用の穴あきパッドです。
- **ブザー BZ1** は基板直付けの 5V アクティブブザー（φ12 × 9.5 mm、ピン間 7.6 mm、例：TMB12A05）です。+ 側（角パッド）を左にして付けます。
- **LED1**（3 mm）は前端の右で、足を 90° 曲げて前向き・基板から 2 mm 浮かせて付けます。先端がケースの前面と面一になります。
- 前の 2 隅の切り欠きは、ケースの底板を留めるネジ柱の逃げです。

## ピン割り当て（S3）

| XIAO S3 | 機能 |
|---|---|
| D0 | LED（R1 330 Ω） |
| D1 | モードスイッチ（SW1 → GND） |
| D2 | VBAT 分圧（R3 / R4 100k / C3） |
| D3 → C5 D4 | UART TX |
| D4 ← C5 D5 | UART RX |
| D5 | ブザー BZ1（Q1 AO3400A、R2 1k、R5 100k） |
| D6 → C3 D7 | UART TX |
| D7 ← C3 D6 | UART RX |
