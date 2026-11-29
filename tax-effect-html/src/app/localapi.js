// ブラウザの中の「API」：Python 版（FastAPI：taxnote/app.py・notekit/webkit.py）と同じ答えを返す
//
// 画面のプログラム（src/ui）は Python 版のまま api.get('/api/...') を呼ぶ。サーバーの代わりに、ここで
// 保存（store.js）・計算（engine）・PDFの読み取り（pdf）・Excel（excelio.js）を呼んで答えを作る。
import * as classify from '../engine/classify.js'
import * as recover from '../engine/recover.js'
import * as taxlaw from '../engine/taxlaw.js'
import * as rv from '../engine/reviews.js'
import { computeAll } from '../engine/consol.js'
import { applyExtraction } from '../engine/ingest.js'
import { ACCT_TYPES, DEFAULT_COLUMNS, parseRows } from '../engine/journal.js'
import { DEFAULT_MAPPING, DTA_NOTE_ITEMS, DTL_NOTE_ITEMS, PERM_CATEGORY_LABELS, classifyRow } from '../engine/masters.js'
import { YEAR_LABELS, newCompany, newCy } from '../engine/models.js'
import { PRESETS, RATE_FIELDS, RATE_SETS } from '../engine/rates.js'
import { rollForward } from '../engine/rollover.js'
import { extractPdf } from '../pdf/index.js'
import { readAll } from '../pdf/text.js'
import { parseAmount } from '../pdf/pdfkit.js'
import { readSheetRows } from './excelio.js'
import { loadDemo } from './demo.js'
import { periodsOf } from './periods.js'

export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status } }

