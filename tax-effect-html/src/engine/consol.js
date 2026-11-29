// 連結の集計と注記の作成（Python 版 taxnote/consol.py を移したもの）
//
//   1. 繰延税金資産及び繰延税金負債の発生の主な原因別の内訳
//   2. 税務上の繰越欠損金及びその繰延税金資産の繰越期限別の金額
//   3. 法定実効税率と税効果会計適用後の法人税等の負担率との差異の原因（税率差異）
//   4. 法人税等の税率の変更による繰延税金資産及び繰延税金負債の金額の修正
//   5. 各社の法定実効税率
// 注記のセルもすべて Trace のノードにし、会社別 → 項目別 → 申告書の該当箇所までたどれる。
import * as classify from './classify.js'
import * as consolItems from './consol_items.js'
import * as recover from './recover.js'
import * as taxlaw from './taxlaw.js'
import { pctNode, detailRows, lineKind } from './recdetail.js'
import { BUCKETS, computeCy, natIncome, parseNols, parseTemp, taxableExtra } from './company.js'
import { DTA_NOTE_ITEMS, DTL_NOTE_ITEMS } from './masters.js'
import { YEARS } from './models.js'
import { Trace } from './trace.js'
import { pyRound, c0, g, fmtFixed, psum, fl, truthy, pget, sortBy, maxBy } from './py.js'

export const STD_REC_ORDER = [
  '交際費等永久に損金に算入されない項目', '受取配当金等永久に益金に算入されない項目', '住民税均等割',
  '評価性引当額の増減', '連結子会社との税率差異', '税率変更による期末繰延税金資産の減額修正',
  'のれん償却額', '持分法による投資損益', '受取配当金の連結消去', '子会社の留保利益', '税額控除',
]

const CHAIN = ['pp', 'prior', 'cur']

const cyOf = (state, code, y) => ((state.cy || {})[code] || {})[y]

/** グループ単位で決める値：通算グループの基準法人税額の見込み合計（防衛特別法人税の判定用）など */
function _groupCtx(y, companies, state, group, tr) {
  const out = {}
  const tsg = companies.filter((c) => truthy(c.tsg) && !truthy(c.foreign) && truthy(cyOf(state, c.code, y)))
  if (!tsg.length) return out
  const ensure = (code) => { if (!(code in out)) out[code] = { group_base: {}, group_base_ids: {} }; return out[code] }
  // 通算グループの中小法人の判定：中小法人でない通算法人が1社でもあれば、全社が法人税の軽減税率の対象外
  const notSmall = tsg.filter((c) => !truthy({ ...taxlaw.defaultProfile(), ...(cyOf(state, c.code, y).profile || {}) }.small_corp)).map((c) => c.code)
  if (notSmall.length) {
    for (const c of tsg) {
      if (!notSmall.includes(c.code)) {
        ensure(c.code).small_override = `通算グループに中小法人でない通算法人（${notSmall.join('・')}）があるため、法人税の軽減税率は使わない`
      }
    }
  }
  for (const name of ['current', 'near', 'far']) {
    const ids = []
    const incs = {}
    for (const c of tsg) {
      const cy = cyOf(state, c.code, y)
      incs[c.code] = taxlaw.expectedIncomes(cy, { ...taxlaw.defaultProfile(), ...(cy.profile || {}) })[name]
    }
    const posTotal = psum(Object.values(incs).filter((v) => v > 0))
    for (const c of tsg) {
      const cy = cyOf(state, c.code, y)
      const pf = { ...taxlaw.defaultProfile(), ...(cy.profile || {}) }
      const inc = taxlaw.expectedIncomes(cy, pf)[name]
      const st = taxlaw.fyStarts(cy.fy_start || '2026-04-01')[name]
      const nm = taxlaw.nationalMaster(group)
      const cut = cy.fy_end || st
      const full = pget(taxlaw.lawValue('corp', st, cut, nm) || {}, 'value', 0.0)
      const sm = (truthy(pf.small_corp) && !notSmall.length) ? taxlaw.smallRateRow(st, cut, nm, true, inc)[0] : null
      const limit = (inc > 0 && posTotal > 0) ? taxlaw.SMALL_CORP_LIMIT * (inc / posTotal) : 0.0
      const d0 = ensure(c.code)
      if (!('small_limit' in d0)) d0.small_limit = {}
      d0.small_limit[name] = limit
      let base, txt
      if (inc >= 0) {
        base = taxlaw.corpTaxAmount(inc, full, truthy(sm), sm ? sm.value : null, limit)
        txt = sm ? `見込所得 ${c0(inc)}円（軽減対象所得金額 ${c0(limit)}円まで ${g(sm.value * 100)}%・超える部分 ${g(full * 100)}%）`
          : `見込所得 ${c0(inc)}円 × 法人税率 ${g(full * 100)}%`
      } else {
        // 損益通算：欠損の見込みは他社の所得から差し引く（負の値のまま合計する）
        base = inc * full
        txt = `欠損の見込み ${c0(inc)}円 × 法人税率 ${g(full * 100)}%（負の値で損益通算）`
      }
      const nid = `G:${y}:defbase:${name}:${c.code}`
      const incId = `${c.code}:${y}:income:${name}`
      const auto = pf.mode === 'auto' && !truthy(c.foreign)
      tr.add(nid, `${c.code} 基準法人税額の見込み（${name}）`, base, txt + (auto ? '　見込所得：{0}' : ''), auto ? [incId] : [])
      ids.push(nid)
    }
    const gid = `G:${y}:defbase:${name}`
    const tot = tr.sum(gid, `通算グループの基準法人税額の見込み合計（${name}）`, ids)
    for (const c of tsg) {
      const d = ensure(c.code)
      d.group_base[name] = Math.max(tot, 0)
      d.group_base_ids[name] = gid
    }
  }

  // 国税部分の回収可能性：通算グループ全体でスケジューリング
  let items = [], nols = []
  const income = {}, extra = {}, large = {}, ownCls = {}
  for (const c of tsg) {
    const cy = cyOf(state, c.code, y)
    const temps = parseTemp(cy)
    const [ns] = parseNols(cy)
    items = items.concat(temps.filter((it) => it.kind === 'deductible').map((it) => ({ ...it, owner: c.code })))
    nols = nols.concat(ns.filter((n) => n.parts.nat > 0).map((n) => ({ id: n.id, amount: n.parts.nat, years_left: n.years_left, vintage_end: n.vintage_end,
      owner: c.code, specific: n.specific })))
    const recIn = cy.recover || {}
    income[c.code] = natIncome(recIn)
    extra[c.code] = taxableExtra(temps)
    large[c.code] = cy.large !== null && cy.large !== undefined ? truthy(cy.large) : truthy(pget(c, 'large', true))
    const cl = cy.classification || {}
    const histIn = truthy(cl.history) ? cl.history : [{}, {}, {}, {}]
    ownCls[c.code] = Math.trunc(Number(truthy(cl.override) ? cl.override : classify.decide(
      { ...cl, history: [...histIn.slice(0, 3), { income: fl(cy.taxable_income) + fl(cy.nol_deduction) }] },
      psum(temps.filter((it) => it.kind === 'deductible').map((it) => it.amount)), psum(ns.filter((n) => n.years_left === 1).map((n) => n.amount))).final))
  }
  const setCls = (group.tsg_class || {})[y]
  let ncls, why
  if (truthy(setCls)) {
    ncls = Math.trunc(Number(setCls)); why = '設定画面の「通算グループの会社区分（国税）」'
  } else {
    ncls = Math.max(...Object.values(ownCls))
    why = '設定が未入力のため、通算法人の会社区分のうち最も保守的な区分（' +
      Object.entries(ownCls).map(([k, v]) => `${k} 分類${v}`).join('、') + '）'
  }
  const alloc = recover.allocate(ncls, items, nols, income, Math.trunc(Number(group.tsg_horizon || 5)), large, extra, true)
  for (const c of tsg) Object.assign(out[c.code], { nat_alloc: alloc, nat_cls: ncls, nat_cls_why: why })
  out._group = { members: tsg.map((c) => c.code), cls: ncls, why, table: alloc.table, summary: alloc.summary, warnings: alloc.warnings }
  return out
}

