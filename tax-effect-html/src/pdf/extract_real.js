// 法人税・地方税の申告書（PDF）からの取込み ― 実物の様式の配置（国税庁・総務省の様式）用
//
// 実物の申告書は、様式名が縦書き、金額が「1マス1桁」の欄、行名の右に行番号（1・2…や①②…）がある。
// そこで次の手がかりで読む（デモデータ FDデモデータ の5つで配置を確かめて作った）。
//   1. 行番号：縦にそろった数字（1〜99、①〜㊿）の並びを探し、行番号の上下の中間までを「その行」とする
//   2. 列：見出しの丸数字（①②③…）の位置（別表四・五（一）・五（二））、見出しの文字「翌期繰越額」など（別表七（一））
//   3. 1マス1桁の金額欄：行番号の右にある数字を左からつなげる（兆・百万・千・円などの区切りの文字は読み飛ばす）
//   4. 事業年度の行（別表七（一））：「令2・4・1」「令3・3・31」の2行で1つの事業年度
// 読み取った値には、ページ・座標・行名・列・読み取った文字（出典）を付け、画面でPDF上をハイライトできるようにする。
// 読み取れなかった値は、画面で「PDF上の数字を押して割り当てる」で補う。
import { norm, circledValue } from './text.js'
import { parseAmount, _lines, _columns, _rows, _isTotal } from './pdfkit.js'
import { psum, c0 } from '../engine/py.js'

const UNIT_RE = /^(兆|十億|億|百万|万|千|百|十|円|拾|銭)+$/

// ---- かたまり（token）の性質 ----------------------------------------------------
const isCirc = (t) => [...t.t].length === 1 && circledValue(t.t) !== null
function rowNumValue(t) {
  if (t.rot) return null
  if (isCirc(t)) return circledValue(t.t)
  if (/^\d{1,2}$/.test(t.t)) return parseInt(t.t, 10)
  return null
}
const cx = (t) => (t.x0 + t.x1) / 2
const cy = (t) => (t.top + t.bottom) / 2
const isNumTok = (t) => !t.rot && !isCirc(t) && /^[△▲-]?[\d,]+$/.test(t.n) && /\d/.test(t.n)
const unionBox = (ts) => [Math.min(...ts.map((t) => t.x0)), Math.min(...ts.map((t) => t.top)), Math.max(...ts.map((t) => t.x1)), Math.max(...ts.map((t) => t.bottom))]

// ---- 行番号の列 ----------------------------------------------------------------
/** 縦にそろった行番号の列を探す。[{x, rows:[{num, tok, y, y0, y1}]}] */
export function rowColumns(tokens) {
  const cands = tokens.map((t) => ({ t, v: rowNumValue(t) })).filter((c) => c.v !== null && c.v >= 1)
  cands.sort((a, b) => cx(a.t) - cx(b.t))
  const groups = []
  for (const c of cands) {
    const g = groups.find((gg) => Math.abs(gg.x - cx(c.t)) <= 5)
    if (g) { g.items.push(c); g.x = (g.x * (g.items.length - 1) + cx(c.t)) / g.items.length } else groups.push({ x: cx(c.t), items: [c] })
  }
  const cols = []
  for (const g of groups) {
    const items = [...g.items].sort((a, b) => cy(a.t) - cy(b.t))
    // 値が上から下へ増える最長の並び（LIS）
    const n = items.length
    const len = Array(n).fill(1), prev = Array(n).fill(-1)
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) {
      if (items[j].v < items[i].v && cy(items[i].t) - cy(items[j].t) > 4 && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j }
    }
    let best = 0
    for (let i = 1; i < n; i++) if (len[i] > len[best]) best = i
    const seq = []
    for (let i = best; i >= 0 && n; i = prev[i]) { seq.unshift(items[i]); if (prev[i] < 0) break }
    if (seq.length < 3 || seq.length < 0.6 * n) continue
    const diffs = seq.slice(1).map((s, i) => s.v - seq[i].v)
    if (diffs.filter((d) => d >= 1 && d <= 3).length < 0.6 * diffs.length) continue
    const rows = seq.map((s) => ({ num: s.v, tok: s.t, y: cy(s.t) }))
    rows.forEach((r, i) => {
      const up = i > 0 ? (r.y - rows[i - 1].y) / 2 : (i + 1 < rows.length ? (rows[i + 1].y - r.y) / 2 : 8)
      const dn = i + 1 < rows.length ? (rows[i + 1].y - r.y) / 2 : up
      r.y0 = r.y - up; r.y1 = r.y + dn
    })
    cols.push({ x: g.x, rows })
  }
  return cols
}

const inBand = (t, r) => cy(t) >= r.y0 && cy(t) < r.y1

