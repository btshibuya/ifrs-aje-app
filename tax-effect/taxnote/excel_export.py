"""注記と計算過程の Excel 出力（Excel 上でも検証できるよう、注記は明細シートへの SUMIFS、
繰延税金資産は「一時差異 × 税率」、実効税率は税率の構成要素からの数式で出す）"""
from __future__ import annotations

import io

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from .company import BUCKETS
from .consol import journal_side
from .models import YEARS
from .rates import RATE_FIELDS

NAVY = "1B2A4E"
SOFT = "EEF3FB"
HEAD_FILL = PatternFill("solid", fgColor=NAVY)
SOFT_FILL = PatternFill("solid", fgColor=SOFT)
WHITE_BOLD = Font(color="FFFFFF", bold=True, name="Meiryo UI")
FONT = Font(name="Meiryo UI", size=10)
BOLD = Font(name="Meiryo UI", size=10, bold=True)
THIN = Side(style="thin", color="D9D9D9")
BORDER = Border(top=THIN, bottom=THIN, left=THIN, right=THIN)
YEN = '#,##0;[Red]△#,##0'
PCT = '0.00%'


def _head(ws, row: int, values: list[str]) -> None:
    for k, v in enumerate(values, start=1):
        c = ws.cell(row=row, column=k, value=v)
        c.fill, c.font, c.alignment = HEAD_FILL, WHITE_BOLD, Alignment(horizontal="center", vertical="center", wrap_text=True)


def _src_text(src: dict | None, docs: dict) -> str:
    if not src:
        return ""
    if src.get("type") == "pdf":
        name = docs.get(src.get("doc"), {}).get("filename", "")
        return f"{name} {src.get('form', '')} p.{src.get('page')} 「{src.get('row_label', '')}」{src.get('column', '')} {src.get('text', '')}"
    if src.get("type") == "journal":
        return f"{src.get('file')} {src.get('sheet')} {src.get('row')}行目"
    return "手入力" + (f"（{src.get('path')}）" if src.get("path") else "")


