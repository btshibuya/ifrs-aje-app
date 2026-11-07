# 連結金融商品注記ツール

連結財務諸表の「金融商品関係」注記を作るWebアプリです（日本基準の典型的な様式）。
手本は同じリポジトリの連結税効果注記ツール（`tax-effect/`）で、**利用者が計算結果を自分で確かめられること**を最優先にしています。

- **Web版（確認用・PC／iPhone のブラウザで開くだけ）**：https://claude.ai/artifact/WkALfE4xitpFnQpHwbQVVz
  - 共有されたアカウントで claude.ai にログインしていると開けます（共有は claude.ai のページの「共有」から）
  - 入力したデータはその端末のブラウザにだけ保存されます。Excel出力・収集パッケージの出力などのダウンロードは PC版で
- 起動のしかた（PC版）：[はじめての方へ（起動のしかた）.md](はじめての方へ（起動のしかた）.md)
- VS Code で開く・直す：[VSコードでの開き方.md](VSコードでの開き方.md)
- 暫定の扱いとご判断いただきたいこと：[docs/未決定事項.md](docs/未決定事項.md)
- 確認したこと・直したこと：[docs/改善記録.md](docs/改善記録.md)

## できること

| | 内容 |
|---|---|
| 収集 | 子会社ごとの**収集パッケージ（Excel）を出力**（一括ZIPも）→ 記入済みを**取込み**（反映前にエラー・増減を確認）。**アプリに直接入力**も可 |
| 在外子会社 | 現地通貨で収集し、**期末レート**で円に換算（レートも出典つきの入力値。換算の式を画面で確認できる） |
| 割引計算 | 返済予定表、または返済条件（元金均等・満期一括、契約利率、間隔、最終期日）から各回の元利金を作り、`元利金 × 1 ÷（1＋割引率）^年数` の合計で時価を求める |
| 期日区分 | 各回の元本を期末日からの期間で振り分け（償還予定額：1年以内〜10年超、返済予定額：1年以内〜5年超） |
| レベル | 相場価格・観察できないインプットの有無から自動判定（判定の記録つき）。上書きは理由が必要 |
| 連結 | グループ内の貸付金・借入金などを消去（注記のセルは「消去前 − 消去」の式）、貸し手と借り手の一致を照合 |
| 注記 | 時価等に関する事項／市場価格のない株式等／レベル別内訳（時価で計上・時価を注記）／償還予定額／返済予定額／その他有価証券／評価技法とインプットの説明（文例）／金融商品の状況（文章） |
| 検証 | 数値を押すと式・値を入れた式・会社別の内訳・ドリルダウン、最後は**収集パッケージの原本の行**（SHA-256 で書換えを確認）。Excel 出力は SUMIFS と割引係数の数式つき |
| 確認事項 | 試算表との差、予定額の合計と計上額の差、割引計算の前提の不足、期末レートなし、レベルの理由なし、グループ内取引の不一致など |

## 構成

```
financial-instruments/
  finnote/
    app.py           FastAPI（/api/calc で全ノードを返す）
    calc.py          計算（会社別 → 連結・注記の表の定義）
    package.py       収集パッケージの出力・取込み
    excel_export.py  数式つきExcel
    masters.py       科目・区分・期日区分・文例
    models.py store.py trace.py rollover.py demo.py
    static/          画面（HTML＋素のJavaScript、ビルド不要）
  tests/             pytest
  scripts/check_excel.py   Excel を LibreOffice で再計算して照合
  samples/           デモの記入済み収集パッケージ
```

### Web版の作り
- 画面のコード（`finnote/static/*.js`）は PC版と共通。サーバーの代わりに `finnote/static/engine/webapi.js` がブラウザの中で同じ API に答える
- 計算は `finnote/static/engine/calc.js`（`calc.py` を JavaScript に移したもの）。**`tests/test_web_parity.py` で Python 版と全ノード（値・式・参照先・出典）・注記の表・確認事項を照合**しているので、計算を直すときは両方を直してテストを通す
- 収集パッケージ（Excel）の読み取りは `engine/xlsx.js`（外部の部品を使わない）。PC版（openpyxl）と同じ結果になることも同じテストで照合
- マスタは `scripts/gen_masters_js.py` で Python から `engine/masters.js` を作る
- 組み立て：`python scripts/build_web.py`（`web/index.html` ができる）→ claude.ai のページとして公開

開発者向け：`pip install -r requirements.txt` → `./run.sh`（http://127.0.0.1:8001）→ `python -m pytest -q` → `python scripts/check_excel.py`。
データの保存先は環境変数 `FINNOTE_DATA`（起動ファイルでは `%LOCALAPPDATA%\FinNoteTool\data`）。

## 計算ノードの名前
- 会社：`<会社>:<年度>:it:<明細ID>:book|fv|cost|book_j|fv_j|cf:<回>:p|i|amt|days|t|df|pv|bk:<区分>`、`<会社>:<年度>:fx`、`acct:<科目>:book`、`tb:<科目>`
- 連結：`C:<年度>:<表>:<行>:<列>`（グループ内取引があれば `:gross`・`:elim` も）
