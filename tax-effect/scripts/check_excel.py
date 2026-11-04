"""Excel出力の数式を LibreOffice で再計算し、アプリの計算結果と一致するかを確かめる（検証用スクリプト）

使い方： python3 scripts/check_excel.py
"""
from __future__ import annotations

import io
import subprocess
import sys
import tempfile
from pathlib import Path

from openpyxl import load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from taxnote import demo  # noqa: E402
from taxnote.consol import compute_all  # noqa: E402
from taxnote.excel_export import export_xlsx  # noqa: E402
from taxnote.store import Store  # noqa: E402


def main() -> int:
    tmp = Path(tempfile.mkdtemp())
    st = Store(tmp / "data")
    demo.load(st)
    state = st.state()
    calc = compute_all(state)
    src = tmp / "注記.xlsx"
    src.write_bytes(export_xlsx(state, calc))
    out = tmp / "out"
    subprocess.run(["soffice", "--headless", "--calc", "--convert-to", "xlsx", "--outdir", str(out), str(src)],
                   check=True, capture_output=True, timeout=180)
    wb = load_workbook(out / src.name, data_only=True)
    errors = []
    # 1) 実効税率：数式で計算した率とアプリの率
    for row in wb["実効税率"].iter_rows(min_row=2, values_only=True):
        if row[0] and row[15] != "一致":
            errors.append(f"実効税率 {row[0]} {row[2]} {row[3]}：数式 {row[13]} ≠ アプリ {row[14]}")
    # 2) 注記の内訳：Excel の SUMIFS と端数処理の結果がアプリの画面（千円・切捨て）と一致
    T = calc["trace"]
    ws = wb["注記_内訳"]
    labels = {r[1]: r for r in ws.iter_rows(min_row=4, values_only=True) if r[1]}
    unit = 1000

    def floor(v):
        x = round(v, 6) / unit
        return int(x) if x >= 0 else -int(-x)

    for y, col in (("prior", 2), ("cur", 3)):
        b = calc["notes"][y]["breakdown"]
        for cell in b["dta_rows"] + b["dtl_rows"]:
            got = labels.get(cell["label"], [None] * 4)[col]
            if got is not None and got != floor(cell["value"]):
                errors.append(f"内訳 {y} {cell['label']}：Excel {got} ≠ アプリ {floor(cell['value'])}")
        for key, label in (("nol", "税務上の繰越欠損金（注）"), ("va_nol", "税務上の繰越欠損金に係る評価性引当額（注）"),
                           ("va_temp", "将来減算一時差異等の合計に係る評価性引当額")):
            got = labels[label][col]
            if got != floor(b[key]["value"]):
                errors.append(f"内訳 {y} {label}：Excel {got} ≠ アプリ {floor(b[key]['value'])}")
    # 3) 税率差異：Excel の合計と法人税等合計の照合
    for row in wb["注記_税率差異"].iter_rows(min_row=4, values_only=True):
        if row[0] == "（確認）法人税等合計":
            for v in (row[2], row[4]):
                if v not in ("一致", None):
                    errors.append(f"税率差異の合計が法人税等合計と一致しません：{row}")
    # 4) 明細の繰延税金資産（一時差異 × 税率の数式）とアプリの値
    for row in wb["明細"].iter_rows(min_row=2, values_only=True):
        nid = row[13]
        if nid and ":pp:" in nid:
            errors.append(f"明細に前々期の行があります：{nid}")
        if not nid or nid not in T or row[11] is None:
            continue
        # 評価性引当額は△（負）で、連結仕訳の繰延税金負債は（貸方 − 借方）で載せている
        sign = -1 if (row[1] in ("評価性引当額", "期限別評価性引当額") and not nid.startswith("J:")) or (nid.startswith("J:") and row[1] == "繰延税金負債") else 1
        if abs(row[11] - sign * T[nid]["value"]) > 0.01:
            errors.append(f"明細 {nid}：Excel {row[11]} ≠ アプリ {T[nid]['value']}")
    print("\n".join(errors) if errors else "OK：Excel の数式で再計算した値はアプリの計算と一致しました")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
