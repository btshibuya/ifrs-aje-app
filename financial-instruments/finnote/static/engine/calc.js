// 金融商品注記の計算（Web版）：finnote/calc.py を JavaScript に移したもの
// Python 版と同じノードID・式・値・確認事項を作る（tests/test_web_parity.py で全ノードを照合している）。
// 計算を直すときは、calc.py と同時に直してください。
import { Trace, pySum } from './trace.js'
import { ACC, ACCOUNTS, BUCKETS, FV_METHODS, ROW_LABELS, SEC_TYPES, TECHNIQUE_TEXT, rowKey } from './masters.js'

export const YEARS = ['prior', 'cur']
// 借入金・貸付金として返済予定・利息・借入先別の集計をする科目
export const LOAN_ACCTS = ['lt_loans', 'deposits', 'st_loans', 'bonds', 'lt_debt', 'lease']

// ---- 日付（"YYYY-MM-DD" の文字列で扱う） ------------------------------------------------
const pad = (n, w = 2) => String(n).padStart(w, '0')
const iso = (y, m, d) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()
export function d(s) {
  if (!s) return null
  const t = String(s).slice(0, 10).replace(/\//g, '-')
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t)
  if (!m) return null
  const [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (mo < 1 || mo > 12 || da < 1 || da > lastDay(y, mo)) return null
  return iso(y, mo, da)
}
const parts = (x) => x.split('-').map(Number)
export function addMonths(x, m) {
  const [y0, mo0, d0] = parts(x)
  const total = mo0 - 1 + m
  const y = y0 + Math.floor(total / 12)
  const mo = ((total % 12) + 12) % 12 + 1
  const last = lastDay(y, mo)
  const day = d0 === lastDay(y0, mo0) ? last : Math.min(d0, last)   // 月末から月末へ
  return iso(y, mo, day)
}
export const monthsBetween = (a, b) => { const [y1, m1] = parts(a); const [y2, m2] = parts(b); return (y2 - y1) * 12 + (m2 - m1) }
export function lenderOf(it, ic, cos) {
  if (ic) return [`group:${ic}`, `${ic} ${cos[ic] ?? ''}（グループ会社）`.replaceAll('  ', ' ')]
  const name = (it.lender || '').trim() || (it.name || '').trim() || '（借入先・貸付先の記入なし）'
  const br = (it.branch || '').trim()
  return [`ext:${name}／${br}`, name + (br ? `／${br}` : '')]
}
export const daysBetween = (a, b) => { const [y1, m1, d1] = parts(a); const [y2, m2, d2] = parts(b); return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000) }
export function bucketOf(pay, fyEnd, kind) {
  for (const [key, , years] of BUCKETS[kind]) if (years === null || pay <= addMonths(fyEnd, 12 * years)) return key
  return BUCKETS[kind][BUCKETS[kind].length - 1][0]
}
// 数値（文字は半角の数字・小数点・符号・指数だけを受け付ける。calc.py と同じ規則）
export function num(v) {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'boolean') return v ? 1 : 0
  if (typeof v === 'number') return v
  const s = String(v).trim()
  return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) ? Number(s) : null
}
export function daysBasis(group) { const b = num(group.days_basis); return b && b > 0 ? Math.trunc(b) : 365 }
// 金額の文字（Python の f"{x:,.2f}"・f"{x:,.0f}" と同じく、ちょうど半分は偶数へ丸める）
// Python は2進の値そのもの（1.015 は 1.01499999… なので 1.01）で丸める。ブラウザの toLocaleString は10進の表示桁（1.015）で
// 丸めるため小数第3位がちょうど5に見える額で食い違う。そこで toFixed（2進の値の正確な10進の桁を出す）で桁を出してから丸める
export function pyFixed(x, d) {
  const a = Math.abs(x)
  if (!Number.isFinite(a) || a >= 1e21) return String(x)
  const neg = x < 0 || Object.is(x, -0)
  const [ip, fp] = a.toFixed(60).split('.')
  const digits = (ip + fp.slice(0, d)).split('').map(Number)
  const rest = fp.slice(d)
  const up = rest[0] > '5' || (rest[0] === '5' && (/[1-9]/.test(rest.slice(1)) || digits[digits.length - 1] % 2 === 1))
  if (up) {
    let k = digits.length - 1
    while (k >= 0 && digits[k] === 9) { digits[k] = 0; k-- }
    if (k >= 0) digits[k] += 1; else digits.unshift(1)
  }
  const s = digits.join('')
  const intPart = s.slice(0, s.length - d) || '0', frac = d ? s.slice(s.length - d) : ''
  return { neg, intPart: String(BigInt(intPart)), frac }
}
function pyComma(x, d) {   // Python の f"{x:,.{d}f}"
  const r = pyFixed(x, d)
  if (typeof r === 'string') return r
  return (r.neg ? '-' : '') + r.intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d ? '.' + r.frac : '')
}
export const f2 = (x) => pyComma(x, 2)
export const f0 = (x) => pyComma(x, 0)
function gfmt(x) {
  if (x === 0) return '0'
  const e = Math.floor(Math.log10(Math.abs(Number(x.toPrecision(6)))))
  if (e < -4 || e >= 6) { const [m, ex] = x.toExponential(5).split('e'); return `${m.replace(/\.?0+$/, '')}e${ex[0] === '-' ? '-' : '+'}${ex.replace(/[+-]/, '').padStart(2, '0')}` }
  return String(Number(x.toPrecision(6)))
}
export function intTolPct(group) { const v = num((group || {}).int_tol_pct); return v !== null && v >= 0 ? v : 0.01 }

// ---- 表示額（calc.py の shown と同じ） --------------------------------------------------
export function shown(v, group) {
  const unit = group.unit === 'million' ? 1e6 : 1000
  const x = Number(v.toFixed(6)) / unit
  if (group.rounding === 'round') return (Math.sign(x) * Math.floor(Math.abs(x) + 0.5)) || 0
  return Math.trunc(x) || 0
}

// ---- 区分の判定 ----------------------------------------------------------------------
export function measureOf(it) {
  const a = ACC[it.account] || {}
  if (it.account === 'securities') return { afs: 'fv', htm: 'amort', affil: 'amort', no_market: 'nomkt' }[it.holding || 'afs'] || 'fv'
  if (it.account === 'derivatives') return 'fv'
  if (a.short) return 'omit'
  return 'amort'
}
export function methodOf(it, measure) {
  if (measure === 'omit' || measure === 'nomkt') return null
  if (it.fv_method in FV_METHODS) return it.fv_method
  if (it.account === 'securities') return 'quoted'
  if (it.account === 'derivatives') return 'manual'
  return 'dcf'
}
export function guessLevel(it, method) {
  const steps = []
  if (method === 'quoted') {
    steps.push(['相場価格を用いている', true])
    const active = (it.sec_type || 'stock') !== 'bond'
    steps.push(['活発な市場における無調整の相場価格である（株式・上場投資信託など。債券は通常は活発な市場とはいえない）', active])
    return [active ? 1 : 2, steps]
  }
  steps.push(['相場価格を用いている', false])
  const unobs = !!it.unobservable
  steps.push(['時価の算定に重要な観察できないインプットを用いている', unobs])
  return [unobs ? 3 : 2, steps]
}
const blank = (s) => !(s || '').trim()

