"""先祖返りの検出：デモの入力（docs/引き継ぎ/デモの入力.json）を計算し、引き継ぎ時の正解データと照合する

計算・注記・確認事項の文言・ノードの式を意図して変えたときは、scripts/make_golden.py で正解データを作り直し、
何をなぜ変えたかを docs/改善記録.md に書く（黙って作り直さない）。
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

from finnote.calc import compute_all  # noqa: E402
from make_golden import nodes, summarize  # noqa: E402

G = ROOT / "docs" / "引き継ぎ"


def _load(name):
    return json.loads((G / name).read_text(encoding="utf-8"))


def _res():
    return compute_all(_load("デモの入力.json"))


def _same(a, b, path=""):
    """数値は相対 1e-9（または絶対 1e-6）まで、それ以外は完全一致"""
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
        assert math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-6), f"{path}: {a} ≠ 正解 {b}"
    elif isinstance(a, dict) and isinstance(b, dict):
        assert set(a) == set(b), f"{path}: 項目が違う（余分 {sorted(set(a) - set(b))[:5]}、不足 {sorted(set(b) - set(a))[:5]}）"
        for k in b:
            _same(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list) and isinstance(b, list):
        assert len(a) == len(b), f"{path}: 件数 {len(a)} ≠ 正解 {len(b)}"
        for i, (x, y) in enumerate(zip(a, b)):
            _same(x, y, f"{path}[{i}]")
    else:
        assert a == b, f"{path}: {a!r} ≠ 正解 {b!r}"


def test_notes_and_checks_match_golden():
    _same(json.loads(json.dumps(summarize(_res()), ensure_ascii=False)), _load("正解_注記と確認事項.json"), "注記と確認事項")


def test_all_nodes_match_golden():
    _same(json.loads(json.dumps(nodes(_res()), ensure_ascii=False)), _load("正解_計算ノード.json"), "ノード")


def test_demo_still_produces_golden_input():
    """デモデータ（finnote/demo.py）を変えたら、正解データも作り直す"""
    import tempfile
    from finnote import demo
    from finnote.store import Store
    with tempfile.TemporaryDirectory() as tmp:
        s = Store(Path(tmp) / "d")
        demo.load(s)
        st = json.loads(json.dumps(s.state(), ensure_ascii=False))
        s.db.close()   # Windows では、開いたままのデータベースのファイルを消せないため閉じてから片付ける
    _same(st, _load("デモの入力.json"), "デモの入力")
