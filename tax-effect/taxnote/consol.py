"""連結の集計と注記の作成

  1. 繰延税金資産及び繰延税金負債の発生の主な原因別の内訳
  2. 税務上の繰越欠損金及びその繰延税金資産の繰越期限別の金額
  3. 法定実効税率と税効果会計適用後の法人税等の負担率との差異の原因（税率差異）
  4. 法人税等の税率の変更による繰延税金資産及び繰延税金負債の金額の修正
  5. 各社の法定実効税率

注記のセルもすべて Trace のノードにし、会社別 → 項目別 → 申告書の該当箇所までたどれる。
"""
from __future__ import annotations

from . import classify, consol_items, recover, taxlaw
from .recdetail import _pct_node, detail_rows, line_kind
from .company import BUCKETS, compute_cy, nat_income, parse_nols, parse_temp, taxable_extra
from .masters import DTA_NOTE_ITEMS, DTL_NOTE_ITEMS
from .models import YEARS
from .trace import Trace

STD_REC_ORDER = [
    "交際費等永久に損金に算入されない項目", "受取配当金等永久に益金に算入されない項目", "住民税均等割",
    "評価性引当額の増減", "連結子会社との税率差異", "税率変更による期末繰延税金資産の減額修正",
    "のれん償却額", "持分法による投資損益", "受取配当金の連結消去", "子会社の留保利益", "税額控除",
]


CHAIN = ("pp", "prior", "cur")  # 前々期（期首残高の計算用）→ 前期 → 当期


def _group_ctx(y: str, companies: list[dict], state: dict, group: dict, tr: Trace) -> dict:
    """グループ単位で決める値：通算グループの基準法人税額の見込み合計（防衛特別法人税の判定用）"""
    out: dict = {}
    tsg = [c for c in companies if c.get("tsg") and not c.get("foreign") and state["cy"].get(c["code"], {}).get(y)]
    if not tsg:
        return out
    # 通算グループの中小法人の判定：中小法人でない通算法人が1社でもあれば、全社が法人税の軽減税率の対象外（法人税法66条）
    not_small = [c["code"] for c in tsg if not {**taxlaw.default_profile(), **(state["cy"][c["code"]][y].get("profile") or {})}.get("small_corp")]
    if not_small:
        for c in tsg:
            if c["code"] not in not_small:
                out.setdefault(c["code"], {"group_base": {}, "group_base_ids": {}})["small_override"] = (
                    f"通算グループに中小法人でない通算法人（{'・'.join(not_small)}）があるため、法人税の軽減税率は使わない")
    for name in ("current", "near", "far"):
        ids = []
        # 中小通算法人の軽減対象所得金額：800万円 × 各社の所得 ÷ 通算グループの所得の合計（所得のある会社）
        incs = {}
        for c in tsg:
            cy = state["cy"][c["code"]][y]
            incs[c["code"]] = taxlaw.expected_incomes(cy, {**taxlaw.default_profile(), **(cy.get("profile") or {})})[name]
        pos_total = sum(v for v in incs.values() if v > 0)
        for c in tsg:
            cy = state["cy"][c["code"]][y]
            pf = {**taxlaw.default_profile(), **(cy.get("profile") or {})}
            inc = taxlaw.expected_incomes(cy, pf)[name]
            st = taxlaw.fy_starts(cy.get("fy_start") or "2026-04-01")[name]
            nm = taxlaw.national_master(group)
            cut = cy.get("fy_end") or st
            full = (taxlaw.law_value("corp", st, cut, nm) or {}).get("value", 0.0)
            sm = taxlaw.small_rate_row(st, cut, nm, True, inc)[0] if (pf.get("small_corp") and not not_small) else None
            limit = taxlaw.SMALL_CORP_LIMIT * (inc / pos_total) if (inc > 0 and pos_total > 0) else 0.0
            out.setdefault(c["code"], {"group_base": {}, "group_base_ids": {}}).setdefault("small_limit", {})[name] = limit
            if inc >= 0:
                base = taxlaw.corp_tax_amount(inc, full, bool(sm), sm["value"] if sm else None, limit)
                txt = (f"見込所得 {inc:,.0f}円（軽減対象所得金額 {limit:,.0f}円まで {sm['value'] * 100:g}%・超える部分 {full * 100:g}%）" if sm
                       else f"見込所得 {inc:,.0f}円 × 法人税率 {full * 100:g}%")
            else:
                # 損益通算：欠損の見込みは他社の所得から差し引く（負の値のまま合計する）
                base = inc * full
                txt = f"欠損の見込み {inc:,.0f}円 × 法人税率 {full * 100:g}%（負の値で損益通算）"
            nid = f"G:{y}:defbase:{name}:{c['code']}"
            inc_id = f"{c['code']}:{y}:income:{name}"
            auto = pf.get("mode") == "auto" and not c.get("foreign")
            tr.add(nid, f"{c['code']} 基準法人税額の見込み（{name}）", base, txt + ("　見込所得：{0}" if auto else ""), [inc_id] if auto else [])
            ids.append(nid)
        gid = f"G:{y}:defbase:{name}"
        tot = tr.sum(gid, f"通算グループの基準法人税額の見込み合計（{name}）", ids)
        for c in tsg:
            d = out.setdefault(c["code"], {"group_base": {}, "group_base_ids": {}})
            d["group_base"][name] = max(tot, 0)
            d["group_base_ids"][name] = gid

    # 国税部分の回収可能性：通算グループ全体でスケジューリング
    items, nols, income, extra, large, own_cls = [], [], {}, {}, {}, {}
    for c in tsg:
        cy = state["cy"][c["code"]][y]
        temps = parse_temp(cy)
        ns, _ = parse_nols(cy)
        items += [{**it, "owner": c["code"]} for it in temps if it["kind"] == "deductible"]
        nols += [{"id": n["id"], "amount": n["parts"]["nat"], "years_left": n["years_left"], "vintage_end": n["vintage_end"],
                  "owner": c["code"], "specific": n["specific"]} for n in ns if n["parts"]["nat"] > 0]
        rec_in = cy.get("recover") or {}
        income[c["code"]] = nat_income(rec_in)
        extra[c["code"]] = taxable_extra(temps)
        large[c["code"]] = bool(cy["large"]) if cy.get("large") is not None else bool(c.get("large", True))
        cl = cy.get("classification") or {}
        own_cls[c["code"]] = int(cl.get("override") or classify.decide(
            {**cl, "history": (cl.get("history") or [{}] * 4)[:3] + [{"income": float(cy.get("taxable_income") or 0) + float(cy.get("nol_deduction") or 0)}]},
            sum(it["amount"] for it in temps if it["kind"] == "deductible"), sum(n["amount"] for n in ns if n["years_left"] == 1))["final"])
    set_cls = (group.get("tsg_class") or {}).get(y)
    if set_cls:
        ncls, why = int(set_cls), "設定画面の「通算グループの会社区分（国税）」"
    else:
        ncls = max(own_cls.values())
        why = ("設定が未入力のため、通算法人の会社区分のうち最も保守的な区分（"
               + "、".join(f"{k} 分類{v}" for k, v in own_cls.items()) + "）")
    alloc = recover.allocate(ncls, items, nols, income, int(group.get("tsg_horizon") or 5), large, extra, group=True)
    for c in tsg:
        out[c["code"]].update({"nat_alloc": alloc, "nat_cls": ncls, "nat_cls_why": why})
    out["_group"] = {"members": [c["code"] for c in tsg], "cls": ncls, "why": why, "table": alloc["table"],
                     "summary": alloc["summary"], "warnings": alloc["warnings"]}
    return out


