"""Python 版（tax-effect）で計算した結果を書き出す（単一HTML版との「全ノード照合」に使う）

デモの入力（tax-effect/docs/golden/demo_input_state.json）と、それを少しずつ変えた境界条件の入力で compute_all を実行し、
入力と計算結果（全ノード・会社別の結果・注記）を JSON にする。照合は scripts/compare_python.mjs が行う。

  python scripts/python_reference.py <出力フォルダ>
"""
from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(REPO / "tax-effect"))
sys.path.insert(0, str(REPO / "note-common"))

from taxnote.consol import compute_all  # noqa: E402

BASE = json.loads((REPO / "tax-effect" / "docs" / "golden" / "demo_input_state.json").read_text(encoding="utf-8"))


def co(s, code):
    return next(c for c in s["companies"] if c["code"] == code)


def variants():
    v = {}
    v["01_デモ"] = copy.deepcopy(BASE)

    s = copy.deepcopy(BASE)
    co(s, "S01")["tsg"] = False
    v["02_通算法人1社"] = s

    s = copy.deepcopy(BASE)
    s["cy"]["S01"]["cur"]["recover"]["income"] = [-20_000_000, -5_000_000, 3_000_000, 0, 0]
    s["cy"]["P00"]["cur"]["recover"]["income"] = [-900_000_000, 0, 0, 0, 0]
    v["03_見積額が負"] = s

    s = copy.deepcopy(BASE)
    s["cy"]["S02"]["cur"]["classification"]["override"] = 5
    s["cy"]["S02"]["cur"]["classification"]["override_reason"] = "試験"
    s["cy"]["S01"]["cur"]["classification"]["next_year_loss_expected"] = True
    v["04_分類5"] = s

    s = copy.deepcopy(BASE)
    for n in s["cy"]["S02"]["cur"]["nol"]:
        n["amount"] = 0
    v["05_地方税の欠損金だけ"] = s

    s = copy.deepcopy(BASE)
    s["cy"]["S02"].pop("prior", None)
    s["cy"]["S02"].pop("pp", None)
    v["06_前期なし"] = s

    s = copy.deepcopy(BASE)
    s["cy"]["S03"]["cur"]["profile"]["mode"] = "auto"
    s["cy"]["S03"]["prior"]["profile"]["mode"] = "auto"
    v["07_在外子会社の自動計算"] = s

    s = copy.deepcopy(BASE)
    s["group"]["tsg_class"] = {"pp": None, "prior": None, "cur": None}
    for y in ("prior", "cur"):
        # 自動判定（A18）：投資有価証券（△）は純資産直入の将来加算、その他有価証券評価差額金の行は対象外
        s["cy"]["P00"][y]["temp"].append({"id": f"oci{y}", "label": "投資有価証券", "opening": -30_000_000, "closing": -42_000_000,
                                          "kind": "auto", "note_item": "", "side": "", "reversal": "", "sched": [0] * 5})
        s["cy"]["P00"][y]["temp"].append({"id": f"ociex{y}", "label": "その他有価証券評価差額金", "opening": 20_000_000, "closing": 28_000_000,
                                          "kind": "auto", "note_item": "", "side": "", "reversal": "", "sched": [0] * 5})
        s["cy"]["S01"][y]["temp"].append({"id": f"ocid{y}", "label": "その他有価証券評価差額金（評価損）", "opening": 5_000_000, "closing": 8_000_000,
                                          "kind": "deductible", "note_item": "その他", "side": "OCI", "reversal": "unschedulable", "sched": [0] * 5})
    v["08_通算の区分未設定と純資産直入"] = s

    s = copy.deepcopy(BASE)
    s["group"]["note_materiality"] = 0.05
    s["group"]["rounding_adjust"] = True
    v["09_重要性と端数調整"] = s

    s = copy.deepcopy(BASE)
    s["cy"]["P00"].pop("prior", None)
    s["cy"]["P00"].pop("pp", None)
    v["10_親会社の前期なし"] = s

    s = copy.deepcopy(BASE)
    s["companies"].append({"code": "S09", "name": "空の会社", "is_parent": False, "tsg": False, "large": True, "foreign": False, "order": 9})
    s["cy"]["S09"] = {"cur": {"fy_start": "2026-04-01", "fy_end": "2027-03-31"}}
    v["11_空の会社"] = s

    s = copy.deepcopy(BASE)
    s["group"]["unit"] = "million"
    s["group"]["rounding"] = "round"
    s["group"]["rounding_adjust"] = True
    v["12_百万円と四捨五入"] = s

    for m in ("marginal", "average"):
        s = copy.deepcopy(BASE)
        s["group"]["defense_method"] = m
        v["13_防衛特別法人税_" + m] = s

    s = copy.deepcopy(BASE)
    for y in ("prior", "cur"):
        pf = s["cy"]["S02"][y]["profile"]
        pf.update({"gaikei_mode": "auto", "capital": 50_000_000, "capital_surplus": 400_000_000, "wholly_owned": True,
                   "parent_paid_in": 8_000_000_000, "gaikei_relief": True})
    v["14_外形の自動判定と負担軽減"] = s

    s = copy.deepcopy(BASE)
    for c in ("P00", "S01"):
        for y in ("pp", "prior", "cur"):
            if y in s["cy"][c]:
                s["cy"][c][y].setdefault("profile", {})["small_corp"] = True
    v["15_通算グループ全社が中小法人"] = s

    s = copy.deepcopy(BASE)
    s["consol_items"]["unrealized"].append({"id": "u2", "seller": "S02", "buyer": "P00", "label": "固定資産（未実現損失）",
                                            "amounts": {"pp": -3_000_000, "prior": -8_000_000, "cur": -60_000_000}})
    s["consol_items"]["unrealized"][0]["amounts"]["cur"] = 900_000_000
    v["16_未実現損失と課税所得の上限"] = s

    s = copy.deepcopy(BASE)
    for y in ("prior", "cur"):
        cy = s["cy"]["P00"][y]
        cy["profile"]["mode"] = "manual"
        cy["rates_old_auto"] = False
        cy["rates"]["old"] = {"corp": 0.232, "local_corp": 0.103, "defense": 0.0, "inhabitant": 0.104, "enterprise": 0.0118,
                              "enterprise_std": 0.01, "special": 2.6, "flat": 0}
    v["17_手入力の税率と改正前の税率"] = s

    s = copy.deepcopy(BASE)
    s["group"]["round_etr"] = False
    s["cy"]["S01"]["cur"]["recover"]["horizon"] = 8
    s["cy"]["S01"]["cur"]["recover"]["income_nat"] = [10_000_000, None, 5_000_000, None, None]
    v["18_実効税率を丸めない・見積期間8年"] = s

    s = copy.deepcopy(BASE)
    for y in ("prior", "cur"):
        cy = s["cy"]["P00"][y]
        cy["classification"]["override"] = 3
        cy["classification"]["override_reason"] = "試験"
        for r in cy["temp"]:
            if r.get("label") == "退職給付引当金":
                r["reversal"] = "scheduled"
                r["sched"] = [10_000_000, 20_000_000, 0, 30_000_000, 5_000_000]
    v["19_分類3とスケジュール入力"] = s
    return v


