// 法令マスタ・地方税マスタと、税率の自動計算（Python 版 taxnote/taxlaw.py を移したもの）
//
// 税率の自動計算では、各税率について「どのマスタの行を、どの前提（事業年度・成立日・見込所得・所在地の割合）で
// とったか」を説明文と参照ノードで返し、計算過程に残す。
//   - 適用：事業年度の開始日が「適用開始」以後で、かつ基準日（当期末、または前期末）までに「成立」した改正だけを使う
//   - 段階税率と防衛特別法人税の基礎控除：見込所得がどの段階にあたるかで判定する（限界税率）
//   - 地方税：事業所の所在地ごとの税率を分割基準の割合で加重平均する
import { c0, g, fmtFixed, fmtG, psum, fl, toFloat, truthy, blank, deepcopy, parseDate, iso, dcmp, daysInMonth, maxBy } from './py.js'

export const SMALL_CORP_LIMIT = 8_000_000
export const SMALL_SPECIAL_INCOME_LIMIT = 1_000_000_000
export const GAIKEI_CAPITAL = 100_000_000
export const DEFENSE_METHODS = {
  formula: '法定実効税率の算式どおり（基礎控除を考慮せず、税率4%をそのまま使う）',
  marginal: '見込みの基準法人税額が基礎控除以下なら0%（限界税率）',
  average: '見込みの基準法人税額に対する平均税率（4% ×（基準法人税額 − 基礎控除）÷ 基準法人税額）',
}
export const SMALL_INHABITANT_TAX_LIMIT = 10_000_000
export const ENT_TIERS = [4_000_000, 8_000_000]

export const NATIONAL_LAW = [
  { key: 'corp', value: 0.232, from: '2018-04-01', enacted: '2016-03-29', label: '法人税率（普通法人）' },
  { key: 'corp_small', value: 0.15, from: '2012-04-01', until: '2027-04-01', enacted: '2012-03-30',
    label: '法人税率（中小法人の年800万円以下・租税特別措置。令和7年度改正で2027年3月31日以前開始の年度まで延長）' },
  { key: 'corp_small', value: 0.19, from: '2027-04-01', enacted: '2025-03-31',
    label: '法人税率（中小法人の年800万円以下・本則）' },
  { key: 'corp_small_over', value: 0.17, from: '2025-04-01', until: '2027-04-01', enacted: '2025-03-31',
    label: '法人税率（中小法人の年800万円以下・所得が年10億円を超える年度。令和7年度改正）' },
  { key: 'corp_small_tsg', value: 0.19, from: '2025-04-01', enacted: '2025-03-31',
    label: '法人税率（中小通算法人の軽減対象所得金額以下。令和7年度改正で通算法人は15%の特例の対象外）' },
  { key: 'local_corp', value: 0.103, from: '2019-10-01', enacted: '2016-03-29', label: '地方法人税率' },
  { key: 'defense', value: 0.04, from: '2026-04-01', enacted: '2025-03-31', label: '防衛特別法人税率' },
  { key: 'defense_deduction', value: 5_000_000, from: '2026-04-01', enacted: '2025-03-31',
    label: '防衛特別法人税の基礎控除（基準法人税額）' },
  { key: 'gaikei_reduce_capital', value: 1_000_000_000, from: '2025-04-01', enacted: '2024-03-28',
    label: '外形標準課税（減資への対応）：前期に対象で、資本金1億円以下でも資本金と資本剰余金の合計がこの額を超えれば対象' },
  { key: 'gaikei_sub_paid_in', value: 200_000_000, from: '2026-04-01', enacted: '2024-03-28',
    label: '外形標準課税（100%子法人等）：資本金1億円以下でも、資本金と資本剰余金の合計がこの額を超えれば対象' },
  { key: 'gaikei_parent_paid_in', value: 5_000_000_000, from: '2026-04-01', enacted: '2024-03-28',
    label: '外形標準課税（100%子法人等）：親（特定法人）の資本金と資本剰余金の合計の基準（この額を超える法人の100%子法人等）' },
  { key: 'gaikei_relief', value: 2 / 3, from: '2026-04-01', until: '2027-04-01', enacted: '2024-03-28',
    label: '外形標準課税の負担軽減措置（100%子法人等で新たに対象）：増える税額のうち控除する割合' },
  { key: 'gaikei_relief', value: 1 / 3, from: '2027-04-01', until: '2028-04-01', enacted: '2024-03-28',
    label: '外形標準課税の負担軽減措置（100%子法人等で新たに対象）：増える税額のうち控除する割合' },
  { key: 'special_large', value: 2.6, from: '2019-10-01', enacted: '2019-03-29', label: '特別法人事業税率（外形標準課税法人）' },
  { key: 'special_small', value: 0.37, from: '2019-10-01', enacted: '2019-03-29', label: '特別法人事業税率（外形標準課税法人以外）' },
]

