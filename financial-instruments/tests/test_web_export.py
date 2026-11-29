"""単一HTML版（JavaScript）の Excel 出力・収集パッケージの出力が、PC版（Python・openpyxl）とセルごとに同じであることを確かめる

照合すること：シートの並び、全セルの値（数式は式の文字）・表示形式・太字・文字の大きさ・文字の色・塗り・折り返し・配置、
列幅、行の高さ、見出しの固定、フィルター、入力規則（▼の選択肢）。
あわせて、ZIP（日本語のファイル名）・収集パッケージの読み戻し・配布用の単一HTMLが組み立て直したものと同じかを確かめる。
Excel の数式を LibreOffice で再計算した値が画面の値と一致するかは scripts/check_excel.py（PC版・単一HTML版の両方）で確かめる。
"""
from __future__ import annotations

import copy
import io
import json
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

import pytest

from finnote import demo
from finnote.calc import compute_all
from finnote.excel_export import export_xlsx
from finnote.models import new_cy
from finnote.package import export_package, parse_package
from finnote.rollover import roll_forward
from finnote.store import Store

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from xlsx_compare import compare_books  # noqa: E402
pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="node がないため単一HTML版の照合を省略")


def run_js(jobs: list[dict]) -> None:
    r = subprocess.run(["node", str(ROOT / "scripts" / "run_js_export.mjs")], input=json.dumps(jobs, ensure_ascii=False),
                       capture_output=True, text=True, encoding="utf-8", timeout=300)
    assert r.returncode == 0, r.stderr


def _states(tmp_path) -> dict[str, dict]:
    from check_excel import add_edge_cases
    s = Store(tmp_path / "a")
    demo.load(s)
    out = {"デモ": s.state()}
    out["百万円・四捨五入・360日"] = copy.deepcopy(out["デモ"])
    out["百万円・四捨五入・360日"]["group"].update(unit="million", rounding="round", days_basis=360)
    s2 = Store(tmp_path / "b")
    demo.load(s2)
    add_edge_cases(s2)
    out["境界ケース"] = s2.state()
    s3 = Store(tmp_path / "c")
    demo.load(s3)
    roll_forward(s3)
    out["年度繰越の後"] = s3.state()
    for st in (s, s2, s3):
        st.db.close()
    out["端数・特殊文字・数字の会社コード"] = _tricky(out["境界ケース"])
    return out


def _tricky(base: dict) -> dict:
    """PC版と食い違いやすい入力：小数第3位がちょうど5の金額（丸め）、「=」「#N/A」・記号で始まる銘柄・借入先・会社名、
    数字だけで並びが昇順でない会社コード、会社が多く▼の選択肢が Excel の上限（255字）を超える場合"""
    st = copy.deepcopy(base)
    m = {"P01": "300", "S01": "100", "S02": "200", "E01": "900"}
    for c in st["companies"]:
        c["code"] = m.get(c["code"], c["code"])
    st["companies"][1]["name"] = "=子会社（要確認）"
    st["cy"] = {m.get(k, k): v for k, v in st["cy"].items()}
    names = iter(["=要確認", "#N/A", "A&B <x> \"q\"", "😀株式𠮷", "  前後に空白  ", "改行\nあり"])
    tie = iter([(1234.565, 2.675), (1.015, 0.005), (0.125, 999.995)])
    for ys in st["cy"].values():
        for cy in ys.values():
            for it in cy.get("items") or []:
                if it.get("ic") in m:
                    it["ic"] = m[it["ic"]]
                if it["account"] in ("lt_debt", "lt_loans", "bonds") and it.get("terms"):
                    nm = next(names, None)
                    if nm:
                        it["name"], it["lender"], it["branch"] = nm, "=" + nm, "#N/A"
                    t = next(tie, None)
                    if t:
                        it["yint_actual"], it["acc_actual"], it["yint_override"], it["acc_override"] = t[0], t[1], True, True
    st["group"]["period_names"] = {"prior": "=前期", "cur": "当期"}
    st["group"]["status_text"] = {**(st["group"].get("status_text") or {}), "policy": "=方針（要確認）"}
    st["companies"] += [{"code": f"D{n:03d}", "name": f"休眠会社{n}", "order": 10 + n, "currency": "JPY", "is_parent": False} for n in range(70)]
    return st


