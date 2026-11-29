// 画面の切替え（#/...）と、ホーム・連結仕訳・設定・変更履歴の画面
import { S, h, api, yen, unitVal, loadState, loadCalc, toast, V, VC, node, yearLabel, STATIC, STATIC_MSG } from '../kit/util.js'
import '../kit/panel.js'
import { companyPage, invalidateCompany, hasUnsaved, warnTab } from './company.js'
import { highlight } from '../kit/panel.js'
import { notesPage } from './notes.js'
import { renderSidebar } from './nav.js'
import { consolItemsPage, consolItemsUnsaved, discardConsolItems } from './consolitems.js'
import { reviewsPage } from '../kit/review.js'
import { backupPage, storageStrip, goldenCard, openApiLink } from '../../app/uiextra.js'   // 単一HTML版だけの画面と操作
import { periodsOf } from '../../app/periods.js'

const main = document.getElementById('main')

let lastHash = location.hash
async function route() {
  if (hasUnsaved() && !location.hash.startsWith('#/co/' + (lastHash.split('/')[2] || '_'))) {
    if (!confirm('保存していない変更があります。破棄して移動しますか？（会社別の入力の「保存して再計算」で保存できます）')) { history.replaceState(null, '', lastHash); return }
    invalidateCompany()
  }
  if (consolItemsUnsaved() && !location.hash.startsWith('#/items')) {
    if (!confirm('連結特有の項目に保存していない変更があります。破棄して移動しますか？')) { history.replaceState(null, '', lastHash); return }
    discardConsolItems()
  }
  // メニューを切り替えたら、計算の確認欄を閉じる
  if (location.hash !== lastHash) {
    document.getElementById('panel').classList.remove('open')
    S.panelStack = []
    highlight(null)
  }
  lastHash = location.hash
  renderSidebar()
  await routeInner()
  addStrip()
  renderSidebar()
  window.scrollTo(0, 0)
  // 検証パネルを開いているときは、描き直した画面でも参照箇所をハイライトする
  const cur = S.panelStack[S.panelStack.length - 1]
  if (cur && document.getElementById('panel').classList.contains('open')) highlight(cur, false)
}
// 確認・コメントをしたあと、数値の印（✓・●）を付け直すために画面を描き直す
window.rerenderMain = () => { const y = window.scrollY; routeInner().then(() => { addStrip(); renderSidebar(); window.scrollTo(0, y) }) }
// 単一HTML版：バックアップ以降に変更があれば、画面の上にお知らせを出す
function addStrip() { main.querySelector('.storage-strip')?.remove(); const s = storageStrip(); if (s) main.prepend(s) }
window.__addStrip = addStrip
async function routeInner() {
  const [path, query] = location.hash.replace(/^#/, '').split('?')
  const parts = path.split('/').filter(Boolean)
  const q = new URLSearchParams(query || '')
  try {
    if (!parts[0]) return homePage()
    if (parts[0] === 'co') return companyPage(main, parts[1], parts[2], q.get('y'))
    if (parts[0] === 'notes') return notesPage(main)
    if (parts[0] === 'journals') return journalsPage()
    if (parts[0] === 'items') return consolItemsPage(main)
    if (parts[0] === 'settings') return settingsPage()
    if (parts[0] === 'audit') return auditPage()
    if (parts[0] === 'checks') return checksPage()
    if (parts[0] === 'reviews') return reviewsPage(main, (id) => window.openNode(id))
    if (parts[0] === 'backup') return backupPage(main)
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
        h('button', { class: 'btn', onclick: async () => { if (!confirm('デモデータ（架空の4社）を入れます。今のデータはすべて消えます。よろしいですか？')) return; await api.post('/api/demo'); invalidateCompany(); await loadState(); await loadCalc(); toast('デモデータを入れました'); homePage() } }, 'デモデータを入れる'),
        h('button', { class: 'btn', title: '当期 → 前期、前期 → 前々期に移し、新しい当期を作ります', onclick: async () => {
          const pn = st.group.period_names || {}
          if (!confirm(`年度を繰り越します。\n・当期（${pn.cur || ''}）→ 前期、前期 → 前々期（期首残高の計算用）、前々期 → 保管\n・新しい当期を作り、一時差異の期首（＝前期の期末）・繰越欠損金・税率の前提・会社区分の課税所得の履歴・課税所得の見積額を引き継ぎます\n・損益の金額・別表四・会社区分の上書き・確認済みの印は引き継ぎません\nよろしいですか？`)) return
          const r = await api.post('/api/rollforward'); invalidateCompany(); await loadState(); await loadCalc(); toast(r.messages.length + '社の年度を繰り越しました', 3500); homePage() } }, '年度を繰り越す'),
        h('button', { class: 'btn btn-danger', onclick: async () => { if (!confirm('すべてのデータを消します。よろしいですか？')) return; await api.post('/api/reset'); invalidateCompany(); await loadState(); await loadCalc(); homePage() } }, 'すべて消す'))),
    h('div', { class: 'kpi' },
      h('div', { class: 'k' }, h('span', null, '会社'), h('b', null, `${cos.length}社`)),
      h('div', { class: 'k' }, h('span', null, '取り込んだ申告書'), h('b', null, `${st.docs.filter((d) => d.kind === 'return').length}件`)),
      h('div', { class: 'k' }, h('span', null, '連結仕訳'), h('b', null, `${st.journal.count}行`)),
      h('a', { class: 'k', href: '#/checks', style: 'text-decoration:none' }, h('span', null, '確認事項（押すと一覧）'), h('b', { class: warnCount ? 'red' : '' }, `${allWarnings().length}件`))),
    // 単一HTML版：はじめて開いたときはデモデータが入っているので、自社のデータで始める方法を知らせる
    !STATIC && /（デモ）/.test(st.group.name || '') ? h('div', { class: 'alert alert-warn' }, 'いま入っているのはデモデータ（架空の4社・連結仕訳）です。自社のデータで始めるときは、右上の「すべて消す」を押してから、',
      h('a', { href: '#/settings' }, '設定'), 'で会社を追加してください（消したあとは、もう一度開いてもデモデータは入りません。「デモデータを入れる」でいつでも戻せます）。') : null,
    STATIC ? null : h('div', { class: 'alert alert-info' }, 'データは、このパソコンのこのブラウザの中に保存されます（サーバーには送りません）。ブラウザの閲覧データを消すと消えるため、作業の区切りごとに ',
      h('a', { href: '#/backup' }, '「データの保存（バックアップ）」'), ' でファイルに書き出してください。'),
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

window.warnCount = () => allWarnings().length

// ---- 確認事項 ----------------------------------------------------------------
function allWarnings() {
  const out = []
  const res = S.calc?.results || {}
  for (const c of S.state.companies) {
    for (const y of ['cur', 'prior', 'pp']) {
      for (const w of res[c.code]?.[y]?.warnings || []) out.push({ code: c.code, name: c.name, y, text: w, tab: warnTab(w) })
    }
  }
  for (const y of ['cur', 'prior']) {
    for (const w of S.calc?.notes?.[y]?.warnings || []) if (w.company === '連結') out.push({ code: '連結', name: '', y, text: w.text, tab: null })
  }
  return out
}
function checksPage() {
  const ws = allWarnings()
  const yl = { cur: '当期', prior: '前期', pp: '前々期' }
  const tabName = { pdf: '申告書', rates: '税率', temp: '一時差異', nol: '繰越欠損金', pl: '損益', recover: '回収可能性', result: '計算結果' }
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', null, `確認事項（${ws.length}件）`)),
    h('div', { class: 'small sub', style: 'margin-bottom:8px' }, '計算のたびに自動で点検した結果です。行を押すと、該当の会社・年度・画面を開きます。'),
    ws.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['会社', '年度', '画面', '内容'].map((t) => h('th', null, t)))),
      h('tbody', null, ws.map((w) => h('tr', { class: 'vcell', onclick: () => { location.hash = w.code === '連結' ? '#/notes' : `#/co/${w.code}/${w.tab}?y=${w.y}` } },
        h('td', { class: 'nowrap' }, w.code === '連結' ? '連結' : `${w.code} ${w.name}`), h('td', { class: 'nowrap' }, yl[w.y]),
        h('td', { class: 'nowrap' }, w.code === '連結' ? '連結注記' : tabName[w.tab] || ''), h('td', null, w.text))))) :
      h('div', { class: 'alert alert-ok' }, '確認事項はありません'))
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
      h('div', { class: 'tools' }, STATIC ? null : h('a', { class: 'btn', href: '/api/journals/template.xlsx' }, '暫定レイアウトのひな形（デモ入り）'), STATIC ? null : h('button', { class: 'btn btn-primary', onclick: () => input.click() }, 'Excelを取り込む'), input)),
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
  const newCo = { code: '', name: '', tsg: false, foreign: false, preset: 'tokyo_large', cur_end: '2027-03-31' }
  const curEnds = Object.fromEntries(cos.map((c) => [c.code, S.state.cy_status?.[c.code]?.cur?.fy_end || '']))
  const newEnds = {}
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
          f('防衛特別法人税の基礎控除（年500万円）', h('div', null,
            h('select', { onchange: (e) => { g.defense_method = e.target.value } },
              Object.entries(meta.defense_methods || {}).map(([k, l]) => h('option', { value: k, selected: (g.defense_method || 'formula') === k }, l))),
            h('div', { class: 'small muted' }, '繰延税金の税率の計算（自動計算の会社）。ASBJ の公表物では法定実効税率の算式に基礎控除を含めていないため、既定は「算式どおり」。所得の小さい会社で基礎控除を考える方針なら、限界税率か平均税率を選びます'))),
          f('注記の端数調整', h('label', null, h('input', { type: 'checkbox', checked: !!g.rounding_adjust, onchange: (e) => { g.rounding_adjust = e.target.checked } }), ' 内訳を小計に合わせる（最も大きい行で調整）')),
          f('「その他」にまとめる基準', h('div', { class: 'row' }, h('input', { type: 'number', step: '0.5', min: '0', style: 'width:90px', value: (g.note_materiality || 0) * 100, onchange: (e) => { g.note_materiality = Number(e.target.value || 0) / 100 } }), h('span', { class: 'small muted' }, '%（両年度とも、繰延税金資産小計・負債合計に対してこの割合未満の行。0はまとめない）'))),
          f('通算グループの会社区分（国税・当期）', h('select', { onchange: (e) => { g.tsg_class = { ...g.tsg_class, cur: e.target.value ? Number(e.target.value) : null } } }, h('option', { value: '' }, '未設定'), [1, 2, 3, 4, 5].map((k) => h('option', { value: k, selected: g.tsg_class?.cur === k }, `分類${k}`)))),
          f('通算グループの会社区分（国税・前々期）', h('select', { onchange: (e) => { g.tsg_class = { ...g.tsg_class, pp: e.target.value ? Number(e.target.value) : null } } }, h('option', { value: '' }, '未設定'), [1, 2, 3, 4, 5].map((k) => h('option', { value: k, selected: g.tsg_class?.pp === k }, `分類${k}`)))),
          f('通算グループの会社区分（国税・前期）', h('select', { onchange: (e) => { g.tsg_class = { ...g.tsg_class, prior: e.target.value ? Number(e.target.value) : null } } }, h('option', { value: '' }, '未設定'), [1, 2, 3, 4, 5].map((k) => h('option', { value: k, selected: g.tsg_class?.prior === k }, `分類${k}`))))),
        h('div', { style: 'margin-top:10px' }, h('button', { class: 'btn btn-primary', onclick: async () => { await api.put('/api/group', g); invalidateCompany(); await loadState(); await loadCalc(); toast('保存して再計算しました') } }, '保存して再計算'))),
      h('div', { class: 'card' }, h('h2', null, '連結仕訳の列名（レイアウトが決まったら変更）'),
        h('div', { class: 'form-grid' }, Object.entries(meta.journal_columns).map(([k, v]) => f(v, h('input', { type: 'text', value: (g.journal_columns || {})[k] || v, onchange: (e) => { g.journal_columns = { ...(g.journal_columns || {}), [k]: e.target.value } } })))),
        h('div', { style: 'margin-top:10px' }, h('button', { class: 'btn btn-primary', onclick: async () => { await api.put('/api/group', g); await loadState(); toast('保存しました（次の取込みから使います）') } }, '保存')))),
    mastersCard(g),
    goldenCard(),
    h('h2', null, '会社'),
    h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['コード', '会社名', '親会社', 'グループ通算', '欠損金の控除限度50%（大法人）', '在外子会社', '当期の期末日', ''].map((t) => h('th', null, t)))),
      h('tbody', null, cos.map((c) => h('tr', null, h('td', null, c.code), h('td', null, inp(c, 'name')),
        ['is_parent', 'tsg', 'large', 'foreign'].map((k) => h('td', { style: 'text-align:center' }, h('input', { type: k === 'is_parent' ? 'radio' : 'checkbox', name: k === 'is_parent' ? 'parent' : null, checked: !!c[k], onchange: (e) => { if (k === 'is_parent') cos.forEach((x) => { x.is_parent = x === c }); else c[k] = e.target.checked } }))),
        // 単一HTML版：当期の期末日を変えると、当期・前期・前々期の事業年度をまとめて変える（入力済みのデータは残す）
        h('td', null, h('input', { type: 'date', value: curEnds[c.code] || '', disabled: !curEnds[c.code], title: curEnds[c.code] ? '' : '当期のデータがありません', onchange: (e) => { newEnds[c.code] = e.target.value } })),
        h('td', null, h('button', { class: 'btn btn-sm', onclick: async () => {
          const end = newEnds[c.code]
          const p = end && end !== curEnds[c.code] ? periodsOf(end) : null
          if (end && end !== curEnds[c.code] && !p) { alert('期末日の形が正しくありません'); return }
          if (p && !confirm(`${c.code} の事業年度を次のように変えます。入力済みのデータ（申告書の値・取り込んだPDFなど）は残ります。\n\n当期　${p.cur[0]} 〜 ${p.cur[1]}\n前期　${p.prior[0]} 〜 ${p.prior[1]}\n前々期　${p.pp[0]} 〜 ${p.pp[1]}（データがある場合）\n\n税率・欠損金の期限は新しい事業年度で計算し直します。よろしいですか？`)) return
          await api.put(`/api/companies/${c.code}`, c)
          if (p) await api.put(`/api/companies/${c.code}/period`, { cur_end: end })
          invalidateCompany(); await loadState(); await loadCalc(); toast(p ? '保存して、事業年度を変えました' : '保存しました'); if (p) settingsPage()
        } }, '保存'), ' ',
          h('button', { class: 'btn btn-sm btn-danger', onclick: async () => { if (!confirm(`${c.code} を削除しますか？入力したデータも消えます`)) return; await api.del(`/api/companies/${c.code}`); await loadState(); await loadCalc(); settingsPage() } }, '削除')))))),
    h('div', { class: 'card', style: 'margin-top:12px' }, h('h3', null, '会社を追加'),
      h('div', { class: 'row' }, 'コード', inp(newCo, 'code'), '会社名', inp(newCo, 'name'),
        h('label', null, h('input', { type: 'checkbox', onchange: (e) => { newCo.tsg = e.target.checked } }), ' グループ通算'),
        h('label', null, h('input', { type: 'checkbox', onchange: (e) => { newCo.foreign = e.target.checked } }), ' 在外子会社'),
        '税率のひな形', h('select', { onchange: (e) => { newCo.preset = e.target.value } }, Object.entries(meta.presets).map(([k, p]) => h('option', { value: k }, p.label))),
        // 単一HTML版：当期の期末日を選べるようにした（12月決算の子会社など。前期は1年前）
        '当期の期末日', h('input', { type: 'date', value: newCo.cur_end, onchange: (e) => { newCo.cur_end = e.target.value } }),
        h('button', { class: 'btn btn-primary', onclick: async () => { try { await api.post('/api/companies', { ...newCo, periods: periodsOf(newCo.cur_end) }); await loadState(); await loadCalc(); settingsPage(); toast('追加しました') } catch (e) { alert(e.message) } } }, '追加'))),
  )
}

