// 単体（会社別）の画面：基本情報・収集パッケージ／試算表／明細（有価証券・債権・債務・デリバティブ）／割引計算／計算結果
import { S, h, api, yen, num2, pct, parseNum, toast, V, VC, node, srcBadge, modal, companyName, loadState, loadCalc, fmtNode, periodName, go, ask, say, dl } from './util.js'
import { companyLoans } from './loans.js'
import { LOAN_ACCTS } from './engine/calc.js'

export const TABS = [
  ['basic', '基本情報・収集パッケージ'], ['tb', '試算表（BS残高）'], ['sec', '有価証券'], ['recv', '債権・貸付金'],
  ['debt', '債務・借入金'], ['deriv', 'デリバティブ'], ['dcf', '割引計算'], ['loans', '借入金・貸付金の明細'], ['result', '計算結果・照合'],
]
export const CO = { code: null, year: 'cur', tab: 'basic', data: null, dirty: false, changed: new Set() }
let MAIN = null

export const companyData = () => CO.data
export const hasUnsaved = () => CO.dirty
export function invalidateCompany() { CO.data = null; CO.dirty = false; CO.changed = new Set() }
const res = () => S.calc?.results?.[CO.code]?.[CO.year]
const P = () => `${CO.code}:${CO.year}`
const ACC = () => Object.fromEntries(S.meta.accounts.map((a) => [a.key, a]))
const company = () => S.state.companies.find((c) => c.code === CO.code)
const foreign = () => (CO.data?.currency || 'JPY') !== 'JPY'
const cur = () => CO.data?.currency || 'JPY'
const src = (path) => srcBadge(CO.data?.src?.[path])

export function tabStatus(k) {
  const r = res()
  if (!r || !CO.data) return { icon: '・', cls: 'todo' }
  const n = r.warnings.filter((w) => w.tab === k).length
  if (n) return { icon: String(n), cls: 'warn', title: `確認事項 ${n}件` }
  const acc = ACC()
  const has = {
    basic: !!CO.data.fy_end, tb: Object.keys(CO.data.tb || {}).length > 0,
    dcf: Object.values(r.items).some((i) => i.method === 'dcf'), result: true,
    loans: (CO.data.items || []).some((it) => LOAN_ACCTS.includes(it.account)),
  }[k] ?? (CO.data.items || []).some((it) => acc[it.account]?.group === k)
  return has ? { icon: '✓', cls: 'ok', title: '入力済み・確認事項なし' } : { icon: '・', cls: 'todo', title: '入力なし' }
}

// ---- 入力の部品 -------------------------------------------------------------------------
function mark(path) { CO.changed.add(path); CO.dirty = true; updateBar() }
const icur = (it) => ((it?.currency || '').trim().toUpperCase() || cur())
function numIn(obj, key, path, opts = {}) {
  const fc = opts.fc ?? (obj && obj.account && LOAN_ACCTS.includes(obj.account) ? icur(obj) !== 'JPY' : foreign())
  const fmt = (v) => (v === null || v === undefined || v === '' ? '' : fc ? num2(v) : yen(v))
  return h('input', { class: 'num', value: fmt(obj[key]), disabled: opts.disabled, placeholder: opts.placeholder || '',
    onchange: (e) => { const v = parseNum(e.target.value); obj[key] = v; e.target.value = fmt(v); mark(path) } })
}
function pctIn(obj, key, path, opts = {}) {
  return h('span', { class: 'row', style: 'gap:2px;flex-wrap:nowrap' }, h('input', { class: 'num', style: 'min-width:70px;width:80px', value: obj[key] === null || obj[key] === undefined ? '' : +(obj[key] * 100).toFixed(6), disabled: opts.disabled,
    onchange: (e) => { const v = parseNum(e.target.value); obj[key] = v === null ? null : v / 100; mark(path) } }), '%')
}
function textIn(obj, key, path, opts = {}) {
  return h('input', { type: opts.type || 'text', value: obj[key] ?? '', style: opts.style || '', placeholder: opts.placeholder || '',
    onchange: (e) => { obj[key] = e.target.value || (opts.type === 'date' ? null : ''); mark(path) } })
}
function selIn(obj, key, path, options, opts = {}) {
  return h('select', { disabled: opts.disabled, onchange: (e) => { obj[key] = opts.number ? (e.target.value ? Number(e.target.value) : null) : (e.target.value || null); mark(path); if (opts.rerender) render() } },
    options.map(([v, l]) => h('option', { value: v ?? '', selected: String(obj[key] ?? '') === String(v ?? '') }, l)))
}

// ---- 画面の入口 -------------------------------------------------------------------------
export async function companyPage(main, code, tab, y) {
  MAIN = main
  code = code || S.state.companies[0]?.code
  if (!code) { main.replaceChildren(h('div', { class: 'alert alert-info' }, '会社がありません。設定で会社を追加するか、ホームの「デモデータを入れる」で試してください。')); return }
  y = y || CO.year || 'cur'
  if (CO.code !== code || CO.year !== y || !CO.data) {
    CO.code = code; CO.year = y
    try { CO.data = await api.get(`/api/cy/${code}/${y}`) } catch { CO.data = null }
    CO.dirty = false; CO.changed = new Set()
  }
  CO.tab = tab || 'basic'
  render()
}

