// PDFの読み取りの共通部品（Python 版 notekit/pdfkit.py を移したもの）
//   - 行にまとめる（_lines）→ 丸数字（①②…）の見出しから列を決める（_columns）→ 行ごとに見出しと列の金額に分ける（_rows）
//   - 取り込んだ値には、ページ・座標・元の文字を必ず付ける（_val）
//   - 和暦・△付きの金額の読み取り
import { pyRound } from '../engine/py.js'

export const CIRCLED = '①②③④⑤⑥⑦⑧'
const NUM_RE = /^[△▲\-－]?(\d{1,3}(,\d{3})+|\d+)$/
export const TOTAL_WORDS = ['小計', '仮計', '合計', '差引計', '総計', '差引合計額', '計']
const ERA = { 令和: 2018, R: 2018, 平成: 1988, H: 1988 }

export const nfkc = (s) => String(s || '').normalize('NFKC')
const toAsciiDigits = (s) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))

export function parseAmount(s) {
  const t = toAsciiDigits((s || '').trim().replaceAll('，', ','))
  if (!NUM_RE.test(t)) return null
  const neg = '△▲-－'.includes(t[0])
  const v = Number(t.replace(/[^\d]/g, ''))
  return neg ? -v : v
}

/** 「令和2・4・1」「R2.4.1」「2020/4/1」「令和元年4月1日」→ 2020-04-01 */
export function parseEraDate(s) {
  const t = nfkc(s).replaceAll('元', '1')
  let m = /(\d{4})[./\-年・](\d{1,2})[./\-月・](\d{1,2})/.exec(t)
  if (m) return `${String(+m[1]).padStart(4, '0')}-${String(+m[2]).padStart(2, '0')}-${String(+m[3]).padStart(2, '0')}`
  m = /(令和|平成|R|H)\s*(\d{1,2})[./\-年・](\d{1,2})[./\-月・](\d{1,2})/.exec(t)
  if (m) return `${String(ERA[m[1]] + +m[2]).padStart(4, '0')}-${String(+m[3]).padStart(2, '0')}-${String(+m[4]).padStart(2, '0')}`
  return null
}

export function _lines(words, tol = 3.0) {
  const ws = [...words].sort((a, b) => pyRound(a.top) - pyRound(b.top) || a.x0 - b.x0)
  const lines = []
  for (const w of ws) {
    const L = lines[lines.length - 1]
    if (L && Math.abs(L[0].top - w.top) <= tol) L.push(w)
    else lines.push([w])
  }
  return lines.map((l) => [...l].sort((a, b) => a.x0 - b.x0))
}

export function _bbox(ws) {
  return [Math.min(...ws.map((w) => w.x0)), Math.min(...ws.map((w) => w.top)), Math.max(...ws.map((w) => w.x1)), Math.max(...ws.map((w) => w.bottom))]
}

/** 見出しの丸数字（①②…）の位置から列を決める。最初に現れた並びを使う */
export function _columns(lines) {
  for (const ln of lines) {
    const marks = ln.filter((w) => CIRCLED.includes(w.text.trim()))   // Python の「in」と同じ（部分一致）
    if (marks.length === 1 && marks[0].text.trim() === '①') {
      const m = marks[0]
      const x = (m.x0 + m.x1) / 2
      return [{ no: 1, x, top: m.top, left: x - 70, right: x + 70 }]
    }
    if (marks.length >= 2) {
      const cols = marks.map((w) => ({ no: CIRCLED.indexOf(w.text.trim()) + 1, x: (w.x0 + w.x1) / 2, top: w.top }))
      cols.forEach((c, k) => {
        c.left = k ? (cols[k - 1].x + c.x) / 2 : c.x - (cols[1].x - cols[0].x) / 2
        c.right = k + 1 < cols.length ? (c.x + cols[k + 1].x) / 2 : c.x + (c.x - cols[k - 1].x) / 2
      })
      return cols
    }
  }
  return []
}

/** 各行を（見出し, 列ごとの金額）に分ける */
export function _rows(lines, cols, startTop) {
  if (!cols.length) return []
  const leftEdge = cols[0].left
  const out = []
  for (const ln of lines) {
    if (ln[0].top <= startTop + 2) continue
    const labelWs = ln.filter((w) => w.x1 <= leftEdge + 1)
    const amounts = {}
    for (const w of ln) {
      if (labelWs.includes(w)) continue
      const v = parseAmount(w.text)
      if (v === null) continue
      const cx = (w.x0 + w.x1) / 2
      for (const c of cols) {
        if (c.left <= cx && cx < c.right) amounts[c.no] = { value: v, text: w.text, bbox: [w.x0, w.top, w.x1, w.bottom] }
      }
    }
    // 見出し側の「行番号」（カンマなしの小さい数）は見出しから外す
    const lblWords = labelWs.filter((w) => !(/^\d{1,2}$/.test(w.text) && w === labelWs[labelWs.length - 1]))
    const label = lblWords.map((w) => w.text).join('')
    if (!label && !Object.keys(amounts).length) continue
    out.push({ label, label_n: nfkc(label), amounts, bbox: _bbox(ln), label_bbox: lblWords.length ? _bbox(lblWords) : null, top: ln[0].top })
  }
  return out
}

export function _val(row, page, form, col, field, label = null) {
  const a = row.amounts[col]
  if (!a) return null
  return { field, label: label || row.label, value: a.value, text: a.text,
    src: { type: 'pdf', form, page, bbox: a.bbox, row_bbox: row.bbox, row_label: row.label, column: CIRCLED[col - 1], text: a.text } }
}

export function _isTotal(label) {
  const s = label.replace(/\s/g, '')
  return TOTAL_WORDS.some((t) => s.startsWith(t) || s === t)
}

export const AUTH_RE = /([^\s　殿]{1,12}?(?:都|道|府|県)知事|[^\s　殿]{1,12}?(?:市|町|村|区)長)/

/** forms：[[キー, 名前, [表題の文字列 または（すべて含むべき文字列の配列）]], ...]。最初に合ったもの */
export function detectForm(text, forms) {
  const t = text.replace(/\s/g, '')
  for (const [key, name, titles] of forms) {
    if (titles.some((tt) => (Array.isArray(tt) ? tt.every((x) => t.includes(x)) : t.includes(tt)))) return [key, name]
  }
  return null
}