function _signOf(b, tr) {
  const v = tr.nodes[b.node].value
  return (v && Math.abs(b.value + v) < Math.abs(b.value - v)) ? -1 : 1
}

/** 重要性の基準未満の行を「その他」にまとめる（両年度とも基準未満の行だけ） */
function _mergeSmallRows(notes, group, tr) {
  const th = fl(group.note_materiality)
  if (th <= 0) return
  for (const [key, totalKey, prefix] of [['dta_rows', 'dta_sub', 'dta'], ['dtl_rows', 'dtl_total', 'dtl']]) {
    let small = null
    for (const y of YEARS) {
      const b = notes[y].breakdown
      const tot = Math.abs(tr.get(b[totalKey])) || 1
      const s = new Set(b[key].filter((x) => x.label !== 'その他' && Math.abs(x.value) < th * tot).map((x) => x.label))
      small = small === null ? s : new Set([...small].filter((l) => s.has(l)))
    }
    if (!small || !small.size) continue
    const smallSorted = [...small].sort()
    for (const y of YEARS) {
      const b = notes[y].breakdown
      const P = `C:${y}`
      const keep = b[key].filter((x) => !small.has(x.label) && x.label !== 'その他')
      const merge = b[key].filter((x) => small.has(x.label) || x.label === 'その他')
      const contribs = []
      for (const x of merge) for (const bb of x.by) contribs.push([bb.node, bb.company, `${x.label}：${bb.label}`, _signOf(bb, tr)])
      const cell = _cell(tr, `${P}:${prefix}:その他（集約）`, 'その他', contribs)
      cell.merged = smallSorted
      tr.nodes[cell.id].note = `重要性の基準（${prefix === 'dta' ? '繰延税金資産小計' : '繰延税金負債合計'}の ${g(th * 100)}%）` +
        '未満の項目をまとめた：' + smallSorted.join('、')
      b[key] = [...keep, cell]
      const ids = prefix === 'dta' ? [...b[key].map((x) => x.id), b.nol.id] : b[key].map((x) => x.id)
      const old = tr.get(b[totalKey])
      tr.sum(b[totalKey], tr.nodes[b[totalKey]].label, ids)
      if (!(Math.abs(tr.get(b[totalKey]) - old) < 1e-6)) throw new Error('重要性のまとめで小計が変わりました')
    }
  }
}

/** 注記の表示額（単位・端数処理）。rounding_adjust のときは各行を小計・合計に合わせて最も大きい行で調整する */
function _display(b, group, tr) {
  const unit = group.unit === 'million' ? 1_000_000 : 1000
  const r = (v) => {
    const x = pyRound(v, 6) / unit
    if (pget(group, 'rounding', 'floor') === 'round') return pyRound(x)
    return x >= 0 ? Math.trunc(x) : -Math.trunc(-x)
  }
  const out = {}
  const blocks = [[[...b.dta_rows, b.nol], b.dta_sub], [[b.va_nol, b.va_temp], b.va_sub], [b.dtl_rows, b.dtl_total]]
  const adjust = truthy(group.rounding_adjust)
  for (const [rows, tot] of blocks) {
    for (const x of rows) out[x.id] = { shown: r(x.value), adj: 0 }
    out[tot] = { shown: r(tr.get(tot)), adj: 0 }
    if (adjust && rows.length) {
      const diff = out[tot].shown - rows.reduce((s, x) => s + out[x.id].shown, 0)
      if (diff) {
        const big = maxBy(rows, (x) => Math.abs(x.value))
        out[big.id].shown += diff
        out[big.id].adj = diff
      }
    }
  }
  if (adjust) {
    out[b.dta_total] = { shown: out[b.dta_sub].shown + out[b.va_sub].shown, adj: 0, sum: true }
    out[b.net] = { shown: out[b.dta_total].shown - out[b.dtl_total].shown, adj: 0, sum: true }
  } else {
    out[b.dta_total] = { shown: r(tr.get(b.dta_total)), adj: 0 }
    out[b.net] = { shown: r(tr.get(b.net)), adj: 0 }
  }
  for (const k of ['bs_dta', 'bs_dtl']) out[b[k]] = { shown: r(tr.get(b[k])), adj: 0 }
  return out
}

