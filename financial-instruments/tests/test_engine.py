"""計算エンジン・収集パッケージ・年度繰越のテスト"""
from __future__ import annotations

import copy
import io

import pytest
from openpyxl import load_workbook

from finnote import demo
from finnote.calc import add_months, bucket_of, compute_all, d, shown
from finnote.models import new_company, new_cy, new_group, new_item
from finnote.package import export_package, parse_package
from finnote.rollover import roll_forward
from finnote.store import Store


@pytest.fixture()
def calc(tmp_path):
    s = Store(tmp_path / "data")
    demo.load(s)
    return s, compute_all(s.state())


def _state(items, currency="JPY", rate=None, fy="2027-03-31", dr=None, tb=None, extra_cos=()):
    cy = new_cy(fy, currency)
    cy["items"] = items
    if rate:
        cy["fx"]["rate"] = rate
    cy["dr"] = dr or {}
    cy["tb"] = tb or {}
    cos = [new_company("A", "A社", 0, currency, True)] + list(extra_cos)
    return {"group": new_group(), "companies": cos, "cy": {"A": {"cur": cy}}}


def _eval_formula(n, T):
    expr = n["formula"]
    for k in range(len(n["refs"]) - 1, -1, -1):
        expr = expr.replace("{%d}" % k, f"({T[n['refs'][k]]['value']!r})")
    expr = (expr.replace("＋", "+").replace("−", "-").replace("×", "*").replace("÷", "/").replace("（", "(").replace("）", ")").replace("^", "**"))
    if any(ch not in "0123456789.+-*/() e" for ch in expr):
        return None
    return eval(expr)  # noqa: S307 （数字と演算子だけの式）


# ---- 1. 式の再計算（すべてのノード） --------------------------------------------------------------
def test_formulas_reproduce_values(calc):
    """式に参照先の値を入れて計算し直すと、ノードの値と一致する（割引係数の ^ も含む）。参照先が存在すること"""
    _, c = calc
    T = c["trace"]
    checked = 0
    for n in T.values():
        for r in n["refs"]:
            assert r in T, (n["id"], r)
        if not n["refs"] or not n.get("formula"):
            continue
        v = _eval_formula(n, T)
        if v is None:
            continue
        assert v == pytest.approx(n["value"], rel=1e-9, abs=1e-6), (n["id"], n["formula"])
        checked += 1
    assert checked > 1000


def test_no_unexplained_formula(calc):
    """計算ノード（入力以外）は、式があるか、式で表せない理由（説明・求め方）を持つ"""
    _, c = calc
    for n in c["trace"].values():
        if n["kind"] == "input":
            assert n["src"], n["id"]
        else:
            assert n["formula"] is not None, n["id"]


# ---- 2. 割引計算 ------------------------------------------------------------------------
def test_discount_bullet_by_hand():
    it = new_item("lt_loans", name="手計算", book=1_000_000, fv_method="dcf", dr=0.05, maturity="2029-03-31",
                  terms={"method": "bullet", "rate": 0.0, "freq": 12})
    c = compute_all(_state([it]))
    T = c["trace"]
    days1 = (d("2028-03-31") - d("2027-03-31")).days
    days2 = (d("2029-03-31") - d("2027-03-31")).days
    assert T[f"A:cur:it:{it['id']}:cf:0:days"]["value"] == days1 == 366
    want = 1_000_000 / 1.05 ** (days2 / 365)
    assert T[f"A:cur:it:{it['id']}:fv"]["value"] == pytest.approx(want)
    assert T[f"A:cur:it:{it['id']}:cf:0:p"]["value"] == 0


def test_generated_equal_schedule():
    it = new_item("lt_debt", name="元金均等", book=1_200_000, fv_method="dcf", maturity="2029-03-31",
                  terms={"method": "equal", "rate": 0.02, "freq": 6})
    c = compute_all(_state([it], dr={"lt_debt": {"rate": 0.01, "basis": "テスト"}}))
    T = c["trace"]
    I = f"A:cur:it:{it['id']}"
    assert T[f"{I}:n"]["value"] == 4
    assert [T[f"{I}:cf:{k}:p"]["value"] for k in range(4)] == pytest.approx([300_000] * 4)
    # 利息 ＝ 期首元本 × 2% × 6 ÷ 12
    assert [T[f"{I}:cf:{k}:i"]["value"] for k in range(4)] == pytest.approx([12_000, 9_000, 6_000, 3_000])
    r = c["results"]["A"]["cur"]["items"][it["id"]]
    assert [s["date"] for s in r["sched"]] == ["2027-09-30", "2028-03-31", "2028-09-30", "2029-03-31"]
    # 返済予定額：1年以内 2回分、1年超2年以内 2回分
    assert T[f"{I}:bk:y1"]["value"] == pytest.approx(600_000)
    assert T[f"{I}:bk:y2"]["value"] == pytest.approx(600_000)
    assert all("試算表" in w["text"] or "基準日が空欄" in w["text"] for w in c["results"]["A"]["cur"]["warnings"])


def test_explicit_cf_used_and_checked():
    it = new_item("lt_debt", name="返済予定表", book=300, fv_method="dcf", dr=0.0,
                  cf=[{"date": "2027-12-31", "principal": 100, "interest": 1}, {"date": "2028-12-31", "principal": 100, "interest": 1}])
    c = compute_all(_state([it]))
    T = c["trace"]
    assert T[f"A:cur:it:{it['id']}:fv"]["value"] == pytest.approx(202)
    assert any("返済予定額の合計" in w["text"] for w in c["results"]["A"]["cur"]["warnings"])  # 200 ≠ 300


