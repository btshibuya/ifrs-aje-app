"""デモデータ（架空の3社：親会社・国内子会社・米国子会社）

親会社 P01 は画面から直接入力した扱い（出典：手入力）、子会社 S01・S02 は
収集パッケージ（Excel）を出力 → 記入 → 取り込んだ扱い（出典：Excel のシート・行）にする。
記入済みの収集パッケージは samples/ にも保存する。
"""
from __future__ import annotations

from pathlib import Path

from .models import new_company, new_cy, new_group, new_item
from .package import apply_package, export_package, parse_package

SAMPLES = Path(__file__).resolve().parent.parent / "samples"
FY = {"prior": "2026-03-31", "cur": "2027-03-31"}


def _sec(name, holding, sec_type, book, cost=None, fv=None, **kw):
    return new_item("securities", name=name, holding=holding, sec_type=sec_type, book=book, cost=cost, fv=fv,
                    fv_method=None if holding == "no_market" else "quoted", **kw)


def _loan(acct, name, book, method, rate, freq, maturity, prepay=False, **kw):
    return new_item(acct, name=name, book=book, fv_method=kw.pop("fv_method", "dcf"),
                    terms={"method": method, "rate": rate, "freq": freq, **({"prepay": True} if prepay else {})}, maturity=maturity, **kw)


def _cf(start_year, n, principal, rate, balance, fy_end):
    """毎年9月30日の約定返済（変動金利の借入の返済予定表）"""
    rows = []
    bal = balance
    for k in range(n):
        dt = f"{start_year + k}-09-30"
        if dt <= fy_end:
            continue
        rows.append({"date": dt, "principal": principal, "interest": round(bal * rate)})
        bal -= principal
    return rows


