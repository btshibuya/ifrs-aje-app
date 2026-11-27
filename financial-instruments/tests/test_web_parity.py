"""Web版（claude.ai のページで動く JavaScript の計算エンジン）と Python 版の計算が一致することを確かめる

同じ状態を両方で計算し、全ノードの値・式・参照先・出典・単位、注記の表・確認事項・集計用の明細を照合する。
Web版の計算エンジン：finnote/static/engine/calc.js（calc.py を移したもの）
"""
from __future__ import annotations

import copy
import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from finnote import demo
from finnote.calc import compute_all
from finnote.models import new_company, new_cy, new_item
from finnote.rollover import roll_forward
from finnote.store import Store

ROOT = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="node がないため Web版の照合を省略")


def run_js(state: dict) -> dict:
    r = subprocess.run(["node", str(ROOT / "scripts" / "run_js_engine.mjs")], input=json.dumps(state, ensure_ascii=False),
                       capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def close(a, b) -> bool:
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return math.isclose(a, b, rel_tol=1e-12, abs_tol=1e-9)
    return a == b


def compare(py: dict, js: dict) -> list[str]:
    errs = []
    P, J = py["trace"], js["trace"]
    if set(P) != set(J):
        errs.append(f"ノードの集合が違う：Pythonだけ {sorted(set(P) - set(J))[:5]}／JSだけ {sorted(set(J) - set(P))[:5]}")
    for k in set(P) & set(J):
        p, j = P[k], J[k]
        for f in ("label", "formula", "refs", "unit", "kind", "note", "src"):
            if p.get(f) != j.get(f):
                errs.append(f"{k} {f}：{p.get(f)!r} ≠ {j.get(f)!r}")
        if not close(p["value"], j["value"]):
            errs.append(f"{k} value：{p['value']!r} ≠ {j['value']!r}")
    for y in ("prior", "cur"):
        pn, jn = py["notes"][y], js["notes"][y]
        for key in ("warnings", "techniques", "level3", "omitted", "ic_pairs"):
            if pn[key] != jn[key]:
                errs.append(f"{y} {key} が違う：{pn[key]} ≠ {jn[key]}")
        for pt, jt in zip(pn["tables"], jn["tables"]):
            pr = [(r["key"], r["type"], {c: (v["id"], v["shown"], v["excel"]) for c, v in r["cells"].items()}) for r in pt["rows"]]
            jr = [(r["key"], r["type"], {c: (v["id"], v["shown"], v["excel"]) for c, v in r["cells"].items()}) for r in jt["rows"]]
            if pr != jr or pt.get("empty") != jt.get("empty"):
                errs.append(f"{y} 表「{pt['title']}」が違う")
    for kind in ("items", "buckets", "cf"):
        if py["records"][kind] != js["records"][kind]:
            errs.append(f"集計用の明細 {kind} が違う")
    pr = {c: {y: {k: v for k, v in r.items() if k != "items"} | {"items": r["items"]} for y, r in ys.items()} for c, ys in py["results"].items()}
    if json.loads(json.dumps(pr)) != js["results"]:
        errs.append("会社別の結果（results）が違う")
    return errs


def _states(tmp_path) -> dict[str, dict]:
    s = Store(tmp_path / "a")
    demo.load(s)
    out = {"デモ": s.state()}
    out["百万円・四捨五入・360日"] = copy.deepcopy(out["デモ"])
    out["百万円・四捨五入・360日"]["group"].update(unit="million", rounding="round", days_basis=360)
    sys.path.insert(0, str(ROOT / "scripts"))
    from check_excel import add_edge_cases  # noqa: E402
    s2 = Store(tmp_path / "b")
    demo.load(s2)
    add_edge_cases(s2)
    out["境界ケース"] = s2.state()
    s3 = Store(tmp_path / "c")
    demo.load(s3)
    roll_forward(s3)
    out["年度繰越の後"] = s3.state()
    # そのほかの境界：月末・毎月、端数期間、重複ID、期日のないもの、レート空欄、種類空欄、グループ内だけの行
    cy = new_cy("2026-01-30")
    a = new_item("lt_loans", name="毎月", book=1200, fv_method="dcf", dr=0.0, maturity="2026-03-30", terms={"method": "bullet", "rate": 0.12, "freq": 1})
    cy["items"] = [a, {**new_item("lt_loans", name="重複", book=5, fv_method="book"), "id": a["id"]},
                   new_item("securities", name="種類なし", holding="afs", sec_type=None, book=10, cost=None, fv_method="quoted"),
                   new_item("securities", name="非上場", holding="no_market", book=3),
                   new_item("lt_debt", name="期日なし", book=50, fv_method="dcf"),
                   new_item("derivatives", name="デリバ", book=-5, fv=-6, fv_method="manual", level=3),
                   new_item("bonds", name="額面", book=99, redemption=100, fv_method="dcf", dr=0.01, maturity="2027-02-15", terms={"method": "bullet", "rate": 0.02, "freq": 6}),
                   new_item("lt_loans", name="B向け", book=40, fv_method="book", maturity="2030-01-30", ic="B"),
                   new_item("unknown", name="不明", book=1),
                   new_item("lt_loans", name="B向け基準日", book=1200, fv_method="dcf", dr=0.02, maturity="2027-11-15", anchor="2026-11-30",
                            start="2025-12-10", ic="B", terms={"method": "equal", "rate": 0.03, "freq": 3}, lender="無視される", branch="支店"),
                   new_item("st_loans", name="短期", book=100, maturity="2026-07-31", anchor="2026-07-31", start="2025-10-15",
                            terms={"method": "bullet", "rate": 0.01, "freq": 12}, lender="E銀行", branch="新宿支店"),
                   new_item("lt_debt", name="ドル元利均等前払い", currency="usd", book=5000, fv_method="dcf", dr=0.03, maturity="2027-12-15", anchor="2026-12-15",
                            start="2025-06-10", terms={"method": "annuity", "rate": 0.05, "freq": 3, "prepay": True}, yint_actual=70000, acc_actual=1, acc_override=True),
                   new_item("lt_loans", name="ドル貸付", currency="USD", book=800, fv_method="dcf", dr=0.02, maturity="2028-02-29", anchor="2025-08-31",
                            terms={"method": "annuity", "rate": 0.0, "freq": 6}, yint_actual=5, yint_override=True),
                   new_item("lt_debt", name="優先だけ", book=10, fv_method="book", yint_override=True, acc_actual=3)]
    cy["fx_rates"] = [{"currency": "USD", "date": "2026-01-30", "rate": 150}, {"currency": "USD", "date": "2025-09-15", "rate": 140.5},
                      {"currency": "USD", "date": "2025-12-15", "rate": "abc"}]
    cy["tb"] = {"lt_loans": 1000, "afs_reserve": 7}
    cyb = new_cy("2026-01-30", "EUR")
    cyb["fx"]["rate"] = 160.0   # 期中平均レートは未入力（期末レートで換算）
    cyb["items"] = [new_item("lt_debt", name="A借入", book=0.3, fv_method="book", maturity="2030-01-30", ic="A"),
                    new_item("lt_debt", name="A基準日", book=8.0, fv_method="dcf", dr=0.02, maturity="2027-11-15", anchor="2026-11-30",
                             start="2025-12-10", ic="A", terms={"method": "equal", "rate": 0.031, "freq": 3}),
                    new_item("cash", name="cash", book=12.5)]
    out["その他の境界"] = {"group": copy.deepcopy(out["デモ"]["group"]), "companies": [new_company("A", "A社", 0, "JPY", True), new_company("B", "B社", 1, "EUR")],
                       "cy": {"A": {"cur": cy}, "B": {"cur": cyb}}}
    return out


def test_web_engine_matches_python(tmp_path):
    for name, state in _states(tmp_path).items():
        py = json.loads(json.dumps(compute_all(copy.deepcopy(state)), ensure_ascii=False))
        js = run_js(state)
        errs = compare(py, js)
        assert not errs, f"[{name}] 不一致 {len(errs)}件：\n" + "\n".join(errs[:30])


def test_masters_js_in_sync():
    """masters.js は Python のマスタから自動生成したものと同じ（マスタを変えたら scripts/gen_masters_js.py を実行）"""
    sys.path.insert(0, str(ROOT / "scripts"))
    import gen_masters_js  # noqa: E402
    assert (ROOT / "finnote" / "static" / "engine" / "masters.js").read_text(encoding="utf-8") == gen_masters_js.build()


# ---- 収集パッケージの読み取り（Web版の xlsx.js ＝ PC版の openpyxl） ----------------------------------------
def run_js_package(data: bytes, filename: str, tmp_path) -> dict:
    p = tmp_path / "pkg.xlsx"
    p.write_bytes(data)
    r = subprocess.run(["node", str(ROOT / "scripts" / "run_js_package.mjs"), str(p), filename], capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def _mask_ids(p: dict) -> dict:
    """ID が空欄の行は両方とも乱数の ID を振るので、出てきた順の番号に置き換えて比べる"""
    s = json.dumps(p, ensure_ascii=False)
    for k, it in enumerate(p.get("items") or []):
        s = s.replace(it["id"], f"ID{k}")
    return json.loads(s)


def _package_cases():
    import datetime as dt
    import io

    from openpyxl import load_workbook

    from finnote.models import new_group
    from finnote.package import export_package
    cases = {f.name: f.read_bytes() for f in sorted((ROOT / "samples").glob("*.xlsx"))}
    data = export_package(new_company("S9", "テスト", 0), "cur", new_cy("2027-03-31"), new_group(), ["S9", "P01"])
    wb = load_workbook(io.BytesIO(data))
    m = wb["明細"]
    rows = [
        ["", "長期貸付金", "％書式", None, None, 100, None, None, None, "割引計算", None, None, None, 0.015, "根拠", dt.datetime(2030, 3, 31), "満期一括", 0.02, 12, "P01", None,
         "F銀行", "大阪支店", dt.datetime(2024, 4, 1), "2027/9/30", "不動産", "usd", "○", 1234.5, "○", "１００", None],
        ["", "長期貸付金", "文字の％", None, None, "1,000", None, None, None, None, "2", "理由", "○", "1.5％", None, "2031/9/30", "元金均等", "1.2", "6", None, "備考"],
        ["", "長期貸付金", "全角の数字", None, None, "１，０００．５", None, None, None, None, None, None, None, "△１", None, "２０３１／９／３０", "満期一括", "０．５", "１２", None, None],
        ["", "架空の科目", "誤り", None, None, 1],
        ["", "有価証券及び投資有価証券", "種類なし", "その他有価証券", None, 10.5, None, 5],
        ["", "有価証券及び投資有価証券", "非上場", "市場価格のない株式等", None, 3],
        ["", "社債", "誤りいろいろ", None, None, "百万", None, None, None, "謎", 4, None, True, None, None, "2030/13/40", "謎の返済"],
        ["", "差入保証金", "数値の期日", None, None, 300.0, None, None, 250, "帳簿価額", None, None, None, 1.0, None, 46112],
    ]
    for k, r in enumerate(rows, 2):
        for j, v in enumerate(r, 1):
            m.cell(row=k, column=j, value=v)
    m["N2"].number_format = m["R2"].number_format = "0.0%"
    m["P2"].number_format = "yyyy/mm/dd"
    m["N3"].number_format = '0.00"%"'
    cf = wb["返済予定表"]
    cf.append([None, "文字の％", "2028-03-31", 500, 6])
    cf.append([None, "文字の％", dt.datetime(2029, 3, 31), 500.5, None])
    cf["C3"].number_format = "yyyy-mm-dd"
    cf.append([None, "文字の％", None, 500, 6])
    cf.append(["存在しない", None, "2028-03-31", 1, 1])
    b = wb["基本情報"]
    b["B6"], b["B7"], b["B8"], b["B9"], b["B10"] = "usd", 150.5, "TTM", "148.2", "期中平均"
    fr = wb["為替レート"]
    fr.append(["usd", dt.datetime(2026, 9, 30), 149.75, "TTM"])
    fr.append(["EUR", "2027/3/31", "１６１．２", None])
    fr.append(["USD", None, 150, None])
    fr.append(["USD", "2027-01-31", None, None])
    r = wb["割引率"]
    r["C2"] = 0.011
    r["C2"].number_format = "0.00%"
    r["C3"], r["D3"] = "1.3", "根拠の文字"
    t = wb["試算表"]
    t["C2"], t["C3"] = 1000, "2,000.5"
    wb["定性情報"]["C2"] = "回答"
    buf = io.BytesIO()
    wb.save(buf)
    cases["いろいろな記入"] = buf.getvalue()
    cases["壊れたファイル"] = b"not an excel file"
    return cases


def test_web_package_parse_matches_python(tmp_path):
    from finnote.package import parse_package
    for name, data in _package_cases().items():
        py = _mask_ids(json.loads(json.dumps(parse_package(data, name), ensure_ascii=False, default=str)))
        js = _mask_ids(run_js_package(data, name, tmp_path))
        if name == "壊れたファイル":   # 読めないこと（エラーだけを返すこと）が一致すればよい。メッセージの本文は部品ごとに違う
            assert set(py) == set(js) == {"errors"} and len(py["errors"]) == len(js["errors"]) == 1
            continue
        assert py == js, f"[{name}]\nPython: {json.dumps(py, ensure_ascii=False)[:3000]}\nJS:     {json.dumps(js, ensure_ascii=False)[:3000]}"


def test_web_build(tmp_path):
    """Web版を組み立てられ、まとめたスクリプトに文法の誤りがない。デモの原本はハッシュ値どおりに埋め込まれている"""
    import base64
    import hashlib
    import re as _re

    import build_web
    build_web.build(tmp_path)
    html = (tmp_path / "index.html").read_text(encoding="utf-8")
    assert "<html" not in html and "<title>連結金融商品注記ツール</title>" in html
    assert "src=\"http" not in html and "href=\"http" not in html   # 外部の読み込みがない
    script = _re.search(r"<script>\n([\s\S]*)\n</script>", html).group(1)
    (tmp_path / "bundle.js").write_text(script, encoding="utf-8")
    r = subprocess.run(["node", "--check", str(tmp_path / "bundle.js")], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    demo_db = json.loads(_re.search(r"window\.FINNOTE_DEMO = (.*)\n", script).group(1).replace("<\\/", "</"))
    assert len(demo_db["docs"]) == 4
    for d in demo_db["docs"]:
        assert hashlib.sha256(base64.b64decode(d["b64"])).hexdigest() == d["sha256"]