// ---- 会社別の計算 --------------------------------------------------------------------
class Company {
  constructor(tr, code, y, co, cy, group, codes, cos = {}) {
    Object.assign(this, { tr, code, y, co, cy, group, codes, cos })
    this.P = `${code}:${y}`
    this.cur = (cy.currency || co.currency || 'JPY').toUpperCase()
    this.foreign = this.cur !== 'JPY'
    this.u = this.foreign ? `fc:${this.cur}` : 'yen'
    this.fyEnd = d(cy.fy_end)
    this.warnings = []; this.items = {}; this.recs = []; this.brecs = []; this.cfrecs = []
    this.tol = this.foreign ? 0.005 : 0.5
    // 会社の通貨（帳簿の通貨）の単位・許容差・換算レート。明細ごとの通貨（国内会社の外貨建て）は item() で切り替える
    this.coU = this.u; this.coTol = this.tol
    this.coFxid = this.foreign ? `${this.P}:fx` : null
    this.fxid = this.coFxid; this.icur = this.cur
    this.fxMissing = new Set(); this.fxNeeded = new Set()
  }
  get coForeign() { return this.cur !== 'JPY' }
  rateEntry(cur, dt) {
    for (const e of [...(this.cy.fx_rates || [])].reverse()) if ((e.currency || '').trim().toUpperCase() === cur && d(e.date) === dt && num(e.rate)) return e   // 重なるときは後の行
    return null
  }
  fxClose(cur) {
    const nid = `${this.P}:fx:${cur}`
    if (!(nid in this.tr.nodes)) {
      this.fxNeeded.add(`${cur}\u0000${this.fyEnd || ''}`)
      const e = this.rateEntry(cur, this.fyEnd)
      if (!e) this.warn(`${cur}の期末レート（${this.fyEnd ?? 'None'}）が入力されていません（基本情報の「為替レート」に入力してください）`, 'basic')
      this.tr.input(nid, `期末レート（1${cur}あたり円・${this.fyEnd ?? 'None'}）`, num((e || {}).rate) || 0.0, this.src(`fx_rates.${cur}.${this.fyEnd ?? 'None'}`, (e || {}).basis), 'fx')
    }
    return nid
  }
  fxAt(cur, dt) {
    if (dt === this.fyEnd) return this.fxClose(cur)
    this.fxNeeded.add(`${cur}\u0000${dt}`)
    const e = this.rateEntry(cur, dt)
    if (!e) { this.fxMissing.add(`${cur}\u0000${dt}`); return this.fxClose(cur) }
    const nid = `${this.P}:fx:${cur}:${dt}`
    if (!(nid in this.tr.nodes)) this.tr.input(nid, `利払日のレート（1${cur}あたり円・${dt}）`, num(e.rate), this.src(`fx_rates.${cur}.${dt}`, e.basis), 'fx')
    return nid
  }
  warn(text, tab, item = null) { this.warnings.push({ text, tab, item }) }
  src(path, note = null) {
    const s = (this.cy.src || {})[path]
    return s || { type: 'manual', path, ...(note ? { note } : {}) }
  }
  J(nid) {
    if (!this.fxid) return nid
    const n = this.tr.nodes[nid]
    const jid = nid + '_j'
    this.tr.add(jid, n.label + '（円換算）', n.value * this.tr.get(this.fxid), '{0} × {1}', [nid, this.fxid])
    return jid
  }
  run() {
    const { tr, P, cy } = this
    if (this.fyEnd === null) this.warn('期末日が入力されていません（期日区分・割引計算ができません）', 'basic')
    if (this.foreign) {
      const rate = num((cy.fx || {}).rate)
      if (!rate) this.warn(`期末レート（${this.cur}→円）が入力されていません`, 'basic')
      tr.input(`${P}:fx`, `期末レート（1${this.cur}あたり円）`, rate || 0.0, this.src('fx.rate', (cy.fx || {}).basis), 'fx')
      const avg = num((cy.fx || {}).avg)
      if (avg) tr.input(`${P}:fxavg`, `期中平均レート（1${this.cur}あたり円）`, avg, this.src('fx.avg', (cy.fx || {}).avg_basis), 'fx')
      else tr.add(`${P}:fxavg`, `期中平均レート（1${this.cur}あたり円・未入力のため期末レート）`, tr.get(`${P}:fx`), '{0}', [`${P}:fx`], null, 'fx', 'calc',
        '期中平均レートが未入力のため、利息の換算に期末レートを使っています')
    }
    const seen = new Set()
    ;(cy.items || []).forEach((it0, n) => {
      let it = it0
      if (!it.id || seen.has(it.id)) {
        const nw = `${it.id || 'noid'}_dup${n}`
        this.warn(`「${it.name || ''}」の明細IDが重複（または空欄）のため、別のID（${nw}）として計算しました。収集パッケージを取り込み直すか、行を入れ直してください`,
          (ACC[it.account] || {}).group || 'sec', it.id)
        it = { ...it, id: nw }
      }
      seen.add(it.id)
      try { this.item(it) } catch (e) { this.warn(`「${it.name || it.id}」を計算できませんでした：${e.message}`, (ACC[it.account] || {}).group || 'sec', it.id) }
    })
    this.u = this.coU; this.tol = this.coTol; this.fxid = this.coFxid; this.icur = this.cur
    this.reconcile()
    return { items: this.items, warnings: this.warnings, currency: this.cur, foreign: this.foreign, P, fy_end: cy.fy_end ?? null,
      fx_needed: [...this.fxNeeded].sort().map((k) => { const [c, x] = k.split('\u0000'); return { currency: c, date: x } }) }
  }

  item(it) {
    const { tr, P } = this
    const acct = ACC[it.account]
    const iid = it.id
    const I = `${P}:it:${iid}`
    const tab = acct ? acct.group : 'sec'
    if (!acct) { this.warn(`「${it.name ?? 'None'}」の科目「${it.account ?? 'None'}」がマスタにありません`, tab, iid); return }
    const nm = it.name || acct.label
    const meas = measureOf(it)
    let meth = methodOf(it, meas)
    const sp = `items.${iid}`
    const info = { account: acct.key, measure: meas, method: meth, name: nm, node: {} }
    this.items[iid] = info
    let icur = (it.currency || '').trim().toUpperCase() || this.cur
    if (icur !== this.cur && this.foreign) { this.warn(`「${nm}」：在外子会社の明細は会社の通貨（${this.cur}）で入力します（通貨「${icur}」は使いません）`, tab, iid); icur = this.cur }
    this.icur = icur
    if (icur === this.cur) { this.u = this.coU; this.tol = this.coTol; this.fxid = this.coFxid } else { this.u = `fc:${icur}`; this.tol = 0.005; this.fxid = this.fxClose(icur) }
    info.currency = icur; info.fx = this.fxid

    const bookV = num(it.book)
    if (bookV === null) this.warn(`「${nm}」の計上額が空欄です`, tab, iid)
    tr.input(`${I}:book`, `${nm} 計上額`, bookV || 0.0, this.src(`${sp}.book`), this.u)
    info.node.book = this.J(`${I}:book`)

    info.base = `${I}:book`
    if (num(it.redemption) !== null) {
      tr.input(`${I}:red`, `${nm} 償還（返済）予定額`, num(it.redemption), this.src(`${sp}.redemption`), this.u)
      info.base = `${I}:red`
    }
    const sched = this.schedule(it, I, nm, tab, info.base)
    info.sched = sched.map((r) => ({ k: r.k, date: r.date, gen: r.gen }))
    info.terms = it.terms ?? null
    const t_ = it.terms || {}
    Object.assign(info, { lender: (it.lender || '').trim(), branch: (it.branch || '').trim(), start: d(it.start), anchor: d(it.anchor),
      collateral: (it.collateral || '').trim(), maturity: d(it.maturity), rate: it.terms && Object.keys(t_).length && t_.method ? num(t_.rate) : null })

    // グループ内取引・借入先・利息（時価から経過利息を除くため、時価より先に）
    const ic = (it.ic || '').trim()
    if (ic && !this.codes.has(ic)) this.warn(`「${nm}」のグループ内相手先「${ic}」は会社の一覧にありません（連結消去の対象になりません）`, tab, iid)
    if (ic === this.code) this.warn(`「${nm}」のグループ内相手先が自社になっています`, tab, iid)
    info.ic = ic && this.codes.has(ic) && ic !== this.code ? ic : ''
    ;[info.lender_key, info.lender_label] = lenderOf(it, info.ic, this.cos)
    if (LOAN_ACCTS.includes(acct.key)) this.interest(it, I, nm, acct, sched, tab, info)
    if (meas === 'fv' || meas === 'amort') {
      if (meth === 'dcf') {
        if (!this.discount(it, I, nm, sched, tab)) { meth = 'dcf_fallback'; info.method = meth }
      } else if (meth === 'book' || (num(it.fv) === null && meas === 'fv')) {
        tr.add(`${I}:fv`, `${nm} 時価`, tr.get(`${I}:book`), '{0}', [`${I}:book`], null, this.u, 'calc',
          meth === 'book' ? '時価は帳簿価額と近似（計上額をそのまま用いる）' : '時価で計上しているため計上額＝時価')
      } else {
        const fv = num(it.fv)
        if (fv === null) this.warn(`「${nm}」の時価が空欄です（算定方法：${FV_METHODS[meth]}）`, tab, iid)
        tr.input(`${I}:fv`, `${nm} 時価`, fv || 0.0, this.src(`${sp}.fv`), this.u)
      }
      info.node.fv = this.J(`${I}:fv`)
      const jb = info.node.book, jf = info.node.fv
      tr.add(`${I}:diff`, `${nm} 差額（時価 − 計上額）`, tr.get(jf) - tr.get(jb), '{0} − {1}', [jf, jb])
      info.node.diff = `${I}:diff`
      if (meas === 'fv' && Math.abs(tr.get(`${I}:fv`) - tr.get(`${I}:book`)) > this.tol) this.warn(`「${nm}」は時価で計上する区分ですが、計上額と時価が一致しません`, tab, iid)
      const [lv, steps] = guessLevel(it, meth)
      const final = [1, 2, 3, '1', '2', '3'].includes(it.level) ? Number(it.level) : lv
      Object.assign(info, { level: final, level_guess: lv, level_steps: steps, level_override: final !== lv })
      if (meth === 'dcf_fallback') { /* 時価が暫定値のため、レベルの理由は確認しない */ } else if (final !== lv && blank(it.level_reason)) {
        this.warn(`「${nm}」のレベルを自動判定（レベル${lv}）からレベル${final}に変えた理由が空欄です`, tab, iid)
      }
      if (final === 3 && meth !== 'dcf_fallback' && blank(it.level_reason)) this.warn(`「${nm}」はレベル3ですが、観察できないインプットの説明（レベルの理由）が空欄です`, tab, iid)
    }
    if (acct.key === 'securities' && it.holding !== 'no_market' && !['stock', 'bond', 'other'].includes(it.sec_type)) {
      this.warn(`「${nm}」の種類（株式・債券・その他）が空欄のため、レベル別内訳・その他有価証券の表に入りません`, tab, iid)
    }
    if (acct.key === 'securities' && (it.holding || 'afs') === 'afs') {
      const cost = num(it.cost)
      if (cost === null) this.warn(`「${nm}」の取得原価が空欄です（その他有価証券の注記に必要）`, tab, iid)
      tr.input(`${I}:cost`, `${nm} 取得原価`, cost || 0.0, this.src(`${sp}.cost`), this.u)
      info.node.cost = this.J(`${I}:cost`)
    }
    this.buckets(it, I, nm, acct, meas, sched, tab, info)


    let rk = rowKey(acct.key, it.holding)
    if (acct.key === 'derivatives') rk = tr.get(`${I}:fv`) >= 0 ? 'derivatives:a' : 'derivatives:l'
    const rec = {
      year: this.y, co: this.code, item: iid, name: nm, acct: acct.key, rowkey: rk, measure: meas, method: meth || '',
      level: info.level || 0, sectype: it.sec_type || '', ic: info.ic ? 'グループ内' : '外部', icco: info.ic, currency: this.icur,
      book: info.node.book, fv: info.node.fv ?? null, cost: info.node.cost ?? null, book_fc: `${I}:book`,
      fv_fc: meas === 'fv' || meas === 'amort' ? `${I}:fv` : null, cost_fc: info.node.cost ? `${I}:cost` : null,
      fx: this.fxid, afs_side: '', dr_basis: info.dr_basis ?? '',
      side: acct.side, lender_key: info.lender_key, lender_label: info.lender_label, acc: info.node.acc ?? null, yint: info.node.yint ?? null,
      acc_fc: `${I}:acc` in tr.nodes && meth === 'dcf' ? `${I}:acc` : null, acc_prepaid: info.acc_kind === 'prepaid',
      book_cc: this.icur === this.cur ? `${I}:book` : info.node.book,
      cost_cc: info.node.cost ? (this.icur === this.cur ? `${I}:cost` : info.node.cost) : null,
    }
    if (rk === 'derivatives:l') {
      tr.add(`${I}:fv_abs`, `${nm} 時価（負債の表示額＝符号を反転）`, -tr.get(rec.fv), '{0} × −1', [rec.fv])
      rec.fv_abs = `${I}:fv_abs`
    }
    if (rec.cost) {
      rec.afs_side = tr.get(rec.book) > tr.get(rec.cost) ? 'gain' : 'loss'
      info.afs_side = rec.afs_side
    }
    this.recs.push(rec)
    info.rowkey = rk
  }

