"""会社別の計算：繰延税金資産・負債、評価性引当額、税率変更の影響、税率差異の材料

入力（会社×年度のデータ、以下 cy）の形は models.new_cy() を参照。
すべての数値は Trace にノードとして記録し、注記の数値から申告書の該当箇所までたどれる。
"""
from __future__ import annotations

import math
import re
from datetime import date

from . import classify, recover
from .masters import PERM_CATEGORY_LABELS, classify_row
from .rates import components, trace_rates
from .trace import Trace

PARTS = {"nat": "国税部分", "inh": "住民税部分", "ent": "事業税部分"}
BUCKETS = ["1年以内", "1年超2年以内", "2年超3年以内", "3年超4年以内", "4年超5年以内", "5年超"]


def _d(s: str | None) -> date | None:
    if not s:
        return None
    try:
        y, m, d = (int(x) for x in str(s)[:10].split("-"))
        return date(y, m, d)
    except Exception:
        return None


def nol_expiry(vintage_start: str | None, vintage_end: str) -> date | None:
    """欠損金の繰越期限（発生年度の末日から、2018年4月1日以後開始の年度は10年、それ前は9年）"""
    end = _d(vintage_end)
    if not end:
        return None
    st = _d(vintage_start)
    years = 10 if (st or end) >= date(2018, 4, 1) else 9
    try:
        return end.replace(year=end.year + years)
    except ValueError:  # 2/29
        return end.replace(year=end.year + years, day=28)


def years_left(fy_end: str, expiry: date | None) -> int:
    """当期末から見て、あと何期使えるか（1 ＝ 翌期まで）"""
    fe = _d(fy_end)
    if not fe or not expiry:
        return 99
    months = (expiry.year - fe.year) * 12 + (expiry.month - fe.month)
    return math.ceil(months / 12) if months > 0 else 0


def bucket_of(yl: int) -> int:
    return min(max(yl, 1), 6) - 1


def _src(cy: dict, path: str, default_type: str = "manual") -> dict:
    s = (cy.get("src") or {}).get(path)
    return s or {"type": default_type, "path": path}


def _norm(s: str) -> str:
    return re.sub(r"[\s　（）()・]", "", s or "")


