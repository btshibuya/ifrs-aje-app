"""閲覧用のページ（サーバーなしで動く版）を作る。

デモデータ（架空の4社）を入れた状態の画面を、ファイルだけで見られるようにする。
パソコン・スマートフォンのブラウザで、URLを開くだけで確認できる（保存・取込みはできない）。

  python scripts/build_static.py [出力先フォルダ（既定：site）]
"""
from __future__ import annotations

import json
import os
import re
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
    from notekit.webkit import KIT_STATIC

    c = TestClient(appmod.app)
    r = c.post("/api/demo")
    r.raise_for_status()

    if out.exists():
        shutil.rmtree(out)
    data = out / "data"
    (data / "cy").mkdir(parents=True)
    (data / "docs").mkdir(parents=True)

    def save_json(path: Path, url: str):
        res = c.get(url)
        res.raise_for_status()
        path.write_text(json.dumps(res.json(), ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        return res.json()

    for name in ("meta", "calc", "journals"):
        save_json(data / f"{name}.json", f"/api/{name}")
    state = save_json(data / "state.json", "/api/state")
    save_json(data / "audit.json", "/api/audit?limit=300")

    years = [y for y in ("pp", "prior", "cur")]
    for co in state["companies"]:
        for y in years:
            res = c.get(f"/api/cy/{co['code']}/{y}")
            if res.status_code == 200:
                (data / "cy" / f"{co['code']}_{y}.json").write_text(json.dumps(res.json(), ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    docs = c.get("/api/docs").json()
    for d in docs:
        i = d["id"]
        save_json(data / "docs" / f"{i}.json", f"/api/docs/{i}")
        save_json(data / "docs" / f"{i}_verify.json", f"/api/docs/{i}/verify")
        if not d["filename"].lower().endswith(".pdf"):
            continue   # 連結仕訳のExcelなど：ページ画像はない
        (data / "docs" / f"{i}.pdf").write_bytes(c.get(f"/api/docs/{i}/file").content)
        first = save_json(data / "docs" / f"{i}_p1.json", f"/api/docs/{i}/page/1/words")
        for p in range(1, (first.get("pages") or 1) + 1):
            if p > 1:
                save_json(data / "docs" / f"{i}_p{p}.json", f"/api/docs/{i}/page/{p}/words")
            (data / "docs" / f"{i}_p{p}.png").write_bytes(c.get(f"/api/docs/{i}/page/{p}.png?scale=1.6").content)

    # 画面の部品：/kit/ … をファイルの置き場所（kit/）に読み替える
    kit = out / "kit"
    kit.mkdir()
    for f in Path(KIT_STATIC).iterdir():
        if f.suffix in (".js", ".css", ".png"):
            shutil.copy(f, kit / f.name)
    for f in (ROOT / "taxnote" / "static").glob("*.js"):
        (out / f.name).write_text(re.sub(r"(['\"])/kit/", r"\1./kit/", f.read_text(encoding="utf-8")), encoding="utf-8")

    # index.html：公開先が <html><head><body> を付けるので、中身だけを書く（そのままブラウザで開いても動く）
    (out / "index.html").write_text("""<meta charset="utf-8">
<title>連結税効果注記ツール</title>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="description" content="連結税効果注記ツールの閲覧用デモ（架空の4社）">
<link rel="icon" href="kit/bt-logo.png">
<link rel="stylesheet" href="kit/style.css">
<header class="app-header">
  <a class="brand" href="#/"><img src="kit/bt-logo.png" alt="BUSINESS TRUST" class="brand-logo"><span class="brand-name">連結税効果注記ツール</span></a>
  <div class="who">入力者 <input id="who" placeholder="名前"></div>
</header>
<div class="layout">
  <nav class="sidebar" id="sidebar"></nav>
  <main id="main"></main>
  <aside class="panel" id="panel"></aside>
</div>
<script>window.STATIC_DATA_BASE = 'data/'</script>
<script type="module" src="app.js"></script>
""", encoding="utf-8")

    n = sum(1 for p in out.rglob("*") if p.is_file())
    size = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
    print(f"作成しました：{out}（{n}ファイル、{size/1e6:.1f}MB）")


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "site")
