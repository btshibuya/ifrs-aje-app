"""数式つきの Excel 出力（Excel だけで検算できる形）

  明細      ：明細1行＝1行。円換算は「現地通貨 × 期末レート」の数式。割引計算の時価は「割引計算」シートの SUMIFS
  割引計算  ：各回の元利金・日数・年数・割引係数（1 ÷（1＋割引率）^年数）・現在価値を数式で
  予定額    ：期日区分ごとの元本（円換算は数式）
  注記_*    ：注記の各セルは明細・予定額への SUMIFS と端数処理の数式。合計・差額は表示額どうしの数式
"""
from __future__ import annotations

import io
from datetime import date

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from .excel_loans import write_loan_sheets
from .masters import ACC, FV_METHODS, MEASURES, ROW_LABELS

HEAD = PatternFill("solid", fgColor="EEF3FB")
TOT = PatternFill("solid", fgColor="F2F7FC")
B = Font(bold=True, color="14254A")
YL = {"prior": "前期", "cur": "当期"}

ITEM_COLS = ["年度コード", "年度", "会社", "明細ID", "科目キー", "行キー", "科目", "銘柄・相手先", "区分", "時価の算定方法", "レベル", "種類",
             "取得原価との比較", "グループ内", "通貨", "期末レート", "計上額（現地通貨）", "時価（現地通貨）", "取得原価（現地通貨）",
             "計上額（円）", "時価（円）", "取得原価（円）", "時価（負債の表示額・円）", "ノードID", "経過利息（現地通貨・時価から控除）"]
IC = {k: get_column_letter(i + 1) for i, k in enumerate(ITEM_COLS)}
ITEM_CRIT = {"year": "年度コード", "acct": "科目キー", "rowkey": "行キー", "measure": "区分", "level": "レベル", "sectype": "種類",
             "afs_side": "取得原価との比較", "ic": "グループ内"}
ITEM_FIELD = {"book": "計上額（円）", "fv": "時価（円）", "cost": "取得原価（円）", "fv_abs": "時価（負債の表示額・円）"}

BK_COLS = ["年度コード", "会社", "明細ID", "銘柄・相手先", "科目キー", "行キー", "期日区分", "グループ内", "通貨", "期末レート",
           "元本（現地通貨）", "元本（円）", "ノードID"]
BC = {k: get_column_letter(i + 1) for i, k in enumerate(BK_COLS)}
BK_CRIT = {"year": "年度コード", "acct": "科目キー", "rowkey": "行キー", "bucket": "期日区分", "ic": "グループ内"}

CF_COLS = ["年度コード", "会社", "明細ID", "銘柄・相手先", "回", "支払日", "期末日", "元本", "利息", "元利金", "日数", "年数",
           "割引率", "割引係数", "現在価値", "割引額", "通貨", "ノードID（現在価値）"]
CC = {k: get_column_letter(i + 1) for i, k in enumerate(CF_COLS)}


def _head(ws, cols, widths=None):
    for j, t in enumerate(cols, 1):
        c = ws.cell(row=1, column=j, value=t)
        c.font, c.fill = B, HEAD
        c.alignment = Alignment(wrap_text=True, vertical="center")
        ws.column_dimensions[get_column_letter(j)].width = (widths or {}).get(t, 14)
    ws.freeze_panes = "A2"


def _d(s):
    return date.fromisoformat(s) if s else None


def _txt(c):
    """利用者が入力した文字（銘柄・借入先・会社名・文章など）は、「=」や「#N/A」で始まっても数式・エラー値にせず文字として書く"""
    if isinstance(c.value, str) and c.data_type in ("f", "e"):
        c.data_type = "s"
    return c


def _all_txt(ws):
    """数式を置かないシート（文章・確認事項・収集パッケージ）は、すべての文字を文字として書く"""
    for row in ws.iter_rows():
        for c in row:
            _txt(c)