def _sign_of(b: dict, tr: Trace) -> int:
    v = tr.nodes[b["node"]]["value"]
    return -1 if v and abs(b["value"] + v) < abs(b["value"] - v) else 1


def _merge_small_rows(notes: dict, group: dict, tr: Trace) -> None:
    """重要性の基準（繰延税金資産小計・繰延税金負債合計に対する割合）未満の行を「その他」にまとめる。
    両年度とも基準未満の行だけをまとめる（年度で行がずれないように）"""
    th = float(group.get("note_materiality") or 0)
    if th <= 0:
        return
    for key, total_key, prefix in (("dta_rows", "dta_sub", "dta"), ("dtl_rows", "dtl_total", "dtl")):
        small = None
        for y in YEARS:
            b = notes[y]["breakdown"]
            tot = abs(tr.get(b[total_key])) or 1
            s = {x["label"] for x in b[key] if x["label"] != "その他" and abs(x["value"]) < th * tot}
            small = s if small is None else small & s
        if not small:
            continue
        for y in YEARS:
            b = notes[y]["breakdown"]
            P = f"C:{y}"
            keep = [x for x in b[key] if x["label"] not in small and x["label"] != "その他"]
            merge = [x for x in b[key] if x["label"] in small or x["label"] == "その他"]
            contribs = [(bb["node"], bb["company"], f"{x['label']}：{bb['label']}", _sign_of(bb, tr)) for x in merge for bb in x["by"]]
            cell = _cell(tr, f"{P}:{prefix}:その他（集約）", "その他", contribs)
            cell["merged"] = sorted(small)
            tr.nodes[cell["id"]]["note"] = (f"重要性の基準（{'繰延税金資産小計' if prefix == 'dta' else '繰延税金負債合計'}の {th * 100:g}%）"
                                            f"未満の項目をまとめた：" + "、".join(sorted(small)))
            b[key] = keep + [cell]
            # 小計・合計のノードも、表示する行を参照するように付け替える（値は変わらない）
            if prefix == "dta":
                ids = [x["id"] for x in b[key]] + [b["nol"]["id"]]
            else:
                ids = [x["id"] for x in b[key]]
            old = tr.get(b[total_key])
            tr.sum(b[total_key], tr.nodes[b[total_key]]["label"], ids)
            assert abs(tr.get(b[total_key]) - old) < 1e-6


def _display(b: dict, group: dict, tr: Trace) -> dict:
    """注記の表示額（単位・端数処理）。rounding_adjust のときは各行を小計・合計に合わせて最も大きい行で調整する"""
    unit = 1_000_000 if group.get("unit") == "million" else 1000

    def r(v: float) -> int:
        x = round(v, 6) / unit
        if group.get("rounding", "floor") == "round":
            return int(round(x))
        return int(x) if x >= 0 else -int(-x)

    out: dict = {}
    blocks = [(b["dta_rows"] + [b["nol"]], b["dta_sub"]), ([b["va_nol"], b["va_temp"]], b["va_sub"]), (b["dtl_rows"], b["dtl_total"])]
    adjust = bool(group.get("rounding_adjust"))
    for rows, tot in blocks:
        for x in rows:
            out[x["id"]] = {"shown": r(x["value"]), "adj": 0}
        out[tot] = {"shown": r(tr.get(tot)), "adj": 0}
        if adjust and rows:
            diff = out[tot]["shown"] - sum(out[x["id"]]["shown"] for x in rows)
            if diff:
                big = max(rows, key=lambda x: abs(x["value"]))
                out[big["id"]]["shown"] += diff
                out[big["id"]]["adj"] = diff
    if adjust:
        out[b["dta_total"]] = {"shown": out[b["dta_sub"]]["shown"] + out[b["va_sub"]]["shown"], "adj": 0, "sum": True}
        out[b["net"]] = {"shown": out[b["dta_total"]]["shown"] - out[b["dtl_total"]]["shown"], "adj": 0, "sum": True}
    else:
        out[b["dta_total"]] = {"shown": r(tr.get(b["dta_total"])), "adj": 0}
        out[b["net"]] = {"shown": r(tr.get(b["net"])), "adj": 0}
    for k in ("bs_dta", "bs_dtl"):
        out[b[k]] = {"shown": r(tr.get(b[k])), "adj": 0}
    return out


