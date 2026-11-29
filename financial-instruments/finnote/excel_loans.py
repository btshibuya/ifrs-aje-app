"""Excel出力：借入金・貸付金（明細・返済予定と割引計算・返済予定の集計・内部取引の消去額・付属明細表）

画面（static/loans.js）と同じ数値を、計算ノードの値と数式で出す。
  借入金・貸付金の明細   ：明細1件＝1行。円換算・利息の差は数式
  返済予定（明細別）     ：返済予定と割引計算を1つの表に（期首残高・元利金・期末残高・割引額は数式）。期日区分・事業年度・月の列で集計できる
  返済・回収予定の集計   ：会社 × 期日区分（注記の区分）・事業年度の SUMIFS。内部取引の消去前・消去・消去後と、注記の金額との照合
  内部取引の消去額       ：貸し手と借り手の組ごとの元本・当期の利息・未収未払利息（差は数式）
  付属明細表             ：社債明細表・借入金等明細表（表示額は端数処理の数式）と貸借対照表との照合
"""
from __future__ import annotations

from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

from .calc import LOAN_ACCTS, add_months, bucket_of, d
from .masters import ACC, BUCKETS

HEAD = PatternFill("solid", fgColor="EEF3FB")
TOT = PatternFill("solid", fgColor="F2F7FC")
B = Font(bold=True, color="14254A")
YL = {"prior": "前期", "cur": "当期"}
METHOD = {"equal": "元金均等", "bullet": "満期一括", "annuity": "元利均等"}
NUM = "#,##0.00"


def _head(ws, cols, row=1, widths=None):
    for j, t in enumerate(cols, 1):
        c = ws.cell(row=row, column=j, value=t)
        c.font, c.fill = B, HEAD
        ws.column_dimensions[get_column_letter(j)].width = (widths or {}).get(t, 14)
    ws.freeze_panes = ws.cell(row=row + 1, column=1)


def _txt(c):
    """利用者が入力した文字は、「=」や「#N/A」で始まっても数式・エラー値にせず文字として書く（excel_export.py と同じ）"""
    if isinstance(c.value, str) and c.data_type in ("f", "e"):
        c.data_type = "s"
    return c


def _fy_label(dt, fy_end):
    k = 0
    while add_months(fy_end, 12 * k) < dt:
        k += 1
    return add_months(fy_end, 12 * k).isoformat()[:7]


def loan_rows(calc: dict) -> list[dict]:
    """返済予定の1回分（明細の通貨と円）。画面の itemFlows・entries と同じ規則"""
    T = calc["trace"]
    out = []
    for r in calc["records"]["items"]:
        if r["acct"] not in LOAN_ACCTS:
            continue
        res = calc["results"][r["co"]][r["year"]]
        it = res["items"][r["item"]]
        fy = d(res["fy_end"])
        if not fy:
            continue
        I = f"{res['P']}:it:{r['item']}"
        fx = T[it["fx"]]["value"] if it.get("fx") else 1
        kind = ACC[r["acct"]]["bucket"]
        rows = [{"k": s["k"], "date": s["date"], "p": f"{I}:cf:{s['k']}:p", "i": f"{I}:cf:{s['k']}:i", "single": False} for s in it.get("sched") or []]
        if not rows and it.get("maturity"):
            rows = [{"k": 0, "date": it["maturity"], "p": it["base"], "i": None, "single": True}]
        elif not rows and ACC[r["acct"]]["short"]:
            rows = [{"k": 0, "date": None, "p": it["base"], "i": None, "single": True}]
        for x in rows:
            dt = d(x["date"]) if x["date"] else None
            C = f"{I}:cf:{x['k']}"
            out.append({**x, "rec": r, "it": it, "I": I, "C": C, "fx": fx, "kind": kind, "side": "debt" if r["side"] == "liability" else "loan",
                        "bucket": bucket_of(dt, fy, kind) if dt else "y1", "fyl": _fy_label(dt, fy) if dt else "期日なし",
                        "month": x["date"][:7] if x["date"] else "期日なし"})
    return out


