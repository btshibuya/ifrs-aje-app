// 画面の切替え（#/...）と、ホーム・連結仕訳・設定・変更履歴の画面
import { S, h, api, yen, unitVal, loadState, loadCalc, toast, V, VC, node, yearLabel } from './util.js'
import './panel.js'
import { companyPage } from './company.js'
import { notesPage } from './notes.js'

const main = document.getElementById('main')

async function route() {
  const [path, query] = location.hash.replace(/^#/, '').split('?')
  const parts = path.split('/').filter(Boolean)
  const q = new URLSearchParams(query || '')
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('on', ('#/' + (parts[0] || '')) === a.getAttribute('href').replace(/\/$/, '') || (a.getAttribute('href') === '#/' && !parts[0])))
  try {
    if (!parts[0]) return homePage()
    if (parts[0] === 'co') return companyPage(main, parts[1], parts[2], q.get('y'))
    if (parts[0] === 'notes') return notesPage(main)
    if (parts[0] === 'journals') return journalsPage()
    if (parts[0] === 'settings') return settingsPage()
    if (parts[0] === 'audit') return auditPage()
    main.replaceChildren(h('div', null, 'ページが見つかりません'))
  } catch (e) {
    console.error(e)
    main.replaceChildren(h('div', { class: 'alert alert-err' }, 'エラー：' + e.message))
  }
}

// ---- ホーム ------------------------------------------------------------------
function homePage() {
  const st = S.state
  const cos = st.companies
  const res = S.calc?.results || {}
  const warnCount = (S.calc?.notes?.cur?.warnings?.length || 0) + (S.calc?.notes?.prior?.warnings?.length || 0)
  const status = (code, y) => {
    const s = st.cy_status?.[code]?.[y]
    const r = res[code]?.[y]
    if (!s) return h('td', { class: 'muted' }, 'なし')
    return h('td', null,
      h('div', { class: 'row', style: 'gap:4px' },
        s.pdf ? h('span', { class: 'badge ok' }, '申告書取込済') : h('span', { class: 'badge' }, '申告書なし'),
        r ? h('span', { class: 'badge cls' }, `分類${r.classification.final}`) : null,
        s.reviewed ? h('span', { class: 'badge ok' }, '確認済') : h('span', { class: 'badge' }, '未確認'),
        r?.warnings?.length ? h('span', { class: 'badge warn' }, `確認事項 ${r.warnings.length}`) : null),
      r ? h('div', { class: 'small' }, '純額 ', V(`${r.p}:net`, unitVal(node(`${r.p}:net`)?.value) + ' ' + (st.group.unit === 'million' ? '百万円' : '千円'))) : null)
  }
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'crumb' }, '連結税効果注記ツール'), h('h1', null, st.group.name)),
      h('div', { class: 'tools' },
        h('button', { class: 'btn', onclick: async () => { if (!confirm('デモデータ（架空の4社）を入れます。今のデータはすべて消えます。よろしいですか？')) return; await api.post('/api/demo'); await loadState(); await loadCalc(); toast('デモデータを入れました'); homePage() } }, 'デモデータを入れる'),
        h('button', { class: 'btn btn-danger', onclick: async () => { if (!confirm('すべてのデータを消します。よろしいですか？')) return; await api.post('/api/reset'); await loadState(); await loadCalc(); homePage() } }, 'すべて消す'))),
    h('div', { class: 'kpi' },
      h('div', { class: 'k' }, h('span', null, '会社'), h('b', null, `${cos.length}社`)),
      h('div', { class: 'k' }, h('span', null, '取り込んだ申告書'), h('b', null, `${st.docs.filter((d) => d.kind === 'return').length}件`)),
      h('div', { class: 'k' }, h('span', null, '連結仕訳'), h('b', null, `${st.journal.count}行`)),
      h('div', { class: 'k' }, h('span', null, '確認事項'), h('b', { class: warnCount ? 'red' : '' }, `${warnCount}件`))),
    h('h2', null, '作業の流れ'),
    h('ol', { class: 'small', style: 'line-height:1.9' },
      h('li', null, h('a', { href: '#/settings' }, '設定'), '：グループ名・注記の単位・親会社・グループ通算の会社を決める'),
      h('li', null, h('a', { href: '#/co' }, '会社別の入力'), '：申告書PDFを取り込み（別表四・五（一）・五（二）・七（一））、税率・損益・会社区分・回収可能性を入れる（当期・前期）'),
      h('li', null, h('a', { href: '#/journals' }, '連結仕訳'), '：連結特有の一時差異・税率差異の項目をExcelで取り込む'),
      h('li', null, h('a', { href: '#/notes' }, '連結注記'), '：注記を確認し、数値を押して会社別・項目別・申告書までたどって検証する。Excelに出力する')),
    h('h2', null, '会社の状況'),
    cos.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['会社', '区分', yearLabel('cur'), yearLabel('prior'), ''].map((t) => h('th', null, t)))),
      h('tbody', null, cos.map((c) => h('tr', null,
        h('td', null, h('a', { href: `#/co/${c.code}/pdf` }, `${c.code} ${c.name}`)),
        h('td', { class: 'small' }, [c.is_parent && '親会社', c.tsg && 'グループ通算', c.foreign && '在外'].filter(Boolean).join('・')),
        status(c.code, 'cur'), status(c.code, 'prior'),
        h('td', null, h('a', { class: 'btn btn-sm', href: `#/co/${c.code}/result` }, '計算結果')))))) :
      h('div', { class: 'alert alert-info' }, '会社がありません。「デモデータを入れる」で試すか、設定で会社を追加してください。'),
  )
}

