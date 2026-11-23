"""閲覧用のページ（サーバーなしで見られる版）を作る部品。

- write_site：ファイルを並べたフォルダ（URLで公開する版）
- single_html：すべてを1つのHTMLに入れたもの（メールで渡せる版）

どちらも、画面の JavaScript は同じものを使い、API の代わりに保存したデータを読む
（notekit/static/util.js の STATIC_DATA_BASE / STATIC_FILES）。
"""
from __future__ import annotations

import base64
import json
import re
from pathlib import Path

KIT_STATIC = Path(__file__).resolve().parent / "static"

_IMPORT = re.compile(r"^import\s+(?:\{([^}]*)\}\s+from\s+)?['\"]([^'\"]+)['\"]\s*;?\s*$", re.M)
_EXPORT_DECL = re.compile(r"^export\s+((?:async\s+)?function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)", re.M)
_EXPORT_LIST = re.compile(r"^export\s*\{([^}]*)\}\s*;?\s*$", re.M)


def _key(spec: str, importer: str) -> str:
    """'/kit/util.js'・'./util.js' などを部品の名前（kit/util・app/company）にそろえる（'./' は読み込む側と同じ場所）"""
    name = spec.rsplit("/", 1)[-1].removesuffix(".js")
    if spec.startswith("./"):
        return importer.split("/")[0] + "/" + name
    return ("kit/" if "kit/" in spec else "app/") + name


def bundle_js(modules: dict[str, str], entry: str) -> str:
    """ES モジュール（import / export）をつないで、1つのスクリプトにする。

    modules：{ 'kit/util': ソース, 'app/app': ソース, … }。各モジュールは関数の中に入れるので、名前は重ならない。
    import は「{ a, b as c }」の形と「import 'x'」だけを扱う（このアプリで使っている形）。
    """
    deps: dict[str, list[tuple[str, str]]] = {}
    bodies: dict[str, str] = {}
    exports: dict[str, list[str]] = {}
    for key, src in modules.items():
        own = []
        names = [m.group(2) for m in _EXPORT_DECL.finditer(src)]
        for m in _EXPORT_LIST.finditer(src):
            names += [n.strip().split(" as ")[-1].strip() for n in m.group(1).split(",") if n.strip()]
        for m in _IMPORT.finditer(src):
            own.append((_key(m.group(2), key), m.group(1) or ""))
        body = _IMPORT.sub("", src)
        body = _EXPORT_LIST.sub("", body)
        body = _EXPORT_DECL.sub(lambda m: f"{m.group(1)} {m.group(2)}", body)
        if re.search(r"^\s*(import|export)\b", body, re.M):
            raise ValueError(f"{key}：つなげない import / export の書き方があります")
        deps[key], bodies[key], exports[key] = own, body, sorted(set(names))

    order: list[str] = []

    def visit(k: str, path: tuple = ()):
        if k in order:
            return
        if k in path:
            raise ValueError("モジュールが循環しています：" + " → ".join(path + (k,)))
        if k not in modules:
            raise ValueError(f"見つからないモジュール：{k}")
        for d, _ in deps[k]:
            visit(d, path + (k,))
        order.append(k)

    visit(entry)
    out = ["const __M = {};"]
    for k in order:
        head = []
        for d, names in deps[k]:
            if names.strip():
                parts = [n.strip().replace(" as ", ": ") for n in names.split(",") if n.strip()]
                head.append(f"const {{ {', '.join(parts)} }} = __M[{json.dumps(d)}];")
        ret = ", ".join(exports[k])
        out.append(f"__M[{json.dumps(k)}] = (() => {{\n" + "\n".join(head) + f"\n{bodies[k]}\nreturn {{ {ret} }};\n}})();")
    return "\n".join(out)


def _script_json(obj) -> str:
    # </script> で終わらないように
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")


def _data_url(path: str, b: bytes) -> str:
    mime = {"png": "image/png", "pdf": "application/pdf", "jpg": "image/jpeg"}.get(path.rsplit(".", 1)[-1], "application/octet-stream")
    return f"data:{mime};base64," + base64.b64encode(b).decode()


def _body(title: str, kit_prefix: str) -> str:
    return f"""<header class="app-header">
  <a class="brand" href="#/"><img src="{kit_prefix}bt-logo.png" alt="BUSINESS TRUST" class="brand-logo"><span class="brand-name">{title}</span></a>
  <div class="who">入力者 <input id="who" placeholder="名前"></div>
</header>
<div class="layout">
  <nav class="sidebar" id="sidebar"></nav>
  <main id="main"></main>
  <aside class="panel" id="panel"></aside>
</div>
"""


def write_site(out: Path, files: dict[str, object], app_static: Path, title: str, banner: str) -> None:
    """URL で公開する版：index.html と、データ（data/…）・画面の部品（kit/…）のファイル。
    index.html は <html><head><body> を書かない（公開先が付ける。そのままブラウザで開いても動く）"""
    out.mkdir(parents=True, exist_ok=True)
    for path, v in files.items():
        f = out / path
        f.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(v, bytes):
            f.write_bytes(v)
        else:
            f.write_text(json.dumps(v, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    kit = out / "kit"
    kit.mkdir(exist_ok=True)
    for f in KIT_STATIC.iterdir():
        if f.suffix in (".js", ".css", ".png"):
            (kit / f.name).write_bytes(f.read_bytes())
    for f in app_static.glob("*.js"):
        (out / f.name).write_text(re.sub(r"(['\"])/kit/", r"\1./kit/", f.read_text(encoding="utf-8")), encoding="utf-8")
    (out / "index.html").write_text(f"""<meta charset="utf-8">
<title>{title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="icon" href="kit/bt-logo.png">
<link rel="stylesheet" href="kit/style.css">
{_body(title, "kit/")}<script>window.STATIC_DATA_BASE = 'data/'; window.STATIC_BANNER = {_script_json(banner)}</script>
<script type="module" src="app.js"></script>
""", encoding="utf-8")


def single_html(files: dict[str, object], app_static: Path, title: str, banner: str, entry: str = "app") -> str:
    """すべて（画面・データ・申告書の画像）を1つのHTMLに入れる。ブラウザで開くだけで見られる"""
    modules = {f"kit/{f.stem}": f.read_text(encoding="utf-8") for f in KIT_STATIC.glob("*.js")}
    modules |= {f"app/{f.stem}": f.read_text(encoding="utf-8") for f in app_static.glob("*.js")}
    js = bundle_js(modules, f"app/{entry}")
    css = (KIT_STATIC / "style.css").read_text(encoding="utf-8")
    logo = _data_url("logo.png", (KIT_STATIC / "bt-logo.png").read_bytes())
    data = {p: (_data_url(p, v) if isinstance(v, bytes) else v) for p, v in files.items() if not p.endswith(".pdf")}
    return f"""<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>{title}（閲覧用）</title>
<link rel="icon" href="{logo}">
<style>{css}</style>
</head>
<body>
{_body(title, "").replace('src="bt-logo.png"', f'src="{logo}"')}<script type="application/json" id="static-files">{_script_json(data)}</script>
<script>window.STATIC_FILES = JSON.parse(document.getElementById('static-files').textContent); window.STATIC_BANNER = {_script_json(banner)}</script>
<script type="module">
{js.replace("</script", "<\\/script")}
</script>
</body>
</html>
"""