def p01(y: str) -> dict:
    s = 1.0 if y == "cur" else 1.06
    fy = FY[y]
    cy = new_cy(fy, "JPY")
    var_cf = _cf(2026, 5, 150_000_000, 0.012, 750_000_000, fy)
    cy["items"] = [
        new_item("cash", name="現金及び預金", book=round(1_250_000_000 / s)),
        new_item("notes_ar", name="受取手形及び売掛金", book=round(980_000_000 / s)),
        _sec("上場株式（株式会社アルファ）", "afs", "stock", 320_000_000 if y == "cur" else 285_000_000, 180_000_000),
        _sec("上場株式（ベータ工業株式会社）", "afs", "stock", 45_000_000 if y == "cur" else 52_000_000, 60_000_000),
        _sec("社債（ガンマ株式会社 第5回）", "afs", "bond", 50_200_000 if y == "cur" else 49_800_000, 50_000_000, maturity="2029-09-30"),
        _sec("投資信託（国内債券ファンド）", "afs", "other", 30_000_000 if y == "cur" else 29_100_000, 28_000_000, level=2,
             level_reason="基準価額を用いており、活発な市場の相場価格ではないためレベル2"),
        _sec("国債（第350回 利付国債）", "htm", "bond", 100_000_000, fv=101_500_000 if y == "cur" else 102_300_000, maturity="2031-03-20",
             level=1, level_reason="国債は活発な市場の相場価格のためレベル1"),
        _sec("関連会社株式（デルタ株式会社）", "affil", "stock", 210_000_000 if y == "cur" else 198_000_000, fv=260_000_000 if y == "cur" else 231_000_000),
        _sec("非上場株式（イプシロン株式会社）", "no_market", "stock", 15_000_000),
        _loan("lt_loans", "S01 国内子会社への貸付金", 270_000_000 if y == "cur" else 330_000_000, "equal", 0.010, 6, "2031-06-30", ic="S01",
              start="2022-06-30", anchor="2031-06-30", memo="毎年6月末・12月末に元金均等で返済（親子間の金銭消費貸借契約）"),
        _loan("lt_loans", "従業員貸付金", 20_000_000 if y == "cur" else 23_920_000, "annuity", 0.005, 1, "2032-03-31",
              lender="従業員（住宅資金貸付制度）", start="2022-04-01", anchor="2032-03-31", memo="毎月末に元利均等で返済"),
        _loan("deposits", "本社事務所の敷金", 85_000_000, "bullet", 0.0, 12, "2036-03-31", dr=0.009,
              dr_basis="国債の利回り等の適切な指標", lender="丸の内ビルディング株式会社", start="2016-04-01"),
        new_item("payables", name="支払手形及び買掛金", book=round(640_000_000 / s)),
        _loan("st_loans", "短期借入金（A銀行）", 400_000_000, "bullet", 0.008, 12, "2027-09-30" if y == "cur" else "2026-09-30", fv_method=None,
              lender="A銀行", branch="本店営業部", start="2026-09-30" if y == "cur" else "2025-09-30", anchor="2027-09-30" if y == "cur" else "2026-09-30",
              memo="1年ごとに借り換え（期日一括返済・利息は期日に後払い）"),
        _loan("bonds", "第1回無担保社債", 500_000_000, "bullet", 0.006, 6, "2030-09-30", fv_method="manual",
              fv=496_500_000 if y == "cur" else 497_800_000, level_reason="日本証券業協会が公表する参考値（観察可能）",
              start="2023-09-29", anchor="2030-09-30", collateral="無担保", lender="（公募・振替社債）"),
        _loan("lt_debt", "長期借入金（A銀行・固定金利）", 1_200_000_000 if y == "cur" else 1_440_000_000, "equal", 0.009, 6, "2031-12-31",
              lender="A銀行", branch="本店営業部", start="2021-12-30", anchor="2031-12-31", memo="毎年6月末・12月末に元金均等で返済",
              yint_actual=11_882_959 if y == "cur" else None),
        new_item("lt_debt", name="長期借入金（B銀行・変動金利）", book=sum(r["principal"] for r in var_cf), fv_method="book", cf=var_cf,
                 memo="変動金利（TIBOR＋0.3%）。返済予定表は銀行の返済予定表から転記。利息は元帳の実際の額", lender="B銀行", branch="丸の内支店", start="2025-09-30",
                 yint_actual=9_180_000 if y == "cur" else 4_590_000, yint_override=True, acc_actual=1_500_000 if y == "cur" else 1_875_000, acc_override=True),
        _loan("lease", "リース債務", 60_000_000 if y == "cur" else 80_000_000, "equal", 0.0, 12, "2030-03-31",
              lender="Dリース株式会社", start="2025-04-01", anchor="2030-03-31"),
        new_item("derivatives", name="為替予約（米ドル買）", book=-3_200_000 if y == "cur" else 1_100_000, fv_method="manual",
                 level_reason="取引先金融機関から提示された価格（観察可能なインプット）"),
        new_item("derivatives", name="金利スワップ（変動受・固定払）", book=1_800_000 if y == "cur" else -900_000, fv_method="manual"),
        _loan("lt_debt", "長期借入金（E銀行・米ドル建て）", 2_000_000 if y == "cur" else 2_500_000, "equal", 0.048, 6, "2031-01-31", currency="USD",
              lender="E銀行", branch="ニューヨーク支店", start="2025-07-31", anchor="2031-01-31", memo="米ドル建て。毎年1月末・7月末に元金均等で返済。利息は利払日のレートで円に換算"),
    ]
    cy["fx_rates"] = ([{"currency": "USD", "date": "2027-03-31", "rate": 150.25, "basis": "期末日の為替相場（TTM）"},
                       {"currency": "USD", "date": "2026-07-31", "rate": 147.80, "basis": "利払日の為替相場（TTM）"},
                       {"currency": "USD", "date": "2027-01-31", "rate": 153.40, "basis": "利払日の為替相場（TTM）"}] if y == "cur" else
                      [{"currency": "USD", "date": "2026-03-31", "rate": 145.10, "basis": "期末日の為替相場（TTM）"},
                       {"currency": "USD", "date": "2026-01-31", "rate": 151.90, "basis": "利払日の為替相場（TTM）"}])
    cy["dr"] = {"lt_loans": {"rate": 0.010, "basis": "同様の新規貸付を行った場合に想定される利率"},
                "lt_debt": {"rate": 0.0105, "basis": "同様の新規借入を行った場合に想定される利率"},
                "lease": {"rate": 0.013, "basis": "同様の新規リース取引を行った場合に想定される利率"}}
    _tb(cy)
    return cy