/** 評価性引当額の変動（前年度末との差）を会社別・種類別に出す（「主な内容」の文案用） */
function _vaChange(y, companies, results, journals, tr) {
  const prev = { cur: 'prior', prior: 'pp' }[y]
  const rows = []
  for (const c of companies) {
    const r = results[c.code][y], rp = results[c.code][prev]
    if (!r) continue
    for (const [kind, label] of [['va_nol', '税務上の繰越欠損金'], ['va_temp', '将来減算一時差異等']]) {
      const nid = `C:${y}:vachg:${c.code}:${kind}`
      const refs = [`${r.p}:${kind}`, ...(rp ? [`${rp.p}:${kind}`] : [])]
      const val = tr.get(refs[0]) - (rp ? tr.get(refs[1]) : 0)
      tr.add(nid, `${c.code} ${label}に係る評価性引当額の増減`, val, rp ? '{0} − {1}' : '{0}（前年度のデータなし）', refs)
      rows.push({ id: nid, company: c.code, name: c.name, kind: label, value: val, has_prev: !!rp })
    }
  }
  const jv = journals.filter((ln) => ln.year === y && ln.note_item === '評価性引当額').map((ln) => `J:${y}:${ln.row}`)
  const totalRefs = rows.map((x) => x.id)
  const tid = `C:${y}:vachg`
  tr.sum(tid, '評価性引当額の増減（各社の合計）', totalRefs, 'yen', jv.length ? '連結仕訳の評価性引当額は含まない' : null)
  const sorted = sortBy(rows, (x) => [-Math.abs(x.value)])
  return { total: tid, rows: sorted }
}

/** 連結仕訳の繰延税金資産・負債の行を、注記のどこに入れるか（"va"／"dtl"／"dta", 注記項目）。Excel出力と共通 */
export function journalSide(ln) {
  const ni = ln.note_item || 'その他'
  if (truthy(ln.side)) return [ln.side, ni]
  if (ni === '評価性引当額') return ['va', ni]
  if ((DTL_NOTE_ITEMS.includes(ni) && ni !== 'その他') || (ni === 'その他' && ln.acct_type === '繰延税金負債')) return ['dtl', ni]
  return ['dta', ni]
}

const _jid = (year, ln) => `J:${year}:${ln.row}`

/** 連結仕訳の行の見出し（自動計算の行は「連結特有の項目」） */
function _jl(ln) {
  if (truthy(ln.auto)) return `連結特有の項目（自動計算）${ln.memo || ''}`
  return `連結仕訳 ${ln.row}行目 ${ln.category}`
}

export function computeAll(state) {
  const group = state.group
  const companies = sortBy(state.companies, (c) => [!truthy(c.is_parent), pget(c, 'order', 0), c.code])
  const tr = new Trace()
  const results = {}
  const ctx = {}
  for (const y of CHAIN) ctx[y] = _groupCtx(y, companies, state, group, tr)
  for (const c of companies) {
    const code = c.code
    const cys = (state.cy || {})[code] || {}
    results[code] = {}
    const archives = Object.keys(cys).filter((k) => k.startsWith('arch:')).sort().reverse().map((k) => cys[k])
    let prevCy = null, prevRes = null
    for (const y of CHAIN) {
      const cy = cys[y]
      if (!truthy(cy)) { prevCy = null; prevRes = null; continue }
      const idx = CHAIN.indexOf(y)
      const older = []
      for (let i = idx - 1; i >= 0; i--) older.push(cys[CHAIN[i]] ?? null)
      const res = computeCy(code, y, c, cy, prevCy, prevRes, group, tr, ctx[y][code] ?? null, [...older, ...archives])
      results[code][y] = res
      prevCy = cy; prevRes = res
    }
  }

  const parent = companies.find((c) => truthy(c.is_parent)) || (companies.length ? companies[0] : null)
  let journals = state.journals || []
  for (const ln of journals) {
    tr.input(_jid(ln.year, ln), `連結仕訳 ${ln.no || ''} ${ln.account}（${ln.category}）`,
      ln.debit - ln.credit,
      { type: 'journal', file: ln.file ?? null, row: ln.row, sheet: ln.sheet ?? null,
        text: `借方 ${c0(ln.debit)}／貸方 ${c0(ln.credit)}　${ln.memo || ''}` })
  }
  // 連結特有の項目（未実現利益・子会社の留保利益）の税効果を自動計算し、連結仕訳と同じ形の行にする
  const [autoLines, autoWarn] = consolItems.build(state.consol_items ?? null, state, results, parent, tr, journals)
  journals = [...journals, ...autoLines]
  const notes = {}
  for (const y of YEARS) notes[y] = _notesForYear(y, companies, results, journals, parent, group, tr)
  for (const y of YEARS) notes[y].warnings.push(...(autoWarn[y] || []).map((w) => ({ company: '連結', text: w })))
  _mergeSmallRows(notes, group, tr)
  for (const y of YEARS) {
    notes[y].display = _display(notes[y].breakdown, group, tr)
    notes[y].va_change = _vaChange(y, companies, results, journals, tr)
  }
  notes.cur.movement = _movement(companies, results, journals, notes, tr)
  const groups = {}
  for (const y of CHAIN) if (truthy(ctx[y]._group)) groups[y] = ctx[y]._group
  return {
    trace: tr.nodes, results, notes, tsg_groups: groups,
    auto_lines: autoLines,
    companies: companies.map((c) => ({ code: c.code ?? null, name: c.name ?? null, is_parent: c.is_parent ?? null, tsg: c.tsg ?? null, foreign: c.foreign ?? null })),
  }
}