function render() {
  const main = MAIN
  if (!CO.data) { main.replaceChildren(h('div', { class: 'alert alert-warn' }, 'この会社・年度のデータがありません。')); return }
  const c = company()
  const i = TABS.findIndex(([k]) => k === CO.tab)
  const body = { basic: basicTab, tb: tbTab, sec: () => itemsTab('sec'), recv: () => itemsTab('recv'), debt: () => itemsTab('debt'), deriv: () => itemsTab('deriv'), dcf: dcfTab, loans: () => companyLoans(CO.code, CO.year), result: resultTab }[CO.tab]
  main.replaceChildren(
    h('div', { class: 'crumb' }, '単体（会社別）'),
    h('div', { class: 'page-head' }, h('h1', null, `${c.code} ${c.name}`),
      h('span', { class: 'yr-tag' }, CO.year === 'cur' ? '当期' : '前期'), h('span', { class: 'small muted' }, `期末日 ${CO.data.fy_end || '未入力'}`),
      foreign() ? h('span', { class: 'badge warn' }, `在外子会社：${cur()}で収集し期末レートで換算`) : h('span', { class: 'badge' }, '円')),
    h('h2', { class: 'step-title' }, h('span', { class: 'nav-no' }, String(i + 1)), TABS[i][1]),
    warnBox(CO.tab),
    body(),
    saveBar())
  updateBar()
}
function rerender() { render(); window.renderSidebar?.() }

function warnBox(tab) {
  const ws = (res()?.warnings || []).filter((w) => w.tab === tab)
  if (!ws.length) return null
  return h('div', { class: 'alert alert-warn' }, h('b', null, `確認事項 ${ws.length}件`), h('ul', { style: 'margin:4px 0 0 0;padding-left:18px' },
    ws.map((w) => h('li', null, w.item ? h('a', { onclick: () => window.scrollToRow?.('it-' + w.item) }, w.text) : w.text))))
}

let barEl = null
function saveBar() {
  barEl = h('div', { class: 'save-bar' },
    h('button', { class: 'btn btn-primary', onclick: save }, '保存して再計算'),
    h('button', { class: 'btn', onclick: async () => { if (!(await ask('保存していない変更を破棄しますか？', { ok: '破棄する', danger: true }))) return; invalidateCompany(); await companyPage(MAIN, CO.code, CO.tab, CO.year) } }, '変更を破棄'),
    h('span', { class: 'dirty', id: 'dirty' }),
    h('span', { class: 'spacer' }),
    (() => { const i = TABS.findIndex(([k]) => k === CO.tab); return i < TABS.length - 1 ? h('a', { class: 'btn', href: `#/co/${CO.code}/${TABS[i + 1][0]}?y=${CO.year}` }, `次へ：${TABS[i + 1][1]} →`) : null })())
  return barEl
}
function updateBar() { const d = document.getElementById('dirty'); if (d) d.textContent = CO.dirty ? `保存していない変更があります（${CO.changed.size}か所）` : '' }

async function save() {
  try {
    await api.put(`/api/cy/${CO.code}/${CO.year}`, { ...CO.data, _changed: [...CO.changed] })
  } catch (e) { say('保存できませんでした：' + e.message); return }
  CO.dirty = false; CO.changed = new Set()
  CO.data = await api.get(`/api/cy/${CO.code}/${CO.year}`)
  await loadState(); await loadCalc()
  toast('保存して再計算しました')
  rerender()
}

// ---- ① 基本情報・収集パッケージ ---------------------------------------------------------------
function basicTab() {
  const d = CO.data
  d.fx = d.fx || {}
  const docs = (S.state.docs || []).filter((x) => x.code === CO.code && x.year === CO.year && x.kind === 'package')
  const fileIn = h('input', { type: 'file', accept: '.xlsx', style: 'display:none', onchange: (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) uploadPackage(f) } })
  return h('div', { class: 'stack' },
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h3', null, '基本情報'),
        h('div', { class: 'form-grid' },
          h('div', null, '期末日'), textIn(d, 'fy_end', 'fy_end', { type: 'date' }),
          h('div', null, '通貨'), h('div', null, h('b', null, cur()), h('span', { class: 'small muted' }, '　（会社の通貨は設定で変更）')),
          foreign() ? [h('div', null, `期末レート（1${cur()}あたり円）`), h('div', { class: 'row' }, numIn(d.fx, 'rate', 'fx.rate', { fc: true }), src('fx.rate'), node(`${P()}:fx`) ? V(`${P()}:fx`) : null),
            h('div', null, 'レートの根拠'), textIn(d.fx, 'basis', 'fx.basis', { placeholder: '例：期末日の為替相場（TTM）' }),
            h('div', null, `期中平均レート（利息の換算）`), h('div', { class: 'row' }, numIn(d.fx, 'avg', 'fx.avg', { fc: true }), src('fx.avg'), node(`${P()}:fxavg`) ? V(`${P()}:fxavg`) : null),
            h('div', null, '期中平均レートの根拠'), textIn(d.fx, 'avg_basis', 'fx.avg_basis', { placeholder: '例：期中平均相場（各月末TTMの平均）' })] : null),
        foreign() ? h('div', { class: 'small sub', style: 'margin-top:8px' }, `この会社の金額はすべて ${cur()} で入力・収集します。注記には「${cur()}の金額 × 期末レート」で円に換算した額を集計します（計算の確認欄で換算の式を確かめられます）。`) : null),
      h('div', { class: 'card' }, h('h3', null, '収集パッケージ（子会社に配る Excel）'),
        h('ol', { class: 'small', style: 'line-height:1.9;margin:0 0 8px;padding-left:18px' },
          h('li', null, '「出力」で Excel を作り、子会社に送ります（科目・区分は▼で選ぶ様式）。'),
          h('li', null, '記入済みの Excel を「取り込む」で読み込みます。反映する前に、エラーと増減を確かめられます。'),
          h('li', null, '取り込んだ値には「Excel ○行」の出典が付き、原本（ハッシュ値で書換えを確認）までたどれます。')),
        h('div', { class: 'row' },
          dl(`/api/package/${CO.code}/${CO.year}.xlsx`, '出力（今の入力内容）', { class: 'btn' }),
          dl(`/api/package/${CO.code}/${CO.year}.xlsx?blank=true`, '出力（行だけ・金額は空欄）'),
          h('button', { class: 'btn btn-primary', onclick: () => fileIn.click() }, '記入済みを取り込む'), fileIn),
        h('div', { class: 'small muted', style: 'margin-top:6px' }, 'アプリに直接入力する場合は、左の ③〜⑥ の画面で明細を入力してください。'))),
    h('div', { class: 'card' }, h('h3', null, `取り込んだ収集パッケージ（${docs.length}件）`),
      docs.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['番号', 'ファイル', '取込み日時', 'ハッシュ値（SHA-256）', '反映', ''].map((t) => h('th', null, t)))),
        h('tbody', null, docs.slice().reverse().map((x) => h('tr', null, h('td', null, x.id), h('td', null, x.filename), h('td', { class: 'small' }, x.uploaded_at),
          h('td', { class: 'small muted' }, x.sha256.slice(0, 16) + '…'),
          h('td', null, d.status?.package === x.id ? h('span', { class: 'badge ok' }, '反映中') : ''),
          h('td', null, dl(`/api/docs/${x.id}/file`, '原本', { class: 'btn btn-sm' }), ' ',
            h('button', { class: 'btn btn-sm', onclick: async () => { const r = await api.get(`/api/docs/${x.id}/verify`); toast(r.ok ? 'ハッシュ値が取込み時と一致しました（書換えなし）' : 'ハッシュ値が一致しません！', 3500) } }, '書換えの確認')))))) :
        h('div', { class: 'small muted' }, 'まだありません')),
    foreign() ? null : fxRatesCard(d),
    h('div', { class: 'card' }, h('h3', null, '定性情報（収集パッケージの回答）'),
      h('div', { class: 'form-grid', style: 'grid-template-columns: 300px 1fr;max-width:none' }, S.meta.qual.map(([k, q]) => {
        d.qual = d.qual || {}
        return [h('div', { class: 'small' }, q), h('textarea', { rows: 2, style: 'max-width:none', onchange: (e) => { d.qual[k] = e.target.value; mark('qual.' + k) } }, d.qual[k] || '')]
      }))))
}

