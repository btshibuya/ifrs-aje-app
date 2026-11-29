// 連結特有の項目（未実現利益・子会社の留保利益）の入力と、税効果の自動計算の結果
import { S, h, api, yen, pct, parseNum, V, node, toast, loadState, loadCalc, companyName, STATIC } from '../kit/util.js'

const YS = [['pp', '前々期末'], ['prior', '前期末'], ['cur', '当期末']]
const ST = { data: null, dirty: false }

export const consolItemsUnsaved = () => !STATIC && ST.dirty
export function discardConsolItems() { ST.dirty = false; ST.data = null }

function numIn(obj, key, opts = {}) {
  const v = obj[key]
  return h('input', {
    class: 'num', style: `width:${opts.w || '120px'}`, disabled: STATIC || null, placeholder: opts.ph || '',
    value: v === null || v === undefined ? '' : (opts.pct ? +(v * 100).toFixed(4) : yen(v)),
    onchange: (e) => { const n = parseNum(e.target.value); obj[key] = n === null ? null : (opts.pct ? n / 100 : n); ST.dirty = true; bar() },
  })
}
function txtIn(obj, key, w = '220px') {
  return h('input', { type: 'text', value: obj[key] || '', style: `width:${w}`, disabled: STATIC || null, onchange: (e) => { obj[key] = e.target.value; ST.dirty = true; bar() } })
}
function coSel(obj, key, filter = () => true) {
  return h('select', { disabled: STATIC || null, onchange: (e) => { obj[key] = e.target.value; ST.dirty = true; bar() } },
    h('option', { value: '' }, '選ぶ…'),
    S.state.companies.filter(filter).map((c) => h('option', { value: c.code, selected: obj[key] === c.code }, `${c.code} ${c.name}`)))
}
const res = (id, d = null) => (node(id) ? V(id, d === null ? yen(node(id).value) : pct(node(id).value, d)) : h('span', { class: 'muted' }, '—'))

function bar() {
  const el = document.getElementById('ci-save')
  if (el) el.hidden = !ST.dirty
}

async function save(main) {
  await api.put('/api/consol_items', ST.data)
  ST.dirty = false
  await loadState(); await loadCalc()
  ST.data = null
  toast('保存して再計算しました')
  consolItemsPage(main)
}

