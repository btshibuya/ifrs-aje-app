// 連結注記（内訳・繰越期限別・税率差異・税率変更・実効税率）と、会社別・項目別のドリルダウン
import { S, h, V, VC, node, unitVal, unitLabel, pct, yen, seg, companyName, toast, STATIC } from '../kit/util.js'
import { recDetailTable } from './recview.js'

const N = { mode: 'note', pivotYear: 'cur', diff: false, recDetail: false, recYear: 'cur', recState: {} }
const fmtP = (v) => (v < 0 ? '△' : '') + Math.abs(v).toFixed(2) + '%'

// 会社別に分けた値を、検証パネルで開けるノードとして登録する
function subNode(cell, code) {
  const id = `X:${cell.id}:${code}`
  const by = cell.by.filter((b) => b.company === code)
  if (!S.calc.trace[id]) {
    S.calc.trace[id] = {
      id, label: `${cell.label}（${code} ${companyName(code)}）`, value: by.reduce((s, b) => s + b.value, 0),
      formula: by.map((b, k) => (Math.abs(b.value - (node(b.node)?.value ?? b.value)) > 0.5 ? '− ' : k ? '＋ ' : '') + `{${k}}`).join(' ') || '0',
      refs: by.map((b) => b.node), src: null, unit: 'yen', kind: 'calc',
    }
  }
  return id
}

function breakdownTable() {
  const notes = S.calc.notes
  const ys = ['prior', 'cur']
  const showDiff = N.diff
  const labelsOf = (key) => {
    const out = []
    for (const y of ys) for (const r of notes[y].breakdown[key]) if (!out.includes(r.label)) out.push(r.label)
    return out
  }
  // 表示額は計算側（consol._display）で決めた値を使う（Excel出力と同じ。端数調整も同じ）
  const shown = (y, id) => notes[y].display[id]?.shown
  const fmt = (v) => (v === undefined || v === null ? '－' : yen(v))
  const cellTd = (y, id, merged) => {
    const d = notes[y].display[id]
    const td = VC(id, fmt(d?.shown))
    if (d?.adj) { td.append(h('sup', { class: 'red', title: `端数調整 ${d.adj > 0 ? '+' : ''}${d.adj}（合計に合わせるため、この行で調整）` }, '※')) }
    if (merged?.length) td.title = `「その他」にまとめた項目：${merged.join('、')}`
    return td
  }
  const diffTd = (a, b) => showDiff ? h('td', { class: 'num small' + ((b ?? 0) - (a ?? 0) < 0 ? ' red' : '') }, a === undefined && b === undefined ? '' : yen((b ?? 0) - (a ?? 0))) : null
  const rowOf = (label, cells, cls, indent = true) => h('tr', { class: cls || '' }, h('td', { class: indent ? 'indent' : '' }, label, cells.cur?.merged?.length || cells.prior?.merged?.length ? h('span', { class: 'small muted' }, '（集約）') : null),
    ys.map((y) => cells[y] ? cellTd(y, cells[y].id, cells[y].merged) : h('td', { class: 'num' }, '－')), diffTd(cells.prior ? shown('prior', cells.prior.id) : undefined, cells.cur ? shown('cur', cells.cur.id) : undefined))
  const idRow = (label, key, cls) => rowOf(label, Object.fromEntries(ys.map((y) => [y, { id: notes[y].breakdown[key] }])), cls, false)
  const cellOf = (y, key, label) => notes[y].breakdown[key].find((r) => r.label === label)
  const body = []
  const span = showDiff ? 4 : 3
  body.push(h('tr', { class: 'sec' }, h('th', { colspan: span }, '繰延税金資産')))
  for (const l of labelsOf('dta_rows')) body.push(rowOf(l, Object.fromEntries(ys.map((y) => [y, cellOf(y, 'dta_rows', l)]))))
  body.push(rowOf('税務上の繰越欠損金（注）', Object.fromEntries(ys.map((y) => [y, notes[y].breakdown.nol]))))
  body.push(idRow('繰延税金資産小計', 'dta_sub', 'total'))
  body.push(rowOf('税務上の繰越欠損金に係る評価性引当額（注）', Object.fromEntries(ys.map((y) => [y, notes[y].breakdown.va_nol]))))
  body.push(rowOf('将来減算一時差異等の合計に係る評価性引当額', Object.fromEntries(ys.map((y) => [y, notes[y].breakdown.va_temp]))))
  body.push(idRow('評価性引当額小計', 'va_sub', 'total'))
  body.push(idRow('繰延税金資産合計', 'dta_total', 'total'))
  body.push(h('tr', { class: 'sec' }, h('th', { colspan: span }, '繰延税金負債')))
  for (const l of labelsOf('dtl_rows')) body.push(rowOf(l, Object.fromEntries(ys.map((y) => [y, cellOf(y, 'dtl_rows', l)]))))
  body.push(idRow('繰延税金負債合計', 'dtl_total', 'total'))
  body.push(idRow('繰延税金資産（負債）の純額', 'net', 'total'))
  const anyAdj = ys.some((y) => Object.values(notes[y].display).some((d) => d.adj))
  return h('div', null, h('table', { class: 'tbl note-tbl', id: 'tbl-breakdown' }, h('thead', null, h('tr', null, h('th', null, ''), ys.map((y) => h('th', null, S.state.group.labels[y], h('br'), `（${S.state.group.period_names[y]}）`)), showDiff ? h('th', null, '増減') : null)), h('tbody', null, body),
    h('tfoot', null, h('tr', { class: 'sec' }, h('th', { colspan: span }, '（参考）連結貸借対照表の計上額（国税は通算グループ、それ以外は会社ごとに相殺）')), idRow('繰延税金資産', 'bs_dta'), idRow('繰延税金負債', 'bs_dtl'))),
    anyAdj ? h('div', { class: 'small sub' }, '※ 端数調整した行（合計に合わせるため、内訳の最も大きい行で調整。押すと調整前の計算を確認できます）') : null)
}

