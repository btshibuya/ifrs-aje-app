"""デモデータ（架空の2社）"""
from __future__ import annotations

from .models import new_company, new_cy, new_group, new_id

COMPANIES = [new_company("P00", "サンプル親会社", is_parent=True), new_company("S01", "サンプル子会社", order=1)]


def _loan(lender, account, payments):
    return {"id": new_id(), "lender": lender, "account": account,
            "schedule": [{"date": d, "amount": a} for d, a in payments]}


def _annual(start_year, n, amount, month_day="09-30"):
    return [(f"{start_year + k}-{month_day}", amount) for k in range(n)]


def load(store) -> None:
    store.reset()
    store.set_kv("group", {**new_group(), "name": "サンプルグループ（デモ）"}, "デモ")
    store.set_kv("companies", COMPANIES, "デモ")
    data = {
        ("P00", "cur"): ([_loan("A銀行", "長期借入金", _annual(2027, 6, 100_000_000)), _loan("B銀行", "短期借入金", [("2027-06-30", 300_000_000)]),
                          _loan("第3回無担保社債", "社債", [("2031-12-20", 1_000_000_000)])],
                         {"長期借入金": 600_000_000, "短期借入金": 300_000_000, "社債": 1_000_000_000}),
        ("P00", "prior"): ([_loan("A銀行", "長期借入金", _annual(2026, 7, 100_000_000)), _loan("B銀行", "短期借入金", [("2026-06-30", 250_000_000)]),
                            _loan("第3回無担保社債", "社債", [("2031-12-20", 1_000_000_000)])],
                           {"長期借入金": 700_000_000, "短期借入金": 250_000_000, "社債": 1_000_000_000}),
        ("S01", "cur"): ([_loan("C銀行", "長期借入金", _annual(2028, 3, 40_000_000, "03-31")), _loan("リース会社", "リース債務", _annual(2027, 4, 5_000_000, "12-31"))],
                         {"長期借入金": 120_000_000, "リース債務": 20_000_000}),
        ("S01", "prior"): ([_loan("C銀行", "長期借入金", _annual(2027, 4, 40_000_000, "03-31")), _loan("リース会社", "リース債務", _annual(2026, 5, 5_000_000, "12-31"))],
                           {"長期借入金": 160_000_000, "リース債務": 25_000_000}),
    }
    for (code, year), (loans, bs) in data.items():
        cy = new_cy("2027-03-31" if year == "cur" else "2026-03-31")
        cy["loans"], cy["bs"] = loans, bs
        store.set_cy(code, year, cy, "デモ", "create")
