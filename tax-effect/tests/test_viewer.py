"""閲覧用（サーバーなし）の版と、パソコンのアプリとしての起動"""
import json
import re
import shutil
import subprocess

import pytest

from taxnote import viewer  # 先に読む（共通部品 notekit の場所が通る）
from notekit.viewer import bundle_js  # noqa: E402


def test_bundle_js_keeps_modules_separate(tmp_path):
    mods = {
        "kit/util": "export const S = { n: 1 }\nexport function h(x) { return x + 1 }\nconst local = 1\n",
        "kit/panel": "import { S, h as hh } from './util.js'\nconst local = 2\nexport function p() { return hh(S.n) + local }\nexport { S }\n",
        "app/app": "import { p } from '/kit/panel.js'\nimport '/kit/util.js'\nconst local = 3\nglobalThis.OUT = p() + local\n",
    }
    js = bundle_js(mods, "app/app")
    assert js.index('__M["kit/util"]') < js.index('__M["kit/panel"]') < js.index('__M["app/app"]')
    if shutil.which("node"):
        f = tmp_path / "b.mjs"
        f.write_text(js + "\nconsole.log(globalThis.OUT)\n", encoding="utf-8")
        assert subprocess.run(["node", str(f)], capture_output=True, text=True, check=True).stdout.strip() == "7"   # (1+1)+2+3：各モジュールの local が別々


def test_bundle_js_rejects_cycles():
    with pytest.raises(ValueError):
        bundle_js({"app/a": "import { b } from './b.js'\nexport const a = 1", "app/b": "import { a } from './a.js'\nexport const b = 1"}, "app/a")


@pytest.fixture()
def demo_client(client):
    client.post("/api/demo").raise_for_status()
    return client


def test_export_single_html(demo_client, tmp_path):
    r = demo_client.get("/api/export.html")
    assert r.status_code == 200 and "text/html" in r.headers["content-type"]
    html = r.text
    assert "filename*=UTF-8''" in r.headers["content-disposition"]
    m = re.search(r'<script type="application/json" id="static-files">(.*?)</script>', html, re.S)
    files = json.loads(m.group(1))
    state = demo_client.get("/api/state").json()
    assert files["data/state.json"]["companies"] == state["companies"]
    assert files["data/calc.json"]["trace"].keys() == demo_client.get("/api/calc").json()["trace"].keys()
    pngs = [k for k in files if k.endswith(".png")]
    assert pngs and all(files[k].startswith("data:image/png;base64,") for k in pngs)
    assert not any(k.endswith(".pdf") for k in files)   # 原本PDFは入れない（大きくなるため。ページの画像で確認できる）
    assert 'import ' not in html.split('<script type="module">')[1].split("</script>")[0].split("\n")[1]
    if shutil.which("node"):   # つないだ JavaScript が文法として正しいこと
        js = html.split('<script type="module">')[1].rsplit("</script>", 1)[0]
        p = tmp_path / "bundle.mjs"
        p.write_text(js, encoding="utf-8")
        subprocess.run(["node", "--check", str(p)], check=True)


def test_viewer_collect_covers_every_company_year(demo_client):
    files = viewer.collect(demo_client, png_scale=0.5)
    state = files["data/state.json"]
    for code, years in state["cy_status"].items():
        for y in years:
            assert f"data/cy/{code}_{y}.json" in files


def test_ping_updates_last_seen(client):
    from taxnote.app import LAST_SEEN
    LAST_SEEN["t"] = 0
    assert client.get("/api/ping").json() == {"ok": True}
    assert LAST_SEEN["t"] > 0


def test_desktop_home_dir(monkeypatch, tmp_path):
    from taxnote import desktop
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    d = desktop.home_dir()
    assert d.name == "TaxEffectTool" and d.exists()