async function uploadPackage(file) {
  let r
  try { r = await api.upload(`/api/package/upload?code=${CO.code}&year=${CO.year}`, file) } catch (e) { say(e.message); return }
  const body = h('div', { class: 'stack' },
    h('div', null, `会社 ${r.code}・${r.year === 'cur' ? '当期' : '前期'}・通貨 ${r.currency}${r.currency !== 'JPY' ? `・期末レート ${r.fx?.rate ?? '空欄'}` : ''}　明細 ${r.count}行・返済予定表 ${r.cf}行`),
    r.errors.length ? h('div', { class: 'alert alert-err' }, h('b', null, `エラー ${r.errors.length}件（該当の行は取り込まれません）`), h('ul', null, r.errors.map((e) => h('li', null, e)))) : h('div', { class: 'alert alert-ok' }, 'エラーはありません'),
    r.warnings.length ? h('div', { class: 'alert alert-warn' }, h('ul', null, r.warnings.map((e) => h('li', null, e)))) : null,
    h('div', { class: 'grid2' },
      h('div', null, h('b', null, `新しい行（${r.diff.added.length}）`), h('div', { class: 'small' }, r.diff.added.join('、') || 'なし')),
      h('div', null, h('b', null, `なくなる行（${r.diff.removed.length}）`), h('div', { class: 'small red' }, r.diff.removed.join('、') || 'なし')),
      h('div', null, h('b', null, `金額などが変わる行（${r.diff.changed.length}）`), h('div', { class: 'small' }, r.diff.changed.join('、') || 'なし'))),
    h('div', { class: 'alert alert-info' }, '反映すると、この会社・年度の明細・試算表・割引率・定性情報は、収集パッケージの内容に置き換わります。'))
  const m = modal('収集パッケージの取込み（反映前の確認）', body)
  const blocked = r.errors.some((e) => e.startsWith('このファイルは') || e.startsWith('会社コード'))
  body.append(h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', disabled: blocked, onclick: async () => {
      if (r.errors.length && !(await ask(`エラーが ${r.errors.length}件 あります。エラーの行・値は取り込まれず、今の明細はこのファイルの内容に置き換わります。反映しますか？`, { ok: '反映する' }))) return
      await api.post(`/api/docs/${r.doc}/apply`); m.close(); invalidateCompany(); await loadState(); await loadCalc(); toast('取り込んで再計算しました')
      await companyPage(MAIN, CO.code, CO.tab, CO.year); window.renderSidebar?.()
    } }, '反映する'),
    h('button', { class: 'btn', onclick: () => m.close() }, '反映しない'),
    blocked ? h('span', { class: 'red small' }, '会社・年度が違うため反映できません') : null))
}

// ---- ② 試算表 -------------------------------------------------------------------------
function tbTab() {
  const d = CO.data
  d.tb = d.tb || {}
  return h('div', { class: 'stack' },
    h('div', { class: 'small sub' }, `貸借対照表の残高（${cur()}）を入力し、明細の計上額の合計と照合します。差がある科目は確認事項に出ます。`),
    h('table', { class: 'tbl', style: 'max-width:900px' }, h('thead', null, h('tr', null, ['科目', `試算表残高（${cur()}）`, '出典', '明細の合計', '差（明細 − 試算表）'].map((t) => h('th', null, t)))),
      h('tbody', null, S.meta.tb_keys.map(([k, l]) => {
        const sum = k === 'afs_reserve' ? `${P()}:afs:diff` : `${P()}:acct:${k}:book`
        const diff = `${P()}:acct:${k}:tbdiff`
        return h('tr', { 'data-row': 'tb-' + k }, h('td', null, l), h('td', { class: 'edit-num' }, numIn(d.tb, k, `tb.${k}`)), h('td', null, src(`tb.${k}`)),
          node(sum) ? VC(sum, fmtNode(node(sum))) : h('td'),
          k === 'afs_reserve' ? (node(sum) && node(`${P()}:tb:afs_reserve`) ? h('td', { class: 'num' }, fmtNode({ value: node(sum).value - node(`${P()}:tb:afs_reserve`).value, unit: node(sum).unit })) : h('td')) :
            node(diff) ? VC(diff, h('span', { class: Math.abs(node(diff).value) > 0.005 ? 'red' : 'green' }, fmtNode(node(diff)))) : h('td'))
      }))))
}

