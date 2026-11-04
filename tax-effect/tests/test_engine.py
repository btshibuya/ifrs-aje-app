"""計算エンジンの試験（実効税率・会社区分・回収可能性・申告書の取込み・連結の集計）"""
from __future__ import annotations

import io
import math

import pytest
from openpyxl import load_workbook

from taxnote import classify, demo, pdf_extract, recover
from taxnote.company import nol_expiry, years_left
from taxnote.consol import compute_all
from taxnote.excel_export import export_xlsx
from taxnote.journal import parse as parse_journal
from taxnote.masters import classify_row
from taxnote.rates import PRESETS, components
from taxnote.sample_pdf import make_return_pdf
from taxnote.store import Store


# ---- 実効税率 ---------------------------------------------------------------
@pytest.mark.parametrize("preset,expected", [
    ("tokyo_large", 0.3062), ("tokyo_large_defense", 0.3152), ("std_small", 0.3358),
    ("std_large", 0.2974), ("std_large_defense", 0.3064),
])
def test_effective_rate(preset, expected):
    c = components(PRESETS[preset]["rates"])
    assert c["total"] == pytest.approx(expected, abs=1e-9)
    # 国税・住民税・事業税の部分の合計は実効税率
    assert c["nat"] + c["inh"] + c["ent"] == pytest.approx(c["total"])


def test_flat_rate():
    c = components({"flat": 0.2584})
    assert c["total"] == 0.2584 and c["nat"] == 0.2584


# ---- 会社区分 ---------------------------------------------------------------
def _hist(*incomes):
    return [{"income": v, "temporary": 0} for v in incomes]


def test_class1():
    r = classify.decide({"history": _hist(500, 600, 550, 700)}, deductible_total=400, nol_expiring_next=0)
    assert r["final"] == 1


def test_class2_stable_below_temp_diffs():
    r = classify.decide({"history": _hist(300, 320, 310, 330)}, deductible_total=400, nol_expiring_next=0)
    assert r["final"] == 2


def test_class3_volatile():
    r = classify.decide({"history": _hist(100, 300, 120, 50)}, deductible_total=400, nol_expiring_next=0)
    assert r["final"] == 3


def test_class4_loss():
    r = classify.decide({"history": _hist(100, -50, 120, 150)}, deductible_total=400, nol_expiring_next=0)
    assert r["final"] == 4


def test_class4_exception_temporary_loss():
    # 臨時的な原因の欠損で、それを除けば安定 → 分類2（第28項）
    inp = {"history": [{"income": 300, "temporary": 0}, {"income": -50, "temporary": -360}, {"income": 320, "temporary": 0},
                       {"income": 310, "temporary": 0}], "loss_temporary_cause": True}
    r = classify.decide(inp, deductible_total=400, nol_expiring_next=0)
    assert r["final"] == 2


def test_class5():
    r = classify.decide({"history": _hist(-1, -2, -3, -4), "next_year_loss_expected": True}, 400, 0)
    assert r["final"] == 5


def test_override():
    r = classify.decide({"history": _hist(-1, -2, -3, -4), "override": 3, "override_reason": "x"}, 400, 0)
    assert r["suggested"] == 4 and r["final"] == 3 and r["overridden"]


def test_expire_expected_auto():
    r = classify.decide({"history": _hist(500, 600, 550, 700)}, deductible_total=100, nol_expiring_next=10)
    assert r["final"] == 4


# ---- 回収可能性 -------------------------------------------------------------
ITEMS = [
    {"id": "a", "amount": 100, "reversal": "short"},
    {"id": "b", "amount": 50, "reversal": "unschedulable"},
    {"id": "c", "amount": 300, "reversal": "long", "sched": [10, 10, 10, 10, 10]},
    {"id": "d", "amount": 60, "reversal": "scheduled", "sched": [20, 20, 20, 0, 0]},
]
NOLS = [{"id": "n1", "amount": 80, "years_left": 2}, {"id": "n2", "amount": 100, "years_left": 9}]


def test_alloc_class1_and_5():
    a = recover.allocate(1, ITEMS, NOLS, None)
    assert sum(a["rec_items"].values()) == 510 and sum(a["rec_nol"].values()) == 180
    a = recover.allocate(5, ITEMS, NOLS, None)
    assert sum(a["rec_items"].values()) == 0 and sum(a["rec_nol"].values()) == 0


