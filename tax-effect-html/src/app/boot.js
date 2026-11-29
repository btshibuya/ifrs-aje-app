// 起動の準備（画面のプログラムより先に動く）
//   1. このHTML自身の中身を控える（閲覧用HTMLを書き出すときに使う）
//   2. PDFを読む部品（pdf.js）・Excel の部品（ExcelJS）を、HTMLに埋め込んだものから使えるようにする
//   3. 保存（ブラウザの中の IndexedDB）を開き、Python 版の API の代わり（window.__localApi）を用意する
//   4. 申告書のページ画像（window.__pageImage）・原本を開く・Excel出力などの「ファイル」の操作を用意する
import { Store } from './store.js'
import { makeApi } from './localapi.js'
import { setPdfjs, openPdf } from '../pdf/text.js'
import { setExcelJS } from './excelio.js'
import { sampleName } from './demo.js'

export const SOURCE = '<!DOCTYPE html>\n' + document.documentElement.outerHTML

const json = (id) => { const el = document.getElementById(id); return el ? JSON.parse(el.textContent) : null }
export function b64ToBytes(b64) {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
export function bytesToB64(bytes) {
  let s = ''
  const CH = 0x8000
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH))
  return btoa(s)
}

// ---- pdf.js（ワーカーは同じ画面の中で動かす：ファイルを開くだけで動くように） ----
const lib = window.pdfjsLib
if (lib) {
  setPdfjs(lib)
  const CMAPS = json('data-cmaps') || {}
  // 日本語の文字の対応表（CMap）も埋め込み、インターネットにつながっていなくても読めるようにする
  globalThis.__PDF_CMAP_FACTORY = class {
    constructor() { /* noop */ }
    async fetch({ name }) {
      const b = CMAPS[name]
      if (!b) throw new Error(`文字の対応表（CMap）${name} がありません`)
      return { cMapData: b64ToBytes(b), compressionType: 1 }
    }
  }
}
if (window.ExcelJS) setExcelJS(window.ExcelJS)

// ---- 保存と API ----
export const VIEWER = !!window.VIEWER_MODE
export const store = new Store({ persist: !VIEWER })
const SAMPLES = json('data-samples') || {}
export const GOLDEN = json('data-golden') || null
const api = makeApi(store, {
  sample: async (code, en) => {
    const b = SAMPLES[sampleName(code, en)]
    if (!b) throw new Error(`デモの申告書PDFがありません：${sampleName(code, en)}`)
    return b64ToBytes(b)
  },
})

let readyErr = null
const FIRST_RUN_KEY = 'BT_TaxEffectTool_v1.firstRunDone'   // はじめて開いたしるし（下の firstRunDemo）
export const READY = (async () => {
  if (VIEWER) {
    const d = window.VIEWER_DATA
    const files = {}
    for (const [k, v] of Object.entries(d.files || {})) files[k] = b64ToBytes(v)
    await store.loadAll({ ...d.store, files })
  } else {
    await store.open()
    await firstRunDemo()
  }
})().catch((e) => { readyErr = e; console.error(e) })

// はじめて開いたとき（このブラウザの中にデータが何もないとき）は、デモデータ（架空の4社・連結仕訳）を入れておく（2026年11月30日 依頼者の指示）。
// 「すべて消す」で空にしたあとは入れない（はじめて開いたしるしを localStorage に残す。閲覧データを消すと、しるしも消えて最初に戻る）
async function firstRunDemo() {
  let done = false
  try { done = localStorage.getItem(FIRST_RUN_KEY) === '1' } catch { /* 使えないときは、データが空なら毎回入れる */ }
  const empty = !store.companies().length && !Object.keys(store.docsById).length && !store.auditRows.length
  try { localStorage.setItem(FIRST_RUN_KEY, '1') } catch { /* noop */ }
  if (done || !empty) return
  const msg = document.querySelector('#main .muted')
  if (msg) msg.textContent = 'はじめて開いたので、デモデータ（架空の4社・連結仕訳）を入れています…（数秒かかります）'
  try { await api('POST', '/api/demo', {}) } catch (e) { console.error('デモデータを入れられませんでした', e) }
}

window.__localApi = async (method, url, body, file) => {
  await READY
  if (readyErr) throw new Error('ブラウザの保存場所を開けませんでした（' + readyErr.message + '）。プライベートモードでないか、ブラウザの設定でサイトデータが禁止されていないか確かめてください')
  return api(method, url, body, file)
}

// ---- 申告書のページ画像（その場で描く） ----
const docCache = new Map()
const imgCache = new Map()
// 控えは原本のハッシュ値（SHA-256）で区別する（データを入れ直して文書の番号が同じでも、別の PDF を取り違えないように）
const shaOf = (docId) => (store.doc(Number(docId)) || {}).sha256 || ''
async function pdfDoc(docId) {
  const sha = shaOf(docId)
  if (!docCache.has(sha)) {
    const bytes = store.docBytes(docId)
    if (!bytes) throw new Error('原資料が見つかりません（データを入れ直した後なら、画面を更新してください）')
    const p = openPdf(bytes)
    docCache.set(sha, p)
    p.catch(() => docCache.delete(sha))
  }
  return docCache.get(sha)
}
window.__pageImage = async (docId, pageNo) => {
  await READY
  const key = `${shaOf(docId)}:${pageNo}`
  if (!imgCache.has(key)) {
    imgCache.set(key, (async () => {
      const doc = await pdfDoc(Number(docId))
      const page = await doc.getPage(Number(pageNo))
      const vp = page.getViewport({ scale: 2 })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height)
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: ctx, viewport: vp }).promise
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
      return URL.createObjectURL(blob)
    })())
    imgCache.get(key).catch(() => imgCache.delete(key))   // 失敗したら、次は描き直す
  }
  return imgCache.get(key)
}
// 原資料が入れ替わったら（デモ・全削除・バックアップの読み込み）、ページ画像を作り直す
let docsKey = ''
store.listeners.push(() => {
  const k = `${Object.keys(store.docsById).length}:${store.nextDocId}`
  if (k !== docsKey) { docsKey = k; docCache.clear(); imgCache.clear() }
})