// ---- ③〜⑥ 明細 -------------------------------------------------------------------------
const HOLD = () => Object.entries(S.meta.holdings)
const SECT = () => Object.entries(S.meta.sec_types)
const METH = () => Object.entries(S.meta.fv_methods).map(([k, v]) => [k, v.replace(/（.*$/, '')])

function newItem(group) {
  const acc = S.meta.accounts.filter((a) => a.group === group)
  const a = acc.find((x) => !x.short) || acc[0]
  return { id: '', account: a.key, name: '', holding: a.key === 'securities' ? 'afs' : null, sec_type: a.key === 'securities' ? 'stock' : null,
    book: null, fv: null, cost: null, redemption: null, fv_method: null, level: null, level_reason: '', unobservable: false,
    dr: null, dr_basis: '', maturity: null, terms: null, cf: [], ic: '', memo: '' }
}

function calcCells(it) {
  const r = res()?.items?.[it.id]
  if (!r) return [h('td', { class: 'small muted', colspan: 3 }, '保存すると計算します')]
  if (r.measure === 'omit') return [h('td', { class: 'small muted', colspan: 3 }, '時価の注記を省略（短期）')]
  if (r.measure === 'nomkt') return [h('td', { class: 'small muted', colspan: 3 }, '市場価格のない株式等')]
  const fv = r.node.fv
  return [VC(fv, yen(node(fv)?.value)), VC(r.node.diff, yen(node(r.node.diff)?.value)),
    h('td', { style: 'text-align:center' }, h('span', { class: 'badge' + (r.level === 3 ? ' warn' : ''), title: r.level_override ? `自動判定はレベル${r.level_guess}` : '自動判定' }, `L${r.level}${r.level_override ? '＊' : ''}`))]
}

function itemsTab(group) {
  const d = CO.data
  d.items = d.items || []
  const acc = ACC()
  const accOpts = S.meta.accounts.filter((a) => a.group === group).map((a) => [a.key, a.label])
  const items = d.items.filter((it) => acc[it.account]?.group === group)
  const codes = S.state.companies.map((c) => c.code).filter((c) => c !== CO.code)
  const r = res()?.items || {}
  const head = ['', group === 'sec' ? null : '科目', '銘柄・相手先・内容', group === 'sec' ? '保有区分' : null, group === 'sec' ? '種類' : null,
    group === 'deriv' ? `時価＝計上額（${cur()}）` : `計上額（${cur()}）`, group === 'sec' ? `取得原価（${cur()}）` : null,
    group === 'deriv' ? null : `時価（${cur()}・入力）`, '時価の算定方法', 'レベル', group === 'deriv' ? null : '最終期日',
    group === 'recv' || group === 'debt' ? 'グループ内の相手先' : null, group === 'recv' || group === 'debt' ? '借入先・貸付先（支店）' : null, '時価（円）', '差額（円）', '判定', ''].filter((x) => x !== null)
  const rows = items.map((it, n) => {
    const a = acc[it.account]
    const rr = r[it.id]
    const meas = rr?.measure
    const dis = meas === 'omit' || meas === 'nomkt'
    const fvDisabled = dis || ['dcf', 'book'].includes(it.fv_method || rr?.method) || (group === 'sec' && it.holding === 'afs' && !it.fv)
    return h('tr', { 'data-row': 'it-' + it.id },
      h('td', { class: 'small muted' }, n + 1),
      group === 'sec' ? null : h('td', null, selIn(it, 'account', `items.${it.id}.account`, accOpts, { rerender: true })),
      h('td', null, textIn(it, 'name', `items.${it.id}.name`), it.ic ? h('span', { class: 'badge', title: 'グループ内取引（連結で消去）' }, `グループ内：${it.ic}`) : null,
        icur(it) !== cur() ? h('span', { class: 'badge warn', title: '外貨建て：金額はこの通貨（期末レートで円に換算）' }, icur(it)) : null),
      group === 'sec' ? h('td', null, selIn(it, 'holding', `items.${it.id}.holding`, HOLD(), { rerender: true })) : null,
      group === 'sec' ? h('td', null, selIn(it, 'sec_type', `items.${it.id}.sec_type`, SECT())) : null,
      h('td', { class: 'edit-num' }, h('div', { class: 'row', style: 'gap:2px;flex-wrap:nowrap' }, numIn(it, 'book', `items.${it.id}.book`), src(`items.${it.id}.book`))),
      group === 'sec' ? h('td', { class: 'edit-num' }, it.holding === 'afs' ? h('div', { class: 'row', style: 'gap:2px;flex-wrap:nowrap' }, numIn(it, 'cost', `items.${it.id}.cost`), src(`items.${it.id}.cost`)) : h('span', { class: 'small muted' }, '—')) : null,
      group === 'deriv' ? null : h('td', { class: 'edit-num' }, h('div', { class: 'row', style: 'gap:2px;flex-wrap:nowrap' }, numIn(it, 'fv', `items.${it.id}.fv`, { disabled: fvDisabled && !(group === 'sec' && it.holding === 'afs'), placeholder: fvDisabled ? (rr?.method === 'dcf' ? '割引計算' : '計上額') : '' }), src(`items.${it.id}.fv`))),
      h('td', null, selIn(it, 'fv_method', `items.${it.id}.fv_method`, [['', dis ? '—' : `既定（${(S.meta.fv_methods[rr?.method] || '').replace(/（.*$/, '') || '保存後に表示'}）`], ...METH()], { disabled: dis, rerender: true })),
      h('td', null, selIn(it, 'level', `items.${it.id}.level`, [['', `自動${rr?.level_guess ? '（L' + rr.level_guess + '）' : ''}`], [1, 'レベル1'], [2, 'レベル2'], [3, 'レベル3']], { disabled: dis, number: true })),
      group === 'deriv' ? null : h('td', null, textIn(it, 'maturity', `items.${it.id}.maturity`, { type: 'date' })),
      group === 'recv' || group === 'debt' ? h('td', null, selIn(it, 'ic', `items.${it.id}.ic`, [['', '—（外部）'], ...codes.map((c) => [c, `${c} ${companyName(c)}`])])) : null,
      group === 'recv' || group === 'debt' ? h('td', null, LOAN_ACCTS.includes(it.account) ? [textIn(it, 'lender', `items.${it.id}.lender`, { placeholder: '借入先・貸付先' }), textIn(it, 'branch', `items.${it.id}.branch`, { placeholder: '支店', style: 'margin-top:2px' })] : h('span', { class: 'small muted' }, '—')) : null,
      ...calcCells(it),
      h('td', { class: 'nowrap' }, h('button', { class: 'btn btn-sm', onclick: () => detail(it) }, '詳細'), ' ',
        h('button', { class: 'btn btn-sm btn-danger', title: '行を削除', onclick: async () => { if (!(await ask(`「${it.name || a?.label}」を削除しますか？`, { ok: '削除する', danger: true }))) return; d.items.splice(d.items.indexOf(it), 1); mark(`items.${it.id}`); render() } }, '×')))
  })
  const sums = Object.fromEntries(S.meta.accounts.filter((a) => a.group === group).map((a) => [a.key, `${P()}:acct:${a.key}:book`]))
  return h('div', { class: 'stack' },
    h('div', { class: 'small sub' }, {
      sec: '銘柄ごとに入力します。その他有価証券は時価で計上（計上額＝時価）、満期保有目的の債券・関連会社株式は時価を注記します。市場価格のない株式等は時価の注記から除き、別に記載します。',
      recv: '現金及び預金・受取手形及び売掛金は短期のため時価の注記を省略し、償還予定額だけに使います。長期貸付金・差入保証金は、既定では割引計算で時価を求めます（返済予定表または返済条件と最終期日が必要。「詳細」で入力）。',
      debt: '支払手形及び買掛金・短期借入金は時価の注記を省略します。社債・長期借入金・リース債務は、既定では割引計算で時価を求めます。変動金利の借入は算定方法「帳簿価額」を選べます。',
      deriv: 'デリバティブは時価で計上します。資産はプラス、負債はマイナス（△）で入力してください（注記では純額で表示）。',
    }[group]),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl edit-tbl' }, h('thead', null, h('tr', null, head.map((t) => h('th', null, t)))), h('tbody', null, rows))),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => { const it = newItem(group); it.id = 'n' + Math.random().toString(16).slice(2, 10); d.items.push(it); mark(`items.${it.id}`); render() } }, '＋ 行を追加'),
      h('span', { class: 'small muted' }, '「詳細」で取得原価・償還予定額・割引率・返済条件・返済予定表・レベルの理由などを入力します。')),
    h('div', { class: 'small' }, '科目ごとの明細の合計（現地通貨）：', Object.entries(sums).filter(([, id]) => node(id)).map(([k, id]) => h('span', { style: 'margin-right:14px' }, `${acc[k].label} `, V(id)))))
}

