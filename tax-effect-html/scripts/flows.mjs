// 操作の流れの確認：連結税効果注記ツール.html を Edge で file:// として開き、次を実際の画面操作で確かめる
//   1. 正解の数値との照合ボタン
//   2. デモデータ → バックアップの書き出し → すべて消す → バックアップの読み込み → 計算結果が同じ
//   3. 連結注記の「Excelに出力」→ Microsoft Excel で数式を計算し直し → 画面の計算と一致
//   4. 「閲覧用HTML」→ 開いて、注記・計算の確認欄・申告書のハイライトが使え、保存はできない
//   5. デモデータ（実物の配置の申告書。FDデモデータ）を会社に取り込み → 反映 → 値と出典
//   node scripts/flows.mjs <画像の置き場所> [FDデモデータのフォルダ]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { launch } from './cdp.mjs'
import { readExcelValues, compareWorkbook } from './excel_compare.mjs'

const out = path.resolve(process.argv[2] || 'screens')
const FD = process.argv[3] || 'C:/Users/con-sul/Documents/FDデモデータ/02_申告書読取・税効果集計/デモデータ'
fs.mkdirSync(out, { recursive: true })
const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'taxnote-dl-'))
const url = pathToFileURL(path.resolve('連結税効果注記ツール.html')).href
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const ok = (name, cond, detail = '') => { results.push([cond ? 'OK' : 'NG', name, detail]); console.log(`${cond ? 'OK' : 'NG'} ${name} ${detail}`) }
const clickText = (sel, text) => `(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)})); if (!el) throw new Error('見つかりません：' + ${JSON.stringify(text)}); el.click(); return true })()`
async function waitFile(re, t0, timeout = 30000) {
  const t = Date.now()
  while (Date.now() - t < timeout) {
    const f = fs.readdirSync(dl).filter((x) => re.test(x) && !x.endsWith('.crdownload') && fs.statSync(path.join(dl, x)).mtimeMs >= t0)
    if (f.length) { await sleep(300); return path.join(dl, f[0]) }
    await sleep(200)
  }
  throw new Error('ダウンロードされませんでした：' + re)
}
const fp = `(async () => { const c = await window.__localApi('GET', '/api/calc'); return JSON.stringify({ n: Object.keys(c.trace).length, d: [c.notes.cur.display, c.notes.prior.display], r: c.notes.cur.rec.rows.map(x => [x.label, x.pct]), t: Object.values(c.trace).reduce((s, x) => s + (typeof x.value === 'number' ? x.value : 0), 0).toFixed(3) }) })()`

