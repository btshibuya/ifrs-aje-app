"""保存：注記アプリ共通の notekit.store を、税効果の設定で使う"""
from __future__ import annotations

from notekit.store import Store as _Store

from .models import new_group


class Store(_Store):
    def __init__(self, data_dir) -> None:
        super().__init__(data_dir, new_group, db_name="taxnote.db")

    def state(self) -> dict:
        # 税効果では連結仕訳も計算に渡す
        return {**super().state(), "journals": (self.get_kv("journals") or {}).get("lines", []),
                "consol_items": self.get_kv("consol_items") or {"unrealized": [], "retained": []}}
