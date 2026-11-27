// 借入金・貸付金の明細：返済予定・割引計算表（1つの表）、返済・回収予定の集計（会社別 → 借入先・貸付先別 → 返済予定表）、付属明細表
// 金額はすべて計算ノード（S.calc.trace）から読む。注記の区分への振り分けは計算エンジンと同じ関数（engine/calc.js の bucketOf）を使う
import { S, h, node, yen, num2, pct, VC, V, modal, go, curPath, unitVal, unitLabel, companyName, periodName, seg } from './util.js'
import { bucketOf, addMonths, LOAN_ACCTS } from './engine/calc.js'

const ACC = () => Object.fromEntries(S.meta.accounts.map((a) => [a.key, a]))
const SIDES = { debt: { label: '借入金・社債・リース債務', side: 'liability', kind: 'debt', note: 'repay', verb: '返済' },
  loan: { label: '貸付金・差入保証金', side: 'asset', kind: 'asset', note: 'redeem', verb: '回収' } }
const GRANS = [['bucket', '注記の区分'], ['year', '年度別'], ['month', '月別']]
const VIEWS = [['before', '消去前'], ['elim', '内部取引の消去'], ['after', '消去後（連結）']]
const yenR = (v) => yen(Math.round(v))

// ---- 明細1件の返済予定（各回の元本・利息のノード） ----------------------------------------------
export function itemFlows(co, y, id) {
  const r = S.calc?.results?.[co]?.[y]
  const it = r?.items?.[id]
  if (!it) return null
  const I = `${r.P}:it:${id}`
  const fx = it.fx ? (node(it.fx)?.value || 0) : 1   // 明細の通貨の期末レート（在外子会社・国内会社の外貨建て）
  const acc = ACC()[it.account]
  let rows = (it.sched || []).map((s) => ({ k: s.k, date: s.date, p: `${I}:cf:${s.k}:p`, i: `${I}:cf:${s.k}:i`, gen: s.gen }))
  let noDate = false
  if (!rows.length && it.maturity && r.fy_end) rows = [{ k: 0, date: it.maturity, p: it.base, i: null, single: true }]
  else if (!rows.length && acc?.short && r.fy_end) { rows = [{ k: 0, date: null, p: it.base, i: null, single: true }]; noDate = true }
  return { r, it, I, fx, acc, rows, noDate, cur: it.currency || r.currency, fyEnd: r.fy_end }
}

// 明細を集計の対象（借入金・貸付金の科目）に絞った記録
function loanRecs(y, sideKey, acct) {
  const side = SIDES[sideKey].side
  return (S.calc?.records?.items || []).filter((x) => x.year === y && LOAN_ACCTS.includes(x.acct) && x.side === side && (!acct || acct === 'all' || x.acct === acct))
}

// 期間の区分（注記の区分・年度・月）
function periodOf(date, fyEnd, gran, kind) {
  if (!date) return gran === 'bucket' ? 'y1' : 'none'
  if (gran === 'bucket') return bucketOf(date, fyEnd, kind)
  if (gran === 'month') return date.slice(0, 7)
  let k = 0
  while (addMonths(fyEnd, 12 * k) < date) k++
  return addMonths(fyEnd, 12 * k).slice(0, 7)   // その日を含む事業年度の期末（年-月）
}
function periodLabel(key, gran, kind) {
  if (key === 'none') return '期日の記載なし'
  if (gran === 'bucket') return (S.meta.buckets[kind].find((b) => b[0] === key) || [key, key])[1]
  const [yy, mm] = key.split('-')
  return gran === 'month' ? `${yy}年${Number(mm)}月` : `${yy}年${Number(mm)}月期`
}

// 集計の元になる「1回分の元本」の一覧（円換算）
function entries(y, sideKey, gran, acct) {
  const kind = SIDES[sideKey].kind
  const out = []
  for (const rec of loanRecs(y, sideKey, acct)) {
    const f = itemFlows(rec.co, y, rec.item)
    if (!f) continue
    for (const row of f.rows) {
      const v = (node(row.p)?.value || 0) * f.fx
      out.push({ co: rec.co, item: rec.item, name: f.it.name, acct: rec.acct, lender: rec.lender_key, lenderLabel: rec.lender_label, ic: rec.ic === 'グループ内',
        date: row.date, period: periodOf(row.date, f.fyEnd, gran, kind), value: v, nodeId: row.p, fx: f.fx, cur: f.cur })
    }
  }
  return out
}
const inView = (e, view) => (view === 'before' ? true : view === 'elim' ? e.ic : !e.ic)
function periodsOf(es, gran, kind) {
  if (gran === 'bucket') return S.meta.buckets[kind].map((b) => b[0])
  return [...new Set(es.map((e) => e.period))].sort((a, b) => (a === 'none') - (b === 'none') || (a < b ? -1 : a > b ? 1 : 0))
}

