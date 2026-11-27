"""改善案3（増減分析）・4（連結特有の項目）・5（確認・質疑）"""
import copy
import tempfile

import pytest

from taxnote import demo
from taxnote.consol import compute_all
from taxnote.store import Store
from notekit import reviews as rv  # noqa: E402
from notekit.testing import check_formulas, check_refs  # noqa: E402


@pytest.fixture(scope="module")
def demo_state():
    st = Store(tempfile.mkdtemp())
    demo.load(st)
    return st.state()


@pytest.fixture(scope="module")
def calc(demo_state):
    return compute_all(demo_state)


# ---- 4. 連結特有の項目 ---------------------------------------------------------

def test_unrealized_profit_uses_seller_rate(calc):
    T = calc["trace"]
    dta = T["J:cur:Uu1"]
    assert dta["refs"] == ["X:cur:Uu1:base", "S01:cur:rate:current:total"]
    assert dta["value"] == pytest.approx(50_000_000 * T["S01:cur:rate:current:total"]["value"])
    # 法人税等調整額 ＝ −（当期末 − 前期末）
    assert T["J:cur:Uu1:pl"]["value"] == pytest.approx(-(dta["value"] - T["J:prior:Uu1"]["value"]))
    # 注記の内訳「未実現利益」に入る
    row = next(r for r in calc["notes"]["cur"]["breakdown"]["dta_rows"] if r["label"] == "未実現利益")
    assert any(b["node"] == "J:cur:Uu1" for b in row["by"])


def test_unrealized_profit_capped_by_seller_taxable_income(demo_state):
    st = copy.deepcopy(demo_state)
    st["consol_items"]["unrealized"][0]["amounts"]["cur"] = 80_000_000   # S01 の課税所得 53,800,000円 を超える
    c = compute_all(st)
    T = c["trace"]
    assert T["X:cur:Uu1:base"]["value"] == 53_800_000 and T["X:cur:Uu1:base"]["refs"] == ["X:cur:Uu1:cap"]
    assert any("上限" in w["text"] for w in c["notes"]["cur"]["warnings"])


def test_retained_earnings_dtl(calc):
    T = calc["trace"]
    t = T["P00:cur:rate:near:total"]["value"]
    assert T["X:cur:Rr1:dtl"]["value"] == pytest.approx(600_000_000 * (1 - 0.95) * t)
    assert T["J:cur:Rr1:pl"]["value"] == pytest.approx(T["X:cur:Rr1:dtl"]["value"] - T["X:prior:Rr1:dtl"]["value"])
    rec = {r["label"]: r for r in calc["notes"]["cur"]["rec"]["rows"]}
    assert rec["子会社の留保利益"]["amount"] == pytest.approx(T["J:cur:Rr1:pl"]["value"])


def test_duplicate_with_imported_journal_is_warned(demo_state):
    st = copy.deepcopy(demo_state)
    st["journals"] = st["journals"] + [
        {"row": 999, "year": "cur", "no": "", "category": "未実現利益（税効果）", "company": "S01", "account": "繰延税金資産",
         "acct_type": "繰延税金資産", "debit": 100, "credit": 0, "note_item": "未実現利益", "rec_item": "", "memo": ""},
        {"row": 1000, "year": "cur", "no": "", "category": "未実現利益（税効果）", "company": "S01", "account": "法人税等調整額",
         "acct_type": "法人税等調整額", "debit": 0, "credit": 100, "note_item": "", "rec_item": "", "memo": ""}]
    c = compute_all(st)
    assert any("二重" in w["text"] for w in c["notes"]["cur"]["warnings"])


def test_rollforward_shifts_consol_items(tmp_path):
    from taxnote.rollover import roll_forward
    st = Store(tmp_path)
    demo.load(st)
    roll_forward(st)
    ci = st.get_kv("consol_items")
    assert ci["unrealized"][0]["amounts"] == {"pp": 28_000_000, "prior": 50_000_000, "cur": None}
    assert ci["retained"][0]["dividend"]["prior"] == 600_000_000


# ---- 3. 増減分析 -------------------------------------------------------------

