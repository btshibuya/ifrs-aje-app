// 繰延税金資産の回収可能性（スケジューリング）（Python 版 taxnote/recover.py を移したもの）
//
// 会社区分ごとの扱い（企業会計基準適用指針第26号）
//   分類1：すべて回収可能／分類2：スケジューリング可能な将来減算一時差異は回収可能／
//   分類3：おおむね5年以内（最長10年）の見積額の範囲でスケジューリング。長期解消項目は回収可能（第35項）／
//   分類4：翌期の見積額の範囲でスケジューリング／分類5：回収不能
// 各年度：課税所得の枠 ＝ 見積額 ＋ 将来加算一時差異の解消見込額 → 将来減算一時差異の解消額にあてる（足りなければ按分）→
//         残りで欠損金を古い順に控除（大法人は控除限度50%、期限切れの年度は使えない）
import { c0, psum, fl, truthy, toFloat, sortBy } from './py.js'

export const YEARS = 10
export const DEFAULT_HORIZON = 5
export const REVERSALS = {
  short: '翌期に全額解消',
  scheduled: '解消年度をスケジューリング',
  long: '長期解消項目',
  unschedulable: 'スケジューリング不能',
}

/** [年度別の解消額[YEARS], スケジュールの最終年度より後の解消額, スケジューリング不能額] */
export function itemSchedule(it) {
  const amt = toFloat(it.amount)
  const rv = it.reversal || 'unschedulable'
  if (rv === 'short') return [[amt, ...Array(YEARS - 1).fill(0.0)], 0.0, 0.0]
  if (rv === 'unschedulable') return [Array(YEARS).fill(0.0), 0.0, amt]
  let s = (it.sched || []).map((v) => fl(v)).slice(0, YEARS)
  s = [...s, ...Array(YEARS - s.length).fill(0.0)]
  return [s, amt - psum(s), 0.0]
}

function _pad(v, n = YEARS) {
  const x = (v || []).map((a) => fl(a)).slice(0, n)
  return [...x, ...Array(n - x.length).fill(0.0)]
}

const yl99 = (n) => (n.years_left === undefined ? 99 : n.years_left)

/** 回収可能額を一時差異・欠損金の金額ベースで計算する
 *  items: {id, amount, reversal, sched[, owner]}／nols: {id, amount, years_left[, owner, specific]}
 *  income: 見積額のリスト（group のときは {owner: リスト}）／extra：将来加算一時差異の解消見込額／large：控除限度50%か */
