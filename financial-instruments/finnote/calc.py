"""金融商品注記の計算（会社別 → 連結）

すべての数値を計算ノード（trace.py）として記録し、注記の数値から会社別・銘柄別・キャッシュ・フロー別・
収集パッケージの行（またはPDF・手入力）までたどれるようにする。

会社別（<会社>:<年度>:...）
  fx                      期末レート（在外子会社）
  it:<ID>:book / fv / cost / red     明細の計上額・時価・取得原価・償還額（現地通貨）
  it:<ID>:book_j ...      円換算（＝ 現地通貨 × 期末レート）。円の会社は換算ノードを作らない
  it:<ID>:dr              割引率
  it:<ID>:cf:<k>:p / i / amt / days / t / df / pv   割引計算の各回
  it:<ID>:bk:<区分>       期日区分ごとの元本（償還予定額・返済予定額）
  acct:<科目>:book / tb:<科目> / acct:<科目>:tbdiff   試算表との照合
連結（C:<年度>:<表>:<行>:<列>）
  グループ内取引があるときは「消去前 − グループ内取引の消去」の式にする
"""
from __future__ import annotations

import calendar
import math
import re
from datetime import date

from .masters import ACC, ACCOUNTS, BUCKETS, FV_METHODS, HOLDINGS, ROW_LABELS, SEC_TYPES, TECHNIQUE_TEXT, row_key
from .trace import Trace

YEARS = ["prior", "cur"]
# 借入金・貸付金として返済予定・利息・借入先別の集計をする科目
LOAN_ACCTS = ("lt_loans", "deposits", "st_loans", "bonds", "lt_debt", "lease")


def months_between(a: date, b: date) -> int:
    return (b.year - a.year) * 12 + (b.month - a.month)


def lender_of(it: dict, ic: str, cos: dict) -> tuple[str, str]:
    """借入先・貸付先の集計キーと表示名。グループ会社なら会社コード、それ以外は「名称／支店」"""
    if ic:
        return f"group:{ic}", f"{ic} {cos.get(ic, '')}（グループ会社）".replace("  ", " ")
    name = (it.get("lender") or "").strip() or (it.get("name") or "").strip() or "（借入先・貸付先の記入なし）"
    br = (it.get("branch") or "").strip()
    return f"ext:{name}／{br}", name + (f"／{br}" if br else "")


# ---- 日付 --------------------------------------------------------------------------
def d(s) -> date | None:
    """日付（YYYY-MM-DD・YYYY/MM/DD）。Web版（calc.js）と同じく、この形だけを受け付ける"""
    if not s:
        return None
    if isinstance(s, date):
        return s
    m = re.fullmatch(r"([0-9]{4})-([0-9]{2})-([0-9]{2})", str(s)[:10].replace("/", "-"))
    try:
        return date(int(m[1]), int(m[2]), int(m[3])) if m else None
    except ValueError:
        return None


def add_months(x: date, m: int) -> date:
    y, mo = divmod(x.month - 1 + m, 12)
    y += x.year
    mo += 1
    last = calendar.monthrange(y, mo)[1]
    # 月末から月末へ（3/31 → 9/30 → 3/31）
    day = last if x.day == calendar.monthrange(x.year, x.month)[1] else min(x.day, last)
    return date(y, mo, day)


def bucket_of(pay: date, fy_end: date, kind: str) -> str:
    for key, _label, years in BUCKETS[kind]:
        if years is None or pay <= add_months(fy_end, 12 * years):
            return key
    return BUCKETS[kind][-1][0]


_NUM_RE = re.compile(r"[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?")


def num(v) -> float | None:
    """数値（文字は半角の数字・小数点・符号・指数だけを受け付ける。Web版と同じ規則）"""
    if v is None or v == "":
        return None
    if isinstance(v, (bool, int, float)):
        return float(v)
    s = str(v).strip()
    return float(s) if _NUM_RE.fullmatch(s) else None


def days_basis(group: dict) -> int:
    b = num(group.get("days_basis"))
    return int(b) if b and b > 0 else 365


# ---- 表示額 -------------------------------------------------------------------------
def shown(v: float, group: dict) -> int:
    """注記の表示額。円未満6桁で丸めてから単位に直し、切捨て（0方向）または四捨五入（0から遠い方へ）"""
    unit = 1_000_000 if group.get("unit") == "million" else 1000
    x = round(v, 6) / unit
    if group.get("rounding") == "round":
        return int(math.copysign(math.floor(abs(x) + 0.5), x))
    return int(x)  # 0方向への切捨て（Excel の TRUNC と同じ）


# ---- 区分の判定 ---------------------------------------------------------------------
def measure_of(it: dict) -> str:
    a = ACC.get(it.get("account")) or {}
    if it.get("account") == "securities":
        h = it.get("holding") or "afs"
        return {"afs": "fv", "htm": "amort", "affil": "amort", "no_market": "nomkt"}.get(h, "fv")
    if it.get("account") == "derivatives":
        return "fv"
    if a.get("short"):
        return "omit"
    return "amort"


def method_of(it: dict, measure: str) -> str | None:
    if measure in ("omit", "nomkt"):
        return None
    if it.get("fv_method") in FV_METHODS:
        return it["fv_method"]
    if it.get("account") == "securities":
        return "quoted"
    if it.get("account") == "derivatives":
        return "manual"
    return "dcf"


def guess_level(it: dict, method: str) -> tuple[int, list[tuple[str, bool]]]:
    """時価のレベルの自動判定。判定の記録（条件と結果）も返す"""
    steps: list[tuple[str, bool]] = []
    if method == "quoted":
        steps.append(("相場価格を用いている", True))
        active = (it.get("sec_type") or "stock") != "bond"
        steps.append(("活発な市場における無調整の相場価格である（株式・上場投資信託など。債券は通常は活発な市場とはいえない）", active))
        return (1 if active else 2), steps
    steps.append(("相場価格を用いている", False))
    unobs = bool(it.get("unobservable"))
    steps.append(("時価の算定に重要な観察できないインプットを用いている", unobs))
    return (3 if unobs else 2), steps


