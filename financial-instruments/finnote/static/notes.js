// 連結注記の画面：前期・当期の表を並べ、数値を押すと会社別・銘柄別・割引計算・収集パッケージの行までたどれる
import { S, h, VC, toast, periodName, unitLabel, dl } from './util.js'

function tableEl(t, y) {
  const fmt = (v) => (v < 0 ? '△' : '') + Math.abs(v).toLocaleString('ja-JP')
  return h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl note-tbl', 'data-year': y },
    h('thead', null, h('tr', null, h('th', null, ''), t.cols.map(([, l]) => h('th', null, l)))),
    h('tbody', null, t.rows.map((r) => h('tr', { class: r.type === 'sum' ? 'total' : r.type === 'header' ? 'sec' : '' },
      h(r.type === 'header' ? 'th' : 'td', { style: `padding-left:${8 + r.indent * 16}px`, colspan: r.type === 'header' ? t.cols.length + 1 : null }, r.label),
      r.type === 'header' ? null : t.cols.map(([ck]) => (r.cells[ck] ? VC(r.cells[ck].id, fmt(r.cells[ck].shown)) : h('td'))))))))
}

function copyTable(tab) {
  const lines = []
  for (const y of ['prior', 'cur']) {
    const t = S.calc.notes[y].tables.find((x) => x.key === tab.key)
    lines.push(periodName(y))
    lines.push(['', ...t.cols.map(([, l]) => l)].join('\t'))
    for (const r of t.rows) lines.push([('　'.repeat(r.indent)) + r.label, ...t.cols.map(([ck]) => (r.cells[ck] ? r.cells[ck].shown : ''))].join('\t'))
    lines.push('')
  }
  navigator.clipboard?.writeText(lines.join('\n')).then(() => toast('表をコピーしました（Excel に貼り付けられます）'), () => toast('コピーできませんでした'))
}

export function notesPage(main) {
  const N = S.calc?.notes
  if (!N) { main.replaceChildren(h('div', null, '計算結果がありません')); return }
  const g = S.state.group
  const st = g.status_text || {}
  const ws = (N.cur.warnings.length || 0) + (N.prior.warnings.length || 0)
  main.replaceChildren(
    h('div', { class: 'crumb' }, '連結'),
    h('div', { class: 'page-head' }, h('h1', null, '連結注記（金融商品関係）'),
      h('div', { class: 'tools' }, dl('/api/export.xlsx', 'Excelに出力（数式つき）', { class: 'btn btn-primary' }), S.web && !S.standalone ? null : h('button', { class: 'btn', onclick: () => window.print() }, '印刷'))),
    h('div', { class: 'small sub' }, `単位：${unitLabel()}（${g.rounding === 'round' ? '四捨五入' : '切捨て'}）。数値を押すと右に計算の確認欄が開き、会社別の内訳・グループ内取引の消去・銘柄別の明細・割引計算・収集パッケージの行までたどれます。合計・差額は表示額どうしで計算しています。`),
    ws ? h('a', { class: 'alert alert-warn', href: '#/checks', style: 'display:block' }, `確認事項が ${ws}件 あります（押すと一覧）`) : h('div', { class: 'alert alert-ok' }, '確認事項はありません'),
    h('div', { class: 'note-block', id: 'note-text' },
      h('h2', null, '1. 金融商品の状況に関する事項'),
      h('h3', null, '（1）金融商品に対する取組方針'), h('div', { class: 'text-note' }, st.policy || ''),
      h('h3', null, '（2）金融商品の内容及びそのリスク'), h('div', { class: 'text-note' }, st.risk || ''),
      h('h3', null, '（3）金融商品に係るリスク管理体制'), h('div', { class: 'text-note' }, st.management || ''),
      h('h3', null, '（4）金融商品の時価等に関する事項についての補足説明'), h('div', { class: 'text-note' }, st.supplement || ''),
      h('div', { class: 'small muted' }, '文章は「設定」で編集します。子会社の回答（定性情報）は各社の「基本情報・収集パッケージ」画面にあります。'),
      h('h2', null, '2. 金融商品の時価等及び時価のレベルごとの内訳等に関する事項')),
    N.cur.tables.map((tab, n) => {
      if (N.cur.tables[n].empty && N.prior.tables[n].empty) return null
      return h('div', { class: 'note-block', id: 'note-' + tab.key },
        h('div', { class: 'row' }, h('h3', null, `（${n + 1}）${tab.title}`), h('span', { class: 'spacer' }), h('button', { class: 'btn btn-sm', onclick: () => copyTable(tab) }, '表をコピー')),
        ['prior', 'cur'].map((y) => {
          const t = N[y].tables[n]
          return h('div', { style: 'margin-bottom:10px' }, h('div', { class: 'small', style: 'margin:4px 0' }, h('span', { class: 'yr-tag' }, y === 'cur' ? '当期' : '前期'), periodName(y)),
            t.empty ? h('div', { class: 'small muted' }, '該当なし') : tableEl(t, y))
        }),
        tab.notes.map((x) => h('div', { class: 'small sub' }, x)),
        tab.key === 'repay' || tab.key === 'redeem' ? h('div', { class: 'row', style: 'margin:4px 0' }, h('a', { class: 'btn btn-sm', href: `#/sched?side=${tab.key === 'repay' ? 'debt' : 'loan'}&y=cur&gran=bucket&view=after` },
          `${tab.key === 'repay' ? '返済' : '回収'}予定の内訳（会社別 → 借入先・貸付先別 → 返済予定表）を見る →`), h('span', { class: 'small muted' }, '年度別・月別、内部取引の消去前・消去後にも切り替えられます')) : null,
        tab.key === 'fv' ? ['prior', 'cur'].map((y) => N[y].omitted.length ? h('div', { class: 'small sub' }, `${y === 'cur' ? '当期' : '前期'}：「${N[y].omitted.join('」「')}」は、短期間で決済されるため時価が帳簿価額に近似することから、注記を省略しております。`) : null) : null)
    }),
    h('div', { class: 'note-block', id: 'note-tech' },
      h('h3', null, '時価の算定に用いた評価技法及び時価の算定に係るインプットの説明'),
      ['prior', 'cur'].map((y) => h('div', null, h('div', { class: 'small', style: 'margin:6px 0' }, h('span', { class: 'yr-tag' }, y === 'cur' ? '当期' : '前期'), periodName(y)),
        N[y].techniques.map((t) => h('div', { class: 'text-note', style: 'margin-bottom:4px' }, h('b', null, t.label), '\n', t.text)),
        N[y].level3.length ? h('div', null, h('b', { class: 'small' }, 'レベル3の時価（観察できないインプット）'),
          h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['会社', '区分', '銘柄', '時価（円）', '観察できないインプット・理由'].map((x) => h('th', null, x)))),
            h('tbody', null, N[y].level3.map((x) => h('tr', null, h('td', null, `${x.co} ${x.company}`), h('td', null, x.label), h('td', null, x.name), VC(x.node), h('td', { class: 'small' }, x.reason || h('span', { class: 'red' }, '空欄'))))))) : null)),
      h('div', { class: 'small muted' }, '文例は、明細の算定方法・割引率の根拠・レベルから自動で作っています。開示の最終文言は適宜修正してください。')),
  )
}
