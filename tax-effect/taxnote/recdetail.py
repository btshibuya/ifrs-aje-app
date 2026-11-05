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


PCT_FORMULA = {
    "tax": ("{0} × 100% ÷ {1}", "税額差異：均等割・税額控除などは税額そのものが差異になるため、税額 × 100% を税金等調整前当期純利益で割る"),
    "income": ("{0} ÷ {1}", "課税所得差異：{0} は「所得の差（別表で否認・認容された金額など）× 法定実効税率」の合計。それを税金等調整前当期純利益で割る"),
    "rate": ("{0} ÷ {1}", "税率差異：{0} は「各社の税引前利益 ×（子会社の税率 − 親会社の税率）」の合計。それを税金等調整前当期純利益で割る"),
    "other": ("{0} ÷ {1}", "注記の「その他」の率は、各行を四捨五入した率の合計が負担率に合うように調整して表示する"),
}


def _pct_node(tr: Trace, P: str, amount_id: str, label: str, kind: str, pbt_id: str) -> str:
    """税率差異の各行の率：税金 ÷ 税金等調整前当期純利益（計算過程を確認できるノード）"""
    nid = f"{P}:recpct:{label}"
    pbt = tr.get(pbt_id)
    f, note = PCT_FORMULA.get(kind, PCT_FORMULA["other"])
    tr.add(nid, f"{label}（率）", tr.get(amount_id) / pbt if pbt else 0.0, f if pbt else "税金等調整前当期純利益が0のため計算できません",
           [amount_id, pbt_id], unit="rate", note=note)
    tr.nodes[nid]["pct"] = [amount_id, pbt_id]
    return nid


