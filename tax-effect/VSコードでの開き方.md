# VS Code（Visual Studio Code）で開いて動かす・直す

このツールは **Python（計算・Webサーバー）** と **HTML／JavaScript（画面）** で作っています。
VS Code で `tax-effect` フォルダを開けば、起動・テスト・デバッグ・修正ができるように設定してあります（`.vscode` フォルダ）。

## 準備（最初の1回）
1. Python を入れる（「はじめての方へ（起動のしかた）.md」の手順1）。
2. VS Code を入れる：https://code.visualstudio.com/ から「Download for Windows」。
3. VS Code を開き、「ファイル」→「フォルダーを開く」で **`tax-effect` フォルダ**を選ぶ。
   - 右下に「おすすめの拡張機能をインストールしますか？」と出たら「インストール」（Python・Pylance・Python Debugger）。
4. 画面右下の Python のバージョン表示（または Ctrl+Shift+P →「Python: インタープリターを選択」）で、
   「＋ 仮想環境の作成」→「Venv」→ 入れた Python → `requirements.txt` にチェック → OK。
   - 必要な部品が自動で入ります（数分）。

## 起動する
- **方法1（おすすめ）**：左の「実行とデバッグ」（虫と再生のマーク、Ctrl+Shift+D）→ 上の一覧で
  「**連結税効果注記ツールを起動**」→ ▶ を押す。ブラウザが開きます。
  - プログラムを直して保存すると、自動で再起動します（画面はブラウザの更新ボタンで反映）。
  - 止めるときは上の ■（停止）。
- **方法2**：Ctrl+Shift+B（既定のタスク「2. ツールを起動する」）。

## テストする
- 左の「テスト」（フラスコのマーク）→ ▶ で全部のテスト（計算・取込み・連結の集計など）を実行します。
- 「ターミナル」→「タスクの実行」→「3. テストを実行する」でも同じです。

## どこを直せばよいか
| 直したいこと | ファイル |
|---|---|
| 税率の計算・法令マスタ・地方税マスタの初期値 | `taxnote/taxlaw.py`、`taxnote/rates.py` |
| 会社区分の判定 | `taxnote/classify.py` |
| 回収可能性（スケジューリング） | `taxnote/recover.py` |
| 会社別の繰延税金資産・負債 | `taxnote/company.py` |
| 連結の集計・注記・税率差異 | `taxnote/consol.py`、`taxnote/recdetail.py` |
| 申告書PDFの読み取り | `taxnote/pdf_extract.py`、`taxnote/ingest.py` |
| 連結仕訳Excelの取込み（レイアウト） | `taxnote/journal.py` |
| Excel出力 | `taxnote/excel_export.py` |
| 画面（表・各画面） | `taxnote/static/`（`nav.js`＝左のツリーの中身・`company.js`・`notes.js`・`recview.js`） |
| 共通の画面部品（計算の確認欄・左のツリーの描画・配色） | `../note-common/notekit/static/`（すべての注記アプリに効く） |

計算を直したら、テストを実行して、注記の数値から計算過程・申告書までたどれることを確かめてください。
