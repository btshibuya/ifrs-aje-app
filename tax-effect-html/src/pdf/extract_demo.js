// 法人税申告書（PDF）からの取込み ― このツールのデモ様式（簡易な並び）用（Python 版 taxnote/pdf_extract.py を移したもの）
//
//   別表四（所得金額・社外流出）／別表五（一）（一時差異）／別表五（二）（未払事業税）／別表七（一）（繰越欠損金）／
//   別表一（法人税額の特別控除額）／第六号様式別表九（事業税の欠損金）／住民税の控除対象額／第六号様式・第二十号様式（均等割）
// 取り込んだ値には、ページ・座標・元の文字列を必ず付ける。実物の配置の申告書は extract_real.js で読む。
import { c0, psum } from '../engine/py.js'
import { AUTH_RE, CIRCLED, _columns, _isTotal, nfkc, _rows, _val, _lines, parseEraDate, detectForm as _detectForm } from './pdfkit.js'

export const FORMS = [
  ['beppyo4', '別表四', ['所得の金額の計算に関する明細書']],
  ['beppyo5_1', '別表五（一）', ['利益積立金額及び資本金等の額の計算に関する明細書', '利益積立金額の計算に関する明細書']],
  ['beppyo5_2', '別表五（二）', ['租税公課の納付状況等に関する明細書']],
  ['beppyo7_1', '別表七（一）', ['欠損金の損金算入等に関する明細書', '欠損金又は災害損失金の損金算入等に関する明細書']],
  ['beppyo1', '別表一', ['法人税額の特別控除額']],
  ['local6_9', '第六号様式別表九（事業税の欠損金）', ['欠損金額等及び災害損失金の控除明細書']],
  ['local_inh', '住民税の控除対象額', ['控除対象通算適用前欠損調整額', '控除対象還付法人税額', '控除対象個別帰属調整額']],
  ['local6', '第六号様式（道府県民税・事業税の申告書）', [['第六号様式', '均等割']]],
  ['local20', '第二十号様式（市町村民税の申告書）', [['第二十号様式', '均等割']]],
]
const REQUIRED_FORMS = ['beppyo4', 'beppyo5_1', 'beppyo5_2']

export const detectForm = (text) => _detectForm(text, FORMS)

export function emptyResult() {
  return { pages: 0, forms: [], taxable_income: null, perm: [], temp: [], enterprise_tax: null,
    nol: [], pretax_profit: null, nol_deduction: null,
    tax_credits: null, nol_ent: [], nol_inh: [], kintou: [], per_capita: null, messages: [] }
}

/** pages：text.js の readAll の pages（words・text つき） */
export function extractDemo(pages, fyEnd = null) {
  const found = []
  const out = emptyResult()
  for (const pg of pages) {
    const pno = pg.pno, text = pg.text
    out.pages = pno
    if (!text.trim()) { out.messages.push(`${pno}ページ：文字が読み取れません（スキャン画像の可能性）`); continue }
    const f = detectForm(text)
    if (!f) continue
    const [key, name] = f
    const lines = _lines(pg.words)
    const cols = _columns(lines)
    if (!cols.length) { out.messages.push(`${pno}ページ（${name}）：列の見出し（①②…）が見つかりません`); continue }
    const rows = _rows(lines, cols, cols[0].top)
    out.forms.push({ form: key, name, page: pno, rows: rows.length })
    const m = AUTH_RE.exec(text.replace(/\s/g, ''))
    out._page_text_auth = m ? m[1] : ''
    PARSERS[key](rows, pno, name, out, fyEnd)
    found.push(key)
  }
  for (const [key, name] of FORMS) {
    if (REQUIRED_FORMS.includes(key) && !found.includes(key) && !found.some((k) => k.startsWith('local'))) out.messages.push(`${name} が見つかりませんでした`)
  }
  if (out.kintou.length) {
    const hits = out.kintou
    const h0 = { ...hits[0] }
    h0.value = psum(hits.map((x) => x.value))
    h0.label = '住民税均等割（' + hits.map((x) => `${x.label} ${c0(x.value)}円`).join('、') + '）'
    out.per_capita = h0
  }
  delete out._page_text_auth
  return out
}

/** 事業年度別の明細（最後の列＝翌期繰越額）を読む（別表七（一）・第六号様式別表九・住民税の控除対象額） */
function _vintageRows(rows, page, name, out, fyEnd, key) {
  const res = []
  for (const r of rows) {
    const s = r.label_n.replace(/\s/g, '')
    if (!s || _isTotal(s) || !Object.keys(r.amounts).length) continue
    const col = Math.max(...Object.keys(r.amounts).map(Number))
    const v = _val(r, page, name, col, key)
    if (!v || v.value <= 0) continue
    let start, end
    if (s.includes('当期分')) { start = null; end = fyEnd } else {
      const parts = nfkc(r.label).split(/[〜～~]/)
      start = parts.length ? parseEraDate(parts[0]) : null
      end = parts.length > 1 ? parseEraDate(parts[1]) : null
    }
    if (!end) { out.messages.push(`${name}：「${r.label}」の事業年度が読み取れません`); continue }
    const kind = s.includes('災害') ? '災害損失' : '青色欠損'
    res.push({ vintage_start: start, vintage_end: end, kind, amount: v })
  }
  return res
}

