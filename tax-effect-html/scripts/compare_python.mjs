// 全ノード照合：Python 版（tax-effect）と単一HTML版の計算結果を、デモと境界条件の約20通りで突き合わせる
//
//   node scripts/compare_python.mjs [Python の場所]
//
// 1. scripts/python_reference.py を Python で動かし、入力と Python 版の計算結果を一時フォルダに書き出す
// 2. 同じ入力を単一HTML版の計算（src/engine）にかけ、計算結果をまるごと比べる
//    （全ノードの ID・名前・値・式・参照先・出典・単位、会社別の結果、注記。数値は 1e-6 円・相対 1e-9 まで同じとみなす）
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeAll } from '../src/engine/consol.js'
import { rollForward } from '../src/engine/rollover.js'
import { setIdGenerator } from '../src/engine/py.js'
import { Store } from '../src/app/store.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const py = process.argv[2] || process.env.PYTHON || 'python'
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'taxnote-pyref-'))
execFileSync(py, [path.join(here, 'python_reference.py'), out], { stdio: 'inherit' })
const names = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'))

function cmp(a, b, p, errs) {
  if (errs.length > 30) return
  if (typeof a === 'number' && typeof b === 'number') {
    if (!(a === b || Math.abs(a - b) <= Math.max(1e-6, 1e-9 * Math.abs(a)))) errs.push(`${p}：Python ${a} ／ HTML版 ${b}`)
    return
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    if (a !== b) errs.push(`${p}：Python ${JSON.stringify(a)} ／ HTML版 ${JSON.stringify(b)}`)
    return
  }
  if (Array.isArray(a) !== Array.isArray(b)) { errs.push(`${p}：形が違います`); return }
  if (Array.isArray(a)) {
    if (a.length !== b.length) errs.push(`${p}：件数 Python ${a.length} ／ HTML版 ${b.length}`)
    for (let i = 0; i < Math.min(a.length, b.length); i++) cmp(a[i], b[i], `${p}[${i}]`, errs)
    return
  }
  const ka = Object.keys(a), kb = Object.keys(b)
  for (const k of ka) if (!(k in b)) errs.push(`${p}.${k}：HTML版にありません`)
  for (const k of kb) if (!(k in a)) errs.push(`${p}.${k}：Python 版にありません`)
  if (p.endsWith('.trace') && ka.join('\n') !== kb.join('\n')) errs.push(`${p}：ノードの並び順が違います`)
  for (const k of ka) if (k in b) cmp(a[k], b[k], `${p}.${k}`, errs)
}

let ng = 0
for (const name of names) {
  const { state, calc, rolled, messages } = JSON.parse(fs.readFileSync(path.join(out, `${name}.json`), 'utf8'))
  let mine
  const errs = []
  try {
    if (rolled) {
      // 年度の繰越：同じデータを単一HTML版で繰り越し、繰越後のデータ・お知らせ・計算結果を比べる
      let k = 0
      setIdGenerator(() => `r${String(++k).padStart(9, '0')}`)
      const st = new Store()
      await st.setKv('group', state.group); await st.setKv('companies', state.companies)
      await st.setKv('journals', { lines: state.journals, filename: '連結仕訳_デモ.xlsx', errors: [] }); await st.setKv('consol_items', state.consol_items)
      for (const [code, ys] of Object.entries(state.cy)) for (const [y, cy] of Object.entries(ys)) await st.setCy(code, y, cy)
      const msgs = await rollForward(st, '試験')
      setIdGenerator(null)
      cmp(messages, msgs, 'messages', errs)
      cmp(rolled, JSON.parse(JSON.stringify(st.state())), 'state', errs)
      mine = JSON.parse(JSON.stringify(computeAll(st.state())))
    } else mine = JSON.parse(JSON.stringify(computeAll(structuredClone(state))))
    cmp(calc, mine, 'calc', errs)
  } catch (e) { errs.push('HTML版の計算でエラー：' + e.stack) }
  const nodes = Object.keys(calc.trace).length
  if (errs.length) { ng++; console.log(`NG ${name}（ノード ${nodes}）\n  ` + errs.slice(0, 30).join('\n  ')) } else console.log(`OK ${name}（ノード ${nodes}・すべて一致）`)
}
fs.rmSync(out, { recursive: true, force: true })
console.log(ng ? `\n${ng}通りで違いがあります` : `\n${names.length}通りすべて Python 版と一致しました`)
process.exit(ng ? 1 : 0)
