"""繰延税金資産の回収可能性（スケジューリング）

会社区分ごとの扱い（企業会計基準適用指針第26号）
  分類1：すべて回収可能
  分類2：スケジューリング可能な将来減算一時差異は回収可能、スケジューリング不能なものは回収不能。
         税務上の欠損金は課税所得の見積額（入力があれば）でスケジューリング
  分類3：おおむね5年以内（第24項により5年超も可・最長10年）の一時差異等加減算前課税所得の見積額の範囲でスケジューリング。
         長期解消項目（退職給付・建物の減価償却超過額など）は見積可能期間を超えても回収可能（第35項）
  分類4：翌期の一時差異等加減算前課税所得の見積額の範囲でスケジューリング
  分類5：回収不能

各年度の計算順
  1) 課税所得の枠 ＝ 一時差異等加減算前課税所得の見積額 ＋ 将来加算一時差異の解消見込額（解消年度を入れた行）
  2) 将来減算一時差異の解消額を枠にあてる。足りなければ按分
  3) 残った課税所得で、税務上の欠損金を古い順に控除する（大法人は控除限度50%）。繰越期限を過ぎた年度では使えない

グループ通算制度（国税部分）は、通算グループの全社の見積額を合計して（欠損見込みは負のまま＝損益通算）同じ計算をする。
  欠損金：特定欠損金はその会社の損金算入限度（その会社の残りの所得 × 50%など）の範囲、
          非特定欠損金は通算グループの損金算入限度の合計から特定欠損金の控除額を除いた範囲で控除する（簡便な按分）
"""
from __future__ import annotations

YEARS = 10          # スケジュールの最長年数
DEFAULT_HORIZON = 5
REVERSALS = {
    "short": "翌期に全額解消",
    "scheduled": "解消年度をスケジューリング",
    "long": "長期解消項目",
    "unschedulable": "スケジューリング不能",
}


def item_schedule(it: dict) -> tuple[list[float], float, float]:
    """(年度別の解消額[YEARS], スケジュールの最終年度より後の解消額, スケジューリング不能額)"""
    amt = float(it["amount"])
    rv = it.get("reversal") or "unschedulable"
    if rv == "short":
        return [amt] + [0.0] * (YEARS - 1), 0.0, 0.0
    if rv == "unschedulable":
        return [0.0] * YEARS, 0.0, amt
    s = [float(v or 0) for v in (it.get("sched") or [])][:YEARS]
    s += [0.0] * (YEARS - len(s))
    return s, amt - sum(s), 0.0


def _pad(v, n=YEARS) -> list[float]:
    x = [float(a or 0) for a in (v or [])][:n]
    return x + [0.0] * (n - len(x))


