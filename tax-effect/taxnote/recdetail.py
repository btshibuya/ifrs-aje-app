"""税率差異の各行の計算過程（基礎となる金額 × 税率 ＝ 税金、税金 ÷ 税引前利益 ＝ 率）"""
from __future__ import annotations

from .trace import Trace

KIND_LABELS = {"income": "課税所得差異", "tax": "税額差異", "rate": "税率差異", "other": "その他"}


def detail_rows(tr: Trace, node_ids: list[tuple[str, int]], pbt: float) -> list[dict]:
    rows = []
    for nid, sign in node_ids:
        for cid, s in tr.components(nid, sign):
            n = tr.nodes[cid]
            m = n.get("meta")
            tax = s * n["value"]
            if m:
                rows.append({"node": cid, "label": m["base_label"], "company": m.get("company"), "kind": m["kind"],
                             "base": s * m["base"], "base_id": m["base_id"], "rate": m["rate"], "rate_text": m["rate_text"],
                             "rate_ids": m["rate_ids"], "tax": tax, "pct": tax / pbt * 100 if pbt else None})
            else:
                rows.append({"node": cid, "label": n["label"], "company": None, "kind": "other", "base": None, "base_id": None,
                             "rate": None, "rate_text": "", "rate_ids": [], "tax": tax, "pct": tax / pbt * 100 if pbt else None})
    return rows


def line_kind(rows: list[dict]) -> str:
    kinds = {r["kind"] for r in rows}
    return kinds.pop() if len(kinds) == 1 else "other"
