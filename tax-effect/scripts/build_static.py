"""閲覧用のページ（サーバーなしで動く版）を作る。

デモデータ（架空の4社）を入れた状態の画面を、ファイルだけで見られるようにする。
パソコン・スマートフォンのブラウザで開くだけで確認できる（保存・取込みはできない）。

  python scripts/build_static.py [出力先フォルダ（既定：site）]
    → site/（URL で公開する版）と、site/連結税効果注記_閲覧用デモ.html（1つのファイルの版）
"""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def main(out: Path) -> None:
    os.environ["TAXNOTE_DATA"] = tempfile.mkdtemp(prefix="taxnote_static_")
    from fastapi.testclient import TestClient

    from taxnote import app as appmod   # 共通部品（notekit）の場所もここで通る
    from taxnote import viewer

    c = TestClient(appmod.app)
    c.post("/api/demo").raise_for_status()
    files = viewer.collect(c)
    if out.exists():
        shutil.rmtree(out)
    viewer.write_site(out, files, demo=True)
    n = sum(1 for p in out.rglob("*") if p.is_file())
    print(f"URL で公開する版：{out}（{n}ファイル）")
    single = out / "連結税効果注記_閲覧用デモ.html"
    single.write_text(viewer.single_html(files, demo=True), encoding="utf-8")
    print(f"1つのファイルの版：{single}（{single.stat().st_size/1e6:.1f}MB）")


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "site")
