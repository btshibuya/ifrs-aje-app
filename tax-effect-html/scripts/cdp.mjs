// 画面の確認用：このパソコンの Edge（または Chrome）を画面なしで動かし、HTML を file:// で開いて操作・撮影する小さな道具
// （新しい部品を入れずに、ブラウザの「開発者向けの操作の仕組み（DevTools Protocol）」を直接使う）
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe']
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function launch({ browser = 'edge', port = 9300 + Math.floor(Math.random() * 500) } = {}) {
  const exe = (browser === 'chrome' ? CHROME : EDGE).find((p) => fs.existsSync(p))
  if (!exe) throw new Error(`${browser} が見つかりません`)
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'taxnote-cdp-'))
  const proc = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files', 'about:blank'], { stdio: 'ignore' })
  let ver = null
  for (let i = 0; i < 100 && !ver; i++) {
    try { ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json() } catch { await sleep(150) }
  }
  if (!ver) throw new Error('ブラウザに接続できませんでした')
  const b = new Session(ver.webSocketDebuggerUrl)
  await b.ready
  b.proc = proc; b.profile = profile; b.port = port; b.exe = exe
  return b
}

class Session {
  constructor(url) {
    this.ws = new WebSocket(url)
    this.id = 0
    this.pending = new Map()
    this.handlers = []
    this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej })
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id)
        this.pending.delete(m.id)
        if (m.error) rej(new Error(m.error.message)); else res(m.result)
      } else if (m.method) for (const h of this.handlers) h(m)
    }
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    return new Promise((res, rej) => this.pending.set(id, { res, rej }))
  }
  async newPage(url, { width = 1440, height = 900, mobile = false, scale = 1, downloadDir = null } = {}) {
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true })
    const page = new Page(this, sessionId, targetId)
    await page.send('Page.enable'); await page.send('Runtime.enable'); await page.send('Log.enable')
    if (downloadDir) await this.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true })
    await page.viewport(width, height, mobile, scale)
    if (url) await page.goto(url)
    return page
  }
  async close() {
    try { await this.send('Browser.close') } catch { /* noop */ }
    await sleep(500)
    try { this.proc.kill() } catch { /* noop */ }
    try { fs.rmSync(this.profile, { recursive: true, force: true }) } catch { /* noop */ }
  }
}

class Page {
  constructor(b, sessionId, targetId) {
    this.b = b; this.sessionId = sessionId; this.targetId = targetId
    this.errors = []; this.logs = []
    b.handlers.push((m) => {
      if (m.sessionId !== sessionId) return
      if (m.method === 'Runtime.exceptionThrown') this.errors.push('例外：' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text))
      if (m.method === 'Runtime.consoleAPICalled') {
        const txt = m.params.args.map((a) => a.value ?? a.description ?? '').join(' ')
        if (m.params.type === 'error') this.errors.push('console.error：' + txt); else this.logs.push(`${m.params.type}：${txt}`)
      }
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') this.errors.push('ログ：' + m.params.entry.text + ' ' + (m.params.entry.url || ''))
      if (m.method === 'Page.javascriptDialogOpening') this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {})
    })
  }
  send(method, params = {}) { return this.b.send(method, params, this.sessionId) }
  async viewport(width, height, mobile = false, scale = 1) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile })
    if (mobile) await this.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' })
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: mobile })
  }
  async goto(url) { await this.send('Page.navigate', { url }); await this.waitFor('document.readyState === "complete"', 30000) }
  async eval(expr, awaitPromise = true) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise, returnByValue: true })
    if (r.exceptionDetails) throw new Error('ページの中で失敗：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text))
    return r.result.value
  }
  async waitFor(expr, timeout = 20000) {
    const t0 = Date.now()
    while (Date.now() - t0 < timeout) {
      try { if (await this.eval(`!!(${expr})`)) return true } catch { /* まだ */ }
      await sleep(150)
    }
    throw new Error('待ちきれませんでした：' + expr)
  }
  async shot(file, full = true) {
    let clip
    if (full) {
      const m = await this.send('Page.getLayoutMetrics')
      const w = Math.ceil(m.cssContentSize.width), h = Math.min(Math.ceil(m.cssContentSize.height), 12000)
      clip = { x: 0, y: 0, width: w, height: h, scale: 1 }
    }
    const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full, ...(clip ? { clip } : {}) })
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'))
  }
  async setFiles(selector, files) {
    const { root } = await this.send('DOM.getDocument', { depth: -1 })
    const { nodeId } = await this.send('DOM.querySelector', { nodeId: root.nodeId, selector })
    if (!nodeId) throw new Error('ファイルの入力欄が見つかりません：' + selector)
    await this.send('DOM.setFileInputFiles', { nodeId, files })
  }
}