def s01(y: str) -> dict:
    fy = FY[y]
    cy = new_cy(fy, "JPY")
    cy["items"] = [
        new_item("cash", name="現金及び預金", book=150_000_000 if y == "cur" else 132_000_000),
        new_item("notes_ar", name="売掛金", book=210_000_000 if y == "cur" else 198_000_000),
        new_item("securities", name="未上場ファンド（ゼータ・パートナーズ）", holding="afs", sec_type="other", book=40_000_000 if y == "cur" else 38_000_000,
                 cost=35_000_000, fv_method="manual", unobservable=True,
                 level_reason="ファンドの純資産価額に基づく。観察できないインプット：投資先の将来キャッシュ・フローと割引率（8.0%）"),
        new_item("payables", name="買掛金", book=180_000_000 if y == "cur" else 171_000_000),
        _loan("lt_debt", "P01 親会社からの借入金", 270_000_000 if y == "cur" else 330_000_000, "equal", 0.010, 6, "2031-06-30", ic="P01",
              start="2022-06-30", anchor="2031-06-30", memo="毎年6月末・12月末に元金均等で返済（親子間の金銭消費貸借契約）"),
        _loan("lt_debt", "長期借入金（C信用金庫）", 250_000_000, "bullet", 0.011, 6, "2029-03-31",
              lender="C信用金庫", branch="横浜支店", start="2024-03-29", anchor="2029-03-31"),
        _loan("lease", "リース債務", 12_000_000 if y == "cur" else 16_000_000, "equal", 0.0, 12, "2030-03-31",
              lender="Dリース株式会社", start="2025-04-01", anchor="2030-03-31"),
        _loan("st_loans", "短期借入金（C信用金庫・手形借入）", 100_000_000, "bullet", 0.012, 3, "2027-05-31" if y == "cur" else "2026-05-29", fv_method=None,
              prepay=True, lender="C信用金庫", branch="横浜支店", start="2026-05-29" if y == "cur" else "2025-05-30", anchor="2027-05-31" if y == "cur" else "2026-05-29",
              memo="手形借入（3か月ごとに利息を前取り、期日一括返済）"),
    ]
    cy["dr"] = {"lt_debt": {"rate": 0.0115, "basis": "同様の新規借入を行った場合に想定される利率"},
                "lease": {"rate": 0.014, "basis": "同様の新規リース取引を行った場合に想定される利率"}}
    cy["qual"] = {"risk_policy": "親会社の方針に従っております。", "level3_inputs": "未上場ファンド：割引率 8.0%（ファンド運用会社の評価報告書）"}
    _tb(cy)
    if y == "prior":
        cy["tb"]["notes_ar"] += 1_000_000   # 試算表との差（確認事項のデモ）
    return cy


