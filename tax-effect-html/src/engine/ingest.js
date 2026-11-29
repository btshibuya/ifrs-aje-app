// 取り込んだ申告書の値を、会社×年度のデータに反映する（Python 版 taxnote/ingest.py を移したもの）
//
// - 値には出典（文書ID・ページ・座標・元の文字列）を付けて cy.src に保存する
// - 一時差異は項目名で突き合わせ、利用者が設定した注記項目・解消区分・スケジュールは残す
// - 手で追加した行（出典が手入力）は消さない
//
// 実物の配置の申告書（ext.layout === 'real'）では、国税と地方税が別々の PDF になることがあるため、次の点だけ
// Python 版から変えている（このツールのデモ様式の取込みは Python 版とまったく同じ）。
//   - 別表五（一）を含まない PDF（地方税の申告書だけなど）の未払事業税は、「未払事業税」の行だけを更新する（ほかの行は消さない）
//   - 未払事業税の期首（別表五（二））と期末（第六号様式）は、それぞれある方だけを更新する
//   - 均等割は自治体ごとに置き換える（同じ様式・同じ自治体の行だけ。別の PDF で取り込んだ自治体は残す）
//   - 未払事業税は、期首（別表五（二））・期末（第六号様式）のうちこの PDF にある方だけを更新し、ない方はいまの値（手入力を含む）を残す
//   - 別表七（一）の「計」の翌期繰越額が0と読めたとき（すべて使い切った）だけ、申告書・繰越の欠損金の行を消す
import { classifyRow, permCategory } from './masters.js'
import { newId } from './models.js'
import { c0, psum, truthy, blank } from './py.js'

const _norm = (s) => (s || '').replace(/[\s　]/g, '')
const _src = (v, docId) => ({ ...v.src, doc: docId })
const _norm2 = (s) => (s || '').replace(/[\s　（）()]/g, '')

