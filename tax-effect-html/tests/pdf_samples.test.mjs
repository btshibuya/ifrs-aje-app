// 申告書PDFの読み取り（これまでのデモ tax-effect/samples の6つ）：Python 版と同じ値・行名・出典（ページ・列・読み取った文字）になること
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import './nodepdf.mjs'
import { readAll } from '../src/pdf/text.js'
import { extractDemo } from '../src/pdf/extract_demo.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const SAMPLES = path.join(here, '..', '..', 'tax-effect', 'samples')
const want = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'py_extract_samples.json'), 'utf8'))

// 座標（bbox）は pdf.js と pdfplumber で少し違うので比べない（別の試験で位置の近さを確かめる）
const SKIP = new Set(['bbox', 'row_bbox', 'label_bbox'])
function cmp(a, b, p, errs) {
  if (typeof a === 'number' && typeof b === 'number') { if (Math.abs(a - b) > 1e-9) errs.push(`${p}：Python ${a} ／ HTML版 ${b}`); return }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') { if (a !== b) errs.push(`${p}：Python ${JSON.stringify(a)} ／ HTML版 ${JSON.stringify(b)}`); return }
  if (Array.isArray(a)) { if (a.length !== b.length) errs.push(`${p}：件数 ${a.length} ／ ${b.length}`); a.forEach((x, i) => cmp(x, b[i], `${p}[${i}]`, errs)); return }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (SKIP.has(k)) continue
    if (!(k in b)) errs.push(`${p}.${k}：HTML版にありません`); else if (!(k in a)) errs.push(`${p}.${k}：Python版にありません`); else cmp(a[k], b[k], `${p}.${k}`, errs)
  }
}

for (const [file, { fy_end, extraction }] of Object.entries(want)) {
  test(`見本PDFの読み取りが Python 版と同じ：${file}`, async () => {
    const { pages } = await readAll(new Uint8Array(fs.readFileSync(path.join(SAMPLES, file))))
    const got = JSON.parse(JSON.stringify(extractDemo(pages, fy_end)))
    const errs = []
    cmp(extraction, got, 'ext', errs)
    assert.equal(errs.length, 0, errs.slice(0, 30).join('\n'))
    // 出典の座標が pdfplumber とおおむね同じ（3pt 以内）であること
    const pairs = []
    const walk = (a, b) => { if (!a || !b || typeof a !== 'object') return; if (Array.isArray(a)) { a.forEach((x, i) => walk(x, b[i])); return } for (const k of Object.keys(a)) { if (k === 'bbox' && Array.isArray(a[k])) pairs.push([a[k], b[k]]); else walk(a[k], b[k]) } }
    walk(extraction, got)
    const far = pairs.filter(([p, q]) => p.some((v, i) => Math.abs(v - q[i]) > 3))
    assert.ok(far.length === 0, `出典の位置が3pt以上ずれています：${JSON.stringify(far.slice(0, 3))}`)
  })
}