export const LOCAL_LAW = [
  { code: 'STD', name: '標準税率（全国）', inhabitant: 0.07, inhabitant_small: 0.07,
    ent_large: 0.01, ent_large_std: 0.01,
    ent_small: [0.035, 0.053, 0.07], ent_small_std: [0.035, 0.053, 0.07],
    note: '道府県民税1.0%＋市町村民税6.0%。超過課税のない地域' },
  { code: 'TOKYO23', name: '東京都（特別区）', inhabitant: 0.104, inhabitant_small: 0.07,
    ent_large: 0.0118, ent_large_std: 0.01,
    ent_small: [0.0375, 0.05665, 0.0748], ent_small_std: [0.035, 0.053, 0.07],
    note: '法人都民税（法人税割）の超過税率。資本金1億円以下かつ法人税額1,000万円以下は不均一課税（標準税率）' },
]

/** taxlaw._d：日付（正しくなければ例外。Python と同じ） */
function _d(s) {
  if (!s) return null
  const d = parseDate(s)
  if (!d) throw new Error(`日付が正しくありません：${s}`)
  return d
}

/** n年後の同じ日。月末日は月末日のまま（2027-02-28 → 2028-02-29） */
export function shiftYear(s, n) {
  const d = _d(s)
  const last = daysInMonth(d.y, d.m)
  const y = d.y + n
  const nl = daysInMonth(y, d.m)
  const day = d.d === last ? nl : Math.min(d.d, nl)
  return iso({ y, m: d.m, d: day })
}

/** 法人税額の見込み（中小法人は年800万円以下（通算法人は軽減対象所得金額以下）の部分に軽減税率） */
export function corpTaxAmount(income, corpRate, small, smallRate, limit = SMALL_CORP_LIMIT) {
  const inc = Math.max(fl(income), 0.0)
  if (small && smallRate !== null && smallRate !== undefined) {
    return Math.min(inc, limit) * smallRate + Math.max(inc - limit, 0.0) * corpRate
  }
  return inc * corpRate
}

/** 中小法人の軽減税率の行（令和7年度改正：通算法人は15%の特例の対象外、所得が年10億円超の年度は17%） */
export function smallRateRow(fyStart, cutoff, law, tsg, income) {
  if (tsg) {
    const r = lawValue('corp_small_tsg', fyStart, cutoff, law)
    if (r) return [r, '通算法人のため15%の特例は適用しない']
  }
  if (fl(income) > SMALL_SPECIAL_INCOME_LIMIT) {
    const r = lawValue('corp_small_over', fyStart, cutoff, law)
    if (r) return [r, `所得 ${c0(toFloat(income))}円 が年10億円を超えるため`]
  }
  return [lawValue('corp_small', fyStart, cutoff, law), '']
}

const _yen = (v) => `${c0(toFloat(v))}円`

