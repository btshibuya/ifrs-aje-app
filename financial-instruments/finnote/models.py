"""データの形と既定値（グループ設定・会社・会社×年度）"""
from __future__ import annotations

import uuid

from .masters import DEFAULT_STATUS_TEXT

YEARS = ["prior", "cur"]
YEAR_LABELS = {"prior": "前期", "cur": "当期"}


def new_id() -> str:
    return uuid.uuid4().hex[:10]


def new_group() -> dict:
    return {
        "name": "サンプルホールディングス株式会社",
        "period_names": {"prior": "前連結会計年度（2026年3月31日）", "cur": "当連結会計年度（2027年3月31日）"},
        "unit": "thousand",       # thousand 千円／million 百万円
        "rounding": "floor",      # floor 切捨て／round 四捨五入
        "status_text": dict(DEFAULT_STATUS_TEXT),
        "days_basis": 365,        # 割引計算の年数 ＝ 日数 ÷ 365
        "int_tol_pct": 0.01,      # 利息の照合の許容差（実際の額に対する割合）
        "fy_end": {"prior": "2026-03-31", "cur": "2027-03-31"},   # 会社を追加したときの既定の期末日
    }


def new_company(code: str, name: str, order: int = 0, currency: str = "JPY", is_parent: bool = False) -> dict:
    return {"code": code, "name": name, "order": order, "currency": currency.upper() or "JPY", "is_parent": is_parent}


def new_cy(fy_end: str, currency: str = "JPY") -> dict:
    return {
        "fy_end": fy_end,
        "currency": currency,
        "fx": {"rate": 1.0 if currency == "JPY" else None, "basis": "" if currency == "JPY" else "期末日の為替相場（TTM）"},
        "tb": {},          # 科目キー → 試算表の残高（現地通貨）
        "dr": {},          # 科目キー → 既定の割引率 {"rate": 0.01, "basis": "..."}
        "items": [],       # 金融商品の明細
        "qual": {},        # 定性情報（収集パッケージの回答）
        "src": {},         # 入力値の出典
        "status": {},
    }


def normalize_ids(cy: dict) -> dict:
    """明細IDが空欄・重複の行に新しいIDを振る（二重計上を防ぐ）。保存の入口（store.set_cy）で必ず通す"""
    seen: set = set()
    for it in cy.get("items") or []:
        if not it.get("id") or it["id"] in seen:
            it["id"] = new_id()
        seen.add(it["id"])
    return cy


def new_item(account: str, **kw) -> dict:
    it = {
        "id": new_id(), "account": account, "name": "", "holding": "afs" if account == "securities" else None,
        "sec_type": "stock" if account == "securities" else None,
        "book": None, "fv": None, "cost": None, "redemption": None,
        "fv_method": None, "level": None, "level_reason": "", "unobservable": False,
        "dr": None, "dr_basis": "", "maturity": None, "terms": None, "cf": [], "ic": "", "memo": "",
        "lender": "", "branch": "", "start": None, "anchor": None, "collateral": "",
    }
    it.update(kw)
    return it
