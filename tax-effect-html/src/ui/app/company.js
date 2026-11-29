// 会社別の入力画面（申告書の取込み・税率・一時差異・欠損金・損益・会社区分・回収可能性・計算結果）
import { S, h, api, yen, pct, V, VC, node, srcBadge, seg, toast, parseNum, loadCalc, loadState, yearLabel, modal, STATIC } from '../kit/util.js'
import { openPdf, highlight } from '../kit/panel.js'
import { recDetailTable } from './recview.js'

export const CO = { code: null, data: {}, dirty: {}, tab: 'pdf', year: 'cur', ext: null }
export const TABS = [
  ['pdf', '1. 申告書の取込み'], ['rates', '2. 税率'], ['temp', '3. 一時差異'], ['nol', '4. 繰越欠損金'],
  ['pl', '5. 損益・永久差異'], ['class', '6. 会社区分'], ['recover', '7. 回収可能性'], ['result', '8. 計算結果'],
]
const KIND = { auto: '自動', deductible: '将来減算', taxable: '将来加算', exclude: '対象外' }
const CLASS_LABELS = { 1: '分類1', 2: '分類2', 3: '分類3', 4: '分類4', 5: '分類5' }

let rerender = () => {}
const R = (y) => S.calc?.results?.[CO.code]?.[y]
const nYears = (y) => Math.max(5, Number(CO.data[y]?.recover?.horizon || 5))
const yrs = (y) => [...Array(nYears(y)).keys()]
const P = (y) => `${CO.code}:${y}`
const company = () => S.state.companies.find((c) => c.code === CO.code)
const dirty = (y) => { if (STATIC) return; CO.dirty[y] = true; updateSaveBar() }

function updateSaveBar() {
  const el = document.getElementById('savebar-status')
  if (!el) return
  const d = Object.entries(CO.dirty).filter(([, v]) => v).map(([y]) => ({ cur: '当期', prior: '前期', pp: '前々期' }[y]))
  el.className = d.length ? 'dirty' : 'muted'
  el.textContent = d.length ? `未保存の変更があります（${d.join('・')}）。計算結果は保存後に更新されます` : '保存済み'
}

// 入力欄（数値・文字・選択・チェック）
function num(obj, key, y, opts = {}) {
  const v = obj[key]
  return h('input', {
    class: 'num', value: v === null || v === undefined ? '' : (opts.pct ? +(v * 100).toFixed(6) : yen(v)), placeholder: opts.ph || '',
    style: opts.w ? `width:${opts.w}` : null,
    onchange: (e) => { const n = parseNum(e.target.value); obj[key] = n === null ? (opts.nullable ? null : 0) : (opts.pct ? n / 100 : n); dirty(y); if (opts.re) rerender() },
  })
}
function txt(obj, key, y, opts = {}) {
  return h(opts.area ? 'textarea' : 'input', { type: 'text', value: obj[key] ?? '', placeholder: opts.ph || '', rows: opts.area ? 2 : null, style: opts.w ? `width:${opts.w}` : null, onchange: (e) => { obj[key] = e.target.value; dirty(y) } })
}
function sel(obj, key, y, options, opts = {}) {
  return h('select', { onchange: (e) => { const v = e.target.value; obj[key] = v === '__null' ? null : (opts.int ? Number(v) : v === 'true' ? true : v === 'false' ? false : v); dirty(y); if (opts.re !== false) rerender() } },
    options.map(([v, l]) => h('option', { value: v === null ? '__null' : String(v), selected: String(obj[key] ?? '__null') === String(v === null ? '__null' : v) }, l)))
}
function chk(obj, key, y, label, opts = {}) {
  return h('label', { class: 'nowrap' }, h('input', { type: 'checkbox', checked: !!obj[key], onchange: (e) => { obj[key] = e.target.checked; dirty(y); if (opts.re) rerender() } }), ' ', label)
}
const srcOf = (y, path) => (CO.data[y]?.src || {})[path]
const lastDoc = (y) => [...S.state.docs].reverse().find((d) => d.code === CO.code && d.year === y && d.kind === 'return')
function assignBtn(y, path, label) {
  const d = lastDoc(y)
  if (!d) return null
  return h('button', { class: 'btn-link small', title: 'PDF上の数字を押して割り当てる', onclick: async () => {
    if (CO.dirty[y] && !confirm('未保存の変更があります。保存してから割り当てますか？')) return
    if (CO.dirty[y]) await save()
    openPdf({ doc: d.id, page: 1 }, { code: CO.code, year: y, path, label, done: async () => { await reload(); toast('割り当てました') } })
  } }, '📄')
}

async function reload() {
  await loadState()
  for (const y of ['pp', 'prior', 'cur']) {
    try { CO.data[y] = await api.get(`/api/cy/${CO.code}/${y}`) } catch { CO.data[y] = null }
  }
  CO.dirty = {}
  await loadCalc()
  rerender()
}

async function save() {
  for (const y of Object.keys(CO.dirty)) {
    if (CO.dirty[y] && CO.data[y]) await api.put(`/api/cy/${CO.code}/${y}`, CO.data[y])
  }
  CO.dirty = {}
  await loadState()
  await loadCalc()
  toast('保存して再計算しました')
  rerender()
}

export function invalidateCompany() { CO.code = null; CO.dirty = {} }
export const hasUnsaved = () => !STATIC && Object.values(CO.dirty).some(Boolean)
window.addEventListener('beforeunload', (e) => { if (hasUnsaved()) { e.preventDefault(); e.returnValue = '' } })

// 確認事項の文言から、対応するタブを決める（確認事項の一覧・タブの状態に使う）
export function warnTab(text) {
  if (/法人税等調整額/.test(text)) return 'pl'
  if (/期首|期末④|解消スケジュール|一時差異/.test(text)) return 'temp'
  if (/欠損金/.test(text) && !/見積額/.test(text)) return 'nol'
  if (/地方税マスタ|税率/.test(text)) return 'rates'
  if (/見積額|分類/.test(text)) return 'recover'
  return 'result'
}

// タブの状態：✓ 入力済み／! 確認事項あり／・ 未入力
export function companyData(y) { return CO.data[y] }

export function tabStatus(tab, y) {
  const cy = CO.data[y]
  const r = R(y)
  const co = company()
  const warns = (r?.warnings || []).filter((w) => warnTab(w) === tab)
  const mk = (ok, title) => warns.length ? { icon: '!', cls: 'warn', title: warns.join('\n') } : ok ? { icon: '✓', cls: 'ok', title } : { icon: '・', cls: 'todo', title }
  if (!cy) return { icon: '', cls: '', title: '' }
  switch (tab) {
    case 'pdf': return co.foreign ? { icon: '－', cls: 'todo', title: '在外子会社（申告書なし）' } : mk(cy.status?.pdf, cy.status?.pdf ? '申告書を取り込みました' : '申告書が未取込みです')
    case 'rates': return mk(cy.profile?.mode === 'auto' || Object.values(cy.rates?.far || {}).some((v) => Number(v)), '税率')
    case 'temp': return mk((cy.temp || []).length && !(cy.temp || []).some((t) => t.closing === null || t.closing === undefined), '一時差異')
    case 'nol': return mk(true, '繰越欠損金')
    case 'pl': return mk(Number(cy.pl?.pbt) || Number(cy.pl?.current_tax), '損益の金額')
    case 'class': return cy.classification?.override && !cy.classification?.override_reason ? { icon: '!', cls: 'warn', title: '上書きの理由がありません' } : mk(!!r, '会社区分')
    case 'recover': {
      const need = (r?.comps || []).some((c) => [2, 3, 4].includes(c.cls))
      const has = (cy.recover?.income || []).some((v) => Number(v))
      return need && !has ? { icon: '!', cls: 'warn', title: '課税所得の見積額が未入力です' } : mk(true, '回収可能性')
    }
    case 'result': return r?.warnings?.length ? { icon: '!', cls: 'warn', title: `確認事項 ${r.warnings.length}件` } : { icon: '✓', cls: 'ok', title: '確認事項なし' }
  }
  return { icon: '', cls: '', title: '' }
}

