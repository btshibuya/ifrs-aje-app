// Python と同じ結果にするための小さな部品（端数の丸め・数値の書式・合計・真偽の判定・日付）
//
// Python 版（tax-effect/taxnote）の計算を JavaScript に移すとき、次の違いで結果がずれないようにする。
//   - round()：Python は「ちょうど半分」のとき偶数に丸める（銀行丸め）。しかも2進数の正確な値で判定する
//   - f"{x:,.0f}" などの書式：同じく正確な値で丸める
//   - sum()：Python 3.12 以降は誤差を補正しながら足す（Neumaier の方法）
//   - 「x or y」：Python では空のリスト・空の辞書も「偽」
//   - 日付：date の計算（月末・うるう年）

// ---- 2進数の正確な値（BigInt）--------------------------------------------------
const _buf = new DataView(new ArrayBuffer(8))

// x ＝ N ÷ 10^k（N・k は正確な整数）。符号は neg
function exactDecimal(x) {
  _buf.setFloat64(0, x)
  const hi = _buf.getUint32(0)
  const lo = _buf.getUint32(4)
  const neg = (hi >>> 31) === 1
  const e = (hi >>> 20) & 0x7ff
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo)
  let exp
  if (e === 0) { exp = -1074 } else { mant |= 1n << 52n; exp = e - 1075 }
  if (mant === 0n) return { neg, N: 0n, k: 0 }
  if (exp >= 0) return { neg, N: mant << BigInt(exp), k: 0 }
  const k = -exp
  return { neg, N: mant * 5n ** BigInt(k), k }
}

const P10 = (n) => 10n ** BigInt(n)

// N ÷ 10^k を、小数点以下 nd 桁（負なら10の位などに）で偶数丸めした整数 q（q × 10^-nd）
function roundScaled(N, k, nd) {
  if (nd >= k) return N * P10(nd - k)
  const D = P10(k - nd)
  let q = N / D
  const r = N - q * D
  const twice = r * 2n
  if (twice > D || (twice === D && (q & 1n) === 1n)) q += 1n
  return q
}

/** Python の round(x, nd)。nd を省くと整数（Python の round(x)） */
export function pyRound(x, nd = 0) {
  x = Number(x)
  if (!Number.isFinite(x)) return x
  if (x === 0) return x
  const { neg, N, k } = exactDecimal(x)
  const q = roundScaled(N, k, nd)
  let s = q.toString()
  let v = nd >= 0 ? Number(s + 'e-' + nd) : Number(s + 'e' + (-nd))
  if (neg) v = -v
  return v
}

/** Python の int(x)（0の方向へ切り捨て） */
export const pyInt = (x) => Math.trunc(Number(x))