def s02(y: str) -> dict:
    fy = FY[y]
    cy = new_cy(fy, "USD")
    cy["fx"] = {"rate": 150.25 if y == "cur" else 145.10, "basis": "期末日の為替相場（TTM・三菱UFJ銀行公表）",
                "avg": 148.60 if y == "cur" else 143.20, "avg_basis": "期中平均相場（各月末TTMの平均）"}
    cy["items"] = [
        new_item("cash", name="Cash and deposits", book=3_200_000 if y == "cur" else 2_900_000),
        new_item("notes_ar", name="Accounts receivable", book=2_750_000 if y == "cur" else 2_480_000),
        new_item("securities", name="US Treasury Note 2030", holding="afs", sec_type="bond", book=1_004_500 if y == "cur" else 987_000,
                 cost=1_020_000, fv_method="quoted", maturity="2030-05-15", level=1, level_reason="米国債は活発な市場の相場価格のためレベル1"),
        new_item("payables", name="Accounts payable", book=1_900_000 if y == "cur" else 1_750_000),
        _loan("lt_debt", "Term loan（US Bank）", 5_000_000 if y == "cur" else 6_250_000, "equal", 0.052, 6, "2031-01-31",
              lender="US Bank", branch="Los Angeles Branch", start="2026-01-30", anchor="2031-01-31", memo="毎年1月末・7月末に元金均等で返済。利息は元帳の実際の額を優先",
              yint_actual=298_250 if y == "cur" else None, yint_override=y == "cur"),
        new_item("derivatives", name="Interest rate swap", book=25_000 if y == "cur" else 12_000, fv_method="manual"),
    ]
    cy["dr"] = {"lt_debt": {"rate": 0.050, "basis": "同様の新規借入を行った場合に想定される利率（米ドル）"}}
    cy["qual"] = {"derivative_purpose": "変動金利の借入金の金利変動リスクを回避するため、金利スワップを利用しております。"}
    _tb(cy)
    return cy


def _ids(code: str, cy: dict) -> dict:
    """デモの明細IDは固定にする（前期・当期で同じ銘柄は同じID。サンプルファイルが毎回変わらないように）"""
    for k, it in enumerate(cy["items"]):
        it["id"] = f"{code.lower()}{k:03d}"
    return cy


def _tb(cy: dict) -> None:
    """デモの試算表：明細の計上額の合計（国内会社の外貨建ては期末レートで円に換算）"""
    close = {e["currency"]: e["rate"] for e in cy.get("fx_rates") or [] if e["date"] == cy["fy_end"]}
    yen = lambda it, v: (v or 0) * close.get((it.get("currency") or "").upper(), 1)  # noqa: E731
    tb: dict = {}
    for it in cy["items"]:
        tb[it["account"]] = tb.get(it["account"], 0) + yen(it, it["book"])
    afs = [it for it in cy["items"] if it["account"] == "securities" and it.get("holding") == "afs"]
    if afs:
        tb["afs_reserve"] = sum(yen(it, it["book"]) - yen(it, it["cost"]) for it in afs)
    cy["tb"] = tb


def load(store) -> list[str]:
    store.reset()
    g = new_group()
    store.set_kv("group", g, "デモ")
    cos = [new_company("P01", "サンプルホールディングス株式会社", 0, "JPY", True),
           new_company("S01", "サンプル工業株式会社", 1, "JPY"),
           new_company("S02", "Sample America, Inc.", 2, "USD")]
    store.set_kv("companies", cos, "デモ")
    codes = [c["code"] for c in cos]
    SAMPLES.mkdir(exist_ok=True)
    msgs = []
    for y in ("prior", "cur"):
        store.set_cy("P01", y, _ids("P01", p01(y)), "デモ", "manual")
        msgs.append(f"P01 {y}：画面から直接入力")
        for c, fn in ((cos[1], s01), (cos[2], s02)):
            filled = _ids(c["code"], fn(y))
            data = export_package(c, y, filled, g, codes)
            name = f"収集パッケージ_{c['code']}_{'当期' if y == 'cur' else '前期'}（記入済み）.xlsx"
            if not (SAMPLES / name).exists():
                (SAMPLES / name).write_bytes(data)
            parsed = parse_package(data, name)
            doc = store.add_doc(c["code"], y, name, data, "package", {"errors": parsed["errors"], "warnings": parsed["warnings"]})
            store.set_cy(c["code"], y, apply_package(new_cy(FY[y], c["currency"]), parsed, doc), "デモ", f"package:{doc}")
            msgs.append(f"{c['code']} {y}：収集パッケージを取込み（{len(parsed['items'])}行）")
    return msgs
