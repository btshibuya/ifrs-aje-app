"""会社別の計算：繰延税金資産・負債、評価性引当額、税率変更の影響、税率差異の材料

入力（会社×年度のデータ、以下 cy）の形は models.new_cy() を参照。
すべての数値は Trace にノードとして記録し、注記の数値から申告書の該当箇所までたどれる。
"""
from __future__ import annotations

import math
import re
from datetime import date, timedelta

from . import classify, recover, taxlaw
from .masters import PERM_CATEGORY_LABELS, classify_row
from .rates import RATE_FIELDS, components, trace_rates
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
    if not st:   # 開始日がないときは、終了日の1年前の翌日を開始日とみなす（12か月の事業年度）
        st = _d(taxlaw.shift_year(end.isoformat(), -1)) + timedelta(days=1)
    years = 10 if st >= date(2018, 4, 1) else 9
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


def parse_temp(cy: dict) -> list[dict]:
    """一時差異の行を、計算に使う形にする（対象外・期末0・未入力は除く）"""
    out = []
    for row in cy.get("temp") or []:
        if row.get("closing") is None:
            continue
        closing = float(row.get("closing") or 0)
        guess = classify_row(row.get("label", ""), closing)
        kind = row.get("kind") or "auto"
        if kind == "auto":
            kind = guess["kind"]
        if kind == "exclude" or closing == 0:
            continue
        out.append({
            "id": row["id"], "label": row.get("label", ""), "closing": closing, "amount": abs(closing), "kind": kind,
            "note_item": row.get("note_item") or guess["note_item"] or "その他",
            "side": row.get("side") or guess["side"], "reversal": row.get("reversal") or guess["reversal"],
            "sched": row.get("sched") or [], "opening": row.get("opening"),
        })
    return out


def parse_nols(cy: dict) -> tuple[list[dict], list[str]]:
    """繰越欠損金の行（法人税・住民税・事業税のどれかが正で、期限内のもの）"""
    out, warnings = [], []
    for n in cy.get("nol") or []:
        amt = float(n.get("amount") or 0)
        inh = float(n["amount_inh"]) if n.get("amount_inh") not in (None, "") else amt
        ent = float(n["amount_ent"]) if n.get("amount_ent") not in (None, "") else amt
        inh_tax = n.get("inh_basis") == "tax"
        if inh_tax and n.get("amount_inh") in (None, ""):
            inh = 0.0
        if max(amt, inh, ent) <= 0:
            continue
        exp = nol_expiry(n.get("vintage_start"), n.get("vintage_end"))
        yl = years_left(cy.get("fy_end"), exp)
        if yl <= 0:
            warnings.append(f"繰越欠損金（{n.get('vintage_end')}発生）は当期末で繰越期限が切れています")
            continue
        out.append({"id": n["id"], "vintage_start": n.get("vintage_start"), "vintage_end": n.get("vintage_end"),
                    "expiry": exp.isoformat() if exp else None, "years_left": yl, "bucket": bucket_of(yl), "amount": amt,
                    "parts": {"nat": amt, "inh": inh, "ent": ent}, "inh_tax": inh_tax, "specific": bool(n.get("specific")),
                    "raw": n})
    return out, warnings


def nol_basis(n: dict, comp_key: str) -> float:
    """回収可能性のスケジューリングに使う欠損金の額（所得基準）"""
    p = n["parts"]
    order = {"nat": ["nat"], "loc": ["ent", "inh"], "all": ["nat", "ent", "inh"]}[comp_key]
    for k in order:
        if k == "inh" and n["inh_tax"]:
            continue
        if p[k] > 0:
            return p[k]
    return 0.0


def nat_income(rec_in: dict) -> list:
    """国税部分の見積額：任意の上書き（1つでも入力があるとき）、なければ会社の見積額"""
    ov = rec_in.get("income_nat")
    if ov and any(v not in (None, "") for v in ov):
        return ov
    return rec_in.get("income")


def taxable_extra(items: list[dict]) -> list[float]:
    """将来加算一時差異の解消見込額（年度別）。解消年度を入れた行と翌期に全額解消の行だけ"""
    ext = [0.0] * recover.YEARS
    for it in items:
        if it["kind"] != "taxable" or it["reversal"] not in ("short", "scheduled"):
            continue
        s, _, _ = recover.item_schedule(it)
        for t in range(recover.YEARS):
            ext[t] += s[t]
    return ext


