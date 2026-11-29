// Excel の読み書き（ExcelJS）。Python 版 taxnote/excel_export.py（注記と計算過程の出力）・journal.py（読み込み）を移したもの
//
// Excel 上でも検証できるよう、注記は「明細」シートへの SUMIFS、繰延税金資産は「一時差異 × 税率」、
// 実効税率は税率の構成要素からの数式で出す。開いたときに Excel が数式を計算する（fullCalcOnLoad）。
// 見出しの行は、利用者の決まり（濃い色の塗り＋白い文字にしない）に合わせて「塗りなし・太字・罫線」にしている。
import { BUCKETS } from '../engine/company.js'
import { journalSide } from '../engine/consol.js'
import { YEARS } from '../engine/models.js'
import { RATE_FIELDS } from '../engine/rates.js'
import { DEFAULT_COLUMNS } from '../engine/journal.js'
import { pyRound } from '../engine/py.js'

let EX = null
export function setExcelJS(lib) { EX = lib }
function excel() {
  if (!EX && typeof window !== 'undefined' && window.ExcelJS) EX = window.ExcelJS
  if (!EX) throw new Error('Excel を読み書きする部品（ExcelJS）が読み込まれていません')
  return EX
}

const NAVY = 'FF14254A'
const SOFT = 'FFEEF3FB'
const FONT = { name: 'Meiryo UI', size: 10 }
const BOLD = { name: 'Meiryo UI', size: 10, bold: true }
const THIN = { style: 'thin', color: { argb: 'FFBFBFBF' } }
const BORDER = { top: THIN, bottom: THIN, left: THIN, right: THIN }
const YEN = '#,##0;[Red]△#,##0'
const PCT = '0.00%'

const colLetter = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) } return s }

function setv(ws, r, c, v, st = {}) {
  if (v === null || v === undefined) return null
  const cell = ws.getCell(r, c)
  if (typeof v === 'string' && v.startsWith('=')) cell.value = { formula: v.slice(1) }
  else cell.value = v
  if (st.font) cell.font = st.font
  if (st.fmt) cell.numFmt = st.fmt
  if (st.fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: st.fill } }
  if (st.border) cell.border = BORDER
  if (st.align) cell.alignment = st.align
  return cell
}

/** 見出しの行（塗りなし・太字・罫線） */
function head(ws, row, values) {
  values.forEach((v, k) => setv(ws, row, k + 1, v, { font: BOLD, border: true, align: { horizontal: 'center', vertical: 'middle', wrapText: true } }))
}

function srcText(src, docs) {
  if (!src) return ''
  if (src.type === 'pdf') {
    const name = (docs[src.doc] || {}).filename || ''
    return `${name} ${src.form || ''} p.${src.page} 「${src.row_label || ''}」${src.column || ''} ${src.text || ''}`
  }
  if (src.type === 'journal') return `${src.file} ${src.sheet} ${src.row}行目`
  return '手入力' + (src.path ? `（${src.path}）` : '')
}

