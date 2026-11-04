"""データの形（会社・会社×年度・グループ設定）と既定値"""
from __future__ import annotations

import copy
import uuid

from .classify import DEFAULT_INPUT as CLASS_DEFAULT
from .rates import PRESETS
from .taxlaw import default_profile

YEARS = ("prior", "cur")          # 注記に出す年度
ALL_YEARS = ("pp", "prior", "cur")  # 入力できる年度（前々期は期首残高・会社区分の履歴の計算用）
YEAR_LABELS = {"pp": "前々期", "prior": "前期", "cur": "当期"}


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
        "profile": {**default_profile(), "mode": "auto",
                    "jurisdictions": [{"code": "TOKYO23" if preset.startswith("tokyo") else "STD", "ratio": 1.0}],
                    "small_corp": preset == "std_small", "gaikei": preset != "std_small"},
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
        "tsg_class": {"pp": None, "prior": None, "cur": None},  # 通算グループの会社区分（国税）
        "journal_columns": None,       # 連結仕訳の列名（None は既定）
        "omit_threshold": 0.05,        # 税率差異の注記を省略できる差（法定実効税率の5%）
        "note_materiality": 0.0,       # この割合（繰延税金資産小計・負債合計に対する）未満の行を「その他」にまとめる。0はまとめない
        "rounding_adjust": False,      # True：各行を小計に合わせて端数調整（最も大きい行で調整）
    }