export async function companyPage(main, code, tab, year) {
  if (!code) {
    const first = S.state.companies[0]
    if (!first) { main.replaceChildren(h('div', { class: 'alert alert-info' }, '会社がありません。設定から会社を追加するか、ホームでデモデータを入れてください')); return }
    location.hash = `#/co/${first.code}/pdf`
    return
  }
  if (CO.code !== code) {
    if (Object.values(CO.dirty).some(Boolean) && !confirm('未保存の変更があります。破棄して移動しますか？')) { location.hash = `#/co/${CO.code}/${CO.tab}`; return }
    CO.code = code
    CO.ext = null
    await reload()
  }
  CO.tab = tab || 'pdf'
  CO.year = year || CO.year || 'cur'
  rerender = () => render(main)
  render(main)
}

function render(main) {
  const co = company()
  if (!co) { main.replaceChildren(h('div', null, '会社が見つかりません')); return }
  const yearTabs = !['rates', 'result'].includes(CO.tab)
  const flags = [co.is_parent && '親会社', co.tsg && 'グループ通算', co.foreign && '在外子会社', co.large === false && '中小法人等'].filter(Boolean)
  const body = h('div')
  main.replaceChildren(
    h('div', { class: 'page-head' },
      h('div', null, h('div', { class: 'crumb' }, '単体（会社別の入力）'),
        h('h1', null, `${co.code} ${co.name}`, ' ', flags.map((f) => h('span', { class: 'badge' }, f)))),
      h('div', { class: 'tools' },
        yearTabs ? seg([['cur', '当期'], ['prior', '前期'], ...(CO.data.pp ? [['pp', '前々期']] : [])], CO.year, (y) => { CO.year = y; render(main) }) : null)),
    h('h2', { class: 'step-title' }, h('span', { class: 'nav-no' }, String(TABS.findIndex(([k]) => k === CO.tab) + 1)), TABS.find(([k]) => k === CO.tab)?.[1].replace(/^\d+\. /, '')),
    body,
    h('div', { class: 'save-bar' },
      h('button', { class: 'btn btn-primary', onclick: save }, '保存して再計算'),
      h('button', { class: 'btn', onclick: () => { if (confirm('保存していない変更を破棄しますか？')) reload() } }, '変更を破棄'),
      (() => { const i = TABS.findIndex(([k]) => k === CO.tab); return i < TABS.length - 1 ? h('a', { class: 'btn', href: `#/co/${co.code}/${TABS[i + 1][0]}` }, `次へ：${TABS[i + 1][1].replace(/^\d+\. /, '')} →`) : null })(),
      h('span', { id: 'savebar-status' }),
      h('span', { class: 'spacer' }),
      CO.data[CO.year] ? chk(CO.data[CO.year].status ||= {}, 'reviewed', CO.year, `${{ cur: '当期', prior: '前期', pp: '前々期' }[CO.year]}の入力を確認済みにする`) : null))
  updateSaveBar()
  const y = CO.year
  if (yearTabs && !CO.data[y]) { body.append(h('div', { class: 'alert alert-warn' }, 'この年度のデータがありません')); return }
  const fn = { pdf: tabPdf, rates: tabRates, temp: tabTemp, nol: tabNol, pl: tabPl, class: tabClass, recover: tabRecover, result: tabResult }[CO.tab]
  body.append(fn(y))
  const w = R(y)?.warnings || []
  const curNode = S.panelStack[S.panelStack.length - 1]
  if (curNode && document.getElementById('panel').classList.contains('open')) setTimeout(() => highlight(curNode, false))
  window.renderSidebar?.()
  if (yearTabs && w.length && CO.tab !== 'result') body.prepend(h('div', { class: 'alert alert-warn' }, h('b', null, `確認事項（${w.length}件）`), h('ul', null, w.map((x) => h('li', null, x)))))
}

// ---- 1. 申告書の取込み ------------------------------------------------------
function tabPdf(y) {
  const docs = S.state.docs.filter((d) => d.code === CO.code && d.year === y && d.kind === 'return')
  const input = h('input', { type: 'file', accept: 'application/pdf', style: 'display:none', onchange: async (e) => {
    const f = e.target.files[0]
    if (!f) return
    try {
      const r = await api.upload(`/api/cy/${CO.code}/${y}/upload`, f)
      await loadState()
      CO.ext = { doc: r.doc, ext: r.extraction }
      toast('読み取りました。内容を確認して「反映する」を押してください')
      rerender()
    } catch (err) { alert(err.message) }
  } })
  const wrap = h('div', { class: 'stack' },
    h('div', { class: 'grid2' },
      STATIC ? null : h('div', { class: 'card' },
        h('h2', null, `法人税申告書（PDF）のアップロード　${yearLabel(y)}`),
        h('div', { class: 'drop', ondragover: (e) => e.preventDefault(), ondrop: (e) => { e.preventDefault(); input.files = e.dataTransfer.files; input.dispatchEvent(new Event('change')) } },
          'PDFをここにドロップ、または ', h('button', { class: 'btn btn-primary btn-sm', onclick: () => input.click() }, 'ファイルを選ぶ'), input),
        h('div', { class: 'small sub', style: 'margin-top:8px' },
          '別表四（所得金額・社外流出）、別表五（一）（一時差異）、別表五（二）（未払事業税）、別表七（一）（繰越欠損金）、別表一（税額控除）、',
          '地方税の申告書（第六号様式・第二十号様式の均等割・事業税、第六号様式別表九、住民税の控除対象額）を読み取ります。国税と地方税が別々のPDFなら、1つずつ取り込んでください。',
          '申告ソフトから出力した、文字を含むPDFが対象です（スキャン画像は不可）。読み取れなかった値は各画面の 📄 からPDF上の数字を押して割り当てられます。',
          h('div', { style: 'margin-top:4px' }, '※ PDFはこのブラウザの中で読み取ります。インターネットには送りません。'))),
      h('div', { class: 'card' },
        h('h2', null, '取り込んだ申告書'),
        docs.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', null, 'ファイル'), h('th', null, '取込日時'), h('th', null, ''))),
          h('tbody', null, docs.map((d) => h('tr', null,
            h('td', null, STATIC ? d.filename : h('a', { href: `/api/docs/${d.id}/file`, target: '_blank' }, d.filename), h('div', { class: 'small muted mono', title: 'SHA-256' }, d.sha256.slice(0, 16) + '…')),
            h('td', { class: 'small' }, d.uploaded_at),
            h('td', null, h('button', { class: 'btn btn-sm', onclick: async () => { const dd = await api.get(`/api/docs/${d.id}`); CO.ext = { doc: d.id, ext: dd.extraction }; rerender() } }, '読み取り結果')))))) : h('div', { class: 'muted' }, 'まだありません'))))
  if (CO.ext) wrap.append(extractionView(y, CO.ext.doc, CO.ext.ext))
  return wrap
}

