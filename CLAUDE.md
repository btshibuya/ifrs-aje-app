# このリポジトリで作業する Claude Code へ

このリポジトリには2種類のアプリがあります。作業の前に、対応する引き継ぎ書を読んでください。

| アプリ | 場所 | 引き継ぎ書 |
|---|---|---|
| 注記アプリ（連結税効果注記ツール・共通部品 notekit・新しい注記アプリ） | `tax-effect/`・`note-common/`・`skills/` | **`docs/引き継ぎ書_注記アプリ.md`** |
| IFRS 調整仕訳アプリ（React＋Supabase） | `src/`・`supabase/` など | `docs/HANDOVER.md` |

## 共通の決まり
- 依頼者は会計の専門家（プログラミングには詳しくない）。**回答は日本語**で、専門用語は使わないか一言で説明する
- **検証性が最優先**：計算した数値は、計算式・参照元・原資料までたどれるようにする
- 画面のデザインはビジネストラストの仕様に合わせる：**`note-common/DESIGN.md`**（見本 `note-common/notekit/static/design-sample.html`）
- 注記アプリを作る・直すときはスキル「注記アプリ開発（disclosure-note-app）」の決まりに従う（`skills/disclosure-note-app/SKILL.md`）
- 試験：`cd tax-effect && python -m pytest -q`（React 側は `npm test`）。共通部品を直したら注記アプリの試験を全部通す
- コミットの文は日本語。プルリクエストは頼まれたときだけ