function groupDigits(intStr) {
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** Python の format(x, ',.Nf') ／ '.Nf'（comma で桁区切り） */
export function fmtFixed(x, nd, comma = false) {
  x = Number(x)
  if (Number.isNaN(x)) return 'nan'
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf'
  const { neg, N, k } = exactDecimal(x)
  const q = roundScaled(N, k, nd)
  let s = q.toString()
  if (nd > 0) {
    s = s.padStart(nd + 1, '0')
    let ip = s.slice(0, s.length - nd)
    const fp = s.slice(s.length - nd)
    if (comma) ip = groupDigits(ip)
    s = ip + '.' + fp
  } else if (comma) s = groupDigits(s)
  return (neg ? '-' : '') + s
}

/** Python の format(x, 'g') ／ '.Pg' */
export function fmtG(x, p = 6) {
  x = Number(x)
  if (Number.isNaN(x)) return 'nan'
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf'
  if (p === 0) p = 1
  const { neg, N, k } = exactDecimal(x)
  const sign = neg ? '-' : ''
  if (N === 0n) return sign + '0'
  const len = N.toString().length
  let X = len - k - 1           // 先頭の桁の位（d.ddd × 10^X）
  let q = roundScaled(N, k, p - 1 - X)
  let qs = q.toString()
  if (qs.length > p) { X += 1; q = roundScaled(N, k, p - 1 - X); qs = q.toString() }
  if (X >= -4 && X < p) {
    // 固定小数点：小数点以下 p-1-X 桁
    const nd = p - 1 - X
    let s
    if (nd > 0) {
      s = qs.padStart(nd + 1, '0')
      s = s.slice(0, s.length - nd) + '.' + s.slice(s.length - nd)
      s = s.replace(/0+$/, '').replace(/\.$/, '')
    } else s = qs + '0'.repeat(-nd)
    return sign + s
  }
  // 指数表記
  let m = qs[0] + (qs.length > 1 ? '.' + qs.slice(1) : '')
  m = m.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  const es = (X < 0 ? '-' : '+') + String(Math.abs(X)).padStart(2, '0')
  return sign + m + 'e' + es
}

/** f"{v:,.0f}" */
export const c0 = (v) => fmtFixed(v, 0, true)
/** f"{v:g}" */
export const g = (v) => fmtG(v, 6)

/** Python の sum()（3.12 以降の誤差補正つき：Neumaier の方法） */
export function psum(values) {
  let s = 0
  let c = 0
  let any = false
  for (const v0 of values) {
    const x = Number(v0)
    any = true
    const t = s + x
    if (Math.abs(s) >= Math.abs(x)) c += (s - t) + x
    else c += (x - t) + s
    s = t
  }
  if (!any) return 0
  if (c && Number.isFinite(c)) s += c
  return s
}

/** Python の真偽（空のリスト・空の辞書・空文字・0・None は偽） */
export function truthy(v) {
  if (v === null || v === undefined || v === false) return false
  if (typeof v === 'number') return v !== 0   // NaN も真（Python と同じ）
  if (typeof v === 'string') return v.length > 0
  if (Array.isArray(v)) return v.length > 0
  if (typeof v === 'object') return Object.keys(v).length > 0
  return !!v
}
/** Python の「a or b」 */
export const or = (a, b) => (truthy(a) ? a : b)

/** Python の float(x)（文字の数字も数値に） */
export function toFloat(x) {
  if (x === true) return 1
  if (x === false || x === null || x === undefined) return 0
  const n = typeof x === 'number' ? x : Number(String(x).trim())
  if (Number.isNaN(n)) throw new Error(`数値ではありません：${x}`)
  return n
}
/** float(x or 0) */
export const fl = (x) => (truthy(x) ? toFloat(x) : 0)

/** dict.get(k, default)：キーがないときだけ default（null はそのまま） */
export function pget(d, k, def = null) {
  if (d && Object.prototype.hasOwnProperty.call(d, k)) return d[k]
  return def
}
/** x in (None, "") */
export const blank = (x) => x === null || x === undefined || x === ''

/** Python のタプル比較の並べ替え（key は配列を返す） */
export function sortBy(arr, key, reverse = false) {
  const cmp = (a, b) => {
    const ka = key(a), kb = key(b)
    for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
      const x = ka[i], y = kb[i]
      if (x === y) continue
      if (x === undefined) return -1
      if (y === undefined) return 1
      const xv = typeof x === 'boolean' ? Number(x) : x
      const yv = typeof y === 'boolean' ? Number(y) : y
      if (xv < yv) return -1
      if (xv > yv) return 1
    }
    return 0
  }
  const out = [...arr].sort(cmp)
  if (reverse) {
    // Python の reverse=True は安定（同じキーは元の順のまま）
    const tagged = arr.map((v, i) => [v, i])
    tagged.sort((a, b) => cmp(b[0], a[0]) || a[1] - b[1])
    return tagged.map((t) => t[0])
  }
  return out
}

/** max(list, key=...)：最初の最大値 */
export function maxBy(arr, key) {
  let best = arr[0], bk = key(arr[0])
  for (let i = 1; i < arr.length; i++) { const k = key(arr[i]); if (k > bk) { best = arr[i]; bk = k } }
  return best
}

export const deepcopy = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)))

/** "{%d}" % k */
export const ref = (k) => `{${k}}`

/** 10桁のID（Python の uuid4().hex[:10]）。試験では setIdGenerator で決まった順番にできる */
let ID_GEN = null
export function setIdGenerator(fn) { ID_GEN = fn }
export function newId() {
  if (ID_GEN) return ID_GEN()
  const b = new Uint8Array(5)
  globalThis.crypto.getRandomValues(b)
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

// ---- 日付（Python の datetime.date の代わり） -----------------------------------
export function isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 }
export function daysInMonth(y, m) { return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1] }

/** "YYYY-MM-DD" → {y,m,d}（正しくなければ null） */
export function parseDate(s) {
  if (!s) return null
  const p = String(s).slice(0, 10).split('-')
  if (p.length !== 3 || !p.every((x) => /^\s*[+]?\d+\s*$/.test(x))) return null
  const [y, m, d] = p.map((x) => parseInt(x, 10))
  if (y < 1 || y > 9999 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null
  return { y, m, d }
}
export const iso = (dt) => `${String(dt.y).padStart(4, '0')}-${String(dt.m).padStart(2, '0')}-${String(dt.d).padStart(2, '0')}`
/** 日付の比較（a < b なら負） */
export const dcmp = (a, b) => (a.y - b.y) || (a.m - b.m) || (a.d - b.d)

function toOrdinal(dt) {
  // 0001-01-01 を1とする日数（Python の date.toordinal と同じ）
  const y = dt.y - 1
  let n = y * 365 + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400)
  for (let m = 1; m < dt.m; m++) n += daysInMonth(dt.y, m)
  return n + dt.d
}
function fromOrdinal(n) {
  let y = Math.floor((n - 1) / 365.2425) + 1
  while (toOrdinal({ y, m: 1, d: 1 }) > n) y--
  while (toOrdinal({ y: y + 1, m: 1, d: 1 }) <= n) y++
  let rem = n - toOrdinal({ y, m: 1, d: 1 }) + 1
  let m = 1
  while (rem > daysInMonth(y, m)) { rem -= daysInMonth(y, m); m++ }
  return { y, m, d: rem }
}
export const addDays = (dt, n) => fromOrdinal(toOrdinal(dt) + n)
