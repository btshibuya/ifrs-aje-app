// 収集パッケージ（子会社に配る Excel）の出力（単一HTML版）：finnote/package.py の export_package を JavaScript に移したもの
// PC版と同じシート・列・入力規則（▼の選択肢）・書式で出す（tests/test_web_export.py で PC版の出力とセルごとに照合している）。
// 様式を直すときは、package.py の export_package（と取込みの parse_package・webapi.js の parsePackage）と同時に直してください。
import { Book, colLetter } from './xlsxwrite.js'
import { ACC, ACCOUNTS, HOLDINGS, QUAL_QUESTIONS, SEC_TYPES, TB_KEYS, YEAR_LABELS } from './masters.js'

export const FORMAT_VERSION = 'FINNOTE-PKG-1'
const METHOD_SHORT = { quoted: '相場価格', dcf: '割引計算', book: '帳簿価額', manual: 'その他' }
const REPAY = { equal: '元金均等', bullet: '満期一括', annuity: '元利均等' }
export const PKG_ITEM_COLS = [
  ['id', 'ID（変更しない・新しい行は空欄）', 14], ['account', '科目', 28], ['name', '銘柄・相手先・内容', 26],
  ['holding', '保有区分（有価証券）', 20], ['sec_type', '種類（有価証券）', 10],
  ['book', '計上額', 16], ['fv', '時価', 16], ['cost', '取得原価（その他有価証券）', 16], ['redemption', '償還・返済予定額（計上額と異なる場合）', 16],
  ['fv_method', '時価の算定方法', 12], ['level', 'レベル（空欄は自動判定）', 10], ['level_reason', 'レベルの理由・観察できないインプット', 30],
  ['unobservable', '重要な観察できないインプットを使う（○）', 12], ['dr', '割引率（％）', 10], ['dr_basis', '割引率の根拠', 26],
  ['maturity', '最終期日（償還日・返済期限）', 14], ['method', '返済方法', 10], ['rate', '契約利率（％）', 10], ['freq', '返済・利払の間隔（月）', 10],
  ['ic', 'グループ内の相手先（会社コード）', 12], ['memo', '備考', 24],
  ['lender', '借入先・貸付先（金融機関名など）', 24], ['branch', '支店', 14], ['start', '実行日（借入日・貸付日・発行日）', 14],
  ['anchor', '利払・返済の基準日（約定の支払日の1つ）', 14], ['collateral', '担保（社債・借入金）', 14],
  ['currency', '通貨（国内会社の外貨建て。円は空欄）', 10], ['prepay', '利息の前払い・前取り（○）', 10],
  ['yint_actual', '当期の受取・支払利息（実際・元帳の額・会社の通貨）', 16], ['yint_override', '当期の利息は実際の額を優先（○）', 10],
  ['acc_actual', '期末の未収・未払（前受・前払）利息（実際・会社の通貨）', 16], ['acc_override', '未収・未払利息は実際の額を優先（○）', 10],
]
const HEAD_FILL = 'EEF3FB', INPUT_FILL = 'FFFDE7'
const BOLD = { b: true, color: '14254A' }
const get = (o, k) => (o && o[k] !== undefined ? o[k] : null)   // Python の dict.get(k)

function head(ws, cols) {
  cols.forEach(([, label, w], j0) => {
    const c = ws.cell(1, j0 + 1, label)
    c.font = BOLD; c.fill = HEAD_FILL; c.align = { wrap: true, vertical: 'center' }
    ws.setWidth(colLetter(j0 + 1), w)
  })
  ws.heights[1] = 42
  ws.freeze = 'A2'
}
function listValidation(ws, col, values, rows = 500) {
  const formula1 = '"' + values.join(',') + '"'
  if (formula1.length > 255) return   // Excel の選択肢の文字の上限（package.py と同じく、超えるときは選択肢を付けない）
  ws.validations.push({ formula1, allowBlank: true, sqref: `${col}2:${col}${rows}` })
}
// Python の round(float(v) * 100, 10)
function pct(v) {
  if (v === null || v === undefined || v === '') return null
  return Number((Number(v) * 100).toFixed(10))
}

// app.py の /api/package/{code}/{year}.xlsx?blank=true と同じ：行（銘柄・借入先・返済条件・割引率）だけ残し、金額を空欄にする
export function blankCy(cy, company) {
  const cur = cy.currency || company.currency || 'JPY'
  return { fy_end: cy.fy_end ?? null, currency: cur,
    fx: { rate: cur === 'JPY' ? 1.0 : null, basis: cur === 'JPY' ? '' : '期末日の為替相場（TTM）' },
    tb: {}, dr: cy.dr || {}, items: (cy.items || []).map((it) => ({ ...it, book: null, fv: null, redemption: null, cf: [] })), qual: {}, src: {}, status: {} }
}

