"""連結特有の項目の税効果（自動計算）

  1. 未実現利益の消去に係る税効果
       繰延税金資産 ＝ 未実現利益の残高（売却元の売却年度の課税所得を上限）× 売却元の当期の法定実効税率
       ※ 税効果適用指針：売却元の売却年度の税率を使い、その後の税率変更では見直さない。
         未実現損失（負の金額）は繰延税金負債。売却元の「当該未実現損失に係る損金を算入する前の課税所得」（課税所得 ＋ 未実現損失）が上限
  2. 子会社の留保利益に係る税効果（配当で回収する見込みの分）
       繰延税金負債 ＝ 配当の見込額 ×（1 − 益金不算入割合）× 親会社の翌期の法定実効税率 ＋ 配当の見込額 × 外国源泉税率

作った結果は、連結仕訳と同じ形の行（auto=True）にして、注記の内訳・連結貸借対照表の相殺・税率差異・増減分析に流す。
  - 繰延税金資産・負債の行：期末残高（取り込んだ連結仕訳と同じ扱い）
  - 法人税等調整額の行：期末残高 − 前期末残高
"""
from __future__ import annotations

from .trace import Trace

YEARS3 = ("pp", "prior", "cur")
PREV = {"prior": "pp", "cur": "prior"}
YEAR_LABEL = {"pp": "前々期", "prior": "前期", "cur": "当期"}
UNREALIZED_CATEGORY = "未実現利益の消去（税効果・自動計算）"
RETAINED_CATEGORY = "子会社の留保利益（税効果・自動計算）"


def default() -> dict:
    return {"unrealized": [], "retained": []}


def _num(v) -> float | None:
    if v in (None, ""):
        return None
    return float(v)


def _line(y: str, row: str, category: str, company: str, acct_type: str, value: float, note_item: str,
          rec_item: str, memo: str, side: str | None) -> dict:
    return {"row": row, "year": y, "no": "自動", "category": category, "company": company, "account": acct_type,
            "acct_type": acct_type, "debit": max(value, 0.0), "credit": max(-value, 0.0), "note_item": note_item,
            "rec_item": rec_item, "memo": memo, "auto": True, "side": side}


