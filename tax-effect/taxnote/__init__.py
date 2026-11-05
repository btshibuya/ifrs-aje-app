"""連結税効果注記ツール

注記アプリ共通の部品（notekit）は、同じリポジトリの note-common フォルダにある。
pip でインストールされていなければ、そのフォルダを読み込み先に加える。
"""
import sys
from pathlib import Path

try:
    import notekit  # noqa: F401
except ImportError:
    _common = Path(__file__).resolve().parents[2] / "note-common"
    if _common.exists():
        sys.path.insert(0, str(_common))
    import notekit  # noqa: F401