def test_dcf_without_schedule_warns():
    it = new_item("lt_loans", name="期日なし", book=100, fv_method="dcf", dr=0.01)
    c = compute_all(_state([it]))
    ws = [w["text"] for w in c["results"]["A"]["cur"]["warnings"]]
    assert any("キャッシュ・フロー" in w for w in ws)
    assert any("期日" in w for w in ws)


def test_month_end_and_buckets():
    assert add_months(d("2027-03-31"), 6).isoformat() == "2027-09-30"
    assert add_months(d("2027-09-30"), 6).isoformat() == "2028-03-31"
    assert add_months(d("2028-02-29"), 12).isoformat() == "2029-02-28"
    fy = d("2027-03-31")
    assert bucket_of(d("2028-03-31"), fy, "debt") == "y1"
    assert bucket_of(d("2028-04-01"), fy, "debt") == "y2"
    assert bucket_of(d("2032-03-31"), fy, "debt") == "y5"
    assert bucket_of(d("2032-04-01"), fy, "debt") == "over5"
    assert bucket_of(d("2037-04-01"), fy, "asset") == "over10"


# ---- 3. 外貨の換算 -------------------------------------------------------------------------
def test_foreign_translation(calc):
    s, c = calc
    T = c["trace"]
    cy = s.get_cy("S02", "cur")
    rate = cy["fx"]["rate"]
    loan = next(it for it in cy["items"] if it["account"] == "lt_debt")
    I = f"S02:cur:it:{loan['id']}"
    assert T[f"{I}:book"]["unit"] == "fc:USD"
    assert T[f"{I}:book_j"]["value"] == pytest.approx(5_000_000 * rate)
    assert T[f"{I}:fv_j"]["value"] == pytest.approx(T[f"{I}:fv"]["value"] * rate)
    assert T[f"{I}:fv_j"]["refs"] == [f"{I}:fv", "S02:cur:fx"]
    assert T["S02:cur:fx"]["src"]["type"] == "excel"


def test_foreign_without_rate_warns():
    it = new_item("cash", name="cash", book=100)
    c = compute_all(_state([it], currency="USD"))
    assert any("期末レート" in w["text"] for w in c["results"]["A"]["cur"]["warnings"])


# ---- 4. 連結（消去・合計・表示額） ------------------------------------------------------------
def test_intercompany_eliminated(calc):
    s, c = calc
    T = c["trace"]
    p01 = s.get_cy("P01", "cur")
    total_loans = sum(it["book"] for it in p01["items"] if it["account"] == "lt_loans")
    ic = sum(it["book"] for it in p01["items"] if it["account"] == "lt_loans" and it["ic"])
    assert T["C:cur:fv:lt_loans:book"]["value"] == pytest.approx(total_loans - ic)
    assert T["C:cur:fv:lt_loans:book"]["formula"] == "{0} − {1}"
    assert T["C:cur:fv:lt_loans:book:elim"]["value"] == pytest.approx(ic)
    # 借り手側（S01の親会社からの借入）も消える
    debt_ext = sum(T[r["book"]]["value"] for r in c["records"]["items"] if r["year"] == "cur" and r["acct"] == "lt_debt" and r["ic"] == "外部")
    assert T["C:cur:fv:lt_debt:book"]["value"] == pytest.approx(debt_ext)
    # 消去のあとは貸し手・借り手が一致しているので、グループ内取引の確認事項はない
    assert not [w for w in c["notes"]["cur"]["warnings"] if w["tab"] == "elim"]


def test_intercompany_mismatch_warns(calc):
    s, _ = calc
    st = s.state()
    s01 = st["cy"]["S01"]["cur"]
    next(it for it in s01["items"] if it["ic"] == "P01")["book"] = 290_000_000
    c = compute_all(st)
    assert any(w["tab"] == "elim" for w in c["notes"]["cur"]["warnings"])


def test_table_totals_and_diff(calc):
    _, c = calc
    for y in ("prior", "cur"):
        for t in c["notes"][y]["tables"]:
            rows = {r["key"]: r for r in t["rows"]}
            for r in t["rows"]:
                for ck, cell in r["cells"].items():
                    ex = cell["excel"]
                    if "vsum" in ex:
                        assert cell["shown"] == sum(rows[k]["cells"][ck]["shown"] for k in ex["vsum"] if k in rows)
                    if "diff" in ex:
                        a, b = ex["diff"]
                        assert cell["shown"] == r["cells"][a]["shown"] - r["cells"][b]["shown"]
                    if "hsum" in ex:
                        assert cell["shown"] == sum(r["cells"][k]["shown"] for k in ex["hsum"])
                    if "src" in ex:
                        assert cell["shown"] == shown(cell["value"], {"unit": "thousand"})


def test_level_tables_match_fv_table(calc):
    """時価のレベル別内訳の合計 ＝ 時価等に関する事項の時価（同じ行）"""
    _, c = calc
    T = c["trace"]
    for y in ("prior", "cur"):
        for rk in ("lt_loans", "deposits", "bonds", "lt_debt", "lease", "securities:htm", "securities:affil"):
            if f"C:{y}:fv:{rk}:fv" in T and f"C:{y}:level_amort:{rk}:total" in T:
                assert T[f"C:{y}:level_amort:{rk}:total"]["value"] == pytest.approx(T[f"C:{y}:fv:{rk}:fv"]["value"])
        afs = sum(T[f"C:{y}:level_fv:afs:{k}:total"]["value"] for k in ("stock", "bond", "other"))
        assert afs == pytest.approx(T[f"C:{y}:fv:securities:afs:fv"]["value"])


def test_redemption_total_equals_book(calc):
    """返済予定額の合計 ＝ 注記対象の借入金の計上額（消去後）"""
    _, c = calc
    T = c["trace"]
    for y in ("prior", "cur"):
        for rk in ("lt_debt", "lease", "bonds"):
            tot = sum(T[f"C:{y}:repay:{rk}:{b}"]["value"] for b in ("y1", "y2", "y3", "y4", "y5", "over5"))
            assert tot == pytest.approx(T[f"C:{y}:fv:{rk}:book"]["value"]), (y, rk)