/** 行の見出し（行番号の左）。mode=table：左側すべて（x≥35）、box：左へ向かって、別の金額欄・行番号に当たるまで */
function rowLabel(tokens, r, rowTokSet, mode) {
  let ts = tokens.filter((t) => !t.rot && t !== r.tok && inBand(t, r) && t.x1 <= r.tok.x0 + 1)
  if (mode === 'table') ts = ts.filter((t) => t.x0 >= 35)
  else {
    // 右から左へ見て、数字の並び（金額欄）か、別の列の行番号に当たったら止める
    const byX = [...ts].sort((a, b) => b.x1 - a.x1)
    const keep = []
    let barrier = -Infinity
    for (let i = 0; i < byX.length; i++) {
      const t = byX[i]
      const run = isNumTok(t) && (t.n.includes(',') || byX.some((u) => u !== t && isNumTok(u) && Math.abs(cy(u) - cy(t)) < 3 && Math.abs(u.x0 - t.x1) < 16))
      if (rowTokSet.has(t) || run) { barrier = t.x1; break }
      keep.push(t)
    }
    ts = keep.filter((t) => t.x0 >= barrier - 0.5)
  }
  // 行ごと（上から）に左から並べる
  ts.sort((a, b) => a.top - b.top || a.x0 - b.x0)
  const lines = []
  for (const t of ts) {
    const L = lines[lines.length - 1]
    if (L && Math.abs(L.top - t.top) <= 2) L.items.push(t); else lines.push({ top: t.top, items: [t] })
  }
  let parts = lines.map((L) => L.items.sort((a, b) => a.x0 - b.x0))
  // 1文字だけの行（縦書きの区分名「加算」「減算」などの1文字）は、ほかに行があれば外す
  if (parts.length > 1 && parts.some((p) => p.map((t) => t.n).join('').length > 1)) parts = parts.filter((p) => p.map((t) => t.n).join('').length > 1)
  const flat = parts.flat()
  return { raw: parts.map((p) => p.map((t) => t.n).join('')).join(''), tokens: flat }
}

/** 行の見出しから、別表の参照（（別表四付表「5」）など）や計算式を除く */
export function cleanLabel(s) {
  let x = s
  for (let i = 0; i < 3; i++) x = x.replace(/[（(][^（）()]*[）)]/g, '')
  x = x.replace(/「[^」]*」/g, '').replace(/[＋+－\-±×÷]+$/g, '').replace(/^[＋+－\-±×÷]+/g, '')
  return x.trim()
}

/** 1マス1桁の金額欄：行番号の右の、最初の数字のまとまり */
function boxValue(tokens, r, rowTokSet) {
  const ts = tokens.filter((t) => !t.rot && t !== r.tok && inBand(t, r) && t.x0 >= r.tok.x1 - 0.5).sort((a, b) => a.x0 - b.x0)
  let neg = false, digits = '', used = [], last = null
  for (const t of ts) {
    if (rowTokSet.has(t)) break
    const n = t.n
    if (!digits && t.x0 - r.tok.x1 > 130) break
    if (/^[△▲]$/.test(n) || n === '-' || n === '－') { if (!digits) neg = true; continue }
    if (UNIT_RE.test(n)) continue
    if (/^[△▲-]?[\d,]+$/.test(n) && /\d/.test(n)) {
      if (last && (t.x0 - last.x1 > 40 || Math.abs(cy(t) - cy(used[0])) > 3)) break
      if (/^[△▲-]/.test(n) && !digits) neg = true
      digits += n.replace(/[^\d]/g, ''); used.push(t); last = t
      continue
    }
    if (/^[\d,兆億万千百十円]+$/.test(n) && /\d/.test(n)) {   // 「50千000」のように区切りの文字が混ざったもの
      if (last && (t.x0 - last.x1 > 40 || Math.abs(cy(t) - cy(used[0])) > 3)) break
      digits += n.replace(/[^\d]/g, ''); used.push(t); last = t
      continue
    }
    if (digits) break
  }
  if (!digits) return null
  const value = (neg ? -1 : 1) * Number(digits)
  return { value, text: used.map((t) => t.t).join(' '), bbox: unionBox(used), tokens: used }
}

// ---- 値と出典 ------------------------------------------------------------------
function srcOf(page, form, bbox, rowBox, rowLabel, column, text) {
  return { type: 'pdf', form, page, bbox, row_bbox: rowBox, row_label: rowLabel, column, text }
}
function mkVal(field, label, value, text, src) { return { field, label, value, text, src } }

/** 見出しの丸数字（①②…）の列：最も多く並んでいて、間隔が25pt以上ある行 */
function headerColumns(tokens) {
  const marks = tokens.filter((t) => isCirc(t) && circledValue(t.t) <= 8)
  const lines = []
  for (const m of [...marks].sort((a, b) => a.top - b.top)) {
    const L = lines.find((l) => Math.abs(l.top - m.top) <= 2.5)
    if (L) L.items.push(m); else lines.push({ top: m.top, items: [m] })
  }
  let best = null
  for (const L of lines) {
    const its = L.items.sort((a, b) => a.x0 - b.x0)
    const gaps = its.slice(1).map((t, i) => cx(t) - cx(its[i]))
    if (its.length < 2 || gaps.some((g) => g < 25)) continue
    if (!best || its.length > best.items.length) best = { top: L.top, items: its }
  }
  if (!best) return null
  const cols = best.items.map((t) => ({ no: circledValue(t.t), x: cx(t), top: t.top }))
  cols.forEach((c, k) => {
    c.left = k ? (cols[k - 1].x + c.x) / 2 : -Infinity
    c.right = k + 1 < cols.length ? (c.x + cols[k + 1].x) / 2 : Infinity
  })
  return cols
}