// ---- 連結仕訳 ----------------------------------------------------------------
async function journalsPage() {
  const j = await api.get('/api/journals')
  const meta = S.meta
  const input = h('input', { type: 'file', accept: '.xlsx', style: 'display:none', onchange: async (e) => {
    const f = e.target.files[0]
    if (!f) return
    const r = await api.upload('/api/journals', f)
    await loadState(); await loadCalc()
    toast(`${r.count}行を取り込みました` + (r.errors.length ? `（エラー ${r.errors.length}件）` : ''))
    journalsPage()
  } })
  const cols = { ...meta.journal_columns, ...(S.state.group.journal_columns || {}) }
  let year = journalsPage.year || 'cur'
  const lines = (j.lines || []).filter((l) => l.year === year)
  const render = () => journalsPage()
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, '連結仕訳の取込み')),
      h('div', { class: 'tools' }, h('a', { class: 'btn', href: '/api/journals/template.xlsx' }, '暫定レイアウトのひな形（デモ入り）'), h('button', { class: 'btn btn-primary', onclick: () => input.click() }, 'Excelを取り込む'), input)),
    h('div', { class: 'alert alert-warn' }, 'レイアウトは暫定です。正式なレイアウトが決まりしだい、列の対応（設定画面）と取込み処理を差し替えます。'),
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h2', null, '暫定レイアウト'),
        h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', null, '列名'), h('th', null, '内容'))),
          h('tbody', null, Object.entries({
            year: '当期／前期', no: '任意', category: '例：未実現利益の消去、のれんの償却', company: '税効果の帰属会社（相殺の単位・税率差異の税率）',
            account: '任意', acct_type: meta.acct_types.join('／'), debit: '金額', credit: '金額',
            note_item: '繰延税金資産・負債の行のとき：内訳の項目（例：未実現利益、子会社の留保利益、評価性引当額）',
            rec_item: '損益・税金の行のとき：税率差異の項目（例：のれん償却額、持分法による投資損益、受取配当金の連結消去、一時差異）', memo: '任意',
          }).map(([k, d]) => h('tr', null, h('td', { class: 'nowrap' }, cols[k]), h('td', { class: 'small' }, d)))))),
      h('div', { class: 'card' }, h('h2', null, '集計の考え方'),
        h('ul', { class: 'small', style: 'line-height:1.8' },
          h('li', null, '科目区分「繰延税金資産／負債」の行（借方 − 貸方）を、注記項目ごとに内訳へ足します。期末残高になるよう、開始仕訳も含めて取り込んでください。'),
          h('li', null, '科目区分「損益」の行は税金等調整前当期純利益に足します。税率差異項目があれば「− 利益への影響 × 親会社の法定実効税率」をその行に入れます。「一時差異」は売却元などの会社の税率との差を「連結子会社との税率差異」に入れます。'),
          h('li', null, '科目区分「法人税等／法人税等調整額」の行は法人税等合計に足し、税率差異項目があればその行に入れます（例：子会社の留保利益）。'),
          h('li', null, '税率差異項目のない損益・税金の行は、税率差異の「その他」に入ります。')))),
    h('h2', null, `取り込んだ仕訳　${j.filename || ''}`),
    (j.errors || []).length ? h('div', { class: 'alert alert-err' }, h('ul', null, j.errors.map((e) => h('li', null, e)))) : null,
    h('div', { class: 'row', style: 'margin-bottom:6px' }, h('div', { class: 'seg' }, [['cur', '当期'], ['prior', '前期']].map(([k, l]) => h('button', { class: k === year ? 'on' : '', onclick: () => { journalsPage.year = k; render() } }, l)))),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, ['行', '仕訳番号', '仕訳区分', '会社', '勘定科目', '科目区分', '借方', '貸方', '注記項目', '税率差異項目', '摘要'].map((t) => h('th', null, t)))),
      h('tbody', null, lines.map((l) => h('tr', { 'data-node': `J:${l.year}:${l.row}` },
        h('td', null, l.row), h('td', null, l.no), h('td', null, l.category), h('td', null, l.company), h('td', null, l.account), h('td', null, l.acct_type),
        h('td', { class: 'num' }, l.debit ? yen(l.debit) : ''), h('td', { class: 'num' }, l.credit ? yen(l.credit) : ''),
        h('td', null, l.note_item), h('td', null, l.rec_item), h('td', { class: 'small' }, l.memo)))))))
}