export function consolItemsPage(main) {
  if (!ST.data || !ST.dirty) ST.data = structuredClone(S.state.consol_items || { unrealized: [], retained: [] })
  const d = ST.data
  const render = () => consolItemsPage(main)
  const del = (arr, i) => h('button', { class: 'btn-link small red', hidden: STATIC || null, onclick: () => { arr.splice(i, 1); ST.dirty = true; render() } }, '削除')
  const nextId = (arr, p) => p + (Math.max(0, ...arr.map((x) => Number(String(x.id || '').replace(/\D/g, '')) || 0)) + 1)
  const parent = S.state.companies.find((c) => c.is_parent)

  const uTable = h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, h('th', null, '売却元'), h('th', null, '購入側'), h('th', null, '内容'),
      YS.map(([, l]) => h('th', null, `未実現利益 ${l}`)),
      h('th', null, '繰延税金資産 前期末'), h('th', null, '繰延税金資産 当期末'), h('th', null, '法人税等調整額 当期'), h('th'))),
    h('tbody', null, d.unrealized.length ? d.unrealized.map((u, i) => {
      u.amounts ||= {}
      return h('tr', null, h('td', null, coSel(u, 'seller')), h('td', null, coSel(u, 'buyer')), h('td', null, txtIn(u, 'label')),
        YS.map(([y]) => h('td', { class: 'edit-num' }, numIn(u.amounts, y))),
        h('td', { class: 'num' }, res(`J:prior:U${u.id}`)), h('td', { class: 'num' }, res(`J:cur:U${u.id}`)),
        h('td', { class: 'num' }, res(`J:cur:U${u.id}:pl`)), h('td', null, del(d.unrealized, i)))
    }) : h('tr', null, h('td', { colspan: 10, class: 'muted' }, 'まだありません'))))

  const rTable = h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, h('th', null, '子会社'), h('th', null, '内容'),
      YS.map(([, l]) => h('th', null, `配当の見込額 ${l}`)), h('th', null, '益金不算入割合'), h('th', null, '外国源泉税率'),
      h('th', null, '繰延税金負債 前期末'), h('th', null, '繰延税金負債 当期末'), h('th', null, '法人税等調整額 当期'), h('th'))),
    h('tbody', null, d.retained.length ? d.retained.map((r, i) => {
      r.dividend ||= {}
      return h('tr', null, h('td', null, coSel(r, 'company', (c) => !c.is_parent)), h('td', null, txtIn(r, 'label')),
        YS.map(([y]) => h('td', { class: 'edit-num' }, numIn(r.dividend, y))),
        h('td', { class: 'edit-num' }, numIn(r, 'exclusion', { pct: true, w: '70px', ph: '100' }), ' %'),
        h('td', { class: 'edit-num' }, numIn(r, 'withholding', { pct: true, w: '70px', ph: '0' }), ' %'),
        h('td', { class: 'num' }, res(`X:prior:R${r.id}:dtl`)), h('td', { class: 'num' }, res(`X:cur:R${r.id}:dtl`)),
        h('td', { class: 'num' }, res(`J:cur:R${r.id}:pl`)), h('td', null, del(d.retained, i)))
    }) : h('tr', null, h('td', { colspan: 11, class: 'muted' }, 'まだありません'))))

  const warns = ['prior', 'cur'].flatMap((y) => (S.calc?.notes?.[y]?.warnings || []).filter((w) => /未実現利益|留保利益/.test(w.text)).map((w) => `［${y === 'cur' ? '当期' : '前期'}］${w.text}`))

  main.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'crumb' }, S.state.group.name), h('h1', null, '連結特有の項目（税効果の自動計算）')),
      h('div', { class: 'tools' }, STATIC ? null : h('button', { id: 'ci-save', class: 'btn btn-primary', hidden: !ST.dirty || null, onclick: () => save(main) }, '保存して再計算'))),
    h('div', { class: 'alert alert-info' },
      '未実現利益の消去と子会社の留保利益は、金額を入れると税効果をこの画面で計算し、注記の内訳・税率差異・増減分析に自動で入ります。',
      '結果の金額を押すと、計算式と参照元（売却元の税率・課税所得など）をたどれます。'),
    h('div', { class: 'alert alert-warn' }, '連結仕訳のExcelにも同じ税効果の仕訳（繰延税金資産「未実現利益」・繰延税金負債「子会社の留保利益」）があると二重になります。どちらか一方で計上してください（重なると確認事項に出ます）。'),
    warns.length ? h('div', { class: 'alert alert-warn' }, h('ul', null, warns.map((w) => h('li', null, w)))) : null,

    h('h2', null, '1. 未実現利益の消去に係る税効果'),
    h('div', { class: 'small sub' },
      '繰延税金資産 ＝ 未実現利益の残高（売却元の売却年度の課税所得が上限）× 売却元の当期の法定実効税率。',
      '税効果適用指針により売却元の売却年度の税率を使い、その後の税率変更では見直しません。',
      '未実現損失（負の金額）は繰延税金負債で、売却元の「その未実現損失を損金に算入する前の課税所得」（課税所得 ＋ 未実現損失）が上限です。',
      '法人税等調整額 ＝ −（当期末 − 前期末）。前々期末を入れると、前期の法人税等調整額も計算します。'),
    h('div', { class: 'tbl-wrap' }, uTable),
    STATIC ? null : h('button', { class: 'btn btn-sm', style: 'margin-top:6px', onclick: () => { d.unrealized.push({ id: nextId(d.unrealized, 'u'), seller: '', buyer: parent?.code || '', label: '', amounts: {} }); ST.dirty = true; render() } }, '＋ 行を追加'),

    h('h2', null, '2. 子会社の留保利益に係る税効果'),
    h('div', { class: 'small sub' },
      '配当で回収する見込みの留保利益について、繰延税金負債 ＝ 配当の見込額 ×（1 − 益金不算入割合）× 親会社の翌期の法定実効税率 ＋ 配当の見込額 × 外国源泉税率。',
      '益金不算入割合の目安：外国子会社配当 95%、国内の完全子法人株式等 100%（空欄は100%）。外国源泉税は租税条約の税率を入れてください。',
      parent ? `親会社：${parent.code} ${companyName(parent.code)}` : ''),
    h('div', { class: 'tbl-wrap' }, rTable),
    STATIC ? null : h('button', { class: 'btn btn-sm', style: 'margin-top:6px', onclick: () => { d.retained.push({ id: nextId(d.retained, 'r'), company: '', label: '', dividend: {}, exclusion: 0.95, withholding: 0 }); ST.dirty = true; render() } }, '＋ 行を追加'),
  )
}