function extractionView(y, doc, ext) {
  const src = (v) => v && { ...v.src, doc }
  const vrow = (form, label, v, extra) => h('tr', null, h('td', { class: 'small' }, form), h('td', null, label), h('td', { class: 'num' }, v ? yen(v.value) : '—'),
    h('td', null, extra || ''), h('td', null, v ? srcBadge(src(v)) : h('span', { class: 'red small' }, '読み取れず')))
  const rows = []
  rows.push(vrow('別表四', '所得金額又は欠損金額', ext.taxable_income))
  rows.push(vrow('別表四', '欠損金等の当期控除額', ext.nol_deduction))
  for (const p of ext.perm || []) rows.push(vrow('別表四', p.label, p, p.kind === 'ded' ? '減算・社外流出' : '加算・社外流出'))
  for (const t of ext.temp || []) {
    rows.push(h('tr', null, h('td', { class: 'small' }, '別表五（一）'), h('td', null, t.label),
      h('td', { class: 'num' }, t.closing ? yen(t.closing.value) : ''), h('td', { class: 'small' }, t.opening ? `期首 ${yen(t.opening.value)}` : ''),
      h('td', null, t.closing ? srcBadge(src(t.closing)) : null)))
  }
  // 実物の配置の申告書では、未払事業税の期末は第六号様式（都道府県ごと）、期首は別表五（二）から読む
  const real = ext.layout === 'real'
  rows.push(vrow(real ? '第六号様式' : '別表五（二）', real ? '未払事業税（この申告により納付すべき事業税額＋特別法人事業税額）' : '未払事業税（事業税の当期分 期末未納）', ext.enterprise_tax,
    (ext.enterprise_tax?.parts || []).length > 1 ? h('details', { class: 'small' }, h('summary', null, `内訳 ${ext.enterprise_tax.parts.length}件`), ext.enterprise_tax.parts.map((p) => h('div', null, `${p.label} ${yen(p.value)}`, ' ', srcBadge(src(p))))) : ''))
  if (ext.enterprise_tax_opening) rows.push(vrow('別表五（二）', '未払事業税の期首（事業税の前期分）', ext.enterprise_tax_opening))
  for (const n of ext.nol || []) rows.push(vrow('別表七（一）', `${n.vintage_start || ''}〜${n.vintage_end} ${n.kind}`, n.amount, '翌期繰越額'))
  for (const n of ext.nol_ent || []) rows.push(vrow('第六号様式別表九', `${n.vintage_start || ''}〜${n.vintage_end} 事業税の欠損金`, n.amount, '翌期繰越額'))
  for (const n of ext.nol_inh || []) rows.push(vrow('住民税の控除対象額', `${n.vintage_start || ''}〜${n.vintage_end}`, n.amount, '翌期繰越額'))
  if (ext.tax_credits || real) rows.push(vrow('別表一', '法人税額の特別控除額（税額控除）', ext.tax_credits))
  for (const k of ext.kintou || []) rows.push(vrow(k.form || '地方税', `均等割額　${k.authority || k.tax || ''}`, k, k.tax || ''))
  return h('div', { class: 'card' },
    h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, '読み取り結果'), h('span', { class: 'spacer' }),
      STATIC ? null : h('button', { class: 'btn btn-primary', onclick: async () => {
        if (CO.dirty[y] && !confirm('未保存の変更は失われます。反映しますか？')) return
        const r = await api.post(`/api/docs/${doc}/apply`)
        await reload()
        toast('反映しました：' + r.messages.join('、'), 4000)
      } }, 'この内容を入力に反映する')),
    h('div', { class: 'small sub' }, `見つかった別表：${(ext.forms || []).map((f) => `${f.name}（${f.page}ページ）`).join('、') || 'なし'}`),
    (ext.period || ext.company_name) ? h('div', { class: 'small sub' }, `申告書の法人名：${ext.company_name || '（読み取れず）'}　事業年度：${ext.period ? `${ext.period.start}〜${ext.period.end}` : '（読み取れず）'}`,
      ext.layout === 'real' ? '　（実物の様式の配置として読み取り）' : '') : null,
    (ext.messages || []).length ? h('div', { class: 'alert alert-warn' }, h('ul', null, ext.messages.map((m) => h('li', null, m)))) : null,
    h('div', { class: 'small sub' }, '反映すると、項目名が同じ行は、設定済みの注記項目・解消区分・スケジュールを残して金額だけ置き換えます。手で追加した行は残ります。「PDF p.」を押すと読み取った箇所を表示します。'),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['別表', '項目', '金額（円）', '補足', '出典'].map((t) => h('th', null, t)))), h('tbody', null, rows))))
}

