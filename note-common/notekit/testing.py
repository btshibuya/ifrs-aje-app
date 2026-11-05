"""検証のテスト（注記アプリ共通）。アプリの tests から呼ぶ

  check_refs(nodes)      ：参照先のノードがすべて存在すること
  check_formulas(nodes)  ：式の {k} に参照先の値を入れ、＋−×÷（）と「× 100%」だけになる式は計算し直して値と一致すること
"""
from __future__ import annotations

import re


def check_refs(nodes: dict) -> list[tuple[str, str]]:
    return [(k, r) for k, n in nodes.items() for r in n["refs"] if r not in nodes]


def check_formulas(nodes: dict, rel: float = 1e-9, abs_: float = 1e-6) -> tuple[int, list[tuple]]:
    """(確かめた式の数, 合わなかった式のリスト)"""
    checked, bad = 0, []
    for n in nodes.values():
        f = n.get("formula") or ""
        if not n["refs"] or not f:
            continue
        expr = f
        for k in range(len(n["refs"]) - 1, -1, -1):
            expr = expr.replace("{%d}" % k, f"({nodes[n['refs'][k]]['value']!r})")
        expr = (expr.replace("× 100%", "* 1").replace("＋", "+").replace("−", "-").replace("×", "*")
                .replace("÷", "/").replace("（", "(").replace("）", ")"))
        if not re.fullmatch(r"[0-9.+\-*/() e]+", expr):
            continue
        try:
            v = eval(expr)  # noqa: S307  数字と演算子だけの式
        except Exception:
            continue
        if abs(v - n["value"]) > max(abs_, rel * abs(v)):
            bad.append((n["id"], f, expr, v, n["value"]))
        checked += 1
    return checked, bad