def _company_rec(tr: Trace, p: str, perm_lines: list[str], has_va: bool) -> dict:
    """会社単位の税率差異（この会社の当期の法定実効税率が基準）の行と計算過程"""
    from .recdetail import _pct_node, detail_rows, line_kind
    pbt = tr.get(f"{p}:pl:pbt")
    ids = [f"{p}:rec:{l}" for l in perm_lines] + [f"{p}:rec:均等割", f"{p}:rec:税額控除"] + \
        ([f"{p}:rec:評価性引当額"] if has_va else []) + [f"{p}:rec:税率変更"]
    lines = []
    for i in ids:
        if i not in tr.nodes:
            continue
        d = detail_rows(tr, [(i, 1)], pbt)
        k = line_kind(d)
        lines.append({"id": i, "label": tr.nodes[i]["label"], "amount": tr.get(i), "pct": tr.get(i) / pbt * 100 if pbt else None,
                      "detail": d, "kind": k, "pct_id": _pct_node(tr, p, i, tr.nodes[i]["label"], k, f"{p}:pl:pbt")})
    explained = tr.get(f"{p}:rec:base") + sum(l["amount"] for l in lines)
    resid_id = f"{p}:rec:residual"
    tr.add(resid_id, "その他（差額）", tr.get(f"{p}:tax_total") - explained,
           "{0} − {1}" + "".join(" − {%d}" % (k + 2) for k in range(len(lines))), [f"{p}:tax_total", f"{p}:rec:base"] + [l["id"] for l in lines],
           note="法人税等合計から、税引前当期純利益 × 法定実効税率と各行の税金を引いた残り")
    return {"base": f"{p}:rec:base", "pbt": f"{p}:pl:pbt", "rate": f"{p}:rate:current:total", "lines": lines,
            "residual": resid_id, "total": f"{p}:tax_total"}


