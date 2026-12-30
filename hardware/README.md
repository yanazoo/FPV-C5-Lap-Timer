# ハードウェア：基板の発注とケース

FPV C5 Lap Timer 本体（XIAO ESP32C5 / ESP32S3 Sense / ESP32C3 の 3 枚構成）を作るための手順です。
キャリア基板を発注し、ケースを 3D プリントして組み立てます。

- 基板の詳細：[carrier/README.md](carrier/README.md)
- ケースの詳細：[case/README.md](case/README.md)
- 基板を使わず、線でつないで作る場合のケース：[case_patch/README.md](case_patch/README.md)（パッチアンテナも収納。使用時のイメージあり）

## 完成イメージ（ケース）

蓋は左右に開く**観音開き**で、扉の内側に S3（左）と C3（右）のアンテナを貼ります。
扉を立てた状態（約 90°）が、アンテナが一番よく飛ぶ向きです。

| 閉じた状態（背面） | 閉じた状態（前面） |
|---|---|
| ![背面](case/images/case_back.png) | ![前面](case/images/case_front.png) |
| USB-C × 3 と S3 Sense の microSD の穴 | C5 の SMA、モードスイッチ、LED |

| 扉を開いた状態 | 扉を開いた状態（前から） |
|---|---|
| ![開いた状態](case/images/case_open.png) | ![開いた状態（前）](case/images/case_open_front.png) |

| 背面の USB-C と microSD | 底板 |
|---|---|
| ![SD](case/images/case_back_sd.png) | ![底板](case/images/floor.png) |

- **外形**：67.6 × 44.4 × 19.5 mm（扉を閉じた状態）
- **部品**：本体・底板・左扉・右扉の 4 点。サポートなしで印刷できます。
- **蝶番**：ピンなし。扉と一体の軸を、本体の受け穴にパチンと押し込みます。

## 基板（キャリア基板 v1.1）

| 表 | 裏 |
|---|---|
| ![表](carrier/images/carrier_top.svg) | ![裏](carrier/images/carrier_bottom.svg) |

- サイズ 63.4 × 39.8 mm（前のタブ込みで 63.4 × 41.9 mm）、2 層、1.6 mm 厚
- XIAO 3 枚は端面のキャスタレーションで**平置きはんだ付け**します。

## 基板の発注手順（JLCPCB の例）

発注に使うファイルは **[`carrier/carrier-gerber.zip`](carrier/carrier-gerber.zip)** の 1 つだけです。
ガーバー（9 層）とドリルデータ（PTH / NPTH）が入っています。zip は解凍せず、そのままアップロードします。

### 1. ファイルをダウンロード

GitHub の [`hardware/carrier/carrier-gerber.zip`](carrier/carrier-gerber.zip) を開き、「Download raw file」で保存します。

### 2. アップロード