  schedule(it, I, nm, tab, base) {
    const { tr } = this
    const iid = it.id
    const out = []
    this.gridInfo = null
    if (!this.fyEnd) return []
    const all = it.cf || []
    const cfs = all.map((r, idx) => [idx, r]).filter(([, r]) => d(r.date))
    if (cfs.length < all.length) this.warn(`「${nm}」の返済予定表に支払日が空欄・誤りの行があります（計算に含めていません）`, tab, iid)
    if (cfs.length) {
      cfs.sort((a, b) => (d(a[1].date) < d(b[1].date) ? -1 : d(a[1].date) > d(b[1].date) ? 1 : a[0] - b[0]))
      cfs.forEach(([idx, r], k) => {
        const p = `${I}:cf:${k}:p`, i = `${I}:cf:${k}:i`
        tr.input(p, `${nm} 第${k + 1}回 元本（${r.date}）`, num(r.principal) || 0.0, this.src(`items.${iid}.cf.${idx}.principal`), this.u)
        tr.input(i, `${nm} 第${k + 1}回 利息（${r.date}）`, num(r.interest) || 0.0, this.src(`items.${iid}.cf.${idx}.interest`), this.u)
        out.push({ k, date: d(r.date), p, i, gen: false })
      })
      return out
    }
    const t = it.terms || {}
    const mat = d(it.maturity)
    if (!it.terms || !Object.keys(t).length || !t.method || !mat || !this.fyEnd) return []
    const fq = num(t.freq)
    const freq = fq ? Math.trunc(fq) : (t.method === 'bullet' ? 12 : 6)
    if (freq < 1 || freq > 120) { this.warn(`「${nm}」の返済・利払の間隔（${t.freq ?? 'None'}か月）が1〜120か月の範囲外のため、返済予定を作れません`, tab, iid); return [] }
    if (mat <= this.fyEnd) { this.warn(`「${nm}」の最終期日（${mat}）が期末日以前です`, tab, iid); return [] }
    const anchor = d(it.anchor) || this.fyEnd
    let j = Math.floor(monthsBetween(anchor, this.fyEnd) / freq) - 1
    while (addMonths(anchor, freq * j) > this.fyEnd) j--
    while (addMonths(anchor, freq * (j + 1)) <= this.fyEnd) j++
    const j0 = j
    const dates = [], grid = []
    for (;;) {
      j++
      const x = addMonths(anchor, freq * j)
      if (x >= mat) { dates.push(mat); grid.push(x === mat); break }
      if (addMonths(anchor, freq * (j + 1)) > mat && daysBetween(x, mat) <= 7) { dates.push(mat); grid.push(true); break }   // 最終期日が約定日の数日後（休日の調整など）
      dates.push(x); grid.push(true)
    }
    const n = dates.length
    const startNote = d(it.anchor) ? `基準日 ${anchor} から（期末日 ${this.fyEnd} より後の約定日）` : `期末日 ${this.fyEnd} から`
    tr.add(`${I}:n`, `${nm} 返済回数`, n, null, [], { type: 'calc', note: `${startNote} ${freq}か月ごと、最終期日 ${mat} まで：${n}回` }, 'count', 'input')
    const last = addMonths(anchor, freq * j0)
    const st = d(it.start)
    const fromStart = !!(st && last < st && st <= this.fyEnd)
    this.gridInfo = { anchor, freq, j0, last, accFrom: fromStart ? st : last, fromStart }
    tr.input(`${I}:crate`, `${nm} 契約利率`, num(t.rate) || 0.0, this.src(`items.${iid}.terms.rate`), 'rate')
    const method = t.method
    const prepay = !!t.prepay
    if (method === 'annuity') {
      tr.add(`${I}:rp`, `${nm} 1回あたりの利率`, tr.get(`${I}:crate`) * freq / 12, `{0} × ${freq} ÷ 12`, [`${I}:crate`], null, 'rate')
      const rp = tr.get(`${I}:rp`)
      if (rp) tr.add(`${I}:annuity`, `${nm} 毎回の元利金（元利均等）`, tr.get(base) * rp / (1 - (1 + rp) ** -n), '{0} × {1} ÷ （1 − （1 ＋ {1}）^−{2}）', [base, `${I}:rp`, `${I}:n`], null, this.u)
      else tr.add(`${I}:annuity`, `${nm} 毎回の元利金（元利均等・無利息）`, tr.get(base) / n, '{0} ÷ {1}', [base, `${I}:n`], null, this.u)
    }
    let bal = `${I}:cf:0:bal`
    tr.add(bal, `${nm} 第1回 期首元本`, tr.get(base), '{0}', [base], null, this.u)
    let prev = fromStart ? st : last
    const pis = []
    dates.forEach((x, k) => {
      const p = `${I}:cf:${k}:p`
      const i = prepay ? `${I}:cf:${k}:pi` : `${I}:cf:${k}:i`
      const ilab = prepay ? `${nm} 第${k + 1}回の期間の利息（〜${x}）` : `${nm} 第${k + 1}回 利息（${x}）`
      const basis = daysBasis(this.group)
      if (grid[k] && !(k === 0 && fromStart)) {
        if (method === 'annuity') tr.add(i, ilab, tr.get(bal) * tr.get(`${I}:rp`), '{0} × {1}', [bal, `${I}:rp`], null, this.u, 'calc', '利息 ＝ 期首元本 × 1回あたりの利率')
        else tr.add(i, ilab, tr.get(bal) * tr.get(`${I}:crate`) * freq / 12, `{0} × {1} × ${freq} ÷ 12`, [bal, `${I}:crate`], null, this.u,
          'calc', `利息 ＝ 期首元本 × 契約利率 × ${freq}か月 ÷ 12か月`)
      } else {
        const pd = `${I}:cf:${k}:pdays`
        const dd = daysBetween(prev, x)
        tr.add(pd, `${nm} 第${k + 1}回 利息の計算日数`, dd, null, [], { type: 'calc', note: k === 0 && fromStart ? `実行日 ${prev} から ${x} まで：${dd}日（実行日からの日割り）` : `前回の約定日 ${prev} から ${x} まで：${dd}日（1期間 ${freq}か月より短い端数期間）` }, 'days', 'input')
        tr.add(i, ilab + '・日割り', tr.get(bal) * tr.get(`${I}:crate`) * dd / basis, `{0} × {1} × {2} ÷ ${basis}`, [bal, `${I}:crate`, pd], null, this.u,
          'calc', `日割りの利息 ＝ 期首元本 × 契約利率 × 日数 ÷ ${basis}（割引計算と同じ日数の基準）`)
      }
      if (method === 'equal') tr.add(p, `${nm} 第${k + 1}回 元本（${x}・元金均等）`, tr.get(base) / n, '{0} ÷ {1}', [base, `${I}:n`], null, this.u)
      else if (k === n - 1) tr.add(p, `${nm} 第${k + 1}回 元本（${x}・${method === 'annuity' ? '元利均等の最終回' : '満期一括'}）`, tr.get(bal), '{0}', [bal], null, this.u)
      else if (method === 'annuity') tr.add(p, `${nm} 第${k + 1}回 元本（${x}・元利均等）`, tr.get(`${I}:annuity`) - tr.get(i), '{0} − {1}', [`${I}:annuity`, i], null, this.u, 'calc', '元本 ＝ 毎回の元利金 − 利息')
      else tr.add(p, `${nm} 第${k + 1}回 元本（${x}）`, 0.0, '0（満期一括返済のため）', [], null, this.u)
      prev = x
      pis.push(i)
      out.push({ k, date: x, p, i, gen: true })
      if (k < n - 1) {
        const nb = `${I}:cf:${k + 1}:bal`
        tr.add(nb, `${nm} 第${k + 2}回 期首元本`, tr.get(bal) - tr.get(p), '{0} − {1}', [bal, p], null, this.u)
        bal = nb
      }
    })
    if (prepay) {
      out.forEach((r, k) => {
        const i = `${I}:cf:${k}:i`
        if (k < n - 1) tr.add(i, `${nm} 第${k + 1}回 利息（${r.date}・次の期間分を前払い）`, tr.get(pis[k + 1]), '{0}', [pis[k + 1]], null, this.u)
        else tr.add(i, `${nm} 第${k + 1}回 利息（${r.date}）`, 0.0, '0（利息は前の約定日に前払い済み）', [], null, this.u)
        r.i = i
      })
    }
    this.gridInfo.prepay = prepay
    return out
  }

