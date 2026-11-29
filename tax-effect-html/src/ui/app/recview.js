// 税率差異の計算過程の表：各行を「基礎となる金額 × 税率 ＝ 税金、税金 ÷ 税引前利益 ＝ 率」に分けて表示する
import { S, h, V, node, yen, pct, companyName } from '../kit/util.js'

const KIND = {
  income: ['課税所得差異', '所得の差（別表で否認・認容された金額など）× 法定実効税率'],
  tax: ['税額差異', '税額そのもの × 100%'],
  rate: ['税率差異', '税引前利益 ×（子会社の税率 − 親会社の税率）'],
  other: ['その他', ''],
}
const fmtP = (v) => (v === null || v === undefined ? '' : (v < 0 ? '△' : '') + Math.abs(v).toFixed(2) + '%')
const tiny = (v) => v === null || v === undefined || Math.abs(v) < 0.5

function rateCell(d) {
  if (d.rate === null || d.rate === undefined) return h('td')
  if (d.kind === 'rate') {
    const [ti, tp] = d.rate_ids
    return h('td', { class: 'num small' }, '（', V(ti, pct(node(ti)?.value)), ' − ', V(tp, pct(node(tp)?.value)), '）', h('div', { class: 'muted' }, fmtP(d.rate * 100)))
  }
  if (d.kind === 'tax') return h('td', { class: 'num small' }, '100%')
  return h('td', { class: 'num small' }, d.rate_ids[0] ? V(d.rate_ids[0], pct(d.rate)) : pct(d.rate))
}

function formulaText(d, pbt) {
  if (d.base === null || d.base === undefined) return `${yen(d.tax)} ÷ ${yen(pbt)} ＝ ${fmtP(d.pct)}`
  const r = d.kind === 'rate' ? `（${pct(node(d.rate_ids[0])?.value)} − ${pct(node(d.rate_ids[1])?.value)}）` : d.kind === 'tax' ? '100%' : pct(d.rate)
  return `（${yen(d.base)} × ${r}）÷ ${yen(pbt)} ＝ ${fmtP(d.pct)}`
}

/**
 * opts: { baseId, pbtId, rateId, lines:[{id,label,amount,pct,detail,kind}], residualId, otherLine, totalId, title }
 */
