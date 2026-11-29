# 連結金融商品注記ツール（financial-instruments/）で作業する方へ

**作業の前に必ず `docs/引き継ぎ書.md` を全部読んでください。** 利用者の指示・強調事項・仕様・デザインが書いてあります。

守ること（詳細は引き継ぎ書）：
- 検証性が最優先：すべての数値を計算ノード（式に参照先の値を入れると値が再現できる）にし、計算の確認欄・ドリルダウン・出典を崩さない
- 計算を直すときは Python（`finnote/calc.py`）と JavaScript（`finnote/static/engine/calc.js`）の両方を直す（全ノード一致のテストあり）
- 正解データ（`docs/引き継ぎ/`）と食い違う変更は、利用者の指示がない限りしない。意図して変えたら `scripts/make_golden.py` で作り直し、理由を `docs/改善記録.md` に書く
- 単一HTMLは `scripts/build_web.py` で組み立てる（手で書き直さない・組み立てた HTML を直接編集しない）。Web版（確認用・claude.ai）と単一HTML版（配布用・`配布/連結金融商品注記ツール.html`）の2つができる。配布/ の HTML はコードを直したら必ず組み立て直してコミットする（`tests/test_web_export.py` が古いままを検出する）
- Excel出力・収集パッケージの出力を直すときは、Python（`excel_export.py`・`excel_loans.py`・`package.py`）と JavaScript（`engine/export.js`・`engine/package_out.js`）の両方を直す（セルごとの照合テストあり）
- 画面は左のツリー（単体と連結は別のツリー）、ビジネストラストの配色（`finnote/static/style.css` を丸ごと使う）、やさしい日本語、マイナスは「△」
- 作業の前後に `python -m pytest -q`・`python scripts/check_excel.py`・`python scripts/build_web.py` を通し、`python scripts/check_html.py`（単一HTML版をブラウザで確認）で PC・iPhone 幅を確認する
- 回答は日本語。作業の最後にブランチ `claude/financial-instruments-note` へコミットしてプッシュする（プルリクエストは頼まれたときだけ）
