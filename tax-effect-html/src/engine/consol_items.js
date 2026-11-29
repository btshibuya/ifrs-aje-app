// 連結特有の項目の税効果（自動計算）（Python 版 taxnote/consol_items.py を移したもの）
//
//   1. 未実現利益の消去に係る税効果
//        繰延税金資産 ＝ 未実現利益の残高（売却元の売却年度の課税所得を上限）× 売却元の当期の法定実効税率
//        未実現損失（負の金額）は繰延税金負債。上限は「課税所得 ＋ 未実現損失」（損金算入前の課税所得）
//   2. 子会社の留保利益に係る税効果
//        繰延税金負債 ＝ 配当の見込額 ×（1 − 益金不算入割合）× 親会社の翌期の法定実効税率 ＋ 配当の見込額 × 外国源泉税率
// 結果は連結仕訳と同じ形の行（auto=true）にして、注記の内訳・連結貸借対照表の相殺・税率差異・増減分析に流す。
import { _src } from './company.js'
import { c0, toFloat, truthy, blank } from './py.js'

export const YEARS3 = ['pp', 'prior', 'cur']
const PREV = { prior: 'pp', cur: 'prior' }
const YEAR_LABEL = { pp: '前々期', prior: '前期', cur: '当期' }
export const UNREALIZED_CATEGORY = '未実現利益の消去（税効果・自動計算）'
export const RETAINED_CATEGORY = '子会社の留保利益（税効果・自動計算）'

export function defaultItems() { return { unrealized: [], retained: [] } }

const _num = (v) => (blank(v) ? null : toFloat(v))

function _line(y, row, category, company, acctType, value, noteItem, recItem, memo, side) {
  return { row, year: y, no: '自動', category, company, account: acctType,
    acct_type: acctType, debit: Math.max(value, 0.0), credit: Math.max(-value, 0.0), note_item: noteItem,
    rec_item: recItem, memo, auto: true, side }
}