// 内訳（どの明細・どの回の元本を足したか）を出す
function breakdown(title, es) {
  const tot = es.reduce((s, e) => s + e.value, 0)
  modal(title, h('div', null,
    h('div', { class: 'small sub', style: 'margin-bottom:6px' }, '金額を押すと、その回の元本の計算（返済条件・返済予定表・収集パッケージの行）まで確かめられます。外貨は「外貨 × 期末レート」で円に換算しています。'),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['会社', '借入先・貸付先', '明細', '支払日', '元本（現地通貨）', '元本（円）', ''].map((t) => h('th', null, t)))),
      h('tbody', null, es.map((e) => h('tr', null, h('td', null, e.co), h('td', null, e.lenderLabel), h('td', null, e.name, e.ic ? h('span', { class: 'badge', style: 'margin-left:4px' }, 'グループ内') : null),
        h('td', { class: 'nowrap' }, e.date || '—'), VC(e.nodeId, e.cur === 'JPY' ? yenR(e.value) : num2(node(e.nodeId)?.value) + ' ' + e.cur),
        h('td', { class: 'num' }, yenR(e.value)), h('td', null, h('button', { class: 'btn btn-sm', onclick: () => { document.querySelector('.modal-bg')?.remove(); go('#/sched?' + new URLSearchParams({ side: sideOfAcct(e.acct), y: schedState.y, co: e.co, lender: e.lender })) } }, '返済予定表')))),
        h('tr', { class: 'total' }, h('td', { colspan: 5 }, `合計（${es.length}件）`), h('td', { class: 'num' }, yenR(tot)), h('td')))))))
}
const sideOfAcct = (a) => (ACC()[a]?.side === 'asset' ? 'loan' : 'debt')

// 行 × 期間の表（行＝会社・借入先など）
function matrix(rows, periods, gran, kind, { onRow, rowHead }) {
  const cols = [...periods]
  const tbody = h('tbody')
  const sumBy = (es, p) => es.filter((e) => e.period === p)
  for (const row of rows) {
    const tot = row.es.reduce((s, e) => s + e.value, 0)
    tbody.append(h('tr', { class: row.cls || '' },
      h(row.cls === 'total' ? 'th' : 'td', { style: 'text-align:left' }, onRow && row.key ? h('a', { onclick: () => onRow(row) }, row.label) : row.label, row.sub ? h('div', { class: 'small muted' }, row.sub) : null),
      cols.map((p) => {
        const es = sumBy(row.es, p)
        const v = es.reduce((s, e) => s + e.value, 0)
        return h('td', { class: 'num' + (es.length ? ' vcell' : ''), onclick: es.length ? () => breakdown(`${row.label}／${periodLabel(p, gran, kind)}`, es) : null }, es.length ? yenR(v) : '')
      }),
      h('td', { class: 'num', style: 'font-weight:700' }, yenR(tot))))
  }
  return h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, h('th', null, rowHead), cols.map((p) => h('th', null, periodLabel(p, gran, kind))), h('th', null, '合計'))), tbody))
}

// ---- 連結：返済・回収予定（会社別 → 借入先・貸付先別 → 返済予定表） ------------------------------------
export const schedState = { side: 'debt', y: 'cur', gran: 'bucket', view: 'after', acct: 'all' }
export function schedPage(main, q) {
  for (const k of Object.keys(schedState)) if (q.get(k)) schedState[k] = q.get(k)
  const st = schedState
  const co = q.get('co'), lender = q.get('lender')
  const sd = SIDES[st.side]
  const kind = sd.kind
  const setQ = (patch) => {
    const p = new URLSearchParams({ side: st.side, y: st.y, gran: st.gran, view: st.view, acct: st.acct, ...(co ? { co } : {}), ...(lender ? { lender } : {}), ...patch })
    for (const [k, v] of [...p]) if (v === '' || v === null || v === 'null') p.delete(k)
    go('#/sched?' + p.toString())
  }
  const accts = S.meta.accounts.filter((a) => LOAN_ACCTS.includes(a.key) && a.side === sd.side)
  const all = entries(st.y, st.side, st.gran, st.acct)
  const periods = periodsOf(all, st.gran, kind)
  const crumbs = h('div', { class: 'crumb' }, h('a', { onclick: () => setQ({ co: '', lender: '' }) }, '連結'),
    co ? [' › ', h('a', { onclick: () => setQ({ lender: '' }) }, `${co} ${companyName(co)}`)] : null,
    lender ? [' › ', lender.replace(/^(ext:|group:)/, '').replace(/／$/, '')] : null)
  const controls = h('div', { class: 'stack', style: 'margin-bottom:10px' },
    h('div', { class: 'row' }, seg(Object.entries(SIDES).map(([k, v]) => [k, v.label]), st.side, (v) => setQ({ side: v, acct: 'all' })),
      seg([['prior', '前期'], ['cur', '当期']], st.y, (v) => setQ({ y: v }))),
    h('div', { class: 'row' }, h('span', { class: 'small muted' }, '期間'), seg(GRANS, st.gran, (v) => setQ({ gran: v })),
      h('span', { class: 'small muted' }, '範囲'), seg(VIEWS, st.view, (v) => setQ({ view: v })),
      h('select', { onchange: (e) => setQ({ acct: e.target.value }) }, h('option', { value: 'all' }, '科目：すべて'), accts.map((a) => h('option', { value: a.key, selected: st.acct === a.key }, a.label)))))
  let body
  if (!co) body = levelCompanies(all, periods, kind, setQ)
  else if (!lender) body = levelLenders(all.filter((e) => e.co === co), periods, kind, setQ)
  else body = levelItems(all.filter((e) => e.co === co && e.lender === lender), co)
  main.replaceChildren(crumbs,
    h('h2', { class: 'step-title' }, h('span', { class: 'nav-no' }, '4'), `${sd.verb}予定（${sd.label}）`),
    h('div', { class: 'small sub', style: 'margin-bottom:8px' }, `${periodName(st.y)}。金額は円（外貨は期末レートで換算）。`,
      '数値を押すと、どの明細のどの回の元本かの内訳が出ます。行の名前を押すと、会社 → 借入先・貸付先 → 返済予定・割引計算表とたどれます。'),
    controls, body)
}