export function allocate(cls, items, nols, income, horizon = DEFAULT_HORIZON, large = true, extra = null, group = false) {
  if (!group) {
    items = items.map((it) => ({ ...it, owner: '_' }))
    nols = nols.map((n) => ({ ...n, owner: '_', specific: false }))
    income = { _: income }; extra = { _: extra }; large = { _: large }
  }
  const ownerSet = new Set([...Object.keys(income), ...items.map((it) => it.owner), ...nols.map((n) => n.owner)])
  const owners = [...ownerSet].sort()
  const inc = {}, ext = {}, lg = {}
  for (const o of owners) {
    inc[o] = _pad(income[o])
    ext[o] = _pad((extra || {})[o])
    lg[o] = truthy(Object.prototype.hasOwnProperty.call(large || {}, o) ? large[o] : true)
  }

  const recItems = {}, y1Items = {}, why = {}
  const recNol = {}, nolY1 = {}
  for (const n of nols) { recNol[n.id] = 0.0; nolY1[n.id] = 0.0 }
  const table = [], warnings = []
  const sch = {}
  for (const it of items) sch[it.id] = itemSchedule(it)
  const unit = group ? '通算グループ' : '会社'

  if (cls === 1) {
    for (const it of items) {
      recItems[it.id] = toFloat(it.amount)
      y1Items[it.id] = sch[it.id][0][0]
      why[it.id] = '分類1：全額回収可能'
    }
    for (const n of nols) recNol[n.id] = toFloat(n.amount)
    return _out(recItems, y1Items, why, recNol, nolY1, table, warnings, '分類1：全額回収可能', 0)
  }
  if (![2, 3, 4].includes(cls)) {
    for (const it of items) { recItems[it.id] = 0.0; y1Items[it.id] = 0.0; why[it.id] = '分類5：回収不能' }
    return _out(recItems, y1Items, why, recNol, nolY1, table, warnings, '分類5：回収不能', 0)
  }

  let H = cls === 4 ? 1 : Math.max(1, Math.min(Math.trunc(Number(truthy(horizon) ? horizon : DEFAULT_HORIZON)), YEARS))
  if (cls === 2) H = Math.max(H, DEFAULT_HORIZON)
  const noEstimate = !owners.some((o) => inc[o].slice(0, H).some((v) => truthy(v)))
  const recT = {}
  for (const it of items) recT[it.id] = Array(YEARS).fill(0.0)
  const remain = {}
  for (const n of nols) remain[n.id] = toFloat(n.amount)
  const order = sortBy(nols, (n) => [yl99(n), n.vintage_end === undefined ? '' : n.vintage_end])

  for (let t = 0; t < H; t++) {
    const part = []
    const dOwn = {}
    for (const o of owners) dOwn[o] = 0.0
    for (const it of items) {
      const rv = it.reversal || 'unschedulable'
      if (rv === 'short' || rv === 'scheduled' || (rv === 'long' && cls === 4)) {
        const a = sch[it.id][0][t]
        if (a) { part.push([it.id, a]); dOwn[it.owner] += a }
      }
    }
    const D = psum(part.map(([, a]) => a))
    const capOwn = {}
    for (const o of owners) capOwn[o] = inc[o][t] + ext[o][t]
    const C = psum(owners.map((o) => capOwn[o]))
    const ratio = D <= C ? 1.0 : (D ? Math.max(C, 0.0) / D : 0.0)
    for (const [iid, a] of part) recT[iid][t] = a * ratio
    const left = Math.max(C - D, 0.0)
    // 損金算入限度：損益通算（欠損の会社の欠損を所得の会社に所得の比で配分）した後の所得 × 50%（大法人）
    const after = {}
    for (const o of owners) after[o] = capOwn[o] - dOwn[o] * ratio
    const pos = psum(owners.map((o) => Math.max(after[o], 0.0)))
    const neg = psum(owners.map((o) => Math.max(-after[o], 0.0)))
    const keep = pos > 0 ? Math.max(pos - neg, 0.0) / pos : 0.0
    const limOwn = {}
    for (const o of owners) limOwn[o] = Math.max(after[o], 0.0) * keep * (lg[o] ? 0.5 : 1.0)
    const groupLim = group ? Math.min(psum(owners.map((o) => limOwn[o])), left) : left * (lg._ ? 0.5 : 1.0)
    const usedRows = []
    let limLeft = groupLim
    const ownLeft = { ...limOwn }
    // 特定欠損金（自己控除）→ 非特定欠損金の順
    for (const spec of (group ? [true, false] : [false])) {
      for (const n of order) {
        if (truthy(n.specific) !== spec || yl99(n) < t + 1 || limLeft <= 0) continue
        const capN = spec ? Math.min(limLeft, ownLeft[n.owner]) : limLeft
        const u = Math.min(remain[n.id], capN)
        if (u > 0) {
          remain[n.id] -= u
          recNol[n.id] += u
          if (t === 0) nolY1[n.id] += u
          limLeft -= u
          if (spec) ownLeft[n.owner] -= u
          usedRows.push({ id: n.id, owner: n.owner, used: u, specific: truthy(n.specific) })
        }
      }
    }
    table.push({
      year: t + 1, income: psum(owners.map((o) => inc[o][t])), extra: psum(owners.map((o) => ext[o][t])), capacity: C,
      reversal: D, ratio, recognized: D * ratio, left, nol_limit: groupLim,
      nol_used: groupLim - limLeft, nol_rows: usedRows,
      by_owner: group ? owners.map((o) => ({ owner: o, income: inc[o][t], extra: ext[o][t], reversal: dOwn[o], limit: limOwn[o] })) : [],
    })
  }

  for (const it of items) {
    const iid = it.id
    const rv = it.reversal || 'unschedulable'
    const [s, later] = sch[iid]
    const amt = toFloat(it.amount)
    if (rv === 'unschedulable') {
      recItems[iid] = 0.0; y1Items[iid] = 0.0
      why[iid] = `分類${cls}：スケジューリング不能のため回収不能`
      continue
    }
    if (cls === 2) {
      recItems[iid] = amt; y1Items[iid] = s[0]
      why[iid] = '分類2：スケジューリング可能なため回収可能'
    } else if (rv === 'long' && cls === 3) {
      recItems[iid] = amt; y1Items[iid] = s[0]
      why[iid] = '分類3：長期解消項目のため回収可能（第35項）'
    } else {
      const r = psum(recT[iid].slice(0, H))
      const beyond = psum(s.slice(H)) + Math.max(later, 0)
      recItems[iid] = r; y1Items[iid] = recT[iid][0]
      why[iid] = `分類${cls}：${H}年以内の課税所得の見積額（${unit}）の範囲でスケジューリング` +
        (beyond > 0.5 ? `（${H}年超の解消額 ${c0(beyond)}円は回収不能）` : '')
    }
    if (later < -0.5) warnings.push(`${it.label === undefined ? iid : it.label}：解消スケジュールの合計が一時差異を ${c0(-later)}円 超えています`)
  }

  if (cls === 2 && noEstimate) {
    for (const n of nols) recNol[n.id] = toFloat(n.amount)
    if (nols.length) warnings.push('分類2：課税所得の見積額が未入力のため、税務上の欠損金は全額を回収可能として計算しています')
  }
  const summary = `分類${cls}：${H}年分の課税所得の見積額（${unit}）でスケジューリング`
  return _out(recItems, y1Items, why, recNol, nolY1, table, warnings, summary, H)
}

function _out(recItems, y1Items, why, recNol, nolY1, table, warnings, summary, horizon) {
  return { rec_items: recItems, y1_items: y1Items, why, rec_nol: recNol, nol_y1: nolY1, table, warnings, summary, horizon }
}
