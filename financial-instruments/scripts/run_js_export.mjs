// 単一HTML版の Excel 出力（finnote/static/engine/export.js・package_out.js）を node で動かす
// 標準入力：作業の一覧（JSON）
//   { kind: "export", state, out }                         … 数式つきの Excel 出力（計算は engine/calc.js）
//   { kind: "package", state, code, year, blank, out }     … 収集パッケージの出力（blank：金額を空欄にした様式）
//   { kind: "zip", files: [{ name, path }], out }          … ZIP にまとめる（日本語のファイル名）
//   { kind: "format", values, out }                       … 金額の文字（Python の f"{x:,.2f}"・f"{x:,.0f}" と同じか）を JSON で書く
// tests/test_web_export.py・scripts/check_excel.py が PC版（openpyxl）の出力との照合に使う
import { readFileSync, writeFileSync } from 'node:fs'
import { computeAll, f2, f0 } from '../finnote/static/engine/calc.js'
import { exportXlsx } from '../finnote/static/engine/export.js'
import { exportPackage, blankCy } from '../finnote/static/engine/package_out.js'
import { zip } from '../finnote/static/engine/xlsxwrite.js'
import { NEW_GROUP } from '../finnote/static/engine/masters.js'

const jobs = JSON.parse(readFileSync(0, 'utf8'))
for (const job of jobs) {
  let bytes
  if (job.kind === 'export') bytes = await exportXlsx(job.state, computeAll(job.state))
  else if (job.kind === 'package') {
    const st = job.state
    const co = st.companies.find((c) => c.code === job.code)
    let cy = st.cy[job.code][job.year]
    if (job.blank) cy = blankCy(cy, co)
    bytes = await exportPackage(co, job.year, cy, { ...NEW_GROUP, ...st.group }, st.companies.map((c) => c.code))
  } else if (job.kind === 'zip') bytes = await zip(job.files.map((f) => ({ name: f.name, data: new Uint8Array(readFileSync(f.path)) })))
  else if (job.kind === 'format') bytes = JSON.stringify(job.values.map((x) => [f2(x), f0(x)]))
  else throw new Error('作業の種類が分かりません：' + job.kind)
  writeFileSync(job.out, bytes)
}
