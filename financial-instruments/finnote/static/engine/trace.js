// 計算過程の記録（finnote/trace.py と同じ形）。値・式・参照先・出典を持つ「ノード」
// 足し算は Python 3.12 以降の sum() と同じ誤差補正つき（Neumaier 法）にして、Python 版と同じ値にする
export function pySum(values) {
  let f = 0, c = 0
  for (const x of values) {
    const t = f + x
    if (Math.abs(f) >= Math.abs(x)) c += (f - t) + x
    else c += (x - t) + f
    f = t
  }
  if (c && Number.isFinite(c)) f += c
  return f
}

export class Trace {
  constructor() { this.nodes = {} }
  add(id, label, value, formula = null, refs = [], src = null, unit = 'yen', kind = 'calc', note = null) {
    this.nodes[id] = { id, label, value, formula, refs: refs.filter(Boolean), src, unit, kind, note }
    return value
  }
  input(id, label, value, src, unit = 'yen') {
    return this.add(id, label, value, null, [], src || { type: 'manual' }, unit, 'input')
  }
  sum(id, label, ids, unit = 'yen', note = null) {
    const ok = ids.filter((i) => i in this.nodes)
    const total = pySum(ok.map((i) => this.nodes[i].value))
    const formula = ok.length ? ok.map((_, k) => `{${k}}`).join(' ＋ ') : '0（該当なし）'
    return this.add(id, label, total, formula, ok, null, unit, 'calc', note)
  }
  get(id) { return this.nodes[id].value }
}
