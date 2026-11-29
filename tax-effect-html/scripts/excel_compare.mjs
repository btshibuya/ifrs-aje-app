// Excel の値（Microsoft Excel で数式を計算し直したもの）と、アプリの計算結果を照合する（check_excel.py と同じ確認）
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

/** Excel で開いて数式を計算し直し、各シートの値（行の配列）を返す */
export function readExcelValues(file) {
  const out = file + '.json'
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'excel_values.ps1'), file, out], { stdio: 'inherit' })
  return JSON.parse(fs.readFileSync(out, 'utf8').replace(/^﻿/, ''))
}

/** 照合して、違いの一覧を返す（calc：アプリの計算結果） */
export function compareWorkbook(wb, calc) {
  const rowsOf = (name) => (wb[name] || []).map((r) => (Array.isArray(r) ? r : [r]))
  const errors = []
  const T = calc.trace
  // 1) 実効税率：数式で計算した率とアプリの率
  for (const row of rowsOf('実効税率').slice(1)) if (row[0] && row[15] !== '一致') errors.push(`実効税率 ${row[0]} ${row[2]} ${row[3]}：数式 ${row[13]} ≠ アプリ ${row[14]}`)
  // 2) 注記の内訳：Excel の数式（SUMIFS・端数処理・端数調整）の結果が、アプリの表示額と一致
  const labels = {}
  for (const r of rowsOf('注記_内訳').slice(3)) if (r[1]) labels[`${r[0] || ''}|${r[1]}`] = r
  for (const [y, col] of [['prior', 2], ['cur', 3]]) {
    const b = calc.notes[y].breakdown, disp = calc.notes[y].display
    const pairs = [...b.dta_rows.map((x) => [`繰延税金資産|${x.label}`, x.id]), ...b.dtl_rows.map((x) => [`繰延税金負債|${x.label}`, x.id]),
      ['繰延税金資産|税務上の繰越欠損金（注）', b.nol.id], ['|税務上の繰越欠損金に係る評価性引当額（注）', b.va_nol.id],
      ['|将来減算一時差異等の合計に係る評価性引当額', b.va_temp.id], ['|繰延税金資産小計', b.dta_sub], ['|評価性引当額小計', b.va_sub],
      ['|繰延税金資産合計', b.dta_total], ['|繰延税金負債合計', b.dtl_total], ['|繰延税金資産（負債）の純額', b.net]]
    for (const [lab, nid] of pairs) {
      const got = (labels[lab] || [])[col]
      const want = disp[nid].shown
      if (got !== want) errors.push(`内訳 ${y} ${lab}：Excel ${got} ≠ アプリ ${want}`)
    }
  }
  // 3) 税率差異：Excel の合計と法人税等合計の照合
  for (const row of rowsOf('注記_税率差異').slice(3)) {
    if (row[0] === '（確認）法人税等合計') for (const v of [row[2], row[4]]) if (!(v === '一致' || v === null || v === undefined)) errors.push(`税率差異の合計が法人税等合計と一致しません：${JSON.stringify(row)}`)
  }
  // 4) 明細の繰延税金資産（一時差異 × 税率の数式）とアプリの値
  for (const row of rowsOf('明細').slice(1)) {
    const nid = row[13]
    if (nid && String(nid).includes(':pp:')) errors.push(`明細に前々期の行があります：${nid}`)
    if (!nid || !(nid in T) || row[11] === null || row[11] === undefined) continue
    const sign = ((['評価性引当額', '期限別評価性引当額'].includes(row[1]) && !String(nid).startsWith('J:')) || (String(nid).startsWith('J:') && row[1] === '繰延税金負債')) ? -1 : 1
    if (Math.abs(row[11] - sign * T[nid].value) > 0.01) errors.push(`明細 ${nid}：Excel ${row[11]} ≠ アプリ ${T[nid].value}`)
  }
  // 5) 増減分析：数式の「一時差異等の増減」・合計・照合がアプリと一致
  if (wb['注記_増減分析']) {
    for (const row of rowsOf('注記_増減分析').slice(2)) {
      if (row[8] && row[8] in T && (row[4] === null || row[4] === undefined || Math.abs(row[4] - T[row[8]].value) > 0.01)) errors.push(`増減分析 ${row[0]}：Excel ${row[4]} ≠ アプリ ${T[row[8]].value}`)
      if (row[6] === '不一致' || row[3] === '不一致') errors.push(`増減分析 ${row[0]}：照合が不一致`)
    }
  } else errors.push('増減分析のシートがありません')
  // 6) シートの並び（Python 版と同じ7シート）
  const names = Object.keys(wb)
  const wantNames = ['注記_内訳', '注記_繰越期限別', '注記_税率差異', '実効税率', '注記_増減分析', '明細', '計算過程']
  if (names.join('|') !== wantNames.join('|')) errors.push(`シートの並びが違います：${names.join('・')}`)
  return errors
}
