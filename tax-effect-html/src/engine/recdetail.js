// 税率差異の各行の計算過程（基礎となる金額 × 税率 ＝ 税金、税金 ÷ 税引前利益 ＝ 率）（Python 版 taxnote/recdetail.py を移したもの）

export const KIND_LABELS = { income: '課税所得差異', tax: '税額差異', rate: '税率差異', other: 'その他' }

export function detailRows(tr, nodeIds, pbt) {
  const rows = []
  for (const [nid, sign] of nodeIds) {
    for (const [cid, s] of tr.components(nid, sign)) {
      const n = tr.nodes[cid]
      const m = n.meta
      const tax = s * n.value
      if (m) {
        rows.push({ node: cid, label: m.base_label, company: m.company ?? null, kind: m.kind,
          base: s * m.base, base_id: m.base_id, rate: m.rate, rate_text: m.rate_text,
          rate_ids: m.rate_ids, tax, pct: pbt ? tax / pbt * 100 : null })
      } else {
        rows.push({ node: cid, label: n.label, company: null, kind: 'other', base: null, base_id: null,
          rate: null, rate_text: '', rate_ids: [], tax, pct: pbt ? tax / pbt * 100 : null })
      }
    }
  }
  return rows
}

export function lineKind(rows) {
  const kinds = new Set(rows.map((r) => r.kind))
  return kinds.size === 1 ? [...kinds][0] : 'other'
}

export const PCT_FORMULA = {
  tax: ['{0} × 100% ÷ {1}', '税額差異：均等割・税額控除などは税額そのものが差異になるため、税額 × 100% を税金等調整前当期純利益で割る'],
  income: ['{0} ÷ {1}', '課税所得差異：{0} は「所得の差（別表で否認・認容された金額など）× 法定実効税率」の合計。それを税金等調整前当期純利益で割る'],
  rate: ['{0} ÷ {1}', '税率差異：{0} は「各社の税引前利益 ×（子会社の税率 − 親会社の税率）」の合計。それを税金等調整前当期純利益で割る'],
  other: ['{0} ÷ {1}', '注記の「その他」の率は、各行を四捨五入した率の合計が負担率に合うように調整して表示する'],
}

/** 税率差異の各行の率：税金 ÷ 税金等調整前当期純利益（計算過程を確認できるノード） */
export function pctNode(tr, P, amountId, label, kind, pbtId) {
  const nid = `${P}:recpct:${label}`
  const pbt = tr.get(pbtId)
  const [f, note] = PCT_FORMULA[kind] || PCT_FORMULA.other
  tr.addk(nid, `${label}（率）`, pbt ? tr.get(amountId) / pbt : 0.0, pbt ? f : '税金等調整前当期純利益が0のため計算できません',
    [amountId, pbtId], { unit: 'rate', note })
  tr.nodes[nid].pct = [amountId, pbtId]
  return nid
}
