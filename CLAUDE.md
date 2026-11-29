# このリポジトリで作業する Claude Code へ

このリポジトリには2種類のアプリがあります。作業の前に、対応する引き継ぎ書を読んでください。

| アプリ | 場所 | 引き継ぎ書 |
|---|---|---|
| 注記アプリ（連結税効果注記ツール・共通部品 notekit・新しい注記アプリ） | `tax-effect/`・`note-common/`・`skills/` | **`docs/引き継ぎ書_注記アプリ.md`** |
| 連結税効果注記ツールの単一HTML版（Python 版と同じ機能の1ファイル） | `tax-effect-html/` | `docs/引き継ぎ書_注記アプリ.md` の 6-2 と `tax-effect-html/README.md` |
| IFRS 調整仕訳アプリ（React＋Supabase） | `src/`・`supabase/` など | `docs/HANDOVER.md` |

## 注記アプリ：先祖返り（以前の仕様・デザインに戻ること）を防ぐための必須事項
依頼者は、別のセッションで仕様やデザインが崩れることを強く心配しています。**次を必ず守ってください。**
1. **最新の成果は作業ブランチ `claude/consolidated-tax-effect-tool-2h9ji8` にあり、main には入っていません。**
   指定されたブランチが別名でも、まずこのブランチの内容を取り込んでから作業する
2. 作業の前に読む（この順）：`docs/引き継ぎ書_注記アプリ.md` → `docs/指示と決定の記録_注記アプリ.md` →
   `docs/仕様書_連結税効果注記ツール.md` → `note-common/DESIGN.md` → `docs/先祖返り防止チェックリスト.md`
3. **機能を減らさない・依頼者の判断を確認なしに変えない・デザインを作り直さない**
   （単一HTMLや別のプログラミング言語で作り直すときも、仕様書の機能をすべて移し、`tax-effect/docs/golden/` の正解の数値と一致させる）
4. 作業の始めと終わりに試験を通す：`cd tax-effect && python -m pytest -q`（正解の数値との照合 `tests/test_golden.py` を含む）・`python scripts/check_excel.py`
5. 依頼者の新しい判断は `docs/指示と決定の記録_注記アプリ.md` に、仕様の変更は仕様書に、改善と見つかった問題は `tax-effect/docs/改善記録.md` に残す

## 共通の決まり
- 依頼者は会計の専門家（プログラミングには詳しくない）。**回答は日本語**で、専門用語は使わないか一言で説明する
- **検証性が最優先**：計算した数値は、計算式・会社別の内訳・参照元・原資料（PDFの該当箇所のハイライト）までたどれるようにする
- 画面のデザインはビジネストラストの仕様に合わせる：**`note-common/DESIGN.md`**（見本 `note-common/notekit/static/design-sample.html`）
- 注記アプリを作る・直すときはスキル「注記アプリ開発（disclosure-note-app）」の決まりに従う（`skills/disclosure-note-app/SKILL.md`）
- 試験：`cd tax-effect && python -m pytest -q`（React 側は `npm test`）。共通部品を直したら注記アプリの試験を全部通す
- 確認できていないことは正直に書く。未決定のことは暫定で進めて、あとでまとめて報告する
- コミットの文は日本語。プルリクエストは頼まれたときだけ
