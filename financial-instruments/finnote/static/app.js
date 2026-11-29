// 画面の切替え（#/...）と、ホーム・連結消去・確認事項・設定・変更履歴の画面
import { S, h, api, yen, loadState, loadCalc, toast, VC, node, periodName, curPath, go, ask, say, dl, companyName } from './util.js'
import './panel.js'
import { highlight } from './panel.js'
import { companyPage, invalidateCompany, hasUnsaved, TABS } from './company.js'
import { notesPage } from './notes.js'
import { schedPage, suppPage } from './loans.js'
import { renderSidebar, scrollToId } from './sidebar.js'

const main = document.getElementById('main')
window.scrollToRow = scrollToId

let lastHash = curPath()
async function route() {
  const sameCompany = (a, b) => a.split('?')[0].split('/').slice(0, 3).join('/') === b.split('?')[0].split('/').slice(0, 3).join('/') && (a.split('?')[1] || '') === (b.split('?')[1] || '')
  if (hasUnsaved() && !sameCompany(curPath(), lastHash)) {
    if (!(await ask('保存していない変更があります。破棄して移動しますか？（「保存して再計算」で保存できます）', { ok: '破棄して移動', danger: true }))) {
      if (S.web) S.route = lastHash; else history.replaceState(null, '', lastHash)
      renderSidebar()
      return
    }
    invalidateCompany()
  }
  document.body.classList.remove('nav-open')   // スマートフォンでは、移動したらメニューを閉じる
  if (curPath() !== lastHash) {   // メニューを切り替えたら、計算の確認欄を閉じる
    document.getElementById('panel').classList.remove('open')
    S.panelStack = []
    highlight(null)
  }
  lastHash = curPath()
  renderSidebar()
  await routeInner()
  renderSidebar()
  window.scrollTo(0, 0)
}
async function routeInner() {
  const [path, query] = curPath().replace(/^#/, '').split('?')
  const parts = path.split('/').filter(Boolean)
  const q = new URLSearchParams(query || '')
  try {
    if (!parts[0]) return homePage()
    if (parts[0] === 'co') return await companyPage(main, parts[1], parts[2], q.get('y'))
    if (parts[0] === 'notes') return notesPage(main)
    if (parts[0] === 'elim') return elimPage()
    if (parts[0] === 'sched') return schedPage(main, q)
    if (parts[0] === 'supp') return suppPage(main)
    if (parts[0] === 'checks') return checksPage()
    if (parts[0] === 'settings') return settingsPage()
    if (parts[0] === 'audit') return await auditPage()
    main.replaceChildren(h('div', null, 'ページが見つかりません'))
  } catch (e) {
    console.error(e)
    main.replaceChildren(h('div', { class: 'alert alert-err' }, 'エラー：' + e.message))
  }
}
async function refresh() { invalidateCompany(); await loadState(); await loadCalc() }

// ---- ホーム（会社別の状況） -------------------------------------------------------------------
function homePage() {
  const st = S.state
  const res = S.calc?.results || {}
  const cell = (c, y) => {
    const s = st.cy_status?.[c.code]?.[y]
    const r = res[c.code]?.[y]
    if (!s) return h('td', { class: 'muted' }, 'なし')
    return h('td', null, h('div', { class: 'row', style: 'gap:4px' },
      h('span', { class: 'badge' }, `明細 ${s.items}行`),
      s.package ? h('span', { class: 'badge ok', title: '収集パッケージを取り込み済み' }, 'パッケージ取込済') : h('span', { class: 'badge' }, c.is_parent ? '直接入力' : 'パッケージ未取込'),
      r?.warnings?.length ? h('a', { class: 'badge warn', href: `#/co/${c.code}/result?y=${y}` }, `確認事項 ${r.warnings.length}`) : h('span', { class: 'badge ok' }, '確認事項なし')))
  }
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'crumb' }, '連結金融商品注記ツール'), h('h1', null, st.group.name)),
      h('div', { class: 'tools' },
        h('button', { class: 'btn', onclick: async () => { if (!(await ask('デモデータ（架空の3社：親会社・国内子会社・米国子会社）を入れます。今のデータはすべて消えます。よろしいですか？', { ok: 'デモデータを入れる', danger: true }))) return; await api.post('/api/demo'); await refresh(); toast('デモデータを入れました'); homePage(); renderSidebar() } }, 'デモデータを入れる'),
        h('button', { class: 'btn', onclick: async () => {
          if (!(await ask('年度を繰り越します。\n・当期 → 前期、前期 → 保管\n・新しい当期を作り、明細の行・返済条件・最終期日・取得原価・割引率を引き継ぎます\n・金額（計上額・時価）・返済予定表・試算表・期末レートは引き継ぎません\nよろしいですか？', { ok: '繰り越す' }))) return
          const r = await api.post('/api/rollforward'); await refresh(); toast(r.messages.length + '社の年度を繰り越しました', 3500); homePage(); renderSidebar() } }, '年度を繰り越す'),
        h('button', { class: 'btn btn-danger', onclick: async () => { if (!(await ask('すべてのデータを消します。よろしいですか？', { ok: 'すべて消す', danger: true }))) return; await api.post('/api/reset'); await refresh(); homePage(); renderSidebar() } }, 'すべて消す'))),
    h('h2', null, '作業の流れ'),
    h('ol', { class: 'small', style: 'line-height:1.9' },
      h('li', null, h('a', { href: '#/settings' }, '設定'), '：グループ名・単位・期末日・会社（在外子会社は通貨）を決める'),
      h('li', null, '収集パッケージを配る：下の「子会社の収集パッケージを一括出力」、または会社ごとの「基本情報・収集パッケージ」画面から'),
      h('li', null, '取り込む・直接入力する：会社ごとの画面で、記入済みの Excel を取り込むか、明細を直接入力する（当期・前期）'),
      h('li', null, h('a', { href: '#/notes' }, '連結注記'), '：数値を押して、会社別・銘柄別・割引計算・収集パッケージの行までたどって検証する。Excel に出力する')),
    h('div', { class: 'row', style: 'margin:6px 0 4px' },
      dl('/api/packages.zip?year=cur&blank=true', '子会社の収集パッケージを一括出力（当期・金額は空欄）', { class: 'btn' }),
      dl('/api/packages.zip?year=cur&blank=false', '一括出力（当期・今の入力内容）', { class: 'btn' })),
    h('h2', null, '会社の状況'),
    st.companies.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['会社', '通貨', periodName('prior'), periodName('cur'), ''].map((t) => h('th', null, t)))),
      h('tbody', null, st.companies.map((c) => h('tr', null,
        h('td', null, h('a', { href: `#/co/${c.code}/basic?y=cur` }, `${c.code} ${c.name}`), c.is_parent ? h('span', { class: 'badge', style: 'margin-left:6px' }, '親会社') : null),
        h('td', null, c.currency, c.currency !== 'JPY' ? h('span', { class: 'small muted' }, '（外貨で収集・換算）') : ''),
        cell(c, 'prior'), cell(c, 'cur'),
        h('td', null, h('a', { class: 'btn btn-sm', href: `#/co/${c.code}/result?y=cur` }, '計算結果')))))) :
      h('div', { class: 'alert alert-info' }, '会社がありません。「デモデータを入れる」で試すか、設定で会社を追加してください。'))
}

