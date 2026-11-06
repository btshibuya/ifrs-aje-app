"""ひな形の試験：検証の共通テスト（式の再計算・参照）と、注記の合計・試算表との一致"""
from __future__ import annotations

import pytest

from {{PKG}} import demo
from {{PKG}}.calc import bucket_of, compute_all
from notekit.store import Store
from notekit.testing import check_formulas, check_refs
from {{PKG}}.models import new_group


@pytest.fixture(scope="module")
def calc(tmp_path_factory):
    st = Store(tmp_path_factory.mktemp("data"), new_group, db_name="{{PKG}}.db")
    demo.load(st)
    return compute_all(st.state())


def test_formulas_and_refs(calc):
    assert not check_refs(calc["trace"])
    checked, bad = check_formulas(calc["trace"])
    assert not bad and checked > 0


def test_buckets():
    assert bucket_of("2027-03-31", "2027-09-30") == 0
    assert bucket_of("2027-03-31", "2028-03-31") == 0
    assert bucket_of("2027-03-31", "2028-04-01") == 1
    assert bucket_of("2027-03-31", "2033-03-31") == 5


def test_note_ties_to_trial_balance(calc):
    T = calc["trace"]
    for y in ("prior", "cur"):
        assert not calc["notes"][y]["warnings"]
        total = sum(T[r["total"]]["value"] for r in calc["notes"][y]["rows"])
        bs = sum(n["value"] for k, n in T.items() if k.endswith(tuple(f":bs:{a}" for a in ("短期借入金", "長期借入金", "社債", "リース債務"))) and f":{y}:" in k)
        assert total == pytest.approx(bs)


def test_unknown_account_is_not_dropped(tmp_path):
    """決まった科目にない科目（例：コマーシャルペーパー）も注記と照合から落ちないこと"""
    st = Store(tmp_path, new_group, db_name="{{PKG}}.db")
    demo.load(st)
    cy = st.get_cy("P00", "cur")
    cy["loans"].append({"id": "cp1", "lender": "CP", "account": "コマーシャルペーパー", "schedule": [{"date": "2027-05-31", "amount": 50_000_000}]})
    cy["bs"]["コマーシャルペーパー"] = 40_000_000
    st.set_cy("P00", "cur", cy)
    c = compute_all(st.state())
    labels = [r["label"] for r in c["notes"]["cur"]["rows"]]
    assert "コマーシャルペーパー" in labels
    texts = " ".join(w["text"] for w in c["notes"]["cur"]["warnings"])
    assert "コマーシャルペーパー" in texts and "違います" in texts