/** 注記と計算過程の Excel（Uint8Array）。docs：{id: {filename}} */
export async function exportXlsx(state, calc, docs = {}) {
  const ExcelJS = excel()
  const T = calc.trace
  const wb = new ExcelJS.Workbook()
  wb.creator = '連結税効果注記ツール'
  wb.calcProperties = { fullCalcOnLoad: true }
  const group = state.group
  const unit = (group.unit || 'thousand') === 'thousand' ? 1000 : 1_000_000
  const unitLabel = unit === 1000 ? '千円' : '百万円'
  const names = Object.fromEntries(state.companies.map((c) => [c.code, c.name]))
  const mv = calc.notes.cur.movement
  // シートの並び（Python 版と同じ）
  const ws = wb.addWorksheet('注記_内訳')
  const we = wb.addWorksheet('注記_繰越期限別')
  const wr = wb.addWorksheet('注記_税率差異')
  const wt = wb.addWorksheet('実効税率')
  const wm = mv ? wb.addWorksheet('注記_増減分析') : null
  const wd = wb.addWorksheet('明細')
  const wn = wb.addWorksheet('計算過程')

  // ---- 明細 ------------------------------------------------------------------
  head(wd, 1, ['年度', '注記', '行', '会社コード', '会社名', '項目', '税目', '一時差異等（円）', 'うち翌期解消額',
    '税率（翌期）', '税率（翌々期以降）', '金額（円）', '出典', '計算ノードID', '元の注記項目'])
  const merged = {}
  for (const y of YEARS) for (const key of ['dta_rows', 'dtl_rows']) for (const x of calc.notes[y].breakdown[key]) {
    for (const m of (x.merged || [])) merged[`${key === 'dta_rows' ? '繰延税金資産' : '繰延税金負債'}|${m}`] = 'その他'
  }
  let r = 2
  const put = (vals0, formula = null) => {
    const vals = [...vals0]
    const mk = `${vals[1]}|${vals[2]}`
    if (mk in merged) {
      const orig = vals[2]
      vals[2] = merged[mk]
      while (vals.length < 14) vals.push(null)
      vals.push(`${orig}（重要性によりその他）`)
    }
    vals.forEach((v, k0) => {
      const k = k0 + 1
      const fmt = [8, 9, 12].includes(k) ? YEN : [10, 11].includes(k) ? '0.00%' : null
      setv(wd, r, k, v, { font: FONT, fmt })
    })
    if (formula) setv(wd, r, 12, formula.replaceAll('{r}', r), { fmt: YEN, font: FONT })
    r += 1
  }
  for (const [code, years] of Object.entries(calc.results)) {
    for (const [y, res] of Object.entries(years)) {
      if (!['prior', 'cur'].includes(y)) continue   // 前々期は期首残高の計算用で、注記には出さない
      const yl = y === 'cur' ? '当期' : '前期'
      for (const it of res.items) {
        const sec = it.kind === 'deductible' ? '繰延税金資産' : '繰延税金負債'
        const src = (T[`${res.p}:temp:${it.id}:closing`] || {}).src
        for (const c of res.comps) {
          const t = it.tax[c.key]
          put([yl, sec, it.note_item, code, names[code] ?? null, it.label, c.label, it.amount, t.y1,
            t.rn, t.rf, null, srcText(src, docs), `${res.p}:item:${it.id}:${c.key}:gross`], '=I{r}*J{r}+(H{r}-I{r})*K{r}')
        }
      }
      for (const n of res.nols) {
        const src = (T[`${res.p}:nol:${n.id}:amount`] || {}).src
        put([yl, '繰延税金資産', '税務上の繰越欠損金', code, names[code] ?? null, `${n.vintage_end}発生`, '',
          n.amount, null, null, null, n.gross, srcText(src, docs), n.gross_id])
        const b = BUCKETS[n.bucket]
        put([yl, '期限別（a）', b, code, names[code] ?? null, `${n.vintage_end}発生（期限 ${n.expiry}）`, '', n.amount, null, null, null, n.gross, '', n.gross_id])
        put([yl, '期限別評価性引当額', b, code, names[code] ?? null, `${n.vintage_end}発生`, '', null, null, null, null, -n.va, '', n.va_id])
        put([yl, '期限別繰延税金資産', b, code, names[code] ?? null, `${n.vintage_end}発生`, '', null, null, null, null, n.rec, '', n.rec_id])
      }
      put([yl, '評価性引当額', '税務上の繰越欠損金', code, names[code] ?? null, '評価性引当額', '', null, null, null, null,
        -res.totals.va_nol, '回収可能性の判定による', `${res.p}:va_nol`])
      put([yl, '評価性引当額', '将来減算一時差異等', code, names[code] ?? null, '評価性引当額', '', null, null, null, null,
        -res.totals.va_temp, '回収可能性の判定による', `${res.p}:va_temp`])
    }
  }
  for (const ln of [...(state.journals || []), ...(calc.auto_lines || [])]) {
    if (!['繰延税金資産', '繰延税金負債'].includes(ln.acct_type) || !['prior', 'cur'].includes(ln.year)) continue
    const yl = ln.year === 'cur' ? '当期' : '前期'
    const e = ln.debit - ln.credit
    const [side, ni] = journalSide(ln)
    let sec, row, amt
    if (side === 'va') { sec = '評価性引当額'; row = '将来減算一時差異等'; amt = e } else if (side === 'dtl') { sec = '繰延税金負債'; row = ni; amt = -e } else { sec = '繰延税金資産'; row = ni; amt = e }
    put([yl, sec, row, ln.company, names[ln.company] ?? '連結',
      ln.auto ? `連結特有の項目 ${ln.memo || ''}` : `連結仕訳 ${ln.category}`, '', null, null, null, null,
      amt, ln.auto ? '連結特有の項目（自動計算。計算過程はアプリで確認）' : `${ln.file} ${ln.row}行目`,
      `J:${ln.year}:${ln.row}`])
  }
  const last = r - 1
  ;[6, 16, 22, 10, 22, 34, 18, 16, 16, 10, 12, 16, 60, 34].forEach((w, k) => { wd.getColumn(k + 1).width = w })
  wd.views = [{ state: 'frozen', xSplit: 0, ySplit: 1 }]
  wd.autoFilter = `A1:N${last}`

  const rng = (col) => `明細!$${col}$2:$${col}$${Math.max(last, 2)}`
  const sumifs = (yearCell, sec, rowCell) => `SUMIFS(${rng('L')},${rng('A')},${yearCell},${rng('B')},"${sec}",${rng('C')},${rowCell})`
  const disp = (expr) => `=${(group.rounding || 'floor') === 'floor' ? 'ROUNDDOWN' : 'ROUND'}(ROUND(${expr},6)/${unit},0)`
  const sgn = (a) => (a ? (a > 0 ? `+${a}` : `${a}`) : '')

  // ---- 注記：内訳 -------------------------------------------------------------
  setv(ws, 1, 1, '繰延税金資産及び繰延税金負債の発生の主な原因別の内訳', { font: { name: 'Meiryo UI', size: 12, bold: true, color: { argb: NAVY } } })
  setv(ws, 2, 4, `（単位：${unitLabel}）`, { font: FONT })
  head(ws, 3, ['区分', '項目', group.labels.prior, group.labels.cur])
  setv(ws, 1, 26, '前期'); setv(ws, 2, 26, '当期')   // SUMIFS の年度キー
  let row = 4
  const YK = { 3: 'prior', 4: 'cur' }
  const adjust = !!group.rounding_adjust
  const dispMap = Object.fromEntries(YEARS.map((y) => [y, calc.notes[y].display]))
  const line = (secLabel, item, sec, rowKey, bold = false, formulaByYear = null) => {
    setv(ws, row, 1, secLabel, { font: FONT })
    setv(ws, row, 2, item, { font: bold ? BOLD : FONT })
    for (const [k, ycell] of [[3, '$Z$1'], [4, '$Z$2']]) {
      let v
      if (formulaByYear) v = formulaByYear(k)
      else { setv(ws, row, 26, rowKey); v = disp(sumifs(ycell, sec, `$Z$${row}`)) }
      setv(ws, row, k, v, { fmt: YEN, font: bold ? BOLD : FONT, border: true, fill: bold ? SOFT : null })
    }
    row += 1
    return row - 1
  }
  const cellOf = (y, key, label) => calc.notes[y].breakdown[key].find((x) => x.label === label) || null
  const rowFormula = (key, label, sec) => (k) => {
    const y = YK[k], ycell = k === 3 ? '$Z$1' : '$Z$2'
    const x = cellOf(y, key, label)
    const adj = x ? dispMap[y][x.id].adj : 0
    return disp(sumifs(ycell, sec, `$Z$${row}`)) + sgn(adj)
  }
  const secFormula = (secs, signDtl = false) => (k) => {
    const ycell = k === 3 ? '$Z$1' : '$Z$2'
    const parts = secs.map((sc) => `SUMIFS(${rng('L')},${rng('A')},${ycell},${rng('B')},"${sc}")`)
    return disp(!signDtl ? parts.join('+') : `${parts[0]}+${parts[1]}-${parts[2]}`)
  }
  const rowsOf = (key) => { const out = []; for (const y of YEARS) for (const x of calc.notes[y].breakdown[key]) if (!out.includes(x.label)) out.push(x.label); return out }
  for (const it of rowsOf('dta_rows')) { setv(ws, row, 26, it); line('繰延税金資産', it, null, null, false, rowFormula('dta_rows', it, '繰延税金資産')) }
  setv(ws, row, 26, '税務上の繰越欠損金')
  line('繰延税金資産', '税務上の繰越欠損金（注）', '繰延税金資産', '税務上の繰越欠損金', false,
    (k) => disp(sumifs(k === 3 ? '$Z$1' : '$Z$2', '繰延税金資産', `$Z$${row}`)) + sgn(dispMap[YK[k]][calc.notes[YK[k]].breakdown.nol.id].adj))
  const subR = line('', '繰延税金資産小計', null, null, true, secFormula(['繰延税金資産']))
  setv(ws, row, 26, '税務上の繰越欠損金')
  line('', '税務上の繰越欠損金に係る評価性引当額（注）', null, null, false,
    (k) => disp(sumifs(k === 3 ? '$Z$1' : '$Z$2', '評価性引当額', `$Z$${row}`)) + sgn(dispMap[YK[k]][calc.notes[YK[k]].breakdown.va_nol.id].adj))
  setv(ws, row, 26, '将来減算一時差異等')
  line('', '将来減算一時差異等の合計に係る評価性引当額', null, null, false,
    (k) => disp(sumifs(k === 3 ? '$Z$1' : '$Z$2', '評価性引当額', `$Z$${row}`)) + sgn(dispMap[YK[k]][calc.notes[YK[k]].breakdown.va_temp.id].adj))
  const vas = line('', '評価性引当額小計', null, null, true, secFormula(['評価性引当額']))
  const dtaTot = line('', '繰延税金資産合計', null, null, true,
    adjust ? (k) => `=${colLetter(k)}${subR}+${colLetter(k)}${vas}` : secFormula(['繰延税金資産', '評価性引当額']))
  for (const it of rowsOf('dtl_rows')) { setv(ws, row, 26, it); line('繰延税金負債', it, null, null, false, rowFormula('dtl_rows', it, '繰延税金負債')) }
  const dtlTot = line('', '繰延税金負債合計', null, null, true, secFormula(['繰延税金負債']))
  line('', '繰延税金資産（負債）の純額', null, null, true,
    adjust ? (k) => `=${colLetter(k)}${dtaTot}-${colLetter(k)}${dtlTot}` : secFormula(['繰延税金資産', '評価性引当額', '繰延税金負債'], true))
  row += 1
  setv(ws, row, 1, '※ 各行は「明細」シートの SUMIFS。' + (adjust ? '端数調整は数式の末尾の ＋／− の数（単位）です。小計・合計は表示額の積上げです。'
    : '各金額を単独で端数処理しているため、合計と内訳の合計が一致しないことがあります。'), { font: { name: 'Meiryo UI', size: 9, color: { argb: 'FF767676' } } })
  ws.getColumn(1).width = 14; ws.getColumn(2).width = 44; ws.getColumn(3).width = 18; ws.getColumn(4).width = 18
  ws.getColumn(26).hidden = true

  // ---- 注記：繰越期限別 ------------------------------------------------------
  setv(we, 1, 1, '税務上の繰越欠損金及びその繰延税金資産の繰越期限別の金額', { font: { name: 'Meiryo UI', size: 12, bold: true, color: { argb: NAVY } } })
  let rr = 3
  for (const [y, yk] of [['prior', '前期'], ['cur', '当期']]) {
    setv(we, rr, 1, `${group.labels[y]}（${group.period_names[y]}）　（単位：${unitLabel}）`, { font: BOLD })
    rr += 1
    head(we, rr, ['', ...BUCKETS, '合計'])
    rr += 1
    for (const [sec, lbl] of [['期限別（a）', '税務上の繰越欠損金（a）'], ['期限別評価性引当額', '評価性引当額'], ['期限別繰延税金資産', '繰延税金資産']]) {
      setv(we, rr, 1, lbl, { font: FONT })
      BUCKETS.forEach((bl, i) => {
        setv(we, rr, i + 2, disp(`SUMIFS(${rng('L')},${rng('A')},"${yk}",${rng('B')},"${sec}",${rng('C')},"${bl}")`), { fmt: YEN, border: true, font: FONT })
      })
      setv(we, rr, BUCKETS.length + 2, `=SUM(B${rr}:${colLetter(BUCKETS.length + 1)}${rr})`, { fmt: YEN, border: true, font: BOLD })
      rr += 1
    }
    setv(we, rr, 1, '（a）税務上の繰越欠損金は、法定実効税率を乗じた額です。', { font: { name: 'Meiryo UI', size: 9, color: { argb: 'FF767676' } } })
    rr += 2
  }
  we.getColumn(1).width = 26
  for (let k = 2; k < 9; k++) we.getColumn(k).width = 14

  // ---- 注記：税率差異 ------------------------------------------------------
  setv(wr, 1, 1, '法定実効税率と税効果会計適用後の法人税等の負担率との差異の原因となった主要な項目別の内訳', { font: { name: 'Meiryo UI', size: 12, bold: true, color: { argb: NAVY } } })
  head(wr, 3, ['項目', `${group.labels.prior}（円）`, '率', `${group.labels.cur}（円）`, '率'])
  const labels = []
  for (const y of YEARS) for (const x of ((calc.notes[y].rec || {}).rows || [])) if (!labels.includes(x.label)) labels.push(x.label)
  setv(wr, 4, 1, '税金等調整前当期純利益', { font: FONT })
  setv(wr, 5, 1, '法定実効税率', { font: BOLD })
  for (const [k, y] of [[2, 'prior'], [4, 'cur']]) {
    const rec = calc.notes[y].rec
    if (!rec) continue
    setv(wr, 4, k, rec.pbt_value, { fmt: YEN })
    setv(wr, 5, k + 1, T[rec.base_id].value, { fmt: PCT })
    setv(wr, 5, k, `=${colLetter(k)}4*${colLetter(k + 1)}5`, { fmt: YEN })
  }
  rr = 6
  for (const lbl of labels) {
    setv(wr, rr, 1, lbl, { font: FONT })
    for (const [k, y] of [[2, 'prior'], [4, 'cur']]) {
      const rec = calc.notes[y].rec
      const x = ((rec || {}).rows || []).find((xx) => xx.label === lbl)
      if (x) {
        setv(wr, rr, k, x.amount, { fmt: YEN })
        setv(wr, rr, k + 1, `=${colLetter(k)}${rr}/${colLetter(k)}$4`, { fmt: PCT })
      }
    }
    rr += 1
  }
  setv(wr, rr, 1, '税効果会計適用後の法人税等の負担率', { font: BOLD })
  for (const k of [2, 4]) {
    const cl = colLetter(k)
    setv(wr, rr, k, `=SUM(${cl}5:${cl}${rr - 1})`, { fmt: YEN })
    setv(wr, rr, k + 1, `=${cl}${rr}/${cl}$4`, { fmt: PCT })
  }
  rr += 1
  setv(wr, rr, 1, '（確認）法人税等合計', { font: FONT })
  for (const [k, y] of [[2, 'prior'], [4, 'cur']]) {
    const rec = calc.notes[y].rec
    if (rec) {
      setv(wr, rr, k, T[rec.actual].value, { fmt: YEN })
      setv(wr, rr, k + 1, `=IF(ROUND(${colLetter(k)}${rr}-${colLetter(k)}${rr - 1},0)=0,"一致","不一致")`)
    }
  }
  wr.getColumn(1).width = 46
  for (const c of [2, 3, 4, 5]) wr.getColumn(c).width = 16

  // ---- 実効税率 --------------------------------------------------------------
  head(wt, 1, ['会社コード', '会社名', '年度', '適用', ...RATE_FIELDS.map(([, l]) => l), '事業税率 e', '法定実効税率（数式）', 'アプリの計算', '照合'])
  rr = 2
  const sets = { current: '当期', near: '翌期解消', far: '翌々期以降', old: '改正前（前期の翌々期以降）', old_law_near: '税法の改正前・翌期', old_law: '税法の改正前・翌々期以降' }
  for (const [code, years] of Object.entries(calc.results)) {
    for (const [y, res] of Object.entries(years)) {
      if (!['prior', 'cur'].includes(y)) continue
      for (const [sk, sl] of Object.entries(sets)) {
        const rs = (res.raw_rates || {})[sk]
        if (rs === null || rs === undefined) continue
        const vals = [code, names[code] ?? null, y === 'cur' ? '当期' : '前期', sl + (res.profile_mode === 'auto' ? '（自動計算）' : ''),
          ...RATE_FIELDS.map(([k]) => Number(rs[k] || 0))]
        vals.forEach((v, k0) => setv(wt, rr, k0 + 1, v, { fmt: k0 + 1 > 4 ? '0.0000' : null }))
        setv(wt, rr, 13, `=I${rr}+J${rr}*K${rr}`, { fmt: '0.0000%' })
        setv(wt, rr, 14, `=IF(L${rr}>0,L${rr},ROUND((E${rr}*(1+F${rr}+G${rr}+H${rr})+M${rr})/(1+M${rr}),4))`, { fmt: PCT })
        setv(wt, rr, 15, res.rates[sk].total, { fmt: PCT })
        setv(wt, rr, 16, `=IF(ROUND(N${rr}-O${rr},6)=0,"一致","不一致")`)
        rr += 1
      }
    }
  }
  for (let k = 1; k <= 16; k++) wt.getColumn(k).width = k > 2 ? 12 : 18

  // ---- 増減分析（前期末 → 当期末） --------------------------------------------
  if (mv) {
    setv(wm, 1, 1, '（参考）繰延税金資産・負債の増減分析（前期末 → 当期末）　単位：円', { font: BOLD })
    head(wm, 2, ['項目', '前期末', '税率変更', '連結仕訳・連結特有の項目', '一時差異等の増減（発生・解消）', '当期末', '照合', 'アプリの増減', 'ノードID'])
    rr = 3
    const secRows = { dta: [], va: [], dtl: [] }
    let dtaRow = null
    for (const [sec, title] of [['dta', '繰延税金資産'], ['va', '評価性引当額'], ['dtl', '繰延税金負債']]) {
      setv(wm, rr, 1, title, { font: BOLD })
      rr += 1
      for (const x of mv.rows.filter((q) => q.section === sec)) {
        setv(wm, rr, 1, '　' + x.label, { font: FONT })
        for (const [k, col] of [[2, 'open'], [3, 'rate'], [4, 'journal'], [6, 'close']]) setv(wm, rr, k, pyRound(T[x[col]].value, 6), { fmt: YEN })
        setv(wm, rr, 5, `=F${rr}-B${rr}-C${rr}-D${rr}`, { fmt: YEN })
        setv(wm, rr, 7, `=IF(ROUND(B${rr}+C${rr}+D${rr}+E${rr}-F${rr},0)=0,"一致","不一致")`)
        setv(wm, rr, 8, pyRound(T[x.change].value, 6), { fmt: YEN })
        setv(wm, rr, 9, x.change)
        secRows[sec].push(rr)
        rr += 1
      }
      if (sec === 'va') {
        setv(wm, rr, 1, '繰延税金資産合計', { font: BOLD })
        const rows_ = [...secRows.dta, ...secRows.va]
        for (let k = 2; k < 7; k++) { const L = colLetter(k); setv(wm, rr, k, rows_.length ? '=' + rows_.map((q) => `${L}${q}`).join('+') : 0, { fmt: YEN }) }
        setv(wm, rr, 8, pyRound(T[mv.totals.dta.change].value, 6), { fmt: YEN })
        setv(wm, rr, 9, mv.totals.dta.change)
        dtaRow = rr
        rr += 1
      }
    }
    setv(wm, rr, 1, '繰延税金負債合計', { font: BOLD })
    for (let k = 2; k < 7; k++) { const L = colLetter(k); setv(wm, rr, k, secRows.dtl.length ? '=' + secRows.dtl.map((q) => `${L}${q}`).join('+') : 0, { fmt: YEN }) }
    setv(wm, rr, 8, pyRound(T[mv.totals.dtl.change].value, 6), { fmt: YEN })
    setv(wm, rr, 9, mv.totals.dtl.change)
    const dtlRow = rr
    rr += 1
    setv(wm, rr, 1, '繰延税金資産（負債）の純額', { font: BOLD })
    for (let k = 2; k < 7; k++) { const L = colLetter(k); setv(wm, rr, k, `=${L}${dtaRow}-${L}${dtlRow}`, { fmt: YEN }) }
    setv(wm, rr, 8, pyRound(T[mv.totals.net.change].value, 6), { fmt: YEN })
    setv(wm, rr, 9, mv.totals.net.change)
    const netRow = rr
    rr += 2
    const rc = mv.recon
    head(wm, rr, ['純額の増減の内訳', '金額', 'アプリの計算', '照合'])
    rr += 1
    const r0 = rr
    setv(wm, rr, 1, '純額の増減（当期末 − 前期末）')
    setv(wm, rr, 2, `=F${netRow}-B${netRow}`, { fmt: YEN })
    setv(wm, rr, 3, pyRound(T[rc.dnet].value, 6), { fmt: YEN })
    rr += 1
    setv(wm, rr, 1, '　法人税等調整額によるもの（符号を反転）')
    setv(wm, rr, 2, pyRound(T[rc.pl].value, 6), { fmt: YEN })
    setv(wm, rr, 3, pyRound(T[rc.pl].value, 6), { fmt: YEN })
    rr += 1
    setv(wm, rr, 1, '　その他の包括利益（評価差額金等）によるもの')
    setv(wm, rr, 2, pyRound(T[rc.oci].value, 6), { fmt: YEN })
    setv(wm, rr, 3, pyRound(T[rc.oci].value, 6), { fmt: YEN })
    rr += 1
    setv(wm, rr, 1, '　その他（開始仕訳・新規連結・換算差額など）')
    setv(wm, rr, 2, `=B${r0}-B${r0 + 1}-B${r0 + 2}`, { fmt: YEN })
    setv(wm, rr, 3, pyRound(T[rc.other].value, 6), { fmt: YEN })
    for (let x = r0; x <= rr; x++) setv(wm, x, 4, `=IF(ROUND(B${x}-C${x},0)=0,"一致","不一致")`)
    rr += 2
    setv(wm, rr, 1, '※ 前期末・税率変更・連結仕訳・当期末は「計算過程」シートのノードの値。一時差異等の増減と合計は数式です。', { font: FONT })
    wm.getColumn(1).width = 46
    for (let k = 2; k < 9; k++) wm.getColumn(k).width = 18
    wm.getColumn(9).hidden = true
  }

  // ---- 計算過程 --------------------------------------------------------------
  head(wn, 1, ['ノードID', '名前', '値', '計算式', '参照したノード', '出典'])
  rr = 2
  for (const [nid, n] of Object.entries(T)) {
    let f = n.formula || ''
    n.refs.forEach((ref, k) => { f = f.replaceAll(`{${k}}`, `[${(T[ref] || {}).label ?? ref}]`) })
    const vals = [nid, n.label, n.value, f, n.refs.join(' / '), n.kind === 'input' ? srcText(n.src, docs) : '']
    vals.forEach((v, k0) => setv(wn, rr, k0 + 1, v === '' ? null : v, { fmt: k0 === 2 ? (n.unit === 'rate' ? PCT : YEN) : null }))
    rr += 1
  }
  ;[40, 46, 18, 80, 60, 60].forEach((w, k) => { wn.getColumn(k + 1).width = w })
  wn.views = [{ state: 'frozen', xSplit: 0, ySplit: 1 }]

  const buf = await wb.xlsx.writeBuffer()
  return new Uint8Array(buf)
}

