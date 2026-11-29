// PDF の文字と座標（ブラウザの中の pdf.js で読む。外部へは送らない）
//
// pdf.js の「文字のかたまり（item）」を、1文字ずつの位置に分けてから、
//   - token：空白で区切った文字のかたまり（座標つき）
//   - word ：pdfplumber の extract_words と同じ考え方で、すき間が3pt以下の文字をつなげたもの
// を作る。座標は「ページの左上が原点・下向きが正」（Python 版の pdfplumber と同じ向き）。
//
// 文字の正規化：NFKC（全角英数→半角、⾦（部首の文字）→金 など）に加えて、
// NFKC では直らない部首の文字（⻑→長、⺠→民、⻘→青 など）を変換表で直す。

let PDFJS = null
/** pdf.js（pdfjsLib）を渡す。ブラウザでは window.pdfjsLib、試験では Node の pdfjs-dist */
export function setPdfjs(lib) { PDFJS = lib }
export function pdfjs() {
  if (!PDFJS && typeof window !== 'undefined' && window.pdfjsLib) PDFJS = window.pdfjsLib
  if (!PDFJS) throw new Error('PDFを読む部品（pdf.js）が読み込まれていません')
  return PDFJS
}

// NFKC で直らない「CJK部首補助」の文字（申告ソフト・ブラウザの PDF で使われることがある）
const RADICALS = {
  '⺀': '冫', '⺁': '厂', '⺃': '乚', '⺅': '亻', '⺇': '几', '⺈': '刀', '⺊': '卜', '⺋': '卩', '⺌': '小', '⺍': '小',
  '⺎': '尢', '⺏': '尣', '⺐': '尢', '⺑': '尣', '⺒': '巳', '⺓': '幺', '⺔': '彑', '⺖': '忄', '⺗': '心', '⺘': '扌',
  '⺙': '攵', '⺛': '旡', '⺜': '日', '⺝': '月', '⺞': '歺', '⺟': '母', '⺠': '民', '⺡': '氵', '⺢': '氺', '⺣': '灬',
  '⺤': '爫', '⺥': '爫', '⺦': '丬', '⺧': '牛', '⺨': '犭', '⺩': '王', '⺪': '疋', '⺫': '目', '⺬': '示', '⺭': '礻',
  '⺮': '竹', '⺯': '糸', '⺰': '纟', '⺱': '罓', '⺲': '罒', '⺳': '网', '⺴': '罒', '⺵': '罒', '⺶': '羊', '⺷': '羊',
  '⺸': '羊', '⺹': '耂', '⺺': '肀', '⺻': '聿', '⺼': '月', '⺽': '臼', '⺾': '艹', '⺿': '艹', '⻀': '艹', '⻁': '虎',
  '⻂': '衤', '⻃': '襾', '⻄': '西', '⻅': '见', '⻆': '角', '⻇': '角', '⻈': '讠', '⻉': '贝', '⻊': '足', '⻋': '车',
  '⻌': '辶', '⻍': '辶', '⻎': '辶', '⻏': '阝', '⻐': '金', '⻑': '長', '⻒': '镸', '⻓': '长', '⻔': '门', '⻕': '阝',
  '⻖': '阝', '⻗': '雨', '⻘': '青', '⻙': '韦', '⻚': '页', '⻛': '风', '⻜': '飞', '⻝': '食', '⻞': '食', '⻟': '食',
  '⻠': '饣', '⻡': '首', '⻢': '马', '⻣': '骨', '⻤': '鬼', '⻥': '鱼', '⻦': '鸟', '⻧': '卤', '⻨': '麦', '⻩': '黄',
  '⻪': '黾', '⻫': '斉', '⻬': '齐', '⻭': '歯', '⻮': '齿', '⻯': '竜', '⻰': '龙', '⻱': '龜', '⻲': '亀', '⻳': '龟',
}
const RAD_RE = new RegExp('[' + Object.keys(RADICALS).join('') + ']', 'g')

/** 文字の正規化（NFKC ＋ 部首の文字の変換） */
export function norm(s) {
  return String(s || '').normalize('NFKC').replace(RAD_RE, (c) => RADICALS[c])
}

// 丸数字（行番号に使われる）。① 〜 ⑳・㉑ 〜 ㉟・㊱ 〜 ㊿
export function circledValue(ch) {
  const c = ch.codePointAt(0)
  if (c >= 0x2460 && c <= 0x2473) return c - 0x2460 + 1
  if (c >= 0x3251 && c <= 0x325f) return c - 0x3251 + 21
  if (c >= 0x32b1 && c <= 0x32bf) return c - 0x32b1 + 36
  return null
}

// 全角相当の文字か（幅の見込みに使う）
function isWide(ch) {
  const c = ch.codePointAt(0)
  return c >= 0x1100 && !(c >= 0xff61 && c <= 0xff9f)
}

const DESCENT = 0.12   // 文字の下端（ベースラインから下へ文字の大きさの12%）