def test_alloc_class2():
    a = recover.allocate(2, ITEMS, [], None)
    assert a["rec_items"] == {"a": 100, "b": 0, "c": 300, "d": 60}


def test_alloc_class4_capacity_and_nol_limit():
    # 翌期の課税所得 150：解消額 a100 ＋ c10 ＋ d20 ＝ 130 → 全額、残り20の50%＝10を欠損金に
    a = recover.allocate(4, ITEMS, NOLS, [150], large=True)
    assert a["rec_items"]["a"] == 100 and a["rec_items"]["c"] == 10 and a["rec_items"]["d"] == 20 and a["rec_items"]["b"] == 0
    assert a["rec_nol"]["n1"] == 10 and a["rec_nol"]["n2"] == 0


def test_alloc_class3_prorata_and_expiry():
    # 1年目 所得 60 に対し解消 a100＋d20 → 50%按分。長期解消項目 c は全額回収可能
    a = recover.allocate(3, ITEMS, NOLS, [60, 100, 100, 0, 0], large=False)
    assert a["rec_items"]["a"] == pytest.approx(50) and a["rec_items"]["c"] == 300
    assert a["rec_items"]["d"] == pytest.approx(10 + 20 + 20)
    # 2年目 残り80 → n1（2年目まで使える）80、3年目 残り80 → n2 80
    assert a["rec_nol"]["n1"] == pytest.approx(80) and a["rec_nol"]["n2"] == pytest.approx(80)


def test_nol_expiry():
    assert nol_expiry("2018-04-01", "2019-03-31").isoformat() == "2029-03-31"
    assert nol_expiry("2017-04-01", "2018-03-31").isoformat() == "2027-03-31"
    assert years_left("2027-03-31", nol_expiry("2018-04-01", "2019-03-31")) == 2


def test_classify_row():
    assert classify_row("利益準備金", 100)["kind"] == "exclude"
    assert classify_row("圧縮積立金", 100)["kind"] == "exclude"
    assert classify_row("圧縮積立金認容", -100)["kind"] == "taxable"
    assert classify_row("賞与引当金", 100)["note_item"] == "賞与引当金"
    assert classify_row("未納法人税", -100)["kind"] == "exclude"


# ---- 申告書の取込み ---------------------------------------------------------
def test_pdf_roundtrip():
    co = {"name": "テスト株式会社"}
    d = {**demo.RETURNS[("S02", "cur")], "start": "2026-04-01", "end": "2027-03-31"}
    pdf, income = make_return_pdf(co, d)
    ext = pdf_extract.extract(pdf, "2027-03-31")
    assert ext["taxable_income"]["value"] == income
    assert ext["nol_deduction"]["value"] == 4_200_000
    labels = {t["label"]: t for t in ext["temp"]}
    assert labels["減損損失"]["closing"]["value"] == 28_000_000
    assert labels["減損損失"]["opening"]["value"] == 30_000_000
    assert labels["賞与引当金"]["closing"]["src"]["page"] == 2
    assert ext["enterprise_tax"]["value"] == 1_100_000
    nols = {n["vintage_end"]: n["amount"]["value"] for n in ext["nol"]}
    assert nols == {"2019-03-31": 45_800_000, "2023-03-31": 40_000_000, "2026-03-31": 22_200_000}
    assert [p["label"] for p in ext["perm"]] == ["交際費等の損金不算入額"]
    # 出典の座標がPDF上の数字を指していること
    src = labels["減損損失"]["closing"]["src"]
    words = pdf_extract.page_words(pdf, src["page"])["words"]
    assert any(w["text"] == "28,000,000" and abs(w["bbox"][0] - src["bbox"][0]) < 0.5 for w in words)


def test_era_dates():
    assert pdf_extract.parse_era_date("令和2・3・31") == "2020-03-31"
    assert pdf_extract.parse_era_date("平成30・4・1") == "2018-04-01"
    assert pdf_extract.parse_era_date("R1.4.1") == "2019-04-01"
    assert pdf_extract.parse_amount("△1,234") == -1234


# ---- 連結の集計 -------------------------------------------------------------
@pytest.fixture(scope="module")
def calc(tmp_path_factory):
    st = Store(tmp_path_factory.mktemp("data"))
    demo.load(st)
    s = st.state()
    return s, compute_all(s)


