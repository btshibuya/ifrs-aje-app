// 申告書PDFの読み取りの入口：様式の配置を見分けて、読み取り方を選ぶ
//   - このツールのデモ様式（tax-effect/samples の申告書。PDFの表題が「法人税申告書（デモ）」）：Python 版と同じ読み方（extract_demo.js）
//   - それ以外（実物の様式の配置）：行番号・1マス1桁の金額欄・列見出しで読む（extract_real.js）。
//     何も見つからないときは、デモ様式の読み方でも試す
import { readAll } from './text.js'
import { extractDemo } from './extract_demo.js'
import { extractReal } from './extract_real.js'

export async function extractPdf(bytes, fyEnd = null) {
  const { pages, meta } = await readAll(bytes)
  const isDemo = String(meta.Title || '').startsWith('法人税申告書（デモ）')
  if (isDemo) return { ...extractDemo(pages, fyEnd), layout: 'demo' }
  const real = extractReal(pages, fyEnd)
  if (real.forms.length) return real
  const demo = extractDemo(pages, fyEnd)
  if (demo.forms.length) return { ...demo, layout: 'demo', messages: [...demo.messages, '実物の様式の配置では読めなかったため、簡易な様式として読みました。値を確認してください'] }
  return real
}