const sq = (s) => s.replace(/\s/g, '')

const PARSERS = {
  beppyo1(rows, page, name, out) {
    for (const r of rows) {
      if (sq(r.label_n).includes('法人税額の特別控除額')) {
        const v = _val(r, page, name, 1, 'tax_credits', '法人税額の特別控除額')
        if (v) out.tax_credits = v
      }
    }
  },
  local6_9(rows, page, name, out, fyEnd) { out.nol_ent.push(..._vintageRows(rows, page, name, out, fyEnd, 'nol.amount_ent')) },
  local_inh(rows, page, name, out, fyEnd) { out.nol_inh.push(..._vintageRows(rows, page, name, out, fyEnd, 'nol.amount_inh')) },
  local6(rows, page, name, out) { PARSERS._kintou(rows, page, name, out, '第六号様式', '道府県民税') },
  local20(rows, page, name, out) { PARSERS._kintou(rows, page, name, out, '第二十号様式', '市町村民税') },
  _kintou(rows, page, name, out, form, tax) {
    const auth = out._page_text_auth || ''
    for (const r of rows) {
      if (sq(r.label_n).includes('均等割額')) {
        const v = _val(r, page, name, 1, 'per_capita', `${auth || tax} 均等割額（${form}）`)
        if (v && v.value > 0) { v.form = form; v.authority = auth; v.tax = tax; out.kintou.push(v) }
      }
    }
  },
  beppyo4(rows, page, name, out) {
    let section = 'add'
    let nSub = 0
    for (const r of rows) {
      const s = sq(r.label_n)
      if (!s) continue
      if (s.includes('当期利益又は当期欠損')) { const v = _val(r, page, name, 1, 'pretax_profit', '当期利益又は当期欠損の額'); if (v) out.pretax_profit = v; continue }
      if (s.includes('所得金額又は欠損金額')) { const v = _val(r, page, name, 1, 'taxable_income', '所得金額又は欠損金額'); if (v) out.taxable_income = v; continue }
      if (s.includes('欠損金') && s.includes('当期控除額')) { const v = _val(r, page, name, 1, 'nol_deduction', '欠損金又は災害損失金等の当期控除額'); if (v) out.nol_deduction = v; continue }
      if (s.startsWith('小計')) { nSub += 1; section = nSub === 1 ? 'ded' : 'after'; continue }
      if (_isTotal(s)) continue
      // 仮計の後（寄附金の損金不算入額・法人税額から控除される所得税額など）も、社外流出の行は永久差異（加算）とする
      if (3 in r.amounts) {
        const v = _val(r, page, name, 3, 'perm')
        if (v) { v.kind = section === 'after' ? 'add' : section; out.perm.push(v) }
      }
    }
  },
  beppyo5_1(rows, page, name, out) {
    for (const r of rows) {
      const s = sq(r.label_n)
      if (!s) continue
      if (s.startsWith('差引合計額') || s.includes('資本金等の額の計算')) break
      if (!Object.keys(r.amounts).length) continue
      const close = _val(r, page, name, 4, 'temp.closing')
      const opening = _val(r, page, name, 1, 'temp.opening')
      if (close === null && opening === null) continue
      out.temp.push({ label: r.label, closing: close, opening })
    }
  },
  beppyo5_2(rows, page, name, out) {
    const hits = [], opens = []
    for (const r of rows) {
      const s = sq(r.label_n)
      if (s.includes('事業税') && s.includes('当期分')) { const v = _val(r, page, name, 6, 'enterprise_tax'); if (v && v.value) hits.push(v) }
      if (s.includes('事業税') && s.includes('前期分')) { const v = _val(r, page, name, 1, 'enterprise_tax_opening'); if (v && v.value) opens.push(v) }
    }
    if (opens.length) {
      const o0 = { ...opens[0] }
      o0.value = psum(opens.map((o) => o.value))
      o0.label = '未払事業税の期首（別表五（二）事業税の前期分 期首現在未納税額）'
      out.enterprise_tax_opening = o0
    }
    if (hits.length) {
      const h0 = { ...hits[0] }
      h0.value = psum(hits.map((h) => h.value))
      h0.label = '未払事業税（別表五（二）事業税の当期分 期末現在未納税額）'
      h0.parts = hits
      out.enterprise_tax = h0
    }
  },
  beppyo7_1(rows, page, name, out, fyEnd) { out.nol.push(..._vintageRows(rows, page, name, out, fyEnd, 'nol.amount')) },
}

export { CIRCLED }
