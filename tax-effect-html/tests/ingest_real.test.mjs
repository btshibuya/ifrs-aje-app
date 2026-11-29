// 実物の配置の申告書の取込み（国税と地方税が別々の PDF のとき）で、データが消えない・古い値が残らないこと
// （2026年11月のレビューで見つかった不具合の再発防止。デモ様式の取込みは demo_pipeline.test.mjs で Python 版と照合）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyExtraction } from '../src/engine/ingest.js'
import { newCy } from '../src/engine/models.js'

const src = (page, text) => ({ type: 'pdf', form: '試験', page, bbox: [0, 0, 1, 1], row_bbox: [0, 0, 1, 1], row_label: '', column: '', text })
const val = (field, label, value, page = 1) => ({ field, label, value, text: String(value), src: src(page, String(value)) })
// 国税の PDF（別表五（一）・五（二）。期首の欄は opening があればその値、なければ空欄）
const national = (opening) => ({
  layout: 'real', forms: [{ form: 'beppyo5_1' }, { form: 'beppyo5_2' }], perm: [], nol: [], kintou: [], nol_ent: [], nol_inh: [],
  temp: [{ label: '賞与引当金', opening: val('temp.opening', '賞与引当金', 100), closing: val('temp.closing', '賞与引当金', 120) }],
  enterprise_tax_opening: opening === undefined ? null : val('enterprise_tax_opening', '期首', opening, 6),
  enterprise_tax_opening_checked: true,
})
// 地方税の PDF（第六号様式・第二十号様式）
const local = (ent, kintou = [['大阪府知事', '第六号様式', 50_000], ['大阪市長', '第二十号様式', 150_000]]) => ({
  layout: 'real', forms: [{ form: 'local6' }, { form: 'local20' }], perm: [], temp: [], nol: [], nol_ent: [], nol_inh: [],
  enterprise_tax: ent === null ? null : val('enterprise_tax', '未払事業税', ent, 15),
  kintou: kintou.map(([a, f, v], i) => ({ ...val('per_capita', `${a} 均等割額（${f}）`, v, 15 + i), form: f, authority: a, tax: f === '第六号様式' ? '道府県民税' : '市町村民税' })),
  per_capita: { ...val('per_capita', '住民税均等割', kintou.reduce((s, x) => s + x[2], 0), 15) },
})
const ent = (cy) => cy.temp.find((t) => t.label === '未払事業税')

test('地方税 → 国税（期首が空欄）の順でも、未払事業税の期末が消えない', () => {
  const cy = newCy('2025-04-01', '2026-03-31')
  applyExtraction(cy, 1, local(10_898_400))
  applyExtraction(cy, 2, national())
  assert.equal(ent(cy).closing, 10_898_400)
  assert.equal(ent(cy).opening, null)
  assert.equal(cy.temp.find((t) => t.label === '賞与引当金').closing, 120)
})

test('国税（期首あり）→ 地方税 → 国税の取込み直しでも、期首・期末が残る', () => {
  const cy = newCy('2025-04-01', '2026-03-31')
  applyExtraction(cy, 1, national(26_390_000))
  applyExtraction(cy, 2, local(29_022_900))
  applyExtraction(cy, 3, national(26_390_000))
  assert.deepEqual([ent(cy).opening, ent(cy).closing], [26_390_000, 29_022_900])
  assert.equal(cy.src[`temp.${ent(cy).id}.closing`].doc, 2)
  assert.equal(cy.src[`temp.${ent(cy).id}.opening`].doc, 3)
})

test('手で入れた未払事業税の期末は、国税の PDF の取込みで消えない', () => {
  const cy = newCy('2025-04-01', '2026-03-31')
  cy.temp.push({ id: 'm1', label: '未払事業税', opening: null, closing: 5_000_000, kind: 'deductible', note_item: '', side: 'PL', reversal: 'short', sched: [0, 0, 0, 0, 0] })
  applyExtraction(cy, 1, national(3_000_000))
  assert.deepEqual([ent(cy).opening, ent(cy).closing], [3_000_000, 5_000_000])
  assert.equal(cy.temp.filter((t) => t.label === '未払事業税').length, 1)
})

