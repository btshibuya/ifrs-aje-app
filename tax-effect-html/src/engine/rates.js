// 法定実効税率の計算（Python 版 taxnote/rates.py を移したもの）
//
//   事業税率(e) ＝ 事業税（所得割）率 ＋ 事業税（所得割）標準税率 × 特別法人事業税率
//   法定実効税率 ＝ { 法人税率 ×（1 ＋ 地方法人税率 ＋ 防衛特別法人税率 ＋ 住民税率）＋ e } ÷（1 ＋ e）
//
// グループ通算制度の適用会社では、税率を次の3つに分けて持つ（合計が法定実効税率）。
//   国税部分   ＝ 法人税率 ×（1 ＋ 地方法人税率 ＋ 防衛特別法人税率）÷（1 ＋ e）
//   住民税部分 ＝ 法人税率 × 住民税率 ÷（1 ＋ e）
//   事業税部分 ＝ e ÷（1 ＋ e）
import { pyRound, fl } from './py.js'

export const RATE_FIELDS = [
  ['corp', '法人税率'],
  ['local_corp', '地方法人税率'],
  ['defense', '防衛特別法人税率'],
  ['inhabitant', '住民税（法人税割）率'],
  ['enterprise', '事業税（所得割）率'],
  ['enterprise_std', '事業税（所得割）標準税率'],
  ['special', '特別法人事業税率'],
  ['flat', '単一税率（在外子会社など）'],
]

export const RATE_SETS = [
  ['current', '当期の課税所得に適用'],
  ['near', '翌期に解消する一時差異に適用'],
  ['far', '翌々期以降に解消する一時差異に適用'],
  ['old', '改正前の税率（税率変更の影響額の算定用）'],
]

export const PRESETS = {
  tokyo_large: {
    label: '東京都・外形標準課税・超過税率（2026年3月以前開始）',
    rates: { corp: 0.232, local_corp: 0.103, defense: 0.0, inhabitant: 0.104, enterprise: 0.0118, enterprise_std: 0.01, special: 2.6, flat: 0 },
  },
  tokyo_large_defense: {
    label: '東京都・外形標準課税・超過税率＋防衛特別法人税（2026年4月以後開始）',
    rates: { corp: 0.232, local_corp: 0.103, defense: 0.04, inhabitant: 0.104, enterprise: 0.0118, enterprise_std: 0.01, special: 2.6, flat: 0 },
  },
  std_large: {
    label: '標準税率・外形標準課税（2026年3月以前開始）',
    rates: { corp: 0.232, local_corp: 0.103, defense: 0.0, inhabitant: 0.07, enterprise: 0.01, enterprise_std: 0.01, special: 2.6, flat: 0 },
  },
  std_large_defense: {
    label: '標準税率・外形標準課税＋防衛特別法人税（2026年4月以後開始）',
    rates: { corp: 0.232, local_corp: 0.103, defense: 0.04, inhabitant: 0.07, enterprise: 0.01, enterprise_std: 0.01, special: 2.6, flat: 0 },
  },
  std_small: {
    label: '標準税率・外形標準課税なし（資本金1億円以下、年800万円超の部分）',
    rates: { corp: 0.232, local_corp: 0.103, defense: 0.0, inhabitant: 0.07, enterprise: 0.07, enterprise_std: 0.07, special: 0.37, flat: 0 },
  },
}

/** 税率の組から、事業税率・国税部分・住民税部分・事業税部分・実効税率を出す */
export function components(rs, roundEtr = true) {
  const gg = (k) => fl((rs || {})[k])
  if (gg('flat')) {
    const t = gg('flat')
    return { e: 0.0, nat: t, inh: 0.0, ent: 0.0, total: t, raw_total: t, flat: true, inh_tax: 0.0 }
  }
  const e = gg('enterprise') + gg('enterprise_std') * gg('special')
  const d = 1 + e
  const nat = gg('corp') * (1 + gg('local_corp') + gg('defense')) / d
  const inh = gg('corp') * gg('inhabitant') / d
  const ent = e / d
  const raw = nat + inh + ent
  const total = roundEtr ? pyRound(raw, 4) : raw
  const k = raw ? total / raw : 0
  return { e, nat: nat * k, inh: inh * k, ent: ent * k, total, raw_total: raw, flat: false, inh_tax: gg('inhabitant') }
}

