// 画面の確認：連結税効果注記ツール.html を Edge で file:// として開き、全画面を PC と iPhone の大きさで撮影する。
// エラー（例外・console.error）がないことも確かめる。
//   node scripts/screens.mjs <撮影した画像の置き場所> [edge|chrome]
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { launch } from './cdp.mjs'

const out = path.resolve(process.argv[2] || 'screens')
const browser = process.argv[3] || 'edge'
fs.mkdirSync(out, { recursive: true })
const url = pathToFileURL(path.resolve('連結税効果注記ツール.html')).href
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const clickText = (sel, text) => `(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)})); if (!el) throw new Error('見つかりません：' + ${JSON.stringify(text)}); el.click(); return true })()`

const SCREENS = [
  ['home', '#/'], ['co_pdf', '#/co/P00/pdf'], ['co_rates', '#/co/S02/rates'], ['co_temp', '#/co/P00/temp'], ['co_nol', '#/co/S02/nol'],
  ['co_pl', '#/co/P00/pl'], ['co_class', '#/co/S01/class'], ['co_recover', '#/co/S01/recover'], ['co_result', '#/co/P00/result'],
  ['journals', '#/journals'], ['items', '#/items'], ['notes', '#/notes'], ['checks', '#/checks'], ['reviews', '#/reviews'],
  ['settings', '#/settings'], ['audit', '#/audit'], ['backup', '#/backup'],
]

async function run(kind) {
  const mobile = kind === 'iphone'
  const b = await launch({ browser })
  const errs = []
  try {
    const p = await b.newPage(url, mobile ? { width: 390, height: 844, mobile: true, scale: 2 } : { width: 1440, height: 900 })
    await p.waitFor('document.querySelector("#main h1")', 30000)
    await p.eval(clickText('button', 'デモデータを入れる'))
    await p.waitFor(`document.querySelector('.toast')?.textContent.includes('デモデータを入れました')`, 60000)
    for (const [name, hash] of SCREENS) {
      await p.eval(`location.hash = ${JSON.stringify(hash)}`)
      await sleep(900)
      await p.waitFor('document.querySelector("#main .page-head, #main h1")', 15000)
      const err = await p.eval(`document.querySelector('#main .alert-err')?.textContent || ''`)
      if (err && !/違います|合わない/.test(err)) errs.push(`${name}：画面にエラー表示「${err}」`)
      await p.shot(path.join(out, `${kind}_${name}.png`), !mobile)
      if (mobile) await p.shot(path.join(out, `${kind}_${name}.png`), false)
    }
    // 計算の確認欄：注記の税率差異の率を押す → 率の計算過程・会社別の内訳・ドリルダウン
    await p.eval(`location.hash = '#/notes'`); await sleep(900)
    await p.eval(`(() => { const t = [...document.querySelectorAll('#main [data-node*=":recpct:住民税均等割"]')][0] || [...document.querySelectorAll('#main [data-node*="recpct"]')][0]; t.click(); return true })()`)
    await sleep(600)
    await p.shot(path.join(out, `${kind}_panel_rate.png`), false)
    // 均等割 → 会社別 → 自治体別（ドリルダウンの▶を開く）
    await p.eval(`(() => { const a = [...document.querySelectorAll('#panel .chip')].find(c => c.textContent.includes('住民税均等割')); a && a.click(); return true })()`)
    await sleep(500)
    await p.eval(`(() => { document.querySelectorAll('#panel .drill-tog').forEach((t, i) => { if (i > 0 && i < 4 && t.textContent === '▶') t.click() }); return true })()`)
    await sleep(500)
    await p.shot(path.join(out, `${kind}_panel_kintou.png`), false)
    // 申告書PDFのハイライト：会社の一時差異の「PDF p.」を押す
    await p.eval(`document.querySelector('#panel')?.classList.remove('open'); location.hash = '#/co/P00/temp'`); await sleep(1200)
    await p.eval(`(() => { const s = document.querySelector('#main .src'); s.click(); return true })()`)
    await p.waitFor(`document.querySelector('.modal img')?.complete && document.querySelector('.modal img').naturalWidth > 0`, 20000)
    await sleep(500)
    await p.shot(path.join(out, `${kind}_pdf_highlight.png`), false)
    await p.eval(`document.querySelector('.modal-bg')?.remove(); true`)
    // 計算の確認欄の出典（PDFの一部をハイライト）
    await p.eval(`(() => { const v = document.querySelector('#main td.vcell[data-node*=":temp:"]') || document.querySelector('#main [data-node*=":temp:"]'); v.click(); return true })()`)
    await sleep(500)
    await p.eval(`(() => { const c = [...document.querySelectorAll('#panel .chip')].find(x => x.classList.contains('input')) || document.querySelector('#panel .chip'); c && c.click(); return true })()`)
    await sleep(1500)
    await p.shot(path.join(out, `${kind}_panel_source.png`), false)
    errs.push(...p.errors.map((e) => `${kind}：${e}`))
  } finally { await b.close() }
  return errs
}

const all = [...await run('pc'), ...await run('iphone')]
console.log(all.length ? 'エラー：\n' + all.join('\n') : 'エラーなし（PC・iPhone の大きさで全画面）')
console.log('撮影した画像：' + out)
