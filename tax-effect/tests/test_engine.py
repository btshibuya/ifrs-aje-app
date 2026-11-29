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


def test_classify_row_securities():
    """A18：その他有価証券評価差額金の行は対象外、投資有価証券（△）の行は純資産直入の将来加算一時差異"""
    assert classify_row("その他有価証券評価差額金", 78_691_200)["kind"] == "exclude"
    g = classify_row("投資有価証券", -112_000_000)
    assert (g["kind"], g["note_item"], g["side"]) == ("taxable", "その他有価証券評価差額金", "OCI")
    assert classify_row("その他有価証券", -100)["side"] == "OCI"
    # 期末がプラスの投資有価証券・評価損の行は、これまでどおり投資有価証券評価損（損益）
    for label, amt in [("投資有価証券", 100), ("投資有価証券評価損", 60_000_000), ("投資有価証券評価損", -100)]:
        g = classify_row(label, amt)
        assert (g["note_item"], g["side"]) == ("投資有価証券評価損" if amt >= 0 else "その他", "PL"), (label, amt)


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
        j_net = sum(ln["debit"] - ln["credit"] for ln in s["journals"] + c["auto_lines"]
                    if ln["year"] == y and ln["acct_type"] in ("繰延税金資産", "繰延税金負債"))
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
    # 前期の翌々期以降の税率（中小法人・防衛特別法人税は算式どおり4%）
    assert r["rates"]["old"]["total"] == pytest.approx(0.3443)
    # 当期から外形標準課税（標準税率70%・東京都30%）。防衛特別法人税は算式どおり4%（既定）
    assert r["raw_rates"]["far"]["defense"] == 0.04
    assert r["rates"]["far"]["total"] == pytest.approx(0.3090)
    assert r["totals"]["rcl_total"] == pytest.approx(0, abs=1e-6)  # 税法の改正はない（会社の状況の変化だけ）
    assert r["totals"]["rc_total"] < 0


def test_tsg_components(calc):
    _, c = calc
    r = c["results"]["S01"]["cur"]
    assert [x["key"] for x in r["comps"]] == ["nat", "loc"]
    assert r["comps"][0]["cls"] == 2 and r["comps"][1]["cls"] == 3


def test_every_ref_exists(calc):
    from notekit.testing import check_refs
    _, c = calc
    assert not check_refs(c["trace"])


def test_formulas_reproduce_values(calc):
    """式に参照先の値を入れて計算し直すと値と一致すること（notekit.testing の共通の検証）"""
    from notekit.testing import check_formulas
    _, c = calc
    checked, bad = check_formulas(c["trace"])
    assert not bad, bad[:3]
    assert checked > 200


def test_excel_export(calc):
    s, c = calc
    data = export_xlsx(s, c)
    wb = load_workbook(io.BytesIO(data))
    assert {"注記_内訳", "注記_繰越期限別", "注記_税率差異", "実効税率", "明細", "計算過程"} <= set(wb.sheetnames)
    ws = wb["注記_内訳"]
    assert str(ws["C4"].value).startswith("=ROUNDDOWN(ROUND(SUMIFS(")


def test_journal_parse():
    p = parse_journal(demo.journal_xlsx(), "x.xlsx")
    assert not p["errors"] and len(p["lines"]) == 24   # 未実現利益・留保利益の税効果は連結特有の項目で自動計算


# ---- 第1回：税率の自動計算・年度の繰越 -----------------------------------
from taxnote import taxlaw  # noqa: E402
from taxnote.rollover import next_cy  # noqa: E402