// ---- 2. 税率 --------------------------------------------------------------
function tabRates() {
  const meta = S.meta
  const sets = meta.rate_sets
  const pctOf = (id, d) => pct(node(id)?.value, d)
  const resultRows = (y, keys) => ['total', 'nat', 'inh', 'ent'].map((part) => h('tr', { class: part === 'total' ? 'total' : '' },
    h('th', { style: 'text-align:left' }, { total: '法定実効税率', nat: '　うち国税部分', inh: '　うち住民税部分', ent: '　うち事業税部分' }[part]),
    keys.map((k) => node(`${P(y)}:rate:${k}:${part}`) ? VC(`${P(y)}:rate:${k}:${part}`, pctOf(`${P(y)}:rate:${k}:${part}`, part === 'total' ? 2 : 4)) : h('td'))))
  const yearBox = (y) => {
    const cy = CO.data[y]
    if (!cy) return null
    const r = R(y)
    const co = company()
    const pf = cy.profile ||= { mode: 'manual' }
    const auto = pf.mode === 'auto' && !co.foreign
    const modeSel = co.foreign ? h('span', { class: 'badge' }, '在外子会社：手入力（単一税率）') : seg([['auto', '自動計算'], ['manual', '手入力']], pf.mode || 'manual', (m) => { pf.mode = m; dirty(y); rerender() })
    let body
    if (auto) {
      const keys = ['current', 'near', 'far', 'old', 'old_law_near', 'old_law']
      const labels = { current: '当期の課税所得', near: '翌期に解消', far: '翌々期以降に解消', old: '改正前（前期の翌々期以降）', old_law_near: '税法の改正前・翌期（前期末までに成立）', old_law: '税法の改正前・翌々期以降' }
      const lm = S.state.group.local_law || meta.local_law
      pf.jurisdictions ||= [{ code: 'STD', ratio: 1 }]
      const jtbl = h('table', { class: 'tbl', style: 'max-width:620px' }, h('thead', null, h('tr', null, h('th', null, '事業所の所在地（地方税マスタ）'), h('th', null, '分割基準の割合'), h('th'))),
        h('tbody', null, pf.jurisdictions.map((j, i) => h('tr', null,
          h('td', null, sel(j, 'code', y, lm.map((x) => [x.code, x.name]))),
          h('td', { class: 'edit-num' }, num(j, 'ratio', y, { pct: true })),
          h('td', null, pf.jurisdictions.length > 1 ? h('button', { class: 'btn-link small red', onclick: () => { pf.jurisdictions.splice(i, 1); dirty(y); rerender() } }, '削除') : null)))))
      const sum = pf.jurisdictions.reduce((s, j) => s + Number(j.ratio || 0), 0)
      body = [
        h('div', { class: 'grid2' },
          h('div', null, h('h3', null, '税率の前提'),
            h('div', { class: 'form-grid', style: 'grid-template-columns:200px 1fr' },
              h('div', null, '外形標準課税'), h('div', null,
                seg([['manual', '設定する'], ['auto', '資本金等から判定']], pf.gaikei_mode || 'manual', (m) => { pf.gaikei_mode = m; dirty(y); rerender() }),
                (pf.gaikei_mode || 'manual') === 'manual'
                  ? h('div', { class: 'stack', style: 'margin-top:4px' }, chk(pf, 'gaikei', y, '当期は対象（資本金1億円超など）', { re: true }),
                    h('label', { class: 'small' }, '翌期以降 ', sel(pf, 'gaikei_next', y, [[null, '当期と同じ'], [true, '対象になる'], [false, '対象外になる']])))
                  : h('div', { class: 'form-grid small', style: 'grid-template-columns:170px 1fr;margin-top:4px' },
                    h('div', null, '資本金（期末）'), h('div', null, num(pf, 'capital', y, { nullable: true })),
                    h('div', null, '資本剰余金（期末）'), h('div', null, num(pf, 'capital_surplus', y, { nullable: true })),
                    h('div', null, '払込資本の加算額', h('div', { class: 'muted' }, '2024年3月30日以後の資本剰余金を原資とする配当等')), h('div', null, num(pf, 'paid_in_add', y, { nullable: true })),
                    h('div', null, '前期に対象だったか'), sel(pf, 'prev_gaikei', y, [[null, '前期のデータから'], [true, '対象'], [false, '対象外']]),
                    h('div', null, '100%子法人等'), chk(pf, 'wholly_owned', y, '払込資本50億円超の法人（特定法人）の100%子法人等', { re: true }),
                    pf.wholly_owned ? [h('div', null, '親の資本金＋資本剰余金'), h('div', null, num(pf, 'parent_paid_in', y, { nullable: true }))] : null),
                h('div', { class: 'small', style: 'margin-top:4px' }, chk(pf, 'gaikei_relief', y, '負担軽減措置を税率に反映（100%子法人等で新たに対象となる年度：2026年度開始は増える税額の3分の2、2027年度開始は3分の1を控除）', { re: true })),
                pf.gaikei_mode !== 'auto' ? h('div', { class: 'small muted' }, 'M&Aの特例（産業競争力強化法の特別事業再編計画による100%子法人化から5年間は対象外）などは、ここで対象外を選んでください') : null,
                r?.gaikei && Object.keys(r.gaikei).length ? h('div', { class: 'small', style: 'margin-top:4px' }, '判定：',
                  [['current', '当期'], ['near', '翌期'], ['far', '翌々期以降']].map(([k, l]) => h('span', { class: 'badge', style: 'margin-right:4px' }, `${l} ${r.gaikei[k] ? '対象' : '対象外'}`)),
                  h('span', { class: 'muted' }, '（根拠は下の表の「事業税」の税率を押す）')) : null),
              h('div', null, '中小法人'), h('div', null, chk(pf, 'small_corp', y, '法人税の軽減税率・住民税の不均一課税の対象', { re: true }),
                co.tsg ? h('div', { class: 'small muted' }, '通算法人：2025年4月以後開始の年度は15%の特例の対象外（19%）。軽減対象所得金額は800万円を通算グループの所得の比で配分。通算グループに大法人が1社でもあれば、全社が中小法人の対象外です') : null),
              (!pf.gaikei || pf.gaikei_mode === 'auto' || pf.gaikei_next === false) ? [h('div', null, '事業税の軽減税率'), chk(pf, 'reduced_ent', y, '段階税率を適用（軽減税率不適用法人でない）', { re: true })] : null,
              h('div', null, '翌々期以降の見込所得'), h('div', null, num(pf, 'income_far', y, { nullable: true, ph: '空欄：見積額の平均' })),
              h('div', null, '欠損金の控除限度'), sel(cy, 'large', y, [[null, '会社の設定どおり'], [true, '50%（大法人）'], [false, '100%（中小法人等）']]))),
          h('div', null, h('h3', null, '事業所の所在地と分割基準'), jtbl,
            h('div', { class: 'row', style: 'margin-top:6px' }, h('button', { class: 'btn btn-sm', onclick: () => { pf.jurisdictions.push({ code: 'STD', ratio: 0 }); dirty(y); rerender() } }, '＋ 所在地を追加'),
              Math.abs(sum - 1) > 1e-6 ? h('span', { class: 'small red' }, `割合の合計 ${pct(sum, 2)}（合計で割って使います）`) : h('span', { class: 'small muted' }, '割合の合計 100%')))),
        h('h3', null, '自動計算した税率（押すと根拠：法令マスタの行・成立日・見込所得）'),
        r ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
          h('thead', null, h('tr', null, h('th', null, '税率'), keys.map((k) => h('th', null, labels[k])))),
          h('tbody', null,
            h('tr', { class: 'sec' }, h('th', { style: 'text-align:left' }, '見込所得（段階税率・基礎控除の判定）'), keys.map((k) => { const id = `${P(y)}:income:${{ old: 'far', old_law: 'far', old_law_near: 'near' }[k] || k}`; return k === 'old' ? h('td', { class: 'small muted' }, '前期の計算') : node(id) ? VC(id) : h('td') })),
            meta.rate_fields.filter(([f]) => f !== 'flat').map(([f, l]) => h('tr', null, h('th', { style: 'text-align:left;font-weight:400;white-space:nowrap' }, l),
              keys.map((k) => node(`${P(y)}:rate:${k}:${f}`) ? VC(`${P(y)}:rate:${k}:${f}`, pct(node(`${P(y)}:rate:${k}:${f}`).value, f === 'special' ? 0 : 3)) : h('td')))),
            resultRows(y, keys)))) : h('div', { class: 'muted' }, '保存すると計算します'),
      ]
    } else {
      const head = h('tr', null, h('th', null, '税率'), sets.map(([k, l]) => h('th', null, l)))
      const presetRow = h('tr', { class: 'sec' }, h('th', null, 'ひな形から入れる'), sets.map(([k]) => h('td', null,
        k === 'old' && cy.rates_old_auto ? h('span', { class: 'small muted' }, '前期の翌々期以降の税率（自動）') :
          h('select', { onchange: (e) => { if (!e.target.value) return; cy.rates[k] = { ...meta.presets[e.target.value].rates }; dirty(y); rerender() } },
            h('option', { value: '' }, '選ぶ…'), Object.entries(meta.presets).map(([pk, pv]) => h('option', { value: pk }, pv.label))))))
      const rows = meta.rate_fields.map(([f, l]) => h('tr', null, h('th', { style: 'text-align:left;font-weight:400;white-space:nowrap;width:220px' }, l, f === 'special' ? h('div', { class: 'small muted' }, '例：260（%）') : null),
        sets.map(([k]) => h('td', { class: 'edit-num' }, k === 'old' && cy.rates_old_auto ? h('span', { class: 'muted small' }, '—') : num(cy.rates[k] ||= {}, f, y, { pct: true })))))
      body = [
        h('div', { class: 'row small', style: 'margin-bottom:6px' },
          chk(cy, 'rates_old_auto', y, '改正前の税率は前期の「翌々期以降」の税率を使う', { re: true }),
          h('label', null, '欠損金の控除限度 ', sel(cy, 'large', y, [[null, '会社の設定どおり'], [true, '50%（大法人）'], [false, '100%（中小法人等）']]))),
        h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', null, head), h('tbody', null, presetRow, rows, r ? resultRows(y, sets.map(([k]) => k)) : [])))]
    }
    return h('div', { class: 'card' },
      h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, yearLabel(y)), h('span', { class: 'spacer' }), modeSel),
      body,
      r ? h('div', { class: 'small sub', style: 'margin-top:6px' }, '税率変更（税率差異）の基準：', r.old_label) : null)
  }
  return h('div', { class: 'stack' },
    h('div', { class: 'alert alert-info' }, '法定実効税率 ＝ { 法人税率 ×（1 ＋ 地方法人税率 ＋ 防衛特別法人税率 ＋ 住民税率）＋ 事業税率 } ÷（1 ＋ 事業税率）。事業税率 ＝ 所得割の税率 ＋ 標準税率 × 特別法人事業税率。',
      h('br'), '「自動計算」では、設定の法令マスタ（適用開始・成立日つき）と地方税マスタから、税率の前提と見込所得（段階税率・防衛特別法人税の基礎控除の判定）に応じて税率を決めます。率を押すと、使ったマスタの行と判定の理由が出ます。'),
    yearBox('cur'), yearBox('prior'), CO.data.pp ? yearBox('pp') : null)
}