1. [JLCPCB](https://jlcpcb.com/) を開き、トップページの **「Add gerber file」** を押します。
2. `carrier-gerber.zip` を選びます。
3. 読み込みが終わると基板のプレビューが表示されます。外形とサイズ（約 63.4 × 41.9 mm）を確認してください。

### 3. 設定

下の表のとおりに設定します。表にない項目はデフォルトのままで構いません。

| 項目 | 設定 |
|---|---|
| Base Material | FR-4 |
| Layers | 2 |
| Dimensions | 63.4 × 41.9 mm（自動で入ります） |
| PCB Qty | 5（最小枚数） |
| Product Type | Industrial/Consumer electronics |
| Different Design | 1 |
| Delivery Format | Single PCB |
| PCB Thickness | **1.6 mm**（ケースはこの厚さに合わせてあります） |
| PCB Color | 自由（緑が一番早く安い） |
| Surface Finish | HASL with lead、または LeadFree HASL |
| Outer Copper Weight | 1 oz |
| Via Covering | Tented |
| Remove Order Number | **Specify a location**（裏面の `JLCJLCJLCJLC` の位置に注文番号が入ります） |
| PCB Assembly | オフ（部品は自分ではんだ付けします） |

### 4. 注文

1. **「SAVE TO CART」** でカートに入れます。
2. カートで配送方法を選びます。安い便は日数がかかり、OCS / DHL などは速い代わりに高くなります。
3. 支払いを済ませると、JLCPCB 側でデータのチェック（Review）が行われます。
   問題があるとメールで連絡が来ます。
4. 製造と発送が終わると、追跡番号がメールで届きます。

### 5. 部品の購入

部品表は [`carrier/bom.csv`](carrier/bom.csv) です。主な部品は次のとおりです。

| 部品 | 数 | メモ |
|---|---|---|
| Seeed XIAO ESP32C5 | 1 | U1 |
| Seeed XIAO ESP32S3 Sense | 1 | U2（microSD・カメラ付き） |
| Seeed XIAO ESP32C3 | 1 | U3 |
| 5V アクティブブザー φ12 × 9.5 mm、ピン間 7.6 mm | 1 | BZ1（例：TMB12A05） |
| C&K PCM12SMTR スライドスイッチ | 1 | SW1（モード切替） |
| 3 mm LED | 1 | LED1 |
| SS14 ショットキーダイオード（SMA） | 2 | D1, D2 |
| AO3400A N-MOSFET（SOT-23） | 1 | Q1 |
| 100 µF 10V 以上 電解コンデンサ（6.3 × 5.4） | 2 | C1, C2 |
| 10 µF 10V 以上 セラミック（0805） | 1 | C4 |
| 0.1 µF セラミック（0603） | 1 | C3 |
| 抵抗 0603：330 Ω / 1k / 100k × 2 | 4 | R1, R2, R4, R5 |
| 抵抗 0603：電池のセル数で選ぶ | 1 | R3（1S 68k / 2S 240k / 3S 430k / 4S 680k） |
| SMA 中継ケーブル（U.FL → SMA メス、パネル取り付け） | 1 | C5 用 |
| FPC アンテナ 40 × 20 mm（U.FL、ケーブル 80 mm） | 2 | S3・C3 用（扉に貼る） |

電池電圧を測らない場合、R3 / R4 / C3 / J2 は省略できます。

## ケースの印刷

STL は [`case/`](case/) にあります。

| ファイル | 内容 | 印刷の向き |
|---|---|---|
| `base.stl` | 本体（底なし） | 下の縁を下 |
| `floor.stl` | 底板 | 平らな面を下 |
| `door_l.stl` | 左扉（S3 アンテナ） | 外側の面を下（出力済みの向きのまま） |
| `door_r.stl` | 右扉（C3 アンテナ） | 同上 |

- 目安：PLA / PETG、積層 0.2 mm、壁 3 周、サポートなし
- ほかに必要なもの：ネオジム磁石 φ3 × 1.5 mm × 8 個、M2 × 6 mm 皿タッピングネジ × 2 本、薄手の両面テープ

**印刷の前に**：S3 Sense の microSD の穴の高さは推定値です。
手持ちの S3 Sense で、キャリア基板の上面からカード中心までの高さを測ってください。
違っていたら `case/case.scad` の `SD_DZ` を変えて STL を作り直します。
USB-C のはみ出し量（`USB_OH`、標準 0.6 mm）も同じように確認してください。

```
openscad -D 'part="base"' -o base.stl case.scad
```

## 組み立ての流れ

1. 基板に部品をはんだ付けします。小さい部品と裏面から付け、XIAO 3 枚は最後に付けます。
2. C5 の SMA ケーブルを、ケース前面の丸穴にナットで固定します。
3. ケース本体を逆さまにし、基板を下から差し込みます。差し込んだら後ろへ 0.7 mm スライドさせ、USB-C を背面の穴に通します。
4. 底板の後ろの爪を背面の溝に入れ、前の 2 隅を M2 ネジで留めます。
5. 磁石を、極性をそろえて本体と扉に接着します。
6. 扉の内側にアンテナを貼り、左扉を S3、右扉を C3 の U.FL につなぎます。
7. 扉の軸を本体の受け穴に、上から押し込んで取り付けます。

詳しい手順は [case/README.md](case/README.md) と [carrier/README.md](carrier/README.md) を見てください。