// ---- 連結消去（グループ内取引） ---------------------------------------------------------------
function elimPage() {
  const recs = (S.calc?.records?.items || []).filter((r) => r.ic === 'グループ内')
  const acc = Object.fromEntries(S.meta.accounts.map((a) => [a.key, a]))
  const ws = ['prior', 'cur'].flatMap((y) => S.calc.notes[y].warnings.filter((w) => w.tab === 'elim'))
  main.replaceChildren(
    h('div', { class: 'crumb' }, '連結'),
    h('h2', { class: 'step-title' }, h('span', { class: 'nav-no' }, '2'), '連結消去（グループ内取引）'),
    h('div', { class: 'small sub' }, '明細の「グループ内の相手先」に会社コードがある行は、連結の注記から除きます（注記のセルは「消去前 − グループ内取引の消去」の式になります）。貸し手の債権と借り手の債務が一致するかを照合します。'),
    ws.length ? h('div', { class: 'alert alert-warn' }, h('ul', null, ws.map((w) => h('li', null, w.text)))) : h('div', { class: 'alert alert-ok' }, '債権と債務・利息・未収未払利息は一致しています'),
    h('h3', null, '内部取引の消去額（貸し手と借り手の組ごと・円換算後）'),
    h('div', { class: 'small sub' }, `元本は期末残高、当期の利息は期中の残高 × 利率の日割りの合計（自動計算。明細に実際の額を入力し「手入力を優先」にしたときは実際の額）、未収・未払利息は期末残高 × 利率 × 直前の約定日（実行日）から期末日までの日数 ÷ ${S.state?.group?.days_basis || 365}（利息の前払いは前払（前受）利息）。在外子会社の利息は期中平均レート、国内会社の外貨建ては利払日のレートで円に換算。数値を押すと計算過程を確かめられます。`),
    ['prior', 'cur'].map((y) => h('div', null, h('div', { class: 'small', style: 'margin:6px 0' }, h('span', { class: 'yr-tag' }, y === 'cur' ? '当期' : '前期'), periodName(y)),
      (S.calc.notes[y].ic_pairs || []).length ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['貸し手 → 借り手', '項目', '貸し手の計上額', '借り手の計上額', '差', '消去の仕訳（例）'].map((t) => h('th', null, t)))),
        h('tbody', null, S.calc.notes[y].ic_pairs.flatMap((pr) => Object.entries(pr.rows).map(([f, r], n) => h('tr', null,
          n === 0 ? h('td', { rowspan: 3, style: 'vertical-align:top' }, h('b', null, `${pr.creditor} → ${pr.debtor}`), h('div', { class: 'small muted' }, `${companyName(pr.creditor)} → ${companyName(pr.debtor)}`)) : null,
          h('td', null, r.label), VC(r.a, `${r.a_label} ${yen(node(r.a)?.value)}`), VC(r.l, `${r.l_label} ${yen(node(r.l)?.value)}`),
          VC(r.diff, h('span', { class: Math.abs(node(r.diff)?.value || 0) >= 1 ? 'red' : 'green' }, yen(node(r.diff)?.value))),
          h('td', { class: 'small' }, { book: '（借）借入金　／（貸）貸付金', yint: '（借）受取利息　／（貸）支払利息', acc: '（借）未払費用　／（貸）未収収益' }[f]))))))) :
        h('div', { class: 'small muted' }, 'グループ内の貸付金・借入金はありません'))),
    h('h3', null, '消去の対象になった明細'),
    ['prior', 'cur'].map((y) => h('div', null, h('h3', null, periodName(y)),
      h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['会社', '科目', '銘柄・相手先', '相手先', '計上額（円）', '時価（円）'].map((t) => h('th', null, t)))),
        h('tbody', null, recs.filter((r) => r.year === y).map((r) => h('tr', null, h('td', null, h('a', { href: `#/co/${r.co}/${acc[r.acct].group}?y=${y}` }, r.co)), h('td', null, acc[r.acct].label), h('td', null, r.name), h('td', null, r.icco),
          VC(r.book, yen(node(r.book)?.value)), r.fv ? VC(r.fv, yen(node(r.fv)?.value)) : h('td'))))))))
}