def _va_change(y: str, companies: list[dict], results: dict, journals: list[dict], tr: Trace) -> dict:
    """評価性引当額の変動（前年度末との差）を会社別・種類別に出す（「主な内容」の文案用）"""
    prev = {"cur": "prior", "prior": "pp"}[y]
    rows = []
    for c in companies:
        r, rp = results[c["code"]].get(y), results[c["code"]].get(prev)
        if not r:
            continue
        for kind, label in (("va_nol", "税務上の繰越欠損金"), ("va_temp", "将来減算一時差異等")):
            nid = f"C:{y}:vachg:{c['code']}:{kind}"
            refs = [f"{r['p']}:{kind}"] + ([f"{rp['p']}:{kind}"] if rp else [])
            val = tr.get(refs[0]) - (tr.get(refs[1]) if rp else 0)
            tr.add(nid, f"{c['code']} {label}に係る評価性引当額の増減", val, "{0} − {1}" if rp else "{0}（前年度のデータなし）", refs)
            rows.append({"id": nid, "company": c["code"], "name": c["name"], "kind": label, "value": val, "has_prev": bool(rp)})
    jv = [f"J:{y}:{ln['row']}" for ln in journals if ln["year"] == y and ln["note_item"] == "評価性引当額"]
    total_refs = [x["id"] for x in rows]
    tid = f"C:{y}:vachg"
    tr.sum(tid, "評価性引当額の増減（各社の合計）", total_refs,
           note="連結仕訳の評価性引当額は含まない" if jv else None)
    rows.sort(key=lambda x: -abs(x["value"]))
    return {"total": tid, "rows": rows}


def journal_side(ln: dict) -> tuple[str, str]:
    """連結仕訳の繰延税金資産・負債の行を、注記のどこに入れるか（"va"／"dtl"／"dta", 注記項目）。Excel出力と共通"""
    ni = ln.get("note_item") or "その他"
    if ln.get("side"):   # 連結特有の項目（自動計算）は行を作るときに決めている
        return ln["side"], ni
    if ni == "評価性引当額":
        return "va", ni
    if (ni in DTL_NOTE_ITEMS and ni != "その他") or (ni == "その他" and ln["acct_type"] == "繰延税金負債"):
        return "dtl", ni
    return "dta", ni


def _jid(year: str, ln: dict) -> str:
    return f"J:{year}:{ln['row']}"


def _jl(ln: dict) -> str:
    """連結仕訳の行の見出し（自動計算の行は「連結特有の項目」）"""
    if ln.get("auto"):
        return f"連結特有の項目（自動計算）{ln.get('memo') or ''}"
    return f"連結仕訳 {ln['row']}行目 {ln['category']}"


def compute_all(state: dict) -> dict:
    group = state["group"]
    companies = sorted(state["companies"], key=lambda c: (not c.get("is_parent"), c.get("order", 0), c["code"]))
    tr = Trace()
    results: dict[str, dict[str, dict]] = {}
    ctx = {y: _group_ctx(y, companies, state, group, tr) for y in CHAIN}
    for c in companies:
        code = c["code"]
        cys = state["cy"].get(code, {})
        results[code] = {}
        archives = [cys[k] for k in sorted((k for k in cys if k.startswith("arch:")), reverse=True)]
        prev_cy, prev_res = None, None
        for y in CHAIN:
            cy = cys.get(y)
            if not cy:
                prev_cy, prev_res = None, None
                continue
            idx = CHAIN.index(y)
            older = [cys.get(CHAIN[i]) for i in range(idx - 1, -1, -1)] + archives
            res = compute_cy(code, y, c, cy, prev_cy, prev_res, group, tr, ctx[y].get(code), older)
            results[code][y] = res
            prev_cy, prev_res = cy, res

    parent = next((c for c in companies if c.get("is_parent")), companies[0] if companies else None)
    journals = state.get("journals") or []
    for ln in journals:
        tr.input(_jid(ln["year"], ln), f"連結仕訳 {ln.get('no') or ''} {ln['account']}（{ln['category']}）",
                 ln["debit"] - ln["credit"],
                 {"type": "journal", "file": ln.get("file"), "row": ln["row"], "sheet": ln.get("sheet"),
                  "text": f"借方 {ln['debit']:,.0f}／貸方 {ln['credit']:,.0f}　{ln.get('memo') or ''}"})
    # 連結特有の項目（未実現利益・子会社の留保利益）の税効果を自動計算し、連結仕訳と同じ形の行にする
    auto_lines, auto_warn = consol_items.build(state.get("consol_items"), state, results, parent, tr, journals)
    journals = journals + auto_lines
    notes = {y: _notes_for_year(y, companies, results, journals, parent, group, tr) for y in YEARS}
    for y in YEARS:
        notes[y]["warnings"] += [{"company": "連結", "text": w} for w in auto_warn.get(y, [])]
    _merge_small_rows(notes, group, tr)
    for y in YEARS:
        notes[y]["display"] = _display(notes[y]["breakdown"], group, tr)
        notes[y]["va_change"] = _va_change(y, companies, results, journals, tr)
    notes["cur"]["movement"] = _movement(companies, results, journals, notes, tr)
    groups = {y: ctx[y].get("_group") for y in CHAIN if ctx[y].get("_group")}
    return {"trace": tr.nodes, "results": results, "notes": notes, "tsg_groups": groups,
            "auto_lines": auto_lines,
            "companies": [{k: c.get(k) for k in ("code", "name", "is_parent", "tsg", "foreign")} for c in companies]}


