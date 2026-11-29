"""収集パッケージ（子会社に配る Excel）の出力と取込み

出力：会社×年度の今の入力内容（空なら空の様式）を Excel にして配る。科目・区分は日本語の選択肢（入力規則）。
取込み：記入された Excel を読み、明細・試算表・割引率・返済予定表・定性情報を会社×年度に反映する。
        すべての値に「ファイル・シート・行」の出典を付ける（原本は SHA-256 の名前で保存）。
金額はすべて現地通貨（在外子会社は外貨）。率は ％ で記入する（1.2 → 1.2%）。
"""
from __future__ import annotations

import io
import re
from datetime import date, datetime

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

from .masters import ACC, ACCOUNTS, FV_METHODS, HOLDINGS, QUAL_QUESTIONS, SEC_TYPES, TB_KEYS
from .models import YEAR_LABELS, new_id

FORMAT_VERSION = "FINNOTE-PKG-1"
METHOD_SHORT = {"quoted": "相場価格", "dcf": "割引計算", "book": "帳簿価額", "manual": "その他"}
REPAY = {"equal": "元金均等", "bullet": "満期一括", "annuity": "元利均等"}
YES = ("○", "〇", "1", "TRUE", "True", "はい")

ITEM_COLS = [
    ("id", "ID（変更しない・新しい行は空欄）", 14), ("account", "科目", 28), ("name", "銘柄・相手先・内容", 26),
    ("holding", "保有区分（有価証券）", 20), ("sec_type", "種類（有価証券）", 10),
    ("book", "計上額", 16), ("fv", "時価", 16), ("cost", "取得原価（その他有価証券）", 16), ("redemption", "償還・返済予定額（計上額と異なる場合）", 16),
    ("fv_method", "時価の算定方法", 12), ("level", "レベル（空欄は自動判定）", 10), ("level_reason", "レベルの理由・観察できないインプット", 30),
    ("unobservable", "重要な観察できないインプットを使う（○）", 12), ("dr", "割引率（％）", 10), ("dr_basis", "割引率の根拠", 26),
    ("maturity", "最終期日（償還日・返済期限）", 14), ("method", "返済方法", 10), ("rate", "契約利率（％）", 10), ("freq", "返済・利払の間隔（月）", 10),
    ("ic", "グループ内の相手先（会社コード）", 12), ("memo", "備考", 24),
    ("lender", "借入先・貸付先（金融機関名など）", 24), ("branch", "支店", 14), ("start", "実行日（借入日・貸付日・発行日）", 14),
    ("anchor", "利払・返済の基準日（約定の支払日の1つ）", 14), ("collateral", "担保（社債・借入金）", 14),
    ("currency", "通貨（国内会社の外貨建て。円は空欄）", 10), ("prepay", "利息の前払い・前取り（○）", 10),
    ("yint_actual", "当期の受取・支払利息（実際・元帳の額・会社の通貨）", 16), ("yint_override", "当期の利息は実際の額を優先（○）", 10),
    ("acc_actual", "期末の未収・未払（前受・前払）利息（実際・会社の通貨）", 16), ("acc_override", "未収・未払利息は実際の額を優先（○）", 10),
]
HEAD_FILL = PatternFill("solid", fgColor="EEF3FB")
INPUT_FILL = PatternFill("solid", fgColor="FFFDE7")
BOLD = Font(bold=True, color="14254A")


def _inv(d: dict) -> dict:
    return {v: k for k, v in d.items()}


def _head(ws, cols):
    for j, (_, label, w) in enumerate(cols, 1):
        c = ws.cell(row=1, column=j, value=label)
        c.font, c.fill = BOLD, HEAD_FILL
        c.alignment = Alignment(wrap_text=True, vertical="center")
        ws.column_dimensions[c.column_letter].width = w
    ws.row_dimensions[1].height = 42
    ws.freeze_panes = "A2"


def _list_validation(ws, col_letter: str, values: list[str], rows: int = 500):
    formula = '"' + ",".join(values) + '"'
    if len(formula) > 255:   # Excel の選択肢の文字の上限（超えると Excel が修復のメッセージを出す）。超えるときは選択肢を付けない
        return
    dv = DataValidation(type="list", formula1=formula, allow_blank=True)
    dv.add(f"{col_letter}2:{col_letter}{rows}")
    ws.add_data_validation(dv)