def write_loan_sheets(wb, state: dict, calc: dict, unit: int, rnd: str) -> None:
    T = calc["trace"]
    val = lambda nid: T[nid]["value"] if nid and nid in T else None  # noqa: E731
    cos = {c["code"]: c["name"] for c in state["companies"]}
    rcpt = lambda expr: f"ROUND(ROUND({expr},6)/{unit},0)" if rnd == "round" else f"TRUNC(ROUND({expr},6)/{unit})"  # noqa: E731

    # ---- 借入金・貸付金の明細 --------------------------------------------------------------
    ws = wb.create_sheet("借入金・貸付金の明細")
    cols = ["年度コード", "会社", "明細ID", "科目", "明細", "借入先・貸付先", "支店", "グループ内", "通貨", "利率", "返済方法", "利息の前払い", "実行日", "利払・返済の基準日",
            "最終期日", "期末レート", "計上額（明細の通貨）", "計上額（円）", "当期の利息（自動計算・帳簿の通貨）", "当期の利息（実際）", "当期の利息の差（実際−自動）", "当期の利息（採用）",
            "当期の利息（円）", "未収・未払（前受・前払）利息（自動）", "未収・未払利息（実際）", "未収・未払利息の差", "未収・未払利息（採用）", "未収・未払利息（円）", "時価（円）", "ノードID（計上額）"]
    _head(ws, cols, widths={"明細": 30, "借入先・貸付先": 22, "ノードID（計上額）": 34})
    L = {k: get_column_letter(i + 1) for i, k in enumerate(cols)}
    i = 2
    for r in calc["records"]["items"]:
        if r["acct"] not in LOAN_ACCTS:
            continue
        it = calc["results"][r["co"]][r["year"]]["items"][r["item"]]
        ins = it.get("interest") or {}
        y_, a_ = ins.get("yint") or {}, ins.get("acc") or {}
        t = it.get("terms") or {}
        row = {"年度コード": r["year"], "会社": r["co"], "明細ID": r["item"], "科目": ACC[r["acct"]]["label"], "明細": it["name"], "借入先・貸付先": it.get("lender_label"),
               "支店": it.get("branch") or None, "グループ内": r["ic"], "通貨": r["currency"], "利率": it.get("rate"), "返済方法": METHOD.get(t.get("method")) if t else None,
               "利息の前払い": "○" if t.get("prepay") else None, "実行日": it.get("start"), "利払・返済の基準日": it.get("anchor"), "最終期日": it.get("maturity"),
               "期末レート": val(it.get("fx")) if it.get("fx") else 1, "計上額（明細の通貨）": val(r["book_fc"]), "計上額（円）": f"={L['計上額（明細の通貨）']}{i}*{L['期末レート']}{i}",
               "当期の利息（自動計算・帳簿の通貨）": val(y_.get("calc")), "当期の利息（実際）": val(y_.get("act")),
               "当期の利息の差（実際−自動）": f"=IF(OR({L['当期の利息（実際）']}{i}=\"\",{L['当期の利息（自動計算・帳簿の通貨）']}{i}=\"\"),\"\",{L['当期の利息（実際）']}{i}-{L['当期の利息（自動計算・帳簿の通貨）']}{i})",
               "当期の利息（採用）": (("実際 " if y_.get("use_act") else "自動 ") + f"{val(y_.get('final')):,.2f}") if y_ else None,
               "当期の利息（円）": val(r.get("yint")), "未収・未払（前受・前払）利息（自動）": val(a_.get("calc")), "未収・未払利息（実際）": val(a_.get("act")),
               "未収・未払利息の差": f"=IF(OR({L['未収・未払利息（実際）']}{i}=\"\",{L['未収・未払（前受・前払）利息（自動）']}{i}=\"\"),\"\",{L['未収・未払利息（実際）']}{i}-{L['未収・未払（前受・前払）利息（自動）']}{i})",
               "未収・未払利息（採用）": (("実際 " if a_.get("use_act") else "自動 ") + f"{val(a_.get('final')):,.2f}") if a_ else None,
               "未収・未払利息（円）": val(r.get("acc")), "時価（円）": val(r.get("fv")), "ノードID（計上額）": r["book"]}
        for j, k in enumerate(cols, 1):
            c = ws.cell(row=i, column=j, value=row[k])
            if k in ("明細", "借入先・貸付先", "支店"):
                _txt(c)
            if k == "利率" and row[k] is not None:
                c.number_format = "0.000%"
            elif "利息" in k or "計上額" in k or "時価" in k:
                c.number_format = NUM
        i += 1

    # ---- 返済予定（明細別）：返済予定と割引計算を1つの表に --------------------------------------
    wr = wb.create_sheet("返済予定（明細別）")
    rc = ["年度コード", "側", "会社", "明細ID", "明細", "借入先・貸付先", "グループ内", "通貨", "回", "支払日", "期首残高", "元本", "利息", "元利金", "期末残高",
          "期末日からの日数", "割引係数", "現在価値", "割引額", "期末レート", "元本（円）", "期日区分", "事業年度末（年-月）", "年月", "ノードID（元本）"]
    _head(wr, rc, widths={"明細": 28, "借入先・貸付先": 20, "ノードID（元本）": 34})
    R = {k: get_column_letter(i + 1) for i, k in enumerate(rc)}
    rows = loan_rows(calc)
    i, prev_item = 2, None
    for x in rows:
        r, it = x["rec"], x["it"]
        key = (r["year"], r["co"], r["item"])
        first = key != prev_item
        prev_item = key
        C = x["C"]
        dcf = f"{C}:pv" in T
        v = {"年度コード": r["year"], "側": "借入金等" if x["side"] == "debt" else "貸付金等", "会社": r["co"], "明細ID": r["item"], "明細": it["name"],
             "借入先・貸付先": r["lender_label"], "グループ内": r["ic"], "通貨": r["currency"], "回": x["k"] + 1, "支払日": d(x["date"]) if x["date"] else None,
             "期首残高": val(it["base"]) if first else f"={R['期末残高']}{i - 1}", "元本": val(x["p"]), "利息": val(x["i"]) if x["i"] else 0,
             "元利金": f"={R['元本']}{i}+{R['利息']}{i}", "期末残高": f"={R['期首残高']}{i}-{R['元本']}{i}",
             "期末日からの日数": val(f"{C}:days") if dcf else None, "割引係数": val(f"{C}:df") if dcf else None,
             "現在価値": f"={R['元利金']}{i}*{R['割引係数']}{i}" if dcf else None, "割引額": f"={R['元利金']}{i}-{R['現在価値']}{i}" if dcf else None,
             "期末レート": x["fx"], "元本（円）": f"={R['元本']}{i}*{R['期末レート']}{i}", "期日区分": x["bucket"], "事業年度末（年-月）": x["fyl"], "年月": x["month"],
             "ノードID（元本）": x["p"]}
        for j, k in enumerate(rc, 1):
            c = wr.cell(row=i, column=j, value=v[k])
            if k in ("明細", "借入先・貸付先"):
                _txt(c)
            if k == "支払日":
                c.number_format = "yyyy/mm/dd"
            elif k in ("期首残高", "元本", "利息", "元利金", "期末残高", "現在価値", "割引額", "元本（円）"):
                c.number_format = NUM
            elif k == "割引係数":
                c.number_format = "0.00000000"
        i += 1
    last = max(i - 1, 2)

    # ---- 返済・回収予定の集計（SUMIFS） ---------------------------------------------------------
    wa = wb.create_sheet("返済・回収予定の集計")
    wa["A1"] = "返済・回収予定の集計（円）。各セルは「返済予定（明細別）」の元本（円）への SUMIFS。注記の区分では、注記の金額（アプリの値）との照合を付けています"
    wa["A1"].font = Font(bold=True, color="14254A")
    wa.column_dimensions["A"].width = 40
    rng = lambda col: f"'返済予定（明細別）'!${R[col]}$2:${R[col]}${last}"  # noqa: E731
    row = 3
    for y in ("prior", "cur"):
        for side, side_label, note_key in (("debt", "借入金等", "repay"), ("loan", "貸付金等", "redeem")):
            sub = [x for x in rows if x["rec"]["year"] == y and x["side"] == side]
            if not sub:
                continue
            kind = sub[0]["kind"]
            for gran, glabel, gcol in (("bucket", "注記の区分", "期日区分"), ("year", "事業年度別", "事業年度末（年-月）")):
                periods = [b for b, _, _ in BUCKETS[kind]] if gran == "bucket" else sorted({x["fyl"] for x in sub})
                plabel = dict((b, lab) for b, lab, _ in BUCKETS[kind]) if gran == "bucket" else {p: f"{p[:4]}年{int(p[5:7])}月期" if p != "期日なし" else p for p in periods}
                wa.cell(row=row, column=1, value=f"{YL[y]}　{side_label}（{'返済' if side == 'debt' else '回収'}予定）　{glabel}").font = B
                row += 1
                wa.cell(row=row, column=1, value="会社").fill = HEAD
                for j, p in enumerate(periods, 2):
                    wa.cell(row=row, column=j, value=plabel[p]).fill = HEAD
                    wa.column_dimensions[get_column_letter(j)].width = 18
                wa.cell(row=row, column=len(periods) + 2, value="合計").fill = HEAD
                row += 1
                top = row
                base_crit = f"{rng('年度コード')},\"{y}\",{rng('側')},\"{'借入金等' if side == 'debt' else '貸付金等'}\""
                for co in [c for c in cos if any(x["rec"]["co"] == c for x in sub)]:
                    wa.cell(row=row, column=1, value=f"{co} {cos[co]}（消去前）")
                    for j, p in enumerate(periods, 2):
                        wa.cell(row=row, column=j, value=f"=SUMIFS({rng('元本（円）')},{base_crit},{rng('会社')},\"{co}\",{rng(gcol)},\"{p}\")").number_format = NUM
                    wa.cell(row=row, column=len(periods) + 2, value=f"=SUM(B{row}:{get_column_letter(len(periods) + 1)}{row})").number_format = NUM
                    row += 1
                specs = [("消去前の合計", lambda j, p: f"=SUM({get_column_letter(j)}{top}:{get_column_letter(j)}{row - 1})"),
                         ("内部取引の消去（△）", lambda j, p: f"=-SUMIFS({rng('元本（円）')},{base_crit},{rng('グループ内')},\"グループ内\",{rng(gcol)},\"{p}\")"),
                         ("消去後の合計（連結）", lambda j, p: f"={get_column_letter(j)}{row - 2}+{get_column_letter(j)}{row - 1}")]
                for lab, fn in specs:
                    wa.cell(row=row, column=1, value=lab).font = Font(bold=True)
                    for j, p in enumerate(periods, 2):
                        c = wa.cell(row=row, column=j, value=fn(j, p))
                        c.number_format, c.fill = NUM, TOT
                    wa.cell(row=row, column=len(periods) + 2, value=f"=SUM(B{row}:{get_column_letter(len(periods) + 1)}{row})").number_format = NUM
                    row += 1
                if gran == "bucket":
                    tab = next(t for t in calc["notes"][y]["tables"] if t["key"] == note_key)
                    rks = [a["key"] for a in ACC.values() if a["key"] in LOAN_ACCTS and a["side"] == ("liability" if side == "debt" else "asset")]
                    wa.cell(row=row, column=1, value="注記の金額（アプリの値・円）")
                    for j, p in enumerate(periods, 2):
                        v = sum(T[rr["cells"][p]["id"]]["value"] for rr in tab["rows"] if rr["type"] == "data" and rr["key"] in rks and p in rr["cells"])
                        wa.cell(row=row, column=j, value=v).number_format = NUM
                    row += 1
                    wa.cell(row=row, column=1, value="照合")
                    for j, p in enumerate(periods, 2):
                        cl = get_column_letter(j)
                        wa.cell(row=row, column=j, value=f"=IF(ABS({cl}{row - 2}-{cl}{row - 1})<0.5,\"一致\",\"不一致\")")
                    row += 1
                row += 1

    # ---- 内部取引の消去額 ---------------------------------------------------------------------
    we = wb.create_sheet("内部取引の消去額")
    ec = ["年度", "貸し手", "借り手", "項目", "貸し手の額（円）", "借り手の額（円）", "差", "消去の仕訳（例）"]
    _head(we, ec, widths={"消去の仕訳（例）": 34})
    jn = {"book": "（借）借入金／（貸）貸付金", "yint": "（借）受取利息／（貸）支払利息", "acc": "（借）未払費用／（貸）未収収益（前払いは前受収益／前払費用）"}
    i = 2
    for y in ("prior", "cur"):
        for pr in calc["notes"][y].get("ic_pairs") or []:
            for f, r in pr["rows"].items():
                for j, v in enumerate([YL[y], f"{pr['creditor']} {cos.get(pr['creditor'], '')}", f"{pr['debtor']} {cos.get(pr['debtor'], '')}", r["label"],
                                       val(r["a"]), val(r["l"]), f"=E{i}-F{i}", jn[f]], 1):
                    c = we.cell(row=i, column=j, value=v)
                    if j in (5, 6, 7):
                        c.number_format = NUM
                i += 1

    # ---- 付属明細表（社債明細表・借入金等明細表） ---------------------------------------------------
    ws2 = wb.create_sheet("付属明細表")
    ul = "百万円" if unit == 1_000_000 else "千円"
    ws2["A1"] = f"付属明細表（連結・グループ内取引の消去後）　表示額は（円の額 ÷ {unit:,}）を{'四捨五入' if rnd == 'round' else '切捨て'}した数式（単位：{ul}）"
    ws2["A1"].font = Font(bold=True, color="14254A")
    ws2.column_dimensions["A"].width = 44
    recs = lambda y: [r for r in calc["records"]["items"] if r["year"] == y and r["ic"] == "外部"]  # noqa: E731
    bk = lambda y: [b for b in calc["records"]["buckets"] if b["year"] == y and b["ic"] == "外部"]  # noqa: E731
    res = lambda r: calc["results"][r["co"]][r["year"]]["items"][r["item"]]  # noqa: E731
    row = 3
    ws2.cell(row=row, column=1, value="社債明細表").font = B
    row += 1
    hc = ["会社名", "銘柄", "発行年月日", "当期首残高（円）", "当期末残高（円）", "うち1年以内（円）", "利率", "担保", "償還期限", f"当期首残高（{ul}）", f"当期末残高（{ul}）"]
    for j, t in enumerate(hc, 1):
        ws2.cell(row=row, column=j, value=t).fill = HEAD
        ws2.column_dimensions[get_column_letter(j)].width = max(ws2.column_dimensions[get_column_letter(j)].width or 0, 16)
    row += 1
    cur_b = [r for r in recs("cur") if r["acct"] == "bonds"]
    bonds = cur_b + [{**p, "redeemed": True} for p in recs("prior") if p["acct"] == "bonds" and not any(r["co"] == p["co"] and r["item"] == p["item"] for r in cur_b)]
    top = row
    for r in bonds:
        it = res(r)
        p = next((x for x in recs("prior") if x["co"] == r["co"] and x["item"] == r["item"]), None)
        one = next((b for b in bk("cur") if b["co"] == r["co"] and b["item"] == r["item"] and b["bucket"] == "y1"), None) if not r.get("redeemed") else None
        vals = [cos.get(r["co"]), it["name"] + ("（当期中に償還）" if r.get("redeemed") else ""), it.get("start"), val(p["book"]) if p else 0,
                0 if r.get("redeemed") else val(r["book"]), val(one["amt"]) if one else 0, it.get("rate"), it.get("collateral") or None, it.get("maturity"),
                f"={rcpt(f'D{row}')}", f"={rcpt(f'E{row}')}"]
        for j, v in enumerate(vals, 1):
            c = ws2.cell(row=row, column=j, value=v)
            if j in (1, 2, 8):   # 会社名・銘柄・担保（利用者が入力した文字）
                _txt(c)
            if j in (4, 5, 6):
                c.number_format = NUM
            elif j == 7 and v is not None:
                c.number_format = "0.000%"
        row += 1
    ws2.cell(row=row, column=1, value="合計").font = Font(bold=True)
    for col in ("D", "E", "F", "J", "K"):
        ws2[f"{col}{row}"] = f"=SUM({col}{top}:{col}{row - 1})" if row > top else 0
    row += 2

    ws2.cell(row=row, column=1, value="借入金等明細表").font = B
    row += 1
    hc = ["区分", "当期首残高（円）", "当期末残高（円）", "平均利率（加重平均）", "返済期限", f"当期首残高（{ul}）", f"当期末残高（{ul}）"]
    for j, t in enumerate(hc, 1):
        ws2.cell(row=row, column=j, value=t).fill = HEAD
    row += 1

    def parts(y, acct, which):
        out = []
        for r in recs(y):
            if r["acct"] != acct:
                continue
            it = res(r)
            book = val(r["book"])
            b1 = next((b for b in bk(y) if b["co"] == r["co"] and b["item"] == r["item"] and b["bucket"] == "y1"), None)
            base_fc, book_fc = val(it["base"]) or 0, val(r["book_fc"]) or 0
            ratio = book_fc / base_fc if base_fc else 1
            one = val(b1["amt"]) * ratio if b1 else 0
            v = book if which == "all" else one if which == "y1" else book - one
            if which == "y1" and abs(v) < 0.005:
                continue
            out.append({"v": v, "rate": it.get("rate"), "mat": it.get("maturity")})
        return out
    cats = [("短期借入金", "st_loans", "all"), ("1年以内に返済予定の長期借入金", "lt_debt", "y1"), ("1年以内に返済予定のリース債務", "lease", "y1"),
            ("長期借入金（1年以内に返済予定のものを除く。）", "lt_debt", "rest"), ("リース債務（1年以内に返済予定のものを除く。）", "lease", "rest")]
    top = row
    for label, acct, which in cats:
        pc, cc = parts("prior", acct, which), parts("cur", acct, which)
        w = [p for p in cc if p["rate"] is not None]
        s = sum(p["v"] for p in w)
        avg = sum(p["v"] * p["rate"] for p in w) / s if s else None
        ys = sorted(p["mat"][:4] for p in cc if p["mat"])
        due = ("—" if which != "rest" or not ys else (f"{ys[0]}年" if ys[0] == ys[-1] else f"{ys[0]}年〜{ys[-1]}年"))
        for j, v in enumerate([label, sum(p["v"] for p in pc), sum(p["v"] for p in cc), avg, due, f"={rcpt(f'B{row}')}", f"={rcpt(f'C{row}')}"], 1):
            c = ws2.cell(row=row, column=j, value=v)
            if j in (2, 3):
                c.number_format = NUM
            elif j == 4 and v is not None:
                c.number_format = "0.000%"
        row += 1
    ws2.cell(row=row, column=1, value="合計").font = Font(bold=True)
    for col in ("B", "C", "F", "G"):
        ws2[f"{col}{row}"] = f"=SUM({col}{top}:{col}{row - 1})"
    tot_row = row
    row += 2
    ws2.cell(row=row, column=1, value="貸借対照表との照合（円）").font = B
    row += 1
    for j, t in enumerate(["", "借入金等明細表の合計", "試算表（各社・円換算）− グループ内取引", "照合"], 1):
        ws2.cell(row=row, column=j, value=t).fill = HEAD
    row += 1
    for y, lab, col in (("prior", "当期首（前期末）", "B"), ("cur", "当期末", "C")):
        bs = tb_external(calc, y)
        for j, v in enumerate([lab, f"={col}{tot_row}", bs, f"=IF(ABS(B{row}-C{row})<0.5,\"一致\",\"不一致\")"], 1):
            c = ws2.cell(row=row, column=j, value=v)
            if j in (2, 3):
                c.number_format = NUM
        row += 1


def tb_external(calc: dict, y: str) -> float:
    """借入金等明細表と照合する貸借対照表の額 ＝ 各社の試算表（短期借入金・長期借入金・リース債務、円換算）− グループ内取引の計上額"""
    T = calc["trace"]
    tot = 0.0
    for code, ys in calc["results"].items():
        res = ys.get(y)
        if not res:
            continue
        fx = T[f"{res['P']}:fx"]["value"] if res.get("foreign") else 1
        for a in ("st_loans", "lt_debt", "lease"):
            nid = f"{res['P']}:tb:{a}"
            if nid in T:
                tot += T[nid]["value"] * fx
    tot -= sum(T[r["book"]]["value"] for r in calc["records"]["items"] if r["year"] == y and r["ic"] == "グループ内" and r["acct"] in ("st_loans", "lt_debt", "lease"))
    return tot
