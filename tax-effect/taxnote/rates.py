"""法定実効税率の計算

  事業税率(e) ＝ 事業税（所得割）率 ＋ 事業税（所得割）標準税率 × 特別法人事業税率
  法定実効税率 ＝ { 法人税率 ×（1 ＋ 地方法人税率 ＋ 防衛特別法人税率 ＋ 住民税率）＋ e } ÷（1 ＋ e）

グループ通算制度の適用会社では、法人税・地方法人税（国税）と住民税・事業税（地方税）で
回収可能性の判断単位が異なるため（実務対応報告第42号）、税率を次の3つに分けて持つ。
  国税部分   ＝ 法人税率 ×（1 ＋ 地方法人税率 ＋ 防衛特別法人税率）÷（1 ＋ e）
  住民税部分 ＝ 法人税率 × 住民税率 ÷（1 ＋ e）
  事業税部分 ＝ e ÷（1 ＋ e）
3つの合計が法定実効税率になる。
"""
from __future__ import annotations

from .trace import Trace

RATE_FIELDS: list[tuple[str, str]] = [
    ("corp", "法人税率"),
    ("local_corp", "地方法人税率"),
    ("defense", "防衛特別法人税率"),
    ("inhabitant", "住民税（法人税割）率"),
    ("enterprise", "事業税（所得割）率"),
    ("enterprise_std", "事業税（所得割）標準税率"),
    ("special", "特別法人事業税率"),
    ("flat", "単一税率（在外子会社など）"),
]

# 税率をあてはめる期間
RATE_SETS: list[tuple[str, str]] = [
    ("current", "当期の課税所得に適用"),
    ("near", "翌期に解消する一時差異に適用"),
    ("far", "翌々期以降に解消する一時差異に適用"),
    ("old", "改正前の税率（税率変更の影響額の算定用）"),
]

PRESETS: dict[str, dict] = {
    "tokyo_large": {
        "label": "東京都・外形標準課税・超過税率（2026年3月以前開始）",
        "rates": {"corp": 0.232, "local_corp": 0.103, "defense": 0.0, "inhabitant": 0.104,
                  "enterprise": 0.0118, "enterprise_std": 0.01, "special": 2.6, "flat": 0},
    },
    "tokyo_large_defense": {
        "label": "東京都・外形標準課税・超過税率＋防衛特別法人税（2026年4月以後開始）",
        "rates": {"corp": 0.232, "local_corp": 0.103, "defense": 0.04, "inhabitant": 0.104,
                  "enterprise": 0.0118, "enterprise_std": 0.01, "special": 2.6, "flat": 0},
    },
    "std_large": {
        "label": "標準税率・外形標準課税（2026年3月以前開始）",
        "rates": {"corp": 0.232, "local_corp": 0.103, "defense": 0.0, "inhabitant": 0.07,
                  "enterprise": 0.01, "enterprise_std": 0.01, "special": 2.6, "flat": 0},
    },
    "std_large_defense": {
        "label": "標準税率・外形標準課税＋防衛特別法人税（2026年4月以後開始）",
        "rates": {"corp": 0.232, "local_corp": 0.103, "defense": 0.04, "inhabitant": 0.07,
                  "enterprise": 0.01, "enterprise_std": 0.01, "special": 2.6, "flat": 0},
    },
    "std_small": {
        "label": "標準税率・外形標準課税なし（資本金1億円以下、年800万円超の部分）",
        "rates": {"corp": 0.232, "local_corp": 0.103, "defense": 0.0, "inhabitant": 0.07,
                  "enterprise": 0.07, "enterprise_std": 0.07, "special": 0.37, "flat": 0},
    },
}