def test_excel_export_matches_python(tmp_path):
    states = _states(tmp_path)
    jobs = [{"kind": "export", "state": st, "out": str(tmp_path / f"js_{i}.xlsx")} for i, st in enumerate(states.values())]
    run_js(jobs)
    errs = []
    for (label, st), job in zip(states.items(), jobs):
        py = export_xlsx(st, compute_all(st))
        e = compare_books(py, Path(job["out"]).read_bytes())
        errs += [f"[{label}] {x}" for x in e[:15]]
    assert not errs, "\n".join(errs[:60])


def test_user_text_is_not_formula(tmp_path):
    """利用者が入力した「=」「#N/A」で始まる文字は、PC版・単一HTML版とも数式・エラー値ではなく文字として書く（照合だけでなく、両方の正しさも確かめる）"""
    from openpyxl import load_workbook
    st = _states(tmp_path)["端数・特殊文字・数字の会社コード"]
    out = tmp_path / "js.xlsx"
    run_js([{"kind": "export", "state": st, "out": str(out)}])
    for data in (export_xlsx(st, compute_all(st)), out.read_bytes()):
        wb = load_workbook(io.BytesIO(data))
        found = [(ws.title, c.coordinate, c.data_type) for ws in wb for row in ws.iter_rows() for c in row if c.value in ("=要確認", "#N/A", "==要確認")]
        assert found and all(t == "s" for _, _, t in found), found[:5]
        assert any(c.data_type == "f" for c in wb["明細"]["T"][1:]), "計上額（円）の数式が数式のままであること"
        # 小数第3位がちょうど5の額の丸め（Python と同じく2進の値で偶数丸め）
        texts = [c.value for row in wb["借入金・貸付金の明細"].iter_rows() for c in row if isinstance(c.value, str) and c.value.startswith(("実際 ", "自動 "))]
        assert "実際 1,234.57" in texts and "実際 1.01" in texts and "実際 2.67" in texts and "実際 0.01" in texts, texts


def test_amount_text_matches_python(tmp_path):
    """金額の文字（確認事項・利息の採用額）：Python の f"{x:,.2f}"・f"{x:,.0f}" と JS が同じ"""
    import random
    rnd = random.Random(0)
    vals = [1.015, 2.675, 1234.565, 0.005, 0.125, 0.375, 0.625, 0.875, -1.015, -0.001, -0.0, 0.0, 999.995, 2.5, 3.5, -2.5, 1e15 + 0.5,
            123456789.995, 0.045, 1e20, -987654.3215]
    vals += [round(rnd.uniform(-1e7, 1e7), rnd.randint(0, 4)) for _ in range(3000)] + [rnd.randint(-10**6, 10**6) / 8 for _ in range(500)]
    out = tmp_path / "fmt.json"
    run_js([{"kind": "format", "values": vals, "out": str(out)}])
    got = json.loads(out.read_text(encoding="utf-8"))
    bad = [(x, g, (f"{x:,.2f}", f"{x:,.0f}")) for x, g in zip(vals, got) if tuple(g) != (f"{x:,.2f}", f"{x:,.0f}")]
    assert not bad, bad[:10]


def _blank(cy: dict, co: dict) -> dict:   # app.py の /api/package/...?blank=true と同じ
    return {**new_cy(cy.get("fy_end"), cy.get("currency") or co.get("currency", "JPY")), "items": [
        {**it, "book": None, "fv": None, "redemption": None, "cf": []} for it in cy.get("items") or []], "dr": cy.get("dr") or {}}