def _pct(v):
    return None if v is None or v == "" else round(float(v) * 100, 10)


def export_package(company: dict, year: str, cy: dict, group: dict, group_codes: list[str]) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "説明"
    cur = (cy.get("currency") or company.get("currency") or "JPY").upper()
    lines = [
        f"金融商品の注記 収集パッケージ（{group.get('name', '')}）",
        "",
        f"会社：{company['code']} {company['name']}　　年度：{YEAR_LABELS.get(year, year)}（期末日 {cy.get('fy_end') or ''}）　　通貨：{cur}",
        "",
        "【記入のしかた】",
        "1. 「基本情報」：期末日・通貨を確かめ、在外子会社は期末日の為替レート（1通貨あたり円）と根拠を記入してください。",
        "2. 「試算表」：貸借対照表の残高（現地通貨）を記入してください。明細の合計と照合します。",
        "3. 「明細」：金融商品を1行ずつ記入してください（銘柄・借入先・契約ごと）。金額はすべて現地通貨です。",
        "   ・科目・保有区分・種類・時価の算定方法・返済方法は、セルの▼から選んでください。",
        "   ・時価の算定方法が「割引計算」の行は、時価の欄は空欄で構いません（親会社のツールで計算します）。",
        "     返済予定表（「返済予定表」シート）を記入するか、最終期日・返済方法・契約利率・間隔を記入してください。",
        "   ・割引率は、明細の行に記入するか、「割引率」シートに科目ごとの既定値を記入してください。",
        "   ・グループ会社との貸付金・借入金などは「グループ内の相手先」に会社コードを記入してください（連結で消去します）。",
        "   ・ID の列は変更しないでください（新しい行は空欄のまま）。",
        "   ・借入金・貸付金・社債は、借入先・貸付先（金融機関名）と支店、実行日、利払・返済の基準日（約定の支払日のどれか1つ。例：毎年3月・9月末なら 2027/3/31）を記入してください。",
        "     基準日から未収・未払利息（直前の約定日から期末日までの日割り）と当期の利息を計算し、グループ内取引の消去額にも使います。",
        "4. 「返済予定表」：分割返済の借入金・貸付金などの各回の元本・利息（期末日より後の分）。",
        "5. 「定性情報」：質問に回答してください。",
        "",
        f"グループの会社コード：{'、'.join(group_codes)}",
        f"様式の版：{FORMAT_VERSION}",
    ]
    for i, t in enumerate(lines, 1):
        ws.cell(row=i, column=1, value=t)
    ws["A1"].font = Font(bold=True, size=14, color="14254A")
    ws.column_dimensions["A"].width = 120

    b = wb.create_sheet("基本情報")
    rate = (cy.get("fx") or {}).get("rate")
    rows = [("会社コード", company["code"]), ("会社名", company["name"]), ("年度", YEAR_LABELS.get(year, year)), ("年度コード", year),
            ("期末日", cy.get("fy_end")), ("通貨", cur), ("期末レート（1通貨あたり円・円の会社は1）", rate if cur != "JPY" else 1),
            ("レートの根拠", (cy.get("fx") or {}).get("basis") or ""),
            ("期中平均レート（在外子会社：利息の換算）", (cy.get("fx") or {}).get("avg") if cur != "JPY" else None),
            ("期中平均レートの根拠", (cy.get("fx") or {}).get("avg_basis") or ""), ("様式の版", FORMAT_VERSION)]
    for i, (k, v) in enumerate(rows, 1):
        b.cell(row=i, column=1, value=k).font = BOLD
        c = b.cell(row=i, column=2, value=v)
        if k in ("期末レート（1通貨あたり円・円の会社は1）", "レートの根拠", "期中平均レート（在外子会社：利息の換算）", "期中平均レートの根拠"):
            c.fill = INPUT_FILL
    b.column_dimensions["A"].width = 40
    b.column_dimensions["B"].width = 40

    t = wb.create_sheet("試算表")
    _head(t, [("key", "科目キー（変更しない）", 14), ("label", "科目", 40), ("amount", f"残高（{cur}）", 20)])
    for i, (k, label) in enumerate(TB_KEYS, 2):
        t.cell(row=i, column=1, value=k)
        t.cell(row=i, column=2, value=label)
        c = t.cell(row=i, column=3, value=(cy.get("tb") or {}).get(k))
        c.fill, c.number_format = INPUT_FILL, "#,##0.00" if cur != "JPY" else "#,##0"

    r = wb.create_sheet("割引率")
    _head(r, [("key", "科目キー（変更しない）", 14), ("label", "科目", 40), ("rate", "既定の割引率（％）", 18), ("basis", "割引率の根拠", 50)])
    dcf_accts = [a for a in ACCOUNTS if not a["short"] and a["key"] not in ("securities", "derivatives")]
    for i, a in enumerate(dcf_accts, 2):
        dd = (cy.get("dr") or {}).get(a["key"]) or {}
        r.cell(row=i, column=1, value=a["key"])
        r.cell(row=i, column=2, value=a["label"])
        r.cell(row=i, column=3, value=_pct(dd.get("rate"))).fill = INPUT_FILL
        r.cell(row=i, column=4, value=dd.get("basis") or "").fill = INPUT_FILL

    m = wb.create_sheet("明細")
    _head(m, ITEM_COLS)
    col = {k: j for j, (k, _, _) in enumerate(ITEM_COLS, 1)}
    for i, it in enumerate(cy.get("items") or [], 2):
        t_ = it.get("terms") or {}
        vals = {
            "id": it["id"], "account": ACC.get(it["account"], {}).get("label", it["account"]), "name": it.get("name"),
            "holding": HOLDINGS.get(it.get("holding")) if it["account"] == "securities" else None,
            "sec_type": SEC_TYPES.get(it.get("sec_type")) if it["account"] == "securities" else None,
            "book": it.get("book"), "fv": it.get("fv"), "cost": it.get("cost"), "redemption": it.get("redemption"),
            "fv_method": METHOD_SHORT.get(it.get("fv_method")), "level": it.get("level"), "level_reason": it.get("level_reason"),
            "unobservable": "○" if it.get("unobservable") else None, "dr": _pct(it.get("dr")), "dr_basis": it.get("dr_basis"),
            "maturity": it.get("maturity"), "method": REPAY.get(t_.get("method")), "rate": _pct(t_.get("rate")), "freq": t_.get("freq"),
            "ic": it.get("ic") or None, "memo": it.get("memo"),
            "lender": it.get("lender") or None, "branch": it.get("branch") or None, "start": it.get("start"), "anchor": it.get("anchor"),
            "collateral": it.get("collateral") or None,
            "currency": it.get("currency") or None, "prepay": "○" if (it.get("terms") or {}).get("prepay") else None,
            "yint_actual": it.get("yint_actual"), "yint_override": "○" if it.get("yint_override") else None,
            "acc_actual": it.get("acc_actual"), "acc_override": "○" if it.get("acc_override") else None,
        }
        for k, v in vals.items():
            m.cell(row=i, column=col[k], value=v)
    for k in ("book", "fv", "cost", "redemption"):
        for i in range(2, 501):
            m.cell(row=i, column=col[k]).number_format = "#,##0.00" if cur != "JPY" else "#,##0"
    L = lambda k: m.cell(row=1, column=col[k]).column_letter  # noqa: E731
    _list_validation(m, L("account"), [a["label"] for a in ACCOUNTS])
    _list_validation(m, L("holding"), list(HOLDINGS.values()))
    _list_validation(m, L("sec_type"), list(SEC_TYPES.values()))
    _list_validation(m, L("fv_method"), list(METHOD_SHORT.values()))
    _list_validation(m, L("level"), ["1", "2", "3"])
    _list_validation(m, L("unobservable"), ["○"])
    _list_validation(m, L("method"), list(REPAY.values()))
    _list_validation(m, L("ic"), [c for c in group_codes if c != company["code"]] or [""])

    c = wb.create_sheet("返済予定表")
    _head(c, [("id", "明細のID（明細シートのID。新しい行は銘柄名でも可）", 22), ("name", "銘柄・相手先（参考）", 26), ("date", "支払日", 14),
              ("principal", "元本", 16), ("interest", "利息", 16)])
    i = 2
    for it in cy.get("items") or []:
        for row in it.get("cf") or []:
            for j, v in enumerate([it["id"], it.get("name"), row.get("date"), row.get("principal"), row.get("interest")], 1):
                c.cell(row=i, column=j, value=v)
            i += 1

    fr = wb.create_sheet("為替レート")
    _head(fr, [("currency", "通貨", 10), ("date", "日付（期末日・利払日）", 16), ("rate", "レート（1通貨あたり円）", 18), ("basis", "根拠", 40)])
    rates = list(cy.get("fx_rates") or [])
    have = {((e.get("currency") or "").upper(), e.get("date")) for e in rates}
    for c_ in sorted({(it.get("currency") or "").upper() for it in cy.get("items") or [] if (it.get("currency") or "").upper() not in ("", "JPY")}):
        if (c_, cy.get("fy_end")) not in have:
            rates.append({"currency": c_, "date": cy.get("fy_end"), "rate": None, "basis": "期末日の為替相場（TTM）"})
    for i, e in enumerate(rates, 2):
        for j, k in enumerate(("currency", "date", "rate", "basis"), 1):
            c = fr.cell(row=i, column=j, value=e.get(k))
            if k in ("rate", "basis"):
                c.fill = INPUT_FILL
    fr.cell(row=1, column=6, value="国内会社の外貨建ての借入金・貸付金：期末日のレートと、当期の利払日のレートを記入してください（利息は利払日のレートで円に換算します）")

    q = wb.create_sheet("定性情報")
    _head(q, [("key", "キー", 18), ("q", "質問", 60), ("a", "回答", 80)])
    for i, (k, text) in enumerate(QUAL_QUESTIONS, 2):
        q.cell(row=i, column=1, value=k)
        q.cell(row=i, column=2, value=text)
        cell = q.cell(row=i, column=3, value=(cy.get("qual") or {}).get(k) or "")
        cell.fill = INPUT_FILL
        cell.alignment = Alignment(wrap_text=True)
    # 収集パッケージには数式を置かない：銘柄・備考・会社名などが「=」や「#N/A」で始まっても、文字として書く（取り込むと同じ文字に戻る）
    for sh in wb.worksheets:
        for row in sh.iter_rows():
            for c in row:
                if isinstance(c.value, str) and c.data_type in ("f", "e"):
                    c.data_type = "s"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ---- 取込み ------------------------------------------------------------------------------
