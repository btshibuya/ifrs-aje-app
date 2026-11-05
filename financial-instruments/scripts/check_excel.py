"""Excel出力の数式を LibreOffice で再計算し、アプリの計算結果と一致するかを確かめる（検証用スクリプト）

使い方： python scripts/check_excel.py
確かめること
  1. 注記の全セル：Excel の数式（SUMIFS・端数処理・合計・差額）の結果 ＝ アプリの表示額
  2. 明細：円換算（現地通貨 × 期末レート）と時価（割引計算シートの現在価値の合計）＝ アプリのノードの値
  3. 割引計算：割引係数・現在価値 ＝ アプリのノードの値
設定（単位・端数処理）を変えた複数のパターンで確かめる。
"""
from __future__ import annotations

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


def main(settings: dict | None = None) -> int:
    tmp = Path(tempfile.mkdtemp())
    st = Store(tmp / "data")
    demo.load(st)
    if settings:
        st.set_kv("group", {**st.group(), **settings})
    state = st.state()
    calc = compute_all(state)
    T = calc["trace"]
    src = tmp / "注記.xlsx"
    src.write_bytes(export_xlsx(state, calc))
    out = tmp / "out"
    subprocess.run(["soffice", "--headless", "--calc", "--convert-to", "xlsx", "--outdir", str(out), str(src)],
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
        if abs(xr[cx["現在価値"]] - T[r["pv"]]["value"]) > 0.01:
            errors.append(f"割引計算 {r['name']} 第{r['k']}回 現在価値：Excel {xr[cx['現在価値']]} ≠ アプリ {T[r['pv']]['value']}")
    label = settings or "既定（千円・切捨て）"
    print(f"[{label}] 照合したセル {checked}件：" + ("OK（Excel の数式で再計算した値はアプリの計算と一致しました）" if not errors else f"不一致 {len(errors)}件"))
    for e in errors[:40]:
        print("  ", e)
    return 1 if errors else 0


if __name__ == "__main__":
    rc = main()
    rc |= main({"unit": "million"})
    rc |= main({"rounding": "round"})
    raise SystemExit(rc)