def test_afs_table_matches_tb(calc):
    s, c = calc
    T = c["trace"]
    for y in ("prior", "cur"):
        diff = T[f"C:{y}:afs:total:diff"]["value"]
        tb = sum((s.get_cy(co, y)["tb"].get("afs_reserve") or 0) * (s.get_cy(co, y)["fx"]["rate"] or 1) for co in ("P01", "S01", "S02"))
        assert diff == pytest.approx(tb)


def test_display_rounding():
    assert shown(126_079_999.99999997, {"unit": "thousand"}) == 126_080
    assert shown(-1500, {"unit": "thousand"}) == -1
    assert shown(-1500, {"unit": "thousand", "rounding": "round"}) == -2
    assert shown(1499.999, {"unit": "thousand", "rounding": "round"}) == 1
    assert shown(2_500_000, {"unit": "million", "rounding": "round"}) == 3


def test_demo_warnings(calc):
    """デモの確認事項は、意図して入れた前期の試算表の差（S01 売掛金）だけ"""
    _, c = calc
    assert c["notes"]["cur"]["warnings"] == []
    ws = c["notes"]["prior"]["warnings"]
    assert len(ws) == 1 and ws[0]["company"] == "S01" and ws[0]["tab"] == "tb"


# ---- 5. レベルの判定 -----------------------------------------------------------------------
def test_level_guess_and_override_reason():
    a = new_item("securities", name="株", holding="afs", sec_type="stock", book=10, cost=5, fv_method="quoted")
    b = new_item("securities", name="債券", holding="afs", sec_type="bond", book=10, cost=5, fv_method="quoted", level=1)
    e = new_item("securities", name="ファンド", holding="afs", sec_type="other", book=10, cost=5, fv_method="manual", unobservable=True)
    c = compute_all(_state([a, b, e]))
    r = c["results"]["A"]["cur"]["items"]
    assert (r[a["id"]]["level"], r[b["id"]]["level_guess"], r[b["id"]]["level"], r[e["id"]]["level"]) == (1, 2, 1, 3)
    ws = " ".join(w["text"] for w in c["results"]["A"]["cur"]["warnings"])
    assert "変えた理由が空欄" in ws and "レベル3ですが" in ws


# ---- 6. 収集パッケージ ---------------------------------------------------------------------
def test_package_roundtrip(calc):
    s, _ = calc
    co = next(c for c in s.companies() if c["code"] == "S02")
    cy = s.get_cy("S02", "cur")
    data = export_package(co, "cur", cy, s.group(), [c["code"] for c in s.companies()])
    p = parse_package(data, "x.xlsx")
    assert p["errors"] == []
    assert (p["code"], p["year"], p["currency"], p["fx"]["rate"]) == ("S02", "cur", "USD", cy["fx"]["rate"])
    strip = lambda it: {k: it[k] for k in ("id", "account", "name", "holding", "sec_type", "book", "fv", "cost", "level", "maturity", "terms", "ic")}  # noqa: E731
    assert [strip(x) for x in p["items"]] == [strip(x) for x in cy["items"]]
    assert p["dr"]["lt_debt"]["rate"] == pytest.approx(0.05)
    # 出典は明細シートの行と列
    loan = next(it for it in p["items"] if it["account"] == "lt_debt")
    src = p["src"][f"items.{loan['id']}.book"]
    ws = load_workbook(io.BytesIO(data))["明細"]
    assert ws[f"{src['col']}{src['row']}"].value == loan["book"]


def test_package_errors():
    co = new_company("S9", "テスト", 0)
    cy = new_cy("2027-03-31")
    cy["items"] = [new_item("cash", name="現金", book=1)]
    data = export_package(co, "cur", cy, new_group(), ["S9"])
    wb = load_workbook(io.BytesIO(data))
    ws = wb["明細"]
    ws["B3"] = "架空の科目"
    ws["C3"] = "誤り"
    ws["B4"] = "長期借入金（1年内返済予定を含む）"
    ws["F4"] = "百万"
    ws["P4"] = "2030/13/40"
    wb["返済予定表"]["A2"] = "存在しないID"
    wb["返済予定表"]["C2"] = "2028-03-31"
    buf = io.BytesIO()
    wb.save(buf)
    p = parse_package(buf.getvalue(), "x.xlsx")
    text = " ".join(p["errors"])
    assert "科目「架空の科目」" in text and "数値として読めません" in text and "日付として読めません" in text and "明細シートにありません" in text


def test_package_cf_by_name():
    co = new_company("S9", "テスト", 0)
    cy = new_cy("2027-03-31")
    data = export_package(co, "cur", cy, new_group(), ["S9"])
    wb = load_workbook(io.BytesIO(data))
    ws = wb["明細"]
    ws["B2"], ws["C2"], ws["F2"], ws["J2"] = "長期借入金（1年内返済予定を含む）", "新規の借入", 200, "割引計算"
    cf = wb["返済予定表"]
    cf.append([None, "新規の借入", "2028-03-31", 100, 2])
    cf.append([None, "新規の借入", "2029-03-31", 100, 1])
    buf = io.BytesIO()
    wb.save(buf)
    p = parse_package(buf.getvalue(), "x.xlsx")
    assert p["errors"] == []
    assert len(p["items"][0]["cf"]) == 2 and p["items"][0]["fv_method"] == "dcf"


