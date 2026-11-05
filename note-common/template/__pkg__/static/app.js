// 画面の切替えと各画面（ひな形）。共通部品は /kit/（util.js・panel.js・sidebar.js・style.css）
import { S, h, api, yen, unitVal, unitLabel, loadState, loadCalc, toast, VC, node, srcBadge } from '/kit/util.js'
import { highlight } from '/kit/panel.js'
import { configureNav, renderSidebar, scrollToRow } from '/kit/sidebar.js'

const main = document.getElementById('main')
const UI = { code: null, year: 'cur', data: {} }

// ---- 左のツリー（単体／連結で別のツリー） ------------------------------------
configureNav({
  modes: [
    {
      key: 'single', label: '単体（会社別）', match: (top) => top === 'co', go: () => { location.hash = `#/co/${UI.code || S.state.companies[0]?.code}/loans` },
      tree: ({ parts }) => {
        const code = parts[1] || UI.code || S.state.companies[0]?.code
        const cy = UI.data[UI.year]
        return {
          header: h('div', { class: 'nav-co-wrap' }, h('div', { class: 'small muted' }, '会社'),
            h('select', { class: 'nav-co', onchange: (e) => { location.hash = `#/co/${e.target.value}/${parts[2] || 'loans'}` } },
              S.state.companies.map((c) => h('option', { value: c.code, selected: c.code === code }, `${c.code} ${c.name}`)))),
          steps: [
            { label: '借入金・社債・リースの明細', href: `#/co/${code}/loans`, active: parts[2] === 'loans', open: parts[2] === 'loans',
              children: (cy?.loans || []).map((l) => [`${l.lender}（${l.account}）`, () => scrollToRow('loan-' + l.id)]) },
            { label: '計算結果', href: `#/co/${code}/result`, active: parts[2] === 'result',
              status: (S.calc?.results?.[code]?.[UI.year]?.warnings || []).length ? { icon: '!', cls: 'warn', title: '試算表と一致しません' } : { icon: '✓', cls: 'ok' } },
          ],
        }
      },
    },
    {
      key: 'consol', label: '連結', match: (top) => ['home', 'notes', 'checks'].includes(top), go: () => { location.hash = '#/notes' },
      tree: ({ top }) => ({
        header: null,
        steps: [['home', '会社別の状況', '#/'], ['notes', '連結注記', '#/notes'], ['checks', '確認事項', '#/checks']]
          .map(([k, l, href]) => ({ label: l, href, active: top === k })),
      }),
    },
  ],
  common: [],
})

let lastHash = location.hash
async function route() {
  if (location.hash !== lastHash) { document.getElementById('panel').classList.remove('open'); S.panelStack = []; highlight(null) }
  lastHash = location.hash
  const parts = location.hash.replace(/^#/, '').split('?')[0].split('/').filter(Boolean)
  if (parts[0] === 'co') await loadCompany(parts[1])
  renderSidebar()
  if (!parts[0]) homePage()
  else if (parts[0] === 'co') companyPage(parts[2] || 'loans')
  else if (parts[0] === 'notes') notesPage()
  else if (parts[0] === 'checks') checksPage()
  renderSidebar()
}

async function loadCompany(code) {
  if (UI.code === code) return
  UI.code = code
  for (const y of ['prior', 'cur']) { try { UI.data[y] = await api.get(`/api/cy/${code}/${y}`) } catch { UI.data[y] = null } }
}

function homePage() {
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', null, S.state.group.name),
      h('div', { class: 'tools' }, h('button', { class: 'btn', onclick: async () => { await api.post('/api/demo'); UI.code = null; await loadState(); await loadCalc(); toast('デモデータを入れました'); route() } }, 'デモデータを入れる'))),
    h('table', { class: 'tbl', style: 'max-width:700px' }, h('thead', null, h('tr', null, h('th', null, '会社'), h('th', null, '確認事項'))),
      h('tbody', null, S.state.companies.map((c) => h('tr', null, h('td', null, h('a', { href: `#/co/${c.code}/loans` }, `${c.code} ${c.name}`)),
        h('td', null, (S.calc.results[c.code]?.cur?.warnings || []).length || '—'))))))
}

