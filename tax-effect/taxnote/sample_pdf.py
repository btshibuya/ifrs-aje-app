"""デモ用の法人税申告書（別表四・五（一）・五（二）・七（一））のPDFを作る（簡易様式・架空の会社）

実際の別表に近い並び（区分・行番号・①②…の列）にしてあり、取込み処理の試験にも使う。
"""
from __future__ import annotations

import io
from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

FONT_CANDIDATES = [
    "/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf",
    "/usr/share/fonts/truetype/fonts-japanese-gothic.ttf",
    "C:/Windows/Fonts/msgothic.ttc",
    "C:/Windows/Fonts/meiryo.ttc",
    "C:/Windows/Fonts/YuGothR.ttc",
    "/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc",
]
_font = None


def _font_name() -> str:
    global _font
    if _font:
        return _font
    for p in FONT_CANDIDATES:
        if Path(p).exists():
            try:
                pdfmetrics.registerFont(TTFont("JP", p))
                _font = "JP"
                return _font
            except Exception:
                continue
    raise RuntimeError("日本語フォントが見つかりません（IPAゴシックなどを入れてください）")


def fmt(v) -> str:
    if v is None or v == "":
        return ""
    v = int(round(v))
    return ("△" if v < 0 else "") + f"{abs(v):,}"


def wareki(iso: str) -> str:
    y, m, d = (int(x) for x in iso.split("-"))
    if y >= 2019 and (y, m) >= (2019, 5):
        return f"令和{y - 2018}・{m}・{d}"
    return f"平成{y - 1988}・{m}・{d}"


def _page(c, title: str, form: str, company: str, start: str, end: str, headers: list[list[str]], rows: list, label_w=210,
          addressee: str | None = None):
    f = _font_name()
    W, H = A4
    c.setFont(f, 9)
    c.drawRightString(W - 36, H - 36, form)
    if addressee:
        c.setFont(f, 10)
        c.drawString(36, H - 36, f"{addressee}　殿")
        c.setFont(f, 9)
    c.setFont(f, 13)
    c.drawString(36, H - 56, title)
    c.setFont(f, 8.5)
    c.drawString(36, H - 76, f"事業年度　{wareki(start)} 〜 {wareki(end)}")
    c.drawString(300, H - 76, f"法人名　{company}")
    x0 = 36
    xl = x0 + label_w      # 行番号
    xs = xl + 22           # 金額の列の始まり
    ncol = len(headers)
    cw = (W - 36 - xs) / ncol
    top = H - 92
    hh = 40
    c.setLineWidth(0.6)
    c.rect(x0, top - hh, W - 36 - x0, hh)
    c.setFont(f, 8)
    c.drawCentredString((x0 + xl) / 2, top - hh / 2 - 3, "区　　分")
    for k, h in enumerate(headers):
        cx = xs + cw * k + cw / 2
        c.line(xs + cw * k, top, xs + cw * k, top - hh)
        for j, t in enumerate(h[:-1]):
            c.drawCentredString(cx, top - 11 - j * 10, t)
        c.drawCentredString(cx, top - hh + 5, h[-1])
    c.line(xl, top, xl, top - hh)
    y = top - hh
    rh = 17
    for row in rows:
        if row == "---":
            y -= 8
            continue
        label, no, vals = row
        c.rect(x0, y - rh, W - 36 - x0, rh)
        c.line(xl, y, xl, y - rh)
        for k in range(ncol):
            c.line(xs + cw * k, y, xs + cw * k, y - rh)
        c.setFont(f, 8)
        c.drawString(x0 + 4, y - rh + 5, label)
        if no:
            c.drawCentredString((xl + xs) / 2, y - rh + 5, str(no))
        c.setFont(f, 8.5)
        for k, v in enumerate(vals):
            if v is not None and v != "":
                c.drawRightString(xs + cw * (k + 1) - 4, y - rh + 5, fmt(v) if not isinstance(v, str) else v)
        y -= rh
    return y


def beppyo4(c, co, d):
    rows = [("当期利益又は当期欠損の額", 1, [d["net_income"], d["net_income"] - d["dividend"], d["dividend"]])]
    add_t = [0, 0, 0]
    for k, (lbl, amt, out) in enumerate(d["add"], start=2):
        vals = [amt, None if out else amt, amt if out else None]
        rows.append((lbl, k, vals))
        add_t[0] += amt
        add_t[1 if not out else 2] += amt
    rows.append(("小計", 11, [add_t[0], add_t[1], add_t[2] or None]))
    ded_t = [0, 0, 0]
    for k, (lbl, amt, out) in enumerate(d["ded"], start=12):
        rows.append((lbl, k, [amt, None if out else amt, amt if out else None]))
        ded_t[0] += amt
        ded_t[1 if not out else 2] += amt
    rows.append(("小計", 21, [ded_t[0], ded_t[1], ded_t[2] or None]))
    kari = d["net_income"] + add_t[0] - ded_t[0]
    rows.append(("仮計", 22, [kari, None, None]))
    nd = d.get("nol_deduction", 0)
    rows.append(("欠損金又は災害損失金等の当期控除額", 44, [nd or None, None, nd or None]))
    rows.append(("総計", 45, [kari - nd, None, None]))
    rows.append(("所得金額又は欠損金額", 52, [kari - nd, None, None]))
    _page(c, "所得の金額の計算に関する明細書（簡易様式）", "別表四（簡易様式）", co["name"], d["start"], d["end"],
          [["総　額", "①"], ["留　保", "②"], ["社外流出", "③"]], rows)
    return kari - nd