# ---- 会社別の計算 ---------------------------------------------------------------------
class Company:
    def __init__(self, tr: Trace, code: str, y: str, co: dict, cy: dict, group: dict, codes: set[str], cos: dict | None = None):
        self.tr, self.code, self.y, self.co, self.cy, self.group, self.codes = tr, code, y, co, cy, group, codes
        self.cos = cos or {}
        self.P = f"{code}:{y}"
        self.cur = (cy.get("currency") or co.get("currency") or "JPY").upper()
        self.foreign = self.cur != "JPY"
        self.u = "yen" if not self.foreign else f"fc:{self.cur}"
        self.fy_end = d(cy.get("fy_end"))
        self.warnings: list[dict] = []
        self.items: dict[str, dict] = {}
        self.recs: list[dict] = []      # 注記の集計に使う明細（円換算後のノードID）
        self.brecs: list[dict] = []     # 期日区分の明細
        self.cfrecs: list[dict] = []    # 割引計算の各回（Excel用）
        self.tol = 0.005 if self.foreign else 0.5

    def warn(self, text: str, tab: str, item: str | None = None) -> None:
        self.warnings.append({"text": text, "tab": tab, "item": item})

    def src(self, path: str, note: str | None = None) -> dict:
        s = (self.cy.get("src") or {}).get(path)
        return s or {"type": "manual", "path": path, **({"note": note} if note else {})}

    def J(self, nid: str) -> str:
        """円換算のノード（円の会社はそのまま）"""
        if not self.foreign:
            return nid
        n = self.tr.nodes[nid]
        jid = nid + "_j"
        self.tr.add(jid, n["label"] + "（円換算）", n["value"] * self.tr.get(f"{self.P}:fx"), "{0} × {1}", [nid, f"{self.P}:fx"])
        return jid

    def run(self) -> dict:
        tr, P, cy = self.tr, self.P, self.cy
        if self.fy_end is None:
            self.warn("期末日が入力されていません（期日区分・割引計算ができません）", "basic")
        if self.foreign:
            rate = num((cy.get("fx") or {}).get("rate"))
            if not rate:
                self.warn(f"期末レート（{self.cur}→円）が入力されていません", "basic")
            tr.input(f"{P}:fx", f"期末レート（1{self.cur}あたり円）", rate or 0.0, self.src("fx.rate", (cy.get("fx") or {}).get("basis")), unit="fx")
        # 明細IDの重複・空欄は保存時（store.set_cy → models.normalize_ids）に直している。ここは保存を経ない状態のための予備の検査
        seen: set = set()
        for n, it in enumerate(cy.get("items") or []):
            if it.get("id") in seen or not it.get("id"):
                new = f"{it.get('id') or 'noid'}_dup{n}"
                self.warn(f"「{it.get('name') or ''}」の明細IDが重複（または空欄）のため、別のID（{new}）として計算しました。収集パッケージを取り込み直すか、行を入れ直してください",
                          ACC.get(it.get("account"), {}).get("group", "sec"), it.get("id"))
                it = {**it, "id": new}
            seen.add(it["id"])
            try:
                self.item(it)
            except Exception as e:  # noqa: BLE001  1行の誤りで全体を止めない
                self.warn(f"「{it.get('name') or it.get('id')}」を計算できませんでした：{e}", ACC.get(it.get("account"), {}).get("group", "sec"), it.get("id"))
        self.reconcile()
        return {"items": self.items, "warnings": self.warnings, "currency": self.cur, "foreign": self.foreign, "P": P,
                "fy_end": cy.get("fy_end")}

    # ---- 明細1行 ------------------------------------------------------------------
    def item(self, it: dict) -> None:
        tr, P = self.tr, self.P
        acct = ACC.get(it.get("account"))
        iid = it["id"]
        I = f"{P}:it:{iid}"
        tab = acct["group"] if acct else "sec"
        if not acct:
            self.warn(f"「{it.get('name')}」の科目「{it.get('account')}」がマスタにありません", tab, iid)
            return
        nm = it.get("name") or acct["label"]
        meas = measure_of(it)
        meth = method_of(it, meas)
        sp = f"items.{iid}"
        info: dict = {"account": acct["key"], "measure": meas, "method": meth, "name": nm, "node": {}}
        self.items[iid] = info

        book_v = num(it.get("book"))
        if book_v is None:
            self.warn(f"「{nm}」の計上額が空欄です", tab, iid)
        tr.input(f"{I}:book", f"{nm} 計上額", book_v or 0.0, self.src(f"{sp}.book"), unit=self.u)
        info["node"]["book"] = self.J(f"{I}:book")

        # ---- 償還（返済）予定額：額面など計上額と異なる場合。返済条件から作る各回の元本・期日区分の基礎
        info["base"] = f"{I}:book"
        if num(it.get("redemption")) is not None:
            tr.input(f"{I}:red", f"{nm} 償還（返済）予定額", num(it["redemption"]), self.src(f"{sp}.redemption"), unit=self.u)
            info["base"] = f"{I}:red"

        # ---- 期日のスケジュール（割引計算・期日区分の両方に使う）
        sched = self.schedule(it, I, nm, tab, info["base"])
        info["sched"] = [{"k": r["k"], "date": r["date"].isoformat(), "gen": r["gen"]} for r in sched]
        info["terms"] = it.get("terms")
        t_ = it.get("terms") or {}
        info.update(lender=(it.get("lender") or "").strip(), branch=(it.get("branch") or "").strip(), start=d(it.get("start")).isoformat() if d(it.get("start")) else None,
                    anchor=d(it.get("anchor")).isoformat() if d(it.get("anchor")) else None, collateral=(it.get("collateral") or "").strip(),
                    maturity=d(it.get("maturity")).isoformat() if d(it.get("maturity")) else None,
                    rate=num(t_.get("rate")) if t_ and t_.get("method") else None)

        # ---- グループ内取引・借入先・利息（時価から経過利息を除くため、時価より先に）
        ic = (it.get("ic") or "").strip()
        if ic and ic not in self.codes:
            self.warn(f"「{nm}」のグループ内相手先「{ic}」は会社の一覧にありません（連結消去の対象になりません）", tab, iid)
        if ic == self.code:
            self.warn(f"「{nm}」のグループ内相手先が自社になっています", tab, iid)
        info["ic"] = ic if ic in self.codes and ic != self.code else ""
        info["lender_key"], info["lender_label"] = lender_of(it, info["ic"], self.cos)
        if acct["key"] in LOAN_ACCTS:
            self.interest(it, I, nm, acct, sched, tab, info)

        # ---- 時価
        if meas in ("fv", "amort"):
            if meth == "dcf":
                if not self.discount(it, I, nm, sched, tab):
                    meth = "dcf_fallback"   # 暫定値：評価技法の文例・レベルの確認の対象にしない
                    info["method"] = meth
            elif meth == "book" or (num(it.get("fv")) is None and meas == "fv"):
                tr.add(f"{I}:fv", f"{nm} 時価", tr.get(f"{I}:book"), "{0}", [f"{I}:book"],
                       note="時価は帳簿価額と近似（計上額をそのまま用いる）" if meth == "book" else "時価で計上しているため計上額＝時価",
                       unit=self.u)
            else:
                fv = num(it.get("fv"))
                if fv is None:
                    self.warn(f"「{nm}」の時価が空欄です（算定方法：{FV_METHODS[meth]}）", tab, iid)
                tr.input(f"{I}:fv", f"{nm} 時価", fv or 0.0, self.src(f"{sp}.fv"), unit=self.u)
            info["node"]["fv"] = self.J(f"{I}:fv")
            jb, jf = info["node"]["book"], info["node"]["fv"]
            tr.add(f"{I}:diff", f"{nm} 差額（時価 − 計上額）", tr.get(jf) - tr.get(jb), "{0} − {1}", [jf, jb])
            info["node"]["diff"] = f"{I}:diff"
            if meas == "fv" and abs(tr.get(f"{I}:fv") - tr.get(f"{I}:book")) > self.tol:
                self.warn(f"「{nm}」は時価で計上する区分ですが、計上額と時価が一致しません", tab, iid)
            lv, steps = guess_level(it, meth)
            final = int(it["level"]) if it.get("level") in (1, 2, 3, "1", "2", "3") else lv
            info.update(level=final, level_guess=lv, level_steps=steps, level_override=final != lv)
            if meth == "dcf_fallback":
                pass   # 時価が暫定値のため、レベルの理由は確認しない（割引計算の確認事項を先に解消する）
            elif final != lv and not (it.get("level_reason") or "").strip():
                self.warn(f"「{nm}」のレベルを自動判定（レベル{lv}）からレベル{final}に変えた理由が空欄です", tab, iid)
            if final == 3 and meth != "dcf_fallback" and not (it.get("level_reason") or "").strip():
                self.warn(f"「{nm}」はレベル3ですが、観察できないインプットの説明（レベルの理由）が空欄です", tab, iid)

        if acct["key"] == "securities" and it.get("holding") != "no_market" and it.get("sec_type") not in ("stock", "bond", "other"):
            self.warn(f"「{nm}」の種類（株式・債券・その他）が空欄のため、レベル別内訳・その他有価証券の表に入りません", tab, iid)

        # ---- 取得原価（その他有価証券）
        if acct["key"] == "securities" and (it.get("holding") or "afs") == "afs":
            cost = num(it.get("cost"))
            if cost is None:
                self.warn(f"「{nm}」の取得原価が空欄です（その他有価証券の注記に必要）", tab, iid)
            tr.input(f"{I}:cost", f"{nm} 取得原価", cost or 0.0, self.src(f"{sp}.cost"), unit=self.u)
            info["node"]["cost"] = self.J(f"{I}:cost")

        # ---- 期日区分
        self.buckets(it, I, nm, acct, meas, sched, tab, info)


        # ---- 注記の集計用の明細
        rk = row_key(acct["key"], it.get("holding"))
        if acct["key"] == "derivatives":
            rk = "derivatives:a" if tr.get(f"{I}:fv") >= 0 else "derivatives:l"
        rec = {"year": self.y, "co": self.code, "item": iid, "name": nm, "acct": acct["key"], "rowkey": rk,
               "measure": meas, "method": meth or "", "level": info.get("level") or 0, "sectype": it.get("sec_type") or "",
               "ic": "グループ内" if info["ic"] else "外部", "icco": info["ic"], "currency": self.cur,
               "book": info["node"]["book"], "fv": info["node"].get("fv"), "cost": info["node"].get("cost"),
               "book_fc": f"{I}:book", "fv_fc": f"{I}:fv" if meas in ("fv", "amort") else None,
               "cost_fc": f"{I}:cost" if info["node"].get("cost") else None,
               "fx": f"{P}:fx" if self.foreign else None, "afs_side": "", "dr_basis": info.get("dr_basis", ""),
               "side": acct["side"], "lender_key": info["lender_key"], "lender_label": info["lender_label"],
               "acc": info["node"].get("acc"), "yint": info["node"].get("yint"),
               "acc_fc": f"{I}:acc" if f"{I}:acc" in tr.nodes and meth == "dcf" else None}
        if rk == "derivatives:l":
            tr.add(f"{I}:fv_abs", f"{nm} 時価（負債の表示額＝符号を反転）", -tr.get(rec["fv"]), "{0} × −1", [rec["fv"]])
            rec["fv_abs"] = f"{I}:fv_abs"
        if rec["cost"]:
            gain = tr.get(rec["book"]) > tr.get(rec["cost"])
            rec["afs_side"] = "gain" if gain else "loss"
            info["afs_side"] = rec["afs_side"]
        self.recs.append(rec)
        info["rowkey"] = rk

    # ---- キャッシュ・フローのスケジュール ------------------------------------------------
    def schedule(self, it: dict, I: str, nm: str, tab: str, base: str) -> list[dict]:
        """返済・償還の各回（元本・利息のノードID）。明細のキャッシュ・フロー表があればそれを使い、
        なければ返済条件（返済方法・契約利率・間隔・最終期日）から作る"""
        tr, iid = self.tr, it["id"]
        out = []
        self.grid_info = None
        if not self.fy_end:
            return []
        cfs = [(idx, r) for idx, r in enumerate(it.get("cf") or []) if d(r.get("date"))]
        if len(cfs) < len(it.get("cf") or []):
            self.warn(f"「{nm}」の返済予定表に支払日が空欄・誤りの行があります（計算に含めていません）", tab, iid)
        if cfs:
            for k, (idx, r) in enumerate(sorted(cfs, key=lambda x: (d(x[1]["date"]), x[0]))):
                p = f"{I}:cf:{k}:p"
                i = f"{I}:cf:{k}:i"
                tr.input(p, f"{nm} 第{k + 1}回 元本（{r['date']}）", num(r.get("principal")) or 0.0,
                         self.src(f"items.{iid}.cf.{idx}.principal"), unit=self.u)
                tr.input(i, f"{nm} 第{k + 1}回 利息（{r['date']}）", num(r.get("interest")) or 0.0,
                         self.src(f"items.{iid}.cf.{idx}.interest"), unit=self.u)
                out.append({"k": k, "date": d(r["date"]), "p": p, "i": i, "gen": False})
            return out
        t = it.get("terms") or {}
        mat = d(it.get("maturity"))
        if not t or not t.get("method") or not mat or not self.fy_end:
            return []
        fq = num(t.get("freq"))
        freq = int(fq) if fq else (12 if t.get("method") == "bullet" else 6)
        if freq < 1 or freq > 120:
            self.warn(f"「{nm}」の返済・利払の間隔（{t.get('freq')}か月）が1〜120か月の範囲外のため、返済予定を作れません", tab, iid)
            return []
        if mat <= self.fy_end:
            self.warn(f"「{nm}」の最終期日（{mat}）が期末日以前です", tab, iid)
            return []
        anchor = d(it.get("anchor")) or self.fy_end
        j = months_between(anchor, self.fy_end) // freq - 1
        while add_months(anchor, freq * j) > self.fy_end:
            j -= 1
        while add_months(anchor, freq * (j + 1)) <= self.fy_end:
            j += 1
        j0 = j   # 期末日以前の直近の約定日
        dates, grid = [], []
        while True:
            j += 1
            x = add_months(anchor, freq * j)
            if x >= mat:
                dates.append(mat)
                grid.append(x == mat)
                break
            if add_months(anchor, freq * (j + 1)) > mat and (mat - x).days <= 7:
                dates.append(mat)   # 最終期日が約定日の数日後（休日による調整など）：その約定日の返済とみなす
                grid.append(True)
                break
            dates.append(x)
            grid.append(True)
        n = len(dates)
        start_note = f"期末日 {self.fy_end} から" if not d(it.get("anchor")) else f"基準日 {anchor} から（期末日 {self.fy_end} より後の約定日）"
        tr.add(f"{I}:n", f"{nm} 返済回数", n, None, [], src={"type": "calc", "note": f"{start_note} {freq}か月ごと、最終期日 {mat} まで：{n}回"},
               unit="count", kind="input")
        last = add_months(anchor, freq * j0)
        st = d(it.get("start"))
        from_start = bool(st and last < st <= self.fy_end)   # 直前の約定日より後に実行した：第1回の利息・経過利息は実行日から
        self.grid_info = {"anchor": anchor, "freq": freq, "j0": j0, "last": last, "acc_from": st if from_start else last, "from_start": from_start}
        tr.input(f"{I}:crate", f"{nm} 契約利率", num(t.get("rate")) or 0.0, self.src(f"items.{iid}.terms.rate"), unit="rate")
        bal = f"{I}:cf:0:bal"
        tr.add(bal, f"{nm} 第1回 期首元本", tr.get(base), "{0}", [base], unit=self.u)
        prev = st if from_start else last
        for k, x in enumerate(dates):
            p, i = f"{I}:cf:{k}:p", f"{I}:cf:{k}:i"
            if t["method"] == "equal":
                tr.add(p, f"{nm} 第{k + 1}回 元本（{x}・元金均等）", tr.get(base) / n, "{0} ÷ {1}", [base, f"{I}:n"], unit=self.u)
            elif k == n - 1:
                tr.add(p, f"{nm} 第{k + 1}回 元本（{x}・満期一括）", tr.get(bal), "{0}", [bal], unit=self.u)
            else:
                tr.add(p, f"{nm} 第{k + 1}回 元本（{x}）", 0.0, "0（満期一括返済のため）", [], unit=self.u)
            basis = days_basis(self.group)
            if grid[k] and not (k == 0 and from_start):   # 約定日どおり＝1期間
                tr.add(i, f"{nm} 第{k + 1}回 利息（{x}）", tr.get(bal) * tr.get(f"{I}:crate") * freq / 12,
                       "{0} × {1} × %d ÷ 12" % freq, [bal, f"{I}:crate"], unit=self.u,
                       note=f"利息 ＝ 期首元本 × 契約利率 × {freq}か月 ÷ 12か月")
            else:   # 最終回が1期間より短い（端数期間）：日割り
                pd = f"{I}:cf:{k}:pdays"
                dd = (x - prev).days
                tr.add(pd, f"{nm} 第{k + 1}回 利息の計算日数", dd, None, [], unit="days", kind="input",
                       src={"type": "calc", "note": (f"実行日 {prev} から {x} まで：{dd}日（実行日からの日割り）" if k == 0 and from_start
                                                     else f"前回の約定日 {prev} から {x} まで：{dd}日（1期間 {freq}か月より短い端数期間）")})
                tr.add(i, f"{nm} 第{k + 1}回 利息（{x}・端数期間）", tr.get(bal) * tr.get(f"{I}:crate") * dd / basis,
                       "{0} × {1} × {2} ÷ %d" % basis, [bal, f"{I}:crate", pd], unit=self.u,
                       note=f"端数期間の利息 ＝ 期首元本 × 契約利率 × 日数 ÷ {basis}（割引計算と同じ日数の基準）")
            prev = x
            out.append({"k": k, "date": x, "p": p, "i": i, "gen": True})
            if k < n - 1:
                nb = f"{I}:cf:{k + 1}:bal"
                tr.add(nb, f"{nm} 第{k + 2}回 期首元本", tr.get(bal) - tr.get(p), "{0} − {1}", [bal, p], unit=self.u)
                bal = nb
        return out

    # ---- 割引計算 ------------------------------------------------------------------
    def discount(self, it: dict, I: str, nm: str, sched: list[dict], tab: str) -> bool:
        """割引計算。キャッシュ・フローがなく計算できないときは暫定的に計上額を時価とし、False を返す"""
        tr, iid, acct = self.tr, it["id"], it["account"]
        basis = days_basis(self.group)
        if not sched:
            self.warn(f"「{nm}」は割引計算で時価を算定しますが、キャッシュ・フロー（期末日と、返済予定表または返済条件・最終期日）がないため、暫定的に計上額を時価としています", "dcf", iid)
            self.items[iid]["dr_basis"] = ""
            tr.add(f"{I}:fv", f"{nm} 時価（暫定：計上額）", tr.get(f"{I}:book"), "{0}", [f"{I}:book"], unit=self.u,
                   note="割引計算に必要なキャッシュ・フローがないため、暫定的に計上額を用いています（確認事項を参照）")
            return False
        if num(it.get("dr")) is not None:
            dr = tr.input(f"{I}:dr", f"{nm} 割引率", num(it["dr"]), self.src(f"items.{iid}.dr", it.get("dr_basis")), unit="rate")
            drid = f"{I}:dr"
        else:
            dd = (self.cy.get("dr") or {}).get(acct) or {}
            drid = f"{self.P}:dr:{acct}"
            it = {**it, "dr_basis": it.get("dr_basis") or dd.get("basis") or ""}
            if drid not in tr.nodes:
                if num(dd.get("rate")) is None:
                    self.warn(f"{ACC[acct]['label']}の割引率が入力されていません（明細ごと、または科目の既定値）", "dcf", iid)
                tr.input(drid, f"{ACC[acct]['label']}の割引率（既定値）", num(dd.get("rate")) or 0.0,
                         self.src(f"dr.{acct}.rate", dd.get("basis")), unit="rate")
            dr = tr.get(drid)
        self.items[iid]["dr_basis"] = (it.get("dr_basis") or "").strip()
        pvs = []
        for r in sched:
            k = r["k"]
            C = f"{I}:cf:{k}"
            tr.add(f"{C}:amt", f"{nm} 第{k + 1}回 元利金", tr.get(r["p"]) + tr.get(r["i"]), "{0} ＋ {1}", [r["p"], r["i"]], unit=self.u)
            days = (r["date"] - self.fy_end).days if self.fy_end else 0
            if days < 0:
                self.warn(f"「{nm}」の第{k + 1}回（{r['date']}）は期末日より前です", "dcf", iid)
            tr.add(f"{C}:days", f"{nm} 第{k + 1}回 期末日からの日数", days, None, [],
                   src={"type": "calc", "note": f"支払日 {r['date']} − 期末日 {self.fy_end} ＝ {days}日"}, unit="days", kind="input")
            tr.add(f"{C}:t", f"{nm} 第{k + 1}回 期間（年）", days / basis, "{0} ÷ %d" % basis, [f"{C}:days"], unit="year")
            df = 1 / (1 + dr) ** (days / basis)
            tr.add(f"{C}:df", f"{nm} 第{k + 1}回 割引係数", df, "1 ÷ （1 ＋ {0}）^{1}", [drid, f"{C}:t"], unit="ratio",
                   note="割引係数 ＝ 1 ÷（1 ＋ 割引率）の（期間）乗。年複利・日数÷%d" % basis)
            tr.add(f"{C}:pv", f"{nm} 第{k + 1}回 現在価値", tr.get(f"{C}:amt") * df, "{0} × {1}", [f"{C}:amt", f"{C}:df"], unit=self.u)
            tr.add(f"{C}:disc", f"{nm} 第{k + 1}回 割引額（元利金 − 現在価値）", tr.get(f"{C}:amt") - tr.get(f"{C}:pv"), "{0} − {1}", [f"{C}:amt", f"{C}:pv"], unit=self.u)
            pvs.append(f"{C}:pv")
            self.cfrecs.append({"year": self.y, "co": self.code, "item": iid, "name": nm, "k": k + 1, "date": r["date"].isoformat(),
                                "fy_end": self.fy_end.isoformat() if self.fy_end else "", "p": r["p"], "i": r["i"], "dr": drid,
                                "df": f"{C}:df", "pv": f"{C}:pv", "basis": basis, "currency": self.cur})
        if f"{I}:acc" in tr.nodes:
            tr.sum(f"{I}:pvsum", f"{nm} 割引現在価値の合計（経過利息を含む）", pvs, unit=self.u, note="各回の元利金の現在価値の合計")
            tr.add(f"{I}:fv", f"{nm} 時価（割引現在価値 − 経過利息）", tr.get(f"{I}:pvsum") - tr.get(f"{I}:acc"), "{0} − {1}", [f"{I}:pvsum", f"{I}:acc"], unit=self.u,
                   note="次回の利息には期末日までの経過利息（未収・未払利息として別に計上）が含まれるため、計上額と比べられるよう時価から除く")
        else:
            tr.sum(f"{I}:fv", f"{nm} 時価（割引現在価値）", pvs, unit=self.u, note="各回の元利金の現在価値の合計")
        return True

    # ---- 利息（当期の受取・支払利息、期末の未収・未払利息） --------------------------------------
    def interest(self, it, I, nm, acct, sched, tab, info) -> None:
        """返済条件（利率・間隔・基準日）から作った返済予定がある明細について、
        未収・未払利息 ＝ 期末残高 × 利率 × 直前の約定日から期末日までの日数 ÷ 365、
        当期の利息 ＝ Σ（期中の各期間の残高 × 利率 × 日数 ÷ 365）を求める（元金均等は過去も同じ元本額を返済したものとして推定）"""
        tr = self.tr
        g = self.grid_info
        if not sched or not g or not sched[0]["gen"]:
            if info["ic"] and acct["side"] != "deriv":
                self.warn(f"「{info['name']}」はグループ内取引ですが、返済条件（返済方法・利率・間隔・基準日）から作った返済予定がないため、消去する利息・未収未払利息を計算できません（返済予定表を手入力した明細は対象外）", tab, it["id"])
            return
        basis = days_basis(self.group)
        base = info["base"]
        asset = acct["side"] == "asset"
        last = g["acc_from"]
        if not d(it.get("anchor")) and (num((it.get("terms") or {}).get("rate")) or 0) != 0:
            self.warn(f"「{nm}」の利払・返済の基準日が空欄のため、期末日を約定日とみなしています（未収・未払利息は0。詳細で基準日を入力してください）", tab, it["id"])
        ad = (self.fy_end - last).days
        tr.add(f"{I}:accdays", f"{nm} 未収・未払利息の日数", ad, None, [], unit="days", kind="input",
               src={"type": "calc", "note": f"{'実行日' if g['from_start'] else '直前の約定日'} {last} から期末日 {self.fy_end} まで：{ad}日"})
        tr.add(f"{I}:acc", f"{nm} {'未収利息' if asset else '未払利息'}（期末日まで日割り）", tr.get(base) * tr.get(f"{I}:crate") * ad / basis,
               "{0} × {1} × {2} ÷ %d" % basis, [base, f"{I}:crate", f"{I}:accdays"], unit=self.u,
               note=f"期末残高 × 利率 × 直前の約定日（期中の実行ならその日）から期末日までの日数 ÷ {basis}")
        # 当期の利息：期首（前期末の翌日）〜期末日を、約定日で区切って日割り
        ys = add_months(self.fy_end, -12)
        start = d(it.get("start"))
        grid_past = []
        jj = g["j0"]
        while True:
            x = add_months(g["anchor"], g["freq"] * jj)
            if x <= ys:
                break
            grid_past.insert(0, x)
            jj -= 1
        points = sorted({ys, self.fy_end, *grid_past})
        equal = (it.get("terms") or {}).get("method") == "equal"
        inst = f"{I}:cf:0:p"
        ids = []
        for q in range(len(points) - 1):
            a, b = points[q], points[q + 1]
            if start and b <= start:
                continue
            a2 = max(a, start) if start else a
            c = sum(1 for x in grid_past if b <= x <= self.fy_end) if equal else 0
            Q = f"{I}:yi:{q}"
            if c:
                tr.add(f"{Q}:bal", f"{nm} 当期の利息 期間{q + 1}の残高（{a2}〜{b}）", tr.get(base) + tr.get(inst) * c, "{0} ＋ {1} × %d" % c, [base, inst], unit=self.u,
                       note=f"期末残高に、この期間の後〜期末日に返済した{c}回分の元本を足し戻した額（元金均等は毎回同じ元本額として推定）")
            else:
                tr.add(f"{Q}:bal", f"{nm} 当期の利息 期間{q + 1}の残高（{a2}〜{b}）", tr.get(base), "{0}", [base], unit=self.u)
            dd = (b - a2).days
            tr.add(f"{Q}:days", f"{nm} 当期の利息 期間{q + 1}の日数", dd, None, [], unit="days", kind="input",
                   src={"type": "calc", "note": f"{a2} の翌日から {b} まで：{dd}日" + ("（実行日から）" if start and a2 == start else "")})
            tr.add(f"{Q}:int", f"{nm} 当期の利息 期間{q + 1}", tr.get(f"{Q}:bal") * tr.get(f"{I}:crate") * dd / basis, "{0} × {1} × {2} ÷ %d" % basis,
                   [f"{Q}:bal", f"{I}:crate", f"{Q}:days"], unit=self.u)
            ids.append(f"{Q}:int")
        tr.sum(f"{I}:yint", f"{nm} 当期の{'受取' if asset else '支払'}利息（日割りの積上げ・推定）", ids, unit=self.u,
               note="期首から期末日までを約定日で区切り、各期間の残高 × 利率 × 日数 ÷ %d の合計" % basis)
        info["node"]["acc"] = self.J(f"{I}:acc")
        info["node"]["yint"] = self.J(f"{I}:yint")

    # ---- 期日区分 ------------------------------------------------------------------
    def buckets(self, it, I, nm, acct, meas, sched, tab, info) -> None:
        tr = self.tr
        kind = acct["bucket"]
        if not kind or meas == "nomkt" or not self.fy_end:
            return
        if acct["key"] == "securities":
            if it.get("holding") not in ("htm", "afs"):
                return
            if not (it.get("holding") == "htm" or it.get("sec_type") == "bond" or it.get("maturity")):
                return   # 株式など満期のないもの
        base = info["base"]
        groups: dict[str, list[str]] = {}
        if sched:
            for r in sched:
                groups.setdefault(bucket_of(r["date"], self.fy_end, kind), []).append(r["p"])
                if r["date"] <= self.fy_end:
                    self.warn(f"「{nm}」の返済日 {r['date']} が期末日以前です（1年以内に含めました）", tab, it["id"])
        elif d(it.get("maturity")):
            groups[bucket_of(d(it["maturity"]), self.fy_end, kind)] = [base]
        elif acct["short"]:
            groups["y1"] = [base]
        else:
            if acct["key"] != "deposits":
                self.warn(f"「{nm}」の期日（最終期日または返済予定表）が空欄のため、{'償還' if kind == 'asset' else '返済'}予定額に含めていません", tab, it["id"])
            return
        label = {k: lab for k, lab, _ in BUCKETS[kind]}
        tot = []
        for b, refs in groups.items():
            nid = f"{I}:bk:{b}"
            if len(refs) == 1 and not sched:
                tr.add(nid, f"{nm} {label[b]}", tr.get(refs[0]), "{0}", refs, unit=self.u)
            else:
                tr.sum(nid, f"{nm} {label[b]}（元本）", refs, unit=self.u)
            tot.append(nid)
            jid = self.J(nid)
            self.brecs.append({"year": self.y, "co": self.code, "item": it["id"], "name": nm, "acct": acct["key"],
                               "rowkey": row_key(acct["key"], it.get("holding")), "bucket": b, "kind": kind,
                               "ic": "グループ内" if info["ic"] else "外部",
                               "amt": jid, "amt_fc": nid, "fx": f"{self.P}:fx" if self.foreign else None, "currency": self.cur})
        info["node"]["buckets"] = {b: f"{I}:bk:{b}" for b in groups}
        s = sum(tr.get(x) for x in tot)
        if abs(s - tr.get(base)) > self.tol:
            self.warn(f"「{nm}」の{'償還' if kind == 'asset' else '返済'}予定額の合計（{s:,.2f}）が{'償還予定額' if base.endswith(':red') else '計上額'}（{tr.get(base):,.2f}）と一致しません", tab, it["id"])

    # ---- 試算表との照合 --------------------------------------------------------------
    def reconcile(self) -> None:
        tr, P, cy = self.tr, self.P, self.cy
        tb = cy.get("tb") or {}
        accts = {r["acct"] for r in self.recs} | {k for k, v in tb.items() if num(v) is not None and k in ACC}
        for a in [x["key"] for x in ACCOUNTS if x["key"] in accts]:
            ids = [r["book_fc"] for r in self.recs if r["acct"] == a]
            tr.sum(f"{P}:acct:{a}:book", f"{ACC[a]['label']} 明細の計上額の合計", ids, unit=self.u)
            if num(tb.get(a)) is None:
                self.warn(f"{ACC[a]['label']}の試算表残高が入力されていません（明細の合計と照合できません）", "tb")
                continue
            tr.input(f"{P}:tb:{a}", f"{ACC[a]['label']} 試算表残高", num(tb[a]), self.src(f"tb.{a}"), unit=self.u)
            diff = tr.add(f"{P}:acct:{a}:tbdiff", f"{ACC[a]['label']} 明細の合計 − 試算表残高",
                          tr.get(f"{P}:acct:{a}:book") - tr.get(f"{P}:tb:{a}"), "{0} − {1}", [f"{P}:acct:{a}:book", f"{P}:tb:{a}"], unit=self.u)
            if abs(diff) > self.tol:
                self.warn(f"{ACC[a]['label']}：明細の合計と試算表残高の差 {diff:,.2f} {self.cur}", "tb")
        if num(tb.get("afs_reserve")) is not None:
            afs = [r for r in self.recs if r["cost_fc"]]
            refs = []
            for r in afs:
                refs += [r["book_fc"], r["cost_fc"]]
            f = " ".join(("＋ " if k else "") + "{%d} − {%d}" % (2 * k, 2 * k + 1) for k in range(len(afs))) or "0（該当なし）"
            v = sum(tr.get(r["book_fc"]) - tr.get(r["cost_fc"]) for r in afs)
            tr.add(f"{P}:afs:diff", "その他有価証券の評価差額の合計（計上額 − 取得原価）", v, f, refs, unit=self.u)
            tr.input(f"{P}:tb:afs_reserve", "その他有価証券評価差額金（税効果前）", num(tb["afs_reserve"]), self.src("tb.afs_reserve"), unit=self.u)
            if abs(v - num(tb["afs_reserve"])) > self.tol:
                self.warn(f"その他有価証券の評価差額の合計（{v:,.2f}）が試算表の評価差額金（税効果前）と一致しません", "tb")


