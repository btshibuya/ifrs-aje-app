// Web版（claude.ai のページ）と単一HTML版（配布用）でサーバーの代わりをする部分。
// PC版の FastAPI（finnote/app.py）と同じ URL・同じ形の答えを返すので、画面のコードは PC版と共通で動く。
// データはこの端末のブラウザにだけ保存する（Web版：localStorage、単一HTML版：IndexedDB）。
// 収集パッケージ（Excel）の読み取りは xlsx.js、Excel出力・収集パッケージの出力は export.js・package_out.js（どれも外部の部品なし）。
import { computeAll, addMonths, d } from './calc.js'
import * as M from './masters.js'
import { readWorkbook, sheetRows, colLetter, pyStr, pyFloatRepr, pyTruthy, isPyNum, pyNum } from './xlsx.js'
import { zip } from './xlsxwrite.js'
import { exportXlsx } from './export.js'
import { exportPackage, blankCy } from './package_out.js'

const KEY = 'finnote.web.v2'   // 版を上げると、前の版のデータ（古いデモ）ではなく新しいデモから始まる
// 単一HTML版（scripts/build_web.py が window.FINNOTE_STANDALONE を立てる）：ダウンロード・バックアップができ、保存は IndexedDB
const STANDALONE = typeof window !== 'undefined' && !!window.FINNOTE_STANDALONE
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const now = () => { const t = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}` }
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)))
const newId = () => [...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, '0')).join('')
const fail = (msg) => { throw new Error(msg) }

let DB = null
function blankDB() { return { group: clone(M.NEW_GROUP), companies: [], cy: {}, docs: [], audit: [], nextDoc: 1, nextAudit: 1 } }
function save() {
  if (STANDALONE) { dirty = true; writes += 1; return }   // 単一HTML版は、1回の操作の終わりにまとめて IndexedDB に書く（flush）
  try { localStorage.setItem(KEY, JSON.stringify(DB)) } catch { /* 保存できない環境（プライベートウィンドウなど）では、このページを開いている間だけ保持する */ }
}

// ---- 単一HTML版の保存（IndexedDB）-------------------------------------------------------------
// ・保存先：このパソコンのブラウザの中（データベース名 FinNoteTool）。ほかの人・ほかのパソコンとは共有しない
// ・同じファイルを2つのタブで開いて両方で保存すると、後の保存が前の保存を消してしまうため、版番号（rev）で確かめて止める。
//   ほかのタブが保存したあとは、このタブは読み込み直すまで書き込みを受け付けない（古い画面の内容で上書きしないように）
const IDB = { name: 'FinNoteTool', store: 'data', key: 'db' }
let dirty = false, writes = 0, rev = 0, idbConn = null, storageProblem = null, pendingRestore = null, stale = null
const CONFLICT = '別のタブ（またはウィンドウ）で、このツールのデータが先に保存されていました。このタブで今行った変更は保存していません。ページを読み込み直して（F5）、最新の内容から操作し直してください。'
const STALE = '別のタブ（またはウィンドウ）で、このツールのデータが保存されました。このタブの画面は古い内容のため、保存・取込みはできません。ページを読み込み直して（F5）から続けてください。'
const QUOTA = 'この端末のブラウザに保存できませんでした（空き容量の不足などが考えられます）。データを失わないよう、「設定」の「バックアップを書き出す」でファイルに保存してください（このページは閉じないでください）。'
function notify(msg, reload = false) {
  storageProblem = msg
  try { window.FINNOTE_STORAGE_PROBLEM = { msg, reload }; window.dispatchEvent(new CustomEvent('finnote:storage', { detail: { msg, reload } })) } catch { /* noop */ }
}
function idbOpen() {
  if (idbConn) return Promise.resolve(idbConn)
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(IDB.name, 1)
    r.onupgradeneeded = () => r.result.createObjectStore(IDB.store)
    r.onsuccess = () => { idbConn = r.result; resolve(idbConn) }
    r.onerror = () => reject(r.error || new Error('IndexedDB を開けません'))
    r.onblocked = () => reject(new Error('IndexedDB を開けません（ほかのタブを閉じてください）'))
  })
}
async function idbRead() {
  const db = await idbOpen()
  return new Promise((resolve, reject) => {
    const g = db.transaction(IDB.store, 'readonly').objectStore(IDB.store).get(IDB.key)
    g.onsuccess = () => resolve(g.result ?? null)
    g.onerror = () => reject(g.error)
  })
}
async function idbWrite() {
  const db = await idbOpen()
  let conflict = null, putErr = null
  await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB.store, 'readwrite')
    const st = tx.objectStore(IDB.store)
    const g = st.get(IDB.key)
    g.onsuccess = () => {
      // ほかのタブが先に保存していたら、上書きしない（このタブの変更は捨て、最新の内容に入れ替える）。
      // 保存したものが消えていた（タブを開いたまま閲覧データを消したなど）ときは、このタブの内容を書き戻す
      if (g.result && (g.result.rev ?? 0) !== rev) { conflict = g.result; tx.abort(); return }
      try { st.put({ rev: rev + 1, saved_at: now(), db: DB }, IDB.key) } catch (err) { putErr = err; tx.abort() }   // 書けない値・空き容量の不足など
    }
    tx.oncomplete = () => resolve()
    tx.onabort = () => {
      if (conflict) { DB = conflict.db; rev = conflict.rev || 0; dirty = false; stale = CONFLICT; reject(new Error(CONFLICT)) } else reject(putErr || tx.error || new Error('保存が中断されました'))
    }
    tx.onerror = () => { /* onabort で扱う */ }
  })
  rev += 1
  try { channel()?.postMessage({ rev }) } catch { /* noop */ }
}
let bc
function channel() {   // ほかのタブに「保存した」ことを知らせる
  if (bc === undefined) {
    try {
      bc = new BroadcastChannel('FinNoteTool')
      bc.onmessage = (e) => { if ((e.data?.rev ?? 0) > rev) { stale = STALE; notify(STALE, true) } }
    } catch { bc = null }
  }
  return bc
}
async function flush() {
  if (!STANDALONE || !dirty) return
  if (!idbConn && storageProblem) return   // IndexedDB が使えない環境：このページを開いている間だけ保持（お知らせは表示済み）
  try { await idbWrite(); dirty = false } catch (e) {
    const conflict = e.message === CONFLICT
    const msg = conflict ? CONFLICT : `${QUOTA}（${e.name || ''} ${e.message || ''}）`
    notify(msg, conflict)
    throw new Error(msg)
  }
}
async function initStandalone() {
  try {
    const v = await idbRead()
    if (v && v.db) { DB = v.db; rev = v.rev || 0 } else { DB = blankDB(); rev = 0 }   // 初めて開いたときは空（PC版と同じ。「デモデータを入れる」で試せる）
    channel()
    try { navigator.storage?.persist?.().catch(() => {}) } catch { /* noop */ }
  } catch (e) {
    DB = blankDB()
    notify(`このブラウザでは、データを保存できません（${e.message || e}）。このページを閉じると入力した内容は消えます。Edge か Chrome で開いてください（InPrivate・シークレットのウィンドウでは使わないでください）。`)
  }
}
export const storageStatus = () => storageProblem
function load() {
  try { const s = localStorage.getItem(KEY); if (s) return JSON.parse(s) } catch { /* noop */ }
  return null
}
export const hasSavedData = () => !!load()

function log(target, action, before, after, who = '') {
  DB.audit.push({ id: DB.nextAudit++, at: now(), who, target, action, before: before == null ? null : JSON.stringify(before), after: after == null ? null : JSON.stringify(after) })
  if (DB.audit.length > 2000) DB.audit.splice(0, DB.audit.length - 2000)
}
function setKv(key, value, who = '') { const before = clone(DB[key]); DB[key] = value; log(key, 'update', before, value, who); save() }
function normalizeIds(cy) {
  const seen = new Set()
  for (const it of cy.items || []) { if (!it.id || seen.has(it.id)) it.id = newId(); seen.add(it.id) }
  return cy
}
function getCy(code, year) { return clone(DB.cy[code]?.[year]) ?? null }
function setCy(code, year, data, who = '', action = 'update') {
  if (!String(year).startsWith('arch:')) normalizeIds(data)
  const before = getCy(code, year)
  DB.cy[code] = DB.cy[code] || {}
  DB.cy[code][year] = clone(data)
  log(`cy:${code}:${year}`, action, before, data, who)
  save()
}
const group = () => ({ ...clone(M.NEW_GROUP), ...clone(DB.group) })
const state = () => ({ group: group(), companies: clone(DB.companies), cy: clone(DB.cy) })
const docMeta = (x) => ({ id: x.id, code: x.code, year: x.year, filename: x.filename, sha256: x.sha256, size: x.size, kind: x.kind, uploaded_at: x.uploaded_at })

function newCy(fyEnd, currency = 'JPY') {
  return { fy_end: fyEnd ?? null, currency, fx: { rate: currency === 'JPY' ? 1.0 : null, basis: currency === 'JPY' ? '' : '期末日の為替相場（TTM）' },
    tb: {}, dr: {}, items: [], qual: {}, src: {}, status: {} }
}

// ---- 原本（ファイル）とハッシュ値 ------------------------------------------------------------
async function sha256(buf) { const h = await crypto.subtle.digest('SHA-256', buf); return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('') }
const toB64 = (buf) => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s) }
const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer
async function docBytes(doc) {
  if (doc.b64) return fromB64(doc.b64)
  if (doc.file) { const r = await fetch(doc.file); if (!r.ok) fail('原本のファイルを読めませんでした'); return r.arrayBuffer() }
  fail('原本がありません')
}

// ---- 収集パッケージの取込み（finnote/package.py の parse_package と同じ規則。Excel は xlsx.js で読む） ----------------
const ITEM_KEYS = ['id', 'account', 'name', 'holding', 'sec_type', 'book', 'fv', 'cost', 'redemption', 'fv_method', 'level', 'level_reason',
  'unobservable', 'dr', 'dr_basis', 'maturity', 'method', 'rate', 'freq', 'ic', 'memo', 'lender', 'branch', 'start', 'anchor', 'collateral',
  'currency', 'prepay', 'yint_actual', 'yint_override', 'acc_actual', 'acc_override']
const ITEM_LABELS = { book: '計上額', fv: '時価', cost: '取得原価（その他有価証券）', redemption: '償還・返済予定額（計上額と異なる場合）', dr: '割引率（％）',
  yint_actual: '当期の受取・支払利息（実際・元帳の額・会社の通貨）', acc_actual: '期末の未収・未払（前受・前払）利息（実際・会社の通貨）' }
const METHOD_SHORT = { quoted: '相場価格', dcf: '割引計算', book: '帳簿価額', manual: 'その他' }
const REPAY = { equal: '元金均等', bullet: '満期一括', annuity: '元利均等' }
const YES = ['○', '〇', '1', 'TRUE', 'True', 'はい']
const inv = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [v, k]))
// Python の f"{x:g}"（有効数字6桁）
function gfmt(x) {
  if (x === 0) return '0'
  const e = Math.floor(Math.log10(Math.abs(Number(x.toPrecision(6)))))
  if (e < -4 || e >= 6) {
    const [m, ex] = x.toExponential(5).split('e')
    return `${m.replace(/\.?0+$/, '')}e${ex[0] === '-' ? '-' : '+'}${ex.replace(/[+-]/, '').padStart(2, '0')}`
  }
  return String(Number(x.toPrecision(6)))
}
const sv = (x) => (pyTruthy(x) ? pyStr(x) : '').trim()      // Python の str(x or "").strip()
const vv = (row, i) => (row[i] ? row[i].value : null)
// 全角の数字・記号を半角に（package.py の _ZEN と同じ）
const zen = (s) => s.replace(/[０-９．，－＋％]/g, (c) => '0123456789.,-+%'['０１２３４５６７８９．，－＋％'.indexOf(c)])
function pnum(v, errors, where) {   // package.py の _num
  if (v === null || v === undefined || (typeof v === 'string' && !v.trim())) return null
  if (isPyNum(v)) return pyNum(v)
  if (typeof v === 'boolean') return v ? 1 : 0
  const s = zen(pyStr(v).trim()).replace(/,/g, '').replace(/[△▲−]/g, '-').replace(/%/g, '')
  const n = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) ? Number(s) : NaN
  if (!Number.isFinite(n)) { errors.push(`${where}：数値として読めません「${pyStr(v)}」`); return null }
  return n
}
function pdate(v, errors, where) {   // package.py の _date
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'object' && 'date' in v) return v.date
  const s = zen(pyStr(v).trim()).replace(/／/g, '/').replace(/[/.]/g, '-')
  const m = /^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})$/.exec(s)   // 2027/3/31・2027-03-31・2027.3.31（月・日は1桁でも可）
  const x = m ? d(`${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`) : null
  if (!x) { errors.push(`${where}：日付として読めません「${pyStr(v)}」（2027/3/31 の形で記入してください）`); return null }
  return x
}
function ppct(cell, errors, where) {   // package.py の _pct_value
  let v = pnum(cell ? cell.value : null, errors, where)
  const fmt = ((cell && cell.z) || '').replace(/"[^"]*"|\\./g, '')
  if (v !== null && isPyNum(cell.value) && fmt.includes('%')) v = v * 100
  return v
}

export async function parsePackage(buf, filename) {
  const errors = [], warnings = []
  let wb
  try { wb = await readWorkbook(buf) } catch (e) { return { errors: [`Excel を開けませんでした：${e.message}`] } }
  const miss = ['基本情報', '試算表', '明細'].filter((s) => !wb.SheetNames.includes(s))
  if (miss.length) return { errors: [`収集パッケージのシートがありません：${miss.join('、')}（このツールで出力した様式を使ってください）`] }
  const src = {}
  const S = (path, sheet, row, text, col = null) => { src[path] = { type: 'excel', file: filename, sheet, row, col, text } }

  const basic = new Map()
  for (const row of await sheetRows(wb, '基本情報', 1)) if (row.length && pyTruthy(vv(row, 0))) basic.set(pyStr(vv(row, 0)).trim(), row.length > 1 ? vv(row, 1) : null)
  const bget = (k) => (basic.has(k) ? basic.get(k) : null)
  const code = sv(bget('会社コード'))
  const year = sv(bget('年度コード'))
  const cur = (pyTruthy(bget('通貨')) ? pyStr(bget('通貨')) : 'JPY').trim().toUpperCase()
  const fyEnd = pdate(bget('期末日'), errors, '基本情報 期末日')
  const rateKey = [...basic.keys()].find((k) => k.startsWith('期末レート')) ?? null
  let rate = rateKey ? pnum(basic.get(rateKey), errors, '基本情報 期末レート') : null
  if (cur === 'JPY') rate = 1.0
  else if (!rate) warnings.push('在外子会社の期末レートが空欄です')
  const rateRow = rateKey ? [...basic.keys()].indexOf(rateKey) + 1 : null
  if (rateRow && cur !== 'JPY') S('fx.rate', '基本情報', rateRow, `期末レート ${rate === null ? 'None' : pyFloatRepr(rate)}`, 'B')
  const fx = { rate, basis: pyTruthy(bget('レートの根拠')) ? bget('レートの根拠') : '' }
  const avgKey = '期中平均レート（在外子会社：利息の換算）'
  const avg = cur !== 'JPY' ? pnum(bget(avgKey), errors, '基本情報 期中平均レート') : null
  if (avg !== null) {
    fx.avg = avg
    fx.avg_basis = pyTruthy(bget('期中平均レートの根拠')) ? bget('期中平均レートの根拠') : ''
    S('fx.avg', '基本情報', [...basic.keys()].indexOf(avgKey) + 1, `期中平均レート ${pyFloatRepr(avg)}`, 'B')
  }

  const tb = {}
  for (const row of await sheetRows(wb, '試算表', 2)) {
    if (!row.length || !pyTruthy(vv(row, 0))) continue
    const k = pyStr(vv(row, 0)).trim()
    const v = pnum(row.length > 2 ? vv(row, 2) : null, errors, `試算表 ${row[0].row}行`)
    if (v !== null) { tb[k] = v; S(`tb.${k}`, '試算表', row[0].row, `${pyStr(vv(row, 1))}：${pyStr(vv(row, 2))}`, 'C') }
  }
  const dr = {}
  if (wb.SheetNames.includes('割引率')) {
    for (const row of await sheetRows(wb, '割引率', 2)) {
      if (!row.length || !pyTruthy(vv(row, 0))) continue
      const key = pyStr(vv(row, 0)).trim()
      const v = ppct(row[2], errors, `割引率 ${row[0].row}行`)
      if (v !== null) {
        const basis = pyTruthy(vv(row, 3)) ? vv(row, 3) : ''
        dr[key] = { rate: v / 100, basis }
        S(`dr.${key}.rate`, '割引率', row[0].row, `${pyStr(vv(row, 1))}：${pyFloatRepr(v)}％　${pyTruthy(vv(row, 3)) ? pyStr(vv(row, 3)) : ''}`, 'C')
      }
    }
  }

  const accByLabel = Object.fromEntries([...M.ACCOUNTS.map((a) => [a.label, a.key]), ...M.ACCOUNTS.map((a) => [a.key, a.key])])
  const hold = inv(M.HOLDINGS), sect = inv(M.SEC_TYPES), meth = { ...inv(METHOD_SHORT), ...inv(M.FV_METHODS) }, rep = inv(REPAY)
  const items = [], byRef = {}, seen = new Set()
  const letters = Object.fromEntries(ITEM_KEYS.map((k, j) => [k, colLetter(j)]))
  for (const cells of await sheetRows(wb, '明細', 2)) {
    const v = {}, cm = {}
    ITEM_KEYS.forEach((k, j) => { v[k] = j < cells.length ? cells[j].value : null; cm[k] = cells[j] || { value: null, z: 'General' } })
    if (!ITEM_KEYS.some((k) => k !== 'id' && v[k] !== null && v[k] !== '')) continue
    const i = cells[0].row
    const w = `明細 ${i}行`
    const acc = accByLabel[sv(v.account)]
    if (!acc) { errors.push(`${w}：科目「${pyStr(v.account)}」が選択肢にありません`); continue }
    let iid = sv(v.id) || newId()
    if (seen.has(iid)) { errors.push(`${w}：ID「${iid}」が重複しています（行をコピーしたときは ID を空欄にしてください）`); iid = newId() }
    seen.add(iid)
    const it = { id: iid, account: acc, name: sv(v.name), holding: acc === 'securities' ? (hold[sv(v.holding)] ?? 'afs') : null,
      sec_type: acc === 'securities' ? (sect[sv(v.sec_type)] ?? null) : null,
      book: pnum(v.book, errors, w + ' 計上額'), fv: pnum(v.fv, errors, w + ' 時価'), cost: pnum(v.cost, errors, w + ' 取得原価'),
      redemption: pnum(v.redemption, errors, w + ' 償還・返済予定額'), fv_method: meth[sv(v.fv_method)] ?? null, level: null,
      level_reason: sv(v.level_reason), unobservable: ['○', '〇', '1', 'TRUE', 'True', 'はい'].includes(sv(v.unobservable)),
      dr: null, dr_basis: sv(v.dr_basis), maturity: pdate(v.maturity, errors, w + ' 最終期日'), terms: null, cf: [], ic: sv(v.ic), memo: sv(v.memo),
      lender: sv(v.lender), branch: sv(v.branch), start: pdate(v.start, errors, w + ' 実行日'), anchor: pdate(v.anchor, errors, w + ' 利払・返済の基準日'),
      collateral: sv(v.collateral), currency: sv(v.currency).toUpperCase(),
      yint_actual: pnum(v.yint_actual, errors, w + ' 当期の利息（実際）'), yint_override: YES.includes(sv(v.yint_override)),
      acc_actual: pnum(v.acc_actual, errors, w + ' 未収・未払利息（実際）'), acc_override: YES.includes(sv(v.acc_override)) }
    if (pyTruthy(v.fv_method) && !it.fv_method) errors.push(`${w}：時価の算定方法「${pyStr(v.fv_method)}」が選択肢にありません`)
    if (acc === 'securities' && pyTruthy(v.holding) && !(pyStr(v.holding).trim() in hold)) errors.push(`${w}：保有区分「${pyStr(v.holding)}」が選択肢にありません`)
    const lv = pnum(v.level, errors, w + ' レベル')
    if (lv !== null) { if ([1, 2, 3].includes(lv)) it.level = Math.trunc(lv); else errors.push(`${w}：レベルは 1・2・3 のいずれかです`) }
    if (acc === 'securities' && it.holding !== 'no_market' && !it.sec_type) errors.push(`${w}：有価証券の種類（株式・債券・その他）が空欄か選択肢にありません`)
    const d_ = ppct(cm.dr, errors, w + ' 割引率')
    it.dr = d_ !== null ? d_ / 100 : null
    if (pyTruthy(v.method)) {
      const mm = rep[pyStr(v.method).trim()]
      if (!mm) errors.push(`${w}：返済方法「${pyStr(v.method)}」が選択肢にありません`)
      else {
        const r_ = ppct(cm.rate, errors, w + ' 契約利率')
        let fq = pnum(v.freq, errors, w + ' 間隔')
        if (r_ === null && (v.rate === null || v.rate === '')) errors.push(`${w}：契約利率が空欄です（無利息なら 0 と記入してください。空欄のままでは 0% として計算します）`)
        if (fq !== null && !(fq >= 1 && fq <= 12 && Number.isInteger(fq))) { errors.push(`${w}：返済・利払の間隔は 1〜12 の整数（か月）で記入してください`); fq = null }
        it.terms = { method: mm, rate: (r_ || 0) / 100, freq: fq ? Math.trunc(fq) : (mm === 'bullet' ? 12 : 6), prepay: YES.includes(sv(v.prepay)) }
      }
    } else if (!(v.rate === null || v.rate === '') || !(v.freq === null || v.freq === '') || !(v.prepay === null || v.prepay === '')) {
      errors.push(`${w}：返済方法が空欄のため、契約利率・間隔を使いません（返済予定表を入力した借入金も、返済方法を選んでください）`)
    }
    const txt = `${pyStr(v.account)}／${pyTruthy(v.name) ? pyStr(v.name) : ''}`
    for (const k of ['yint_actual', 'acc_actual']) if (it[k] !== null) S(`items.${iid}.${k}`, '明細', i, `${txt}　${ITEM_LABELS[k]}：${pyStr(v[k])}`, letters[k])
    for (const k of ['book', 'fv', 'cost', 'redemption', 'dr']) {
      if (it[k] !== null && it[k] !== undefined) {
        const shownv = k === 'dr' ? `${gfmt(it[k] * 100)}％` : pyStr(v[k])
        S(`items.${iid}.${k}`, '明細', i, `${txt}　${ITEM_LABELS[k]}：${shownv}`, letters[k])
      }
    }
    if (it.terms) {
      S(`items.${iid}.terms.rate`, '明細', i, `${txt}　契約利率：${gfmt(it.terms.rate * 100)}％`, letters.rate)
      S(`items.${iid}.terms.method`, '明細', i, `${txt}　返済方法：${pyStr(v.method)}　間隔：${pyTruthy(v.freq) ? pyStr(v.freq) : ''}か月`, letters.method)
    }
    if (it.maturity) S(`items.${iid}.maturity`, '明細', i, `${txt}　最終期日：${it.maturity}`, letters.maturity)
    if (it.anchor) S(`items.${iid}.anchor`, '明細', i, `${txt}　利払・返済の基準日：${it.anchor}`, letters.anchor)
    if (it.start) S(`items.${iid}.start`, '明細', i, `${txt}　実行日：${it.start}`, letters.start)
    if (it.level) S(`items.${iid}.level`, '明細', i, `${txt}　レベル：${it.level}`, letters.level)
    items.push(it)
    byRef[iid] = it
    if (it.name && !(it.name in byRef)) byRef[it.name] = it
  }
  if (wb.SheetNames.includes('返済予定表')) {
    for (const row of await sheetRows(wb, '返済予定表', 2)) {
      const vals = row.map((c) => c.value)
      if (!vals.length || !vals.some((x) => x !== null && x !== '')) continue
      const i = row[0].row
      const ref = sv(vals[0])
      const it = byRef[ref] || byRef[sv(vals[1])]
      const w = `返済予定表 ${i}行`
      if (!it) { errors.push(`${w}：明細のID・銘柄「${ref || pyStr(vals[1])}」が明細シートにありません`); continue }
      const dt = pdate(vals[2] ?? null, errors, w + ' 支払日')
      const p = pnum(vals[3] ?? null, errors, w + ' 元本')
      const n = pnum(vals.length > 4 ? vals[4] : null, errors, w + ' 利息')
      if (!dt) { if (vals[2] === null || vals[2] === undefined || vals[2] === '') errors.push(`${w}：支払日が空欄です`); continue }
      const k = it.cf.length
      it.cf.push({ date: dt, principal: p || 0.0, interest: n || 0.0 })
      S(`items.${it.id}.cf.${k}.principal`, '返済予定表', i, `${it.name} ${dt} 元本：${pyStr(vals[3] ?? null)}`, 'D')
      S(`items.${it.id}.cf.${k}.interest`, '返済予定表', i, `${it.name} ${dt} 利息：${vals.length > 4 ? pyStr(vals[4]) : ''}`, 'E')
    }
  }
  const fxRates = []
  if (wb.SheetNames.includes('為替レート')) {
    for (const row0 of await sheetRows(wb, '為替レート', 2)) {
      const row = row0.slice(0, 4)
      const vals = row.map((c) => c.value)
      if (!vals.length || !vals.some((x) => x !== null && x !== '')) continue
      const i = row0[0].row
      const w = `為替レート ${i}行`
      const c_ = sv(vals[0]).toUpperCase()
      const dt = pdate(vals[1] ?? null, errors, w + ' 日付')
      const rt = pnum(vals.length > 2 ? vals[2] : null, errors, w + ' レート')
      if (!c_ || !dt) { errors.push(`${w}：通貨と日付を記入してください`); continue }
      if (rt === null) continue
      fxRates.push({ currency: c_, date: dt, rate: rt, basis: vals.length > 3 ? sv(vals[3]) : '' })
      S(`fx_rates.${c_}.${dt}`, '為替レート', i, `${c_} ${dt}：${pyStr(vals[2])}`, 'C')
    }
  }
  const qual = {}
  if (wb.SheetNames.includes('定性情報')) {
    for (const row of await sheetRows(wb, '定性情報', 2)) if (row.length && pyTruthy(vv(row, 0)) && row.length > 2 && pyTruthy(vv(row, 2))) qual[pyStr(vv(row, 0))] = pyStr(vv(row, 2))
  }
  return { code, year, fy_end: fyEnd, currency: cur, fx, tb, dr, items, fx_rates: fxRates, qual, src, errors, warnings }
}

function applyPackage(cy, p, docId) {
  cy = { ...cy }
  for (const k of ['fy_end', 'currency', 'fx', 'tb', 'dr', 'items', 'fx_rates', 'qual']) if (p[k] !== null && p[k] !== undefined) cy[k] = clone(p[k])
  cy.src = Object.fromEntries(Object.entries(p.src).map(([k, s]) => [k, { ...s, doc: docId }]))
  cy.status = { ...(cy.status || {}), package: docId }
  return cy
}

// ---- 年度の繰越（finnote/rollover.py と同じ） ---------------------------------------------------
function rollForward(who) {
  const msgs = [], archKeys = {}
  const g = group()
  for (const c of DB.companies) {
    const code = c.code
    const cur = getCy(code, 'cur'), prior = getCy(code, 'prior')
    if (!cur) continue
    if (prior) { archKeys[code] = `arch:${prior.fy_end}`; setCy(code, archKeys[code], prior, who, 'rollforward') }
    setCy(code, 'prior', cur, who, 'rollforward')
    const nw = clone(cur)
    const end = d(cur.fy_end)
    const carry = { type: 'carry', note: `前期（${cur.fy_end}）から繰越` }
    nw.fy_end = end ? addMonths(end, 12) : null
    nw.tb = {}
    nw.fx = { rate: (cur.currency || 'JPY') === 'JPY' ? 1.0 : null, basis: (cur.fx || {}).basis || '', avg: null, avg_basis: (cur.fx || {}).avg_basis || '' }
    nw.fx_rates = []
    nw.status = {}
    const src = {}
    for (const it of nw.items || []) {
      for (const k of ['book', 'fv', 'redemption', 'yint_actual', 'acc_actual']) it[k] = null
      it.yint_override = false; it.acc_override = false
      it.cf = []
      if (it.cost !== null && it.cost !== undefined) src[`items.${it.id}.cost`] = clone(carry)
      if ((it.terms || {}).rate !== undefined && (it.terms || {}).rate !== null) src[`items.${it.id}.terms.rate`] = clone(carry)
      if (it.dr !== null && it.dr !== undefined) src[`items.${it.id}.dr`] = clone(carry)
    }
    for (const k of Object.keys(nw.dr || {})) src[`dr.${k}.rate`] = clone(carry)
    nw.src = src
    setCy(code, 'cur', nw, who, 'rollforward')
    msgs.push(code)
  }
  for (const x of DB.docs) { if (x.year === 'prior') x.year = archKeys[x.code] || 'arch:old'; else if (x.year === 'cur') x.year = 'prior' }
  const pn = g.period_names || {}, fe = g.fy_end || {}
  setKv('group', { ...g, period_names: { prior: pn.cur || '', cur: '' }, fy_end: { prior: fe.cur ?? null, cur: d(fe.cur) ? addMonths(d(fe.cur), 12) : null } }, who)
  return msgs
}

// ---- URL ごとの処理 --------------------------------------------------------------------------
const YL = M.YEAR_LABELS
async function route(method, url, body) {
  const u = new URL(url, 'http://local')
  const p = u.pathname.split('/').filter(Boolean).slice(1).map(decodeURIComponent)   // "api" を除く
  const q = u.searchParams
  const who = (body && !(body instanceof FormData) && body._who) || ''
  const key = `${method} /${p[0] || ''}`
  if (key === 'GET /meta') {
    return { accounts: M.ACCOUNTS, groups: M.GROUPS, holdings: M.HOLDINGS, sec_types: M.SEC_TYPES, fv_methods: M.FV_METHODS, measures: M.MEASURES,
      buckets: M.BUCKETS, tb_keys: M.TB_KEYS, qual: M.QUAL_QUESTIONS, years: M.YEAR_LABELS, row_labels: M.ROW_LABELS }
  }
  if (key === 'GET /state') {
    const st = {}
    for (const [code, ys] of Object.entries(DB.cy)) {
      st[code] = {}
      for (const [y, cy] of Object.entries(ys)) if (y === 'prior' || y === 'cur') st[code][y] = { items: (cy.items || []).length, package: cy.status?.package ?? null, reviewed: cy.status?.reviewed ?? null, currency: cy.currency, fy_end: cy.fy_end }
    }
    return { group: group(), companies: clone(DB.companies), docs: DB.docs.map(docMeta), cy_status: st }
  }
  if (key === 'PUT /group') {
    const g = Object.fromEntries(Object.entries(body).filter(([k]) => !k.startsWith('_')))
    setKv('group', { ...group(), ...g }, who)
    return group()
  }
  if (key === 'POST /companies') {
    const code = (body.code || '').trim()
    if (!code || DB.companies.some((c) => c.code === code) || !/^[A-Za-z0-9_]+$/.test(code)) fail('会社コードが空か、すでに使われているか、英数字以外の文字を含んでいます')
    const cur = (body.currency || 'JPY').trim().toUpperCase()
    const co = { code, name: body.name || code, order: DB.companies.length, currency: cur || 'JPY', is_parent: DB.companies.length === 0 }
    setKv('companies', [...clone(DB.companies), co], who)
    const fe = group().fy_end || {}
    for (const y of ['prior', 'cur']) if (!getCy(code, y)) setCy(code, y, newCy(fe[y], cur), who, 'create')
    return co
  }
  if (key === 'PUT /companies') {
    const cos = clone(DB.companies)
    for (const c of cos) {
      if (c.code === p[1]) for (const k of ['name', 'is_parent', 'order', 'currency']) { if (k in body) c[k] = body[k] }
      else if (body.is_parent) c.is_parent = false
    }
    setKv('companies', cos, who)
    return cos
  }
  if (key === 'DELETE /companies') {
    setKv('companies', DB.companies.filter((c) => c.code !== p[1]))
    delete DB.cy[p[1]]
    save()
    return { ok: true }
  }
  if (key === 'GET /cy') { const cy = getCy(p[1], p[2]); if (!cy) fail('データがありません'); return cy }
  if (key === 'PUT /cy') {
    const b = { ...body }
    delete b._who
    const old = getCy(p[1], p[2]) || {}
    const src = { ...(b.src && typeof b.src === 'object' ? b.src : (old.src || {})) }
    for (const path of b._changed || []) src[path] = { type: 'manual', path, who }
    delete b._changed
    b.src = src
    setCy(p[1], p[2], b, who)
    return { ok: true }
  }
  if (key === 'POST /package') {   // /api/package/upload
    const file = body.get('file')
    const buf = await file.arrayBuffer()
    const pk = await parsePackage(buf, file.name || '収集パッケージ.xlsx')
    if (pk.errors?.length && !('items' in pk)) fail(pk.errors.join('／'))
    const code = q.get('code'), year = q.get('year')
    if (code && pk.code !== code) pk.errors.unshift(`このファイルは会社 ${pk.code} の収集パッケージです（選択中の会社は ${code}）`)
    if (year && pk.year !== year) pk.errors.unshift(`このファイルは ${YL[pk.year] ?? pk.year} の収集パッケージです（選択中は ${YL[year] ?? year}）`)
    if (!DB.companies.some((c) => c.code === pk.code)) pk.errors.unshift(`会社コード「${pk.code}」が会社の一覧にありません`)
    pk.target = { code, year }
    const doc = { id: DB.nextDoc++, code: pk.code, year: pk.year, filename: file.name || '収集パッケージ.xlsx', sha256: await sha256(buf), size: buf.byteLength,
      kind: 'package', uploaded_at: now(), extraction: pk, b64: toB64(buf) }
    DB.docs.push(doc)
    log(`doc:${doc.id}`, 'upload', null, { code: doc.code, year: doc.year, filename: doc.filename, sha256: doc.sha256 })
    save()
    const old = getCy(pk.code, pk.year) || {}
    const oldIds = Object.fromEntries((old.items || []).map((it) => [it.id, it]))
    const newIds = new Set(pk.items.map((it) => it.id))
    const same = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null)
    return { doc: doc.id, code: pk.code, year: pk.year, errors: pk.errors, warnings: pk.warnings, count: pk.items.length,
      cf: pk.items.reduce((s, it) => s + it.cf.length, 0), currency: pk.currency, fx: pk.fx,
      diff: { added: pk.items.filter((it) => !(it.id in oldIds)).map((it) => it.name),
        removed: Object.entries(oldIds).filter(([i]) => !newIds.has(i)).map(([, it]) => it.name ?? null),
        changed: pk.items.filter((it) => it.id in oldIds && ['book', 'fv', 'cost', 'level', 'dr', 'maturity'].some((k) => !same(oldIds[it.id][k], it[k]))).map((it) => it.name) } }
  }
  if (p[0] === 'docs' && p[1]) {
    const doc = DB.docs.find((x) => x.id === Number(p[1]))
    if (!doc) fail('資料がありません')
    if (method === 'POST' && p[2] === 'apply') {
      const pk = doc.extraction
      const t = pk.target || {}
      if (doc.kind !== 'package' || !DB.companies.some((c) => c.code === pk.code) || !['prior', 'cur'].includes(pk.year) || (t.code && t.code !== pk.code) || (t.year && t.year !== pk.year)) fail('会社または年度が一致しないため反映できません')
      const cy = getCy(pk.code, pk.year) || newCy(pk.fy_end, pk.currency)
      setCy(pk.code, pk.year, applyPackage(cy, pk, doc.id), who, `package:${doc.id}`)
      return { ok: true, code: pk.code, year: pk.year }
    }
    if (p[2] === 'verify') { const actual = await sha256(await docBytes(doc)); return { stored: doc.sha256, actual, ok: actual === doc.sha256 } }
    if (p[2] === 'file' && STANDALONE) return file(doc.filename, new Uint8Array(await docBytes(doc)))
    if (p[2] === 'row') {
      const wb = await readWorkbook(await docBytes(doc))
      const sheet = q.get('sheet'), row = Number(q.get('row'))
      if (!wb.SheetNames.includes(sheet)) fail('シートがありません')
      const head = sheet === '基本情報' ? ['項目', '値'] : ((await sheetRows(wb, sheet, 1))[0] || []).map((c) => c.value)
      const cells = ((await sheetRows(wb, sheet, row))[0] || [])
      return { filename: doc.filename, sha256: doc.sha256, sheet, row,
        cells: cells.map((c, i) => ({ col: c.col, head: i < head.length ? head[i] : '', value: c.value === null ? null : pyStr(c.value), i }))
          .filter((c) => c.value !== null || (c.i < head.length && head[c.i])).map(({ i, ...c }) => c) }
    }
    fail('この操作は Web版では使えません（PC版で利用できます）')
  }
  if (key === 'GET /docs') return DB.docs.map(docMeta)
  if (key === 'GET /calc') return computeAll(state())
  if (STANDALONE) {   // ---- 単一HTML版だけ：ファイルの出力（app.py と同じファイル名・同じ内容）とバックアップ ----
    if (key === 'GET /export.xlsx') { const st = state(); return file('連結金融商品注記.xlsx', await exportXlsx(st, computeAll(st))) }
    if (key === 'GET /package' && p[2]) {   // /api/package/{会社}/{年度}.xlsx
      const year = p[2].replace(/\.xlsx$/, '')
      return file(`収集パッケージ_${p[1]}_${YL[year] ?? year}.xlsx`, await packageBytes(p[1], year, flag(q.get('blank'), false)))
    }
    if (key === 'GET /packages.zip') {
      const year = q.get('year') || 'cur', blank = flag(q.get('blank'), true)
      const files = []
      for (const c of DB.companies) {
        if (c.is_parent) continue
        files.push({ name: `収集パッケージ_${c.code}_${c.name}_${YL[year] ?? year}.xlsx`, data: await packageBytes(c.code, year, blank) })
      }
      return file(`収集パッケージ_${YL[year] ?? year}.zip`, await zip(files), 'application/zip')
    }
    if (key === 'GET /backup') {   // 保存はしない（保存に失敗しているときでも書き出せるように）
      DB.last_backup = now()
      const t = DB.last_backup.replace(/[-:]/g, '').replace('T', '_').slice(0, 13)
      const text = JSON.stringify({ format: BACKUP_FORMAT, app: '連結金融商品注記ツール', saved_at: DB.last_backup, db: DB }, null, 1)
      return file(`金融商品注記_バックアップ_${t}.json`, new TextEncoder().encode(text), 'application/json')
    }
    if (key === 'POST /backup' && p[1] === 'check') {
      const f = body.get('file')
      let j
      try { j = JSON.parse(await f.text()) } catch { fail('バックアップのファイル（.json）として読めませんでした') }
      const x = j && j.db
      if (!j || j.format !== BACKUP_FORMAT || !x || typeof x !== 'object' || !Array.isArray(x.companies) || !x.cy || typeof x.cy !== 'object' || !x.group || typeof x.group !== 'object') {
        fail('このツールのバックアップのファイルではありません（「バックアップを書き出す」で作ったファイルを選んでください）')
      }
      pendingRestore = { token: newId(), db: x }
      return { token: pendingRestore.token, filename: f.name || '', saved_at: j.saved_at || '', group: x.group.name || '',
        companies: x.companies.map((c) => `${c.code} ${c.name}`), docs: (x.docs || []).length,
        current: { companies: DB.companies.length, docs: DB.docs.length } }
    }
    if (key === 'POST /backup' && p[1] === 'restore') {
      if (!pendingRestore || pendingRestore.token !== body.token) fail('読み込むバックアップがありません。もう一度ファイルを選んでください')
      const before = { companies: DB.companies.map((c) => c.code), docs: DB.docs.length }
      DB = { ...blankDB(), ...clone(pendingRestore.db) }
      DB.audit = DB.audit || []
      DB.docs = DB.docs || []
      DB.nextAudit = Math.max(DB.nextAudit || 1, ...DB.audit.map((a) => (a.id || 0) + 1))
      DB.nextDoc = Math.max(DB.nextDoc || 1, ...DB.docs.map((x) => (x.id || 0) + 1))
      pendingRestore = null
      log('backup', 'restore', before, { companies: DB.companies.map((c) => c.code), docs: DB.docs.length }, who)
      save()
      return { ok: true }
    }
  }
  if (key === 'GET /audit') { const lim = Number(q.get('limit') || 200); return [...DB.audit].reverse().slice(0, lim) }
  if (key === 'POST /demo') { DB = clone(window.FINNOTE_DEMO); DB.audit = DB.audit || []; save(); return { messages: ['デモデータを入れました'] } }
  if (key === 'POST /rollforward') return { messages: rollForward(who) }
  if (key === 'POST /reset') { DB = blankDB(); save(); return { ok: true } }
  fail('この操作は Web版では使えません（PC版で利用できます）')
}

// ---- ファイルの出力（単一HTML版） --------------------------------------------------------------
const BACKUP_FORMAT = 'FINNOTE-BACKUP-1'
const file = (name, bytes, type = XLSX) => ({ __file: true, name, type, bytes })
const flag = (v, dflt) => (v === null || v === undefined || v === '' ? dflt : ['true', '1', 'yes', 'on', 't', 'y'].includes(String(v).toLowerCase()))
async function packageBytes(code, year, blank) {   // app.py の package と同じ
  const co = DB.companies.find((c) => c.code === code)
  let cy = getCy(code, year)
  if (!co || !cy) fail('会社・年度がありません')
  if (blank) cy = blankCy(cy, co)
  return exportPackage(co, year, cy, group(), DB.companies.map((c) => c.code))
}

// 画面（util.js の api）から呼ばれる入口。
// Web版：初回はデモデータを入れて開く。単一HTML版：保存してあるデータ（なければ空）を IndexedDB から読んでから答える
export function install() {
  let ready = Promise.resolve()
  if (STANDALONE) ready = initStandalone()
  else {
    DB = load()
    if (!DB) { DB = clone(window.FINNOTE_DEMO); save() }
  }
  window.FINNOTE_API = async (method, url, body) => {
    await ready
    if (STANDALONE && stale && method !== 'GET') throw new Error(stale)   // ほかのタブが保存したあと：読み込み直すまで書き込まない
    const w0 = writes
    const r = await route(method, url, body)
    // データを変えた操作のあとだけ保存する（読むだけの操作・バックアップの確認では、前に失敗した保存をやり直さない＝エラーを何度も出さない）
    if (writes !== w0) await flush()
    return r && r.__file ? r : clone(r)
  }
}
