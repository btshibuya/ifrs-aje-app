"""繰延税金資産の回収可能性（スケジューリング）

会社区分ごとの扱い（企業会計基準適用指針第26号）
  分類1：すべて回収可能
  分類2：スケジューリング可能な将来減算一時差異は回収可能、スケジューリング不能なものは回収不能。
         税務上の欠損金は課税所得の見積額（入力があれば）でスケジューリング
  分類3：おおむね5年以内の一時差異等加減算前課税所得の見積額の範囲でスケジューリング。
         長期解消項目（退職給付・建物の減価償却超過額など）は見積可能期間を超えても回収可能（第35項）
  分類4：翌期の一時差異等加減算前課税所得の見積額の範囲でスケジューリング
  分類5：回収不能

各年度の計算順
  1) 将来減算一時差異の解消額（スケジュール）を課税所得の見積額にあてる。足りなければ按分
  2) 残った課税所得で、税務上の欠損金を古い順に控除する（大法人は控除限度50%）。
     繰越期限を過ぎた年度では使えない
"""
from __future__ import annotations

YEARS = 5
REVERSALS = {
    "short": "翌期に全額解消",
    "scheduled": "解消年度をスケジューリング",
    "long": "長期解消項目",
    "unschedulable": "スケジューリング不能",
}


def item_schedule(it: dict) -> tuple[list[float], float, float]:
    """(年度別の解消額[5], 5年超の解消額, スケジューリング不能額)"""
    amt = float(it["amount"])
    rv = it.get("reversal") or "unschedulable"
    if rv == "short":
        return [amt, 0, 0, 0, 0], 0.0, 0.0
    if rv == "unschedulable":
        return [0.0] * YEARS, 0.0, amt
    s = [float(v or 0) for v in (it.get("sched") or [])][:YEARS]
    s += [0.0] * (YEARS - len(s))
    later = amt - sum(s)
    return s, later, 0.0


def allocate(cls: int, items: list[dict], nols: list[dict], income: list[float] | None,
             horizon: int = YEARS, large: bool = True) -> dict:
    """回収可能額を一時差異・欠損金の金額ベースで計算する

    items: {id, amount, reversal, sched}
    nols : {id, amount, years_left}  （years_left：あと何期使えるか。1なら翌期まで）
    """
    rec_items: dict[str, float] = {}
    y1_items: dict[str, float] = {}
    why: dict[str, str] = {}
    rec_nol: dict[str, float] = {n["id"]: 0.0 for n in nols}
    nol_y1: dict[str, float] = {n["id"]: 0.0 for n in nols}
    table: list[dict] = []
    warnings: list[str] = []
    sch = {it["id"]: item_schedule(it) for it in items}

    if cls == 1:
        for it in items:
            rec_items[it["id"]] = float(it["amount"])
            y1_items[it["id"]] = sch[it["id"]][0][0]
            why[it["id"]] = "分類1：全額回収可能"
        for n in nols:
            rec_nol[n["id"]] = float(n["amount"])
        return _out(rec_items, y1_items, why, rec_nol, nol_y1, table, warnings, "分類1：全額回収可能")
    if cls == 5 or cls not in (2, 3, 4):
        for it in items:
            rec_items[it["id"]] = 0.0
            y1_items[it["id"]] = 0.0
            why[it["id"]] = "分類5：回収不能"
        return _out(rec_items, y1_items, why, rec_nol, nol_y1, table, warnings, "分類5：回収不能")

    H = 1 if cls == 4 else max(1, min(int(horizon or YEARS), YEARS))
    if cls == 2:
        H = YEARS
    inc = [float(v or 0) for v in (income or [])][:YEARS]
    inc += [0.0] * (YEARS - len(inc))
    no_estimate = not any(inc[:H])

    rec_t: dict[str, list[float]] = {it["id"]: [0.0] * YEARS for it in items}
    remain = {n["id"]: float(n["amount"]) for n in nols}
    order = sorted(nols, key=lambda n: (n.get("years_left", 99), n.get("vintage_end", "")))

    for t in range(H):
        part = []  # この年度に課税所得の枠を使う項目
        for it in items:
            rv = it.get("reversal") or "unschedulable"
            if rv in ("short", "scheduled") or (rv == "long" and cls == 4):
                amt_t = sch[it["id"]][0][t]
                if amt_t:
                    part.append((it["id"], amt_t))
        D = sum(a for _, a in part)
        cap = inc[t]
        ratio = 1.0 if D <= cap else (max(cap, 0.0) / D if D else 0.0)
        for iid, a in part:
            rec_t[iid][t] = a * ratio
        left = max(cap - D, 0.0)
        limit = left * (0.5 if large else 1.0)
        used_rows = []
        lim_left = limit
        for n in order:
            if n.get("years_left", 99) < t + 1 or lim_left <= 0:
                continue
            u = min(remain[n["id"]], lim_left)
            if u > 0:
                remain[n["id"]] -= u
                rec_nol[n["id"]] += u
                if t == 0:
                    nol_y1[n["id"]] += u
                lim_left -= u
                used_rows.append({"id": n["id"], "used": u})
        table.append({
            "year": t + 1, "income": cap, "reversal": D, "ratio": ratio,
            "recognized": D * ratio, "left": left, "nol_limit": limit,
            "nol_used": limit - lim_left, "nol_rows": used_rows,
        })

    for it in items:
        iid = it["id"]
        rv = it.get("reversal") or "unschedulable"
        s, later, unsched = sch[iid]
        amt = float(it["amount"])
        if rv == "unschedulable":
            rec_items[iid], y1_items[iid] = 0.0, 0.0
            why[iid] = f"分類{cls}：スケジューリング不能のため回収不能"
            continue
        if cls == 2:
            rec_items[iid], y1_items[iid] = amt, s[0]
            why[iid] = "分類2：スケジューリング可能なため回収可能"
        elif rv == "long" and cls == 3:
            rec_items[iid], y1_items[iid] = amt, s[0]
            why[iid] = "分類3：長期解消項目のため回収可能（第35項）"
        else:
            r = sum(rec_t[iid][:H])
            rec_items[iid], y1_items[iid] = r, rec_t[iid][0]
            why[iid] = (f"分類{cls}：{H}年以内の課税所得の見積額の範囲でスケジューリング"
                        + (f"（{H}年超の解消額 {later:,.0f}円は回収不能）" if later > 0.5 else ""))
        if later < -0.5:
            warnings.append(f"{it.get('label', iid)}：解消スケジュールの合計が一時差異を {-later:,.0f}円 超えています")

    if cls == 2 and no_estimate:
        for n in nols:
            rec_nol[n["id"]] = float(n["amount"])
        if nols:
            warnings.append("分類2：課税所得の見積額が未入力のため、税務上の欠損金は全額を回収可能として計算しています")
    summary = f"分類{cls}：{H}年分の課税所得の見積額でスケジューリング"
    return _out(rec_items, y1_items, why, rec_nol, nol_y1, table, warnings, summary)


def _out(rec_items, y1_items, why, rec_nol, nol_y1, table, warnings, summary):
    return {"rec_items": rec_items, "y1_items": y1_items, "why": why, "rec_nol": rec_nol,
            "nol_y1": nol_y1, "table": table, "warnings": warnings, "summary": summary}