  discount(it, I, nm, sched, tab) {
    const { tr } = this
    const iid = it.id, acct = it.account
    const basis = daysBasis(this.group)
    if (!sched.length) {
      this.warn(`「${nm}」は割引計算で時価を算定しますが、キャッシュ・フロー（期末日と、返済予定表または返済条件・最終期日）がないため、暫定的に計上額を時価としています`, 'dcf', iid)
      this.items[iid].dr_basis = ''
      tr.add(`${I}:fv`, `${nm} 時価（暫定：計上額）`, tr.get(`${I}:book`), '{0}', [`${I}:book`], null, this.u, 'calc',
        '割引計算に必要なキャッシュ・フローがないため、暫定的に計上額を用いています（確認事項を参照）')
      return false
    }
    let dr, drid
    if (num(it.dr) !== null) {
      dr = tr.input(`${I}:dr`, `${nm} 割引率`, num(it.dr), this.src(`items.${iid}.dr`, it.dr_basis), 'rate')
      drid = `${I}:dr`
    } else {
      const dd = (this.cy.dr || {})[acct] || {}
      drid = `${this.P}:dr:${acct}`
      it = { ...it, dr_basis: it.dr_basis || dd.basis || '' }
      if (!(drid in tr.nodes)) {
        if (num(dd.rate) === null) this.warn(`${ACC[acct].label}の割引率が入力されていません（明細ごと、または科目の既定値）`, 'dcf', iid)
        tr.input(drid, `${ACC[acct].label}の割引率（既定値）`, num(dd.rate) || 0.0, this.src(`dr.${acct}.rate`, dd.basis), 'rate')
      }
      dr = tr.get(drid)
    }
    this.items[iid].dr_basis = (it.dr_basis || '').trim()
    const pvs = []
    for (const r of sched) {
      const k = r.k
      const C = `${I}:cf:${k}`
      tr.add(`${C}:amt`, `${nm} 第${k + 1}回 元利金`, tr.get(r.p) + tr.get(r.i), '{0} ＋ {1}', [r.p, r.i], null, this.u)
      const days = this.fyEnd ? daysBetween(this.fyEnd, r.date) : 0
      if (days < 0) this.warn(`「${nm}」の第${k + 1}回（${r.date}）は期末日より前です`, 'dcf', iid)
      tr.add(`${C}:days`, `${nm} 第${k + 1}回 期末日からの日数`, days, null, [], { type: 'calc', note: `支払日 ${r.date} − 期末日 ${this.fyEnd} ＝ ${days}日` }, 'days', 'input')
      tr.add(`${C}:t`, `${nm} 第${k + 1}回 期間（年）`, days / basis, `{0} ÷ ${basis}`, [`${C}:days`], null, 'year')
      const df = 1 / (1 + dr) ** (days / basis)
      tr.add(`${C}:df`, `${nm} 第${k + 1}回 割引係数`, df, '1 ÷ （1 ＋ {0}）^{1}', [drid, `${C}:t`], null, 'ratio', 'calc',
        `割引係数 ＝ 1 ÷（1 ＋ 割引率）の（期間）乗。年複利・日数÷${basis}`)
      tr.add(`${C}:pv`, `${nm} 第${k + 1}回 現在価値`, tr.get(`${C}:amt`) * df, '{0} × {1}', [`${C}:amt`, `${C}:df`], null, this.u)
      tr.add(`${C}:disc`, `${nm} 第${k + 1}回 割引額（元利金 − 現在価値）`, tr.get(`${C}:amt`) - tr.get(`${C}:pv`), '{0} − {1}', [`${C}:amt`, `${C}:pv`], null, this.u)
      pvs.push(`${C}:pv`)
      this.cfrecs.push({ year: this.y, co: this.code, item: iid, name: nm, k: k + 1, date: r.date, fy_end: this.fyEnd || '', p: r.p, i: r.i, dr: drid,
        df: `${C}:df`, pv: `${C}:pv`, basis, currency: this.icur })
    }
    if (`${I}:acc` in tr.nodes && (it.terms || {}).prepay) {
      tr.sum(`${I}:pvsum`, `${nm} 割引現在価値の合計（前払い済みの利息を除く）`, pvs, this.u, '各回の元利金の現在価値の合計')
      tr.add(`${I}:fv`, `${nm} 時価（割引現在価値 ＋ 前払（前受）利息）`, tr.get(`${I}:pvsum`) + tr.get(`${I}:acc`), '{0} ＋ {1}', [`${I}:pvsum`, `${I}:acc`], null, this.u, 'calc',
        '翌期の分の利息は前払い済み（前払利息・前受利息として別に計上）のため、計上額と比べられるよう時価に足す')
    } else if (`${I}:acc` in tr.nodes) {
      tr.sum(`${I}:pvsum`, `${nm} 割引現在価値の合計（経過利息を含む）`, pvs, this.u, '各回の元利金の現在価値の合計')
      tr.add(`${I}:fv`, `${nm} 時価（割引現在価値 − 経過利息）`, tr.get(`${I}:pvsum`) - tr.get(`${I}:acc`), '{0} − {1}', [`${I}:pvsum`, `${I}:acc`], null, this.u, 'calc',
        '次回の利息には期末日までの経過利息（未収・未払利息として別に計上）が含まれるため、計上額と比べられるよう時価から除く')
    } else tr.sum(`${I}:fv`, `${nm} 時価（割引現在価値）`, pvs, this.u, '各回の元利金の現在価値の合計')
    return true
  }

