// Excel（.xlsx）の書き出し（単一HTML版用・外部の部品を使わない）
// PC版が使う openpyxl と同じ使い方（シート・セル・値・数式・書式・列幅・固定・フィルター・入力規則）で書けるようにし、
// PC版と同じセル（値・数式・書式）を作る（tests/test_web_export.py で PC版の出力とセルごとに照合している）。
//   値：数値・文字・{ date: "YYYY-MM-DD" }（Excel の日付のシリアル値で書く）。"=" で始まる文字は数式
//   書式：font { b, sz, color }・fill（"RRGGBB"）・numFmt（"#,##0.00" など）・align { wrap, horizontal, vertical }
//   cell.text = true（または sheet.allText・book.allText）：利用者が入力した文字は「=」で始まっても数式にせず文字として書く
// .xlsx は ZIP の中の XML。ZIP はブラウザ標準の CompressionStream で圧縮する（ない環境では無圧縮）。

export function colLetter(n) {   // 1 → A、27 → AA
  let s = ''
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s
  return s
}
export function colIndex(letters) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n }
const parseRef = (ref) => { const m = /^([A-Z]+)(\d+)$/.exec(ref); return { col: colIndex(m[1]), row: Number(m[2]) } }

class Cell {
  constructor(row, col) { this.row = row; this.col = col; this.value = null; this.font = null; this.fill = null; this.numFmt = null; this.align = null; this.text = false }
  get ref() { return colLetter(this.col) + this.row }
}

class Sheet {
  constructor(title) { this.title = title; this.cells = new Map(); this.widths = {}; this.heights = {}; this.freeze = null; this.filter = null; this.validations = []; this.allText = false }
  // openpyxl の ws.cell(row, column, value)：値が null・undefined のときは今の値を変えない
  cell(row, col, value) {
    const key = row * 20000 + col
    let c = this.cells.get(key)
    if (!c) { c = new Cell(row, col); this.cells.set(key, c) }
    if (value !== null && value !== undefined) c.value = value
    return c
  }
  at(ref, value) { const { row, col } = parseRef(ref); return this.cell(row, col, value) }
  setWidth(letter, w) { this.widths[letter] = w }
  width(letter) { return this.widths[letter] ?? 13 }   // openpyxl の列幅の既定値
}

export class Book {
  constructor() { this.sheets = [new Sheet('Sheet')]; this.allText = false }
  get active() { return this.sheets[0] }
  createSheet(title, index) {
    const s = new Sheet(title)
    if (index === undefined) this.sheets.push(s); else this.sheets.splice(index, 0, s)
    return s
  }
  async save() { return writeXlsx(this) }
}

// ---- XML ------------------------------------------------------------------------------------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')   // XML に書けない制御文字は除く
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const BUILTIN_FMT = { General: 0, '0': 1, '0.00': 2, '#,##0': 3, '#,##0.00': 4, '0%': 9, '0.00%': 10, '0.00E+00': 11, '@': 49 }
const serial = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000) }

function styles(book) {
  const fonts = ['<font><name val="Calibri"/><family val="2"/><color theme="1"/><sz val="11"/><scheme val="minor"/></font>']
  const fills = ['<fill><patternFill/></fill>', '<fill><patternFill patternType="gray125"/></fill>']
  const fmts = []
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']
  const fontIx = new Map(), fillIx = new Map(), fmtIx = new Map(), xfIx = new Map()
  const fontOf = (f) => {
    if (!f) return 0
    const x = '<font>' + (f.b ? '<b val="1"/>' : '') + (f.sz ? `<sz val="${f.sz}"/>` : '') + (f.color ? `<color rgb="00${f.color}"/>` : '') + '</font>'
    if (!fontIx.has(x)) { fontIx.set(x, fonts.length); fonts.push(x) }
    return fontIx.get(x)
  }
  const fillOf = (c) => {
    if (!c) return 0
    const x = `<fill><patternFill patternType="solid"><fgColor rgb="00${c}"/><bgColor rgb="00000000"/></patternFill></fill>`
    if (!fillIx.has(x)) { fillIx.set(x, fills.length); fills.push(x) }
    return fillIx.get(x)
  }
  const fmtOf = (f) => {
    if (!f || f === 'General') return 0
    if (f in BUILTIN_FMT) return BUILTIN_FMT[f]
    if (!fmtIx.has(f)) { fmtIx.set(f, 164 + fmts.length); fmts.push(`<numFmt numFmtId="${164 + fmts.length}" formatCode="${esc(f)}"/>`) }
    return fmtIx.get(f)
  }
  const xfOf = (c) => {
    if (!c.font && !c.fill && !c.numFmt && !c.align) return 0
    const fo = fontOf(c.font), fi = fillOf(c.fill), nf = fmtOf(c.numFmt)
    const a = c.align
    const al = a ? '<alignment' + (a.horizontal ? ` horizontal="${a.horizontal}"` : '') + (a.vertical ? ` vertical="${a.vertical}"` : '') + (a.wrap ? ' wrapText="1"' : '') + '/>' : ''
    const x = `<xf numFmtId="${nf}" fontId="${fo}" fillId="${fi}" borderId="0" xfId="0"` + (nf ? ' applyNumberFormat="1"' : '') + (fo ? ' applyFont="1"' : '') +
      (fi ? ' applyFill="1"' : '') + (al ? ' applyAlignment="1">' + al + '</xf>' : '/>')
    if (!xfIx.has(x)) { xfIx.set(x, xfs.length); xfs.push(x) }
    return xfIx.get(x)
  }
  for (const s of book.sheets) for (const c of s.cells.values()) c._s = xfOf(c)
  return HEAD + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    (fmts.length ? `<numFmts count="${fmts.length}">${fmts.join('')}</numFmts>` : '') +
    `<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills>` +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
}