function levelCompanies(all, periods, kind, setQ) {
  const st = schedState
  const es = all.filter((e) => inView(e, st.view))
  const cos = S.state.companies.map((c) => c.code).filter((c) => all.some((e) => e.co === c))
  const rows = cos.map((c) => ({ key: c, label: `${c} ${companyName(c)}`, es: es.filter((e) => e.co === c) })).filter((r) => st.view !== 'elim' || r.es.length)
  const sumRows = [
    { label: '消去前の合計', es: all, cls: 'total' },
    { label: '内部取引の消去（△）', es: all.filter((e) => e.ic).map((e) => ({ ...e, value: -e.value })), cls: '' },
    { label: '消去後の合計（連結）', es: all.filter((e) => !e.ic), cls: 'total' },
  ]
  const blocks = [matrix([...rows, ...sumRows], periods, st.gran, kind,
    { onRow: (r) => setQ({ co: r.key }), rowHead: `会社（${VIEWS.find((v) => v[0] === st.view)[1]}）` })]
  // 注記の金額との照合（注記の区分・消去後・その科目の行）
  if (st.gran === 'bucket') {
    const sd = SIDES[st.side]
    const rks = S.meta.accounts.filter((a) => LOAN_ACCTS.includes(a.key) && a.side === sd.side && (st.acct === 'all' || st.acct === a.key)).map((a) => a.key)
    const tab = S.calc.notes[st.y].tables.find((t) => t.key === sd.note)
    const noteRows = tab.rows.filter((r) => rks.includes(r.key) && r.type === 'data')
    const ext = all.filter((e) => !e.ic)
    const chk = periods.map((p) => {
      const mine = ext.filter((e) => e.period === p).reduce((s, e) => s + e.value, 0)
      const ids = noteRows.map((r) => r.cells[p]?.id).filter(Boolean)
      const nv = ids.reduce((s, id) => s + (node(id)?.value || 0), 0)
      return { p, mine, nv, ok: Math.abs(mine - nv) < 0.5, ids }
    })
    blocks.push(h('h3', null, '注記の金額との照合（消去後）'),
      h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, h('th', null, ''), periods.map((p) => h('th', null, periodLabel(p, st.gran, kind))))),
        h('tbody', null,
          h('tr', null, h('td', null, `注記「${tab.title.slice(0, 18)}…」の該当行（円）`), chk.map((c) => c.ids.length === 1 ? VC(c.ids[0], yenR(c.nv)) : h('td', { class: 'num' }, yenR(c.nv)))),
          h('tr', null, h('td', null, '上の表の消去後の合計（円）'), chk.map((c) => h('td', { class: 'num' }, yenR(c.mine)))),
          h('tr', null, h('td', null, '照合'), chk.map((c) => h('td', { class: 'num ' + (c.ok ? 'green' : 'red') }, c.ok ? '一致' : `差 ${yenR(c.mine - c.nv)}`)))))))
  }
  return h('div', null, blocks)
}

function levelLenders(all, periods, kind, setQ) {
  const st = schedState
  const es = all.filter((e) => inView(e, st.view))
  const keys = [...new Map(all.map((e) => [e.lender, e.lenderLabel])).entries()]
  const rows = keys.map(([k, label]) => ({ key: k, label, sub: all.find((e) => e.lender === k)?.ic ? 'グループ内取引（連結で消去）' : null, es: es.filter((e) => e.lender === k) }))
  rows.push({ label: '合計', es, cls: 'total' })
  return h('div', null, matrix(rows, periods, st.gran, kind, { onRow: (r) => setQ({ lender: r.key }), rowHead: '借入先・貸付先' }))
}

function levelItems(es, co) {
  const ids = [...new Set(es.map((e) => e.item))]
  return h('div', { class: 'stack' }, ids.map((id) => scheduleBlock(co, schedState.y, id)))
}