export function makeApi(store, opts = {}) {
  const sample = opts.sample            // デモの申告書PDF（code, fyEnd → bytes）
  const pageWordsOf = opts.pageWords || defaultPageWords
  let calcCache = null
  store.listeners.push(() => { calcCache = null })
  const who = (b) => (b || {})._who || ''

  const routes = [
    ['GET', /^\/api\/meta$/, () => ({
      rate_fields: RATE_FIELDS, rate_sets: RATE_SETS, presets: PRESETS,
      dta_items: DTA_NOTE_ITEMS, dtl_items: DTL_NOTE_ITEMS, reversals: recover.REVERSALS,
      perm_categories: PERM_CATEGORY_LABELS, class_periods: classify.PERIOD_LABELS,
      journal_columns: DEFAULT_COLUMNS, acct_types: ACCT_TYPES, years: YEAR_LABELS,
      mapping: DEFAULT_MAPPING, national_law: taxlaw.NATIONAL_LAW, local_law: taxlaw.LOCAL_LAW,
      defense_methods: taxlaw.DEFENSE_METHODS,
    })],
    ['GET', /^\/api\/state$/, () => {
      const j = store.getKv('journals') || {}
      const cys = store.allCy()
      const cyStatus = {}
      for (const [code, v] of Object.entries(cys)) {
        cyStatus[code] = {}
        for (const [y, cy] of Object.entries(v)) {
          cyStatus[code][y] = { exists: true, pdf: (cy.status || {}).pdf ?? null, reviewed: (cy.status || {}).reviewed ?? null,
            temp: (cy.temp || []).length, nol: (cy.nol || []).length, fy_start: cy.fy_start ?? null, fy_end: cy.fy_end ?? null }
        }
      }
      return {
        group: store.group(), companies: store.companies(), docs: store.docs(),
        consol_items: store.getKv('consol_items') || { unrealized: [], retained: [] },
        reviews: store.getKv('reviews') || {},
        journal: { filename: j.filename ?? null, doc: j.doc ?? null, count: (j.lines || []).length, errors: j.errors || [] },
        cy_status: cyStatus,
      }
    }],
    ['PUT', /^\/api\/group$/, async (m, body) => {
      const g = Object.fromEntries(Object.entries(body).filter(([k]) => !k.startsWith('_')))
      await store.setKv('group', { ...store.group(), ...g }, who(body))
      return store.group()
    }],
    ['POST', /^\/api\/companies$/, async (m, body) => {
      const cos = store.companies()
      const code = String(body.code || '').trim()
      if (!code || cos.some((c) => c.code === code)) throw new HttpError(400, '会社コードが空か、すでに使われています')
      const co = newCompany(code, body.name || code, { order: cos.length })
      for (const k of ['is_parent', 'tsg', 'large', 'foreign']) if (k in body) co[k] = !!body[k]
      cos.push(co)
      await store.setKv('companies', cos, who(body))
      const pn = { prior: ['2025-04-01', '2026-03-31'], cur: ['2026-04-01', '2027-03-31'] }
      for (const y of ['prior', 'cur']) {
        if (!store.getCy(code, y)) {
          const [st, en] = (body.periods || {})[y] || pn[y]
          const cy = newCy(st, en, body.preset || 'tokyo_large')
          if (co.foreign) cy.rates = { current: { flat: 0.25 }, near: { flat: 0.25 }, far: { flat: 0.25 }, old: {} }
          await store.setCy(code, y, cy, who(body), 'create')
        }
      }
      return co
    }],
    ['PUT', /^\/api\/companies\/([^/]+)$/, async (m, body) => {
      const code = decodeURIComponent(m[1])
      const cos = store.companies()
      for (const c of cos) {
        if (c.code === code) { for (const k of ['name', 'is_parent', 'tsg', 'large', 'foreign', 'order']) if (k in body) c[k] = body[k] } else if (body.is_parent) c.is_parent = false
      }
      await store.setKv('companies', cos, who(body))
      return cos
    }],
    // 単一HTML版だけ：当期の期末日を変えて、当期・前期・前々期の事業年度をまとめて変える（入力済みのデータは残す）
    ['PUT', /^\/api\/companies\/([^/]+)\/period$/, async (m, body) => {
      const code = decodeURIComponent(m[1])
      if (!store.companies().some((c) => c.code === code)) throw new HttpError(404, '会社がありません')
      const p = periodsOf(String(body.cur_end || ''))
      if (!p) throw new HttpError(400, '期末日の形が正しくありません（例：2027-03-31）')
      const changed = []
      for (const y of ['pp', 'prior', 'cur']) {
        const cy = store.getCy(code, y)
        if (!cy) continue
        const [st, en] = p[y]
        if (cy.fy_start === st && cy.fy_end === en) continue
        changed.push(`${YEAR_LABELS[y]}：${cy.fy_start}〜${cy.fy_end} → ${st}〜${en}`)
        cy.fy_start = st
        cy.fy_end = en
        await store.setCy(code, y, cy, who(body), 'period')
      }
      return { ok: true, changed }
    }],
    ['DELETE', /^\/api\/companies\/([^/]+)$/, async (m) => {
      const code = decodeURIComponent(m[1])
      await store.setKv('companies', store.companies().filter((c) => c.code !== code))
      await store.deleteCy(code)
      return { ok: true }
    }],
    ['GET', /^\/api\/cy\/([^/]+)\/([^/]+)$/, (m) => {
      const cy = store.getCy(decodeURIComponent(m[1]), decodeURIComponent(m[2]))
      if (!cy) throw new HttpError(404, 'データがありません')
      for (const r of (cy.temp || [])) r._guess = classifyRow(r.label ?? '', Number(r.closing || 0))
      return cy
    }],
    ['PUT', /^\/api\/cy\/([^/]+)\/([^/]+)$/, async (m, body) => {
      const w = who(body)
      const b = { ...body }
      delete b._who
      for (const r of (b.temp || [])) delete r._guess
      await store.setCy(decodeURIComponent(m[1]), decodeURIComponent(m[2]), b, w)
      return { ok: true }
    }],
    ['POST', /^\/api\/cy\/([^/]+)\/([^/]+)\/upload$/, async (m, body, file) => {
      const code = decodeURIComponent(m[1]), year = decodeURIComponent(m[2])
      const cy = store.getCy(code, year)
      if (!cy) throw new HttpError(404, 'データがありません')
      if (!file) throw new HttpError(400, 'ファイルがありません')
      const data = new Uint8Array(await file.arrayBuffer())
      let ext
      try { ext = await extractPdf(data, cy.fy_end ?? null) } catch (e) { throw new HttpError(400, `PDFを読み取れませんでした：${e.message}`) }
      // 申告書の事業年度が、取り込む年度と違うときは知らせる（実物の配置の申告書で、事業年度が読めたとき）
      if (ext.period && cy.fy_end && ext.period.end !== cy.fy_end) {
        ext.messages = [`この申告書の事業年度は ${ext.period.start}〜${ext.period.end} です。取り込もうとしている年度（${cy.fy_start}〜${cy.fy_end}）と違います。会社・年度を確かめてください`, ...(ext.messages || [])]
      }
      const docId = await store.addDoc(code, year, file.name || '申告書.pdf', data, 'return', ext)
      return { doc: docId, extraction: ext }
    }],
    ['POST', /^\/api\/docs\/(\d+)\/apply$/, async (m, body) => {
      const d = store.doc(Number(m[1]))
      if (!d || !d.extraction) throw new HttpError(404, '取込み結果がありません')
      const cy = store.getCy(d.code, d.year)
      const msgs = applyExtraction(cy, d.id, d.extraction, d.sha256)
      await store.setCy(d.code, d.year, cy, who(body), `apply_pdf:${d.id}`)
      return { messages: msgs }
    }],
    ['POST', /^\/api\/cy\/([^/]+)\/([^/]+)\/assign$/, async (m, body) => {
      const code = decodeURIComponent(m[1]), year = decodeURIComponent(m[2])
      const cy = store.getCy(code, year)
      const path = body.path
      const value = Number(body.value)
      const parts = path.split('.')
      if (['temp', 'nol', 'perm'].includes(parts[0])) {
        const row = (cy[parts[0]] || []).find((r) => r.id === parts[1])
        if (!row) throw new HttpError(404, '行が見つかりません')
        row[parts[2]] = value
      } else if (parts[0] === 'pl') cy.pl[parts[1]] = value
      else if (parts[0] === 'classification') cy.classification.history[Number(parts[2])][parts[3]] = value
      else cy[parts[0]] = value
      if (!cy.src) cy.src = {}
      cy.src[path] = { type: 'pdf', doc: body.doc, page: body.page, bbox: body.bbox, text: body.text ?? null,
        form: body.form || '手で割当て', row_label: body.row_label || '' }
      await store.setCy(code, year, cy, who(body), `assign:${path}`)
      return { ok: true }
    }],
    ['POST', /^\/api\/journals$/, async (m, body, file) => {
      if (!file) throw new HttpError(400, 'ファイルがありません')
      const data = new Uint8Array(await file.arrayBuffer())
      const g = store.group()
      let parsed
      try {
        const { rows, sheet } = await readSheetRows(data)
        parsed = parseRows(rows, sheet, g.journal_columns)
      } catch (e) { throw new HttpError(400, `Excel を読み取れませんでした：${e.message}`) }
      const docId = await store.addDoc('', '', file.name || '連結仕訳.xlsx', data, 'journal', null)
      for (const ln of parsed.lines) { ln.file = file.name; ln.doc = docId; ln.sheet = parsed.sheet }
      await store.setKv('journals', { doc: docId, filename: file.name, lines: parsed.lines, errors: parsed.errors })
      return { count: parsed.lines.length, errors: parsed.errors }
    }],
    ['GET', /^\/api\/journals$/, () => store.getKv('journals') || { lines: [], errors: [] }],
    ['PUT', /^\/api\/consol_items$/, async (m, body) => {
      const data = { unrealized: body.unrealized || [], retained: body.retained || [] }
      for (const k of Object.keys(data)) data[k].forEach((row, i) => { row.id = String(row.id || `${k[0]}${i + 1}`) })
      await store.setKv('consol_items', data, who(body))
      return data
    }],
    ['GET', /^\/api\/calc$/, () => { if (!calcCache) calcCache = computeAll(store.state()); return calcCache }],
    ['POST', /^\/api\/demo$/, async () => ({ messages: await loadDemo(store, sample) })],
    ['POST', /^\/api\/rollforward$/, async (m, body) => ({ messages: await rollForward(store, who(body)) })],
    ['POST', /^\/api\/reset$/, async () => { await store.reset(); return { ok: true } }],
    // ---- 共通（notekit/webkit.py） ----
    ['GET', /^\/api\/docs$/, () => store.docs()],
    ['GET', /^\/api\/docs\/(\d+)$/, (m) => { const d = store.doc(Number(m[1])); if (!d) throw new HttpError(404, '原資料が見つかりません'); return d }],
    ['GET', /^\/api\/docs\/(\d+)\/verify$/, async (m) => {
      if (!store.doc(Number(m[1]))) throw new HttpError(404, '原資料が見つかりません（データを入れ直した後なら、画面を更新してください）')
      return store.verifyDoc(Number(m[1]))
    }],
    ['GET', /^\/api\/docs\/(\d+)\/page\/(\d+)\/words$/, async (m) => {
      const bytes = store.docBytes(Number(m[1]))
      if (!bytes) throw new HttpError(404, '原資料が見つかりません（データを入れ直した後なら、画面を更新してください）')
      return pageWordsOf(store.doc(Number(m[1])).sha256, bytes, Number(m[2]))   // 控えは原本のハッシュ値で区別
    }],
    ['GET', /^\/api\/audit$/, (m, body, file, q) => store.audit(q.get('target'), Number(q.get('limit') || 200))],
    ['GET', /^\/api\/reviews$/, () => store.getKv(rv.KEY) || {}],
    ['POST', /^\/api\/reviews$/, async (m, body) => {
      if (!body.node) throw new HttpError(400, '対象の数値（node）がありません')
      const data = store.getKv(rv.KEY) || {}
      try { rv.apply(data, body.node, body.action || '', body._who || '', body.text || '', body.comment_id ?? null, body.label || '', body.value ?? null) } catch (e) { throw new HttpError(400, e.message) }
      await store.setKv(rv.KEY, data, body._who || '')
      return data
    }],
    ['POST', /^\/api\/reviews\/import$/, async (m, body) => {
      if (!(body.kind === undefined || body.kind === null || body.kind === 'notekit-reviews')) throw new HttpError(400, '閲覧用HTMLの「確認・コメントを書き出す」で作ったデータではありません')
      let data = store.getKv(rv.KEY) || {}
      let n
      try { [data, n] = rv.importItems(data, body.items, body.by || '') } catch (e) { throw new HttpError(400, e.message) }
      await store.setKv(rv.KEY, data, body._who || body.by || '')
      return { reviews: data, count: n }
    }],
  ]

  return async function localApi(method, url, body, file) {
    const [path, query] = url.split('?')
    const q = new URLSearchParams(query || '')
    for (const [mth, re, fn] of routes) {
      if (mth !== method) continue
      const m = re.exec(path)
      if (m) return fn(m, body || {}, file, q)
    }
    throw new HttpError(404, `使えない操作です：${method} ${path}`)
  }
}

