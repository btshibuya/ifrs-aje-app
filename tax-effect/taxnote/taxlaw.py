"""法令マスタ・地方税マスタと、税率の自動計算

税率の自動計算では、各税率について「どのマスタの行を、どの前提（事業年度・成立日・見込所得・所在地の割合）で
とったか」を説明文と参照ノードで返し、計算過程に残す。

  - 適用：事業年度の開始日が「適用開始」以後で、かつ基準日（当期末、または前期末）までに「成立」した改正だけを使う
  - 段階税率と防衛特別法人税の基礎控除：見込所得がどの段階にあたるかで判定する（限界税率）
  - 地方税：事業所の所在地ごとの税率を分割基準の割合で加重平均する

※ マスタの値は、適用・成立の日付とあわせて設定画面で確認・修正できる。初期値は代表的な税率で、
  各社の申告書の税率と照合して使うこと。
"""
from __future__ import annotations

import copy
from datetime import date

SMALL_CORP_LIMIT = 8_000_000          # 法人税の軽減税率の所得の上限（年800万円）
SMALL_INHABITANT_TAX_LIMIT = 10_000_000  # 住民税の不均一課税（法人税額1,000万円以下）の目安
ENT_TIERS = (4_000_000, 8_000_000)    # 事業税（中小法人）の所得の段階

# 国税・特別法人事業税（key ごとに、適用開始日の新しい順に探す）
NATIONAL_LAW: list[dict] = [
    {"key": "corp", "value": 0.232, "from": "2018-04-01", "enacted": "2016-03-29", "label": "法人税率（普通法人）"},
    {"key": "corp_small", "value": 0.15, "from": "2012-04-01", "until": "2027-04-01", "enacted": "2012-03-30",
     "label": "法人税率（中小法人の年800万円以下・租税特別措置。令和7年度改正で2027年3月31日以前開始の年度まで延長）"},
    {"key": "corp_small", "value": 0.19, "from": "2027-04-01", "enacted": "2025-03-31",
     "label": "法人税率（中小法人の年800万円以下・本則）"},
    {"key": "local_corp", "value": 0.103, "from": "2019-10-01", "enacted": "2016-03-29", "label": "地方法人税率"},
    {"key": "defense", "value": 0.04, "from": "2026-04-01", "enacted": "2025-03-31", "label": "防衛特別法人税率"},
    {"key": "defense_deduction", "value": 5_000_000, "from": "2026-04-01", "enacted": "2025-03-31",
     "label": "防衛特別法人税の基礎控除（基準法人税額）"},
    {"key": "special_large", "value": 2.6, "from": "2019-10-01", "enacted": "2019-03-29", "label": "特別法人事業税率（外形標準課税法人）"},
    {"key": "special_small", "value": 0.37, "from": "2019-10-01", "enacted": "2019-03-29", "label": "特別法人事業税率（外形標準課税法人以外）"},
]

# 地方税（所在地ごと）。small_tiers は 年400万円以下・800万円以下・800万円超
LOCAL_LAW: list[dict] = [
    {"code": "STD", "name": "標準税率（全国）", "inhabitant": 0.07, "inhabitant_small": 0.07,
     "ent_large": 0.01, "ent_large_std": 0.01,
     "ent_small": [0.035, 0.053, 0.07], "ent_small_std": [0.035, 0.053, 0.07],
     "note": "道府県民税1.0%＋市町村民税6.0%。超過課税のない地域"},
    {"code": "TOKYO23", "name": "東京都（特別区）", "inhabitant": 0.104, "inhabitant_small": 0.07,
     "ent_large": 0.0118, "ent_large_std": 0.01,
     "ent_small": [0.0375, 0.05665, 0.0748], "ent_small_std": [0.035, 0.053, 0.07],
     "note": "法人都民税（法人税割）の超過税率。資本金1億円以下かつ法人税額1,000万円以下は不均一課税（標準税率）"},
]


def _d(s: str | None) -> date | None:
    if not s:
        return None
    y, m, d = (int(x) for x in str(s)[:10].split("-"))
    return date(y, m, d)


def shift_year(s: str, n: int) -> str:
    """n年後の同じ日。月末日は月末日のまま（2027-02-28 → 2028-02-29）"""
    import calendar
    d = _d(s)
    last = calendar.monthrange(d.year, d.month)[1]
    y = d.year + n
    nl = calendar.monthrange(y, d.month)[1]
    day = nl if d.day == last else min(d.day, nl)
    return date(y, d.month, day).isoformat()