def test_auto_rates_defense_and_enactment():
    pf = {"mode": "auto", "gaikei": True, "jurisdictions": [{"code": "TOKYO23", "ratio": 1}]}
    r, why = taxlaw.auto_rates(pf, "2026-04-01", "2027-03-31", 1_000_000_000)
    assert components(r)["total"] == pytest.approx(0.3152)
    # 2026年4月以後開始でも、成立前（2025年3月30日時点）なら防衛特別法人税は入らない
    r, _ = taxlaw.auto_rates(pf, "2026-04-01", "2025-03-30", 1_000_000_000)
    assert r["defense"] == 0 and components(r)["total"] == pytest.approx(0.3062)
    # 2026年3月以前開始の年度には入らない
    r, _ = taxlaw.auto_rates(pf, "2025-04-01", "2027-03-31", 1_000_000_000)
    assert r["defense"] == 0
    # 既定（法定実効税率の算式どおり）：基礎控除は考慮せず4%
    r, why = taxlaw.auto_rates(pf, "2026-04-01", "2027-03-31", 20_000_000)
    assert r["defense"] == 0.04 and "考慮しない" in why["defense"]
    # 限界税率：基準法人税額が基礎控除以下なら0（見込所得 2,000万円 × 23.2% ＝ 464万円 ≦ 500万円）
    r, why = taxlaw.auto_rates(pf, "2026-04-01", "2027-03-31", 20_000_000, defense_method="marginal")
    assert r["defense"] == 0 and "≦ 基礎控除" in why["defense"]
    # 平均税率：4% ×（基準法人税額 − 500万円）÷ 基準法人税額
    r, why = taxlaw.auto_rates(pf, "2026-04-01", "2027-03-31", 50_000_000, defense_method="average")
    assert r["defense"] == pytest.approx(0.04 * (11_600_000 - 5_000_000) / 11_600_000) and "平均税率" in why["defense"]
    # グループ通算：通算グループ全体の基準法人税額が基礎控除を超えれば、所得の小さい会社にも税率があたる
    r, why = taxlaw.auto_rates(pf, "2026-04-01", "2027-03-31", 20_000_000, 200_000_000, defense_method="marginal")
    assert r["defense"] == 0.04 and "通算グループ" in why["defense"]


def test_auto_rates_small_corp_tiers():
    pf = {"mode": "auto", "gaikei": False, "small_corp": True, "reduced_ent": True, "jurisdictions": [{"code": "STD", "ratio": 1}]}
    r, _ = taxlaw.auto_rates(pf, "2026-04-01", "2027-03-31", 3_000_000)
    assert r["corp"] == 0.15 and r["enterprise"] == 0.035 and r["special"] == 0.37
    r, _ = taxlaw.auto_rates(pf, "2025-04-01", "2026-03-31", 50_000_000)
    assert r["corp"] == 0.232 and r["enterprise"] == 0.07
    assert components(r)["total"] == pytest.approx(0.3358)
    r, _ = taxlaw.auto_rates(pf, "2026-04-01", "2027-03-31", 50_000_000)
    assert r["defense"] == 0.04 and components(r)["total"] == pytest.approx(0.3443)
    r, _ = taxlaw.auto_rates({**pf, "reduced_ent": False}, "2026-04-01", "2027-03-31", 3_000_000)
    assert r["enterprise"] == 0.07
    # 軽減税率の期限後（2027年4月以後開始）は本則19%
    r, _ = taxlaw.auto_rates(pf, "2027-04-01", "2028-03-31", 3_000_000)
    assert r["corp"] == 0.19


def test_auto_rates_jurisdiction_weighting():
    pf = {"mode": "auto", "gaikei": True, "jurisdictions": [{"code": "STD", "ratio": 0.7}, {"code": "TOKYO23", "ratio": 0.3}]}
    r, _ = taxlaw.auto_rates(pf, "2025-04-01", "2026-03-31", 1_000_000_000)
    assert r["inhabitant"] == pytest.approx(0.7 * 0.07 + 0.3 * 0.104)
    assert r["enterprise"] == pytest.approx(0.7 * 0.01 + 0.3 * 0.0118)


def test_prior_opening_from_pp(calc):
    _, c = calc
    T = c["trace"]
    for code in ("P00", "S01", "S02"):
        n = T[f"{code}:prior:open_net_pl"]
        assert n["refs"] == [f"{code}:pp:net_pl"]