function vaChange() {
  return ['cur', 'prior'].map((y) => {
    const vc = S.calc.notes[y].va_change
    const tot = node(vc.total)
    const top = vc.rows.filter((r) => Math.abs(r.value) >= 1).slice(0, 2)
    const u = unitLabel()
    const dir = (v) => (v >= 0 ? '増加' : '減少')
    return h('div', { class: 'card' }, h('h3', null, `${S.state.group.labels[y]}（${S.state.group.period_names[y]}）`),
      !vc.rows.some((r) => r.has_prev) ? h('div', { class: 'muted small' }, '前年度のデータがないため作れません') :
        h('p', { style: 'line-height:1.9' }, '評価性引当額が ', V(vc.total, unitVal(Math.abs(tot.value))), ` ${u}${dir(tot.value)}しております。`,
          top.length ? ['この' + dir(tot.value) + 'の主な内容は、', top.map((r, i) => [i ? '、' : '', `${r.name}において${r.kind}に係る評価性引当額が `, V(r.id, unitVal(Math.abs(r.value))), ` ${u}${dir(r.value)}したこと`]), 'によるものであります。'] : ''),
      h('details', null, h('summary', { class: 'small' }, '会社別・種類別の増減（文案の根拠）'),
        h('table', { class: 'tbl', style: 'max-width:760px' }, h('thead', null, h('tr', null, ['会社', '種類', `増減（${u}）`].map((x) => h('th', null, x)))),
          h('tbody', null, vc.rows.map((r) => h('tr', null, h('td', null, `${r.company} ${r.name}`), h('td', null, r.kind), VC(r.id, unitVal(r.value))))))),
      h('div', { class: 'small muted' }, '※ 文案です。増減の理由（業績の悪化・回収可能性の見直しなど）を加えてください。'))
  })
}

