"""年度の繰越：当期 → 前期 → 前々期 → 保管（arch:<期末日>）に移し、新しい当期を作る

新しい当期は前期（＝繰越前の当期）から作る。引き継ぐもの・引き継がないものは次のとおり。
  引き継ぐ：一時差異の行（期首 ＝ 前期の期末。期末は空欄 → 申告書の取込みで入る）・注記項目・解消区分、
            繰越欠損金（前期末の翌期繰越額。申告書の取込みで置き換わる）、税率の前提（自動計算）、
            手入力の税率（当期 ← 翌期、翌期 ← 翌々期以降）、会社区分の判定の前提、課税所得の見積額（1年ずつ前へ）
  引き継がない：損益の金額、別表四の金額、会社区分の上書き、確認済みの印
"""
from __future__ import annotations

import copy

from .models import new_id
from .taxlaw import shift_year


def next_cy(prev: dict) -> dict:
    cy = copy.deepcopy(prev)
    cy["fy_start"] = shift_year(prev["fy_start"], 1)
    cy["fy_end"] = shift_year(prev["fy_end"], 1)
    r = cy.get("rates") or {}
    cy["rates"] = {"current": copy.deepcopy(r.get("near") or {}), "near": copy.deepcopy(r.get("far") or {}),
                   "far": copy.deepcopy(r.get("far") or {}), "old": {}}
    cy["rates_old_auto"] = True
    src_old = prev.get("src") or {}
    src: dict = {}
    rows = []
    for row in prev.get("temp") or []:
        nr = {**copy.deepcopy(row), "id": new_id(), "opening": row.get("closing"), "closing": None,
              "sched": (list(row.get("sched") or [0] * 5)[1:] + [0])}
        src[f"temp.{nr['id']}.opening"] = {"type": "carry", "note": f"{prev['fy_end']} の期末④を繰越",
                                           "from": src_old.get(f"temp.{row['id']}.closing")}
        rows.append(nr)
    cy["temp"] = rows
    nols = []
    for n in prev.get("nol") or []:
        nn = {**copy.deepcopy(n), "id": new_id()}
        src[f"nol.{nn['id']}.amount"] = {"type": "carry", "note": f"{prev['fy_end']} 末の翌期繰越額を繰越（当期の申告書の取込みで置き換わる）"}
        for f in ("amount_inh", "amount_ent"):
            if n.get(f) not in (None, ""):
                src[f"nol.{nn['id']}.{f}"] = {"type": "carry", "note": f"{prev['fy_end']} 末の繰越額を繰越（当期の地方税の申告書の取込みで置き換わる）"}
        nols.append(nn)
    cy["nol"] = nols
    cy["perm"] = []
    cy["pl"] = {"pbt": 0, "current_tax": 0, "booked_deferred": None, "per_capita": 0, "tax_credits": 0}
    cy["taxable_income"] = 0
    cy["nol_deduction"] = 0
    c = cy.get("classification") or {}
    h = (c.get("history") or [{}, {}, {}, {}]) + [{}] * 4
    cur_income = float(prev.get("taxable_income") or 0) + float(prev.get("nol_deduction") or 0)
    c["history"] = [h[1], h[2], {**h[3], "income": cur_income}, {"income": 0, "temporary": 0}]
    c["override"] = None
    c["override_reason"] = ""
    cy["classification"] = c
    rec = cy.get("recover") or {}
    for k in ("income", "income_nat"):
        if rec.get(k):
            rec[k] = list(rec[k])[1:] + [list(rec[k])[-1]]
    cy["opening"] = {"net_dta_pl": None, "va": None}
    cy["src"] = src
    cy["status"] = {"pdf": False, "reviewed": False, "carried_from": prev["fy_end"]}
    return cy


def roll_forward(store, who: str = "") -> list[str]:
    msgs = []
    g = store.group()
    arch_keys = {}
    for co in store.companies():
        code = co["code"]
        cur, prior, pp = (store.get_cy(code, y) for y in ("cur", "prior", "pp"))
        if not cur:
            continue
        if pp:
            arch_keys[code] = f"arch:{pp['fy_end']}"
            store.set_cy(code, arch_keys[code], pp, who, "archive")
        if prior:
            store.set_cy(code, "pp", prior, who, "roll")
        store.set_cy(code, "prior", cur, who, "roll")
        store.set_cy(code, "cur", next_cy(cur), who, "roll_new")
        msgs.append(f"{code}：{cur['fy_end']} 期を前期にし、{shift_year(cur['fy_end'], 1)} 期を作りました")
    store.remap_doc_years({"pp": "arch", "prior": "pp", "cur": "prior"}, arch_keys)
    j = store.get_kv("journals") or {}
    lines = [dict(ln, year="prior") for ln in (j.get("lines") or []) if ln["year"] == "cur"]
    store.set_kv("journals_archive", j, who)
    store.set_kv("journals", {**j, "lines": lines, "errors": [], "filename": (j.get("filename") or "") + "（前期分）"}, who)
    # 連結特有の項目：年度ごとの金額を1年ずらす（当期は空欄。前期末の値を見ながら入れ直す）
    ci = store.get_kv("consol_items")
    if ci:
        for row in ci.get("unrealized") or []:
            a = row.get("amounts") or {}
            row["amounts"] = {"pp": a.get("prior"), "prior": a.get("cur"), "cur": None}
        for row in ci.get("retained") or []:
            a = row.get("dividend") or {}
            row["dividend"] = {"pp": a.get("prior"), "prior": a.get("cur"), "cur": None}
        store.set_kv("consol_items", ci, who)
    pn = g.get("period_names") or {}
    cur_end = (store.get_cy(store.companies()[0]["code"], "cur") or {}).get("fy_end") if store.companies() else None
    g["period_names"] = {"prior": pn.get("cur", ""), "cur": f"{cur_end[:4]}年{int(cur_end[5:7])}月期" if cur_end else ""}
    tc = g.get("tsg_class") or {}
    g["tsg_class"] = {"pp": tc.get("prior"), "prior": tc.get("cur"), "cur": tc.get("cur")}
    store.set_kv("group", g, who)
    return msgs