_ZEN = str.maketrans("０１２３４５６７８９．，－＋％", "0123456789.,-+%")


def _num(v, errors, where):
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().translate(_ZEN).replace(",", "").replace("△", "-").replace("▲", "-").replace("−", "-").replace("%", "")
    if not re.fullmatch(r"[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?", s):   # Web版と同じ規則（全角の数字・記号は半角に直してから）
        errors.append(f"{where}：数値として読めません「{v}」")
        return None
    return float(s)


def _date(v, errors, where):
    if v is None or v == "":
        return None
    if isinstance(v, datetime):
        return v.date().isoformat()
    if isinstance(v, date):
        return v.isoformat()
    s = str(v).strip().translate(_ZEN).replace("／", "/").replace("/", "-").replace(".", "-")
    m = re.fullmatch(r"([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})", s)   # 2027/3/31・2027-03-31・2027.3.31（月・日は1桁でも可）
    try:
        if not m:
            raise ValueError
        return date(int(m[1]), int(m[2]), int(m[3])).isoformat()
    except ValueError:
        errors.append(f"{where}：日付として読めません「{v}」（2027/3/31 の形で記入してください）")
        return None


def _pct_value(cell, errors, where):
    """率のセル：％の数（1.5）で記入する様式。Excel で「1.5%」と打つと 0.015 と％書式で保存されるので、その場合は100倍に戻す"""
    v = _num(cell.value, errors, where)
    fmt = re.sub(r'"[^"]*"|\\.', "", cell.number_format or "")   # 0.00"%" のような文字としての％は除く
    if v is not None and isinstance(cell.value, (int, float)) and "%" in fmt:
        v = v * 100
    return v


