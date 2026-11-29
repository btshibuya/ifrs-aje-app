// マスタ：注記項目、申告書の項目名から注記項目への対応、既定の解消区分（Python 版 taxnote/masters.py を移したもの）

export const DTA_NOTE_ITEMS = [
  '賞与引当金', '未払事業税', '退職給付に係る負債', '減価償却超過額', '減損損失', '資産除去債務',
  '棚卸資産評価損', '貸倒引当金', '投資有価証券評価損', '未実現利益', 'その他',
]
export const DTL_NOTE_ITEMS = [
  '固定資産圧縮積立金', '特別償却準備金', '資産除去債務に対応する除去費用', 'その他有価証券評価差額金',
  '退職給付に係る資産', '子会社の留保利益', 'その他',
]

export const DEFAULT_MAPPING = [
  { pattern: '賞与', dta: '賞与引当金', dtl: 'その他', reversal: 'short' },
  { pattern: '事業税', dta: '未払事業税', dtl: 'その他', reversal: 'short' },
  { pattern: '退職給付|退職給与', dta: '退職給付に係る負債', dtl: '退職給付に係る資産', reversal: 'long' },
  { pattern: '除去費用|資産除去債務に対応', dta: 'その他', dtl: '資産除去債務に対応する除去費用', reversal: 'long' },
  { pattern: '資産除去債務', dta: '資産除去債務', dtl: '資産除去債務に対応する除去費用', reversal: 'long' },
  { pattern: '減損', dta: '減損損失', dtl: 'その他', reversal: 'unschedulable' },
  { pattern: '減価償却|償却超過', dta: '減価償却超過額', dtl: 'その他', reversal: 'long' },
  { pattern: '棚卸|商品評価|製品評価', dta: '棚卸資産評価損', dtl: 'その他', reversal: 'short' },
  { pattern: '貸倒', dta: '貸倒引当金', dtl: 'その他', reversal: 'short' },
  // 「投資有価証券」だけの行で期末が△（マイナス）：その他有価証券の時価評価（純資産直入）の将来加算一時差異
  // （sign が minus の行は、期末がマイナスのときだけ使う。2026年11月の依頼者の判断 A18）
  { pattern: '^(投資|その他)?有価証券([（(][^）)]*[）)])?$', sign: 'minus', dta: 'その他', dtl: 'その他有価証券評価差額金', reversal: 'unschedulable', side: 'OCI' },
  { pattern: '有価証券評価損|株式評価損|投資有価証券', dta: '投資有価証券評価損', dtl: 'その他', reversal: 'unschedulable' },
  { pattern: '評価差額', dta: 'その他', dtl: 'その他有価証券評価差額金', reversal: 'unschedulable', side: 'OCI' },
  { pattern: '圧縮', dta: 'その他', dtl: '固定資産圧縮積立金', reversal: 'long' },
  { pattern: '特別償却', dta: 'その他', dtl: '特別償却準備金', reversal: 'scheduled' },
]

// 「その他有価証券評価差額金」の行は純資産の内訳（一時差異は投資有価証券の行のほう）なので対象外（A18）
export const EXCLUDE_PATTERNS = [
  '^利益準備金', '^繰越損益金', '^納税充当金', '未納', '未収還付', '差引合計', '^繰延税金',
  '^資本金', '^資本準備金', '^自己株式', '有価証券評価差額金',
]
const RESERVE_PATTERN = /(積立金|準備金)$/

export const PERM_CATEGORIES = [
  ['交際費', 'entertainment'],
  ['寄附金', 'nondeductible'],
  ['役員給与|役員賞与', 'nondeductible'],
  ['罰科金|過怠税|延滞税|加算税', 'nondeductible'],
  ['受取配当|益金不算入|剰余金の配当', 'dividend'],
  ['所得税額|外国税額', 'credit_grossup'],
]
export const PERM_CATEGORY_LABELS = {
  entertainment: '交際費等永久に損金に算入されない項目',
  nondeductible: '交際費等永久に損金に算入されない項目',
  dividend: '受取配当金等永久に益金に算入されない項目',
  credit_grossup: 'その他',
  other: 'その他',
}

// Python の \s（空白）。全角の空白も含む
const stripWs = (s) => (s || '').replace(/\s/g, '')

/** 別表五（一）の行の、一時差異の種類・注記項目・解消区分の候補 */
export function classifyRow(label, amount, mapping = null) {
  const s = stripWs(label)
  const excl = EXCLUDE_PATTERNS.some((p) => new RegExp(p).test(s)) || (
    RESERVE_PATTERN.test(s) && !/認容|否認|取崩/.test(s))
  if (excl) return { kind: 'exclude', note_item: '', reversal: 'unschedulable', side: 'PL' }
  const kind = Number(amount) >= 0 ? 'deductible' : 'taxable'
  for (const m of (mapping && mapping.length ? mapping : DEFAULT_MAPPING)) {
    if (m.sign === 'minus' && Number(amount) >= 0) continue
    if (new RegExp(m.pattern).test(s)) {
      return { kind, note_item: kind === 'deductible' ? m.dta : m.dtl, reversal: m.reversal || 'unschedulable', side: m.side || 'PL' }
    }
  }
  return { kind, note_item: 'その他', reversal: 'unschedulable', side: 'PL' }
}

export function permCategory(label) {
  const s = stripWs(label)
  for (const [pat, cat] of PERM_CATEGORIES) if (new RegExp(pat).test(s)) return cat
  return 'other'
}
