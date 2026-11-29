// デモデータ（架空の4社）：申告書PDFを取り込み、手入力の項目を入れる（Python 版 taxnote/demo.py を移したもの）
//
//   P00 東都ホールディングス  親会社・グループ通算（通算親法人）・東京都の超過税率
//   S01 東都精機              グループ通算（通算子法人）・特定欠損金あり・会社区分は分類3
//   S02 西海サービス          通算外・欠損金あり（分類4）・当期から外形標準課税（税率変更の影響あり）
//   S03 Toto America Inc.     在外子会社（単一税率）・申告書PDFなし（手入力）
// 申告書PDFは tax-effect/samples の6つ（このHTMLに埋め込んである）を使う。
import { applyExtraction } from '../engine/ingest.js'
import { DEFAULT_COLUMNS, parseRows } from '../engine/journal.js'
import { newCompany, newCy, newGroup, newId } from '../engine/models.js'
import { autoRates, defaultProfile, shiftYear } from '../engine/taxlaw.js'
import { components } from '../engine/rates.js'
import { classifyRow } from '../engine/masters.js'
import { computeAll } from '../engine/consol.js'
import { pyRound, psum, fl, deepcopy } from '../engine/py.js'
import { extractPdf } from '../pdf/index.js'
import { journalXlsx, readSheetRows } from './excelio.js'

const PRIOR = ['2025-04-01', '2026-03-31']
const CUR = ['2026-04-01', '2027-03-31']

export const COMPANIES = () => [
  newCompany('P00', '東都ホールディングス', { is_parent: true, tsg: true, order: 0 }),
  newCompany('S01', '東都精機', { tsg: true, order: 1 }),
  newCompany('S02', '西海サービス', { order: 2 }),
  newCompany('S03', 'Toto America Inc.', { foreign: true, order: 3 }),
]
// 申告書PDFがある会社・年度と、別表七（一）の欠損金（前々期を作るのに使う）
const RETURNS = {
  'P00|prior': {}, 'P00|cur': {},
  'S01|prior': { nol: [['2020-04-01', '2021-03-31', '青色欠損', 42_000_000, 12_000_000]] },
  'S01|cur': { nol: [['2020-04-01', '2021-03-31', '青色欠損', 30_000_000, 12_000_000]] },
  'S02|prior': { nol: [['2018-04-01', '2019-03-31', '青色欠損', 50_000_000, 0], ['2022-04-01', '2023-03-31', '青色欠損', 40_000_000, 0]] },
  'S02|cur': { nol: [['2018-04-01', '2019-03-31', '青色欠損', 50_000_000, 4_200_000], ['2022-04-01', '2023-03-31', '青色欠損', 40_000_000, 0], ['2025-04-01', '2026-03-31', '青色欠損', 22_200_000, 0]] },
}
const TOKYO = { mode: 'auto', gaikei: true, small_corp: false, jurisdictions: [{ code: 'TOKYO23', ratio: 1.0 }] }
const MANUAL = {
  'P00|prior': { profile: TOKYO, pbt: 1_000_000_000, per_capita: 3_800_000, tax_credits: 22_000_000, history: [640_000_000, 690_000_000, 700_000_000, null], income: Array(5).fill(900_000_000) },
  'P00|cur': { profile: TOKYO, pbt: 1_100_000_000, per_capita: 3_800_000, tax_credits: 25_000_000, history: [690_000_000, 700_000_000, 760_000_000, null], income: Array(5).fill(950_000_000) },
  'S01|prior': { profile: TOKYO, pbt: 75_000_000, per_capita: 1_200_000, history: [60_000_000, 25_000_000, 64_000_000, null], income: Array(5).fill(30_000_000) },
  'S01|cur': { profile: TOKYO, pbt: 60_000_000, per_capita: 1_200_000, history: [25_000_000, 64_000_000, 70_000_000, null], income: [30_000_000, 30_000_000, 25_000_000, 25_000_000, 25_000_000], sched: { 減損損失: Array(5).fill(4_000_000) } },
  'S02|prior': { profile: { mode: 'auto', gaikei: false, small_corp: true, reduced_ent: true, jurisdictions: [{ code: 'STD', ratio: 1.0 }] }, large: false,
    pbt: -20_000_000, per_capita: 290_000, history: [-40_000_000, 5_000_000, 8_000_000, null], income: [10_000_000, 0, 0, 0, 0] },
  'S02|cur': { profile: { mode: 'auto', gaikei: true, small_corp: false, jurisdictions: [{ code: 'STD', ratio: 0.7 }, { code: 'TOKYO23', ratio: 0.3 }] }, large: true,
    pbt: 12_000_000, per_capita: 290_000, history: [5_000_000, 8_000_000, -22_200_000, null], income: [12_000_000, 0, 0, 0, 0] },
}
const S03_TEMP = {
  prior: [['未払賞与（Accrued bonus）', 18_000_000, 20_000_000, 'short'], ['減価償却（税務上の加速償却）', -26_000_000, -30_000_000, 'long']],
  cur: [['未払賞与（Accrued bonus）', 20_000_000, 22_000_000, 'short'], ['減価償却（税務上の加速償却）', -30_000_000, -35_000_000, 'long']],
}

