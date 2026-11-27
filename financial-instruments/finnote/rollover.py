"""年度の繰越（当期 → 前期 → 保管、新しい当期を作る）

新しい当期には、明細の行（ID・科目・銘柄・保有区分・時価の算定方法・レベルの理由・返済条件・最終期日・
グループ内の相手先・取得原価）と割引率の既定値を引き継ぐ。金額（計上額・時価・償還額）・返済予定表・
試算表・期末レート・確認済みの印は引き継がない（新しい期末の値を入れる）。
"""
from __future__ import annotations

import copy

from .calc import add_months, d

KEEP_SRC = ("cost",)


def _carry(cur: dict) -> dict:
    return {"type": "carry", "note": f"前期（{cur.get('fy_end')}）から繰越"}


def roll_forward(store, who: str = "") -> list[str]:
    msgs = []
    g = store.group()
    arch_keys: dict[str, str] = {}
    for c in store.companies():
        code = c["code"]
        cur, prior = store.get_cy(code, "cur"), store.get_cy(code, "prior")
        if not cur:
            continue
        if prior:
            arch_keys[code] = f"arch:{prior.get('fy_end')}"
            store.set_cy(code, arch_keys[code], prior, who, "rollforward")
        store.set_cy(code, "prior", cur, who, "rollforward")
        new = copy.deepcopy(cur)
        end = d(cur.get("fy_end"))
        new["fy_end"] = add_months(end, 12).isoformat() if end else None
        new["tb"] = {}
        new["fx"] = {"rate": 1.0 if (cur.get("currency") or "JPY") == "JPY" else None, "basis": (cur.get("fx") or {}).get("basis", ""),
                     "avg": None, "avg_basis": (cur.get("fx") or {}).get("avg_basis", "")}
        new["fx_rates"] = []   # 期末日・利払日のレートは新しい年度で入れ直す
        new["status"] = {}
        src = {}
        for it in new.get("items") or []:
            for k in ("book", "fv", "redemption", "yint_actual", "acc_actual"):
                it[k] = None
            it["yint_override"] = it["acc_override"] = False
            it["cf"] = []
            for k in KEEP_SRC:
                if it.get(k) is not None:
                    src[f"items.{it['id']}.{k}"] = _carry(cur)
            if (it.get("terms") or {}).get("rate") is not None:
                src[f"items.{it['id']}.terms.rate"] = _carry(cur)
            if it.get("dr") is not None:
                src[f"items.{it['id']}.dr"] = _carry(cur)
        for k in (new.get("dr") or {}):
            src[f"dr.{k}.rate"] = _carry(cur)
        new["src"] = src
        store.set_cy(code, "cur", new, who, "rollforward")
        msgs.append(code)
    # 取り込んだ資料の年度も付け替える（前期の資料 → 保管、当期の資料 → 前期）
    store.remap_doc_years({"prior": "arch", "cur": "prior"}, arch_keys)
    pn = g.get("period_names") or {}
    fe = g.get("fy_end") or {}
    nxt = add_months(d(fe["cur"]), 12).isoformat() if d(fe.get("cur")) else None
    store.set_kv("group", {**g, "period_names": {"prior": pn.get("cur", ""), "cur": ""},
                           "fy_end": {"prior": fe.get("cur"), "cur": nxt}}, who)
    return msgs
