"""連結税効果注記ツール

注記アプリ共通の部品（notekit）は、同じリポジトリの note-common フォルダにある。
pip でインストールされていなければ、そのフォルダを読み込み先に加える。
"""
import sys
from pathlib import Path

try:
    import notekit  # noqa: F401
except ImportError:
    for _p in Path(__file__).resolve().parents:
        if (_p / "note-common" / "notekit").exists():
            sys.path.insert(0, str(_p / "note-common"))
            break
    else:
        raise ImportError("共通部品 note-common が見つかりません。tax-effect フォルダだけをコピーした場合は、"
                          "同じ場所に note-common フォルダもコピーするか、pip install -r requirements.txt を実行してください。")
    import notekit  # noqa: F401