# ---- 7. 年度の繰越 ------------------------------------------------------------------------
def test_rollforward_keeps_prior_results(tmp_path):
    s = Store(tmp_path / "data")
    demo.load(s)
    before = compute_all(s.state())
    roll_forward(s)
    after = compute_all(s.state())
    for t0, t1 in zip(before["notes"]["cur"]["tables"], after["notes"]["prior"]["tables"]):
        a = {(r["key"], k): c["shown"] for r in t0["rows"] for k, c in r["cells"].items()}
        b = {(r["key"], k): c["shown"] for r in t1["rows"] for k, c in r["cells"].items()}
        assert {k: v for k, v in a.items() if v} == {k: v for k, v in b.items() if v}, t0["title"]
    cur = s.get_cy("S02", "cur")
    assert cur["fy_end"] == "2028-03-31" and cur["fx"]["rate"] is None and all(it["book"] is None for it in cur["items"])
    assert s.group()["fy_end"] == {"prior": "2027-03-31", "cur": "2028-03-31"}
    # 取り込んだ資料の年度も付け替わる
    years = {x["year"] for x in s.docs()}
    assert years <= {"prior", "arch:2026-03-31"}


# ---- 8. 境界条件 -------------------------------------------------------------------------
def test_edge_cases():
    st = _state([])
    c = compute_all(st)
    assert all(t["empty"] for t in c["notes"]["cur"]["tables"])
    st = copy.deepcopy(st)
    st["cy"]["A"]["cur"]["items"] = [new_item("securities", name="x", holding="afs", sec_type="stock", book=None, cost=None, fv_method="quoted"),
                                     new_item("unknown", name="y", book=1), new_item("lt_loans", name="z", book=10, ic="ZZ", maturity="2030-03-31")]
    c = compute_all(st)
    ws = " ".join(w["text"] for w in c["results"]["A"]["cur"]["warnings"])
    # 返済条件のない割引計算の明細は、割引率ではなく「暫定的に計上額」の確認事項を出す
    assert "計上額が空欄" in ws and "マスタにありません" in ws and "会社の一覧にありません" in ws and "暫定的に計上額" in ws


# ---- 9. 独立レビューで見つかった不具合の再発防止 ----------------------------------------------------
def test_stub_period_interest_prorated():
    """最終回が1期間より短いときは、利息を日割りにする（以前は1期間分ついていた）"""
    it = new_item("lt_loans", name="端数", book=1_000_000, fv_method="dcf", dr=0.0, maturity="2027-06-30",
                  terms={"method": "bullet", "rate": 0.12, "freq": 12})
    c = compute_all(_state([it]))
    T = c["trace"]
    I = f"A:cur:it:{it['id']}"
    assert T[f"{I}:cf:0:i"]["value"] == pytest.approx(1_000_000 * 0.12 * 91 / 365)
    assert T[f"{I}:fv"]["value"] == pytest.approx(1_000_000 + 1_000_000 * 0.12 * 91 / 365)
    assert _eval_formula(T[f"{I}:cf:0:i"], T) == pytest.approx(T[f"{I}:cf:0:i"]["value"])


def test_no_fy_end_or_matured_falls_back_to_book():
    """期末日なし・最終期日経過で割引計算できない明細は、時価0ではなく暫定的に計上額（確認事項つき）"""
    it = new_item("lt_debt", name="期末日なし", book=100_000_000, fv_method="dcf", dr=0.05,
                  cf=[{"date": "2029-03-31", "principal": 100_000_000, "interest": 0}])
    c = compute_all(_state([it], fy=None))
    T = c["trace"]
    assert T[f"A:cur:it:{it['id']}:fv"]["value"] == 100_000_000
    assert c["records"]["cf"] == []
    it2 = new_item("lt_loans", name="満期経過", book=1000, fv_method="dcf", dr=0.01, maturity="2026-03-31",
                   terms={"method": "bullet", "rate": 0.0, "freq": 12})
    c = compute_all(_state([it2]))
    assert c["trace"][f"A:cur:it:{it2['id']}:fv"]["value"] == 1000
    assert any("暫定的に計上額" in w["text"] for w in c["results"]["A"]["cur"]["warnings"])


def test_percent_formatted_cells():
    """Excel で「1.5%」と打った（％書式の 0.015）セルも 1.5% として読む"""
    co = new_company("S9", "テスト", 0)
    cy = new_cy("2027-03-31")
    data = export_package(co, "cur", cy, new_group(), ["S9"])
    wb = load_workbook(io.BytesIO(data))
    m = wb["明細"]
    m["B2"], m["C2"], m["F2"], m["J2"], m["N2"], m["P2"], m["Q2"], m["R2"] = "長期貸付金", "x", 100, "割引計算", 0.015, "2030-03-31", "満期一括", 0.02
    m["N2"].number_format = m["R2"].number_format = "0.0%"
    m["B3"], m["C3"], m["F3"], m["N3"] = "長期貸付金", "y", 100, 1.5   # ％の数で記入
    r = wb["割引率"]
    r["C2"] = 0.011
    r["C2"].number_format = "0.00%"
    buf = io.BytesIO()
    wb.save(buf)
    p = parse_package(buf.getvalue(), "x.xlsx")
    assert p["errors"] == []
    assert p["items"][0]["dr"] == pytest.approx(0.015) and p["items"][0]["terms"]["rate"] == pytest.approx(0.02)
    assert p["items"][1]["dr"] == pytest.approx(0.015)
    assert p["dr"]["lt_loans"]["rate"] == pytest.approx(0.011)