function copyTable(id) {
  const t = document.getElementById(id)
  if (!t) return
  const tsv = [...t.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => c.innerText.replace(/[※\n]/g, '').trim()).join('\t')).join('\n')
  navigator.clipboard?.writeText(tsv).then(() => toast('表をコピーしました（Excel・Wordに貼り付けできます）'), () => toast('コピーできませんでした'))
}

function pivotTable(y) {
  const b = S.calc.notes[y].breakdown
  const cos = [...S.calc.companies.map((c) => c.code)]
  const extra = new Set()
  const allCells = [...b.dta_rows, b.nol, b.va_nol, b.va_temp, ...b.dtl_rows]
  for (const c of allCells) for (const x of c.by) if (!cos.includes(x.company)) extra.add(x.company)
  const cols = [...cos, ...extra]
  const row = (cell, label, cls) => h('tr', { class: cls || '' }, h('td', { class: cls ? '' : 'indent' }, label || cell.label), VC(cell.id, unitVal(cell.value)),
    cols.map((co) => { const has = cell.by.some((x) => x.company === co); if (!has) return h('td', { class: 'num muted' }, ''); const id = subNode(cell, co); return VC(id, unitVal(node(id).value)) }))
  const sumRow = (label, cells, sign = 1) => h('tr', { class: 'total' }, h('td', null, label), h('td', { class: 'num' }, unitVal(sign * cells.reduce((s, c) => s + c.value, 0))),
    cols.map((co) => h('td', { class: 'num' }, unitVal(sign * cells.reduce((s, c) => s + c.by.filter((x) => x.company === co).reduce((a, x) => a + x.value, 0), 0)))))
  return h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, h('th', null, ''), h('th', null, '連結'), cols.map((c) => h('th', null, c, h('div', { class: 'small', style: 'font-weight:400' }, companyName(c)))))),
    h('tbody', null,
      h('tr', { class: 'sec' }, h('th', { colspan: cols.length + 2 }, '繰延税金資産')),
      b.dta_rows.map((c) => row(c)), row(b.nol, '税務上の繰越欠損金'),
      sumRow('繰延税金資産小計', [...b.dta_rows, b.nol]),
      row(b.va_nol, '税務上の繰越欠損金に係る評価性引当額'), row(b.va_temp, '将来減算一時差異等の合計に係る評価性引当額'),
      sumRow('繰延税金資産合計', [...b.dta_rows, b.nol, b.va_nol, b.va_temp]),
      h('tr', { class: 'sec' }, h('th', { colspan: cols.length + 2 }, '繰延税金負債')),
      b.dtl_rows.map((c) => row(c)), sumRow('繰延税金負債合計', b.dtl_rows))))
}

function expiryTable(y) {
  const e = S.calc.notes[y].expiry
  const row = (key, label) => h('tr', { class: key === 'rec' ? 'total' : '' }, h('td', null, label), e.rows[key].map((c) => VC(c.id, unitVal(c.value))), VC(e.totals[key], unitVal(node(e.totals[key]).value)))
  return h('div', null, h('h3', null, `${S.state.group.labels[y]}（${S.state.group.period_names[y]}）`),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', null, ''), e.buckets.map((b) => h('th', null, b)), h('th', null, '合計'))),
      h('tbody', null, row('gross', '税務上の繰越欠損金（a）'), row('va', '評価性引当額'), row('rec', '繰延税金資産')))),
    h('div', { class: 'small sub' }, '（a）税務上の繰越欠損金は、法定実効税率を乗じた額です。'))
}