// ---- 返済予定・割引計算表（1つの表。月ごと） -----------------------------------------------------
const tableMode = { monthly: true }
export function scheduleBlock(co, y, id) {
  const f = itemFlows(co, y, id)
  if (!f) return h('div', { class: 'alert alert-warn' }, '明細が見つかりません')
  const { it, I, rows, cur } = f
  const fc = cur !== 'JPY'
  const amt = (v) => (v === null || v === undefined ? '' : fc ? num2(v) : (Math.abs(v - Math.round(v)) < 1e-6 ? yen(v) : num2(v)))
  const cell = (id, fmt = amt) => (id && node(id) ? VC(id, fmt(node(id).value)) : h('td', { class: 'num muted' }, '—'))
  const holder = h('div')
  const draw = () => {
    const base = node(it.base)?.value || 0
    const months = []
    if (rows.length && rows[0].date && f.fyEnd) {
      const last = rows[rows.length - 1].date
      const first = rows[0].date.slice(0, 7)
      const next = addMonths(f.fyEnd.slice(0, 7) + '-01', 1).slice(0, 7)
      let m = first < next ? first : next   // 期末日と同じ月の返済（月末決算でない会社）も出す
      while (m <= last.slice(0, 7) && months.length < 600) { months.push(m); m = addMonths(m + '-01', 1).slice(0, 7) }
    }
    let bal = base
    const trs = []
    const pay = (r) => {
      const C = `${I}:cf:${r.k}`
      const p = node(r.p)?.value || 0
      const open = bal
      bal = bal - p
      return h('tr', { 'data-row': 'cf-' + id + '-' + r.k },
        h('td', { class: 'nowrap' }, r.date ? r.date.slice(0, 7).replace('-', '年') + '月' : '—'), h('td', { class: 'nowrap' }, r.date || '期日なし'),
        h('td', { class: 'num' }, amt(open)), r.single ? h('td', { class: 'num' }, amt(p)) : cell(r.p), r.i ? cell(r.i) : h('td', { class: 'num muted' }, '—'),
        node(`${C}:amt`) ? cell(`${C}:amt`) : h('td', { class: 'num', title: '元本 ＋ 利息（割引計算をしない明細）' }, amt(p + (r.i ? node(r.i)?.value || 0 : 0))), h('td', { class: 'num' }, amt(bal)),
        cell(r.single ? null : `${C}:days`, (v) => v), cell(r.single ? null : `${C}:df`, (v) => Number(v).toFixed(6)), cell(r.single ? null : `${C}:pv`), cell(r.single ? null : `${C}:disc`))
    }
    if (tableMode.monthly && months.length) {
      for (const m of months) {
        const ps = rows.filter((r) => r.date && r.date.slice(0, 7) === m)
        if (ps.length) ps.forEach((r) => trs.push(pay(r)))
        else trs.push(h('tr', { class: 'muted' }, h('td', { class: 'nowrap' }, m.replace('-', '年') + '月'), h('td'), h('td', { class: 'num' }, amt(bal)), h('td'), h('td'), h('td'), h('td', { class: 'num' }, amt(bal)), h('td'), h('td'), h('td'), h('td')))
      }
    } else rows.forEach((r) => trs.push(pay(r)))
    const sum = (k) => rows.reduce((s, r) => s + (node(k(r))?.value || 0), 0)
    const dcf = rows.some((r) => node(`${I}:cf:${r.k}:pv`))
    const totI = sum((r) => r.i)
    const totP = rows.reduce((s, r) => s + (node(r.p)?.value || 0), 0)
    holder.replaceChildren(h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl sched-tbl' },
      h('thead', null, h('tr', null, ['年月', '支払日', '期首残高', '元本', '利息', '元利金', '期末残高', '期末日からの日数', '割引係数', '現在価値', '割引額'].map((t) => h('th', null, t)))),
      h('tbody', null, trs, h('tr', { class: 'total' }, h('td', { colspan: 3 }, '合計'), h('td', { class: 'num' }, amt(totP)), h('td', { class: 'num' }, amt(sum((r) => r.i))),
        h('td', { class: 'num' }, amt(totP + totI)), h('td'), h('td'), h('td'),
        !dcf ? h('td', { class: 'num muted' }, '—') : node(`${I}:fv`) && f.it.method === 'dcf' ? VC(`${I}:fv`, amt(node(`${I}:fv`).value)) : h('td', { class: 'num' }, amt(sum((r) => `${I}:cf:${r.k}:pv`))),
        dcf ? h('td', { class: 'num' }, amt(sum((r) => `${I}:cf:${r.k}:disc`))) : h('td', { class: 'num muted' }, '—'))))))
  }
  draw()
  const acc = it.node.acc, yint = it.node.yint
  const yi = []
  for (let q = 0; q < 40; q++) if (node(`${I}:yi:${q}:int`)) yi.push(q)
  const dr = node(`${I}:dr`) ? `${I}:dr` : node(`${f.r.P}:dr:${it.account}`) ? `${f.r.P}:dr:${it.account}` : null
  const accLabel = it.acc_kind === 'prepaid' ? (f.acc?.side === 'asset' ? '前受利息' : '前払利息') : (f.acc?.side === 'asset' ? '未収利息' : '未払利息')
  return h('div', { class: 'card', id: 'sched-' + id },
    h('div', { class: 'row' }, h('h3', { style: 'margin:0' }, `${f.acc?.label}：${it.name}`), it.ic ? h('span', { class: 'badge' }, `グループ内：${it.ic}`) : null, h('span', { class: 'spacer' }),
      h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: tableMode.monthly, onchange: (e) => { tableMode.monthly = e.target.checked; draw() } }), ' 月ごとに表示（支払のない月も）')),
    h('div', { class: 'kv small' },
      kv('借入先・貸付先', it.lender_label), kv('実行日', it.start || '—'), kv('最終期日', it.maturity || '—'), kv('利払・返済の基準日', it.anchor || '（期末日を起点）'),
      kv('返済方法', it.sched?.length && !it.sched[0].gen ? '返済予定表の入力（各回の元本・利息）' : (it.terms?.method === 'equal' ? `元金均等・${it.terms.freq || 6}か月ごと` : it.terms?.method === 'annuity' ? `元利均等・${it.terms.freq || 6}か月ごと` : it.terms?.method === 'bullet' ? `期日一括・利払 ${it.terms.freq || 12}か月ごと` : '—') + (it.terms?.prepay ? '・利息は前払い' : '')),
      node(`${I}:annuity`) ? kv('毎回の元利金', V(`${I}:annuity`)) : null, fc ? kv('通貨', `${cur}（期末レート ${node(it.fx)?.value ?? '—'}円）`) : null,
      kv('利率', node(`${I}:crate`) ? V(`${I}:crate`) : (it.rate !== null && it.rate !== undefined ? pct(it.rate, 3) : '—')),
      kv('割引率', dr ? V(dr) : '—（割引計算なし）'), kv('期末残高', V(it.node.book)), kv('時価', it.node.fv ? V(it.node.fv) : '—'),
      kv(accLabel, acc ? V(acc) : '—'), kv(f.acc?.side === 'asset' ? '当期の受取利息' : '当期の支払利息', yint ? V(yint) : '—'), it.collateral ? kv('担保', it.collateral) : null),
    fc ? h('div', { class: 'small muted' }, `表の金額は ${cur}。円換算は「${cur} × 期末レート」（期末残高・時価・利息の欄は円換算後のノード）`) : null,
    holder,
    interestTable(it),
    h('div', { class: 'small muted' }, `割引係数 ＝ 1 ÷（1 ＋ 割引率）^（期末日からの日数 ÷ ${S.state?.group?.days_basis || 365}）、現在価値 ＝ 元利金 × 割引係数、割引額 ＝ 元利金 − 現在価値。` +
      (it.acc_kind === 'prepaid' ? '時価 ＝ 現在価値の合計 ＋ 前払（前受）利息（翌期分は前払い済みのため）。' : '時価 ＝ 現在価値の合計 − 経過利息（未収・未払利息）。') + '数値を押すと計算の確認欄が開きます。'),
    yi.length ? h('details', { style: 'margin-top:6px' }, h('summary', { class: 'small' }, `当期の利息の計算（期中を約定日で区切った${yi.length}期間の日割り）`),
      h('table', { class: 'tbl', style: 'max-width:720px' }, h('thead', null, h('tr', null, ['期間', '残高', '日数', '利息'].map((t) => h('th', null, t)))),
        h('tbody', null, yi.map((q) => h('tr', null, h('td', { class: 'small' }, (node(`${I}:yi:${q}:bal`)?.label || '').replace(/^.*（/, '').replace(/）$/, '')),
          cell(`${I}:yi:${q}:bal`), cell(`${I}:yi:${q}:days`, (v) => v), cell(`${I}:yi:${q}:int`)))))) : null)
}
const kv = (k, v) => h('div', null, h('span', { class: 'muted' }, k + '：'), v)