def test_duplicate_cf_rows_keep_their_own_source():
    it = new_item("lt_debt", name="同じ行", book=200, fv_method="dcf", dr=0.0,
                  cf=[{"date": "2028-03-31", "principal": 100, "interest": 1}, {"date": "2028-03-31", "principal": 100, "interest": 1}])
    st = _state([it])
    st["cy"]["A"]["cur"]["src"] = {f"items.{it['id']}.cf.0.principal": {"type": "excel", "row": 2},
                                   f"items.{it['id']}.cf.1.principal": {"type": "excel", "row": 3}}
    T = compute_all(st)["trace"]
    assert {T[f"A:cur:it:{it['id']}:cf:{k}:p"]["src"]["row"] for k in (0, 1)} == {2, 3}


def test_intercompany_only_rows_hidden():
    """グループ内取引だけの行は、消去後0になるので注記に出さない"""
    b = new_company("B", "B社", 1)
    loan = new_item("lt_loans", name="B社への貸付", book=100, fv_method="book", maturity="2030-03-31", ic="B")
    st = _state([loan], extra_cos=[b])
    cy_b = new_cy("2027-03-31")
    cy_b["items"] = [new_item("lt_debt", name="A社からの借入", book=100, fv_method="book", maturity="2030-03-31", ic="A")]
    st["cy"]["B"] = {"cur": cy_b}
    c = compute_all(st)
    for t in c["notes"]["cur"]["tables"]:
        assert all(r["type"] != "data" for r in t["rows"]), t["title"]


def test_redemption_amount_drives_generated_schedule():
    """償還予定額（額面）があれば、返済条件から作る各回の元本も償還予定額による"""
    it = new_item("bonds", name="社債", book=990_000, redemption=1_000_000, fv_method="dcf", dr=0.01, maturity="2030-03-31",
                  terms={"method": "bullet", "rate": 0.01, "freq": 12})
    c = compute_all(_state([it]))
    T = c["trace"]
    I = f"A:cur:it:{it['id']}"
    assert T[f"{I}:bk:y3"]["value"] == pytest.approx(1_000_000)
    assert not any("一致しません" in w["text"] for w in c["results"]["A"]["cur"]["warnings"])


def test_omitted_accounts_by_year():
    st = _state([new_item("lt_loans", name="x", book=1, fv_method="book")])
    prior = new_cy("2026-03-31")
    prior["items"] = [new_item("cash", name="現金", book=1)]
    st["cy"]["A"]["prior"] = prior
    c = compute_all(st)
    assert c["notes"]["prior"]["omitted"] == ["現金及び預金"] and c["notes"]["cur"]["omitted"] == []


def test_duplicate_item_ids_not_double_counted():
    a = new_item("lt_loans", name="a", book=100, fv_method="book", maturity="2030-03-31")
    b = {**new_item("lt_loans", name="b", book=200, fv_method="book", maturity="2030-03-31"), "id": a["id"]}
    c = compute_all(_state([a, b]))
    assert c["trace"]["C:cur:fv:lt_loans:book"]["value"] == 300
    assert any("重複" in w["text"] for w in c["results"]["A"]["cur"]["warnings"])


# ---- 10. コードレビュー（/code-review）の指摘の再発防止 ------------------------------------------------
def test_no_market_without_type_no_warning():
    it = new_item("securities", name="非上場", holding="no_market", sec_type=None, book=100)
    c = compute_all(_state([it]))
    assert not any("種類" in w["text"] for w in c["results"]["A"]["cur"]["warnings"])


def test_regular_period_after_month_end_not_treated_as_stub():
    """期末日 1/30・毎月：2/28 の次の 3/30 は本来の約定日なので1期間分の利息（月末の扱いで端数期間と誤認しない）"""
    it = new_item("lt_loans", name="毎月", book=1200, fv_method="dcf", dr=0.0, maturity="2026-03-30",
                  terms={"method": "bullet", "rate": 0.12, "freq": 1})
    c = compute_all(_state([it], fy="2026-01-30"))
    T = c["trace"]
    I = f"A:cur:it:{it['id']}"
    assert [s["date"] for s in c["results"]["A"]["cur"]["items"][it["id"]]["sched"]] == ["2026-02-28", "2026-03-30"]
    assert T[f"{I}:cf:1:i"]["value"] == pytest.approx(1200 * 0.12 / 12)
    assert f"{I}:cf:1:pdays" not in T


def test_stub_interest_uses_days_basis():
    it = new_item("lt_loans", name="端数", book=1_000_000, fv_method="dcf", dr=0.0, maturity="2027-06-30",
                  terms={"method": "bullet", "rate": 0.12, "freq": 12})
    st = _state([it])
    st["group"]["days_basis"] = 360
    T = compute_all(st)["trace"]
    assert T[f"A:cur:it:{it['id']}:cf:0:i"]["value"] == pytest.approx(1_000_000 * 0.12 * 91 / 360)


def test_fallback_skips_rate_and_level_checks():
    it = new_item("lt_debt", name="期末日なし", book=100, fv_method="dcf", unobservable=True, level=3)
    c = compute_all(_state([it], fy=None))
    ws = " ".join(w["text"] for w in c["results"]["A"]["cur"]["warnings"])
    assert "暫定的に計上額" in ws and "割引率" not in ws and "レベル" not in ws
    assert "A:cur:dr:lt_debt" not in c["trace"]
    assert all(t["levels"] is not None for t in c["notes"]["cur"]["techniques"])
    assert not any("割り引いた" in t["text"] for t in c["notes"]["cur"]["techniques"])


def test_store_normalizes_duplicate_ids(tmp_path):
    s = Store(tmp_path / "d")
    cy = new_cy("2027-03-31")
    a = new_item("cash", name="a", book=1)
    cy["items"] = [a, {**new_item("cash", name="b", book=2), "id": a["id"]}, {**new_item("cash", name="c", book=3), "id": ""}]
    s.set_cy("A", "cur", cy)
    ids = [it["id"] for it in s.get_cy("A", "cur")["items"]]
    assert ids[0] == a["id"] and len(set(ids)) == 3 and all(ids)