function recTable() {
  const n = S.calc.notes
  const ys = ['prior', 'cur']
  const labels = []
  for (const y of ys) for (const r of n[y].rec?.rows || []) if (!labels.includes(r.label)) labels.push(r.label)
  const cell = (y, label) => {
    const r = n[y].rec?.rows.find((x) => x.label === label)
    if (!r) return h('td', { class: 'num' }, '－')
    return h('td', { class: 'num vcell', 'data-node': r.pct_id, title: `税金 ${yen(r.amount)}円 ÷ 税金等調整前当期純利益（押すと計算過程）`, onclick: () => window.openNode(r.pct_id) }, r.pct === null ? '' : fmtP(r.pct))
  }
  const head = (y) => {
    const rec = n[y].rec
    const tags = []
    if (rec?.loss) tags.push(h('div', { class: 'badge warn' }, '税金等調整前当期純損失'))
    if (rec?.omit_allowed) tags.push(h('div', { class: 'badge ok', title: '差異が法定実効税率の5%以下' }, '注記を省略できる差'))
    return h('th', null, S.state.group.labels[y], tags)
  }
  return h('table', { class: 'tbl note-tbl', id: 'tbl-rec' }, h('thead', null, h('tr', null, h('th', null, ''), ys.map(head))),
    h('tbody', null,
      h('tr', null, h('td', null, '法定実効税率'), ys.map((y) => n[y].rec ? VC(n[y].rec.base_id, fmtP(n[y].rec.base_pct)) : h('td'))),
      h('tr', { class: 'sec' }, h('th', { colspan: 3 }, '（調整）')),
      labels.map((l) => h('tr', null, h('td', { class: 'indent' }, l), ys.map((y) => cell(y, l)))),
      h('tr', { class: 'total' }, h('td', null, '税効果会計適用後の法人税等の負担率'), ys.map((y) => n[y].rec ? VC(n[y].rec.burden_id, n[y].rec.total_pct === null ? '' : fmtP(n[y].rec.total_pct)) : h('td'))),
      h('tr', null, h('td', { class: 'small sub' }, '（参考）税金等調整前当期純利益'), ys.map((y) => n[y].rec ? VC(n[y].rec.pbt, unitVal(n[y].rec.pbt_value)) : h('td'))),
      h('tr', null, h('td', { class: 'small sub' }, '（参考）法人税等合計'), ys.map((y) => n[y].rec ? VC(n[y].rec.actual, unitVal(node(n[y].rec.actual).value)) : h('td'))),
      h('tr', null, h('td', { class: 'small sub' }, '（参考）その他のうち差額（内訳不明）'), ys.map((y) => n[y].rec ? VC(n[y].rec.residual_id, unitVal(node(n[y].rec.residual_id).value)) : h('td')))))
}

function rateChange() {
  return ['cur', 'prior'].map((y) => {
    const rc = S.calc.notes[y].rate_change
    const law = Math.abs(rc.law_total.value) >= 1
    const amt = (cell) => V(cell.id, unitVal(Math.abs(cell.value)))
    const dir = (v, inc, dec) => (v >= 0 ? inc : dec)
    return h('div', { class: 'card' }, h('h3', null, `${S.state.group.labels[y]}（${S.state.group.period_names[y]}）`),
      law ? h('p', { style: 'line-height:1.9' },
        '（成立した税制改正の名称・内容を記載）に伴い、繰延税金資産及び繰延税金負債の計算に使用する法定実効税率を変更しております。',
        'この税率変更により、繰延税金資産の金額（繰延税金負債の金額を控除した金額）は ', amt(rc.law_total), ` ${unitLabel()}${dir(rc.law_total.value, '増加', '減少')}し、`,
        '法人税等調整額が ', amt(rc.law_pl), ` ${unitLabel()}${dir(rc.law_pl.value, '減少', '増加')}`,
        Math.abs(rc.law_oci.value) >= 1 ? ['、その他有価証券評価差額金等が ', amt(rc.law_oci), ` ${unitLabel()}${dir(rc.law_oci.value, '増加', '減少')}`] : '',
        'しております。') : h('div', { class: 'alert alert-ok' }, '税法の改正（前期末までに成立した税法との差）による繰延税金資産・負債の修正はありません。この注記は不要です。'),
      h('table', { class: 'tbl', style: 'max-width:980px' }, h('thead', null, h('tr', null, ['会社', '改正前（前期の翌々期以降）', '税法の改正前', '翌期解消分', '翌々期以降', '純額の増減（すべて）', 'うち税法の改正'].map((x) => h('th', null, x)))),
        h('tbody', null, rc.companies.map((c) => h('tr', { class: Math.abs(c.all) >= 1 ? '' : 'excluded' }, h('td', null, `${c.code} ${c.name}`),
          h('td', { class: 'num' }, pct(c.old)), h('td', { class: 'num' }, pct(c.old_law)), h('td', { class: 'num' }, pct(c.near)), h('td', { class: 'num' }, pct(c.far)),
          VC(`${c.p}:rc_total`, yen(c.all)), VC(`${c.p}:rcl_total`, yen(c.law)))))),
      h('div', { class: 'small sub' }, '「すべて」は外形標準課税の適用開始・所在地の変更など会社の状況の変化を含み、税率差異の「税率変更による期末繰延税金資産の修正」に使います。注記の文章は「うち税法の改正」で作ります。'))
  })
}