/** 符号つきの足し算のノード（terms：[ノードID, ±1]）。存在しないノードは除く */
function _lin(tr, id, label, terms, note = null) {
  terms = terms.filter(([i]) => i in tr.nodes)
  const f = terms.map(([, sg], k) => (sg < 0 ? '− ' : (k ? '＋ ' : '')) + `{${k}}`)
  tr.add(id, label, psum(terms.map(([i, sg]) => sg * tr.get(i))), f.length ? f.join(' ') : '0（該当なし）', terms.map(([i]) => i), null, 'yen', 'calc', note)
  return id
}

/** 繰延税金資産・負債の増減分析（前期末 → 当期末） */
function _movement(companies, results, journals, notes, tr) {
  if (!truthy(notes.prior) || !truthy(notes.cur)) return null
  const P = 'C:cur', Q = 'C:prior'
  const M = 'C:cur:mv'
  const cur = companies.filter((c) => 'cur' in results[c.code]).map((c) => [c, results[c.code].cur])
  const jl = {}
  for (const y of ['prior', 'cur']) jl[y] = journals.filter((ln) => ln.year === y && (ln.acct_type === '繰延税金資産' || ln.acct_type === '繰延税金負債'))

  const jterms = (pred, sign) => {
    const out = []
    for (const [y, sg] of [['cur', 1], ['prior', -1]]) {
      for (const ln of jl[y]) {
        const [side, ni] = journalSide(ln)
        if (pred(side, ni)) out.push([_jid(y, ln), sg * sign])
      }
    }
    return out
  }

  const rows = []
  const row = (key, label, section, openId, closeId, rateTerms, jTerms) => {
    const b = `${M}:${key}`
    const o = _lin(tr, `${b}:open`, `${label}（前期末）`, [[openId, 1]])
    const c = _lin(tr, `${b}:close`, `${label}（当期末）`, [[closeId, 1]])
    const r = _lin(tr, `${b}:rate`, `${label}の税率変更による増減`, rateTerms)
    const j = _lin(tr, `${b}:journal`, `${label}の連結仕訳・連結特有の項目の増減（当期末 − 前期末）`, jTerms)
    tr.addk(`${b}:change`, `${label}の一時差異等の増減（発生・解消・回収可能性の見直し）`,
      tr.get(c) - tr.get(o) - tr.get(r) - tr.get(j), '{0} − {1} − {2} − {3}', [c, o, r, j],
      { note: '当期末 − 前期末 − 税率変更 − 連結仕訳の増減' })
    rows.push({ key, label, section, open: o, rate: r, journal: j,
      change: `${b}:change`, close: c, zero: [o, c, r, j, `${b}:change`].every((x) => Math.abs(tr.get(x)) < 0.5) })
  }

  const itemsRc = (kind, ni) => {
    const out = []
    for (const [, r] of cur) for (const i of r.items) if (i.kind === kind && i.note_item === ni) out.push([`${r.p}:item:${i.id}:rc`, 1])
    return out
  }
  const labels = (side) => [...notes.prior.breakdown[`${side}_rows`].map((x) => x.label), ...notes.cur.breakdown[`${side}_rows`].map((x) => x.label)]
  let seen = []
  for (const ni of labels('dta')) {
    if (seen.includes(ni)) continue
    seen.push(ni)
    row(`dta:${ni}`, ni, 'dta', `${Q}:dta:${ni}`, `${P}:dta:${ni}`, itemsRc('deductible', ni),
      jterms((sd, n) => sd === 'dta' && n === ni, 1))
  }
  const nolRc = [], nolVaRc = [], tempVaRc = []
  for (const [, r] of cur) for (const n of r.nols) { nolRc.push([`${r.p}:nolc:${n.id}:rc`, 1]); nolVaRc.push([`${r.p}:nolc:${n.id}:va_rc`, -1]) }
  for (const [, r] of cur) for (const i of r.items) if (i.kind === 'deductible') tempVaRc.push([`${r.p}:item:${i.id}:va_rc`, -1])
  row('dta:nol', '税務上の繰越欠損金', 'dta', `${Q}:dta:nol`, `${P}:dta:nol`, nolRc, [])
  row('va_nol', '税務上の繰越欠損金に係る評価性引当額', 'va', `${Q}:va_nol`, `${P}:va_nol`, nolVaRc, [])
  row('va_temp', '将来減算一時差異等の合計に係る評価性引当額', 'va', `${Q}:va_temp`, `${P}:va_temp`, tempVaRc,
    jterms((sd) => sd === 'va', 1))
  seen = []
  for (const ni of labels('dtl')) {
    if (seen.includes(ni)) continue
    seen.push(ni)
    row(`dtl:${ni}`, ni, 'dtl', `${Q}:dtl:${ni}`, `${P}:dtl:${ni}`, itemsRc('taxable', ni),
      jterms((sd, n) => sd === 'dtl' && n === ni, -1))
  }
  // 合計：繰延税金資産（評価性引当額控除後）・繰延税金負債・純額
  const totals = {}
  const COLS = [['open', '前期末'], ['rate', '税率変更'], ['journal', '連結仕訳の増減'], ['change', '一時差異等の増減'], ['close', '当期末']]
  for (const [key, label, secs] of [['dta', '繰延税金資産合計', ['dta', 'va']], ['dtl', '繰延税金負債合計', ['dtl']]]) {
    const rs_ = rows.filter((r) => secs.includes(r.section))
    totals[key] = {}
    for (const [col, name] of COLS) totals[key][col] = _lin(tr, `${M}:${key}_total:${col}`, `${label}（${name}）`, rs_.map((r) => [r[col], 1]))
  }
  totals.net = {}
  for (const col of ['open', 'rate', 'journal', 'change', 'close']) {
    totals.net[col] = _lin(tr, `${M}:net:${col}`, `繰延税金資産（負債）の純額（${col}）`, [[totals.dta[col], 1], [totals.dtl[col], -1]])
  }
  // 純額の増減の内訳：法人税等調整額・その他の包括利益・その他
  const dnet = _lin(tr, `${M}:recon:dnet`, '純額の増減（当期末 − 前期末）', [[totals.net.close, 1], [totals.net.open, -1]])
  let plTerms = cur.filter(([, r]) => truthy(r.deferred_id)).map(([, r]) => [r.deferred_id, -1])
  plTerms = plTerms.concat(journals.filter((ln) => ln.year === 'cur' && ln.acct_type === '法人税等調整額').map((ln) => [_jid('cur', ln), -1]))
  const pl = _lin(tr, `${M}:recon:pl`, '法人税等調整額による増減（法人税等調整額の符号を反転）', plTerms,
    '各社の法人税等調整額と、連結仕訳・連結特有の項目の法人税等調整額（借方 − 貸方）')
  const ociTerms = []
  for (const [c, r] of cur) {
    ociTerms.push([`${r.p}:net_oci`, 1])
    const rp = results[c.code].prior
    if (rp) ociTerms.push([`${rp.p}:net_oci`, -1])
  }
  const oci = _lin(tr, `${M}:recon:oci`, 'その他の包括利益（評価差額金等）に係る増減', ociTerms)
  tr.add(`${M}:recon:other`, 'その他（開始仕訳・新規連結・在外子会社の換算差額など）',
    tr.get(dnet) - tr.get(pl) - tr.get(oci), '{0} − {1} − {2}', [dnet, pl, oci])
  return { rows, totals, recon: { dnet, pl, oci, other: `${M}:recon:other` } }
}

