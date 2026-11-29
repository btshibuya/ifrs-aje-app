// 確認（レビュー）の記録と質疑（注記アプリ共通）
//  - ツール（サーバーあり）：/api/reviews に保存。S.state.reviews に入っている
//  - 閲覧用HTML（STATIC）：ブラウザの中（localStorage）に保存し、「書き出す」でファイル（JSON）にして返送してもらう。
//    ツールの「確認・質疑」画面で取り込む
// 形：{ ノードID: { checked: {by, at, label, value} | null, comments: [{id, by, at, text, resolved}] } }
import { S, h, api, node, fmtNode, toast, STATIC } from './util.js'

const now = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}` }
const uid = () => Math.random().toString(16).slice(2, 14)
const lsKey = () => 'notekit_reviews:' + document.title + ':' + (S.state?.group?.name || '')

function loadLocal() {
  try { return JSON.parse(localStorage.getItem(lsKey()) || '{}') } catch { return {} }
}
function saveLocal(v) {
  try { localStorage.setItem(lsKey(), JSON.stringify(v)) } catch { toast('このブラウザでは記録を保存できません（プライベートモードなど）。書き出しは画面を閉じる前に行ってください', 5000) }
}
let LOCAL = null
const local = () => (LOCAL ||= STATIC ? loadLocal() : {})

// 表示に使う記録：ツールの記録 ＋（閲覧用HTMLでは）このブラウザで書いた記録
export function allReviews() {
  const base = S.state?.reviews || {}
  if (!STATIC) return base
  const out = structuredClone(base)
  for (const [id, e] of Object.entries(local())) {
    const o = out[id] ||= { checked: null, comments: [] }
    if (e.checked !== undefined) o.checked = e.checked
    o.comments = [...o.comments, ...(e.comments || []).filter((c) => !o.comments.some((x) => x.id === c.id))]
    for (const c of o.comments) { const lc = (e.comments || []).find((x) => x.id === c.id); if (lc) Object.assign(c, lc) }
  }
  return out
}
export const reviewOf = (id) => allReviews()[id] || null

// 確認したときの値と、いまの値が違うか
function changedSince(e, id) {
  const n = node(id)
  if (!e?.checked || !n || e.checked.value === null || e.checked.value === undefined) return false
  return Math.abs(Number(e.checked.value) - Number(n.value)) > 1e-6 * Math.max(1, Math.abs(n.value))
}

// 数値の右肩につける印（util.js の V・VC から呼ぶ）
export function reviewClass(id) {
  const e = reviewOf(id)
  if (!e) return ''
  if (e.comments?.some((c) => !c.resolved)) return 'rv-q'
  if (e.checked) return changedSince(e, id) ? 'rv-changed' : 'rv-ok'
  return ''
}
window.reviewClass = reviewClass

async function act(id, action, extra = {}) {
  const n = node(id)
  const base = { node: id, action, label: n?.label || '', value: n?.value ?? null, ...extra }
  if (!STATIC) {
    S.state.reviews = await api.post('/api/reviews', base)
    return
  }
  const L = local()
  const e = L[id] ||= { comments: [] }
  const who = S.who || '（名前なし）'
  if (action === 'check') e.checked = { by: who, at: now(), label: base.label, value: base.value }
  if (action === 'uncheck') e.checked = null
  if (action === 'comment') e.comments.push({ id: uid(), by: who, at: now(), text: extra.text, resolved: false, label: base.label })
  if (action === 'resolve' || action === 'reopen') {
    let c = e.comments.find((x) => x.id === extra.comment_id)
    if (!c) { const orig = (S.state?.reviews?.[id]?.comments || []).find((x) => x.id === extra.comment_id); if (orig) { c = { ...orig }; e.comments.push(c) } }
    if (c) { c.resolved = action === 'resolve'; c.resolved_by = c.resolved ? who : null; c.resolved_at = c.resolved ? now() : null }
  }
  saveLocal(L)
}

function whoInput() {
  return h('input', { type: 'text', placeholder: 'お名前', value: S.who || '', style: 'width:110px',
    onchange: (e) => { S.who = e.target.value; const w = document.getElementById('who'); if (w) { w.value = S.who; w.dispatchEvent(new Event('change')) } } })
}

// 計算の確認欄に出す「確認・質疑」の欄。onChange で欄を描き直す
export function reviewBlock(id, onChange) {
  const e = reviewOf(id)
  const done = async (p) => { try { await p; onChange?.(); window.rerenderMain?.() } catch (err) { toast(err.message, 3500) } }
  const ta = h('textarea', { rows: 2, placeholder: '質問・コメント（例：この金額の根拠資料を見せてください）', style: 'width:100%' })
  const changed = changedSince(e, id)
  return h('div', { class: 'review-box' },
    h('h3', null, '確認・質疑'),
    e?.checked
      ? h('div', { class: changed ? 'alert alert-warn' : 'alert alert-ok', style: 'margin:4px 0' },
        `確認済み：${e.checked.by}（${e.checked.at}）`, e.checked.source === 'html' ? '・閲覧用HTMLから' : '',
        changed ? h('div', { class: 'small' }, `確認したときの値 ${fmtNode({ ...node(id), value: e.checked.value })} から変わっています。もう一度確認してください`) : null)
      : h('div', { class: 'small muted' }, 'まだ確認の記録はありません'),
    h('div', { class: 'row', style: 'gap:6px;margin:4px 0' }, whoInput(),
      e?.checked && !changed ? h('button', { class: 'btn btn-sm', onclick: () => done(act(id, 'uncheck')) }, '確認を取り消す')
        : h('button', { class: 'btn btn-sm btn-primary', onclick: () => done(act(id, 'check')) }, changed ? 'もう一度確認済みにする' : '確認済みにする')),
    (e?.comments || []).map((c) => h('div', { class: 'review-c' + (c.resolved ? ' resolved' : '') },
      h('div', { class: 'small muted' }, `${c.by}（${c.at}）`, c.source === 'html' ? '・閲覧用HTMLから' : '', c.resolved ? `・解決済み（${c.resolved_by || ''}）` : ''),
      h('div', { style: 'white-space:pre-wrap' }, c.text),
      h('button', { class: 'btn-link small', onclick: () => done(act(id, c.resolved ? 'reopen' : 'resolve', { comment_id: c.id })) }, c.resolved ? '未解決に戻す' : '解決済みにする'))),
    ta,
    h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:4px' },
      h('button', { class: 'btn btn-sm', onclick: () => { const t = ta.value.trim(); if (!t) return toast('コメントを入れてください'); done(act(id, 'comment', { text: t })) } }, '質問・コメントを送る')),
    STATIC ? h('div', { class: 'small muted' }, 'このページで書いた確認・コメントは、このブラウザの中に残ります。「確認・質疑」の画面で書き出して、送り主に返送してください。') : null)
}

// 閲覧用HTMLで書いた記録を書き出す（返送用）
function exportData() {
  return { kind: 'notekit-reviews', title: document.title, group: S.state?.group?.name || '', by: S.who || '', exported_at: now(), items: local() }
}
function download(text, name) {
  // パソコンに保存したHTML（file://）では blob の名前が無視されることがあるため、data: で渡す
  const a = h('a', { href: 'data:application/json;charset=utf-8,' + encodeURIComponent(text), download: name })
  document.body.append(a); a.click(); setTimeout(() => a.remove(), 1000)
}

// 一覧の画面（確認・質疑）。openNode は計算の確認欄を開く関数
export function reviewsPage(main, openNode) {
  const all = allReviews()
  const F = reviewsPage.f ||= { filter: 'open' }
  const rows = Object.entries(all).map(([id, e]) => {
    const n = node(id)
    const open = (e.comments || []).filter((c) => !c.resolved)
    const st = open.length ? ['コメント未解決', 'warn'] : e.checked ? (changedSince(e, id) ? ['確認後に値が変化', 'warn'] : ['確認済み', 'ok']) : ['解決済み', '']
    return { id, e, n, open, st }
  }).filter((r) => F.filter === 'all' || (F.filter === 'open' ? r.open.length || r.st[0] === '確認後に値が変化' : r.st[0] === '確認済み'))
  const render = () => reviewsPage(main, openNode)
  const count = (pred) => Object.entries(all).filter(([id, e]) => pred(e, id)).length
  const imp = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none', onchange: async (ev) => {
    const f = ev.target.files[0]; if (!f) return
    await importText(await f.text()); render()
  } })
  const paste = h('textarea', { rows: 3, placeholder: '書き出した内容（{"kind":"notekit-reviews", …}）を貼り付けても取り込めます', style: 'width:100%' })
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'crumb' }, S.state.group.name), h('h1', null, '確認・質疑')),
      h('div', { class: 'tools' }, STATIC
        ? [h('button', { class: 'btn btn-primary keep', onclick: () => download(JSON.stringify(exportData(), null, 1), `review_comments_${now().slice(0, 10)}.json`) }, '確認・コメントを書き出す（返送用）'),
          h('button', { class: 'btn keep', onclick: async () => { try { await navigator.clipboard.writeText(JSON.stringify(exportData())); toast('コピーしました。メールなどに貼り付けて返送してください') } catch { toast('コピーできませんでした。書き出すボタンを使ってください', 4000) } } }, 'コピー（メールに貼る）')]
        : [h('button', { class: 'btn btn-primary', onclick: () => imp.click() }, '閲覧用HTMLのコメントを取り込む'), imp])),
    h('div', { class: 'alert alert-info' },
      '計算の確認欄（数値を押すと右に出る欄）の下で、数値ごとに「確認済み」の記録と質問・コメントを残せます。',
      '確認したときの値を残すので、そのあと値が変わると「確認後に値が変化」と出ます。',
      STATIC ? 'このページで書いた内容は、このブラウザの中に残ります。右上のボタンで書き出して、送り主に返送してください。'
        : '閲覧用HTMLを受け取った人が書いたコメントは、返送されたファイルを右上のボタンで取り込みます。'),
    STATIC ? null : h('details', null, h('summary', { class: 'small' }, '貼り付けて取り込む'), paste,
      h('button', { class: 'btn btn-sm', onclick: async () => { await importText(paste.value); render() } }, '取り込む')),
    h('div', { class: 'row', style: 'margin:8px 0' }, h('div', { class: 'seg' },
      [['open', `未解決 ${count((e, id) => (e.comments || []).some((c) => !c.resolved) || changedSince(e, id))}`], ['checked', `確認済み ${count((e, id) => e.checked && !changedSince(e, id) && !(e.comments || []).some((c) => !c.resolved))}`], ['all', `すべて ${count(() => true)}`]]
        .map(([k, l]) => h('button', { class: F.filter === k ? 'on' : '', onclick: () => { F.filter = k; render() } }, l)))),
    rows.length ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, ['状態', '項目', 'いまの値', '確認', '質問・コメント'].map((t) => h('th', null, t)))),
      h('tbody', null, rows.map((r) => h('tr', null,
        h('td', null, h('span', { class: 'badge ' + r.st[1] }, r.st[0])),
        h('td', null, h('a', { onclick: () => openNode(r.id) }, r.n?.label || r.e.checked?.label || r.e.comments?.[0]?.label || r.id), h('div', { class: 'small muted' }, r.id)),
        h('td', { class: 'num' }, r.n ? fmtNode(r.n) : h('span', { class: 'muted' }, '（いまの計算にない）')),
        h('td', { class: 'small' }, r.e.checked ? `${r.e.checked.by}（${r.e.checked.at}）` : ''),
        h('td', { class: 'small' }, (r.e.comments || []).map((c) => h('div', { class: c.resolved ? 'muted' : '' }, `${c.resolved ? '✓ ' : '● '}${c.by}：${c.text}`)))))))) :
      h('div', { class: 'muted' }, '該当する記録はありません'),
  )
}

async function importText(text) {
  let d
  try { d = JSON.parse(text) } catch { return toast('読み取れませんでした（書き出したファイルか、その中身を使ってください）', 4000) }
  try {
    const r = await api.post('/api/reviews/import', d)
    S.state.reviews = r.reviews
    toast(`取り込みました：コメント ${r.count.comments}件・確認 ${r.count.checks}件` + (r.count.skipped ? `（取込み済み ${r.count.skipped}件は除外）` : ''), 4000)
  } catch (e) { toast(e.message, 4000) }
}