// ---- 3. 一時差異 ------------------------------------------------------------
function tabTemp(y) {
  const cy = CO.data[y]
  const r = R(y)
  const prev = y === 'cur' ? CO.data.prior : null
  const prevClose = {}
  for (const row of prev?.temp || []) prevClose[(row.label || '').replace(/\s/g, '')] = row.closing
  const items = Object.fromEntries((r?.items || []).map((i) => [i.id, i]))
  const meta = S.meta
  const noteOpts = (kind) => (kind === 'taxable' ? meta.dtl_items : meta.dta_items).map((x) => [x, x])
  const rows = (cy.temp || []).map((row, idx) => {
    const g = row._guess || {}
    if (CO.hideExcluded && (row.kind === 'exclude' || ((!row.kind || row.kind === 'auto') && g.kind === 'exclude'))) return null
    const kind = row.kind === 'auto' || !row.kind ? g.kind : row.kind
    const it = items[row.id]
    const excluded = kind === 'exclude'
    const pc = prevClose[(row.label || '').replace(/\s/g, '')]
    const mismatch = pc !== undefined && row.opening !== null && row.opening !== undefined && Math.abs(pc - row.opening) > 0.5
    const showSched = !excluded && ['scheduled', 'long'].includes(row.reversal || g.reversal)
    return h('tr', { class: excluded ? 'excluded' : '', 'data-row': 'temp-' + row.id },
      h('td', null, txt(row, 'label', y, { w: '190px' })),
      h('td', { class: 'num', 'data-node': `${P(y)}:temp:${row.id}:opening` }, yen(row.opening), srcBadge(srcOf(y, `temp.${row.id}.opening`))),
      h('td', { class: 'edit-num', 'data-node': `${P(y)}:temp:${row.id}:closing` }, h('div', { class: 'row', style: 'gap:2px;flex-wrap:nowrap' }, num(row, 'closing', y, { re: true }), srcBadge(srcOf(y, `temp.${row.id}.closing`)), assignBtn(y, `temp.${row.id}.closing`, `${row.label}（期末④）`))),
      y === 'cur' ? h('td', { class: 'num' + (mismatch ? ' red' : ''), title: mismatch ? '当期の期首と前期の期末が一致しません' : '' }, pc === undefined ? h('span', { class: 'muted small' }, 'なし') : yen(pc), mismatch ? ' ⚠' : '') : null,
      h('td', null, sel(row, 'kind', y, Object.entries(KIND).map(([k, l]) => [k, k === 'auto' ? `自動（${KIND[g.kind] || ''}）` : l]))),
      h('td', null, excluded ? '' : sel(row, 'note_item', y, [['', `自動（${g.note_item || 'その他'}）`], ...noteOpts(kind)])),
      h('td', null, excluded ? '' : sel(row, 'side', y, [['PL', '損益'], ['OCI', '純資産直入']])),
      h('td', null, excluded ? '' : sel(row, 'reversal', y, Object.entries(meta.reversals))),
      h('td', { class: 'nowrap' }, showSched ? yrs(y).map((k) => h('span', null, num(row.sched ||= [0, 0, 0, 0, 0], k, y, { w: '78px' }))) : h('span', { class: 'muted small' }, excluded ? '' : '—')),
      it ? VC(it.gross_id) : h('td'),
      it && it.kind === 'deductible' ? VC(it.va_id) : h('td', { class: 'muted small' }, it ? '負債' : ''),
      h('td', null, (srcOf(y, `temp.${row.id}.closing`)?.type !== 'pdf') ? h('button', { class: 'btn-link small red', onclick: () => { cy.temp.splice(idx, 1); dirty(y); rerender() } }, '削除') : null))
  })
  const add = () => { cy.temp.push({ id: Math.random().toString(16).slice(2, 12), label: '', opening: null, closing: 0, kind: 'auto', note_item: '', side: 'PL', reversal: 'unschedulable', sched: [0, 0, 0, 0, 0] }); dirty(y); rerender() }
  return h('div', { class: 'stack' },
    h('div', { class: 'alert alert-info' }, '別表五（一）の行です。正の金額は将来減算一時差異、△は将来加算一時差異として自動判定し、利益準備金・繰越損益金・納税充当金・未納税額・繰延税金資産負債・その他有価証券評価差額金などは「対象外」にします（その他有価証券の時価評価は、△の投資有価証券の行を純資産直入の将来加算一時差異にします）。',
      '連結特有の一時差異（未実現利益など）は「連結仕訳」で取り込みます。在外子会社など申告書がない会社は「行を追加」で入れてください。'),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, h('th', null, '項目（別表五（一））'), h('th', null, '期首①'), h('th', null, '期末④'),
        y === 'cur' ? h('th', null, '前期の期末④') : null, h('th', null, '種類'), h('th', null, '注記項目'), h('th', null, '計上先'), h('th', null, '解消区分'),
        h('th', null, `解消スケジュール（1〜${nYears(y)}年目）`), h('th', null, '繰延税金資産・負債'), h('th', null, '評価性引当額'), h('th', null, ''))),
      h('tbody', null, rows))),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: add }, '＋ 行を追加（手入力）'),
      h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: !!CO.hideExcluded, onchange: (e) => { CO.hideExcluded = e.target.checked; rerender() } }), ' 対象外の行（利益準備金・繰越損益金など）を隠す')))
}

// ---- 4. 繰越欠損金 --------------------------------------------------------
function tabNol(y) {
  const cy = CO.data[y]
  const r = R(y)
  const res = Object.fromEntries((r?.nols || []).map((n) => [n.id, n]))
  const co = company()
  const rows = (cy.nol || []).map((n, idx) => {
    const x = res[n.id]
    return h('tr', { 'data-row': 'nol-' + n.id },
      h('td', { class: 'small' }, h('div', null, h('input', { type: 'date', title: '開始日', value: n.vintage_start || '', onchange: (e) => { n.vintage_start = e.target.value || null; dirty(y) } })),
        h('div', null, h('input', { type: 'date', title: '終了日', value: n.vintage_end || '', onchange: (e) => { n.vintage_end = e.target.value; dirty(y) } }))),
      h('td', null, sel(n, 'kind', y, [['青色欠損', '青色欠損'], ['災害損失', '災害損失']])),
      h('td', { class: 'edit-num', 'data-node': `${P(y)}:nol:${n.id}:amount` }, h('div', { class: 'row', style: 'gap:2px;flex-wrap:nowrap' }, num(n, 'amount', y), srcBadge(srcOf(y, `nol.${n.id}.amount`)), assignBtn(y, `nol.${n.id}.amount`, `繰越欠損金 ${n.vintage_end}（翌期繰越額）`))),
      h('td', { class: 'edit-num' }, h('div', { class: 'row', style: 'gap:2px;flex-wrap:nowrap' }, num(n, 'amount_inh', y, { nullable: true, ph: n.inh_basis === 'tax' ? '控除対象額' : '法人税と同じ' }), srcBadge(srcOf(y, `nol.${n.id}.amount_inh`))),
        sel(n, 'inh_basis', y, [[null, '欠損金額（所得基準）'], ['tax', '控除対象額（法人税額基準）']])),
      h('td', { class: 'edit-num' }, h('div', { class: 'row', style: 'gap:2px;flex-wrap:nowrap' }, num(n, 'amount_ent', y, { nullable: true, ph: '法人税と同じ' }), srcBadge(srcOf(y, `nol.${n.id}.amount_ent`)))),
      co.tsg ? h('td', { style: 'text-align:center' }, h('input', { type: 'checkbox', title: '特定欠損金', checked: !!n.specific, onchange: (e) => { n.specific = e.target.checked; dirty(y) } })) : null,
      h('td', { class: 'small' }, x ? [h('div', { class: 'nowrap' }, x.expiry), h('div', { class: 'muted nowrap' }, `残り${x.years_left}期・${['1年以内', '1年超2年以内', '2年超3年以内', '3年超4年以内', '4年超5年以内', '5年超'][x.bucket]}`)] : ''),
      x ? VC(x.gross_id) : h('td'), x ? VC(x.rec_id) : h('td'), x ? VC(x.va_id) : h('td'),
      h('td', null, h('button', { class: 'btn-link small red', onclick: () => { cy.nol.splice(idx, 1); dirty(y); rerender() } }, '削除')))
  })
  return h('div', { class: 'stack' },
    h('div', { class: 'alert alert-info' }, '法人税は別表七（一）、事業税は第六号様式別表九、住民税は控除対象額（控除対象通算適用前欠損調整額・控除対象還付法人税額など）の明細から取り込みます（申告書の取込みでPDFをアップロード）。',
      '繰越期限は、2018年4月1日以後に開始した事業年度の欠損金は10年、それより前は9年。住民税の控除対象額（法人税額基準）は「控除対象額 × 住民税（法人税割）率」で繰延税金資産を計算します。空欄は法人税と同額です。'),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, ['発生年度', '区分', '法人税', '住民税', '事業税', co.tsg ? '特定' : null, '繰越期限', '繰延税金資産', '回収可能額', '評価性引当額', ''].filter((x) => x !== null).map((t) => h('th', null, t)))),
      h('tbody', null, rows))),
    h('button', { class: 'btn', onclick: () => { cy.nol.push({ id: Math.random().toString(16).slice(2, 12), vintage_start: null, vintage_end: cy.fy_end, kind: '青色欠損', amount: 0, amount_inh: null, amount_ent: null, specific: false }); dirty(y); rerender() } }, '＋ 行を追加'))
}