def parse_package(data: bytes, filename: str) -> dict:
    """戻り値：{code, year, fy_end, currency, fx, tb, dr, items, qual, src{パス: {sheet,row,text}}, errors, warnings}"""
    errors: list[str] = []
    warnings: list[str] = []
    try:
        wb = load_workbook(io.BytesIO(data), data_only=True)
    except Exception as e:  # noqa: BLE001
        return {"errors": [f"Excel を開けませんでした：{e}"]}
    need = ["基本情報", "試算表", "明細"]
    miss = [s for s in need if s not in wb.sheetnames]
    if miss:
        return {"errors": [f"収集パッケージのシートがありません：{'、'.join(miss)}（このツールで出力した様式を使ってください）"]}
    src: dict = {}

    def S(path, sheet, row, text, col=None):
        src[path] = {"type": "excel", "file": filename, "sheet": sheet, "row": row, "col": col, "text": text}

    basic = {}
    for row in wb["基本情報"].iter_rows(min_row=1, values_only=True):
        if row and row[0]:
            basic[str(row[0]).strip()] = row[1] if len(row) > 1 else None
    code = str(basic.get("会社コード") or "").strip()
    year = str(basic.get("年度コード") or "").strip()
    cur = str(basic.get("通貨") or "JPY").strip().upper()
    fy_end = _date(basic.get("期末日"), errors, "基本情報 期末日")
    rate_key = next((k for k in basic if k.startswith("期末レート")), None)
    rate = _num(basic.get(rate_key), errors, "基本情報 期末レート") if rate_key else None
    if cur == "JPY":
        rate = 1.0
    elif not rate:
        warnings.append("在外子会社の期末レートが空欄です")
    rate_row = list(basic).index(rate_key) + 1 if rate_key else None
    if rate_row and cur != "JPY":
        S("fx.rate", "基本情報", rate_row, f"期末レート {rate}", "B")
    fx = {"rate": rate, "basis": basic.get("レートの根拠") or ""}
    avg = _num(basic.get("期中平均レート（在外子会社：利息の換算）"), errors, "基本情報 期中平均レート") if cur != "JPY" else None
    if avg is not None:
        fx["avg"], fx["avg_basis"] = avg, basic.get("期中平均レートの根拠") or ""
        S("fx.avg", "基本情報", list(basic).index("期中平均レート（在外子会社：利息の換算）") + 1, f"期中平均レート {avg}", "B")

    tb = {}
    for i, row in enumerate(wb["試算表"].iter_rows(min_row=2, values_only=True), 2):
        if not row or not row[0]:
            continue
        k = str(row[0]).strip()
        v = _num(row[2] if len(row) > 2 else None, errors, f"試算表 {i}行")
        if v is not None:
            tb[k] = v
            S(f"tb.{k}", "試算表", i, f"{row[1]}：{row[2]}", "C")

    dr = {}
    if "割引率" in wb.sheetnames:
        for i, cells in enumerate(wb["割引率"].iter_rows(min_row=2), 2):
            row = [c.value for c in cells]
            if not row or not row[0]:
                continue
            key = str(row[0]).strip()
            v = _pct_value(cells[2], errors, f"割引率 {i}行")
            if v is not None:
                dr[key] = {"rate": v / 100, "basis": row[3] or ""}
                S(f"dr.{key}.rate", "割引率", i, f"{row[1]}：{v}％　{row[3] or ''}", "C")

    acc_by_label = {a["label"]: a["key"] for a in ACCOUNTS} | {a["key"]: a["key"] for a in ACCOUNTS}
    hold = _inv(HOLDINGS)
    sect = _inv(SEC_TYPES)
    meth = _inv(METHOD_SHORT) | _inv(FV_METHODS)
    rep = _inv(REPAY)
    items = []
    by_ref: dict = {}
    keys = [k for k, _, _ in ITEM_COLS]
    letters = {k: wb["明細"].cell(row=1, column=j).column_letter for j, k in enumerate(keys, 1)}
    seen_ids = set()
    for i, cells in enumerate(wb["明細"].iter_rows(min_row=2), 2):
        row = [c.value for c in cells]
        cmap = dict(zip(keys, cells))
        v = dict(zip(keys, list(row) + [None] * (len(keys) - len(row))))
        if not any(x not in (None, "") for k, x in v.items() if k != "id"):
            continue
        w = f"明細 {i}行"
        acc = acc_by_label.get(str(v["account"] or "").strip())
        if not acc:
            errors.append(f"{w}：科目「{v['account']}」が選択肢にありません")
            continue
        iid = str(v["id"] or "").strip() or new_id()
        if iid in seen_ids:
            errors.append(f"{w}：ID「{iid}」が重複しています（行をコピーしたときは ID を空欄にしてください）")
            iid = new_id()
        seen_ids.add(iid)
        it = {"id": iid, "account": acc, "name": str(v["name"] or "").strip(),
              "holding": hold.get(str(v["holding"] or "").strip(), "afs") if acc == "securities" else None,
              "sec_type": sect.get(str(v["sec_type"] or "").strip()) if acc == "securities" else None,
              "book": _num(v["book"], errors, w + " 計上額"), "fv": _num(v["fv"], errors, w + " 時価"),
              "cost": _num(v["cost"], errors, w + " 取得原価"), "redemption": _num(v["redemption"], errors, w + " 償還・返済予定額"),
              "fv_method": meth.get(str(v["fv_method"] or "").strip()), "level": None,
              "level_reason": str(v["level_reason"] or "").strip(), "unobservable": str(v["unobservable"] or "").strip() in ("○", "〇", "1", "TRUE", "True", "はい"),
              "dr": None, "dr_basis": str(v["dr_basis"] or "").strip(), "maturity": _date(v["maturity"], errors, w + " 最終期日"),
              "terms": None, "cf": [], "ic": str(v["ic"] or "").strip(), "memo": str(v["memo"] or "").strip(),
              "lender": str(v["lender"] or "").strip(), "branch": str(v["branch"] or "").strip(),
              "start": _date(v["start"], errors, w + " 実行日"), "anchor": _date(v["anchor"], errors, w + " 利払・返済の基準日"),
              "collateral": str(v["collateral"] or "").strip(), "currency": str(v["currency"] or "").strip().upper(),
              "yint_actual": _num(v["yint_actual"], errors, w + " 当期の利息（実際）"), "yint_override": str(v["yint_override"] or "").strip() in YES,
              "acc_actual": _num(v["acc_actual"], errors, w + " 未収・未払利息（実際）"), "acc_override": str(v["acc_override"] or "").strip() in YES}
        if v["fv_method"] and not it["fv_method"]:
            errors.append(f"{w}：時価の算定方法「{v['fv_method']}」が選択肢にありません")
        if acc == "securities" and v["holding"] and str(v["holding"]).strip() not in hold:
            errors.append(f"{w}：保有区分「{v['holding']}」が選択肢にありません")
        lv = _num(v["level"], errors, w + " レベル")
        if lv is not None:
            if lv in (1, 2, 3):
                it["level"] = int(lv)
            else:
                errors.append(f"{w}：レベルは 1・2・3 のいずれかです")
        if acc == "securities" and it["holding"] != "no_market" and not it["sec_type"]:
            errors.append(f"{w}：有価証券の種類（株式・債券・その他）が空欄か選択肢にありません")
        d_ = _pct_value(cmap["dr"], errors, w + " 割引率") if "dr" in cmap else None
        it["dr"] = d_ / 100 if d_ is not None else None
        if v["method"]:
            mm = rep.get(str(v["method"]).strip())
            if not mm:
                errors.append(f"{w}：返済方法「{v['method']}」が選択肢にありません")
            else:
                r_ = _pct_value(cmap["rate"], errors, w + " 契約利率") if "rate" in cmap else None
                fq = _num(v["freq"], errors, w + " 間隔")
                if r_ is None and v["rate"] in (None, ""):
                    errors.append(f"{w}：契約利率が空欄です（無利息なら 0 と記入してください。空欄のままでは 0% として計算します）")
                if fq is not None and not (1 <= fq <= 12 and float(fq).is_integer()):
                    errors.append(f"{w}：返済・利払の間隔は 1〜12 の整数（か月）で記入してください")
                    fq = None
                it["terms"] = {"method": mm, "rate": (r_ or 0) / 100, "freq": int(fq) if fq else (12 if mm == "bullet" else 6),
                               "prepay": str(v["prepay"] or "").strip() in YES}
        elif v["rate"] not in (None, "") or v["freq"] not in (None, "") or v["prepay"] not in (None, ""):
            errors.append(f"{w}：返済方法が空欄のため、契約利率・間隔を使いません（返済予定表を入力した借入金も、返済方法を選んでください）")
        txt = f"{v['account']}／{v['name'] or ''}"
        for k in ("yint_actual", "acc_actual"):
            if it[k] is not None:
                S(f"items.{iid}.{k}", "明細", i, f"{txt}　{dict((a, b) for a, b, _ in ITEM_COLS)[k]}：{v[k]}", letters[k])
        for k in ("book", "fv", "cost", "redemption", "dr"):
            if it.get(k) is not None:
                shownv = f"{it[k] * 100:g}％" if k == "dr" else v[k]
                S(f"items.{iid}.{k}", "明細", i, f"{txt}　{dict((a, b) for a, b, _ in ITEM_COLS)[k]}：{shownv}", letters[k])
        if it["terms"]:
            S(f"items.{iid}.terms.rate", "明細", i, f"{txt}　契約利率：{it['terms']['rate'] * 100:g}％", letters["rate"])
            S(f"items.{iid}.terms.method", "明細", i, f"{txt}　返済方法：{v['method']}　間隔：{v['freq'] or ''}か月", letters["method"])
        if it["maturity"]:
            S(f"items.{iid}.maturity", "明細", i, f"{txt}　最終期日：{it['maturity']}", letters["maturity"])
        if it["anchor"]:
            S(f"items.{iid}.anchor", "明細", i, f"{txt}　利払・返済の基準日：{it['anchor']}", letters["anchor"])
        if it["start"]:
            S(f"items.{iid}.start", "明細", i, f"{txt}　実行日：{it['start']}", letters["start"])
        if it["level"]:
            S(f"items.{iid}.level", "明細", i, f"{txt}　レベル：{it['level']}", letters["level"])
        items.append(it)
        by_ref[iid] = it
        if it["name"]:
            by_ref.setdefault(it["name"], it)

    if "返済予定表" in wb.sheetnames:
        for i, row in enumerate(wb["返済予定表"].iter_rows(min_row=2, values_only=True), 2):
            if not row or not any(x not in (None, "") for x in row):
                continue
            ref = str(row[0] or "").strip()
            it = by_ref.get(ref) or by_ref.get(str(row[1] or "").strip())
            w = f"返済予定表 {i}行"
            if not it:
                errors.append(f"{w}：明細のID・銘柄「{ref or row[1]}」が明細シートにありません")
                continue
            dt = _date(row[2], errors, w + " 支払日")
            p = _num(row[3], errors, w + " 元本")
            n = _num(row[4] if len(row) > 4 else None, errors, w + " 利息")
            if not dt:
                if row[2] in (None, ""):
                    errors.append(f"{w}：支払日が空欄です")
                continue
            k = len(it["cf"])
            it["cf"].append({"date": dt, "principal": p or 0.0, "interest": n or 0.0})
            S(f"items.{it['id']}.cf.{k}.principal", "返済予定表", i, f"{it['name']} {dt} 元本：{row[3]}", "D")
            S(f"items.{it['id']}.cf.{k}.interest", "返済予定表", i, f"{it['name']} {dt} 利息：{row[4] if len(row) > 4 else ''}", "E")

    fx_rates = []
    if "為替レート" in wb.sheetnames:
        for i, row in enumerate(wb["為替レート"].iter_rows(min_row=2, max_col=4, values_only=True), 2):
            if not row or not any(x not in (None, "") for x in row):
                continue
            w = f"為替レート {i}行"
            c_ = str(row[0] or "").strip().upper()
            dt = _date(row[1], errors, w + " 日付")
            rt = _num(row[2] if len(row) > 2 else None, errors, w + " レート")
            if not c_ or not dt:
                errors.append(f"{w}：通貨と日付を記入してください")
                continue
            if rt is None:
                continue
            fx_rates.append({"currency": c_, "date": dt, "rate": rt, "basis": str(row[3] or "").strip() if len(row) > 3 else ""})
            S(f"fx_rates.{c_}.{dt}", "為替レート", i, f"{c_} {dt}：{row[2]}", "C")

    qual = {}
    if "定性情報" in wb.sheetnames:
        for row in wb["定性情報"].iter_rows(min_row=2, values_only=True):
            if row and row[0] and len(row) > 2 and row[2]:
                qual[str(row[0])] = str(row[2])
    return {"code": code, "year": year, "fy_end": fy_end, "currency": cur, "fx": fx, "tb": tb, "dr": dr, "items": items,
            "fx_rates": fx_rates, "qual": qual, "src": src, "errors": errors, "warnings": warnings}


def apply_package(cy: dict, parsed: dict, doc_id: int) -> dict:
    """取り込んだ内容で会社×年度を置き換える（出典にファイルの番号を付ける）"""
    cy = dict(cy)
    for k in ("fy_end", "currency", "fx", "tb", "dr", "items", "fx_rates", "qual"):
        if parsed.get(k) is not None:
            cy[k] = parsed[k]
    cy["src"] = {p: {**s, "doc": doc_id} for p, s in parsed["src"].items()}
    cy.setdefault("status", {})["package"] = doc_id
    return cy
