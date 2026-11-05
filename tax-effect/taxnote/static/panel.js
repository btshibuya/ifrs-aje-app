// 検証パネル：数値を押すと、計算式・参照元・出典（申告書PDFの該当箇所）を表示する
import { S, h, api, node, fmtNode, yen, modal, companyName, toast } from './util.js'

const panel = () => document.getElementById('panel')
const wordCache = {}

async function pageInfo(doc, page) {
  const k = `${doc}:${page}`
  if (!wordCache[k]) wordCache[k] = await api.get(`/api/docs/${doc}/page/${page}/words`)
  return wordCache[k]
}

function coOf(id) {
  if (id.startsWith('C:')) return '連結'
  if (id.startsWith('J:')) return '仕訳'
  return id.split(':')[0]
}

export function highlight(id, scroll = true) {
  document.querySelectorAll('.hl, .hl-main').forEach((e) => e.classList.remove('hl', 'hl-main'))
  if (!id) return
  const n = node(id)
  const refs = new Set(n?.refs || [])
  document.querySelectorAll('[data-node]').forEach((e) => {
    const k = e.getAttribute('data-node')
    if (k === id) e.classList.add('hl-main')
    else if (refs.has(k)) e.classList.add('hl')
  })
  const first = document.querySelector('.hl-main')
  if (first && scroll) first.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

function formulaEl(n) {
  if (!n.formula) return null
  const parts = n.formula.split(/(\{\d+\})/)
  return h('div', { class: 'formula' }, parts.map((p) => {
    const m = p.match(/^\{(\d+)\}$/)
    if (!m) return p
    const rid = n.refs[Number(m[1])]
    const rn = node(rid)
    const tag = coOf(rid) !== coOf(n.id) ? `［${coOf(rid)}］` : ''
    return h('span', { class: 'chip' + (rn?.kind === 'input' ? ' input' : ''), title: rn?.label || rid, onclick: () => openNode(rid) },
      rn ? `${tag}${rn.label}：${fmtNode(rn)}` : rid)
  }))
}

async function pdfSnippet(src, big = false) {
  const info = await pageInfo(src.doc, src.page)
  const box = (bb, cls) => bb && h('div', { class: cls, style: `left:${bb[0] / info.width * 100}%;top:${bb[1] / info.height * 100}%;width:${(bb[2] - bb[0]) / info.width * 100}%;height:${(bb[3] - bb[1]) / info.height * 100}%` })
  // パネルでは2倍に拡大し、該当箇所が真ん中に来るようにスクロールする
  const wrap = h('div', { class: 'pdfbox', style: big ? '' : 'width:220%' }, h('img', { src: `/api/docs/${src.doc}/page/${src.page}.png`, alt: 'PDF' }), box(src.row_bbox, 'rowbox'), box(src.bbox, 'box'))
  const scroller = h('div', { class: big ? 'pdfwrap' : '', style: big ? '' : 'max-height:300px;overflow:auto' }, wrap)
  const img = wrap.querySelector('img')
  img.onload = () => {
    if (!src.bbox) return
    scroller.scrollTop = Math.max(0, src.bbox[1] / info.height * img.clientHeight - 130)
    scroller.scrollLeft = Math.max(0, (src.bbox[0] + src.bbox[2]) / 2 / info.width * img.clientWidth - scroller.clientWidth / 2)
  }
  return scroller
}

function srcBlock(n) {
  const s = n.src
  if (!s) return null
  const box = h('div', { class: 'card soft', style: 'margin-top:8px' })
  if (s.type === 'pdf') {
    const doc = S.state?.docs?.find((d) => d.id === s.doc)
    box.append(h('div', null, h('b', null, '出典：'), `${doc?.filename || '申告書'}　${s.form || ''}　${s.page}ページ`),
      h('div', { class: 'small' }, `行「${s.row_label || ''}」　列 ${s.column || ''}　読み取った文字「${s.text || ''}」`),
      h('div', { class: 'row', style: 'margin:6px 0' },
        h('button', { class: 'btn btn-sm', onclick: () => openPdf(s) }, '大きく表示'),
        h('a', { class: 'btn btn-sm', href: `/api/docs/${s.doc}/file`, target: '_blank' }, '原本を開く'),
        h('button', { class: 'btn btn-sm', onclick: async () => { const r = await api.get(`/api/docs/${s.doc}/verify`); toast(r.ok ? '原本のハッシュ値が取込み時と一致しました（書換えなし）' : '原本のハッシュ値が一致しません！', 3500) } }, '原本の確認（ハッシュ値）')))
    const holder = h('div', null, '読込み中…')
    box.append(holder)
    pdfSnippet(s).then((el) => holder.replaceChildren(el))
  } else if (s.type === 'journal') {
    box.append(h('div', null, h('b', null, '出典：'), `連結仕訳 ${s.file || ''}（シート ${s.sheet || ''}）${s.row}行目`), h('div', { class: 'small' }, s.text || ''))
  } else {
    box.append(h('div', null, h('b', null, '出典：'), '手入力', s.path ? h('span', { class: 'muted small' }, `（${s.path}）`) : null), s.note ? h('div', { class: 'small' }, s.note) : null)
  }
  return box
}

// 式に値を入れた文字（例：12,000,000円 × 31.52%）
function filled(n) {
  if (!n.formula) return ''
  return n.formula.replace(/\{(\d+)\}/g, (_, k) => fmtNode(node(n.refs[Number(k)])))
}

// 計算過程のドリルダウン表：▶ を押すと、その値の計算に使った値を下に開く
function drillTable(rootId) {
  const tbody = h('tbody')
  const row = (id, level) => {
    const n = node(id)
    if (!n) return null
    const has = n.refs.length > 0
    const tr = h('tr', { 'data-level': level })
    const tog = h('span', { class: 'drill-tog' }, has ? '▶' : (n.kind === 'input' ? '■' : '・'))
    let opened = false
    const kids = []
    tog.onclick = (e) => {
      e.stopPropagation()
      if (!has) return
      opened = !opened
      tog.textContent = opened ? '▼' : '▶'
      if (opened) {
        let after = tr
        for (const r of n.refs) {
          const child = row(r, level + 1)
          if (!child) continue
          after.after(child.tr)
          kids.push(child)
          after = child.last()
        }
      } else {
        kids.splice(0).forEach((k) => k.remove())
      }
    }
    const srcTag = n.kind === 'input' ? h('span', { class: 'src' + (n.src?.type === 'pdf' ? '' : ' manual') }, n.src?.type === 'pdf' ? `PDF p.${n.src.page}` : n.src?.type === 'journal' ? '仕訳' : n.src?.type === 'carry' ? '繰越' : '入力') : null
    tr.append(
      h('td', { style: `padding-left:${4 + level * 14}px` }, tog, ' ', h('span', { class: 'badge', style: 'font-size:10px;padding:0 4px' }, coOf(id)), ' ', h('a', { onclick: () => openNode(id), title: id }, n.label), srcTag),
      h('td', { class: 'num nowrap' }, fmtNode(n)),
      h('td', { class: 'small muted' }, n.formula ? '＝ ' + filled(n) : ''))
    const self = { tr, remove: () => { kids.splice(0).forEach((k) => k.remove()); tr.remove() }, last: () => (kids.length ? kids[kids.length - 1].last() : tr) }
    return self
  }
  const first = row(rootId, 0)
  tbody.append(first.tr)
  first.tr.querySelector('.drill-tog').click()   // 1段目は開いておく
  return h('div', { class: 'drill' }, h('table', { class: 'tbl drill-tbl' }, h('thead', null, h('tr', null, h('th', null, '項目（▶で内訳を開く・名前を押すとその値へ移動）'), h('th', null, '値'), h('th', null, '値を入れた式'))), tbody))
}

export function openNode(id, push = true) {
  const n = node(id)
  const p = panel()
  p.classList.add('open')
  if (push) {
    const st = S.panelStack
    if (st[st.length - 1] !== id) st.push(id)
    if (st.length > 12) st.shift()
  }
  if (!n) { p.replaceChildren(h('div', null, '計算結果がありません（保存後に再計算してください）', id)); return }
  const co = coOf(id)
  const refsByCo = n.refs.map((r) => ({ id: r, n: node(r) })).filter((x) => x.n)
  p.replaceChildren(
    h('div', { class: 'panel-head' },
      h('b', null, '計算の確認'),
      h('span', { class: 'spacer' }),
      S.panelStack.length > 1 ? h('button', { class: 'btn btn-sm', onclick: () => { S.panelStack.pop(); openNode(S.panelStack[S.panelStack.length - 1], false) } }, '← 戻る') : null,
      h('button', { class: 'btn btn-sm', onclick: () => { p.classList.remove('open'); S.panelStack = []; highlight(null) } }, '×')),
    h('div', { class: 'crumbs' }, S.panelStack.slice(0, -1).map((x) => h('a', { onclick: () => openNode(x) }, (node(x)?.label || x).slice(0, 14) + ' ›'))),
    h('div', { class: 'small muted' }, co === '連結' ? '連結' : co === '仕訳' ? '連結仕訳' : `${co} ${companyName(co)}`, id.includes(':cur:') || id.startsWith('C:cur') || id.startsWith('J:cur') ? '・当期' : id.includes(':prior:') || id.startsWith('C:prior') || id.startsWith('J:prior') ? '・前期' : ''),
    h('div', { style: 'font-weight:700;margin:2px 0' }, n.label),
    h('div', { class: 'val' }, fmtNode(n)),
    n.kind === 'input' ? h('div', { class: 'badge' }, '入力値') : null,
    formulaEl(n),
    n.formula && n.refs.length ? h('div', { class: 'small sub', style: 'margin:-2px 0 6px' }, '値を入れると：', filled(n), ' ＝ ', h('b', null, fmtNode(n))) : null,
    n.note ? h('div', { class: 'small sub' }, '※ ' + n.note) : null,
    srcBlock(n),
    refsByCo.length ? h('h3', null, '計算過程のドリルダウン') : null,
    refsByCo.length ? drillTable(id) : null,
    h('div', { class: 'small muted', style: 'margin-top:10px;word-break:break-all' }, 'ID: ' + id),
  )
  highlight(id)
}

// PDF を大きく表示。assign を渡すと、数字を押して入力欄に割り当てられる
export async function openPdf(src, assign) {
  let page = src.page || 1
  const body = h('div')
  const m = modal(assign ? `PDFから値を割り当てる：${assign.label}` : '申告書PDF', body)
  async function draw() {
    const info = await pageInfo(src.doc, page)
    const pct = (bb) => `left:${bb[0] / info.width * 100}%;top:${bb[1] / info.height * 100}%;width:${(bb[2] - bb[0]) / info.width * 100}%;height:${(bb[3] - bb[1]) / info.height * 100}%`
    const wrap = h('div', { class: 'pdfbox' }, h('img', { src: `/api/docs/${src.doc}/page/${page}.png` }))
    if (page === src.page && src.row_bbox) wrap.append(h('div', { class: 'rowbox', style: pct(src.row_bbox) }))
    if (page === src.page && src.bbox) wrap.append(h('div', { class: 'box', style: pct(src.bbox) }))
    if (assign) {
      info.words.filter((w) => w.amount !== null).forEach((w) => wrap.append(h('div', {
        class: 'word', style: pct(w.bbox), title: `${w.text} を割り当てる`,
        onclick: async () => {
          if (!confirm(`${w.text} を「${assign.label}」に割り当てますか？`)) return
          await api.post(`/api/cy/${assign.code}/${assign.year}/assign`, { path: assign.path, value: w.amount, doc: src.doc, page, bbox: w.bbox, text: w.text, row_label: assign.label })
          m.close()
          assign.done && assign.done()
        },
      })))
    }
    const n = info.pages || 1
    body.replaceChildren(
      h('div', { class: 'row', style: 'margin-bottom:8px' },
        h('button', { class: 'btn btn-sm', disabled: page <= 1, onclick: () => { page--; draw() } }, '前のページ'),
        h('span', null, `${page} / ${n} ページ`),
        h('button', { class: 'btn btn-sm', disabled: page >= n, onclick: () => { page++; draw() } }, '次のページ'),
        assign ? h('span', { class: 'alert alert-info', style: 'margin:0' }, '数字（枠が出る所）を押すと割り当てます') : null,
        h('span', { class: 'spacer' }),
        h('a', { class: 'btn btn-sm', href: `/api/docs/${src.doc}/file`, target: '_blank' }, '原本を開く')),
      h('div', { class: 'pdfwrap' }, wrap))
    const img = wrap.querySelector('img')
    img.onload = () => { if (src.bbox && page === src.page) body.querySelector('.pdfwrap').scrollTop = Math.max(0, src.bbox[1] / info.height * img.clientHeight - 200) }
  }
  draw()
}

window.openNode = openNode
// Esc で検証パネルを閉じる（モーダルが開いているときはモーダルを先に閉じる）
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.querySelector('.modal-bg')) return
  const p = panel()
  if (p.classList.contains('open')) { p.classList.remove('open'); S.panelStack = []; highlight(null) }
})
window.openPdf = openPdf