/** 外形標準課税の対象かどうか（期間ごと）。[対象か, 説明文, 根拠：manual／capital／reduce／sub／none] */
export function judgeGaikei(pf, period, fyStart, cutoff, law, prev) {
  if (pf.gaikei_mode !== 'auto' || blank(pf.capital)) {
    if (period !== 'current' && pf.gaikei_next !== null && pf.gaikei_next !== undefined) {
      const gg = truthy(pf.gaikei_next)
      return [gg, `外形標準課税：${gg ? '対象' : '対象外'}（設定「翌期以降の外形標準課税」）`, 'manual']
    }
    const gg = truthy(pf.gaikei)
    const note = pf.gaikei_mode === 'auto' ? '（自動判定に必要な資本金が未入力のため設定値）' : '（設定）'
    return [gg, `外形標準課税：${gg ? '対象' : '対象外'}${note}`, 'manual']
  }
  const cap = fl(pf.capital)
  const paid = cap + fl(pf.capital_surplus) + fl(pf.paid_in_add)
  const head = `資本金 ${_yen(cap)}・資本金と資本剰余金の合計 ${_yen(paid)}`
  if (cap > GAIKEI_CAPITAL) return [true, `外形標準課税：対象（${head}。資本金1億円超）`, 'capital']
  const r1 = lawValue('gaikei_reduce_capital', fyStart, cutoff, law)
  if (r1 && truthy(prev) && paid > r1.value) {
    return [true, `外形標準課税：対象（${head}。前期に対象で、合計が ${_yen(r1.value)} 超 → 減資への対応。` +
      `${r1.from}以後開始の事業年度、${r1.enacted}成立）`, 'reduce']
  }
  const r2 = lawValue('gaikei_sub_paid_in', fyStart, cutoff, law)
  const r3 = lawValue('gaikei_parent_paid_in', fyStart, cutoff, law)
  const parent = fl(pf.parent_paid_in)
  if (r2 && r3 && truthy(pf.wholly_owned) && parent > r3.value && paid > r2.value) {
    return [true, `外形標準課税：対象（${head}。親（特定法人）の資本金と資本剰余金の合計 ${_yen(parent)} ＞ ${_yen(r3.value)} の` +
      `100%子法人等で、合計が ${_yen(r2.value)} 超。${r2.from}以後開始の事業年度、${r2.enacted}成立。` + '）', 'sub']
  }
  const why = [`${head}。資本金1億円以下`]
  if (r1 && paid > r1.value && !truthy(prev)) why.push('前期は対象外のため減資への対応は該当しない')
  if (r2 && r3 && truthy(pf.wholly_owned) && parent > r3.value && paid <= r2.value) why.push(`100%子法人等だが合計が ${_yen(r2.value)} 以下`)
  if (truthy(pf.wholly_owned) && !(r2 && r3)) why.push(`100%子法人等の基準は ${fyStart} 開始の事業年度には適用なし（基準日 ${cutoff} 時点）`)
  return [false, '外形標準課税：対象外（' + why.join('、') + '）', 'none']
}

/** 事業年度の開始日 fyStart に適用され、基準日 cutoff までに成立していた法令の行 */
export function lawValue(key, fyStart, cutoff, law = null) {
  const st = _d(fyStart), cu = _d(cutoff)
  const cands = []
  for (const row of (truthy(law) ? law : NATIONAL_LAW)) {
    if (row.key !== key) continue
    if (dcmp(_d(row.from), st) > 0 || (truthy(row.until) && dcmp(_d(row.until), st) <= 0)) continue
    if (dcmp(_d(row.enacted), cu) > 0) continue
    cands.push(row)
  }
  if (!cands.length) return null
  // max(key=(from, enacted))：最初の最大値
  let best = cands[0]
  for (const r of cands.slice(1)) {
    if (r.from > best.from || (r.from === best.from && r.enacted > best.enacted)) best = r
  }
  return best
}

function _lawTxt(row, fyStart) {
  if (!row) return '該当なし（0）'
  return `法令マスタ「${row.label}」${_fmt(row.value)}（${row.from}以後開始の事業年度、${row.enacted}成立）`
}

function _fmt(v) {
  if (v >= 1000) return `${c0(v)}円`
  return `${g(v * 100)}%`
}