// ---- 読み込み（連結仕訳） -----------------------------------------------------
function cellVal(v) {
  if (v === null || v === undefined) return null
  if (v instanceof Date) return v
  if (typeof v === 'object') {
    if ('result' in v) return v.result ?? null
    if ('richText' in v) return v.richText.map((t) => t.text).join('')
    if ('text' in v) return v.text
    if ('error' in v) return null
    if ('formula' in v || 'sharedFormula' in v) return null
  }
  return v
}

/** Excel の1つのシートを、行ごとの値の配列にする（openpyxl の iter_rows(values_only=True) と同じ形） */
export async function readSheetRows(bytes, preferSheet = '連結仕訳') {
  const ExcelJS = excel()
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes)
  const ws = wb.getWorksheet(preferSheet) || wb.worksheets[0]
  if (!ws) throw new Error('シートが見つかりません')
  const rows = []
  const nCols = ws.columnCount
  for (let r = 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const vals = []
    for (let c = 1; c <= nCols; c++) vals.push(cellVal(row.getCell(c).value))
    rows.push(vals)
  }
  return { rows, sheet: ws.name }
}

/** 連結仕訳の暫定レイアウトのひな形（デモの仕訳入り） */
export async function journalXlsx(rows) {
  const ExcelJS = excel()
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('連結仕訳')
  for (const r of rows) ws.addRow(r)
  ;[8, 8, 26, 10, 18, 14, 14, 14, 16, 22, 30].forEach((w, k) => { ws.getColumn(k + 1).width = w })
  return new Uint8Array(await wb.xlsx.writeBuffer())
}

export { DEFAULT_COLUMNS }