# ---- 連結の注記 ------------------------------------------------------------------------
def _match(rec: dict, crit: dict) -> bool:
    return all(rec.get(k) == v for k, v in crit.items())


def table_specs() -> list[dict]:
    """注記の表の定義。各セルは「どの明細を（crit）・どの値で（field）集計するか」。Excel の SUMIFS も同じ定義から作る"""
    D = lambda key, label, cells, indent=0: {"type": "data", "key": key, "label": label, "cells": cells, "indent": indent}  # noqa: E731
    H = lambda key, label, indent=0: {"type": "header", "key": key, "label": label, "indent": indent}  # noqa: E731
    Sm = lambda key, label, of: {"type": "sum", "key": key, "label": label, "of": of}  # noqa: E731

    def fvrow(rk, label, indent=0):
        return D(rk, label, {"book": {"src": "item", "crit": {"rowkey": rk}, "field": "book"},
                             "fv": {"src": "item", "crit": {"rowkey": rk}, "field": "fv"},
                             "diff": {"diff": ["fv", "book"]}}, indent)

    deriv = D("derivatives", "デリバティブ取引（＊）", {"book": {"src": "item", "crit": {"acct": "derivatives"}, "field": "book"},
                                               "fv": {"src": "item", "crit": {"acct": "derivatives"}, "field": "fv"},
                                               "diff": {"diff": ["fv", "book"]}})
    fv_table = {"key": "fv", "title": "時価等に関する事項", "cols": [["book", "連結貸借対照表計上額"], ["fv", "時価"], ["diff", "差額"]],
                "rows": [H("sec", "有価証券及び投資有価証券"), fvrow("securities:htm", "満期保有目的の債券", 1), fvrow("securities:afs", "その他有価証券", 1),
                         fvrow("securities:affil", "関連会社株式", 1), fvrow("lt_loans", "長期貸付金"), fvrow("deposits", "差入保証金"),
                         Sm("asset_total", "資産計", ["securities:htm", "securities:afs", "securities:affil", "lt_loans", "deposits"]),
                         fvrow("bonds", "社債"), fvrow("lt_debt", "長期借入金（1年内返済予定を含む）"), fvrow("lease", "リース債務（流動・固定）"),
                         Sm("liab_total", "負債計", ["bonds", "lt_debt", "lease"]), deriv],
                "notes": ["（＊）デリバティブ取引によって生じた正味の債権・債務は純額で表示しており、合計で正味の債務となる項目については△で示しております。"]}
    nomkt = {"key": "nomkt", "title": "市場価格のない株式等", "cols": [["book", "連結貸借対照表計上額"]],
             "rows": [D("securities:no_market", "非上場株式等", {"book": {"src": "item", "crit": {"rowkey": "securities:no_market"}, "field": "book"}})],
             "notes": ["市場価格のない株式等は、上表の「その他有価証券」には含めておりません。"]}

    lvcols = [["l1", "レベル1"], ["l2", "レベル2"], ["l3", "レベル3"], ["total", "合計"]]

    def lvrow(key, label, crit, field="fv", indent=0):
        cells = {f"l{k}": {"src": "item", "crit": {**crit, "level": k}, "field": field} for k in (1, 2, 3)}
        cells["total"] = {"hsum": ["l1", "l2", "l3"]}
        return D(key, label, cells, indent)

    lv_fv = {"key": "level_fv", "title": "時価をもって連結貸借対照表計上額とする金融資産及び金融負債", "cols": lvcols,
             "rows": [H("sec", "有価証券及び投資有価証券"), H("afs", "その他有価証券", 1),
                      lvrow("afs:stock", "株式", {"rowkey": "securities:afs", "sectype": "stock"}, indent=2),
                      lvrow("afs:bond", "債券", {"rowkey": "securities:afs", "sectype": "bond"}, indent=2),
                      lvrow("afs:other", "その他", {"rowkey": "securities:afs", "sectype": "other"}, indent=2),
                      lvrow("derivatives:a", "デリバティブ取引（資産）", {"rowkey": "derivatives:a"}),
                      Sm("asset_total", "資産計", ["afs:stock", "afs:bond", "afs:other", "derivatives:a"]),
                      lvrow("derivatives:l", "デリバティブ取引（負債）", {"rowkey": "derivatives:l"}, field="fv_abs"),
                      Sm("liab_total", "負債計", ["derivatives:l"])], "notes": []}
    lv_am = {"key": "level_amort", "title": "時価をもって連結貸借対照表計上額としない金融資産及び金融負債", "cols": lvcols,
             "rows": [H("sec", "有価証券及び投資有価証券"),
                      lvrow("securities:htm", "満期保有目的の債券", {"rowkey": "securities:htm"}, indent=1),
                      lvrow("securities:affil", "関連会社株式", {"rowkey": "securities:affil"}, indent=1),
                      lvrow("lt_loans", "長期貸付金", {"rowkey": "lt_loans"}), lvrow("deposits", "差入保証金", {"rowkey": "deposits"}),
                      Sm("asset_total", "資産計", ["securities:htm", "securities:affil", "lt_loans", "deposits"]),
                      lvrow("bonds", "社債", {"rowkey": "bonds"}), lvrow("lt_debt", "長期借入金（1年内返済予定を含む）", {"rowkey": "lt_debt"}),
                      lvrow("lease", "リース債務（流動・固定）", {"rowkey": "lease"}),
                      Sm("liab_total", "負債計", ["bonds", "lt_debt", "lease"])], "notes": []}

    def bkrow(rk, label, kind, indent=0):
        return D(rk, label, {b: {"src": "bucket", "crit": {"rowkey": rk, "bucket": b}, "field": "amt"} for b, _, _ in BUCKETS[kind]}, indent)

    redeem = {"key": "redeem", "title": "金銭債権及び満期がある有価証券の連結決算日後の償還予定額",
              "cols": [[b, lab] for b, lab, _ in BUCKETS["asset"]],
              "rows": [bkrow("cash", "現金及び預金", "asset"), bkrow("notes_ar", "受取手形及び売掛金", "asset"),
                       H("sec", "有価証券及び投資有価証券"), bkrow("securities:htm", "満期保有目的の債券", "asset", 1),
                       bkrow("securities:afs", "その他有価証券のうち満期があるもの", "asset", 1),
                       bkrow("lt_loans", "長期貸付金", "asset"), bkrow("deposits", "差入保証金", "asset"),
                       Sm("total", "合計", ["cash", "notes_ar", "securities:htm", "securities:afs", "lt_loans", "deposits"])], "notes": []}
    repay = {"key": "repay", "title": "社債、長期借入金、リース債務及びその他の有利子負債の連結決算日後の返済予定額",
             "cols": [[b, lab] for b, lab, _ in BUCKETS["debt"]],
             "rows": [bkrow("st_loans", "短期借入金", "debt"), bkrow("bonds", "社債", "debt"), bkrow("lt_debt", "長期借入金", "debt"),
                      bkrow("lease", "リース債務", "debt"), Sm("total", "合計", ["st_loans", "bonds", "lt_debt", "lease"])], "notes": []}

    def afsrow(side, st, label):
        crit = {"rowkey": "securities:afs", "afs_side": side, "sectype": st}
        return D(f"{side}:{st}", label, {"book": {"src": "item", "crit": crit, "field": "book"},
                                         "cost": {"src": "item", "crit": crit, "field": "cost"},
                                         "diff": {"diff": ["book", "cost"]}}, 1)
    afs = {"key": "afs", "title": "その他有価証券", "cols": [["book", "連結貸借対照表計上額"], ["cost", "取得原価"], ["diff", "差額"]],
           "rows": [H("gain", "連結貸借対照表計上額が取得原価を超えるもの")] + [afsrow("gain", k, v) for k, v in SEC_TYPES.items()] +
                   [Sm("gain_sub", "小計", [f"gain:{k}" for k in SEC_TYPES])] +
                   [H("loss", "連結貸借対照表計上額が取得原価を超えないもの")] + [afsrow("loss", k, v) for k, v in SEC_TYPES.items()] +
                   [Sm("loss_sub", "小計", [f"loss:{k}" for k in SEC_TYPES]), Sm("total", "合計", ["gain_sub", "loss_sub"])],
           "notes": ["市場価格のない株式等は含めておりません。"]}
    return [fv_table, nomkt, lv_fv, lv_am, redeem, repay, afs]


