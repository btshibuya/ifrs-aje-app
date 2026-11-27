// 共通の部品：DOM の組立て、API、数値の表示、グローバルな状態

export const S = { meta: null, state: null, calc: null, who: '', panelStack: [] }

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag)
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue
      if (k === 'class') el.className = v
      else if (k === 'style') el.setAttribute('style', v)
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
      else if (k === 'value') el.value = v
      else if (k === 'checked') el.checked = !!v
      else if (k === 'html') el.innerHTML = v
      else el.setAttribute(k, v === true ? '' : v)
    }
  }
  for (const c of kids.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue
    el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  }
  return el
}

// 閲覧用（サーバーなし）：保存したデータを読む。保存・取込みはできない
//  - window.STATIC_DATA_BASE：データのファイルの置き場所（URLで公開する版）
//  - window.STATIC_FILES：データをページの中に埋め込んだもの（単一HTMLの版。{ 'data/xxx.json': 中身, 'data/xxx.png': 'data:image/png;base64,…' }）
export const STATIC = typeof window !== 'undefined' && !!(window.STATIC_DATA_BASE || window.STATIC_FILES)
export const STATIC_MSG = '閲覧用のページのため、保存・取込み・変更はできません。お使いのパソコンでツールを起動すると使えます。'
export function staticPath(u) {
  const p = u.split('?')[0]
  const base = window.STATIC_FILES ? 'data/' : window.STATIC_DATA_BASE
  let m
  if ((m = p.match(/^\/api\/(meta|state|calc|journals|audit)$/))) return `${base}${m[1]}.json`
  if ((m = p.match(/^\/api\/cy\/([^/]+)\/([^/]+)$/))) return `${base}cy/${m[1]}_${m[2]}.json`
  if ((m = p.match(/^\/api\/docs\/(\d+)$/))) return `${base}docs/${m[1]}.json`
  if ((m = p.match(/^\/api\/docs\/(\d+)\/verify$/))) return `${base}docs/${m[1]}_verify.json`
  if ((m = p.match(/^\/api\/docs\/(\d+)\/page\/(\d+)\/words$/))) return `${base}docs/${m[1]}_p${m[2]}.json`
  if ((m = p.match(/^\/api\/docs\/(\d+)\/page\/(\d+)\.png$/))) return `${base}docs/${m[1]}_p${m[2]}.png`
  if ((m = p.match(/^\/api\/docs\/(\d+)\/file$/))) return `${base}docs/${m[1]}.pdf`
  return null
}
// 画像・原本のURL（閲覧用では保存したファイル、単一HTMLでは埋め込んだ画像）
export function fileUrl(u) {
  if (!STATIC) return u
  const sp = staticPath(u)
  if (sp && window.STATIC_FILES) return window.STATIC_FILES[sp] || ''
  return sp || u
}

async function req(method, url, body) {
  if (STATIC) {
    if (method !== 'GET') throw new Error(STATIC_MSG)
    const sp = staticPath(url)
    if (!sp) throw new Error('閲覧用のページでは使えない機能です')
    if (window.STATIC_FILES) {
      if (!(sp in window.STATIC_FILES)) throw new Error('このデータは閲覧用HTMLに入っていません：' + sp)
      return structuredClone(window.STATIC_FILES[sp])
    }
    const r = await fetch(sp)
    if (!r.ok) throw new Error('データが見つかりません：' + sp)
    return r.json()
  }
  const opt = { method, headers: {} }
  if (body instanceof FormData) opt.body = body
  else if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json'
    opt.body = JSON.stringify({ ...body, _who: S.who })
  }
  const r = await fetch(url, opt)
  if (!r.ok) {
    let msg = r.statusText
    try { msg = (await r.json()).detail || msg } catch { /* noop */ }
    throw new Error(msg)
  }
  const ct = r.headers.get('content-type') || ''
  return ct.includes('json') ? r.json() : r
}
export const api = {
  get: (u) => req('GET', u),
  put: (u, b) => req('PUT', u, b),
  post: (u, b) => req('POST', u, b ?? {}),
  del: (u) => req('DELETE', u),
  upload: (u, file) => { const f = new FormData(); f.append('file', file); return req('POST', u, f) },
}

