# VS Code（Visual Studio Code）で開いて動かす・直す

このツールは **Python（計算・Webサーバー）** と **HTML／JavaScript（画面）** で作っています。
VS Code で `financial-instruments` フォルダを開けば、起動・テスト・デバッグ・修正ができるように設定してあります（`.vscode` フォルダ）。

## 準備（最初の1回）
1. Python を入れる（「はじめての方へ（起動のしかた）.md」の手順1）。
2. VS Code を入れる：https://code.visualstudio.com/
3. VS Code の「ファイル」→「フォルダーを開く」で **`financial-instruments` フォルダ**を選ぶ。
   - 「おすすめの拡張機能をインストールしますか？」と出たら「インストール」（Python・Pylance・Python Debugger）。
4. Ctrl+Shift+P →「Python: インタープリターを選択」→「＋ 仮想環境の作成」→「Venv」→ `requirements.txt` にチェック → OK。
   （仮想環境＝このツール専用の部品置き場です）

## 起動する
- 左の「実行とデバッグ」（Ctrl+Shift+D）→「**連結金融商品注記ツールを起動**」→ ▶。ブラウザで http://127.0.0.1:8001 が開きます。
  - 起動ファイル（.bat）で一度起動したことがあれば、「…（Windows・起動ファイルで入れた部品を使う）」も使えます（データも同じ場所）。
- または Ctrl+Shift+B（タスク「2. ツールを起動する」）。

## テストする
- 左の「テスト」（フラスコのマーク）→ ▶。
- 「ターミナル」→「タスクの実行」→「4. Excel出力の数式を検証する」で、Excel の数式を LibreOffice で再計算して画面の値と照合します（LibreOffice が必要）。

## どこを直せばよいか
| 直したいこと | ファイル |
|---|---|
| 科目・保有区分・期日区分・文例のマスタ | `finnote/masters.py` |
| 会社別の計算（割引計算・換算・期日区分・レベル判定・試算表との照合） | `finnote/calc.py`（`Company` クラス） |
| 連結の注記の表の行・列・集計条件 | `finnote/calc.py`（`table_specs`）。Excel の SUMIFS も同じ定義から作ります |
| 収集パッケージの様式・取込み | `finnote/package.py` |
| Excel出力 | `finnote/excel_export.py` |
| 年度の繰越 | `finnote/rollover.py` |
| 画面 | `finnote/static/`（`sidebar.js`・`company.js`・`notes.js`・`panel.js`・`style.css`） |

計算を直したら、テストを実行して、注記の数値から計算過程・収集パッケージの行までたどれることを確かめてください。