// ---- 設定 --------------------------------------------------------------------
function settingsPage() {
  const g = structuredClone(S.state.group)
  const cos = structuredClone(S.state.companies)
  const meta = S.meta
  const f = (label, el) => [h('div', null, label), el]
  const inp = (obj, key) => h('input', { type: 'text', value: obj[key] ?? '', onchange: (e) => { obj[key] = e.target.value } })
  const newCo = { code: '', name: '', tsg: false, foreign: false, preset: 'tokyo_large' }
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', null, '設定')),
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h2', null, 'グループ・注記'),
        h('div', { class: 'form-grid' },
          f('グループ名', inp(g, 'name')),
          f('当期の名前', inp(g.period_names, 'cur')), f('前期の名前', inp(g.period_names, 'prior')),
          f('当期の見出し', inp(g.labels, 'cur')), f('前期の見出し', inp(g.labels, 'prior')),
          f('注記の単位', h('select', { onchange: (e) => { g.unit = e.target.value } }, [['thousand', '千円'], ['million', '百万円']].map(([v, l]) => h('option', { value: v, selected: g.unit === v }, l)))),
          f('端数処理', h('select', { onchange: (e) => { g.rounding = e.target.value } }, [['floor', '切捨て'], ['round', '四捨五入']].map(([v, l]) => h('option', { value: v, selected: g.rounding === v }, l)))),
          f('法定実効税率の端数', h('label', null, h('input', { type: 'checkbox', checked: g.round_etr, onchange: (e) => { g.round_etr = e.target.checked } }), ' 0.01%単位に四捨五入する')),
          f('通算グループの会社区分（国税・当期）', h('select', { onchange: (e) => { g.tsg_class = { ...g.tsg_class, cur: e.target.value ? Number(e.target.value) : null } } }, h('option', { value: '' }, '未設定'), [1, 2, 3, 4, 5].map((k) => h('option', { value: k, selected: g.tsg_class?.cur === k }, `分類${k}`)))),
          f('通算グループの会社区分（国税・前期）', h('select', { onchange: (e) => { g.tsg_class = { ...g.tsg_class, prior: e.target.value ? Number(e.target.value) : null } } }, h('option', { value: '' }, '未設定'), [1, 2, 3, 4, 5].map((k) => h('option', { value: k, selected: g.tsg_class?.prior === k }, `分類${k}`))))),
        h('div', { style: 'margin-top:10px' }, h('button', { class: 'btn btn-primary', onclick: async () => { await api.put('/api/group', g); await loadState(); await loadCalc(); toast('保存しました') } }, '保存'))),
      h('div', { class: 'card' }, h('h2', null, '連結仕訳の列名（レイアウトが決まったら変更）'),
        h('div', { class: 'form-grid' }, Object.entries(meta.journal_columns).map(([k, v]) => f(v, h('input', { type: 'text', value: (g.journal_columns || {})[k] || v, onchange: (e) => { g.journal_columns = { ...(g.journal_columns || {}), [k]: e.target.value } } })))),
        h('div', { style: 'margin-top:10px' }, h('button', { class: 'btn btn-primary', onclick: async () => { await api.put('/api/group', g); await loadState(); toast('保存しました（次の取込みから使います）') } }, '保存')))),
    h('h2', null, '会社'),
    h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['コード', '会社名', '親会社', 'グループ通算', '欠損金の控除限度50%（大法人）', '在外子会社', ''].map((t) => h('th', null, t)))),
      h('tbody', null, cos.map((c) => h('tr', null, h('td', null, c.code), h('td', null, inp(c, 'name')),
        ['is_parent', 'tsg', 'large', 'foreign'].map((k) => h('td', { style: 'text-align:center' }, h('input', { type: k === 'is_parent' ? 'radio' : 'checkbox', name: k === 'is_parent' ? 'parent' : null, checked: !!c[k], onchange: (e) => { if (k === 'is_parent') cos.forEach((x) => { x.is_parent = x === c }); else c[k] = e.target.checked } }))),
        h('td', null, h('button', { class: 'btn btn-sm', onclick: async () => { await api.put(`/api/companies/${c.code}`, c); await loadState(); await loadCalc(); toast('保存しました') } }, '保存'), ' ',
          h('button', { class: 'btn btn-sm btn-danger', onclick: async () => { if (!confirm(`${c.code} を削除しますか？入力したデータも消えます`)) return; await api.del(`/api/companies/${c.code}`); await loadState(); await loadCalc(); settingsPage() } }, '削除')))))),
    h('div', { class: 'card', style: 'margin-top:12px' }, h('h3', null, '会社を追加'),
      h('div', { class: 'row' }, 'コード', inp(newCo, 'code'), '会社名', inp(newCo, 'name'),
        h('label', null, h('input', { type: 'checkbox', onchange: (e) => { newCo.tsg = e.target.checked } }), ' グループ通算'),
        h('label', null, h('input', { type: 'checkbox', onchange: (e) => { newCo.foreign = e.target.checked } }), ' 在外子会社'),
        '税率のひな形', h('select', { onchange: (e) => { newCo.preset = e.target.value } }, Object.entries(meta.presets).map(([k, p]) => h('option', { value: k }, p.label))),
        h('button', { class: 'btn btn-primary', onclick: async () => { try { await api.post('/api/companies', newCo); await loadState(); await loadCalc(); settingsPage(); toast('追加しました') } catch (e) { alert(e.message) } } }, '追加'))),
  )
}

