// 年度の繰越：当期 → 前期 → 前々期 → 保管（arch:<期末日>）に移し、新しい当期を作る（Python 版 taxnote/rollover.py を移したもの）
//
// 新しい当期は前期（＝繰越前の当期）から作る。
//   引き継ぐ：一時差異の行（期首 ＝ 前期の期末。期末は空欄）・注記項目・解消区分、繰越欠損金（申告書の取込みで置き換わる）、
//             税率の前提、手入力の税率（当期 ← 翌期、翌期 ← 翌々期以降）、会社区分の判定の前提、課税所得の見積額（1年ずつ前へ）
//   引き継がない：損益の金額、別表四の金額、会社区分の上書き、確認済みの印
import { newId } from './models.js'
import { shiftYear } from './taxlaw.js'
import { deepcopy, fl, truthy, blank } from './py.js'

export function nextCy(prev) {
  const cy = deepcopy(prev)
  cy.fy_start = shiftYear(prev.fy_start, 1)
  cy.fy_end = shiftYear(prev.fy_end, 1)
  const r = cy.rates || {}
  cy.rates = { current: deepcopy(r.near || {}), near: deepcopy(r.far || {}), far: deepcopy(r.far || {}), old: {} }
  cy.rates_old_auto = true
  const srcOld = prev.src || {}
  const src = {}
  const rows = []
  for (const row of (prev.temp || [])) {
    const sched = truthy(row.sched) ? [...row.sched] : [0, 0, 0, 0, 0]
    const nr = { ...deepcopy(row), id: newId(), opening: row.closing ?? null, closing: null, sched: [...sched.slice(1), 0] }
    src[`temp.${nr.id}.opening`] = { type: 'carry', note: `${prev.fy_end} の期末④を繰越`, from: srcOld[`temp.${row.id}.closing`] ?? null }
    rows.push(nr)
  }
  cy.temp = rows
  const nols = []
  for (const n of (prev.nol || [])) {
    const nn = { ...deepcopy(n), id: newId() }
    src[`nol.${nn.id}.amount`] = { type: 'carry', note: `${prev.fy_end} 末の翌期繰越額を繰越（当期の申告書の取込みで置き換わる）` }
    for (const f of ['amount_inh', 'amount_ent']) {
      if (!blank(n[f])) src[`nol.${nn.id}.${f}`] = { type: 'carry', note: `${prev.fy_end} 末の繰越額を繰越（当期の地方税の申告書の取込みで置き換わる）` }
    }
    nols.push(nn)
  }
  cy.nol = nols
  cy.perm = []
  cy.pl = { pbt: 0, current_tax: 0, booked_deferred: null, per_capita: 0, tax_credits: 0 }
  cy.taxable_income = 0
  cy.nol_deduction = 0
  const c = cy.classification || {}
  const h = [...(truthy(c.history) ? c.history : [{}, {}, {}, {}]), {}, {}, {}, {}]
  const curIncome = fl(prev.taxable_income) + fl(prev.nol_deduction)
  c.history = [h[1], h[2], { ...h[3], income: curIncome }, { income: 0, temporary: 0 }]
  c.override = null
  c.override_reason = ''
  cy.classification = c
  const rec = cy.recover || {}
  for (const k of ['income', 'income_nat']) {
    if (truthy(rec[k])) rec[k] = [...rec[k].slice(1), rec[k][rec[k].length - 1]]
  }
  cy.opening = { net_dta_pl: null, va: null }
  cy.src = src
  cy.status = { pdf: false, reviewed: false, carried_from: prev.fy_end }
  return cy
}

/** 年度を繰り越す（store：ブラウザの中の保存。Python 版の Store と同じ使い方） */
export async function rollForward(store, who = '') {
  const msgs = []
  const gr = store.group()
  const archKeys = {}
  for (const co of store.companies()) {
    const code = co.code
    const cur = store.getCy(code, 'cur'), prior = store.getCy(code, 'prior'), pp = store.getCy(code, 'pp')
    if (!cur) continue
    if (pp) {
      archKeys[code] = `arch:${pp.fy_end}`
      await store.setCy(code, archKeys[code], pp, who, 'archive')
    }
    if (prior) await store.setCy(code, 'pp', prior, who, 'roll')
    await store.setCy(code, 'prior', cur, who, 'roll')
    await store.setCy(code, 'cur', nextCy(cur), who, 'roll_new')
    msgs.push(`${code}：${cur.fy_end} 期を前期にし、${shiftYear(cur.fy_end, 1)} 期を作りました`)
  }
  await store.remapDocYears({ pp: 'arch', prior: 'pp', cur: 'prior' }, archKeys)
  const j = store.getKv('journals') || {}
  const lines = (j.lines || []).filter((ln) => ln.year === 'cur').map((ln) => ({ ...ln, year: 'prior' }))
  await store.setKv('journals_archive', j, who)
  await store.setKv('journals', { ...j, lines, errors: [], filename: (j.filename || '') + '（前期分）' }, who)
  // 連結特有の項目：年度ごとの金額を1年ずらす（当期は空欄）
  const ci = store.getKv('consol_items')
  if (truthy(ci)) {
    for (const row of (ci.unrealized || [])) {
      const a = row.amounts || {}
      row.amounts = { pp: a.prior ?? null, prior: a.cur ?? null, cur: null }
    }
    for (const row of (ci.retained || [])) {
      const a = row.dividend || {}
      row.dividend = { pp: a.prior ?? null, prior: a.cur ?? null, cur: null }
    }
    await store.setKv('consol_items', ci, who)
  }
  const pn = gr.period_names || {}
  const cos = store.companies()
  const curEnd = cos.length ? (store.getCy(cos[0].code, 'cur') || {}).fy_end : null
  gr.period_names = { prior: pn.cur ?? '', cur: curEnd ? `${curEnd.slice(0, 4)}年${parseInt(curEnd.slice(5, 7), 10)}月期` : '' }
  const tc = gr.tsg_class || {}
  gr.tsg_class = { pp: tc.prior ?? null, prior: tc.cur ?? null, cur: tc.cur ?? null }
  await store.setKv('group', gr, who)
  return msgs
}