def _lin(tr: Trace, id: str, label: str, terms: list[tuple[str, int]], note: str | None = None) -> str:
    """符号つきの足し算のノード（terms：(ノードID, ±1)）。存在しないノードは除く"""
    terms = [(i, sg) for i, sg in terms if i in tr.nodes]
    f = []
    for k, (_, sg) in enumerate(terms):
        f.append(("− " if sg < 0 else ("＋ " if k else "")) + "{%d}" % k)
    tr.add(id, label, sum(sg * tr.get(i) for i, sg in terms), " ".join(f) if f else "0（該当なし）", [i for i, _ in terms], note=note)
    return id


def _movement(companies: list[dict], results: dict, journals: list[dict], notes: dict, tr: Trace) -> dict | None:
    """繰延税金資産・負債の増減分析（前期末 → 当期末）

    行ごとに：前期末 ＋ 税率変更 ＋ 連結仕訳・連結特有の項目の増減 ＋ 一時差異等の増減（発生・解消・回収可能性の見直し） ＝ 当期末
      税率変更：当期末の一時差異等に、当期の税率と改正前の税率をそれぞれあてはめた差（項目ごと・会社ごと）
      一時差異等の増減：残り（当期末 − 前期末 − 税率変更 − 連結仕訳の増減）
    下の段で、純額の増減を「法人税等調整額」「その他の包括利益」「その他」に分ける。
    """
    if not notes.get("prior") or not notes.get("cur"):
        return None
    P, Q = "C:cur", "C:prior"
    M = "C:cur:mv"
    cur = [(c, results[c["code"]]["cur"]) for c in companies if "cur" in results[c["code"]]]
    jl = {y: [ln for ln in journals if ln["year"] == y and ln["acct_type"] in ("繰延税金資産", "繰延税金負債")] for y in ("prior", "cur")}

    def jterms(pred, sign: int) -> list[tuple[str, int]]:
        out = []
        for y, sg in (("cur", 1), ("prior", -1)):
            for ln in jl[y]:
                side, ni = journal_side(ln)
                if pred(side, ni):
                    out.append((_jid(y, ln), sg * sign))
        return out

    rows: list[dict] = []

    def row(key: str, label: str, section: str, open_id: str, close_id: str, rate_terms, j_terms) -> None:
        b = f"{M}:{key}"
        o = _lin(tr, f"{b}:open", f"{label}（前期末）", [(open_id, 1)])
        c = _lin(tr, f"{b}:close", f"{label}（当期末）", [(close_id, 1)])
        r = _lin(tr, f"{b}:rate", f"{label}の税率変更による増減", rate_terms)
        j = _lin(tr, f"{b}:journal", f"{label}の連結仕訳・連結特有の項目の増減（当期末 − 前期末）", j_terms)
        ch = tr.add(f"{b}:change", f"{label}の一時差異等の増減（発生・解消・回収可能性の見直し）",
                    tr.get(c) - tr.get(o) - tr.get(r) - tr.get(j), "{0} − {1} − {2} − {3}", [c, o, r, j],
                    note="当期末 − 前期末 − 税率変更 − 連結仕訳の増減")
        rows.append({"key": key, "label": label, "section": section, "open": o, "rate": r, "journal": j,
                     "change": f"{b}:change", "close": c, "zero": all(abs(tr.get(x)) < 0.5 for x in (o, c, r, j, f"{b}:change"))})
        del ch

    def items_rc(kind: str, ni: str) -> list[tuple[str, int]]:
        return [(f"{r['p']}:item:{i['id']}:rc", 1) for _, r in cur for i in r["items"] if i["kind"] == kind and i["note_item"] == ni]

    labels = lambda side: [x["label"] for x in notes["prior"]["breakdown"][f"{side}_rows"]] + \
        [x["label"] for x in notes["cur"]["breakdown"][f"{side}_rows"]]  # noqa: E731
    seen = []
    for ni in labels("dta"):
        if ni in seen:
            continue
        seen.append(ni)
        row(f"dta:{ni}", ni, "dta", f"{Q}:dta:{ni}", f"{P}:dta:{ni}", items_rc("deductible", ni),
            jterms(lambda sd, n, ni=ni: sd == "dta" and n == ni, 1))
    row("dta:nol", "税務上の繰越欠損金", "dta", f"{Q}:dta:nol", f"{P}:dta:nol",
        [(f"{r['p']}:nolc:{n['id']}:rc", 1) for _, r in cur for n in r["nols"]], [])
    row("va_nol", "税務上の繰越欠損金に係る評価性引当額", "va", f"{Q}:va_nol", f"{P}:va_nol",
        [(f"{r['p']}:nolc:{n['id']}:va_rc", -1) for _, r in cur for n in r["nols"]], [])
    row("va_temp", "将来減算一時差異等の合計に係る評価性引当額", "va", f"{Q}:va_temp", f"{P}:va_temp",
        [(f"{r['p']}:item:{i['id']}:va_rc", -1) for _, r in cur for i in r["items"] if i["kind"] == "deductible"],
        jterms(lambda sd, n: sd == "va", 1))
    seen = []
    for ni in labels("dtl"):
        if ni in seen:
            continue
        seen.append(ni)
        row(f"dtl:{ni}", ni, "dtl", f"{Q}:dtl:{ni}", f"{P}:dtl:{ni}", items_rc("taxable", ni),
            jterms(lambda sd, n, ni=ni: sd == "dtl" and n == ni, -1))
    # 合計：繰延税金資産（評価性引当額控除後）・繰延税金負債・純額
    totals = {}
    for key, label, secs in (("dta", "繰延税金資産合計", ("dta", "va")), ("dtl", "繰延税金負債合計", ("dtl",))):
        rs_ = [r for r in rows if r["section"] in secs]
        totals[key] = {col: _lin(tr, f"{M}:{key}_total:{col}", f"{label}（{name}）", [(r[col], 1) for r in rs_])
                       for col, name in (("open", "前期末"), ("rate", "税率変更"), ("journal", "連結仕訳の増減"), ("change", "一時差異等の増減"), ("close", "当期末"))}
    totals["net"] = {col: _lin(tr, f"{M}:net:{col}", f"繰延税金資産（負債）の純額（{col}）", [(totals["dta"][col], 1), (totals["dtl"][col], -1)])
                     for col in ("open", "rate", "journal", "change", "close")}
    # 純額の増減の内訳：法人税等調整額・その他の包括利益・その他
    dnet = _lin(tr, f"{M}:recon:dnet", "純額の増減（当期末 − 前期末）", [(totals["net"]["close"], 1), (totals["net"]["open"], -1)])
    pl_terms = [(r["deferred_id"], -1) for _, r in cur if r.get("deferred_id")]
    pl_terms += [(_jid("cur", ln), -1) for ln in journals if ln["year"] == "cur" and ln["acct_type"] == "法人税等調整額"]
    pl = _lin(tr, f"{M}:recon:pl", "法人税等調整額による増減（法人税等調整額の符号を反転）", pl_terms,
              note="各社の法人税等調整額と、連結仕訳・連結特有の項目の法人税等調整額（借方 − 貸方）")
    oci_terms = []
    for c, r in cur:
        oci_terms.append((f"{r['p']}:net_oci", 1))
        rp = results[c["code"]].get("prior")
        if rp:
            oci_terms.append((f"{rp['p']}:net_oci", -1))
    oci = _lin(tr, f"{M}:recon:oci", "その他の包括利益（評価差額金等）に係る増減", oci_terms)
    other = tr.add(f"{M}:recon:other", "その他（開始仕訳・新規連結・在外子会社の換算差額など）",
                   tr.get(dnet) - tr.get(pl) - tr.get(oci), "{0} − {1} − {2}", [dnet, pl, oci])
    del other
    return {"rows": rows, "totals": totals,
            "recon": {"dnet": dnet, "pl": pl, "oci": oci, "other": f"{M}:recon:other"}}