def rolled(st: dict) -> dict:
    """年度の繰越（taxnote.rollover.roll_forward）をしたあとのデータ。ID は決まった順番にする"""
    import tempfile
    from taxnote import rollover
    from taxnote.store import Store
    n = {"k": 0}

    def fixed_id() -> str:
        n["k"] += 1
        return f"r{n['k']:09d}"
    rollover.new_id = fixed_id
    s = Store(tempfile.mkdtemp())
    s.set_kv("group", st["group"])
    s.set_kv("companies", st["companies"])
    s.set_kv("journals", {"lines": st["journals"], "filename": "連結仕訳_デモ.xlsx", "errors": []})
    s.set_kv("consol_items", st["consol_items"])
    for code, ys in st["cy"].items():
        for y, cy in ys.items():
            s.set_cy(code, y, cy)
    msgs = rollover.roll_forward(s, "試験")
    return {"state": s.state(), "messages": msgs}


def main() -> None:
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    names = []
    for name, st in variants().items():
        calc = compute_all(copy.deepcopy(st))
        (out / f"{name}.json").write_text(json.dumps({"state": st, "calc": calc}, ensure_ascii=False), encoding="utf-8")
        names.append(name)
    r = rolled(copy.deepcopy(BASE))
    calc = compute_all(copy.deepcopy(r["state"]))
    (out / "20_年度の繰越.json").write_text(json.dumps({"state": BASE, "rolled": r["state"], "messages": r["messages"], "calc": calc}, ensure_ascii=False), encoding="utf-8")
    names.append("20_年度の繰越")
    (out / "index.json").write_text(json.dumps(names, ensure_ascii=False), encoding="utf-8")
    print(f"{len(names)}通りを書き出しました：{out}")


if __name__ == "__main__":
    main()
