// 税効果注記ツールの左のツリー（中身の定義）。描画は共通部品 /kit/sidebar.js
import { S, h } from '../kit/util.js'
import { configureNav, renderSidebar, scrollToHeading, scrollToRow } from '../kit/sidebar.js'
import { CO, TABS, tabStatus, companyData } from './company.js'

const NOTE_SECTIONS = [
  ['1. 繰延税金資産及び繰延税金負債', '1. 繰延税金資産'],
  ['評価性引当額の変動', '（参考）評価性引当額'],
  ['繰越欠損金の繰越期限別', '（注）税務上の繰越欠損金'],
  ['2. 税率差異', '2. 法定実効税率'],
  ['3. 税率変更', '3. 法人税等の税率の変更'],
  ['4. グループ通算制度', '4. 法人税及び地方法人税'],
  ['各社の実効税率と会社区分', '（参考）各社の法定実効税率'],
  ['増減分析（前期末→当期末）', '（参考）繰延税金資産・負債の増減分析'],
]

function singleTree({ parts }) {
  const code = CO.code || S.state.companies[0]?.code
  const y = CO.year || 'cur'
  const cy = companyData(y)
  const coSel = h('select', { class: 'nav-co', onchange: (e) => { location.hash = `#/co/${e.target.value}/${CO.tab || 'pdf'}` } },
    S.state.companies.map((c) => h('option', { value: c.code, selected: c.code === code }, `${c.code} ${c.name}`)))
  const kids = (k) => {
    const go = (tab, row) => () => { if (CO.tab !== tab) location.hash = `#/co/${code}/${tab}`; setTimeout(() => scrollToRow(row), 300) }
    if (k === 'temp' && cy) {
      return (cy.temp || []).filter((t) => (t.kind && t.kind !== 'auto' ? t.kind : t._guess?.kind) !== 'exclude')
        .map((t) => [t.label || '（名前なし）', go('temp', 'temp-' + t.id)])
    }
    if (k === 'nol' && cy) return (cy.nol || []).map((n) => [`${n.vintage_end} 発生`, go('nol', 'nol-' + n.id)])
    return null
  }
  return {
    header: h('div', { class: 'nav-co-wrap' }, h('div', { class: 'small muted' }, '会社'), coSel),
    steps: TABS.map(([k, l]) => {
      const active = parts[0] === 'co' && (parts[2] || 'pdf') === k
      return { label: l.replace(/^\d+\. /, ''), href: `#/co/${code}/${k}`, active, status: CO.code ? tabStatus(k, y) : null, children: kids(k), open: active }
    }),
  }
}

function consolTree({ top }) {
  const items = [['home', '会社別の状況', '#/'], ['journals', '連結仕訳の取込み', '#/journals'], ['items', '連結特有の項目', '#/items'], ['notes', '連結注記', '#/notes'], ['checks', '確認事項', '#/checks']]
  return {
    header: null,
    steps: items.map(([key, label, href]) => {
      const active = top === key
      const children = key === 'notes' ? NOTE_SECTIONS.map(([text, prefix]) => [text, () => {
        if (top !== 'notes') { location.hash = '#/notes'; setTimeout(() => scrollToHeading(prefix), 500) } else scrollToHeading(prefix)
      }]) : null
      const status = key === 'checks' ? (() => { const n = window.warnCount?.() || 0; return n ? { icon: String(n), cls: 'warn', title: `確認事項 ${n}件` } : { icon: '✓', cls: 'ok', title: '確認事項なし' } })() : null
      return { label, href, active, status, children, open: active }
    }),
  }
}

configureNav({
  modes: [
    { key: 'single', label: '単体（会社別）', match: (top) => top === 'co', go: () => { location.hash = CO.code ? `#/co/${CO.code}/${CO.tab || 'pdf'}` : '#/co' }, tree: singleTree },
    { key: 'consol', label: '連結', match: (top) => ['journals', 'items', 'notes', 'checks', 'home'].includes(top), go: () => { location.hash = '#/notes' }, tree: consolTree },
  ],
  common: [['reviews', '確認・質疑', '#/reviews'], ['settings', '設定（マスタ・会社）', '#/settings'], ['audit', '変更履歴', '#/audit'], ['backup', 'データの保存（バックアップ）', '#/backup']],
})

export { renderSidebar }