def test_package_export_matches_python(tmp_path):
    states = _states(tmp_path)
    jobs, cases = [], []
    for label in ("デモ", "境界ケース", "年度繰越の後", "端数・特殊文字・数字の会社コード"):
        st = states[label]
        codes = [c["code"] for c in st["companies"]]
        for co in st["companies"]:
            for y in ("prior", "cur"):
                if not (st["cy"].get(co["code"]) or {}).get(y):
                    continue
                for blank in (False, True):
                    out = tmp_path / f"pkg_{len(jobs)}.xlsx"
                    jobs.append({"kind": "package", "state": st, "code": co["code"], "year": y, "blank": blank, "out": str(out)})
                    cy = st["cy"][co["code"]][y]
                    py = export_package(co, y, _blank(cy, co) if blank else cy, st["group"], codes)
                    cases.append((f"{label} {co['code']} {y} {'空欄' if blank else '入力内容'}", py, out))
    assert len(cases) >= 30
    run_js(jobs)
    errs = []
    for label, py, out in cases:
        js = out.read_bytes()
        errs += [f"[{label}] {x}" for x in compare_books(py, js)[:10]]
        # 読み戻し：単一HTML版で出力した収集パッケージを PC版の取込みで読んでも、PC版で出力したものと同じ内容になる
        a, b = parse_package(py, "x.xlsx"), parse_package(js, "x.xlsx")
        if a != b:
            errs.append(f"[{label}] 取込みの結果が違う")
    assert not errs, "\n".join(errs[:60])


def test_zip_with_japanese_names(tmp_path):
    f1, f2 = tmp_path / "a.bin", tmp_path / "b.bin"
    f1.write_bytes(b"x" * 5000)
    f2.write_bytes(bytes(range(256)) * 3)
    out = tmp_path / "z.zip"
    run_js([{"kind": "zip", "files": [{"name": "収集パッケージ_S01_国内子会社_当期.xlsx", "path": str(f1)},
                                      {"name": "収集パッケージ_S02_US Sub_当期.xlsx", "path": str(f2)}], "out": str(out)}])
    with zipfile.ZipFile(out) as z:
        assert z.testzip() is None
        assert z.namelist() == ["収集パッケージ_S01_国内子会社_当期.xlsx", "収集パッケージ_S02_US Sub_当期.xlsx"]
        assert z.read(z.namelist()[0]) == f1.read_bytes()
        assert z.read(z.namelist()[1]) == f2.read_bytes()


def test_distributed_html_is_up_to_date():
    """配布/ の単一HTMLが、今の画面・計算のコードから組み立てたものと同じこと（組み立て直し忘れの検出）"""
    import build_web
    dist = (build_web.DIST / build_web.STANDALONE_NAME).read_text(encoding="utf-8")
    m = re.search(r"^window\.FINNOTE_DEMO = (.*)$", dist, flags=re.M)
    assert m, "デモデータの行がありません"
    actual = dist[:m.start(1)] + "__DEMO__" + dist[m.end(1):]
    expected = build_web.standalone_html("__DEMO__", build_web.bundle())
    assert actual == expected, "配布/連結金融商品注記ツール.html が古いままです。python scripts/build_web.py で組み立て直してください"
    assert "window.FINNOTE_STANDALONE = true" in dist and '<meta charset="utf-8">' in dist
    assert not re.search(r"<script[^>]+src=|<link[^>]+href=\"http", dist), "外部の部品を読み込んでいます"
    js = Path(tempfile.mkdtemp()) / "solo.js"   # スクリプトがブラウザで読めること（文法の誤りがない）
    js.write_text(dist.split("<script>", 1)[1].rsplit("</script>", 1)[0], encoding="utf-8")
    r = subprocess.run(["node", "--check", str(js)], capture_output=True, text=True, encoding="utf-8")
    assert r.returncode == 0, r.stderr
    # 埋め込んだデモは、正解データの入力（デモの入力.json）と同じ
    db = json.loads(m.group(1).replace("<\\/", "</"))
    golden = json.loads((ROOT / "docs" / "引き継ぎ" / "デモの入力.json").read_text(encoding="utf-8"))
    assert db["group"] == golden["group"] and db["companies"] == golden["companies"]
    assert db["cy"] == {c: {y: v for y, v in ys.items() if y in ("prior", "cur")} for c, ys in golden["cy"].items()}