def test_next_cy_carries_forward():
    prev = {"fy_start": "2026-04-01", "fy_end": "2027-03-31", "rates": {"near": {"corp": 0.1}, "far": {"corp": 0.2}},
            "temp": [{"id": "a", "label": "賞与引当金", "opening": 1, "closing": 5, "sched": [1, 2, 3, 4, 5]}],
            "nol": [{"id": "n", "vintage_end": "2020-03-31", "amount": 9}], "taxable_income": 100, "nol_deduction": 20,
            "classification": {"history": [{"income": 1}, {"income": 2}, {"income": 3}, {"income": 4}]},
            "recover": {"income": [10, 20, 30, 40, 50]}, "src": {}, "status": {"pdf": True}}
    cy = next_cy(prev)
    assert cy["fy_end"] == "2028-03-31" and cy["temp"][0]["opening"] == 5 and cy["temp"][0]["closing"] is None
    assert cy["temp"][0]["sched"] == [2, 3, 4, 5, 0]
    assert [h["income"] for h in cy["classification"]["history"]][:3] == [2, 3, 120]
    assert cy["recover"]["income"] == [20, 30, 40, 50, 50]
    assert cy["rates"]["current"] == {"corp": 0.1} and cy["status"]["pdf"] is False


def test_rollforward_store(tmp_path):
    from taxnote.rollover import roll_forward
    st = Store(tmp_path)
    demo.load(st)
    before = compute_all(st.state())["results"]
    roll_forward(st)
    assert st.get_cy("P00", "prior")["fy_end"] == "2027-03-31"
    assert st.get_cy("P00", "pp")["fy_end"] == "2026-03-31"
    assert st.get_cy("P00", "cur")["fy_end"] == "2028-03-31"
    assert st.get_cy("P00", "arch:2025-03-31") is not None
    c = compute_all(st.state())
    # 新しい前期の数字は、繰越前の当期の数字と同じ（期首も旧前期の計算から自動）
    for code in ("P00", "S01", "S02", "S03"):
        for k in ("net", "va", "deferred", "rc_total"):
            assert c["results"][code]["prior"]["totals"][k] == pytest.approx(before[code]["cur"]["totals"][k]), (code, k)
    # 新しい当期は期末が未入力（申告書の取込み待ち）
    assert any("期末④が未入力" in w for w in c["results"]["P00"]["cur"]["warnings"])
    years = {d["year"] for d in st.docs()}
    assert years <= {"prior", "pp", "", "arch:2025-03-31"}


# ---- 第2回：地方税・グループ通算・スケジューリングの拡張 -----------------
def test_taxable_reversal_adds_capacity():
    items = [{"id": "a", "amount": 100, "reversal": "short"}]
    a = recover.allocate(4, items, [], [60], extra=[40])
    assert a["rec_items"]["a"] == pytest.approx(100)
    assert a["table"][0]["capacity"] == 100


def test_horizon_10():
    items = [{"id": "a", "amount": 100, "reversal": "scheduled", "sched": [10] * 10}]
    a5 = recover.allocate(3, items, [], [100] * 10, horizon=5)
    a10 = recover.allocate(3, items, [], [100] * 10, horizon=10)
    assert a5["rec_items"]["a"] == pytest.approx(50) and a10["rec_items"]["a"] == pytest.approx(100)


def test_group_allocation_specific_and_loss_offset():
    # A社は欠損見込み（−50）、B社は所得（+150）。損益通算でグループの枠は100
    items = [{"id": "a1", "amount": 80, "reversal": "short", "owner": "A"}, {"id": "b1", "amount": 40, "reversal": "short", "owner": "B"}]
    nols = [{"id": "na", "amount": 100, "years_left": 5, "owner": "A", "specific": True},
            {"id": "nb", "amount": 100, "years_left": 5, "owner": "B", "specific": False}]
    a = recover.allocate(4, items, nols, {"A": [-50], "B": [150]}, large={"A": False, "B": False}, group=True)
    # 解消額120 ＞ 枠100 → 按分 100/120
    assert a["rec_items"]["a1"] == pytest.approx(80 * 100 / 120)
    # 残りの所得は0 → 欠損金は控除できない
    assert a["rec_nol"]["na"] == 0 and a["rec_nol"]["nb"] == 0
    a = recover.allocate(4, items, nols, {"A": [-50], "B": [250]}, large={"A": False, "B": False}, group=True)
    # 枠200 − 解消120 ＝ 80。A社の特定欠損金はA社の所得の範囲（A社は −50 − 80 < 0 → 0）、非特定は80
    assert a["rec_nol"]["na"] == 0 and a["rec_nol"]["nb"] == pytest.approx(80)


