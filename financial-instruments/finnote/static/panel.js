// 検証パネル：数値を押すと、計算式・参照元・出典（申告書PDFの該当箇所）を表示する
import { S, h, api, node, fmtNode, yen, pct, modal, companyName, toast, dl } from './util.js'

const panel = () => document.getElementById('panel')
const wordCache = {}

async function pageInfo(doc, page) {
  const k = `${doc}:${page}`
  if (!wordCache[k]) wordCache[k] = await api.get(`/api/docs/${doc}/page/${page}/words`)
  return wordCache[k]
}

export function coOf(id) {
  if (id.startsWith('C:')) return '連結'
  return id.split(':')[0]
}

export function highlight(id, scroll = true) {
  document.querySelectorAll('.hl, .hl-main').forEach((e) => e.classList.remove('hl', 'hl-main'))
  if (!id) return
  const n = node(id)
  const refs = new Set(n?.refs || [])
  document.querySelectorAll('[data-node]').forEach((e) => {
    const k = e.getAttribute('data-node')
    if (k === id) e.classList.add('hl-main')
    else if (refs.has(k)) e.classList.add('hl')
  })
  const first = document.querySelector('.hl-main')
  if (first && scroll) first.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

function formulaEl(n) {
  if (!n.formula) return null
  const parts = n.formula.split(/(\{\d+\})/)
  return h('div', { class: 'formula' }, parts.map((p) => {
    const m = p.match(/^\{(\d+)\}$/)
    if (!m) return p
    const rid = n.refs[Number(m[1])]
    const rn = node(rid)
    const tag = coOf(rid) !== coOf(n.id) ? `［${coOf(rid)}］` : ''
    return h('span', { class: 'chip' + (rn?.kind === 'input' ? ' input' : ''), title: rn?.label || rid, onclick: () => openNode(rid) },
      rn ? `${tag}${rn.label}：${fmtNode(rn)}` : rid)
  }))
}

// 原本（保存した収集パッケージ）から該当の行を読み、見出しと並べて表示する。値の列を黄色にする
async function excelRow(s) {
  const r = await api.get(`/api/docs/${s.doc}/row?sheet=${encodeURIComponent(s.sheet)}&row=${s.row}`)
  return h('div', { class: 'tbl-wrap', style: 'margin-top:6px' }, h('table', { class: 'tbl drill-tbl' },
    h('thead', null, h('tr', null, h('th', null, '列'), h('th', null, '見出し'), h('th', null, '原本の値'))),
    h('tbody', null, r.cells.map((c) => h('tr', { class: c.col === s.col ? 'hlrow' : '' }, h('td', null, c.col), h('td', { class: 'small' }, c.head), h('td', { class: 'num' }, c.value ?? ''))))))
}
function srcBlock(n) {
  const s = n.src
  if (!s || n.kind !== 'input') return null
  const box = h('div', { class: 'card soft', style: 'margin-top:8px' })
  if (s.type === 'excel') {
    box.append(h('div', null, h('b', null, '出典：'), `${s.file || '収集パッケージ'}　シート「${s.sheet}」${s.row}行目${s.col ? '　' + s.col + '列' : ''}`),
      h('div', { class: 'small' }, `読み取った内容「${s.text || ''}」`),
      s.doc ? h('div', { class: 'row', style: 'margin:6px 0' },
        dl(`/api/docs/${s.doc}/file`, '原本をダウンロード', { class: 'btn btn-sm' }),
        h('button', { class: 'btn btn-sm', onclick: async () => { const r = await api.get(`/api/docs/${s.doc}/verify`); toast(r.ok ? '原本のハッシュ値（SHA-256）が取込み時と一致しました（書換えなし）' : '原本のハッシュ値が一致しません！', 3500) } }, '原本の確認（ハッシュ値）')) : null)
    if (s.doc) {
      const holder = h('div', { class: 'small muted' }, '原本の行を読み込み中…')
      box.append(holder)
      excelRow(s).then((el) => holder.replaceChildren(h('div', { class: 'small sub' }, '原本の該当行（黄色が取り込んだ列）'), el)).catch(() => holder.replaceChildren('原本を読めませんでした'))
    }
  } else if (s.type === 'calc') {
    box.append(h('div', null, h('b', null, '求め方：'), s.note || ''))
  } else if (s.type === 'carry') {
    box.append(h('div', null, h('b', null, '出典：'), s.note || '前期から繰越'))
  } else {
    box.append(h('div', null, h('b', null, '出典：'), '手入力', s.who ? `（${s.who}）` : '', s.path ? h('span', { class: 'muted small' }, `（${s.path}）`) : null), s.note ? h('div', { class: 'small' }, s.note) : null)
  }
  return box
}

// 式に値を入れた文字（例：12,000,000円 × 31.52%）
function filled(n) {
  if (!n.formula) return ''
  return n.formula.replace(/\{(\d+)\}/g, (_, k) => fmtNode(node(n.refs[Number(k)])))
}

// 足し算・引き算だけの式か（会社別に分けられるか）
function additive(n) {
  return n?.formula && n.refs.length && /^[\s{}0-9＋−（）]*$/.test(n.formula)
}
// 足し算の式を、会社ごとの金額に分ける（連結の合計のノードは中身までたどる）
function byCompany(id, sign = 1, out = new Map(), depth = 0) {
  const n = node(id)
  if (!n) return out
  const co = coOf(id)
  if (depth > 0 && co !== '連結') {
    const cur = out.get(co) || { value: 0, ids: [] }
    cur.value += sign * n.value
    cur.ids.push(id)
    out.set(co, cur)
    return out
  }
  if (!additive(n) || depth > 4) {
    const cur = out.get(co) || { value: 0, ids: [] }
    cur.value += sign * n.value
    cur.ids.push(id)
    out.set(co, cur)
    return out
  }
  const neg = n.formula.trim().startsWith('−（')
  n.refs.forEach((r, k) => {
    const s = (neg ? -1 : 1) * (new RegExp('−\\s*\\{' + k + '\\}').test(n.formula) ? -1 : 1)
    byCompany(r, sign * s, out, depth + 1)
  })
  return out
}
function companyTable(id, pbtId) {
  const n = node(id)
  if (!additive(n)) return null
  const pbt = pbtId ? node(pbtId)?.value : null
  const m = byCompany(id)
  if (!m.size || (m.size === 1 && [...m.keys()][0] === coOf(id))) return null
  const total = n.value
  const rows = [...m.entries()].sort((a, b) => Math.abs(b[1].value) - Math.abs(a[1].value))
  return h('div', null, h('h3', null, `会社別の内訳（${m.size}社。グループ内取引の消去は相殺後の純額）`),
    h('table', { class: 'tbl drill-tbl' }, h('thead', null, h('tr', null, h('th', null, '会社'), h('th', null, '金額（円）'), h('th', null, '構成比'), pbt ? h('th', null, '率') : null)),
      h('tbody', null, rows.map(([co, v]) => h('tr', { class: 'vcell', onclick: () => openNode(v.ids.length === 1 ? v.ids[0] : v.ids[0]) },
        h('td', null, h('span', { class: 'badge', style: 'font-size:10px;padding:0 4px' }, co), ' ', co === '仕訳' ? '連結仕訳' : co === '連結' || co === '通算G' ? co : companyName(co),
          v.ids.length > 1 ? h('span', { class: 'small muted' }, `（${v.ids.length}件）`) : null),
        h('td', { class: 'num' }, fmtNode({ value: v.value, unit: n.unit })),
        h('td', { class: 'num small' }, total ? (v.value / total * 100).toFixed(1) + '%' : ''),
        pbt ? h('td', { class: 'num small' }, pct(v.value / pbt, 2)) : null)),
        h('tr', { class: 'total' }, h('td', null, '合計'), h('td', { class: 'num' }, fmtNode(n)), h('td', { class: 'num small' }, total ? '100.0%' : ''),
          pbt ? h('td', { class: 'num small' }, pct(n.value / pbt, 2)) : null))))
}

// 税率差異の率の説明：税金 × 100%（税額差異）÷ 税金等調整前当期純利益 ＝ 率
function pctExplain(n) {
  const [a, b] = n.pct
  const an = node(a), bn = node(b)
  const isTax = (n.formula || '').includes('100%')
  return h('div', { class: 'card soft', style: 'margin:6px 0' },
    h('div', { class: 'small sub' }, '率の計算'),
    h('div', { style: 'font-size:15px;line-height:2' },
      h('span', { class: 'chip', onclick: () => openNode(a) }, `${an.label}：${fmtNode(an)}`),
      isTax ? ' × 100%（税額差異のため）' : '', ' ÷ ',
      h('span', { class: 'chip', onclick: () => openNode(b) }, `${bn.label}：${fmtNode(bn)}`),
      ' ＝ ', h('b', null, pct(n.value, 2))),
    h('div', { class: 'small muted' }, (n.note || '').replace('{0}', '税金')))
}

// 計算過程のドリルダウン表：▶ を押すと、その値の計算に使った値を下に開く
function drillTable(rootId) {
  const tbody = h('tbody')
  const row = (id, level) => {
    const n = node(id)
    if (!n) return null
    const has = n.refs.length > 0
    const tr = h('tr', { 'data-level': level })
    const tog = h('span', { class: 'drill-tog' }, has ? '▶' : (n.kind === 'input' ? '■' : '・'))
    let opened = false
    const kids = []
    tog.onclick = (e) => {
      e.stopPropagation()
      if (!has) return
      opened = !opened
      tog.textContent = opened ? '▼' : '▶'
      if (opened) {
        let after = tr
        for (const r of n.refs) {
          const child = row(r, level + 1)
          if (!child) continue
          after.after(child.tr)
          kids.push(child)
          after = child.last()
        }
      } else {
        kids.splice(0).forEach((k) => k.remove())
      }
    }
    const srcTag = n.kind === 'input' ? h('span', { class: 'src' + (n.src?.type === 'excel' ? '' : ' manual') }, n.src?.type === 'excel' ? `Excel ${n.src.row}行` : n.src?.type === 'calc' ? '計算' : n.src?.type === 'carry' ? '繰越' : '手入力') : null
    tr.append(
      h('td', { style: `padding-left:${4 + level * 14}px` }, tog, ' ', h('span', { class: 'badge', style: 'font-size:10px;padding:0 4px' }, coOf(id)), ' ', h('a', { onclick: () => openNode(id), title: id }, n.label), srcTag),
      h('td', { class: 'num nowrap' }, fmtNode(n)),
      h('td', { class: 'small muted' }, n.formula ? '＝ ' + filled(n) : ''))
    const self = { tr, remove: () => { kids.splice(0).forEach((k) => k.remove()); tr.remove() }, last: () => (kids.length ? kids[kids.length - 1].last() : tr) }
    return self
  }
  const first = row(rootId, 0)
  tbody.append(first.tr)
  first.tr.querySelector('.drill-tog').click()   // 1段目は開いておく
  return h('div', { class: 'drill' }, h('table', { class: 'tbl drill-tbl' }, h('thead', null, h('tr', null, h('th', null, '項目（▶で内訳を開く・名前を押すとその値へ移動）'), h('th', null, '値'), h('th', null, '値を入れた式'))), tbody))
}

// 注記の償還予定額・返済予定額のセルから、会社別 → 借入先・貸付先別 → 返済予定表へ
function schedLink(id) {
  const m = /^C:(cur|prior):(repay|redeem):([a-z_]+):/.exec(id)
  if (!m || !['lt_loans', 'deposits', 'st_loans', 'bonds', 'lt_debt', 'lease'].includes(m[3])) return null
  return h('div', { class: 'alert alert-info', style: 'margin:8px 0' }, h('a', { href: `#/sched?side=${m[2] === 'repay' ? 'debt' : 'loan'}&y=${m[1]}&gran=bucket&view=after&acct=${m[3]}` },
    '会社別 → 借入先・貸付先別 → 返済予定表 でたどる →'))
}

export function openNode(id, push = true) {
  const n = node(id)
  const p = panel()
  p.classList.add('open')
  if (push) {
    const st = S.panelStack
    if (st[st.length - 1] !== id) st.push(id)
    if (st.length > 12) st.shift()
  }
  if (!n) { p.replaceChildren(h('div', null, '計算結果がありません（保存後に再計算してください）', id)); return }
  const co = coOf(id)
  const refsByCo = n.refs.map((r) => ({ id: r, n: node(r) })).filter((x) => x.n)
  p.replaceChildren(
    h('div', { class: 'panel-head' },
      h('b', null, '計算の確認'),
      h('span', { class: 'spacer' }),
      S.panelStack.length > 1 ? h('button', { class: 'btn btn-sm', onclick: () => { S.panelStack.pop(); openNode(S.panelStack[S.panelStack.length - 1], false) } }, '← 戻る') : null,
      h('button', { class: 'btn btn-sm', onclick: () => { p.classList.remove('open'); S.panelStack = []; highlight(null) } }, '×')),
    h('div', { class: 'crumbs' }, S.panelStack.slice(0, -1).map((x) => h('a', { onclick: () => openNode(x) }, (node(x)?.label || x).slice(0, 14) + ' ›'))),
    h('div', { class: 'small muted' }, co === '連結' ? '連結' : `${co} ${companyName(co)}`, id.includes(':cur:') ? '・当期' : id.includes(':prior:') ? '・前期' : ''),
    h('div', { style: 'font-weight:700;margin:2px 0' }, n.label),
    h('div', { class: 'val' }, fmtNode(n)),
    n.kind === 'input' ? h('div', { class: 'badge' }, '入力値') : null,
    n.pct ? null : formulaEl(n),
    n.unit && n.unit.startsWith('fc:') ? h('div', { class: 'small muted' }, `現地通貨（${n.unit.slice(3)}）の値です。円換算のノードは「${n.label}（円換算）」`) : null,
    !n.pct && n.formula && n.refs.length ? h('div', { class: 'small sub', style: 'margin:-2px 0 6px' }, '値を入れると：', filled(n), ' ＝ ', h('b', null, fmtNode(n))) : null,
    n.note && !n.pct ? h('div', { class: 'small sub' }, '※ ' + n.note) : null,
    srcBlock(n),
    n.pct ? pctExplain(n) : null,
    schedLink(id),
    n.pct ? companyTable(n.pct[0], n.pct[1]) : companyTable(id),
    refsByCo.length ? h('h3', null, '計算過程のドリルダウン') : null,
    refsByCo.length ? drillTable(id) : null,
    h('div', { class: 'small muted', style: 'margin-top:10px;word-break:break-all' }, 'ID: ' + id),
  )
  highlight(id)
}

// 出典バッジを押したとき：原本の行をモーダルで表示する
export async function openSrc(s) {
  const body = h('div', null, '読込み中…')
  modal(`出典：${s.file || ''}　${s.sheet} ${s.row}行目`, body)
  if (!s.doc) { body.replaceChildren('原本がありません'); return }
  const el = await excelRow(s)
  body.replaceChildren(h('div', { class: 'small sub' }, `読み取った内容「${s.text || ''}」　黄色が取り込んだ列です`), el,
    h('div', { class: 'row', style: 'margin-top:8px' }, dl(`/api/docs/${s.doc}/file`, '原本をダウンロード', { class: 'btn btn-sm' })))
}

window.openNode = openNode
// Esc で検証パネルを閉じる（モーダルが開いているときはモーダルを先に閉じる）
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.querySelector('.modal-bg')) return
  const p = panel()
  if (p.classList.contains('open')) { p.classList.remove('open'); S.panelStack = []; highlight(null) }
})
window.openSrc = openSrc