// ---- PDFのページの文字と座標（数字を押して割り当てるときに使う） -------------------------
const wordCache = new Map()
/** Python 版の page_words と同じ形（width・height・pages・words[{text, bbox, amount}]）。
 *  実物の申告書の「1マス1桁」の金額は、同じ行で並んだ数字をつなげた1つの数字としても押せるようにする */
export async function defaultPageWords(docKey, bytes, pageNo) {
  const docId = docKey
  const key = `${docId}:${pageNo}`
  if (wordCache.has(key)) return wordCache.get(key)
  const { pages } = await readAll(bytes)
  if (pageNo < 1 || pageNo > pages.length) throw new HttpError(404, `ページ ${pageNo} はありません（全 ${pages.length} ページ）`)
  for (const pg of pages) {
    const words = pg.words.map((w) => ({ text: w.text, bbox: [w.x0, w.top, w.x1, w.bottom], amount: parseAmount(w.text) }))
    // 1マス1桁の数字：同じ高さで、すき間 18pt 以内に並んだ1桁の数字を1つにまとめる
    const singles = pg.words.filter((w) => /^\d$/.test(w.text.normalize('NFKC'))).sort((a, b) => a.top - b.top || a.x0 - b.x0)
    const used = new Set()
    for (let i = 0; i < singles.length; i++) {
      if (used.has(i)) continue
      const run = [i]
      for (let j = i + 1; j < singles.length; j++) {
        const a = singles[run[run.length - 1]], b = singles[j]
        if (Math.abs(a.top - b.top) > 2) continue
        if (b.x0 - a.x1 > 18) break
        if (b.x0 >= a.x1 - 1) run.push(j)
      }
      if (run.length >= 2) {
        const ws = run.map((k) => singles[k])
        run.forEach((k) => used.add(k))
        const text = ws.map((w) => w.text.normalize('NFKC')).join('')
        words.push({ text, bbox: [ws[0].x0, Math.min(...ws.map((w) => w.top)), ws[ws.length - 1].x1, Math.max(...ws.map((w) => w.bottom))], amount: Number(text), boxes: true })
      }
    }
    // まとめた1桁の数字は、1つずつでは押せないようにする（押し間違いを防ぐ）
    const usedWords = new Set([...used].map((k) => singles[k]))
    const out = words.filter((w, idx) => !(idx < pg.words.length && usedWords.has(pg.words[idx])))
    wordCache.set(`${docId}:${pg.pno}`, { width: pg.width, height: pg.height, pages: pages.length, words: out })
  }
  return wordCache.get(key)
}