// ---- 会社別：借入金・貸付金の明細 ---------------------------------------------------------------
export function companyLoans(code, y) {
  const res = S.calc?.results?.[code]?.[y]
  if (!res) return h('div', { class: 'alert alert-info' }, '計算結果がありません')
  const blocks = []
  for (const [sk, sd] of Object.entries(SIDES)) {
    const recs = loanRecs(y, sk, 'all').filter((r) => r.co === code)
    if (!recs.length) continue
    const byL = new Map()
    for (const r of recs) { if (!byL.has(r.lender_key)) byL.set(r.lender_key, []); byL.get(r.lender_key).push(r) }
    const sumN = (rs, f) => rs.reduce((s, r) => s + (r[f] ? node(r[f])?.value || 0 : 0), 0)
    blocks.push(h('h3', null, `${sd.label}（${recs.length}件）`),
      h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['借入先・貸付先', '科目', '明細', '利率', '実行日', '最終期日', '期末残高（円）', sd.side === 'asset' ? '未収（前受）利息（円）' : '未払（前払）利息（円）', sd.side === 'asset' ? '当期の受取利息（円）' : '当期の支払利息（円）', '時価（円）', ''].map((t) => h('th', null, t)))),
        h('tbody', null, [...byL.entries()].flatMap(([k, rs]) => [
          ...rs.map((r, n) => {
            const it = res.items[r.item]
            return h('tr', { 'data-row': 'loan-' + r.item },
              n === 0 ? h('td', { rowspan: rs.length, style: 'vertical-align:top' }, h('b', null, r.lender_label), r.ic === 'グループ内' ? h('div', { class: 'small muted' }, '連結で消去') : null) : null,
              h('td', { class: 'small' }, ACC()[r.acct].label), h('td', null, it.name),
              h('td', { class: 'num' }, it.rate !== null && it.rate !== undefined ? pct(it.rate, 3) : '—'), h('td', { class: 'nowrap small' }, it.start || '—'), h('td', { class: 'nowrap small' }, it.maturity || '—'),
              VC(r.book, yenR(node(r.book)?.value || 0)), r.acc ? VC(r.acc, yenR(node(r.acc).value)) : h('td', { class: 'num muted' }, '—'),
              r.yint ? VC(r.yint, h('span', null, yenR(node(r.yint).value), it.interest?.yint?.use_act ? h('span', { class: 'badge warn', style: 'margin-left:4px' }, '実際') : null)) : h('td', { class: 'num muted' }, '—'),
              r.fv ? VC(r.fv, yenR(node(r.fv).value)) : h('td', { class: 'num muted' }, '—'),
              h('td', null, h('button', { class: 'btn btn-sm', onclick: () => modal(`返済予定・割引計算表：${it.name}`, scheduleBlock(code, y, r.item)) }, '返済予定・割引計算表')))
          }),
          rs.length > 1 ? h('tr', { class: 'total' }, h('td', { colspan: 6 }, `${rs[0].lender_label} 計`), h('td', { class: 'num' }, yenR(sumN(rs, 'book'))), h('td', { class: 'num' }, yenR(sumN(rs, 'acc'))), h('td', { class: 'num' }, yenR(sumN(rs, 'yint'))), h('td', { class: 'num' }, yenR(sumN(rs, 'fv'))), h('td')) : null,
        ]), h('tr', { class: 'total' }, h('td', { colspan: 6 }, '合計'), h('td', { class: 'num' }, yenR(sumN(recs, 'book'))), h('td', { class: 'num' }, yenR(sumN(recs, 'acc'))), h('td', { class: 'num' }, yenR(sumN(recs, 'yint'))), h('td', { class: 'num' }, yenR(sumN(recs, 'fv'))), h('td'))))),
      h('div', { class: 'row', style: 'margin:6px 0 14px' }, h('a', { class: 'btn btn-sm', href: `#/sched?side=${sk}&y=${y}&co=${code}` }, `${sd.verb}予定を年度別・月別に集計して見る →`)))
  }
  return h('div', { class: 'stack' },
    h('div', { class: 'small sub' }, '借入先・貸付先（金融機関・支店）ごとの明細です。「返済予定・割引計算表」で、各回の元本・利息と、時価の計算に用いた割引計算（割引係数・現在価値・割引額）を1つの表で確かめられます。借入先・支店・実行日・利払の基準日・担保は、各科目の画面の「詳細」で入力します。'),
    blocks.length ? blocks : h('div', { class: 'alert alert-info' }, '借入金・貸付金の明細はありません'))
}