/** contribs: [ノードID, 会社コード, 見出し[, 符号]]。ノードの値 × 符号 の合計 */
function _cell(tr, id, label, contribs, sign = 1) {
  const cs = contribs.filter((c) => c[0] in tr.nodes).map((c) => [c[0], c[1], c[2], c.length > 3 ? c[3] : sign])
  const refs = cs.map((c) => c[0])
  const val = psum(cs.map((c) => c[3] * tr.nodes[c[0]].value))
  const parts = cs.map((c, k) => (c[3] < 0 ? '− ' : (k ? '＋ ' : '')) + `{${k}}`)
  const f = parts.length ? parts.join(' ') : '0（該当なし）'
  tr.add(id, label, val, f, refs)
  return { id, label, value: val, by: cs.map((c) => ({ node: c[0], company: c[1], label: c[2], value: c[3] * tr.nodes[c[0]].value })) }
}

function _notesForYear(y, companies, results, journals, parent, group, tr) {
  const P = `C:${y}`
  const res = companies.filter((c) => y in results[c.code]).map((c) => [c, results[c.code][y]])
  const jl = journals.filter((ln) => ln.year === y)
  const warnings = []
  for (const [c, r] of res) for (const w of r.warnings) warnings.push({ company: c.code, text: w })

  // ---- 1. 内訳 ---------------------------------------------------------------
  const dtaRows = [], dtlRows = []
  const jDta = {}, jDtl = {}
  const jVa = []
  for (const ln of jl) {
    if (!(ln.acct_type === '繰延税金資産' || ln.acct_type === '繰延税金負債')) continue
    const [side, ni] = journalSide(ln)
    const ent = [_jid(y, ln), ln.company || '連結', _jl(ln)]
    if (side === 'va') jVa.push(ent)
    else if (side === 'dtl') { if (!(ni in jDtl)) jDtl[ni] = []; jDtl[ni].push(ent) } else { if (!(ni in jDta)) jDta[ni] = []; jDta[ni].push(ent) }
  }
  const dtaItems = [...DTA_NOTE_ITEMS]
  const addNi = []
  for (const ni of Object.keys(jDta)) addNi.push(ni)
  for (const [, r] of res) for (const i of r.items) if (i.kind === 'deductible') addNi.push(i.note_item)
  for (const ni of addNi) if (!dtaItems.includes(ni)) dtaItems.splice(dtaItems.length - 1, 0, ni)
  for (const ni of dtaItems) {
    let contribs = []
    for (const [c, r] of res) for (const i of r.items) if (i.kind === 'deductible' && i.note_item === ni) contribs.push([i.gross_id, c.code, i.label])
    contribs = contribs.concat(jDta[ni] || [])
    const cell = _cell(tr, `${P}:dta:${ni}`, ni, contribs)
    if (contribs.length) dtaRows.push(cell)
  }
  const nolContribs = []
  for (const [c, r] of res) for (const n of r.nols) nolContribs.push([n.gross_id, c.code, `${n.vintage_end}発生`])
  const nolCell = _cell(tr, `${P}:dta:nol`, '税務上の繰越欠損金（注）', nolContribs)
  const dtaSubRefs = [...dtaRows.map((x) => x.id), nolCell.id]
  tr.sum(`${P}:dta_sub`, '繰延税金資産小計', dtaSubRefs)
  const vaNol = _cell(tr, `${P}:va_nol`, '税務上の繰越欠損金に係る評価性引当額（注）',
    res.map(([c, r]) => [`${r.p}:va_nol`, c.code, c.name]), -1)
  const vaTemp = _cell(tr, `${P}:va_temp`, '将来減算一時差異等の合計に係る評価性引当額',
    [...res.map(([c, r]) => [`${r.p}:va_temp`, c.code, c.name, -1]), ...jVa.map((e) => [...e, 1])])
  tr.sum(`${P}:va_sub`, '評価性引当額小計', [`${P}:va_nol`, `${P}:va_temp`])
  tr.sum(`${P}:dta_total`, '繰延税金資産合計', [`${P}:dta_sub`, `${P}:va_sub`])
  const dtlItems = [...DTL_NOTE_ITEMS]
  const addNi2 = [...Object.keys(jDtl)]
  for (const [, r] of res) for (const i of r.items) if (i.kind === 'taxable') addNi2.push(i.note_item)
  for (const ni of addNi2) if (!dtlItems.includes(ni)) dtlItems.splice(dtlItems.length - 1, 0, ni)
  for (const ni of dtlItems) {
    const contribs = []
    for (const [c, r] of res) for (const i of r.items) if (i.kind === 'taxable' && i.note_item === ni) contribs.push([i.gross_id, c.code, i.label])
    // 連結仕訳は借方 − 貸方（資産の増加が正）なので、負債の行では符号を反転して足す
    const jc = jDtl[ni] || []
    const cell = _cell(tr, `${P}:dtl:${ni}`, ni, [...contribs.map((e) => [...e, 1]), ...jc.map((e) => [...e, -1])])
    if (contribs.length || jc.length) dtlRows.push(cell)
  }
  tr.sum(`${P}:dtl_total`, '繰延税金負債合計', dtlRows.map((x) => x.id))
  tr.add(`${P}:net`, '繰延税金資産（負債）の純額', tr.get(`${P}:dta_total`) - tr.get(`${P}:dtl_total`), '{0} − {1}',
    [`${P}:dta_total`, `${P}:dtl_total`])

  // 連結貸借対照表の表示：納税主体ごとに相殺する
  const bsAsset = [], bsLiab = []
  const jnet = {}
  for (const ln of jl) {
    if (ln.acct_type === '繰延税金資産' || ln.acct_type === '繰延税金負債') {
      const k = ln.company || '連結'
      if (!(k in jnet)) jnet[k] = []
      jnet[k].push(_jid(y, ln))
    }
  }
  const tsgRes = res.filter(([, r]) => r.tsg)
  if (tsgRes.length) {
    const refs = tsgRes.map(([, r]) => `${r.p}:net:nat`)
    const nid = `${P}:bsnet:通算グループ`
    tr.add(nid, '通算グループの繰延税金資産（負債）純額（国税部分）', psum(refs.map((x) => tr.get(x))),
      refs.map((_, k) => `{${k}}`).join(' ＋ '), refs);
    (tr.get(nid) >= 0 ? bsAsset : bsLiab).push([nid, '通算G', '通算グループ（国税）'])
  }
  const resCodes = res.map(([c]) => c.code)
  const codes = [...resCodes, ...Object.keys(jnet).filter((k) => !resCodes.includes(k))]
  for (const code of codes) {
    const found = res.find(([cc]) => cc.code === code)
    const r = found ? found[1] : null
    const own = r ? (r.tsg ? [`${r.p}:net:loc`] : [`${r.p}:net`]) : []
    const refs = [...own, ...(jnet[code] || [])]
    const nid = `${P}:bsnet:${code}`
    tr.add(nid, `${code} の繰延税金資産（負債）純額` + (r && r.tsg ? '（地方税部分）' : '') + '（連結仕訳を含む）',
      psum(refs.map((x) => tr.nodes[x].value)), refs.map((_, k) => `{${k}}`).join(' ＋ '), refs);
    (tr.get(nid) >= 0 ? bsAsset : bsLiab).push([nid, code, code])
  }
  _cell(tr, `${P}:bs_dta`, '連結貸借対照表の繰延税金資産', bsAsset)
  _cell(tr, `${P}:bs_dtl`, '連結貸借対照表の繰延税金負債', bsLiab, -1)

  const breakdown = {
    dta_rows: dtaRows, nol: nolCell, dta_sub: `${P}:dta_sub`, va_nol: vaNol, va_temp: vaTemp,
    va_sub: `${P}:va_sub`, dta_total: `${P}:dta_total`, dtl_rows: dtlRows, dtl_total: `${P}:dtl_total`,
    net: `${P}:net`, bs_dta: `${P}:bs_dta`, bs_dtl: `${P}:bs_dtl`,
  }

  // ---- 2. 繰越期限別 -------------------------------------------------------
  const expRows = { gross: [], va: [], rec: [] }
  BUCKETS.forEach((bl, b) => {
    for (const [key, lbl, fld] of [['gross', '税務上の繰越欠損金（a）', 'gross_id'], ['va', '評価性引当額', 'va_id'], ['rec', '繰延税金資産', 'rec_id']]) {
      const contribs = []
      for (const [c, r] of res) for (const n of r.nols) if (n.bucket === b) contribs.push([n[fld], c.code, `${n.vintage_end}発生（期限 ${n.expiry}）`])
      expRows[key].push(_cell(tr, `${P}:exp:${key}:${b}`, `${lbl}　${bl}`, contribs, key === 'va' ? -1 : 1))
    }
  })
  for (const [key, lbl] of [['gross', '税務上の繰越欠損金（a）'], ['va', '評価性引当額'], ['rec', '繰延税金資産']]) {
    tr.sum(`${P}:exp:${key}:total`, `${lbl}　合計`, expRows[key].map((x) => x.id))
  }
  const expiry = { buckets: BUCKETS, rows: expRows, totals: Object.fromEntries(Object.keys(expRows).map((k) => [k, `${P}:exp:${k}:total`])) }

  // ---- 3. 税率差異 ---------------------------------------------------------
  let rec = null
  if (parent && parent.code in results && y in results[parent.code]) {
    rec = _rateReconciliation(y, P, res, jl, results[parent.code][y], group, tr, warnings)
  }

  // ---- 4. 税率変更 ---------------------------------------------------------
  const rc = {
    total: _cell(tr, `${P}:rc_total`, '繰延税金資産（繰延税金負債を控除した金額）の増減', res.map(([c, r]) => [`${r.p}:rc_total`, c.code, c.name])),
    pl: _cell(tr, `${P}:rc_pl`, '法人税等調整額への影響（増加は△）', res.map(([c, r]) => [`${r.p}:rc_pl`, c.code, c.name])),
    oci: _cell(tr, `${P}:rc_oci`, 'その他の包括利益（評価差額金等）への影響', res.map(([c, r]) => [`${r.p}:rc_oci`, c.code, c.name])),
    law_total: _cell(tr, `${P}:rcl_total`, 'うち税法の改正による繰延税金資産（純額）の増減', res.map(([c, r]) => [`${r.p}:rcl_total`, c.code, c.name])),
    law_pl: _cell(tr, `${P}:rcl_pl`, 'うち税法の改正による法人税等調整額への影響（増加は△）', res.map(([c, r]) => [`${r.p}:rcl_pl`, c.code, c.name])),
    law_oci: _cell(tr, `${P}:rcl_oci`, 'うち税法の改正によるその他の包括利益への影響', res.map(([c, r]) => [`${r.p}:rcl_oci`, c.code, c.name])),
    companies: res.map(([c, r]) => ({ code: c.code, name: c.name, old_label: r.old_label,
      old: r.rates.old.total, old_law: r.rates.old_law.total, near: r.rates.near.total, far: r.rates.far.total,
      law: r.totals.rcl_total, all: r.totals.rc_total, p: r.p })),
  }

  // ---- 5. 実効税率 -------------------------------------------------------
  const etr = res.map(([c, r]) => ({ code: c.code, name: c.name, is_parent: c.is_parent ?? null, tsg: c.tsg ?? null,
    current: r.rates.current.total, near: r.rates.near.total, far: r.rates.far.total, old: r.rates.old.total,
    ids: Object.fromEntries(['current', 'near', 'far', 'old'].map((k) => [k, `${r.p}:rate:${k}:total`])),
    classification: r.classification.final,
    class_nat: (r.comps.find((cc) => cc.key === 'nat') || { cls: null }).cls }))

  return { breakdown, expiry, rec, rate_change: rc, etr, warnings }
}