def test_quoted_percent_format_not_scaled():
    co = new_company("S9", "テスト", 0)
    data = export_package(co, "cur", new_cy("2027-03-31"), new_group(), ["S9"])
    wb = load_workbook(io.BytesIO(data))
    m = wb["明細"]
    m["B2"], m["C2"], m["F2"], m["N2"] = "長期貸付金", "x", 100, 1.5
    m["N2"].number_format = '0.00"%"'
    buf = io.BytesIO()
    wb.save(buf)
    p = parse_package(buf.getvalue(), "x.xlsx")
    assert p["items"][0]["dr"] == pytest.approx(0.015)


def test_package_date_with_single_digit_month():
    """案内どおり「2027/3/31」の形（月・日が1桁）で書いた日付も読める"""
    from finnote.package import _date
    errs = []
    assert [_date(s, errs, "x") for s in ("2031/9/30", "2031-09-30", "2031.9.3", " 2031/12/1 ")] == ["2031-09-30", "2031-09-30", "2031-09-03", "2031-12-01"]
    assert errs == []
    assert _date("2031/2/30", errs, "x") is None and _date("31/9/2031", errs, "x") is None and len(errs) == 2


# ---- 11. 借入金・貸付金の明細（約定日・未収未払利息・当期の利息・内部取引の消去額） ------------------------------
def test_anchor_grid_and_accrued_interest():
    """基準日（約定の支払日）から返済予定を作り、未収利息 ＝ 残高 × 利率 × 直前の約定日から期末日までの日数 ÷ 365"""
    it = new_item("lt_loans", name="貸付", book=270_000_000, fv_method="dcf", dr=0.01, maturity="2031-06-30", anchor="2031-06-30",
                  start="2022-06-30", terms={"method": "equal", "rate": 0.01, "freq": 6})
    c = compute_all(_state([it]))
    T = c["trace"]
    I = f"A:cur:it:{it['id']}"
    r = c["results"]["A"]["cur"]["items"][it["id"]]
    assert [s["date"] for s in r["sched"]][:3] == ["2027-06-30", "2027-12-31", "2028-06-30"] and r["sched"][-1]["date"] == "2031-06-30"
    assert T[f"{I}:n"]["value"] == 9 and T[f"{I}:cf:0:p"]["value"] == pytest.approx(30_000_000)
    assert T[f"{I}:accdays"]["value"] == 90
    assert T[f"{I}:acc"]["value"] == pytest.approx(270_000_000 * 0.01 * 90 / 365)
    # 当期の利息：330百万円（4/1〜6/30：91日）・300百万円（7/1〜12/31：184日）・270百万円（1/1〜3/31：90日）
    want = (330 * 91 + 300 * 184 + 270 * 90) * 1_000_000 * 0.01 / 365
    assert T[f"{I}:yint"]["value"] == pytest.approx(want)
    assert T[f"{I}:cf:0:disc"]["value"] == pytest.approx(T[f"{I}:cf:0:amt"]["value"] - T[f"{I}:cf:0:pv"]["value"])
    assert r["lender_label"] == "貸付" and r["rate"] == 0.01 and r["anchor"] == "2031-06-30"


def test_interest_from_start_date_within_year():
    """期中に実行した借入は、実行日から日割り。期日一括返済の短期借入金"""
    it = new_item("st_loans", name="短期", book=400_000_000, maturity="2027-09-30", anchor="2027-09-30", start="2026-09-30",
                  terms={"method": "bullet", "rate": 0.008, "freq": 12}, lender="A銀行", branch="本店営業部")
    c = compute_all(_state([it]))
    T = c["trace"]
    I = f"A:cur:it:{it['id']}"
    assert T[f"{I}:accdays"]["value"] == 182
    assert T[f"{I}:yint"]["value"] == pytest.approx(400_000_000 * 0.008 * 182 / 365)
    assert c["results"]["A"]["cur"]["items"][it["id"]]["lender_label"] == "A銀行／本店営業部"


def test_intercompany_elimination_amounts(calc):
    """デモの親子間貸付：元本・当期の利息・未収未払利息が貸し手と借り手で一致し、消去額として集計される"""
    _, c = calc
    T = c["trace"]
    pr = c["notes"]["cur"]["ic_pairs"]
    assert [(p["creditor"], p["debtor"]) for p in pr] == [("P01", "S01")]
    rows = pr[0]["rows"]
    assert T[rows["book"]["a"]]["value"] == T[rows["book"]["l"]]["value"] == 270_000_000
    assert T[rows["acc"]["a"]]["value"] == pytest.approx(270_000_000 * 0.01 * 90 / 365)
    assert T[rows["yint"]["diff"]]["value"] == pytest.approx(0) and T[rows["acc"]["diff"]]["value"] == pytest.approx(0)


def test_intercompany_interest_mismatch_warns(calc):
    s, _ = calc
    st = s.state()
    loan = next(it for it in st["cy"]["S01"]["cur"]["items"] if it["ic"] == "P01")
    loan["terms"]["rate"] = 0.012
    c = compute_all(st)
    ws = [w["text"] for w in c["notes"]["cur"]["warnings"] if w["tab"] == "elim"]
    assert any("当期の利息が一致しません" in w for w in ws) and any("未収・未払（前受・前払）利息が一致しません" in w for w in ws)