// ---- 5. 損益・永久差異 ----------------------------------------------------
function tabPl(y) {
  const cy = CO.data[y]
  const r = R(y)
  const p = P(y)
  const field = (label, obj, key, path, opts = {}) => [h('div', null, label), h('div', { class: 'row', style: 'gap:4px' }, num(obj, key, y, opts), srcBadge(srcOf(y, path)), opts.assign ? assignBtn(y, path, label) : null, opts.hint ? h('span', { class: 'small muted' }, opts.hint) : null)]
  const permRows = (cy.perm || []).map((row, idx) => h('tr', null,
    h('td', null, txt(row, 'label', y)), h('td', null, sel(row, 'kind', y, [['add', '加算'], ['ded', '減算']])),
    h('td', { class: 'edit-num', 'data-node': `${p}:perm:${row.id}:amount` }, h('div', { class: 'row', style: 'gap:2px;flex-wrap:nowrap' }, num(row, 'amount', y), srcBadge(srcOf(y, `perm.${row.id}.amount`)))),
    h('td', null, sel(row, 'category', y, [['entertainment', '交際費等（損金不算入）'], ['nondeductible', 'その他の損金不算入'], ['dividend', '受取配当金等（益金不算入）'], ['credit_grossup', '所得税額等（その他）'], ['other', 'その他']])),
    node(`${p}:perm:${row.id}:tax`) ? VC(`${p}:perm:${row.id}:tax`) : h('td'),
    h('td', null, h('button', { class: 'btn-link small red', onclick: () => { cy.perm.splice(idx, 1); dirty(y); rerender() } }, '削除'))))
  // 会社単位の税率差異（計算過程つき）
  const recTbl = r?.rec_detail ? recDetailTable({ ...r.rec_detail, baseId: r.rec_detail.base, pbtId: r.rec_detail.pbt, rateId: r.rec_detail.rate,
    residualId: r.rec_detail.residual, totalId: r.rec_detail.total, baseNote: 'この会社の当期の法定実効税率' }, CO.recState ||= {}) : null
  return h('div', { class: 'stack' },
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h2', null, '損益計算書の金額'),
        h('div', { class: 'form-grid' },
          field('税引前当期純利益', cy.pl, 'pbt', 'pl.pbt'),
          field('法人税、住民税及び事業税', cy.pl, 'current_tax', 'pl.current_tax'),
          field('法人税等調整額（会社の計上額）', cy.pl, 'booked_deferred', 'pl.booked_deferred', { nullable: true, hint: '計算と突き合わせます' }),
          ...((cy.per_capita_items || []).length ? [h('div', null, '住民税均等割'), h('div', null, V(`${p}:pl:per_capita`), h('span', { class: 'small muted' }, '　下の自治体ごとの合計'))]
            : field('住民税均等割', cy.pl, 'per_capita', 'pl.per_capita')),
          field('税額控除（試験研究費など）', cy.pl, 'tax_credits', 'pl.tax_credits'))),
      h('div', { class: 'card' }, h('h2', null, '申告書の金額・期首残高'),
        h('div', { class: 'form-grid' },
          field('所得金額又は欠損金額（別表四）', cy, 'taxable_income', 'taxable_income', { assign: true }),
          field('欠損金等の当期控除額（別表四）', cy, 'nol_deduction', 'nol_deduction', { assign: true }),
          ...(y === 'prior' || !CO.data.prior ? [
            ...field('期首の繰延税金資産純額（損益分）', cy.opening ||= {}, 'net_dta_pl', 'opening.net_dta_pl', { nullable: true }),
            ...field('期首の評価性引当額（損益分）', cy.opening, 'va', 'opening.va', { nullable: true })] : [h('div', { class: 'small muted' }, '期首残高'), h('div', { class: 'small muted' }, '前期の計算結果を使います')])),
        r ? h('div', { class: 'kpi', style: 'margin-top:10px' },
          h('div', { class: 'k' }, h('span', null, '法人税等調整額（計算）'), h('b', null, node(`${P(y)}:deferred`) ? V(`${P(y)}:deferred`) : '—')),
          node(`${P(y)}:deferred_diff`) ? h('div', { class: 'k' }, h('span', null, '計上額との差'), h('b', null, V(`${P(y)}:deferred_diff`))) : null) : null)),
    (cy.per_capita_items || []).length ? h('div', { class: 'card' }, h('h2', null, '住民税均等割の内訳（地方税の申告書）'),
      h('div', { class: 'small sub' }, '第六号様式（道府県民税・事業税の申告書。東京都の特別区は都民税に市町村分を含む）と第二十号様式（市町村民税の申告書）の均等割額を、提出先ごとに取り込んでいます。'),
      h('table', { class: 'tbl', style: 'max-width:820px' }, h('thead', null, h('tr', null, ['提出先', '様式', '税目', '均等割額（円）', '出典'].map((t) => h('th', null, t)))),
        h('tbody', null, cy.per_capita_items.map((it) => h('tr', null, h('td', null, it.authority || ''), h('td', null, it.form || ''), h('td', null, it.tax || ''),
          VC(`${p}:pc:${it.id}`, yen(it.amount)), h('td', null, srcBadge(srcOf(y, `per_capita_items.${it.id}.amount`))))),
          h('tr', { class: 'total' }, h('td', { colspan: 3 }, '合計'), VC(`${p}:pl:per_capita`), h('td'))))) : null,
    h('div', { class: 'card' }, h('h2', null, '永久差異（別表四の社外流出項目）'),
      h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['項目', '加算・減算', '金額（円）', '税率差異の区分', '税効果', ''].map((t) => h('th', null, t)))), h('tbody', null, permRows)),
      h('button', { class: 'btn', style: 'margin-top:8px', onclick: () => { (cy.perm ||= []).push({ id: Math.random().toString(16).slice(2, 12), label: '', amount: 0, kind: 'add', category: 'other' }); dirty(y); rerender() } }, '＋ 行を追加')),
    recTbl ? h('div', { class: 'card' }, h('h2', null, 'この会社の税率差異（確認用）'),
      h('div', { class: 'small sub' }, '各行を「基礎となる金額 × 税率 ＝ 税金」「税金 ÷ 税引前当期純利益 ＝ 率」に分けて表示します。',
        '課税所得差異（交際費など）は別表で否認・認容された金額 × 法定実効税率、税額差異（均等割・税額控除など）は税額 × 100% です。',
        'ここではこの会社の当期の法定実効税率を基準にしています（連結の税率差異は親会社の税率が基準）。'), recTbl) : null)
}