/** 表の形の様式の1行：金額を列ごとに（△は直前の記号から） */
function tableAmounts(tokens, r, cols) {
  const ts = tokens.filter((t) => !t.rot && t !== r.tok && inBand(t, r) && t.x0 >= r.tok.x1 - 1)
  const out = {}
  for (const t of ts) {
    if (!isNumTok(t)) continue
    let v = parseAmount(t.n)
    if (v === null) continue
    const minus = ts.find((u) => /^[△▲]$/.test(u.n) && Math.abs(cy(u) - cy(t)) < 3 && t.x0 - u.x1 >= -1 && t.x0 - u.x1 < 15)
    if (minus) v = -v
    const c = cols.find((cc) => cc.left <= cx(t) && cx(t) < cc.right)
    if (!c) continue
    const ent = { value: v, text: (minus ? '△' : '') + t.t, bbox: unionBox(minus ? [minus, t] : [t]), dy: Math.abs(cy(t) - r.y), tok: t }
    if (!out[c.no] || ent.dy < out[c.no].dy) { if (out[c.no]) (out[c.no].others ||= []).push(out[c.no]); out[c.no] = ent } else (out[c.no].others ||= []).push(ent)
  }
  return out
}

const CIRC = '①②③④⑤⑥⑦⑧'

/** 表の形の様式：行番号の列（最も行の多い列）の各行を、見出し・列ごとの金額にする */
function tableRows(pg, cols) {
  const rcs = rowColumns(pg.tokens)
  if (!rcs.length) return []
  const main = rcs.reduce((a, b) => (b.rows.length > a.rows.length ? b : a))
  const rowTokSet = new Set(rcs.flatMap((c) => c.rows.map((r) => r.tok)))
  const rx0 = main.rows[0].tok.x0
  // 行番号のない自由記入の行：行名と金額が同じ高さにあり、どの行番号からも離れている行
  const free = []
  const used = new Set()
  for (const L of tokLines(pg.tokens)) {
    const lab = L.items.filter((t) => t.x1 <= rx0 + 1 && t.x0 >= 35 && !rowTokSet.has(t))
    const am = L.items.filter((t) => t.x0 >= rx0 + 5 && isNumTok(t))
    const text = lab.map((t) => t.n).join('')
    if (text.length < 2 || !am.length || !/[^\d,.]/.test(text)) continue
    if (/^(中間|確定|中間確定)$/.test(text)) continue   // 別表五（一）・五（二）の「中間／確定」の小さな行
    if (main.rows.some((r) => Math.abs(r.y - L.y) <= 7)) continue
    const fr = { num: null, tok: { x0: rx0, x1: rx0 + 1, top: L.y - 4, bottom: L.y + 4 }, y: L.y, y0: L.y - 2.6, y1: L.y + 2.6 }
    free.push(fr)
    for (const t of L.items) used.add(t)
  }
  const tokens = pg.tokens.filter((t) => !used.has(t))
  const mk = (r, toks) => {
    const lab = rowLabel(toks, r, rowTokSet, 'table')
    const amounts = tableAmounts(toks, r, cols)
    const box = unionBox([...(r.num ? [r.tok] : []), ...lab.tokens, ...Object.values(amounts).map((a) => a.tok)].filter(Boolean))
    return { num: r.num, r, label_raw: lab.raw, label: cleanLabel(lab.raw), amounts, bbox: box }
  }
  const rows = [...main.rows.map((r) => mk(r, tokens)), ...free.map((r) => mk(r, pg.tokens.filter((t) => used.has(t))))]
  return rows.sort((a, b) => a.r.y - b.r.y)
}

function valFrom(row, page, form, col, field, label = null) {
  const a = row.amounts[col]
  if (!a) return null
  return mkVal(field, label || row.label, a.value, a.text, srcOf(page, form, a.bbox, row.bbox, row.label, CIRC[col - 1], a.text))
}

// ---- 様式の判定 ----------------------------------------------------------------
export const REAL_FORMS = [
  ['beppyo4_next', '別表四（次葉）'], ['beppyo4', '別表四'], ['beppyo5_1', '別表五（一）'], ['beppyo5_2', '別表五（二）'],
  ['beppyo7_1', '別表七（一）'], ['beppyo1', '別表一'], ['local6_9', '第六号様式別表九（事業税の欠損金）'],
  ['local6', '第六号様式（道府県民税・事業税の申告書）'], ['local20', '第二十号様式（市町村民税の申告書）'],
]
const FORM_NAME = Object.fromEntries(REAL_FORMS)

