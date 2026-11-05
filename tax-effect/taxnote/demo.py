"""デモデータ（架空の4社）：申告書PDFを作って取り込み、手入力の項目を入れる

  P00 東都ホールディングス  親会社・グループ通算（通算親法人）・東京都の超過税率
  S01 東都精機              グループ通算（通算子法人）・特定欠損金あり・会社区分は分類3
  S02 西海サービス          通算外・欠損金あり（分類4）・当期から外形標準課税（税率変更の影響あり）
  S03 Toto America Inc.     在外子会社（単一税率）・申告書PDFなし（手入力）
"""
from __future__ import annotations

import copy
import io
from pathlib import Path

from openpyxl import Workbook

from . import pdf_extract
from .ingest import apply_extraction
from .journal import DEFAULT_COLUMNS
from .journal import parse as parse_journal
from .models import new_company, new_cy, new_group, new_id
from .taxlaw import auto_rates, default_profile, shift_year
from .sample_pdf import make_return_pdf

PRIOR = ("2025-04-01", "2026-03-31")
CUR = ("2026-04-01", "2027-03-31")

COMPANIES = [
    new_company("P00", "東都ホールディングス", is_parent=True, tsg=True, order=0),
    new_company("S01", "東都精機", tsg=True, order=1),
    new_company("S02", "西海サービス", order=2),
    new_company("S03", "Toto America Inc.", foreign=True, order=3),
]

