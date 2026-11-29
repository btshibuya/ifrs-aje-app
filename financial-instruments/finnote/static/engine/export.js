// 数式つきの Excel 出力（単一HTML版）：finnote/excel_export.py と finnote/excel_loans.py を JavaScript に移したもの
// PC版と同じシート・同じセル（値・数式・書式）を作る（tests/test_web_export.py で PC版の出力とセルごとに照合し、
// scripts/check_excel.py で LibreOffice の再計算の結果が画面の値と一致することを確かめている）。
// Excel 出力を直すときは、excel_export.py・excel_loans.py と同時に直してください。
import { Book, colLetter as L1 } from './xlsxwrite.js'
import { pySum } from './trace.js'
// f2：Python の f"{x:,.2f}" と同じ丸め（calc.js）
import { LOAN_ACCTS, addMonths, bucketOf, d, f2 } from './calc.js'
import { ACC, BUCKETS, FV_METHODS } from './masters.js'

const HEAD = 'EEF3FB', TOT = 'F2F7FC'
const B = { b: true, color: '14254A' }
const YL = { prior: '前期', cur: '当期' }
const NUM = '#,##0.00'
const WRAP_V = { wrap: true, vertical: 'center' }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export const ITEM_COLS = ['年度コード', '年度', '会社', '明細ID', '科目キー', '行キー', '科目', '銘柄・相手先', '区分', '時価の算定方法', 'レベル', '種類',
  '取得原価との比較', 'グループ内', '通貨', '期末レート', '計上額（現地通貨）', '時価（現地通貨）', '取得原価（現地通貨）',
  '計上額（円）', '時価（円）', '取得原価（円）', '時価（負債の表示額・円）', 'ノードID', '経過利息（現地通貨・時価から控除）']
const letters = (cols) => Object.fromEntries(cols.map((k, i) => [k, L1(i + 1)]))
const IC = letters(ITEM_COLS)
const ITEM_CRIT = { year: '年度コード', acct: '科目キー', rowkey: '行キー', measure: '区分', level: 'レベル', sectype: '種類', afs_side: '取得原価との比較', ic: 'グループ内' }
const ITEM_FIELD = { book: '計上額（円）', fv: '時価（円）', cost: '取得原価（円）', fv_abs: '時価（負債の表示額・円）' }
const BK_COLS = ['年度コード', '会社', '明細ID', '銘柄・相手先', '科目キー', '行キー', '期日区分', 'グループ内', '通貨', '期末レート', '元本（現地通貨）', '元本（円）', 'ノードID']
const BC = letters(BK_COLS)
const BK_CRIT = { year: '年度コード', acct: '科目キー', rowkey: '行キー', bucket: '期日区分', ic: 'グループ内' }
export const CF_COLS = ['年度コード', '会社', '明細ID', '銘柄・相手先', '回', '支払日', '期末日', '元本', '利息', '元利金', '日数', '年数',
  '割引率', '割引係数', '現在価値', '割引額', '通貨', 'ノードID（現在価値）']
const CC = letters(CF_COLS)

function head(ws, cols, widths = {}) {   // excel_export.py の _head
  cols.forEach((t, j0) => {
    const c = ws.cell(1, j0 + 1, t)
    c.font = B; c.fill = HEAD; c.align = WRAP_V
    ws.setWidth(L1(j0 + 1), widths[t] ?? 14)
  })
  ws.freeze = 'A2'
}
const dt = (s) => (s ? { date: s } : null)