function etrTable() {
  const rows = S.calc.notes.cur.etr
  const prior = Object.fromEntries(S.calc.notes.prior.etr.map((e) => [e.code, e]))
  return h('table', { class: 'tbl', style: 'max-width:1000px' },
    h('thead', null, h('tr', null, ['会社', '区分', '前期 当期適用', '当期 当期適用', '当期 翌期解消', '当期 翌々期以降', '会社区分（当期）'].map((x) => h('th', null, x)))),
    h('tbody', null, rows.map((e) => h('tr', null, h('td', null, `${e.code} ${e.name}`), h('td', { class: 'small' }, [e.is_parent && '親会社（税率差異の基準）', e.tsg && 'グループ通算'].filter(Boolean).join('・')),
      prior[e.code] ? VC(prior[e.code].ids.current, pct(prior[e.code].current)) : h('td'),
      VC(e.ids.current, pct(e.current)), VC(e.ids.near, pct(e.near)), VC(e.ids.far, pct(e.far)),
      h('td', null, `分類${e.classification}`, e.class_nat ? h('span', { class: 'small muted' }, `（国税：分類${e.class_nat}）`) : null)))))
}

// ---- （参考）繰延税金資産・負債の増減分析（前期末 → 当期末） -----------------------------
function movementTable() {
  const m = S.calc.notes.cur.movement
  if (!m) return h('div', { class: 'muted' }, '前期のデータがないため作れません')
  const cols = [['open', '前期末'], ['rate', '税率変更'], ['journal', '連結仕訳・連結特有の項目'], ['change', '一時差異等の増減（発生・解消）'], ['close', '当期末']]
  const cell = (id) => VC(id, unitVal(node(id)?.value))
  const shown = (sec) => m.rows.filter((r) => r.section === sec && (N.mvAll || !r.zero))
  const body = []
  const head = (t) => body.push(h('tr', { class: 'sec' }, h('th', { colspan: cols.length + 1, style: 'text-align:left' }, t)))
  const line = (r) => body.push(h('tr', { 'data-row': 'mv-' + r.key }, h('td', null, r.label), cols.map(([k]) => cell(r[k]))))
  const tot = (label, t, cls = 'total') => body.push(h('tr', { class: cls }, h('th', { style: 'text-align:left' }, label), cols.map(([k]) => cell(t[k]))))
  head('繰延税金資産'); shown('dta').forEach(line)
  head('評価性引当額'); shown('va').forEach(line)
  tot('繰延税金資産合計', m.totals.dta)
  head('繰延税金負債'); shown('dtl').forEach(line)
  tot('繰延税金負債合計', m.totals.dtl)
  tot('繰延税金資産（負債）の純額', m.totals.net, 'total grand')
  const rc = m.recon
  return h('div', { class: 'stack' },
    h('div', { class: 'row' }, h('span', { class: 'small muted' }, `（単位：${unitLabel()}）`),
      h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: N.mvAll, onchange: (e) => { N.mvAll = e.target.checked; notesPage(document.getElementById('main')) } }), ' 増減のない行も表示'),
      h('button', { class: 'btn btn-sm', onclick: () => copyTable('tbl-mv') }, '表をコピー')),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl', id: 'tbl-mv' },
      h('thead', null, h('tr', null, h('th', null, ''), cols.map(([, l]) => h('th', null, l)))), h('tbody', null, body))),
    h('div', { class: 'small sub' },
      '税率変更：当期末の一時差異等に、当期の税率と改正前の税率をそれぞれあてはめた差（項目ごと・会社ごと）。',
      '連結仕訳・連結特有の項目：連結仕訳の繰延税金（当期末 − 前期末）と、未実現利益・子会社の留保利益の自動計算。',
      '一時差異等の増減：残り（当期末 − 前期末 − 税率変更 − 連結仕訳）。一時差異の発生・解消、回収可能性の見直しを含みます。'),
    h('h3', null, '純額の増減の内訳'),
    h('table', { class: 'tbl', style: 'max-width:640px' }, h('tbody', null,
      h('tr', null, h('td', null, '純額の増減（当期末 − 前期末）'), cell(rc.dnet)),
      h('tr', null, h('td', null, '　法人税等調整額によるもの（符号を反転）'), cell(rc.pl)),
      h('tr', null, h('td', null, '　その他の包括利益（評価差額金等）によるもの'), cell(rc.oci)),
      h('tr', { class: Math.abs(node(rc.other)?.value || 0) >= 1 ? 'warn' : '' }, h('td', null, '　その他（開始仕訳・新規連結・換算差額など）'), cell(rc.other)))),
    Math.abs(node(rc.other)?.value || 0) >= 1 ? h('div', { class: 'small red' }, '「その他」があります。開始仕訳（利益剰余金に直接計上した税効果）や新規連結など、法人税等調整額を通らない増減がないか確認してください。') : null)
}