// 返済予定表の行を削除：後ろの行の出典（items.X.cf.<番号>.*）を1つずつ前に詰める
function removeCf(it, k) {
  CO.data.src = CO.data.src || {}
  const src = CO.data.src
  const pre = `items.${it.id}.cf.`
  const moved = {}
  for (const [path, s] of Object.entries(src)) {
    if (!path.startsWith(pre)) continue
    const [n, ...rest] = path.slice(pre.length).split('.')
    delete src[path]
    const idx = Number(n)
    if (idx < k) moved[path] = s
    else if (idx > k) moved[`${pre}${idx - 1}.${rest.join('.')}`] = s
  }
  Object.assign(src, moved)
  it.cf.splice(k, 1)
}

// ---- 明細の詳細（モーダル） ----------------------------------------------------------------
function detail(it) {
  const acc = ACC()
  const a = acc[it.account]
  const rr = res()?.items?.[it.id]
  const p = (k) => `items.${it.id}.${k}`
  it.cf = it.cf || []
  const termsSel = h('select', { onchange: (e) => { it.terms = e.target.value ? { method: e.target.value, rate: it.terms?.rate ?? 0, freq: it.terms?.freq ?? (e.target.value === 'bullet' ? 12 : 6) } : null; mark(p('terms')); draw() } },
    [['', 'なし'], ['equal', '元金均等'], ['bullet', '満期一括'], ['annuity', '元利均等']].map(([v, l]) => h('option', { value: v, selected: (it.terms?.method || '') === v }, l)))
  const body = h('div')
  function cfTable() {
    return h('div', null, h('h3', null, `返済予定表（期末日より後の各回・${cur()}）`),
      h('div', { class: 'small sub' }, '入力があればこの表で割引計算・期日区分をします。空欄なら返済条件（返済方法・契約利率・間隔）と最終期日から各回を作ります。'),
      h('table', { class: 'tbl edit-tbl', style: 'max-width:640px' }, h('thead', null, h('tr', null, ['支払日', '元本', '利息', '出典', ''].map((t) => h('th', null, t)))),
        h('tbody', null, it.cf.map((r, k) => h('tr', null, h('td', null, textIn(r, 'date', p(`cf.${k}.date`), { type: 'date' })), h('td', null, numIn(r, 'principal', p(`cf.${k}.principal`))),
          h('td', null, numIn(r, 'interest', p(`cf.${k}.interest`))), h('td', null, src(p(`cf.${k}.principal`))),
          h('td', null, h('button', { class: 'btn btn-sm', onclick: () => { removeCf(it, k); mark(p('cf')); draw() } }, '×')))))),
      h('div', { class: 'row', style: 'margin-top:4px' }, h('button', { class: 'btn btn-sm', onclick: () => { it.cf.push({ date: null, principal: null, interest: null }); mark(p('cf')); draw() } }, '＋ 行を追加'),
        it.cf.length ? h('button', { class: 'btn btn-sm', onclick: async () => { if (await ask('返済予定表をすべて消し、返済条件から作る方法に戻しますか？', { ok: 'すべて消す', danger: true })) { it.cf = []; mark(p('cf')); draw() } } }, 'すべて消す') : null))
  }
  function draw() {
    const isSec = it.account === 'securities'
    body.replaceChildren(
      h('div', { class: 'det-grid' },
        h('div', null, '科目'), h('div', null, a?.label),
        h('div', null, '銘柄・相手先・内容'), textIn(it, 'name', p('name')),
        isSec ? [h('div', null, '保有区分'), selIn(it, 'holding', p('holding'), HOLD()), h('div', null, '種類'), selIn(it, 'sec_type', p('sec_type'), SECT())] : null,
        h('div', null, `計上額（${icur(it)}）`), h('div', { class: 'row' }, numIn(it, 'book', p('book')), src(p('book'))),
        h('div', null, `時価（${icur(it)}・入力）`), h('div', { class: 'row' }, numIn(it, 'fv', p('fv')), src(p('fv'))),
        isSec ? [h('div', null, `取得原価（${cur()}）`), h('div', { class: 'row' }, numIn(it, 'cost', p('cost')), src(p('cost')))] : null,
        h('div', null, `償還・返済予定額（${icur(it)}）`), h('div', { class: 'row' }, numIn(it, 'redemption', p('redemption'), { placeholder: '計上額と異なる場合のみ' }), src(p('redemption'))),
        h('div', null, '時価の算定方法'), selIn(it, 'fv_method', p('fv_method'), [['', `既定（${(S.meta.fv_methods[rr?.method] || '—').replace(/（.*$/, '')}）`], ...METH()]),
        h('div', null, 'レベル'), selIn(it, 'level', p('level'), [['', `自動判定${rr?.level_guess ? '（レベル' + rr.level_guess + '）' : ''}`], [1, 'レベル1'], [2, 'レベル2'], [3, 'レベル3']], { number: true }),
        h('div', null, '重要な観察できないインプット'), h('label', null, h('input', { type: 'checkbox', checked: it.unobservable, onchange: (e) => { it.unobservable = e.target.checked; mark(p('unobservable')) } }), ' 使っている（レベル3の判定）'),
        h('div', null, 'レベルの理由・インプット'), h('textarea', { rows: 2, onchange: (e) => { it.level_reason = e.target.value; mark(p('level_reason')) } }, it.level_reason || ''),
        h('div', null, '割引率（この行だけ）'), h('div', { class: 'row' }, pctIn(it, 'dr', p('dr')), src(p('dr')), h('span', { class: 'small muted' }, '空欄なら科目の既定値')),
        h('div', null, '割引率の根拠'), textIn(it, 'dr_basis', p('dr_basis'), { placeholder: '例：同様の新規借入を行った場合に想定される利率' }),
        h('div', null, '最終期日'), textIn(it, 'maturity', p('maturity'), { type: 'date' }),
        h('div', null, '返済方法'), termsSel,
        it.terms ? [h('div', null, '契約利率'), h('div', { class: 'row' }, pctIn(it.terms, 'rate', p('terms.rate')), src(p('terms.rate'))),
          h('div', null, '返済・利払の間隔（月）'), h('input', { type: 'number', min: 1, max: 12, value: it.terms.freq || 6, onchange: (e) => { const v = Math.trunc(Number(e.target.value)); it.terms.freq = v >= 1 && v <= 12 ? v : 6; e.target.value = it.terms.freq; mark(p('terms.freq')) } }),
          h('div', null, '利息の前払い（前取り）'), h('label', null, h('input', { type: 'checkbox', checked: !!it.terms.prepay, onchange: (e) => { it.terms.prepay = e.target.checked; mark(p('terms.prepay')) } }), ' 各約定日に次の期間の利息を支払う')] : null,
        h('div', null, 'グループ内の相手先'), selIn(it, 'ic', p('ic'), [['', '—（外部）'], ...S.state.companies.filter((c) => c.code !== CO.code).map((c) => [c.code, `${c.code} ${c.name}`])]),
        h('div', null, '備考'), textIn(it, 'memo', p('memo')),
        LOAN_ACCTS.includes(it.account) ? [
          h('div', null, '借入先・貸付先'), textIn(it, 'lender', p('lender'), { placeholder: '例：A銀行（グループ会社は上の相手先で指定）' }),
          h('div', null, '支店'), textIn(it, 'branch', p('branch'), { placeholder: '例：本店営業部' }),
          h('div', null, '実行日（借入・貸付・発行日）'), h('div', { class: 'row' }, textIn(it, 'start', p('start'), { type: 'date' }), src(p('start'))),
          h('div', null, '利払・返済の基準日'), h('div', { class: 'row' }, textIn(it, 'anchor', p('anchor'), { type: 'date' }), src(p('anchor')), h('span', { class: 'small muted' }, '約定の支払日のどれか1つ（空欄は期末日を起点）')),
          h('div', null, '担保'), textIn(it, 'collateral', p('collateral'), { placeholder: '例：無担保・不動産' }),
          foreign() ? null : [h('div', null, '通貨（外貨建て）'), h('div', { class: 'row' }, textIn(it, 'currency', p('currency'), { placeholder: '円は空欄。例：USD', style: 'max-width:110px' }),
            h('span', { class: 'small muted' }, '外貨建てなら、金額はその通貨で入力（期末レート・利払日のレートは基本情報の「為替レート」）'))],
          h('div', null, `当期の${ACC()[it.account]?.side === 'asset' ? '受取' : '支払'}利息（実際・元帳・${cur()}）`), h('div', { class: 'row' }, numIn(it, 'yint_actual', p('yint_actual'), { placeholder: '元帳の額', fc: foreign() }), src(p('yint_actual')),
            h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: !!it.yint_override, onchange: (e) => { it.yint_override = e.target.checked; mark(p('yint_override')) } }), ' 手入力を優先（自動計算を修正）')),
          h('div', null, `期末の未収・未払（前受・前払）利息（実際・${cur()}）`), h('div', { class: 'row' }, numIn(it, 'acc_actual', p('acc_actual'), { placeholder: '元帳の額', fc: foreign() }), src(p('acc_actual')),
            h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: !!it.acc_override, onchange: (e) => { it.acc_override = e.target.checked; mark(p('acc_override')) } }), ' 手入力を優先（自動計算を修正）'))] : null),
      rr?.level_steps ? h('div', null, h('h3', null, 'レベルの判定の記録'), h('ul', { class: 'steps' }, rr.level_steps.map(([c, yes]) => h('li', { class: yes ? 'yes' : 'no' }, h('span', { class: 'rule' }, yes ? '該当する' : '該当しない'), '　', c)),
        h('li', { class: 'yes' }, h('span', { class: 'rule' }, `自動判定：レベル${rr.level_guess}`), rr.level_override ? `　→ 入力によりレベル${rr.level}（理由：${it.level_reason || '空欄'}）` : ''))) : null,
      a?.short || it.holding === 'no_market' ? null : cfTable(),
      h('div', { class: 'small muted', style: 'margin-top:8px' }, '変更は「閉じる」で一覧に戻り、「保存して再計算」で保存されます。'))
  }
  draw()
  modal(`明細の詳細：${it.name || a?.label}`, body, () => render())
}

