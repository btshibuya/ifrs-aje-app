// 当期の期末日から、当期・前期・前々期の事業年度（12か月）を決める（単一HTML版だけの機能）
// 月末の期末日は月末のまま（2月末なら、うるう年は29日）。日付は 'YYYY-MM-DD'
export function periodsOf(end) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end || '')) return undefined
  const last = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()
  const [y, m, d] = end.split('-').map(Number)
  if (m < 1 || m > 12 || d < 1 || d > last(y, m)) return undefined
  const isLast = d === last(y, m)
  const back = (yy) => `${yy}-${String(m).padStart(2, '0')}-${String(isLast ? last(yy, m) : Math.min(d, last(yy, m))).padStart(2, '0')}`
  const next = (iso) => { const t = new Date(iso + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10) }
  const priorEnd = back(y - 1), ppEnd = back(y - 2), pppEnd = back(y - 3)
  return { cur: [next(priorEnd), end], prior: [next(ppEnd), priorEnd], pp: [next(pppEnd), ppEnd] }
}