export async function exportXlsx(state, calc) {
  const T = calc.trace
  const g = state.group
  const unit = g.unit === 'million' ? 1_000_000 : 1000
  const rnd = g.rounding || 'floor'
  const cos = Object.fromEntries(state.companies.map((c) => [c.code, c.name]))
  const wb = new Book()

  // ---- 割引計算 -------------------------------------------------------------------
  const wc = wb.active
  wc.title = '割引計算'
  head(wc, CF_COLS, { '銘柄・相手先': 30, 'ノードID（現在価値）': 40 })
  calc.records.cf.forEach((r, n) => {
    const i = n + 2
    const vals = [r.year, r.co, r.item, r.name, r.k, dt(r.date), dt(r.fy_end), T[r.p].value, T[r.i].value,
      `=${CC['元本']}${i}+${CC['利息']}${i}`, `=${CC['支払日']}${i}-${CC['期末日']}${i}`, `=${CC['日数']}${i}/${r.basis}`,
      T[r.dr].value, `=1/(1+${CC['割引率']}${i})^${CC['年数']}${i}`, `=${CC['元利金']}${i}*${CC['割引係数']}${i}`,
      `=${CC['元利金']}${i}-${CC['現在価値']}${i}`, r.currency, r.pv]
    vals.forEach((v, j0) => {
      const j = j0 + 1
      const c = wc.cell(i, j, v)
      if (j === 4) c.text = true   // 利用者が入力した文字（excel_export.py の _txt）
      if (j === 6 || j === 7) c.numFmt = 'yyyy/mm/dd'
      else if ([8, 9, 10, 15, 16].includes(j)) c.numFmt = '#,##0.00'
      else if (j === 13) c.numFmt = '0.000%'
      else if (j === 12 || j === 14) c.numFmt = '0.000000'
    })
  })

  // ---- 明細 ---------------------------------------------------------------------
  const wi = wb.createSheet('明細', 0)
  head(wi, ITEM_COLS, { '銘柄・相手先': 30, '科目': 22, 'ノードID': 36, '時価の算定方法': 18 })
  calc.records.items.forEach((r, n) => {
    const i = n + 2
    const fx = `${IC['期末レート']}${i}`
    const meth = r.method
    let fv
    if (r.fv_fc === null || r.fv_fc === undefined) fv = null
    else if (T[r.fv_fc].formula === '{0}' && same(T[r.fv_fc].refs, [r.book_fc])) fv = `=${IC['計上額（現地通貨）']}${i}`   // 時価＝計上額
    else if (meth === 'dcf') {
      fv = `=SUMIFS(割引計算!$${CC['現在価値']}:$${CC['現在価値']},割引計算!$A:$A,${IC['年度コード']}${i},割引計算!$B:$B,${IC['会社']}${i},割引計算!$C:$C,${IC['明細ID']}${i})`
      if (r.acc_fc) fv += `${r.acc_prepaid ? '+' : '-'}${IC['経過利息（現地通貨・時価から控除）']}${i}`   // 経過利息は差し引く。利息の前払いなら前払（前受）利息を足す
    } else fv = T[r.fv_fc].value
    const vals = {
      '年度コード': r.year, '年度': YL[r.year], '会社': r.co, '明細ID': r.item, '科目キー': r.acct, '行キー': r.rowkey,
      '科目': ACC[r.acct].label, '銘柄・相手先': r.name, '区分': r.measure, '時価の算定方法': FV_METHODS[meth] ?? '',
      'レベル': r.level || null, '種類': r.sectype || null, '取得原価との比較': r.afs_side || null, 'グループ内': r.ic,
      '通貨': r.currency, '期末レート': r.fx ? T[r.fx].value : 1,
      '計上額（現地通貨）': T[r.book_fc].value, '時価（現地通貨）': fv,
      '取得原価（現地通貨）': r.cost_fc ? T[r.cost_fc].value : null,
      '計上額（円）': `=${IC['計上額（現地通貨）']}${i}*${fx}`,
      '時価（円）': fv !== null ? `=${IC['時価（現地通貨）']}${i}*${fx}` : null,
      '取得原価（円）': r.cost_fc ? `=${IC['取得原価（現地通貨）']}${i}*${fx}` : null,
      '時価（負債の表示額・円）': r.fv_abs ? `=-${IC['時価（円）']}${i}` : null,
      'ノードID': r.book,
      '経過利息（現地通貨・時価から控除）': r.acc_fc ? T[r.acc_fc].value : null,
    }
    ITEM_COLS.forEach((k, j0) => {
      const c = wi.cell(i, j0 + 1, vals[k])
      if (k === '銘柄・相手先') c.text = true
      if (k.endsWith('（円）') || k.endsWith('・円）') || k.endsWith('（現地通貨）')) c.numFmt = '#,##0.00'
      else if (k === '期末レート') c.numFmt = '#,##0.0000'
    })
  })
  wi.filter = `A1:${L1(ITEM_COLS.length)}${Math.max(2, calc.records.items.length + 1)}`

  // ---- 予定額 -------------------------------------------------------------------
  const wk = wb.createSheet('予定額', 1)
  head(wk, BK_COLS, { '銘柄・相手先': 30, 'ノードID': 36 })
  calc.records.buckets.forEach((r, n) => {
    const i = n + 2
    const vals = [r.year, r.co, r.item, r.name, r.acct, r.rowkey, r.bucket, r.ic, r.currency,
      r.fx ? T[r.fx].value : 1, T[r.amt_fc].value, `=${BC['元本（現地通貨）']}${i}*${BC['期末レート']}${i}`, r.amt]
    vals.forEach((v, j0) => { const c = wk.cell(i, j0 + 1, v); if (j0 === 3) c.text = true; if (j0 === 10 || j0 === 11) c.numFmt = '#,##0.00' })
  })

  // ---- 注記の表 -------------------------------------------------------------------
  const rounding = (expr) => (rnd === 'round' ? `ROUND(ROUND(${expr},6)/${unit},0)` : `TRUNC(ROUND(${expr},6)/${unit})`)
  const sumifs = (spec, y) => {
    let sh, cols, critMap, fcol
    if (spec.src === 'item') { sh = '明細'; cols = IC; critMap = ITEM_CRIT; fcol = IC[ITEM_FIELD[spec.field]] } else { sh = '予定額'; cols = BC; critMap = BK_CRIT; fcol = BC['元本（円）'] }
    const parts = [`${sh}!$${fcol}:$${fcol}`, `${sh}!$${cols['年度コード']}:$${cols['年度コード']}`, `"${y}"`]
    for (const [k, v] of Object.entries(spec.crit)) {
      const col = cols[critMap[k]]
      parts.push(`${sh}!$${col}:$${col}`, typeof v === 'number' ? String(v) : `"${v}"`)
    }
    return 'SUMIFS(' + parts.join(',') + ')'
  }
  const ul = unit === 1_000_000 ? '百万円' : '千円'
  calc.notes.cur.tables.forEach((tab, n0) => {
    const n = n0 + 1
    const ws = wb.createSheet(`注記${n}`)
    ws.at('A1', `${n}. ${tab.title}`).font = { b: true, sz: 12, color: '14254A' }
    ws.at('A2', `（単位：${ul}・${rnd === 'round' ? '四捨五入' : '切捨て'}）　各セルは「明細」「予定額」シートへの SUMIFS と端数処理の数式です`)
    ws.setWidth('A', 44)
    let row = 4
    for (const y of ['prior', 'cur']) {
      const t = calc.notes[y].tables.find((x) => x.key === tab.key)
      const ph = ws.cell(row, 1, (g.period_names || {})[y] || YL[y])
      ph.font = B; ph.text = true
      row += 1
      ws.cell(row, 1, '区分').fill = HEAD
      t.cols.forEach(([, lab], j0) => {
        const c = ws.cell(row, j0 + 2, lab)
        c.fill = HEAD; c.font = B; c.align = { wrap: true, horizontal: 'center' }
        ws.setWidth(L1(j0 + 2), 18)
      })
      ws.cell(row, t.cols.length + 2, 'アプリの表示額との照合').fill = HEAD
      row += 1
      const pos = {}
      const colpos = Object.fromEntries(t.cols.map(([ck], j0) => [ck, L1(j0 + 2)]))
      for (const r of t.rows) {
        ws.cell(row, 1, '　'.repeat(r.indent) + r.label)
        pos[r.key] = row
        const checks = []
        for (const [ck, cell] of Object.entries(r.cells)) {
          const ex = cell.excel
          let f
          if ('src' in ex) f = '=' + rounding(sumifs(ex, y))
          else if ('hsum' in ex) f = '=' + ex.hsum.map((k) => `${colpos[k]}${row}`).join('+')
          else if ('diff' in ex) { const [a, b] = ex.diff; f = `=${colpos[a]}${row}-${colpos[b]}${row}` } else {
            const refs = ex.vsum.filter((k) => k in pos).map((k) => `${colpos[ck]}${pos[k]}`)
            f = '=' + (refs.length ? refs.join('+') : '0')
          }
          const c = ws.cell(row, t.cols.findIndex((x) => x[0] === ck) + 2, f)
          c.numFmt = '#,##0;"△"#,##0'
          checks.push(`${colpos[ck]}${row}=${cell.shown}`)
          if (r.type === 'sum') { c.fill = TOT; c.font = { b: true } }
        }
        if (r.type === 'sum') ws.cell(row, 1).font = { b: true }
        if (checks.length) ws.cell(row, t.cols.length + 2, `=IF(AND(${checks.join(',')}),"一致","不一致")`)
        row += 1
      }
      for (const note of t.notes) { ws.cell(row, 1, note).font = { sz: 9, color: '595959' }; row += 1 }
      row += 1
    }
  })

  // ---- 文章（状況・評価技法・レベル3） ------------------------------------------------
  const wt = wb.createSheet('注記_文章')
  wt.allText = true   // 数式を置かないシート：すべて文字として書く（excel_export.py の _all_txt）
  wt.setWidth('A', 30)
  wt.setWidth('B', 120)
  let r = 1
  const st = g.status_text || {}
  for (const [k, lab] of [['policy', '金融商品に対する取組方針'], ['risk', '金融商品の内容及びそのリスク'], ['management', '金融商品に係るリスク管理体制'], ['supplement', '時価等に関する事項についての補足説明']]) {
    wt.cell(r, 1, lab).font = B
    wt.cell(r, 2, k in st ? st[k] : '').align = { wrap: true }   // Python の st.get(k, "")
    r += 1
  }
  for (const y of ['prior', 'cur']) {
    const nt = calc.notes[y]
    r += 1
    wt.cell(r, 1, (g.period_names || {})[y] || YL[y]).font = B
    r += 1
    if (nt.omitted.length) {
      wt.cell(r, 1, '注記を省略した科目')
      wt.cell(r, 2, '「' + nt.omitted.join('」「') + '」は、短期間で決済されるため時価が帳簿価額に近似することから、注記を省略しております。')
      r += 1
    }
    for (const t of nt.techniques) { wt.cell(r, 1, t.label); wt.cell(r, 2, t.text).align = { wrap: true }; r += 1 }
    for (const x of nt.level3) { wt.cell(r, 1, `レベル3：${x.company}`); wt.cell(r, 2, `${x.label}／${x.name}：${x.reason}`); r += 1 }
  }

  writeLoanSheets(wb, state, calc, unit, rnd)

  // ---- 確認事項 -----------------------------------------------------------------
  const ww = wb.createSheet('確認事項')
  ww.allText = true
  head(ww, ['年度', '会社', '内容'], { '内容': 110 })
  let i = 2
  for (const y of ['prior', 'cur']) {
    for (const w of calc.notes[y].warnings) {
      [YL[y], w.company === '連結' ? w.company : `${w.company} ${cos[w.company] ?? ''}`, w.text].forEach((v, j0) => ww.cell(i, j0 + 1, v))
      i += 1
    }
  }
  return wb.save()
}

