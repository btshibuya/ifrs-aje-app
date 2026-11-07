// Excel（.xlsx）の読み取り（Web版用・外部の部品を使わない）
// .xlsx は ZIP の中の XML なので、ブラウザ標準の DecompressionStream で展開し、セルの値・書式を読む。
// 値は PC版が使う openpyxl（data_only=True）と同じになるようにそろえる：
//   整数 → number、小数（"." や "E" を含む） → { f: 値 }（Python の float として扱う）、日付書式の数値 → { date: "YYYY-MM-DD" }、
//   文字 → string、真偽 → boolean、空 → null

// ---- ZIP ----------------------------------------------------------------------------------
async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw')
  const out = new Response(new Blob([bytes]).stream().pipeThrough(ds))
  return new Uint8Array(await out.arrayBuffer())
}
async function unzip(buf) {
  const u8 = new Uint8Array(buf)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  let eocd = -1
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error('Excel（.xlsx）のファイルではありません')
  const count = dv.getUint16(eocd + 10, true)
  let p = dv.getUint32(eocd + 16, true)
  const files = {}
  const dec = new TextDecoder()
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('ZIP の目次を読めません')
    const method = dv.getUint16(p + 10, true)
    const csize = dv.getUint32(p + 20, true)
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true)
    const local = dv.getUint32(p + 42, true)
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen))
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true)
    files[name] = { method, data: u8.subarray(start, start + csize) }
    p += 46 + nlen + xlen + clen
  }
  return {
    has: (name) => name in files,
    async text(name) {
      const f = files[name]
      if (!f) return null
      const raw = f.method === 0 ? f.data : f.method === 8 ? await inflateRaw(f.data) : null
      if (!raw) throw new Error('対応していない圧縮方式です')
      return dec.decode(raw)
    },
  }
}

// ---- XML（必要な部分だけ。属性と要素の中身を取り出す） ------------------------------------------------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const unesc = (s) => s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e])
function attrs(tag) {
  const out = {}
  for (const m of tag.matchAll(/([\w:]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1].replace(/^.*:/, '')] = unesc(m[3] ?? m[4])
  return out
}
const textOf = (xml) => [...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>|<(?:\w+:)?t(?:\s[^>]*)?\/>/g)].map((m) => unesc(m[1] ?? '')).join('')

// ---- 書式 -------------------------------------------------------------------------------
const BUILTIN = { 0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??',
  14: 'mm-dd-yy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yy h:mm',
  37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@' }
export function isDateFormat(fmt) {
  if (!fmt || fmt === 'General' || fmt === '@') return false
  const s = fmt.split(';')[0].replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '')
  return /[dmyhs]/i.test(s)
}
const dayNum = (y, m, d) => Date.UTC(y, m - 1, d) / 86400000
function serialToDate(n, date1904) {
  const whole = Math.floor(n)
  let base
  if (date1904) base = dayNum(1904, 1, 1)
  else base = whole < 60 ? dayNum(1899, 12, 31) : dayNum(1899, 12, 30)   // 1900年の閏年の扱い（openpyxl と同じ）
  const t = new Date((base + whole) * 86400000)
  return `${String(t.getUTCFullYear()).padStart(4, '0')}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`
}
export function colLetter(c) { let s = ''; c += 1; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26) } return s }
const colIndex = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1