def compute_cy(code: str, year: str, company: dict, cy: dict, prev_cy: dict | None, prev_res: dict | None,
               group: dict, tr: Trace, ctx: dict | None = None, older: list[dict] | None = None) -> dict:
    p = f"{code}:{year}"
    warnings: list[str] = []
    tsg = bool(company.get("tsg"))
    round_etr = group.get("round_etr", True)

    # ---- 1. 税率 --------------------------------------------------------------
    rates = cy.get("rates") or {}
    profile = {**taxlaw.default_profile(), **(cy.get("profile") or {})}
    rs: dict = {}
    raw: dict = {}
    gaikei_flags: dict = {}
    ctx = ctx or {}
    if profile["mode"] == "auto" and not company.get("foreign"):
        # 自動計算：法令マスタ・地方税マスタ × 税率の前提 × 見込所得
        rec_inc = [float(v or 0) for v in ((cy.get("recover") or {}).get("income") or [])]
        ti = float(cy.get("taxable_income") or 0)
        tr.input(f"{p}:income:taxable", "所得金額（別表四・欠損金控除後）", ti, _src(cy, "taxable_income"))
        tr.add(f"{p}:income:current", "当期の見込所得（税率の判定用）", ti, "{0}", [f"{p}:income:taxable"])
        if rec_inc and rec_inc[0] > 0:
            tr.input(f"{p}:income:y1", "課税所得の見積額（1年目）", rec_inc[0], _src(cy, "recover.income"))
            tr.add(f"{p}:income:near", "翌期の見込所得（税率の判定用）", rec_inc[0], "{0}", [f"{p}:income:y1"])
        else:
            tr.add(f"{p}:income:near", "翌期の見込所得（税率の判定用）", ti, "{0}（見積額がないため当期の所得金額）", [f"{p}:income:taxable"])
        later = [(k, v) for k, v in enumerate(rec_inc[1:], start=2) if v > 0]
        for k, v in later:
            tr.input(f"{p}:income:y{k}", f"課税所得の見積額（{k}年目）", v, _src(cy, "recover.income"))
        if profile.get("income_far") not in (None, ""):
            tr.input(f"{p}:income:far", "翌々期以降の見込所得（税率の判定用）", float(profile["income_far"]), _src(cy, "profile.income_far"))
        elif later:
            tr.add(f"{p}:income:far", "翌々期以降の見込所得（税率の判定用）", sum(v for _, v in later) / len(later),
                   "（" + " ＋ ".join("{%d}" % i for i in range(len(later))) + f"）÷ {len(later)}",
                   [f"{p}:income:y{k}" for k, _ in later])
        else:
            tr.add(f"{p}:income:far", "翌々期以降の見込所得（税率の判定用）", tr.get(f"{p}:income:near"), "{0}", [f"{p}:income:near"])
        starts = taxlaw.fy_starts(cy.get("fy_start") or "2026-04-01")
        cutoff = cy.get("fy_end") or "2027-03-31"
        lm, nm = taxlaw.local_master(group), taxlaw.national_master(group)
        gb = ctx.get("group_base", {})
        sl = ctx.get("small_limit", {})
        akw = {"defense_method": group.get("defense_method") or "formula", "small_override": ctx.get("small_override")}
        # 外形標準課税の判定（期間ごと。前の期間の判定を「前期に対象だったか」に使う）
        prev_g = ((prev_res or {}).get("gaikei") or {}).get("current")
        if prev_g is None:
            prev_g = bool(profile.get("prev_gaikei")) if profile.get("prev_gaikei") is not None else bool(profile.get("gaikei"))

        def judge_chain(cut: str) -> dict:
            out, pg = {}, prev_g
            for nm_ in ("current", "near", "far"):
                out[nm_] = taxlaw.judge_gaikei(profile, nm_, starts[nm_], cut, nm, pg)
                pg = out[nm_][0]
            return out
        gk = judge_chain(cutoff)
        gaikei_flags = {k: v[0] for k, v in gk.items()}
        for name in ("current", "near", "far"):
            inc = tr.get(f"{p}:income:{name}")
            r_, why = taxlaw.auto_rates(profile, starts[name], cutoff, inc, gb.get(name), lm, nm,
                                        tsg=tsg, small_limit=sl.get(name), gaikei=gk[name], **akw)
            if why.get("_errors"):
                warnings.append(why["_errors"])
            raw[name] = r_
            sid = ctx.get("group_base_ids", {}).get(name)
            if sid and "defense" in why:
                why["defense"] = (why["defense"].replace("{", "｛"), [f"{p}:income:{name}", sid])
            rs[name] = trace_rates(tr, p, name, r_, "", round_etr, why, f"{p}:income:{name}")
        # 税法の改正だけの影響を見るため、同じ前提で「前期末までに成立した税法」で計算した税率
        prior_cut = taxlaw.shift_year(cutoff, -1)
        gk_old = judge_chain(prior_cut)
        r_, why = taxlaw.auto_rates(profile, starts["near"], prior_cut, tr.get(f"{p}:income:near"), gb.get("near"), lm, nm,
                                    tsg=tsg, small_limit=sl.get("near"), gaikei=gk_old["near"], **akw)
        raw["old_law_near"] = r_
        rs["old_law_near"] = trace_rates(tr, p, "old_law_near", r_, "", round_etr,
                                         {k: f"［前期末 {prior_cut} までに成立した税法・翌期］" + v for k, v in why.items()},
                                         f"{p}:income:near")
        r_, why = taxlaw.auto_rates(profile, starts["far"], prior_cut, tr.get(f"{p}:income:far"), gb.get("far"), lm, nm,
                                    tsg=tsg, small_limit=sl.get("far"), gaikei=gk_old["far"], **akw)
        raw["old_law"] = r_
        rs["old_law"] = trace_rates(tr, p, "old_law", r_, "", round_etr,
                                    {k: f"［前期末 {taxlaw.shift_year(cutoff, -1)} までに成立した税法］" + v for k, v in why.items()},
                                    f"{p}:income:far")
    else:
        for name in ("current", "near", "far"):
            raw[name] = rates.get(name) or {}
            rs[name] = trace_rates(tr, p, name, raw[name], f"rates.{name}", round_etr)
    # 改正前の税率（税率差異の「税率変更」に使う。会社の状況の変化も含む）
    prev_far = (prev_res or {}).get("raw_rates", {}).get("far") or ((prev_cy or {}).get("rates") or {}).get("far")
    if cy.get("rates_old_auto", True) and prev_cy and prev_far:
        raw["old"] = prev_far
        pp_ = (prev_res or {}).get("p")
        rs["old"] = trace_rates(tr, p, "old", prev_far, "", round_etr,
                                {k: ("前期の「翌々期以降」の税率 {0}", [f"{pp_}:rate:far:{k}"]) if pp_ else "前期の「翌々期以降」の税率" for k, _ in RATE_FIELDS})
        old_label = "前期末の翌々期以降の税率（自動）"
    elif profile["mode"] != "auto" and (rates.get("old") or {}) and any(float(v or 0) for v in rates["old"].values()):
        raw["old"] = rates["old"]
        rs["old"] = trace_rates(tr, p, "old", rates["old"], "rates.old", round_etr)
        old_label = "改正前の税率（入力）"
    elif "old_law" in raw:
        raw["old"] = raw["old_law"]
        rs["old"] = trace_rates(tr, p, "old", raw["old_law"], "", round_etr,
                                {k: "前期のデータがないため、前期末までに成立した税法で計算した税率" for k, _ in RATE_FIELDS})
        old_label = "前期末までに成立した税法で計算（自動）"
    else:
        raw["old"] = raw["far"]
        rs["old"] = trace_rates(tr, p, "old", raw["far"], "rates.far（変更なし）", round_etr)
        old_label = "改正前の税率なし（翌々期以降の税率と同じ）"
    if "old_law" not in rs:
        rs["old_law"] = rs["old"]
        raw["old_law"] = raw["old"]
        for k in ("total", "nat", "inh", "ent"):
            tr.add(f"{p}:rate:old_law:{k}", "改正前の税率（税法の改正のみ）", rs["old"][k], "{0}（手入力の税率では区別しない）", [f"{p}:rate:old:{k}"], unit="rate")
    rid = lambda name, part: f"{p}:rate:{name}:{part}"  # noqa: E731

    # ---- 2. 一時差異 ----------------------------------------------------------
    items: list[dict] = []
    for it in parse_temp(cy):
        rid_ = it["id"]
        in_id = f"{p}:temp:{rid_}:closing"
        tr.input(in_id, f"{it['label']}（期末）", it["closing"], _src(cy, f"temp.{rid_}.closing"))
        amt_id = f"{p}:temp:{rid_}:amount"
        tr.add(amt_id, f"{it['label']}（一時差異）", it["amount"], "{0} の絶対値" if it["closing"] < 0 else "{0}", [in_id])
        items.append({**it, "amount_id": amt_id})
    pending = [r.get("label") for r in cy.get("temp") or [] if r.get("closing") is None]
    if pending:
        warnings.append(f"期末④が未入力の行が {len(pending)}件あります（{'、'.join(pending[:4])}{'…' if len(pending) > 4 else ''}）。当期の申告書を取り込んでください")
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
    nols, w = parse_nols(cy)
    warnings += w
    for n in nols:
        nid, ve = n["id"], n["vintage_end"]
        in_id = f"{p}:nol:{nid}:amount"
        tr.input(in_id, f"繰越欠損金（{ve} 終了年度発生・法人税）", n["amount"], _src(cy, f"nol.{nid}.amount"))
        part_ids = {"nat": in_id}
        for k, lbl, key in (("inh", "住民税", "amount_inh"), ("ent", "事業税", "amount_ent")):
            pid = f"{p}:nol:{nid}:{k}"
            if k == "inh" and n["inh_tax"]:
                lbl = "住民税の控除対象額（法人税額基準）"
            if n["raw"].get(key) not in (None, ""):
                tr.input(pid, f"繰越欠損金（{ve}発生・{lbl}）", n["parts"][k], _src(cy, f"nol.{nid}.{key}"))
            else:
                tr.add(pid, f"繰越欠損金（{ve}発生・{lbl}）", n["parts"][k], "{0}（法人税と同額）", [in_id])
            part_ids[k] = pid
        n["part_ids"] = part_ids
    nol_next = sum(n["amount"] for n in nols if n["years_left"] == 1)

    # ---- 4. 会社区分 ----------------------------------------------------------
    cls_in = dict(cy.get("classification") or {})
    hist = [dict(h) for h in (cls_in.get("history") or [{}, {}, {}, {}])]
    hist = (hist + [{}] * 4)[:4]
    hist_auto = [None, None, None, None]
    if cls_in.get("auto_current_income", True):
        # 当期の課税所得は別表四の所得金額に欠損金の当期控除額を足し戻した額（欠損金控除前）
        hist[3]["income"] = float(cy.get("taxable_income") or 0) + float(cy.get("nol_deduction") or 0)
        hist_auto[3] = "当期の別表四"
        # 過年度も、保存されている年度の申告書があれば自動（前期・前々期・3期前）
        for k, oc in enumerate(older or []):
            if k > 2 or not oc or not (oc.get("status") or {}).get("pdf"):
                continue
            hist[2 - k] = {**hist[2 - k], "income": float(oc.get("taxable_income") or 0) + float(oc.get("nol_deduction") or 0)}
            hist_auto[2 - k] = f"{oc.get('fy_end')} 終了年度の別表四"
    cls_in["history"] = hist
    cls = classify.decide(cls_in, ded_total, nol_next)
    tr.add(f"{p}:class", "会社区分（個社）", cls["final"], "判定の記録を参照", [f"{p}:temp:deductible_total"], unit="class")
    comps: list[dict]
    rec_in = cy.get("recover") or {}
    if tsg:
        gcls = int(ctx.get("nat_cls") or (group.get("tsg_class") or {}).get(year) or cls["final"])
        tr.add(f"{p}:class_nat", "会社区分（通算グループ・国税）", gcls,
               ctx.get("nat_cls_why") or "グループの設定（通算グループ全体で判定）", [], unit="class")
        comps = [
            {"key": "nat", "label": "国税（通算グループで判定）", "parts": ["nat"], "cls": gcls,
             "income": nat_income(rec_in)},
            {"key": "loc", "label": "地方税（個社で判定）", "parts": ["inh", "ent"], "cls": cls["final"],
             "income": rec_in.get("income")},
        ]
    else:
        comps = [{"key": "all", "label": "全税目", "parts": ["nat", "inh", "ent"], "cls": cls["final"],
                  "income": rec_in.get("income")}]
    horizon = int(rec_in.get("horizon") or 5)
    large = bool(cy["large"]) if cy.get("large") is not None else bool(company.get("large", True))

    # ---- 5. 回収可能性と繰延税金資産 -----------------------------------------
    def rate(name: str, parts: list[str], rset: dict | None = None) -> float:
        r = rset or rs[name]
        return sum(r[x] for x in parts)

    allocs = {}
    extra = taxable_extra(items)
    for c in comps:
        if c["key"] == "nat" and ctx.get("nat_alloc"):
            a = ctx["nat_alloc"]   # 通算グループ全体でスケジューリングした結果（consol._group_ctx）
        else:
            a = recover.allocate(
                c["cls"], [{"id": i["id"], "amount": i["amount"], "reversal": i["reversal"], "sched": i["sched"],
                            "label": i["label"]} for i in deductible],
                [{"id": n["id"], "amount": nol_basis(n, c["key"]), "years_left": n["years_left"],
                  "vintage_end": n["vintage_end"]} for n in nols],
                c["income"], horizon, large, extra)
        allocs[c["key"]] = a
        warnings += [w for w in a["warnings"] if w not in warnings]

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

    def part_rate(n: dict, part: str, rset: dict) -> float:
        # 住民税の控除対象額（法人税額基準）は、住民税（法人税割）の税率をそのままかける
        return rset["inh_tax"] if (part == "inh" and n["inh_tax"]) else rset[part]

    def nol_tax(n: dict, rset_near: dict, rset_far: dict) -> dict:
        out = {}
        for c in comps:
            basis = nol_basis(n, c["key"]) or 1
            used = allocs[c["key"]]["rec_nol"].get(n["id"], 0.0)
            used_y1 = allocs[c["key"]]["nol_y1"].get(n["id"], 0.0)
            rec_share, y1_share = used / basis, used_y1 / basis
            gross = rec = 0.0
            for part in c["parts"]:
                a = n["parts"][part]
                rn_, rf_ = part_rate(n, part, rset_near), part_rate(n, part, rset_far)
                gross += a * (y1_share * rn_ + (1 - y1_share) * rf_)
                rec += a * (y1_share * rn_ + (rec_share - y1_share) * rf_)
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
                # 翌期に回収できる解消額：翌期解消額 × スケジューリング表の1年目の充当率（充当率を使わない区分は翌期解消額のまま）
                tbl = allocs[ck].get("table") or []
                r1 = tbl[0]["ratio"] if tbl else 1.0
                rid1 = f"{p}:alloc:{ck}:ratio1"
                if rid1 not in tr.nodes:
                    tr.add(rid1, f"スケジューリング表1年目の充当率{sfx}", r1,
                           "課税所得の枠 ÷ 将来減算一時差異の解消額（枠が足りるときは1）" if tbl else "スケジューリング表を使わない区分のため1",
                           [], unit="ratio")
                if abs(v["rec_y1"] - v["y1"]) < 1e-6:
                    tr.add(ry1_id, f"回収可能額のうち翌期解消分{sfx}", v["rec_y1"], "{0}（翌期解消額の全額）", [y1_id])
                elif abs(v["rec_y1"] - v["y1"] * r1) < 1e-6:
                    tr.add(ry1_id, f"回収可能額のうち翌期解消分{sfx}", v["rec_y1"], "{0} × {1}", [y1_id, rid1])
                elif abs(v["rec_y1"]) < 1e-9:
                    tr.add(ry1_id, f"回収可能額のうち翌期解消分{sfx}", 0.0, "翌期に回収できる解消額なし（回収可能額：{0}）→ 0", [ra_id])
                else:
                    tr.add(ry1_id, f"回収可能額のうち翌期解消分{sfx}", v["rec_y1"], "回収可能額 {0} と翌期解消額 {1} の小さいほう", [ra_id, y1_id])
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
            rf_ids = [f"{p}:rate:far:inhabitant" if (x == "inh" and n["inh_tax"]) else rid("far", x) for x in c["parts"]]
            rn_ids = [f"{p}:rate:near:inhabitant" if (x == "inh" and n["inh_tax"]) else rid("near", x) for x in c["parts"]]
            share_id = f"{base}:{ck}:share"
            tr.add(share_id, f"回収可能な割合{sfx}", t[ck]["rec_share"],
                   "スケジューリングで控除できる欠損金 ÷ 欠損金（" + allocs[ck]["summary"] + "）",
                   [f"{p}:class" if ck != "nat" else f"{p}:class_nat"], unit="ratio")
            y1_id = f"{base}:{ck}:y1share"
            tr.add(y1_id, f"うち翌期に控除する割合{sfx}", t[ck]["y1_share"], "翌期に控除する欠損金 ÷ 欠損金（スケジューリング表の1年目）",
                   [share_id], unit="ratio")
            gid = f"{base}:{ck}:gross"
            # 繰延税金資産 ＝ Σ 欠損金 ×（翌期控除割合 × 翌期の税率 ＋（1 − 翌期控除割合）× 翌々期以降の税率）
            refs, f = [y1_id], []
            for k, x in enumerate(c["parts"]):
                i0 = len(refs)
                refs += [part_ids[k], rn_ids[k], rf_ids[k]]
                f.append("{%d} ×（{0} × {%d} ＋（1 − {0}）× {%d}）" % (i0, i0 + 1, i0 + 2))
            tr.add(gid, f"繰越欠損金（{n['vintage_end']}発生）の繰延税金資産{sfx}", t[ck]["gross"], " ＋ ".join(f), refs)
            rid_ = f"{base}:{ck}:rec"
            refs2, f2 = [y1_id, share_id], []
            for k, x in enumerate(c["parts"]):
                i0 = len(refs2)
                refs2 += [part_ids[k], rn_ids[k], rf_ids[k]]
                f2.append("{%d} ×（{0} × {%d} ＋（{1} − {0}）× {%d}）" % (i0, i0 + 1, i0 + 2))
            tr.add(rid_, f"うち回収可能額{sfx}", t[ck]["rec"], " ＋ ".join(f2), refs2)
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
    # 税目の部分ごとの純額（グループ通算では国税部分を通算グループ内で相殺して表示する）
    for c in comps:
        ck = c["key"]
        refs, f = [], []
        for it in items:
            if it["kind"] == "deductible":
                refs.append(f"{p}:item:{it['id']}:{ck}:rec")
                f.append(("＋ " if f else "") + "{%d}" % (len(refs) - 1))
            else:
                refs.append(f"{p}:item:{it['id']}:{ck}:gross")
                f.append("− {%d}" % (len(refs) - 1))
        for n in nols:
            refs.append(f"{p}:nolc:{n['id']}:{ck}:rec")
            f.append(("＋ " if f else "") + "{%d}" % (len(refs) - 1))
        val = sum((tr.get(r) if "rec" in r.rsplit(":", 1)[-1] else -tr.get(r)) for r in refs)
        T[f"net_{ck}"] = tr.add(f"{p}:net:{ck}", f"繰延税金資産の純額（{c['label']}）", val, " ".join(f) or "0（該当なし）", refs)
    oci_items = [i for i in items if i["side"] == "OCI"]
    oci_net = sum((i["rec"] if i["kind"] == "deductible" else -i["gross"]) for i in oci_items)
    T["net_oci"] = tr.add(f"{p}:net_oci", "うち純資産直入（その他の包括利益）の項目", oci_net,
                          " ＋ ".join(("{%d}" % k) if i["kind"] == "deductible" else ("−{%d}" % k) for k, i in enumerate(oci_items)) or "0（該当なし）",
                          [(f"{p}:item:{i['id']}:rec" if i["kind"] == "deductible" else i["gross_id"]) for i in oci_items])
    T["net_pl"] = tr.add(f"{p}:net_pl", "うち損益（法人税等調整額）に対応する純額", T["net"] - oci_net, "{0} − {1}", [f"{p}:net", f"{p}:net_oci"])
    T["va"] = T["va_temp"] + T["va_nol"]
    va_oci = sum(i["va"] for i in oci_items if i["kind"] == "deductible")
    oci_va_ids = [i["va_id"] for i in oci_items if i["kind"] == "deductible"]
    T["va_pl"] = tr.add(f"{p}:va_pl", "評価性引当額（損益に対応する分）", T["va"] - va_oci,
                        "{0} ＋ {1}" + "".join(" − {%d}" % (k + 2) for k in range(len(oci_va_ids))),
                        [f"{p}:va_temp", f"{p}:va_nol"] + oci_va_ids)

    # ---- 7. 税率変更の影響 ----------------------------------------------------
    def net_under(rn: dict, rf: dict) -> tuple[float, float, float]:
        """同じ一時差異・回収可能額に別の税率をあてはめた（純額, うち純資産直入, 評価性引当額（損益分））"""
        net = net_oci = va_pl = 0.0
        for it in items:
            t = item_tax(it, rn, rf, False)
            g = sum(v["gross"] for v in t.values())
            if it["kind"] == "deductible":
                r = sum(v["rec"] for v in t.values())
                net += r
                if it["side"] == "OCI":
                    net_oci += r
                else:
                    va_pl += g - r
            else:
                net -= g
                if it["side"] == "OCI":
                    net_oci -= g
        for n in nols:
            t = nol_tax(n, rn, rf)
            g, r = sum(v["gross"] for v in t.values()), sum(v["rec"] for v in t.values())
            net += r
            va_pl += g - r
        return net, net_oci, va_pl

    # 項目ごとの税率変更の影響（増減分析で使う）：同じ一時差異・回収可能額に改正前の税率をあてはめた額との差
    old_txt = f"同じ一時差異・回収可能額に改正前の税率（{old_label}）をあてはめて再計算"
    for it in items:
        t = item_tax(it, rs["old"], rs["old"], False)
        base = f"{p}:item:{it['id']}"
        g_old = sum(v["gross"] for v in t.values())
        tr.add(f"{base}:gross_old", f"{it['label']}（改正前の税率で計算）", g_old, old_txt, [f"{p}:rate:old:total"])
        tr.add(f"{base}:rc", f"{it['label']}の税率変更の影響", it["gross"] - g_old, "{0} − {1}", [it["gross_id"], f"{base}:gross_old"])
        if it["kind"] == "deductible":
            va_old = g_old - sum(v["rec"] for v in t.values())
            tr.add(f"{base}:va_old", f"{it['label']}の評価性引当額（改正前の税率で計算）", va_old, old_txt, [f"{p}:rate:old:total"])
            tr.add(f"{base}:va_rc", f"{it['label']}の評価性引当額の税率変更の影響", it["va"] - va_old, "{0} − {1}", [it["va_id"], f"{base}:va_old"])
    for n in nols:
        t = nol_tax(n, rs["old"], rs["old"])
        base = f"{p}:nolc:{n['id']}"
        g_old = sum(v["gross"] for v in t.values())
        va_old = g_old - sum(v["rec"] for v in t.values())
        tr.add(f"{base}:gross_old", f"繰越欠損金（{n['vintage_end']}発生）（改正前の税率で計算）", g_old, old_txt, [f"{p}:rate:old:total"])
        tr.add(f"{base}:rc", f"繰越欠損金（{n['vintage_end']}発生）の税率変更の影響", n["gross"] - g_old, "{0} − {1}", [n["gross_id"], f"{base}:gross_old"])
        tr.add(f"{base}:va_old", f"繰越欠損金（{n['vintage_end']}発生）の評価性引当額（改正前の税率で計算）", va_old, old_txt, [f"{p}:rate:old:total"])
        tr.add(f"{base}:va_rc", f"繰越欠損金（{n['vintage_end']}発生）の評価性引当額の税率変更の影響", n["va"] - va_old, "{0} − {1}", [n["va_id"], f"{base}:va_old"])

    net_old, net_old_oci, va_old_pl = net_under(rs["old"], rs["old"])
    tr.add(f"{p}:net_old", f"繰延税金資産の純額（{old_label}で計算）", net_old,
           "同じ一時差異・回収可能額に改正前の税率をあてはめて再計算", [f"{p}:rate:old:total"])
    T["rc_total"] = tr.add(f"{p}:rc_total", "税率変更による繰延税金資産（純額）の増減", T["net"] - net_old, "{0} − {1}", [f"{p}:net", f"{p}:net_old"])
    tr.add(f"{p}:net_old_oci", "（改正前の税率）うち純資産直入の項目", net_old_oci, "同上", [f"{p}:rate:old:total"])
    T["rc_oci"] = tr.add(f"{p}:rc_oci", "うちその他の包括利益（評価差額金等）への影響", oci_net - net_old_oci, "{0} − {1}", [f"{p}:net_oci", f"{p}:net_old_oci"])
    T["rc_pl"] = tr.add(f"{p}:rc_pl", "うち法人税等調整額への影響（増加は△）", T["rc_total"] - T["rc_oci"], "{0} − {1}", [f"{p}:rc_total", f"{p}:rc_oci"])
    T["va_old_pl"] = tr.add(f"{p}:va_old_pl", "評価性引当額（損益分・改正前の税率で計算）", va_old_pl, "改正前の税率で再計算", [f"{p}:rate:old:total"])
    # うち税法の改正によるもの（注記4）：同じ前提で、前期末までに成立した税法の税率との差
    if "old_law_near" in rs:
        nl, nlo, _ = net_under(rs["old_law_near"], rs["old_law"])
        law_refs = [f"{p}:rate:old_law_near:total", f"{p}:rate:old_law:total"]
        law_note = "同じ一時差異・回収可能額・税率の前提に、前期末までに成立した税法の税率（翌期・翌々期以降）をあてはめて再計算"
    else:
        nl, nlo = net_old, net_old_oci
        law_refs = [f"{p}:rate:old:total"]
        law_note = "手入力の税率のため、改正前の税率との差をすべて税法の改正によるものとする"
    tr.add(f"{p}:net_old_law", "繰延税金資産の純額（税法の改正前の税率で計算）", nl, law_note, law_refs)
    tr.add(f"{p}:net_old_law_oci", "（税法の改正前）うち純資産直入の項目", nlo, law_note, law_refs)
    T["rcl_total"] = tr.add(f"{p}:rcl_total", "うち税法の改正による繰延税金資産（純額）の増減", T["net"] - nl, "{0} − {1}", [f"{p}:net", f"{p}:net_old_law"])
    T["rcl_oci"] = tr.add(f"{p}:rcl_oci", "うち税法の改正によるその他の包括利益への影響", oci_net - nlo, "{0} − {1}", [f"{p}:net_oci", f"{p}:net_old_law_oci"])
    T["rcl_pl"] = tr.add(f"{p}:rcl_pl", "うち税法の改正による法人税等調整額への影響（増加は△）", T["rcl_total"] - T["rcl_oci"], "{0} − {1}", [f"{p}:rcl_total", f"{p}:rcl_oci"])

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
    pl = dict(cy.get("pl") or {})
    pc_items = cy.get("per_capita_items") or []
    for k, lbl in (("pbt", "税引前当期純利益"), ("current_tax", "法人税、住民税及び事業税"),
                   ("per_capita", "住民税均等割"), ("tax_credits", "税額控除")):
        if k == "per_capita" and pc_items:
            # 自治体ごとの均等割（地方税の申告書）の合計
            ids = []
            for it in pc_items:
                iid = f"{p}:pc:{it['id']}"
                tr.input(iid, it.get("label") or "均等割", float(it.get("amount") or 0), _src(cy, f"per_capita_items.{it['id']}.amount"))
                ids.append(iid)
            tr.sum(f"{p}:pl:per_capita", "住民税均等割（自治体ごとの合計）", ids)
            pl["per_capita"] = tr.get(f"{p}:pl:per_capita")
            continue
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
        if year != "pp":   # 前々期は期首残高の計算用のため、法人税等調整額は使わない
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
        tr.meta(tid, "income", sign * amt, in_id, f"{row.get('label')}（別表四・{'減算' if sign < 0 else '加算'}・社外流出）",
                t_cur, f"{company.get('name', code)}の法定実効税率", [t_cur_id], code)
        line = PERM_CATEGORY_LABELS.get(cat, "その他")
        perm_ids.setdefault(line, []).append(tid)
    for line, ids in perm_ids.items():
        tr.sum(f"{p}:rec:{line}", line, ids)
    tr.add(f"{p}:rec:均等割", "住民税均等割", float(pl.get("per_capita") or 0), "{0}", [f"{p}:pl:per_capita"])
    tr.meta(f"{p}:rec:均等割", "tax", float(pl.get("per_capita") or 0), f"{p}:pl:per_capita", "住民税均等割額（地方税の申告書）", 1.0, "税額のため100%", [], code)
    tr.add(f"{p}:rec:税額控除", "税額控除", -float(pl.get("tax_credits") or 0), "−{0}", [f"{p}:pl:tax_credits"])
    tr.meta(f"{p}:rec:税額控除", "tax", -float(pl.get("tax_credits") or 0), f"{p}:pl:tax_credits", "法人税額の特別控除額（別表一）", 1.0, "税額のため100%", [], code)
    if op_va is not None:
        tr.add(f"{p}:rec:評価性引当額", "評価性引当額の増減", T["va_old_pl"] - float(op_va), "{0} − {1}（税率変更の影響を除く）",
               [f"{p}:va_old_pl", f"{p}:open_va_pl"])
        tr.meta(f"{p}:rec:評価性引当額", "tax", T["va_old_pl"] - float(op_va), f"{p}:rec:評価性引当額",
                "評価性引当額（損益分）の期末 − 期首（税率変更の影響を除く）", 1.0, "税額のため100%", [], code)
    tr.add(f"{p}:rec:税率変更", "税率変更による期末繰延税金資産の修正", -T["rc_pl"], "−{0}", [f"{p}:rc_pl"])
    tr.meta(f"{p}:rec:税率変更", "tax", -T["rc_pl"], f"{p}:rc_pl", "税率変更による繰延税金資産（損益分）の修正額（減少は＋）", 1.0, "税額のため100%", [], code)
    # 会社単位の税率差異の「基準」の行：税引前当期純利益 × 当期の法定実効税率
    tr.add(f"{p}:rec:base", "税引前当期純利益 × 当期の法定実効税率", float(pl.get("pbt") or 0) * t_cur, "{0} × {1}", [f"{p}:pl:pbt", t_cur_id])
    tax_total_refs = [f"{p}:pl:current_tax"] + ([deferred_id] if deferred_id else [])
    T["tax_total"] = tr.add(f"{p}:tax_total", "法人税等合計", float(pl.get("current_tax") or 0) + T["deferred"],
                            " ＋ ".join("{%d}" % k for k in range(len(tax_total_refs))), tax_total_refs)

    return {
        "p": p, "code": code, "year": year, "rates": rs, "raw_rates": raw, "gaikei": gaikei_flags, "old_label": old_label, "profile_mode": profile["mode"],
        "items": items, "nols": nols, "totals": T, "classification": cls,
        "comps": [{k: c[k] for k in ("key", "label", "cls")} for c in comps],
        "alloc": {k: {"table": a["table"], "summary": a["summary"]} for k, a in allocs.items()},
        "rec_detail": _company_rec(tr, p, list(perm_ids.keys()), op_va is not None),
        "perm_lines": list(perm_ids.keys()), "hist_auto": hist_auto, "hist_used": [h.get("income") for h in hist], "has_open_va": op_va is not None,
        "warnings": warnings, "tsg": tsg, "deferred_id": deferred_id, "t_cur": t_cur,
    }