// ---- ⑦ 割引計算 ------------------------------------------------------------------------
function dcfTab() {
  const d = CO.data
  d.dr = d.dr || {}
  const r = res()?.items || {}
  const acc = ACC()
  const dcfItems = (d.items || []).filter((it) => r[it.id]?.method === 'dcf')
  const accs = S.meta.accounts.filter((a) => !a.short && !['securities', 'derivatives'].includes(a.key))
  return h('div', { class: 'stack' },
    h('div', { class: 'card soft' }, h('b', null, '計算のしかた'),
      h('div', { class: 'small', style: 'line-height:1.9' },
        '時価 ＝ Σ（各回の元利金 × 割引係数）、割引係数 ＝ 1 ÷（1 ＋ 割引率）', h('sup', null, '年数'), '、年数 ＝（支払日 − 期末日）の日数 ÷ ', S.state.group.days_basis || 365, '（年複利）。',
        h('br'), '返済予定表がない行は、返済条件から各回を作ります：元金均等なら 元本 ＝ 計上額 ÷ 回数、利息 ＝ 期首元本 × 契約利率 × 間隔（月）÷ 12。',
        foreign() ? h('span', null, h('br'), `外貨（${cur()}）で割り引いたあと、期末レートで円に換算します。`) : null)),
    h('div', { class: 'card' }, h('h3', null, '科目ごとの既定の割引率'),
      h('table', { class: 'tbl edit-tbl', style: 'max-width:980px' }, h('thead', null, h('tr', null, ['科目', '割引率', '出典', '割引率の根拠（評価技法の説明の文例に使います）'].map((t) => h('th', null, t)))),
        h('tbody', null, accs.map((a) => { d.dr[a.key] = d.dr[a.key] || {}; return h('tr', null, h('td', null, a.label), h('td', null, pctIn(d.dr[a.key], 'rate', `dr.${a.key}.rate`)), h('td', null, src(`dr.${a.key}.rate`)), h('td', null, textIn(d.dr[a.key], 'basis', `dr.${a.key}.basis`, { style: 'width:100%' }))) })))),
    dcfItems.length ? dcfItems.map((it) => dcfBlock(it, r[it.id], acc)) : h('div', { class: 'alert alert-info' }, '割引計算で時価を求める明細はありません（保存すると表示されます）。'))
}
function dcfBlock(it, rr, acc) {
  const I = `${P()}:it:${it.id}`
  const dr = node(`${I}:dr`) ? `${I}:dr` : `${P()}:dr:${it.account}`
  const t = rr.terms
  return h('div', { class: 'card', id: 'dcf-' + it.id },
    h('div', { class: 'row' }, h('h3', { style: 'margin:0' }, `${acc[it.account].label}：${it.name}`), h('span', { class: 'spacer' }),
      '割引率 ', V(dr), '　時価 ', V(`${I}:fv`), node(`${I}:fv_j`) ? ['　円換算 ', V(`${I}:fv_j`)] : null),
    h('div', { class: 'small muted' }, rr.sched.length && rr.sched[0].gen ? `返済予定表の入力がないため、返済条件（${({ equal: '元金均等', bullet: '満期一括', annuity: '元利均等' })[t?.method] || '—'}${t?.prepay ? '・利息は前払い' : ''}・契約利率 ${pct(t?.rate || 0, 3)}・${t?.freq}か月ごと・最終期日 ${it.maturity}）から各回を作成しました。` : '返済予定表の入力（各回の元本・利息）を使っています。'),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, ['回', '支払日', '元本', '利息', '元利金', '日数', '年数', '割引係数', '現在価値'].map((x) => h('th', null, x)))),
      h('tbody', null, rr.sched.map((s) => {
        const C = `${I}:cf:${s.k}`
        return h('tr', null, h('td', null, s.k + 1), h('td', null, s.date), VC(`${C}:p`, num2(node(`${C}:p`)?.value)), VC(`${C}:i`, num2(node(`${C}:i`)?.value)), VC(`${C}:amt`, num2(node(`${C}:amt`)?.value)),
          VC(`${C}:days`, node(`${C}:days`)?.value), VC(`${C}:t`, Number(node(`${C}:t`)?.value).toFixed(4)), VC(`${C}:df`, Number(node(`${C}:df`)?.value).toFixed(6)), VC(`${C}:pv`, num2(node(`${C}:pv`)?.value)))
      }), h('tr', { class: 'total' }, h('td', { colspan: 2 }, '合計'), h('td', { class: 'num' }, num2(rr.sched.reduce((s, x) => s + (node(`${I}:cf:${x.k}:p`)?.value || 0), 0))),
        h('td'), h('td'), h('td'), h('td'), h('td'), VC(`${I}:fv`, num2(node(`${I}:fv`)?.value)))))))
}