export function recDetailTable(opts, state = {}) {
  const pbt = node(opts.pbtId)?.value || 0
  const open = state.open ||= {}
  const wrap = h('div')
  const draw = () => {
    const rows = []
    // 基準の行
    rows.push(h('tr', { class: 'total' },
      h('td', null, '基準'), h('td', null, '税引前当期純利益 × 法定実効税率', opts.baseNote ? h('div', { class: 'small muted' }, opts.baseNote) : null), h('td'),
      h('td', { class: 'num' }, V(opts.pbtId, yen(pbt))), h('td', { class: 'num small' }, V(opts.rateId, pct(node(opts.rateId)?.value))),
      h('td', { class: 'num' }, V(opts.baseId, yen(node(opts.baseId)?.value))),
      h('td', { class: 'small' }, `（${yen(pbt)} × ${pct(node(opts.rateId)?.value)}）÷ ${yen(pbt)} ＝ ${pct(node(opts.rateId)?.value)}`),
      h('td', { class: 'num' }, pct(node(opts.rateId)?.value))))
    for (const l of opts.lines) {
      const det = (l.detail || []).filter((d) => !(tiny(d.tax) && tiny(d.base)))
      const hidden = (l.detail || []).length - det.length
      const isOpen = open[l.id] ?? true
      const k = KIND[l.kind] || KIND.other
      rows.push(h('tr', { class: 'sec', style: 'cursor:pointer', onclick: () => { open[l.id] = !isOpen; draw() } },
        h('td', null, h('span', { class: 'badge' + (l.kind === 'rate' ? ' cls' : '') }, k[0])),
        h('th', { style: 'text-align:left', colspan: 4 }, (isOpen ? '▼ ' : '▶ ') + l.label, h('span', { class: 'small muted', style: 'font-weight:400' }, `　${det.length}件${hidden ? `（0円の${hidden}件は省略）` : ''}`)),
        h('td', { class: 'num vcell', 'data-node': l.id, onclick: (e) => { e.stopPropagation(); window.openNode(l.id) } }, yen(l.amount)),
        h('td', { class: 'small muted' }, k[1]),
        h('td', { class: 'num vcell', 'data-node': l.pct_id, onclick: (e) => { e.stopPropagation(); l.pct_id && window.openNode(l.pct_id) } }, fmtP(l.pct))))
      if (isOpen) {
        for (const d of det) {
          rows.push(h('tr', null, h('td'),
            h('td', { class: 'indent small' }, d.base_id ? h('a', { onclick: () => window.openNode(d.base_id) }, d.label) : d.label),
            h('td', { class: 'small nowrap' }, d.company ? `${d.company} ${companyName(d.company) !== d.company ? companyName(d.company) : ''}` : ''),
            h('td', { class: 'num' }, d.base === null ? '' : (d.base_id ? V(d.base_id, yen(d.base)) : yen(d.base))),
            rateCell(d),
            h('td', { class: 'num vcell', 'data-node': d.node, onclick: () => window.openNode(d.node) }, yen(d.tax)),
            h('td', { class: 'small' }, formulaText(d, pbt)),
            h('td', { class: 'num small' }, fmtP(d.pct))))
        }
      }
    }
    if (opts.otherLine) {
      const o = opts.otherLine
      rows.push(h('tr', { class: 'sec' }, h('td', null, h('span', { class: 'badge' }, 'その他')), h('th', { style: 'text-align:left', colspan: 4 }, 'その他'),
        h('td', { class: 'num' }, yen(o.amount)), h('td', { class: 'small muted' }, '内訳の分かる社外流出と、説明できない差額'), h('td', { class: 'num' }, fmtP(o.pct))))
      for (const d of (o.detail || []).filter((x) => !tiny(x.tax))) {
        rows.push(h('tr', null, h('td'), h('td', { class: 'indent small' }, d.label), h('td', { class: 'small' }, d.company || ''), h('td', { class: 'num' }, d.base === null ? '' : yen(d.base)),
          rateCell(d), h('td', { class: 'num vcell', 'data-node': d.node, onclick: () => window.openNode(d.node) }, yen(d.tax)), h('td', { class: 'small' }, formulaText(d, pbt)), h('td', { class: 'num small' }, fmtP(d.pct))))
      }
    } else if (opts.residualId) {
      const v = node(opts.residualId)?.value || 0
      rows.push(h('tr', { class: 'sec' }, h('td', null, h('span', { class: 'badge warn' }, '差額')), h('th', { style: 'text-align:left', colspan: 4 }, 'その他（差額）'),
        h('td', { class: 'num vcell' + (Math.abs(v) > Math.abs(pbt) * 0.01 ? ' red' : ''), 'data-node': opts.residualId, onclick: () => window.openNode(opts.residualId) }, yen(v)),
        h('td', { class: 'small muted' }, '法人税等合計 − 上の行の合計（説明できない差）'), h('td', { class: 'num' }, pbt ? fmtP(v / pbt * 100) : '')))
    }
    const tot = node(opts.totalId)?.value || 0
    rows.push(h('tr', { class: 'total' }, h('td', null, '合計'), h('th', { style: 'text-align:left', colspan: 4 }, '法人税等合計（税効果会計適用後の法人税等の負担率）'),
      h('td', { class: 'num' }, V(opts.totalId, yen(tot))), h('td', { class: 'small' }, `${yen(tot)} ÷ ${yen(pbt)} ＝ ${pbt ? fmtP(tot / pbt * 100) : ''}`),
      h('td', { class: 'num' }, pbt ? fmtP(tot / pbt * 100) : '')))
    wrap.replaceChildren(
      h('div', { class: 'row', style: 'margin-bottom:6px' },
        h('button', { class: 'btn btn-sm', onclick: () => { opts.lines.forEach((l) => { open[l.id] = true }); draw() } }, 'すべて開く'),
        h('button', { class: 'btn btn-sm', onclick: () => { opts.lines.forEach((l) => { open[l.id] = false }); draw() } }, 'すべて閉じる'),
        h('span', { class: 'small muted' }, '行を押すと内訳を開閉します。金額・率を押すと右の欄で計算過程と出典をたどれます。')),
      h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['区分', '項目', '会社', '基礎となる金額（円）', '税率', '税金（円）', '計算式（税金 ÷ 税引前利益）', '率'].map((t) => h('th', null, t)))),
        h('tbody', null, rows))))
  }
  draw()
  return wrap
}
