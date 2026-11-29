// データの形（会社・会社×年度・グループ設定）と既定値（Python 版 taxnote/models.py を移したもの）
import { DEFAULT_INPUT as CLASS_DEFAULT } from './classify.js'
import { PRESETS } from './rates.js'
import { defaultProfile } from './taxlaw.js'
import { deepcopy, newId } from './py.js'

export const YEARS = ['prior', 'cur']
export const ALL_YEARS = ['pp', 'prior', 'cur']
export const YEAR_LABELS = { pp: '前々期', prior: '前期', cur: '当期' }

export { newId }

export function newCompany(code, name, kw = {}) {
  return {
    code, name,
    is_parent: false,
    tsg: false,
    large: true,
    foreign: false,
    order: 0,
    ...kw,
  }
}

export function newCy(fyStart, fyEnd, preset = 'tokyo_large') {
  const r = deepcopy(PRESETS[preset].rates)
  return {
    fy_start: fyStart, fy_end: fyEnd,
    rates: { current: deepcopy(r), near: deepcopy(r), far: deepcopy(r), old: {} },
    rates_old_auto: true,
    profile: { ...defaultProfile(), mode: 'auto',
      jurisdictions: [{ code: preset.startsWith('tokyo') ? 'TOKYO23' : 'STD', ratio: 1.0 }],
      small_corp: preset === 'std_small', gaikei: preset !== 'std_small' },
    pl: { pbt: 0, current_tax: 0, booked_deferred: null, per_capita: 0, tax_credits: 0 },
    taxable_income: 0,
    perm: [],
    temp: [],
    nol: [],
    classification: deepcopy(CLASS_DEFAULT),
    recover: { income: [0, 0, 0, 0, 0], income_nat: null, horizon: 5 },
    opening: { net_dta_pl: null, va: null },
    src: {},
    status: { pdf: false, reviewed: false },
  }
}

export function newGroup() {
  return {
    name: 'サンプルグループ',
    unit: 'thousand',
    rounding: 'floor',
    round_etr: true,
    labels: { prior: '前連結会計年度', cur: '当連結会計年度' },
    period_names: { prior: '2026年3月期', cur: '2027年3月期' },
    tsg_class: { pp: null, prior: null, cur: null },
    journal_columns: null,
    omit_threshold: 0.05,
    note_materiality: 0.0,
    rounding_adjust: false,
  }
}