def test_movement_ties(calc):
    T = calc["trace"]
    m = calc["notes"]["cur"]["movement"]
    for r in m["rows"]:
        tot = sum(T[r[k]]["value"] for k in ("open", "rate", "journal", "change"))
        assert tot == pytest.approx(T[r["close"]]["value"], abs=1e-6)
    net = m["totals"]["net"]
    assert T[net["close"]]["value"] == pytest.approx(T["C:cur:net"]["value"])
    assert T[net["open"]]["value"] == pytest.approx(T["C:prior:net"]["value"])
    # 純額の増減 ＝ 法人税等調整額 ＋ その他の包括利益（デモでは「その他」は0）
    assert abs(T[m["recon"]["other"]]["value"]) < 1
    # 未実現利益の増減は連結特有の項目の列に入る
    u = next(r for r in m["rows"] if r["key"] == "dta:未実現利益")
    assert T[u["journal"]]["value"] == pytest.approx(T["J:cur:Uu1"]["value"] - T["J:prior:Uu1"]["value"])


def test_movement_rate_change_matches_note3(calc):
    """増減分析の税率変更（純額）＝ 各社の税率変更の影響の合計（注記「税率変更」と同じ）"""
    T = calc["trace"]
    m = calc["notes"]["cur"]["movement"]
    assert T[m["totals"]["net"]["rate"]]["value"] == pytest.approx(T["C:cur:rc_total"]["value"])


def test_new_nodes_are_reproducible(calc):
    T = calc["trace"]
    assert not check_refs(T)
    n, bad = check_formulas(T)
    assert not bad and n > 500


# ---- 5. 確認・質疑 -----------------------------------------------------------

def test_reviews_apply_and_import():
    d = {}
    rv.apply(d, "C:cur:net", "check", "渋谷", label="純額", value=100)
    assert d["C:cur:net"]["checked"]["by"] == "渋谷" and d["C:cur:net"]["checked"]["value"] == 100
    rv.apply(d, "C:cur:net", "comment", "監査人", "根拠は？")
    cid = d["C:cur:net"]["comments"][0]["id"]
    rv.apply(d, "C:cur:net", "resolve", "渋谷", comment_id=cid)
    assert d["C:cur:net"]["comments"][0]["resolved"]
    with pytest.raises(ValueError):
        rv.apply(d, "x", "comment", "a", "  ")
    rv.apply(d, "C:cur:net", "uncheck")
    # 閲覧用HTMLの書き出しを取り込む（同じコメントは2回目に重ねない）
    items = {"C:cur:pbt": {"checked": {"by": "B", "at": "2026-11-27 10:00", "value": 5}, "comments": [{"id": "abc", "by": "B", "at": "2026-11-27 10:01", "text": "OK?"}]}}
    d, n = rv.import_items(d, items)
    assert n == {"comments": 1, "checks": 1, "skipped": 0}
    d, n = rv.import_items(d, items)
    assert n["comments"] == 0 and n["skipped"] == 1
    assert d["C:cur:pbt"]["comments"][0]["source"] == "html"


def test_reviews_api(client):
    client.post("/api/demo").raise_for_status()
    r = client.post("/api/reviews", json={"node": "C:cur:net", "action": "check", "label": "純額", "value": 1, "_who": "渋谷"})
    assert r.status_code == 200 and r.json()["C:cur:net"]["checked"]["by"] == "渋谷"
    assert client.get("/api/state").json()["reviews"]["C:cur:net"]["checked"]
    r = client.post("/api/reviews/import", json={"kind": "notekit-reviews", "by": "監査人", "items": {"C:cur:pbt": {"comments": [{"id": "z1", "text": "質問"}]}}})
    assert r.json()["count"]["comments"] == 1
    assert client.post("/api/reviews/import", json={"kind": "other", "items": {}}).status_code == 400
    assert client.post("/api/reviews", json={"node": "C:cur:net", "action": "bad"}).status_code == 400


def test_consol_items_api(client):
    client.post("/api/demo").raise_for_status()
    body = client.get("/api/state").json()["consol_items"]
    body["unrealized"].append({"seller": "S02", "label": "固定資産", "amounts": {"cur": 10_000_000}})
    r = client.put("/api/consol_items", json=body)
    assert r.status_code == 200 and r.json()["unrealized"][1]["id"] == "u2"
    T = client.get("/api/calc").json()["trace"]
    assert "J:cur:Uu2" in T