// ---- ⑧ 計算結果・照合 --------------------------------------------------------------------
function resultTab() {
  const r = res()
  if (!r) return h('div', { class: 'alert alert-info' }, '計算結果がありません')
  const acc = ACC()
  const d = CO.data
  const tabName = Object.fromEntries(TABS)
  return h('div', { class: 'stack' },
    h('h3', null, `確認事項（${r.warnings.length}件）`),
    r.warnings.length ? h('table', { class: 'tbl' }, h('tbody', null, r.warnings.map((w) => h('tr', { class: 'vcell', onclick: () => { go(`#/co/${CO.code}/${w.tab}?y=${CO.year}`); if (w.item) setTimeout(() => window.scrollToRow?.('it-' + w.item), 400) } },
      h('td', { class: 'nowrap small' }, tabName[w.tab] || ''), h('td', null, w.text))))) : h('div', { class: 'alert alert-ok' }, '確認事項はありません'),
    h('h3', null, '明細ごとの結果（円換算後）'),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, ['科目', '銘柄・相手先', '区分', '算定方法', 'レベル', '計上額（円）', '時価（円）', '差額（円）', '期日区分', 'グループ内'].map((x) => h('th', null, x)))),
      h('tbody', null, (d.items || []).map((it) => {
        const x = r.items[it.id]
        if (!x) return null
        return h('tr', null, h('td', { class: 'small' }, acc[it.account]?.label), h('td', null, it.name), h('td', { class: 'small' }, S.meta.measures[x.measure]),
          h('td', { class: 'small' }, (S.meta.fv_methods[x.method] || '—').replace(/（.*$/, '')), h('td', null, x.level ? `L${x.level}` : '—'),
          VC(x.node.book, yen(node(x.node.book)?.value)), x.node.fv ? VC(x.node.fv, yen(node(x.node.fv)?.value)) : h('td'), x.node.diff ? VC(x.node.diff, yen(node(x.node.diff)?.value)) : h('td'),
          h('td', { class: 'small' }, Object.keys(x.node.buckets || {}).map((b) => h('span', { style: 'margin-right:6px' }, V(x.node.buckets[b], (S.meta.buckets[acc[it.account].bucket] || []).find((z) => z[0] === b)?.[1])))),
          h('td', null, x.ic ? h('span', { class: 'badge' }, x.ic) : ''))
      })))))
}

