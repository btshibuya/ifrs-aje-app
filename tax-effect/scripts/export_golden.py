"""先祖返り（以前の仕様に戻ってしまうこと）を防ぐための「正解の数値」を書き出す。

デモデータ（架空の4社）を入れて計算した主な結果を、プログラミング言語に依存しない JSON にする。
  docs/golden/demo_input_state.json  … 計算に入れたデータ（会社・各年度の入力・連結仕訳・連結特有の項目・設定）
  docs/golden/demo_expected.json     … 計算結果（実効税率・注記の各行・税率差異の率・増減分析・会社区分 など）

使い方
  - 別の言語・単一HTMLで作り直すときは、demo_input_state.json を入れて計算し、demo_expected.json と一致することを確かめる
  - このツールの試験（tests/test_golden.py）が、毎回この JSON と照合する
  - 仕様を意図して変えたときだけ、このスクリプトで作り直し、docs/改善記録.md に「何を・なぜ変えたか・どの数値が変わったか」を書く

  python scripts/export_golden.py
"""
from __future__ import annotations

import json
import sys
import tempfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
OUT = ROOT / "docs" / "golden"


def r6(v):
    return None if v is None else round(float(v), 6)


def expected(state: dict, calc: dict) -> dict:
    T = calc["trace"]
    val = lambda nid: r6(T[nid]["value"]) if nid in T else None  # noqa: E731
    out: dict = {
        "about": {
            "made": date.today().isoformat(),
            "data": "デモデータ（架空の4社：P00 親会社・S01 通算子会社・S02 中小→外形・S03 在外）",
            "tolerance": "金額は1円未満、率は0.000001未満の差まで一致とみなす。表示額（shown）は完全一致",
            "how_to_update": "仕様を意図して変えたときだけ scripts/export_golden.py で作り直し、docs/改善記録.md に理由と変わった数値を書く",
        },
        "rates": {}, "gaikei": {}, "classification": {}, "notes": {}, "auto_lines": {},
    }
    for code, years in calc["results"].items():
        out["rates"][code] = {y: {k: r6(r["rates"][k]["total"]) for k in ("current", "near", "far", "old")} for y, r in years.items()}
        out["gaikei"][code] = {y: r.get("gaikei") or {} for y, r in years.items()}
        out["classification"][code] = {y: r["classification"]["final"] for y, r in years.items()}
    for y in ("prior", "cur"):
        n = calc["notes"][y]
        b = n["breakdown"]
        disp = n["display"]
        nb = {
            "dta_rows": {x["label"]: val(x["id"]) for x in b["dta_rows"]},
            "dtl_rows": {x["label"]: val(x["id"]) for x in b["dtl_rows"]},
            **{k: val(b[k]["id"] if isinstance(b[k], dict) else b[k])
               for k in ("nol", "va_nol", "va_temp", "dta_sub", "va_sub", "dta_total", "dtl_total", "net", "bs_dta", "bs_dtl")},
            "shown": {nid: d["shown"] for nid, d in sorted(disp.items())},
        }
        e = n["expiry"]
        rec = n["rec"]
        rc = n["rate_change"]
        out["notes"][y] = {
            "breakdown": nb,
            "expiry_totals": {k: val(v) for k, v in e["totals"].items()},
            "rec": None if not rec else {
                "pbt": r6(rec["pbt_value"]), "base_pct": rec["base_pct"], "total_pct": rec["total_pct"],
                "rows": {x["label"]: {"pct": x["pct"], "amount": r6(x["amount"])} for x in rec["rows"]},
            },
            "rate_change": {k: r6(rc[k]["value"]) for k in ("total", "pl", "oci", "law_total", "law_pl", "law_oci")},
        }
    mv = calc["notes"]["cur"].get("movement")
    if mv:
        out["notes"]["cur"]["movement"] = {
            "rows": {r["key"]: {c: val(r[c]) for c in ("open", "rate", "journal", "change", "close")} for r in mv["rows"]},
            "totals": {k: {c: val(v) for c, v in t.items()} for k, t in mv["totals"].items()},
            "recon": {k: val(v) for k, v in mv["recon"].items()},
        }
    for ln in calc.get("auto_lines") or []:
        nid = f"J:{ln['year']}:{ln['row']}"
        out["auto_lines"][nid] = val(nid)
    return out


def build() -> tuple[dict, dict]:
    from taxnote.consol import compute_all
    from taxnote.store import Store
    from taxnote import demo
    st = Store(tempfile.mkdtemp())
    demo.load(st)
    state = st.state()
    return state, expected(state, compute_all(state))


def main() -> None:
    state, exp = build()
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "demo_input_state.json").write_text(json.dumps(state, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    (OUT / "demo_expected.json").write_text(json.dumps(exp, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    print(f"書き出しました：{OUT}")


if __name__ == "__main__":
    main()
