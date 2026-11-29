"""Web版（claude.ai のページで、PC・iPhone のブラウザだけで動く版）と、単一HTML版（配布用の1ファイル）を組み立てる

使い方： python scripts/build_web.py [出力先フォルダ（既定：web）]
出力：
  <出力先>/index.html        Web版のページ本体（画面・計算エンジン・CSS・ロゴ・デモデータを1つにまとめたもの。外部の読み込みなし）
                              デモの収集パッケージの原本（原本の行の表示・ハッシュ値の確認に使う）もページの中に埋め込む
  <出力先>/preview.html       手元のブラウザで確かめるためのページ（index.html に html・head を付けたもの）
  <出力先>/連結金融商品注記ツール.html
                              単一HTML版（配布用）。ダブルクリックで開くだけで動く（サーバー・インストール・インターネット不要）。
                              Web版と同じ画面・同じ計算に加えて、Excel出力（数式つき）・収集パッケージの出力・原本のダウンロード・
                              バックアップの書き出しと読み込みができる。データはブラウザの IndexedDB に保存する。初めて開いたときは空（PC版と同じ）
  配布/連結金融商品注記ツール.html
                              上の単一HTML版の写し（リポジトリに入れて配る。tests/test_web_export.py で組み立て直したものと同じかを確かめる）

画面のコードは PC版と共通（finnote/static/*.js）。計算は finnote/static/engine/calc.js（calc.py を移したもの。
tests/test_web_parity.py で Python 版と全ノードを照合）。ES modules を、依存の順に1つのスクリプトへまとめる。
"""
from __future__ import annotations

import base64
import json
import re
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "finnote" / "static"
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

import gen_masters_js  # noqa: E402

from finnote import demo  # noqa: E402
from finnote.store import Store  # noqa: E402

# 依存の順（先に読み込まれるものから）
MODULES = ["engine/masters.js", "engine/trace.js", "engine/calc.js", "engine/xlsx.js", "engine/xlsxwrite.js", "engine/export.js",
           "engine/package_out.js", "engine/webapi.js",
           "util.js", "panel.js", "loans.js", "company.js", "sidebar.js", "notes.js", "app.js"]
STANDALONE_NAME = "連結金融商品注記ツール.html"
DIST = ROOT / "配布"

IMPORT_RE = re.compile(r"^import\s+(?:(\*\s+as\s+\w+|\{[^}]*\})\s+from\s+)?'([^']+)'\s*;?\s*$", re.M)
EXPORT_RE = re.compile(r"^export\s+(async\s+function|function|const|let|class)\s+(\w+)", re.M)


def _key(base: str, rel: str) -> str:
    p = (Path(base).parent / rel).as_posix()
    parts: list[str] = []
    for seg in p.split("/"):
        if seg == "..":
            parts.pop()
        elif seg not in (".", ""):
            parts.append(seg)
    return "/".join(parts)


def bundle() -> str:
    names = {m: "__m" + str(i) for i, m in enumerate(MODULES)}
    out = []
    for m in MODULES:
        src = (STATIC / m).read_text(encoding="utf-8")
        exports = [n for _, n in EXPORT_RE.findall(src)]
        head = []

        def imp(mt: re.Match) -> str:
            what, rel = mt.group(1), mt.group(2)
            dep = _key(m, rel)
            if dep not in names:
                raise SystemExit(f"{m}：まとめる対象にないモジュールを読み込んでいます：{rel}")
            if MODULES.index(dep) > MODULES.index(m):
                raise SystemExit(f"{m}：{dep} より前に置いてください（依存の順）")
            if not what:
                return ""
            if what.startswith("*"):
                head.append(f"const {what.split()[-1]} = {names[dep]}")
            else:
                head.append("const " + what.replace(" as ", ": ") + f" = {names[dep]}")
            return ""

        body = IMPORT_RE.sub(imp, src)
        if re.search(r"^import\s", body, re.M):   # 行末のコメントなど、まとめられない import の書き方が残ると、ページが動かない
            raise SystemExit(f"{m}：まとめられない import の書き方があります（1行に1つ、行末にコメントを書かない）")
        body = EXPORT_RE.sub(lambda mt: mt.group(1) + " " + mt.group(2), body)
        if "export " in re.sub(r"//.*|'[^']*'|`[^`]*`", "", body):
            raise SystemExit(f"{m}：まとめられない export の書き方があります")
        out.append(f"// ---- {m} ----\nconst {names[m]} = (() => {{\n" + "\n".join(head) + "\n" + body +
                   f"\nreturn {{ {', '.join(exports)} }}\n}})()\n")
        if m == "engine/webapi.js":
            out.append(f"{names[m]}.install()\n")   # 画面より先に、サーバーの代わり（ブラウザ内の保存）を用意する
    return "\n".join(out)