def beppyo5_1(c, co, d):
    rows = []
    tot = [0, 0, 0, 0]
    for k, (lbl, op, dec, inc) in enumerate(d["b5"], start=1):
        cl = op - dec + inc
        rows.append((lbl, k, [op, dec or None, inc or None, cl]))
        for j, v in enumerate((op, dec, inc, cl)):
            tot[j] += v
    rows.append(("差引合計額", 31, tot))
    rows.append("---")
    rows.append(("Ⅱ　資本金等の額の計算に関する明細書", None, []))
    rows.append(("資本金又は出資金", 32, [d.get("capital", 100_000_000), None, None, d.get("capital", 100_000_000)]))
    _page(c, "利益積立金額及び資本金等の額の計算に関する明細書", "別表五（一）", co["name"], d["start"], d["end"],
          [["期首現在", "利益積立金額", "①"], ["当期の増減", "減", "②"], ["当期の増減", "増", "③"],
           ["差引翌期首現在", "利益積立金額", "④"]], [("Ⅰ　利益積立金額の計算に関する明細書", None, [])] + rows)


def beppyo5_2(c, co, d):
    rows = []
    for k, (lbl, vals) in enumerate(d["b5_2"], start=1):
        op, gen, p1, p2, p3 = vals
        rows.append((lbl, k, [op or None, gen or None, p1 or None, p2 or None, p3 or None, op + gen - p1 - p2 - p3]))
    _page(c, "租税公課の納付状況等に関する明細書", "別表五（二）", co["name"], d["start"], d["end"],
          [["期首現在", "未納税額", "①"], ["当期発生", "税額", "②"], ["充当金取崩し", "による納付", "③"],
           ["仮払経理", "による納付", "④"], ["損金経理", "による納付", "⑤"], ["期末現在", "未納税額", "⑥"]], rows, label_w=150)


def beppyo7_1(c, co, d):
    rows = []
    tot = [0, 0, 0]
    for k, (st, en, kind, a, used) in enumerate(d.get("nol", []), start=1):
        lbl = f"{wareki(st)}〜{wareki(en)}　{kind}"
        rows.append((lbl, k, [a, used or None, a - used]))
        tot[0] += a
        tot[1] += used
        tot[2] += a - used
    if d.get("nol_current"):
        rows.append(("当期分　欠損金額", 12, [d["nol_current"], None, d["nol_current"]]))
        tot[0] += d["nol_current"]
        tot[2] += d["nol_current"]
    rows.append(("計", 13, tot))
    _page(c, "欠損金の損金算入等に関する明細書（簡易様式）", "別表七（一）（簡易様式）", co["name"], d["start"], d["end"],
          [["控除未済", "欠損金額", "①"], ["当期控除額", "②"], ["翌期繰越額", "③"]], rows, label_w=240)


def beppyo1(c, co, d):
    rows = [("所得金額又は欠損金額", 1, [d.get("_income"), None]),
            ("法人税額", 2, [round(max(d.get("_income") or 0, 0) * 0.232), None]),
            ("法人税額の特別控除額", 3, [d.get("beppyo1_credit"), None])]
    _page(c, "各事業年度の所得に係る申告書（簡易様式・法人税額の計算）", "別表一（簡易様式）", co["name"], d["start"], d["end"],
          [["金　額", "①"], ["備　考", "②"]], rows, label_w=260)


def local_vintage(c, co, d, key, title, form, header3):
    rows = []
    for k, (st, en, a, used) in enumerate(d.get(key, []), start=1):
        rows.append((f"{wareki(st)}〜{wareki(en)}", k, [a, used or None, a - used]))
    _page(c, title, form, co["name"], d["start"], d["end"],
          [["控除未済額", "①"], ["当期控除額", "②"], [header3, "③"]], rows, label_w=240)


LOCAL_FORMS = {
    "6": ("道府県民税・事業税・特別法人事業税の確定申告書（簡易様式）", "第六号様式（簡易様式）"),
    "20": ("市町村民税の確定申告書（簡易様式）", "第二十号様式（簡易様式）"),
}


def local_return(c, co, d, form: str, addressee: str, kintou: float, note: str):
    """地方税の申告書（第六号様式＝道府県民税・事業税、第二十号様式＝市町村民税）の均等割の部分"""
    title, form_name = LOCAL_FORMS[form]
    rows = [("均等割額", 1, [kintou, None]), (f"（区分）{note}", None, [])]
    _page(c, title, form_name, co["name"], d["start"], d["end"], [["金　額", "①"], ["備　考", "②"]], rows,
          label_w=260, addressee=addressee)


def make_return_pdf(co: dict, d: dict) -> tuple[bytes, float]:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    c.setTitle(f"法人税申告書（デモ）{co['name']} {d['end']}")
    income = beppyo4(c, co, d)
    c.showPage()
    beppyo5_1(c, co, d)
    c.showPage()
    beppyo5_2(c, co, d)
    c.showPage()
    if d.get("nol") or d.get("nol_current"):
        beppyo7_1(c, co, d)
        c.showPage()
    if d.get("beppyo1_credit") is not None:
        beppyo1(c, co, {**d, "_income": income})
        c.showPage()
    if d.get("local_ent_nol"):
        local_vintage(c, co, d, "local_ent_nol", "欠損金額等及び災害損失金の控除明細書（簡易様式）", "第六号様式別表九（簡易様式）", "翌期繰越額")
        c.showPage()
    if d.get("local_inh"):
        local_vintage(c, co, d, "local_inh", "控除対象通算適用前欠損調整額の明細（簡易様式）", "住民税（簡易様式）", "翌期繰越額")
        c.showPage()
    for form, addressee, amt, note in d.get("kintou", []):
        local_return(c, co, d, form, addressee, amt, note)
        c.showPage()
    c.save()
    return buf.getvalue(), income