# 申告書の中身（金額は円）
RETURNS = {
    ("P00", "prior"): {
        "beppyo1_credit": 22_000_000, "kintou": [("6", "東京都知事", 3_800_000, "特別区・資本金等50億円超・従業者50人超")],
        "net_income": 690_000_000, "dividend": 140_000_000,
        "add": [("損金経理をした法人税及び地方法人税", 170_000_000, False), ("交際費等の損金不算入額", 11_000_000, True),
                ("役員給与の損金不算入額", 4_000_000, True), ("賞与引当金繰入超過額", 110_000_000, False),
                ("退職給付引当金繰入超過額", 38_000_000, False), ("減価償却超過額", 24_000_000, False),
                ("資産除去債務", 1_000_000, False)],
        "ded": [("賞与引当金認容", 100_000_000, False), ("退職給付引当金認容", 18_000_000, False),
                ("減価償却超過額認容", 4_000_000, False), ("資産除去費用償却額", 1_500_000, False),
                ("納税充当金から支出した事業税等の金額", 30_000_000, False), ("受取配当等の益金不算入額", 55_000_000, True)],
        "b5": [("利益準備金", 50_000_000, 0, 0), ("別途積立金", 1_000_000_000, 0, 0), ("圧縮積立金", 27_600_000, 0, 0),
               ("賞与引当金", 100_000_000, 100_000_000, 110_000_000), ("退職給付引当金", 380_000_000, 18_000_000, 38_000_000),
               ("減価償却超過額", 60_000_000, 4_000_000, 24_000_000), ("減損損失", 60_000_000, 0, 0),
               ("資産除去債務", 29_000_000, 0, 1_000_000), ("資産除去費用", -19_500_000, -1_500_000, 0),
               ("投資有価証券評価損", 25_000_000, 0, 0), ("圧縮積立金認容", -40_000_000, 0, 0),
               ("繰延税金資産", -185_000_000, -185_000_000, -200_000_000), ("繰延税金負債", 12_400_000, 0, 0),
               ("繰越損益金", 2_300_000_000, 2_300_000_000, 2_500_000_000), ("納税充当金", 90_000_000, 90_000_000, 100_000_000),
               ("未納法人税及び未納地方法人税", -110_000_000, -110_000_000, -120_000_000), ("未納道府県民税", -8_000_000, -8_000_000, -9_000_000)],
        "b5_2": [("法人税及び地方法人税　当期分（確定）", (0, 120_000_000, 0, 0, 0)),
                 ("道府県民税　当期分（確定）", (0, 9_000_000, 0, 0, 0)),
                 ("事業税及び特別法人事業税　前期分", (30_000_000, 0, 30_000_000, 0, 0)),
                 ("事業税及び特別法人事業税　当期分（確定）", (0, 32_000_000, 0, 0, 0))],
    },
    ("P00", "cur"): {
        "beppyo1_credit": 25_000_000, "kintou": [("6", "東京都知事", 3_800_000, "特別区・資本金等50億円超・従業者50人超")],
        "net_income": 800_000_000, "dividend": 150_000_000,
        "add": [("損金経理をした法人税及び地方法人税", 180_000_000, False), ("交際費等の損金不算入額", 12_000_000, True),
                ("役員給与の損金不算入額", 5_000_000, True), ("賞与引当金繰入超過額", 120_000_000, False),
                ("退職給付引当金繰入超過額", 45_000_000, False), ("減価償却超過額", 30_000_000, False),
                ("資産除去債務", 1_000_000, False), ("圧縮積立金取崩額", 2_000_000, False)],
        "ded": [("賞与引当金認容", 110_000_000, False), ("退職給付引当金認容", 20_000_000, False),
                ("減価償却超過額認容", 5_000_000, False), ("資産除去費用償却額", 1_500_000, False),
                ("納税充当金から支出した事業税等の金額", 32_000_000, False), ("受取配当等の益金不算入額", 60_000_000, True)],
        "b5": [("利益準備金", 50_000_000, 0, 0), ("別途積立金", 1_000_000_000, 0, 0), ("圧縮積立金", 27_600_000, 0, 0),
               ("賞与引当金", 110_000_000, 110_000_000, 120_000_000), ("退職給付引当金", 400_000_000, 20_000_000, 45_000_000),
               ("減価償却超過額", 80_000_000, 5_000_000, 30_000_000), ("減損損失", 60_000_000, 0, 0),
               ("資産除去債務", 30_000_000, 0, 1_000_000), ("資産除去費用", -18_000_000, -1_500_000, 0),
               ("投資有価証券評価損", 25_000_000, 0, 0), ("圧縮積立金認容", -40_000_000, -2_000_000, 0),
               ("繰延税金資産", -200_000_000, -200_000_000, -214_000_000), ("繰延税金負債", 12_400_000, 0, 0),
               ("繰越損益金", 2_500_000_000, 2_500_000_000, 2_800_000_000), ("納税充当金", 100_000_000, 100_000_000, 110_000_000),
               ("未納法人税及び未納地方法人税", -120_000_000, -120_000_000, -130_000_000), ("未納道府県民税", -9_000_000, -9_000_000, -10_000_000)],
        "b5_2": [("法人税及び地方法人税　前期分", (120_000_000, 0, 120_000_000, 0, 0)),
                 ("法人税及び地方法人税　当期分（確定）", (0, 130_000_000, 0, 0, 0)),
                 ("道府県民税　当期分（確定）", (0, 10_000_000, 0, 0, 0)),
                 ("事業税及び特別法人事業税　前期分", (32_000_000, 0, 32_000_000, 0, 0)),
                 ("事業税及び特別法人事業税　当期分（確定）", (0, 35_000_000, 0, 0, 0))],
    },
    ("S01", "prior"): {
        "beppyo1_credit": 0, "kintou": [("6", "東京都知事", 530_000, "特別区・資本金等1億円超10億円以下・従業者50人超")], "local_inh": [("2020-04-01", "2021-03-31", 9_744_000, 2_784_000)], "local_ent_nol": [("2020-04-01", "2021-03-31", 42_000_000, 12_000_000)],
        "net_income": 58_000_000, "dividend": 40_000_000,
        "add": [("交際費等の損金不算入額", 2_500_000, True), ("賞与引当金繰入超過額", 40_000_000, False),
                ("棚卸資産評価損否認", 8_000_000, False)],
        "ded": [("賞与引当金認容", 36_000_000, False), ("棚卸資産評価損認容", 6_000_000, False),
                ("納税充当金から支出した事業税等の金額", 6_000_000, False)],
        "nol_deduction": 12_000_000,
        "b5": [("利益準備金", 10_000_000, 0, 0), ("賞与引当金", 36_000_000, 36_000_000, 40_000_000),
               ("棚卸資産評価損", 6_000_000, 6_000_000, 8_000_000), ("貸倒引当金", 5_000_000, 0, 0),
               ("繰越損益金", 300_000_000, 300_000_000, 318_000_000), ("納税充当金", 15_000_000, 15_000_000, 18_000_000)],
        "b5_2": [("事業税及び特別法人事業税　当期分（確定）", (0, 7_000_000, 0, 0, 0))],
        "nol": [("2020-04-01", "2021-03-31", "青色欠損", 42_000_000, 12_000_000)],
    },
    ("S01", "cur"): {
        "beppyo1_credit": 0, "kintou": [("6", "東京都知事", 530_000, "特別区・資本金等1億円超10億円以下・従業者50人超")], "local_inh": [("2020-04-01", "2021-03-31", 6_960_000, 2_784_000)], "local_ent_nol": [("2020-04-01", "2021-03-31", 30_000_000, 12_000_000)],
        "net_income": 41_000_000, "dividend": 0,
        "add": [("交際費等の損金不算入額", 2_800_000, True), ("賞与引当金繰入超過額", 45_000_000, False),
                ("棚卸資産評価損否認", 12_000_000, False), ("減損損失否認", 20_000_000, False)],
        "ded": [("賞与引当金認容", 40_000_000, False), ("棚卸資産評価損認容", 8_000_000, False),
                ("納税充当金から支出した事業税等の金額", 7_000_000, False)],
        "nol_deduction": 12_000_000,
        "b5": [("利益準備金", 10_000_000, 0, 0), ("賞与引当金", 40_000_000, 40_000_000, 45_000_000),
               ("棚卸資産評価損", 8_000_000, 8_000_000, 12_000_000), ("貸倒引当金", 5_000_000, 0, 0),
               ("減損損失", 0, 0, 20_000_000),
               ("繰越損益金", 318_000_000, 318_000_000, 345_000_000), ("納税充当金", 18_000_000, 18_000_000, 16_000_000)],
        "b5_2": [("事業税及び特別法人事業税　前期分", (7_000_000, 0, 7_000_000, 0, 0)),
                 ("事業税及び特別法人事業税　当期分（確定）", (0, 6_000_000, 0, 0, 0))],
        "nol": [("2020-04-01", "2021-03-31", "青色欠損", 30_000_000, 12_000_000)],
    },
    ("S02", "prior"): {
        "kintou": [("6", "神奈川県知事", 50_000, "資本金等1千万円超1億円以下"), ("20", "横浜市長", 130_000, "資本金等1千万円超1億円以下・従業者50人以下")], "local_ent_nol": [("2018-04-01", "2019-03-31", 51_000_000, 0), ("2022-04-01", "2023-03-31", 40_000_000, 0), ("2025-04-01", "2026-03-31", 22_200_000, 0)],
        "net_income": -21_000_000, "dividend": 0,
        "add": [("交際費等の損金不算入額", 600_000, True), ("賞与引当金繰入超過額", 6_000_000, False)],
        "ded": [("賞与引当金認容", 5_500_000, False), ("減損損失認容", 2_000_000, False),
                ("納税充当金から支出した事業税等の金額", 300_000, False)],
        "b5": [("賞与引当金", 5_500_000, 5_500_000, 6_000_000), ("減損損失", 32_000_000, 2_000_000, 0),
               ("資産除去債務", 4_000_000, 0, 0), ("繰越損益金", -60_000_000, -60_000_000, -81_000_000)],
        "b5_2": [("事業税及び特別法人事業税　当期分（確定）", (0, 300_000, 0, 0, 0))],
        "nol": [("2018-04-01", "2019-03-31", "青色欠損", 50_000_000, 0), ("2022-04-01", "2023-03-31", "青色欠損", 40_000_000, 0)],
        "nol_current": 22_200_000,
    },
    ("S02", "cur"): {
        "kintou": [("6", "神奈川県知事", 50_000, "資本金等1千万円超1億円以下"), ("20", "横浜市長", 130_000, "資本金等1千万円超1億円以下・従業者50人以下"), ("6", "東京都知事", 180_000, "特別区・資本金等1千万円超1億円以下・従業者50人以下")], "local_ent_nol": [("2018-04-01", "2019-03-31", 51_000_000, 4_200_000), ("2022-04-01", "2023-03-31", 40_000_000, 0), ("2025-04-01", "2026-03-31", 22_200_000, 0)],
        "net_income": 9_000_000, "dividend": 0,
        "add": [("交際費等の損金不算入額", 700_000, True), ("賞与引当金繰入超過額", 7_000_000, False)],
        "ded": [("賞与引当金認容", 6_000_000, False), ("減損損失認容", 2_000_000, False),
                ("納税充当金から支出した事業税等の金額", 300_000, False)],
        "nol_deduction": 4_200_000,
        "b5": [("賞与引当金", 6_000_000, 6_000_000, 7_000_000), ("減損損失", 30_000_000, 2_000_000, 0),
               ("資産除去債務", 4_000_000, 0, 0), ("繰越損益金", -81_000_000, -81_000_000, -72_000_000)],
        "b5_2": [("事業税及び特別法人事業税　当期分（確定）", (0, 1_100_000, 0, 0, 0))],
        "nol": [("2018-04-01", "2019-03-31", "青色欠損", 50_000_000, 4_200_000), ("2022-04-01", "2023-03-31", "青色欠損", 40_000_000, 0),
                ("2025-04-01", "2026-03-31", "青色欠損", 22_200_000, 0)],
    },
}