/** 連結仕訳（暫定レイアウト）のデモ。未実現利益・子会社の留保利益の税効果は「連結特有の項目」で自動計算する */
export function journalRows() {
  const h = Object.values(DEFAULT_COLUMNS)
  const r = []
  const add = (...a) => r.push(a)
  for (const [y, [op, cur, , , gw, eq, div]] of Object.entries({
    前期: [20_000_000, 28_000_000, 0.3062, 0.3152, 30_000_000, 9_000_000, 35_000_000, 2_400_000],
    当期: [28_000_000, 50_000_000, 0.3152, 0.3152, 30_000_000, 12_000_000, 40_000_000, 3_000_000],
  })) {
    add(y, '1', '未実現利益の消去（開始）', 'S01', '利益剰余金', '貸借', op, 0, '', '', '前期末の棚卸資産に含まれる未実現利益')
    add(y, '1', '未実現利益の消去（開始）', 'S01', '棚卸資産', '貸借', 0, op, '', '', '')
    add(y, '3', '未実現利益の実現', 'S01', '棚卸資産', '貸借', op, 0, '', '', '')
    add(y, '3', '未実現利益の実現', 'S01', '売上原価', '損益', 0, op, '', '一時差異', '')
    add(y, '5', '未実現利益の消去', 'S01', '売上原価', '損益', cur, 0, '', '一時差異', '期末の棚卸資産に含まれる未実現利益')
    add(y, '5', '未実現利益の消去', 'S01', '棚卸資産', '貸借', 0, cur, '', '', '')
    add(y, '7', 'のれんの償却', 'P00', 'のれん償却額', '損益', gw, 0, '', 'のれん償却額', '')
    add(y, '7', 'のれんの償却', 'P00', 'のれん', '貸借', 0, gw, '', '', '')
    add(y, '8', '持分法', 'P00', '投資有価証券', '貸借', eq, 0, '', '', '')
    add(y, '8', '持分法', 'P00', '持分法による投資利益', '損益', 0, eq, '', '持分法による投資損益', '')
    add(y, '9', '配当金の消去', 'P00', '受取配当金', '損益', div, 0, '', '受取配当金の連結消去', 'S01からの配当')
    add(y, '9', '配当金の消去', 'P00', '利益剰余金', '貸借', 0, div, '', '', '')
  }
  return [h, ...r]
}

export const CONSOL_ITEMS = () => ({
  unrealized: [{ id: 'u1', seller: 'S01', buyer: 'P00', label: '棚卸資産（S01 → P00 の販売）', amounts: { pp: 20_000_000, prior: 28_000_000, cur: 50_000_000 } }],
  retained: [{ id: 'r1', company: 'S03', label: 'Toto America の留保利益（配当で回収する見込み）', dividend: { pp: 260_000_000, prior: 400_000_000, cur: 600_000_000 }, exclusion: 0.95, withholding: 0.0 }],
})

export const sampleName = (code, en) => `${code}_${en.slice(0, 4)}${en.slice(5, 7)}_法人税・地方税申告書（デモ）.pdf`

function applyManual(cy, m, code) {
  cy.profile = { ...defaultProfile(), ...deepcopy(m.profile) }
  if ('large' in m) cy.large = m.large
  cy.pl.pbt = m.pbt
  // 均等割・税額控除は申告書から取り込む。取り込めなかったときだけ手入力の値
  if (!('pl.per_capita' in cy.src)) cy.pl.per_capita = m.per_capita
  if (!('pl.tax_credits' in cy.src)) cy.pl.tax_credits = m.tax_credits ?? 0
  if (code === 'S01') for (const n of cy.nol) n.specific = true   // 通算制度の開始前の欠損金（特定欠損金）
  if (m.opening) cy.opening = m.opening
  const hist = cy.classification.history
  m.history.forEach((v, k) => { if (v !== null && v !== undefined) hist[k].income = v })
  cy.recover.income = m.income
  if (m.income_nat) cy.recover.income_nat = m.income_nat
  for (const row of cy.temp) {
    if (row.label in (m.sched || {})) { row.reversal = 'scheduled'; row.sched = m.sched[row.label] }
  }
}