const b = await launch({ browser: 'edge' })
try {
  const p = await b.newPage(url, { downloadDir: dl })
  await p.waitFor('document.querySelector("#main h1")', 60000)

  // 0. はじめて開いたときは、デモデータ（架空の4社・連結仕訳）が入っている（ボタンを押さなくても）
  const first = JSON.parse(await p.eval(`(async () => { const s = await window.__localApi('GET', '/api/state'); return JSON.stringify({ cos: s.companies.length, journal: s.journal.count, docs: s.docs.length, name: s.group.name, warn: [...document.querySelectorAll('#main .alert-warn')].some(a => a.textContent.includes('いま入っているのはデモデータ')) }) })()`))
  const autoFp = await p.eval(fp)
  ok('はじめて開いたときにデモデータ（連結仕訳も）が入っている', first.cos === 4 && first.journal > 0 && first.docs >= 7 && first.warn, `${first.name}・${first.cos}社・連結仕訳 ${first.journal}行・原資料 ${first.docs}件`)
  await p.shot(path.join(out, 'flow_first_open.png'), false)

  // 1. 正解の数値との照合
  await p.eval(`location.hash = '#/settings'`); await sleep(800)
  await p.eval(clickText('button', '照合する'))
  await p.waitFor(`[...document.querySelectorAll('#main .alert')].some(a => /一致しました|違います/.test(a.textContent))`, 30000)
  const g = await p.eval(`[...document.querySelectorAll('#main .alert')].map(a => a.textContent).filter(t => /一致|違/.test(t)).join(' / ')`)
  ok('正解の数値との照合ボタン', /すべて一致しました/.test(g) && /値と一致しました/.test(g), g.slice(0, 120))
  await p.eval(`document.querySelector('#main .alert-ok')?.scrollIntoView(); true`)
  await p.shot(path.join(out, 'flow_golden.png'), false)

  // 2. デモ → バックアップ → 消す → 読み込み
  await p.eval(`location.hash = '#/'`); await sleep(500)
  await p.eval(clickText('button', 'デモデータを入れる'))
  await p.waitFor(`[...document.querySelectorAll('.toast')].some(t => t.textContent.includes('デモデータを入れました'))`, 60000)
  const before = await p.eval(fp)
  ok('はじめて開いたときのデモと「デモデータを入れる」の計算結果が同じ', autoFp === before)
  await p.eval(`location.hash = '#/backup'`); await sleep(700)
  await p.shot(path.join(out, 'flow_backup_page.png'), false)
  let t0 = Date.now()
  await p.eval(clickText('button', 'バックアップを書き出す'))
  const bk = await waitFile(/^taxeffect_backup_.*\.json$/, t0)
  ok('バックアップの書き出し', fs.statSync(bk).size > 100000, `${path.basename(bk)}（${(fs.statSync(bk).size / 1024 / 1024).toFixed(1)}MB）`)
  await p.eval(`location.hash = '#/'`); await sleep(500)
  await p.eval(clickText('button', 'すべて消す'))
  await p.waitFor(`[...document.querySelectorAll('#main .alert-info')].some(a => a.textContent.includes('会社がありません'))`, 15000)
  // 「すべて消す」のあとに開き直しても、デモデータは入らない（空のまま）
  await p.eval(`location.reload(); true`); await sleep(1500)
  await p.waitFor('document.querySelector("#main h1")', 60000)
  const reopened = await p.eval(`(async () => (await window.__localApi('GET', '/api/state')).companies.length)()`)
  ok('「すべて消す」のあとに開き直しても、デモデータは入らない', reopened === 0, `会社 ${reopened}社`)
  await p.eval(`location.hash = '#/backup'`); await sleep(700)
  await p.setFiles('#main input[type=file]', [bk])
  await p.waitFor(`location.hash === '#/' && document.querySelectorAll('#main table.tbl tbody tr').length === 4`, 30000)
  const after = await p.eval(fp)
  ok('バックアップの読み込み（計算結果が同じ）', before === after)

  // 3. Excel出力 → Excel で再計算 → 照合
  await p.eval(`location.hash = '#/notes'`); await sleep(1200)
  t0 = Date.now()
  await p.eval(clickText('a', 'Excelに出力'))
  const xl = await waitFile(/^taxeffect_notes_.*\.xlsx$/, t0)
  const calc = await p.eval(`(async () => JSON.stringify(await window.__localApi('GET', '/api/calc')))()`)
  const errs = compareWorkbook(readExcelValues(xl), JSON.parse(calc))
  ok('画面から出した Excel を Excel で計算し直すと画面と一致', errs.length === 0, errs.slice(0, 5).join(' / '))

  // 4. 閲覧用HTML（グループ名に「$'」「$&」などを入れても壊れないこと）
  await p.eval(`(async () => { const g = await window.__localApi('GET', '/api/state'); await window.__localApi('PUT', '/api/group', { ...g.group, name: "東都グループ（デモ）$'$&$$" }); return true })()`)
  t0 = Date.now()
  await p.eval(clickText('a', '閲覧用HTML'))
  const vh = await waitFile(/^taxeffect_viewer_.*\.html$/, t0)
  ok('閲覧用HTMLの書き出し', fs.statSync(vh).size > 1000000, `${(fs.statSync(vh).size / 1024 / 1024).toFixed(1)}MB`)
  const v = await b.newPage(pathToFileURL(vh).href)
  await v.waitFor('document.querySelector("#main h1")', 30000)
  await v.eval(`location.hash = '#/notes'`); await sleep(1200)
  const vNotes = await v.eval(`document.querySelectorAll('#main [data-node]').length`)
  await v.eval(`(() => { document.querySelector('#main [data-node*="recpct"]').click(); return true })()`); await sleep(600)
  const vPanel = await v.eval(`document.querySelector('#panel.open') ? document.querySelector('#panel .val').textContent : ''`)
  await v.shot(path.join(out, 'flow_viewer_notes.png'), false)
  await v.eval(`location.hash = '#/co/S01/nol'`); await sleep(1200)
  await v.eval(`(() => { document.querySelector('#main .src').click(); return true })()`)
  await v.waitFor(`document.querySelector('.modal img')?.naturalWidth > 0`, 20000)
  await v.shot(path.join(out, 'flow_viewer_pdf.png'), false)
  const banner = await v.eval(`document.querySelector('.static-banner')?.textContent || ''`)
  const saveHidden = await v.eval(`getComputedStyle(document.querySelector('.save-bar') || document.body).display`)
  ok('閲覧用HTML（注記・計算の確認欄・申告書のハイライト・保存不可）', vNotes > 100 && /%/.test(vPanel) && /閲覧用/.test(banner) && saveHidden === 'none', `数値 ${vNotes}個・率 ${vPanel}`)
  await v.eval(`location.hash = '#/'`); await sleep(800)
  const vName = await v.eval(`document.querySelector('#main h1')?.textContent || ''`)
  ok('閲覧用HTML：名前の「$」を含む文字がそのまま', vName === "東都グループ（デモ）$'$&$$", vName)
  ok('閲覧用HTMLでエラーなし', v.errors.length === 0, v.errors.join(' / '))
  // 閲覧用のタブを閉じ、ツールのタブを前に戻す（後ろのタブは描画が止まるため）
  await b.send('Target.closeTarget', { targetId: v.targetId })
  await b.send('Target.activateTarget', { targetId: p.targetId })

  // 5. 実物の配置の申告書（FDデモデータ）
  if (fs.existsSync(FD)) {
    await p.eval(`location.hash = '#/settings'`); await sleep(800)
    const files = fs.readdirSync(FD).filter((f) => f.endsWith('.pdf'))
    const cos = [['D01', 'サンプル商事', '2026-03-31', ['サンプル商事']], ['D02', 'サンプル物流', '2026-03-31', ['サンプル物流_法人税申告書（国税）', 'サンプル物流_法人税申告書（地方税）']],
      ['D03', 'サンプル精機', '2026-03-31', ['サンプル精機']], ['D04', 'サンプル製菓', '2025-12-31', ['サンプル製菓']]]
    // 会社の追加は画面の「会社を追加」で（当期の期末日を指定）
    for (const [code, name, end, keys] of cos) {
      await p.eval(`location.hash = '#/settings'`); await sleep(700)
      await p.eval(`(() => { const card = [...document.querySelectorAll('#main .card')].find(c => c.textContent.startsWith('会社を追加')); const ins = card.querySelectorAll('input'); const set = (el, v) => { el.value = v; el.dispatchEvent(new Event('change')) }; set(ins[0], ${JSON.stringify(code)}); set(ins[1], ${JSON.stringify(name)}); set(card.querySelector('input[type=date]'), ${JSON.stringify(end)}); [...card.querySelectorAll('button')].find(b => b.textContent === '追加').click(); return true })()`)
      await p.waitFor(`[...document.querySelectorAll('.toast')].some(t => t.textContent.includes('追加しました'))`, 15000)
      for (const key of keys) {
        const f = files.find((x) => x.includes(key))
        await p.eval(`location.hash = '#/co/${code}/pdf?y=cur'`); await sleep(1200)
        await p.setFiles('#main input[type=file]', [path.join(FD, f)])
        await p.waitFor(`[...document.querySelectorAll('#main h2')].some(h => h.textContent === '読み取り結果')`, 60000)
        await sleep(400)
        await p.shot(path.join(out, `fd_${code}_${key.includes('地方') ? 'local' : 'main'}_extract.png`), true)
        await p.eval(clickText('button', 'この内容を入力に反映する'))
        await p.waitFor(`[...document.querySelectorAll('.toast')].some(t => t.textContent.startsWith('反映しました'))`, 30000)
        await sleep(600)
      }
      const cy = JSON.parse(await p.eval(`(async () => JSON.stringify(await window.__localApi('GET', '/api/cy/${code}/cur')))()`))
      const ent = (cy.temp || []).find((t) => t.label === '未払事業税')
      ok(`FD ${code} ${name}：取り込んだ値`, cy.status.pdf === true, `所得 ${cy.taxable_income}・税額控除 ${cy.pl.tax_credits}・均等割 ${cy.pl.per_capita}（${(cy.per_capita_items || []).length}自治体）・一時差異 ${cy.temp.length}行・欠損金 ${cy.nol.length}件・永久差異 ${cy.perm.length}件・未払事業税 期首 ${ent?.opening ?? '—'} 期末 ${ent?.closing ?? '—'}`)
    }
    // 出典のハイライト（均等割：第二十号様式）
    await p.eval(`location.hash = '#/co/D01/pl?y=cur'`); await sleep(1200)
    await p.shot(path.join(out, 'fd_D01_pl.png'), true)
    await p.eval(`(() => { const s = [...document.querySelectorAll('#main .src')].find(x => /PDF p\\.16/.test(x.textContent)) || [...document.querySelectorAll('#main .src')].pop(); s.click(); return true })()`)
    try { await p.waitFor(`[...document.querySelectorAll('.modal img')].pop()?.naturalWidth > 0`, 60000) } catch (e) {
      console.log('（調査）', await p.eval(`[...document.querySelectorAll('.modal')].map(m => m.textContent.slice(0, 80)).join(' / ')`), p.errors, p.logs.slice(-5)); throw e }
    await sleep(400)
    await p.shot(path.join(out, 'fd_D01_kintou_pdf.png'), false)
    await p.eval(`document.querySelectorAll('.modal-bg').forEach(m => m.remove()); true`)
    await p.eval(`location.hash = '#/co/D01/temp?y=cur'`); await sleep(1200)
    await p.shot(path.join(out, 'fd_D01_temp.png'), true)

    // 6. 自動判定（A18）：精機の投資有価証券（△）は純資産直入の将来加算、その他有価証券評価差額金の行は対象外
    const d3 = JSON.parse(await p.eval(`(async () => JSON.stringify(await window.__localApi('GET', '/api/cy/D03/cur')))()`))
    const inv = d3.temp.find((t) => t.label === '投資有価証券'), oci = d3.temp.find((t) => t.label === 'その他有価証券評価差額金')
    ok('自動判定：投資有価証券（△）は純資産直入、評価差額金の行は対象外',
      inv?._guess.kind === 'taxable' && inv?._guess.note_item === 'その他有価証券評価差額金' && inv?.side === 'OCI' && oci?._guess.kind === 'exclude',
      `投資有価証券 ${inv?._guess.kind}・${inv?._guess.note_item}・${inv?.side}／評価差額金 ${oci?._guess.kind}`)
    await p.eval(`location.hash = '#/co/D03/temp?y=cur'`); await sleep(1200)
    await p.shot(path.join(out, 'fd_D03_temp.png'), true)

    // 7. 会社の当期の期末日の変更（A20）：設定の会社の表で製菓を 2026-12-31 に → 当期・前期の事業年度が変わり、データは残る
    const d4before = JSON.parse(await p.eval(`(async () => JSON.stringify(await window.__localApi('GET', '/api/cy/D04/cur')))()`))
    await p.eval(`location.hash = '#/settings'`); await sleep(800)
    await p.eval(`(() => { const tr = [...document.querySelectorAll('#main table.tbl tbody tr')].find(r => r.cells[0]?.textContent === 'D04'); const d = tr.querySelector('input[type=date]'); d.value = '2026-12-31'; d.dispatchEvent(new Event('change')); [...tr.querySelectorAll('button')].find(b => b.textContent === '保存').click(); return true })()`)
    await p.waitFor(`[...document.querySelectorAll('.toast')].some(t => t.textContent.includes('事業年度を変えました'))`, 15000)
    await sleep(500)
    const d4 = JSON.parse(await p.eval(`(async () => JSON.stringify([await window.__localApi('GET', '/api/cy/D04/cur'), await window.__localApi('GET', '/api/cy/D04/prior')]))()`))
    const shown = await p.eval(`[...document.querySelectorAll('#main table.tbl tbody tr')].find(r => r.cells[0]?.textContent === 'D04').querySelector('input[type=date]').value`)
    ok('会社の当期の期末日の変更（事業年度が変わり、データは残る）',
      d4[0].fy_start === '2026-01-01' && d4[0].fy_end === '2026-12-31' && d4[1].fy_start === '2025-01-01' && d4[1].fy_end === '2025-12-31' &&
      d4[0].taxable_income === d4before.taxable_income && d4[0].temp.length === d4before.temp.length && shown === '2026-12-31',
      `当期 ${d4[0].fy_start}〜${d4[0].fy_end}・前期 ${d4[1].fy_start}〜${d4[1].fy_end}・所得 ${d4[0].taxable_income}・一時差異 ${d4[0].temp.length}行`)
    await p.eval(`[...document.querySelectorAll('#main h2')].find(h => h.textContent === '会社')?.scrollIntoView(); true`)
    await p.shot(path.join(out, 'settings_period.png'), false)
  } else ok('FDデモデータ', false, 'フォルダが見つかりません：' + FD)
  ok('ツールの画面でエラーなし', p.errors.length === 0, p.errors.join(' / '))
} finally { await b.close() }
const ng = results.filter((r) => r[0] === 'NG').length
console.log(ng ? `\n${ng}件の確認が NG です` : '\nすべての確認が OK です')
process.exit(ng ? 1 : 0)