def _eval_table(spec: dict, y: str, recs: list[dict], brecs: list[dict], tr: Trace, group: dict) -> dict:
    T = f"C:{y}:{spec['key']}"
    rows_out = []
    by_key: dict[str, dict] = {}
    for row in spec["rows"]:
        r = {"type": row["type"], "key": row["key"], "label": row["label"], "indent": row.get("indent", 0), "cells": {}, "count": 0}
        if row["type"] == "data":
            for ck, _ in spec["cols"]:
                c = row["cells"].get(ck)
                if not c or "src" not in c:
                    continue
                pool = recs if c["src"] == "item" else brecs
                m = [x for x in pool if x["year"] == y and _match(x, c["crit"]) and x.get(c["field"])]
                r["count"] += len([x for x in m if x["ic"] == "外部"])
                nid = f"{T}:{row['key']}:{ck}"
                label = f"{spec['title']}／{row['label']}／{dict(spec['cols'])[ck]}"
                ic = [x for x in m if x["ic"] == "グループ内"]
                if ic:
                    tr.sum(nid + ":gross", label + "（グループ内取引の消去前）", [x[c["field"]] for x in m])
                    tr.sum(nid + ":elim", label + "（グループ内取引の消去）", [x[c["field"]] for x in ic])
                    tr.add(nid, label, tr.get(nid + ":gross") - tr.get(nid + ":elim"), "{0} − {1}", [nid + ":gross", nid + ":elim"])
                else:
                    tr.sum(nid, label, [x[c["field"]] for x in m])
                r["cells"][ck] = {"id": nid, "value": tr.get(nid), "shown": shown(tr.get(nid), group),
                                  "excel": {"src": c["src"], "crit": {**c["crit"], "ic": "外部"}, "field": c["field"]}}
            # 横の合計・差額（表示額どうしで計算し、表の上で検算が合うようにする）
            for ck, _ in spec["cols"]:
                c = row["cells"].get(ck) or {}
                nid = f"{T}:{row['key']}:{ck}"
                label = f"{spec['title']}／{row['label']}／{dict(spec['cols'])[ck]}"
                if "hsum" in c:
                    parts = [r["cells"][k] for k in c["hsum"]]
                    tr.sum(nid, label, [p["id"] for p in parts])
                    r["cells"][ck] = {"id": nid, "value": tr.get(nid), "shown": sum(p["shown"] for p in parts), "excel": {"hsum": c["hsum"]}}
                elif "diff" in c:
                    a, b = (r["cells"][k] for k in c["diff"])
                    tr.add(nid, label, a["value"] - b["value"], "{0} − {1}", [a["id"], b["id"]])
                    r["cells"][ck] = {"id": nid, "value": tr.get(nid), "shown": a["shown"] - b["shown"], "excel": {"diff": c["diff"]}}
        elif row["type"] == "sum":
            parts = [by_key[k] for k in row["of"] if k in by_key]
            r["count"] = sum(p["count"] for p in parts)
            for ck, _ in spec["cols"]:
                nid = f"{T}:{row['key']}:{ck}"
                cs = [p["cells"][ck] for p in parts if ck in p["cells"]]
                tr.sum(nid, f"{spec['title']}／{row['label']}／{dict(spec['cols'])[ck]}", [c["id"] for c in cs],
                       note="表示額は、上の各行の表示額の合計（表の縦の合計が合うように）")
                r["cells"][ck] = {"id": nid, "value": tr.get(nid), "shown": sum(c["shown"] for c in cs), "excel": {"vsum": row["of"]}}
        rows_out.append(r)
        by_key[row["key"]] = r
    return {"key": spec["key"], "title": spec["title"], "cols": spec["cols"], "rows": rows_out, "notes": spec.get("notes", [])}