def allocate(cls: int, items: list[dict], nols: list[dict], income, horizon: int = DEFAULT_HORIZON,
             large=True, extra=None, group: bool = False) -> dict:
    """回収可能額を一時差異・欠損金の金額ベースで計算する

    items : {id, amount, reversal, sched[, owner]}
    nols  : {id, amount, years_left[, owner, specific]}  （years_left：あと何期使えるか。1なら翌期まで）
    income: 見積額のリスト（group=True のときは {owner: リスト}）
    extra : 将来加算一時差異の解消見込額のリスト（group=True のときは {owner: リスト}）
    large : 欠損金の控除限度50%か（group=True のときは {owner: bool}）
    """
    if not group:
        items = [{**it, "owner": "_"} for it in items]
        nols = [{**n, "owner": "_", "specific": False} for n in nols]
        income, extra, large = {"_": income}, {"_": extra}, {"_": large}
    owners = sorted(set(income) | {it["owner"] for it in items} | {n["owner"] for n in nols})
    inc = {o: _pad(income.get(o)) for o in owners}
    ext = {o: _pad((extra or {}).get(o)) for o in owners}
    lg = {o: bool((large or {}).get(o, True)) for o in owners}

    rec_items: dict[str, float] = {}
    y1_items: dict[str, float] = {}
    why: dict[str, str] = {}
    rec_nol = {n["id"]: 0.0 for n in nols}
    nol_y1 = {n["id"]: 0.0 for n in nols}
    table: list[dict] = []
    warnings: list[str] = []
    sch = {it["id"]: item_schedule(it) for it in items}
    unit = "通算グループ" if group else "会社"

    if cls == 1:
        for it in items:
            rec_items[it["id"]] = float(it["amount"])
            y1_items[it["id"]] = sch[it["id"]][0][0]
            why[it["id"]] = "分類1：全額回収可能"
        for n in nols:
            rec_nol[n["id"]] = float(n["amount"])
        return _out(rec_items, y1_items, why, rec_nol, nol_y1, table, warnings, "分類1：全額回収可能", 0)
    if cls not in (2, 3, 4):
        for it in items:
            rec_items[it["id"]] = 0.0
            y1_items[it["id"]] = 0.0
            why[it["id"]] = "分類5：回収不能"
        return _out(rec_items, y1_items, why, rec_nol, nol_y1, table, warnings, "分類5：回収不能", 0)

    H = 1 if cls == 4 else max(1, min(int(horizon or DEFAULT_HORIZON), YEARS))
    if cls == 2:
        H = max(H, DEFAULT_HORIZON)
    no_estimate = not any(any(inc[o][:H]) for o in owners)
    rec_t = {it["id"]: [0.0] * YEARS for it in items}
    remain = {n["id"]: float(n["amount"]) for n in nols}
    order = sorted(nols, key=lambda n: (n.get("years_left", 99), n.get("vintage_end", "")))

    for t in range(H):
        part = []
        d_own = {o: 0.0 for o in owners}
        for it in items:
            rv = it.get("reversal") or "unschedulable"
            if rv in ("short", "scheduled") or (rv == "long" and cls == 4):
                a = sch[it["id"]][0][t]
                if a:
                    part.append((it["id"], a))
                    d_own[it["owner"]] += a
        D = sum(a for _, a in part)
        cap_own = {o: inc[o][t] + ext[o][t] for o in owners}
        C = sum(cap_own.values())
        ratio = 1.0 if D <= C else (max(C, 0.0) / D if D else 0.0)
        for iid, a in part:
            rec_t[iid][t] = a * ratio
        left = max(C - D, 0.0)
        # 損金算入限度（会社ごと）
        # 損金算入限度：損益通算（欠損の会社の欠損を所得の会社に所得の比で配分）した後の所得 × 50%（大法人）
        after = {o: cap_own[o] - d_own[o] * ratio for o in owners}
        pos = sum(max(v, 0.0) for v in after.values())
        neg = sum(max(-v, 0.0) for v in after.values())
        keep = max(pos - neg, 0.0) / pos if pos > 0 else 0.0
        lim_own = {o: max(after[o], 0.0) * keep * (0.5 if lg[o] else 1.0) for o in owners}
        group_lim = min(sum(lim_own.values()), left) if group else left * (0.5 if lg["_"] else 1.0)
        used_rows = []
        lim_left = group_lim
        own_left = dict(lim_own)
        # 特定欠損金（自己控除）→ 非特定欠損金の順
        for spec in ((True, False) if group else (False,)):
            for n in order:
                if bool(n.get("specific")) != spec or n.get("years_left", 99) < t + 1 or lim_left <= 0:
                    continue
                cap_n = min(lim_left, own_left[n["owner"]]) if spec else lim_left
                u = min(remain[n["id"]], cap_n)
                if u > 0:
                    remain[n["id"]] -= u
                    rec_nol[n["id"]] += u
                    if t == 0:
                        nol_y1[n["id"]] += u
                    lim_left -= u
                    if spec:
                        own_left[n["owner"]] -= u
                    used_rows.append({"id": n["id"], "owner": n["owner"], "used": u, "specific": bool(n.get("specific"))})
        table.append({
            "year": t + 1, "income": sum(inc[o][t] for o in owners), "extra": sum(ext[o][t] for o in owners), "capacity": C,
            "reversal": D, "ratio": ratio, "recognized": D * ratio, "left": left, "nol_limit": group_lim,
            "nol_used": group_lim - lim_left, "nol_rows": used_rows,
            "by_owner": [{"owner": o, "income": inc[o][t], "extra": ext[o][t], "reversal": d_own[o], "limit": lim_own[o]} for o in owners] if group else [],
        })

    for it in items:
        iid = it["id"]
        rv = it.get("reversal") or "unschedulable"
        s, later, _ = sch[iid]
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
            beyond = sum(s[H:]) + max(later, 0)
            rec_items[iid], y1_items[iid] = r, rec_t[iid][0]
            why[iid] = (f"分類{cls}：{H}年以内の課税所得の見積額（{unit}）の範囲でスケジューリング"
                        + (f"（{H}年超の解消額 {beyond:,.0f}円は回収不能）" if beyond > 0.5 else ""))
        if later < -0.5:
            warnings.append(f"{it.get('label', iid)}：解消スケジュールの合計が一時差異を {-later:,.0f}円 超えています")

    if cls == 2 and no_estimate:
        for n in nols:
            rec_nol[n["id"]] = float(n["amount"])
        if nols:
            warnings.append("分類2：課税所得の見積額が未入力のため、税務上の欠損金は全額を回収可能として計算しています")
    summary = f"分類{cls}：{H}年分の課税所得の見積額（{unit}）でスケジューリング"
    return _out(rec_items, y1_items, why, rec_nol, nol_y1, table, warnings, summary, H)


def _out(rec_items, y1_items, why, rec_nol, nol_y1, table, warnings, summary, horizon):
    return {"rec_items": rec_items, "y1_items": y1_items, "why": why, "rec_nol": rec_nol,
            "nol_y1": nol_y1, "table": table, "warnings": warnings, "summary": summary, "horizon": horizon}
