// 左のメニュー（ツリー）。「単体（会社別）」と「連結」で別のツリーを出す
import { S, h, curPath, go } from './util.js'
import { CO, TABS, tabStatus, companyData } from './company.js'

const NAV = { mode: 'single' }
const CONSOL = [
  { key: 'home', label: '会社別の状況', href: '#/' },
  { key: 'elim', label: '連結消去（グループ内取引）', href: '#/elim' },
  { key: 'notes', label: '連結注記', href: '#/notes', children: true },
  { key: 'sched', label: '返済・回収予定（借入金・貸付金）', href: '#/sched' },
  { key: 'supp', label: '付属明細表（社債・借入金等）', href: '#/supp' },
  { key: 'checks', label: '確認事項', href: '#/checks' },
]
const COMMON = [['settings', '設定（グループ・会社）', '#/settings'], ['audit', '変更履歴', '#/audit']]

export function scrollToId(id) {
  const el = document.getElementById(id) || document.querySelector(`[data-row="${id}"]`)
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: el.tagName === 'TR' ? 'center' : 'start' })
  el.classList.add('flash')
  setTimeout(() => el.classList.remove('flash'), 1600)
}
function goTo(hash, id) {
  if (curPath().split('?')[0] !== hash.split('?')[0]) { go(hash); setTimeout(() => scrollToId(id), 400) } else scrollToId(id)
}

function step(no, label, { href, active, status, children }) {
  const li = h('li', { class: 'nav-step' + (active ? ' on' : '') })
  li.append(h('a', { class: 'nav-head', href, title: status?.title || '' },
    h('span', { class: 'nav-no' }, String(no)), h('span', { class: 'nav-label' }, label),
    status?.icon ? h('span', { class: 'nav-st ' + status.cls }, status.icon) : null))
  if (children?.length && active) {
    li.append(h('ul', { class: 'nav-sub' }, children.map(([text, fn]) => h('li', null, h('a', { onclick: fn }, h('span', { class: 'nav-dot' }), text)))))
  }
  return li
}

export function renderSidebar() {
  const el = document.getElementById('sidebar')
  if (!el || !S.state) return
  const [path] = curPath().replace(/^#/, '').split('?')
  const parts = path.split('/').filter(Boolean)
  const top = parts[0] || 'home'
  if (top === 'co') NAV.mode = 'single'
  else if (['elim', 'notes', 'checks', 'home', 'sched', 'supp'].includes(top)) NAV.mode = 'consol'
  const firstCo = S.state.companies[0]?.code
  const modeSel = h('div', { class: 'nav-mode' },
    h('button', { class: NAV.mode === 'single' ? 'on' : '', onclick: () => { go(`#/co/${CO.code || firstCo || ''}/${CO.tab || 'basic'}`) } }, '単体（会社別）'),
    h('button', { class: NAV.mode === 'consol' ? 'on' : '', onclick: () => { go('#/notes') } }, '連結'))
  let tree
  if (NAV.mode === 'single') {
    const code = CO.code || firstCo
    const y = CO.year || 'cur'
    const cy = companyData()
    const coSel = h('select', { class: 'nav-co', onchange: (e) => { go(`#/co/${e.target.value}/${CO.tab || 'basic'}?y=${y}`) } },
      S.state.companies.map((c) => h('option', { value: c.code, selected: c.code === code }, `${c.code} ${c.name}${c.currency !== 'JPY' ? '（' + c.currency + '）' : ''}`)))
    const yearSel = h('div', { class: 'seg', style: 'margin-top:6px;width:100%' }, [['prior', '前期'], ['cur', '当期']].map(([k, l]) =>
      h('button', { class: k === y ? 'on' : '', style: 'flex:1', onclick: () => { go(`#/co/${code}/${CO.tab || 'basic'}?y=${k}`) } }, l)))
    const kids = (k) => {
      if (!cy || !['sec', 'recv', 'debt', 'deriv', 'dcf'].includes(k)) return null
      const acc = Object.fromEntries(S.meta.accounts.map((a) => [a.key, a]))
      const res = S.calc?.results?.[code]?.[y]?.items || {}
      const list = (cy.items || []).filter((it) => (k === 'dcf' ? res[it.id]?.method === 'dcf' : acc[it.account]?.group === k))
      return list.map((it) => [it.name || acc[it.account]?.label || '（名前なし）', () => goTo(`#/co/${code}/${k}?y=${y}`, (k === 'dcf' ? 'dcf-' : 'it-') + it.id)])
    }
    tree = h('div', null, h('div', { class: 'nav-co-wrap' }, h('div', { class: 'small muted' }, '会社・年度'), coSel, yearSel),
      h('ol', { class: 'nav-tree' }, TABS.map(([k, l], i) => step(i + 1, l, {
        href: `#/co/${code}/${k}?y=${y}`, active: top === 'co' && (parts[2] || 'basic') === k, status: code ? tabStatus(k) : null, children: kids(k),
      }))))
  } else {
    const tables = S.calc?.notes?.cur?.tables || []
    tree = h('ol', { class: 'nav-tree' }, CONSOL.map((it, i) => {
      const children = it.children ? [...tables.map((t, n) => [`${n + 1}. ${t.title}`, () => goTo('#/notes', 'note-' + t.key)]),
        ['金融商品の状況・評価技法', () => goTo('#/notes', 'note-text')]] : null
      const st = it.key === 'checks' ? (() => { const n = window.warnCount?.() || 0; return n ? { icon: String(n), cls: 'warn', title: `確認事項 ${n}件` } : { icon: '✓', cls: 'ok', title: '確認事項なし' } })() : null
      return step(i + 1, it.label, { href: it.href, active: top === it.key, status: st, children })
    }))
  }
  el.replaceChildren(h('button', { class: 'btn nav-close', type: 'button' }, '閉じる'), modeSel, tree, h('div', { class: 'nav-common' }, COMMON.map(([k, l, href]) => h('a', { href, class: top === k ? 'on' : '' }, l))))
}
window.renderSidebar = renderSidebar