# ---- 12. 借入金明細の独立レビューの指摘の再発防止 ----------------------------------------------------------
def test_start_after_last_grid_date():
    """実行日が直前の約定日より後：未払利息・第1回の利息は実行日から日割り（A1）。時価は経過利息を除く（B1）"""
    it = new_item("lt_debt", name="期中実行", book=1_000_000, fv_method="dcf", dr=0.0, maturity="2028-04-30", anchor="2026-04-30",
                  start="2026-02-01", terms={"method": "bullet", "rate": 0.0365, "freq": 6})
    c = compute_all(_state([it], fy="2026-03-31"))
    T = c["trace"]
    I = f"A:cur:it:{it['id']}"
    assert T[f"{I}:accdays"]["value"] == 58 and T[f"{I}:acc"]["value"] == pytest.approx(5_800)
    assert T[f"{I}:yint"]["value"] == pytest.approx(5_800)
    assert T[f"{I}:cf:0:i"]["value"] == pytest.approx(1_000_000 * 0.0365 * 88 / 365)
    assert T[f"{I}:fv"]["value"] == pytest.approx(T[f"{I}:pvsum"]["value"] - T[f"{I}:acc"]["value"])


def test_maturity_shifted_a_few_days_after_grid_date():
    """最終期日が約定日の数日後（休日の調整）でも、回数は増えない（A2）"""
    it = new_item("lt_debt", name="休日調整", book=1_200_000, fv_method="dcf", dr=0.0, maturity="2028-04-03", anchor="2026-09-30",
                  terms={"method": "equal", "rate": 0.02, "freq": 6})
    c = compute_all(_state([it], fy="2026-03-31"))
    T = c["trace"]
    I = f"A:cur:it:{it['id']}"
    r = c["results"]["A"]["cur"]["items"][it["id"]]
    assert [s["date"] for s in r["sched"]] == ["2026-09-30", "2027-03-31", "2027-09-30", "2028-04-03"]
    assert T[f"{I}:cf:0:p"]["value"] == pytest.approx(300_000) and T[f"{I}:bk:y1"]["value"] == pytest.approx(600_000)


def test_ic_code_with_spaces_and_securities_counterpart():
    """相手先コードの前後の空白は無視して消去（A6）。有価証券で保有するグループ会社の社債は利息の照合をしない（A9）"""
    b = new_company("B", "B社", 1)
    loan = new_item("lt_loans", name="B向け", book=600, fv_method="book", maturity="2030-03-31", ic="B ")
    sec = new_item("securities", name="B社債", holding="htm", sec_type="bond", book=20, fv=20, maturity="2030-03-31", ic="B")
    st = _state([loan, sec], extra_cos=[b])
    cyb = new_cy("2027-03-31")
    cyb["items"] = [new_item("lt_debt", name="A借入", book=600, fv_method="book", maturity="2030-03-31", ic="A"),
                    new_item("bonds", name="社債", book=20, maturity="2030-03-31", anchor="2030-03-31", ic="A", fv_method="book",
                             terms={"method": "bullet", "rate": 0.01, "freq": 12})]
    st["cy"]["B"] = {"cur": cyb}
    c = compute_all(st)
    for t in c["notes"]["cur"]["tables"]:
        for r in t["rows"]:
            assert r["key"] not in ("lt_loans", "lt_debt") or r["type"] != "data", (t["title"], r["key"])
    assert not [w for w in c["notes"]["cur"]["warnings"] if w["tab"] == "elim"]


def test_invalid_freq_and_strict_parsing():
    """間隔が範囲外は返済予定を作らず確認事項（A7）。数値・日付は半角の決まった形だけ（PC版・Web版で同じ）"""
    from finnote.calc import d, num
    it = new_item("lt_loans", name="負の間隔", book=100, fv_method="dcf", dr=0.01, maturity="2030-03-31", terms={"method": "equal", "rate": 0.01, "freq": -6})
    c = compute_all(_state([it]))
    assert any("1〜120か月の範囲外" in w["text"] for w in c["results"]["A"]["cur"]["warnings"])
    assert (num("１０００"), num("1_000"), num(" 12.5 "), num("0x10"), num("1e3")) == (None, None, 12.5, None, 1000.0)
    assert (d("20280331"), d("2028/03/31").isoformat(), d("2028-3-31")) == (None, "2028-03-31", None)


def test_package_terms_validation():
    co = new_company("S9", "テスト", 0)
    data = export_package(co, "cur", new_cy("2027-03-31"), new_group(), ["S9"])
    wb = load_workbook(io.BytesIO(data))
    m = wb["明細"]
    rows = [["", "長期借入金（1年内返済予定を含む）", "利率なし", None, None, 100, None, None, None, None, None, None, None, None, None, "2030-03-31", "満期一括", None, 12],
            ["", "長期借入金（1年内返済予定を含む）", "方法なし", None, None, 100, None, None, None, None, None, None, None, None, None, "2030-03-31", None, 1.5, 6],
            ["", "長期借入金（1年内返済予定を含む）", "間隔が誤り", None, None, 100, None, None, None, None, None, None, None, None, None, "2030-03-31", "元金均等", 1, -6]]
    for k, r in enumerate(rows, 2):
        for j, v in enumerate(r, 1):
            m.cell(row=k, column=j, value=v)
    buf = io.BytesIO()
    wb.save(buf)
    p = parse_package(buf.getvalue(), "x.xlsx")
    text = " ".join(p["errors"])
    assert "契約利率が空欄" in text and "返済方法が空欄のため" in text and "1〜12 の整数" in text
    assert p["items"][2]["terms"]["freq"] == 6