// ---- ブックを読む -------------------------------------------------------------------------
export async function readWorkbook(buf) {
  const z = await unzip(buf)
  const wbXml = await z.text('xl/workbook.xml')
  if (!wbXml) throw new Error('Excel（.xlsx）のブックが見つかりません')
  const date1904 = /<(?:\w+:)?workbookPr[^>]*date1904\s*=\s*"(1|true)"/.test(wbXml)
  const rels = {}
  for (const m of ((await z.text('xl/_rels/workbook.xml.rels')) || '').matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)) { const a = attrs(m[0]); rels[a.Id] = a.Target }
  const sheets = []
  for (const m of wbXml.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)) {
    const a = attrs(m[0])
    let t = rels[a.id] || ''
    t = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '')
    sheets.push({ name: a.name, path: t })
  }
  const shared = []
  for (const m of ((await z.text('xl/sharedStrings.xml')) || '').matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>|<(?:\w+:)?si\/>/g)) shared.push(m[1] === undefined ? '' : textOf(m[1]))
  const stylesXml = (await z.text('xl/styles.xml')) || ''
  const fmts = { ...BUILTIN }
  for (const m of stylesXml.matchAll(/<(?:\w+:)?numFmt\b[^>]*>/g)) { const a = attrs(m[0]); fmts[Number(a.numFmtId)] = a.formatCode }
  const xfs = []
  const cellXfs = /<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(stylesXml)
  if (cellXfs) for (const m of cellXfs[1].matchAll(/<(?:\w+:)?xf\b[^>]*>/g)) xfs.push(fmts[Number(attrs(m[0]).numFmtId || 0)] ?? 'General')
  const cache = {}
  return {
    SheetNames: sheets.map((s) => s.name),
    // シートのセル：{ "B7": { value, z（書式）, row, col } }。最大の行・列も返す
    async sheet(name) {
      if (cache[name]) return cache[name]
      const s = sheets.find((x) => x.name === name)
      if (!s) return null
      const xml = (await z.text(s.path)) || ''
      const cells = {}
      let maxR = 0, maxC = -1
      for (const m of xml.matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        const a = attrs('<c ' + m[1] + '>')
        const ref = /^([A-Z]+)(\d+)$/.exec(a.r || '')
        if (!ref) continue
        const c = colIndex(ref[1]), r = Number(ref[2])
        const inner = m[2] || ''
        const vm = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner)
        const raw = vm ? unesc(vm[1]) : null
        const z = xfs[Number(a.s || 0)] ?? 'General'
        let value = null
        if (a.t === 's') value = raw === null ? null : shared[Number(raw)] ?? null
        else if (a.t === 'inlineStr') value = textOf(inner)
        else if (a.t === 'str') value = raw
        else if (a.t === 'b') value = raw === null ? null : raw === '1'
        else if (a.t === 'e') value = raw
        else if (raw !== null && raw !== '') {
          const isFloat = /[.eE]/.test(raw)
          const n = Number(raw)
          if (isDateFormat(z)) value = { date: serialToDate(n, date1904) }
          else value = isFloat ? { f: n } : n
        }
        cells[`${ref[1]}${r}`] = { value, z, row: r, col: ref[1] }
        if (r > maxR) maxR = r
        if (c > maxC) maxC = c
      }
      cache[name] = { cells, maxR, maxC }
      return cache[name]
    },
  }
}

// 行ごとのセルの配列（openpyxl の iter_rows と同じく、最大の列まで空のセルも含める）
export async function sheetRows(wb, name, minRow = 1) {
  const sh = await wb.sheet(name)
  if (!sh) return []
  const out = []
  for (let r = minRow; r <= sh.maxR; r++) {
    const row = []
    for (let c = 0; c <= sh.maxC; c++) {
      const col = colLetter(c)
      row.push(sh.cells[`${col}${r}`] || { value: null, z: 'General', row: r, col })
    }
    out.push(row)
  }
  return out
}

// ---- Python の値の扱い（str()・真偽）にそろえる ---------------------------------------------------
export function pyFloatRepr(x) {
  if (!Number.isFinite(x)) return Number.isNaN(x) ? 'nan' : x > 0 ? 'inf' : '-inf'
  if (x === 0) return Object.is(x, -0) ? '-0.0' : '0.0'
  const [mant, e] = x.toExponential().split('e')
  const exp = Number(e)
  const digits = mant.replace('-', '').replace('.', '')
  const sign = x < 0 ? '-' : ''
  if (exp < -4 || exp >= 16) {
    const m = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits
    return `${sign}${m}e${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`
  }
  let s
  if (exp >= 0) s = digits.length > exp + 1 ? `${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}` : `${digits.padEnd(exp + 1, '0')}.0`
  else s = `0.${'0'.repeat(-exp - 1)}${digits}`
  return sign + s
}
export const pyNum = (v) => (v !== null && typeof v === 'object' && 'f' in v ? v.f : v)
export const isPyNum = (v) => typeof v === 'number' || (v !== null && typeof v === 'object' && 'f' in v)
export function pyStr(v) {
  if (v === null || v === undefined) return 'None'
  if (typeof v === 'boolean') return v ? 'True' : 'False'
  if (typeof v === 'object' && 'date' in v) return `${v.date} 00:00:00`
  if (typeof v === 'object' && 'f' in v) return pyFloatRepr(v.f)
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : pyFloatRepr(v)
  return String(v)
}
export function pyTruthy(v) {
  if (v === null || v === undefined || v === '' || v === false) return false
  if (typeof v === 'number') return v !== 0
  if (typeof v === 'object' && 'f' in v) return v.f !== 0
  return true
}
