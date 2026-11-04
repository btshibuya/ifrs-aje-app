"""会社区分（企業会計基準適用指針第26号）の判定

判定の順番と条件をすべて「判定の記録（steps）」に残し、画面でどの条件で決まったかを
確認できるようにする。最終的な区分は利用者が上書きできる（理由の入力を必須にする）。

  分類5（第15項）：過去3年及び当期のすべてで重要な税務上の欠損金があり、翌期も重要な欠損金が見込まれる
  分類4（第26項）：過去3年又は当期に重要な欠損金がある／過去3年に重要な欠損金の繰越期限切れがある／
                   当期末に重要な欠損金の繰越期限切れが見込まれる
    例外（第28項・第29項）：重要な欠損金が臨時的な原因によるもので、それを除けば分類2・3にあたる
  分類1（第17項）：過去3年及び当期のすべてで、期末の将来減算一時差異を十分に上回る課税所得があり、
                   経営環境に著しい変化がない
  分類2（第19項）：臨時的な原因を除いた課税所得が、期末の将来減算一時差異を下回るものの安定的に生じており、
                   経営環境に著しい変化がなく、重要な欠損金がない
  分類3（第22項）：臨時的な原因を除いた課税所得が大きく増減している（重要な欠損金はない）
"""
from __future__ import annotations

from typing import Any

PERIOD_LABELS = ["3期前", "2期前", "前期", "当期"]

DEFAULT_INPUT: dict[str, Any] = {
    "history": [{"income": 0, "temporary": 0} for _ in PERIOD_LABELS],
    "sufficient_multiple": 1.0,
    "loss_materiality": 0,
    "env_change": False,
    "expired_past3": False,
    "expire_expected": None,  # None = 繰越欠損金の明細から自動
    "loss_temporary_cause": False,
    "next_year_loss_expected": False,
    "volatile": None,  # None = 自動（最大÷最小が volatility_ratio を超えたら「大きく増減」）
    "volatility_ratio": 2.0,
    "override": None,
    "override_reason": "",
}


def _yen(v: float) -> str:
    return f"{v:,.0f}円"


