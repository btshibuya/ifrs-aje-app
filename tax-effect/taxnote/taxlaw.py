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
SMALL_SPECIAL_INCOME_LIMIT = 1_000_000_000  # 15%の特例：所得が年10億円を超える年度は17%（令和7年度改正）
GAIKEI_CAPITAL = 100_000_000          # 外形標準課税：資本金1億円超
# 防衛特別法人税の基礎控除（年500万円）の扱い
DEFENSE_METHODS = {
    "formula": "法定実効税率の算式どおり（基礎控除を考慮せず、税率4%をそのまま使う）",
    "marginal": "見込みの基準法人税額が基礎控除以下なら0%（限界税率）",
    "average": "見込みの基準法人税額に対する平均税率（4% ×（基準法人税額 − 基礎控除）÷ 基準法人税額）",
}
SMALL_INHABITANT_TAX_LIMIT = 10_000_000  # 住民税の不均一課税（法人税額1,000万円以下）の目安
ENT_TIERS = (4_000_000, 8_000_000)    # 事業税（中小法人）の所得の段階

# 国税・特別法人事業税（key ごとに、適用開始日の新しい順に探す）
NATIONAL_LAW: list[dict] = [
    {"key": "corp", "value": 0.232, "from": "2018-04-01", "enacted": "2016-03-29", "label": "法人税率（普通法人）"},
    {"key": "corp_small", "value": 0.15, "from": "2012-04-01", "until": "2027-04-01", "enacted": "2012-03-30",
     "label": "法人税率（中小法人の年800万円以下・租税特別措置。令和7年度改正で2027年3月31日以前開始の年度まで延長）"},
    {"key": "corp_small", "value": 0.19, "from": "2027-04-01", "enacted": "2025-03-31",
     "label": "法人税率（中小法人の年800万円以下・本則）"},
    {"key": "corp_small_over", "value": 0.17, "from": "2025-04-01", "until": "2027-04-01", "enacted": "2025-03-31",
     "label": "法人税率（中小法人の年800万円以下・所得が年10億円を超える年度。令和7年度改正）"},
    {"key": "corp_small_tsg", "value": 0.19, "from": "2025-04-01", "enacted": "2025-03-31",
     "label": "法人税率（中小通算法人の軽減対象所得金額以下。令和7年度改正で通算法人は15%の特例の対象外）"},
    {"key": "local_corp", "value": 0.103, "from": "2019-10-01", "enacted": "2016-03-29", "label": "地方法人税率"},
    {"key": "defense", "value": 0.04, "from": "2026-04-01", "enacted": "2025-03-31", "label": "防衛特別法人税率"},
    {"key": "defense_deduction", "value": 5_000_000, "from": "2026-04-01", "enacted": "2025-03-31",
     "label": "防衛特別法人税の基礎控除（基準法人税額）"},
    # 外形標準課税の対象法人の判定（令和6年度改正・地方税法。2024年3月28日成立）
    {"key": "gaikei_reduce_capital", "value": 1_000_000_000, "from": "2025-04-01", "enacted": "2024-03-28",
     "label": "外形標準課税（減資への対応）：前期に対象で、資本金1億円以下でも資本金と資本剰余金の合計がこの額を超えれば対象"},
    {"key": "gaikei_sub_paid_in", "value": 200_000_000, "from": "2026-04-01", "enacted": "2024-03-28",
     "label": "外形標準課税（100%子法人等）：資本金1億円以下でも、資本金と資本剰余金の合計がこの額を超えれば対象"},
    {"key": "gaikei_parent_paid_in", "value": 5_000_000_000, "from": "2026-04-01", "enacted": "2024-03-28",
     "label": "外形標準課税（100%子法人等）：親（特定法人）の資本金と資本剰余金の合計の基準（この額を超える法人の100%子法人等）"},
    {"key": "gaikei_relief", "value": 2 / 3, "from": "2026-04-01", "until": "2027-04-01", "enacted": "2024-03-28",
     "label": "外形標準課税の負担軽減措置（100%子法人等で新たに対象）：増える税額のうち控除する割合"},
    {"key": "gaikei_relief", "value": 1 / 3, "from": "2027-04-01", "until": "2028-04-01", "enacted": "2024-03-28",
     "label": "外形標準課税の負担軽減措置（100%子法人等で新たに対象）：増える税額のうち控除する割合"},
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


def corp_tax_amount(income: float, corp_rate: float, small: bool, small_rate: float | None,
                    limit: float = SMALL_CORP_LIMIT) -> float:
    """法人税額の見込み（中小法人は年800万円以下（通算法人は軽減対象所得金額以下）の部分に軽減税率）"""
    inc = max(float(income or 0), 0.0)
    if small and small_rate is not None:
        return min(inc, limit) * small_rate + max(inc - limit, 0.0) * corp_rate
    return inc * corp_rate


def small_rate_row(fy_start: str, cutoff: str, law: list[dict] | None, tsg: bool, income: float) -> tuple[dict | None, str]:
    """中小法人の軽減税率の行（令和7年度改正：通算法人は15%の特例の対象外、所得が年10億円超の年度は17%）"""
    if tsg:
        r = law_value("corp_small_tsg", fy_start, cutoff, law)
        if r:
            return r, "通算法人のため15%の特例は適用しない"
    if float(income or 0) > SMALL_SPECIAL_INCOME_LIMIT:
        r = law_value("corp_small_over", fy_start, cutoff, law)
        if r:
            return r, f"所得 {float(income):,.0f}円 が年10億円を超えるため"
    return law_value("corp_small", fy_start, cutoff, law), ""


def _yen(v) -> str:
    return f"{float(v):,.0f}円"


def judge_gaikei(pf: dict, period: str, fy_start: str, cutoff: str, law: list[dict] | None, prev: bool | None) -> tuple[bool, str, str]:
    """外形標準課税の対象かどうか（期間ごと）。(対象か, 説明文, 根拠：manual／capital／reduce／sub／none)

    手入力：当期は「外形標準課税」の設定、翌期以降は「翌期以降」の設定（空欄は当期と同じ）
    自動判定：資本金・資本剰余金・100%子法人等の情報から、令和6年度改正の基準で判定する。
              翌期以降も当期末の資本金等が続くものとし、「前期に対象だったか」は前の期間の判定結果を使う
    """
    if pf.get("gaikei_mode") != "auto" or pf.get("capital") in (None, ""):
        if period != "current" and pf.get("gaikei_next") is not None:
            g = bool(pf["gaikei_next"])
            return g, f"外形標準課税：{'対象' if g else '対象外'}（設定「翌期以降の外形標準課税」）", "manual"
        g = bool(pf.get("gaikei"))
        note = "（自動判定に必要な資本金が未入力のため設定値）" if pf.get("gaikei_mode") == "auto" else "（設定）"
        return g, f"外形標準課税：{'対象' if g else '対象外'}{note}", "manual"
    cap = float(pf.get("capital") or 0)
    paid = cap + float(pf.get("capital_surplus") or 0) + float(pf.get("paid_in_add") or 0)
    head = f"資本金 {_yen(cap)}・資本金と資本剰余金の合計 {_yen(paid)}"
    if cap > GAIKEI_CAPITAL:
        return True, f"外形標準課税：対象（{head}。資本金1億円超）", "capital"
    r1 = law_value("gaikei_reduce_capital", fy_start, cutoff, law)
    if r1 and prev and paid > r1["value"]:
        return True, (f"外形標準課税：対象（{head}。前期に対象で、合計が {_yen(r1['value'])} 超 → 減資への対応。"
                      f"{r1['from']}以後開始の事業年度、{r1['enacted']}成立）"), "reduce"
    r2 = law_value("gaikei_sub_paid_in", fy_start, cutoff, law)
    r3 = law_value("gaikei_parent_paid_in", fy_start, cutoff, law)
    parent = float(pf.get("parent_paid_in") or 0)
    if r2 and r3 and pf.get("wholly_owned") and parent > r3["value"] and paid > r2["value"]:
        return True, (f"外形標準課税：対象（{head}。親（特定法人）の資本金と資本剰余金の合計 {_yen(parent)} ＞ {_yen(r3['value'])} の"
                      f"100%子法人等で、合計が {_yen(r2['value'])} 超。{r2['from']}以後開始の事業年度、{r2['enacted']}成立。"
                      "）"), "sub"
    why = [f"{head}。資本金1億円以下"]
    if r1 and paid > r1["value"] and not prev:
        why.append("前期は対象外のため減資への対応は該当しない")
    if r2 and r3 and pf.get("wholly_owned") and parent > r3["value"] and paid <= r2["value"]:
        why.append(f"100%子法人等だが合計が {_yen(r2['value'])} 以下")
    if pf.get("wholly_owned") and not (r2 and r3):
        why.append(f"100%子法人等の基準は {fy_start} 開始の事業年度には適用なし（基準日 {cutoff} 時点）")
    return False, "外形標準課税：対象外（" + "、".join(why) + "）", "none"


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
        "gaikei": True,             # 外形標準課税の適用（当期）
        "gaikei_next": None,        # 翌期以降の外形標準課税（None は当期と同じ）
        "gaikei_mode": "manual",    # manual（設定どおり）/ auto（資本金等から判定）
        "gaikei_relief": False,     # 外形標準課税の負担軽減措置を税率に反映する（100%子法人等で新たに対象の年度）
        "capital": None,            # 資本金（期末）
        "capital_surplus": None,    # 資本剰余金（期末）
        "paid_in_add": None,        # 資本剰余金を原資とする配当等で減った払込資本の加算額（2024年3月30日以後）
        "prev_gaikei": None,        # 前期に外形標準課税の対象だったか（前期のデータがないとき）
        "wholly_owned": False,      # 払込資本50億円超の法人（特定法人）の100%子法人等か
        "parent_paid_in": None,     # 親（特定法人）の資本金と資本剰余金の合計
        "small_corp": False,        # 中小法人（法人税の軽減税率・住民税の不均一課税）
        "reduced_ent": True,        # 事業税の軽減税率（段階税率）の適用（外形標準課税法人以外）
        "jurisdictions": [{"code": "TOKYO23", "ratio": 1.0}],
        "income_far": None,         # 翌々期以降の見込所得（空欄は回収可能性の見積額の平均）
    }


