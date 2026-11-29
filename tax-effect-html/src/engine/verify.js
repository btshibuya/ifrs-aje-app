// 検証のしくみ（Python 版 notekit/testing.py と tax-effect/scripts/export_golden.py・tests/test_golden.py を移したもの）
//
//   checkRefs(nodes)      ：参照先のノードがすべて存在すること
//   checkFormulas(nodes)  ：式の {k} に参照先の値を入れ、＋−×÷（）と「× 100%」だけになる式は計算し直して値と一致すること
//   expected(state, calc) ：正解の数値（demo_expected.json）と同じ形に、計算結果の主な数値を取り出す
//   compareGolden(want, have)：正解の数値と照合する（金額は1円未満、率は0.000001未満の差まで一致とみなす）
import { pyRound } from './py.js'

export function checkRefs(nodes) {
  const out = []
  for (const [k, n] of Object.entries(nodes)) for (const r of n.refs) if (!(r in nodes)) out.push([k, r])
  return out
}

/** Python の repr(float) と同じ文字（式に値を入れるときに使う） */
function reprNum(v) {
  if (Number.isInteger(v) && Math.abs(v) < 1e16) return String(v)
  return String(v)
}

/** 数字と演算子だけの式を計算する（eval を使わない小さな計算機） */
function evalArith(expr) {
  let i = 0
  const s = expr.replace(/\s+/g, '')
  const peek = () => s[i]
  function num() {
    const m = /^[0-9]*\.?[0-9]+(e[+-]?[0-9]+)?/i.exec(s.slice(i)) || /^[0-9]+\.?(e[+-]?[0-9]+)?/i.exec(s.slice(i))
    if (!m) throw new Error('数値がありません')
    i += m[0].length
    return Number(m[0])
  }
  function factor() {
    const c = peek()
    if (c === '+') { i++; return factor() }
    if (c === '-') { i++; return -factor() }
    if (c === '(') { i++; const v = expr0(); if (peek() !== ')') throw new Error('かっこが閉じていません'); i++; return v }
    return num()
  }
  function term() {
    let v = factor()
    while (peek() === '*' || peek() === '/') { const op = s[i++]; const w = factor(); v = op === '*' ? v * w : v / w }
    return v
  }
  function expr0() {
    let v = term()
    while (peek() === '+' || peek() === '-') { const op = s[i++]; const w = term(); v = op === '+' ? v + w : v - w }
    return v
  }
  const v = expr0()
  if (i !== s.length) throw new Error('式の終わりに余分な文字があります')
  return v
}

/** [確かめた式の数, 合わなかった式のリスト] */
export function checkFormulas(nodes, rel = 1e-9, abs_ = 1e-6) {
  let checked = 0
  const bad = []
  for (const n of Object.values(nodes)) {
    const f = n.formula || ''
    if (!n.refs.length || !f) continue
    let expr = f
    for (let k = n.refs.length - 1; k >= 0; k--) expr = expr.replaceAll(`{${k}}`, `(${reprNum(nodes[n.refs[k]].value)})`)
    expr = expr.replaceAll('× 100%', '* 1').replaceAll('＋', '+').replaceAll('−', '-').replaceAll('×', '*')
      .replaceAll('÷', '/').replaceAll('（', '(').replaceAll('）', ')')
    if (!/^[0-9.+\-*/() e]+$/.test(expr)) continue
    let v
    try { v = evalArith(expr) } catch { continue }
    if (!Number.isFinite(v)) continue
    if (Math.abs(v - n.value) > Math.max(abs_, rel * Math.abs(v))) bad.push([n.id, f, expr, v, n.value])
    checked += 1
  }
  return [checked, bad]
}

const r6 = (v) => (v === null || v === undefined ? null : pyRound(Number(v), 6))

