# {{TITLE}}

ビジネストラストの注記アプリの共通部品（`note-common/notekit`）を使って作ったアプリです（`note-common/new_app.py` で作成）。

- 起動：Windows は「起動する（Windows）.bat」、Mac は「起動する（Mac）.command」をダブルクリック。VS Code は「実行とデバッグ」から
- 試験：`python -m pytest -q`（式の再計算・参照の存在・注記の合計と試算表の一致）
- ひな形の中身：有利子負債の返済予定額（会社 → 契約 → 返済予定の各回までドリルダウン、試算表の残高との照合）

## 注記を足すとき
1. `{{PKG}}/models.py` に入力の形、`{{PKG}}/calc.py` に計算（入力は `tr.input`、計算は `tr.add`／`tr.sum`。式は値を再現できる形で）
2. 連結のセルは会社別のノードを参照する合計にする（右の欄で会社別の内訳が自動で出る）
3. `{{PKG}}/static/app.js` の左のツリー（configureNav）と画面に追加
4. `tests/` に、合計・照合・式の再計算のテストを追加
5. 詳しい決まりはスキル「注記アプリ開発（disclosure-note-app）」と、手本の `tax-effect/`