function authorityOf(tokens) {
  for (const t of tokens) {
    const n = t.n.replace(/\s/g, '')
    let m = /^(.{0,12}?都税事務所)長/.exec(n) || /(東京都.{0,10}?都税事務所)長/.exec(n)
    if (m) return { name: m[1] + '長', kind: 'pref' }
    m = /([^\d\s]{1,10}?(都|道|府|県))知事/.exec(n)
    if (m) return { name: m[1] + '知事', kind: 'pref' }
    if (/税務署長|事務所長|署長/.test(n)) continue
    m = /([^\d\s]{1,10}?(市|町|村|区))長$/.exec(n) || /([^\d\s]{1,10}?(市|町|村|区))長殿/.exec(n)
    if (m) return { name: m[1] + '長', kind: 'muni' }
  }
  return null
}

export function detectReal(pg) {
  const flat = norm(pg.text).replace(/\s/g, '')
  if (!flat) return null
  if (flat.includes('所得の金額の計算に関する明細書') && flat.includes('(次葉)') && !flat.includes('当期利益又は当期欠損')) return 'beppyo4_next'
  if (flat.includes('所得の金額の計算に関する明細書')) return 'beppyo4'
  if (flat.includes('利益積立金額及び資本金等の額') || flat.includes('利益積立金額の計算に関する明細書')) return 'beppyo5_1'
  if (flat.includes('租税公課の納付状況')) return 'beppyo5_2'
  if (flat.includes('欠損金の損金算入等に関する明細書') || flat.includes('欠損金又は災害損失金の損金算入')) return 'beppyo7_1'
  if (flat.includes('欠損金額等及び災害損失金の控除明細書') || flat.includes('欠損金額等の控除明細書')) return 'local6_9'
  if (flat.includes('差引所得に対する法人税額') && flat.includes('法人税額の特別控除額')) return 'beppyo1'
  const auth = authorityOf(pg.tokens)
  if (flat.includes('市町村民税の') && /申告書/.test(flat)) return 'local20'
  if (auth && auth.kind === 'pref' && (flat.includes('均等割') || flat.includes('事業税'))) return 'local6'
  if (auth && auth.kind === 'muni' && flat.includes('均等割')) return 'local20'
  return null
}