// ---- 確認事項 ---------------------------------------------------------------------------
function allWarnings() {
  const out = []
  for (const y of ['prior', 'cur']) for (const w of S.calc?.notes?.[y]?.warnings || []) out.push({ ...w, y })
  return out
}
window.warnCount = () => allWarnings().length
function checksPage() {
  const ws = allWarnings()
  const tabName = { ...Object.fromEntries(TABS), elim: '連結消去' }
  const cos = Object.fromEntries(S.state.companies.map((c) => [c.code, c.name]))
  main.replaceChildren(
    h('div', { class: 'crumb' }, '連結'),
    h('h2', { class: 'step-title' }, h('span', { class: 'nav-no' }, '6'), `確認事項（${ws.length}件）`),
    h('div', { class: 'small sub', style: 'margin-bottom:8px' }, '計算のたびに自動で点検した結果です（試算表との照合・償還予定額の合計・割引計算の前提・レベルの理由・グループ内取引の一致など）。行を押すと該当の画面を開きます。'),
    ws.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['会社', '年度', '画面', '内容'].map((t) => h('th', null, t)))),
      h('tbody', null, ws.map((w) => h('tr', { class: 'vcell', onclick: () => { if (w.company === '連結') { go('#/elim'); return } go(`#/co/${w.company}/${w.tab}?y=${w.y}`); if (w.item) setTimeout(() => scrollToId('it-' + w.item), 500) } },
        h('td', { class: 'nowrap' }, w.company === '連結' ? '連結' : `${w.company} ${cos[w.company] || ''}`), h('td', { class: 'nowrap' }, w.y === 'cur' ? '当期' : '前期'),
        h('td', { class: 'nowrap' }, tabName[w.tab] || ''), h('td', null, w.text))))) :
      h('div', { class: 'alert alert-ok' }, '確認事項はありません'))
}

