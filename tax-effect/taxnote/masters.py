"""マスタ：注記項目、申告書の項目名から注記項目への対応、既定の解消区分"""
from __future__ import annotations

import re

# 繰延税金資産の内訳（注記の行の順番）
DTA_NOTE_ITEMS = [
    "賞与引当金", "未払事業税", "退職給付に係る負債", "減価償却超過額", "減損損失", "資産除去債務",
    "棚卸資産評価損", "貸倒引当金", "投資有価証券評価損", "未実現利益", "その他",
]
# 繰延税金負債の内訳
DTL_NOTE_ITEMS = [
    "固定資産圧縮積立金", "特別償却準備金", "資産除去債務に対応する除去費用", "その他有価証券評価差額金",
    "退職給付に係る資産", "子会社の留保利益", "その他",
]

# 項目名 → 注記項目（上から順に判定。正規表現）
DEFAULT_MAPPING: list[dict] = [
    {"pattern": "賞与", "dta": "賞与引当金", "dtl": "その他", "reversal": "short"},
    {"pattern": "事業税", "dta": "未払事業税", "dtl": "その他", "reversal": "short"},
    {"pattern": "退職給付|退職給与", "dta": "退職給付に係る負債", "dtl": "退職給付に係る資産", "reversal": "long"},
    {"pattern": "除去費用|資産除去債務に対応", "dta": "その他", "dtl": "資産除去債務に対応する除去費用", "reversal": "long"},
    {"pattern": "資産除去債務", "dta": "資産除去債務", "dtl": "資産除去債務に対応する除去費用", "reversal": "long"},
    {"pattern": "減損", "dta": "減損損失", "dtl": "その他", "reversal": "unschedulable"},
    {"pattern": "減価償却|償却超過", "dta": "減価償却超過額", "dtl": "その他", "reversal": "long"},
    {"pattern": "棚卸|商品評価|製品評価", "dta": "棚卸資産評価損", "dtl": "その他", "reversal": "short"},
    {"pattern": "貸倒", "dta": "貸倒引当金", "dtl": "その他", "reversal": "short"},
    # 「投資有価証券」だけの行で期末が△（マイナス）：その他有価証券の時価評価（純資産直入）の将来加算一時差異
    # （sign が minus の行は、期末がマイナスのときだけ使う。2026年11月の依頼者の判断 A18）
    {"pattern": r"^(投資|その他)?有価証券([（(][^）)]*[）)])?$", "sign": "minus", "dta": "その他", "dtl": "その他有価証券評価差額金",
     "reversal": "unschedulable", "side": "OCI"},
    {"pattern": "有価証券評価損|株式評価損|投資有価証券","dta": "投資有価証券評価損", "dtl": "その他", "reversal": "unschedulable"},
    {"pattern": "評価差額", "dta": "その他", "dtl": "その他有価証券評価差額金", "reversal": "unschedulable", "side": "OCI"},
    {"pattern": "圧縮", "dta": "その他", "dtl": "固定資産圧縮積立金", "reversal": "long"},
    {"pattern": "特別償却", "dta": "その他", "dtl": "特別償却準備金", "reversal": "scheduled"},
]

# 別表五（一）で一時差異ではない行（純資産の内訳・納税充当金など）
# 「その他有価証券評価差額金」の行は純資産の内訳（一時差異は投資有価証券の行のほう）なので対象外（A18）
EXCLUDE_PATTERNS = [
    r"^利益準備金", r"^繰越損益金", r"^納税充当金", r"未納", r"未収還付", r"差引合計", r"^繰延税金",
    r"^資本金", r"^資本準備金", r"^自己株式", r"有価証券評価差額金",
]
RESERVE_PATTERN = re.compile(r"(積立金|準備金)$")

# 別表四の社外流出項目 → 税率差異の区分
PERM_CATEGORIES = [
    ("交際費", "entertainment"),
    ("寄附金", "nondeductible"),
    ("役員給与|役員賞与", "nondeductible"),
    ("罰科金|過怠税|延滞税|加算税", "nondeductible"),
    ("受取配当|益金不算入|剰余金の配当", "dividend"),
    ("所得税額|外国税額", "credit_grossup"),
]
PERM_CATEGORY_LABELS = {
    "entertainment": "交際費等永久に損金に算入されない項目",
    "nondeductible": "交際費等永久に損金に算入されない項目",
    "dividend": "受取配当金等永久に益金に算入されない項目",
    "credit_grossup": "その他",
    "other": "その他",
}


def classify_row(label: str, amount: float, mapping: list[dict] | None = None) -> dict:
    """別表五（一）の行の、一時差異の種類・注記項目・解消区分の候補"""
    s = re.sub(r"\s", "", label or "")
    excl = any(re.search(p, s) for p in EXCLUDE_PATTERNS) or (
        RESERVE_PATTERN.search(s) and not re.search("認容|否認|取崩", s))
    if excl:
        return {"kind": "exclude", "note_item": "", "reversal": "unschedulable", "side": "PL"}
    kind = "deductible" if amount >= 0 else "taxable"
    for m in mapping or DEFAULT_MAPPING:
        if m.get("sign") == "minus" and amount >= 0:
            continue
        if re.search(m["pattern"], s):
            return {"kind": kind, "note_item": m["dta"] if kind == "deductible" else m["dtl"],
                    "reversal": m.get("reversal", "unschedulable"), "side": m.get("side", "PL")}
    return {"kind": kind, "note_item": "その他", "reversal": "unschedulable", "side": "PL"}


def perm_category(label: str) -> str:
    s = re.sub(r"\s", "", label or "")
    for pat, cat in PERM_CATEGORIES:
        if re.search(pat, s):
            return cat
    return "other"
