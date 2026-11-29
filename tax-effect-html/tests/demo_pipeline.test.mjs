// デモデータの取込み（見本PDFの読み取り → 反映 → 手入力 → 連結仕訳のExcel → 計算）が、正解の数値と一致すること
// （Python 版の「デモデータを入れる」と同じ流れを、単一HTML版の部品だけで行う）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import './nodepdf.mjs'
import './nodeexcel.mjs'
import { Store } from '../src/app/store.js'
import { loadDemo, sampleName } from '../src/app/demo.js'
import { computeAll } from '../src/engine/consol.js'
import { expected, compareGolden, checkFormulas } from '../src/engine/verify.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const SAMPLES = path.join(here, '..', '..', 'tax-effect', 'samples')
const GOLD = path.join(here, '..', '..', 'tax-effect', 'docs', 'golden')
const want = JSON.parse(fs.readFileSync(path.join(GOLD, 'demo_expected.json'), 'utf8'))
const goldState = JSON.parse(fs.readFileSync(path.join(GOLD, 'demo_input_state.json'), 'utf8'))

test('デモデータを入れて計算すると、正解の数値と一致する', async () => {
  const st = new Store()
  await loadDemo(st, async (code, en) => new Uint8Array(fs.readFileSync(path.join(SAMPLES, sampleName(code, en)))))
  const state = st.state()
  const calc = computeAll(state)
  const got = expected(state, calc)
  const errs = []
  for (const s of ['rates', 'gaikei', 'classification', 'notes', 'auto_lines']) compareGolden(want[s], got[s], s, errs)
  assert.equal(errs.length, 0, errs.slice(0, 30).join('\n'))
  const [n, bad] = checkFormulas(calc.trace)
  assert.ok(n > 500 && bad.length === 0)
  // 入力のデータも Python 版のデモ（demo_input_state.json）と同じ（ID と出典の座標を除く）
  // 正解データは項目名を並べ替えて保存しているので、並び順をそろえてから比べる
  const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v)
  const strip = (s) => JSON.stringify(sortKeys(s === undefined ? null : s), (k, v) => (['id', 'bbox', 'row_bbox', 'label_bbox'].includes(k) ? undefined : v))
  for (const code of Object.keys(goldState.cy)) {
    for (const y of Object.keys(goldState.cy[code])) {
      const a = goldState.cy[code][y], b = state.cy[code][y]
      for (const key of ['taxable_income', 'nol_deduction', 'pl', 'profile', 'classification', 'recover', 'opening', 'fy_start', 'fy_end', 'rates', 'large']) {
        assert.equal(strip(b[key]), strip(a[key]), `${code} ${y} ${key}`)
      }
      const rowsOf = (x, k) => (x[k] || []).map((r) => strip({ ...r, id: undefined }))
      for (const k of ['temp', 'perm', 'nol', 'per_capita_items']) assert.deepEqual(rowsOf(b, k), rowsOf(a, k), `${code} ${y} ${k}`)
    }
  }
})