def _cell(tr: Trace, id: str, label: str, contribs: list[tuple], sign: int = 1) -> dict:
    """contribs: (ノードID, 会社コード, 見出し[, 符号])。ノードの値 × 符号 の合計"""
    cs = [(c[0], c[1], c[2], c[3] if len(c) > 3 else sign) for c in contribs if c[0] in tr.nodes]
    refs = [c[0] for c in cs]
    val = sum(c[3] * tr.nodes[c[0]]["value"] for c in cs)
    parts = []
    for k, c in enumerate(cs):
        parts.append(("− " if c[3] < 0 else ("＋ " if k else "")) + "{%d}" % k)
    f = " ".join(parts) if parts else "0（該当なし）"
    tr.add(id, label, val, f, refs)
    return {"id": id, "label": label, "value": val,
            "by": [{"node": c[0], "company": c[1], "label": c[2], "value": c[3] * tr.nodes[c[0]]["value"]} for c in cs]}


def _notes_for_year(y, companies, results, journals, parent, group, tr: Trace) -> dict:
    P = f"C:{y}"
    res = [(c, results[c["code"]][y]) for c in companies if y in results[c["code"]]]
    jl = [ln for ln in journals if ln["year"] == y]
    warnings = []
    for c, r in res:
        for w in r["warnings"]:
            warnings.append({"company": c["code"], "text": w})

    # ---- 1. 内訳 ---------------------------------------------------------------
    dta_rows, dtl_rows = [], []
    j_dta: dict[str, list] = {}
    j_dtl: dict[str, list] = {}
    j_va: list = []
    for ln in jl:
        if ln["acct_type"] not in ("繰延税金資産", "繰延税金負債"):
            continue
        side, ni = journal_side(ln)
        ent = (_jid(y, ln), ln["company"] or "連結", _jl(ln))
        if side == "va":
            j_va.append(ent)
        elif side == "dtl":
            j_dtl.setdefault(ni, []).append(ent)
        else:
            j_dta.setdefault(ni, []).append(ent)
    dta_items = list(DTA_NOTE_ITEMS)
    for ni in list(j_dta) + [i["note_item"] for _, r in res for i in r["items"] if i["kind"] == "deductible"]:
        if ni not in dta_items:
            dta_items.insert(len(dta_items) - 1, ni)
    for ni in dta_items:
        contribs = [(i["gross_id"], c["code"], i["label"]) for c, r in res for i in r["items"]
                    if i["kind"] == "deductible" and i["note_item"] == ni]
        contribs += j_dta.get(ni, [])
        cell = _cell(tr, f"{P}:dta:{ni}", ni, contribs)
        if contribs:
            dta_rows.append(cell)
    nol_cell = _cell(tr, f"{P}:dta:nol", "税務上の繰越欠損金（注）",
                     [(n["gross_id"], c["code"], f"{n['vintage_end']}発生") for c, r in res for n in r["nols"]])
    dta_sub_refs = [x["id"] for x in dta_rows] + [nol_cell["id"]]
    tr.sum(f"{P}:dta_sub", "繰延税金資産小計", dta_sub_refs)
    va_nol = _cell(tr, f"{P}:va_nol", "税務上の繰越欠損金に係る評価性引当額（注）",
                   [(f"{r['p']}:va_nol", c["code"], c["name"]) for c, r in res], sign=-1)
    va_temp = _cell(tr, f"{P}:va_temp", "将来減算一時差異等の合計に係る評価性引当額",
                    [(f"{r['p']}:va_temp", c["code"], c["name"], -1) for c, r in res] + [(*e, 1) for e in j_va])
    tr.sum(f"{P}:va_sub", "評価性引当額小計", [f"{P}:va_nol", f"{P}:va_temp"])
    tr.sum(f"{P}:dta_total", "繰延税金資産合計", [f"{P}:dta_sub", f"{P}:va_sub"])
    dtl_items = list(DTL_NOTE_ITEMS)
    for ni in list(j_dtl) + [i["note_item"] for _, r in res for i in r["items"] if i["kind"] == "taxable"]:
        if ni not in dtl_items:
            dtl_items.insert(len(dtl_items) - 1, ni)
    for ni in dtl_items:
        contribs = [(i["gross_id"], c["code"], i["label"]) for c, r in res for i in r["items"]
                    if i["kind"] == "taxable" and i["note_item"] == ni]
        # 連結仕訳は借方 − 貸方（資産の増加が正）なので、負債の行では符号を反転して足す
        jc = j_dtl.get(ni, [])
        cell = _cell(tr, f"{P}:dtl:{ni}", ni, [(*e, 1) for e in contribs] + [(*e, -1) for e in jc])
        if contribs or jc:
            dtl_rows.append(cell)
    tr.sum(f"{P}:dtl_total", "繰延税金負債合計", [x["id"] for x in dtl_rows])
    tr.add(f"{P}:net", "繰延税金資産（負債）の純額", tr.get(f"{P}:dta_total") - tr.get(f"{P}:dtl_total"), "{0} − {1}",
           [f"{P}:dta_total", f"{P}:dtl_total"])

    # 連結貸借対照表の表示：納税主体ごとに相殺する
    #   グループ通算制度の会社：国税部分は通算グループ内で相殺、地方税部分は会社ごと（実務対応報告第42号）
    #   それ以外の会社：会社ごと。連結仕訳の繰延税金資産・負債は会社コードの会社に含める
    bs_asset, bs_liab = [], []
    jnet: dict[str, list] = {}
    for ln in jl:
        if ln["acct_type"] in ("繰延税金資産", "繰延税金負債"):
            jnet.setdefault(ln["company"] or "連結", []).append(_jid(y, ln))
    tsg_res = [(c, r) for c, r in res if r["tsg"]]
    if tsg_res:
        refs = [f"{r['p']}:net:nat" for _, r in tsg_res]
        nid = f"{P}:bsnet:通算グループ"
        tr.add(nid, "通算グループの繰延税金資産（負債）純額（国税部分）", sum(tr.get(x) for x in refs),
               " ＋ ".join("{%d}" % k for k in range(len(refs))), refs)
        (bs_asset if tr.get(nid) >= 0 else bs_liab).append((nid, "通算G", "通算グループ（国税）"))
    codes = [c["code"] for c, _ in res] + [k for k in jnet if k not in [c["code"] for c, _ in res]]
    for code in codes:
        r = next((rr for cc, rr in res if cc["code"] == code), None)
        own = ([f"{r['p']}:net:loc"] if r["tsg"] else [f"{r['p']}:net"]) if r else []
        refs = own + jnet.get(code, [])
        nid = f"{P}:bsnet:{code}"
        tr.add(nid, f"{code} の繰延税金資産（負債）純額" + ("（地方税部分）" if r and r["tsg"] else "") + "（連結仕訳を含む）",
               sum(tr.nodes[x]["value"] for x in refs), " ＋ ".join("{%d}" % k for k in range(len(refs))), refs)
        (bs_asset if tr.get(nid) >= 0 else bs_liab).append((nid, code, code))
    _cell(tr, f"{P}:bs_dta", "連結貸借対照表の繰延税金資産", bs_asset)
    _cell(tr, f"{P}:bs_dtl", "連結貸借対照表の繰延税金負債", bs_liab, sign=-1)

    breakdown = {
        "dta_rows": dta_rows, "nol": nol_cell, "dta_sub": f"{P}:dta_sub", "va_nol": va_nol, "va_temp": va_temp,
        "va_sub": f"{P}:va_sub", "dta_total": f"{P}:dta_total", "dtl_rows": dtl_rows, "dtl_total": f"{P}:dtl_total",
        "net": f"{P}:net", "bs_dta": f"{P}:bs_dta", "bs_dtl": f"{P}:bs_dtl",
    }

    # ---- 2. 繰越期限別 -------------------------------------------------------
    exp_rows = {"gross": [], "va": [], "rec": []}
    for b, bl in enumerate(BUCKETS):
        for key, lbl, fld in (("gross", "税務上の繰越欠損金（a）", "gross_id"), ("va", "評価性引当額", "va_id"),
                              ("rec", "繰延税金資産", "rec_id")):
            contribs = [(n[fld], c["code"], f"{n['vintage_end']}発生（期限 {n['expiry']}）")
                        for c, r in res for n in r["nols"] if n["bucket"] == b]
            exp_rows[key].append(_cell(tr, f"{P}:exp:{key}:{b}", f"{lbl}　{bl}", contribs, sign=-1 if key == "va" else 1))
    for key, lbl in (("gross", "税務上の繰越欠損金（a）"), ("va", "評価性引当額"), ("rec", "繰延税金資産")):
        tr.sum(f"{P}:exp:{key}:total", f"{lbl}　合計", [x["id"] for x in exp_rows[key]])
    expiry = {"buckets": BUCKETS, "rows": exp_rows,
              "totals": {k: f"{P}:exp:{k}:total" for k in exp_rows}}

    # ---- 3. 税率差異 ---------------------------------------------------------
    rec = None
    if parent and parent["code"] in results and y in results[parent["code"]]:
        rec = _rate_reconciliation(y, P, res, jl, results[parent["code"]][y], group, tr, warnings)

    # ---- 4. 税率変更 ---------------------------------------------------------
    rc = {
        "total": _cell(tr, f"{P}:rc_total", "繰延税金資産（繰延税金負債を控除した金額）の増減",
                       [(f"{r['p']}:rc_total", c["code"], c["name"]) for c, r in res]),
        "pl": _cell(tr, f"{P}:rc_pl", "法人税等調整額への影響（増加は△）", [(f"{r['p']}:rc_pl", c["code"], c["name"]) for c, r in res]),
        "oci": _cell(tr, f"{P}:rc_oci", "その他の包括利益（評価差額金等）への影響", [(f"{r['p']}:rc_oci", c["code"], c["name"]) for c, r in res]),
        "law_total": _cell(tr, f"{P}:rcl_total", "うち税法の改正による繰延税金資産（純額）の増減",
                           [(f"{r['p']}:rcl_total", c["code"], c["name"]) for c, r in res]),
        "law_pl": _cell(tr, f"{P}:rcl_pl", "うち税法の改正による法人税等調整額への影響（増加は△）",
                        [(f"{r['p']}:rcl_pl", c["code"], c["name"]) for c, r in res]),
        "law_oci": _cell(tr, f"{P}:rcl_oci", "うち税法の改正によるその他の包括利益への影響",
                         [(f"{r['p']}:rcl_oci", c["code"], c["name"]) for c, r in res]),
        "companies": [{"code": c["code"], "name": c["name"], "old_label": r["old_label"],
                       "old": r["rates"]["old"]["total"], "old_law": r["rates"]["old_law"]["total"],
                       "near": r["rates"]["near"]["total"], "far": r["rates"]["far"]["total"],
                       "law": r["totals"]["rcl_total"], "all": r["totals"]["rc_total"], "p": r["p"]}
                      for c, r in res],
    }

    # ---- 5. 実効税率 -------------------------------------------------------
    etr = [{"code": c["code"], "name": c["name"], "is_parent": c.get("is_parent"), "tsg": c.get("tsg"),
            "current": r["rates"]["current"]["total"], "near": r["rates"]["near"]["total"],
            "far": r["rates"]["far"]["total"], "old": r["rates"]["old"]["total"],
            "ids": {k: f"{r['p']}:rate:{k}:total" for k in ("current", "near", "far", "old")},
            "classification": r["classification"]["final"],
            "class_nat": next((cc["cls"] for cc in r["comps"] if cc["key"] == "nat"), None)}
           for c, r in res]

    return {"breakdown": breakdown, "expiry": expiry, "rec": rec, "rate_change": rc, "etr": etr, "warnings": warnings}


