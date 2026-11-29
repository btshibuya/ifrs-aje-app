// 計算過程の記録（ブラックボックス化しないためのしくみ）。Python 版 notekit/trace.py を移したもの
//
// 計算した数値はすべて「ノード」として記録する。ノードは
//   id（一意なID）・label（画面に出す名前）・value（値）・formula（"{0} × {1}" のように refs の番号で参照する式）・
//   refs（計算に使ったノードID）・src（入力値の出典）・unit（yen／rate／ratio／multiple／class）・kind（input／calc）・note
// を持つ。画面ではノードを押すと式と参照元をたどり、最後は申告書PDFの該当箇所をハイライト表示する。
import { psum } from './py.js'

export class Trace {
  constructor() { this.nodes = {} }

  add(id, label, value, formula = null, refs = [], src = null, unit = 'yen', kind = 'calc', note = null) {
    this.nodes[id] = {
      id, label, value, formula,
      refs: (refs || []).filter((r) => r),
      src, unit, kind, note,
    }
    return value
  }

  /** キーワード引数の形（Python の tr.add(..., unit="rate", note=...)） */
  addk(id, label, value, formula, refs, opts = {}) {
    return this.add(id, label, value, formula ?? null, refs || [], opts.src ?? null, opts.unit ?? 'yen', opts.kind ?? 'calc', opts.note ?? null)
  }

  /** 入力値（申告書から取り込んだ値・手入力値） */
  input(id, label, value, src, unit = 'yen') {
    return this.add(id, label, value, null, [], src || { type: 'manual' }, unit, 'input')
  }

  sum(id, label, ids, unit = 'yen', note = null) {
    ids = ids.filter((i) => i in this.nodes)
    const total = psum(ids.map((i) => this.nodes[i].value))
    const formula = ids.length ? ids.map((_, k) => `{${k}}`).join(' ＋ ') : '0（該当なし）'
    return this.add(id, label, total, formula, ids, null, unit, 'calc', note)
  }

  /** 税率差異の1行の計算過程：税金 ＝ 基礎となる金額 × 税率
   *  kind: income（課税所得差異）／tax（税額差異）／rate（税率差異） */
  meta(id, kind, base, baseId, baseLabel, rate, rateText, rateIds = null, company = null) {
    this.nodes[id].meta = { kind, base, base_id: baseId, base_label: baseLabel, rate, rate_text: rateText, rate_ids: rateIds || [], company }
  }

  /** meta を持つノードまで参照をたどって展開する（合計のノードは中身に分ける） */
  components(id, sign = 1) {
    const n = this.nodes[id]
    if (!n) return []
    if (n.meta) return [[id, sign]]
    const f = n.formula || ''
    const allowed = '{}0123456789 ＋−'
    const stripped = f.replaceAll('（', '').replaceAll('）', '')
    if (n.refs.length && [...stripped].every((ch) => allowed.includes(ch))) {
      let out = []
      n.refs.forEach((r, k) => {
        const s = (f.includes(`− {${k}}`) || f.startsWith('−')) ? -1 : 1
        out = out.concat(this.components(r, sign * s))
      })
      return out
    }
    return [[id, sign]]
  }

  merge(other) { Object.assign(this.nodes, other.nodes) }

  get(id) {
    const n = this.nodes[id]
    if (!n) throw new Error(`計算ノードがありません：${id}`)
    return n.value
  }
}
