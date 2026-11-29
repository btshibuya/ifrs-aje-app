// 単一HTML版だけの機能：会社の当期の期末日を変えると、当期・前期・前々期の事業年度をまとめて変える（A20）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/app/store.js'
import { makeApi } from '../src/app/localapi.js'
import { periodsOf } from '../src/app/periods.js'

test('期末日から事業年度を決める（月末は月末のまま、うるう年も）', () => {
  assert.deepEqual(periodsOf('2027-03-31'), { cur: ['2026-04-01', '2027-03-31'], prior: ['2025-04-01', '2026-03-31'], pp: ['2024-04-01', '2025-03-31'] })
  assert.deepEqual(periodsOf('2025-12-31').cur, ['2025-01-01', '2025-12-31'])
  assert.deepEqual(periodsOf('2028-02-29'), { cur: ['2027-03-01', '2028-02-29'], prior: ['2026-03-01', '2027-02-28'], pp: ['2025-03-01', '2026-02-28'] })
  assert.deepEqual(periodsOf('2027-02-28').prior, ['2025-03-01', '2026-02-28'])
  assert.deepEqual(periodsOf('2026-09-20').cur, ['2025-09-21', '2026-09-20'])
  for (const bad of ['', '2027/03/31', '2027-02-30', '2027-13-01', null]) assert.equal(periodsOf(bad), undefined, String(bad))
})

test('期末日を変えても、入力済みのデータは残り、事業年度だけが変わる', async () => {
  const st = new Store()
  const api = makeApi(st, {})
  await api('POST', '/api/companies', { code: 'S1', name: '架空子会社', preset: 'tokyo_large' })
  const cy = st.getCy('S1', 'cur')
  cy.taxable_income = 12_345_678
  cy.temp = [{ id: 't1', label: '賞与引当金', opening: 100, closing: 200, kind: 'auto', note_item: '', side: 'PL', reversal: 'short', sched: [0, 0, 0, 0, 0] }]
  await st.setCy('S1', 'cur', cy)
  const r = await api('PUT', '/api/companies/S1/period', { cur_end: '2026-12-31' })
  assert.equal(r.changed.length, 2)   // 前々期のデータはないので、当期と前期だけ
  const a = st.getCy('S1', 'cur'), b = st.getCy('S1', 'prior')
  assert.deepEqual([a.fy_start, a.fy_end, b.fy_start, b.fy_end], ['2026-01-01', '2026-12-31', '2025-01-01', '2025-12-31'])
  assert.equal(a.taxable_income, 12_345_678)
  assert.equal(a.temp[0].closing, 200)
  const state = await api('GET', '/api/state')
  assert.equal(state.cy_status.S1.cur.fy_end, '2026-12-31')
  assert.ok(st.audit().some((x) => x.action === 'period'))
  await assert.rejects(api('PUT', '/api/companies/S1/period', { cur_end: '2026-02-30' }), /期末日/)
  await assert.rejects(api('PUT', '/api/companies/NONE/period', { cur_end: '2026-12-31' }), /会社/)
})