// ---- 国内会社の外貨建ての明細：為替レート（期末日・利払日） --------------------------------------------
function fxRatesCard(d) {
  d.fx_rates = d.fx_rates || []
  const needed = res()?.fx_needed || []
  const has = (c, x) => d.fx_rates.some((e) => (e.currency || '').toUpperCase() === c && e.date === x && e.rate !== null && e.rate !== undefined && e.rate !== '')
  const missing = needed.filter((n) => !has(n.currency, n.date))
  if (!d.fx_rates.length && !needed.length && !(d.items || []).some((it) => (it.currency || '').trim() && (it.currency || '').toUpperCase() !== 'JPY')) return null
  const body = h('tbody', null, d.fx_rates.map((e, k) => h('tr', null,
    h('td', null, textIn(e, 'currency', `fx_rates.${k}.currency`, { style: 'max-width:80px' })), h('td', null, textIn(e, 'date', `fx_rates.${k}.date`, { type: 'date' })),
    h('td', { class: 'edit-num' }, h('div', { class: 'row', style: 'flex-wrap:nowrap;gap:2px' }, numIn(e, 'rate', `fx_rates.${(e.currency || '').toUpperCase()}.${e.date}`, { fc: true }), src(`fx_rates.${(e.currency || '').toUpperCase()}.${e.date}`))),
    h('td', null, textIn(e, 'basis', `fx_rates.${k}.basis`)),
    h('td', null, h('button', { class: 'btn btn-sm', onclick: () => { d.fx_rates.splice(k, 1); mark('fx_rates'); render() } }, '×')))))
  return h('div', { class: 'card' }, h('h3', null, '為替レート（外貨建ての借入金・貸付金）'),
    h('div', { class: 'small sub' }, '外貨建ての明細は、残高・未収未払利息を期末日のレート、当期の利息を利払日のレートで円に換算します（期末日までの経過分は期末レート）。'),
    missing.length ? h('div', { class: 'alert alert-warn' }, `未入力のレート：${missing.map((n) => `${n.currency} ${n.date}`).join('、')}`,
      h('button', { class: 'btn btn-sm', style: 'margin-left:8px', onclick: () => { missing.forEach((n) => d.fx_rates.push({ currency: n.currency, date: n.date, rate: null, basis: n.date === d.fy_end ? '期末日の為替相場（TTM）' : '利払日の為替相場（TTM）' })); mark('fx_rates'); render() } }, '行を追加')) : null,
    h('table', { class: 'tbl edit-tbl', style: 'max-width:820px' }, h('thead', null, h('tr', null, ['通貨', '日付', 'レート（1通貨あたり円）', '根拠', ''].map((t) => h('th', null, t)))), body),
    h('button', { class: 'btn btn-sm', style: 'margin-top:6px', onclick: () => { d.fx_rates.push({ currency: 'USD', date: d.fy_end, rate: null, basis: '' }); mark('fx_rates'); render() } }, '＋ 行を追加'))
}
