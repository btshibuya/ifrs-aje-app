// Excel出力の数式を Microsoft Excel で計算し直し、画面（アプリの計算）と一致するかを確かめる
// （Python 版 tax-effect/scripts/check_excel.py と同じ確認を、LibreOffice の代わりにこのパソコンの Excel で行う）
//
//   node scripts/check_excel.mjs
//
// 既定の設定・重要性でまとめる＋端数調整・百万円＋端数調整の3つで、デモデータの Excel を作って確かめる。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import '../tests/nodepdf.mjs'
import '../tests/nodeexcel.mjs'
import { Store } from '../src/app/store.js'
import { loadDemo, sampleName } from '../src/app/demo.js'
import { computeAll } from '../src/engine/consol.js'
import { exportXlsx } from '../src/app/excelio.js'
import { readExcelValues, compareWorkbook } from './excel_compare.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SAMPLES = path.join(here, '..', '..', 'tax-effect', 'samples')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'taxnote-xlsx-'))

async function check(label, settings) {
  const st = new Store()
  await loadDemo(st, async (code, en) => new Uint8Array(fs.readFileSync(path.join(SAMPLES, sampleName(code, en)))))
  if (settings) await st.setKv('group', { ...st.group(), ...settings })
  const state = st.state()
  const calc = computeAll(state)
  const docs = Object.fromEntries(st.docs().map((d) => [d.id, d]))
  const file = path.join(tmp, `注記_${label}.xlsx`)
  fs.writeFileSync(file, await exportXlsx(state, calc, docs))
  const errors = compareWorkbook(readExcelValues(file), calc)
  console.log(errors.length ? `NG（${label}）\n  ` + errors.join('\n  ') : `OK（${label}）：Excel で数式を計算し直した値は、アプリの計算と一致しました`)
  return errors.length ? 1 : 0
}

let rc = 0
rc |= await check('既定', null)
rc |= await check('重要性5%と端数調整', { note_materiality: 0.05, rounding_adjust: true })
rc |= await check('百万円と端数調整', { unit: 'million', rounding_adjust: true })
fs.rmSync(tmp, { recursive: true, force: true })
process.exit(rc)
