"""取り込んだ申告書の値を、会社×年度のデータに反映する

- 値には出典（文書ID・ページ・座標・元の文字列）を付けて cy["src"] に保存する
- 一時差異は項目名で突き合わせ、利用者が設定した注記項目・解消区分・スケジュールは残す
- 手で追加した行（出典が手入力）は消さない
"""
from __future__ import annotations

import re

from .masters import classify_row, perm_category
from .models import new_id


def _norm(s: str) -> str:
    return re.sub(r"[\s　]", "", s or "")


def _src(v: dict, doc_id: int) -> dict:
    return {**v["src"], "doc": doc_id}


def apply_extraction(cy: dict, doc_id: int, ext: dict) -> list[str]:
    msgs: list[str] = []
    src = cy.setdefault("src", {})

    if ext.get("taxable_income"):
        cy["taxable_income"] = ext["taxable_income"]["value"]
        src["taxable_income"] = _src(ext["taxable_income"], doc_id)
        msgs.append(f"所得金額 {cy['taxable_income']:,.0f}円")
    if ext.get("nol_deduction"):
        cy["nol_deduction"] = ext["nol_deduction"]["value"]
        src["nol_deduction"] = _src(ext["nol_deduction"], doc_id)

    # 別表四の社外流出（永久差異）
    if ext.get("perm"):
        keep = [r for r in cy.get("perm") or [] if (src.get(f"perm.{r['id']}.amount") or {}).get("type") != "pdf"]
        rows = []
        for v in ext["perm"]:
            rid = new_id()
            rows.append({"id": rid, "label": v["label"], "amount": abs(v["value"]), "kind": v.get("kind", "add"),
                         "category": perm_category(v["label"])})
            src[f"perm.{rid}.amount"] = _src(v, doc_id)
        cy["perm"] = rows + keep
        msgs.append(f"社外流出項目 {len(rows)}件")

    # 別表五（一）・五（二）の一時差異
    temps = list(ext.get("temp") or [])
    if ext.get("enterprise_tax"):
        temps.append({"label": "未払事業税", "closing": ext["enterprise_tax"], "opening": ext.get("enterprise_tax_opening"),
                      "fixed_kind": "deductible"})
    if temps:
        old = {_norm(r["label"]): r for r in cy.get("temp") or []}
        manual = [r for r in cy.get("temp") or [] if (src.get(f"temp.{r['id']}.closing") or {}).get("type") != "pdf"]
        rows = []
        used_ids: set = set()
        for t in temps:
            close_v = t["closing"]["value"] if t.get("closing") else 0.0
            prev = old.get(_norm(t["label"]))
            if prev and prev["id"] in used_ids:   # 同じ項目名の行が複数あるとき、2行目以降は別の行にする
                prev = None
            if prev:
                used_ids.add(prev["id"])
            if prev and prev in manual:
                manual.remove(prev)
            g = classify_row(t["label"], close_v)
            row = {
                "id": prev["id"] if prev else new_id(), "label": t["label"],
                "opening": t["opening"]["value"] if t.get("opening") else None, "closing": close_v,
                "kind": (prev or {}).get("kind") or t.get("fixed_kind") or "auto",
                "note_item": (prev or {}).get("note_item") or "",
                "side": (prev or {}).get("side") or g["side"],
                "reversal": (prev or {}).get("reversal") or ("short" if t.get("fixed_kind") else g["reversal"]),
                "sched": (prev or {}).get("sched") or [0, 0, 0, 0, 0],
            }
            rows.append(row)
            if t.get("closing"):
                src[f"temp.{row['id']}.closing"] = _src(t["closing"], doc_id)
            if t.get("opening"):
                src[f"temp.{row['id']}.opening"] = _src(t["opening"], doc_id)
        cy["temp"] = rows + manual
        n_ex = sum(1 for r in rows if classify_row(r["label"], r["closing"])["kind"] == "exclude")
        msgs.append(f"別表五の行 {len(rows)}件（うち一時差異でない行 {n_ex}件）")

    # 別表七（一）の繰越欠損金
    if ext.get("nol"):
        # 申告書・前期からの繰越の行は、取り込んだ別表七（一）で置き換える（手で追加した行と地方税だけの行は残す）
        keep = [n for n in cy.get("nol") or [] if (src.get(f"nol.{n['id']}.amount") or {}).get("type") not in ("pdf", "carry")]
        old = {n.get("vintage_end"): n for n in cy.get("nol") or []}
        rows = []
        for v in ext["nol"]:
            prev = old.get(v["vintage_end"]) or {}
            rid = prev.get("id") or new_id()
            rows.append({"id": rid, "vintage_start": v["vintage_start"], "vintage_end": v["vintage_end"], "kind": v["kind"],
                         "amount": v["amount"]["value"], "amount_inh": prev.get("amount_inh"), "inh_basis": prev.get("inh_basis"),
                         "amount_ent": prev.get("amount_ent"), "specific": prev.get("specific", False)})
            src[f"nol.{rid}.amount"] = _src(v["amount"], doc_id)
        cy["nol"] = sorted(rows, key=lambda n: n["vintage_end"]) + [k for k in keep if k["vintage_end"] not in {r["vintage_end"] for r in rows}]
        msgs.append(f"繰越欠損金 {len(rows)}件")
    # 別表一の税額控除、地方税の申告書の均等割
    # 均等割は自治体ごと（第六号様式＝道府県民税、第二十号様式＝市町村民税）に持つ
    if ext.get("kintou"):
        items = []
        for v in ext["kintou"]:
            iid = new_id()
            items.append({"id": iid, "label": v["label"], "form": v.get("form"), "authority": v.get("authority"),
                          "tax": v.get("tax"), "amount": v["value"]})
            src[f"per_capita_items.{iid}.amount"] = _src(v, doc_id)
        cy["per_capita_items"] = items
    for key, path, label in (("tax_credits", "pl.tax_credits", "税額控除"), ("per_capita", "pl.per_capita", "住民税均等割")):
        if ext.get(key):
            cy.setdefault("pl", {})[key] = ext[key]["value"]
            src[path] = {**_src(ext[key], doc_id), "note": ext[key]["label"]} if key == "per_capita" else _src(ext[key], doc_id)
            msgs.append(f"{label} {ext[key]['value']:,.0f}円")

    # 地方税の欠損金（事業税：第六号様式別表九、住民税：控除対象額（法人税額基準））
    for key, field, label in (("nol_ent", "amount_ent", "事業税の欠損金"), ("nol_inh", "amount_inh", "住民税の控除対象額")):
        if not ext.get(key):
            continue
        rows = cy.setdefault("nol", [])
        by_end = {n.get("vintage_end"): n for n in rows}
        seen = set()
        for v in ext[key]:
            n = by_end.get(v["vintage_end"])
            if not n:   # 法人税の欠損金は使い切ったが、地方税の欠損金が残っている年度
                n = {"id": new_id(), "vintage_start": v["vintage_start"], "vintage_end": v["vintage_end"], "kind": v["kind"],
                     "amount": 0, "amount_inh": None, "amount_ent": None, "specific": False}
                rows.append(n)
                by_end[n["vintage_end"]] = n
            n[field] = v["amount"]["value"]
            if key == "nol_inh":
                n["inh_basis"] = "tax"
            src[f"nol.{n['id']}.{field}"] = _src(v["amount"], doc_id)
            seen.add(n["vintage_end"])
        # この申告書にない年度は0（取込み済みの年度だけ）
        for n in rows:
            if n["vintage_end"] not in seen and n.get(field) not in (None, "") and (src.get(f"nol.{n['id']}.{field}") or {}).get("type") in ("pdf", "carry"):
                n[field] = 0
        cy["nol"] = sorted(rows, key=lambda n: n.get("vintage_end") or "")
        msgs.append(f"{label} {len(ext[key])}件")
    cy.setdefault("status", {})["pdf"] = True
    return msgs