// ---- 設定 -------------------------------------------------------------------------------
function settingsPage() {
  const g = structuredClone(S.state.group)
  const cos = structuredClone(S.state.companies)
  g.status_text = g.status_text || {}
  g.fy_end = g.fy_end || {}
  const f = (label, el) => [h('div', null, label), el]
  const inp = (obj, key, type = 'text') => h('input', { type, value: obj[key] ?? '', onchange: (e) => { obj[key] = e.target.value } })
  const newCo = { code: '', name: '', currency: 'JPY' }
  const saveGroup = async () => { await api.put('/api/group', g); await refresh(); toast('保存して再計算しました'); settingsPage() }
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', null, '設定（グループ・会社）')),
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h2', null, 'グループ・注記'),
        h('div', { class: 'form-grid' },
          f('グループ名', inp(g, 'name')),
          f('前期の見出し', inp(g.period_names, 'prior')), f('当期の見出し', inp(g.period_names, 'cur')),
          f('前期末（会社追加時の既定）', inp(g.fy_end, 'prior', 'date')), f('当期末（会社追加時の既定）', inp(g.fy_end, 'cur', 'date')),
          f('注記の単位', h('select', { onchange: (e) => { g.unit = e.target.value } }, [['thousand', '千円'], ['million', '百万円']].map(([v, l]) => h('option', { value: v, selected: g.unit === v }, l)))),
          f('端数処理', h('select', { onchange: (e) => { g.rounding = e.target.value } }, [['floor', '切捨て'], ['round', '四捨五入']].map(([v, l]) => h('option', { value: v, selected: g.rounding === v }, l)))),
          f('割引計算の年数', h('select', { onchange: (e) => { g.days_basis = Number(e.target.value) } }, [[365, '日数 ÷ 365'], [360, '日数 ÷ 360']].map(([v, l]) => h('option', { value: v, selected: Number(g.days_basis || 365) === v }, l)))),
          f('利息の照合の許容差（実際の額に対する％）', h('input', { type: 'number', step: '0.1', min: '0', style: 'width:8em', value: String(Math.round(Number(g.int_tol_pct ?? 0.01) * 1e6) / 1e4), onchange: (e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 0) g.int_tol_pct = v / 100 } }))),
        h('div', { style: 'margin-top:10px' }, h('button', { class: 'btn btn-primary', onclick: saveGroup }, '保存して再計算'))),
      h('div', { class: 'card' }, h('h2', null, '金融商品の状況に関する事項（文章）'),
        [['policy', '（1）金融商品に対する取組方針'], ['risk', '（2）金融商品の内容及びそのリスク'], ['management', '（3）金融商品に係るリスク管理体制'], ['supplement', '（4）時価等に関する事項についての補足説明']].map(([k, l]) =>
          h('div', { style: 'margin-bottom:8px' }, h('div', { class: 'small' }, l), h('textarea', { rows: 3, style: 'width:100%;font:inherit', onchange: (e) => { g.status_text[k] = e.target.value } }, g.status_text[k] || ''))),
        h('button', { class: 'btn btn-primary', onclick: saveGroup }, '保存'))),
    h('h2', null, '会社'),
    h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['コード', '会社名', '通貨', '親会社', ''].map((t) => h('th', null, t)))),
      h('tbody', null, cos.map((c) => h('tr', null, h('td', null, c.code), h('td', null, inp(c, 'name')),
        h('td', null, h('input', { value: c.currency, style: 'width:70px', onchange: (e) => { c.currency = e.target.value.toUpperCase() } })),
        h('td', { style: 'text-align:center' }, h('input', { type: 'radio', name: 'parent', checked: !!c.is_parent, onchange: () => cos.forEach((x) => { x.is_parent = x === c }) })),
        h('td', null, h('button', { class: 'btn btn-sm', onclick: async () => { await api.put(`/api/companies/${c.code}`, c); await refresh(); toast('保存しました') } }, '保存'), ' ',
          h('button', { class: 'btn btn-sm btn-danger', onclick: async () => { if (!(await ask(`${c.code} を削除しますか？入力したデータも消えます`, { ok: '削除する', danger: true }))) return; await api.del(`/api/companies/${c.code}`); await refresh(); settingsPage() } }, '削除')))))),
    h('div', { class: 'small muted' }, '通貨を変えた場合、既にある年度のデータの通貨は変わりません（新しく作る年度から使います）。'),
    h('div', { class: 'card', style: 'margin-top:12px' }, h('h3', null, '会社を追加'),
      h('div', { class: 'row' }, 'コード', inp(newCo, 'code'), '会社名', inp(newCo, 'name'), '通貨', h('input', { value: 'JPY', style: 'width:70px', onchange: (e) => { newCo.currency = e.target.value.toUpperCase() } }),
        h('span', { class: 'small muted' }, '在外子会社は USD・EUR など'),
        h('button', { class: 'btn btn-primary', onclick: async () => { try { await api.post('/api/companies', newCo); await refresh(); settingsPage(); toast('追加しました') } catch (e) { say(e.message) } } }, '追加'))),
    S.standalone ? backupCard() : null)
}