# 手入力の項目（税率は自動計算。S02 は当期から外形標準課税・東京都にも事業所）
TOKYO = {"mode": "auto", "gaikei": True, "small_corp": False, "jurisdictions": [{"code": "TOKYO23", "ratio": 1.0}]}
MANUAL = {
    ("P00", "prior"): {"profile": TOKYO,
                       "pbt": 1_000_000_000, "per_capita": 3_800_000, "tax_credits": 22_000_000,
                       "history": [640_000_000, 690_000_000, 700_000_000, None], "income": [900_000_000] * 5},
    ("P00", "cur"): {"profile": TOKYO,
                     "pbt": 1_100_000_000, "per_capita": 3_800_000, "tax_credits": 25_000_000,
                     "history": [690_000_000, 700_000_000, 760_000_000, None], "income": [950_000_000] * 5},
    ("S01", "prior"): {"profile": TOKYO,
                       "pbt": 75_000_000, "per_capita": 1_200_000,
                       "history": [60_000_000, 25_000_000, 64_000_000, None], "income": [30_000_000] * 5},
    ("S01", "cur"): {"profile": TOKYO,
                     "pbt": 60_000_000, "per_capita": 1_200_000,
                     "history": [25_000_000, 64_000_000, 70_000_000, None], "income": [30_000_000, 30_000_000, 25_000_000, 25_000_000, 25_000_000], "sched": {"減損損失": [4_000_000] * 5}},
    ("S02", "prior"): {"profile": {"mode": "auto", "gaikei": False, "small_corp": True, "reduced_ent": True,
                                   "jurisdictions": [{"code": "STD", "ratio": 1.0}]}, "large": False,
                       "pbt": -20_000_000, "per_capita": 290_000,
                       "history": [-40_000_000, 5_000_000, 8_000_000, None], "income": [10_000_000, 0, 0, 0, 0]},
    ("S02", "cur"): {"profile": {"mode": "auto", "gaikei": True, "small_corp": False,
                                 "jurisdictions": [{"code": "STD", "ratio": 0.7}, {"code": "TOKYO23", "ratio": 0.3}]}, "large": True,
                     "pbt": 12_000_000, "per_capita": 290_000,
                     "history": [5_000_000, 8_000_000, -22_200_000, None], "income": [12_000_000, 0, 0, 0, 0]},
}