def test_inhabitant_tax_basis(calc):
    _, c = calc
    T = c["trace"]
    r = c["results"]["S01"]["cur"]
    n = r["nols"][0]
    assert n["inh_tax"] and n["parts"]["inh"] == 4_176_000
    gid = f"S01:cur:nolc:{n['id']}:loc:gross"
    # 住民税部分 ＝ 控除対象額 × 住民税（法人税割）率（÷（1＋事業税率）をしない）
    inh = 4_176_000 * T["S01:cur:rate:far:inhabitant"]["value"]
    ent = 18_000_000 * T["S01:cur:rate:far:ent"]["value"]
    assert T[gid]["value"] == pytest.approx(inh + ent)


def test_local_pdf_extraction():
    co = {"name": "テスト"}
    d = {**demo.RETURNS[("S01", "cur")], "start": "2026-04-01", "end": "2027-03-31"}
    pdf, _ = make_return_pdf(co, d)
    ext = pdf_extract.extract(pdf, "2027-03-31")
    assert ext["per_capita"]["value"] == 530_000
    assert ext["tax_credits"]["value"] == 0
    assert [(v["vintage_end"], v["amount"]["value"]) for v in ext["nol_ent"]] == [("2021-03-31", 18_000_000)]
    assert [(v["vintage_end"], v["amount"]["value"]) for v in ext["nol_inh"]] == [("2021-03-31", 4_176_000)]
    d = {**demo.RETURNS[("S02", "cur")], "start": "2026-04-01", "end": "2027-03-31"}
    ext = pdf_extract.extract(make_return_pdf(co, d)[0], "2027-03-31")
    assert ext["per_capita"]["value"] == 360_000 and len(ext["nol_ent"]) == 3
    # 均等割は自治体ごと・様式ごと（第六号様式＝道府県民税、第二十号様式＝市町村民税）に読む
    assert [(k["authority"], k["form"], k["value"]) for k in ext["kintou"]] == [
        ("神奈川県知事", "第六号様式", 50_000), ("横浜市長", "第二十号様式", 130_000), ("東京都知事", "第六号様式", 180_000)]


def test_group_netting(calc):
    _, c = calc
    T = c["trace"]
    for y in ("prior", "cur"):
        g = T[f"C:{y}:bsnet:通算グループ"]
        assert set(g["refs"]) == {f"P00:{y}:net:nat", f"S01:{y}:net:nat"}
        for code in ("P00", "S01"):
            r = c["results"][code][y]["totals"]
            assert r["net_nat"] + r["net_loc"] == pytest.approx(r["net"])


# ---- 第3回：注記の仕上げ -----------------------------------------------------
def _calc_with(tmp_path, **settings):
    st = Store(tmp_path)
    demo.load(st)
    st.set_kv("group", {**st.group(), **settings})
    return compute_all(st.state())


def test_materiality_merge_keeps_totals(tmp_path):
    base = _calc_with(tmp_path / "a")
    c = _calc_with(tmp_path / "b", note_materiality=0.05)
    for y in ("prior", "cur"):
        b0, b1 = base["notes"][y]["breakdown"], c["notes"][y]["breakdown"]
        assert len(b1["dta_rows"]) < len(b0["dta_rows"])
        assert sum(x["value"] for x in b1["dta_rows"]) == pytest.approx(sum(x["value"] for x in b0["dta_rows"]))
        assert sum(x["value"] for x in b1["dtl_rows"]) == pytest.approx(sum(x["value"] for x in b0["dtl_rows"]))
        # 両年度で同じ行になる
    assert [x["label"] for x in c["notes"]["prior"]["breakdown"]["dta_rows"]] == [x["label"] for x in c["notes"]["cur"]["breakdown"]["dta_rows"]]


def test_rounding_adjust_foots(tmp_path):
    c = _calc_with(tmp_path, rounding_adjust=True)
    for y in ("prior", "cur"):
        b, d = c["notes"][y]["breakdown"], c["notes"][y]["display"]
        assert sum(d[x["id"]]["shown"] for x in b["dta_rows"] + [b["nol"]]) == d[b["dta_sub"]]["shown"]
        assert d[b["va_nol"]["id"]]["shown"] + d[b["va_temp"]["id"]]["shown"] == d[b["va_sub"]]["shown"]
        assert sum(d[x["id"]]["shown"] for x in b["dtl_rows"]) == d[b["dtl_total"]]["shown"]
        assert d[b["dta_sub"]]["shown"] + d[b["va_sub"]]["shown"] == d[b["dta_total"]]["shown"]
        assert d[b["dta_total"]]["shown"] - d[b["dtl_total"]]["shown"] == d[b["net"]]["shown"]