export function defaultProfile() {
  return {
    mode: 'manual',
    gaikei: true,
    gaikei_next: null,
    gaikei_mode: 'manual',
    gaikei_relief: false,
    capital: null,
    capital_surplus: null,
    paid_in_add: null,
    prev_gaikei: null,
    wholly_owned: false,
    parent_paid_in: null,
    small_corp: false,
    reduced_ent: true,
    jurisdictions: [{ code: 'TOKYO23', ratio: 1.0 }],
    income_far: null,
  }
}

/** 自動計算の税率の組と、項目ごとの説明。[rs, why] */
export function autoRates(profile, fyStart, cutoff, income, groupBase = null, localLaw = null, law = null, opts = {}) {
  const tsg = opts.tsg ?? false
  const smallLimit = opts.small_limit ?? null
  const gaikei = opts.gaikei ?? null
  const defenseMethod = opts.defense_method ?? 'formula'
  const smallOverride = opts.small_override ?? null

  const pf = { ...defaultProfile(), ...(profile || {}) }
  let gWhy = '', gKind = 'manual'
  if (gaikei !== null && gaikei !== undefined) {
    pf.gaikei = truthy(gaikei[0]); gWhy = gaikei[1]
    gKind = gaikei.length > 2 ? gaikei[2] : 'manual'
  }
  const natSmall = truthy(pf.small_corp) && !truthy(smallOverride)
  const limit = smallLimit === null || smallLimit === undefined ? SMALL_CORP_LIMIT : toFloat(smallLimit)
  const locals = {}
  for (const r of (truthy(localLaw) ? localLaw : LOCAL_LAW)) locals[r.code] = r
  const why = {}
  const rs = { corp: 0.0, local_corp: 0.0, defense: 0.0, inhabitant: 0.0, enterprise: 0.0, enterprise_std: 0.0, special: 0.0, flat: 0.0 }
  const inc = fl(income)

  // 法人税
  const corp = lawValue('corp', fyStart, cutoff, law)
  rs.corp = corp ? corp.value : 0.0
  const fullRate = rs.corp
  const [smRow, smWhy] = natSmall ? smallRateRow(fyStart, cutoff, law, tsg, inc) : [null, '']
  const corpTax = corpTaxAmount(inc, fullRate, natSmall, smRow ? smRow.value : null, limit)
  const limTxt = limit !== SMALL_CORP_LIMIT ? `${c0(limit)}円` : '800万円'
  const taxTxt = smRow
    ? `見込所得 ${c0(inc)}円 のうち${limTxt}まで ${g(smRow.value * 100)}%・超える部分 ${g(fullRate * 100)}%`
    : `見込所得 ${c0(inc)}円 × 法人税率 ${g(fullRate * 100)}%`
  why.corp = _lawTxt(corp, fyStart)
  if (truthy(smallOverride) && truthy(pf.small_corp)) why.corp = smallOverride + ' → ' + why.corp
  if (natSmall) {
    const limHead = tsg && limit !== SMALL_CORP_LIMIT ? `軽減対象所得金額 ${c0(limit)}円（通算グループで800万円を所得の比で配分）` : '800万円'
    const sfx = smWhy ? `（${smWhy}）` : ''
    if (smRow && inc <= limit) {
      rs.corp = smRow.value
      why.corp = `中小法人・見込所得 ${c0(inc)}円 ≦ ${limHead} → ` + _lawTxt(smRow, fyStart) + sfx
    } else {
      why.corp = `中小法人・見込所得 ${c0(inc)}円 ＞ ${limHead} → ` + why.corp
    }
  }
  const lc = lawValue('local_corp', fyStart, cutoff, law)
  rs.local_corp = lc ? lc.value : 0.0
  why.local_corp = _lawTxt(lc, fyStart)

  // 防衛特別法人税
  const df = lawValue('defense', fyStart, cutoff, law)
  if (df) {
    const dedRow = lawValue('defense_deduction', fyStart, cutoff, law)
    const ded = dedRow ? dedRow.value : 0.0
    let base, who
    if (groupBase !== null && groupBase !== undefined) { base = groupBase; who = '通算グループの基準法人税額の見込み合計' }
    else { base = corpTax; who = `基準法人税額の見込み（${taxTxt}）` }
    if (defenseMethod === 'marginal') {
      if (base > ded) {
        rs.defense = df.value
        why.defense = `［限界税率］${who} ${c0(base)}円 ＞ 基礎控除 ${c0(ded)}円 → ` + _lawTxt(df, fyStart)
      } else {
        why.defense = `［限界税率］${who} ${c0(base)}円 ≦ 基礎控除 ${c0(ded)}円 → 0%（` + _lawTxt(df, fyStart) + '）'
      }
    } else if (defenseMethod === 'average') {
      rs.defense = base > 0 ? df.value * Math.max(base - ded, 0.0) / base : 0.0
      why.defense = base > ded
        ? `［平均税率］${g(df.value * 100)}% ×（${who} ${c0(base)}円 − 基礎控除 ${c0(ded)}円）÷ ${c0(base)}円 → ` +
          `${fmtFixed(rs.defense * 100, 4)}%（` + _lawTxt(df, fyStart) + '）'
        : `［平均税率］${who} ${c0(base)}円 ≦ 基礎控除 ${c0(ded)}円 → 0%（` + _lawTxt(df, fyStart) + '）'
    } else {
      rs.defense = df.value
      why.defense = '［法定実効税率の算式どおり・基礎控除は考慮しない］' + _lawTxt(df, fyStart)
    }
  } else {
    why.defense = `${fyStart} 開始の事業年度には適用なし（基準日 ${cutoff} 時点）`
  }

  // 地方税（所在地の割合で加重平均）
  const js = truthy(pf.jurisdictions) ? pf.jurisdictions : [{ code: 'STD', ratio: 1.0 }]
  const tot = psum(js.map((j) => fl(j.ratio))) || 1.0
  let tier = inc <= ENT_TIERS[0] ? 0 : (inc <= ENT_TIERS[1] ? 1 : 2)
  if (!truthy(pf.reduced_ent)) tier = 2
  const corpTaxEst = corpTax
  const inhParts = [], entParts = [], stdParts = []
  for (const j of js) {
    const r = locals[j.code]
    const w = fl(j.ratio) / tot
    if (!r) {
      if (!('_errors' in why)) why._errors = `地方税マスタに ${j.code} がありません`
      continue
    }
    const smallInh = truthy(pf.small_corp) && corpTaxEst <= SMALL_INHABITANT_TAX_LIMIT
    const inh = smallInh ? r.inhabitant_small : r.inhabitant
    rs.inhabitant += w * inh
    inhParts.push(`${r.name} ${g(inh * 100)}%${smallInh && r.inhabitant_small !== r.inhabitant ? '（不均一課税）' : ''} × ${fmtFixed(w, 4)}`)
    if (truthy(pf.gaikei)) {
      rs.enterprise += w * r.ent_large
      rs.enterprise_std += w * r.ent_large_std
      entParts.push(`${r.name} ${g(r.ent_large * 100)}% × ${fmtFixed(w, 4)}`)
      stdParts.push(`${g(r.ent_large_std * 100)}% × ${fmtFixed(w, 4)}`)
    } else {
      rs.enterprise += w * r.ent_small[tier]
      rs.enterprise_std += w * r.ent_small_std[tier]
      entParts.push(`${r.name} ${g(r.ent_small[tier] * 100)}% × ${fmtFixed(w, 4)}`)
      stdParts.push(`${g(r.ent_small_std[tier] * 100)}% × ${fmtFixed(w, 4)}`)
    }
  }
  why.inhabitant = '地方税マスタ：' + inhParts.join(' ＋ ') + (truthy(pf.small_corp) ? '（中小法人・法人税額の見込み ' + `${c0(corpTaxEst)}円）` : '')
  const tierTxt = truthy(pf.gaikei) ? '' : (['（年400万円以下の税率）', '（年400万円超800万円以下の税率）', '（年800万円超の税率）'][tier] +
    (truthy(pf.reduced_ent) ? ` 見込所得 ${c0(inc)}円` : ' 軽減税率の適用なし'))
  why.enterprise = (gWhy ? gWhy + ' → ' : '') + (truthy(pf.gaikei) ? '外形標準課税法人の所得割 ' : '所得割の段階税率') + tierTxt + '：' + entParts.join(' ＋ ')
  why.enterprise_std = '標準税率：' + stdParts.join(' ＋ ')
  const sp = lawValue(truthy(pf.gaikei) ? 'special_large' : 'special_small', fyStart, cutoff, law)
  rs.special = sp ? sp.value : 0.0
  why.special = (gWhy ? gWhy + ' → ' : '') + _lawTxt(sp, fyStart)
  why.flat = '使わない（国内法人）'
  // 外形標準課税の負担軽減措置（選んだときだけ）
  const relief = lawValue('gaikei_relief', fyStart, cutoff, law)
  if (truthy(pf.gaikei) && truthy(pf.gaikei_relief) && relief && (gKind === 'sub' || gKind === 'manual')) {
    const [rS] = autoRates({ ...(profile || {}), gaikei: false, gaikei_relief: false }, fyStart, cutoff, income, groupBase,
      localLaw, law, { tsg, small_limit: smallLimit, gaikei: [false, '', 'none'], defense_method: defenseMethod, small_override: smallOverride })
    const k = relief.value
    const eL = rs.enterprise, stdL = rs.enterprise_std, sL = rs.special
    const eS = rS.enterprise, stdS = rS.enterprise_std, sS = rS.special
    rs.enterprise = (1 - k) * eL + k * eS
    rs.enterprise_std = (1 - k) * stdL + k * stdS
    rs.special = rs.enterprise_std ? ((1 - k) * sL * stdL + k * sS * stdS) / rs.enterprise_std : 0.0
    const txt = `［負担軽減措置を反映（設定）］${relief.from}以後開始の年度は増える税額の ${fmtG(k, 4)}（${relief.label}）を控除するため、` +
      `外形標準課税の税率 ×（1 − ${fmtG(k, 4)}）＋ 従来の税率 × ${fmtG(k, 4)}（外形の税額が従来の税額を上回る前提）`
    why.enterprise = txt + `：外形 ${fmtG(eL * 100, 4)}%・従来 ${fmtG(eS * 100, 4)}% → ` + why.enterprise
    why.enterprise_std = txt + `：外形 ${fmtG(stdL * 100, 4)}%・従来 ${fmtG(stdS * 100, 4)}%`
    why.special = txt + `：特別法人事業税（標準税率に対する率）外形 ${g(sL * 100)}%・従来 ${g(sS * 100)}% を税額で加重 → ` + why.special
  }
  return [rs, why]
}

