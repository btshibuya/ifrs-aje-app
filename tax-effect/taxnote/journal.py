"""連結仕訳（Excel）の取込み　※レイアウトは暫定。正式なレイアウトの指定を受けて列名の対応を差し替える

暫定レイアウト（1行目が見出し、2行目から1行ずつ仕訳の明細）
  年度        : 当期／前期
  仕訳番号    : 任意
  仕訳区分    : 例）未実現利益の消去、のれんの償却、持分法、配当金の消去、税効果
  会社コード  : 税効果の帰属会社（繰延税金資産・負債の相殺単位、税率差異の税率）
  勘定科目    : 任意
  科目区分    : 損益／法人税等／法人税等調整額／繰延税金資産／繰延税金負債／貸借／その他の包括利益
  借方金額・貸方金額
  注記項目    : 繰延税金資産・負債の内訳の行（例：未実現利益、子会社の留保利益、評価性引当額）
  税率差異項目: 税率差異の行（例：のれん償却額、持分法による投資損益、受取配当金の連結消去、
                評価性引当額の増減、一時差異（税率差異））
  摘要        : 任意
"""
from __future__ import annotations

import io
import re

from openpyxl import load_workbook

DEFAULT_COLUMNS = {
    "year": "年度", "no": "仕訳番号", "category": "仕訳区分", "company": "会社コード", "account": "勘定科目",
    "acct_type": "科目区分", "debit": "借方金額", "credit": "貸方金額", "note_item": "注記項目",
    "rec_item": "税率差異項目", "memo": "摘要",
}
ACCT_TYPES = ["損益", "法人税等", "法人税等調整額", "繰延税金資産", "繰延税金負債", "貸借", "その他の包括利益"]
YEAR_MAP = {"当期": "cur", "前期": "prior", "cur": "cur", "prior": "prior"}


def _num(v) -> float:
    if v is None or v == "":
        return 0.0
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).replace(",", "").replace("，", "").strip()
    neg = s.startswith(("△", "▲", "-", "－"))
    s = re.sub(r"^[△▲\-－]", "", s)
    try:
        return -float(s) if neg else float(s)
    except ValueError:
        return 0.0


def parse(data: bytes, filename: str, columns: dict | None = None) -> dict:
    cols = {**DEFAULT_COLUMNS, **(columns or {})}
    wb = load_workbook(io.BytesIO(data), data_only=True)
    ws = wb["連結仕訳"] if "連結仕訳" in wb.sheetnames else wb.worksheets[0]
    rows = list(ws.iter_rows(values_only=True))
    header_idx, colpos = None, {}
    for r, row in enumerate(rows[:20]):
        names = [str(c).strip() if c is not None else "" for c in row]
        if cols["debit"] in names and cols["credit"] in names:
            header_idx = r
            for key, name in cols.items():
                if name in names:
                    colpos[key] = names.index(name)
            break
    if header_idx is None:
        return {"lines": [], "errors": [f"見出し行（「{cols['debit']}」「{cols['credit']}」）が見つかりません"], "sheet": ws.title}
    lines, errors = [], []
    for r in range(header_idx + 1, len(rows)):
        row = rows[r]
        get = lambda k: row[colpos[k]] if k in colpos and colpos[k] < len(row) else None  # noqa: E731
        dr, cr = _num(get("debit")), _num(get("credit"))
        if not dr and not cr:
            continue
        yr = YEAR_MAP.get(str(get("year") or "当期").strip())
        at = str(get("acct_type") or "").strip()
        excel_row = r + 1
        if yr is None:
            errors.append(f"{excel_row}行目：年度「{get('year')}」は 当期／前期 で入れてください")
            continue
        if at not in ACCT_TYPES:
            errors.append(f"{excel_row}行目：科目区分「{at}」は {'／'.join(ACCT_TYPES)} のいずれかで入れてください")
            continue
        lines.append({
            "row": excel_row, "year": yr, "no": str(get("no") or ""), "category": str(get("category") or ""),
            "company": str(get("company") or "").strip(), "account": str(get("account") or ""), "acct_type": at,
            "debit": dr, "credit": cr, "note_item": str(get("note_item") or "").strip(),
            "rec_item": str(get("rec_item") or "").strip(), "memo": str(get("memo") or ""),
        })
    for yr in ("cur", "prior"):
        d = sum(x["debit"] for x in lines if x["year"] == yr)
        c = sum(x["credit"] for x in lines if x["year"] == yr)
        if abs(d - c) >= 1:
            errors.append(f"{'当期' if yr == 'cur' else '前期'}の借方合計 {d:,.0f} と貸方合計 {c:,.0f} が一致しません（差 {d - c:,.0f}）")
    return {"lines": lines, "errors": errors, "sheet": ws.title}
