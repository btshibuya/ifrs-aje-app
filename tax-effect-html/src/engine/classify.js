// 会社区分（企業会計基準適用指針第26号）の判定（Python 版 taxnote/classify.py を移したもの）
//
// 判定の順番と条件をすべて「判定の記録（steps）」に残し、画面でどの条件で決まったかを確認できるようにする。
// 最終的な区分は利用者が上書きできる（理由の入力を必須にする）。
import { c0, g, fl, truthy, toFloat } from './py.js'

export const PERIOD_LABELS = ['3期前', '2期前', '前期', '当期']

export const DEFAULT_INPUT = {
  history: PERIOD_LABELS.map(() => ({ income: 0, temporary: 0 })),
  sufficient_multiple: 1.0,
  loss_materiality: 0,
  env_change: false,
  expired_past3: false,
  expire_expected: null,
  loss_temporary_cause: false,
  next_year_loss_expected: false,
  volatile: null,
  volatility_ratio: 2.0,
  override: null,
  override_reason: '',
}

const _yen = (v) => `${c0(v)}円`

/** 会社区分を判定する（deductibleTotal：期末の将来減算一時差異の合計、nolExpiringNext：翌期中に期限が切れる欠損金） */
export function decide(inp, deductibleTotal, nolExpiringNext) {
  const x = { ...JSON.parse(JSON.stringify(DEFAULT_INPUT)), ...(inp || {}) }
  let hist = truthy(x.history) ? x.history : []
  hist = [...hist, ...Array(4).fill({ income: 0, temporary: 0 })].slice(0, 4)
  const incomes = hist.map((h) => fl(h.income))
  const temps = hist.map((h) => fl(h.temporary))
  const adj = incomes.map((i, k) => i - temps[k])
  const mat = fl(x.loss_materiality)
  const sigLoss = incomes.map((inc) => inc < 0 && -inc > mat)
  const steps = []
  const step = (rule, cond, ok, detail) => { steps.push({ rule, cond, result: ok, detail }); return ok }

  const histTxt = [0, 1, 2, 3].map((k) => `${PERIOD_LABELS[k]} ${_yen(incomes[k])}`).join('、')
  const adjTxt = [0, 1, 2, 3].map((k) => `${PERIOD_LABELS[k]} ${_yen(adj[k])}`).join('、')

  let expExpected = x.expire_expected
  const expAuto = expExpected === null || expExpected === undefined
  if (expAuto) expExpected = nolExpiringNext > mat && nolExpiringNext > 0

  // 分類5
  const allLoss = sigLoss.every(Boolean)
  const c5 = step('分類5（第15項）', '過去3年及び当期のすべてで重要な税務上の欠損金があり、翌期も重要な欠損金が見込まれる',
    allLoss && truthy(x.next_year_loss_expected),
    `課税所得：${histTxt}／重要性の基準 ${_yen(mat)}／翌期の欠損見込み：` +
    `${truthy(x.next_year_loss_expected) ? 'あり' : 'なし'}`)
  if (c5) return _result(5, steps, x, adj)

  // 分類4の要件
  const anyLoss = sigLoss.some(Boolean)
  const c4 = step('分類4の要件（第26項）',
    '過去3年又は当期に重要な欠損金がある／過去3年に重要な欠損金の期限切れがある／当期末に重要な欠損金の期限切れが見込まれる',
    anyLoss || truthy(x.expired_past3) || truthy(expExpected),
    `欠損のある期：${[0, 1, 2, 3].filter((k) => sigLoss[k]).map((k) => PERIOD_LABELS[k]).join('、') || 'なし'}／` +
    `過去3年の期限切れ：${truthy(x.expired_past3) ? 'あり' : 'なし'}／` +
    `期限切れ見込み：${truthy(expExpected) ? 'あり' : 'なし'}` +
    (expAuto ? `（自動：翌期に期限が切れる欠損金 ${_yen(nolExpiringNext)}）` : '（入力）'))
  if (c4) {
    const exc = step('例外（第28項・第29項）', '重要な欠損金が臨時的な原因により生じたもので、それを除けば分類2・3にあたる',
      truthy(x.loss_temporary_cause),
      '臨時的な原因：' + (truthy(x.loss_temporary_cause) ? 'あり → 臨時的な原因を除いた課税所得で分類2・3を判定する' : 'なし'))
    if (!exc) return _result(4, steps, x, adj)
    if (adj.some((a) => a <= 0)) {
      step('例外の適用可否', '臨時的な原因を除いた課税所得がすべての期で正', false, `臨時的な原因を除いた課税所得：${adjTxt}`)
      return _result(4, steps, x, adj)
    }
    return _class23(steps, x, adj, adjTxt, true)
  }

  // 分類1
  const mult = truthy(x.sufficient_multiple) ? toFloat(x.sufficient_multiple) : 1
  const need = deductibleTotal * mult
  const c1Income = incomes.every((inc) => inc >= need)
  const c1 = step('分類1（第17項）', '過去3年及び当期のすべてで、期末の将来減算一時差異を十分に上回る課税所得があり、経営環境に著しい変化がない',
    c1Income && !truthy(x.env_change),
    `課税所得：${histTxt}／期末の将来減算一時差異 ${_yen(deductibleTotal)} × ${g(mult)} ＝ ${_yen(need)}／` +
    `経営環境の著しい変化：${truthy(x.env_change) ? 'あり' : 'なし'}`)
  if (c1) return _result(1, steps, x, adj)
  return _class23(steps, x, adj, adjTxt, false)
}

function _class23(steps, x, adj, adjTxt, exception) {
  let vol = x.volatile
  const volAuto = vol === null || vol === undefined
  const ratio = truthy(x.volatility_ratio) ? toFloat(x.volatility_ratio) : 2.0
  if (volAuto) {
    const pos = adj.filter((a) => a > 0)
    vol = pos.length < adj.length || (pos.length ? Math.max(...pos) / Math.min(...pos) > ratio : true)
  }
  const detail = `臨時的な原因を除いた課税所得：${adjTxt}／大きく増減：` +
    (truthy(vol) ? 'あり' : 'なし') +
    (volAuto ? `（自動：最大÷最小が ${g(ratio)} 倍を超えるか、0以下の期があれば「あり」）` : '（入力）') +
    `／経営環境の著しい変化：${truthy(x.env_change) ? 'あり' : 'なし'}`
  const c2 = !truthy(vol) && !truthy(x.env_change)
  steps.push({ rule: '分類2（第19項）' + (exception ? '・第28項' : ''),
    cond: '臨時的な原因を除いた課税所得が安定的に生じており、経営環境に著しい変化がない', result: c2, detail })
  if (c2) return _result(2, steps, x, adj)
  steps.push({ rule: '分類3（第22項）' + (exception ? '・第29項' : ''),
    cond: '臨時的な原因を除いた課税所得が大きく増減している（分類1・2・4・5にあたらない）', result: true, detail })
  return _result(3, steps, x, adj)
}

function _result(cls, steps, x, adj) {
  const ov = x.override
  const final = truthy(ov) ? Math.trunc(Number(ov)) : cls
  return {
    suggested: cls,
    final,
    overridden: truthy(ov) && Math.trunc(Number(ov)) !== cls,
    override_reason: x.override_reason || '',
    steps,
    adjusted_income: adj,
    period_labels: PERIOD_LABELS,
  }
}