/** [連結仕訳の形の行, 年度ごとの確認事項] */
export function build(items, state, results, parent, tr, imported) {
  items = items || {}
  const lines = []
  const warns = { pp: [], prior: [], cur: [] }
  const cys = state.cy || {}

  // ---- 1. 未実現利益 ----------------------------------------------------
  for (const u of (items.unrealized || [])) {
    const uid = String(u.id ?? 'None'), seller = u.seller || '', label = u.label || '未実現利益'
    const amounts = u.amounts || {}
    const nodes = {}
    for (const y of YEARS3) {
      const amt = _num(amounts[y])
      const r = (results[seller] || {})[y]
      if (amt === null) continue
      if (!truthy(r)) {
        warns[y].push(`未実現利益「${label}」：売却元 ${seller} の${YEAR_LABEL[y]}のデータがないため計算できません`)
        continue
      }
      const base = `X:${y}:U${uid}`
      tr.input(`${base}:amount`, `${label}（未実現利益の残高・売却元 ${seller}）`, amt,
        { type: 'manual', path: `consol_items.unrealized.${uid}.amounts.${y}`, note: '連結特有の項目（入力）' })
      const rateId = `${r.p}:rate:current:total`
      const scy = ((cys[seller] || {})[y]) || {}
      let taxable = _num(scy.taxable_income)
      if (taxable === 0 && !truthy((scy.src || {}).taxable_income)) taxable = null   // 出典のない0は未入力
      if (amt > 0 && taxable !== null) {
        const capId = `${base}:cap`
        tr.input(capId, `売却元 ${seller} の課税所得（売却年度・別表四）`, taxable, _src(cys[seller][y], 'taxable_income'))
        if (amt <= Math.max(taxable, 0)) {
          tr.addk(`${base}:base`, `${label}の一時差異`, amt, '{0}', [`${base}:amount`],
            { note: `売却元の課税所得 ${c0(taxable)}円 以下のため全額` })
        } else {
          tr.addk(`${base}:base`, `${label}の一時差異（売却元の課税所得が上限）`, Math.max(taxable, 0), taxable > 0 ? '{0}' : '0（課税所得なし）',
            taxable > 0 ? [capId] : [], { note: `未実現利益 ${c0(amt)}円 が売却元の課税所得を超えるため上限（税効果適用指針）` })
          warns[y].push(`未実現利益「${label}」：売却元 ${seller} の課税所得 ${c0(taxable)}円 を上限にしました（残高 ${c0(amt)}円）`)
        }
      } else if (amt < 0 && taxable !== null) {
        const capId = `${base}:cap`
        tr.input(capId, `売却元 ${seller} の課税所得（売却年度・別表四）`, taxable, _src(cys[seller][y], 'taxable_income'))
        const preId = `${base}:cap_loss`
        tr.addk(preId, `売却元 ${seller} の未実現損失の損金算入前の課税所得`, taxable - amt, '{0} − {1}', [capId, `${base}:amount`],
          { note: '課税所得 ＋ 未実現損失（税効果適用指針：未実現損失の消去に係る将来加算一時差異の上限）' })
        if (-amt <= Math.max(taxable - amt, 0)) {
          tr.addk(`${base}:base`, `${label}の一時差異（未実現損失）`, amt, '{0}', [`${base}:amount`],
            { note: `損金算入前の課税所得 ${c0(taxable - amt)}円 以下のため全額` })
        } else {
          const cap = Math.max(taxable - amt, 0)
          tr.addk(`${base}:base`, `${label}の一時差異（未実現損失・損金算入前の課税所得が上限）`, -cap,
            cap > 0 ? '−{0}' : '0（損金算入前の課税所得なし）', cap > 0 ? [preId] : [],
            { note: `未実現損失 ${c0(-amt)}円 が損金算入前の課税所得を超えるため上限（税効果適用指針）` })
          warns[y].push(`未実現損失「${label}」：売却元 ${seller} の損金算入前の課税所得 ${c0(cap)}円 を上限にしました（残高 ${c0(-amt)}円）`)
        }
      } else {
        tr.addk(`${base}:base`, `${label}の一時差異`, amt, '{0}', [`${base}:amount`], { note: '売却元の課税所得が未入力のため上限の判定なし' })
      }
      const jidRow = `U${uid}`
      const nid = `J:${y}:${jidRow}`
      const val = tr.get(`${base}:base`) * tr.get(rateId)
      const side = val >= 0 ? 'dta' : 'dtl'
      tr.addk(nid, `${label}の繰延税金${side === 'dta' ? '資産' : '負債（未実現損失）'}（自動計算）`, val, '{0} × {1}',
        [`${base}:base`, rateId], { note: '売却元の売却年度（当期）の法定実効税率。その後の税率変更では見直さない' })
      const ln = _line(y, jidRow, UNREALIZED_CATEGORY, seller, side === 'dta' ? '繰延税金資産' : '繰延税金負債', val,
        side === 'dta' ? '未実現利益' : '未実現損失', '', label, side)
      lines.push(ln)
      nodes[y] = nid
    }
    for (const y of ['prior', 'cur']) {
      if (!(y in nodes)) continue
      const pv = nodes[PREV[y]]
      const row = `U${uid}:pl`
      const nid = `J:${y}:${row}`
      let v
      if (pv) {
        v = -(tr.get(nodes[y]) - tr.get(pv))
        tr.add(nid, `${label}の法人税等調整額（自動計算）`, v, '−（{0} − {1}）', [nodes[y], pv])
      } else if (y === 'cur') {
        v = -tr.get(nodes[y])
        tr.addk(nid, `${label}の法人税等調整額（自動計算）`, v, '−{0}', [nodes[y]], { note: '前期末の残高がないため0として計算' })
      } else {
        warns[y].push(`未実現利益「${label}」：${YEAR_LABEL[PREV[y]]}末の残高がないため、${YEAR_LABEL[y]}の法人税等調整額を計算していません`)
        continue
      }
      lines.push(_line(y, row, UNREALIZED_CATEGORY, seller, '法人税等調整額', v, '', '一時差異', label, null))
    }
  }

  // ---- 2. 子会社の留保利益 ------------------------------------------------
  const pcode = parent ? parent.code : ''
  for (const rr of (items.retained || [])) {
    const rid = String(rr.id ?? 'None'), sub = rr.company || '', label = rr.label || '子会社の留保利益'
    const div = rr.dividend || {}
    const ex = _num(rr.exclusion)
    const wh = _num(rr.withholding) || 0.0
    const nodes = {}
    for (const y of YEARS3) {
      const d = _num(div[y])
      const pres = (results[pcode] || {})[y]
      if (d === null) continue
      if (!truthy(pres)) {
        warns[y].push(`子会社の留保利益「${label}」：親会社の${YEAR_LABEL[y]}のデータがないため計算できません`)
        continue
      }
      const base = `X:${y}:R${rid}`
      const path = `consol_items.retained.${rid}`
      tr.input(`${base}:div`, `${sub} の配当の見込額（${label}）`, d, { type: 'manual', path: `${path}.dividend.${y}`, note: '連結特有の項目（入力）' })
      tr.input(`${base}:ex`, '受取配当等の益金不算入割合', ex === null ? 1.0 : ex, { type: 'manual', path: `${path}.exclusion` }, 'rate')
      tr.input(`${base}:wh`, '外国源泉税率', wh, { type: 'manual', path: `${path}.withholding` }, 'rate')
      const rateId = `${pres.p}:rate:near:total`
      const dtl = tr.addk(`${base}:dtl`, `${label}の繰延税金負債（自動計算）`,
        d * (1 - tr.get(`${base}:ex`)) * tr.get(rateId) + d * wh,
        '{0} ×（1 − {1}）× {2} ＋ {0} × {3}', [`${base}:div`, `${base}:ex`, rateId, `${base}:wh`],
        { note: '配当を受け取る翌期の親会社の法定実効税率。益金に算入される部分と外国源泉税（損金不算入）' })
      const row = `R${rid}`
      tr.add(`J:${y}:${row}`, `${label}の繰延税金負債（連結仕訳の形・貸方）`, -dtl, '−{0}', [`${base}:dtl`])
      lines.push(_line(y, row, RETAINED_CATEGORY, pcode, '繰延税金負債', -dtl, '子会社の留保利益', '', label, 'dtl'))
      nodes[y] = `${base}:dtl`
    }
    for (const y of ['prior', 'cur']) {
      if (!(y in nodes)) continue
      const pv = nodes[PREV[y]]
      const row = `R${rid}:pl`
      const nid = `J:${y}:${row}`
      let v
      if (pv) {
        v = tr.get(nodes[y]) - tr.get(pv)
        tr.add(nid, `${label}の法人税等調整額（自動計算）`, v, '{0} − {1}', [nodes[y], pv])
      } else if (y === 'cur') {
        v = tr.get(nodes[y])
        tr.addk(nid, `${label}の法人税等調整額（自動計算）`, v, '{0}', [nodes[y]], { note: '前期末の残高がないため0として計算' })
      } else {
        warns[y].push(`子会社の留保利益「${label}」：前々期末の配当の見込額がないため、前期の法人税等調整額を計算していません`)
        continue
      }
      lines.push(_line(y, row, RETAINED_CATEGORY, pcode, '法人税等調整額', v, '', '子会社の留保利益', label, null))
    }
  }

  // 取り込んだ連結仕訳にも同じ注記項目の繰延税金があれば、二重計上の確認を促す
  for (const y of YEARS3) {
    for (const [ni] of [['未実現利益', 'unrealized'], ['子会社の留保利益', 'retained']]) {
      if (lines.some((ln) => ln.year === y && ln.auto && ln.note_item === ni) &&
        (imported || []).some((ln) => ln.year === y && ln.note_item === ni && (ln.acct_type === '繰延税金資産' || ln.acct_type === '繰延税金負債'))) {
        warns[y].push(`連結仕訳のExcelにも「${ni}」の繰延税金があります。連結特有の項目の自動計算と二重になっていないか確認してください`)
      }
    }
  }
  return [lines, warns]
}
