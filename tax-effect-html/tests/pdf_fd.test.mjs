// 申告書PDFの読み取り（実物の様式の配置）：依頼者のパソコンのデモデータ（FDデモデータ）5つ
// フォルダがないパソコンでは飛ばす（デモデータはリポジトリに入れていない）。
// 期待値は、PDFの文字（pdfplumber）と画面のハイライトで1つずつ確かめた値。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import './nodepdf.mjs'
import { extractPdf } from '../src/pdf/index.js'

const FD = process.env.FD_DEMO || 'C:/Users/con-sul/Documents/FDデモデータ/02_申告書読取・税効果集計/デモデータ'
const has = fs.existsSync(FD)
const file = (key) => path.join(FD, fs.readdirSync(FD).find((f) => f.includes(key)))

const CASES = [
  ['サンプル商事_法人税申告書_202603', '2026-03-31', {
    period: ['2025-04-01', '2026-03-31'], company: 'サンプル商事株式会社',
    taxable_income: 116_617_788, pretax_profit: 80_491_000, nol_deduction: 12_000_000, tax_credits: 1_980_000,
    perm: [['損金経理をした附帯税、加算金、延滞金及び過怠税', 'add', 35_000], ['役員給与の損金不算入額', 'add', 1_200_000], ['交際費等の損金不算入額', 'add', 1_850_000],
      ['受取配当等の益金不算入額', 'ded', 420_000], ['法人税額から控除される所得税額', 'add', 232_788]],
    temp: { 賞与引当金: [18_600_000, 21_200_000], 未払法定福利費: [2_790_000, 3_180_000], 減価償却超過額: [4_320_000, 4_590_000], 棚卸資産評価損: [3_200_000, 4_100_000],
      ゴルフ会員権評価損: [8_500_000, 8_500_000], 圧縮積立金認定損: [-15_600_000, -14_040_000] },
    enterprise_tax: 10_898_400, enterprise_tax_opening: null, nol: [], nol_zero_confirmed: true, enterprise_tax_opening_checked: true,
    kintou: [['大阪府知事', '第六号様式', 50_000], ['大阪市長', '第二十号様式', 150_000]],
  }],
  ['サンプル物流_法人税申告書（国税）_202603', '2026-03-31', {
    period: ['2025-04-01', '2026-03-31'], company: 'サンプル物流株式会社',
    taxable_income: 0, pretax_profit: 57_595_638, nol_deduction: 59_500_026, tax_credits: null,
    perm: [['受取配当等の益金不算入額', 'ded', 85_000], ['寄附金の損金不算入額', 'add', 1_031_875], ['法人税額から控除される所得税額', 'add', 68_151]],
    temp: { 賞与引当金: [9_800_000, 11_200_000], 減損損失: [32_000_000, 29_900_000], 資産除去債務対応資産: [-4_100_000, -3_720_000] },
    enterprise_tax: null, nol: [['2020-04-01', '2021-03-31', 25_499_974], ['2022-04-01', '2023-03-31', 42_000_000], ['2023-04-01', '2024-03-31', 18_000_000]],
    kintou: [],
  }],
  ['サンプル物流_法人税申告書（地方税）_202603', '2026-03-31', {
    period: ['2025-04-01', '2026-03-31'], company: 'サンプル物流株式会社', taxable_income: null, perm: [], temp: {}, nol: [], enterprise_tax: 0,
    kintou: [['埼玉県知事', '第六号様式', 130_000], ['千葉県知事', '第六号様式', 130_000], ['さいたま市長', '第二十号様式', 400_000], ['千葉市長', '第二十号様式', 400_000]],
  }],
  ['サンプル精機_法人税申告書_202603', '2026-03-31', {
    period: ['2025-04-01', '2026-03-31'], company: '株式会社サンプル精機',
    taxable_income: 853_150_909, pretax_profit: 596_301_439, tax_credits: null,
    perm: [['損金経理をした附帯税、加算金、延滞金及び過怠税', 'add', 120_000], ['交際費等の損金不算入額', 'add', 4_820_000], ['受取配当等の益金不算入額', 'ded', 6_240_000],
      ['寄附金の損金不算入額', 'add', 1_151_969], ['法人税額から控除される所得税額', 'add', 1_163_940]],
    temp: { 退職給付引当金: [245_600_000, 254_100_000], 役員退職慰労引当金: [64_000_000, 72_000_000], 投資有価証券: [-86_000_000, -112_000_000], 未納市町村民税: [-5_828_800, -6_847_000] },
    enterprise_tax: 29_022_900, enterprise_tax_opening: 26_390_000, nol: [],
    kintou: [['神奈川県知事', '第六号様式', 130_000], ['静岡県知事', '第六号様式', 130_000], ['横浜市長', '第二十号様式', 400_000], ['浜松市長', '第二十号様式', 400_000]],
  }],
  ['サンプル製菓_法人税申告書_202512', '2025-12-31', {
    period: ['2025-01-01', '2025-12-31'], company: 'サンプル製菓株式会社',
    taxable_income: 4_117_084_375, pretax_profit: 3_000_177_906, tax_credits: 46_500_000,
    perm: [['交際費等の損金不算入額', 'add', 18_600_000], ['受取配当等の益金不算入額', 'ded', 42_800_000], ['法人税額から控除される所得税額', 'add', 7_734_075]],
    temp: { 特別償却準備金認定損: [-96_000_000, -102_000_000], 未払事業所税: [5_400_000, 5_650_000], 投資有価証券評価損: [48_000_000, 60_000_000], 未納市町村民税: [-23_226_500, -29_396_000] },
    enterprise_tax: 149_415_100, enterprise_tax_opening: 130_799_700, nol: [],
    kintou: [['東京都千代田都税事務所長', '第六号様式', 2_290_000], ['静岡県知事', '第六号様式', 540_000], ['北海道知事', '第六号様式', 540_000],
      ['静岡市長', '第二十号様式', 1_750_000], ['札幌市長', '第二十号様式', 1_750_000]],
  }],
]

