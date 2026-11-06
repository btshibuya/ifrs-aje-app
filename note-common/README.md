# note-common（notekit）：ビジネストラストの注記アプリの共通部品

連結税効果注記ツール（`tax-effect/`）から、注記アプリに共通する部品を切り出したものです。
金融商品・有価証券・退職給付などの注記アプリは、この部品を使って同じ品質（検証性・画面・配布）で作ります。

**デザイン仕様**：[`DESIGN.md`](DESIGN.md)（見本：`notekit/static/design-sample.html`）。他のアプリに反映するときは [`他のアプリにデザインを反映する指示文.md`](他のアプリにデザインを反映する指示文.md)。
**引き継ぎ書**：[`../docs/引き継ぎ書_注記アプリ.md`](../docs/引き継ぎ書_注記アプリ.md)

## 中身
| 部品 | 役割 |
|---|---|
| `notekit/trace.py` | 計算過程の記録。すべての数値を「ノード（値・式・参照・出典）」にする。率の行の計算過程（meta）も |
| `notekit/store.py` | 保存（SQLite）：会社・会社×年度・原資料（SHA-256 の名前で保存）・変更履歴 |
| `notekit/pdfkit.py` | PDFの読み取り：行にまとめる・丸数字の見出しで列を決める・値と座標・和暦・様式の判定・提出先（○○県知事／○○市長） |
| `notekit/webkit.py` | Web API の共通部分（原資料の表示・ページ画像・文字と座標・ハッシュ値の確認・変更履歴）と画面の共通部品の配信（`/kit/`） |
| `notekit/testing.py` | 検証の試験：式の再計算（式に参照先の値を入れて値と一致するか）、参照先の存在 |
| `notekit/excelcheck.py` | Excel出力を LibreOffice で再計算する（画面との照合用） |
| `notekit/launcher.py` | 起動ファイル（Windows の .bat は Shift_JIS＋CRLF、危ない文字の検査つき／Mac の .command） |
| `notekit/static/util.js` | 画面の部品（要素の組立て・API・金額と率の表示・出典のバッジ・押せる数値） |
| `notekit/static/panel.js` | 右の「計算の確認」欄（式・値を入れた式・会社別の内訳・率の計算・ドリルダウン表・PDFのハイライト・原本の確認） |
| `notekit/static/sidebar.js` | 左のツリーメニュー（単体／連結など、モードごとに別のツリー。中身はアプリが `configureNav` で渡す） |
| `notekit/static/style.css`・`bt-logo.png` | ビジネストラストの配色（ロゴの青・水色・赤・緑、ボタンは濃い紺）と書体 |
| `new_app.py`・`template/` | 新しい注記アプリを作る（ひな形：有利子負債の返済予定額） |

## 新しい注記アプリを作る
```bash
# リポジトリのいちばん上のフォルダで
python note-common/new_app.py financial-instruments finnote "金融商品注記ツール" FinNoteTool
cd financial-instruments
python -m pytest -q
```
作ったフォルダは、`note-common` と同じリポジトリの中に置いてください（アプリが自動で `note-common` を見つけます）。
別のリポジトリに分けるときは、`pip install git+https://github.com/<組織>/<note-common のリポジトリ>` で入れれば、そのまま動きます（`pyproject.toml` あり）。

## アプリからの使い方
- Python：`from notekit.trace import Trace`、`from notekit.store import Store`（グループ設定の既定値を渡す）、
  `from notekit.webkit import register_common`（`register_common(app, store)`）、`from notekit.pdfkit import ...`
- 画面：`index.html` で `/kit/style.css` を読み、JavaScript は `import { ... } from '/kit/util.js'`、`'/kit/panel.js'`、`'/kit/sidebar.js'`
- 試験：`from notekit.testing import check_formulas, check_refs`

## 共通部品を直すとき
共通部品は、すべての注記アプリに効きます。直したら、使っているアプリ（`tax-effect/` など）の試験をすべて通してください。