export function applyExtraction(cy, docId, ext, docSha = null) {
  const msgs = []
  if (!cy.src) cy.src = {}
  const src = cy.src
  const real = ext.layout === 'real'

  if (ext.taxable_income) {
    cy.taxable_income = ext.taxable_income.value
    src.taxable_income = _src(ext.taxable_income, docId)
    msgs.push(`所得金額 ${c0(cy.taxable_income)}円`)
  }
  if (ext.nol_deduction) {
    cy.nol_deduction = ext.nol_deduction.value
    src.nol_deduction = _src(ext.nol_deduction, docId)
  }

  // 別表四の社外流出（永久差異）
  if (truthy(ext.perm)) {
    const keep = (cy.perm || []).filter((r) => (src[`perm.${r.id}.amount`] || {}).type !== 'pdf')
    const rows = []
    for (const v of ext.perm) {
      const rid = newId()
      rows.push({ id: rid, label: v.label, amount: Math.abs(v.value), kind: v.kind || 'add', category: permCategory(v.label) })
      src[`perm.${rid}.amount`] = _src(v, docId)
    }
    cy.perm = [...rows, ...keep]
    msgs.push(`社外流出項目 ${rows.length}件`)
  }

  // 別表五（一）・五（二）の一時差異
  const temps = [...(ext.temp || [])]
  // 実物の配置：期末は第六号様式（地方税の申告書）、期首は別表五（二）。この PDF にない方は、いまの値を残す
  //   keepClosing：この PDF に第六号様式の事業税の行がない／keepOpening：この PDF に別表五（二）の事業税の欄がない
  const keepClosing = real && !ext.enterprise_tax
  const keepOpening = real && !ext.enterprise_tax_opening && !ext.enterprise_tax_opening_checked
  const prevEnt = (cy.temp || []).find((r) => _norm(r.label) === '未払事業税') || null
  const b51HasEnt = real && (ext.temp || []).some((t) => _norm2(t.label) === '未払事業税')
  const prevFromB51 = real && prevEnt && ((src[`temp.${prevEnt.id}.closing`] || {}).form || '').startsWith('別表五（一）')
  if (real && (b51HasEnt || prevFromB51) && ext.enterprise_tax) {
    msgs.push('別表五（一）に「未払事業税」の行があるため、第六号様式の事業税（この申告により納付すべき事業税額など）は使いませんでした（二重にしないため）')
  }
  if (!real) {
    if (ext.enterprise_tax) temps.push({ label: '未払事業税', closing: ext.enterprise_tax, opening: ext.enterprise_tax_opening ?? null, fixed_kind: 'deductible' })
  } else if (temps.length && !b51HasEnt && (ext.enterprise_tax || ext.enterprise_tax_opening || prevEnt)) {
    temps.push({ label: '未払事業税', closing: ext.enterprise_tax || null, opening: ext.enterprise_tax_opening || null, fixed_kind: 'deductible', keepClosing, keepOpening })
  }
  if (real && !(ext.temp || []).length && !prevFromB51 && (ext.enterprise_tax || ext.enterprise_tax_opening || (prevEnt && ext.enterprise_tax_opening_checked))) {
    // 別表五（一）を含まない PDF（地方税の申告書だけなど）：未払事業税の行だけを更新する（ほかの行は消さない）
    const rows = cy.temp || []
    let row = prevEnt
    if (!row) {
      const g = classifyRow('未払事業税', 1)
      row = { id: newId(), label: '未払事業税', opening: null, closing: null, kind: 'deductible', note_item: '', side: g.side, reversal: 'short', sched: [0, 0, 0, 0, 0] }
      rows.push(row)
    }
    if (ext.enterprise_tax) { row.closing = ext.enterprise_tax.value; src[`temp.${row.id}.closing`] = _src(ext.enterprise_tax, docId) }
    if (ext.enterprise_tax_opening) { row.opening = ext.enterprise_tax_opening.value; src[`temp.${row.id}.opening`] = _src(ext.enterprise_tax_opening, docId) } else if (!keepOpening) { row.opening = null; delete src[`temp.${row.id}.opening`] }
    cy.temp = rows
    msgs.push(`未払事業税（${[ext.enterprise_tax ? `期末 ${c0(ext.enterprise_tax.value)}円` : '', ext.enterprise_tax_opening ? `期首 ${c0(ext.enterprise_tax_opening.value)}円` : ''].filter(Boolean).join('・') || '期首なし'}）`)
  } else if (temps.length) {
    const old = new Map()
    for (const r of (cy.temp || [])) old.set(_norm(r.label), r)
    const manual = (cy.temp || []).filter((r) => (src[`temp.${r.id}.closing`] || {}).type !== 'pdf')
    const rows = []
    const usedIds = new Set()
    for (const t of temps) {
      const closeV = t.closing ? t.closing.value : 0.0
      let prev = old.get(_norm(t.label)) || null
      if (prev && usedIds.has(prev.id)) prev = null   // 同じ項目名の行が複数あるとき、2行目以降は別の行にする
      if (prev) usedIds.add(prev.id)
      if (prev && manual.includes(prev)) manual.splice(manual.indexOf(prev), 1)
      const gg = classifyRow(t.label, closeV)
      const row = {
        id: prev ? prev.id : newId(), label: t.label,
        opening: t.keepOpening ? (prev ? prev.opening ?? null : null) : (t.opening ? t.opening.value : null),
        closing: t.keepClosing ? (prev ? prev.closing ?? null : null) : closeV,
        kind: (prev || {}).kind || t.fixed_kind || 'auto',
        note_item: (prev || {}).note_item || '',
        side: (prev || {}).side || gg.side,
        reversal: (prev || {}).reversal || (t.fixed_kind ? 'short' : gg.reversal),
        sched: truthy((prev || {}).sched) ? prev.sched : [0, 0, 0, 0, 0],
      }
      rows.push(row)
      if (t.closing) src[`temp.${row.id}.closing`] = _src(t.closing, docId)
      if (t.opening) src[`temp.${row.id}.opening`] = _src(t.opening, docId)
    }
    cy.temp = [...rows, ...manual]
    const nEx = rows.filter((r) => classifyRow(r.label, r.closing)['kind'] === 'exclude').length
    msgs.push(`別表五の行 ${rows.length}件（うち一時差異でない行 ${nEx}件）`)
  }

  // 別表七（一）の繰越欠損金
  // 実物の配置で、別表七（一）の「計」の翌期繰越額が0（または空欄）と読めたときは、欠損金が0件（すべて使い切った）
  const nolZero = real && ext.nol_zero_confirmed === true && !(ext.nol || []).length
  if (truthy(ext.nol) || nolZero) {
    // 申告書・前期からの繰越の行は、取り込んだ別表七（一）で置き換える（手で追加した行と地方税だけの行は残す）
    const keep = (cy.nol || []).filter((n) => !['pdf', 'carry'].includes((src[`nol.${n.id}.amount`] || {}).type))
    const old = new Map()
    for (const n of (cy.nol || [])) old.set(n.vintage_end, n)
    const rows = []
    for (const v of (ext.nol || [])) {
      const prev = old.get(v.vintage_end) || {}
      const rid = prev.id || newId()
      rows.push({ id: rid, vintage_start: v.vintage_start, vintage_end: v.vintage_end, kind: v.kind,
        amount: v.amount.value, amount_inh: prev.amount_inh ?? null, inh_basis: prev.inh_basis ?? null,
        amount_ent: prev.amount_ent ?? null, specific: prev.specific ?? false })
      src[`nol.${rid}.amount`] = _src(v.amount, docId)
    }
    const ends = new Set(rows.map((r) => r.vintage_end))
    rows.sort((a, b) => (a.vintage_end < b.vintage_end ? -1 : a.vintage_end > b.vintage_end ? 1 : 0))
    cy.nol = [...rows, ...keep.filter((k) => !ends.has(k.vintage_end))]
    msgs.push(`繰越欠損金 ${rows.length}件`)
  }
  // 別表一の税額控除、地方税の申告書の均等割（自治体ごと：第六号様式＝道府県民税、第二十号様式＝市町村民税）
  if (truthy(ext.kintou)) {
    const items = []
    for (const v of ext.kintou) {
      const iid = newId()
      items.push({ id: iid, label: v.label, form: v.form ?? null, authority: v.authority ?? null, tax: v.tax ?? null, amount: v.value })
      src[`per_capita_items.${iid}.amount`] = real && docSha ? { ..._src(v, docId), sha: docSha } : _src(v, docId)
    }
    if (real) {
      const key = (x) => {
        if (x.authority) return `${x.form}|${x.authority}`
        const sr = src[`per_capita_items.${x.id}.amount`] || {}
        return `${x.form}|?|${sr.sha || sr.doc}|${sr.page}`
      }
      const newKeys = new Set(items.map(key))
      const kept = (cy.per_capita_items || []).filter((x) => !newKeys.has(key(x)))
      cy.per_capita_items = [...kept, ...items]
    } else cy.per_capita_items = items
  }
  for (const [key, path, label] of [['tax_credits', 'pl.tax_credits', '税額控除'], ['per_capita', 'pl.per_capita', '住民税均等割']]) {
    if (ext[key]) {
      if (!cy.pl) cy.pl = {}
      let v = ext[key].value
      let note = ext[key].label
      if (real && key === 'per_capita') {
        v = psum((cy.per_capita_items || []).map((x) => x.amount))
        note = '住民税均等割（' + (cy.per_capita_items || []).map((x) => `${x.label} ${c0(x.amount)}円`).join('、') + '）'
      }
      cy.pl[key] = v
      src[path] = key === 'per_capita' ? { ..._src(ext[key], docId), note } : _src(ext[key], docId)
      msgs.push(`${label} ${c0(v)}円`)
    }
  }

  // 地方税の欠損金（事業税：第六号様式別表九、住民税：控除対象額（法人税額基準））
  for (const [key, field, label] of [['nol_ent', 'amount_ent', '事業税の欠損金'], ['nol_inh', 'amount_inh', '住民税の控除対象額']]) {
    if (!truthy(ext[key])) continue
    const rows = cy.nol || (cy.nol = [])
    const byEnd = new Map()
    for (const n of rows) byEnd.set(n.vintage_end, n)
    const seen = new Set()
    for (const v of ext[key]) {
      let n = byEnd.get(v.vintage_end)
      if (!n) {   // 法人税の欠損金は使い切ったが、地方税の欠損金が残っている年度
        n = { id: newId(), vintage_start: v.vintage_start, vintage_end: v.vintage_end, kind: v.kind,
          amount: 0, amount_inh: null, amount_ent: null, specific: false }
        rows.push(n)
        byEnd.set(n.vintage_end, n)
      }
      n[field] = v.amount.value
      if (key === 'nol_inh') n.inh_basis = 'tax'
      src[`nol.${n.id}.${field}`] = _src(v.amount, docId)
      seen.add(n.vintage_end)
    }
    // この申告書にない年度は0（取込み済みの年度だけ）
    for (const n of rows) {
      if (!seen.has(n.vintage_end) && !blank(n[field]) && ['pdf', 'carry'].includes((src[`nol.${n.id}.${field}`] || {}).type)) n[field] = 0
    }
    cy.nol = [...rows].sort((a, b) => ((a.vintage_end || '') < (b.vintage_end || '') ? -1 : (a.vintage_end || '') > (b.vintage_end || '') ? 1 : 0))
    msgs.push(`${label} ${ext[key].length}件`)
  }
  if (!cy.status) cy.status = {}
  cy.status.pdf = true
  return msgs
}