def _prune(tables_by_year: dict[str, list[dict]]) -> None:
    """両年度とも該当する明細がない行は出さない（見出しは下の行が残るときだけ）"""
    ys = list(tables_by_year)
    for ti in range(len(tables_by_year[ys[0]])):
        rows = [tables_by_year[y][ti]["rows"] for y in ys]
        keep = []
        for ri, r in enumerate(rows[0]):
            if r["type"] == "header":
                keep.append(None)
                continue
            keep.append(any(rows[k][ri]["count"] for k in range(len(ys))))
        # 見出し：次の見出しまでの行（同じか深い字下げ）に残るものがあれば残す
        # 見出し：すぐ下の、字下げの深い行に残るものがあれば残す（入れ子の見出しを先に決めるため下から）
        for ri in range(len(rows[0]) - 1, -1, -1):
            r = rows[0][ri]
            if keep[ri] is None:
                j, any_kept = ri + 1, False
                while j < len(rows[0]) and rows[0][j]["indent"] > r["indent"]:
                    any_kept |= bool(keep[j])
                    j += 1
                keep[ri] = any_kept
        for k, y in enumerate(ys):
            tables_by_year[y][ti]["rows"] = [r for ri, r in enumerate(rows[k]) if keep[ri]]
            tables_by_year[y][ti]["empty"] = not any(r["type"] == "data" for r in tables_by_year[y][ti]["rows"])


