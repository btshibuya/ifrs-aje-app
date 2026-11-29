"""先祖返りの防止：デモの計算結果が docs/golden/demo_expected.json（正解の数値）と一致すること

ここが落ちたら、まず「意図した仕様の変更か」を確かめる。
  - 意図しない変更（先祖返り・不具合）なら、コードを直す
  - 意図した変更なら、scripts/export_golden.py で正解を作り直し、docs/改善記録.md に理由と変わった数値を書く
"""
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from export_golden import build  # noqa: E402

GOLDEN = json.loads((ROOT / "docs" / "golden" / "demo_expected.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def got():
    return build()[1]


def _cmp(want, have, path, errs):
    if isinstance(want, dict):
        if not isinstance(have, dict):
            errs.append(f"{path}：形が違います（正解 {type(want).__name__}・今回 {type(have).__name__}）")
            return
        for k in set(want) | set(have):
            if k not in have:
                errs.append(f"{path}.{k}：今回の結果にありません（正解 {want[k]!r}）")
            elif k not in want:
                errs.append(f"{path}.{k}：正解にない項目が増えました（今回 {have[k]!r}）")
            else:
                _cmp(want[k], have[k], f"{path}.{k}", errs)
    elif isinstance(want, float) or isinstance(have, float):
        if want is None or have is None or abs(float(want) - float(have)) > max(1e-6, 1e-9 * abs(float(want))):
            errs.append(f"{path}：正解 {want} ・今回 {have}")
    elif want != have:
        errs.append(f"{path}：正解 {want!r} ・今回 {have!r}")


@pytest.mark.parametrize("section", ["rates", "gaikei", "classification", "notes", "auto_lines"])
def test_matches_golden(got, section):
    errs: list[str] = []
    _cmp(GOLDEN[section], got[section], section, errs)
    assert not errs, "正解の数値と違います（先祖返り・意図しない変更のおそれ）：\n" + "\n".join(errs[:40])
