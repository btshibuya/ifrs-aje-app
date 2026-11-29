// 会社別の計算：繰延税金資産・負債、評価性引当額、税率変更の影響、税率差異の材料（Python 版 taxnote/company.py を移したもの）
//
// すべての数値は Trace にノードとして記録し、注記の数値から申告書の該当箇所までたどれる。
import * as classify from './classify.js'
import * as recover from './recover.js'
import * as taxlaw from './taxlaw.js'
import { PERM_CATEGORY_LABELS, classifyRow } from './masters.js'
import { RATE_FIELDS, traceRates } from './rates.js'
import { pctNode, detailRows, lineKind } from './recdetail.js'
import { c0, psum, fl, toFloat, truthy, blank, pget, parseDate, iso, dcmp, addDays } from './py.js'

export const PARTS = { nat: '国税部分', inh: '住民税部分', ent: '事業税部分' }
export const BUCKETS = ['1年以内', '1年超2年以内', '2年超3年以内', '3年超4年以内', '4年超5年以内', '5年超']

const _d = (s) => (s ? parseDate(s) : null)   // 正しくなければ null（Python 版も例外を捕まえて None）

/** 欠損金の繰越期限（発生年度の末日から、2018年4月1日以後開始の年度は10年、それ前は9年） */
export function nolExpiry(vintageStart, vintageEnd) {
  const end = _d(vintageEnd)
  if (!end) return null
  let st = _d(vintageStart)
  if (!st) st = addDays(parseDate(taxlaw.shiftYear(iso(end), -1)), 1)   // 開始日がないときは、終了日の1年前の翌日
  const years = dcmp(st, { y: 2018, m: 4, d: 1 }) >= 0 ? 10 : 9
  const y = end.y + years
  if (end.m === 2 && end.d === 29 && !((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0)) return { y, m: 2, d: 28 }
  return { y, m: end.m, d: end.d }
}

/** 当期末から見て、あと何期使えるか（1 ＝ 翌期まで） */
export function yearsLeft(fyEnd, expiry) {
  const fe = _d(fyEnd)
  if (!fe || !expiry) return 99
  const months = (expiry.y - fe.y) * 12 + (expiry.m - fe.m)
  return months > 0 ? Math.ceil(months / 12) : 0
}

export const bucketOf = (yl) => Math.min(Math.max(yl, 1), 6) - 1

export function _src(cy, path, defaultType = 'manual') {
  const s = (cy.src || {})[path]
  return truthy(s) ? s : { type: defaultType, path }
}

const _norm = (s) => (s || '').replace(/[\s　（）()・]/g, '')

/** 一時差異の行を、計算に使う形にする（対象外・期末0・未入力は除く） */
export function parseTemp(cy) {
  const out = []
  for (const row of (cy.temp || [])) {
    if (row.closing === null || row.closing === undefined) continue
    const closing = fl(row.closing)
    const guess = classifyRow(pget(row, 'label', ''), closing)
    let kind = row.kind || 'auto'
    if (kind === 'auto') kind = guess.kind
    if (kind === 'exclude' || closing === 0) continue
    out.push({
      id: row.id, label: pget(row, 'label', ''), closing, amount: Math.abs(closing), kind,
      note_item: row.note_item || guess.note_item || 'その他',
      side: row.side || guess.side, reversal: row.reversal || guess.reversal,
      sched: truthy(row.sched) ? row.sched : [], opening: row.opening ?? null,
    })
  }
  return out
}

/** 繰越欠損金の行（法人税・住民税・事業税のどれかが正で、期限内のもの） */
export function parseNols(cy) {
  const out = [], warnings = []
  for (const n of (cy.nol || [])) {
    const amt = fl(n.amount)
    let inh = !blank(n.amount_inh) ? toFloat(n.amount_inh) : amt
    const ent = !blank(n.amount_ent) ? toFloat(n.amount_ent) : amt
    const inhTax = n.inh_basis === 'tax'
    if (inhTax && blank(n.amount_inh)) inh = 0.0
    if (Math.max(amt, inh, ent) <= 0) continue
    const exp = nolExpiry(n.vintage_start, n.vintage_end)
    const yl = yearsLeft(cy.fy_end, exp)
    if (yl <= 0) {
      warnings.push(`繰越欠損金（${n.vintage_end ?? 'None'}発生）は当期末で繰越期限が切れています`)
      continue
    }
    out.push({ id: n.id, vintage_start: n.vintage_start ?? null, vintage_end: n.vintage_end ?? null,
      expiry: exp ? iso(exp) : null, years_left: yl, bucket: bucketOf(yl), amount: amt,
      parts: { nat: amt, inh, ent }, inh_tax: inhTax, specific: truthy(n.specific), raw: n })
  }
  return [out, warnings]
}

/** 回収可能性のスケジューリングに使う欠損金の額（所得基準） */
export function nolBasis(n, compKey) {
  const p = n.parts
  const order = { nat: ['nat'], loc: ['ent', 'inh'], all: ['nat', 'ent', 'inh'] }[compKey]
  for (const k of order) {
    if (k === 'inh' && n.inh_tax) continue
    if (p[k] > 0) return p[k]
  }
  return 0.0
}

/** 国税部分の見積額：任意の上書き（1つでも入力があるとき）、なければ会社の見積額 */
export function natIncome(recIn) {
  const ov = recIn.income_nat
  if (truthy(ov) && ov.some((v) => !blank(v))) return ov
  return recIn.income ?? null
}

/** 将来加算一時差異の解消見込額（年度別）。解消年度を入れた行と翌期に全額解消の行だけ */
export function taxableExtra(items) {
  const ext = Array(recover.YEARS).fill(0.0)
  for (const it of items) {
    if (it.kind !== 'taxable' || !(it.reversal === 'short' || it.reversal === 'scheduled')) continue
    const [s] = recover.itemSchedule(it)
    for (let t = 0; t < recover.YEARS; t++) ext[t] += s[t]
  }
  return ext
}

/** 会社単位の税率差異（この会社の当期の法定実効税率が基準）の行と計算過程 */
function _companyRec(tr, p, permLines, hasVa) {
  const pbt = tr.get(`${p}:pl:pbt`)
  const ids = [...permLines.map((l) => `${p}:rec:${l}`), `${p}:rec:均等割`, `${p}:rec:税額控除`,
    ...(hasVa ? [`${p}:rec:評価性引当額`] : []), `${p}:rec:税率変更`]
  const lines = []
  for (const i of ids) {
    if (!(i in tr.nodes)) continue
    const d = detailRows(tr, [[i, 1]], pbt)
    const k = lineKind(d)
    lines.push({ id: i, label: tr.nodes[i].label, amount: tr.get(i), pct: pbt ? tr.get(i) / pbt * 100 : null,
      detail: d, kind: k, pct_id: pctNode(tr, p, i, tr.nodes[i].label, k, `${p}:pl:pbt`) })
  }
  const explained = tr.get(`${p}:rec:base`) + psum(lines.map((l) => l.amount))
  const residId = `${p}:rec:residual`
  tr.addk(residId, 'その他（差額）', tr.get(`${p}:tax_total`) - explained,
    '{0} − {1}' + lines.map((_, k) => ` − {${k + 2}}`).join(''), [`${p}:tax_total`, `${p}:rec:base`, ...lines.map((l) => l.id)],
    { note: '法人税等合計から、税引前当期純利益 × 法定実効税率と各行の税金を引いた残り' })
  return { base: `${p}:rec:base`, pbt: `${p}:pl:pbt`, rate: `${p}:rate:current:total`, lines,
    residual: residId, total: `${p}:tax_total` }
}

export function computeCy(code, year, company, cy, prevCy, prevRes, group, tr, ctx = null, older = null) {
  const p = `${code}:${year}`
  let warnings = []
  const tsg = truthy(company.tsg)
  const roundEtr = pget(group, 'round_etr', true)

  // ---- 1. 税率 --------------------------------------------------------------
  const rates = truthy(cy.rates) ? cy.rates : {}
  const profile = { ...taxlaw.defaultProfile(), ...(cy.profile || {}) }
  const rs = {}
  const raw = {}
  let gaikeiFlags = {}
  ctx = truthy(ctx) ? ctx : {}
  let oldLabel
  if (profile.mode === 'auto' && !truthy(company.foreign)) {
    // 自動計算：法令マスタ・地方税マスタ × 税率の前提 × 見込所得
    const recInc = ((cy.recover || {}).income || []).map((v) => fl(v))
    const ti = fl(cy.taxable_income)
    tr.input(`${p}:income:taxable`, '所得金額（別表四・欠損金控除後）', ti, _src(cy, 'taxable_income'))
    tr.add(`${p}:income:current`, '当期の見込所得（税率の判定用）', ti, '{0}', [`${p}:income:taxable`])
    if (recInc.length && recInc[0] > 0) {
      tr.input(`${p}:income:y1`, '課税所得の見積額（1年目）', recInc[0], _src(cy, 'recover.income'))
      tr.add(`${p}:income:near`, '翌期の見込所得（税率の判定用）', recInc[0], '{0}', [`${p}:income:y1`])
    } else {
      tr.add(`${p}:income:near`, '翌期の見込所得（税率の判定用）', ti, '{0}（見積額がないため当期の所得金額）', [`${p}:income:taxable`])
    }
    const later = recInc.slice(1).map((v, i) => [i + 2, v]).filter(([, v]) => v > 0)
    for (const [k, v] of later) tr.input(`${p}:income:y${k}`, `課税所得の見積額（${k}年目）`, v, _src(cy, 'recover.income'))
    if (!blank(profile.income_far)) {
      tr.input(`${p}:income:far`, '翌々期以降の見込所得（税率の判定用）', toFloat(profile.income_far), _src(cy, 'profile.income_far'))
    } else if (later.length) {
      tr.add(`${p}:income:far`, '翌々期以降の見込所得（税率の判定用）', psum(later.map(([, v]) => v)) / later.length,
        '（' + later.map((_, i) => `{${i}}`).join(' ＋ ') + `）÷ ${later.length}`,
        later.map(([k]) => `${p}:income:y${k}`))
    } else {
      tr.add(`${p}:income:far`, '翌々期以降の見込所得（税率の判定用）', tr.get(`${p}:income:near`), '{0}', [`${p}:income:near`])
    }
    const starts = taxlaw.fyStarts(cy.fy_start || '2026-04-01')
    const cutoff = cy.fy_end || '2027-03-31'
    const lm = taxlaw.localMaster(group), nm = taxlaw.nationalMaster(group)
    const gb = pget(ctx, 'group_base', {})
    const sl = pget(ctx, 'small_limit', {})
    const akw = { defense_method: group.defense_method || 'formula', small_override: ctx.small_override ?? null }
    // 外形標準課税の判定（期間ごと。前の期間の判定を「前期に対象だったか」に使う）
    let prevG = (((prevRes || {}).gaikei) || {}).current
    if (prevG === null || prevG === undefined) {
      prevG = profile.prev_gaikei !== null && profile.prev_gaikei !== undefined ? truthy(profile.prev_gaikei) : truthy(profile.gaikei)
    }
    const judgeChain = (cut) => {
      const out = {}
      let pg = prevG
      for (const nm_ of ['current', 'near', 'far']) {
        out[nm_] = taxlaw.judgeGaikei(profile, nm_, starts[nm_], cut, nm, pg)
        pg = out[nm_][0]
      }
      return out
    }
    const gk = judgeChain(cutoff)
    gaikeiFlags = {}
    for (const [k, v] of Object.entries(gk)) gaikeiFlags[k] = v[0]
    for (const name of ['current', 'near', 'far']) {
      const inc = tr.get(`${p}:income:${name}`)
      const [r_, why] = taxlaw.autoRates(profile, starts[name], cutoff, inc, gb[name] ?? null, lm, nm,
        { tsg, small_limit: sl[name] ?? null, gaikei: gk[name], ...akw })
      if (truthy(why._errors)) warnings.push(why._errors)
      raw[name] = r_
      const sid = (pget(ctx, 'group_base_ids', {}) || {})[name]
      if (truthy(sid) && 'defense' in why) why.defense = [why.defense.replaceAll('{', '｛'), [`${p}:income:${name}`, sid]]
      rs[name] = traceRates(tr, p, name, r_, '', roundEtr, why, `${p}:income:${name}`)
    }
    // 税法の改正だけの影響を見るため、同じ前提で「前期末までに成立した税法」で計算した税率
    const priorCut = taxlaw.shiftYear(cutoff, -1)
    const gkOld = judgeChain(priorCut)
    let [r_, why] = taxlaw.autoRates(profile, starts.near, priorCut, tr.get(`${p}:income:near`), gb.near ?? null, lm, nm,
      { tsg, small_limit: sl.near ?? null, gaikei: gkOld.near, ...akw })
    raw.old_law_near = r_
    rs.old_law_near = traceRates(tr, p, 'old_law_near', r_, '', roundEtr,
      Object.fromEntries(Object.entries(why).map(([k, v]) => [k, `［前期末 ${priorCut} までに成立した税法・翌期］` + v])),
      `${p}:income:near`);
    [r_, why] = taxlaw.autoRates(profile, starts.far, priorCut, tr.get(`${p}:income:far`), gb.far ?? null, lm, nm,
      { tsg, small_limit: sl.far ?? null, gaikei: gkOld.far, ...akw })
    raw.old_law = r_
    rs.old_law = traceRates(tr, p, 'old_law', r_, '', roundEtr,
      Object.fromEntries(Object.entries(why).map(([k, v]) => [k, `［前期末 ${taxlaw.shiftYear(cutoff, -1)} までに成立した税法］` + v])),
      `${p}:income:far`)
  } else {
    for (const name of ['current', 'near', 'far']) {
      raw[name] = truthy(rates[name]) ? rates[name] : {}
      rs[name] = traceRates(tr, p, name, raw[name], `rates.${name}`, roundEtr)
    }
  }
  // 改正前の税率（税率差異の「税率変更」に使う。会社の状況の変化も含む）
  const prevFarA = ((prevRes || {}).raw_rates || {}).far
  const prevFar = truthy(prevFarA) ? prevFarA : (((prevCy || {}).rates) || {}).far
  if (truthy(pget(cy, 'rates_old_auto', true)) && truthy(prevCy) && truthy(prevFar)) {
    raw.old = prevFar
    const pp_ = (prevRes || {}).p
    rs.old = traceRates(tr, p, 'old', prevFar, '', roundEtr,
      Object.fromEntries(RATE_FIELDS.map(([k]) => [k, truthy(pp_) ? ['前期の「翌々期以降」の税率 {0}', [`${pp_}:rate:far:${k}`]] : '前期の「翌々期以降」の税率'])))
    oldLabel = '前期末の翌々期以降の税率（自動）'
  } else if (profile.mode !== 'auto' && truthy(rates.old) && Object.values(rates.old).some((v) => truthy(fl(v)))) {
    raw.old = rates.old
    rs.old = traceRates(tr, p, 'old', rates.old, 'rates.old', roundEtr)
    oldLabel = '改正前の税率（入力）'
  } else if ('old_law' in raw) {
    raw.old = raw.old_law
    rs.old = traceRates(tr, p, 'old', raw.old_law, '', roundEtr,
      Object.fromEntries(RATE_FIELDS.map(([k]) => [k, '前期のデータがないため、前期末までに成立した税法で計算した税率'])))
    oldLabel = '前期末までに成立した税法で計算（自動）'
  } else {
    raw.old = raw.far
    rs.old = traceRates(tr, p, 'old', raw.far, 'rates.far（変更なし）', roundEtr)
    oldLabel = '改正前の税率なし（翌々期以降の税率と同じ）'
  }
  if (!('old_law' in rs)) {
    rs.old_law = rs.old
    raw.old_law = raw.old
    for (const k of ['total', 'nat', 'inh', 'ent']) {
      tr.addk(`${p}:rate:old_law:${k}`, '改正前の税率（税法の改正のみ）', rs.old[k], '{0}（手入力の税率では区別しない）', [`${p}:rate:old:${k}`], { unit: 'rate' })
    }
  }
  const rid = (name, part) => `${p}:rate:${name}:${part}`

  // ---- 2. 一時差異 ----------------------------------------------------------
  const items = []
  for (const it of parseTemp(cy)) {
    const rid_ = it.id
    const inId = `${p}:temp:${rid_}:closing`
    tr.input(inId, `${it.label}（期末）`, it.closing, _src(cy, `temp.${rid_}.closing`))
    const amtId = `${p}:temp:${rid_}:amount`
    tr.add(amtId, `${it.label}（一時差異）`, it.amount, it.closing < 0 ? '{0} の絶対値' : '{0}', [inId])
    items.push({ ...it, amount_id: amtId })
  }
  const pending = (cy.temp || []).filter((r) => r.closing === null || r.closing === undefined).map((r) => r.label)
  if (pending.length) {
    warnings.push(`期末④が未入力の行が ${pending.length}件あります（${pending.slice(0, 4).join('、')}${pending.length > 4 ? '…' : ''}）。当期の申告書を取り込んでください`)
  }
  const deductible = items.filter((i) => i.kind === 'deductible')
  const taxable = items.filter((i) => i.kind === 'taxable')
  const dedTotal = tr.sum(`${p}:temp:deductible_total`, '将来減算一時差異の合計', deductible.map((i) => i.amount_id))

  // 期首残高の確認（当期の期首 ＝ 前期の期末）
  if (truthy(prevCy)) {
    const prevClose = new Map()
    for (const r of (prevCy.temp || [])) prevClose.set(_norm(r.label), fl(r.closing))
    for (const row of (cy.temp || [])) {
      const k = _norm(row.label)
      const op = row.opening
      if (op === null || op === undefined || !prevClose.has(k)) continue
      if (Math.abs(toFloat(op) - prevClose.get(k)) > 0.5) {
        warnings.push(`期首残高の不一致：${row.label} 当期の期首 ${c0(toFloat(op))}円 ≠ 前期の期末 ${c0(prevClose.get(k))}円`)
      }
    }
  }

  // ---- 3. 繰越欠損金 --------------------------------------------------------
  const [nols, w] = parseNols(cy)
  warnings = warnings.concat(w)
  for (const n of nols) {
    const nid = n.id, ve = n.vintage_end
    const inId = `${p}:nol:${nid}:amount`
    tr.input(inId, `繰越欠損金（${ve} 終了年度発生・法人税）`, n.amount, _src(cy, `nol.${nid}.amount`))
    const partIds = { nat: inId }
    for (let [k, lbl, key] of [['inh', '住民税', 'amount_inh'], ['ent', '事業税', 'amount_ent']]) {
      const pid = `${p}:nol:${nid}:${k}`
      if (k === 'inh' && n.inh_tax) lbl = '住民税の控除対象額（法人税額基準）'
      if (!blank(n.raw[key])) tr.input(pid, `繰越欠損金（${ve}発生・${lbl}）`, n.parts[k], _src(cy, `nol.${nid}.${key}`))
      else tr.add(pid, `繰越欠損金（${ve}発生・${lbl}）`, n.parts[k], '{0}（法人税と同額）', [inId])
      partIds[k] = pid
    }
    n.part_ids = partIds
  }
  const nolNext = psum(nols.filter((n) => n.years_left === 1).map((n) => n.amount))

  // ---- 4. 会社区分 ----------------------------------------------------------
  const clsIn = { ...(cy.classification || {}) }
  let hist = (truthy(clsIn.history) ? clsIn.history : [{}, {}, {}, {}]).map((h) => ({ ...h }))
  const pad = {}   // Python の [{}] * 4 と同じく、足りない分は同じ辞書を共有する
  hist = [...hist, pad, pad, pad, pad].slice(0, 4)
  const histAuto = [null, null, null, null]
  if (truthy(pget(clsIn, 'auto_current_income', true))) {
    // 当期の課税所得は別表四の所得金額に欠損金の当期控除額を足し戻した額（欠損金控除前）
    hist[3].income = fl(cy.taxable_income) + fl(cy.nol_deduction)
    histAuto[3] = '当期の別表四'
    ;(older || []).forEach((oc, k) => {
      if (k > 2 || !truthy(oc) || !truthy((oc.status || {}).pdf)) return
      hist[2 - k] = { ...hist[2 - k], income: fl(oc.taxable_income) + fl(oc.nol_deduction) }
      histAuto[2 - k] = `${oc.fy_end ?? 'None'} 終了年度の別表四`
    })
  }
  clsIn.history = hist
  const cls = classify.decide(clsIn, dedTotal, nolNext)
  tr.addk(`${p}:class`, '会社区分（個社）', cls.final, '判定の記録を参照', [`${p}:temp:deductible_total`], { unit: 'class' })
  let comps
  const recIn = cy.recover || {}
  if (tsg) {
    const gc = ctx.nat_cls || (group.tsg_class || {})[year] || cls.final
    const gcls = Math.trunc(Number(gc))
    tr.addk(`${p}:class_nat`, '会社区分（通算グループ・国税）', gcls,
      ctx.nat_cls_why || 'グループの設定（通算グループ全体で判定）', [], { unit: 'class' })
    comps = [
      { key: 'nat', label: '国税（通算グループで判定）', parts: ['nat'], cls: gcls, income: natIncome(recIn) },
      { key: 'loc', label: '地方税（個社で判定）', parts: ['inh', 'ent'], cls: cls.final, income: recIn.income ?? null },
    ]
  } else {
    comps = [{ key: 'all', label: '全税目', parts: ['nat', 'inh', 'ent'], cls: cls.final, income: recIn.income ?? null }]
  }
  const horizon = Math.trunc(Number(recIn.horizon || 5))
  const large = cy.large !== null && cy.large !== undefined ? truthy(cy.large) : truthy(pget(company, 'large', true))

  // ---- 5. 回収可能性と繰延税金資産 -----------------------------------------
  const allocs = {}
  const extra = taxableExtra(items)
  for (const c of comps) {
    let a
    if (c.key === 'nat' && truthy(ctx.nat_alloc)) {
      a = ctx.nat_alloc   // 通算グループ全体でスケジューリングした結果（consol._groupCtx）
    } else {
      a = recover.allocate(
        c.cls, deductible.map((i) => ({ id: i.id, amount: i.amount, reversal: i.reversal, sched: i.sched, label: i.label })),
        nols.map((n) => ({ id: n.id, amount: nolBasis(n, c.key), years_left: n.years_left, vintage_end: n.vintage_end })),
        c.income, horizon, large, extra)
    }
    allocs[c.key] = a
    const add = a.warnings.filter((x) => !warnings.includes(x))
    warnings = warnings.concat(add)
  }

  const itemTax = (it, rsetNear, rsetFar) => {
    const sch = it.kind === 'deductible' ? recover.itemSchedule(it) : null
    const out = {}
    for (const c of comps) {
      const rn = psum(c.parts.map((x) => rsetNear[x])), rf = psum(c.parts.map((x) => rsetFar[x]))
      if (it.kind === 'taxable') {
        let y1 = it.reversal === 'short' ? it.amount : fl((truthy(it.sched) ? it.sched : [0])[0])
        y1 = Math.min(y1, it.amount)
        out[c.key] = { gross: y1 * rn + (it.amount - y1) * rf, rec: null, y1, rn, rf }
        continue
      }
      const y1 = Math.min(sch[0][0], it.amount)
      const gross = y1 * rn + (it.amount - y1) * rf
      const r = pget(allocs[c.key].rec_items, it.id, 0.0)
      const ry1 = Math.min(pget(allocs[c.key].y1_items, it.id, 0.0), r)
      const recv = ry1 * rn + (r - ry1) * rf
      out[c.key] = { gross, rec: recv, rec_amount: r, rec_y1: ry1, y1, rn, rf }
    }
    return out
  }

  // 住民税の控除対象額（法人税額基準）は、住民税（法人税割）の税率をそのままかける
  const partRate = (n, part, rset) => ((part === 'inh' && n.inh_tax) ? rset.inh_tax : rset[part])

  const nolTax = (n, rsetNear, rsetFar) => {
    const out = {}
    for (const c of comps) {
      const basis = nolBasis(n, c.key) || 1
      const used = pget(allocs[c.key].rec_nol, n.id, 0.0)
      const usedY1 = pget(allocs[c.key].nol_y1, n.id, 0.0)
      const recShare = used / basis, y1Share = usedY1 / basis
      let gross = 0.0, rec = 0.0
      for (const part of c.parts) {
        const a = n.parts[part]
        const rn_ = partRate(n, part, rsetNear), rf_ = partRate(n, part, rsetFar)
        gross += a * (y1Share * rn_ + (1 - y1Share) * rf_)
        rec += a * (y1Share * rn_ + (recShare - y1Share) * rf_)
      }
      out[c.key] = { gross, rec, rec_share: recShare, y1_share: y1Share }
    }
    return out
  }

  const one = comps.length === 1
  for (const it of items) {
    const t = itemTax(it, rs.near, rs.far)
    it.tax = t
    const base = `${p}:item:${it.id}`
    const schNote = pget(recover.REVERSALS, it.reversal, '')
    const grossIds = [], recIds = []
    for (const c of comps) {
      const ck = c.key
      const v = t[ck]
      const sfx = one ? '' : `（${c.label}）`
      const rnIds = c.parts.map((x) => rid('near', x))
      const rfIds = c.parts.map((x) => rid('far', x))
      let rnId, rfId
      if (one) { rnId = `${p}:rate:near:total`; rfId = `${p}:rate:far:total` } else {
        rnId = `${base}:${ck}:rn`; rfId = `${base}:${ck}:rf`
        tr.addk(rnId, `翌期解消分の税率（${c.label}）`, v.rn, rnIds.map((_, k) => `{${k}}`).join(' ＋ '), rnIds, { unit: 'rate' })
        tr.addk(rfId, `翌々期以降の税率（${c.label}）`, v.rf, rfIds.map((_, k) => `{${k}}`).join(' ＋ '), rfIds, { unit: 'rate' })
      }
      const y1Id = `${base}:y1`
      tr.addk(y1Id, `${it.label}のうち翌期解消額`, v.y1,
        it.reversal === 'short' ? '{0}（' + schNote + '）' : '解消スケジュールの1年目',
        it.reversal === 'short' ? [it.amount_id] : [], { src: it.reversal === 'short' ? null : _src(cy, `temp.${it.id}.sched`) })
      const gid = `${base}:${ck}:gross`
      const lbl = it.kind === 'deductible' ? '繰延税金資産（評価性引当額控除前）' : '繰延税金負債'
      tr.add(gid, `${it.label}の${lbl}${sfx}`, v.gross, '{0} × {1} ＋（{2} − {0}）× {3}', [y1Id, rnId, it.amount_id, rfId])
      grossIds.push(gid)
      if (it.kind === 'deductible') {
        const raId = `${base}:${ck}:rec_amount`
        tr.add(raId, `${it.label}のうち回収可能な一時差異${sfx}`, v.rec_amount,
          pget(allocs[ck].why, it.id, ''), [it.amount_id, ck !== 'nat' ? `${p}:class` : `${p}:class_nat`])
        const rid_ = `${base}:${ck}:rec`
        const ry1Id = `${base}:${ck}:rec_y1`
        const tbl = allocs[ck].table || []
        const r1 = tbl.length ? tbl[0].ratio : 1.0
        const rid1 = `${p}:alloc:${ck}:ratio1`
        if (!(rid1 in tr.nodes)) {
          tr.addk(rid1, `スケジューリング表1年目の充当率${sfx}`, r1,
            tbl.length ? '課税所得の枠 ÷ 将来減算一時差異の解消額（枠が足りるときは1）' : 'スケジューリング表を使わない区分のため1',
            [], { unit: 'ratio' })
        }
        if (Math.abs(v.rec_y1 - v.y1) < 1e-6) {
          tr.add(ry1Id, `回収可能額のうち翌期解消分${sfx}`, v.rec_y1, '{0}（翌期解消額の全額）', [y1Id])
        } else if (Math.abs(v.rec_y1 - v.y1 * r1) < 1e-6) {
          tr.add(ry1Id, `回収可能額のうち翌期解消分${sfx}`, v.rec_y1, '{0} × {1}', [y1Id, rid1])
        } else if (Math.abs(v.rec_y1) < 1e-9) {
          tr.add(ry1Id, `回収可能額のうち翌期解消分${sfx}`, 0.0, '翌期に回収できる解消額なし（回収可能額：{0}）→ 0', [raId])
        } else {
          tr.add(ry1Id, `回収可能額のうち翌期解消分${sfx}`, v.rec_y1, '回収可能額 {0} と翌期解消額 {1} の小さいほう', [raId, y1Id])
        }
        tr.add(rid_, `${it.label}の回収可能な繰延税金資産${sfx}`, v.rec,
          '{0} × {1} ＋（{2} − {0}）× {3}', [ry1Id, rnId, raId, rfId])
        recIds.push(rid_)
      }
    }
    it.gross = tr.sum(`${base}:gross`, `${it.label}の` + (it.kind === 'deductible' ? '繰延税金資産（評価性引当額控除前）' : '繰延税金負債'), grossIds)
    it.gross_id = `${base}:gross`
    if (it.kind === 'deductible') {
      it.rec = tr.sum(`${base}:rec`, `${it.label}の回収可能な繰延税金資産`, recIds)
      it.va = tr.add(`${base}:va`, `${it.label}の評価性引当額`, it.gross - it.rec, '{0} − {1}', [`${base}:gross`, `${base}:rec`])
      it.va_id = `${base}:va`
      it.why = comps.map((c) => pget(allocs[c.key].why, it.id, '')).join(' ／ ')
    }
  }

  for (const n of nols) {
    const t = nolTax(n, rs.near, rs.far)
    n.tax = t
    const base = `${p}:nolc:${n.id}`
    const grossIds = [], recIds = []
    for (const c of comps) {
      const ck = c.key
      const sfx = one ? '' : `（${c.label}）`
      const partIds = c.parts.map((x) => n.part_ids[x])
      const rfIds = c.parts.map((x) => (x === 'inh' && n.inh_tax) ? `${p}:rate:far:inhabitant` : rid('far', x))
      const rnIds = c.parts.map((x) => (x === 'inh' && n.inh_tax) ? `${p}:rate:near:inhabitant` : rid('near', x))
      const shareId = `${base}:${ck}:share`
      tr.addk(shareId, `回収可能な割合${sfx}`, t[ck].rec_share,
        'スケジューリングで控除できる欠損金 ÷ 欠損金（' + allocs[ck].summary + '）',
        [ck !== 'nat' ? `${p}:class` : `${p}:class_nat`], { unit: 'ratio' })
      const y1Id = `${base}:${ck}:y1share`
      tr.addk(y1Id, `うち翌期に控除する割合${sfx}`, t[ck].y1_share, '翌期に控除する欠損金 ÷ 欠損金（スケジューリング表の1年目）',
        [shareId], { unit: 'ratio' })
      const gid = `${base}:${ck}:gross`
      // 繰延税金資産 ＝ Σ 欠損金 ×（翌期控除割合 × 翌期の税率 ＋（1 − 翌期控除割合）× 翌々期以降の税率）
      const refs = [y1Id], f = []
      c.parts.forEach((x, k) => {
        const i0 = refs.length
        refs.push(partIds[k], rnIds[k], rfIds[k])
        f.push(`{${i0}} ×（{0} × {${i0 + 1}} ＋（1 − {0}）× {${i0 + 2}}）`)
      })
      tr.add(gid, `繰越欠損金（${n.vintage_end}発生）の繰延税金資産${sfx}`, t[ck].gross, f.join(' ＋ '), refs)
      const rid_ = `${base}:${ck}:rec`
      const refs2 = [y1Id, shareId], f2 = []
      c.parts.forEach((x, k) => {
        const i0 = refs2.length
        refs2.push(partIds[k], rnIds[k], rfIds[k])
        f2.push(`{${i0}} ×（{0} × {${i0 + 1}} ＋（{1} − {0}）× {${i0 + 2}}）`)
      })
      tr.add(rid_, `うち回収可能額${sfx}`, t[ck].rec, f2.join(' ＋ '), refs2)
      grossIds.push(gid)
      recIds.push(rid_)
    }
    n.gross = tr.sum(`${base}:gross`, `繰越欠損金（${n.vintage_end}発生）の繰延税金資産`, grossIds)
    n.rec = tr.sum(`${base}:rec`, `繰越欠損金（${n.vintage_end}発生）の回収可能額`, recIds)
    n.va = tr.add(`${base}:va`, `繰越欠損金（${n.vintage_end}発生）の評価性引当額`, n.gross - n.rec,
      '{0} − {1}', [`${base}:gross`, `${base}:rec`])
    n.gross_id = `${base}:gross`; n.rec_id = `${base}:rec`; n.va_id = `${base}:va`
  }

  // ---- 6. 合計 --------------------------------------------------------------
  const T = {}
  T.dta_temp = tr.sum(`${p}:dta_temp`, '将来減算一時差異の繰延税金資産（評価性引当額控除前）', deductible.map((i) => i.gross_id))
  T.dta_nol = tr.sum(`${p}:dta_nol`, '税務上の繰越欠損金の繰延税金資産（評価性引当額控除前）', nols.map((n) => n.gross_id))
  T.va_temp = tr.sum(`${p}:va_temp`, '将来減算一時差異等の合計に係る評価性引当額', deductible.map((i) => i.va_id))
  T.va_nol = tr.sum(`${p}:va_nol`, '税務上の繰越欠損金に係る評価性引当額', nols.map((n) => n.va_id))
  T.dtl = tr.sum(`${p}:dtl`, '繰延税金負債', taxable.map((i) => i.gross_id))
  T.net = tr.add(`${p}:net`, '繰延税金資産の純額（負債控除後）', T.dta_temp + T.dta_nol - T.va_temp - T.va_nol - T.dtl,
    '{0} ＋ {1} − {2} − {3} − {4}', [`${p}:dta_temp`, `${p}:dta_nol`, `${p}:va_temp`, `${p}:va_nol`, `${p}:dtl`])
  // 税目の部分ごとの純額（グループ通算では国税部分を通算グループ内で相殺して表示する）
  for (const c of comps) {
    const ck = c.key
    const refs = [], f = []
    for (const it of items) {
      if (it.kind === 'deductible') {
        refs.push(`${p}:item:${it.id}:${ck}:rec`)
        f.push((f.length ? '＋ ' : '') + `{${refs.length - 1}}`)
      } else {
        refs.push(`${p}:item:${it.id}:${ck}:gross`)
        f.push(`− {${refs.length - 1}}`)
      }
    }
    for (const n of nols) {
      refs.push(`${p}:nolc:${n.id}:${ck}:rec`)
      f.push((f.length ? '＋ ' : '') + `{${refs.length - 1}}`)
    }
    const val = psum(refs.map((r) => (r.split(':').pop().includes('rec') ? tr.get(r) : -tr.get(r))))
    T[`net_${ck}`] = tr.add(`${p}:net:${ck}`, `繰延税金資産の純額（${c.label}）`, val, f.join(' ') || '0（該当なし）', refs)
  }
  const ociItems = items.filter((i) => i.side === 'OCI')
  const ociNet = psum(ociItems.map((i) => (i.kind === 'deductible' ? i.rec : -i.gross)))
  T.net_oci = tr.add(`${p}:net_oci`, 'うち純資産直入（その他の包括利益）の項目', ociNet,
    ociItems.map((i, k) => (i.kind === 'deductible' ? `{${k}}` : `−{${k}}`)).join(' ＋ ') || '0（該当なし）',
    ociItems.map((i) => (i.kind === 'deductible' ? `${p}:item:${i.id}:rec` : i.gross_id)))
  T.net_pl = tr.add(`${p}:net_pl`, 'うち損益（法人税等調整額）に対応する純額', T.net - ociNet, '{0} − {1}', [`${p}:net`, `${p}:net_oci`])
  T.va = T.va_temp + T.va_nol
  const vaOci = psum(ociItems.filter((i) => i.kind === 'deductible').map((i) => i.va))
  const ociVaIds = ociItems.filter((i) => i.kind === 'deductible').map((i) => i.va_id)
  T.va_pl = tr.add(`${p}:va_pl`, '評価性引当額（損益に対応する分）', T.va - vaOci,
    '{0} ＋ {1}' + ociVaIds.map((_, k) => ` − {${k + 2}}`).join(''),
    [`${p}:va_temp`, `${p}:va_nol`, ...ociVaIds])

  // ---- 7. 税率変更の影響 ----------------------------------------------------
  const netUnder = (rn, rf) => {
    let net = 0.0, netOci = 0.0, vaPl = 0.0
    for (const it of items) {
      const t = itemTax(it, rn, rf)
      const gg = psum(Object.values(t).map((v) => v.gross))
      if (it.kind === 'deductible') {
        const r = psum(Object.values(t).map((v) => v.rec))
        net += r
        if (it.side === 'OCI') netOci += r
        else vaPl += gg - r
      } else {
        net -= gg
        if (it.side === 'OCI') netOci -= gg
      }
    }
    for (const n of nols) {
      const t = nolTax(n, rn, rf)
      const gg = psum(Object.values(t).map((v) => v.gross)), r = psum(Object.values(t).map((v) => v.rec))
      net += r
      vaPl += gg - r
    }
    return [net, netOci, vaPl]
  }

  // 項目ごとの税率変更の影響（増減分析で使う）
  const oldTxt = `同じ一時差異・回収可能額に改正前の税率（${oldLabel}）をあてはめて再計算`
  for (const it of items) {
    const t = itemTax(it, rs.old, rs.old)
    const base = `${p}:item:${it.id}`
    const gOld = psum(Object.values(t).map((v) => v.gross))
    tr.add(`${base}:gross_old`, `${it.label}（改正前の税率で計算）`, gOld, oldTxt, [`${p}:rate:old:total`])
    tr.add(`${base}:rc`, `${it.label}の税率変更の影響`, it.gross - gOld, '{0} − {1}', [it.gross_id, `${base}:gross_old`])
    if (it.kind === 'deductible') {
      const vaOld = gOld - psum(Object.values(t).map((v) => v.rec))
      tr.add(`${base}:va_old`, `${it.label}の評価性引当額（改正前の税率で計算）`, vaOld, oldTxt, [`${p}:rate:old:total`])
      tr.add(`${base}:va_rc`, `${it.label}の評価性引当額の税率変更の影響`, it.va - vaOld, '{0} − {1}', [it.va_id, `${base}:va_old`])
    }
  }
  for (const n of nols) {
    const t = nolTax(n, rs.old, rs.old)
    const base = `${p}:nolc:${n.id}`
    const gOld = psum(Object.values(t).map((v) => v.gross))
    const vaOld = gOld - psum(Object.values(t).map((v) => v.rec))
    tr.add(`${base}:gross_old`, `繰越欠損金（${n.vintage_end}発生）（改正前の税率で計算）`, gOld, oldTxt, [`${p}:rate:old:total`])
    tr.add(`${base}:rc`, `繰越欠損金（${n.vintage_end}発生）の税率変更の影響`, n.gross - gOld, '{0} − {1}', [n.gross_id, `${base}:gross_old`])
    tr.add(`${base}:va_old`, `繰越欠損金（${n.vintage_end}発生）の評価性引当額（改正前の税率で計算）`, vaOld, oldTxt, [`${p}:rate:old:total`])
    tr.add(`${base}:va_rc`, `繰越欠損金（${n.vintage_end}発生）の評価性引当額の税率変更の影響`, n.va - vaOld, '{0} − {1}', [n.va_id, `${base}:va_old`])
  }

  const [netOld, netOldOci, vaOldPl] = netUnder(rs.old, rs.old)
  tr.add(`${p}:net_old`, `繰延税金資産の純額（${oldLabel}で計算）`, netOld,
    '同じ一時差異・回収可能額に改正前の税率をあてはめて再計算', [`${p}:rate:old:total`])
  T.rc_total = tr.add(`${p}:rc_total`, '税率変更による繰延税金資産（純額）の増減', T.net - netOld, '{0} − {1}', [`${p}:net`, `${p}:net_old`])
  tr.add(`${p}:net_old_oci`, '（改正前の税率）うち純資産直入の項目', netOldOci, '同上', [`${p}:rate:old:total`])
  T.rc_oci = tr.add(`${p}:rc_oci`, 'うちその他の包括利益（評価差額金等）への影響', ociNet - netOldOci, '{0} − {1}', [`${p}:net_oci`, `${p}:net_old_oci`])
  T.rc_pl = tr.add(`${p}:rc_pl`, 'うち法人税等調整額への影響（増加は△）', T.rc_total - T.rc_oci, '{0} − {1}', [`${p}:rc_total`, `${p}:rc_oci`])
  T.va_old_pl = tr.add(`${p}:va_old_pl`, '評価性引当額（損益分・改正前の税率で計算）', vaOldPl, '改正前の税率で再計算', [`${p}:rate:old:total`])
  // うち税法の改正によるもの（注記4）：同じ前提で、前期末までに成立した税法の税率との差
  let nl, nlo, lawRefs, lawNote
  if ('old_law_near' in rs) {
    [nl, nlo] = netUnder(rs.old_law_near, rs.old_law)
    lawRefs = [`${p}:rate:old_law_near:total`, `${p}:rate:old_law:total`]
    lawNote = '同じ一時差異・回収可能額・税率の前提に、前期末までに成立した税法の税率（翌期・翌々期以降）をあてはめて再計算'
  } else {
    nl = netOld; nlo = netOldOci
    lawRefs = [`${p}:rate:old:total`]
    lawNote = '手入力の税率のため、改正前の税率との差をすべて税法の改正によるものとする'
  }
  tr.add(`${p}:net_old_law`, '繰延税金資産の純額（税法の改正前の税率で計算）', nl, lawNote, lawRefs)
  tr.add(`${p}:net_old_law_oci`, '（税法の改正前）うち純資産直入の項目', nlo, lawNote, lawRefs)
  T.rcl_total = tr.add(`${p}:rcl_total`, 'うち税法の改正による繰延税金資産（純額）の増減', T.net - nl, '{0} − {1}', [`${p}:net`, `${p}:net_old_law`])
  T.rcl_oci = tr.add(`${p}:rcl_oci`, 'うち税法の改正によるその他の包括利益への影響', ociNet - nlo, '{0} − {1}', [`${p}:net_oci`, `${p}:net_old_law_oci`])
  T.rcl_pl = tr.add(`${p}:rcl_pl`, 'うち税法の改正による法人税等調整額への影響（増加は△）', T.rcl_total - T.rcl_oci, '{0} − {1}', [`${p}:rcl_total`, `${p}:rcl_oci`])

  // ---- 8. 期首残高と法人税等調整額 -----------------------------------------
  const opening = truthy(cy.opening) ? cy.opening : {}
  let opNet, opVa
  if (prevRes !== null && prevRes !== undefined) {
    opNet = tr.add(`${p}:open_net_pl`, '期首の繰延税金資産純額（損益分）', prevRes.totals.net_pl, '{0}（前期の計算結果）', [`${prevRes.p}:net_pl`])
    opVa = tr.add(`${p}:open_va_pl`, '期首の評価性引当額（損益分）', prevRes.totals.va_pl, '{0}（前期の計算結果）', [`${prevRes.p}:va_pl`])
  } else {
    opNet = opening.net_dta_pl ?? null
    opVa = opening.va ?? null
    if (opNet !== null) tr.input(`${p}:open_net_pl`, '期首の繰延税金資産純額（損益分）', toFloat(opNet), _src(cy, 'opening.net_dta_pl'))
    if (opVa !== null) tr.input(`${p}:open_va_pl`, '期首の評価性引当額（損益分）', toFloat(opVa), _src(cy, 'opening.va'))
  }
  const pl = { ...(cy.pl || {}) }
  const pcItems = cy.per_capita_items || []
  for (const [k, lbl] of [['pbt', '税引前当期純利益'], ['current_tax', '法人税、住民税及び事業税'],
    ['per_capita', '住民税均等割'], ['tax_credits', '税額控除']]) {
    if (k === 'per_capita' && pcItems.length) {
      // 自治体ごとの均等割（地方税の申告書）の合計
      const ids = []
      for (const it of pcItems) {
        const iid = `${p}:pc:${it.id}`
        tr.input(iid, it.label || '均等割', fl(it.amount), _src(cy, `per_capita_items.${it.id}.amount`))
        ids.push(iid)
      }
      tr.sum(`${p}:pl:per_capita`, '住民税均等割（自治体ごとの合計）', ids)
      pl.per_capita = tr.get(`${p}:pl:per_capita`)
      continue
    }
    tr.input(`${p}:pl:${k}`, lbl, fl(pl[k]), _src(cy, `pl.${k}`))
  }
  const booked = pl.booked_deferred
  if (!blank(booked)) tr.input(`${p}:pl:booked_deferred`, '法人税等調整額（会社の計上額）', toFloat(booked), _src(cy, 'pl.booked_deferred'))
  let deferredId
  if (opNet !== null && opNet !== undefined) {
    T.deferred = tr.add(`${p}:deferred`, '法人税等調整額（このアプリの計算）', -(T.net_pl - toFloat(opNet)),
      '−（{0} − {1}）', [`${p}:net_pl`, `${p}:open_net_pl`])
    deferredId = `${p}:deferred`
    if (!blank(booked)) {
      const diff = T.deferred - toFloat(booked)
      tr.add(`${p}:deferred_diff`, '法人税等調整額の差（計算 − 会社の計上額）', diff, '{0} − {1}', [`${p}:deferred`, `${p}:pl:booked_deferred`])
      if (Math.abs(diff) >= 1) warnings.push(`法人税等調整額：計算 ${c0(T.deferred)}円 と会社の計上額 ${c0(toFloat(booked))}円 が ${c0(diff)}円 違います`)
    }
  } else if (!blank(booked)) {
    T.deferred = toFloat(booked)
    deferredId = `${p}:pl:booked_deferred`
    warnings.push('期首の繰延税金資産が不明のため、法人税等調整額は会社の計上額を使います')
  } else {
    T.deferred = 0.0
    deferredId = null
    if (year !== 'pp') warnings.push('期首の繰延税金資産・法人税等調整額の計上額がないため、法人税等調整額を0としています')
  }

  // ---- 9. 税率差異の材料 ----------------------------------------------------
  const tCurId = `${p}:rate:current:total`
  const tCur = rs.current.total
  const permIds = {}
  for (const row of (cy.perm || [])) {
    const amt = fl(row.amount)
    if (!amt) continue
    const cat = row.category || 'other'
    const sign = row.kind === 'ded' ? -1 : 1
    const inId = `${p}:perm:${row.id}:amount`
    tr.input(inId, `${row.label}（別表四・${sign < 0 ? '減算' : '加算'}）`, amt, _src(cy, `perm.${row.id}.amount`))
    const tid = `${p}:perm:${row.id}:tax`
    tr.add(tid, `${row.label}の税効果`, sign * amt * tCur, (sign < 0 ? '−' : '') + '{0} × {1}', [inId, tCurId])
    tr.meta(tid, 'income', sign * amt, inId, `${row.label}（別表四・${sign < 0 ? '減算' : '加算'}・社外流出）`,
      tCur, `${pget(company, 'name', code)}の法定実効税率`, [tCurId], code)
    const line = pget(PERM_CATEGORY_LABELS, cat, 'その他')
    if (!(line in permIds)) permIds[line] = []
    permIds[line].push(tid)
  }
  for (const [line, ids] of Object.entries(permIds)) tr.sum(`${p}:rec:${line}`, line, ids)
  tr.add(`${p}:rec:均等割`, '住民税均等割', fl(pl.per_capita), '{0}', [`${p}:pl:per_capita`])
  tr.meta(`${p}:rec:均等割`, 'tax', fl(pl.per_capita), `${p}:pl:per_capita`, '住民税均等割額（地方税の申告書）', 1.0, '税額のため100%', [], code)
  tr.add(`${p}:rec:税額控除`, '税額控除', -fl(pl.tax_credits), '−{0}', [`${p}:pl:tax_credits`])
  tr.meta(`${p}:rec:税額控除`, 'tax', -fl(pl.tax_credits), `${p}:pl:tax_credits`, '法人税額の特別控除額（別表一）', 1.0, '税額のため100%', [], code)
  if (opVa !== null && opVa !== undefined) {
    tr.add(`${p}:rec:評価性引当額`, '評価性引当額の増減', T.va_old_pl - toFloat(opVa), '{0} − {1}（税率変更の影響を除く）',
      [`${p}:va_old_pl`, `${p}:open_va_pl`])
    tr.meta(`${p}:rec:評価性引当額`, 'tax', T.va_old_pl - toFloat(opVa), `${p}:rec:評価性引当額`,
      '評価性引当額（損益分）の期末 − 期首（税率変更の影響を除く）', 1.0, '税額のため100%', [], code)
  }
  tr.add(`${p}:rec:税率変更`, '税率変更による期末繰延税金資産の修正', -T.rc_pl, '−{0}', [`${p}:rc_pl`])
  tr.meta(`${p}:rec:税率変更`, 'tax', -T.rc_pl, `${p}:rc_pl`, '税率変更による繰延税金資産（損益分）の修正額（減少は＋）', 1.0, '税額のため100%', [], code)
  // 会社単位の税率差異の「基準」の行：税引前当期純利益 × 当期の法定実効税率
  tr.add(`${p}:rec:base`, '税引前当期純利益 × 当期の法定実効税率', fl(pl.pbt) * tCur, '{0} × {1}', [`${p}:pl:pbt`, tCurId])
  const taxTotalRefs = [`${p}:pl:current_tax`, ...(deferredId ? [deferredId] : [])]
  T.tax_total = tr.add(`${p}:tax_total`, '法人税等合計', fl(pl.current_tax) + T.deferred,
    taxTotalRefs.map((_, k) => `{${k}}`).join(' ＋ '), taxTotalRefs)

  const out = {
    p, code, year, rates: rs, raw_rates: raw, gaikei: gaikeiFlags, old_label: oldLabel, profile_mode: profile.mode,
    items, nols, totals: T, classification: cls,
    comps: comps.map((c) => ({ key: c.key, label: c.label, cls: c.cls })),
    alloc: Object.fromEntries(Object.entries(allocs).map(([k, a]) => [k, { table: a.table, summary: a.summary }])),
  }
  out.rec_detail = _companyRec(tr, p, Object.keys(permIds), opVa !== null && opVa !== undefined)
  Object.assign(out, {
    perm_lines: Object.keys(permIds), hist_auto: histAuto, hist_used: hist.map((h) => h.income ?? null), has_open_va: opVa !== null && opVa !== undefined,
    warnings, tsg, deferred_id: deferredId, t_cur: tCur,
  })
  return out
}
