// 確認（レビュー）の記録と質疑（Python 版 notekit/reviews.py を移したもの）
//
// 数値（計算過程のノード）ごとに、次を残す。保存先は kv「reviews」。
//   { ノードID: { checked: {by, at, label, value, source} | null,
//                 comments: [{id, by, at, text, resolved, source, resolved_by, resolved_at}] } }
import { newId } from './py.js'

export const KEY = 'reviews'

function _now() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function entry(reviews, node) {
  if (!(node in reviews)) reviews[node] = { checked: null, comments: [] }
  return reviews[node]
}

const id12 = () => newId() + newId().slice(0, 2)

/** 1件の操作。action：check（確認済みにする）／uncheck／comment／resolve／reopen */
export function apply(reviews, node, action, who = '', text = '', commentId = null, label = '', value = null, source = 'app') {
  const e = entry(reviews, node)
  who = who || '（名前なし）'
  if (action === 'check') {
    e.checked = { by: who, at: _now(), label, value, source }
  } else if (action === 'uncheck') {
    e.checked = null
  } else if (action === 'comment') {
    if (!(text || '').trim()) throw new Error('コメントが空です')
    e.comments.push({ id: commentId || id12(), by: who, at: _now(), text: text.trim(), resolved: false, source, label })
  } else if (action === 'resolve' || action === 'reopen') {
    const c = e.comments.find((x) => x.id === commentId)
    if (!c) throw new Error('コメントが見つかりません')
    c.resolved = action === 'resolve'
    if (action === 'resolve') { c.resolved_by = who; c.resolved_at = _now() } else { c.resolved_by = null; c.resolved_at = null }
  } else {
    throw new Error(`操作「${action}」は使えません`)
  }
  if (!e.checked && !e.comments.length) delete reviews[node]
  return reviews
}

/** 閲覧用HTMLから書き出した記録を取り込む。同じIDのコメントは重ねない。[reviews, 件数] */
export function importItems(reviews, items, defaultBy = '') {
  const n = { comments: 0, checks: 0, skipped: 0 }
  if (!items || typeof items !== 'object' || Array.isArray(items)) {
    throw new Error('取り込むデータの形が違います（閲覧用HTMLの「書き出す」で作ったものを使ってください）')
  }
  for (const [node, it] of Object.entries(items)) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) continue
    const e = entry(reviews, node)
    const have = new Set(e.comments.map((c) => c.id))
    for (const c of (it.comments || [])) {
      if (!c || typeof c !== 'object' || !String(c.text || '').trim()) continue
      if (have.has(c.id)) { n.skipped += 1; continue }
      e.comments.push({ id: c.id || id12(), by: c.by || defaultBy || '（名前なし）',
        at: c.at || _now(), text: String(c.text).trim(), resolved: !!c.resolved,
        source: 'html', label: c.label || '' })
      n.comments += 1
    }
    const ck = it.checked
    if (ck && typeof ck === 'object' && (!e.checked || (ck.at || '') > (e.checked.at || ''))) {
      e.checked = { by: ck.by ?? null, at: ck.at ?? null, label: ck.label ?? null, value: ck.value ?? null, source: 'html' }
      n.checks += 1
    }
    if (!e.checked && !e.comments.length) delete reviews[node]
  }
  return [reviews, n]
}
