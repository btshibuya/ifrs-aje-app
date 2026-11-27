"""Excel出力の数式を LibreOffice で再計算し、アプリの計算結果と一致するかを確かめる（検証用スクリプト）

使い方： python3 scripts/check_excel.py
"""
from __future__ import annotations

import io
import sys
import tempfile
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from taxnote import demo  # noqa: E402
from notekit.excelcheck import recalc  # noqa: E402
from taxnote.consol import compute_all  # noqa: E402
from taxnote.excel_export import export_xlsx  # noqa: E402
from taxnote.store import Store  # noqa: E402


def main(settings: dict | None = None) -> int:
    tmp = Path(tempfile.mkdtemp())
    st = Store(tmp / "data")
    demo.load(st)
    if settings:
        st.set_kv("group", {**st.group(), **settings})
    state = st.state()
    calc = compute_all(state)
    src = tmp / "注記.xlsx"
    src.write_bytes(export_xlsx(state, calc))
    wb = recalc(src)   # notekit.excelcheck：LibreOffice で数式を再計算
    errors = []
    # 1) 実効税率：数式で計算した率とアプリの率
    for row in wb["実効税率"].iter_rows(min_row=2, values_only=True):
        if row[0] and row[15] != "一致":
            errors.append(f"実効税率 {row[0]} {row[2]} {row[3]}：数式 {row[13]} ≠ アプリ {row[14]}")
    T = calc["trace"]
    # 2) 注記の内訳：Excel の数式（SUMIFS・端数処理・端数調整）の結果が、アプリの表示額と一致
    ws = wb["注記_内訳"]
    labels = {}
    for r in ws.iter_rows(min_row=4, values_only=True):
        if r[1]:
            labels[(r[0] or "", r[1])] = r
    for y, col in (("prior", 2), ("cur", 3)):
        b = calc["notes"][y]["breakdown"]
        disp = calc["notes"][y]["display"]
        pairs = [(("繰延税金資産", x["label"]), x["id"]) for x in b["dta_rows"]] + [(("繰延税金負債", x["label"]), x["id"]) for x in b["dtl_rows"]]
        pairs += [(("繰延税金資産", "税務上の繰越欠損金（注）"), b["nol"]["id"]), (("", "税務上の繰越欠損金に係る評価性引当額（注）"), b["va_nol"]["id"]),
                  (("", "将来減算一時差異等の合計に係る評価性引当額"), b["va_temp"]["id"]), (("", "繰延税金資産小計"), b["dta_sub"]),
                  (("", "評価性引当額小計"), b["va_sub"]), (("", "繰延税金資産合計"), b["dta_total"]), (("", "繰延税金負債合計"), b["dtl_total"]),
                  (("", "繰延税金資産（負債）の純額"), b["net"])]
        for label, nid in pairs:
            got = labels.get(label, [None] * 4)[col]
            want = disp[nid]["shown"]
            if got != want:
                errors.append(f"内訳 {y} {label}：Excel {got} ≠ アプリ {want}")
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
    # 5) 増減分析：数式の「一時差異等の増減」・合計・照合がアプリと一致
    if "注記_増減分析" in wb.sheetnames:
        for row in wb["注記_増減分析"].iter_rows(min_row=3, values_only=True):
            if row[8] and row[8] in T and (row[4] is None or abs(row[4] - T[row[8]]["value"]) > 0.01):
                errors.append(f"増減分析 {row[0]}：Excel {row[4]} ≠ アプリ {T[row[8]]['value']}")
            if row[6] == "不一致" or row[3] == "不一致":
                errors.append(f"増減分析 {row[0]}：照合が不一致")
    else:
        errors.append("増減分析のシートがありません")
    print("\n".join(errors) if errors else "OK：Excel の数式で再計算した値はアプリの計算と一致しました")
    return 1 if errors else 0


if __name__ == "__main__":
    # 既定の設定と、重要性でまとめる・端数調整・百万円の設定の両方で確かめる
    rc = main()
    rc |= main({"note_materiality": 0.05, "rounding_adjust": True})
    rc |= main({"unit": "million", "rounding_adjust": True})
    raise SystemExit(rc)