function companyPage(tab) {
  const y = UI.year
  const cy = UI.data[y]
  const r = S.calc.results[UI.code]?.[y]
  if (!cy || !r) { main.replaceChildren(h('div', null, 'データがありません')); return }
  const body = tab === 'loans'
    ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['借入先・銘柄', '科目', '返済日', '返済額（円）', '期日区分'].map((t) => h('th', null, t)))),
      h('tbody', null, cy.loans.flatMap((l) => l.schedule.map((pay, k) => h('tr', { 'data-row': k === 0 ? 'loan-' + l.id : null },
        h('td', null, k === 0 ? l.lender : ''), h('td', null, k === 0 ? l.account : ''), h('td', null, pay.date),
        VC(`${r.p}:loan:${l.id}:pay:${k}`, yen(pay.amount)), h('td', null, srcBadge(cy.src?.[`loans.${l.id}.schedule.${k}`] || { type: 'manual' })))))))
    : h('div', null, r.warnings.length ? h('div', { class: 'alert alert-warn' }, h('ul', null, r.warnings.map((w) => h('li', null, w)))) : h('div', { class: 'alert alert-ok' }, '試算表の残高と一致しています'),
      h('table', { class: 'tbl', style: 'max-width:760px' }, h('thead', null, h('tr', null, ['科目', '明細の合計', '試算表の残高', '差'].map((t) => h('th', null, t)))),
        h('tbody', null, ['短期借入金', '長期借入金', '社債', 'リース債務'].filter((a) => node(`${r.p}:acc:${a}`)).map((a) => h('tr', null, h('td', null, a),
          VC(`${r.p}:acc:${a}`), VC(`${r.p}:bs:${a}`), VC(`${r.p}:diff:${a}`))))))
  main.replaceChildren(h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'crumb' }, '単体（会社別）'), h('h1', null, UI.code)),
    h('div', { class: 'tools' }, h('div', { class: 'seg' }, [['cur', '当期'], ['prior', '前期']].map(([k, l]) => h('button', { class: k === y ? 'on' : '', onclick: () => { UI.year = k; companyPage(tab) } }, l))))), body)
}

function notesPage() {
  const n = S.calc.notes
  const table = (y) => h('div', { class: 'card', style: 'margin-bottom:12px' }, h('h3', null, `${S.state.group.labels[y]}（${S.state.group.period_names[y]}）`),
    h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', null, ''), n[y].buckets.map((b) => h('th', null, b)))),
      h('tbody', null, n[y].rows.map((row) => h('tr', null, h('td', null, row.label), row.cells.map((id) => VC(id, unitVal(node(id).value))))))),
    h('div', { class: 'small muted' }, `（単位：${unitLabel()}）`))
  main.replaceChildren(h('div', { class: 'page-head' }, h('h1', null, '連結注記')),
    h('div', { class: 'alert alert-info' }, '金額を押すと、右の欄で会社別の内訳 → 契約 → 返済予定の各回までたどれます。'),
    h('h2', null, '社債、長期借入金、リース債務及びその他の有利子負債の連結決算日後の返済予定額'), table('cur'), table('prior'))
}

function checksPage() {
  const ws = ['cur', 'prior'].flatMap((y) => S.calc.notes[y].warnings.map((w) => ({ ...w, y })))
  main.replaceChildren(h('h1', null, `確認事項（${ws.length}件）`),
    ws.length ? h('ul', null, ws.map((w) => h('li', null, `［${w.y === 'cur' ? '当期' : '前期'}・${w.company}］${w.text}`))) : h('div', { class: 'alert alert-ok' }, '確認事項はありません'))
}

async function start() {
  await loadState()
  await loadCalc()
  window.addEventListener('hashchange', route)
  route()
}
start()
