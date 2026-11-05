// 左のメニュー（ツリー）。「単体」と「連結」で別のツリーを出す
import { S, h } from './util.js'
import { CO, TABS, tabStatus, companyData } from './company.js'

const NAV = { mode: 'single', open: {} }

const CONSOL = [
  { key: 'home', label: '会社別の状況', href: '#/' },
  { key: 'journals', label: '連結仕訳の取込み', href: '#/journals' },
  {
    key: 'notes', label: '連結注記', href: '#/notes',
    children: [
      ['1. 繰延税金資産及び繰延税金負債', '1. 繰延税金資産'],
      ['評価性引当額の変動', '（参考）評価性引当額'],
      ['繰越欠損金の繰越期限別', '（注）税務上の繰越欠損金'],
      ['2. 税率差異', '2. 法定実効税率'],
      ['3. 税率変更', '3. 法人税等の税率の変更'],
      ['4. グループ通算制度', '4. 法人税及び地方法人税'],
      ['各社の実効税率と会社区分', '（参考）各社の法定実効税率'],
    ],
  },
  { key: 'checks', label: '確認事項', href: '#/checks' },
]
const COMMON = [['settings', '設定（マスタ・会社）', '#/settings'], ['audit', '変更履歴', '#/audit']]

function scrollToHeading(prefix) {
  const el = [...document.querySelectorAll('#main h2, #main h3')].find((e) => e.textContent.trim().startsWith(prefix))
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
function scrollToRow(id) {
  const el = document.querySelector(`[data-row="${id}"]`)
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  el.classList.add('flash')
  setTimeout(() => el.classList.remove('flash'), 1600)
}

function step(no, label, { href, active, status, children, onClick, open }) {
  const li = h('li', { class: 'nav-step' + (active ? ' on' : '') })
  li.append(h('a', { class: 'nav-head', href: href || null, onclick: onClick || null, title: status?.title || '' },
    h('span', { class: 'nav-no' }, String(no)),
    h('span', { class: 'nav-label' }, label),
    status?.icon ? h('span', { class: 'nav-st ' + status.cls }, status.icon) : null))
  if (children?.length && open) {
    li.append(h('ul', { class: 'nav-sub' }, children.map(([text, fn, cls]) => h('li', null, h('a', { onclick: fn, class: cls || '' }, h('span', { class: 'nav-dot' }), text)))))
  }
  return li
}

export function renderSidebar() {
  const el = document.getElementById('sidebar')
  if (!el || !S.state) return
  const [path] = location.hash.replace(/^#/, '').split('?')
  const parts = path.split('/').filter(Boolean)
  const top = parts[0] || 'home'
  if (top === 'co') NAV.mode = 'single'
  else if (['journals', 'notes', 'checks', 'home'].includes(top)) NAV.mode = 'consol'

  const modeSel = h('div', { class: 'nav-mode' },
    h('button', { class: NAV.mode === 'single' ? 'on' : '', onclick: () => { location.hash = CO.code ? `#/co/${CO.code}/${CO.tab || 'pdf'}` : '#/co' } }, '単体（会社別）'),
    h('button', { class: NAV.mode === 'consol' ? 'on' : '', onclick: () => { location.hash = '#/notes' } }, '連結'))

  let tree
  if (NAV.mode === 'single') {
    const code = CO.code || S.state.companies[0]?.code
    const y = CO.year || 'cur'
    const cy = companyData(y)
    const coSel = h('select', { class: 'nav-co', onchange: (e) => { location.hash = `#/co/${e.target.value}/${CO.tab || 'pdf'}` } },
      S.state.companies.map((c) => h('option', { value: c.code, selected: c.code === code }, `${c.code} ${c.name}`)))
    const kids = (k) => {
      if (k === 'temp' && cy) {
        return (cy.temp || []).filter((t) => (t.kind && t.kind !== 'auto' ? t.kind : t._guess?.kind) !== 'exclude')
          .map((t) => [t.label || '（名前なし）', () => { if (CO.tab !== 'temp') location.hash = `#/co/${code}/temp`; setTimeout(() => scrollToRow('temp-' + t.id), 300) }])
      }
      if (k === 'nol' && cy) return (cy.nol || []).map((n) => [`${n.vintage_end} 発生`, () => { if (CO.tab !== 'nol') location.hash = `#/co/${code}/nol`; setTimeout(() => scrollToRow('nol-' + n.id), 300) }])
      return null
    }
    tree = h('div', null, h('div', { class: 'nav-co-wrap' }, h('div', { class: 'small muted' }, '会社'), coSel),
      h('ol', { class: 'nav-tree' }, TABS.map(([k, l], i) => {
        const active = parts[0] === 'co' && (parts[2] || 'pdf') === k
        const children = kids(k)
        return step(i + 1, l.replace(/^\d+\. /, ''), { href: `#/co/${code}/${k}`, active, status: CO.code ? tabStatus(k, y) : null, children, open: active || NAV.open[k] })
      })))
  } else {
    tree = h('ol', { class: 'nav-tree' }, CONSOL.map((it, i) => {
      const active = top === it.key
      const children = it.children ? it.children.map(([text, prefix]) => [text, () => { if (top !== 'notes') { location.hash = '#/notes'; setTimeout(() => scrollToHeading(prefix), 500) } else scrollToHeading(prefix) }]) : null
      const st = it.key === 'checks' ? (() => { const n = window.warnCount?.() || 0; return n ? { icon: String(n), cls: 'warn', title: `確認事項 ${n}件` } : { icon: '✓', cls: 'ok', title: '確認事項なし' } })() : null
      return step(i + 1, it.label, { href: it.href, active, status: st, children, open: active })
    }))
  }
  el.replaceChildren(modeSel, tree,
    h('div', { class: 'nav-common' }, COMMON.map(([k, l, href]) => h('a', { href, class: top === k ? 'on' : '' }, l))))
}
window.renderSidebar = renderSidebar
