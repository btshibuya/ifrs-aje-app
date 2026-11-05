# アプリの構成（手本：btshibuya/ifrs-aje-app の tax-effect/）

## 共通部品（note-common/notekit）と、アプリが書くもの
| 共通部品（直すと全アプリに効く） | アプリが書くもの |
|---|---|
| `notekit.trace`（計算ノード・率の meta）、`notekit.store`（保存）、`notekit.pdfkit`（行と列・値と座標・和暦・様式の判定・提出先）、`notekit.webkit.register_common`（原資料・ページ画像・ハッシュ値・変更履歴・/kit 配信）、`notekit.testing`、`notekit.excelcheck`、`notekit.launcher` | 入力の形（models）、計算（会社別・連結）、様式ごとの読み取り（どの別表・明細のどの行と列か）、取込みの反映、Excel出力、各画面、左のツリーの中身（`configureNav`） |
| 画面：`/kit/util.js`・`/kit/panel.js`・`/kit/sidebar.js`・`/kit/style.css`・`/kit/bt-logo.png` | `static/app.js`（ルーター）・`static/nav.js`（ツリーの中身）・各画面 |

アプリの `__init__.py` は、notekit がインストールされていなければ、上のフォルダをさかのぼって `note-common` を読み込み先に加える（ひな形に入っている）。

## フォルダ
```
<ツール名>/
  <pkg>/                    Python パッケージ（例：taxnote、finnote）
    app.py                  FastAPI。/api/meta /api/state /api/cy/{会社}/{年度} /api/calc /api/export.xlsx /api/docs/... /api/demo /api/rollforward
    （trace・store は notekit を使う）
    models.py               データの形と既定値（会社・会社×年度・グループ設定）
    store.py                SQLite（kv・会社×年度・原資料・変更履歴）。原本は sha256 の名前で保存
    pdf_extract.py          PDFの読み取り（様式の判定 → 行と列 → 値と座標）
    ingest.py               読み取り結果を入力に反映（出典を src に保存、利用者の設定は残す、同名の行は別にする）
    company.py              会社別の計算
    consol.py               連結の集計と注記のセル（_cell：会社別の内訳 by を持つ）
    excel_export.py         数式つきExcel
    demo.py / sample_pdf.py デモデータと原資料PDFの生成（samples/ に同梱し、フォントのないPCでも動くように）
    rollover.py             年度の繰越
    static/                 index.html・app.js（ルーター）・sidebar.js（ツリー）・panel.js（計算の確認）・util.js・style.css・各画面
  tests/                    pytest（計算・取込み・連結・API）
  scripts/check_excel.py    Excelを LibreOffice で再計算して照合
  samples/                  デモの原資料
  docs/未決定事項.md  docs/改善記録.md
  起動する（Windows）.bat  起動する（Mac）.command  はじめての方へ（起動のしかた）.md  VSコードでの開き方.md
  .vscode/  requirements.txt  run.sh
```

## データの持ち方
- 会社 × 年度（`pp` 前々期／`prior` 前期／`cur` 当期、保管は `arch:<期末日>`）ごとに1つの JSON
- 入力値の出典は `cy["src"]["<パス>"]`（例：`temp.<行ID>.closing` → `{type: pdf, doc, page, bbox, row_bbox, text, form, row_label, column}`）
- 行には安定したID（uuid の先頭10文字）を付け、ノードID・出典・画面の `data-row` に使う

## 計算ノードの命名
- 会社：`<会社>:<年度>:<種類>:<行ID>:<項目>`（例 `S01:cur:item:ab12:gross`）
- 連結：`C:<年度>:...`、連結仕訳：`J:<年度>:<行>`、グループ単位：`G:<年度>:...`、画面で作る会社別小計：`X:<セルID>:<会社>`
- 画面は ID の先頭で会社コードを出す（`coOf`）

## 連結の注記セル
`_cell(tr, id, label, [(ノードID, 会社, 見出し, 符号), ...])` で合計ノードを作り、`by`（会社別の内訳）を返す。
表示額（単位・端数処理・端数調整）は計算側で一度だけ決め（`_display`）、画面とExcelで同じ値を使う。

## 計算の確認欄（panel.js）の部品
- 式の部品（chip）：参照先の名前と値。別の会社なら［S01］を付ける
- 値を入れた式：`12,000,000円 × 31.52% ＝ 3,782,400円`
- 会社別の内訳：足し算だけの式なら、参照先を会社ごとに合計（連結ノードは中までたどる）。率のノード（`pct`）は会社ごとの率も出す
- ドリルダウン表：▶で子を開く、名前を押すとその値へ移動、入力値には「PDF p.○」
- 出典：PDFのページ画像に行（薄い黄色）と数字（オレンジの枠）を重ね、2倍に拡大して該当箇所を中央に

## 率の行
税率差異のような「率」の行は、金額ノードとは別に率のノードを作る（`税金 ÷ 税引前利益`、税額差異は `× 100%` を明示）。
各行の内訳は `meta`（種類＝課税所得差異／税額差異／税率差異、基礎となる金額、税率、会社）を持たせ、
表で「基礎となる金額 × 税率 ＝ 税金、÷ 税引前利益 ＝ 率」を並べる。