def _techniques(y: str, recs: list[dict], cos: dict, items_by_co: dict) -> tuple[list[dict], list[dict]]:
    """評価技法とインプットの説明：科目ごとに、算定方法ごとの文例と、その方法で算定したもののレベルを書く"""
    out = []
    groups = [("securities:afs", "その他有価証券"), ("securities:htm", "満期保有目的の債券"), ("securities:affil", "関連会社株式"),
              ("derivatives", "デリバティブ取引"), ("lt_loans", "長期貸付金"), ("deposits", "差入保証金"), ("bonds", "社債"),
              ("lt_debt", "長期借入金"), ("lease", "リース債務")]
    for key, label in groups:
        rs = [r for r in recs if r["year"] == y and r["ic"] == "外部" and r["level"] in (1, 2, 3)
              and (r["acct"] == "derivatives" if key == "derivatives" else r["rowkey"] == key)]
        if not rs:
            continue
        texts = []
        for m in sorted({r["method"] for r in rs if r["method"] in FV_METHODS}, key=list(FV_METHODS).index):
            sub = [r for r in rs if r["method"] == m]
            if m == "dcf":
                bases = sorted({r.get("dr_basis") or "" for r in sub} - {""})
                t = TECHNIQUE_TEXT["dcf"].format(basis="、".join(bases) or "同様の取引を行った場合に想定される利率")
            else:
                t = TECHNIQUE_TEXT[m]
            lv = sorted({r["level"] for r in sub})
            names = "、".join(sorted({r["name"] for r in sub})) if len({r["method"] for r in rs if r["method"] in FV_METHODS}) > 1 else ""
            t = (f"{names}は、" if names else "") + t + "・".join(f"レベル{k}" for k in lv) + "の時価に分類しております。"
            texts.append(t)
        out.append({"label": label, "text": "".join(texts), "levels": sorted({r["level"] for r in rs})})
    l3 = [{"co": r["co"], "company": cos.get(r["co"], r["co"]), "name": r["name"], "label": ROW_LABELS.get(r["rowkey"], r["acct"]), "node": r["fv"],
           "reason": items_by_co[r["co"]][r["item"]].get("level_reason") or ""}
          for r in recs if r["year"] == y and r["level"] == 3 and r["ic"] == "外部"]
    return out, l3