/** デモデータを入れる（既存のデータは消す）。sample(code, fyEnd) → 申告書PDFのバイト列 */
export async function loadDemo(store, sample) {
  await store.reset()
  const group = newGroup()
  group.name = '東都グループ（デモ）'
  group.tsg_class = { pp: 2, prior: 2, cur: 2 }
  await store.setKv('group', group, 'デモ')
  const cos = COMPANIES()
  await store.setKv('companies', cos, 'デモ')
  const msgs = []
  for (const co of cos) {
    for (const [year, [st, en]] of [['prior', PRIOR], ['cur', CUR]]) {
      const cy = newCy(st, en, 'tokyo_large')
      const key = `${co.code}|${year}`
      if (key in RETURNS) {
        const pdf = await sample(co.code, en)
        const ext = await extractPdf(pdf, en)
        const docId = await store.addDoc(co.code, year, `${co.code}_${en.slice(0, 4)}${en.slice(5, 7)}_法人税申告書.pdf`, pdf, 'return', ext)
        msgs.push(...applyExtraction(cy, docId, ext).map((m) => `${co.code} ${year}: ` + m))
      }
      if (key in MANUAL) applyManual(cy, MANUAL[key], co.code)
      if (co.code === 'S03') {
        cy.profile.mode = 'manual'
        const f = { flat: 0.2584 }
        cy.rates = { current: { ...f }, near: { ...f }, far: { ...f }, old: {} }
        Object.assign(cy.pl, { pbt: year === 'cur' ? 80_000_000 : 70_000_000, per_capita: 0 })
        cy.temp = S03_TEMP[year].map(([l, o, c, rv]) => ({ id: newId(), label: l, opening: o, closing: c, kind: 'auto', note_item: '', side: 'PL', reversal: rv, sched: [0, 0, 0, 0, 0] }))
        cy.taxable_income = year === 'cur' ? 75_000_000 : 66_000_000
        cy.classification.override = 1
        cy.classification.override_reason = '現地の課税所得が継続して十分に生じている（現地監査人と協議済み）'
      }
      await store.setCy(co.code, year, cy, 'デモ', 'create')
    }
  }

  // デモの数字づくり（税引前利益・当期税額・前々期）
  for (const co of cos) {
    for (const year of ['prior', 'cur']) {
      const cy = store.getCy(co.code, year)
      let t
      if ((cy.profile || {}).mode === 'auto' && co.code !== 'S03') t = components(autoRates(cy.profile, cy.fy_start, cy.fy_end, fl(cy.taxable_income))[0]).total
      else t = components(cy.rates.current).total
      if (co.code !== 'S03') {
        const perm = psum(cy.perm.map((p) => p.amount * (p.kind === 'ded' ? -1 : 1)))
        const dtemp = psum(cy.temp.filter((r) => classifyRow(r.label, r.closing).kind !== 'exclude').map((r) => fl(r.closing) - fl(r.opening)))
        cy.pl.pbt = pyRound(cy.taxable_income + fl(cy.nol_deduction) - perm - dtemp + 2_000_000)
      }
      const base = Math.max(fl(cy.taxable_income), 0)
      cy.pl.current_tax = pyRound(base * t + cy.pl.per_capita - cy.pl.tax_credits)
      if (year === 'prior') {
        // 前々期（期首残高の計算用）：前期の別表五の期首①・欠損金の控除未済額から作る
        const syn = deepcopy(cy)
        syn.fy_start = shiftYear(cy.fy_start, -1); syn.fy_end = shiftYear(cy.fy_end, -1)
        syn.temp = syn.temp.map((r) => ({ ...r, id: newId(), closing: r.opening || 0, opening: null }))
        const d = RETURNS[`${co.code}|${year}`] || {}
        syn.nol = (d.nol || []).map(([st, en, , a]) => ({ id: newId(), vintage_start: st, vintage_end: en, amount: a }))
        syn.src = Object.fromEntries(syn.temp.map((r) => [`temp.${r.id}.closing`, { type: 'manual', note: 'デモ：前期の別表五（一）の期首①から作成' }]))
        syn.perm = []; syn.taxable_income = 0; syn.nol_deduction = 0
        syn.pl = { pbt: 0, current_tax: 0, booked_deferred: null, per_capita: 0, tax_credits: 0 }
        syn.status = { pdf: false, reviewed: true }
        await store.setCy(co.code, 'pp', syn, 'デモ', 'create')
      }
      await store.setCy(co.code, year, cy, 'デモ')
    }
  }
  const jx = await journalXlsx(journalRows())
  const { rows, sheet } = await readSheetRows(jx)
  const parsed = parseRows(rows, sheet)
  const docId = await store.addDoc('', '', '連結仕訳_デモ.xlsx', jx, 'journal', null)
  for (const ln of parsed.lines) { ln.file = '連結仕訳_デモ.xlsx'; ln.doc = docId; ln.sheet = parsed.sheet }
  await store.setKv('journals', { doc: docId, filename: '連結仕訳_デモ.xlsx', lines: parsed.lines, errors: parsed.errors }, 'デモ')
  await store.setKv('consol_items', CONSOL_ITEMS(), 'デモ')

  // 会社の法人税等調整額（計上額）は計算結果と同じにしておく（S02 の当期だけ差を残して確認の例にする）
  const res = computeAll(store.state()).results
  for (const co of cos) {
    for (const year of ['prior', 'cur']) {
      const r = res[co.code][year]
      const cy = store.getCy(co.code, year)
      if (r && r.deferred_id && r.deferred_id.endsWith(':deferred')) {
        cy.pl.booked_deferred = pyRound(r.totals.deferred) + (co.code === 'S02' && year === 'cur' ? 150_000 : 0)
        await store.setCy(co.code, year, cy, 'デモ')
      }
    }
  }
  return msgs
}