function sheetXml(s, idx, sst, allText) {
  // 空の文字（""）は空のセルとして書く（openpyxl と同じ。読み戻すと空欄）
  const cells = [...s.cells.values()].filter((c) => (c.value !== null && c.value !== '') || c._s).sort((a, b) => a.row - b.row || a.col - b.col)
  let maxR = 1, maxC = 1
  for (const c of cells) { maxR = Math.max(maxR, c.row); maxC = Math.max(maxC, c.col) }
  const rows = new Map()
  for (const c of cells) {
    let x = `<c r="${c.ref}"` + (c._s ? ` s="${c._s}"` : '')
    const v = c.value
    if (v === null || v === '') x += '/>'
    else if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new Error(`Excel に書けない数値（${v}）があります：${s.title}!${c.ref}`)
      x += `><v>${String(v)}</v></c>`
    }
    else if (typeof v === 'boolean') x += ` t="b"><v>${v ? 1 : 0}</v></c>`
    else if (typeof v === 'object' && v.date) x += `><v>${serial(v.date)}</v></c>`
    else if (typeof v === 'string' && v.startsWith('=') && v.length > 1 && !c.text && !s.allText && !allText) x += `><f>${esc(v.slice(1))}</f><v></v></c>`
    else x += ` t="s"><v>${sst(String(v).slice(0, 32767))}</v></c>`   // 32,767字を超える文字は切る（openpyxl と同じ）
    if (!rows.has(c.row)) rows.set(c.row, [])
    rows.get(c.row).push(x)
  }
  for (const r of Object.keys(s.heights)) if (!rows.has(Number(r))) rows.set(Number(r), [])
  const rowXml = [...rows.keys()].sort((a, b) => a - b).map((r) =>
    `<row r="${r}"` + (s.heights[r] ? ` ht="${s.heights[r]}" customHeight="1"` : '') + '>' + rows.get(r).join('') + '</row>').join('')
  let view = `<sheetView workbookViewId="0"${idx === 0 ? ' tabSelected="1"' : ''}`
  if (s.freeze && s.freeze !== 'A1') {
    const { row, col } = parseRef(s.freeze)
    const pane = row > 1 && col > 1 ? 'bottomRight' : row > 1 ? 'bottomLeft' : 'topRight'
    view += '><pane' + (col > 1 ? ` xSplit="${col - 1}"` : '') + (row > 1 ? ` ySplit="${row - 1}"` : '') +
      ` topLeftCell="${s.freeze}" activePane="${pane}" state="frozen"/><selection pane="${pane}" activeCell="${s.freeze}" sqref="${s.freeze}"/></sheetView>`
  } else view += '/>'
  const cols = Object.entries(s.widths).map(([l, w]) => [colIndex(l), w]).sort((a, b) => a[0] - b[0])
    .map(([j, w]) => `<col min="${j}" max="${j}" width="${w}" customWidth="1"/>`).join('')
  const dv = s.validations.map((v) => `<dataValidation type="list"${v.allowBlank ? ' allowBlank="1"' : ''} sqref="${v.sqref}"><formula1>${esc(v.formula1)}</formula1></dataValidation>`).join('')
  return HEAD + `<worksheet ${NS}><sheetPr><outlinePr summaryBelow="1" summaryRight="1"/></sheetPr>` +
    `<dimension ref="A1:${colLetter(maxC)}${maxR}"/><sheetViews>${view}</sheetViews><sheetFormatPr baseColWidth="8" defaultRowHeight="15"/>` +
    (cols ? `<cols>${cols}</cols>` : '') + `<sheetData>${rowXml}</sheetData>` +
    (s.filter ? `<autoFilter ref="${s.filter}"/>` : '') +
    (dv ? `<dataValidations count="${s.validations.length}">${dv}</dataValidations>` : '') +
    '<pageMargins left="0.75" right="0.75" top="1" bottom="1" header="0.5" footer="0.5"/></worksheet>'
}

