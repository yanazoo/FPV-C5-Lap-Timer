# キャリア基板 v1.0（XIAO ×3 直付け）

XIAO ESP32C5 / ESP32S3 Sense / ESP32C3 の3枚を直付けするキャリア基板です。
サイズは **63.4 × 34 mm**、2層、1.6 mm 厚です。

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
| Dimensions | 63.4 × 34 mm（自動で読み込まれます） |
| PCB Thickness | 1.6 mm |
| Surface Finish | HASL（鉛フリーなら LeadFree HASL） |
| PCB Color | 自由 |
| Remove Order Number | 「Specify a location」（裏面の `JLCJLCJLCJLC` の位置に印字されます） |

## 組み立て

- **XIAO 3枚**：端面のキャスタレーションを基板パッドに合わせ、**平置きではんだ付け**します。USB-C は奥（基板の上辺）向き。XIAO 裏面のパッド（S3 の BAT など）は使いません。
- 先に裏面・小さい部品（0603 抵抗、C3、C4、Q1、D1/D2、SW1）を付け、最後に XIAO を付けると楽です。
- **R3** は電池電圧測定用で、セル数に合わせて選びます：1S 68k / 2S 240k / 3S 430k / 4S 680k。電池を測らないなら R3/R4/C3/J2 は省略可。
- **SW1** は D1(GPIO2)–GND のモード切替スイッチです。電源スイッチではありません。
- **SMA エリア**（C5 の下側、x 6.7–15.1 mm、y 23.5 mm から手前端まで）は部品高さ 2 mm 以下にしてください。
- **電源**は S3 の USB-C から入り、D1/D2 (SS14) を通って C5 と C3 に分配されます。C1/C2 (100 µF) と C4 (10 µF) はハブ中央のバルクコンデンサです。
- TP1 (5V) と TP2 (GND) は測定用の穴あきパッドです。
- ブザーは J1、LED は右端の LED1（3 mm、90° 曲げ）です。
- 付属ケース（`../case/`）に入れる場合、J1 と J2 はピンヘッダを立てずに電線を直接はんだ付けしてください。

## ピン割り当て（S3）

| XIAO S3 | 機能 |
|---|---|
| D0 | LED（R1 330 Ω） |
| D1 | モードスイッチ（SW1 → GND） |
| D2 | VBAT 分圧（R3 / R4 100k / C3） |
| D3 → C5 D4 | UART TX |
| D4 ← C5 D5 | UART RX |
| D5 | ブザー（Q1 AO3400A、R2 1k、R5 100k） |
| D6 → C3 D7 | UART TX |
| D7 ← C3 D6 | UART RX |
