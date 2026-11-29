"""Excel出力の数式を LibreOffice で再計算し、アプリの計算結果と一致するかを確かめる（検証用スクリプト）

使い方： python scripts/check_excel.py
確かめること
  1. 注記の全セル：Excel の数式（SUMIFS・端数処理・合計・差額）の結果 ＝ アプリの表示額
  2. 明細：円換算（現地通貨 × 期末レート）と時価（割引計算シートの現在価値の合計）＝ アプリのノードの値
  3. 割引計算：割引係数・現在価値 ＝ アプリのノードの値
設定（単位・端数処理）を変えた複数のパターンで確かめる。
PC版（Python・openpyxl）の出力と、単一HTML版（JavaScript・finnote/static/engine/export.js）の出力の両方を確かめる
（単一HTML版は node が必要。計算の答えは Python 版の計算で照合する）。
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from openpyxl import load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from finnote import demo  # noqa: E402
from finnote.calc import compute_all  # noqa: E402
from finnote.excel_export import CF_COLS, ITEM_COLS, export_xlsx  # noqa: E402
from finnote.store import Store  # noqa: E402


def add_edge_cases(st: Store) -> None:
    """境界ケース：端数期間の利息・期末日なし・満期経過・償還予定額つきの社債・グループ内取引だけの行"""
    from finnote.models import new_company, new_cy, new_item
    cos = st.companies() + [new_company("E01", "期末日なしの会社", 9)]
    st.set_kv("companies", cos)
    e = new_cy(None)
    e["items"] = [new_item("lt_debt", name="期末日なし", book=100_000_000, fv_method="dcf", dr=0.05,
                           cf=[{"date": "2029-03-31", "principal": 100_000_000, "interest": 0}])]
    demo._tb(e)   # 試算表も明細に合わせる（付属明細表の貸借対照表との照合が成り立つように）
    st.set_cy("E01", "cur", e)
    cy = st.get_cy("P01", "cur")
    cy["items"] += [new_item("lt_loans", name="端数期間", book=1_000_000, fv_method="dcf", dr=0.02, maturity="2027-06-30",
                             terms={"method": "bullet", "rate": 0.12, "freq": 12}),
                    new_item("bonds", name="額面つき社債", book=990_000, redemption=1_000_000, fv_method="dcf", dr=0.01,
                             maturity="2030-03-31", terms={"method": "bullet", "rate": 0.01, "freq": 12}),
                    new_item("lt_loans", name="満期経過", book=5000, fv_method="dcf", dr=0.01, maturity="2026-03-31",
                             terms={"method": "bullet", "rate": 0.0, "freq": 12})]
    # 利息の前払いで割引計算する長期借入金、期末レートのない外貨建て（EUR）の明細
    cy["items"] += [new_item("lt_debt", name="前払い元利均等", book=1_000_000, fv_method="dcf", dr=0.01, maturity="2029-06-30", anchor="2026-06-30",
                             terms={"method": "annuity", "rate": 0.05, "freq": 6, "prepay": True}),
                    new_item("lt_loans", name="ユーロ貸付（レートなし）", currency="EUR", book=1000, fv_method="book", maturity="2030-03-31")]
    demo._tb(cy)
    st.set_cy("P01", "cur", cy)
    # グループ内取引だけの行：P01 の差入保証金を S01 向けにする（両年度とも外部の明細がなくなり、注記の行から消える）
    for y in ("prior", "cur"):
        c2 = st.get_cy("P01", y)
        for it in c2["items"]:
            if it["account"] == "deposits":
                it["ic"] = "S01"
        st.set_cy("P01", y, c2)


ROOT = Path(__file__).resolve().parents[1]


def soffice() -> str:
    """LibreOffice の場所（PATH になければ、Windows・Mac の標準のインストール先を探す）"""
    for c in [shutil.which("soffice"), shutil.which("soffice.exe"),
              os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), "LibreOffice", "program", "soffice.exe"),
              os.path.join(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"), "LibreOffice", "program", "soffice.exe"),
              "/Applications/LibreOffice.app/Contents/MacOS/soffice"]:
        if c and Path(c).exists():
            return c
    raise SystemExit("LibreOffice が見つかりません（https://ja.libreoffice.org/ から入れてください）")


def js_export(state: dict, out: Path) -> bytes:
    """単一HTML版（JavaScript）の Excel 出力を node で作る"""
    r = subprocess.run(["node", str(ROOT / "scripts" / "run_js_export.mjs")],
                       input=json.dumps([{"kind": "export", "state": state, "out": str(out)}], ensure_ascii=False),
                       capture_output=True, text=True, encoding="utf-8", timeout=300)
    if r.returncode:
        raise SystemExit("単一HTML版の Excel 出力を作れませんでした：" + r.stderr)
    return out.read_bytes()


def main(settings: dict | None = None, edge: bool = False, web: bool = False) -> int:
    tmp = Path(tempfile.mkdtemp())
    st = Store(tmp / "data")
    demo.load(st)
    if edge:
        add_edge_cases(st)
    if settings:
        st.set_kv("group", {**st.group(), **settings})
    state = st.state()
    calc = compute_all(state)
    T = calc["trace"]
    src = tmp / "注記.xlsx"
    if web:
        js_export(state, src)
    else:
        src.write_bytes(export_xlsx(state, calc))
    out = tmp / "out"
    subprocess.run([soffice(), f"-env:UserInstallation=file:///{(tmp / 'lo').as_posix().lstrip('/')}", "--headless", "--calc",
                    "--convert-to", "xlsx", "--outdir", str(out), str(src)],
                   check=True, capture_output=True, timeout=240)
    wb = load_workbook(out / src.name, data_only=True)
    errors, checked = [], 0
    # 1) 注記の全セル
    for n, tab in enumerate(calc["notes"]["cur"]["tables"], 1):
        ws = wb[f"注記{n}"]
        rows = list(ws.iter_rows(values_only=True))
        ri = 3
        for y in ("prior", "cur"):
            t = next(x for x in calc["notes"][y]["tables"] if x["key"] == tab["key"])
            ri += 2
            for r in t["rows"]:
                xr = rows[ri]
                for j, (ck, _) in enumerate(t["cols"], 1):
                    if ck in r["cells"]:
                        checked += 1
                        if xr[j] != r["cells"][ck]["shown"]:
                            errors.append(f"注記{n} {tab['title']} {y} {r['label']} {ck}：Excel {xr[j]} ≠ アプリ {r['cells'][ck]['shown']}")
                if r["cells"] and xr[len(t["cols"]) + 1] != "一致":
                    errors.append(f"注記{n} {r['label']}：照合列が「{xr[len(t['cols']) + 1]}」")
                ri += 1
            ri += len(t["notes"]) + 1
    # 2) 明細
    ix = {k: i for i, k in enumerate(ITEM_COLS)}
    recs = calc["records"]["items"]
    for r, xr in zip(recs, list(wb["明細"].iter_rows(min_row=2, values_only=True))):
        for f, col in (("book", "計上額（円）"), ("fv", "時価（円）"), ("cost", "取得原価（円）")):
            if r.get(f):
                checked += 1
                if abs((xr[ix[col]] or 0) - T[r[f]]["value"]) > 0.01:
                    errors.append(f"明細 {r['co']} {r['name']} {col}：Excel {xr[ix[col]]} ≠ アプリ {T[r[f]]['value']}")
    # 3) 割引計算
    cx = {k: i for i, k in enumerate(CF_COLS)}
    for r, xr in zip(calc["records"]["cf"], list(wb["割引計算"].iter_rows(min_row=2, values_only=True))):
        checked += 2
        if abs(xr[cx["割引係数"]] - T[r["df"]]["value"]) > 1e-12:
            errors.append(f"割引計算 {r['name']} 第{r['k']}回 割引係数：Excel {xr[cx['割引係数']]} ≠ アプリ {T[r['df']]['value']}")
        checked += 1
        if abs(xr[cx["割引額"]] - T[re.sub(r":pv$", ":disc", r["pv"])]["value"]) > 0.01:
            errors.append(f"割引計算 {r['name']} 第{r['k']}回 割引額：Excel {xr[cx['割引額']]} ≠ アプリ {T[r['pv'].replace(':pv', ':disc')]['value']}")
        if abs(xr[cx["現在価値"]] - T[r["pv"]]["value"]) > 0.01:
            errors.append(f"割引計算 {r['name']} 第{r['k']}回 現在価値：Excel {xr[cx['現在価値']]} ≠ アプリ {T[r['pv']]['value']}")
    # 4) 借入金・貸付金：返済予定の集計と注記の照合、付属明細表と貸借対照表の照合、明細の円換算・割引額
    for row in wb["返済・回収予定の集計"].iter_rows(values_only=True):
        if row[0] == "照合":
            checked += 1
            if any(v not in (None, "一致") for v in row[1:]):
                errors.append(f"返済・回収予定の集計：注記の金額と一致しない区分があります {row}")
    for row in wb["付属明細表"].iter_rows(values_only=True):
        if row[0] in ("当期首（前期末）", "当期末"):
            checked += 1
            if row[3] != "一致":
                errors.append(f"付属明細表：借入金等明細表の合計が貸借対照表と一致しません {row}")
    lw = wb["借入金・貸付金の明細"]
    head = [c.value for c in lw[1]]
    for row in lw.iter_rows(min_row=2, values_only=True):
        r = dict(zip(head, row))
        checked += 1
        if abs((r["計上額（円）"] or 0) - T[r["ノードID（計上額）"]]["value"]) > 0.01:   # ノードIDは円換算後の計上額
            errors.append(f"借入金・貸付金の明細 {r['会社']} {r['明細']}：計上額（円）{r['計上額（円）']} ≠ アプリ {T[r['ノードID（計上額）']]['value']}")
    sw = wb["返済予定（明細別）"]
    n_pv = 0
    head = [c.value for c in sw[1]]
    for row in sw.iter_rows(min_row=2, values_only=True):
        r = dict(zip(head, row))
        pv_id = re.sub(r":p$", ":pv", r["ノードID（元本）"])
        if r["現在価値"] is not None and pv_id in T:
            checked += 2
            n_pv += 1
            if abs(r["現在価値"] - T[pv_id]["value"]) > 0.01 or abs(r["割引額"] - T[pv_id.replace(":pv", ":disc")]["value"]) > 0.01:
                errors.append(f"返済予定（明細別）{r['明細']} 第{r['回']}回：現在価値・割引額が一致しません")
    n_dcf = sum(1 for x in calc["records"]["cf"] if x["co"] and x["item"])
    if n_pv < n_dcf * 0.9:
        errors.append(f"返済予定（明細別）の現在価値の照合が少なすぎます（{n_pv}行／割引計算 {n_dcf}行）")
    n_chk = sum(1 for row in wb["返済・回収予定の集計"].iter_rows(values_only=True) if row[0] == "照合")
    if n_chk < 4:
        errors.append(f"返済・回収予定の集計の照合の行が少なすぎます（{n_chk}行）")
    label = (settings or "既定（千円・切捨て）") if not edge else "境界ケースを追加"
    label = f"{'単一HTML版' if web else 'PC版'} {label}"
    print(f"[{label}] 照合したセル {checked}件：" + ("OK（Excel の数式で再計算した値はアプリの計算と一致しました）" if not errors else f"不一致 {len(errors)}件"))
    for e in errors[:40]:
        print("  ", e)
    return 1 if errors else 0


if __name__ == "__main__":
    rc = 0
    for web in ([False, True] if shutil.which("node") else [False]):
        rc |= main(web=web)
        rc |= main({"unit": "million"}, web=web)
        rc |= main({"rounding": "round"}, web=web)
        rc |= main(edge=True, web=web)
    if not shutil.which("node"):
        print("node がないため、単一HTML版の Excel 出力の照合は省略しました")
    raise SystemExit(rc)