// ---- 6. 会社区分 ----------------------------------------------------------
function tabClass(y) {
  const cy = CO.data[y]
  const c = cy.classification
  const r = R(y)
  const co = company()
  const labels = S.meta.class_periods
  c.history ||= [{}, {}, {}, {}]
  const tri = (key) => sel(c, key, y, [[null, '自動'], [true, 'あり'], [false, 'なし']], { re: false })
  const hist = h('table', { class: 'tbl', style: 'max-width:760px' },
    h('thead', null, h('tr', null, h('th', null, ''), labels.map((l) => h('th', null, l)))),
    h('tbody', null,
      h('tr', null, h('th', { style: 'text-align:left' }, '課税所得（欠損金控除前）'), labels.map((_, k) => h('td', { class: 'edit-num' },
        r?.hist_auto?.[k] && c.auto_current_income !== false ? h('span', null, yen(r.hist_used[k]), h('div', { class: 'small muted' }, `自動：${r.hist_auto[k]}`)) : num(c.history[k] ||= {}, 'income', y)))),
      h('tr', null, h('th', { style: 'text-align:left' }, 'うち臨時的な原因によるもの'), labels.map((_, k) => h('td', { class: 'edit-num' }, num(c.history[k] ||= {}, 'temporary', y))))))
  const steps = r ? h('ol', { class: 'steps' }, r.classification.steps.map((s) => h('li', { class: s.result ? 'yes' : 'no' },
    h('div', null, h('span', { class: 'rule' }, s.rule), '　', h('span', { class: s.result ? 'badge ok' : 'badge' }, s.result ? 'あてはまる' : 'あてはまらない')),
    h('div', { class: 'small' }, s.cond), h('div', { class: 'small sub' }, s.detail)))) : null
  const g = S.state.group
  return h('div', { class: 'stack' },
    co.tsg ? h('div', { class: 'alert alert-info' }, 'グループ通算制度：法人税・地方法人税（国税）の回収可能性は通算グループ全体で、住民税・事業税（地方税）は会社ごとに判定します（実務対応報告第42号）。',
      h('div', { class: 'row', style: 'margin-top:6px' }, '通算グループの会社区分（国税・', y === 'cur' ? '当期' : '前期', '）：',
        h('select', { onchange: async (e) => { g.tsg_class = { ...(g.tsg_class || {}), [y]: e.target.value ? Number(e.target.value) : null }; await api.put('/api/group', g); await loadCalc(); rerender() } },
          h('option', { value: '' }, '未設定（個社の区分を使う）'), [1, 2, 3, 4, 5].map((k) => h('option', { value: k, selected: g.tsg_class?.[y] === k }, `分類${k}`))),
        h('span', { class: 'small muted' }, '（グループ共通の設定。通算グループの判定資料にもとづき入れてください）'))) : null,
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h2', null, '判定に使う情報'), hist,
        h('div', { class: 'form-grid', style: 'margin-top:10px' },
          h('div', null, '分類1の「十分に上回る」の倍率'), num(c, 'sufficient_multiple', y),
          h('div', null, '重要な欠損金とする金額（超えたら重要）'), num(c, 'loss_materiality', y),
          h('div', null, '経営環境の著しい変化'), chk(c, 'env_change', y, 'あり'),
          h('div', null, '過去3年に重要な欠損金の期限切れ'), chk(c, 'expired_past3', y, 'あり'),
          h('div', null, '当期末に重要な欠損金の期限切れ見込み'), tri('expire_expected'),
          h('div', null, '翌期も重要な欠損金が見込まれる'), chk(c, 'next_year_loss_expected', y, 'あり'),
          h('div', null, '重要な欠損金は臨時的な原因によるもの（第28・29項）'), chk(c, 'loss_temporary_cause', y, 'あり'),
          h('div', null, '課税所得が大きく増減している'), tri('volatile'),
          h('div', null, '自動判定：最大÷最小がこれを超えたら「増減が大きい」'), num(c, 'volatility_ratio', y)),
        h('div', { class: 'small muted', style: 'margin-top:6px' }, '「自動」の項目は入力から機械的に判定します。判断が必要な場合は「あり／なし」を選んでください。')),
      h('div', { class: 'card' }, h('h2', null, '判定の結果'),
        r ? h('div', { class: 'kpi' }, h('div', { class: 'k' }, h('span', null, '判定（自動）'), h('b', null, CLASS_LABELS[r.classification.suggested])),
          h('div', { class: 'k' }, h('span', null, '採用する区分'), h('b', null, V(`${P(y)}:class`)))) : null,
        steps,
        h('h3', null, '区分を上書きする'),
        h('div', { class: 'form-grid' }, h('div', null, '採用する区分'), sel(c, 'override', y, [[null, '自動判定に従う'], ...[1, 2, 3, 4, 5].map((k) => [k, `分類${k}`])], { int: true }),
          h('div', null, '理由（上書きするときは必須）'), txt(c, 'override_reason', y, { area: true })),
        c.override && !c.override_reason ? h('div', { class: 'alert alert-err' }, '上書きの理由を入れてください') : null)))
}

