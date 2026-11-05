"""保存：注記アプリ共通の notekit.store を、税効果のグループ設定の既定値で使う"""
from __future__ import annotations

from notekit.store import Store as _Store

from .models import new_group


class Store(_Store):
    def __init__(self, data_dir) -> None:
        super().__init__(data_dir, new_group)