/** 1ページの文字（chars）と、空白で区切ったかたまり（tokens） */
export async function readPage(page) {
  const vp = page.getViewport({ scale: 1 })
  const W = vp.width, H = vp.height
  const tc = await page.getTextContent()
  const chars = []
  let seq = 0
  for (const it of tc.items) {
    if (!it.str) continue
    const [a, b, c, d, e, f] = it.transform
    const size = Math.hypot(c, d) || Math.hypot(a, b) || it.height || 10
    if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6) {
      // 回転した文字：位置だけ1つにまとめて扱う（申告書の金額は横書きのため、読み取りには使わない）
      const x0 = e, base = H - f
      chars.push({ ch: it.str, x0, x1: x0 + Math.max(it.width, size), top: base - size * (1 - DESCENT), bottom: base + size * DESCENT, size, seq: seq++, rot: true })
      continue
    }
    const glyphs = [...it.str]
    const units = glyphs.map((g) => (isWide(g) ? 1 : 0.5))
    const total = units.reduce((s, u) => s + u, 0) || 1
    const width = it.width || total * size
    let x = e
    const base = H - f
    glyphs.forEach((g, k) => {
      const w = width * units[k] / total
      chars.push({ ch: g, x0: x, x1: x + w, top: base - size * (1 - DESCENT), bottom: base + size * DESCENT, size, seq: seq++ })
      x += w
    })
  }
  // かたまり（空白で区切る。同じ item の中の連続した文字）
  const tokens = []
  let cur = null
  const flush = () => { if (cur) { cur.n = norm(cur.t); tokens.push(cur); cur = null } }
  for (const ch of chars) {
    if (/\s/.test(ch.ch)) { flush(); continue }
    if (cur && ch.seq === cur.lastSeq + 1 && Math.abs(ch.top - cur.top) < 0.5 && ch.x0 - cur.x1 < ch.size * 0.6 && ch.x0 - cur.x1 > -ch.size * 0.3 && !ch.rot && !cur.rot) {
      cur.t += ch.ch; cur.x1 = ch.x1; cur.lastSeq = ch.seq
      cur.bottom = Math.max(cur.bottom, ch.bottom)
    } else {
      flush()
      cur = { t: ch.ch, x0: ch.x0, x1: ch.x1, top: ch.top, bottom: ch.bottom, size: ch.size, lastSeq: ch.seq, rot: !!ch.rot }
    }
  }
  flush()
  return { width: W, height: H, chars, tokens }
}

/** pdfplumber の extract_words と同じ考え方で、文字を単語にまとめる（すき間3pt以下・空白で区切る） */
export function wordsOf(chars, xTol = 3, yTol = 3) {
  const cs = chars.filter((c) => !c.rot)
  // 行にまとめる（上端の差が yTol 以内）
  const sorted = [...cs].sort((a, b) => a.top - b.top || a.x0 - b.x0)
  const lines = []
  for (const c of sorted) {
    const L = lines[lines.length - 1]
    if (L && Math.abs(L.top - c.top) <= yTol) L.chars.push(c)
    else lines.push({ top: c.top, chars: [c] })
  }
  const words = []
  for (const L of lines) {
    const row = L.chars.sort((a, b) => a.x0 - b.x0)
    let w = null
    for (const c of row) {
      if (/\s/.test(c.ch)) { if (w) { words.push(w); w = null } continue }
      if (w && c.x0 - w.x1 <= xTol) {
        w.text += c.ch; w.x1 = Math.max(w.x1, c.x1); w.top = Math.min(w.top, c.top); w.bottom = Math.max(w.bottom, c.bottom)
      } else {
        if (w) words.push(w)
        w = { text: c.ch, x0: c.x0, x1: c.x1, top: c.top, bottom: c.bottom }
      }
    }
    if (w) words.push(w)
  }
  return words
}

/** 単語を行にまとめた全文（様式の判定に使う） */
export function textOf(words, tol = 3) {
  const ws = [...words].sort((a, b) => Math.round(a.top) - Math.round(b.top) || a.x0 - b.x0)
  const lines = []
  for (const w of ws) {
    const L = lines[lines.length - 1]
    if (L && Math.abs(L[0].top - w.top) <= tol) L.push(w)
    else lines.push([w])
  }
  return lines.map((l) => l.sort((a, b) => a.x0 - b.x0).map((w) => w.text).join(' ')).join('\n')
}

/** PDF を開く（bytes：Uint8Array） */
export async function openPdf(bytes) {
  const lib = pdfjs()
  const task = lib.getDocument({ data: bytes.slice ? bytes.slice(0) : bytes, verbosity: 0, isEvalSupported: false, disableFontFace: false,
    cMapPacked: true, useSystemFonts: false, ...(globalThis.__PDF_CMAP_FACTORY ? { CMapReaderFactory: globalThis.__PDF_CMAP_FACTORY } : {}),
    ...(globalThis.__PDF_FONT_FACTORY ? { StandardFontDataFactory: globalThis.__PDF_FONT_FACTORY } : {}) })
  return task.promise
}

/** すべてのページの文字と座標 */
export async function readAll(bytes) {
  const doc = await openPdf(bytes)
  const pages = []
  let meta = {}
  try { meta = (await doc.getMetadata()).info || {} } catch { meta = {} }
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const pg = await readPage(page)
    pg.pno = p
    pg.words = wordsOf(pg.chars)
    pg.text = textOf(pg.words)
    pages.push(pg)
    page.cleanup()
  }
  await doc.destroy()
  return { pages, meta }
}