  // 利息（当期の受取・支払利息、期末の未収・未払利息）：calc.py の interest と同じ
  interest(it, I, nm, acct, sched, tab, info) {
    const { tr } = this
    const g = this.gridInfo
    const asset = acct.side === 'asset'
    const t = it.terms || {}
    const prepay = !!t.prepay
    const auto = !!(sched.length && g && sched[0].gen)
    if (!auto) {
      if (info.ic && acct.side !== 'deriv' && num(it.yint_actual) === null) this.warn(`「${info.name}」はグループ内取引ですが、返済条件（返済方法・利率・間隔・基準日）から作った返済予定がないため、消去する利息・未収未払利息を計算できません（実際の利息を入力すると、その額で照合します）`, tab, it.id)
      this.interestFinal(it, I, nm, acct, tab, info, null, null, prepay)
      return
    }
    const basis = daysBasis(this.group)
    const base = info.base
    if (!d(it.anchor) && (num(t.rate) || 0) !== 0) this.warn(`「${nm}」の利払・返済の基準日が空欄のため、期末日を約定日とみなしています（` + (prepay ? '前払（前受）利息は次の1期間分' : '未収・未払利息は0') + '。詳細で基準日を入力してください）', tab, it.id)
    let ad, lab, note
    if (prepay) {
      const x0 = sched[0].date
      ad = daysBetween(this.fyEnd, x0)
      tr.add(`${I}:accdays`, `${nm} 前払（前受）利息の日数`, ad, null, [], { type: 'calc', note: `期末日 ${this.fyEnd} の翌日から次の約定日 ${x0} まで：${ad}日（前払い済みの利息のうち翌期の分）` }, 'days', 'input')
      lab = asset ? '前受利息' : '前払利息'
      note = `期末残高 × 利率 × 期末日から次の約定日までの日数 ÷ ${basis}（利息の前払い）`
    } else {
      const last = g.accFrom
      ad = daysBetween(last, this.fyEnd)
      tr.add(`${I}:accdays`, `${nm} 未収・未払利息の日数`, ad, null, [], { type: 'calc', note: `${g.fromStart ? '実行日' : '直前の約定日'} ${last} から期末日 ${this.fyEnd} まで：${ad}日` }, 'days', 'input')
      lab = asset ? '未収利息' : '未払利息'
      note = `期末残高 × 利率 × 直前の約定日（期中の実行ならその日）から期末日までの日数 ÷ ${basis}`
    }
    tr.add(`${I}:acc_calc`, `${nm} ${lab}（自動計算・日割り）`, tr.get(base) * tr.get(`${I}:crate`) * ad / basis, `{0} × {1} × {2} ÷ ${basis}`, [base, `${I}:crate`, `${I}:accdays`], null, this.u, 'calc', note)
    const ys = addMonths(this.fyEnd, -12)
    const start = d(it.start)
    const gridPast = []
    for (let jj = g.j0; ; jj--) {
      const x = addMonths(g.anchor, g.freq * jj)
      if (x <= ys) break
      gridPast.unshift(x)
    }
    const points = [...new Set([ys, this.fyEnd, ...gridPast])].sort()
    const method = t.method
    const inst = `${I}:cf:0:p`
    const pb = { 0: base }
    const back = (c) => {
      if (!(c in pb)) {
        const prev = back(c - 1)
        const nid = `${I}:pb:${c}`
        tr.add(nid, `${nm} ${c}回前の約定日の前の残高（推定）`, (tr.get(prev) + tr.get(`${I}:annuity`)) / (1 + tr.get(`${I}:rp`)), '（{0} ＋ {1}） ÷ （1 ＋ {2}）', [prev, `${I}:annuity`, `${I}:rp`], null, this.u, 'calc',
          '元利均等：約定日の前の残高 ＝（その後の残高 ＋ 毎回の元利金）÷（1 ＋ 1回あたりの利率）')
        pb[c] = nid
      }
      return pb[c]
    }
    const gridFloor = (x) => {
      let j_ = Math.floor(monthsBetween(g.anchor, x) / g.freq) + 1
      while (addMonths(g.anchor, g.freq * j_) > x) j_--
      return addMonths(g.anchor, g.freq * j_)
    }
    const ids = [], idsC = []
    for (let q = 0; q < points.length - 1; q++) {
      const a = points[q], b = points[q + 1]
      if (start && b <= start) continue
      const a2 = start ? (a > start ? a : start) : a
      const c = ['equal', 'annuity'].includes(method) ? gridPast.filter((x) => b <= x && x <= this.fyEnd).length : 0
      const Q = `${I}:yi:${q}`
      if (c && method === 'equal') {
        tr.add(`${Q}:bal`, `${nm} 当期の利息 期間${q + 1}の残高（${a2}〜${b}）`, tr.get(base) + tr.get(inst) * c, `{0} ＋ {1} × ${c}`, [base, inst], null, this.u, 'calc',
          `期末残高に、この期間の後〜期末日に返済した${c}回分の元本を足し戻した額（元金均等は毎回同じ元本額として推定）`)
      } else if (c) {
        const bk = back(c)
        tr.add(`${Q}:bal`, `${nm} 当期の利息 期間${q + 1}の残高（${a2}〜${b}）`, tr.get(bk), '{0}', [bk], null, this.u)
      } else tr.add(`${Q}:bal`, `${nm} 当期の利息 期間${q + 1}の残高（${a2}〜${b}）`, tr.get(base), '{0}', [base], null, this.u)
      const dd = daysBetween(a2, b)
      tr.add(`${Q}:days`, `${nm} 当期の利息 期間${q + 1}の日数`, dd, null, [], { type: 'calc', note: `${a2} の翌日から ${b} まで：${dd}日` + (start && a2 === start ? '（実行日から）' : '') }, 'days', 'input')
      tr.add(`${Q}:int`, `${nm} 当期の利息 期間${q + 1}`, tr.get(`${Q}:bal`) * tr.get(`${I}:crate`) * dd / basis, `{0} × {1} × {2} ÷ ${basis}`,
        [`${Q}:bal`, `${I}:crate`, `${Q}:days`], null, this.u)
      ids.push(`${Q}:int`)
      if (this.icur !== this.cur) {
        const pay = prepay ? (start && a2 === start ? start : gridFloor(a2)) : b
        const rid = this.fxAt(this.icur, pay)
        tr.add(`${Q}:int_c`, `${nm} 当期の利息 期間${q + 1}（円換算・${pay}${prepay ? '（支払日）' : ''}のレート）`, tr.get(`${Q}:int`) * tr.get(rid), '{0} × {1}', [`${Q}:int`, rid])
        idsC.push(`${Q}:int_c`)
      }
    }
    const labY = asset ? '受取' : '支払'
    tr.sum(`${I}:yint_calc`, `${nm} 当期の${labY}利息（自動計算・日割りの積上げ・推定）`, ids, this.u, `期首から期末日までを約定日で区切り、各期間の残高 × 利率 × 日数 ÷ ${basis} の合計`)
    let yc, ac
    if (this.icur !== this.cur) {
      tr.sum(`${I}:yint_calc_c`, `${nm} 当期の${labY}利息（自動計算・円換算）`, idsC, 'yen', '各期間の利息 × 利払日のレート（期末日までの経過分は期末レート）の合計')
      if (prepay) {
        const rid = this.fxAt(this.icur, g.accFrom)
        tr.add(`${I}:acc_calc_c`, `${nm} ${lab}（自動計算・円換算・支払日 ${g.accFrom} のレート）`, tr.get(`${I}:acc_calc`) * tr.get(rid), '{0} × {1}', [`${I}:acc_calc`, rid])
      } else tr.add(`${I}:acc_calc_c`, `${nm} ${lab}（自動計算・円換算）`, tr.get(`${I}:acc_calc`) * tr.get(this.fxid), '{0} × {1}', [`${I}:acc_calc`, this.fxid])
      yc = `${I}:yint_calc_c`; ac = `${I}:acc_calc_c`
    } else { yc = `${I}:yint_calc`; ac = `${I}:acc_calc` }
    if (this.fxMissing.size) {
      const miss = [...this.fxMissing].sort().map((k) => k.split('\u0000').join(' ')).join('、')
      this.warn(`「${nm}」の利払日のレート（${miss}）が未入力のため、期末レートで換算しています（基本情報の「為替レート」に入力してください）`, tab, it.id)
      this.fxMissing = new Set()
    }
    this.interestFinal(it, I, nm, acct, tab, info, yc, ac, prepay)
  }

