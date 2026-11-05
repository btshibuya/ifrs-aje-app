"""法人税申告書（PDF）からの取込み

対象の別表（テキストを含むPDF。e-Taxソフト・申告ソフトから出力したもの）
  別表四      所得の金額の計算に関する明細書      → 所得金額、社外流出項目（永久差異）
  別表五（一）利益積立金額の計算に関する明細書    → 一時差異（期首①・期末④）
  別表五（二）租税公課の納付状況等に関する明細書  → 未払事業税（事業税の当期分の期末未納税額⑥）
  別表七（一）欠損金の損金算入等に関する明細書    → 繰越欠損金（事業年度別の翌期繰越額）

取り込んだ値には、ページ・座標・元の文字列を必ず付ける（画面でPDF上をハイライトして確認する）。
読み取れなかった値は、画面でPDF上の数字を押して割り当てられる（words を返す）。
スキャン画像のPDF（文字を含まないもの）は対象外。
"""
from __future__ import annotations

import io
import re
import unicodedata

import pdfplumber

from notekit.pdfkit import (  # noqa: F401  共通部品（行と列・値と座標・和暦）
    AUTH_RE, CIRCLED, ERA, NUM_RE, TOTAL_WORDS, _bbox, _columns, _is_total, _lines, _nfkc, _rows, _val,
    page_words, parse_amount, parse_era_date)
from notekit.pdfkit import detect_form as _detect_form

FORMS = [
    ("beppyo4", "別表四", ["所得の金額の計算に関する明細書"]),
    ("beppyo5_1", "別表五（一）", ["利益積立金額及び資本金等の額の計算に関する明細書", "利益積立金額の計算に関する明細書"]),
    ("beppyo5_2", "別表五（二）", ["租税公課の納付状況等に関する明細書"]),
    ("beppyo7_1", "別表七（一）", ["欠損金の損金算入等に関する明細書", "欠損金又は災害損失金の損金算入等に関する明細書"]),
    ("beppyo1", "別表一", ["法人税額の特別控除額"]),
    ("local6_9", "第六号様式別表九（事業税の欠損金）", ["欠損金額等及び災害損失金の控除明細書"]),
    ("local_inh", "住民税の控除対象額", ["控除対象通算適用前欠損調整額", "控除対象還付法人税額", "控除対象個別帰属調整額"]),
    ("local6", "第六号様式（道府県民税・事業税の申告書）", [("第六号様式", "均等割")]),
    ("local20", "第二十号様式（市町村民税の申告書）", [("第二十号様式", "均等割")]),
]
REQUIRED_FORMS = ("beppyo4", "beppyo5_1", "beppyo5_2")  # 見つからないときに知らせる別表














def detect_form(text: str) -> tuple[str, str] | None:
    return _detect_form(text, FORMS)










def extract(pdf_bytes: bytes, fy_end: str | None = None) -> dict:
    """PDF全体を読み、別表ごとの取込み候補を返す"""
    found: list[dict] = []
    out = {"pages": 0, "forms": [], "taxable_income": None, "perm": [], "temp": [], "enterprise_tax": None,
           "nol": [], "pretax_profit": None, "nol_deduction": None,
           "tax_credits": None, "nol_ent": [], "nol_inh": [], "kintou": [], "per_capita": None, "messages": []}
    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        out["pages"] = len(pdf.pages)
        for pno, pg in enumerate(pdf.pages, start=1):
            text = pg.extract_text() or ""
            if not text.strip():
                out["messages"].append(f"{pno}ページ：文字が読み取れません（スキャン画像の可能性）")
                continue
            f = detect_form(text)
            if not f:
                continue
            key, name = f
            words = pg.extract_words(keep_blank_chars=False, use_text_flow=False)
            lines = _lines(words)
            cols = _columns(lines)
            if not cols:
                out["messages"].append(f"{pno}ページ（{name}）：列の見出し（①②…）が見つかりません")
                continue
            rows = _rows(lines, cols, cols[0]["top"])
            out["forms"].append({"form": key, "name": name, "page": pno, "rows": len(rows)})
            m = AUTH_RE.search(re.sub(r"\s", "", text))
            out["_page_text_auth"] = m.group(1) if m else ""
            getattr(_Parsers, key)(rows, pno, name, out, fy_end)
            found.append(key)
    for key, name, _ in FORMS:
        if key in REQUIRED_FORMS and key not in found and not any(k.startswith("local") for k in found):
            out["messages"].append(f"{name} が見つかりませんでした")
    if out["kintou"]:
        hits = out["kintou"]
        h0 = dict(hits[0])
        h0["value"] = sum(x["value"] for x in hits)
        h0["label"] = "住民税均等割（" + "、".join(f"{x['label']} {x['value']:,.0f}円" for x in hits) + "）"
        out["per_capita"] = h0
    out.pop("_page_text_auth", None)
    return out