def _rate_reconciliation(y, P, res, jl, pres, group, tr: Trace, warnings) -> dict:
    tp_id = f"{pres['p']}:rate:current:total"
    tp = tr.get(tp_id)
    # 税金等調整前当期純利益
    pbt_refs = [(f"{r['p']}:pl:pbt", c["code"], c["name"]) for c, r in res]
    pl_lines = [ln for ln in jl if ln["acct_type"] == "損益"]
    for ln in pl_lines:
        jid = _jid(y, ln)
        tr.add(jid + ":pbt", f"{_jl(ln)}の利益への影響", -tr.get(jid), "−（借方 − 貸方）{0}", [jid])
        pbt_refs.append((jid + ":pbt", ln["company"] or "連結", _jl(ln)))
    pbt = _cell(tr, f"{P}:pbt", "税金等調整前当期純利益", pbt_refs)["value"]
    lines: dict[str, list] = {}

    def add(line, nid, code, label):
        if nid in tr.nodes:
            lines.setdefault(line, []).append((nid, code, label))

    tr.add(f"{P}:rec:base", "法定実効税率 × 税金等調整前当期純利益", pbt * tp, "{0} × {1}", [f"{P}:pbt", tp_id])
    for c, r in res:
        p = r["p"]
        for line in r["perm_lines"]:
            add(line, f"{p}:rec:{line}", c["code"], c["name"])
        add("住民税均等割", f"{p}:rec:均等割", c["code"], c["name"])
        add("税額控除", f"{p}:rec:税額控除", c["code"], c["name"])
        if r["has_open_va"]:
            add("評価性引当額の増減", f"{p}:rec:評価性引当額", c["code"], c["name"])
        else:
            warnings.append({"company": c["code"], "text": "期首の評価性引当額が不明のため、税率差異の「評価性引当額の増減」に含めず「その他」に入ります"})
        add("税率変更による期末繰延税金資産の減額修正", f"{p}:rec:税率変更", c["code"], c["name"])
        if not c.get("is_parent"):
            nid = f"{p}:rec:税率差異"
            tr.add(nid, f"{c['name']}の税率差異", tr.get(f"{p}:pl:pbt") * (r["t_cur"] - tp), "{0} ×（{1} − {2}）",
                   [f"{p}:pl:pbt", f"{p}:rate:current:total", tp_id])
            tr.meta(nid, "rate", tr.get(f"{p}:pl:pbt"), f"{p}:pl:pbt", f"{c['name']}の税引前当期純利益", r["t_cur"] - tp,
                    f"{c['name']}の税率 {r['t_cur'] * 100:.2f}% − 親会社の税率 {tp * 100:.2f}%", [f"{p}:rate:current:total", tp_id], c["code"])
            add("連結子会社との税率差異", nid, c["code"], c["name"])
    rate_of = {r["code"]: (f"{r['p']}:rate:current:total", r["t_cur"]) for _, r in res}
    j_tax_refs = []
    for ln in jl:
        jid = _jid(y, ln)
        tag = ln["rec_item"]
        if ln["acct_type"] in ("法人税等", "法人税等調整額"):
            j_tax_refs.append((jid, ln["company"] or "連結", _jl(ln)))
            if tag and tag not in ("一時差異", "一時差異（税率差異）"):
                tr.meta(jid, "tax", tr.get(jid), jid, f"{_jl(ln)} {ln['account']}（借方 − 貸方）", 1.0,
                        "税額のため100%", [], ln["company"] or "連結")
                add(tag, jid, ln["company"] or "連結", _jl(ln))
        elif ln["acct_type"] == "損益" and tag:
            nid = f"{jid}:rec"
            if tag in ("一時差異", "一時差異（税率差異）"):
                rid, rate = rate_of.get(ln["company"], (tp_id, tp))
                tr.add(nid, f"連結仕訳 {ln['row']}行目の税率差異", tr.get(f"{jid}:pbt") * (rate - tp), "{0} ×（{1} − {2}）",
                       [f"{jid}:pbt", rid, tp_id])
                tr.meta(nid, "rate", tr.get(f"{jid}:pbt"), f"{jid}:pbt", f"連結仕訳 {ln['row']}行目 {ln['category']}（一時差異）の利益への影響",
                        rate - tp, f"{ln['company']}の税率 {rate * 100:.2f}% − 親会社の税率 {tp * 100:.2f}%", [rid, tp_id], ln["company"] or "連結")
                add("連結子会社との税率差異", nid, ln["company"] or "連結", f"連結仕訳 {ln['row']}行目")
            else:
                tr.add(nid, f"連結仕訳 {ln['row']}行目（{tag}）の税効果", -tr.get(f"{jid}:pbt") * tp, "−{0} × {1}", [f"{jid}:pbt", tp_id])
                tr.meta(nid, "income", -tr.get(f"{jid}:pbt"), f"{jid}:pbt", f"連結仕訳 {ln['row']}行目 {ln['account']}（益金・損金にならない額）",
                        tp, "親会社の法定実効税率", [tp_id], ln["company"] or "連結")
                add(tag, nid, ln["company"] or "連結", f"連結仕訳 {ln['row']}行目")
    actual_refs = [(f"{r['p']}:tax_total", c["code"], c["name"]) for c, r in res] + j_tax_refs
    actual = _cell(tr, f"{P}:tax_actual", "法人税等合計（連結）", actual_refs)
    order = [l for l in STD_REC_ORDER if l in lines] + [l for l in lines if l not in STD_REC_ORDER and l != "その他"]
    out_lines = []
    for l in order:
        cell = _cell(tr, f"{P}:rec:{l}", l, lines[l])
        out_lines.append(cell)
    if "その他" in lines:
        known_other = _cell(tr, f"{P}:rec:その他（内訳あり）", "その他（申告書の社外流出など）", lines["その他"])
    else:
        known_other = None
    explained = [f"{P}:rec:base"] + [x["id"] for x in out_lines] + ([known_other["id"]] if known_other else [])
    tr.sum(f"{P}:rec:explained", "説明できた税金費用の合計", explained)
    resid = tr.add(f"{P}:rec:residual", "その他（差額）", actual["value"] - tr.get(f"{P}:rec:explained"), "{0} − {1}",
                   [f"{P}:tax_actual", f"{P}:rec:explained"],
                   note="会社ごとの差額は各社の「税率差異」タブで確認できます")
    other_total = tr.add(f"{P}:rec:other", "その他", resid + (known_other["value"] if known_other else 0),
                         "{0} ＋ {1}" if known_other else "{0}", [f"{P}:rec:residual"] + ([known_other["id"]] if known_other else []))
    burden = actual["value"] / pbt if pbt else None
    tr.add(f"{P}:rec:burden", "税効果会計適用後の法人税等の負担率", burden or 0,
           "{0} ÷ {1}" if pbt else "税金等調整前当期純利益が0のため計算できません", [f"{P}:tax_actual", f"{P}:pbt"], unit="rate")
    # 率（％）：各行を四捨五入し、その他で合計を合わせる
    pct = lambda v: round(v / pbt * 100, 2) if pbt else None  # noqa: E731
    def _det(cell):
        d = detail_rows(tr, [(cell["id"], 1)], pbt)
        return d, line_kind(d)
    rows = []
    for x in out_lines:
        d, k = _det(x)
        rows.append({"id": x["id"], "label": x["label"], "amount": x["value"], "pct": pct(x["value"]), "by": x["by"], "detail": d, "kind": k,
                     "pct_id": _pct_node(tr, P, x["id"], x["label"], k, f"{P}:pbt")})
    total_pct = round(burden * 100, 2) if burden is not None else None
    base_pct = round(tp * 100, 2)
    other_pct = None
    if total_pct is not None:
        other_pct = round(total_pct - base_pct - sum(r["pct"] for r in rows), 2)
    od = detail_rows(tr, [(known_other["id"], 1)], pbt) if known_other else []
    od.append({"node": f"{P}:rec:residual", "label": "差額（法人税等合計 − 説明できた税金の合計。内訳は会社別の税率差異で確認）", "company": None,
               "kind": "other", "base": None, "base_id": None, "rate": None, "rate_text": "", "rate_ids": [],
               "tax": resid, "pct": resid / pbt * 100 if pbt else None})
    rows.append({"id": f"{P}:rec:other", "label": "その他", "amount": other_total, "pct": other_pct, "by": [], "is_other": True,
                 "pct_id": _pct_node(tr, P, f"{P}:rec:other", "その他", "other", f"{P}:pbt"),
                 "detail": od, "kind": "other"})
    if total_pct is not None and abs(other_total) > abs(pbt) * 0.01:
        warnings.append({"company": "連結", "text": f"税率差異の「その他（差額）」が {resid:,.0f}円（{resid / pbt * 100:.2f}%）あります。内訳を確認してください"})
    omit = None
    if total_pct is not None:
        omit = abs(total_pct - base_pct) <= base_pct * float(group.get("omit_threshold", 0.05))
    return {"pbt": f"{P}:pbt", "pbt_value": pbt, "base_id": tp_id, "base_pct": base_pct, "rows": rows,
            "actual": f"{P}:tax_actual", "burden_id": f"{P}:rec:burden", "total_pct": total_pct,
            "residual_id": f"{P}:rec:residual", "omit_allowed": omit, "loss": pbt < 0}