# ---- 13. 実際の利息・元利均等・利息の前払い・外貨建ての利息の換算 ----------------------------------------------
def test_annuity_schedule():
    """元利均等：毎回の元利金 A ＝ 残高 × r ÷（1 −（1 ＋ r）^−n）、元本 ＝ A − 利息、元本の合計 ＝ 残高"""
    it = new_item("lt_loans", name="元利均等", book=1_200_000, fv_method="dcf", dr=0.0, maturity="2028-03-31", anchor="2028-03-31",
                  terms={"method": "annuity", "rate": 0.06, "freq": 6})
    c = compute_all(_state([it]))
    T = c["trace"]
    I = f"A:cur:it:{it['id']}"
    r, n = 0.03, 2
    A = 1_200_000 * r / (1 - (1 + r) ** -n)
    assert T[f"{I}:annuity"]["value"] == pytest.approx(A)
    assert T[f"{I}:cf:0:i"]["value"] == pytest.approx(36_000) and T[f"{I}:cf:0:p"]["value"] == pytest.approx(A - 36_000)
    assert T[f"{I}:cf:0:p"]["value"] + T[f"{I}:cf:1:p"]["value"] == pytest.approx(1_200_000)
    assert T[f"{I}:cf:1:amt"]["value"] == pytest.approx(A)
    # 当期の利息：過去の残高は（後の残高 ＋ A）÷（1 ＋ r）でさかのぼる
    b1 = (1_200_000 + A) / 1.03
    b2 = (b1 + A) / 1.03
    want = (b2 * 183 + b1 * 182) * 0.06 / 365
    assert T[f"{I}:yint"]["value"] == pytest.approx(want)


def test_prepaid_interest():
    """利息の前払い：各回には次の期間の利息を払い、期末には翌期分を前払（前受）利息とし、時価に足す"""
    it = new_item("lt_debt", name="前取り", book=100_000_000, fv_method="dcf", dr=0.0, maturity="2027-08-31", anchor="2027-05-31",
                  terms={"method": "bullet", "rate": 0.012, "freq": 3, "prepay": True})
    c = compute_all(_state([it]))
    T = c["trace"]
    I = f"A:cur:it:{it['id']}"
    assert T[f"{I}:accdays"]["value"] == 61
    assert T[f"{I}:acc"]["value"] == pytest.approx(100_000_000 * 0.012 * 61 / 365)
    assert T[f"{I}:cf:0:i"]["value"] == pytest.approx(T[f"{I}:cf:1:pi"]["value"]) and T[f"{I}:cf:1:i"]["value"] == 0
    assert T[f"{I}:fv"]["value"] == pytest.approx(T[f"{I}:pvsum"]["value"] + T[f"{I}:acc"]["value"])
    assert "前払利息" in T[f"{I}:acc"]["label"]


def test_actual_interest_compare_and_override():
    base = dict(book=1_000_000, fv_method="dcf", dr=0.0, maturity="2030-03-31", anchor="2030-03-31", terms={"method": "bullet", "rate": 0.02, "freq": 12})
    a = new_item("lt_debt", name="差あり", yint_actual=21_000, **base)
    b = new_item("lt_debt", name="優先", yint_actual=21_000, yint_override=True, acc_actual=5, acc_override=True, **base)
    c = compute_all(_state([a, b]))
    T = c["trace"]
    ws = " ".join(w["text"] for w in c["results"]["A"]["cur"]["warnings"])
    assert "「差あり」の当期の支払利息：自動計算 20,000.00 と実際（元帳）21,000.00 の差 1,000.00 が許容差（1%）を超えています" in ws and "「優先」の当期" not in ws
    A, B = f"A:cur:it:{a['id']}", f"A:cur:it:{b['id']}"
    assert T[f"{A}:yint"]["value"] == pytest.approx(20_000) and T[f"{A}:yint_cmp"]["value"] == pytest.approx(1_000)
    assert T[f"{B}:yint"]["value"] == 21_000 and T[f"{B}:acc"]["value"] == 5
    assert T[f"{B}:fv"]["value"] == pytest.approx(T[f"{B}:pvsum"]["value"] - 5)


def test_foreign_currency_interest_rates(calc):
    """国内会社の外貨建て：利息は利払日のレート、経過利息・残高は期末レート。在外子会社の利息は期中平均レート"""
    s, c = calc
    T = c["trace"]
    p01 = s.get_cy("P01", "cur")
    usd = next(it for it in p01["items"] if it.get("currency") == "USD")
    I = f"P01:cur:it:{usd['id']}"
    want = (2_500_000 * 122 * 147.80 + 2_250_000 * 184 * 153.40 + 2_000_000 * 59 * 150.25) * 0.048 / 365
    assert T[f"{I}:yint"]["value"] == pytest.approx(want)
    assert T[f"{I}:book_j"]["value"] == pytest.approx(2_000_000 * 150.25)
    assert T[f"{I}:acc_c"]["value"] == pytest.approx(2_000_000 * 0.048 * 59 / 365 * 150.25)
    assert T["P01:cur:tb:lt_debt"]["value"] == pytest.approx(T["P01:cur:acct:lt_debt:book"]["value"])
    s02 = s.get_cy("S02", "cur")
    loan = next(it for it in s02["items"] if it["account"] == "lt_debt")
    J = f"S02:cur:it:{loan['id']}"
    assert T[f"{J}:yint"]["value"] == 298_250 and T[f"{J}:yint_j"]["value"] == pytest.approx(298_250 * 148.60)


def test_missing_payment_date_rate_warns():
    st = _state([new_item("lt_debt", name="ドル", currency="USD", book=1000, fv_method="book", maturity="2030-01-31", anchor="2030-01-31",
                          terms={"method": "bullet", "rate": 0.05, "freq": 6})])
    st["cy"]["A"]["cur"]["fx_rates"] = [{"currency": "USD", "date": "2027-03-31", "rate": 150}]
    c = compute_all(st)
    ws = " ".join(w["text"] for w in c["results"]["A"]["cur"]["warnings"])
    assert "利払日のレート（USD 2026-07-31、USD 2027-01-31）が未入力" in ws
    assert c["results"]["A"]["cur"]["fx_needed"] == [{"currency": "USD", "date": d_} for d_ in ("2026-07-31", "2027-01-31", "2027-03-31")]
