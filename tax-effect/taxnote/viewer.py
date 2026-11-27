"""閲覧用（サーバーなし）のデータを集める：画面が API から読むものを、そのまま保存する。

collect(client) → { 'data/state.json': 中身, 'data/docs/1_p1.png': 画像のバイト列, … }
client は FastAPI の TestClient（このアプリ自身に問い合わせる）。
"""
from __future__ import annotations

from datetime import datetime
from pathlib import Path

from notekit import viewer

STATIC_DIR = Path(__file__).resolve().parent / "static"
TITLE = "連結税効果注記ツール"
YEARS = ("pp", "prior", "cur")


def collect(client, png_scale: float = 1.6) -> dict[str, object]:
    def get(url):
        r = client.get(url)
        r.raise_for_status()
        return r

    files: dict[str, object] = {}
    for name in ("meta", "calc", "journals", "state"):
        files[f"data/{name}.json"] = get(f"/api/{name}").json()
    files["data/audit.json"] = get("/api/audit?limit=300").json()
    for co in files["data/state.json"]["companies"]:
        for y in YEARS:
            r = client.get(f"/api/cy/{co['code']}/{y}")
            if r.status_code == 200:
                files[f"data/cy/{co['code']}_{y}.json"] = r.json()
    for d in get("/api/docs").json():
        i = d["id"]
        files[f"data/docs/{i}.json"] = get(f"/api/docs/{i}").json()
        files[f"data/docs/{i}_verify.json"] = get(f"/api/docs/{i}/verify").json()
        if not d["filename"].lower().endswith(".pdf"):
            continue   # 連結仕訳のExcelなど：ページ画像はない
        files[f"data/docs/{i}.pdf"] = get(f"/api/docs/{i}/file").content
        first = get(f"/api/docs/{i}/page/1/words").json()
        for p in range(1, (first.get("pages") or 1) + 1):
            files[f"data/docs/{i}_p{p}.json"] = first if p == 1 else get(f"/api/docs/{i}/page/{p}/words").json()
            files[f"data/docs/{i}_p{p}.png"] = get(f"/api/docs/{i}/page/{p}.png?scale={png_scale}").content
    return files


def banner(state: dict, demo: bool = False) -> str:
    if demo:
        return "閲覧用のデモ（架空の4社）です。数値を押すと計算過程を確認でき、確認済みの記録や質問も残せます（左のメニュー「確認・質疑」から書き出して返送）。"
    g = (state.get("group") or {}).get("name") or ""
    return f"閲覧用（{g}・{datetime.now():%Y年%m月%d日 %H:%M} 時点のデータ）。数値を押すと計算過程を確認でき、確認済みの記録や質問も残せます（左のメニュー「確認・質疑」から書き出して返送）。"


def write_site(out: Path, files: dict, demo: bool = False) -> None:
    viewer.write_site(out, files, STATIC_DIR, TITLE, banner(files["data/state.json"], demo))


def single_html(files: dict, demo: bool = False) -> str:
    return viewer.single_html(files, STATIC_DIR, TITLE, banner(files["data/state.json"], demo))