// ---- データの保存（バックアップ）：単一HTML版だけ。データはブラウザの中にあるため、ファイルに書き出して残す ----
function backupCard() {
  const pick = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none', onchange: async (e) => {
    const f = e.target.files[0]
    e.target.value = ''
    if (!f) return
    let r
    try { r = await api.upload('/api/backup/check', f) } catch (err) { say(err.message); return }
    const msg = `次のバックアップを読み込みます。\n・ファイル：${r.filename}\n・書き出した日時：${r.saved_at || '不明'}\n・グループ：${r.group}\n・会社：${r.companies.join('、') || 'なし'}\n・取り込んだ原本：${r.docs}件\n\n今このブラウザにあるデータ（会社 ${r.current.companies}社・原本 ${r.current.docs}件）は、すべてこのバックアップの内容に置き換わります。よろしいですか？`
    if (!(await ask(msg, { ok: '読み込む', danger: true }))) return
    try { await api.post('/api/backup/restore', { token: r.token }) } catch (err) { say(err.message); return }
    await refresh()
    renderSidebar()
    settingsPage()
    toast('バックアップを読み込みました', 3000)
  } })
  return h('div', { class: 'card', style: 'margin-top:12px' }, h('h2', null, 'データの保存（バックアップ）'),
    h('div', { class: 'small sub', style: 'line-height:1.8' },
      'この単一HTML版のデータは、このパソコンのブラウザ（Edge・Chrome など）の中に保存されています。ファイル（HTML）を置いた共有フォルダには保存されません。',
      h('br'), '・ほかの人やほかのパソコンに引き継ぐとき、ブラウザやパソコンを替えるとき、閲覧データを消すときは、先にバックアップを書き出してください。',
      h('br'), '・バックアップ（.json）には、すべての会社・年度の入力内容、取り込んだ収集パッケージの原本、変更履歴が入ります。社外秘の扱いで保管してください。'),
    h('div', { class: 'row', style: 'margin-top:8px' },
      dl('/api/backup', 'バックアップを書き出す', { class: 'btn btn-primary' }),
      h('button', { class: 'btn', onclick: () => pick.click() }, 'バックアップを読み込む'), pick))
}