export async function exportPackage(company, year, cy, group, groupCodes) {
  const wb = new Book()
  wb.allText = true   // 収集パッケージには数式を置かない：「=」で始まる銘柄・備考なども文字として書く（package.py と同じ）
  const ws = wb.active
  ws.title = '説明'
  const cur = (cy.currency || company.currency || 'JPY').toUpperCase()
  const lines = [
    `金融商品の注記 収集パッケージ（${group.name ?? ''}）`,
    '',
    `会社：${company.code} ${company.name}　　年度：${YEAR_LABELS[year] ?? year}（期末日 ${cy.fy_end || ''}）　　通貨：${cur}`,
    '',
    '【記入のしかた】',
    '1. 「基本情報」：期末日・通貨を確かめ、在外子会社は期末日の為替レート（1通貨あたり円）と根拠を記入してください。',
    '2. 「試算表」：貸借対照表の残高（現地通貨）を記入してください。明細の合計と照合します。',
    '3. 「明細」：金融商品を1行ずつ記入してください（銘柄・借入先・契約ごと）。金額はすべて現地通貨です。',
    '   ・科目・保有区分・種類・時価の算定方法・返済方法は、セルの▼から選んでください。',
    '   ・時価の算定方法が「割引計算」の行は、時価の欄は空欄で構いません（親会社のツールで計算します）。',
    '     返済予定表（「返済予定表」シート）を記入するか、最終期日・返済方法・契約利率・間隔を記入してください。',
    '   ・割引率は、明細の行に記入するか、「割引率」シートに科目ごとの既定値を記入してください。',
    '   ・グループ会社との貸付金・借入金などは「グループ内の相手先」に会社コードを記入してください（連結で消去します）。',
    '   ・ID の列は変更しないでください（新しい行は空欄のまま）。',
    '   ・借入金・貸付金・社債は、借入先・貸付先（金融機関名）と支店、実行日、利払・返済の基準日（約定の支払日のどれか1つ。例：毎年3月・9月末なら 2027/3/31）を記入してください。',
    '     基準日から未収・未払利息（直前の約定日から期末日までの日割り）と当期の利息を計算し、グループ内取引の消去額にも使います。',
    '4. 「返済予定表」：分割返済の借入金・貸付金などの各回の元本・利息（期末日より後の分）。',
    '5. 「定性情報」：質問に回答してください。',
    '',
    `グループの会社コード：${groupCodes.join('、')}`,
    `様式の版：${FORMAT_VERSION}`,
  ]
  lines.forEach((t, i) => ws.cell(i + 1, 1, t))
  ws.at('A1').font = { b: true, sz: 14, color: '14254A' }
  ws.setWidth('A', 120)

  const b = wb.createSheet('基本情報')
  const fx = cy.fx || {}
  const rate = get(fx, 'rate')
  const rows = [['会社コード', company.code], ['会社名', company.name], ['年度', YEAR_LABELS[year] ?? year], ['年度コード', year],
    ['期末日', get(cy, 'fy_end')], ['通貨', cur], ['期末レート（1通貨あたり円・円の会社は1）', cur !== 'JPY' ? rate : 1],
    ['レートの根拠', fx.basis || ''],
    ['期中平均レート（在外子会社：利息の換算）', cur !== 'JPY' ? get(fx, 'avg') : null],
    ['期中平均レートの根拠', fx.avg_basis || ''], ['様式の版', FORMAT_VERSION]]
  const inputs = ['期末レート（1通貨あたり円・円の会社は1）', 'レートの根拠', '期中平均レート（在外子会社：利息の換算）', '期中平均レートの根拠']
  rows.forEach(([k, v], i0) => {
    b.cell(i0 + 1, 1, k).font = BOLD
    const c = b.cell(i0 + 1, 2, v)
    if (inputs.includes(k)) c.fill = INPUT_FILL
  })
  b.setWidth('A', 40)
  b.setWidth('B', 40)

  const t = wb.createSheet('試算表')
  head(t, [['key', '科目キー（変更しない）', 14], ['label', '科目', 40], ['amount', `残高（${cur}）`, 20]])
  TB_KEYS.forEach(([k, label], i0) => {
    const i = i0 + 2
    t.cell(i, 1, k)
    t.cell(i, 2, label)
    const c = t.cell(i, 3, get(cy.tb || {}, k))
    c.fill = INPUT_FILL; c.numFmt = cur !== 'JPY' ? '#,##0.00' : '#,##0'
  })

  const r = wb.createSheet('割引率')
  head(r, [['key', '科目キー（変更しない）', 14], ['label', '科目', 40], ['rate', '既定の割引率（％）', 18], ['basis', '割引率の根拠', 50]])
  ACCOUNTS.filter((a) => !a.short && !['securities', 'derivatives'].includes(a.key)).forEach((a, i0) => {
    const i = i0 + 2
    const dd = (cy.dr || {})[a.key] || {}
    r.cell(i, 1, a.key)
    r.cell(i, 2, a.label)
    r.cell(i, 3, pct(get(dd, 'rate'))).fill = INPUT_FILL
    r.cell(i, 4, dd.basis || '').fill = INPUT_FILL
  })

  const m = wb.createSheet('明細')
  head(m, PKG_ITEM_COLS)
  const col = Object.fromEntries(PKG_ITEM_COLS.map(([k], j0) => [k, j0 + 1]))
  ;(cy.items || []).forEach((it, i0) => {
    const i = i0 + 2
    const t_ = it.terms || {}
    const sec = it.account === 'securities'
    const vals = {
      id: it.id, account: ACC[it.account]?.label ?? it.account, name: get(it, 'name'),
      holding: sec ? (HOLDINGS[it.holding] ?? null) : null, sec_type: sec ? (SEC_TYPES[it.sec_type] ?? null) : null,
      book: get(it, 'book'), fv: get(it, 'fv'), cost: get(it, 'cost'), redemption: get(it, 'redemption'),
      fv_method: METHOD_SHORT[it.fv_method] ?? null, level: get(it, 'level'), level_reason: get(it, 'level_reason'),
      unobservable: it.unobservable ? '○' : null, dr: pct(get(it, 'dr')), dr_basis: get(it, 'dr_basis'),
      maturity: get(it, 'maturity'), method: REPAY[t_.method] ?? null, rate: pct(get(t_, 'rate')), freq: get(t_, 'freq'),
      ic: it.ic || null, memo: get(it, 'memo'),
      lender: it.lender || null, branch: it.branch || null, start: get(it, 'start'), anchor: get(it, 'anchor'),
      collateral: it.collateral || null,
      currency: it.currency || null, prepay: t_.prepay ? '○' : null,
      yint_actual: get(it, 'yint_actual'), yint_override: it.yint_override ? '○' : null,
      acc_actual: get(it, 'acc_actual'), acc_override: it.acc_override ? '○' : null,
    }
    for (const [k, v] of Object.entries(vals)) m.cell(i, col[k], v)
  })
  for (const k of ['book', 'fv', 'cost', 'redemption']) for (let i = 2; i < 501; i++) m.cell(i, col[k]).numFmt = cur !== 'JPY' ? '#,##0.00' : '#,##0'
  const L = (k) => colLetter(col[k])
  listValidation(m, L('account'), ACCOUNTS.map((a) => a.label))
  listValidation(m, L('holding'), Object.values(HOLDINGS))
  listValidation(m, L('sec_type'), Object.values(SEC_TYPES))
  listValidation(m, L('fv_method'), Object.values(METHOD_SHORT))
  listValidation(m, L('level'), ['1', '2', '3'])
  listValidation(m, L('unobservable'), ['○'])
  listValidation(m, L('method'), Object.values(REPAY))
  const others = groupCodes.filter((c) => c !== company.code)
  listValidation(m, L('ic'), others.length ? others : [''])

  const c = wb.createSheet('返済予定表')
  head(c, [['id', '明細のID（明細シートのID。新しい行は銘柄名でも可）', 22], ['name', '銘柄・相手先（参考）', 26], ['date', '支払日', 14],
    ['principal', '元本', 16], ['interest', '利息', 16]])
  let i = 2
  for (const it of cy.items || []) {
    for (const row of it.cf || []) {
      [it.id, get(it, 'name'), get(row, 'date'), get(row, 'principal'), get(row, 'interest')].forEach((v, j0) => c.cell(i, j0 + 1, v))
      i += 1
    }
  }

  const fr = wb.createSheet('為替レート')
  head(fr, [['currency', '通貨', 10], ['date', '日付（期末日・利払日）', 16], ['rate', 'レート（1通貨あたり円）', 18], ['basis', '根拠', 40]])
  const rates = [...(cy.fx_rates || [])]
  const have = new Set(rates.map((e) => JSON.stringify([(e.currency || '').toUpperCase(), get(e, 'date')])))
  const curs = [...new Set((cy.items || []).map((it) => (it.currency || '').toUpperCase()).filter((x) => x !== '' && x !== 'JPY'))].sort()
  for (const c_ of curs) {
    if (!have.has(JSON.stringify([c_, get(cy, 'fy_end')]))) rates.push({ currency: c_, date: get(cy, 'fy_end'), rate: null, basis: '期末日の為替相場（TTM）' })
  }
  rates.forEach((e, i0) => {
    ;['currency', 'date', 'rate', 'basis'].forEach((k, j0) => {
      const cc = fr.cell(i0 + 2, j0 + 1, get(e, k))
      if (k === 'rate' || k === 'basis') cc.fill = INPUT_FILL
    })
  })
  fr.cell(1, 6, '国内会社の外貨建ての借入金・貸付金：期末日のレートと、当期の利払日のレートを記入してください（利息は利払日のレートで円に換算します）')

  const q = wb.createSheet('定性情報')
  head(q, [['key', 'キー', 18], ['q', '質問', 60], ['a', '回答', 80]])
  QUAL_QUESTIONS.forEach(([k, text], i0) => {
    const ii = i0 + 2
    q.cell(ii, 1, k)
    q.cell(ii, 2, text)
    const cell = q.cell(ii, 3, (cy.qual || {})[k] || '')
    cell.fill = INPUT_FILL
    cell.align = { wrap: true }
  })
  return wb.save()
}