def compute_cy(code: str, year: str, company: dict, cy: dict, prev_cy: dict | None, prev_res: dict | None,
               group: dict, tr: Trace) -> dict:
    p = f"{code}:{year}"
    warnings: list[str] = []
    tsg = bool(company.get("tsg"))
    round_etr = group.get("round_etr", True)

    # ---- 1. 税率 --------------------------------------------------------------
    rates = cy.get("rates") or {}
    rs = {}
    for name in ("current", "near", "far"):
        rs[name] = trace_rates(tr, p, name, rates.get(name) or {}, f"rates.{name}", round_etr)
    if cy.get("rates_old_auto", True) and prev_cy:
        old_src = (prev_cy.get("rates") or {}).get("far") or {}
        rs["old"] = trace_rates(tr, p, "old", old_src, "前期の rates.far（自動）", round_etr)
        old_label = "前期末の翌々期以降の税率（自動）"
    elif (rates.get("old") or {}) and any(float(v or 0) for v in rates["old"].values()):
        rs["old"] = trace_rates(tr, p, "old", rates["old"], "rates.old", round_etr)
        old_label = "改正前の税率（入力）"
    else:
        rs["old"] = trace_rates(tr, p, "old", rates.get("far") or {}, "rates.far（変更なし）", round_etr)
        old_label = "改正前の税率なし（翌々期以降の税率と同じ）"
    rid = lambda name, part: f"{p}:rate:{name}:{part}"  # noqa: E731

    # ---- 2. 一時差異 ----------------------------------------------------------
    items: list[dict] = []
    for row in cy.get("temp") or []:
        rid_ = row["id"]
        closing = float(row.get("closing") or 0)
        guess = classify_row(row.get("label", ""), closing)
        kind = row.get("kind") or "auto"
        if kind == "auto":
            kind = guess["kind"]
        if kind == "exclude" or closing == 0:
            continue
        amount = abs(closing)
        in_id = f"{p}:temp:{rid_}:closing"
        tr.input(in_id, f"{row.get('label')}（期末）", closing, _src(cy, f"temp.{rid_}.closing"))
        amt_id = f"{p}:temp:{rid_}:amount"
        tr.add(amt_id, f"{row.get('label')}（一時差異）", amount,
               "{0} の絶対値" if closing < 0 else "{0}", [in_id])
        items.append({
            "id": rid_, "label": row.get("label", ""), "amount": amount, "kind": kind,
            "note_item": row.get("note_item") or guess["note_item"] or "その他",
            "side": row.get("side") or guess["side"], "reversal": row.get("reversal") or guess["reversal"],
            "sched": row.get("sched") or [], "opening": row.get("opening"), "amount_id": amt_id,
        })
    deductible = [i for i in items if i["kind"] == "deductible"]
    taxable = [i for i in items if i["kind"] == "taxable"]
    ded_total = tr.sum(f"{p}:temp:deductible_total", "将来減算一時差異の合計", [i["amount_id"] for i in deductible])

    # 期首残高の確認（当期の期首 ＝ 前期の期末）
    if prev_cy:
        prev_close = {_norm(r.get("label")): float(r.get("closing") or 0) for r in prev_cy.get("temp") or []}
        for row in cy.get("temp") or []:
            k = _norm(row.get("label"))
            op = row.get("opening")
            if op is None or k not in prev_close:
                continue
            if abs(float(op) - prev_close[k]) > 0.5:
                warnings.append(f"期首残高の不一致：{row.get('label')} 当期の期首 {float(op):,.0f}円 ≠ 前期の期末 {prev_close[k]:,.0f}円")

    # ---- 3. 繰越欠損金 --------------------------------------------------------
    nols: list[dict] = []
    for n in cy.get("nol") or []:
        amt = float(n.get("amount") or 0)
        if amt <= 0:
            continue
        exp = nol_expiry(n.get("vintage_start"), n.get("vintage_end"))
        yl = years_left(cy.get("fy_end"), exp)
        if yl <= 0:
            warnings.append(f"繰越欠損金（{n.get('vintage_end')}発生）は当期末で繰越期限が切れています")
            continue
        nid = n["id"]
        in_id = f"{p}:nol:{nid}:amount"
        tr.input(in_id, f"繰越欠損金（{n.get('vintage_end')} 終了年度発生・法人税）", amt, _src(cy, f"nol.{nid}.amount"))
        part_amt = {"nat": amt,
                    "inh": float(n["amount_inh"]) if n.get("amount_inh") not in (None, "") else amt,
                    "ent": float(n["amount_ent"]) if n.get("amount_ent") not in (None, "") else amt}
        part_ids = {"nat": in_id}
        for k, lbl, key in (("inh", "住民税", "amount_inh"), ("ent", "事業税", "amount_ent")):
            pid = f"{p}:nol:{nid}:{k}"
            if n.get(key) not in (None, ""):
                tr.input(pid, f"繰越欠損金（{n.get('vintage_end')}発生・{lbl}）", part_amt[k], _src(cy, f"nol.{nid}.{key}"))
            else:
                tr.add(pid, f"繰越欠損金（{n.get('vintage_end')}発生・{lbl}）", part_amt[k], "{0}（法人税と同額）", [in_id])
            part_ids[k] = pid
        nols.append({"id": nid, "vintage_end": n.get("vintage_end"), "expiry": exp.isoformat() if exp else None,
                     "years_left": yl, "bucket": bucket_of(yl), "amount": amt, "parts": part_amt,
                     "part_ids": part_ids, "specific": bool(n.get("specific"))})
    nol_next = sum(n["amount"] for n in nols if n["years_left"] == 1)

    # ---- 4. 会社区分 ----------------------------------------------------------
    cls_in = dict(cy.get("classification") or {})
    hist = [dict(h) for h in (cls_in.get("history") or [{}, {}, {}, {}])]
    hist = (hist + [{}] * 4)[:4]
    if cls_in.get("auto_current_income", True):
        # 当期の課税所得は別表四の所得金額に欠損金の当期控除額を足し戻した額（欠損金控除前）
        hist[3]["income"] = float(cy.get("taxable_income") or 0) + float(cy.get("nol_deduction") or 0)
    cls_in["history"] = hist
    cls = classify.decide(cls_in, ded_total, nol_next)
    tr.add(f"{p}:class", "会社区分（個社）", cls["final"], "判定の記録を参照", [f"{p}:temp:deductible_total"], unit="class")
    comps: list[dict]
    rec_in = cy.get("recover") or {}
    if tsg:
        gcls = int((group.get("tsg_class") or {}).get(year) or cls["final"])
        tr.add(f"{p}:class_nat", "会社区分（通算グループ・国税）", gcls, "グループの設定（通算グループ全体で判定）", [], unit="class")
        comps = [
            {"key": "nat", "label": "国税（通算グループで判定）", "parts": ["nat"], "cls": gcls,
             "income": rec_in.get("income_nat") or rec_in.get("income"), "basis": "nat"},
            {"key": "loc", "label": "地方税（個社で判定）", "parts": ["inh", "ent"], "cls": cls["final"],
             "income": rec_in.get("income"), "basis": "ent"},
        ]
    else:
        comps = [{"key": "all", "label": "全税目", "parts": ["nat", "inh", "ent"], "cls": cls["final"],
                  "income": rec_in.get("income"), "basis": "nat"}]
    horizon = int(rec_in.get("horizon") or 5)
    large = bool(cy["large"]) if cy.get("large") is not None else bool(company.get("large", True))

    # ---- 5. 回収可能性と繰延税金資産 -----------------------------------------
    def rate(name: str, parts: list[str], rset: dict | None = None) -> float:
        r = rset or rs[name]
        return sum(r[x] for x in parts)

    allocs = {}
    for c in comps:
        a = recover.allocate(
            c["cls"], [{"id": i["id"], "amount": i["amount"], "reversal": i["reversal"], "sched": i["sched"],
                        "label": i["label"]} for i in deductible],
            [{"id": n["id"], "amount": n["parts"][c["basis"]], "years_left": n["years_left"],
              "vintage_end": n["vintage_end"]} for n in nols],
            c["income"], horizon, large)
        allocs[c["key"]] = a
        warnings += a["warnings"]

    def item_tax(it: dict, rset_near: dict, rset_far: dict, rec_only: bool) -> dict:
        s, later, uns = recover.item_schedule(it) if it["kind"] == "deductible" else (None, 0, 0)
        out = {}
        for c in comps:
            rn, rf = sum(rset_near[x] for x in c["parts"]), sum(rset_far[x] for x in c["parts"])
            if it["kind"] == "taxable":
                y1 = it["amount"] if it["reversal"] == "short" else float((it["sched"] or [0])[0] or 0)
                y1 = min(y1, it["amount"])
                out[c["key"]] = {"gross": y1 * rn + (it["amount"] - y1) * rf, "rec": None, "y1": y1, "rn": rn, "rf": rf}
                continue
            y1 = min(s[0], it["amount"])
            gross = y1 * rn + (it["amount"] - y1) * rf
            r = allocs[c["key"]]["rec_items"].get(it["id"], 0.0)
            ry1 = min(allocs[c["key"]]["y1_items"].get(it["id"], 0.0), r)
            recv = ry1 * rn + (r - ry1) * rf
            out[c["key"]] = {"gross": gross, "rec": recv, "rec_amount": r, "rec_y1": ry1, "y1": y1, "rn": rn, "rf": rf}
        return out

    def nol_tax(n: dict, rset_near: dict, rset_far: dict) -> dict:
        out = {}
        for c in comps:
            basis = n["parts"][c["basis"]] or 1
            used = allocs[c["key"]]["rec_nol"].get(n["id"], 0.0)
            used_y1 = allocs[c["key"]]["nol_y1"].get(n["id"], 0.0)
            rec_share, y1_share = used / basis, used_y1 / basis
            gross = rec = 0.0
            for part in c["parts"]:
                a = n["parts"][part]
                gross += a * (y1_share * rset_near[part] + (1 - y1_share) * rset_far[part])
                rec += a * (y1_share * rset_near[part] + (rec_share - y1_share) * rset_far[part])
            out[c["key"]] = {"gross": gross, "rec": rec, "rec_share": rec_share, "y1_share": y1_share}
        return out

    one = len(comps) == 1
    for it in items:
        t = item_tax(it, rs["near"], rs["far"], False)
        it["tax"] = t
        base = f"{p}:item:{it['id']}"
        sch_note = recover.REVERSALS.get(it["reversal"], "")
        gross_ids, rec_ids = [], []
        for c in comps:
            ck = c["key"]
            v = t[ck]
            sfx = "" if one else f"（{c['label']}）"
            rn_ids = [rid("near", x) for x in c["parts"]]
            rf_ids = [rid("far", x) for x in c["parts"]]
            if one:
                rn_id, rf_id = f"{p}:rate:near:total", f"{p}:rate:far:total"
            else:
                rn_id, rf_id = f"{base}:{ck}:rn", f"{base}:{ck}:rf"
                tr.add(rn_id, f"翌期解消分の税率（{c['label']}）", v["rn"], " ＋ ".join("{%d}" % k for k in range(len(rn_ids))), rn_ids, unit="rate")
                tr.add(rf_id, f"翌々期以降の税率（{c['label']}）", v["rf"], " ＋ ".join("{%d}" % k for k in range(len(rf_ids))), rf_ids, unit="rate")
            y1_id = f"{base}:y1"
            tr.add(y1_id, f"{it['label']}のうち翌期解消額", v["y1"],
                   "{0}（" + sch_note + "）" if it["reversal"] == "short" else "解消スケジュールの1年目",
                   [it["amount_id"]] if it["reversal"] == "short" else [], src=None if it["reversal"] == "short" else _src(cy, f"temp.{it['id']}.sched"))
            gid = f"{base}:{ck}:gross"
            lbl = "繰延税金資産（評価性引当額控除前）" if it["kind"] == "deductible" else "繰延税金負債"
            tr.add(gid, f"{it['label']}の{lbl}{sfx}", v["gross"], "{0} × {1} ＋（{2} − {0}）× {3}",
                   [y1_id, rn_id, it["amount_id"], rf_id])
            gross_ids.append(gid)
            if it["kind"] == "deductible":
                ra_id = f"{base}:{ck}:rec_amount"
                tr.add(ra_id, f"{it['label']}のうち回収可能な一時差異{sfx}", v["rec_amount"],
                       allocs[ck]["why"].get(it["id"], ""), [it["amount_id"], f"{p}:class" if ck != "nat" else f"{p}:class_nat"])
                rid_ = f"{base}:{ck}:rec"
                ry1_id = f"{base}:{ck}:rec_y1"
                tr.add(ry1_id, f"回収可能額のうち翌期解消分{sfx}", v["rec_y1"], "回収可能額と翌期解消額の小さいほう", [ra_id, y1_id])
                tr.add(rid_, f"{it['label']}の回収可能な繰延税金資産{sfx}", v["rec"],
                       "{0} × {1} ＋（{2} − {0}）× {3}", [ry1_id, rn_id, ra_id, rf_id])
                rec_ids.append(rid_)
        it["gross"] = tr.sum(f"{base}:gross", f"{it['label']}の" + ("繰延税金資産（評価性引当額控除前）" if it["kind"] == "deductible" else "繰延税金負債"), gross_ids)
        it["gross_id"] = f"{base}:gross"
        if it["kind"] == "deductible":
            it["rec"] = tr.sum(f"{base}:rec", f"{it['label']}の回収可能な繰延税金資産", rec_ids)
            it["va"] = tr.add(f"{base}:va", f"{it['label']}の評価性引当額", it["gross"] - it["rec"], "{0} − {1}",
                              [f"{base}:gross", f"{base}:rec"])
            it["va_id"] = f"{base}:va"
            it["why"] = " ／ ".join(allocs[c["key"]]["why"].get(it["id"], "") for c in comps)

    for n in nols:
        t = nol_tax(n, rs["near"], rs["far"])
        n["tax"] = t
        base = f"{p}:nolc:{n['id']}"
        gross_ids, rec_ids = [], []
        for c in comps:
            ck = c["key"]
            sfx = "" if one else f"（{c['label']}）"
            part_ids = [n["part_ids"][x] for x in c["parts"]]
            rf_ids = [rid("far", x) for x in c["parts"]]
            share_id = f"{base}:{ck}:share"
            tr.add(share_id, f"回収可能な割合{sfx}", t[ck]["rec_share"],
                   "スケジューリングで控除できる欠損金 ÷ 欠損金（" + allocs[ck]["summary"] + "）",
                   [f"{p}:class" if ck != "nat" else f"{p}:class_nat"], unit="rate")
            gid = f"{base}:{ck}:gross"
            refs, f = [], []
            for k, x in enumerate(c["parts"]):
                refs += [part_ids[k], rf_ids[k]]
                f.append("{%d} × {%d}" % (2 * k, 2 * k + 1))
            note = "翌期に控除する分は翌期解消分の税率" if t[ck]["y1_share"] else None
            tr.add(gid, f"繰越欠損金（{n['vintage_end']}発生）の繰延税金資産{sfx}", t[ck]["gross"], " ＋ ".join(f), refs, note=note)
            rid_ = f"{base}:{ck}:rec"
            tr.add(rid_, f"うち回収可能額{sfx}", t[ck]["rec"], "{0} × {1}", [gid, share_id], note=note)
            gross_ids.append(gid)
            rec_ids.append(rid_)
        n["gross"] = tr.sum(f"{base}:gross", f"繰越欠損金（{n['vintage_end']}発生）の繰延税金資産", gross_ids)
        n["rec"] = tr.sum(f"{base}:rec", f"繰越欠損金（{n['vintage_end']}発生）の回収可能額", rec_ids)
        n["va"] = tr.add(f"{base}:va", f"繰越欠損金（{n['vintage_end']}発生）の評価性引当額", n["gross"] - n["rec"],
                         "{0} − {1}", [f"{base}:gross", f"{base}:rec"])
        n["gross_id"], n["rec_id"], n["va_id"] = f"{base}:gross", f"{base}:rec", f"{base}:va"

    # ---- 6. 合計 --------------------------------------------------------------
    T = {}
    T["dta_temp"] = tr.sum(f"{p}:dta_temp", "将来減算一時差異の繰延税金資産（評価性引当額控除前）", [i["gross_id"] for i in deductible])
    T["dta_nol"] = tr.sum(f"{p}:dta_nol", "税務上の繰越欠損金の繰延税金資産（評価性引当額控除前）", [n["gross_id"] for n in nols])
    T["va_temp"] = tr.sum(f"{p}:va_temp", "将来減算一時差異等の合計に係る評価性引当額", [i["va_id"] for i in deductible])
    T["va_nol"] = tr.sum(f"{p}:va_nol", "税務上の繰越欠損金に係る評価性引当額", [n["va_id"] for n in nols])
    T["dtl"] = tr.sum(f"{p}:dtl", "繰延税金負債", [i["gross_id"] for i in taxable])
    T["net"] = tr.add(f"{p}:net", "繰延税金資産の純額（負債控除後）", T["dta_temp"] + T["dta_nol"] - T["va_temp"] - T["va_nol"] - T["dtl"],
                      "{0} ＋ {1} − {2} − {3} − {4}", [f"{p}:dta_temp", f"{p}:dta_nol", f"{p}:va_temp", f"{p}:va_nol", f"{p}:dtl"])
    oci_items = [i for i in items if i["side"] == "OCI"]
    oci_net = sum((i["rec"] if i["kind"] == "deductible" else -i["gross"]) for i in oci_items)
    T["net_oci"] = tr.add(f"{p}:net_oci", "うち純資産直入（その他の包括利益）の項目", oci_net,
                          " ＋ ".join(("{%d}" % k) if i["kind"] == "deductible" else ("−{%d}" % k) for k, i in enumerate(oci_items)) or "0（該当なし）",
                          [(f"{p}:item:{i['id']}:rec" if i["kind"] == "deductible" else i["gross_id"]) for i in oci_items])
    T["net_pl"] = tr.add(f"{p}:net_pl", "うち損益（法人税等調整額）に対応する純額", T["net"] - oci_net, "{0} − {1}", [f"{p}:net", f"{p}:net_oci"])
    T["va"] = T["va_temp"] + T["va_nol"]
    va_oci = sum(i["va"] for i in oci_items if i["kind"] == "deductible")
    T["va_pl"] = tr.add(f"{p}:va_pl", "評価性引当額（損益に対応する分）", T["va"] - va_oci, "{0} ＋ {1} − 純資産直入項目の評価性引当額",
                        [f"{p}:va_temp", f"{p}:va_nol"])

    # ---- 7. 税率変更の影響 ----------------------------------------------------
    old = rs["old"]
    net_old = net_old_oci = va_old_pl = 0.0
    for it in items:
        t = item_tax(it, old, old, False)
        g = sum(v["gross"] for v in t.values())
        if it["kind"] == "deductible":
            r = sum(v["rec"] for v in t.values())
            net_old += r
            if it["side"] == "OCI":
                net_old_oci += r
            else:
                va_old_pl += g - r
        else:
            net_old -= g
            if it["side"] == "OCI":
                net_old_oci -= g
    for n in nols:
        t = nol_tax(n, old, old)
        g, r = sum(v["gross"] for v in t.values()), sum(v["rec"] for v in t.values())
        net_old += r
        va_old_pl += g - r
    tr.add(f"{p}:net_old", f"繰延税金資産の純額（{old_label}で計算）", net_old,
           "同じ一時差異・回収可能額に改正前の税率をあてはめて再計算", [f"{p}:rate:old:total"])
    T["rc_total"] = tr.add(f"{p}:rc_total", "税率変更による繰延税金資産（純額）の増減", T["net"] - net_old, "{0} − {1}", [f"{p}:net", f"{p}:net_old"])
    tr.add(f"{p}:net_old_oci", "（改正前の税率）うち純資産直入の項目", net_old_oci, "同上", [f"{p}:rate:old:total"])
    T["rc_oci"] = tr.add(f"{p}:rc_oci", "うちその他の包括利益（評価差額金等）への影響", oci_net - net_old_oci, "{0} − {1}", [f"{p}:net_oci", f"{p}:net_old_oci"])
    T["rc_pl"] = tr.add(f"{p}:rc_pl", "うち法人税等調整額への影響（増加は△）", T["rc_total"] - T["rc_oci"], "{0} − {1}", [f"{p}:rc_total", f"{p}:rc_oci"])
    T["va_old_pl"] = tr.add(f"{p}:va_old_pl", "評価性引当額（損益分・改正前の税率で計算）", va_old_pl, "改正前の税率で再計算", [f"{p}:rate:old:total"])

    # ---- 8. 期首残高と法人税等調整額 -----------------------------------------
    opening = cy.get("opening") or {}
    if prev_res is not None:
        op_net = tr.add(f"{p}:open_net_pl", "期首の繰延税金資産純額（損益分）", prev_res["totals"]["net_pl"], "{0}（前期の計算結果）", [f"{prev_res['p']}:net_pl"])
        op_va = tr.add(f"{p}:open_va_pl", "期首の評価性引当額（損益分）", prev_res["totals"]["va_pl"], "{0}（前期の計算結果）", [f"{prev_res['p']}:va_pl"])
    else:
        op_net = opening.get("net_dta_pl")
        op_va = opening.get("va")
        if op_net is not None:
            tr.input(f"{p}:open_net_pl", "期首の繰延税金資産純額（損益分）", float(op_net), _src(cy, "opening.net_dta_pl"))
        if op_va is not None:
            tr.input(f"{p}:open_va_pl", "期首の評価性引当額（損益分）", float(op_va), _src(cy, "opening.va"))
    pl = cy.get("pl") or {}
    for k, lbl in (("pbt", "税引前当期純利益"), ("current_tax", "法人税、住民税及び事業税"),
                   ("per_capita", "住民税均等割"), ("tax_credits", "税額控除")):
        tr.input(f"{p}:pl:{k}", lbl, float(pl.get(k) or 0), _src(cy, f"pl.{k}"))
    booked = pl.get("booked_deferred")
    if booked not in (None, ""):
        tr.input(f"{p}:pl:booked_deferred", "法人税等調整額（会社の計上額）", float(booked), _src(cy, "pl.booked_deferred"))
    if op_net is not None:
        T["deferred"] = tr.add(f"{p}:deferred", "法人税等調整額（このアプリの計算）", -(T["net_pl"] - float(op_net)),
                               "−（{0} − {1}）", [f"{p}:net_pl", f"{p}:open_net_pl"])
        deferred_id = f"{p}:deferred"
        if booked not in (None, ""):
            diff = T["deferred"] - float(booked)
            tr.add(f"{p}:deferred_diff", "法人税等調整額の差（計算 − 会社の計上額）", diff, "{0} − {1}", [f"{p}:deferred", f"{p}:pl:booked_deferred"])
            if abs(diff) >= 1:
                warnings.append(f"法人税等調整額：計算 {T['deferred']:,.0f}円 と会社の計上額 {float(booked):,.0f}円 が {diff:,.0f}円 違います")
    elif booked not in (None, ""):
        T["deferred"] = float(booked)
        deferred_id = f"{p}:pl:booked_deferred"
        warnings.append("期首の繰延税金資産が不明のため、法人税等調整額は会社の計上額を使います")
    else:
        T["deferred"] = 0.0
        deferred_id = None
        warnings.append("期首の繰延税金資産・法人税等調整額の計上額がないため、法人税等調整額を0としています")

    # ---- 9. 税率差異の材料 ----------------------------------------------------
    t_cur_id = f"{p}:rate:current:total"
    t_cur = rs["current"]["total"]
    perm_ids: dict[str, list[str]] = {}
    for row in cy.get("perm") or []:
        amt = float(row.get("amount") or 0)
        if not amt:
            continue
        cat = row.get("category") or "other"
        sign = -1 if row.get("kind") == "ded" else 1
        in_id = f"{p}:perm:{row['id']}:amount"
        tr.input(in_id, f"{row.get('label')}（別表四・{'減算' if sign < 0 else '加算'}）", amt, _src(cy, f"perm.{row['id']}.amount"))
        tid = f"{p}:perm:{row['id']}:tax"
        tr.add(tid, f"{row.get('label')}の税効果", sign * amt * t_cur, ("−" if sign < 0 else "") + "{0} × {1}", [in_id, t_cur_id])
        line = PERM_CATEGORY_LABELS.get(cat, "その他")
        perm_ids.setdefault(line, []).append(tid)
    for line, ids in perm_ids.items():
        tr.sum(f"{p}:rec:{line}", line, ids)
    tr.add(f"{p}:rec:均等割", "住民税均等割", float(pl.get("per_capita") or 0), "{0}", [f"{p}:pl:per_capita"])
    tr.add(f"{p}:rec:税額控除", "税額控除", -float(pl.get("tax_credits") or 0), "−{0}", [f"{p}:pl:tax_credits"])
    if op_va is not None:
        tr.add(f"{p}:rec:評価性引当額", "評価性引当額の増減", T["va_old_pl"] - float(op_va), "{0} − {1}（税率変更の影響を除く）",
               [f"{p}:va_old_pl", f"{p}:open_va_pl"])
    tr.add(f"{p}:rec:税率変更", "税率変更による期末繰延税金資産の修正", -T["rc_pl"], "−{0}", [f"{p}:rc_pl"])
    tax_total_refs = [f"{p}:pl:current_tax"] + ([deferred_id] if deferred_id else [])
    T["tax_total"] = tr.add(f"{p}:tax_total", "法人税等合計", float(pl.get("current_tax") or 0) + T["deferred"],
                            " ＋ ".join("{%d}" % k for k in range(len(tax_total_refs))), tax_total_refs)

    return {
        "p": p, "code": code, "year": year, "rates": rs, "old_label": old_label,
        "items": items, "nols": nols, "totals": T, "classification": cls,
        "comps": [{k: c[k] for k in ("key", "label", "cls")} for c in comps],
        "alloc": {k: {"table": a["table"], "summary": a["summary"]} for k, a in allocs.items()},
        "perm_lines": list(perm_ids.keys()), "has_open_va": op_va is not None,
        "warnings": warnings, "tsg": tsg, "deferred_id": deferred_id, "t_cur": t_cur,
    }