def test_display_floor_float_noise(calc):
    _, c = calc
    d = c["notes"]["cur"]["display"]
    b = c["notes"]["cur"]["breakdown"]
    cell = next(x for x in b["dta_rows"] if x["label"] == "退職給付に係る負債")
    assert d[cell["id"]]["shown"] == 133_960   # 425,000,000 × 31.52% ＝ 133,960,000（浮動小数点の誤差で 133,959 にしない）


def test_va_change(calc):
    _, c = calc
    T = c["trace"]
    for y, prev in (("cur", "prior"), ("prior", "pp")):
        vc = c["notes"][y]["va_change"]
        total = sum(c["results"][k][y]["totals"]["va"] - c["results"][k][prev]["totals"]["va"] for k in c["results"])
        assert T[vc["total"]]["value"] == pytest.approx(total)


def test_pp_has_no_deferred_warning(calc):
    _, c = calc
    for k in c["results"]:
        assert not any("法人税等調整額を0" in w for w in c["results"][k]["pp"]["warnings"])


# ---- 最終レビューで見つかった不具合の再発防止 ------------------------------
def test_ingest_duplicate_labels_get_separate_rows():
    from taxnote.ingest import apply_extraction
    cy = {"temp": [{"id": "x1", "label": "減価償却超過額", "closing": 1}], "src": {}}
    v = lambda val: {"value": val, "src": {"type": "pdf", "page": 2}}  # noqa: E731
    ext = {"temp": [{"label": "減価償却超過額", "closing": v(70), "opening": None},
                    {"label": "減価償却超過額", "closing": v(30), "opening": None}]}
    apply_extraction(cy, 1, ext)
    ids = [r["id"] for r in cy["temp"]]
    assert len(ids) == len(set(ids)) == 2
    assert sorted(r["closing"] for r in cy["temp"]) == [30, 70]


def test_rollover_then_local_import_zeroes_missing_vintage():
    from taxnote.ingest import apply_extraction
    prev = {"fy_start": "2026-04-01", "fy_end": "2027-03-31", "rates": {}, "temp": [], "src": {},
            "nol": [{"id": "a", "vintage_end": "2023-03-31", "amount": 40, "amount_ent": 40},
                    {"id": "b", "vintage_end": "2026-03-31", "amount": 22, "amount_ent": 22}],
            "classification": {}, "recover": {}}
    cy = next_cy(prev)
    v = lambda val: {"value": val, "src": {"type": "pdf", "page": 1}}  # noqa: E731
    apply_extraction(cy, 1, {"nol_ent": [{"vintage_start": None, "vintage_end": "2023-03-31", "kind": "青色欠損", "amount": v(35)}]})
    ent = {n["vintage_end"]: n["amount_ent"] for n in cy["nol"]}
    assert ent == {"2023-03-31": 35, "2026-03-31": 0}


def test_group_nol_limit_after_loss_offset():
    nols = [{"id": "n", "amount": 100e6, "years_left": 5, "owner": "A", "specific": False}]
    a = recover.allocate(3, [], nols, {"A": [100e6], "B": [-50e6]}, large={"A": True, "B": True}, group=True)
    assert a["rec_nol"]["n"] == pytest.approx(25e6)   # 50% ×（100 − 50）


def test_defense_base_uses_small_corp_rate():
    pf = {"mode": "auto", "gaikei": False, "small_corp": True, "reduced_ent": True, "jurisdictions": [{"code": "STD", "ratio": 1}]}
    r, why = taxlaw.auto_rates(pf, "2026-04-01", "2027-03-31", 22_000_000, defense_method="marginal")
    # 800万円 × 15% ＋ 1,400万円 × 23.2% ＝ 4,448,000円 ≦ 500万円
    assert r["defense"] == 0 and "4,448,000" in why["defense"]


def test_shift_year_month_end():
    assert taxlaw.shift_year("2027-02-28", 1) == "2028-02-29"
    assert taxlaw.shift_year("2028-02-29", 1) == "2029-02-28"
    assert taxlaw.shift_year("2026-04-01", 1) == "2027-04-01"