S03_TEMP = {
    "prior": [("未払賞与（Accrued bonus）", 18_000_000, 20_000_000, "short"), ("減価償却（税務上の加速償却）", -26_000_000, -30_000_000, "long")],
    "cur": [("未払賞与（Accrued bonus）", 20_000_000, 22_000_000, "short"), ("減価償却（税務上の加速償却）", -30_000_000, -35_000_000, "long")],
}


def journal_rows() -> list[list]:
    """連結仕訳（暫定レイアウト）のデモ"""
    h = list(DEFAULT_COLUMNS.values())
    r = []
    add = lambda *a: r.append(list(a))  # noqa: E731
    for y, (op, cur, rate_prev, rate_cur, gw, eq, div, ret) in {
        "前期": (20_000_000, 28_000_000, 0.3062, 0.3152, 30_000_000, 9_000_000, 35_000_000, 2_400_000),
        "当期": (28_000_000, 50_000_000, 0.3152, 0.3152, 30_000_000, 12_000_000, 40_000_000, 3_000_000),
    }.items():
        tx_op, tx_cur = round(op * rate_prev), round(cur * rate_cur)
        add(y, "1", "未実現利益の消去（開始）", "S01", "利益剰余金", "貸借", op, 0, "", "", "前期末の棚卸資産に含まれる未実現利益")
        add(y, "1", "未実現利益の消去（開始）", "S01", "棚卸資産", "貸借", 0, op, "", "", "")
        add(y, "2", "未実現利益の消去（開始）", "S01", "繰延税金資産", "繰延税金資産", tx_op, 0, "未実現利益", "", "")
        add(y, "2", "未実現利益の消去（開始）", "S01", "利益剰余金", "貸借", 0, tx_op, "", "", "")
        add(y, "3", "未実現利益の実現", "S01", "棚卸資産", "貸借", op, 0, "", "", "")
        add(y, "3", "未実現利益の実現", "S01", "売上原価", "損益", 0, op, "", "一時差異", "")
        add(y, "4", "未実現利益の実現（税効果）", "S01", "法人税等調整額", "法人税等調整額", tx_op, 0, "", "", "")
        add(y, "4", "未実現利益の実現（税効果）", "S01", "繰延税金資産", "繰延税金資産", 0, tx_op, "未実現利益", "", "")
        add(y, "5", "未実現利益の消去", "S01", "売上原価", "損益", cur, 0, "", "一時差異", "期末の棚卸資産に含まれる未実現利益")
        add(y, "5", "未実現利益の消去", "S01", "棚卸資産", "貸借", 0, cur, "", "", "")
        add(y, "6", "未実現利益の消去（税効果）", "S01", "繰延税金資産", "繰延税金資産", tx_cur, 0, "未実現利益", "", "")
        add(y, "6", "未実現利益の消去（税効果）", "S01", "法人税等調整額", "法人税等調整額", 0, tx_cur, "", "", "")
        add(y, "7", "のれんの償却", "P00", "のれん償却額", "損益", gw, 0, "", "のれん償却額", "")
        add(y, "7", "のれんの償却", "P00", "のれん", "貸借", 0, gw, "", "", "")
        add(y, "8", "持分法", "P00", "投資有価証券", "貸借", eq, 0, "", "", "")
        add(y, "8", "持分法", "P00", "持分法による投資利益", "損益", 0, eq, "", "持分法による投資損益", "")
        add(y, "9", "配当金の消去", "P00", "受取配当金", "損益", div, 0, "", "受取配当金の連結消去", "S01からの配当")
        add(y, "9", "配当金の消去", "P00", "利益剰余金", "貸借", 0, div, "", "", "")
        add(y, "10", "子会社の留保利益（税効果）", "P00", "法人税等調整額", "法人税等調整額", ret, 0, "", "子会社の留保利益", "S03の留保利益")
        add(y, "10", "子会社の留保利益（税効果）", "P00", "繰延税金負債", "繰延税金負債", 0, ret, "子会社の留保利益", "", "")
        acc = 6_000_000 if y == "前期" else 9_000_000
        add(y, "11", "子会社の留保利益（開始）", "P00", "利益剰余金", "貸借", acc - ret, 0, "", "", "")
        add(y, "11", "子会社の留保利益（開始）", "P00", "繰延税金負債", "繰延税金負債", 0, acc - ret, "子会社の留保利益", "", "")
    return [h] + r


