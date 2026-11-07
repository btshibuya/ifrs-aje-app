// 左のツリーメニュー（注記アプリ共通）
// 「単体」「連結」など、モードごとに別のツリーを出す。中身はアプリが configureNav で渡す。
//
// configureNav({
//   modes: [{ key, label, match: (top) => bool, go: () => {}, tree: (ctx) => ({ header: Node|null, steps: [...] }) }],
//   common: [[key, label, href], ...],
// })
// steps の要素：{ label, href, active, status: {icon, cls, title}, children: [[text, onClick], ...], open }
import { S, h } from './util.js'

let CFG = { modes: [], common: [] }
const NAV = { mode: null }

export function configureNav(cfg) { CFG = cfg }

export function scrollToHeading(prefix) {
  const el = [...document.querySelectorAll('#main h2, #main h3')].find((e) => e.textContent.trim().startsWith(prefix))
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

export function scrollToRow(id) {
  const el = document.querySelector(`[data-row="${id}"]`)
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  el.classList.add('flash')
  setTimeout(() => el.classList.remove('flash'), 1600)
}

function step(no, s) {
  const li = h('li', { class: 'nav-step' + (s.active ? ' on' : '') })
  li.append(h('a', { class: 'nav-head', href: s.href || null, onclick: s.onClick || null, title: s.status?.title || '' },
    h('span', { class: 'nav-no' }, String(no)),
    h('span', { class: 'nav-label' }, s.label),
    s.status?.icon ? h('span', { class: 'nav-st ' + (s.status.cls || '') }, s.status.icon) : null))
  if (s.children?.length && s.open) {
    li.append(h('ul', { class: 'nav-sub' }, s.children.map(([text, fn, cls]) => h('li', null, h('a', { onclick: fn, class: cls || '' }, h('span', { class: 'nav-dot' }), text)))))
  }
  return li
}

// 幅の狭い画面：ヘッダーに「メニュー」ボタンを置き、左のツリーを左から出す。画面を移ったら閉じる
function initMobileNav() {
  if (document.querySelector('.nav-toggle')) return
  const side = document.getElementById('sidebar')
  const header = document.querySelector('.app-header')
  if (!side || !header) return
  const back = h('div', { class: 'nav-backdrop' })
  const close = () => { side.classList.remove('open'); back.classList.remove('open') }
  back.onclick = close
  document.body.append(back)
  header.prepend(h('button', { class: 'nav-toggle', 'aria-label': 'メニューを開く', onclick: () => { side.classList.add('open'); back.classList.add('open') } }, '☰ メニュー'))
  window.addEventListener('hashchange', close)
  side.addEventListener('click', (e) => { if (e.target.closest('a[href]')) close() })
}

export function renderSidebar() {
  initMobileNav()
  const el = document.getElementById('sidebar')
  if (!el || !S.state || !CFG.modes.length) return
  const [path] = location.hash.replace(/^#/, '').split('?')
  const parts = path.split('/').filter(Boolean)
  const top = parts[0] || 'home'
  const m = CFG.modes.find((x) => x.match(top, parts))
  if (m) NAV.mode = m.key
  if (!NAV.mode) NAV.mode = CFG.modes[0].key
  const mode = CFG.modes.find((x) => x.key === NAV.mode)
  const t = mode.tree({ top, parts })
  el.replaceChildren(
    CFG.modes.length > 1 ? h('div', { class: 'nav-mode', style: `grid-template-columns:repeat(${CFG.modes.length},1fr)` },
      CFG.modes.map((x) => h('button', { class: x.key === NAV.mode ? 'on' : '', onclick: x.go }, x.label))) : null,
    t.header || null,
    h('ol', { class: 'nav-tree' }, t.steps.map((s, i) => step(i + 1, s))),
    h('div', { class: 'nav-common' }, (CFG.common || []).map(([k, l, href]) => h('a', { href, class: top === k ? 'on' : '' }, l))))
}
window.renderSidebar = renderSidebar
