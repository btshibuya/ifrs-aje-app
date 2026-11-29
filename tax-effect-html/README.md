# 連結税効果注記ツール（単一HTML版）— 作り方・確かめ方

利用者向けの説明は **`はじめての方へ（使い方）.md`**。ここは作る人・直す人向けです。

- 完成品：`連結税効果注記ツール.html`（約5MB。ダブルクリックで Edge・Chrome で動く。サーバー・インストール・インターネット不要）
- Python 版（`../tax-effect/`）と**同じ機能・同じ計算**。仕様は `../docs/仕様書_連結税効果注記ツール.md`、デザインは `../note-common/DESIGN.md`
- Python 版は消さない・壊さない（このフォルダは独立している。正解の数値・見本PDF・デザインは Python 版のものを読む）

## 1. しくみ

| 層 | 単一HTML版 | Python 版で対応するもの |
|---|---|---|
| 計算 | `src/engine/*.js`（Python から1行ずつ移した。`py.js` で Python と同じ丸め・書式・合計） | `taxnote/*.py`・`notekit/trace.py` |
| PDFの読み取り | `src/pdf/`：pdf.js で文字と座標を取り、①デモ様式は Python と同じ読み方（`extract_demo.js`）、②実物の配置は行番号・1マス1桁の金額欄で読む（`extract_real.js`） | `pdf_extract.py`・`notekit/pdfkit.py` |
| 保存 | `src/app/store.js`：ブラウザの中（IndexedDB）。バックアップの書き出し・読み込み | SQLite（`notekit/store.py`） |
| API | `src/app/localapi.js`：Python 版の `/api/...` と同じ答えをブラウザの中で返す | `taxnote/app.py`・`notekit/webkit.py` |
| Excel | `src/app/excelio.js`（ExcelJS。数式つき7シート・連結仕訳の読込み） | `excel_export.py`・`journal.py` |
| 画面 | `src/ui/kit`（`note-common/notekit/static` の写し）・`src/ui/app`（`taxnote/static` の写し）。**サーバーへの問合せの部分だけ**書き換え | 同左 |
| 単一HTML版だけ | `src/app/boot.js`（起動の準備）・`src/app/uiextra.js`（バックアップ画面・閲覧用HTML・正解との照合・ファイルの操作） | － |

部品（版を固定して HTML に埋め込む）：pdf.js 3.11.174（Mozilla・Apache-2.0）、ExcelJS 4.4.0（MIT）、日本語の文字の対応表（pdf.js の CMap）。
作るときだけ使う：esbuild 0.24.0（MIT）。いずれも `package.json`・`package-lock.json` で版を固定。

## 2. 作り方

```bash
cd tax-effect-html
npm install        # 初回だけ（node_modules に部品を入れる）
npm run build      # → 連結税効果注記ツール.html
```

画面のファイル（`src/ui`）を直したときは、Python 版の元のファイルとの違いが「サーバーへの問合せの置き換え」と
「単一HTML版で足した表示」だけになっているかを `diff` で確かめる（先祖返りを防ぐため）。

## 3. 確かめ方（報告の前に必ず）

| 確認 | コマンド | 内容 |
|---|---|---|
| 試験 | `npm test` | 正解の数値（`../tax-effect/docs/golden`）との照合・全ノードの式の再計算・デモの取込みの流れ・見本PDF 6つが Python 版と同じ読み取り・実物の配置のデモデータ5つ（フォルダがあるパソコンだけ）・別表五（一）の行の自動判定・会社の期末日の変更 |
| Python 版との全ノード照合 | `node scripts/compare_python.mjs <python>` | デモと境界条件の約20通り＋年度の繰越で、全ノード（ID・名前・値・式・参照先・出典）・会社別の結果・注記が Python 版と一致（Python 版の部品が入った Python が必要） |
| Excel の照合 | `node scripts/check_excel.mjs` | Excel 出力をこのパソコンの **Microsoft Excel** で計算し直し、画面の値と一致（3つの設定）。Python 版の `check_excel.py`（LibreOffice）と同じ確認 |
| 画面 | `node scripts/screens.mjs <画像の置き場所> [edge\|chrome]` | Edge（または Chrome）を画面なしで動かし、HTML を **file://** で開いて全画面を PC と iPhone の大きさで撮影。エラーがないこと |
| 操作の流れ | `node scripts/flows.mjs <画像の置き場所>` | 正解との照合ボタン、バックアップの書き出し→全削除→読み込み、画面から出した Excel の再計算照合、閲覧用HTML、実物の配置のデモデータ4社の取込み |

照合用の Python の結果を作るスクリプト：`scripts/python_reference.py`（全ノード照合）、`scripts/python_extract_samples.py`（見本PDFの読み取り → `tests/fixtures/py_extract_samples.json`）。

## 4. 落とし穴（実際に起きたこと）

- Python の `round()` は「ちょうど半分は偶数へ」・2進数の正確な値で判定、`sum()` は誤差を補正して足す → `src/engine/py.js` で同じにした。`x or y` は空のリスト・辞書も偽
- 申告書PDFには、見た目は同じでも別の文字コードの字（⾦・⻑・⺠・⻘ など）が入っている。NFKC では ⻑・⺠・⻘ が直らない → `text.js` の変換表
- 実物の申告書では、数字のマスが右から左の順で書かれていることがある → 文字のかたまりを作るとき、左へ戻る文字はつなげない
- 丸数字（①…㊿）は NFKC で数字になる。列の見出しを探すときは変換前の文字で
- 画面のない Edge で別のタブを前に出すと、後ろのタブは描画（PDFのページ画像）が止まる → 確認の道具ではタブを前に戻す
- `file://` で開いたページの保存場所（IndexedDB）は、パソコンの中の HTML ファイルで共通。閲覧用HTMLは保存場所を使わない（メモリーだけ）
- PowerShell 5.1 は BOM のない UTF-8 のスクリプトを正しく読めない → `scripts/excel_values.ps1` は BOM つき