def components(rs: dict, round_etr: bool = True) -> dict:
    """税率の組（RATE_FIELDS）から、事業税率・国税部分・住民税部分・事業税部分・実効税率を出す"""
    g = lambda k: float(rs.get(k) or 0)  # noqa: E731
    if g("flat"):
        t = g("flat")
        return {"e": 0.0, "nat": t, "inh": 0.0, "ent": 0.0, "total": t, "raw_total": t, "flat": True, "inh_tax": 0.0}
    e = g("enterprise") + g("enterprise_std") * g("special")
    d = 1 + e
    nat = g("corp") * (1 + g("local_corp") + g("defense")) / d
    inh = g("corp") * g("inhabitant") / d
    ent = e / d
    raw = nat + inh + ent
    total = round(raw, 4) if round_etr else raw
    k = total / raw if raw else 0
    # inh_tax：法人税額を基準とする控除（住民税の控除対象額）にかける住民税（法人税割）の税率
    return {"e": e, "nat": nat * k, "inh": inh * k, "ent": ent * k, "total": total, "raw_total": raw, "flat": False,
            "inh_tax": g("inhabitant")}


def trace_rates(tr: Trace, prefix: str, name: str, rs: dict, src_prefix: str, round_etr: bool = True,
                explain: dict | None = None, income_ref: str | None = None) -> dict:
    """税率の計算過程をノードにする。戻り値は components() と同じ

    explain を渡すと（自動計算）、各税率を「法令マスタ・地方税マスタの行と前提」の説明つきの計算ノードにする
    """
    c = components(rs, round_etr)
    base = f"{prefix}:rate:{name}"
    ids = {}
    for key, label in RATE_FIELDS:
        ids[key] = f"{base}:{key}"
        if explain is not None:
            ex = explain.get(key, "") or "—"
            text, refs = ex if isinstance(ex, tuple) else (ex, [income_ref] if income_ref and key in ("corp", "defense", "inhabitant", "enterprise", "enterprise_std") else [])
            tr.add(ids[key], label, float(rs.get(key) or 0), text, refs,
                   unit="multiple" if key == "special" else "rate", note="自動計算（設定の法令マスタ・地方税マスタ）")
        else:
            tr.input(ids[key], label, float(rs.get(key) or 0), {"type": "manual", "path": f"{src_prefix}.{key}"},
                     unit="multiple" if key == "special" else "rate")
    if c["flat"]:
        tr.add(f"{base}:total", "法定実効税率", c["total"], "{0}（単一税率）", [ids["flat"]], unit="rate")
        for k, lbl in (("nat", "国税部分"), ("inh", "住民税部分"), ("ent", "事業税部分")):
            tr.add(f"{base}:{k}", lbl, c[k], "単一税率のため " + ("全額を国税部分とする" if k == "nat" else "0"), [], unit="rate")
        return c
    tr.add(f"{base}:e", "事業税率（所得割＋特別法人事業税）", c["e"], "{0} ＋ {1} × {2}",
           [ids["enterprise"], ids["enterprise_std"], ids["special"]], unit="rate")
    tr.add(f"{base}:raw", "法定実効税率（端数処理前）", c["raw_total"],
           "（{0} ×（1 ＋ {1} ＋ {2} ＋ {3}）＋ {4}）÷（1 ＋ {4}）",
           [ids["corp"], ids["local_corp"], ids["defense"], ids["inhabitant"], f"{base}:e"], unit="rate")
    tr.add(f"{base}:total", "法定実効税率", c["total"],
           "{0} を小数点以下第4位（0.01%）に四捨五入" if round_etr else "{0}", [f"{base}:raw"], unit="rate")
    k = f"{base}:k"
    tr.add(k, "端数処理の調整比率", c["total"] / c["raw_total"] if c["raw_total"] else 0, "{0} ÷ {1}",
           [f"{base}:total", f"{base}:raw"], unit="ratio",
           note="端数処理後の実効税率に合うよう、国税・住民税・事業税の部分を同じ比率で調整する")
    tr.add(f"{base}:nat", "国税部分（法人税・地方法人税・防衛特別法人税）", c["nat"],
           "{0} ×（1 ＋ {1} ＋ {2}）÷（1 ＋ {3}）× {4}", [ids["corp"], ids["local_corp"], ids["defense"], f"{base}:e", k],
           unit="rate")
    tr.add(f"{base}:inh", "住民税部分", c["inh"], "{0} × {1} ÷（1 ＋ {2}）× {3}",
           [ids["corp"], ids["inhabitant"], f"{base}:e", k], unit="rate")
    tr.add(f"{base}:ent", "事業税部分", c["ent"], "{0} ÷（1 ＋ {0}）× {1}", [f"{base}:e", k], unit="rate")
    return c
