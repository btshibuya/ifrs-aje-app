// 1つのHTMLにまとめる（作るときだけ使う。利用者はできあがった「連結税効果注記ツール.html」を開くだけ）
//
//   npm install   （初回だけ。pdf.js・ExcelJS・esbuild を node_modules に入れる）
//   npm run build （→ 連結税効果注記ツール.html）
//
// 埋め込むもの：画面と計算のプログラム（src。esbuild で1つにつなぐ）、デザイン（note-common の style.css・ロゴ）、
// pdf.js（PDFの読み取りと表示）、ExcelJS（Excel の読み書き）、日本語の文字の対応表（CMap）、
// デモの申告書PDF（tax-effect/samples）、正解の数値（tax-effect/docs/golden。照合のボタン用）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
const R = (...p) => path.join(here, ...p)
const read = (p, enc = 'utf8') => fs.readFileSync(p, enc)
// HTML の中に埋め込むとき、</script や <!-- で埋め込みが途中で終わらないようにする（バックスラッシュ1文字を足す）
const BS = String.fromCharCode(92)
const scriptSafe = (s) => s.replace(/<\/script/gi, '<' + BS + '/script').replace(/<!--/g, '<' + BS + '!--')
const jsonSafe = (o) => JSON.stringify(o).replace(/</g, BS + 'u003c')

const pkg = JSON.parse(read(R('package.json')))
const out = await esbuild.build({ entryPoints: [R('src', 'main.js')], bundle: true, format: 'iife', write: false, charset: 'utf8', target: ['chrome100', 'edge100'], legalComments: 'inline' })
const app = out.outputFiles[0].text

const css = read(R('src', 'ui', 'kit', 'style.css')) + '\n' + read(R('src', 'extra.css'))
const logo = 'data:image/png;base64,' + read(R('src', 'ui', 'kit', 'bt-logo.png'), null).toString('base64')
const samples = {}
for (const f of fs.readdirSync(R('..', 'tax-effect', 'samples'))) if (f.endsWith('.pdf')) samples[f] = read(R('..', 'tax-effect', 'samples', f), null).toString('base64')
const cmaps = {}
for (const f of fs.readdirSync(R('node_modules', 'pdfjs-dist', 'cmaps'))) if (f.endsWith('.bcmap')) cmaps[f.replace(/\.bcmap$/, '')] = read(R('node_modules', 'pdfjs-dist', 'cmaps', f), null).toString('base64')
const golden = {
  input: JSON.parse(read(R('..', 'tax-effect', 'docs', 'golden', 'demo_input_state.json'))),
  expected: JSON.parse(read(R('..', 'tax-effect', 'docs', 'golden', 'demo_expected.json'))),
}
const version = `${pkg.version}（${new Date().toISOString().slice(0, 10)} 作成）`
let html = read(R('src', 'index.html'))
const parts = {
  __CSS__: css, __VERSION__: version,
  __SAMPLES__: jsonSafe(samples), __CMAPS__: jsonSafe(cmaps), __GOLDEN__: jsonSafe(golden),
  __PDFJS__: scriptSafe(read(R('node_modules', 'pdfjs-dist', 'build', 'pdf.min.js'))),
  __PDFWORKER__: scriptSafe(read(R('node_modules', 'pdfjs-dist', 'build', 'pdf.worker.min.js'))),
  __EXCELJS__: scriptSafe(read(R('node_modules', 'exceljs', 'dist', 'exceljs.min.js'))),
  __APP__: scriptSafe(app),
}
html = html.replaceAll('__LOGO__', logo)
for (const [k, v] of Object.entries(parts)) html = html.split(k).join(v)
const dest = R('連結税効果注記ツール.html')
fs.writeFileSync(dest, html, 'utf8')
console.log(`作りました：${dest}（${(Buffer.byteLength(html) / 1024 / 1024).toFixed(1)}MB）`)
