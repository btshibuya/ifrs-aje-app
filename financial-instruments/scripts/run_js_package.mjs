// Web版の収集パッケージの読み取り（finnote/static/engine/webapi.js の parsePackage）を node で動かす
// 使い方： node scripts/run_js_package.mjs <xlsxのパス> <ファイル名>   → 標準出力に読み取り結果（JSON）
// tests/test_web_parity.py が PC版（openpyxl で読む package.py）との照合に使う
import { readFileSync } from 'node:fs'
import { parsePackage } from '../finnote/static/engine/webapi.js'

const buf = readFileSync(process.argv[2])
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
process.stdout.write(JSON.stringify(await parsePackage(ab, process.argv[3])))
