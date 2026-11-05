"""マスタ：注記の科目・区分・期日区分・時価の算定方法

科目（account）ごとに、どの注記のどの行に入るかを決める。
  group  : 画面の手順（sec 有価証券／recv 債権・貸付金／debt 債務・借入金／deriv デリバティブ）
  side   : asset 資産／liability 負債／deriv デリバティブ
  short  : True なら「短期間で決済され時価が帳簿価額に近似」として時価の注記を省略する
  bucket : asset 償還予定額の表／debt 返済予定額の表／None どちらにも出さない
"""
from __future__ import annotations

ACCOUNTS: list[dict] = [
    {"key": "cash", "label": "現金及び預金", "group": "recv", "side": "asset", "short": True, "bucket": "asset"},
    {"key": "notes_ar", "label": "受取手形及び売掛金", "group": "recv", "side": "asset", "short": True, "bucket": "asset"},
    {"key": "securities", "label": "有価証券及び投資有価証券", "group": "sec", "side": "asset", "short": False, "bucket": "asset"},
    {"key": "lt_loans", "label": "長期貸付金", "group": "recv", "side": "asset", "short": False, "bucket": "asset"},
    {"key": "deposits", "label": "差入保証金", "group": "recv", "side": "asset", "short": False, "bucket": "asset"},
    {"key": "payables", "label": "支払手形及び買掛金", "group": "debt", "side": "liability", "short": True, "bucket": None},
    {"key": "st_loans", "label": "短期借入金", "group": "debt", "side": "liability", "short": True, "bucket": "debt"},
    {"key": "bonds", "label": "社債", "group": "debt", "side": "liability", "short": False, "bucket": "debt"},
    {"key": "lt_debt", "label": "長期借入金（1年内返済予定を含む）", "group": "debt", "side": "liability", "short": False, "bucket": "debt"},
    {"key": "lease", "label": "リース債務（流動・固定）", "group": "debt", "side": "liability", "short": False, "bucket": "debt"},
    {"key": "derivatives", "label": "デリバティブ取引", "group": "deriv", "side": "deriv", "short": False, "bucket": None},
]
ACC = {a["key"]: a for a in ACCOUNTS}

# 試算表（BS残高）で照合する科目。その他有価証券評価差額金は税効果前の金額（任意）
TB_KEYS = [(a["key"], a["label"]) for a in ACCOUNTS] + [("afs_reserve", "その他有価証券評価差額金（税効果前・任意）")]

GROUPS = {"sec": "有価証券", "recv": "債権・貸付金", "debt": "債務・借入金", "deriv": "デリバティブ"}

HOLDINGS = {"afs": "その他有価証券", "htm": "満期保有目的の債券", "affil": "関連会社株式", "no_market": "市場価格のない株式等"}
SEC_TYPES = {"stock": "株式", "bond": "債券", "other": "その他"}

FV_METHODS = {
    "quoted": "相場価格",
    "dcf": "割引計算（将来キャッシュ・フローの現在価値）",
    "book": "帳簿価額（時価が帳簿価額に近似）",
    "manual": "その他（取引先金融機関から提示された価格など）",
}

MEASURES = {"fv": "時価で計上", "amort": "時価を注記", "omit": "注記を省略（短期）", "nomkt": "市場価格のない株式等"}

BUCKETS = {
    "asset": [("y1", "1年以内", 1), ("y5", "1年超5年以内", 5), ("y10", "5年超10年以内", 10), ("over10", "10年超", None)],
    "debt": [("y1", "1年以内", 1), ("y2", "1年超2年以内", 2), ("y3", "2年超3年以内", 3), ("y4", "3年超4年以内", 4),
             ("y5", "4年超5年以内", 5), ("over5", "5年超", None)],
}

# 注記の行（時価等に関する事項）。securities は保有区分ごとに行を分ける
def row_key(account: str, holding: str | None) -> str:
    if account == "securities":
        return f"securities:{holding or 'afs'}"
    return account


ROW_LABELS = {
    "securities:htm": "満期保有目的の債券",
    "securities:afs": "その他有価証券",
    "securities:affil": "関連会社株式",
    "securities:no_market": "市場価格のない株式等",
    **{a["key"]: a["label"] for a in ACCOUNTS},
}

# 評価技法とインプットの説明の文例（科目 × 算定方法）
TECHNIQUE_TEXT = {
    "quoted": "相場価格を用いて評価しております。",
    "dcf": "元利金の合計額を{basis}で割り引いた現在価値により算定しております。",
    "book": "短期間で市場金利を反映するため、時価は帳簿価額と近似していることから、当該帳簿価額によっております。",
    "manual": "取引先金融機関等から提示された価格等に基づき算定しております。",
}

DEFAULT_STATUS_TEXT = {
    "policy": "当社グループは、資金運用については短期的な預金等に限定し、また、資金調達については銀行借入及び社債発行による方針であります。デリバティブは、後述するリスクを回避するために利用しており、投機的な取引は行わない方針であります。",
    "risk": "営業債権である受取手形及び売掛金は、顧客の信用リスクに晒されております。投資有価証券は、主に業務上の関係を有する企業の株式であり、市場価格の変動リスクに晒されております。借入金及び社債は、主に設備投資に必要な資金の調達を目的としたものであり、このうち一部は変動金利であるため金利の変動リスクに晒されております。",
    "management": "当社グループは、債権管理規程に従い、営業債権について取引先ごとの期日管理及び残高管理を行うとともに、主な取引先の信用状況を定期的に把握する体制としております。投資有価証券については、定期的に時価や発行体（取引先企業）の財務状況等を把握しております。",
    "supplement": "金融商品の時価の算定においては変動要因を織り込んでいるため、異なる前提条件等を採用することにより、当該価額が変動することがあります。",
}

QUAL_QUESTIONS = [
    ("risk_policy", "資金運用・資金調達の方針（親会社の方針と異なる点があれば）"),
    ("derivative_purpose", "デリバティブ取引の利用目的・ヘッジの方針"),
    ("level3_inputs", "レベル3の時価に用いた観察できないインプット（内容・値）"),
    ("other", "その他、親会社に伝えておきたいこと"),
]