/** 税率の判定に使う見込所得（company.computeCy の計算過程と同じ規則） */
export function expectedIncomes(cy, profile) {
  const ti = fl(cy.taxable_income)
  const rec = ((cy.recover || {}).income || []).map((v) => fl(v))
  const recArr = truthy((cy.recover || {}).income) ? rec : []
  const near = recArr.length && recArr[0] > 0 ? recArr[0] : ti
  const later = recArr.slice(1).filter((v) => v > 0)
  let far
  if (!blank((profile || {}).income_far)) far = toFloat(profile.income_far)
  else far = later.length ? psum(later) / later.length : near
  return { current: ti, near, far }
}

/** 当期・翌期・翌々期の開始日 */
export function fyStarts(fyStart) {
  return { current: fyStart, near: shiftYear(fyStart, 1), far: shiftYear(fyStart, 2) }
}

export function localMaster(group) {
  return truthy(group.local_law) ? group.local_law : deepcopy(LOCAL_LAW)
}

/** 保存した法令マスタ。あとから追加した法令の項目（key）が保存した側になければ、初期値の行を足す */
export function nationalMaster(group) {
  const saved = group.national_law
  if (!truthy(saved)) return deepcopy(NATIONAL_LAW)
  const keys = new Set(saved.map((r) => r.key))
  return [...saved, ...NATIONAL_LAW.filter((r) => !keys.has(r.key)).map((r) => deepcopy(r))]
}
