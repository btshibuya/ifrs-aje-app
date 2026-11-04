"""計算過程の記録（ブラックボックス化しないためのしくみ）

計算した数値はすべて「ノード」として記録する。ノードは
  - id      : 一意なID（例 "S01:cur:item:abc:gross"）
  - label   : 画面に出す名前
  - value   : 値（円、または率）
  - formula : 計算式。"{0} × {1}" のように refs の番号で参照する
  - refs    : 計算に使ったノードID
  - src     : 入力値の出典（申告書PDFのページ・位置、手入力、連結仕訳の行など）
を持つ。画面ではノードを押すと式と参照元をたどり、最後は申告書PDFの該当箇所を
ハイライト表示する。
"""
from __future__ import annotations

from typing import Any


class Trace:
    def __init__(self) -> None:
        self.nodes: dict[str, dict[str, Any]] = {}

    def add(
        self,
        id: str,
        label: str,
        value: float,
        formula: str | None = None,
        refs: list[str] | tuple[str, ...] = (),
        src: dict | None = None,
        unit: str = "yen",
        kind: str = "calc",
        note: str | None = None,
    ) -> float:
        self.nodes[id] = {
            "id": id,
            "label": label,
            "value": value,
            "formula": formula,
            "refs": [r for r in refs if r],
            "src": src,
            "unit": unit,
            "kind": kind,
            "note": note,
        }
        return value

    def input(self, id: str, label: str, value: float, src: dict | None, unit: str = "yen") -> float:
        """入力値（申告書から取り込んだ値・手入力値）"""
        return self.add(id, label, value, None, (), src or {"type": "manual"}, unit, "input")

    def sum(self, id: str, label: str, ids: list[str], unit: str = "yen", note: str | None = None) -> float:
        ids = [i for i in ids if i in self.nodes]
        total = sum(self.nodes[i]["value"] for i in ids)
        formula = " ＋ ".join("{%d}" % k for k in range(len(ids))) if ids else "0（該当なし）"
        return self.add(id, label, total, formula, ids, unit=unit, note=note)

    def merge(self, other: "Trace") -> None:
        self.nodes.update(other.nodes)

    def get(self, id: str) -> float:
        return self.nodes[id]["value"]