def decide(inp: dict, deductible_total: float, nol_expiring_next: float) -> dict:
    """会社区分を判定する。

    deductible_total : 期末の将来減算一時差異の合計（計算結果）
    nol_expiring_next: 翌期中に繰越期限が切れる欠損金（明細から計算）
    """
    x = {**DEFAULT_INPUT, **(inp or {})}
    hist = x.get("history") or []
    hist = (hist + [{"income": 0, "temporary": 0}] * 4)[:4]
    incomes = [float(h.get("income") or 0) for h in hist]
    temps = [float(h.get("temporary") or 0) for h in hist]
    adj = [i - t for i, t in zip(incomes, temps)]
    mat = float(x.get("loss_materiality") or 0)
    sig_loss = [inc < 0 and -inc > mat for inc in incomes]
    steps: list[dict] = []

    def step(rule: str, cond: str, ok: bool, detail: str) -> bool:
        steps.append({"rule": rule, "cond": cond, "result": ok, "detail": detail})
        return ok

    hist_txt = "、".join(f"{PERIOD_LABELS[k]} {_yen(incomes[k])}" for k in range(4))
    adj_txt = "、".join(f"{PERIOD_LABELS[k]} {_yen(adj[k])}" for k in range(4))

    # 期限切れ見込み（自動）
    exp_expected = x.get("expire_expected")
    exp_auto = exp_expected is None
    if exp_auto:
        exp_expected = nol_expiring_next > mat and nol_expiring_next > 0

    # 分類5
    all_loss = all(sig_loss)
    c5 = step("分類5（第15項）", "過去3年及び当期のすべてで重要な税務上の欠損金があり、翌期も重要な欠損金が見込まれる",
              all_loss and bool(x["next_year_loss_expected"]),
              f"課税所得：{hist_txt}／重要性の基準 {_yen(mat)}／翌期の欠損見込み："
              f"{'あり' if x['next_year_loss_expected'] else 'なし'}")
    if c5:
        return _result(5, steps, x, adj)

    # 分類4の要件
    any_loss = any(sig_loss)
    c4 = step("分類4の要件（第26項）",
              "過去3年又は当期に重要な欠損金がある／過去3年に重要な欠損金の期限切れがある／当期末に重要な欠損金の期限切れが見込まれる",
              any_loss or bool(x["expired_past3"]) or bool(exp_expected),
              f"欠損のある期：{'、'.join(PERIOD_LABELS[k] for k in range(4) if sig_loss[k]) or 'なし'}／"
              f"過去3年の期限切れ：{'あり' if x['expired_past3'] else 'なし'}／"
              f"期限切れ見込み：{'あり' if exp_expected else 'なし'}"
              + (f"（自動：翌期に期限が切れる欠損金 {_yen(nol_expiring_next)}）" if exp_auto else "（入力）"))
    if c4:
        exc = step("例外（第28項・第29項）", "重要な欠損金が臨時的な原因により生じたもので、それを除けば分類2・3にあたる",
                   bool(x["loss_temporary_cause"]),
                   "臨時的な原因：" + ("あり → 臨時的な原因を除いた課税所得で分類2・3を判定する" if x["loss_temporary_cause"] else "なし"))
        if not exc:
            return _result(4, steps, x, adj)
        if any(a <= 0 for a in adj):
            step("例外の適用可否", "臨時的な原因を除いた課税所得がすべての期で正", False,
                 f"臨時的な原因を除いた課税所得：{adj_txt}")
            return _result(4, steps, x, adj)
        return _class23(steps, x, adj, adj_txt, exception=True)

    # 分類1
    mult = float(x.get("sufficient_multiple") or 1)
    need = deductible_total * mult
    c1_income = all(inc >= need for inc in incomes)
    c1 = step("分類1（第17項）", "過去3年及び当期のすべてで、期末の将来減算一時差異を十分に上回る課税所得があり、経営環境に著しい変化がない",
              c1_income and not x["env_change"],
              f"課税所得：{hist_txt}／期末の将来減算一時差異 {_yen(deductible_total)} × {mult:g} ＝ {_yen(need)}／"
              f"経営環境の著しい変化：{'あり' if x['env_change'] else 'なし'}")
    if c1:
        return _result(1, steps, x, adj)
    return _class23(steps, x, adj, adj_txt, exception=False)


def _class23(steps: list, x: dict, adj: list[float], adj_txt: str, exception: bool) -> dict:
    vol = x.get("volatile")
    vol_auto = vol is None
    ratio = float(x.get("volatility_ratio") or 2.0)
    if vol_auto:
        pos = [a for a in adj if a > 0]
        vol = len(pos) < len(adj) or (max(pos) / min(pos) > ratio if pos else True)
    detail = (f"臨時的な原因を除いた課税所得：{adj_txt}／大きく増減："
              + ("あり" if vol else "なし")
              + (f"（自動：最大÷最小が {ratio:g} 倍を超えるか、0以下の期があれば「あり」）" if vol_auto else "（入力）")
              + f"／経営環境の著しい変化：{'あり' if x['env_change'] else 'なし'}")
    c2 = (not vol) and not x["env_change"]
    steps.append({"rule": "分類2（第19項）" + ("・第28項" if exception else ""),
                  "cond": "臨時的な原因を除いた課税所得が安定的に生じており、経営環境に著しい変化がない",
                  "result": c2, "detail": detail})
    if c2:
        return _result(2, steps, x, adj)
    steps.append({"rule": "分類3（第22項）" + ("・第29項" if exception else ""),
                  "cond": "臨時的な原因を除いた課税所得が大きく増減している（分類1・2・4・5にあたらない）",
                  "result": True, "detail": detail})
    return _result(3, steps, x, adj)


def _result(cls: int, steps: list, x: dict, adj: list[float]) -> dict:
    ov = x.get("override")
    final = int(ov) if ov else cls
    return {
        "suggested": cls,
        "final": final,
        "overridden": bool(ov) and int(ov) != cls,
        "override_reason": x.get("override_reason") or "",
        "steps": steps,
        "adjusted_income": adj,
        "period_labels": PERIOD_LABELS,
    }