/** 税率の計算過程をノードにする。戻り値は components() と同じ
 *  explain を渡すと（自動計算）、各税率を「法令マスタ・地方税マスタの行と前提」の説明つきの計算ノードにする */
export function traceRates(tr, prefix, name, rs, srcPrefix, roundEtr = true, explain = null, incomeRef = null) {
  const c = components(rs, roundEtr)
  const base = `${prefix}:rate:${name}`
  const ids = {}
  for (const [key, label] of RATE_FIELDS) {
    ids[key] = `${base}:${key}`
    if (explain !== null && explain !== undefined) {
      const ex = explain[key] || '—'
      let text, refs
      if (Array.isArray(ex)) [text, refs] = ex
      else {
        text = ex
        refs = incomeRef && ['corp', 'defense', 'inhabitant', 'enterprise', 'enterprise_std'].includes(key) ? [incomeRef] : []
      }
      tr.add(ids[key], label, fl((rs || {})[key]), text, refs, null, key === 'special' ? 'multiple' : 'rate', 'calc', '自動計算（設定の法令マスタ・地方税マスタ）')
    } else {
      tr.input(ids[key], label, fl((rs || {})[key]), { type: 'manual', path: `${srcPrefix}.${key}` }, key === 'special' ? 'multiple' : 'rate')
    }
  }
  if (c.flat) {
    tr.addk(`${base}:total`, '法定実効税率', c.total, '{0}（単一税率）', [ids.flat], { unit: 'rate' })
    for (const [k, lbl] of [['nat', '国税部分'], ['inh', '住民税部分'], ['ent', '事業税部分']]) {
      tr.addk(`${base}:${k}`, lbl, c[k], '単一税率のため ' + (k === 'nat' ? '全額を国税部分とする' : '0'), [], { unit: 'rate' })
    }
    return c
  }
  tr.addk(`${base}:e`, '事業税率（所得割＋特別法人事業税）', c.e, '{0} ＋ {1} × {2}',
    [ids.enterprise, ids.enterprise_std, ids.special], { unit: 'rate' })
  tr.addk(`${base}:raw`, '法定実効税率（端数処理前）', c.raw_total,
    '（{0} ×（1 ＋ {1} ＋ {2} ＋ {3}）＋ {4}）÷（1 ＋ {4}）',
    [ids.corp, ids.local_corp, ids.defense, ids.inhabitant, `${base}:e`], { unit: 'rate' })
  tr.addk(`${base}:total`, '法定実効税率', c.total,
    roundEtr ? '{0} を小数点以下第4位（0.01%）に四捨五入' : '{0}', [`${base}:raw`], { unit: 'rate' })
  const k = `${base}:k`
  tr.addk(k, '端数処理の調整比率', c.raw_total ? c.total / c.raw_total : 0, '{0} ÷ {1}',
    [`${base}:total`, `${base}:raw`], { unit: 'ratio', note: '端数処理後の実効税率に合うよう、国税・住民税・事業税の部分を同じ比率で調整する' })
  tr.addk(`${base}:nat`, '国税部分（法人税・地方法人税・防衛特別法人税）', c.nat,
    '{0} ×（1 ＋ {1} ＋ {2}）÷（1 ＋ {3}）× {4}', [ids.corp, ids.local_corp, ids.defense, `${base}:e`, k], { unit: 'rate' })
  tr.addk(`${base}:inh`, '住民税部分', c.inh, '{0} × {1} ÷（1 ＋ {2}）× {3}',
    [ids.corp, ids.inhabitant, `${base}:e`, k], { unit: 'rate' })
  tr.addk(`${base}:ent`, '事業税部分', c.ent, '{0} ÷（1 ＋ {0}）× {1}', [`${base}:e`, k], { unit: 'rate' })
  return c
}