for (const [key, fy, want] of CASES) {
  test(`実物の配置の申告書を読み取る：${key}`, { skip: has ? false : 'FDデモデータのフォルダがありません' }, async () => {
    const ext = await extractPdf(new Uint8Array(fs.readFileSync(file(key))), fy)
    assert.equal(ext.layout, 'real')
    assert.deepEqual(ext.period && [ext.period.start, ext.period.end], want.period)
    assert.equal(ext.company_name, want.company)
    const v = (x) => (x ? x.value : null)
    for (const k of ['taxable_income', 'pretax_profit', 'nol_deduction', 'tax_credits', 'enterprise_tax', 'enterprise_tax_opening']) {
      if (k in want) assert.equal(v(ext[k]), want[k], k)
    }
    for (const k of ['nol_zero_confirmed', 'enterprise_tax_opening_checked']) if (k in want) assert.equal(ext[k], want[k], k)
    assert.deepEqual(ext.messages, [], 'お知らせ（読めなかった値）はないはず')
    if (want.perm) assert.deepEqual(ext.perm.map((p) => [p.label, p.kind, p.value]), want.perm)
    for (const [label, [op, cl]] of Object.entries(want.temp || {})) {
      const t = ext.temp.find((x) => x.label === label)
      assert.ok(t, `別表五（一）の行「${label}」がありません`)
      assert.deepEqual([v(t.opening), v(t.closing)], [op, cl], label)
    }
    assert.deepEqual(ext.nol.map((n) => [n.vintage_start, n.vintage_end, n.amount.value]), want.nol)
    assert.deepEqual(ext.kintou.map((k) => [k.authority, k.form, k.value]), want.kintou)
    // 出典：ページ・座標・読み取った文字が付いていること
    for (const x of [ext.taxable_income, ...ext.perm, ...ext.kintou].filter(Boolean)) {
      assert.ok(x.src && x.src.type === 'pdf' && x.src.page >= 1 && x.src.bbox.length === 4 && x.src.text, JSON.stringify(x.src))
    }
  })
}