  interestFinal(it, I, nm, acct, tab, info, yc, ac, prepay) {
    const { tr } = this
    const asset = acct.side === 'asset'
    const cu = this.coU, ctol = this.coTol, iid = it.id
    const labY = asset ? '受取利息' : '支払利息'
    const labA = prepay ? (asset ? '前受利息' : '前払利息') : (asset ? '未収利息' : '未払利息')
    const same = this.icur === this.cur
    for (const [key, calc, lab] of [['yint', yc, `当期の${labY}`], ['acc', ac, labA]]) {
      const act = num(it[`${key}_actual`])
      const over = !!it[`${key}_override`]
      if (act !== null) {
        tr.input(`${I}:${key}_act`, `${nm} ${lab}（実際・元帳）`, act, this.src(`items.${iid}.${key}_actual`), cu)
        if (calc) {
          tr.add(`${I}:${key}_cmp`, `${nm} ${lab}の差（実際 − 自動計算）`, act - tr.get(calc), '{0} − {1}', [`${I}:${key}_act`, calc], null, cu)
          const pct = intTolPct(this.group)
          if (!over && Math.abs(act - tr.get(calc)) > Math.max(ctol, pct * Math.abs(act))) this.warn(`「${nm}」の${lab}：自動計算 ${f2(tr.get(calc))} と実際（元帳）${f2(act)} の差 ${f2(act - tr.get(calc))} が許容差（${gfmt(pct * 100)}%）を超えています（実際の額を使うときは「手入力を優先」をオン）`, 'loans', iid)
        }
      } else if (over) this.warn(`「${nm}」の${lab}：「手入力を優先」がオンですが、実際の額が空欄のため自動計算を使います`, 'loans', iid)
      const use = act !== null && (over || !calc) ? `${I}:${key}_act` : calc
      if (!use) continue
      const finalId = key === 'yint' || same ? `${I}:${key}` : `${I}:acc_c`
      tr.add(finalId, `${nm} ${lab}（${use.endsWith('_act') ? '実際の額を採用' : '自動計算を採用'}）`, tr.get(use), '{0}', [use], null, cu, 'calc',
        use.endsWith('_act') && calc ? '実際の額（元帳）を入力し「手入力を優先」をオンにしたため、実際の額を使う' : null)
      info.interest = info.interest || {}
      info.interest[key] = { calc, act: act !== null ? `${I}:${key}_act` : null, final: finalId, cmp: act !== null && calc ? `${I}:${key}_cmp` : null, use_act: use.endsWith('_act'), label: lab }
      if (key === 'yint') {
        if (this.coForeign) {
          if (tr.nodes[`${this.P}:fxavg`].kind !== 'input' && !this.avgWarned) {
            this.warn(`期中平均レート（${this.cur}）が未入力のため、利息の換算に期末レートを使っています（基本情報で入力してください）`, 'basic')
            this.avgWarned = true
          }
          tr.add(`${I}:yint_j`, `${nm} ${lab}（円換算・期中平均レート）`, tr.get(finalId) * tr.get(`${this.P}:fxavg`), '{0} × {1}', [finalId, `${this.P}:fxavg`])
          info.node.yint = `${I}:yint_j`
        } else info.node.yint = finalId
      } else if (same) info.node.acc = this.J(finalId)
      else {
        if (!use.endsWith('_act')) tr.add(`${I}:acc`, `${nm} ${lab}（外貨）`, tr.get(`${I}:acc_calc`), '{0}', [`${I}:acc_calc`], null, this.u)
        else if (tr.get(this.fxid)) tr.add(`${I}:acc`, `${nm} ${lab}（外貨）`, tr.get(finalId) / tr.get(this.fxid), '{0} ÷ {1}', [finalId, this.fxid], null, this.u)
        else tr.add(`${I}:acc`, `${nm} ${lab}（外貨）`, 0.0, '0（期末レートが未入力のため外貨に戻せない）', [], null, this.u)
        info.node.acc = finalId
      }
    }
    info.acc_kind = prepay ? 'prepaid' : 'accrued'
  }

  buckets(it, I, nm, acct, meas, sched, tab, info) {
    const { tr } = this
    const kind = acct.bucket
    if (!kind || meas === 'nomkt' || !this.fyEnd) return
    if (acct.key === 'securities') {
      if (!['htm', 'afs'].includes(it.holding)) return
      if (!(it.holding === 'htm' || it.sec_type === 'bond' || it.maturity)) return
    }
    const base = info.base
    const groups = new Map()
    const push = (b, x) => { if (!groups.has(b)) groups.set(b, []); groups.get(b).push(x) }
    if (sched.length) {
      for (const r of sched) {
        push(bucketOf(r.date, this.fyEnd, kind), r.p)
        if (r.date <= this.fyEnd) this.warn(`「${nm}」の返済日 ${r.date} が期末日以前です（1年以内に含めました）`, tab, it.id)
      }
    } else if (d(it.maturity)) {
      groups.set(bucketOf(d(it.maturity), this.fyEnd, kind), [base])
    } else if (acct.short) {
      groups.set('y1', [base])
    } else {
      if (acct.key !== 'deposits') this.warn(`「${nm}」の期日（最終期日または返済予定表）が空欄のため、${kind === 'asset' ? '償還' : '返済'}予定額に含めていません`, tab, it.id)
      return
    }
    const label = Object.fromEntries(BUCKETS[kind].map(([k, lab]) => [k, lab]))
    const tot = []
    for (const [b, refs] of groups) {
      const nid = `${I}:bk:${b}`
      if (refs.length === 1 && !sched.length) tr.add(nid, `${nm} ${label[b]}`, tr.get(refs[0]), '{0}', refs, null, this.u)
      else tr.sum(nid, `${nm} ${label[b]}（元本）`, refs, this.u)
      tot.push(nid)
      const jid = this.J(nid)
      this.brecs.push({ year: this.y, co: this.code, item: it.id, name: nm, acct: acct.key, rowkey: rowKey(acct.key, it.holding), bucket: b, kind,
        ic: info.ic ? 'グループ内' : '外部',
        amt: jid, amt_fc: nid, fx: this.fxid, currency: this.icur })
    }
    info.node.buckets = Object.fromEntries([...groups.keys()].map((b) => [b, `${I}:bk:${b}`]))
    const s = pySum(tot.map((x) => tr.get(x)))
    if (Math.abs(s - tr.get(base)) > this.tol) {
      this.warn(`「${nm}」の${kind === 'asset' ? '償還' : '返済'}予定額の合計（${f2(s)}）が${base.endsWith(':red') ? '償還予定額' : '計上額'}（${f2(tr.get(base))}）と一致しません`, tab, it.id)
    }
  }

  reconcile() {
    const { tr, P, cy } = this
    const tb = cy.tb || {}
    const accts = new Set([...this.recs.map((r) => r.acct), ...Object.entries(tb).filter(([k, v]) => num(v) !== null && k in ACC).map(([k]) => k)])
    for (const a of ACCOUNTS.map((x) => x.key).filter((k) => accts.has(k))) {
      const ids = this.recs.filter((r) => r.acct === a).map((r) => r.book_cc)
      tr.sum(`${P}:acct:${a}:book`, `${ACC[a].label} 明細の計上額の合計`, ids, this.u)
      if (num(tb[a]) === null) { this.warn(`${ACC[a].label}の試算表残高が入力されていません（明細の合計と照合できません）`, 'tb'); continue }
      tr.input(`${P}:tb:${a}`, `${ACC[a].label} 試算表残高`, num(tb[a]), this.src(`tb.${a}`), this.u)
      const diff = tr.add(`${P}:acct:${a}:tbdiff`, `${ACC[a].label} 明細の合計 − 試算表残高`, tr.get(`${P}:acct:${a}:book`) - tr.get(`${P}:tb:${a}`), '{0} − {1}',
        [`${P}:acct:${a}:book`, `${P}:tb:${a}`], null, this.u)
      if (Math.abs(diff) > this.tol) this.warn(`${ACC[a].label}：明細の合計と試算表残高の差 ${f2(diff)} ${this.cur}`, 'tb')
    }
    if (num(tb.afs_reserve) !== null) {
      const afs = this.recs.filter((r) => r.cost_cc)
      const refs = afs.flatMap((r) => [r.book_cc, r.cost_cc])
      const f = afs.map((_, k) => (k ? '＋ ' : '') + `{${2 * k}} − {${2 * k + 1}}`).join(' ') || '0（該当なし）'
      const v = pySum(afs.map((r) => tr.get(r.book_cc) - tr.get(r.cost_cc)))
      tr.add(`${P}:afs:diff`, 'その他有価証券の評価差額の合計（計上額 − 取得原価）', v, f, refs, null, this.u)
      tr.input(`${P}:tb:afs_reserve`, 'その他有価証券評価差額金（税効果前）', num(tb.afs_reserve), this.src('tb.afs_reserve'), this.u)
      if (Math.abs(v - num(tb.afs_reserve)) > this.tol) this.warn(`その他有価証券の評価差額の合計（${f2(v)}）が試算表の評価差額金（税効果前）と一致しません`, 'tb')
    }
  }
}

// ---- 連結の注記 -------------------------------------------------------------------------
const match = (rec, crit) => Object.entries(crit).every(([k, v]) => rec[k] === v)