// 和暦の日付（「令2・4・1」「令和2年4月1日」「R2.4.1」）
const ERA1 = { 令和: 2018, 令: 2018, R: 2018, 平成: 1988, 平: 1988, H: 1988, 昭和: 1925, 昭: 1925 }
export function parseEra1(s) {
  const t = norm(s).replace(/\s/g, '').replace('元', '1')
  const m = /(令和|令|平成|平|昭和|昭|R|H)(\d{1,2})[・.\-/年](\d{1,2})[・.\-/月](\d{1,2})/.exec(t)
  if (!m) return null
  const y = ERA1[m[1]] + +m[2], mo = +m[3], d = +m[4]
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** 行の文字を、上から行ごとにまとめる（tokens → [{top, bottom, items}]） */
function tokLines(tokens, tol = 2.5) {
  const ts = tokens.filter((t) => !t.rot).sort((a, b) => cy(a) - cy(b) || a.x0 - b.x0)
  const lines = []
  for (const t of ts) {
    const L = lines[lines.length - 1]
    if (L && Math.abs(L.y - cy(t)) <= tol) { L.items.push(t) } else lines.push({ y: cy(t), items: [t] })
  }
  for (const L of lines) L.items.sort((a, b) => a.x0 - b.x0)
  return lines
}

/** 見出しの文字（例：「翌期繰越額」）の横位置（中心） */
function phraseX(tokens, phrase) {
  for (const L of tokLines(tokens)) {
    let s = '', map = []
    for (const t of L.items) for (const ch of t.n) { s += ch; map.push(t) }
    const i = s.indexOf(phrase)
    if (i >= 0) { const ts = map.slice(i, i + phrase.length); return { x: (ts[0].x0 + ts[ts.length - 1].x1) / 2, y: L.y } }
  }
  return null
}

// ---- 様式ごとの読み取り ----------------------------------------------------------
function readBeppyo4(pg, out, name) {
  const cols = headerColumns(pg.tokens)
  if (!cols) { out.messages.push(`${pg.pno}ページ（${name}）：列の見出し（①②③）が見つかりません`); return 0 }
  const rows = tableRows(pg, cols)
  let section = 'add', nSub = 0
  for (const r of rows) {
    const s = r.label
    if (!s) continue
    if (s.includes('当期利益又は当期欠損')) { const v = valFrom(r, pg.pno, name, 1, 'pretax_profit', '当期利益又は当期欠損の額'); if (v) out.pretax_profit = v; continue }
    if (s.includes('所得金額又は欠損金額')) { const v = valFrom(r, pg.pno, name, 1, 'taxable_income', '所得金額又は欠損金額'); if (v) out.taxable_income = v; continue }
    if (s.includes('欠損金') && s.includes('当期控除額')) {
      const v = valFrom(r, pg.pno, name, 1, 'nol_deduction', '欠損金又は災害損失金等の当期控除額')
      if (v) { v.value = Math.abs(v.value); out.nol_deduction = v }   // 実物の別表四では △ で書かれている
      continue
    }
    if (s.includes('小計')) { nSub += 1; section = nSub === 1 ? 'ded' : 'after'; continue }
    if (_isTotal(s) || /^次葉合計/.test(s)) continue
    if (3 in r.amounts) {
      const v = valFrom(r, pg.pno, name, 3, 'perm')
      // 2つ目の小計より後（仮計の後）：Python 版は加算とする。実物の様式では △ の行（超過利子額の損金算入額など）は減算
      if (v) { v.kind = section === 'after' ? (v.value < 0 ? 'ded' : 'add') : section; v.value = Math.abs(v.value); out.perm.push(v) }
    }
  }
  if (!out.taxable_income) out.messages.push(`${pg.pno}ページ（${name}）：「所得金額又は欠損金額」が読み取れませんでした。PDF上の数字を押して割り当ててください`)
  return rows.length
}

/** 別表四（次葉）：行番号のない行。見出しの丸数字の列で、行ごとに読む（加算 → 小計 → 減算） */
function readBeppyo4Next(pg, out, name) {
  const lines = _lines(pg.words)   // 丸数字（①②③）の見出しを使うため、ここでは文字を変換しない
  const cols = _columns(lines)
  if (!cols.length) return 0
  const rows = _rows(lines, cols, cols[0].top)
  let section = 'add', nSub = 0
  for (const r of rows) {
    const s = cleanLabel(norm(r.label).replace(/\s/g, ''))
    if (!s) continue
    if (/小計/.test(s)) { nSub += 1; section = nSub === 1 ? 'ded' : 'after'; continue }
    if (_isTotal(s) || /^(加算|減算)$/.test(s)) continue
    const a = r.amounts[3]
    if (a) {
      out.perm.push(mkVal('perm', s, Math.abs(a.value), a.text, srcOf(pg.pno, name, a.bbox, r.bbox, s, '③', a.text)))
      out.perm[out.perm.length - 1].kind = section === 'after' ? (a.value < 0 ? 'ded' : 'add') : section
    }
  }
  return rows.length
}

function readBeppyo5_1(pg, out, name) {
  const cols = headerColumns(pg.tokens)
  if (!cols) { out.messages.push(`${pg.pno}ページ（${name}）：列の見出し（①②③④）が見つかりません`); return 0 }
  const rows = tableRows(pg, cols)
  for (const r of rows) {
    const s = r.label
    if (!s) continue
    if (s.startsWith('差引合計額') || s.includes('資本金等の額の計算')) break
    if (!Object.keys(r.amounts).length) continue
    const close = valFrom(r, pg.pno, name, 4, 'temp.closing')
    const opening = valFrom(r, pg.pno, name, 1, 'temp.opening')
    if (close === null && opening === null) continue
    out.temp.push({ label: s, closing: close, opening })
  }
  return rows.length
}

/** 縦書きの文字（左端の区分名など）を、上下につながった文字列にする */
function verticalStrings(tokens, xMax = 80) {
  const ts = tokens.filter((t) => !t.rot && t.x0 < xMax && [...t.n].length <= 2).sort((a, b) => a.x0 - b.x0)
  const groups = []
  for (const t of ts) {
    const g = groups.find((gg) => Math.abs(gg.x - t.x0) <= 3)
    if (g) g.items.push(t); else groups.push({ x: t.x0, items: [t] })
  }
  const out = []
  for (const g of groups) {
    const its = g.items.sort((a, b) => a.top - b.top)
    let cur = null
    for (const t of its) {
      if (cur && t.top - cur.bottom < t.size * 1.2) { cur.s += t.n; cur.bottom = t.bottom } else { if (cur) out.push(cur); cur = { s: t.n, top: t.top, bottom: t.bottom, x: g.x } }
    }
    if (cur) out.push(cur)
  }
  return out
}

function readBeppyo5_2(pg, out, name) {
  const cols = headerColumns(pg.tokens)
  if (!cols) { out.messages.push(`${pg.pno}ページ（${name}）：列の見出し（①〜⑥）が見つかりません`); return 0 }
  const rows = tableRows(pg, cols)
  const vs = verticalStrings(pg.tokens).filter((v) => v.s.includes('事業税'))
  const sec = vs.length ? vs.reduce((a, b) => (b.s.length > a.s.length ? b : a)) : null
  const entRows = sec ? rows.filter((r) => r.r.y >= sec.top - 4 && r.r.y <= sec.bottom + 4) : rows.filter((r) => r.num >= 16 && r.num <= 19)
  if (sec && entRows.length) out.enterprise_tax_opening_checked = true
  const opens = []
  for (const r of entRows) {
    const s = r.label_raw.replace(/\s/g, '')
    if (/計/.test(s) && !/[・.]\d/.test(s)) continue        // 計の行
    if (/当期|中間|確定/.test(s)) continue                  // 当期分（中間）は期首の未払ではない
    const ds = (r.label_raw.match(/(令和|令|平成|平)\s*\d{1,2}[・.]\d{1,2}[・.]\d{1,2}/g) || []).map(parseEra1).filter(Boolean)
    const rl = '事業税及び特別法人事業税 ' + (ds.length >= 2 ? `${ds[0]}〜${ds[1]}` : r.label)
    for (const col of [1, 2]) {
      const v = valFrom(r, pg.pno, name, col, 'enterprise_tax_opening')
      if (v && v.value) { v.src.row_label = rl; v.label = rl; opens.push(v) }
    }
  }
  if (opens.length) {
    const o0 = { ...opens[0] }
    o0.value = psum(opens.map((o) => o.value))
    o0.label = '未払事業税の期首（別表五（二）事業税の前期分 期首現在未納税額①＋当期発生税額②）'
    o0.parts = opens
    out.enterprise_tax_opening = o0
  }
  return rows.length
}

/** 事業年度の行（別表七（一）・第六号様式別表九）：日付2行で1つの事業年度。列は見出しの文字の位置 */
function readVintage(pg, out, name, fyEnd, field) {
  const lines = tokLines(pg.tokens)
  const hx = { carry: phraseX(pg.tokens, '翌期繰越額'), use: phraseX(pg.tokens, '当期控除額'), base: phraseX(pg.tokens, '控除未済欠損金額') || phraseX(pg.tokens, '控除未済') }
  if (!hx.carry) { out.messages.push(`${pg.pno}ページ（${name}）：見出し「翌期繰越額」が見つかりません`); return 0 }
  const colX = Object.entries(hx).filter(([, v]) => v).map(([k, v]) => ({ k, x: v.x }))
  const headY = hx.carry.y
  // 日付の行
  const dl = []
  for (const L of lines) {
    if (L.y <= headY) continue
    const dateMaxX = hx.base ? hx.base.x - 60 : 150
    const left = L.items.filter((t) => t.x1 < dateMaxX)
    const s = left.map((t) => t.n).join('')
    const parts = s.split(/[〜～~]/)
    const d1 = parseEra1(parts[0] || '')
    if (d1) dl.push({ L, d1, d2: parts.length > 1 ? parseEra1(parts[1]) : null, toks: left })
  }
  const res = []
  const amountsNear = (y0, y1) => {
    const ts = pg.tokens.filter((t) => isNumTok(t) && cy(t) >= y0 && cy(t) <= y1 && t.x0 > 180)
    const byCol = {}
    for (const t of ts) {
      const c = colX.reduce((a, b) => (Math.abs(b.x - cx(t)) < Math.abs(a.x - cx(t)) ? b : a))
      const v = parseAmount(t.n)
      if (v === null) continue
      const minus = pg.tokens.find((u) => /^[△▲]$/.test(u.n) && Math.abs(cy(u) - cy(t)) < 3 && t.x0 - u.x1 >= -1 && t.x0 - u.x1 < 15)
      byCol[c.k] = { value: minus ? -v : v, text: (minus ? '△' : '') + t.t, bbox: unionBox(minus ? [minus, t] : [t]) }
    }
    return byCol
  }
  for (let i = 0; i < dl.length; i++) {
    const a = dl[i]
    let start, end, y0, y1, toks
    if (a.d2) { start = a.d1; end = a.d2; y0 = a.L.y - 3; y1 = a.L.y + 3; toks = a.toks } else {
      const b = dl[i + 1]
      if (!b || b.L.y - a.L.y > 16) continue
      start = a.d1; end = b.d1; y0 = a.L.y - 2; y1 = b.L.y + 2; toks = [...a.toks, ...b.toks]; i++
    }
    const am = amountsNear(y0, y1)
    const v = am.carry
    if (!v || v.value <= 0) continue
    const rowBox = unionBox([...toks, ...Object.values(am).map((x) => ({ x0: x.bbox[0], top: x.bbox[1], x1: x.bbox[2], bottom: x.bbox[3] }))])
    const label = `${start}〜${end}`
    res.push({ vintage_start: start, vintage_end: end, kind: '青色欠損',
      amount: mkVal(field, label, v.value, v.text, srcOf(pg.pno, name, v.bbox, rowBox, label, '翌期繰越額', v.text)) })
  }
  // 「計」の行（事業年度の行の下）
  const totalLine = lines.find((L) => L.y > headY && L.items.filter((t) => t.x1 < (hx.base ? hx.base.x - 40 : 170)).map((t) => t.n).join('') === '計')
  const totalCarry = totalLine ? amountsNear(totalLine.y - 3, totalLine.y + 3).carry : null
  // 当期分の欠損金額（翌期に繰り越す当期の欠損金）
  const cur = lines.find((L) => L.y > headY && L.items.map((t) => t.n).join('').includes('欠損金額') && !L.items.map((t) => t.n).join('').includes('控除'))
  if (cur && fyEnd) {
    const am = amountsNear(cur.y - 8, cur.y + 8)
    const v = am.carry || am.base
    if (v && v.value > 0) {
      const label = '当期分 欠損金額'
      res.push({ vintage_start: null, vintage_end: fyEnd, kind: '青色欠損',
        amount: mkVal(field, label, v.value, v.text, srcOf(pg.pno, name, v.bbox, unionBox(cur.items), label, '翌期繰越額', v.text)) })
    }
  }
  if (!res.length) {
    if (totalLine && (!totalCarry || totalCarry.value === 0)) { if (field === 'nol.amount') out.nol_zero_confirmed = true }
    else if (!dl.length) out.messages.push(`${pg.pno}ページ（${name}）：事業年度の行を読み取れませんでした。欠損金は前のデータのままです。PDF上の数字を押して割り当ててください`)
    else out.messages.push(`${pg.pno}ページ（${name}）：翌期繰越額を読み取れませんでした。欠損金は前のデータのままです`)
  } else if (totalCarry && Math.abs(psum(res.filter((x) => x.vintage_start !== null || true).map((x) => x.amount.value)) - totalCarry.value) > 0.5) {
    out.messages.push(`${pg.pno}ページ（${name}）：読み取った翌期繰越額の合計 ${c0(psum(res.map((x) => x.amount.value)))}円 が「計」${c0(totalCarry.value)}円 と違います。行を確認してください`)
  }
  return res
}

/** 1マス1桁の様式：見出しに phrase を含む行の金額 */
function boxRowByLabel(pg, rcs, rowTokSet, test) {
  for (const col of rcs) {
    for (const r of col.rows) {
      const lab = rowLabel(pg.tokens, r, rowTokSet, 'box')
      if (test(lab.raw.replace(/\s/g, ''))) return { r, lab }
    }
  }
  return null
}
function boxRowByNum(rcs, num) {
  for (const col of rcs) for (const r of col.rows) if (r.num === num) return r
  return null
}

function boxVal(pg, r, lab, rowTokSet, form, field, label, column = '') {
  const bv = boxValue(pg.tokens, r, rowTokSet)
  if (!bv) return null
  const rowBox = unionBox([r.tok, ...(lab ? lab.tokens : []), ...bv.tokens])
  return mkVal(field, label, bv.value, bv.text, srcOf(pg.pno, form, bv.bbox, rowBox, label, column || `行${r.num}`, bv.text))
}

function readBeppyo1(pg, out, name) {
  const rcs = rowColumns(pg.tokens)
  const set = new Set(rcs.flatMap((c) => c.rows.map((r) => r.tok)))
  const hit = boxRowByLabel(pg, rcs, set, (s) => s.includes('法人税額の特別控除額'))
  if (hit) {
    const v = boxVal(pg, hit.r, hit.lab, set, name, 'tax_credits', '法人税額の特別控除額')
    if (v) out.tax_credits = v
  }
  return rcs.reduce((s, c) => s + c.rows.length, 0)
}

function readLocal(pg, out, name, form, tax) {
  const rcs = rowColumns(pg.tokens)
  const set = new Set(rcs.flatMap((c) => c.rows.map((r) => r.tok)))
  const auth = authorityOf(pg.tokens)
  const authName = auth ? auth.name : ''
  // 均等割額：「事務所等を有していた月数」の行の次の番号の行（第六号様式 ⑰→⑱、第二十号様式 ⑯→⑰）
  let kin = null
  const months = boxRowByLabel(pg, rcs, set, (s) => s.includes('月数'))
  if (months) {
    const r = boxRowByNum(rcs, months.r.num + 1)
    if (r) kin = boxVal(pg, r, rowLabel(pg.tokens, r, set, 'box'), set, name, 'per_capita', `${authName || tax} 均等割額（${form}）`)
  }
  if (!kin) {
    const paid = boxRowByLabel(pg, rcs, set, (s) => s.includes('既に納付の確定した当期分の均等割額'))
    const r = paid && boxRowByNum(rcs, paid.r.num - 1)
    if (r) kin = boxVal(pg, r, rowLabel(pg.tokens, r, set, 'box'), set, name, 'per_capita', `${authName || tax} 均等割額（${form}）`)
  }
  if (kin && kin.value > 0) {
    kin.src.row_label = '均等割額'
    Object.assign(kin, { form, authority: authName, tax })
    out.kintou.push(kin)
  } else out.messages.push(`${pg.pno}ページ（${name}${authName ? '・' + authName : ''}）：均等割額が読み取れませんでした。PDF上の数字を押して割り当ててください`)
  if (form === '第六号様式') {
    // 未払事業税：この申告により納付すべき事業税額 ＋ 特別法人事業税額（都道府県ごと）
    const ent = boxRowByLabel(pg, rcs, set, (s) => s.includes('この申告により納付すべき事業税額'))
    const sp = boxRowByLabel(pg, rcs, set, (s) => s.includes('この申告により納付すべき特別法人事業税額'))
    for (const [hit, lbl] of [[ent, `${authName} この申告により納付すべき事業税額`], [sp, `${authName} この申告により納付すべき特別法人事業税額`]]) {
      if (!hit) continue
      const v = boxVal(pg, hit.r, hit.lab, set, name, 'enterprise_tax', lbl)
      if (v) out._ent_parts.push(v)
    }
  }
  return rcs.reduce((s, c) => s + c.rows.length, 0)
}

// ---- 全体 ----------------------------------------------------------------------
function periodOf(pages) {
  const f = (y, mo, d) => `${2018 + +y}-${String(+mo).padStart(2, '0')}-${String(+d).padStart(2, '0')}`
  for (const pg of pages) {
    const flat = norm(pg.text).replace(/\s/g, '')
    const m = /令和(\d+)年(\d+)月(\d+)日から令和(\d+)年(\d+)月(\d+)日まで/.exec(flat)
    if (m) return { start: f(m[1], m[2], m[3]), end: f(m[4], m[5], m[6]) }
  }
  // 国税だけの PDF：別表一の「令和7年4月1日」「令和8年3月31日」（事業年度）
  for (const pg of pages) {
    if (detectReal(pg) !== 'beppyo1') continue
    const flat = norm(pg.text).replace(/\s/g, '')
    const ds = [...flat.matchAll(/令和(\d{1,2})年(\d{1,2})月(\d{1,2})日/g)].map((m) => f(m[1], m[2], m[3]))
    for (let i = 0; i + 1 < ds.length; i++) {
      const a = new Date(ds[i]), b = new Date(ds[i + 1])
      const days = (b - a) / 86400000
      if (days >= 180 && days <= 370) return { start: ds[i], end: ds[i + 1] }
    }
  }
  return null
}
function companyOf(pages) {
  for (const pg of pages) {
    for (const t of pg.tokens) { const n = t.n.replace(/\s/g, ''); if (/株式会社|有限会社|合同会社/.test(n) && n.length <= 30 && !/ふりがな|フリガナ/.test(n)) return n.replace(/^法人名/, '') }
  }
  return null
}

export function extractReal(pages, fyEnd = null) {
  const out = { pages: 0, forms: [], taxable_income: null, perm: [], temp: [], enterprise_tax: null,
    nol: [], pretax_profit: null, nol_deduction: null, tax_credits: null, nol_ent: [], nol_inh: [], kintou: [], per_capita: null,
    messages: [], layout: 'real', _ent_parts: [] }
  const found = []
  for (const pg of pages) {
    out.pages = pg.pno
    if (!pg.text.trim()) { out.messages.push(`${pg.pno}ページ：文字が読み取れません（スキャン画像の可能性）`); continue }
    const key = detectReal(pg)
    if (!key) continue
    const name = FORM_NAME[key]
    let n = 0
    if (key === 'beppyo4') n = readBeppyo4(pg, out, name)
    else if (key === 'beppyo4_next') n = readBeppyo4Next(pg, out, name)
    else if (key === 'beppyo5_1') n = readBeppyo5_1(pg, out, name)
    else if (key === 'beppyo5_2') n = readBeppyo5_2(pg, out, name)
    else if (key === 'beppyo7_1') { const r = readVintage(pg, out, name, fyEnd, 'nol.amount'); out.nol.push(...(r || [])); n = (r || []).length }
    else if (key === 'local6_9') { const r = readVintage(pg, out, name, fyEnd, 'nol.amount_ent'); out.nol_ent.push(...(r || [])); n = (r || []).length }
    else if (key === 'beppyo1') n = readBeppyo1(pg, out, name)
    else if (key === 'local6') n = readLocal(pg, out, name, '第六号様式', '道府県民税')
    else if (key === 'local20') n = readLocal(pg, out, name, '第二十号様式', '市町村民税')
    out.forms.push({ form: key, name, page: pg.pno, rows: n })
    found.push(key)
  }
  if (!found.some((k) => k.startsWith('local'))) {
    for (const [key, name] of [['beppyo4', '別表四'], ['beppyo5_1', '別表五（一）'], ['beppyo5_2', '別表五（二）']]) {
      if (!found.includes(key)) out.messages.push(`${name} が見つかりませんでした`)
    }
  }
  if (out._ent_parts.length) {
    const parts = out._ent_parts
    const h0 = { ...parts[0] }
    h0.value = psum(parts.map((p) => p.value))
    h0.label = '未払事業税（第六号様式：この申告により納付すべき事業税額＋特別法人事業税額' + (parts.length > 2 ? '・都道府県ごとの合計' : '') + '）'
    h0.parts = parts
    out.enterprise_tax = h0
  }
  delete out._ent_parts
  if (out.kintou.length) {
    const hits = out.kintou
    const h0 = { ...hits[0] }
    h0.value = psum(hits.map((x) => x.value))
    h0.label = '住民税均等割（' + hits.map((x) => `${x.label} ${c0(x.value)}円`).join('、') + '）'
    out.per_capita = h0
  }
  out.period = periodOf(pages)
  out.company_name = companyOf(pages)
  return out
}