// ===== 借入金・貸付金（excel_loans.py） =============================================================
const METHOD = { equal: '元金均等', bullet: '満期一括', annuity: '元利均等' }
function head2(ws, cols, row = 1, widths = {}) {   // excel_loans.py の _head（折り返しなし）
  cols.forEach((t, j0) => {
    const c = ws.cell(row, j0 + 1, t)
    c.font = B; c.fill = HEAD
    ws.setWidth(L1(j0 + 1), widths[t] ?? 14)
  })
  ws.freeze = `A${row + 1}`
}
function fyLabel(dt_, fyEnd) {
  let k = 0
  while (addMonths(fyEnd, 12 * k) < dt_) k += 1
  return addMonths(fyEnd, 12 * k).slice(0, 7)
}

// 返済予定の1回分（明細の通貨と円）。画面の itemFlows・entries と同じ規則
export function loanRows(calc) {
  const T = calc.trace
  const out = []
  for (const r of calc.records.items) {
    if (!LOAN_ACCTS.includes(r.acct)) continue
    const res = calc.results[r.co][r.year]
    const it = res.items[r.item]
    const fy = d(res.fy_end)
    if (!fy) continue
    const I = `${res.P}:it:${r.item}`
    const fx = it.fx ? T[it.fx].value : 1
    const kind = ACC[r.acct].bucket
    let rows = (it.sched || []).map((s) => ({ k: s.k, date: s.date, p: `${I}:cf:${s.k}:p`, i: `${I}:cf:${s.k}:i`, single: false }))
    if (!rows.length && it.maturity) rows = [{ k: 0, date: it.maturity, p: it.base, i: null, single: true }]
    else if (!rows.length && ACC[r.acct].short) rows = [{ k: 0, date: null, p: it.base, i: null, single: true }]
    for (const x of rows) {
      const dd = x.date ? d(x.date) : null
      out.push({ ...x, rec: r, it, I, C: `${I}:cf:${x.k}`, fx, kind, side: r.side === 'liability' ? 'debt' : 'loan',
        bucket: dd ? bucketOf(dd, fy, kind) : 'y1', fyl: dd ? fyLabel(dd, fy) : '期日なし', month: x.date ? x.date.slice(0, 7) : '期日なし' })
    }
  }
  return out
}