def export_xlsx(state: dict, calc: dict) -> bytes:
    T = calc["trace"]
    g = state["group"]
    unit = 1_000_000 if g.get("unit") == "million" else 1000
    rnd = g.get("rounding", "floor")
    cos = {c["code"]: c["name"] for c in state["companies"]}
    wb = Workbook()

    # ---- 割引計算 -------------------------------------------------------------------
    wc = wb.active
    wc.title = "割引計算"
    _head(wc, CF_COLS, {"銘柄・相手先": 30, "ノードID（現在価値）": 40})
    for i, r in enumerate(calc["records"]["cf"], 2):
        vals = [r["year"], r["co"], r["item"], r["name"], r["k"], _d(r["date"]), _d(r["fy_end"]), T[r["p"]]["value"], T[r["i"]]["value"],
                f"={CC['元本']}{i}+{CC['利息']}{i}", f"={CC['支払日']}{i}-{CC['期末日']}{i}", f"={CC['日数']}{i}/{r['basis']}",
                T[r["dr"]]["value"], f"=1/(1+{CC['割引率']}{i})^{CC['年数']}{i}", f"={CC['元利金']}{i}*{CC['割引係数']}{i}",
                f"={CC['元利金']}{i}-{CC['現在価値']}{i}", r["currency"], r["pv"]]
        for j, v in enumerate(vals, 1):
            c = wc.cell(row=i, column=j, value=v)
            if j == 4:
                _txt(c)
            if j in (6, 7):
                c.number_format = "yyyy/mm/dd"
            elif j in (8, 9, 10, 15, 16):
                c.number_format = "#,##0.00"
            elif j in (13,):
                c.number_format = "0.000%"
            elif j in (12, 14):
                c.number_format = "0.000000"

    # ---- 明細 ---------------------------------------------------------------------
    wi = wb.create_sheet("明細", 0)
    _head(wi, ITEM_COLS, {"銘柄・相手先": 30, "科目": 22, "ノードID": 36, "時価の算定方法": 18})
    for i, r in enumerate(calc["records"]["items"], 2):
        fx = f"{IC['期末レート']}{i}"
        meth = r["method"]
        if r["fv_fc"] is None:
            fv = None
        elif T[r["fv_fc"]]["formula"] == "{0}" and T[r["fv_fc"]]["refs"] == [r["book_fc"]]:   # 時価＝計上額
            fv = f"={IC['計上額（現地通貨）']}{i}"
        elif meth == "dcf":
            fv = f"=SUMIFS(割引計算!${CC['現在価値']}:${CC['現在価値']},割引計算!$A:$A,{IC['年度コード']}{i},割引計算!$B:$B,{IC['会社']}{i},割引計算!$C:$C,{IC['明細ID']}{i})"
            if r.get("acc_fc"):   # 経過利息は差し引く。利息の前払いなら前払（前受）利息を足す
                fv += f"{'+' if r.get('acc_prepaid') else '-'}{IC['経過利息（現地通貨・時価から控除）']}{i}"
        else:
            fv = T[r["fv_fc"]]["value"]
        vals = {
            "年度コード": r["year"], "年度": YL[r["year"]], "会社": r["co"], "明細ID": r["item"], "科目キー": r["acct"], "行キー": r["rowkey"],
            "科目": ACC[r["acct"]]["label"], "銘柄・相手先": r["name"], "区分": r["measure"], "時価の算定方法": FV_METHODS.get(meth, ""),
            "レベル": r["level"] or None, "種類": r["sectype"] or None, "取得原価との比較": r["afs_side"] or None, "グループ内": r["ic"],
            "通貨": r["currency"], "期末レート": T[r["fx"]]["value"] if r["fx"] else 1,
            "計上額（現地通貨）": T[r["book_fc"]]["value"], "時価（現地通貨）": fv,
            "取得原価（現地通貨）": T[r["cost_fc"]]["value"] if r["cost_fc"] else None,
            "計上額（円）": f"={IC['計上額（現地通貨）']}{i}*{fx}",
            "時価（円）": f"={IC['時価（現地通貨）']}{i}*{fx}" if fv is not None else None,
            "取得原価（円）": f"={IC['取得原価（現地通貨）']}{i}*{fx}" if r["cost_fc"] else None,
            "時価（負債の表示額・円）": f"=-{IC['時価（円）']}{i}" if r.get("fv_abs") else None,
            "ノードID": r["book"],
            "経過利息（現地通貨・時価から控除）": T[r["acc_fc"]]["value"] if r.get("acc_fc") else None,
        }
        for j, k in enumerate(ITEM_COLS, 1):
            c = wi.cell(row=i, column=j, value=vals[k])
            if k == "銘柄・相手先":
                _txt(c)
            if k.endswith("（円）") or k.endswith("・円）") or k.endswith("（現地通貨）"):
                c.number_format = "#,##0.00"
            elif k == "期末レート":
                c.number_format = "#,##0.0000"
    wi.auto_filter.ref = f"A1:{get_column_letter(len(ITEM_COLS))}{max(2, len(calc['records']['items']) + 1)}"

    # ---- 予定額 -------------------------------------------------------------------
    wk = wb.create_sheet("予定額", 1)
    _head(wk, BK_COLS, {"銘柄・相手先": 30, "ノードID": 36})
    for i, r in enumerate(calc["records"]["buckets"], 2):
        vals = [r["year"], r["co"], r["item"], r["name"], r["acct"], r["rowkey"], r["bucket"], r["ic"], r["currency"],
                T[r["fx"]]["value"] if r["fx"] else 1, T[r["amt_fc"]]["value"], f"={BC['元本（現地通貨）']}{i}*{BC['期末レート']}{i}", r["amt"]]
        for j, v in enumerate(vals, 1):
            c = wk.cell(row=i, column=j, value=v)
            if j == 4:
                _txt(c)
            if j in (11, 12):
                c.number_format = "#,##0.00"

    # ---- 注記の表 -------------------------------------------------------------------
    def rounding(expr: str) -> str:
        if rnd == "round":
            return f"ROUND(ROUND({expr},6)/{unit},0)"
        return f"TRUNC(ROUND({expr},6)/{unit})"

    def sumifs(spec: dict, y: str) -> str:
        if spec["src"] == "item":
            sh, cols, crit_map, fcol = "明細", IC, ITEM_CRIT, IC[ITEM_FIELD[spec["field"]]]
        else:
            sh, cols, crit_map, fcol = "予定額", BC, BK_CRIT, BC["元本（円）"]
        parts = [f"{sh}!${fcol}:${fcol}", f"{sh}!${cols['年度コード']}:${cols['年度コード']}", f'"{y}"']
        for k, v in spec["crit"].items():
            col = cols[crit_map[k]]
            parts += [f"{sh}!${col}:${col}", str(v) if isinstance(v, int) else f'"{v}"']
        return "SUMIFS(" + ",".join(parts) + ")"

    ul = "百万円" if unit == 1_000_000 else "千円"
    for n, tab in enumerate(calc["notes"]["cur"]["tables"], 1):
        ws = wb.create_sheet(f"注記{n}")
        ws["A1"] = f"{n}. {tab['title']}"
        ws["A1"].font = Font(bold=True, size=12, color="14254A")
        ws["A2"] = f"（単位：{ul}・{'四捨五入' if rnd == 'round' else '切捨て'}）　各セルは「明細」「予定額」シートへの SUMIFS と端数処理の数式です"
        ws.column_dimensions["A"].width = 44
        row = 4
        for y in ("prior", "cur"):
            t = next(x for x in calc["notes"][y]["tables"] if x["key"] == tab["key"])
            _txt(ws.cell(row=row, column=1, value=g.get("period_names", {}).get(y) or YL[y])).font = B
            row += 1
            ws.cell(row=row, column=1, value="区分").fill = HEAD
            for j, (_, lab) in enumerate(t["cols"], 2):
                c = ws.cell(row=row, column=j, value=lab)
                c.fill, c.font = HEAD, B
                c.alignment = Alignment(wrap_text=True, horizontal="center")
                ws.column_dimensions[get_column_letter(j)].width = 18
            ws.cell(row=row, column=len(t["cols"]) + 2, value="アプリの表示額との照合").fill = HEAD
            row += 1
            pos: dict[str, int] = {}
            colpos = {ck: get_column_letter(j) for j, (ck, _) in enumerate(t["cols"], 2)}
            for r in t["rows"]:
                ws.cell(row=row, column=1, value=("　" * r["indent"]) + r["label"])
                pos[r["key"]] = row
                checks = []
                for ck, cell in r["cells"].items():
                    ex = cell["excel"]
                    if "src" in ex:
                        f = "=" + rounding(sumifs(ex, y))
                    elif "hsum" in ex:
                        f = "=" + "+".join(f"{colpos[k]}{row}" for k in ex["hsum"])
                    elif "diff" in ex:
                        a, b = ex["diff"]
                        f = f"={colpos[a]}{row}-{colpos[b]}{row}"
                    else:
                        refs = [f"{colpos[ck]}{pos[k]}" for k in ex["vsum"] if k in pos]
                        f = "=" + ("+".join(refs) if refs else "0")
                    c = ws.cell(row=row, column=t["cols"].index(next(x for x in t["cols"] if x[0] == ck)) + 2, value=f)
                    c.number_format = '#,##0;"△"#,##0'
                    checks.append(f"{colpos[ck]}{row}={cell['shown']}")
                    if r["type"] == "sum":
                        c.fill, c.font = TOT, Font(bold=True)
                if r["type"] == "sum":
                    ws.cell(row=row, column=1).font = Font(bold=True)
                if checks:
                    ws.cell(row=row, column=len(t["cols"]) + 2, value=f'=IF(AND({",".join(checks)}),"一致","不一致")')
                row += 1
            for note in t["notes"]:
                ws.cell(row=row, column=1, value=note).font = Font(size=9, color="595959")
                row += 1
            row += 1

    # ---- 文章（状況・評価技法・レベル3） ------------------------------------------------
    wt = wb.create_sheet("注記_文章")
    wt.column_dimensions["A"].width = 30
    wt.column_dimensions["B"].width = 120
    r = 1
    st = g.get("status_text") or {}
    for k, lab in (("policy", "金融商品に対する取組方針"), ("risk", "金融商品の内容及びそのリスク"), ("management", "金融商品に係るリスク管理体制"),
                   ("supplement", "時価等に関する事項についての補足説明")):
        wt.cell(row=r, column=1, value=lab).font = B
        wt.cell(row=r, column=2, value=st.get(k, "")).alignment = Alignment(wrap_text=True)
        r += 1
    for y in ("prior", "cur"):
        nt = calc["notes"][y]
        r += 1
        wt.cell(row=r, column=1, value=g.get("period_names", {}).get(y) or YL[y]).font = B
        r += 1
        if nt["omitted"]:
            wt.cell(row=r, column=1, value="注記を省略した科目")
            wt.cell(row=r, column=2, value="「" + "」「".join(nt["omitted"]) + "」は、短期間で決済されるため時価が帳簿価額に近似することから、注記を省略しております。")
            r += 1
        for t in nt["techniques"]:
            wt.cell(row=r, column=1, value=t["label"])
            wt.cell(row=r, column=2, value=t["text"]).alignment = Alignment(wrap_text=True)
            r += 1
        for x in nt["level3"]:
            wt.cell(row=r, column=1, value=f"レベル3：{x['company']}")
            wt.cell(row=r, column=2, value=f"{x['label']}／{x['name']}：{x['reason']}")
            r += 1
    _all_txt(wt)

    # ---- 確認事項 -----------------------------------------------------------------
    write_loan_sheets(wb, state, calc, unit, rnd)

    ww = wb.create_sheet("確認事項")
    _head(ww, ["年度", "会社", "内容"], {"内容": 110})
    i = 2
    for y in ("prior", "cur"):
        for w in calc["notes"][y]["warnings"]:
            for j, v in enumerate([YL[y], w["company"] if w["company"] == "連結" else f"{w['company']} {cos.get(w['company'], '')}", w["text"]], 1):
                ww.cell(row=i, column=j, value=v)
            i += 1
    _all_txt(ww)
    _ = (MEASURES, ROW_LABELS)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