test('地方税の PDF を取り込み直して事業税が0円なら、期末も0円になる（前の値が残らない）', () => {
  const cy = newCy('2025-04-01', '2026-03-31')
  applyExtraction(cy, 1, local(29_022_900))
  applyExtraction(cy, 2, local(0))
  assert.equal(ent(cy).closing, 0)
})

test('均等割は提出先ごとに置き換え、別の PDF の自治体・提出先が読めない行は残す', () => {
  const cy = newCy('2025-04-01', '2026-03-31')
  applyExtraction(cy, 1, local(null, [['埼玉県知事', '第六号様式', 130_000], ['', '第二十号様式', 400_000]]))
  applyExtraction(cy, 2, local(null, [['千葉県知事', '第六号様式', 130_000], ['', '第二十号様式', 400_000]]))
  assert.equal(cy.per_capita_items.length, 4)
  assert.equal(cy.pl.per_capita, 1_060_000)
  applyExtraction(cy, 3, local(null, [['埼玉県知事', '第六号様式', 140_000]]))   // 同じ提出先は置き換え
  assert.equal(cy.per_capita_items.filter((x) => x.authority === '埼玉県知事').length, 1)
  assert.equal(cy.pl.per_capita, 1_070_000)
})

test('別表七（一）は、欠損金0件と確かめられたときだけ繰越の行を消す（読み取りに失敗したら残す）', () => {
  const base = () => {
    const cy = newCy('2025-04-01', '2026-03-31')
    cy.nol = [{ id: 'n1', vintage_start: '2020-04-01', vintage_end: '2021-03-31', kind: '青色欠損', amount: 12_000_000, amount_inh: null, amount_ent: null, specific: false }]
    cy.src['nol.n1.amount'] = { type: 'carry' }
    return cy
  }
  const b7 = (extra) => ({ layout: 'real', forms: [{ form: 'beppyo7_1' }], perm: [], temp: [], nol: [], kintou: [], nol_ent: [], nol_inh: [], ...extra })
  const failed = base()
  applyExtraction(failed, 1, b7({}))
  assert.equal(failed.nol.length, 1)
  const zero = base()
  applyExtraction(zero, 1, b7({ nol_zero_confirmed: true }))
  assert.equal(zero.nol.length, 0)
})

test('同じ PDF を取り込み直しても、提出先が読めない均等割は二重にならない', () => {
  const cy = newCy('2025-04-01', '2026-03-31')
  const ext = local(null, [['', '第二十号様式', 400_000]])
  applyExtraction(cy, 1, ext, 'sha-A')
  applyExtraction(cy, 2, ext, 'sha-A')   // 同じ原本（ハッシュ値が同じ）を、別の文書番号で取り込み直し
  assert.equal(cy.per_capita_items.length, 1)
  applyExtraction(cy, 3, ext, 'sha-B')   // 別の PDF は別の行
  assert.equal(cy.per_capita_items.length, 2)
})

test('別表五（一）に「未払事業税」の行がある会社では、その行を使い、第六号様式の事業税で二重にしない', () => {
  const cy = newCy('2025-04-01', '2026-03-31')
  const nat = national(1_000_000)
  nat.temp.push({ label: '未払事業税', opening: val('temp.opening', '未払事業税', 800), closing: { ...val('temp.closing', '未払事業税', 900), src: { ...src(5, '900'), form: '別表五（一）' } } })
  applyExtraction(cy, 1, { ...nat, enterprise_tax: val('enterprise_tax', '未払事業税', 10_000, 15) })
  assert.equal(cy.temp.filter((t) => t.label === '未払事業税').length, 1)
  assert.equal(ent(cy).closing, 900)
  applyExtraction(cy, 2, local(10_898_400))   // 地方税の PDF だけを取り込んでも、別表五（一）の値を上書きしない
  assert.equal(cy.temp.filter((t) => t.label === '未払事業税').length, 1)
  assert.equal(ent(cy).closing, 900)
})
