"""Python のマスタ（finnote/masters.py・models.py の既定値）から、Web版の計算エンジンが使う masters.js を作る

使い方： python scripts/gen_masters_js.py   （マスタを変えたら実行。tests でずれがないか確かめる）
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from finnote import masters, models  # noqa: E402

OUT = ROOT / "finnote" / "static" / "engine" / "masters.js"


def build() -> str:
    data = {
        "ACCOUNTS": masters.ACCOUNTS, "TB_KEYS": masters.TB_KEYS, "GROUPS": masters.GROUPS, "HOLDINGS": masters.HOLDINGS,
        "SEC_TYPES": masters.SEC_TYPES, "FV_METHODS": masters.FV_METHODS, "MEASURES": masters.MEASURES, "BUCKETS": masters.BUCKETS,
        "ROW_LABELS": masters.ROW_LABELS, "TECHNIQUE_TEXT": masters.TECHNIQUE_TEXT, "QUAL_QUESTIONS": masters.QUAL_QUESTIONS,
        "YEAR_LABELS": models.YEAR_LABELS, "NEW_GROUP": models.new_group(),
    }
    body = "\n".join(f"export const {k} = {json.dumps(v, ensure_ascii=False)}" for k, v in data.items())
    return ("// 自動生成：scripts/gen_masters_js.py（finnote/masters.py・models.py から）。直接は編集しないでください\n" + body +
            "\nexport const ACC = Object.fromEntries(ACCOUNTS.map((a) => [a.key, a]))\n"
            "export function rowKey(account, holding) { return account === 'securities' ? `securities:${holding || 'afs'}` : account }\n")


if __name__ == "__main__":
    OUT.write_text(build(), encoding="utf-8")
    print("作成しました：", OUT)