/** 正解の数値（demo_expected.json）と同じ形に取り出す（export_golden.expected を移したもの） */
export function expected(state, calc) {
  const T = calc.trace
  const val = (nid) => (nid in T ? r6(T[nid].value) : null)
  const out = { rates: {}, gaikei: {}, classification: {}, notes: {}, auto_lines: {} }
  for (const [code, years] of Object.entries(calc.results)) {
    out.rates[code] = {}; out.gaikei[code] = {}; out.classification[code] = {}
    for (const [y, r] of Object.entries(years)) {
      out.rates[code][y] = Object.fromEntries(['current', 'near', 'far', 'old'].map((k) => [k, r6(r.rates[k].total)]))
      out.gaikei[code][y] = r.gaikei || {}
      out.classification[code][y] = r.classification.final
    }
  }
  for (const y of ['prior', 'cur']) {
    const n = calc.notes[y]
    const b = n.breakdown
    const disp = n.display
    const nb = {
      dta_rows: Object.fromEntries(b.dta_rows.map((x) => [x.label, val(x.id)])),
      dtl_rows: Object.fromEntries(b.dtl_rows.map((x) => [x.label, val(x.id)])),
    }
    for (const k of ['nol', 'va_nol', 'va_temp', 'dta_sub', 'va_sub', 'dta_total', 'dtl_total', 'net', 'bs_dta', 'bs_dtl']) {
      nb[k] = val(typeof b[k] === 'object' ? b[k].id : b[k])
    }
    nb.shown = Object.fromEntries(Object.keys(disp).sort().map((nid) => [nid, disp[nid].shown]))
    const e = n.expiry, rec = n.rec, rc = n.rate_change
    out.notes[y] = {
      breakdown: nb,
      expiry_totals: Object.fromEntries(Object.entries(e.totals).map(([k, v]) => [k, val(v)])),
      rec: !rec ? null : {
        pbt: r6(rec.pbt_value), base_pct: rec.base_pct, total_pct: rec.total_pct,
        rows: Object.fromEntries(rec.rows.map((x) => [x.label, { pct: x.pct, amount: r6(x.amount) }])),
      },
      rate_change: Object.fromEntries(['total', 'pl', 'oci', 'law_total', 'law_pl', 'law_oci'].map((k) => [k, r6(rc[k].value)])),
    }
  }
  const mv = calc.notes.cur.movement
  if (mv) {
    out.notes.cur.movement = {
      rows: Object.fromEntries(mv.rows.map((r) => [r.key, Object.fromEntries(['open', 'rate', 'journal', 'change', 'close'].map((c) => [c, val(r[c])]))])),
      totals: Object.fromEntries(Object.entries(mv.totals).map(([k, t]) => [k, Object.fromEntries(Object.entries(t).map(([c, v]) => [c, val(v)]))])),
      recon: Object.fromEntries(Object.entries(mv.recon).map(([k, v]) => [k, val(v)])),
    }
  }
  for (const ln of (calc.auto_lines || [])) {
    const nid = `J:${ln.year}:${ln.row}`
    out.auto_lines[nid] = val(nid)
  }
  return out
}

const isNum = (v) => typeof v === 'number'

/** 正解の数値と照合（test_golden._cmp と同じ規則）。違いの一覧を返す */
export function compareGolden(want, have, path = '', errs = []) {
  if (want && typeof want === 'object' && !Array.isArray(want)) {
    if (!have || typeof have !== 'object' || Array.isArray(have)) { errs.push(`${path}：形が違います`); return errs }
    const keys = new Set([...Object.keys(want), ...Object.keys(have)])
    for (const k of keys) {
      if (!(k in have)) errs.push(`${path}.${k}：今回の結果にありません（正解 ${JSON.stringify(want[k])}）`)
      else if (!(k in want)) errs.push(`${path}.${k}：正解にない項目が増えました（今回 ${JSON.stringify(have[k])}）`)
      else compareGolden(want[k], have[k], `${path}.${k}`, errs)
    }
  } else if (isNum(want) || isNum(have)) {
    if (want === null || have === null || want === undefined || have === undefined ||
      Math.abs(Number(want) - Number(have)) > Math.max(1e-6, 1e-9 * Math.abs(Number(want)))) {
      errs.push(`${path}：正解 ${want} ・今回 ${have}`)
    }
  } else if (JSON.stringify(want) !== JSON.stringify(have)) {
    errs.push(`${path}：正解 ${JSON.stringify(want)} ・今回 ${JSON.stringify(have)}`)
  }
  return errs
}