async function writeXlsx(book) {
  const strings = [], sIx = new Map()
  const sst = (t) => { if (!sIx.has(t)) { sIx.set(t, strings.length); strings.push(t) } return sIx.get(t) }
  const styleXml = styles(book)
  const sheets = book.sheets.map((s, i) => sheetXml(s, i, sst, book.allText))
  const quote = (t) => `'${t.replace(/'/g, "''")}'`
  const names = book.sheets.map((s, i) => (s.filter ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(quote(s.title))}!${s.filter.split(':').map((r) => r.replace(/^([A-Z]+)(\d+)$/, '$$$1$$$2')).join(':')}</definedName>` : '')).join('')
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  const files = [
    ['[Content_Types].xml', HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      book.sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>'],
    ['_rels/.rels', HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>'],
    ['docProps/app.xml', HEAD + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Excel</Application></Properties>'],
    ['docProps/core.xml', HEAD + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
      'xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>連結金融商品注記ツール</dc:creator>' +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`],
    ['xl/workbook.xml', HEAD + `<workbook ${NS}><workbookPr/><bookViews><workbookView activeTab="0"/></bookViews><sheets>` +
      book.sheets.map((s, i) => `<sheet name="${esc(s.title)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets>' +
      (names ? `<definedNames>${names}</definedNames>` : '') + '<calcPr calcId="124519" fullCalcOnLoad="1"/></workbook>'],
    ['xl/_rels/workbook.xml.rels', HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      book.sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${book.sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `<Relationship Id="rId${book.sheets.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`],
    ['xl/styles.xml', styleXml],
    ...sheets.map((x, i) => [`xl/worksheets/sheet${i + 1}.xml`, x]),
    ['xl/sharedStrings.xml', HEAD + `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">` +
      strings.map((t) => `<si><t xml:space="preserve">${esc(t)}</t></si>`).join('') + '</sst>'],
  ]
  return zip(files.map(([name, text]) => ({ name, data: text })))
}

// ---- ZIP ------------------------------------------------------------------------------------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })()
function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0 }
async function deflateRaw(u8) {
  if (typeof CompressionStream === 'undefined') return null
  try {
    const out = new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw')))
    return new Uint8Array(await out.arrayBuffer())
  } catch { return null }
}
// files：[{ name, data（Uint8Array または文字） }] → ZIP（Uint8Array）。名前は UTF-8（日本語のファイル名も可）
export async function zip(files) {
  const enc = new TextEncoder()
  const t = new Date()
  const dosTime = (t.getHours() << 11) | (t.getMinutes() << 5) | Math.floor(t.getSeconds() / 2)
  const dosDate = ((Math.max(t.getFullYear(), 1980) - 1980) << 9) | ((t.getMonth() + 1) << 5) | t.getDate()
  const parts = [], central = []
  let offset = 0
  for (const f of files) {
    const raw = typeof f.data === 'string' ? enc.encode(f.data) : f.data
    const name = enc.encode(f.name)
    const crc = crc32(raw)
    const comp = await deflateRaw(raw)
    const useDeflate = comp && comp.length < raw.length
    const body = useDeflate ? comp : raw
    const h = new DataView(new ArrayBuffer(30))
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, useDeflate ? 8 : 0, true)
    h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true); h.setUint32(14, crc, true); h.setUint32(18, body.length, true)
    h.setUint32(22, raw.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true)
    parts.push(new Uint8Array(h.buffer), name, body)
    const c = new DataView(new ArrayBuffer(46))
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, useDeflate ? 8 : 0, true)
    c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true); c.setUint32(16, crc, true); c.setUint32(20, body.length, true)
    c.setUint32(24, raw.length, true); c.setUint16(28, name.length, true); c.setUint32(42, offset, true)
    central.push(new Uint8Array(c.buffer), name)
    offset += 30 + name.length + body.length
  }
  const cdSize = central.reduce((s, x) => s + x.length, 0)
  const e = new DataView(new ArrayBuffer(22))
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true)
  e.setUint32(12, cdSize, true); e.setUint32(16, offset, true)
  const all = [...parts, ...central, new Uint8Array(e.buffer)]
  const out = new Uint8Array(all.reduce((s, x) => s + x.length, 0))
  let p = 0
  for (const x of all) { out.set(x, p); p += x.length }
  return out
}
