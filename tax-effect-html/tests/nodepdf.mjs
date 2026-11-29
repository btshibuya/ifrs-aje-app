// 試験用：Node で pdf.js を使う準備（警告を出さないようにする）
import { createRequire } from 'node:module'
import { setPdfjs } from '../src/pdf/text.js'
const require = createRequire(import.meta.url)
const origWarn = console.warn, origLog = console.log
// pdf.js が Node で「描画の部品がない」と知らせるのを出さない（文字の読み取りには使わない）
console.warn = (...a) => { if (!String(a[0]).includes('polyfill')) origWarn(...a) }
console.log = (...a) => { if (!String(a[0]).includes('polyfill')) origLog(...a) }
const lib = require('pdfjs-dist/legacy/build/pdf.js')
console.warn = origWarn
console.log = origLog
setPdfjs(lib)
export default lib