def _vintage_rows(rows, page, name, out, fy_end, key):
    """事業年度別の明細（最後の列＝翌期繰越額）を読む（別表七（一）・第六号様式別表九・住民税の控除対象額）"""
    res = []
    for r in rows:
        s = re.sub(r"\s", "", r["label_n"])
        if not s or _is_total(s) or not r["amounts"]:
            continue
        col = max(r["amounts"])
        v = _val(r, page, name, col, key)
        if not v or v["value"] <= 0:
            continue
        if "当期分" in s:
            start, end = None, fy_end
        else:
            parts = re.split(r"[〜～~]", _nfkc(r["label"]))
            start = parse_era_date(parts[0]) if parts else None
            end = parse_era_date(parts[1]) if len(parts) > 1 else None
        if not end:
            out["messages"].append(f"{name}：「{r['label']}」の事業年度が読み取れません")
            continue
        kind = "災害損失" if "災害" in s else "青色欠損"
        res.append({"vintage_start": start, "vintage_end": end, "kind": kind, "amount": v})
    return res


class _Parsers:
    @staticmethod
    def beppyo1(rows, page, name, out, fy_end):
        for r in rows:
            if "法人税額の特別控除額" in re.sub(r"\s", "", r["label_n"]):
                v = _val(r, page, name, 1, "tax_credits", "法人税額の特別控除額")
                if v:
                    out["tax_credits"] = v

    @staticmethod
    def local6_9(rows, page, name, out, fy_end):
        out["nol_ent"] += _vintage_rows(rows, page, name, out, fy_end, "nol.amount_ent")

    @staticmethod
    def local_inh(rows, page, name, out, fy_end):
        out["nol_inh"] += _vintage_rows(rows, page, name, out, fy_end, "nol.amount_inh")

    @staticmethod
    def local6(rows, page, name, out, fy_end):
        _Parsers._kintou(rows, page, name, out, "第六号様式", "道府県民税")

    @staticmethod
    def local20(rows, page, name, out, fy_end):
        _Parsers._kintou(rows, page, name, out, "第二十号様式", "市町村民税")

    @staticmethod
    def _kintou(rows, page, name, out, form, tax):
        auth = out.get("_page_text_auth") or ""
        for r in rows:
            s = re.sub(r"\s", "", r["label_n"])
            if "均等割額" in s:
                v = _val(r, page, name, 1, "per_capita", f"{auth or tax} 均等割額（{form}）")
                if v and v["value"] > 0:
                    v["form"], v["authority"], v["tax"] = form, auth, tax
                    out["kintou"].append(v)

    @staticmethod
    def beppyo4(rows, page, name, out, fy_end):
        section = "add"
        n_sub = 0
        for r in rows:
            s = re.sub(r"\s", "", r["label_n"])
            if not s:
                continue
            if "当期利益又は当期欠損" in s:
                v = _val(r, page, name, 1, "pretax_profit", "当期利益又は当期欠損の額")
                if v:
                    out["pretax_profit"] = v
                continue
            if "所得金額又は欠損金額" in s:
                v = _val(r, page, name, 1, "taxable_income", "所得金額又は欠損金額")
                if v:
                    out["taxable_income"] = v
                continue
            if "欠損金" in s and "当期控除額" in s:
                v = _val(r, page, name, 1, "nol_deduction", "欠損金又は災害損失金等の当期控除額")
                if v:
                    out["nol_deduction"] = v
                continue
            if s.startswith("小計"):
                n_sub += 1
                section = "ded" if n_sub == 1 else "after"
                continue
            if _is_total(s):
                continue
            # 仮計の後（寄附金の損金不算入額・法人税額から控除される所得税額など）も、社外流出の行は永久差異（加算）とする
            if 3 in r["amounts"]:
                v = _val(r, page, name, 3, "perm")
                if v:
                    v["kind"] = "add" if section == "after" else section
                    out["perm"].append(v)

    @staticmethod
    def beppyo5_1(rows, page, name, out, fy_end):
        for r in rows:
            s = re.sub(r"\s", "", r["label_n"])
            if not s:
                continue
            if s.startswith("差引合計額") or "資本金等の額の計算" in s:
                break
            if not r["amounts"]:
                continue
            close = _val(r, page, name, 4, "temp.closing")
            opening = _val(r, page, name, 1, "temp.opening")
            if close is None and opening is None:
                continue
            out["temp"].append({"label": r["label"], "closing": close, "opening": opening})

    @staticmethod
    def beppyo5_2(rows, page, name, out, fy_end):
        hits, opens = [], []
        for r in rows:
            s = re.sub(r"\s", "", r["label_n"])
            if "事業税" in s and "当期分" in s:
                v = _val(r, page, name, 6, "enterprise_tax")
                if v and v["value"]:
                    hits.append(v)
            if "事業税" in s and "前期分" in s:   # 期首現在未納税額① ＝ 前期末の未払事業税
                v = _val(r, page, name, 1, "enterprise_tax_opening")
                if v and v["value"]:
                    opens.append(v)
        if opens:
            o0 = dict(opens[0])
            o0["value"] = sum(o["value"] for o in opens)
            o0["label"] = "未払事業税の期首（別表五（二）事業税の前期分 期首現在未納税額）"
            out["enterprise_tax_opening"] = o0
        if hits:
            total = sum(h["value"] for h in hits)
            h0 = dict(hits[0])
            h0["value"] = total
            h0["label"] = "未払事業税（別表五（二）事業税の当期分 期末現在未納税額）"
            h0["parts"] = hits
            out["enterprise_tax"] = h0

    @staticmethod
    def beppyo7_1(rows, page, name, out, fy_end):
        out["nol"] += _vintage_rows(rows, page, name, out, fy_end, "nol.amount")