def journal_xlsx() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "連結仕訳"
    for row in journal_rows():
        ws.append(row)
    for col, w in zip("ABCDEFGHIJK", (8, 8, 26, 10, 18, 14, 14, 14, 16, 22, 30)):
        ws.column_dimensions[col].width = w
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


SAMPLES = Path(__file__).resolve().parent.parent / "samples"


def _sample_pdf(co: dict, d: dict, st: str, en: str) -> bytes:
    """デモの申告書PDF。samples/ にあればそれを使い（日本語フォントのないパソコンでも動く）、なければ作る"""
    f = SAMPLES / f"{co['code']}_{en[:4]}{en[5:7]}_法人税・地方税申告書（デモ）.pdf"
    if f.exists():
        return f.read_bytes()
    pdf, _ = make_return_pdf(co, {**d, "start": st, "end": en})
    return pdf


def _apply_manual(cy: dict, m: dict, code: str, year: str) -> None:
    cy["profile"] = {**default_profile(), **copy.deepcopy(m["profile"])}
    if "large" in m:
        cy["large"] = m["large"]
    cy["pl"]["pbt"] = m["pbt"]
    # 均等割・税額控除は申告書（地方税の申告書・別表一）から取り込む。取り込めなかったときだけ手入力の値
    if "pl.per_capita" not in cy["src"]:
        cy["pl"]["per_capita"] = m["per_capita"]
    if "pl.tax_credits" not in cy["src"]:
        cy["pl"]["tax_credits"] = m.get("tax_credits", 0)
    if code == "S01":   # 通算制度の開始前の欠損金（特定欠損金）
        for n in cy["nol"]:
            n["specific"] = True
    if m.get("opening"):
        cy["opening"] = m["opening"]
    hist = cy["classification"]["history"]
    for k, v in enumerate(m["history"]):
        if v is not None:
            hist[k]["income"] = v
    cy["recover"]["income"] = m["income"]
    if m.get("income_nat"):
        cy["recover"]["income_nat"] = m["income_nat"]
    for row in cy["temp"]:
        if row["label"] in (m.get("sched") or {}):
            row["reversal"] = "scheduled"
            row["sched"] = m["sched"][row["label"]]