export function tableSpecs() {
  const D = (key, label, cells, indent = 0) => ({ type: 'data', key, label, cells, indent })
  const H = (key, label, indent = 0) => ({ type: 'header', key, label, indent })
  const Sm = (key, label, of) => ({ type: 'sum', key, label, of })
  const fvrow = (rk, label, indent = 0) => D(rk, label, { book: { src: 'item', crit: { rowkey: rk }, field: 'book' }, fv: { src: 'item', crit: { rowkey: rk }, field: 'fv' }, diff: { diff: ['fv', 'book'] } }, indent)
  const deriv = D('derivatives', 'デリバティブ取引（＊）', { book: { src: 'item', crit: { acct: 'derivatives' }, field: 'book' }, fv: { src: 'item', crit: { acct: 'derivatives' }, field: 'fv' }, diff: { diff: ['fv', 'book'] } })
  const fvTable = { key: 'fv', title: '時価等に関する事項', cols: [['book', '連結貸借対照表計上額'], ['fv', '時価'], ['diff', '差額']],
    rows: [H('sec', '有価証券及び投資有価証券'), fvrow('securities:htm', '満期保有目的の債券', 1), fvrow('securities:afs', 'その他有価証券', 1),
      fvrow('securities:affil', '関連会社株式', 1), fvrow('lt_loans', '長期貸付金'), fvrow('deposits', '差入保証金'),
      Sm('asset_total', '資産計', ['securities:htm', 'securities:afs', 'securities:affil', 'lt_loans', 'deposits']),
      fvrow('bonds', '社債'), fvrow('lt_debt', '長期借入金（1年内返済予定を含む）'), fvrow('lease', 'リース債務（流動・固定）'),
      Sm('liab_total', '負債計', ['bonds', 'lt_debt', 'lease']), deriv],
    notes: ['（＊）デリバティブ取引によって生じた正味の債権・債務は純額で表示しており、合計で正味の債務となる項目については△で示しております。'] }
  const nomkt = { key: 'nomkt', title: '市場価格のない株式等', cols: [['book', '連結貸借対照表計上額']],
    rows: [D('securities:no_market', '非上場株式等', { book: { src: 'item', crit: { rowkey: 'securities:no_market' }, field: 'book' } })],
    notes: ['市場価格のない株式等は、上表の「その他有価証券」には含めておりません。'] }
  const lvcols = [['l1', 'レベル1'], ['l2', 'レベル2'], ['l3', 'レベル3'], ['total', '合計']]
  const lvrow = (key, label, crit, field = 'fv', indent = 0) => {
    const cells = {}
    for (const k of [1, 2, 3]) cells[`l${k}`] = { src: 'item', crit: { ...crit, level: k }, field }
    cells.total = { hsum: ['l1', 'l2', 'l3'] }
    return D(key, label, cells, indent)
  }
  const lvFv = { key: 'level_fv', title: '時価をもって連結貸借対照表計上額とする金融資産及び金融負債', cols: lvcols,
    rows: [H('sec', '有価証券及び投資有価証券'), H('afs', 'その他有価証券', 1),
      lvrow('afs:stock', '株式', { rowkey: 'securities:afs', sectype: 'stock' }, 'fv', 2),
      lvrow('afs:bond', '債券', { rowkey: 'securities:afs', sectype: 'bond' }, 'fv', 2),
      lvrow('afs:other', 'その他', { rowkey: 'securities:afs', sectype: 'other' }, 'fv', 2),
      lvrow('derivatives:a', 'デリバティブ取引（資産）', { rowkey: 'derivatives:a' }),
      Sm('asset_total', '資産計', ['afs:stock', 'afs:bond', 'afs:other', 'derivatives:a']),
      lvrow('derivatives:l', 'デリバティブ取引（負債）', { rowkey: 'derivatives:l' }, 'fv_abs'),
      Sm('liab_total', '負債計', ['derivatives:l'])], notes: [] }
  const lvAm = { key: 'level_amort', title: '時価をもって連結貸借対照表計上額としない金融資産及び金融負債', cols: lvcols,
    rows: [H('sec', '有価証券及び投資有価証券'),
      lvrow('securities:htm', '満期保有目的の債券', { rowkey: 'securities:htm' }, 'fv', 1),
      lvrow('securities:affil', '関連会社株式', { rowkey: 'securities:affil' }, 'fv', 1),
      lvrow('lt_loans', '長期貸付金', { rowkey: 'lt_loans' }), lvrow('deposits', '差入保証金', { rowkey: 'deposits' }),
      Sm('asset_total', '資産計', ['securities:htm', 'securities:affil', 'lt_loans', 'deposits']),
      lvrow('bonds', '社債', { rowkey: 'bonds' }), lvrow('lt_debt', '長期借入金（1年内返済予定を含む）', { rowkey: 'lt_debt' }),
      lvrow('lease', 'リース債務（流動・固定）', { rowkey: 'lease' }),
      Sm('liab_total', '負債計', ['bonds', 'lt_debt', 'lease'])], notes: [] }
  const bkrow = (rk, label, kind, indent = 0) => D(rk, label, Object.fromEntries(BUCKETS[kind].map(([b]) => [b, { src: 'bucket', crit: { rowkey: rk, bucket: b }, field: 'amt' }])), indent)
  const redeem = { key: 'redeem', title: '金銭債権及び満期がある有価証券の連結決算日後の償還予定額', cols: BUCKETS.asset.map(([b, lab]) => [b, lab]),
    rows: [bkrow('cash', '現金及び預金', 'asset'), bkrow('notes_ar', '受取手形及び売掛金', 'asset'),
      H('sec', '有価証券及び投資有価証券'), bkrow('securities:htm', '満期保有目的の債券', 'asset', 1),
      bkrow('securities:afs', 'その他有価証券のうち満期があるもの', 'asset', 1),
      bkrow('lt_loans', '長期貸付金', 'asset'), bkrow('deposits', '差入保証金', 'asset'),
      Sm('total', '合計', ['cash', 'notes_ar', 'securities:htm', 'securities:afs', 'lt_loans', 'deposits'])], notes: [] }
  const repay = { key: 'repay', title: '社債、長期借入金、リース債務及びその他の有利子負債の連結決算日後の返済予定額', cols: BUCKETS.debt.map(([b, lab]) => [b, lab]),
    rows: [bkrow('st_loans', '短期借入金', 'debt'), bkrow('bonds', '社債', 'debt'), bkrow('lt_debt', '長期借入金', 'debt'),
      bkrow('lease', 'リース債務', 'debt'), Sm('total', '合計', ['st_loans', 'bonds', 'lt_debt', 'lease'])], notes: [] }
  const afsrow = (side, st, label) => {
    const crit = { rowkey: 'securities:afs', afs_side: side, sectype: st }
    return D(`${side}:${st}`, label, { book: { src: 'item', crit, field: 'book' }, cost: { src: 'item', crit, field: 'cost' }, diff: { diff: ['book', 'cost'] } }, 1)
  }
  const ST = Object.entries(SEC_TYPES)
  const afs = { key: 'afs', title: 'その他有価証券', cols: [['book', '連結貸借対照表計上額'], ['cost', '取得原価'], ['diff', '差額']],
    rows: [H('gain', '連結貸借対照表計上額が取得原価を超えるもの'), ...ST.map(([k, v]) => afsrow('gain', k, v)),
      Sm('gain_sub', '小計', ST.map(([k]) => `gain:${k}`)),
      H('loss', '連結貸借対照表計上額が取得原価を超えないもの'), ...ST.map(([k, v]) => afsrow('loss', k, v)),
      Sm('loss_sub', '小計', ST.map(([k]) => `loss:${k}`)), Sm('total', '合計', ['gain_sub', 'loss_sub'])],
    notes: ['市場価格のない株式等は含めておりません。'] }
  return [fvTable, nomkt, lvFv, lvAm, redeem, repay, afs]
}

function evalTable(spec, y, recs, brecs, tr, group) {
  const T = `C:${y}:${spec.key}`
  const colLabel = Object.fromEntries(spec.cols)
  const rowsOut = []
  const byKey = {}
  for (const row of spec.rows) {
    const r = { type: row.type, key: row.key, label: row.label, indent: row.indent || 0, cells: {}, count: 0 }
    if (row.type === 'data') {
      for (const [ck] of spec.cols) {
        const c = row.cells[ck]
        if (!c || !('src' in c)) continue
        const pool = c.src === 'item' ? recs : brecs
        const m = pool.filter((x) => x.year === y && match(x, c.crit) && x[c.field])
        r.count += m.filter((x) => x.ic === '外部').length
        const nid = `${T}:${row.key}:${ck}`
        const label = `${spec.title}／${row.label}／${colLabel[ck]}`
        const ic = m.filter((x) => x.ic === 'グループ内')
        if (ic.length) {
          tr.sum(nid + ':gross', label + '（グループ内取引の消去前）', m.map((x) => x[c.field]))
          tr.sum(nid + ':elim', label + '（グループ内取引の消去）', ic.map((x) => x[c.field]))
          tr.add(nid, label, tr.get(nid + ':gross') - tr.get(nid + ':elim'), '{0} − {1}', [nid + ':gross', nid + ':elim'])
        } else tr.sum(nid, label, m.map((x) => x[c.field]))
        r.cells[ck] = { id: nid, value: tr.get(nid), shown: shown(tr.get(nid), group), excel: { src: c.src, crit: { ...c.crit, ic: '外部' }, field: c.field } }
      }
      for (const [ck] of spec.cols) {
        const c = row.cells[ck] || {}
        const nid = `${T}:${row.key}:${ck}`
        const label = `${spec.title}／${row.label}／${colLabel[ck]}`
        if ('hsum' in c) {
          const ps = c.hsum.map((k) => r.cells[k])
          tr.sum(nid, label, ps.map((p) => p.id))
          r.cells[ck] = { id: nid, value: tr.get(nid), shown: ps.reduce((s, p) => s + p.shown, 0), excel: { hsum: c.hsum } }
        } else if ('diff' in c) {
          const [a, b] = c.diff.map((k) => r.cells[k])
          tr.add(nid, label, a.value - b.value, '{0} − {1}', [a.id, b.id])
          r.cells[ck] = { id: nid, value: tr.get(nid), shown: a.shown - b.shown, excel: { diff: c.diff } }
        }
      }
    } else if (row.type === 'sum') {
      const ps = row.of.filter((k) => k in byKey).map((k) => byKey[k])
      r.count = ps.reduce((s, p) => s + p.count, 0)
      for (const [ck] of spec.cols) {
        const nid = `${T}:${row.key}:${ck}`
        const cs = ps.filter((p) => ck in p.cells).map((p) => p.cells[ck])
        tr.sum(nid, `${spec.title}／${row.label}／${colLabel[ck]}`, cs.map((c) => c.id), 'yen', '表示額は、上の各行の表示額の合計（表の縦の合計が合うように）')
        r.cells[ck] = { id: nid, value: tr.get(nid), shown: cs.reduce((s, c) => s + c.shown, 0), excel: { vsum: row.of } }
      }
    }
    rowsOut.push(r)
    byKey[row.key] = r
  }
  return { key: spec.key, title: spec.title, cols: spec.cols, rows: rowsOut, notes: spec.notes || [] }
}