def compute_all(state: dict) -> dict:
    group = state["group"]
    companies = sorted(state["companies"], key=lambda c: (not c.get("is_parent"), c.get("order", 0), c["code"]))
    codes = {c["code"] for c in companies}
    tr = Trace()
    results: dict = {}
    recs: list[dict] = []
    brecs: list[dict] = []
    cfrecs: list[dict] = []
    items_by_co: dict = {}
    for c in companies:
        results[c["code"]] = {}
        items_by_co[c["code"]] = {}
        for y in YEARS:
            cy = (state["cy"].get(c["code"]) or {}).get(y)
            if not cy:
                continue
            comp = Company(tr, c["code"], y, c, cy, group, codes, {x["code"]: x["name"] for x in companies})
            results[c["code"]][y] = comp.run()
            recs += comp.recs
            brecs += comp.brecs
            cfrecs += comp.cfrecs
            items_by_co[c["code"]].update({it["id"]: it for it in cy.get("items") or []})

    specs = table_specs()
    tables = {y: [_eval_table(s, y, recs, brecs, tr, group) for s in specs] for y in YEARS}
    _prune(tables)
    cos = {c["code"]: c["name"] for c in companies}
    notes = {}
    for y in YEARS:
        warnings = []
        for c in companies:
            for w in (results[c["code"]].get(y) or {}).get("warnings", []):
                warnings.append({**w, "company": c["code"], "year": y})
        ic_w, ic_pairs = _ic_checks(y, recs, tr, cos)
        warnings += ic_w
        tech, l3 = _techniques(y, recs, cos, items_by_co)
        omitted = [a["label"] for a in ACCOUNTS if a["short"] and any(r["acct"] == a["key"] and r["year"] == y and r["ic"] == "外部" for r in recs)]
        notes[y] = {"tables": tables[y], "techniques": tech, "level3": l3, "omitted": omitted, "warnings": warnings, "ic_pairs": ic_pairs}
    return {"trace": tr.nodes, "results": results, "notes": notes,
            "records": {"items": recs, "buckets": brecs, "cf": cfrecs}}