export function yen(v) {
  if (v === null || v === undefined || v === '' || Number.isNaN(v)) return ''
  const n = Math.round(Number(v))
  return (n < 0 ? '△' : '') + Math.abs(n).toLocaleString('ja-JP')
}
export function pct(v, d = 2) {
  if (v === null || v === undefined) return ''
  return (Number(v) * 100).toFixed(d) + '%'
}
export function unitVal(v) {
  const g = S.state?.group || {}
  const u = g.unit === 'million' ? 1e6 : 1e3
  // 浮動小数点の誤差（126,079,999.9999… など）で切り捨てがずれないよう、円未満6桁で丸めてから単位に直す
  const x = Math.round(Number(v) * 1e6) / 1e6 / u
  const r = g.rounding === 'round' ? Math.round(x) : (x < 0 ? -Math.floor(-x) : Math.floor(x))
  return yen(r)
}
export function unitLabel() { return S.state?.group?.unit === 'million' ? '百万円' : '千円' }
export function fmtNode(n) {
  if (!n) return ''
  if (n.unit === 'rate') return pct(n.value, Math.abs(n.value) < 0.1 ? 4 : 2)
  if (n.unit === 'class') return '分類' + n.value
  if (n.unit === 'ratio') return Number(n.value).toFixed(6)
  if (n.unit === 'multiple') return pct(n.value, 1)
  return yen(n.value) + '円'
}
export function parseNum(s) {
  if (s === null || s === undefined) return null
  let t = String(s).trim().replace(/[，,]/g, '').replace(/[０-９．－]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  if (t === '') return null
  let neg = false
  if (/^[△▲\-−]/.test(t)) { neg = true; t = t.slice(1) }
  const n = Number(t)
  return Number.isFinite(n) ? (neg ? -n : n) : null
}

export function toast(msg, ms = 2200) {
  const t = h('div', { class: 'toast' }, msg)
  document.body.append(t)
  setTimeout(() => t.remove(), ms)
}

export async function loadState() { S.state = await api.get('/api/state') }
export async function loadCalc() { S.calc = await api.get('/api/calc'); return S.calc }
export function node(id) { return S.calc?.trace?.[id] }

// 押すと検証パネルで計算過程を開く値
export function V(id, text, opts = {}) {
  const n = node(id)
  const label = text ?? (n ? (opts.unit ? unitVal(n.value) : fmtNode(n)) : '—')
  return h('span', { class: 'v ' + (window.reviewClass?.(id) || ''), 'data-node': id, title: n ? n.label + '（押すと計算過程）' : '', onclick: (e) => { e.stopPropagation(); window.openNode(id) } }, label)
}
// 表のセル全体を押せるようにする
export function VC(id, text, cls = 'num') {
  const n = node(id)
  return h('td', { class: cls + ' vcell ' + (window.reviewClass?.(id) || ''), 'data-node': id, title: n ? n.label : '', onclick: () => n && window.openNode(id) }, text ?? (n ? yen(n.value) : ''))
}

export function srcBadge(src, onOpen) {
  if (!src) return null
  if (src.type === 'pdf') return h('span', { class: 'src', title: `${src.form || ''} ${src.row_label || ''} ${src.column || ''}`, onclick: (e) => { e.stopPropagation(); onOpen ? onOpen() : window.openPdf(src) } }, `PDF p.${src.page}`)
  if (src.type === 'journal') return h('span', { class: 'src journal' }, `仕訳 ${src.row}行`)
  if (src.type === 'carry') return h('span', { class: 'src carry', title: src.note || '前期から繰越' }, '繰越')
  return h('span', { class: 'src manual', title: src.note || '手入力' }, '手入力')
}

export function seg(options, value, onChange) {
  return h('div', { class: 'seg' }, options.map(([v, l]) => h('button', { class: v === value ? 'on' : '', onclick: () => onChange(v) }, l)))
}

export function modal(title, body, onClose) {
  const bg = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === bg) close() } })
  const close = () => { bg.remove(); onClose && onClose() }
  bg.append(h('div', { class: 'modal' }, h('div', { class: 'modal-head' }, h('b', null, title), h('span', { class: 'spacer' }), h('button', { class: 'btn btn-sm', onclick: close }, '閉じる')), body))
  document.body.append(bg)
  const esc = (e) => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc) } }
  document.addEventListener('keydown', esc)
  return { close, el: bg }
}

export const companyName = (code) => S.state?.companies?.find((c) => c.code === code)?.name || code
export const YEARS = [['cur', '当期'], ['prior', '前期']]
export const yearLabel = (y) => ({ cur: '当期', prior: '前期', pp: '前々期' }[y] || y) + (S.state?.group?.period_names?.[y] ? `（${S.state.group.period_names[y]}）` : '')

// replaceChildren / append に null・false が混ざっても文字にしない
for (const name of ['replaceChildren', 'append']) {
  const orig = Element.prototype[name]
  Element.prototype[name] = function (...k) { return orig.apply(this, k.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false)) }
}