def corp_tax_amount(income: float, corp_rate: float, small: bool, small_rate: float | None) -> float:
    """法人税額の見込み（中小法人は年800万円以下の部分に軽減税率）"""
    inc = max(float(income or 0), 0.0)
    if small and small_rate is not None:
        return min(inc, SMALL_CORP_LIMIT) * small_rate + max(inc - SMALL_CORP_LIMIT, 0.0) * corp_rate
    return inc * corp_rate


def law_value(key: str, fy_start: str, cutoff: str, law: list[dict] | None = None) -> dict | None:
    """事業年度の開始日 fy_start に適用され、基準日 cutoff までに成立していた法令の行"""
    st, cu = _d(fy_start), _d(cutoff)
    cands = []
    for row in law or NATIONAL_LAW:
        if row["key"] != key:
            continue
        if _d(row["from"]) > st or (row.get("until") and _d(row["until"]) <= st):
            continue
        if _d(row["enacted"]) > cu:
            continue
        cands.append(row)
    return max(cands, key=lambda r: (r["from"], r["enacted"])) if cands else None


def _law_txt(row: dict | None, fy_start: str) -> str:
    if not row:
        return "該当なし（0）"
    return f"法令マスタ「{row['label']}」{_fmt(row['value'])}（{row['from']}以後開始の事業年度、{row['enacted']}成立）"


def _fmt(v: float) -> str:
    if v >= 1000:
        return f"{v:,.0f}円"
    return f"{v * 100:g}%"


def default_profile() -> dict:
    return {
        "mode": "manual",           # auto（自動計算）/ manual（手入力）
        "gaikei": True,             # 外形標準課税の適用
        "small_corp": False,        # 中小法人（法人税の軽減税率・住民税の不均一課税）
        "reduced_ent": True,        # 事業税の軽減税率（段階税率）の適用（外形標準課税法人以外）
        "jurisdictions": [{"code": "TOKYO23", "ratio": 1.0}],
        "income_far": None,         # 翌々期以降の見込所得（空欄は回収可能性の見積額の平均）
    }