// ---- 7. 回収可能性 --------------------------------------------------------
function tabRecover(y) {
  const cy = CO.data[y]
  const r = R(y)
  const co = company()
  if (!r) return h('div', { class: 'alert alert-warn' }, '保存して計算してください')
  const rec = cy.recover ||= { income: [0, 0, 0, 0, 0], horizon: 5 }
  rec.income ||= [0, 0, 0, 0, 0]
  const clsList = r.comps.map((c) => c.cls)
  const needIncome = clsList.some((c) => [2, 3, 4].includes(c))
  const items = r.items.filter((i) => i.kind === 'deductible')
  const tempRow = (id) => cy.temp.find((t) => t.id === id)
  const rows = items.map((it) => {
    const row = tempRow(it.id)
    const showSched = ['scheduled', 'long'].includes(row.reversal || it.reversal)
    return h('tr', null, h('td', null, it.label), VC(it.amount_id),
      h('td', null, sel(row, 'reversal', y, Object.entries(S.meta.reversals))),
      h('td', { class: 'nowrap' }, showSched ? yrs(y).map((k) => num(row.sched ||= [0, 0, 0, 0, 0], k, y, { w: '84px' })) : h('span', { class: 'muted small' }, row.reversal === 'short' ? '1年目に全額' : '—')),
      r.comps.map((c) => VC(`${P(y)}:item:${it.id}:${c.key}:rec_amount`)),
      VC(it.va_id), h('td', { class: 'small' }, it.why))
  })
  const allocTable = (t, group) => t.length ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, ['年度', '課税所得の見積額', '＋将来加算一時差異の解消', '＝課税所得の枠', '将来減算一時差異の解消額', '充当率', '残りの課税所得', '欠損金の控除限度', '欠損金の控除額'].map((x) => h('th', null, x)))),
    h('tbody', null, t.map((row) => [h('tr', null, h('td', null, `${row.year}年目`), h('td', { class: 'num' }, yen(row.income)), h('td', { class: 'num' }, yen(row.extra)), h('td', { class: 'num' }, yen(row.capacity)),
      h('td', { class: 'num' }, yen(row.reversal)), h('td', { class: 'num' }, pct(row.ratio, 1)), h('td', { class: 'num' }, yen(row.left)), h('td', { class: 'num' }, yen(row.nol_limit)), h('td', { class: 'num' }, yen(row.nol_used))),
      group ? row.by_owner.map((o) => h('tr', { class: 'excluded' }, h('td', { class: 'indent small' }, `　${o.owner}`), h('td', { class: 'num small' }, yen(o.income)), h('td', { class: 'num small' }, yen(o.extra)), h('td', { class: 'num small' }, yen(o.income + o.extra)),
        h('td', { class: 'num small' }, yen(o.reversal)), h('td'), h('td'), h('td', { class: 'num small', title: 'この会社の損金算入限度（特定欠損金の上限）' }, yen(o.limit)),
        h('td', { class: 'num small' }, yen(row.nol_rows.filter((x) => x.owner === o.owner).reduce((a, x) => a + x.used, 0))))) : null])))) : h('div', { class: 'muted small' }, 'この区分ではスケジューリング表は使いません')
  const grp = S.calc?.tsg_groups?.[y]
  const alloc = r.comps.map((c) => {
    if (c.key === 'nat' && grp) {
      return h('div', { class: 'card' }, h('h3', null, `スケジューリング表：国税（通算グループ全体・分類${grp.cls}）`),
        h('div', { class: 'small sub' }, `通算法人：${grp.members.join('、')}／区分の根拠：${grp.why}／${grp.summary}`),
        h('div', { class: 'small sub' }, '灰色の行は会社ごとの内訳。特定欠損金はその会社の損金算入限度まで、非特定欠損金は通算グループの残りの範囲で控除します。'),
        allocTable(grp.table, true))
    }
    const t = r.alloc[c.key]?.table || []
    return h('div', { class: 'card' }, h('h3', null, `スケジューリング表：${c.label}（分類${c.cls}）`), h('div', { class: 'small sub' }, r.alloc[c.key]?.summary), allocTable(t, false))
  })
  const incomeRow = (key, label) => h('tr', null, h('th', { style: 'text-align:left' }, label), yrs(y).map((k) => h('td', { class: 'edit-num' }, num(rec[key] ||= (key === 'income_nat' ? [null, null, null, null, null] : [0, 0, 0, 0, 0]), k, y, { nullable: key === 'income_nat', ph: key === 'income_nat' ? '空欄' : '' })))) 
  return h('div', { class: 'stack' },
    h('div', { class: 'kpi' }, r.comps.map((c) => h('div', { class: 'k' }, h('span', null, c.label), h('b', null, `分類${c.cls}`)))),
    h('div', { class: 'alert alert-info' }, {
      1: '分類1：将来減算一時差異・税務上の欠損金の全額が回収可能です。追加の入力は不要です。',
      2: '分類2：スケジューリング可能な一時差異は回収可能、スケジューリング不能なものは回収不能です。税務上の欠損金があれば課税所得の見積額を入れてください。',
      3: '分類3：おおむね5年以内の一時差異等加減算前課税所得の見積額の範囲で回収可能です。長期解消項目（退職給付・建物の減価償却超過額など）は5年を超えても回収可能として扱います。',
      4: '分類4：翌期の一時差異等加減算前課税所得の見積額の範囲で、翌期に解消する一時差異が回収可能です。',
      5: '分類5：原則として繰延税金資産は回収不能です。',
    }[Math.max(...clsList)]),
    needIncome ? h('div', { class: 'card' }, h('h2', null, '一時差異等加減算前課税所得の見積額'),
      h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', null, ''), yrs(y).map((k) => h('th', null, `${k + 1}年目`)))),
        h('tbody', null, incomeRow('income', '会社の見積額'), co.tsg ? incomeRow('income_nat', '（任意）国税部分だけ別の見積額を使う') : null))),
      h('div', { class: 'row', style: 'margin-top:6px' }, '見積可能期間（分類3）', sel(rec, 'horizon', y, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((k) => [k, `${k}年${k > 5 ? '（第24項・合理的な根拠が必要）' : ''}`]), { int: true })),
      h('div', { class: 'small muted' }, '事業計画にもとづく見積額を入れてください（申告書からは取り込めません）。',
        co.tsg ? 'グループ通算制度の国税部分は、通算グループの全社の見積額を合計（欠損見込みは負のまま＝損益通算）してスケジューリングします。' : '',
        '将来加算一時差異のうち解消年度を入れた行の解消額は、その年度の課税所得の枠に加えます。')) : null,
    h('div', { class: 'card' }, h('h2', null, '将来減算一時差異の解消見込み'),
      h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', null, '項目'), h('th', null, '一時差異'), h('th', null, '解消区分'), h('th', null, '解消スケジュール（1〜5年目）'),
        r.comps.map((c) => h('th', null, `回収可能な一時差異${r.comps.length > 1 ? `（${c.label}）` : ''}`)), h('th', null, '評価性引当額'), h('th', null, '判定'))), h('tbody', null, rows)))),
    h('div', { class: 'stack' }, alloc))
}

// ---- 8. 計算結果（前期と並べる） -----------------------------------------
function tabResult() {
  const col = (y) => {
    const r = R(y)
    if (!r) return h('div', { class: 'card' }, 'データなし')
    const p = P(y)
    const byNote = {}
    for (const it of r.items) {
      const k = (it.kind === 'deductible' ? 'A:' : 'L:') + it.note_item
      ;(byNote[k] ||= []).push(it)
    }
    const line = (label, id, cls) => h('tr', { class: cls || '' }, h('td', { class: cls === 'item' ? 'indent' : '' }, label), VC(id))
    const tb = []
    tb.push(h('tr', { class: 'sec' }, h('th', { colspan: 2 }, '繰延税金資産')))
    for (const [k, its] of Object.entries(byNote).filter(([k]) => k.startsWith('A:'))) {
      tb.push(h('tr', null, h('td', null, k.slice(2)), h('td', { class: 'num' }, its.map((i) => V(i.gross_id, yen(i.gross))).reduce((a, b) => (a.length ? [...a, ' ＋ ', b] : [b]), []))))
    }
    tb.push(line('税務上の繰越欠損金', `${p}:dta_nol`))
    tb.push(line('税務上の繰越欠損金に係る評価性引当額', `${p}:va_nol`))
    tb.push(line('将来減算一時差異等の合計に係る評価性引当額', `${p}:va_temp`))
    tb.push(h('tr', { class: 'sec' }, h('th', { colspan: 2 }, '繰延税金負債')))
    for (const [k, its] of Object.entries(byNote).filter(([k]) => k.startsWith('L:'))) {
      tb.push(h('tr', null, h('td', null, k.slice(2)), h('td', { class: 'num' }, its.map((i) => V(i.gross_id, yen(i.gross))).reduce((a, b) => (a.length ? [...a, ' ＋ ', b] : [b]), []))))
    }
    tb.push(line('繰延税金負債合計', `${p}:dtl`, 'total'))
    tb.push(line('繰延税金資産（負債）の純額', `${p}:net`, 'total'))
    tb.push(line('　うち損益に対応', `${p}:net_pl`))
    tb.push(h('tr', { class: 'sec' }, h('th', { colspan: 2 }, '税率変更・法人税等調整額')))
    tb.push(line('税率変更による純額の増減', `${p}:rc_total`))
    tb.push(line('　うち法人税等調整額', `${p}:rc_pl`))
    if (node(`${p}:deferred`)) tb.push(line('法人税等調整額（計算）', `${p}:deferred`))
    if (node(`${p}:pl:booked_deferred`)) tb.push(line('法人税等調整額（会社の計上額）', `${p}:pl:booked_deferred`))
    if (node(`${p}:deferred_diff`)) tb.push(line('差', `${p}:deferred_diff`, Math.abs(node(`${p}:deferred_diff`).value) >= 1 ? 'total' : ''))
    return h('div', { class: 'card' }, h('h2', null, yearLabel(y)),
      h('div', { class: 'kpi', style: 'margin-bottom:8px' }, r.comps.map((c) => h('div', { class: 'k' }, h('span', null, `会社区分（${c.label}）`), h('b', null, `分類${c.cls}`))),
        h('div', { class: 'k' }, h('span', null, '法定実効税率（翌々期以降）'), h('b', null, V(`${p}:rate:far:total`)))),
      h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', null, '項目'), h('th', null, '金額（円）'))), h('tbody', null, tb)),
      r.warnings.length ? h('div', { class: 'alert alert-warn' }, h('ul', null, r.warnings.map((w) => h('li', null, w)))) : h('div', { class: 'alert alert-ok' }, '確認事項はありません'))
  }
  return h('div', { class: 'grid2' }, col('cur'), col('prior'))
}

export { modal }