// ---- 変更履歴 ----------------------------------------------------------------------------
function flat(o, p = '', out = {}) {
  if (o && typeof o === 'object') { for (const [k, v] of Object.entries(o)) flat(v, p ? `${p}.${k}` : k, out) } else out[p] = o
  return out
}
async function auditPage() {
  const rows = await api.get('/api/audit?limit=300')
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', null, '変更履歴')),
    h('div', { class: 'small sub', style: 'margin-bottom:8px' }, '保存・取込みのたびに、変更前と変更後を記録しています（新しい順に300件）。'),
    h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['日時', '入力者', '対象', '操作', '変わった項目'].map((t) => h('th', null, t)))),
      h('tbody', null, rows.map((r) => {
        const b = flat(r.before ? JSON.parse(r.before) : {}), a = flat(r.after ? JSON.parse(r.after) : {})
        const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]) && !k.startsWith('src.'))
        return h('tr', null, h('td', { class: 'nowrap small' }, r.at), h('td', null, r.who), h('td', { class: 'small' }, r.target), h('td', { class: 'small' }, r.action),
          h('td', { class: 'small' }, keys.length ? h('details', null, h('summary', null, `${keys.length}項目`), h('table', { class: 'tbl' }, h('tbody', null, keys.slice(0, 60).map((k) => h('tr', null, h('td', null, k), h('td', { class: 'num' }, String(b[k] ?? '')), h('td', null, '→'), h('td', { class: 'num' }, String(a[k] ?? ''))))))) : ''))
      }))))
}

// ---- 起動 -------------------------------------------------------------------------------
async function start() {
  const menu = document.getElementById('menuBtn')
  const setNav = (open) => { document.body.classList.toggle('nav-open', open); menu?.setAttribute('aria-expanded', String(open)) }
  menu?.addEventListener('click', () => setNav(!document.body.classList.contains('nav-open')))
  document.addEventListener('click', (e) => {   // メニューの外側（暗い部分）や、メニューの中の移動先を押したら閉じる
    if (!document.body.classList.contains('nav-open') || e.target.closest('#menuBtn')) return
    if (!e.target.closest('#sidebar') || e.target.closest('.nav-sub a, .nav-close')) setNav(false)
  })
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setNav(false) })
  // 保存・取込みなどが失敗したのに何も出ない、ということがないように、拾われなかったエラーは確認ボックスで知らせる
  window.addEventListener('unhandledrejection', (e) => { const m = e.reason?.message; if (m) { e.preventDefault(); say('処理できませんでした：' + m) } })
  if (S.standalone) {
    document.querySelector('.app-header')?.after(h('div', { class: 'web-note' }, h('b', null, '単一HTML版'),
      '入力したデータは、このパソコンのブラウザ（Edge・Chrome など）の中にだけ保存されます（ほかの人・ほかのパソコンとは共有されません）。ブラウザの閲覧データを消すと消えるため、定期的に ',
      dl('/api/backup', 'バックアップを書き出す', { class: 'btn btn-sm' }), ' でファイルに保存してください。'))
    // 保存の問題（ほかのタブが保存した・保存できない）を赤い帯で知らせる。ほかのタブが保存したときは「読み込み直す」ボタンも出す
    const showProblem = ({ msg, reload }) => {
      let el = document.getElementById('storageProblem')
      if (!el) { el = h('div', { id: 'storageProblem', class: 'alert alert-err', role: 'alert', style: 'margin:8px 18px' }); document.querySelector('.web-note')?.after(el) }
      el.replaceChildren(msg, reload ? h('button', { class: 'btn btn-sm', style: 'margin-left:8px', onclick: () => location.reload() }, 'ページを読み込み直す') : null)
    }
    window.addEventListener('finnote:storage', (e) => showProblem(e.detail))
    if (window.FINNOTE_STORAGE_PROBLEM) showProblem(window.FINNOTE_STORAGE_PROBLEM)
  } else if (S.web) {
    document.querySelector('.app-header')?.after(h('div', { class: 'web-note' }, h('b', null, 'Web版（確認用）'),
      'パソコン・スマートフォンのブラウザだけで動きます。入力したデータはこの端末のブラウザにだけ保存されます。Excel出力・収集パッケージの出力などのダウンロードは PC版（パソコンで起動する版）で利用できます。'))
  }
  const who = document.getElementById('who')
  try { who.value = localStorage.getItem('finnote.who') || '' } catch { /* noop */ }
  S.who = who.value
  who.addEventListener('change', () => { S.who = who.value; try { localStorage.setItem('finnote.who', who.value) } catch { /* noop */ } })
  S.meta = await api.get('/api/meta')
  await loadState()
  await loadCalc()
  window.addEventListener('hashchange', route)
  window.addEventListener('finnote:route', route)
  route()
}
start()