def test_nol_expiry_without_start():
    assert nol_expiry(None, "2018-09-30").isoformat() == "2027-09-30"   # 2017-10-01 開始とみなす → 9年
    assert nol_expiry(None, "2019-03-31").isoformat() == "2029-03-31"


def test_journal_side_shared_with_excel(calc):
    from taxnote.consol import journal_side
    assert journal_side({"note_item": "退職給付に係る資産", "acct_type": "繰延税金資産"})[0] == "dtl"
    assert journal_side({"note_item": "評価性引当額", "acct_type": "繰延税金資産"})[0] == "va"
    assert journal_side({"note_item": "", "acct_type": "繰延税金負債"})[0] == "dtl"
    assert journal_side({"note_item": "未実現利益", "acct_type": "繰延税金資産"})[0] == "dta"


# ---- 税率差異の計算過程（基礎となる金額 × 税率 ＝ 税金） ----------------------
def test_rec_detail_adds_up(calc):
    _, c = calc
    for y in ("prior", "cur"):
        rec = c["notes"][y]["rec"]
        for row in rec["rows"]:
            assert sum(d["tax"] for d in row["detail"]) == pytest.approx(row["amount"], abs=1e-3), row["label"]
            for d in row["detail"]:
                if d["base"] is not None:
                    assert d["base"] * d["rate"] == pytest.approx(d["tax"], abs=1e-3), (row["label"], d["label"])
        sub = next(r for r in rec["rows"] if r["label"] == "連結子会社との税率差異")
        assert {d["company"] for d in sub["detail"]} >= {"S01", "S02", "S03"}
        assert all(d["kind"] == "rate" for d in sub["detail"])
    for code, years in c["results"].items():
        rd = years["cur"]["rec_detail"]
        T = c["trace"]
        total = T[rd["base"]]["value"] + sum(l["amount"] for l in rd["lines"]) + T[rd["residual"]]["value"]
        assert total == pytest.approx(T[rd["total"]]["value"])


def test_per_capita_drills_to_authorities(calc):
    _, c = calc
    T = c["trace"]
    n = T["S02:cur:pl:per_capita"]
    assert n["value"] == 360_000 and len(n["refs"]) == 3
    assert all(T[r]["src"]["type"] == "pdf" for r in n["refs"])
    assert "横浜市長" in T[n["refs"][1]]["label"]


def test_rec_pct_nodes(calc):
    _, c = calc
    T = c["trace"]
    rec = c["notes"]["cur"]["rec"]
    for row in rec["rows"]:
        pn = T[row["pct_id"]]
        assert pn["value"] == pytest.approx(row["amount"] / rec["pbt_value"])
        assert pn["refs"][-1] == rec["pbt"]


# ---- 令和6年度改正（外形標準課税の対象拡大）・令和7年度改正（中小法人の軽減税率） ----------------

def test_small_corp_tsg_excluded_from_special_rate():
    pf = {"mode": "auto", "gaikei": False, "small_corp": True, "reduced_ent": True, "jurisdictions": [{"code": "STD", "ratio": 1}]}
    r, why = taxlaw.auto_rates(pf, "2026-04-01", "2027-03-31", 3_000_000)
    assert r["corp"] == 0.15
    r, why = taxlaw.auto_rates(pf, "2026-04-01", "2027-03-31", 3_000_000, tsg=True)
    assert r["corp"] == 0.19 and "通算法人" in why["corp"]
    # 2025年3月以前に開始の年度は、通算法人も15%
    r, _ = taxlaw.auto_rates(pf, "2024-04-01", "2025-03-31", 3_000_000, tsg=True)
    assert r["corp"] == 0.15
    # 軽減対象所得金額（通算グループで配分）を超える部分は本則の税率
    r, why = taxlaw.auto_rates(pf, "2026-04-01", "2027-03-31", 3_000_000, tsg=True, small_limit=2_000_000)
    assert r["corp"] == 0.232 and "軽減対象所得金額 2,000,000円" in why["corp"]