// ---- 付属明細表（社債明細表・借入金等明細表）：連結（グループ内取引の消去後） ---------------------------------
export function suppPage(main) {
  const recs = (y) => (S.calc?.records?.items || []).filter((x) => x.year === y && x.ic === '外部')
  const bk = (y) => (S.calc?.records?.buckets || []).filter((x) => x.year === y && x.ic === '外部')
  const val = (id) => node(id)?.value || 0
  const res = (r) => S.calc.results[r.co][r.year].items[r.item]
  const u = (v) => (v === null || v === undefined ? '—' : unitVal(v))
  // 表示額（注記と同じ端数処理）。合計行は各行の表示額の合計（注記・Excel と同じ規則）
  const g = S.state.group, unitN = g.unit === 'million' ? 1e6 : 1000
  const sh = (v) => { const x = Number(v.toFixed(6)) / unitN; return g.rounding === 'round' ? (Math.sign(x) * Math.floor(Math.abs(x) + 0.5)) || 0 : Math.trunc(x) || 0 }
  const uSum = (vs) => yen(vs.reduce((s, v) => s + sh(v), 0))
  const listModal = (title, list) => {
    const rate = (x) => (x.rate === null || x.rate === undefined ? '—' : pct(x.rate, 3))
    const rows = list.map((x) => h('tr', null, h('td', null, x.co), h('td', null, x.name), VC(x.id, yenR(x.v ?? val(x.id))), h('td', { class: 'small' }, x.how || ''), h('td', { class: 'num' }, rate(x))))
    const tot = h('tr', { class: 'total' }, h('td', { colspan: 2 }, '合計'), h('td', { class: 'num' }, yenR(list.reduce((s, x) => s + (x.v ?? val(x.id)), 0))), h('td', { colspan: 2 }))
    modal(title, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['会社', '明細', '金額（円）', '求め方', '利率'].map((t) => h('th', null, t)))), h('tbody', null, rows, tot)))
  }
  // 社債明細表
  const curB = recs('cur').filter((r) => r.acct === 'bonds')
  const bonds = [...curB, ...recs('prior').filter((p) => p.acct === 'bonds' && !curB.some((r) => r.co === p.co && r.item === p.item)).map((p) => ({ ...p, redeemed: true }))]
  const priorBook = (r) => recs('prior').find((p) => p.co === r.co && p.item === r.item)
  const y1 = (r) => bk('cur').find((b) => b.co === r.co && b.item === r.item && b.bucket === 'y1')
  const bondTbl = h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, ['会社名', '銘柄', '発行年月日', `当期首残高（${unitLabel()}）`, `当期末残高（${unitLabel()}）`, '利率（%）', '担保', '償還期限'].map((t) => h('th', null, t)))),
    h('tbody', null, bonds.map((r) => {
      const it = res(r), p = priorBook(r), one = r.redeemed ? null : y1(r)
      return h('tr', null, h('td', null, companyName(r.co)), h('td', null, it.name, r.redeemed ? h('div', { class: 'small muted' }, '当期中に償還') : null), h('td', { class: 'nowrap' }, it.start || '—'),
        p ? VC(p.book, u(val(p.book))) : h('td', { class: 'num' }, '—'),
        r.redeemed ? h('td', { class: 'num' }, '—') : h('td', { class: 'num vcell', onclick: () => window.openNode(r.book) }, u(val(r.book)), one && Math.abs(val(one.amt)) >= 0.5 ? h('div', { class: 'small muted' }, '（', V(one.amt, u(val(one.amt))), '）') : null),
        h('td', { class: 'num' }, it.rate === null || it.rate === undefined ? '—' : (it.rate * 100).toFixed(3)), h('td', null, it.collateral || '—'), h('td', { class: 'nowrap' }, it.maturity || '—'))
    }), h('tr', { class: 'total' }, h('td', { colspan: 3 }, '合計'), h('td', { class: 'num' }, uSum(bonds.map((r) => (priorBook(r) ? val(priorBook(r).book) : 0)))),
      h('td', { class: 'num' }, uSum(bonds.filter((r) => !r.redeemed).map((r) => val(r.book)))), h('td', { colspan: 3 })))))
  // 借入金等明細表
  const cats = [['st', '短期借入金', 'st_loans', 'all'], ['lt1', '1年以内に返済予定の長期借入金', 'lt_debt', 'y1'], ['ls1', '1年以内に返済予定のリース債務', 'lease', 'y1'],
    ['lt', '長期借入金（1年以内に返済予定のものを除く。）', 'lt_debt', 'rest'], ['ls', 'リース債務（1年以内に返済予定のものを除く。）', 'lease', 'rest']]
  // 計上額（円）を「1年以内」と「1年超」に分ける。1年以内 ＝ 期日区分の1年以内の元本（額面で返済予定を作った明細は 計上額 ÷ 額面 で按分）、1年超 ＝ 計上額 − 1年以内
  const parts = (y, acct, which) => recs(y).filter((r) => r.acct === acct).map((r) => {
    const it = res(r)
    const book = val(r.book)
    const b1 = bk(y).find((b) => b.co === r.co && b.item === r.item && b.bucket === 'y1')
    const baseFc = node(it.base)?.value || 0, bookFc = node(r.book_fc)?.value || 0
    const ratio = baseFc ? bookFc / baseFc : 1
    const one = b1 ? val(b1.amt) * ratio : 0
    const v = which === 'all' ? book : which === 'y1' ? one : book - one
    const how = which === 'all' ? '計上額' : which === 'y1' ? (b1 ? (ratio === 1 ? '期日区分「1年以内」の元本' : `期日区分「1年以内」× 計上額 ÷ 額面（${ratio.toFixed(6)}）`) : '1年以内の返済なし')
      : (b1 ? '計上額 − 1年以内' : '計上額（1年以内の返済なし・期日なしを含む）')
    return { co: r.co, name: it.name, id: which === 'y1' && b1 ? b1.amt : r.book, rate: it.rate, mat: it.maturity, v, how }
  }).filter((p) => which !== 'y1' || Math.abs(p.v) >= 0.005)
  const avg = (ps) => { const w = ps.filter((p) => p.rate !== null && p.rate !== undefined); const s = w.reduce((a, p) => a + p.v, 0); return s ? w.reduce((a, p) => a + p.v * p.rate, 0) / s : null }
  const years = (ps) => { const ys = ps.map((p) => p.mat).filter(Boolean).map((m) => m.slice(0, 4)).sort(); return ys.length ? (ys[0] === ys[ys.length - 1] ? `${ys[0]}年` : `${ys[0]}年〜${ys[ys.length - 1]}年`) : '—' }
  const rowsData = cats.map(([k, label, acct, which]) => ({ k, label, which, prior: parts('prior', acct, which), cur: parts('cur', acct, which) }))
  const loanTbl = h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, ['区分', `当期首残高（${unitLabel()}）`, `当期末残高（${unitLabel()}）`, '平均利率（%）', '返済期限'].map((t) => h('th', null, t)))),
    h('tbody', null, rowsData.map((r) => {
      const a = avg(r.cur)
      return h('tr', null, h('td', null, r.label),
        h('td', { class: 'num vcell', onclick: () => listModal(`${r.label}（当期首＝前期末）`, r.prior) }, u(r.prior.reduce((s, p) => s + p.v, 0))),
        h('td', { class: 'num vcell', onclick: () => listModal(`${r.label}（当期末）`, r.cur) }, u(r.cur.reduce((s, p) => s + p.v, 0))),
        h('td', { class: 'num vcell', title: '期末残高による加重平均（利率のない明細は除く）', onclick: () => listModal(`${r.label}：平均利率 ＝ Σ（残高 × 利率）÷ Σ 残高`, r.cur) }, a === null ? '—' : (a * 100).toFixed(3)),
        h('td', { class: 'nowrap' }, r.which === 'rest' ? years(r.cur) : '—'))
    }), h('tr', { class: 'total' }, h('td', null, '合計'), h('td', { class: 'num' }, uSum(rowsData.map((r) => r.prior.reduce((a, p) => a + p.v, 0)))),
      h('td', { class: 'num' }, uSum(rowsData.map((r) => r.cur.reduce((a, p) => a + p.v, 0)))), h('td'), h('td')))))
  main.replaceChildren(h('div', { class: 'crumb' }, '連結'),
    h('h2', { class: 'step-title' }, h('span', { class: 'nav-no' }, '5'), '付属明細表（社債明細表・借入金等明細表）'),
    h('div', { class: 'small sub' }, `連結（グループ内取引の消去後）。単位：${unitLabel()}（注記と同じ端数処理）。金額を押すと、内訳の明細と計算過程まで確かめられます。当期首残高は前期の明細の期末残高です。平均利率は期末残高による加重平均（利率の入力がない明細は除く）。`),
    h('h3', null, '社債明細表'), bonds.length ? bondTbl : h('div', { class: 'small muted' }, '社債はありません'),
    h('div', { class: 'small muted' }, '（　）内は1年以内に償還予定の金額です。'),
    h('h3', null, '借入金等明細表'), loanTbl,
    bsCheck(rowsData, recs, val),
    h('div', { class: 'small muted' }, '長期借入金及びリース債務（1年以内に返済予定のものを除く。）の連結決算日後5年間の返済予定額は、注記の「返済予定額」の表をご覧ください。'))
}