def load(store) -> list[str]:
    """デモデータを入れる（既存のデータは消す）"""
    from .consol import compute_all

    store.reset()
    group = new_group()
    group["name"] = "東都グループ（デモ）"
    group["tsg_class"] = {"pp": 2, "prior": 2, "cur": 2}
    store.set_kv("group", group, "デモ")
    store.set_kv("companies", COMPANIES, "デモ")
    msgs = []
    for co in COMPANIES:
        for year, (st, en) in (("prior", PRIOR), ("cur", CUR)):
            cy = new_cy(st, en, "tokyo_large")
            d = RETURNS.get((co["code"], year))
            if d:
                pdf = _sample_pdf(co, d, st, en)
                ext = pdf_extract.extract(pdf, en)
                doc_id = store.add_doc(co["code"], year, f"{co['code']}_{en[:4]}{en[5:7]}_法人税申告書.pdf", pdf, "return", ext)
                msgs += [f"{co['code']} {year}: " + m for m in apply_extraction(cy, doc_id, ext)]
            if (co["code"], year) in MANUAL:
                _apply_manual(cy, MANUAL[(co["code"], year)], co["code"], year)
            if co["code"] == "S03":
                cy["profile"]["mode"] = "manual"
                f = {"flat": 0.2584}
                cy["rates"] = {"current": dict(f), "near": dict(f), "far": dict(f), "old": {}}
                cy["pl"].update({"pbt": 80_000_000 if year == "cur" else 70_000_000, "per_capita": 0})
                cy["temp"] = [{"id": new_id(), "label": l, "opening": o, "closing": c, "kind": "auto", "note_item": "",
                               "side": "PL", "reversal": rv, "sched": [0] * 5} for l, o, c, rv in S03_TEMP[year]]
                cy["taxable_income"] = 75_000_000 if year == "cur" else 66_000_000
                cy["classification"]["override"] = 1
                cy["classification"]["override_reason"] = "現地の課税所得が継続して十分に生じている（現地監査人と協議済み）"
            store.set_cy(co["code"], year, cy, "デモ", "create")

    # デモの数字づくり
    #  税引前利益 ＝ 欠損金控除前の所得 − 社外流出（加算）＋ 社外流出（減算）− 一時差異の増減 ＋ 少額の差
    #  当期税額   ＝ 課税所得 × 当期の実効税率 ＋ 均等割 − 税額控除
    #  前期の期首 ＝ 別表五（一）の期首①・欠損金の控除未済額で計算した前々期末の繰延税金資産
    from .company import compute_cy
    from .masters import classify_row
    from .rates import components
    from .trace import Trace
    for co in COMPANIES:
        for year in ("prior", "cur"):
            cy = store.get_cy(co["code"], year)
            if (cy.get("profile") or {}).get("mode") == "auto" and co["code"] != "S03":
                t = components(auto_rates(cy["profile"], cy["fy_start"], cy["fy_end"], float(cy.get("taxable_income") or 0))[0])["total"]
            else:
                t = components(cy["rates"]["current"])["total"]
            if co["code"] != "S03":
                perm = sum(p["amount"] * (-1 if p["kind"] == "ded" else 1) for p in cy["perm"])
                dtemp = sum(float(r["closing"] or 0) - float(r.get("opening") or 0) for r in cy["temp"]
                            if classify_row(r["label"], r["closing"])["kind"] != "exclude")
                cy["pl"]["pbt"] = round(cy["taxable_income"] + float(cy.get("nol_deduction") or 0) - perm - dtemp + 2_000_000)
            base = max(float(cy.get("taxable_income") or 0), 0)
            cy["pl"]["current_tax"] = round(base * t + cy["pl"]["per_capita"] - cy["pl"]["tax_credits"])
            if year == "prior":
                # 前々期（期首残高の計算用）：前期の別表五の期首①・欠損金の控除未済額から作る
                syn = copy.deepcopy(cy)
                syn["fy_start"], syn["fy_end"] = shift_year(cy["fy_start"], -1), shift_year(cy["fy_end"], -1)
                syn["temp"] = [{**r, "id": new_id(), "closing": r.get("opening") or 0, "opening": None} for r in syn["temp"]]
                d = RETURNS.get((co["code"], year)) or {}
                syn["nol"] = [{"id": new_id(), "vintage_start": st, "vintage_end": en, "amount": a}
                              for st, en, _k, a, _u in d.get("nol", [])]
                syn["src"] = {f"temp.{r['id']}.closing": {"type": "manual", "note": "デモ：前期の別表五（一）の期首①から作成"} for r in syn["temp"]}
                syn["perm"], syn["taxable_income"], syn["nol_deduction"] = [], 0, 0
                syn["pl"] = {"pbt": 0, "current_tax": 0, "booked_deferred": None, "per_capita": 0, "tax_credits": 0}
                syn["status"] = {"pdf": False, "reviewed": True}
                store.set_cy(co["code"], "pp", syn, "デモ", "create")
            store.set_cy(co["code"], year, cy, "デモ")
    jx = journal_xlsx()
    parsed = parse_journal(jx, "連結仕訳_デモ.xlsx")
    doc_id = store.add_doc("", "", "連結仕訳_デモ.xlsx", jx, "journal", None)
    for ln in parsed["lines"]:
        ln["file"] = "連結仕訳_デモ.xlsx"
        ln["doc"] = doc_id
        ln["sheet"] = parsed["sheet"]
    store.set_kv("journals", {"doc": doc_id, "filename": "連結仕訳_デモ.xlsx", "lines": parsed["lines"], "errors": parsed["errors"]}, "デモ")

    # 会社の法人税等調整額（計上額）は計算結果と同じにしておく（S02 の当期だけ差を残して確認の例にする）
    res = compute_all(store.state())["results"]
    for co in COMPANIES:
        for year in ("prior", "cur"):
            r = res[co["code"]].get(year)
            cy = store.get_cy(co["code"], year)
            if r and r["deferred_id"] and r["deferred_id"].endswith(":deferred"):
                cy["pl"]["booked_deferred"] = round(r["totals"]["deferred"]) + (150_000 if (co["code"], year) == ("S02", "cur") else 0)
                store.set_cy(co["code"], year, cy, "デモ")
    return msgs