// 法令マスタ・地方税マスタ（税率の自動計算の根拠）
function mastersCard(g) {
  const meta = S.meta
  // 保存したマスタに、あとから追加した法令の項目（キー）がなければ初期値の行を足して表示する（計算側も同じ）
  const nat = structuredClone(g.national_law ? [...g.national_law, ...meta.national_law.filter((r) => !g.national_law.some((x) => x.key === r.key))] : meta.national_law)
  const loc = structuredClone(g.local_law || meta.local_law)
  const cell = (obj, key, opts = {}) => h('input', { type: 'text', value: opts.pct ? String(+(obj[key] * 100).toFixed(6)) : (Array.isArray(obj[key]) ? obj[key].map((v) => +(v * 100).toFixed(6)).join(' / ') : obj[key] ?? ''), style: `width:${opts.w || '100%'}`,
    onchange: (e) => {
      const v = e.target.value.trim()
      if (opts.list) obj[key] = v.split('/').map((x) => Number(x.trim()) / 100)
      else if (opts.pct) obj[key] = Number(v) / 100
      else if (opts.num) obj[key] = Number(v.replace(/,/g, ''))
      else obj[key] = v || null
    } })
  const natRows = nat.map((r, i) => h('tr', null, h('td', null, cell(r, 'label')), h('td', { class: 'small mono' }, r.key),
    h('td', null, cell(r, 'value', r.value >= 1000 ? { num: true, w: '110px' } : { pct: true, w: '80px' })), h('td', null, cell(r, 'from', { w: '100px' })), h('td', null, cell(r, 'until', { w: '100px' })), h('td', null, cell(r, 'enacted', { w: '100px' })),
    h('td', null, h('button', { class: 'btn-link small red', onclick: (e) => { nat.splice(nat.indexOf(r), 1); e.target.closest('tr').remove() } }, '削除'))))
  const tb1 = h('tbody', null, natRows)
  const locRows = loc.map((r) => h('tr', null, h('td', null, cell(r, 'code', { w: '90px' })), h('td', null, cell(r, 'name')),
    h('td', null, cell(r, 'inhabitant', { pct: true, w: '70px' })), h('td', null, cell(r, 'inhabitant_small', { pct: true, w: '70px' })),
    h('td', null, cell(r, 'ent_large', { pct: true, w: '70px' })), h('td', null, cell(r, 'ent_large_std', { pct: true, w: '70px' })),
    h('td', null, cell(r, 'ent_small', { list: true, w: '150px' })), h('td', null, cell(r, 'ent_small_std', { list: true, w: '150px' })), h('td', null, cell(r, 'note'))))
  const tb2 = h('tbody', null, locRows)
  return h('div', { class: 'card', style: 'margin-top:14px' },
    h('h2', null, '税率の自動計算の根拠（法令マスタ・地方税マスタ）'),
    h('div', { class: 'alert alert-warn' }, '初期値は代表的な税率です。各社の申告書の税率と照合し、所在地の超過税率などを追加・修正してください。変更は変更履歴に残ります。'),
    h('h3', null, '法令マスタ（国税・特別法人事業税）'),
    h('div', { class: 'small sub' }, '「適用開始」以後に開始する事業年度に、「成立日」が基準日（当期末、税率変更の判定では前期末）以前の行を使います。「適用終了」がある行はその日より前に開始する年度だけです。'),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['名前', 'キー', '値（%・円）', '適用開始', '適用終了', '成立日', ''].map((t) => h('th', null, t)))), tb1)),
    h('h3', null, '地方税マスタ（所在地ごと）'),
    h('div', { class: 'small sub' }, '住民税は法人税割の税率、事業税は所得割の税率。中小法人の段階税率は「年400万円以下 / 800万円以下 / 800万円超」を / で区切って入れます。'),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['コード', '名前', '住民税', '住民税（不均一課税）', '事業税（外形）', '同・標準税率', '事業税（中小・段階）', '同・標準税率', '備考'].map((t) => h('th', null, t)))), tb2)),
    h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'btn', onclick: async () => { loc.push({ code: 'NEW' + (loc.length + 1), name: '新しい所在地（税率を確認して入力）', inhabitant: 0.07, inhabitant_small: 0.07, ent_large: 0.01, ent_large_std: 0.01, ent_small: [0.035, 0.053, 0.07], ent_small_std: [0.035, 0.053, 0.07], note: '' }); await api.put('/api/group', { ...S.state.group, national_law: nat, local_law: loc }); await loadState(); settingsPage() } }, '＋ 所在地を追加（標準税率で作成）'),
      h('button', { class: 'btn btn-primary', onclick: async () => { await api.put('/api/group', { ...S.state.group, national_law: nat, local_law: loc }); invalidateCompany(); await loadState(); await loadCalc(); toast('保存して再計算しました'); settingsPage() } }, 'マスタを保存して再計算'),
      h('button', { class: 'btn', onclick: async () => { if (!confirm('マスタを初期値に戻しますか？')) return; await api.put('/api/group', { ...S.state.group, national_law: null, local_law: null }); await loadState(); await loadCalc(); settingsPage() } }, '初期値に戻す')))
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
  // 押したボタンの処理が失敗したら（閲覧用で保存できない等）、理由を表示する
  window.addEventListener('unhandledrejection', (e) => { toast(e.reason?.message || String(e.reason), 3500) })
  // 単一HTML版：Python 版でサーバーのURLだったリンク（原本を開く・Excel出力・閲覧用HTML・ひな形）は、ブラウザの中で作る
  for (const type of ['click', 'auxclick']) {
    document.addEventListener(type, (e) => {
      if (type === 'auxclick' && e.button !== 1) return
      const a = e.target.closest?.('a[href^="/api/"]')
      if (!a) return
      e.preventDefault()
      e.stopPropagation()
      openApiLink(a.getAttribute('href')).catch((err) => toast(err.message, 4000))
    }, true)
  }
  window.__invalidateCompany = invalidateCompany
  if (STATIC) {
    document.body.classList.add('static-mode')
    document.querySelector('main').before(h('div', { class: 'static-banner' }, window.STATIC_BANNER || '閲覧用のページです。数値を押すと計算過程を確認できます。保存・取込みはできません。'))
  }
  S.meta = await api.get('/api/meta')
  await loadState()
  await loadCalc()
  window.addEventListener('hashchange', route)
  route()
}
start()
window.VC = VC