def export_xlsx(state: dict, calc: dict) -> bytes:
    T = calc["trace"]
    docs = {}
    wb = Workbook()
    group = state["group"]
    unit = 1000 if group.get("unit", "thousand") == "thousand" else 1_000_000
    unit_label = "千円" if unit == 1000 else "百万円"
    names = {c["code"]: c["name"] for c in state["companies"]}

    # ---- 明細 ------------------------------------------------------------------
    wd = wb.active
    wd.title = "明細"
    _head(wd, 1, ["年度", "注記", "行", "会社コード", "会社名", "項目", "税目", "一時差異等（円）", "うち翌期解消額",
                  "税率（翌期）", "税率（翌々期以降）", "金額（円）", "出典", "計算ノードID", "元の注記項目"])
    merged = {}
    for y in YEARS:
        for key in ("dta_rows", "dtl_rows"):
            for x in calc["notes"][y]["breakdown"][key]:
                for m in x.get("merged", []):
                    merged[("繰延税金資産" if key == "dta_rows" else "繰延税金負債", m)] = "その他"
    r = 2

    def put(vals, formula=None):
        nonlocal r
        vals = list(vals)
        if (vals[1], vals[2]) in merged:
            orig = vals[2]
            vals[2] = merged[(vals[1], orig)]
            vals += [None] * (14 - len(vals)) + [f"{orig}（重要性によりその他）"]
        for k, v in enumerate(vals, start=1):
            c = wd.cell(row=r, column=k, value=v)
            c.font = FONT
            if k in (8, 9, 12):
                c.number_format = YEN
            if k in (10, 11):
                c.number_format = '0.00%'
        if formula:
            wd.cell(row=r, column=12, value=formula.format(r=r)).number_format = YEN
        r += 1

    for code, years in calc["results"].items():
        for y, res in years.items():
            if y not in ("prior", "cur"):   # 前々期は期首残高の計算用で、注記には出さない
                continue
            yl = "当期" if y == "cur" else "前期"
            comps = res["comps"]
            for it in res["items"]:
                sec = "繰延税金資産" if it["kind"] == "deductible" else "繰延税金負債"
                src = T.get(f"{res['p']}:temp:{it['id']}:closing", {}).get("src")
                for c in comps:
                    t = it["tax"][c["key"]]
                    put([yl, sec, it["note_item"], code, names.get(code), it["label"], c["label"], it["amount"], t["y1"],
                         t["rn"], t["rf"], None, _src_text(src, docs), f"{res['p']}:item:{it['id']}:{c['key']}:gross"],
                        "=I{r}*J{r}+(H{r}-I{r})*K{r}")
            for n in res["nols"]:
                src = T.get(f"{res['p']}:nol:{n['id']}:amount", {}).get("src")
                put([yl, "繰延税金資産", "税務上の繰越欠損金", code, names.get(code), f"{n['vintage_end']}発生", "",
                     n["amount"], None, None, None, n["gross"], _src_text(src, docs), n["gross_id"]])
                b = BUCKETS[n["bucket"]]
                put([yl, "期限別（a）", b, code, names.get(code), f"{n['vintage_end']}発生（期限 {n['expiry']}）", "", n["amount"], None, None, None, n["gross"], "", n["gross_id"]])
                put([yl, "期限別評価性引当額", b, code, names.get(code), f"{n['vintage_end']}発生", "", None, None, None, None, -n["va"], "", n["va_id"]])
                put([yl, "期限別繰延税金資産", b, code, names.get(code), f"{n['vintage_end']}発生", "", None, None, None, None, n["rec"], "", n["rec_id"]])
            put([yl, "評価性引当額", "税務上の繰越欠損金", code, names.get(code), "評価性引当額", "", None, None, None, None,
                 -res["totals"]["va_nol"], "回収可能性の判定による", f"{res['p']}:va_nol"])
            put([yl, "評価性引当額", "将来減算一時差異等", code, names.get(code), "評価性引当額", "", None, None, None, None,
                 -res["totals"]["va_temp"], "回収可能性の判定による", f"{res['p']}:va_temp"])
    for ln in (state.get("journals") or []) + (calc.get("auto_lines") or []):
        if ln["acct_type"] not in ("繰延税金資産", "繰延税金負債") or ln["year"] not in ("prior", "cur"):
            continue
        yl = "当期" if ln["year"] == "cur" else "前期"
        e = ln["debit"] - ln["credit"]
        side, ni = journal_side(ln)
        if side == "va":
            sec, row, amt = "評価性引当額", "将来減算一時差異等", e
        elif side == "dtl":
            sec, row, amt = "繰延税金負債", ni, -e
        else:
            sec, row, amt = "繰延税金資産", ni, e
        put([yl, sec, row, ln["company"], names.get(ln["company"], "連結"),
             f"連結特有の項目 {ln.get('memo') or ''}" if ln.get("auto") else f"連結仕訳 {ln['category']}", "", None, None, None, None,
             amt, "連結特有の項目（自動計算。計算過程はアプリで確認）" if ln.get("auto") else f"{ln.get('file')} {ln['row']}行目",
             f"J:{ln['year']}:{ln['row']}"])
    last = r - 1
    widths = [6, 16, 22, 10, 22, 34, 18, 16, 16, 10, 12, 16, 60, 34]
    for k, w in enumerate(widths, start=1):
        wd.column_dimensions[get_column_letter(k)].width = w
    wd.freeze_panes = "A2"
    wd.auto_filter.ref = f"A1:N{last}"

    rng = lambda col: f"明細!${col}$2:${col}${max(last, 2)}"  # noqa: E731

    def sumifs(year_cell: str, sec: str, row_cell: str) -> str:
        return f'SUMIFS({rng("L")},{rng("A")},{year_cell},{rng("B")},"{sec}",{rng("C")},{row_cell})'

    def disp(expr: str) -> str:
        fn = "ROUNDDOWN" if group.get("rounding", "floor") == "floor" else "ROUND"
        return f"={fn}(ROUND({expr},6)/{unit},0)"

    # ---- 注記：内訳 -------------------------------------------------------------
    ws = wb.create_sheet("注記_内訳", 0)
    ws["A1"] = "繰延税金資産及び繰延税金負債の発生の主な原因別の内訳"
    ws["A1"].font = Font(name="Meiryo UI", size=12, bold=True, color=NAVY)
    ws["D2"] = f"（単位：{unit_label}）"
    _head(ws, 3, ["区分", "項目", group["labels"]["prior"], group["labels"]["cur"]])
    ws["Z1"], ws["Z2"] = "前期", "当期"   # SUMIFS の年度キー
    row = 4
    rows_written = {}

    def line(sec_label: str, item: str, sec: str | None, row_key: str | None, bold=False, formula_by_year=None):
        nonlocal row
        ws.cell(row=row, column=1, value=sec_label).font = FONT
        ws.cell(row=row, column=2, value=item).font = BOLD if bold else FONT
        for k, ycell in ((3, "$Z$1"), (4, "$Z$2")):
            if formula_by_year:
                v = formula_by_year(k)
            else:
                ws.cell(row=row, column=26, value=row_key)
                v = disp(sumifs(ycell, sec, f"$Z${row}"))
            c = ws.cell(row=row, column=k, value=v)
            c.number_format, c.font, c.border = YEN, BOLD if bold else FONT, BORDER
            if bold:
                c.fill = SOFT_FILL
        rows_written[item + sec_label] = row
        row += 1
        return row - 1

    YK = {3: "prior", 4: "cur"}
    adjust = bool(group.get("rounding_adjust"))
    disp_map = {y: calc["notes"][y]["display"] for y in YEARS}

    def cell_of(y, key, label):
        return next((x for x in calc["notes"][y]["breakdown"][key] if x["label"] == label), None)

    def row_formula(key, label, sec):
        def f(k):
            y, ycell = YK[k], ("$Z$1" if k == 3 else "$Z$2")
            x = cell_of(y, key, label)
            adj = disp_map[y][x["id"]]["adj"] if x else 0
            base = disp(sumifs(ycell, sec, f"$Z${row}"))
            return base + (f"{adj:+d}" if adj else "")
        return f

    def sec_formula(secs, sign_dtl=False):
        def f(k):
            ycell = "$Z$1" if k == 3 else "$Z$2"
            parts = [f'SUMIFS({rng("L")},{rng("A")},{ycell},{rng("B")},"{sc}")' for sc in secs]
            expr = "+".join(parts) if not sign_dtl else f"{parts[0]}+{parts[1]}-{parts[2]}"
            return disp(expr)
        return f

    def rows_of(key):
        out = []
        for y in YEARS:
            for x in calc["notes"][y]["breakdown"][key]:
                if x["label"] not in out:
                    out.append(x["label"])
        return out

    first = row
    for it in rows_of("dta_rows"):
        ws.cell(row=row, column=26, value=it)
        line("繰延税金資産", it, None, None, formula_by_year=row_formula("dta_rows", it, "繰延税金資産"))
    ws.cell(row=row, column=26, value="税務上の繰越欠損金")
    nol_r = line("繰延税金資産", "税務上の繰越欠損金（注）", "繰延税金資産", "税務上の繰越欠損金",
                 formula_by_year=lambda k: disp(sumifs("$Z$1" if k == 3 else "$Z$2", "繰延税金資産", f"$Z${row}"))
                 + (lambda a: f"{a:+d}" if a else "")(disp_map[YK[k]][calc["notes"][YK[k]]["breakdown"]["nol"]["id"]]["adj"]))
    L = get_column_letter
    sub_r = line("", "繰延税金資産小計", None, None, True, sec_formula(["繰延税金資産"]))
    ws.cell(row=row, column=26, value="税務上の繰越欠損金")
    va1 = line("", "税務上の繰越欠損金に係る評価性引当額（注）", None, None, formula_by_year=lambda k: disp(sumifs("$Z$1" if k == 3 else "$Z$2", "評価性引当額", f"$Z${row}"))
               + (lambda a: f"{a:+d}" if a else "")(disp_map[YK[k]][calc["notes"][YK[k]]["breakdown"]["va_nol"]["id"]]["adj"]))
    ws.cell(row=row, column=26, value="将来減算一時差異等")
    va2 = line("", "将来減算一時差異等の合計に係る評価性引当額", None, None, formula_by_year=lambda k: disp(sumifs("$Z$1" if k == 3 else "$Z$2", "評価性引当額", f"$Z${row}"))
               + (lambda a: f"{a:+d}" if a else "")(disp_map[YK[k]][calc["notes"][YK[k]]["breakdown"]["va_temp"]["id"]]["adj"]))
    vas = line("", "評価性引当額小計", None, None, True, sec_formula(["評価性引当額"]))
    dta_tot = line("", "繰延税金資産合計", None, None, True,
                   (lambda k: f"={L(k)}{sub_r}+{L(k)}{vas}") if adjust else sec_formula(["繰延税金資産", "評価性引当額"]))
    f2 = row
    for it in rows_of("dtl_rows"):
        ws.cell(row=row, column=26, value=it)
        line("繰延税金負債", it, None, None, formula_by_year=row_formula("dtl_rows", it, "繰延税金負債"))
    dtl_tot = line("", "繰延税金負債合計", None, None, True, sec_formula(["繰延税金負債"]))
    line("", "繰延税金資産（負債）の純額", None, None, True,
         (lambda k: f"={L(k)}{dta_tot}-{L(k)}{dtl_tot}") if adjust else sec_formula(["繰延税金資産", "評価性引当額", "繰延税金負債"], True))
    row += 1
    ws.cell(row=row, column=1, value=("※ 各行は「明細」シートの SUMIFS。" + ("端数調整は数式の末尾の ＋／− の数（単位）です。小計・合計は表示額の積上げです。" if adjust
                                       else "各金額を単独で端数処理しているため、合計と内訳の合計が一致しないことがあります。"))).font = Font(name="Meiryo UI", size=9, color="767676")
    ws.column_dimensions["A"].width = 14
    ws.column_dimensions["B"].width = 44
    ws.column_dimensions["C"].width = 18
    ws.column_dimensions["D"].width = 18
    ws.column_dimensions["Z"].hidden = True

    # ---- 注記：繰越期限別 ------------------------------------------------------
    we = wb.create_sheet("注記_繰越期限別", 1)
    we["A1"] = "税務上の繰越欠損金及びその繰延税金資産の繰越期限別の金額"
    we["A1"].font = Font(name="Meiryo UI", size=12, bold=True, color=NAVY)
    rr = 3
    for y, yk in (("prior", "前期"), ("cur", "当期")):
        we.cell(row=rr, column=1, value=f"{group['labels'][y]}（{group['period_names'][y]}）　（単位：{unit_label}）").font = BOLD
        rr += 1
        _head(we, rr, [""] + BUCKETS + ["合計"])
        rr += 1
        for sec, lbl in (("期限別（a）", "税務上の繰越欠損金（a）"), ("期限別評価性引当額", "評価性引当額"), ("期限別繰延税金資産", "繰延税金資産")):
            we.cell(row=rr, column=1, value=lbl).font = FONT
            for b, bl in enumerate(BUCKETS, start=2):
                c = we.cell(row=rr, column=b, value=disp(f'SUMIFS({rng("L")},{rng("A")},"{yk}",{rng("B")},"{sec}",{rng("C")},"{bl}")'))
                c.number_format, c.border = YEN, BORDER
            c = we.cell(row=rr, column=len(BUCKETS) + 2, value=f"=SUM(B{rr}:{get_column_letter(len(BUCKETS) + 1)}{rr})")
            c.number_format, c.border, c.font = YEN, BORDER, BOLD
            rr += 1
        we.cell(row=rr, column=1, value="（a）税務上の繰越欠損金は、法定実効税率を乗じた額です。").font = Font(name="Meiryo UI", size=9, color="767676")
        rr += 2
    we.column_dimensions["A"].width = 26
    for k in range(2, 9):
        we.column_dimensions[get_column_letter(k)].width = 14

    # ---- 注記：税率差異 ------------------------------------------------------
    wr = wb.create_sheet("注記_税率差異", 2)
    wr["A1"] = "法定実効税率と税効果会計適用後の法人税等の負担率との差異の原因となった主要な項目別の内訳"
    wr["A1"].font = Font(name="Meiryo UI", size=12, bold=True, color=NAVY)
    _head(wr, 3, ["項目", f"{group['labels']['prior']}（円）", "率", f"{group['labels']['cur']}（円）", "率"])
    labels = []
    for y in YEARS:
        rec = calc["notes"][y]["rec"]
        for x in (rec or {}).get("rows", []):
            if x["label"] not in labels:
                labels.append(x["label"])
    wr.cell(row=4, column=1, value="税金等調整前当期純利益").font = FONT
    wr.cell(row=5, column=1, value="法定実効税率").font = BOLD
    for k, y in ((2, "prior"), (4, "cur")):
        rec = calc["notes"][y]["rec"]
        if not rec:
            continue
        wr.cell(row=4, column=k, value=rec["pbt_value"]).number_format = YEN
        wr.cell(row=5, column=k + 1, value=T[rec["base_id"]]["value"]).number_format = PCT
        wr.cell(row=5, column=k, value=f"={get_column_letter(k)}4*{get_column_letter(k + 1)}5").number_format = YEN
    rr = 6
    for lbl in labels:
        wr.cell(row=rr, column=1, value=lbl).font = FONT
        for k, y in ((2, "prior"), (4, "cur")):
            rec = calc["notes"][y]["rec"]
            x = next((x for x in (rec or {}).get("rows", []) if x["label"] == lbl), None)
            if x:
                wr.cell(row=rr, column=k, value=x["amount"]).number_format = YEN
                wr.cell(row=rr, column=k + 1, value=f"={get_column_letter(k)}{rr}/{get_column_letter(k)}$4").number_format = PCT
        rr += 1
    wr.cell(row=rr, column=1, value="税効果会計適用後の法人税等の負担率").font = BOLD
    for k in (2, 4):
        cl = get_column_letter(k)
        wr.cell(row=rr, column=k, value=f"=SUM({cl}5:{cl}{rr - 1})").number_format = YEN
        wr.cell(row=rr, column=k + 1, value=f"={cl}{rr}/{cl}$4").number_format = PCT
    rr += 1
    wr.cell(row=rr, column=1, value="（確認）法人税等合計").font = FONT
    for k, y in ((2, "prior"), (4, "cur")):
        rec = calc["notes"][y]["rec"]
        if rec:
            wr.cell(row=rr, column=k, value=T[rec["actual"]]["value"]).number_format = YEN
            wr.cell(row=rr, column=k + 1, value=f'=IF(ROUND({get_column_letter(k)}{rr}-{get_column_letter(k)}{rr - 1},0)=0,"一致","不一致")')
    wr.column_dimensions["A"].width = 46
    for c in "BCDE":
        wr.column_dimensions[c].width = 16

    # ---- 実効税率 --------------------------------------------------------------
    wt = wb.create_sheet("実効税率", 3)
    hdr = ["会社コード", "会社名", "年度", "適用"] + [l for _, l in RATE_FIELDS] + ["事業税率 e", "法定実効税率（数式）", "アプリの計算", "照合"]
    _head(wt, 1, hdr)
    rr = 2
    sets = {"current": "当期", "near": "翌期解消", "far": "翌々期以降", "old": "改正前（前期の翌々期以降）",
            "old_law_near": "税法の改正前・翌期", "old_law": "税法の改正前・翌々期以降"}
    for code, years in calc["results"].items():
        for y, res in years.items():
            if y not in ("prior", "cur"):
                continue
            for sk, sl in sets.items():
                rs = (res.get("raw_rates") or {}).get(sk)
                if rs is None:
                    continue
                vals = [code, names.get(code), "当期" if y == "cur" else "前期", sl + ("（自動計算）" if res.get("profile_mode") == "auto" else "")] + [float(rs.get(k) or 0) for k, _ in RATE_FIELDS]
                for k, v in enumerate(vals, start=1):
                    c = wt.cell(row=rr, column=k, value=v)
                    if k > 4:
                        c.number_format = "0.0000"
                # 列：E法人税 F地方法人税 G防衛 H住民税 I事業税 J標準 K特別 L単一
                wt.cell(row=rr, column=13, value=f"=I{rr}+J{rr}*K{rr}").number_format = "0.0000%"
                wt.cell(row=rr, column=14, value=f"=IF(L{rr}>0,L{rr},ROUND((E{rr}*(1+F{rr}+G{rr}+H{rr})+M{rr})/(1+M{rr}),4))").number_format = PCT
                wt.cell(row=rr, column=15, value=res["rates"][sk]["total"]).number_format = PCT
                wt.cell(row=rr, column=16, value=f'=IF(ROUND(N{rr}-O{rr},6)=0,"一致","不一致")')
                rr += 1
    for k in range(1, 17):
        wt.column_dimensions[get_column_letter(k)].width = 12 if k > 2 else 18

    # ---- 増減分析（前期末 → 当期末） --------------------------------------------
    mv = calc["notes"]["cur"].get("movement")
    if mv:
        wm = wb.create_sheet("注記_増減分析", 4)
        wm.cell(row=1, column=1, value="（参考）繰延税金資産・負債の増減分析（前期末 → 当期末）　単位：円").font = BOLD
        _head(wm, 2, ["項目", "前期末", "税率変更", "連結仕訳・連結特有の項目", "一時差異等の増減（発生・解消）", "当期末", "照合", "アプリの増減", "ノードID"])
        cols = ("open", "rate", "journal", "change", "close")
        rr = 3
        sec_rows: dict[str, list[int]] = {"dta": [], "va": [], "dtl": []}

        for sec, title in (("dta", "繰延税金資産"), ("va", "評価性引当額"), ("dtl", "繰延税金負債")):
            wm.cell(row=rr, column=1, value=title).font = BOLD
            rr += 1
            for r in [x for x in mv["rows"] if x["section"] == sec]:
                wm.cell(row=rr, column=1, value="　" + r["label"]).font = FONT
                for k, col in ((2, "open"), (3, "rate"), (4, "journal"), (6, "close")):
                    wm.cell(row=rr, column=k, value=round(T[r[col]]["value"], 6)).number_format = YEN
                # 一時差異等の増減 ＝ 当期末 − 前期末 − 税率変更 − 連結仕訳（アプリと同じ式）
                wm.cell(row=rr, column=5, value=f"=F{rr}-B{rr}-C{rr}-D{rr}").number_format = YEN
                wm.cell(row=rr, column=7, value=f'=IF(ROUND(B{rr}+C{rr}+D{rr}+E{rr}-F{rr},0)=0,"一致","不一致")')
                wm.cell(row=rr, column=8, value=round(T[r["change"]]["value"], 6)).number_format = YEN
                wm.cell(row=rr, column=9, value=r["change"])
                sec_rows[sec].append(rr)
                rr += 1
            if sec == "va":
                wm.cell(row=rr, column=1, value="繰延税金資産合計").font = BOLD
                rows_ = sec_rows["dta"] + sec_rows["va"]
                for k in range(2, 7):
                    L = get_column_letter(k)
                    wm.cell(row=rr, column=k, value="=" + "+".join(f"{L}{x}" for x in rows_) if rows_ else 0).number_format = YEN
                wm.cell(row=rr, column=8, value=round(T[mv["totals"]["dta"]["change"]]["value"], 6)).number_format = YEN
                wm.cell(row=rr, column=9, value=mv["totals"]["dta"]["change"])
                dta_row = rr
                rr += 1
        wm.cell(row=rr, column=1, value="繰延税金負債合計").font = BOLD
        for k in range(2, 7):
            L = get_column_letter(k)
            wm.cell(row=rr, column=k, value="=" + "+".join(f"{L}{x}" for x in sec_rows["dtl"]) if sec_rows["dtl"] else 0).number_format = YEN
        wm.cell(row=rr, column=8, value=round(T[mv["totals"]["dtl"]["change"]]["value"], 6)).number_format = YEN
        wm.cell(row=rr, column=9, value=mv["totals"]["dtl"]["change"])
        dtl_row = rr
        rr += 1
        wm.cell(row=rr, column=1, value="繰延税金資産（負債）の純額").font = BOLD
        for k in range(2, 7):
            L = get_column_letter(k)
            wm.cell(row=rr, column=k, value=f"={L}{dta_row}-{L}{dtl_row}").number_format = YEN
        wm.cell(row=rr, column=8, value=round(T[mv["totals"]["net"]["change"]]["value"], 6)).number_format = YEN
        wm.cell(row=rr, column=9, value=mv["totals"]["net"]["change"])
        net_row = rr
        rr += 2
        rc = mv["recon"]
        wm.cell(row=rr, column=1, value="純額の増減の内訳").font = BOLD
        _head(wm, rr, ["純額の増減の内訳", "金額", "アプリの計算", "照合"])
        rr += 1
        r0 = rr
        wm.cell(row=rr, column=1, value="純額の増減（当期末 − 前期末）")
        wm.cell(row=rr, column=2, value=f"=F{net_row}-B{net_row}").number_format = YEN
        wm.cell(row=rr, column=3, value=round(T[rc["dnet"]]["value"], 6)).number_format = YEN
        rr += 1
        wm.cell(row=rr, column=1, value="　法人税等調整額によるもの（符号を反転）")
        wm.cell(row=rr, column=2, value=round(T[rc["pl"]]["value"], 6)).number_format = YEN
        wm.cell(row=rr, column=3, value=round(T[rc["pl"]]["value"], 6)).number_format = YEN
        rr += 1
        wm.cell(row=rr, column=1, value="　その他の包括利益（評価差額金等）によるもの")
        wm.cell(row=rr, column=2, value=round(T[rc["oci"]]["value"], 6)).number_format = YEN
        wm.cell(row=rr, column=3, value=round(T[rc["oci"]]["value"], 6)).number_format = YEN
        rr += 1
        wm.cell(row=rr, column=1, value="　その他（開始仕訳・新規連結・換算差額など）")
        wm.cell(row=rr, column=2, value=f"=B{r0}-B{r0 + 1}-B{r0 + 2}").number_format = YEN
        wm.cell(row=rr, column=3, value=round(T[rc["other"]]["value"], 6)).number_format = YEN
        for x in range(r0, rr + 1):
            wm.cell(row=x, column=4, value=f'=IF(ROUND(B{x}-C{x},0)=0,"一致","不一致")')
        rr += 2
        wm.cell(row=rr, column=1, value="※ 前期末・税率変更・連結仕訳・当期末は「計算過程」シートのノードの値。一時差異等の増減と合計は数式です。").font = FONT
        wm.column_dimensions["A"].width = 46
        for k in range(2, 9):
            wm.column_dimensions[get_column_letter(k)].width = 18
        wm.column_dimensions["I"].hidden = True

    # ---- 計算過程 --------------------------------------------------------------
    wn = wb.create_sheet("計算過程")
    _head(wn, 1, ["ノードID", "名前", "値", "計算式", "参照したノード", "出典"])
    rr = 2
    for nid, n in T.items():
        f = n.get("formula") or ""
        for k, ref in enumerate(n["refs"]):
            f = f.replace("{%d}" % k, f"[{T.get(ref, {}).get('label', ref)}]")
        vals = [nid, n["label"], n["value"], f, " / ".join(n["refs"]), _src_text(n.get("src"), docs) if n.get("kind") == "input" else ""]
        for k, v in enumerate(vals, start=1):
            c = wn.cell(row=rr, column=k, value=v)
            if k == 3:
                c.number_format = PCT if n.get("unit") == "rate" else YEN
        rr += 1
    for k, w in enumerate([40, 46, 18, 80, 60, 60], start=1):
        wn.column_dimensions[get_column_letter(k)].width = w
    wn.freeze_panes = "A2"

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