function prune(tablesByYear) {
  const ys = Object.keys(tablesByYear)
  for (let ti = 0; ti < tablesByYear[ys[0]].length; ti++) {
    const rows = ys.map((y) => tablesByYear[y][ti].rows)
    const keep = rows[0].map((r, ri) => (r.type === 'header' ? null : ys.some((_, k) => rows[k][ri].count > 0)))
    for (let ri = rows[0].length - 1; ri >= 0; ri--) {
      const r = rows[0][ri]
      if (keep[ri] === null) {
        let j = ri + 1, any = false
        while (j < rows[0].length && rows[0][j].indent > r.indent) { any = any || !!keep[j]; j++ }
        keep[ri] = any
      }
    }
    ys.forEach((y, k) => {
      tablesByYear[y][ti].rows = rows[k].filter((_, ri) => keep[ri])
      tablesByYear[y][ti].empty = !tablesByYear[y][ti].rows.some((r) => r.type === 'data')
    })
  }
}

const pySorted = (arr) => [...arr].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
function techniques(y, recs, cos, itemsByCo) {
  const out = []
  const groups = [['securities:afs', 'その他有価証券'], ['securities:htm', '満期保有目的の債券'], ['securities:affil', '関連会社株式'],
    ['derivatives', 'デリバティブ取引'], ['lt_loans', '長期貸付金'], ['deposits', '差入保証金'], ['bonds', '社債'], ['lt_debt', '長期借入金'], ['lease', 'リース債務']]
  const order = Object.keys(FV_METHODS)
  for (const [key, label] of groups) {
    const rs = recs.filter((r) => r.year === y && r.ic === '外部' && [1, 2, 3].includes(r.level) && (key === 'derivatives' ? r.acct === 'derivatives' : r.rowkey === key))
    if (!rs.length) continue
    const methods = [...new Set(rs.map((r) => r.method).filter((m) => m in FV_METHODS))].sort((a, b) => order.indexOf(a) - order.indexOf(b))
    const texts = methods.map((m) => {
      const sub = rs.filter((r) => r.method === m)
      let t
      if (m === 'dcf') {
        const bases = pySorted([...new Set(sub.map((r) => r.dr_basis || ''))].filter((b) => b !== ''))
        t = TECHNIQUE_TEXT.dcf.replace('{basis}', bases.join('、') || '同様の取引を行った場合に想定される利率')
      } else t = TECHNIQUE_TEXT[m]
      const lv = pySorted([...new Set(sub.map((r) => r.level))])
      const names = methods.length > 1 ? pySorted([...new Set(sub.map((r) => r.name))]).join('、') : ''
      return (names ? `${names}は、` : '') + t + lv.map((k) => `レベル${k}`).join('・') + 'の時価に分類しております。'
    })
    out.push({ label, text: texts.join(''), levels: pySorted([...new Set(rs.map((r) => r.level))]) })
  }
  const l3 = recs.filter((r) => r.year === y && r.level === 3 && r.ic === '外部').map((r) => ({
    co: r.co, company: cos[r.co] ?? r.co, name: r.name, label: ROW_LABELS[r.rowkey] ?? r.acct, node: r.fv, reason: itemsByCo[r.co][r.item].level_reason || '',
  }))
  return [out, l3]
}

function icChecks(y, recs, tr, cos, group) {
  const pct = intTolPct(group)
  const out = [], res = []
  const pairs = new Map()
  for (const r of recs) {
    if (r.year !== y || !r.icco) continue
    const side = ACC[r.acct].side
    if (side === 'deriv') continue
    const key = side === 'asset' ? `${r.co}\u0000${r.icco}` : `${r.icco}\u0000${r.co}`
    if (!pairs.has(key)) pairs.set(key, { asset: [], liability: [] })
    pairs.get(key)[side].push(r)
  }
  const names = { book: ['元本（期末残高）', '債権', '債務'], yint: ['当期の利息', '受取利息', '支払利息'], acc: ['未収・未払（前受・前払）利息', '未収（前受）利息', '未払（前払）利息'] }
  for (const [key, v] of pairs) {
    const [cr, db] = key.split('\u0000')
    const loanOnly = [...v.asset, ...v.liability].every((r) => LOAN_ACCTS.includes(r.acct))
    const pr = { creditor: cr, debtor: db, items: { asset: v.asset.map((r) => r.item), liability: v.liability.map((r) => r.item) }, rows: {} }
    for (const [f, [lab, la, ll]] of Object.entries(names)) {
      const P = `C:${y}:ic:${cr}:${db}:${f}`
      const ia = v.asset.filter((r) => r[f]).map((r) => r[f])
      const il = v.liability.filter((r) => r[f]).map((r) => r[f])
      tr.sum(P + ':a', `グループ内取引 ${cr}→${db} ${la}（${cr}）`, ia)
      tr.sum(P + ':l', `グループ内取引 ${cr}→${db} ${ll}（${db}）`, il)
      tr.add(P + ':diff', `グループ内取引 ${cr}→${db} ${lab}の差（${la} − ${ll}）`, tr.get(P + ':a') - tr.get(P + ':l'), '{0} − {1}', [P + ':a', P + ':l'])
      pr.rows[f] = { label: lab, a: P + ':a', l: P + ':l', diff: P + ':diff', a_label: la, l_label: ll }
      const a = tr.get(P + ':a'), lb = tr.get(P + ':l')
      if (f === 'book' && Math.abs(a - lb) >= 1) {
        out.push({ company: '連結', year: y, tab: 'elim',
          text: `グループ内取引：${cr} ${cos[cr] ?? ''}の${db}向け債権 ${f0(a)}円 と ${db} ${cos[db] ?? ''}の${cr}向け債務 ${f0(lb)}円 が一致しません（差 ${f0(a - lb)}円）` })
      } else if (f !== 'book' && loanOnly && (ia.length || il.length) && Math.abs(a - lb) >= Math.max(1, pct * Math.max(Math.abs(a), Math.abs(lb)))) {
        out.push({ company: '連結', year: y, tab: 'elim', text: `グループ内取引：${cr}→${db} の${lab}が一致しません（${la} ${f0(a)}円・${ll} ${f0(lb)}円、差 ${f0(a - lb)}円）` })
      }
    }
    res.push(pr)
  }
  return [out, res]
}

export function computeAll(state) {
  const group = state.group
  const companies = [...state.companies].sort((a, b) => (Number(!a.is_parent) - Number(!b.is_parent)) || ((a.order || 0) - (b.order || 0)) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
  const codes = new Set(companies.map((c) => c.code))
  const tr = new Trace()
  const results = {}
  let recs = [], brecs = [], cfrecs = []
  const itemsByCo = {}
  for (const c of companies) {
    results[c.code] = {}
    itemsByCo[c.code] = {}
    for (const y of YEARS) {
      const cy = (state.cy[c.code] || {})[y]
      if (!cy) continue
      const comp = new Company(tr, c.code, y, c, cy, group, codes, Object.fromEntries(companies.map((x) => [x.code, x.name])))
      results[c.code][y] = comp.run()
      recs = recs.concat(comp.recs); brecs = brecs.concat(comp.brecs); cfrecs = cfrecs.concat(comp.cfrecs)
      for (const it of cy.items || []) itemsByCo[c.code][it.id] = it
    }
  }
  const specs = tableSpecs()
  const tables = Object.fromEntries(YEARS.map((y) => [y, specs.map((s) => evalTable(s, y, recs, brecs, tr, group))]))
  prune(tables)
  const cos = Object.fromEntries(companies.map((c) => [c.code, c.name]))
  const notes = {}
  for (const y of YEARS) {
    const warnings = []
    for (const c of companies) for (const w of (results[c.code][y] || {}).warnings || []) warnings.push({ ...w, company: c.code, year: y })
    const [icW, icPairs] = icChecks(y, recs, tr, cos, group)
    warnings.push(...icW)
    const [tech, l3] = techniques(y, recs, cos, itemsByCo)
    const omitted = ACCOUNTS.filter((a) => a.short && recs.some((r) => r.acct === a.key && r.year === y && r.ic === '外部')).map((a) => a.label)
    notes[y] = { tables: tables[y], techniques: tech, level3: l3, omitted, warnings, ic_pairs: icPairs }
  }
  return { trace: tr.nodes, results, notes, records: { items: recs, buckets: brecs, cf: cfrecs } }
}
