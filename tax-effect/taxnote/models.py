"""データの形（会社・会社×年度・グループ設定）と既定値"""
from __future__ import annotations

import copy
import uuid

from .classify import DEFAULT_INPUT as CLASS_DEFAULT
from .rates import PRESETS

YEARS = ("prior", "cur")
YEAR_LABELS = {"prior": "前期", "cur": "当期"}


def new_id() -> str:
    return uuid.uuid4().hex[:10]


def new_company(code: str, name: str, **kw) -> dict:
    return {
        "code": code, "name": name,
        "is_parent": False,       # 親会社（税率差異の基準になる法定実効税率）
        "tsg": False,             # グループ通算制度の適用
        "large": True,            # 欠損金の控除限度50%（中小法人等以外）
        "foreign": False,         # 在外子会社
        "order": 0,
        **kw,
    }


def new_cy(fy_start: str, fy_end: str, preset: str = "tokyo_large") -> dict:
    r = copy.deepcopy(PRESETS[preset]["rates"])
    return {
        "fy_start": fy_start, "fy_end": fy_end,
        "rates": {"current": copy.deepcopy(r), "near": copy.deepcopy(r), "far": copy.deepcopy(r), "old": {}},
        "rates_old_auto": True,
        "pl": {"pbt": 0, "current_tax": 0, "booked_deferred": None, "per_capita": 0, "tax_credits": 0},
        "taxable_income": 0,
        "perm": [],
        "temp": [],
        "nol": [],
        "classification": copy.deepcopy(CLASS_DEFAULT),
        "recover": {"income": [0, 0, 0, 0, 0], "income_nat": None, "horizon": 5},
        "opening": {"net_dta_pl": None, "va": None},
        "src": {},
        "status": {"pdf": False, "reviewed": False},
    }


def new_group() -> dict:
    return {
        "name": "サンプルグループ",
        "unit": "thousand",            # 注記の単位：thousand（千円）/ million（百万円）
        "rounding": "floor",           # 端数処理：floor（切捨て）/ round（四捨五入）
        "round_etr": True,             # 実効税率を0.01%単位に四捨五入
        "labels": {"prior": "前連結会計年度", "cur": "当連結会計年度"},
        "period_names": {"prior": "2026年3月期", "cur": "2027年3月期"},
        "tsg_class": {"prior": None, "cur": None},  # 通算グループの会社区分（国税）
        "journal_columns": None,       # 連結仕訳の列名（None は既定）
        "omit_threshold": 0.05,        # 税率差異の注記を省略できる差（法定実効税率の5%）
    }
