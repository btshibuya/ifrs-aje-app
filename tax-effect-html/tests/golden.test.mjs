// 正解の数値との照合：これまでのデモ（tax-effect/docs/golden/demo_input_state.json）を入れて計算し、
// demo_expected.json と一致すること（金額は1円未満、率は0.000001未満の差まで）。全ノードの式の再計算も確かめる
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeAll } from '../src/engine/consol.js'
import { expected, compareGolden, checkFormulas, checkRefs } from '../src/engine/verify.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const GOLD = path.join(here, '..', '..', 'tax-effect', 'docs', 'golden')
const state = JSON.parse(fs.readFileSync(path.join(GOLD, 'demo_input_state.json'), 'utf8'))
const want = JSON.parse(fs.readFileSync(path.join(GOLD, 'demo_expected.json'), 'utf8'))
const calc = computeAll(state)
const got = expected(state, calc)

for (const section of ['rates', 'gaikei', 'classification', 'notes', 'auto_lines']) {
  test(`正解の数値と一致：${section}`, () => {
    const errs = compareGolden(want[section], got[section], section)
    assert.equal(errs.length, 0, '正解の数値と違います：\n' + errs.slice(0, 40).join('\n'))
  })
}

test('全ノードの参照先が存在する', () => {
  const bad = checkRefs(calc.trace)
  assert.equal(bad.length, 0, JSON.stringify(bad.slice(0, 10)))
})

test('全ノードの式を参照先の値で計算し直すと一致する（check_formulas）', () => {
  const [n, bad] = checkFormulas(calc.trace)
  assert.ok(n > 500, `確かめた式が少なすぎます（${n}）`)
  assert.equal(bad.length, 0, bad.slice(0, 10).map((b) => b.join(' | ')).join('\n'))
})