export function notesPage(main) {
  if (!S.calc?.notes) { main.replaceChildren(h('div', null, '計算中…')); return }
  const n = S.calc.notes
  const warn = [...n.cur.warnings.map((w) => ({ ...w, y: '当期' })), ...n.prior.warnings.map((w) => ({ ...w, y: '前期' }))]
  const tsg = S.calc.companies.some((c) => c.tsg)
  const render = () => notesPage(main)
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('div', null, h('div', { class: 'crumb' }, S.state.group.name), h('h1', null, '連結注記（税効果会計関係）')),
      h('div', { class: 'tools' }, STATIC ? h('span', { class: 'small muted' }, 'Excel出力・印刷はパソコンで起動したときに使えます') : [h('a', { class: 'btn btn-primary', href: '/api/export.xlsx' }, 'Excelに出力（数式つき）'),
        h('a', { class: 'btn', href: '/api/export.html', title: 'いまのデータを、ブラウザで開くだけで見られる1つのファイル（HTML）にします。レビュー担当者・監査人に渡すときに。保存・取込みはできません' }, '閲覧用HTML（1ファイル）'),
        h('button', { class: 'btn', onclick: () => window.print() }, '印刷')])),
    h('div', { class: 'alert alert-info' }, '金額・率を押すと、右の欄に計算式と参照元が出ます。参照元をたどると、会社別 → 項目別 → 申告書PDFの該当箇所まで確認できます。参照している箇所は画面上で黄色く表示されます。'),
    warn.length ? h('details', { class: 'alert alert-warn', open: warn.length < 6 }, h('summary', null, `確認事項 ${warn.length}件`), h('ul', null, warn.map((w) => h('li', null, `［${w.y}・${w.company}］${w.text}`)))) : null,
    h('h2', null, '1. 繰延税金資産及び繰延税金負債の発生の主な原因別の内訳'),
    h('div', { class: 'row', style: 'margin-bottom:8px' }, seg([['note', '注記の形'], ['pivot', '会社別に展開']], N.mode, (m) => { N.mode = m; render() }),
      N.mode === 'pivot' ? seg([['cur', '当期'], ['prior', '前期']], N.pivotYear, (y) => { N.pivotYear = y; render() }) : null,
      N.mode === 'note' ? h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: N.diff, onchange: (e) => { N.diff = e.target.checked; render() } }), ' 増減の列') : null,
      N.mode === 'note' ? h('button', { class: 'btn btn-sm', onclick: () => copyTable('tbl-breakdown') }, '表をコピー') : null,
      h('span', { class: 'small muted' }, `（単位：${unitLabel()}）`)),
    N.mode === 'note' ? breakdownTable() : pivotTable(N.pivotYear),
    h('h2', null, '（参考）評価性引当額の変動の主な内容（文案）'),
    h('div', { class: 'stack' }, vaChange()),
    h('h2', null, '（注）税務上の繰越欠損金及びその繰延税金資産の繰越期限別の金額'),
    h('div', { class: 'small muted' }, `（単位：${unitLabel()}）`),
    h('div', { class: 'stack' }, expiryTable('prior'), expiryTable('cur')),
    h('h2', null, '2. 法定実効税率と税効果会計適用後の法人税等の負担率との間に重要な差異があるときの、当該差異の原因となった主要な項目別の内訳'),
    h('div', { class: 'row', style: 'margin-bottom:6px' }, h('button', { class: 'btn btn-sm', onclick: () => copyTable('tbl-rec') }, '表をコピー'),
      h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: N.recDetail, onchange: (e) => { N.recDetail = e.target.checked; render() } }), ' 計算過程を表示（会社別・項目別）'),
      N.recDetail ? seg([['cur', '当期'], ['prior', '前期']], N.recYear, (y) => { N.recYear = y; render() }) : null),
    recTable(),
    N.recDetail && n[N.recYear].rec ? h('div', { class: 'card', style: 'margin-top:10px' },
      h('h3', null, `税率差異の計算過程（${S.state.group.labels[N.recYear]}）`),
      h('div', { class: 'small sub' }, '親会社の法定実効税率を基準に、各社・連結仕訳の項目を「基礎となる金額 × 税率」で税金にし、連結の税金等調整前当期純利益で割って率にします。',
        '「連結子会社との税率差異」は、子会社ごとに 税引前利益 ×（子会社の税率 − 親会社の税率）です。'),
      recDetailTable({ baseId: `C:${N.recYear}:rec:base`, pbtId: n[N.recYear].rec.pbt, rateId: n[N.recYear].rec.base_id,
        lines: n[N.recYear].rec.rows.filter((x) => !x.is_other).map((x) => ({ ...x })), otherLine: n[N.recYear].rec.rows.find((x) => x.is_other),
        totalId: n[N.recYear].rec.actual, baseNote: '親会社の当期の法定実効税率' }, N.recState)) : null,
    h('h2', null, '3. 法人税等の税率の変更による繰延税金資産及び繰延税金負債の金額の修正'),
    h('div', { class: 'stack' }, rateChange()),
    tsg ? [h('h2', null, '4. 法人税及び地方法人税の会計処理又はこれらに関する税効果会計の会計処理'),
      h('div', { class: 'card' }, h('p', null, '当社及び一部の国内連結子会社は、グループ通算制度を適用しております。また、「グループ通算制度を適用する場合の会計処理及び開示に関する取扱い」（実務対応報告第42号）に従って、法人税及び地方法人税の会計処理又はこれらに関する税効果会計の会計処理並びに開示を行っております。'),
        h('div', { class: 'small muted' }, '※ 文例です。実際の記載内容は各社で確認してください。'))] : null,
    h('h2', null, '（参考）各社の法定実効税率と会社区分'),
    etrTable(),
    h('h2', null, '（参考）繰延税金資産・負債の増減分析（前期末 → 当期末）'),
    movementTable(),
  )
}