function writeLoanSheets(wb, state, calc, unit, rnd) {
  const T = calc.trace
  const val = (nid) => (nid && nid in T ? T[nid].value : null)
  const cos = Object.fromEntries(state.companies.map((c) => [c.code, c.name]))
  const coOrder = state.companies.map((c) => c.code)
  const rcpt = (expr) => (rnd === 'round' ? `ROUND(ROUND(${expr},6)/${unit},0)` : `TRUNC(ROUND(${expr},6)/${unit})`)

  // ---- 借入金・貸付金の明細 --------------------------------------------------------------
  const ws = wb.createSheet('借入金・貸付金の明細')
  const cols = ['年度コード', '会社', '明細ID', '科目', '明細', '借入先・貸付先', '支店', 'グループ内', '通貨', '利率', '返済方法', '利息の前払い', '実行日', '利払・返済の基準日',
    '最終期日', '期末レート', '計上額（明細の通貨）', '計上額（円）', '当期の利息（自動計算・帳簿の通貨）', '当期の利息（実際）', '当期の利息の差（実際−自動）', '当期の利息（採用）',
    '当期の利息（円）', '未収・未払（前受・前払）利息（自動）', '未収・未払利息（実際）', '未収・未払利息の差', '未収・未払利息（採用）', '未収・未払利息（円）', '時価（円）', 'ノードID（計上額）']
  head2(ws, cols, 1, { '明細': 30, '借入先・貸付先': 22, 'ノードID（計上額）': 34 })
  const L = letters(cols)
  let i = 2
  for (const r of calc.records.items) {
    if (!LOAN_ACCTS.includes(r.acct)) continue
    const it = calc.results[r.co][r.year].items[r.item]
    const ins = it.interest || {}
    const y_ = ins.yint || {}, a_ = ins.acc || {}
    const t = it.terms || {}
    const hasT = Object.keys(t).length > 0, hasY = Object.keys(y_).length > 0, hasA = Object.keys(a_).length > 0
    const row = { '年度コード': r.year, '会社': r.co, '明細ID': r.item, '科目': ACC[r.acct].label, '明細': it.name, '借入先・貸付先': it.lender_label ?? null,
      '支店': it.branch || null, 'グループ内': r.ic, '通貨': r.currency, '利率': it.rate ?? null, '返済方法': hasT ? (METHOD[t.method] ?? null) : null,
      '利息の前払い': t.prepay ? '○' : null, '実行日': it.start ?? null, '利払・返済の基準日': it.anchor ?? null, '最終期日': it.maturity ?? null,
      '期末レート': it.fx ? val(it.fx) : 1, '計上額（明細の通貨）': val(r.book_fc), '計上額（円）': `=${L['計上額（明細の通貨）']}${i}*${L['期末レート']}${i}`,
      '当期の利息（自動計算・帳簿の通貨）': val(y_.calc), '当期の利息（実際）': val(y_.act),
      '当期の利息の差（実際−自動）': `=IF(OR(${L['当期の利息（実際）']}${i}="",${L['当期の利息（自動計算・帳簿の通貨）']}${i}=""),"",${L['当期の利息（実際）']}${i}-${L['当期の利息（自動計算・帳簿の通貨）']}${i})`,
      '当期の利息（採用）': hasY ? (y_.use_act ? '実際 ' : '自動 ') + f2(val(y_.final)) : null,
      '当期の利息（円）': val(r.yint), '未収・未払（前受・前払）利息（自動）': val(a_.calc), '未収・未払利息（実際）': val(a_.act),
      '未収・未払利息の差': `=IF(OR(${L['未収・未払利息（実際）']}${i}="",${L['未収・未払（前受・前払）利息（自動）']}${i}=""),"",${L['未収・未払利息（実際）']}${i}-${L['未収・未払（前受・前払）利息（自動）']}${i})`,
      '未収・未払利息（採用）': hasA ? (a_.use_act ? '実際 ' : '自動 ') + f2(val(a_.final)) : null,
      '未収・未払利息（円）': val(r.acc), '時価（円）': val(r.fv), 'ノードID（計上額）': r.book }
    cols.forEach((k, j0) => {
      const c = ws.cell(i, j0 + 1, row[k])
      if (['明細', '借入先・貸付先', '支店'].includes(k)) c.text = true
      if (k === '利率' && row[k] !== null) c.numFmt = '0.000%'
      else if (k.includes('利息') || k.includes('計上額') || k.includes('時価')) c.numFmt = NUM
    })
    i += 1
  }

  // ---- 返済予定（明細別）：返済予定と割引計算を1つの表に --------------------------------------
  const wr = wb.createSheet('返済予定（明細別）')
  const rc = ['年度コード', '側', '会社', '明細ID', '明細', '借入先・貸付先', 'グループ内', '通貨', '回', '支払日', '期首残高', '元本', '利息', '元利金', '期末残高',
    '期末日からの日数', '割引係数', '現在価値', '割引額', '期末レート', '元本（円）', '期日区分', '事業年度末（年-月）', '年月', 'ノードID（元本）']
  head2(wr, rc, 1, { '明細': 28, '借入先・貸付先': 20, 'ノードID（元本）': 34 })
  const R = letters(rc)
  const rows = loanRows(calc)
  i = 2
  let prev = null
  for (const x of rows) {
    const r = x.rec, it = x.it
    const key = JSON.stringify([r.year, r.co, r.item])
    const first = key !== prev
    prev = key
    const C = x.C
    const dcf = `${C}:pv` in T
    const v = { '年度コード': r.year, '側': x.side === 'debt' ? '借入金等' : '貸付金等', '会社': r.co, '明細ID': r.item, '明細': it.name,
      '借入先・貸付先': r.lender_label, 'グループ内': r.ic, '通貨': r.currency, '回': x.k + 1, '支払日': x.date ? dt(d(x.date)) : null,
      '期首残高': first ? val(it.base) : `=${R['期末残高']}${i - 1}`, '元本': val(x.p), '利息': x.i ? val(x.i) : 0,
      '元利金': `=${R['元本']}${i}+${R['利息']}${i}`, '期末残高': `=${R['期首残高']}${i}-${R['元本']}${i}`,
      '期末日からの日数': dcf ? val(`${C}:days`) : null, '割引係数': dcf ? val(`${C}:df`) : null,
      '現在価値': dcf ? `=${R['元利金']}${i}*${R['割引係数']}${i}` : null, '割引額': dcf ? `=${R['元利金']}${i}-${R['現在価値']}${i}` : null,
      '期末レート': x.fx, '元本（円）': `=${R['元本']}${i}*${R['期末レート']}${i}`, '期日区分': x.bucket, '事業年度末（年-月）': x.fyl, '年月': x.month,
      'ノードID（元本）': x.p }
    rc.forEach((k, j0) => {
      const c = wr.cell(i, j0 + 1, v[k])
      if (k === '明細' || k === '借入先・貸付先') c.text = true
      if (k === '支払日') c.numFmt = 'yyyy/mm/dd'
      else if (['期首残高', '元本', '利息', '元利金', '期末残高', '現在価値', '割引額', '元本（円）'].includes(k)) c.numFmt = NUM
      else if (k === '割引係数') c.numFmt = '0.00000000'
    })
    i += 1
  }
  const last = Math.max(i - 1, 2)

  // ---- 返済・回収予定の集計（SUMIFS） ---------------------------------------------------------
  const wa = wb.createSheet('返済・回収予定の集計')
  wa.at('A1', '返済・回収予定の集計（円）。各セルは「返済予定（明細別）」の元本（円）への SUMIFS。注記の区分では、注記の金額（アプリの値）との照合を付けています').font = B
  wa.setWidth('A', 40)
  const rng = (col) => `'返済予定（明細別）'!$${R[col]}$2:$${R[col]}$${last}`
  let row = 3
  for (const y of ['prior', 'cur']) {
    for (const [side, sideLabel, noteKey] of [['debt', '借入金等', 'repay'], ['loan', '貸付金等', 'redeem']]) {
      const sub = rows.filter((x) => x.rec.year === y && x.side === side)
      if (!sub.length) continue
      const kind = sub[0].kind
      for (const [gran, glabel, gcol] of [['bucket', '注記の区分', '期日区分'], ['year', '事業年度別', '事業年度末（年-月）']]) {
        const periods = gran === 'bucket' ? BUCKETS[kind].map(([b]) => b) : [...new Set(sub.map((x) => x.fyl))].sort()
        const plabel = gran === 'bucket' ? Object.fromEntries(BUCKETS[kind].map(([b, lab]) => [b, lab]))
          : Object.fromEntries(periods.map((p) => [p, p !== '期日なし' ? `${p.slice(0, 4)}年${Number(p.slice(5, 7))}月期` : p]))
        wa.cell(row, 1, `${YL[y]}　${sideLabel}（${side === 'debt' ? '返済' : '回収'}予定）　${glabel}`).font = B
        row += 1
        wa.cell(row, 1, '会社').fill = HEAD
        periods.forEach((p, j0) => { wa.cell(row, j0 + 2, plabel[p]).fill = HEAD; wa.setWidth(L1(j0 + 2), 18) })
        wa.cell(row, periods.length + 2, '合計').fill = HEAD
        row += 1
        const top = row
        const baseCrit = `${rng('年度コード')},"${y}",${rng('側')},"${side === 'debt' ? '借入金等' : '貸付金等'}"`
        const lastCol = L1(periods.length + 1)
        for (const co of coOrder.filter((c) => sub.some((x) => x.rec.co === c))) {
          wa.cell(row, 1, `${co} ${cos[co]}（消去前）`)
          periods.forEach((p, j0) => { wa.cell(row, j0 + 2, `=SUMIFS(${rng('元本（円）')},${baseCrit},${rng('会社')},"${co}",${rng(gcol)},"${p}")`).numFmt = NUM })
          wa.cell(row, periods.length + 2, `=SUM(B${row}:${lastCol}${row})`).numFmt = NUM
          row += 1
        }
        const specs = [['消去前の合計', (j) => `=SUM(${L1(j)}${top}:${L1(j)}${row - 1})`],
          ['内部取引の消去（△）', (j, p) => `=-SUMIFS(${rng('元本（円）')},${baseCrit},${rng('グループ内')},"グループ内",${rng(gcol)},"${p}")`],
          ['消去後の合計（連結）', (j) => `=${L1(j)}${row - 2}+${L1(j)}${row - 1}`]]
        for (const [lab, fn] of specs) {
          wa.cell(row, 1, lab).font = { b: true }
          periods.forEach((p, j0) => { const c = wa.cell(row, j0 + 2, fn(j0 + 2, p)); c.numFmt = NUM; c.fill = TOT })
          wa.cell(row, periods.length + 2, `=SUM(B${row}:${lastCol}${row})`).numFmt = NUM
          row += 1
        }
        if (gran === 'bucket') {
          const tab = calc.notes[y].tables.find((t) => t.key === noteKey)
          const rks = Object.values(ACC).filter((a) => LOAN_ACCTS.includes(a.key) && a.side === (side === 'debt' ? 'liability' : 'asset')).map((a) => a.key)
          wa.cell(row, 1, '注記の金額（アプリの値・円）')
          periods.forEach((p, j0) => {
            const v = pySum(tab.rows.filter((rr) => rr.type === 'data' && rks.includes(rr.key) && p in rr.cells).map((rr) => T[rr.cells[p].id].value))
            wa.cell(row, j0 + 2, v).numFmt = NUM
          })
          row += 1
          wa.cell(row, 1, '照合')
          periods.forEach((p, j0) => { const cl = L1(j0 + 2); wa.cell(row, j0 + 2, `=IF(ABS(${cl}${row - 2}-${cl}${row - 1})<0.5,"一致","不一致")`) })
          row += 1
        }
        row += 1
      }
    }
  }

  // ---- 内部取引の消去額 ---------------------------------------------------------------------
  const we = wb.createSheet('内部取引の消去額')
  head2(we, ['年度', '貸し手', '借り手', '項目', '貸し手の額（円）', '借り手の額（円）', '差', '消去の仕訳（例）'], 1, { '消去の仕訳（例）': 34 })
  const jn = { book: '（借）借入金／（貸）貸付金', yint: '（借）受取利息／（貸）支払利息', acc: '（借）未払費用／（貸）未収収益（前払いは前受収益／前払費用）' }
  i = 2
  for (const y of ['prior', 'cur']) {
    for (const pr of calc.notes[y].ic_pairs || []) {
      for (const [f, rr] of Object.entries(pr.rows)) {
        [YL[y], `${pr.creditor} ${cos[pr.creditor] ?? ''}`, `${pr.debtor} ${cos[pr.debtor] ?? ''}`, rr.label, val(rr.a), val(rr.l), `=E${i}-F${i}`, jn[f]].forEach((v, j0) => {
          const c = we.cell(i, j0 + 1, v)
          if (j0 >= 4 && j0 <= 6) c.numFmt = NUM
        })
        i += 1
      }
    }
  }

  // ---- 付属明細表（社債明細表・借入金等明細表） ---------------------------------------------------
  const ws2 = wb.createSheet('付属明細表')
  const ul = unit === 1_000_000 ? '百万円' : '千円'
  ws2.at('A1', `付属明細表（連結・グループ内取引の消去後）　表示額は（円の額 ÷ ${unit.toLocaleString('en-US')}）を${rnd === 'round' ? '四捨五入' : '切捨て'}した数式（単位：${ul}）`).font = B
  ws2.setWidth('A', 44)
  const recs = (y) => calc.records.items.filter((r) => r.year === y && r.ic === '外部')
  const bk = (y) => calc.records.buckets.filter((b) => b.year === y && b.ic === '外部')
  const res = (r) => calc.results[r.co][r.year].items[r.item]
  row = 3
  ws2.cell(row, 1, '社債明細表').font = B
  row += 1
  let hc = ['会社名', '銘柄', '発行年月日', '当期首残高（円）', '当期末残高（円）', 'うち1年以内（円）', '利率', '担保', '償還期限', `当期首残高（${ul}）`, `当期末残高（${ul}）`]
  hc.forEach((t, j0) => { ws2.cell(row, j0 + 1, t).fill = HEAD; const l = L1(j0 + 1); ws2.setWidth(l, Math.max(ws2.width(l) || 0, 16)) })
  row += 1
  const curB = recs('cur').filter((r) => r.acct === 'bonds')
  const bonds = [...curB, ...recs('prior').filter((p) => p.acct === 'bonds' && !curB.some((r) => r.co === p.co && r.item === p.item)).map((p) => ({ ...p, redeemed: true }))]
  let top = row
  for (const r of bonds) {
    const it = res(r)
    const p = recs('prior').find((x) => x.co === r.co && x.item === r.item) ?? null
    const one = !r.redeemed ? (bk('cur').find((b) => b.co === r.co && b.item === r.item && b.bucket === 'y1') ?? null) : null
    const vals = [cos[r.co] ?? null, it.name + (r.redeemed ? '（当期中に償還）' : ''), it.start ?? null, p ? val(p.book) : 0,
      r.redeemed ? 0 : val(r.book), one ? val(one.amt) : 0, it.rate ?? null, it.collateral || null, it.maturity ?? null,
      `=${rcpt(`D${row}`)}`, `=${rcpt(`E${row}`)}`]
    vals.forEach((v, j0) => {
      const j = j0 + 1
      const c = ws2.cell(row, j, v)
      if (j === 1 || j === 2 || j === 8) c.text = true   // 会社名・銘柄・担保
      if (j >= 4 && j <= 6) c.numFmt = NUM
      else if (j === 7 && v !== null) c.numFmt = '0.000%'
    })
    row += 1
  }
  ws2.cell(row, 1, '合計').font = { b: true }
  for (const col of ['D', 'E', 'F', 'J', 'K']) ws2.at(`${col}${row}`, row > top ? `=SUM(${col}${top}:${col}${row - 1})` : 0)
  row += 2

  ws2.cell(row, 1, '借入金等明細表').font = B
  row += 1
  hc = ['区分', '当期首残高（円）', '当期末残高（円）', '平均利率（加重平均）', '返済期限', `当期首残高（${ul}）`, `当期末残高（${ul}）`]
  hc.forEach((t, j0) => { ws2.cell(row, j0 + 1, t).fill = HEAD })
  row += 1
  const parts = (y, acct, which) => {
    const out = []
    for (const r of recs(y)) {
      if (r.acct !== acct) continue
      const it = res(r)
      const book = val(r.book)
      const b1 = bk(y).find((b) => b.co === r.co && b.item === r.item && b.bucket === 'y1') ?? null
      const baseFc = val(it.base) || 0, bookFc = val(r.book_fc) || 0
      const ratio = baseFc ? bookFc / baseFc : 1
      const one = b1 ? val(b1.amt) * ratio : 0
      const v = which === 'all' ? book : which === 'y1' ? one : book - one
      if (which === 'y1' && Math.abs(v) < 0.005) continue
      out.push({ v, rate: it.rate ?? null, mat: it.maturity ?? null })
    }
    return out
  }
  const cats = [['短期借入金', 'st_loans', 'all'], ['1年以内に返済予定の長期借入金', 'lt_debt', 'y1'], ['1年以内に返済予定のリース債務', 'lease', 'y1'],
    ['長期借入金（1年以内に返済予定のものを除く。）', 'lt_debt', 'rest'], ['リース債務（1年以内に返済予定のものを除く。）', 'lease', 'rest']]
  top = row
  for (const [label, acct, which] of cats) {
    const pc = parts('prior', acct, which), cc = parts('cur', acct, which)
    const w = cc.filter((p) => p.rate !== null)
    const s = pySum(w.map((p) => p.v))
    const avg = s ? pySum(w.map((p) => p.v * p.rate)) / s : null
    const ys = cc.filter((p) => p.mat).map((p) => p.mat.slice(0, 4)).sort()
    const due = which !== 'rest' || !ys.length ? '—' : (ys[0] === ys[ys.length - 1] ? `${ys[0]}年` : `${ys[0]}年〜${ys[ys.length - 1]}年`)
    ;[label, pySum(pc.map((p) => p.v)), pySum(cc.map((p) => p.v)), avg, due, `=${rcpt(`B${row}`)}`, `=${rcpt(`C${row}`)}`].forEach((v, j0) => {
      const j = j0 + 1
      const c = ws2.cell(row, j, v)
      if (j === 2 || j === 3) c.numFmt = NUM
      else if (j === 4 && v !== null) c.numFmt = '0.000%'
    })
    row += 1
  }
  ws2.cell(row, 1, '合計').font = { b: true }
  for (const col of ['B', 'C', 'F', 'G']) ws2.at(`${col}${row}`, `=SUM(${col}${top}:${col}${row - 1})`)
  const totRow = row
  row += 2
  ws2.cell(row, 1, '貸借対照表との照合（円）').font = B
  row += 1
  ;['', '借入金等明細表の合計', '試算表（各社・円換算）− グループ内取引', '照合'].forEach((t, j0) => { ws2.cell(row, j0 + 1, t).fill = HEAD })
  row += 1
  for (const [y, lab, col] of [['prior', '当期首（前期末）', 'B'], ['cur', '当期末', 'C']]) {
    const bs = tbExternal(state, calc, y)
    ;[lab, `=${col}${totRow}`, bs, `=IF(ABS(B${row}-C${row})<0.5,"一致","不一致")`].forEach((v, j0) => {
      const c = ws2.cell(row, j0 + 1, v)
      if (j0 === 1 || j0 === 2) c.numFmt = NUM
    })
    row += 1
  }
}

// 借入金等明細表と照合する貸借対照表の額 ＝ 各社の試算表（短期借入金・長期借入金・リース債務、円換算）− グループ内取引の計上額
export function tbExternal(state, calc, y) {
  const T = calc.trace
  let tot = 0.0
  for (const code of state.companies.map((c) => c.code).filter((c) => c in calc.results)) {   // calc.py の results と同じ会社の順
    const res = calc.results[code][y]
    if (!res) continue
    const fx = res.foreign ? T[`${res.P}:fx`].value : 1
    for (const a of ['st_loans', 'lt_debt', 'lease']) {
      const nid = `${res.P}:tb:${a}`
      if (nid in T) tot += T[nid].value * fx
    }
  }
  tot -= pySum(calc.records.items.filter((r) => r.year === y && r.ic === 'グループ内' && ['st_loans', 'lt_debt', 'lease'].includes(r.acct)).map((r) => T[r.book].value))
  return tot
}