// 借入金等明細表の合計 ＝ 貸借対照表（短期借入金・長期借入金・リース債務の計上額、グループ内取引の消去後）
function bsCheck(rowsData, recs, val) {
  const out = []
  for (const [y, label] of [['prior', '当期首（前期末）'], ['cur', '当期末']]) {
    const tbl = rowsData.reduce((s, r) => s + r[y].reduce((a, p) => a + p.v, 0), 0)
    let bs = 0
    for (const ys of Object.values(S.calc.results)) {
      const res = ys[y]
      if (!res) continue
      const fx = res.foreign ? val(`${res.P}:fx`) : 1
      for (const a of ['st_loans', 'lt_debt', 'lease']) if (node(`${res.P}:tb:${a}`)) bs += val(`${res.P}:tb:${a}`) * fx
    }
    bs -= (S.calc.records.items || []).filter((r) => r.year === y && r.ic === 'グループ内' && ['st_loans', 'lt_debt', 'lease'].includes(r.acct)).reduce((s, r) => s + val(r.book), 0)
    out.push(h('tr', null, h('td', null, label), h('td', { class: 'num' }, yenR(tbl)), h('td', { class: 'num' }, yenR(bs)),
      h('td', { class: 'num ' + (Math.abs(tbl - bs) < 0.5 ? 'green' : 'red') }, Math.abs(tbl - bs) < 0.5 ? '一致' : `差 ${yenR(tbl - bs)}`)))
  }
  return h('div', null, h('div', { class: 'small', style: 'margin-top:6px' }, '貸借対照表との照合（円）'),
    h('table', { class: 'tbl', style: 'max-width:640px' }, h('thead', null, h('tr', null, ['', '借入金等明細表の合計', '試算表（各社・円換算）− グループ内取引', '照合'].map((t) => h('th', null, t)))), h('tbody', null, out)))
}