// ---- 変更履歴 ----------------------------------------------------------------
function flat(o, p = '', out = {}) {
  if (o && typeof o === 'object') { for (const [k, v] of Object.entries(o)) flat(v, p ? `${p}.${k}` : k, out) } else out[p] = o
  return out
}
async function auditPage() {
  const rows = await api.get('/api/audit?limit=300')
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', null, '変更履歴')),
    h('div', { class: 'small sub', style: 'margin-bottom:8px' }, '保存・取込み・割当てのたびに、変更前と変更後を記録しています（新しい順に300件）。'),
    h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['日時', '入力者', '対象', '操作', '変わった項目'].map((t) => h('th', null, t)))),
      h('tbody', null, rows.map((r) => {
        const b = flat(r.before ? JSON.parse(r.before) : {}), a = flat(r.after ? JSON.parse(r.after) : {})
        const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]) && !k.startsWith('src.'))
        return h('tr', null, h('td', { class: 'nowrap small' }, r.at), h('td', null, r.who), h('td', { class: 'small' }, r.target), h('td', { class: 'small' }, r.action),
          h('td', { class: 'small' }, keys.length > 0 ? h('details', null, h('summary', null, `${keys.length}項目`), h('table', { class: 'tbl' }, h('tbody', null, keys.slice(0, 60).map((k) => h('tr', null, h('td', null, k), h('td', { class: 'num' }, String(b[k] ?? '')), h('td', null, '→'), h('td', { class: 'num' }, String(a[k] ?? ''))))))) : ''))
      }))))
}

// ---- 起動 --------------------------------------------------------------------
async function start() {
  const who = document.getElementById('who')
  try { who.value = localStorage.getItem('taxnote.who') || '' } catch { /* noop */ }
  S.who = who.value
  who.addEventListener('change', () => { S.who = who.value; try { localStorage.setItem('taxnote.who', who.value) } catch { /* noop */ } })
  S.meta = await api.get('/api/meta')
  await loadState()
  await loadCalc()
  window.addEventListener('hashchange', route)
  route()
}
start()
window.VC = VC
