// 連結仕訳（Excel）の取込み　※レイアウトは暫定（Python 版 taxnote/journal.py を移したもの）
//
// 暫定レイアウト（1行目が見出し、2行目から1行ずつ仕訳の明細）
//   年度（当期／前期）・仕訳番号・仕訳区分・会社コード・勘定科目・
//   科目区分（損益／法人税等／法人税等調整額／繰延税金資産／繰延税金負債／貸借／その他の包括利益）・
//   借方金額・貸方金額・注記項目・税率差異項目・摘要
// Excel のファイルを読む部分（ExcelJS）は画面側（app/excelio.js）にあり、ここでは「シートの行の値」から仕訳を作る。
import { c0, psum } from './py.js'

export const DEFAULT_COLUMNS = {
  year: '年度', no: '仕訳番号', category: '仕訳区分', company: '会社コード', account: '勘定科目',
  acct_type: '科目区分', debit: '借方金額', credit: '貸方金額', note_item: '注記項目',
  rec_item: '税率差異項目', memo: '摘要',
}
export const ACCT_TYPES = ['損益', '法人税等', '法人税等調整額', '繰延税金資産', '繰延税金負債', '貸借', 'その他の包括利益']
const YEAR_MAP = { 当期: 'cur', 前期: 'prior', cur: 'cur', prior: 'prior' }

function _num(v) {
  if (v === null || v === undefined || v === '') return 0.0
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  let s = String(v).replaceAll(',', '').replaceAll('，', '').trim()
  const neg = /^[△▲\-－]/.test(s)
  s = s.replace(/^[△▲\-－]/, '')
  const n = s === '' ? NaN : Number(s)
  if (!Number.isFinite(n) && !/^(inf|infinity|nan)$/i.test(s)) return 0.0
  return neg ? -n : n
}

/** Python の str(x)（数値の整数は「12」、None は空） */
function pstr(v) {
  if (v === null || v === undefined) return ''
  if (v instanceof Date) return v.toISOString().slice(0, 19).replace('T', ' ')
  return String(v)
}

/** rows：シートの各行の値の配列（1行目から）。sheetName：シート名 */
export function parseRows(rows, sheetName, columns = null) {
  const cols = { ...DEFAULT_COLUMNS, ...(columns || {}) }
  let headerIdx = null
  const colpos = {}
  for (let r = 0; r < Math.min(rows.length, 20); r++) {
    const names = (rows[r] || []).map((c) => (c === null || c === undefined ? '' : String(c).trim()))
    if (names.includes(cols.debit) && names.includes(cols.credit)) {
      headerIdx = r
      for (const [key, name] of Object.entries(cols)) if (names.includes(name)) colpos[key] = names.indexOf(name)
      break
    }
  }
  if (headerIdx === null) return { lines: [], errors: [`見出し行（「${cols.debit}」「${cols.credit}」）が見つかりません`], sheet: sheetName }
  const lines = [], errors = []
  for (let r = headerIdx + 1; r < rows.length; r++) {
    const row = rows[r] || []
    const get = (k) => (k in colpos && colpos[k] < row.length ? (row[colpos[k]] ?? null) : null)
    const dr = _num(get('debit')), cr = _num(get('credit'))
    if (!dr && !cr) continue
    const yv = get('year')
    const yr = YEAR_MAP[(yv === null || yv === '' ? '当期' : pstr(yv)).trim()]
    const at = pstr(get('acct_type')).trim()
    const excelRow = r + 1
    if (yr === undefined) { errors.push(`${excelRow}行目：年度「${yv === null ? 'None' : pstr(yv)}」は 当期／前期 で入れてください`); continue }
    if (!ACCT_TYPES.includes(at)) { errors.push(`${excelRow}行目：科目区分「${at}」は ${ACCT_TYPES.join('／')} のいずれかで入れてください`); continue }
    lines.push({
      row: excelRow, year: yr, no: pstr(get('no') || ''), category: pstr(get('category') || ''),
      company: pstr(get('company') || '').trim(), account: pstr(get('account') || ''), acct_type: at,
      debit: dr, credit: cr, note_item: pstr(get('note_item') || '').trim(),
      rec_item: pstr(get('rec_item') || '').trim(), memo: pstr(get('memo') || ''),
    })
  }
  for (const yr of ['cur', 'prior']) {
    const d = psum(lines.filter((x) => x.year === yr).map((x) => x.debit))
    const c = psum(lines.filter((x) => x.year === yr).map((x) => x.credit))
    if (Math.abs(d - c) >= 1) errors.push(`${yr === 'cur' ? '当期' : '前期'}の借方合計 ${c0(d)} と貸方合計 ${c0(c)} が一致しません（差 ${c0(d - c)}）`)
  }
  return { lines, errors, sheet: sheetName }
}