def _ic_checks(y: str, recs: list[dict], tr: Trace, cos: dict) -> tuple[list[dict], list[dict]]:
    """グループ内取引の照合と消去額：貸し手（債権）と借り手（債務）の組ごとに、元本・当期の利息・未収未払利息（円換算後）を集計し、一致を確かめる"""
    out, res = [], []
    pairs: dict = {}
    for r in recs:
        if r["year"] != y or not r["icco"]:
            continue
        side = ACC[r["acct"]]["side"]
        if side == "deriv":
            continue
        # 債権者 → 債務者 の向きにそろえる
        key = (r["co"], r["icco"]) if side == "asset" else (r["icco"], r["co"])
        pairs.setdefault(key, {"asset": [], "liability": []})[side].append(r)
    names = {"book": ("元本（期末残高）", "債権", "債務"), "yint": ("当期の利息", "受取利息", "支払利息"), "acc": ("未収・未払利息", "未収利息", "未払利息")}
    for (cr, db), v in pairs.items():
        loan_only = all(r["acct"] in LOAN_ACCTS for r in v["asset"] + v["liability"])
        pr = {"creditor": cr, "debtor": db, "items": {"asset": [r["item"] for r in v["asset"]], "liability": [r["item"] for r in v["liability"]]}, "rows": {}}
        for f, (lab, la, ll) in names.items():
            P = f"C:{y}:ic:{cr}:{db}:{f}"
            ia = [r[f] for r in v["asset"] if r.get(f)]
            il = [r[f] for r in v["liability"] if r.get(f)]
            tr.sum(P + ":a", f"グループ内取引 {cr}→{db} {la}（{cr}）", ia)
            tr.sum(P + ":l", f"グループ内取引 {cr}→{db} {ll}（{db}）", il)
            tr.add(P + ":diff", f"グループ内取引 {cr}→{db} {lab}の差（{la} − {ll}）", tr.get(P + ":a") - tr.get(P + ":l"), "{0} − {1}", [P + ":a", P + ":l"])
            pr["rows"][f] = {"label": lab, "a": P + ":a", "l": P + ":l", "diff": P + ":diff", "a_label": la, "l_label": ll}
            a, lb = tr.get(P + ":a"), tr.get(P + ":l")
            if f == "book" and abs(a - lb) >= 1:
                out.append({"company": "連結", "year": y, "tab": "elim",
                            "text": f"グループ内取引：{cr} {cos.get(cr, '')}の{db}向け債権 {a:,.0f}円 と {db} {cos.get(db, '')}の{cr}向け債務 {lb:,.0f}円 が一致しません（差 {a - lb:,.0f}円）"})
            elif f != "book" and loan_only and (ia or il) and abs(a - lb) >= 1:
                out.append({"company": "連結", "year": y, "tab": "elim",
                            "text": f"グループ内取引：{cr}→{db} の{lab}が一致しません（{la} {a:,.0f}円・{ll} {lb:,.0f}円、差 {a - lb:,.0f}円）"})
        res.append(pr)
    return out, res