def auto_rates(profile: dict, fy_start: str, cutoff: str, income: float, group_base: float | None = None,
               local_law: list[dict] | None = None, law: list[dict] | None = None) -> tuple[dict, dict]:
    """自動計算の税率の組と、項目ごとの説明（text・使った見込所得）"""
    pf = {**default_profile(), **(profile or {})}
    locals_ = {r["code"]: r for r in (local_law or LOCAL_LAW)}
    why: dict[str, str] = {}
    rs: dict[str, float] = {k: 0.0 for k in ("corp", "local_corp", "defense", "inhabitant", "enterprise", "enterprise_std", "special", "flat")}
    inc = float(income or 0)

    # 法人税
    corp = law_value("corp", fy_start, cutoff, law)
    rs["corp"] = corp["value"] if corp else 0.0
    full_rate = rs["corp"]
    sm_row = law_value("corp_small", fy_start, cutoff, law) if pf["small_corp"] else None
    corp_tax = corp_tax_amount(inc, full_rate, bool(pf["small_corp"]), sm_row["value"] if sm_row else None)
    tax_txt = (f"見込所得 {inc:,.0f}円 のうち800万円まで {sm_row['value'] * 100:g}%・超える部分 {full_rate * 100:g}%"
               if sm_row else f"見込所得 {inc:,.0f}円 × 法人税率 {full_rate * 100:g}%")
    why["corp"] = _law_txt(corp, fy_start)
    if pf["small_corp"]:
        sm = law_value("corp_small", fy_start, cutoff, law)
        if sm and inc <= SMALL_CORP_LIMIT:
            rs["corp"] = sm["value"]
            why["corp"] = f"中小法人・見込所得 {inc:,.0f}円 ≦ 800万円 → " + _law_txt(sm, fy_start)
        else:
            why["corp"] = f"中小法人・見込所得 {inc:,.0f}円 ＞ 800万円 → " + why["corp"]
    lc = law_value("local_corp", fy_start, cutoff, law)
    rs["local_corp"] = lc["value"] if lc else 0.0
    why["local_corp"] = _law_txt(lc, fy_start)

    # 防衛特別法人税（基準法人税額 ＝ 見込所得 × 法人税率 が基礎控除を超えるときに税率があたる＝限界税率）
    # グループ通算制度では損益通算で他の通算法人の所得が減るため、通算グループ全体の基準法人税額で判定する
    df = law_value("defense", fy_start, cutoff, law)
    if df:
        ded_row = law_value("defense_deduction", fy_start, cutoff, law)
        ded = ded_row["value"] if ded_row else 0.0
        if group_base is not None:
            base, who = group_base, "通算グループの基準法人税額の見込み合計"
        else:
            base, who = corp_tax, f"基準法人税額の見込み（{tax_txt}）"
        if base > ded:
            rs["defense"] = df["value"]
            why["defense"] = f"{who} {base:,.0f}円 ＞ 基礎控除 {ded:,.0f}円 → " + _law_txt(df, fy_start)
        else:
            why["defense"] = f"{who} {base:,.0f}円 ≦ 基礎控除 {ded:,.0f}円 → 0%（" + _law_txt(df, fy_start) + "）"
    else:
        why["defense"] = f"{fy_start} 開始の事業年度には適用なし（基準日 {cutoff} 時点）"

    # 地方税（所在地の割合で加重平均）
    js = pf.get("jurisdictions") or [{"code": "STD", "ratio": 1.0}]
    tot = sum(float(j.get("ratio") or 0) for j in js) or 1.0
    tier = 0 if inc <= ENT_TIERS[0] else (1 if inc <= ENT_TIERS[1] else 2)
    if not pf["reduced_ent"]:
        tier = 2
    corp_tax_est = corp_tax
    inh_parts, ent_parts, std_parts = [], [], []
    for j in js:
        r = locals_.get(j.get("code"))
        w = float(j.get("ratio") or 0) / tot
        if not r:
            why.setdefault("_errors", f"地方税マスタに {j.get('code')} がありません")
            continue
        small_inh = pf["small_corp"] and corp_tax_est <= SMALL_INHABITANT_TAX_LIMIT
        inh = r["inhabitant_small"] if small_inh else r["inhabitant"]
        rs["inhabitant"] += w * inh
        inh_parts.append(f"{r['name']} {inh * 100:g}%{'（不均一課税）' if small_inh and r['inhabitant_small'] != r['inhabitant'] else ''} × {w:.4f}")
        if pf["gaikei"]:
            rs["enterprise"] += w * r["ent_large"]
            rs["enterprise_std"] += w * r["ent_large_std"]
            ent_parts.append(f"{r['name']} {r['ent_large'] * 100:g}% × {w:.4f}")
            std_parts.append(f"{r['ent_large_std'] * 100:g}% × {w:.4f}")
        else:
            rs["enterprise"] += w * r["ent_small"][tier]
            rs["enterprise_std"] += w * r["ent_small_std"][tier]
            ent_parts.append(f"{r['name']} {r['ent_small'][tier] * 100:g}% × {w:.4f}")
            std_parts.append(f"{r['ent_small_std'][tier] * 100:g}% × {w:.4f}")
    why["inhabitant"] = "地方税マスタ：" + " ＋ ".join(inh_parts) + ("（中小法人・法人税額の見込み " + f"{corp_tax_est:,.0f}円）" if pf["small_corp"] else "")
    tier_txt = "" if pf["gaikei"] else (["（年400万円以下の税率）", "（年400万円超800万円以下の税率）", "（年800万円超の税率）"][tier]
                                         + (f" 見込所得 {inc:,.0f}円" if pf["reduced_ent"] else " 軽減税率の適用なし"))
    why["enterprise"] = ("外形標準課税法人の所得割 " if pf["gaikei"] else "所得割の段階税率") + tier_txt + "：" + " ＋ ".join(ent_parts)
    why["enterprise_std"] = "標準税率：" + " ＋ ".join(std_parts)
    sp = law_value("special_large" if pf["gaikei"] else "special_small", fy_start, cutoff, law)
    rs["special"] = sp["value"] if sp else 0.0
    why["special"] = _law_txt(sp, fy_start)
    why["flat"] = "使わない（国内法人）"
    return rs, why


def expected_incomes(cy: dict, profile: dict) -> dict:
    """税率の判定に使う見込所得（company.compute_cy の計算過程と同じ規則）"""
    ti = float(cy.get("taxable_income") or 0)
    rec = [float(v or 0) for v in ((cy.get("recover") or {}).get("income") or [])]
    near = rec[0] if rec and rec[0] > 0 else ti
    later = [v for v in rec[1:] if v > 0]
    if (profile or {}).get("income_far") not in (None, ""):
        far = float(profile["income_far"])
    else:
        far = sum(later) / len(later) if later else near
    return {"current": ti, "near": near, "far": far}


def fy_starts(fy_start: str) -> dict:
    """当期・翌期・翌々期の開始日"""
    return {"current": fy_start, "near": shift_year(fy_start, 1), "far": shift_year(fy_start, 2)}


def local_master(group: dict) -> list[dict]:
    return group.get("local_law") or copy.deepcopy(LOCAL_LAW)


def national_master(group: dict) -> list[dict]:
    return group.get("national_law") or copy.deepcopy(NATIONAL_LAW)
