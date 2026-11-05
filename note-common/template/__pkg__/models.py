"""データの形と既定値"""
from __future__ import annotations

import uuid

YEARS = ("prior", "cur")
BUCKETS = ["1年以内", "1年超2年以内", "2年超3年以内", "3年超4年以内", "4年超5年以内", "5年超"]


def new_id() -> str:
    return uuid.uuid4().hex[:10]


def new_group() -> dict:
    return {"name": "サンプルグループ", "unit": "thousand", "rounding": "floor",
            "labels": {"prior": "前連結会計年度", "cur": "当連結会計年度"},
            "period_names": {"prior": "2026年3月期", "cur": "2027年3月期"}}


def new_company(code: str, name: str, **kw) -> dict:
    return {"code": code, "name": name, "is_parent": False, "order": 0, **kw}


def new_cy(fy_end: str) -> dict:
    """会社×年度。loans：借入金などの契約（返済予定）、bs：試算表の残高（照合用）"""
    return {"fy_end": fy_end, "loans": [], "bs": {}, "src": {}, "status": {"reviewed": False}}