def test_small_corp_over_1bn_uses_17pct():
    row, why = taxlaw.small_rate_row("2026-04-01", "2027-03-31", None, False, 1_500_000_000)
    assert row["value"] == 0.17 and "10億円" in why
    row, _ = taxlaw.small_rate_row("2024-04-01", "2025-03-31", None, False, 1_500_000_000)
    assert row["value"] == 0.15      # 改正前の年度
    tax = taxlaw.corp_tax_amount(1_500_000_000, 0.232, True, 0.17)
    assert tax == 8_000_000 * 0.17 + (1_500_000_000 - 8_000_000) * 0.232


def _gk(pf, fy, cut="2027-03-31", prev=False, period="current"):
    return taxlaw.judge_gaikei({**taxlaw.default_profile(), **pf}, period, fy, cut, None, prev)


def test_gaikei_judgement_rules():
    base = {"gaikei_mode": "auto"}
    assert _gk({**base, "capital": 300_000_000}, "2026-04-01")[0] is True
    # 減資：前期に対象で、資本金＋資本剰余金が10億円超（2025年4月以後開始）
    pf = {**base, "capital": 100_000_000, "capital_surplus": 1_000_000_000}
    assert _gk(pf, "2025-04-01", prev=True)[0] is True
    assert _gk(pf, "2025-04-01", prev=False)[0] is False
    assert _gk(pf, "2024-04-01", cut="2025-03-31", prev=True)[0] is False   # 適用前
    # 100%子法人等：親の払込資本50億円超、子の資本金1億円以下・払込資本2億円超（2026年4月以後開始）
    sub = {**base, "capital": 50_000_000, "capital_surplus": 200_000_000, "wholly_owned": True, "parent_paid_in": 6_000_000_000}
    ok, why, kind = _gk(sub, "2026-04-01")
    assert kind == "sub"
    assert ok and "100%子法人等" in why
    assert _gk(sub, "2025-04-01", cut="2026-03-31")[0] is False            # 2025年度開始はまだ対象外
    assert _gk({**sub, "parent_paid_in": 4_000_000_000}, "2026-04-01")[0] is False
    assert _gk({**sub, "capital_surplus": 100_000_000}, "2026-04-01")[0] is False   # 払込資本 1.5億円
    # 法令の成立日：2024年3月28日より前の基準日では使わない
    assert _gk(sub, "2026-04-01", cut="2024-03-27")[0] is False


def test_gaikei_manual_next_period():
    pf = {"gaikei": False, "gaikei_next": True}
    assert _gk(pf, "2025-04-01")[0] is False
    assert _gk(pf, "2026-04-01", period="near")[0] is True


def test_gaikei_switch_changes_near_far_rates_only(calc):
    """2026年3月期末：当期は外形標準課税の対象外、翌期以降は100%子法人等として対象 → 事業税の税率が期間で変わる"""
    import copy
    st = copy.deepcopy(calc[0])
    cy = st["cy"]["S02"]["prior"]
    cy["profile"] = {**cy["profile"], "gaikei_mode": "auto", "capital": 50_000_000, "capital_surplus": 250_000_000,
                     "wholly_owned": True, "parent_paid_in": 8_000_000_000, "prev_gaikei": False, "small_corp": False}
    res = compute_all(st)
    r = res["results"]["S02"]["prior"]
    assert r["gaikei"] == {"current": False, "near": True, "far": True}
    assert r["raw_rates"]["current"]["special"] == 0.37 and r["raw_rates"]["near"]["special"] == 2.6
    why = res["trace"]["S02:prior:rate:near:enterprise"]["formula"] + str(res["trace"]["S02:prior:rate:near:enterprise"].get("note") or "")
    assert "100%子法人等" in why


def test_saved_national_master_gets_new_law_rows():
    """以前に保存した法令マスタ（新しい項目がない）でも、令和7年度改正の行が使われる"""
    old = [r for r in taxlaw.NATIONAL_LAW if r["key"] not in ("corp_small_tsg", "corp_small_over")]
    nm = taxlaw.national_master({"national_law": old})
    assert {"corp_small_tsg", "corp_small_over", "gaikei_sub_paid_in"} <= {r["key"] for r in nm}
    # 保存した側の値は残る（同じキーは足さない）
    edited = [dict(r, value=0.2) if r["key"] == "corp" else r for r in old]
    assert [r["value"] for r in taxlaw.national_master({"national_law": edited}) if r["key"] == "corp"] == [0.2]
