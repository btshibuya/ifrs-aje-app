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

    def meta(self, id: str, kind: str, base: float, base_id: str | None, base_label: str, rate: float,
             rate_text: str, rate_ids: list[str] | None = None, company: str | None = None) -> None:
        """税率差異の1行の計算過程：税金 ＝ 基礎となる金額 × 税率

        kind: income（課税所得差異：所得の差 × 法定実効税率）／tax（税額差異：税額 × 100%）／
              rate（税率差異：税引前利益 ×（子会社の税率 − 親会社の税率））
        """
        self.nodes[id]["meta"] = {"kind": kind, "base": base, "base_id": base_id, "base_label": base_label,
                                  "rate": rate, "rate_text": rate_text, "rate_ids": rate_ids or [], "company": company}

    def components(self, id: str, sign: int = 1) -> list[tuple[str, int]]:
        """meta を持つノードまで参照をたどって展開する（合計のノードは中身に分ける）"""
        n = self.nodes.get(id)
        if not n:
            return []
        if n.get("meta"):
            return [(id, sign)]
        f = n.get("formula") or ""
        if n["refs"] and all(tok in "{}0123456789 ＋−" for tok in f.replace("（", "").replace("）", "")):
            out = []
            for k, r in enumerate(n["refs"]):
                s = -1 if ("− {%d}" % k) in f or f.startswith("−") else 1
                out += self.components(r, sign * s)
            return out
        return [(id, sign)]

    def merge(self, other: "Trace") -> None:
        self.nodes.update(other.nodes)

    def get(self, id: str) -> float:
        return self.nodes[id]["value"]