function _rateReconciliation(y, P, res, jl, pres, group, tr, warnings) {
  const tpId = `${pres.p}:rate:current:total`
  const tp = tr.get(tpId)
  // 税金等調整前当期純利益
  const pbtRefs = res.map(([c, r]) => [`${r.p}:pl:pbt`, c.code, c.name])
  const plLines = jl.filter((ln) => ln.acct_type === '損益')
  for (const ln of plLines) {
    const jid = _jid(y, ln)
    tr.add(jid + ':pbt', `${_jl(ln)}の利益への影響`, -tr.get(jid), '−（借方 − 貸方）{0}', [jid])
    pbtRefs.push([jid + ':pbt', ln.company || '連結', _jl(ln)])
  }
  const pbt = _cell(tr, `${P}:pbt`, '税金等調整前当期純利益', pbtRefs).value
  const lines = {}
  const add = (line, nid, code, label) => {
    if (nid in tr.nodes) { if (!(line in lines)) lines[line] = []; lines[line].push([nid, code, label]) }
  }

  tr.add(`${P}:rec:base`, '法定実効税率 × 税金等調整前当期純利益', pbt * tp, '{0} × {1}', [`${P}:pbt`, tpId])
  for (const [c, r] of res) {
    const p = r.p
    for (const line of r.perm_lines) add(line, `${p}:rec:${line}`, c.code, c.name)
    add('住民税均等割', `${p}:rec:均等割`, c.code, c.name)
    add('税額控除', `${p}:rec:税額控除`, c.code, c.name)
    if (r.has_open_va) add('評価性引当額の増減', `${p}:rec:評価性引当額`, c.code, c.name)
    else warnings.push({ company: c.code, text: '期首の評価性引当額が不明のため、税率差異の「評価性引当額の増減」に含めず「その他」に入ります' })
    add('税率変更による期末繰延税金資産の減額修正', `${p}:rec:税率変更`, c.code, c.name)
    if (!truthy(c.is_parent)) {
      const nid = `${p}:rec:税率差異`
      tr.add(nid, `${c.name}の税率差異`, tr.get(`${p}:pl:pbt`) * (r.t_cur - tp), '{0} ×（{1} − {2}）',
        [`${p}:pl:pbt`, `${p}:rate:current:total`, tpId])
      tr.meta(nid, 'rate', tr.get(`${p}:pl:pbt`), `${p}:pl:pbt`, `${c.name}の税引前当期純利益`, r.t_cur - tp,
        `${c.name}の税率 ${fmtFixed(r.t_cur * 100, 2)}% − 親会社の税率 ${fmtFixed(tp * 100, 2)}%`, [`${p}:rate:current:total`, tpId], c.code)
      add('連結子会社との税率差異', nid, c.code, c.name)
    }
  }
  const rateOf = {}
  for (const [, r] of res) rateOf[r.code] = [`${r.p}:rate:current:total`, r.t_cur]
  const jTaxRefs = []
  for (const ln of jl) {
    const jid = _jid(y, ln)
    const tag = ln.rec_item
    if (ln.acct_type === '法人税等' || ln.acct_type === '法人税等調整額') {
      jTaxRefs.push([jid, ln.company || '連結', _jl(ln)])
      if (truthy(tag) && !(tag === '一時差異' || tag === '一時差異（税率差異）')) {
        tr.meta(jid, 'tax', tr.get(jid), jid, `${_jl(ln)} ${ln.account}（借方 − 貸方）`, 1.0,
          '税額のため100%', [], ln.company || '連結')
        add(tag, jid, ln.company || '連結', _jl(ln))
      }
    } else if (ln.acct_type === '損益' && truthy(tag)) {
      const nid = `${jid}:rec`
      if (tag === '一時差異' || tag === '一時差異（税率差異）') {
        const [rid, rate] = rateOf[ln.company] || [tpId, tp]
        tr.add(nid, `連結仕訳 ${ln.row}行目の税率差異`, tr.get(`${jid}:pbt`) * (rate - tp), '{0} ×（{1} − {2}）',
          [`${jid}:pbt`, rid, tpId])
        tr.meta(nid, 'rate', tr.get(`${jid}:pbt`), `${jid}:pbt`, `連結仕訳 ${ln.row}行目 ${ln.category}（一時差異）の利益への影響`,
          rate - tp, `${ln.company}の税率 ${fmtFixed(rate * 100, 2)}% − 親会社の税率 ${fmtFixed(tp * 100, 2)}%`, [rid, tpId], ln.company || '連結')
        add('連結子会社との税率差異', nid, ln.company || '連結', `連結仕訳 ${ln.row}行目`)
      } else {
        tr.add(nid, `連結仕訳 ${ln.row}行目（${tag}）の税効果`, -tr.get(`${jid}:pbt`) * tp, '−{0} × {1}', [`${jid}:pbt`, tpId])
        tr.meta(nid, 'income', -tr.get(`${jid}:pbt`), `${jid}:pbt`, `連結仕訳 ${ln.row}行目 ${ln.account}（益金・損金にならない額）`,
          tp, '親会社の法定実効税率', [tpId], ln.company || '連結')
        add(tag, nid, ln.company || '連結', `連結仕訳 ${ln.row}行目`)
      }
    }
  }
  const actualRefs = [...res.map(([c, r]) => [`${r.p}:tax_total`, c.code, c.name]), ...jTaxRefs]
  const actual = _cell(tr, `${P}:tax_actual`, '法人税等合計（連結）', actualRefs)
  const order = [...STD_REC_ORDER.filter((l) => l in lines), ...Object.keys(lines).filter((l) => !STD_REC_ORDER.includes(l) && l !== 'その他')]
  const outLines = []
  for (const l of order) outLines.push(_cell(tr, `${P}:rec:${l}`, l, lines[l]))
  const knownOther = 'その他' in lines ? _cell(tr, `${P}:rec:その他（内訳あり）`, 'その他（申告書の社外流出など）', lines['その他']) : null
  const explained = [`${P}:rec:base`, ...outLines.map((x) => x.id), ...(knownOther ? [knownOther.id] : [])]
  tr.sum(`${P}:rec:explained`, '説明できた税金費用の合計', explained)
  const resid = tr.addk(`${P}:rec:residual`, 'その他（差額）', actual.value - tr.get(`${P}:rec:explained`), '{0} − {1}',
    [`${P}:tax_actual`, `${P}:rec:explained`], { note: '会社ごとの差額は各社の「税率差異」タブで確認できます' })
  const otherTotal = tr.add(`${P}:rec:other`, 'その他', resid + (knownOther ? knownOther.value : 0),
    knownOther ? '{0} ＋ {1}' : '{0}', [`${P}:rec:residual`, ...(knownOther ? [knownOther.id] : [])])
  const burden = pbt ? actual.value / pbt : null
  tr.addk(`${P}:rec:burden`, '税効果会計適用後の法人税等の負担率', truthy(burden) ? burden : 0,
    pbt ? '{0} ÷ {1}' : '税金等調整前当期純利益が0のため計算できません', [`${P}:tax_actual`, `${P}:pbt`], { unit: 'rate' })
  // 率（％）：各行を四捨五入し、その他で合計を合わせる
  const pct = (v) => (pbt ? pyRound(v / pbt * 100, 2) : null)
  const _det = (cell) => { const d = detailRows(tr, [[cell.id, 1]], pbt); return [d, lineKind(d)] }
  const rows = []
  for (const x of outLines) {
    const [d, k] = _det(x)
    rows.push({ id: x.id, label: x.label, amount: x.value, pct: pct(x.value), by: x.by, detail: d, kind: k,
      pct_id: pctNode(tr, P, x.id, x.label, k, `${P}:pbt`) })
  }
  const totalPct = burden !== null ? pyRound(burden * 100, 2) : null
  const basePct = pyRound(tp * 100, 2)
  let otherPct = null
  if (totalPct !== null) otherPct = pyRound(totalPct - basePct - psum(rows.map((r) => r.pct)), 2)
  const od = knownOther ? detailRows(tr, [[knownOther.id, 1]], pbt) : []
  od.push({ node: `${P}:rec:residual`, label: '差額（法人税等合計 − 説明できた税金の合計。内訳は会社別の税率差異で確認）', company: null,
    kind: 'other', base: null, base_id: null, rate: null, rate_text: '', rate_ids: [],
    tax: resid, pct: pbt ? resid / pbt * 100 : null })
  rows.push({ id: `${P}:rec:other`, label: 'その他', amount: otherTotal, pct: otherPct, by: [], is_other: true,
    pct_id: pctNode(tr, P, `${P}:rec:other`, 'その他', 'other', `${P}:pbt`),
    detail: od, kind: 'other' })
  if (totalPct !== null && Math.abs(otherTotal) > Math.abs(pbt) * 0.01) {
    warnings.push({ company: '連結', text: `税率差異の「その他（差額）」が ${c0(resid)}円（${fmtFixed(resid / pbt * 100, 2)}%）あります。内訳を確認してください` })
  }
  let omit = null
  if (totalPct !== null) omit = Math.abs(totalPct - basePct) <= basePct * fl(pget(group, 'omit_threshold', 0.05))
  return { pbt: `${P}:pbt`, pbt_value: pbt, base_id: tpId, base_pct: basePct, rows,
    actual: `${P}:tax_actual`, burden_id: `${P}:rec:burden`, total_pct: totalPct,
    residual_id: `${P}:rec:residual`, omit_allowed: omit, loss: pbt < 0 }
}
