// Web版の計算エンジン（finnote/static/engine/calc.js）を node で動かす：標準入力の状態 → 標準出力に計算結果（JSON）
// tests/test_web_parity.py が Python 版との照合に使う
import { readFileSync } from 'node:fs'
import { computeAll } from '../finnote/static/engine/calc.js'

const state = JSON.parse(readFileSync(0, 'utf8'))
process.stdout.write(JSON.stringify(computeAll(state)))
