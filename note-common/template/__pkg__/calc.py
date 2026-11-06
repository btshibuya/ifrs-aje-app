"""計算：有利子負債の連結決算日後の返済予定額（ひな形）

すべての数値を notekit の計算ノードにして、注記のセル → 会社 → 契約 → 返済予定の各回 → 原資料 までたどれるようにする。
新しい注記を足すときも、同じ形（入力ノード → 計算ノード → 会社別の合計 → 連結のセル）で書く。
"""
from __future__ import annotations

from datetime import date

from notekit.trace import Trace

from .models import BUCKETS, YEARS

ACCOUNTS = ["短期借入金", "長期借入金", "社債", "リース債務"]


def _d(s: str) -> date:
    y, m, d = (int(x) for x in s[:10].split("-"))
    return date(y, m, d)


def bucket_of(fy_end: str, due: str) -> int:
    """期末日から返済日までの年数で区分（1年以内 … 5年超）"""
    e, d = _d(fy_end), _d(due)
    months = (d.year - e.year) * 12 + (d.month - e.month) + (1 if d.day > e.day else 0)
    for k in range(5):
        if months <= 12 * (k + 1):
            return k
    return 5


def _src(cy: dict, path: str) -> dict:
    return (cy.get("src") or {}).get(path) or {"type": "manual", "path": path}


def compute_company(code: str, year: str, cy: dict, tr: Trace) -> dict:
    p = f"{code}:{year}"
    warnings = []
    cells: dict[tuple[str, int], list[str]] = {}
    for ln in cy.get("loans") or []:
        lid = ln["id"]
        for k, pay in enumerate(ln.get("schedule") or []):
            nid = f"{p}:loan:{lid}:pay:{k}"
            tr.input(nid, f"{ln['lender']}（{ln['account']}）{pay['date']} 返済", float(pay["amount"]), _src(cy, f"loans.{lid}.schedule.{k}"))
            b = bucket_of(cy["fy_end"], pay["date"])
            cells.setdefault((ln["account"], b), []).append(nid)
        tr.sum(f"{p}:loan:{lid}:total", f"{ln['lender']}（{ln['account']}）の残高（返済予定の合計）",
               [f"{p}:loan:{lid}:pay:{k}" for k in range(len(ln.get("schedule") or []))])
    out = {}
    for acc in accounts_of(cy):
        for b in range(len(BUCKETS)):
            ids = cells.get((acc, b), [])
            if ids:
                tr.sum(f"{p}:cell:{acc}:{b}", f"{acc}　{BUCKETS[b]}", ids)
                out[(acc, b)] = f"{p}:cell:{acc}:{b}"
        loan_ids = [f"{p}:loan:{ln['id']}:total" for ln in cy.get("loans") or [] if ln["account"] == acc]
        if loan_ids or acc in (cy.get("bs") or {}):
            tot = tr.sum(f"{p}:acc:{acc}", f"{acc}（明細の合計）", loan_ids)
            bs = float((cy.get("bs") or {}).get(acc) or 0)
            tr.input(f"{p}:bs:{acc}", f"{acc}（試算表の残高）", bs, _src(cy, f"bs.{acc}"))
            diff = tr.add(f"{p}:diff:{acc}", f"{acc}（明細 − 試算表）", tot - bs, "{0} − {1}", [f"{p}:acc:{acc}", f"{p}:bs:{acc}"])
            if abs(diff) >= 1:
                warnings.append(f"{acc}：明細の合計 {tot:,.0f}円 と試算表の残高 {bs:,.0f}円 が {diff:,.0f}円 違います")
    return {"p": p, "cells": {f"{a}|{b}": v for (a, b), v in out.items()}, "warnings": warnings}


def accounts_of(cy: dict) -> list[str]:
    """注記に出す科目：決まった並び（ACCOUNTS）＋明細・試算表にあるそれ以外の科目（落とさない）"""
    out = list(ACCOUNTS)
    for a in [ln["account"] for ln in cy.get("loans") or []] + list((cy.get("bs") or {}).keys()):
        if a not in out:
            out.append(a)
    return out


def compute_all(state: dict) -> dict:
    tr = Trace()
    companies = sorted(state["companies"], key=lambda c: (not c.get("is_parent"), c.get("order", 0), c["code"]))
    results = {c["code"]: {} for c in companies}
    for c in companies:
        for y in YEARS:
            cy = state["cy"].get(c["code"], {}).get(y)
            if cy:
                results[c["code"]][y] = compute_company(c["code"], y, cy, tr)
    notes = {}
    for y in YEARS:
        rows = []
        accs = list(ACCOUNTS)
        for c in companies:
            for a in accounts_of(state["cy"].get(c["code"], {}).get(y) or {}):
                if a not in accs:
                    accs.append(a)
        for acc in accs:
            row = {"label": acc, "cells": []}
            for b in range(len(BUCKETS)):
                refs = [f"{c['code']}:{y}:cell:{acc}:{b}" for c in companies if f"{c['code']}:{y}:cell:{acc}:{b}" in tr.nodes]
                nid = f"C:{y}:cell:{acc}:{b}"
                tr.sum(nid, f"{acc}　{BUCKETS[b]}（連結）", refs)
                row["cells"].append(nid)
            tr.sum(f"C:{y}:row:{acc}", f"{acc}　合計（連結）", row["cells"])
            row["total"] = f"C:{y}:row:{acc}"
            if any(tr.get(x) for x in row["cells"]):
                rows.append(row)
        warnings = [{"company": c["code"], "text": w} for c in companies for w in (results[c["code"]].get(y) or {}).get("warnings", [])]
        extra = [a for a in accs if a not in ACCOUNTS]
        if extra:
            warnings.append({"company": "連結", "text": "注記の決まった科目にない科目があります（行を追加して表示しています）：" + "、".join(extra)})
        notes[y] = {"rows": rows, "buckets": BUCKETS, "warnings": warnings}
    return {"trace": tr.nodes, "results": results, "notes": notes,
            "companies": [{k: c.get(k) for k in ("code", "name", "is_parent")} for c in companies]}
