// 共通の部品：DOM の組立て、API、数値の表示、グローバルな状態

export const S = { meta: null, state: null, calc: null, who: '', panelStack: [], web: !!window.FINNOTE_WEB, standalone: !!window.FINNOTE_STANDALONE, route: '#/' }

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

async function req(method, url, body) {
  const opt = { method, headers: {} }
  if (body instanceof FormData) opt.body = body
  else if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json'
    opt.body = JSON.stringify({ ...body, _who: S.who })
  }
  if (S.web) return window.FINNOTE_API(method, url, body instanceof FormData ? body : (body === undefined ? undefined : { ...body, _who: S.who }))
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
export function num2(v, d = 2) {
  if (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) return ''
  const n = Number(v)
  return (n < 0 ? '△' : '') + Math.abs(n).toLocaleString('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d })
}
// ノードの値を単位つきで表示する（円・外貨・率・為替レート・日数・年数・割引係数・回数）
export function fmtNode(n) {
  if (!n) return ''
  const u = n.unit || 'yen'
  if (u === 'rate') return pct(n.value, 4)
  if (u === 'fx') return Number(n.value).toFixed(4) + '円'
  if (u.startsWith('fc:')) return num2(n.value) + ' ' + u.slice(3)
  if (u === 'days') return Number(n.value).toLocaleString('ja-JP') + '日'
  if (u === 'year') return Number(n.value).toFixed(6) + '年'
  if (u === 'ratio') return Number(n.value).toFixed(8)
  if (u === 'count') return n.value + '回'
  const v = Number(n.value)
  return (Number.isInteger(Math.round(v * 100) / 100) ? yen(v) : num2(v)) + '円'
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
  return h('span', { class: 'v', 'data-node': id, title: n ? n.label + '（押すと計算過程）' : '', onclick: (e) => { e.stopPropagation(); window.openNode(id) } }, label)
}
// 表のセル全体を押せるようにする
export function VC(id, text, cls = 'num') {
  const n = node(id)
  return h('td', { class: cls + ' vcell', 'data-node': id, title: n ? n.label : '', onclick: () => n && window.openNode(id) }, text ?? (n ? yen(n.value) : ''))
}

export function srcBadge(src) {
  if (!src) return null
  if (src.type === 'excel') return h('span', { class: 'src', title: `${src.file || ''}　${src.text || ''}`, onclick: (e) => { e.stopPropagation(); window.openSrc(src) } }, `Excel ${src.sheet} ${src.row}行`)
  if (src.type === 'carry') return h('span', { class: 'src carry', title: src.note || '前期から繰越' }, '繰越')
  if (src.type === 'calc') return h('span', { class: 'src manual', title: src.note || '' }, '計算')
  return h('span', { class: 'src manual', title: src.note || '手入力' }, '手入力')
}
export const shownFmt = (v) => (v === null || v === undefined ? '' : yen(v))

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
export const YEARS = [['prior', '前期'], ['cur', '当期']]
export const yearLabel = (y) => ({ cur: '当期', prior: '前期' }[y] || y)
export const periodName = (y) => S.state?.group?.period_names?.[y] || yearLabel(y)

// replaceChildren / append に null・false が混ざっても文字にしない
for (const name of ['replaceChildren', 'append']) {
  const orig = Element.prototype[name]
  Element.prototype[name] = function (...k) { return orig.apply(this, k.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false)) }
}

// ---- 画面の切替え：PC版は #/... のアドレス、Web版（claude.ai のページ）はページの中だけで切り替える ----
export function curPath() { return S.web ? S.route : (location.hash || '#/') }
export function go(hash) {
  if (S.web) { S.route = hash; window.dispatchEvent(new Event('finnote:route')) } else location.hash = hash
}
// <a href="#/..."> を押したとき（Web版はアドレスを変えずに切り替える）
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="#/"]')
  if (!a || !S.web) return
  e.preventDefault()
  go(a.getAttribute('href'))
})

// ---- 確認ボックス（ブラウザの confirm／alert は claude.ai のページでは出ないため、アプリ内に出す） ----
export function ask(message, { ok = 'OK', cancel = 'キャンセル', danger = false } = {}) {
  return new Promise((resolve) => {
    const done = (v) => { bg.remove(); document.removeEventListener('keydown', key); resolve(v) }
    const key = (e) => { if (e.key === 'Escape') done(false) }
    const okBtn = h('button', { class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary'), onclick: () => done(true) }, ok)
    const bg = h('div', { class: 'modal-bg ask-bg', onclick: (e) => { if (e.target === bg) done(false) } },
      h('div', { class: 'modal ask', role: 'dialog', 'aria-modal': 'true' },
        h('div', { class: 'ask-msg' }, message),
        h('div', { class: 'row ask-btns' }, cancel ? h('button', { class: 'btn', onclick: () => done(false) }, cancel) : null, okBtn)))
    document.body.append(bg)
    document.addEventListener('keydown', key)
    okBtn.focus()
  })
}
export const say = (message) => ask(message, { cancel: null })

// ---- ダウンロード：PC版はサーバーからのリンク。単一HTML版はブラウザの中でファイルを作って保存する。
//      Web版（claude.ai のページ）ではダウンロードできないので、PC版・単一HTML版での利用を案内する ----
export function saveFile(f) {
  const url = URL.createObjectURL(new Blob([f.bytes], { type: f.type }))
  const a = h('a', { href: url, download: f.name, style: 'display:none' })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
export function dl(href, label, attrs = {}) {
  if (!S.web) return h('a', { ...attrs, href }, label)
  if (S.standalone) {
    return h('button', { ...attrs, class: attrs.class || 'btn', onclick: async (e) => {
      const b = e.currentTarget
      b.disabled = true
      try { saveFile(await api.get(href)); toast('ファイルを作りました（ブラウザの「ダウンロード」に保存されます）', 3000) } catch (err) { say('ファイルを作れませんでした：' + err.message) } finally { b.disabled = false }
    } }, label)
  }
  return h('button', { ...attrs, class: (attrs.class || 'btn') + ' web-off', title: 'ファイルのダウンロードは PC版（ローカル起動）・単一HTML版で利用できます',
    onclick: () => say('ファイルのダウンロード（Excel出力・収集パッケージの出力・原本のダウンロード）は、PC版（パソコンで起動する版）か単一HTML版（配布用の1ファイル）で利用できます。\nこのページでは、画面での確認・入力・計算と、収集パッケージの取込みができます。') }, label)
}
