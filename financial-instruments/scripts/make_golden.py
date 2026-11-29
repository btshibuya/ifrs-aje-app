"""引き継ぎ用の「正解データ」を作る（デモデータの入力と、その計算結果のすべて）

別のセッション・別の言語・単一HTMLで作り直したときに、計算・注記・確認事項が先祖返りしていないかを
機械的に確かめるための基準です。tests/test_golden.py がこのファイルと今の計算を照合します。

  python scripts/make_golden.py          # 作り直す（計算を意図して変えたときだけ。理由を docs/改善記録.md に書く）

出力（docs/引き継ぎ/）
  デモの入力.json            計算に渡す入力（グループ設定・会社・会社×年度の明細・出典）
  正解_注記と確認事項.json   連結注記の表（表示額・円の値）、評価技法の文例、レベル3、省略した科目、
                             確認事項（連結・会社別）、グループ内取引の照合
  正解_計算ノード.json       全ノード：ID → [名前, 値, 式, 参照先, 単位, 種類]
"""
from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from finnote import demo  # noqa: E402
from finnote.calc import compute_all  # noqa: E402
from finnote.store import Store  # noqa: E402

OUT = ROOT / "docs" / "引き継ぎ"


def r6(v):
    return round(v, 6) if isinstance(v, float) else v


def summarize(res: dict) -> dict:
    """計算結果のうち、注記・確認事項・照合の部分（画面・Excel に出る値）"""
    notes = {}
    for y, n in res["notes"].items():
        tables = []
        for t in n["tables"]:
            rows = []
            for r in t["rows"]:
                rows.append({"type": r["type"], "label": r["label"], "indent": r["indent"],
                             "cells": {k: {"id": c["id"], "value": r6(c["value"]), "shown": c["shown"]} for k, c in r["cells"].items()}})
            tables.append({"key": t["key"], "title": t["title"], "cols": t["cols"], "empty": t.get("empty"), "rows": rows, "notes": t.get("notes", [])})
        ic = []
        for p in n["ic_pairs"]:
            ic.append({"creditor": p["creditor"], "debtor": p["debtor"],
                       "rows": {k: {x: r6(res["trace"][row[x]]["value"]) for x in ("a", "l", "diff")} | {"label": row["label"]} for k, row in p["rows"].items()}})
        notes[y] = {"tables": tables, "techniques": n["techniques"], "level3": n["level3"], "omitted": n["omitted"],
                    "warnings": n["warnings"], "ic_pairs": ic}
    companies = {}
    for code, ys in res["results"].items():
        for y, rr in ys.items():
            companies[f"{code}:{y}"] = {
                "warnings": rr["warnings"],
                "items": {iid: {k: v for k, v in it.items() if isinstance(v, (str, int, float, bool)) or v is None} for iid, it in rr["items"].items()},
            }
    return {"notes": notes, "companies": companies}


def nodes(res: dict) -> dict:
    return {nid: [n["label"], r6(n["value"]), n.get("formula"), n.get("refs") or [], n.get("unit"), n.get("kind")] for nid, n in res["trace"].items()}


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        s = Store(Path(tmp) / "d")
        demo.load(s)
        state = s.state()
    res = compute_all(state)
    OUT.mkdir(parents=True, exist_ok=True)
    dump = lambda name, obj, indent=1: (OUT / name).write_text(json.dumps(obj, ensure_ascii=False, indent=indent, sort_keys=True) + "\n", encoding="utf-8")  # noqa: E731
    dump("デモの入力.json", state)
    dump("正解_注記と確認事項.json", summarize(res))
    dump("正解_計算ノード.json", nodes(res), None)
    print(f"作成しました：{OUT}（ノード {len(res['trace'])}件）")


if __name__ == "__main__":
    main()