def demo_db(tmp: Path) -> tuple[dict, dict[int, bytes]]:
    st = Store(tmp / "data")
    demo.load(st)
    state = st.state()
    docs, files = [], {}
    for d in st.docs():
        full = st.doc(d["id"])
        files[d["id"]] = st.doc_bytes(d["id"])
        docs.append({**{k: d[k] for k in ("id", "code", "year", "filename", "sha256", "size", "kind", "uploaded_at")},
                     "extraction": full["extraction"], "b64": base64.b64encode(files[d["id"]]).decode()})
    db = {"group": state["group"], "companies": state["companies"],
          "cy": {code: {y: cy for y, cy in ys.items() if y in ("prior", "cur")} for code, ys in state["cy"].items()},
          "docs": docs, "audit": [], "nextDoc": max([d["id"] for d in docs] + [0]) + 1, "nextAudit": 1}
    return db, files


def head_part() -> str:
    css = (STATIC / "style.css").read_text(encoding="utf-8")   # style.css は丸ごと同じ順で入れる（後ろの段のロゴの色が正）
    return f"""<title>連結金融商品注記ツール</title>
<style>
{css}
:root {{ color-scheme: light; }}
html, body {{ background: var(--bg); }}
</style>
"""


def body_part() -> str:
    logo = "data:image/png;base64," + base64.b64encode((STATIC / "bt-logo.png").read_bytes()).decode()
    return f"""<header class="app-header">
  <a class="brand" href="#/"><img src="{logo}" alt="BUSINESS TRUST" class="brand-logo"><span class="brand-name">連結金融商品注記ツール</span></a>
  <div class="who">入力者 <input id="who" placeholder="名前"></div>
  <button class="menu-btn" id="menuBtn" type="button" aria-controls="sidebar" aria-expanded="false">☰ メニュー</button>
</header>
<div class="layout">
  <nav class="sidebar" id="sidebar"></nav>
  <main id="main"><p style="padding:16px">読み込んでいます…</p></main>
  <aside class="panel" id="panel"></aside>
</div>
"""


META = '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">'


def script_tag(demo_json: str, code: str, standalone: bool) -> str:
    flags = "window.FINNOTE_WEB = true\n" + ("window.FINNOTE_STANDALONE = true\n" if standalone else "")
    script = (flags + "window.FINNOTE_DEMO = " + demo_json + "\n" + code).replace("</script", "<\\/script")
    return f"<script>\n{script}\n</script>\n"


def standalone_html(demo_json: str, code: str) -> str:
    """単一HTML版（配布用）：完全な HTML（文字コードの指定つき。ダブルクリックで開いたときに文字化けしないように）"""
    return ('<!doctype html>\n<html lang="ja">\n<head>\n' + META + "\n" + head_part() + "</head>\n<body>\n" + body_part() +
            script_tag(demo_json, code, standalone=True) + "</body>\n</html>\n")


def build(out: Path) -> None:
    (ROOT / "finnote" / "static" / "engine" / "masters.js").write_text(gen_masters_js.build(), encoding="utf-8")
    out.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp())
    db, files = demo_db(tmp)
    demo_json = json.dumps(db, ensure_ascii=False).replace("</", "<\\/")
    code = bundle()
    html = head_part() + body_part() + script_tag(demo_json, code, standalone=False)
    (out / "index.html").write_text(html, encoding="utf-8")
    (out / "preview.html").write_text('<!doctype html><html lang="ja"><head>' + META + '</head><body>' + html + "</body></html>",
                                      encoding="utf-8")
    solo = standalone_html(demo_json, code)
    (out / STANDALONE_NAME).write_text(solo, encoding="utf-8")
    DIST.mkdir(exist_ok=True)
    (DIST / STANDALONE_NAME).write_text(solo, encoding="utf-8")
    shutil.rmtree(tmp, ignore_errors=True)
    print(f"作成しました：{out / 'index.html'}（Web版・{len(html.encode()) // 1024}KB・原本 {len(files)}件を埋め込み）")
    print(f"作成しました：{DIST / STANDALONE_NAME}（単一HTML版・配布用・{len(solo.encode()) // 1024}KB）")


if __name__ == "__main__":
    build(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "web")