def build(items: dict, state: dict, results: dict, parent: dict | None, tr: Trace, imported: list[dict]) -> tuple[list[dict], dict]:
    """(連結仕訳の形の行, 年度ごとの確認事項)"""
    from .company import _src

    items = items or {}
    lines: list[dict] = []
    warns: dict[str, list[str]] = {y: [] for y in YEARS3}
    cys = state.get("cy") or {}

    # ---- 1. 未実現利益 ----------------------------------------------------
    for u in items.get("unrealized") or []:
        uid, seller, label = str(u.get("id")), u.get("seller") or "", u.get("label") or "未実現利益"
        amounts = u.get("amounts") or {}
        nodes: dict[str, str] = {}
        for y in YEARS3:
            amt = _num(amounts.get(y))
            r = (results.get(seller) or {}).get(y)
            if amt is None:
                continue
            if not r:
                warns[y].append(f"未実現利益「{label}」：売却元 {seller} の{YEAR_LABEL[y]}のデータがないため計算できません")
                continue
            base = f"X:{y}:U{uid}"
            tr.input(f"{base}:amount", f"{label}（未実現利益の残高・売却元 {seller}）", amt,
                     {"type": "manual", "path": f"consol_items.unrealized.{uid}.amounts.{y}", "note": "連結特有の項目（入力）"})
            rate_id = f"{r['p']}:rate:current:total"
            scy = cys.get(seller, {}).get(y) or {}
            taxable = _num(scy.get("taxable_income"))
            if taxable == 0 and not (scy.get("src") or {}).get("taxable_income"):
                taxable = None   # 出典のない0は未入力（前々期の期首残高用のデータなど）
            if amt > 0 and taxable is not None:
                cap_id = f"{base}:cap"
                tr.input(cap_id, f"売却元 {seller} の課税所得（売却年度・別表四）", taxable, _src(cys[seller][y], "taxable_income"))
                if amt <= max(taxable, 0):
                    tr.add(f"{base}:base", f"{label}の一時差異", amt, "{0}", [f"{base}:amount"],
                           note=f"売却元の課税所得 {taxable:,.0f}円 以下のため全額")
                else:
                    tr.add(f"{base}:base", f"{label}の一時差異（売却元の課税所得が上限）", max(taxable, 0), "{0}" if taxable > 0 else "0（課税所得なし）",
                           [cap_id] if taxable > 0 else [], note=f"未実現利益 {amt:,.0f}円 が売却元の課税所得を超えるため上限（税効果適用指針）")
                    warns[y].append(f"未実現利益「{label}」：売却元 {seller} の課税所得 {taxable:,.0f}円 を上限にしました（残高 {amt:,.0f}円）")
            elif amt < 0 and taxable is not None:
                # 未実現損失：売却元の売却年度の「当該未実現損失に係る損金を算入する前の課税所得」（課税所得 ＋ 未実現損失）が上限
                cap_id = f"{base}:cap"
                tr.input(cap_id, f"売却元 {seller} の課税所得（売却年度・別表四）", taxable, _src(cys[seller][y], "taxable_income"))
                pre_id = f"{base}:cap_loss"
                tr.add(pre_id, f"売却元 {seller} の未実現損失の損金算入前の課税所得", taxable - amt, "{0} − {1}", [cap_id, f"{base}:amount"],
                       note="課税所得 ＋ 未実現損失（税効果適用指針：未実現損失の消去に係る将来加算一時差異の上限）")
                if -amt <= max(taxable - amt, 0):
                    tr.add(f"{base}:base", f"{label}の一時差異（未実現損失）", amt, "{0}", [f"{base}:amount"],
                           note=f"損金算入前の課税所得 {taxable - amt:,.0f}円 以下のため全額")
                else:
                    cap = max(taxable - amt, 0)
                    tr.add(f"{base}:base", f"{label}の一時差異（未実現損失・損金算入前の課税所得が上限）", -cap,
                           "−{0}" if cap > 0 else "0（損金算入前の課税所得なし）", [pre_id] if cap > 0 else [],
                           note=f"未実現損失 {-amt:,.0f}円 が損金算入前の課税所得を超えるため上限（税効果適用指針）")
                    warns[y].append(f"未実現損失「{label}」：売却元 {seller} の損金算入前の課税所得 {cap:,.0f}円 を上限にしました（残高 {-amt:,.0f}円）")
            else:
                tr.add(f"{base}:base", f"{label}の一時差異", amt, "{0}", [f"{base}:amount"], note="売却元の課税所得が未入力のため上限の判定なし")
            jid_row = f"U{uid}"
            nid = f"J:{y}:{jid_row}"
            val = tr.get(f"{base}:base") * tr.get(rate_id)
            side = "dta" if val >= 0 else "dtl"
            tr.add(nid, f"{label}の繰延税金{'資産' if side == 'dta' else '負債（未実現損失）'}（自動計算）", val, "{0} × {1}",
                   [f"{base}:base", rate_id], note="売却元の売却年度（当期）の法定実効税率。その後の税率変更では見直さない")
            ln = _line(y, jid_row, UNREALIZED_CATEGORY, seller, "繰延税金資産" if side == "dta" else "繰延税金負債", val,
                       "未実現利益" if side == "dta" else "未実現損失", "", label, side)
            lines.append(ln)
            nodes[y] = nid
        for y in ("prior", "cur"):
            if y not in nodes:
                continue
            pv = nodes.get(PREV[y])
            row = f"U{uid}:pl"
            nid = f"J:{y}:{row}"
            if pv:
                v = -(tr.get(nodes[y]) - tr.get(pv))
                tr.add(nid, f"{label}の法人税等調整額（自動計算）", v, "−（{0} − {1}）", [nodes[y], pv])
            elif y == "cur":
                v = -tr.get(nodes[y])
                tr.add(nid, f"{label}の法人税等調整額（自動計算）", v, "−{0}", [nodes[y]], note="前期末の残高がないため0として計算")
            else:
                warns[y].append(f"未実現利益「{label}」：{YEAR_LABEL[PREV[y]]}末の残高がないため、{YEAR_LABEL[y]}の法人税等調整額を計算していません")
                continue
            lines.append(_line(y, row, UNREALIZED_CATEGORY, seller, "法人税等調整額", v, "", "一時差異", label, None))

    # ---- 2. 子会社の留保利益 ------------------------------------------------
    pcode = parent["code"] if parent else ""
    for rr in items.get("retained") or []:
        rid, sub, label = str(rr.get("id")), rr.get("company") or "", rr.get("label") or "子会社の留保利益"
        div = rr.get("dividend") or {}
        ex = _num(rr.get("exclusion"))
        wh = _num(rr.get("withholding")) or 0.0
        nodes = {}
        for y in YEARS3:
            d = _num(div.get(y))
            pres = (results.get(pcode) or {}).get(y)
            if d is None:
                continue
            if not pres:
                warns[y].append(f"子会社の留保利益「{label}」：親会社の{YEAR_LABEL[y]}のデータがないため計算できません")
                continue
            base = f"X:{y}:R{rid}"
            path = f"consol_items.retained.{rid}"
            tr.input(f"{base}:div", f"{sub} の配当の見込額（{label}）", d, {"type": "manual", "path": f"{path}.dividend.{y}", "note": "連結特有の項目（入力）"})
            tr.input(f"{base}:ex", "受取配当等の益金不算入割合", 1.0 if ex is None else ex, {"type": "manual", "path": f"{path}.exclusion"}, unit="rate")
            tr.input(f"{base}:wh", "外国源泉税率", wh, {"type": "manual", "path": f"{path}.withholding"}, unit="rate")
            rate_id = f"{pres['p']}:rate:near:total"
            dtl = tr.add(f"{base}:dtl", f"{label}の繰延税金負債（自動計算）",
                         d * (1 - tr.get(f"{base}:ex")) * tr.get(rate_id) + d * wh,
                         "{0} ×（1 − {1}）× {2} ＋ {0} × {3}", [f"{base}:div", f"{base}:ex", rate_id, f"{base}:wh"],
                         note="配当を受け取る翌期の親会社の法定実効税率。益金に算入される部分と外国源泉税（損金不算入）")
            row = f"R{rid}"
            tr.add(f"J:{y}:{row}", f"{label}の繰延税金負債（連結仕訳の形・貸方）", -dtl, "−{0}", [f"{base}:dtl"])
            lines.append(_line(y, row, RETAINED_CATEGORY, pcode, "繰延税金負債", -dtl, "子会社の留保利益", "", label, "dtl"))
            nodes[y] = f"{base}:dtl"
        for y in ("prior", "cur"):
            if y not in nodes:
                continue
            pv = nodes.get(PREV[y])
            row = f"R{rid}:pl"
            nid = f"J:{y}:{row}"
            if pv:
                v = tr.get(nodes[y]) - tr.get(pv)
                tr.add(nid, f"{label}の法人税等調整額（自動計算）", v, "{0} − {1}", [nodes[y], pv])
            elif y == "cur":
                v = tr.get(nodes[y])
                tr.add(nid, f"{label}の法人税等調整額（自動計算）", v, "{0}", [nodes[y]], note="前期末の残高がないため0として計算")
            else:
                warns[y].append(f"子会社の留保利益「{label}」：前々期末の配当の見込額がないため、前期の法人税等調整額を計算していません")
                continue
            lines.append(_line(y, row, RETAINED_CATEGORY, pcode, "法人税等調整額", v, "", "子会社の留保利益", label, None))

    # 取り込んだ連結仕訳にも同じ注記項目の繰延税金があれば、二重計上の確認を促す
    for y in YEARS3:
        for ni, kind in (("未実現利益", "unrealized"), ("子会社の留保利益", "retained")):
            if any(ln["year"] == y and ln.get("auto") and ln["note_item"] == ni for ln in lines) and \
                    any(ln["year"] == y and ln["note_item"] == ni and ln["acct_type"] in ("繰延税金資産", "繰延税金負債") for ln in imported):
                warns[y].append(f"連結仕訳のExcelにも「{ni}」の繰延税金があります。連結特有の項目の自動計算と二重になっていないか確認してください")
    return lines, warns