// 利息の照合：自動計算（会社の帳簿の通貨）・実際（元帳）・差・採用した額
function interestTable(it) {
  const ins = it.interest || {}
  const keys = Object.keys(ins)
  if (!keys.length) return null
  const amt = (id) => (id && node(id) ? VC(id, num2(node(id).value)) : h('td', { class: 'num muted' }, '—'))
  return h('div', { style: 'margin-top:8px' }, h('div', { class: 'small', style: 'font-weight:700' }, '利息の照合（会社の帳簿の通貨）'),
    h('table', { class: 'tbl', style: 'max-width:860px' }, h('thead', null, h('tr', null, ['項目', '自動計算', '実際（元帳）', '差（実際 − 自動）', '採用'].map((t) => h('th', null, t)))),
      h('tbody', null, keys.map((k) => {
        const x = ins[k]
        const diff = x.cmp ? node(x.cmp)?.value || 0 : null
        return h('tr', null, h('td', null, x.label), amt(x.calc), amt(x.act),
          x.cmp ? VC(x.cmp, h('span', { class: Math.abs(diff) > 0.5 ? 'red' : 'green' }, num2(diff))) : h('td', { class: 'num muted' }, '—'),
          VC(x.final, h('span', null, num2(node(x.final)?.value), ' ', h('span', { class: 'badge' + (x.use_act ? ' warn' : ' ok') }, x.use_act ? '実際' : '自動'))))
      }))),
    h('div', { class: 'small muted' }, '実際の額は明細の「詳細」で入力します。「手入力を優先」をオンにすると、実際の額を連結消去・時価（経過利息）・付属明細に使います。'))
}