def test_note_totals_tie(calc):
    s, c = calc
    T = c["trace"]
    for y in ("prior", "cur"):
        b = c["notes"][y]["breakdown"]
        dta = sum(x["value"] for x in b["dta_rows"]) + b["nol"]["value"]
        assert T[b["dta_sub"]]["value"] == pytest.approx(dta)
        assert T[b["dta_total"]]["value"] == pytest.approx(dta + b["va_nol"]["value"] + b["va_temp"]["value"])
        # 注記の純額 ＝ 各社の純額 ＋ 連結仕訳の繰延税金資産・負債
        co_net = sum(r[y]["totals"]["net"] for r in c["results"].values())
        j_net = sum(ln["debit"] - ln["credit"] for ln in s["journals"] if ln["year"] == y and ln["acct_type"] in ("繰延税金資産", "繰延税金負債"))
        assert T[b["net"]]["value"] == pytest.approx(co_net + j_net)
        # 連結BSの資産 − 負債 ＝ 純額
        assert T[b["bs_dta"]]["value"] - T[b["bs_dtl"]]["value"] == pytest.approx(T[b["net"]]["value"])


def test_expiry_ties_to_breakdown(calc):
    _, c = calc
    T = c["trace"]
    for y in ("prior", "cur"):
        e = c["notes"][y]["expiry"]
        b = c["notes"][y]["breakdown"]
        assert T[e["totals"]["gross"]]["value"] == pytest.approx(b["nol"]["value"])
        assert T[e["totals"]["va"]]["value"] == pytest.approx(b["va_nol"]["value"])
        assert T[e["totals"]["gross"]]["value"] + T[e["totals"]["va"]]["value"] == pytest.approx(T[e["totals"]["rec"]]["value"])


def test_rate_reconciliation_adds_up(calc):
    _, c = calc
    T = c["trace"]
    for y in ("prior", "cur"):
        rec = c["notes"][y]["rec"]
        total = rec["pbt_value"] * T[rec["base_id"]]["value"] + sum(r["amount"] for r in rec["rows"])
        assert total == pytest.approx(T[rec["actual"]]["value"])
        assert rec["base_pct"] + sum(r["pct"] for r in rec["rows"]) == pytest.approx(rec["total_pct"], abs=1e-9)


def test_rate_change_s02(calc):
    _, c = calc
    r = c["results"]["S02"]["cur"]
    assert r["rates"]["old"]["total"] == pytest.approx(0.3358)
    assert r["rates"]["far"]["total"] == pytest.approx(0.3064)
    assert r["totals"]["rc_total"] < 0


def test_tsg_components(calc):
    _, c = calc
    r = c["results"]["S01"]["cur"]
    assert [x["key"] for x in r["comps"]] == ["nat", "loc"]
    assert r["comps"][0]["cls"] == 2 and r["comps"][1]["cls"] == 3


def test_every_ref_exists(calc):
    _, c = calc
    T = c["trace"]
    missing = [(k, r) for k, n in T.items() for r in n["refs"] if r not in T]
    assert not missing


def test_formulas_reproduce_values(calc):
    """足し算・掛け算の式は、参照先の値から計算し直して一致すること（記録した式と値のずれがない）"""
    _, c = calc
    T = c["trace"]
    checked = 0
    for n in T.values():
        f = n.get("formula") or ""
        if not n["refs"] or not f:
            continue
        expr = f
        for k in range(len(n["refs"]) - 1, -1, -1):
            expr = expr.replace("{%d}" % k, f"({T[n['refs'][k]]['value']!r})")
        expr = expr.replace("＋", "+").replace("−", "-").replace("×", "*").replace("÷", "/").replace("（", "(").replace("）", ")")
        if any(ch not in "0123456789.+-*/() e" for ch in expr):
            continue
        try:
            v = eval(expr)  # noqa: S307 （数字と演算子だけの式）
        except Exception:
            continue
        assert v == pytest.approx(n["value"], rel=1e-9, abs=1e-6), (n["id"], f, expr)
        checked += 1
    assert checked > 200


def test_excel_export(calc):
    s, c = calc
    data = export_xlsx(s, c)
    wb = load_workbook(io.BytesIO(data))
    assert {"注記_内訳", "注記_繰越期限別", "注記_税率差異", "実効税率", "明細", "計算過程"} <= set(wb.sheetnames)
    ws = wb["注記_内訳"]
    assert str(ws["C4"].value).startswith("=ROUNDDOWN((SUMIFS(")


def test_journal_parse():
    p = parse_journal(demo.journal_xlsx(), "x.xlsx")
    assert not p["errors"] and len(p["lines"]) == 44
