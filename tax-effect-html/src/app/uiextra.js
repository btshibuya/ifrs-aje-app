// 単一HTML版だけの画面と操作
//   - ファイルの操作：原本を開く・Excel出力・閲覧用HTML・連結仕訳のひな形（Python 版ではサーバーのURL）
//   - データの保存（バックアップの書き出し・読み込み）と、バックアップを促すお知らせ
//   - 正解の数値との照合（先祖返りの確認）
import { S, h, toast, loadState, loadCalc } from '../ui/kit/util.js'
import { store, SOURCE, VIEWER, GOLDEN, bytesToB64, b64ToBytes } from './boot.js'
import { computeAll } from '../engine/consol.js'
import { expected, compareGolden, checkFormulas } from '../engine/verify.js'
import { exportXlsx, journalXlsx } from './excelio.js'
import { journalRows } from './demo.js'

const stamp = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}` }
const LS = { changed: 'bt_taxeffect.changed_at', backup: 'bt_taxeffect.backup_at' }
const lsGet = (k) => { try { return localStorage.getItem(k) } catch { return null } }
const lsSet = (k, v) => { try { localStorage.setItem(k, v) } catch { /* noop */ } }

/** ファイルを保存させる（ブラウザの「ダウンロード」） */
export function download(name, data, mime) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = h('a', { href: url, download: name, style: 'display:none' })
  document.body.append(a)
  a.click()
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url) }, 2000)
}

// ---- Python 版でサーバーのURLだったリンク（/api/...）を、ブラウザの中の処理に置き換える ----
export async function openApiLink(href) {
  let m
  if ((m = /^\/api\/docs\/(\d+)\/file$/.exec(href))) {
    const d = store.doc(Number(m[1]))
    const bytes = store.docBytes(Number(m[1]))
    if (!d || !bytes) { toast('原資料が見つかりません'); return }
    const isPdf = /\.pdf$/i.test(d.filename)
    const blob = new Blob([bytes], { type: isPdf ? 'application/pdf' : 'application/octet-stream' })
    if (isPdf) { const w = window.open(URL.createObjectURL(blob), '_blank'); if (w) return }
    download(d.filename, blob)
    return
  }
  if (href === '/api/export.xlsx') {
    toast('Excel を作っています…', 1500)
    const st = store.state()
    const calc = computeAll(st)
    const docs = Object.fromEntries(store.docs().map((d) => [d.id, d]))
    download(`taxeffect_notes_${stamp()}.xlsx`, await exportXlsx(st, calc, docs), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    return
  }
  if (href === '/api/export.html') { download(`taxeffect_viewer_${stamp()}.html`, viewerHtml(), 'text/html'); return }
  if (href === '/api/journals/template.xlsx') { download('journal_template.xlsx', await journalXlsx(journalRows()), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); return }
  toast('この操作は使えません：' + href)
}

// ---- バックアップ ----------------------------------------------------------------
export function backupJson() {
  const d = store.dumpAll()
  const files = {}
  for (const [k, v] of Object.entries(d.files)) files[k] = bytesToB64(v)
  return JSON.stringify({ kind: 'bt-taxeffect-backup', version: 1, app: '連結税効果注記ツール（単一HTML版）', exported_at: new Date().toISOString(),
    who: S.who || '', kv: d.kv, cy: d.cy, cyUpdated: d.cyUpdated, docs: d.docs, files, audit: d.audit })
}
export function exportBackup() {
  download(`taxeffect_backup_${stamp()}.json`, backupJson(), 'application/json')
  lsSet(LS.backup, new Date().toISOString())
  toast('バックアップを書き出しました（ブラウザの「ダウンロード」フォルダ）。共有フォルダなど安全な場所に保管してください', 5000)
  window.rerenderMain?.()
}
export async function importBackup(file) {
  let d
  try { d = JSON.parse(await file.text()) } catch { throw new Error('ファイルを読めませんでした（バックアップのファイルを選んでください）') }
  if (d.kind !== 'bt-taxeffect-backup') throw new Error('このツールの「バックアップを書き出す」で作ったファイルではありません')
  const n = Object.keys(d.cy || {}).length
  if (!confirm(`バックアップ（${(d.exported_at || '').slice(0, 16).replace('T', ' ')} 作成・${n}社）を読み込みます。\nいまこのブラウザに入っているデータは、すべてバックアップの内容に置き換わります。よろしいですか？`)) return false
  const files = {}
  for (const [k, v] of Object.entries(d.files || {})) files[k] = b64ToBytes(v)
  await store.loadAll({ kv: d.kv, cy: d.cy, cyUpdated: d.cyUpdated, docs: d.docs, files, audit: d.audit })
  lsSet(LS.backup, new Date().toISOString())
  return true
}

// データが変わったら覚えておき、バックアップ以降の変更があればお知らせを出す
if (!VIEWER) store.listeners.push(() => { lsSet(LS.changed, new Date().toISOString()); setTimeout(() => window.__addStrip?.(), 30) })
const fmtAt = (iso) => (iso ? iso.slice(0, 16).replace('T', ' ') : '')
function sinceBackup() {
  const c = lsGet(LS.changed), b = lsGet(LS.backup)
  return { changed: c, backup: b, need: !!c && (!b || c > b) }
}

// 同じツールを別のタブ（ウィンドウ）でも開いていて、そちらでデータが変わったとき（上書きを防ぐため、画面の更新を促す）
let otherTab = false
if (!VIEWER && typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== LS.changed) return
    otherTab = true
    window.__addStrip?.()
    toast('別のタブ（ウィンドウ）でデータが変更されました。この画面を更新（F5）してから続けてください', 6000)
  })
}

/** 画面の上に出すお知らせ（バックアップ以降に変更があるとき・別のタブで変更があったとき） */
export function storageStrip() {
  if (VIEWER) return null
  if (otherTab) {
    return h('div', { class: 'alert alert-err storage-strip' }, '別のタブ（ウィンドウ）でこのツールのデータが変更されました。このまま保存すると、そちらの変更を上書きするおそれがあります。',
      ' ', h('button', { class: 'btn btn-sm btn-primary keep', onclick: () => location.reload() }, '画面を更新する'))
  }
  const s = sinceBackup()
  if (!s.need || location.hash.startsWith('#/backup')) return null
  return h('div', { class: 'alert alert-warn storage-strip' },
    h('span', null, 'データはこのブラウザの中だけに保存されています。', s.backup ? `前回のバックアップ（${fmtAt(s.backup)}）のあとに変更があります。` : 'まだバックアップがありません。'),
    ' ', h('button', { class: 'btn btn-sm btn-primary keep', onclick: exportBackup }, 'バックアップを書き出す'),
    ' ', h('a', { href: '#/backup', class: 'small' }, 'くわしく'))
}

/** データの保存（バックアップ）の画面 */
export function backupPage(main) {
  const s = sinceBackup()
  const input = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none', onchange: async (e) => {
    const f = e.target.files[0]
    if (!f) return
    try {
      if (await importBackup(f)) { window.__invalidateCompany?.(); await loadState(); await loadCalc(); toast('バックアップを読み込みました', 3500); location.hash = '#/' }
    } catch (err) { alert(err.message) }
    e.target.value = ''
  } })
  const st = store.dumpAll()
  const nDocs = st.docs.length
  const bytes = Object.values(st.files).reduce((a, b) => a + b.length, 0)
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'crumb' }, '共通'), h('h1', null, 'データの保存（バックアップ）'))),
    h('div', { class: 'alert alert-warn' },
      h('b', null, 'データは、このパソコンのこのブラウザ（Edge・Chrome など）の中だけに保存されています。'),
      h('ul', { style: 'margin:6px 0 0 18px;line-height:1.8' },
        h('li', null, 'ブラウザの「閲覧データの削除」をすると、入力したデータも消えます。'),
        h('li', null, 'Edge と Chrome、別のパソコン、別の利用者（Windows のユーザー）では、データは共有されません。このHTMLを共有フォルダに置いても、データは各自のブラウザに入ります。'),
        h('li', null, 'ほかの人に渡す・別のパソコンで続けるときは、下の「バックアップを書き出す」でファイルにし、相手のパソコンで「バックアップを読み込む」を使います。'),
        h('li', null, '作業の区切りごとに書き出し、共有フォルダなど安全な場所に保管してください（申告書PDFも含まれるため、社外秘として扱ってください）。'))),
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h2', null, 'バックアップを書き出す'),
        h('div', { class: 'small sub', style: 'margin-bottom:8px' }, '会社・各年度の入力、取り込んだ申告書PDF・連結仕訳のExcel、確認・質疑、変更履歴を、1つのファイル（.json）にします。'),
        h('div', { class: 'kpi' },
          h('div', { class: 'k' }, h('span', null, '会社'), h('b', null, `${(store.companies() || []).length}社`)),
          h('div', { class: 'k' }, h('span', null, '原資料'), h('b', null, `${nDocs}件`)),
          h('div', { class: 'k' }, h('span', null, '原資料の大きさ'), h('b', null, `${(bytes / 1024 / 1024).toFixed(1)}MB`))),
        h('div', { class: 'small', style: 'margin:8px 0' }, s.backup ? `前回の書き出し：${fmtAt(s.backup)}` : 'まだ書き出していません', s.need ? h('span', { class: 'red' }, '（そのあとに変更があります）') : null),
        h('button', { class: 'btn btn-primary', onclick: exportBackup }, 'バックアップを書き出す')),
      h('div', { class: 'card' }, h('h2', null, 'バックアップを読み込む'),
        h('div', { class: 'small sub', style: 'margin-bottom:8px' }, '書き出したファイルを選ぶと、このブラウザのデータがファイルの内容に置き換わります（いまのデータは消えます）。'),
        h('button', { class: 'btn', onclick: () => input.click() }, 'バックアップを読み込む'), input)))
}

/** 正解の数値との照合（設定の画面の下に出す） */
export function goldenCard() {
  const out = h('div')
  return h('div', { class: 'card', style: 'margin-top:14px' },
    h('h2', null, '正解の数値との照合（計算が以前と変わっていないかの確認）'),
    h('div', { class: 'small sub' }, 'Python 版の「これまでのデモ（架空の4社）」の入力で計算し、Python 版で計算した正解の数値（tax-effect/docs/golden）と一致するかを確かめます。',
      '金額は1円未満、率は0.000001未満の差まで一致とみなします。いま入っているデータは変わりません。'),
    h('div', { style: 'margin:8px 0' }, h('button', { class: 'btn btn-primary', onclick: () => out.replaceChildren(runGolden()) }, '照合する')),
    out)
}
function runGolden() {
  if (!GOLDEN) return h('div', { class: 'alert alert-err' }, '照合用のデータがこのHTMLに入っていません')
  const t0 = performance.now()
  const calc = computeAll(structuredClone(GOLDEN.input))
  const got = expected(GOLDEN.input, calc)
  const errs = []
  for (const sec of ['rates', 'gaikei', 'classification', 'notes', 'auto_lines']) compareGolden(GOLDEN.expected[sec], got[sec], sec, errs)
  const [n, bad] = checkFormulas(calc.trace)
  const ms = Math.round(performance.now() - t0)
  const nNodes = Object.keys(calc.trace).length
  return h('div', null,
    errs.length ? h('div', { class: 'alert alert-err' }, h('b', null, `正解の数値と ${errs.length}件 違います`), h('ul', null, errs.slice(0, 30).map((e) => h('li', null, e))))
      : h('div', { class: 'alert alert-ok' }, `正解の数値とすべて一致しました（実効税率・外形標準課税・会社区分・注記の各行・税率差異の率・税率変更・増減分析・連結特有の項目。計算ノード ${nNodes.toLocaleString()}個・${ms}ミリ秒）`),
    bad.length ? h('div', { class: 'alert alert-err' }, `式を計算し直すと値と合わないノードが ${bad.length}個あります：` + bad.slice(0, 5).map((b) => b[0]).join('、'))
      : h('div', { class: 'alert alert-ok' }, `全ノードの式を参照先の値で計算し直し、値と一致しました（${n.toLocaleString()}個の式）`))
}

// ---- 閲覧用HTML（1ファイル） -------------------------------------------------------
/** いまのデータ（申告書PDFも含む）を入れた、見るだけのHTML。保存・取込みはできない（確認・質疑は書ける） */
export function viewerHtml() {
  const d = store.dumpAll()
  const files = {}
  for (const [k, v] of Object.entries(d.files)) files[k] = bytesToB64(v)
  const data = { exported_at: new Date().toISOString(), who: S.who || '', store: { kv: d.kv, cy: d.cy, cyUpdated: d.cyUpdated, docs: d.docs, audit: [] }, files }
  const js = JSON.stringify(data).replace(/</g, '\\u003c')
  const banner = `閲覧用のページです（${new Date().toLocaleString('ja-JP')} 時点のデータ）。数値を押すと計算過程・申告書の該当箇所を確認できます。保存・取込みはできません。確認・質疑は書いて書き出せます。`
  const inject = `<script>window.VIEWER_MODE=true;window.STATIC_BANNER=${JSON.stringify(banner).replace(/</g, '\\u003c')};window.VIEWER_DATA=${js};</script>`
  // 置き換えは関数で渡す（データの中の「$'」「$&」などを特別な意味にしない）
  return SOURCE.replace('<head>', () => '<head>' + inject).replace(/<title>([^<]*)<\/title>/, (m, t) => `<title>${t}（閲覧用）</title>`)
}