def auto_rates(profile: dict, fy_start: str, cutoff: str, income: float, group_base: float | None = None,
               local_law: list[dict] | None = None, law: list[dict] | None = None, *, tsg: bool = False,
               small_limit: float | None = None, gaikei: tuple | None = None, defense_method: str = "formula",
               small_override: str | None = None) -> tuple[dict, dict]:
    """自動計算の税率の組と、項目ごとの説明（text・使った見込所得）

    tsg：通算法人（中小法人の15%の特例の対象外）、small_limit：軽減税率をあてる所得の上限（通算法人は軽減対象所得金額）、
    gaikei：外形標準課税の判定（judge_gaikei の結果。省略すると profile の設定）
    defense_method：防衛特別法人税の基礎控除の扱い（DEFENSE_METHODS）
    small_override：通算グループに中小法人でない会社があるときの説明（法人税の軽減税率を使わない）
    """
    pf = {**default_profile(), **(profile or {})}
    g_why, g_kind = "", "manual"
    if gaikei is not None:
        pf["gaikei"], g_why = bool(gaikei[0]), gaikei[1]
        g_kind = gaikei[2] if len(gaikei) > 2 else "manual"
    nat_small = bool(pf["small_corp"]) and not small_override
    limit = SMALL_CORP_LIMIT if small_limit is None else float(small_limit)
    locals_ = {r["code"]: r for r in (local_law or LOCAL_LAW)}
    why: dict[str, str] = {}
    rs: dict[str, float] = {k: 0.0 for k in ("corp", "local_corp", "defense", "inhabitant", "enterprise", "enterprise_std", "special", "flat")}
    inc = float(income or 0)

    # 法人税
    corp = law_value("corp", fy_start, cutoff, law)
    rs["corp"] = corp["value"] if corp else 0.0
    full_rate = rs["corp"]
    sm_row, sm_why = small_rate_row(fy_start, cutoff, law, tsg, inc) if nat_small else (None, "")
    corp_tax = corp_tax_amount(inc, full_rate, nat_small, sm_row["value"] if sm_row else None, limit)
    lim_txt = f"{limit:,.0f}円" if limit != SMALL_CORP_LIMIT else "800万円"
    tax_txt = (f"見込所得 {inc:,.0f}円 のうち{lim_txt}まで {sm_row['value'] * 100:g}%・超える部分 {full_rate * 100:g}%"
               if sm_row else f"見込所得 {inc:,.0f}円 × 法人税率 {full_rate * 100:g}%")
    why["corp"] = _law_txt(corp, fy_start)
    if small_override and pf["small_corp"]:
        why["corp"] = small_override + " → " + why["corp"]
    if nat_small:
        lim_head = (f"軽減対象所得金額 {limit:,.0f}円（通算グループで800万円を所得の比で配分）" if tsg and limit != SMALL_CORP_LIMIT else "800万円")
        sfx = f"（{sm_why}）" if sm_why else ""
        if sm_row and inc <= limit:
            rs["corp"] = sm_row["value"]
            why["corp"] = f"中小法人・見込所得 {inc:,.0f}円 ≦ {lim_head} → " + _law_txt(sm_row, fy_start) + sfx
        else:
            why["corp"] = f"中小法人・見込所得 {inc:,.0f}円 ＞ {lim_head} → " + why["corp"]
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
        if defense_method == "marginal":
            if base > ded:
                rs["defense"] = df["value"]
                why["defense"] = f"［限界税率］{who} {base:,.0f}円 ＞ 基礎控除 {ded:,.0f}円 → " + _law_txt(df, fy_start)
            else:
                why["defense"] = f"［限界税率］{who} {base:,.0f}円 ≦ 基礎控除 {ded:,.0f}円 → 0%（" + _law_txt(df, fy_start) + "）"
        elif defense_method == "average":
            rs["defense"] = df["value"] * max(base - ded, 0.0) / base if base > 0 else 0.0
            why["defense"] = (f"［平均税率］{df['value'] * 100:g}% ×（{who} {base:,.0f}円 − 基礎控除 {ded:,.0f}円）÷ {base:,.0f}円 → "
                              f"{rs['defense'] * 100:.4f}%（" + _law_txt(df, fy_start) + "）" if base > ded
                              else f"［平均税率］{who} {base:,.0f}円 ≦ 基礎控除 {ded:,.0f}円 → 0%（" + _law_txt(df, fy_start) + "）")
        else:
            rs["defense"] = df["value"]
            why["defense"] = "［法定実効税率の算式どおり・基礎控除は考慮しない］" + _law_txt(df, fy_start)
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
    why["enterprise"] = (g_why + " → " if g_why else "") + ("外形標準課税法人の所得割 " if pf["gaikei"] else "所得割の段階税率") + tier_txt + "：" + " ＋ ".join(ent_parts)
    why["enterprise_std"] = "標準税率：" + " ＋ ".join(std_parts)
    sp = law_value("special_large" if pf["gaikei"] else "special_small", fy_start, cutoff, law)
    rs["special"] = sp["value"] if sp else 0.0
    why["special"] = (g_why + " → " if g_why else "") + _law_txt(sp, fy_start)
    why["flat"] = "使わない（国内法人）"
    # 外形標準課税の負担軽減措置（選んだときだけ）：増える税額の一定割合を控除 → 所得にかかる事業税は外形と従来の加重平均
    relief = law_value("gaikei_relief", fy_start, cutoff, law)
    if pf["gaikei"] and pf.get("gaikei_relief") and relief and g_kind in ("sub", "manual"):
        r_s, _ = auto_rates({**(profile or {}), "gaikei": False, "gaikei_relief": False}, fy_start, cutoff, income, group_base,
                            local_law, law, tsg=tsg, small_limit=small_limit, gaikei=(False, "", "none"),
                            defense_method=defense_method, small_override=small_override)
        k = relief["value"]
        eL, stdL, sL = rs["enterprise"], rs["enterprise_std"], rs["special"]
        eS, stdS, sS = r_s["enterprise"], r_s["enterprise_std"], r_s["special"]
        rs["enterprise"] = (1 - k) * eL + k * eS
        rs["enterprise_std"] = (1 - k) * stdL + k * stdS
        rs["special"] = ((1 - k) * sL * stdL + k * sS * stdS) / rs["enterprise_std"] if rs["enterprise_std"] else 0.0
        txt = (f"［負担軽減措置を反映（設定）］{relief['from']}以後開始の年度は増える税額の {k:.4g}（{relief['label']}）を控除するため、"
               f"外形標準課税の税率 ×（1 − {k:.4g}）＋ 従来の税率 × {k:.4g}（外形の税額が従来の税額を上回る前提）")
        why["enterprise"] = txt + f"：外形 {eL * 100:.4g}%・従来 {eS * 100:.4g}% → " + why["enterprise"]
        why["enterprise_std"] = txt + f"：外形 {stdL * 100:.4g}%・従来 {stdS * 100:.4g}%"
        why["special"] = txt + f"：特別法人事業税（標準税率に対する率）外形 {sL * 100:g}%・従来 {sS * 100:g}% を税額で加重 → " + why["special"]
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
    """保存した法令マスタ。あとから追加した法令の項目（key）が保存した側になければ、初期値の行を足す"""
    saved = group.get("national_law")
    if not saved:
        return copy.deepcopy(NATIONAL_LAW)
    keys = {r["key"] for r in saved}
    return list(saved) + [copy.deepcopy(r) for r in NATIONAL_LAW if r["key"] not in keys]
