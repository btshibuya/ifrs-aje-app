// 保存：会社・会社×年度・原資料（申告書PDF・連結仕訳のExcel）・変更履歴（Python 版 notekit/store.py を移したもの）
//
// 単一HTML版では、データはこのブラウザの中（IndexedDB）に保存する。
//   - 画面の動きは Python 版と同じにするため、まずメモリーに持ち、変更のたびに IndexedDB に書き込む
//   - 原資料は SHA-256（ハッシュ値）を名前にして保存し、取込み後に書き換えられていないか確かめられる
//   - ブラウザの閲覧データを消すと消えるため、「バックアップの書き出し・読み込み」を必ず使う（backup.js）
// 試験（Node）ではメモリーだけで動く（IndexedDB を使わない）。
import { newGroup } from '../engine/models.js'
import { sha256Hex } from './sha256.js'

const DB_NAME = 'BT_TaxEffectTool_v1'
const clone = (o) => (o === undefined || o === null ? o : JSON.parse(JSON.stringify(o)))
const nowIso = () => {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export class Store {
  constructor({ persist = false, defaultGroup = newGroup } = {}) {
    this.defaultGroup = defaultGroup
    this.kv = {}
    this.cy = {}            // code → year → data
    this.cyUpdated = {}
    this.docsById = {}      // id → {id, code, year, filename, sha256, size, kind, uploaded_at, extraction}
    this.files = {}         // sha256 → Uint8Array
    this.auditRows = []     // {id, at, who, target, action, before, after}
    this.nextDocId = 1
    this.nextAuditId = 1
    this.persist = persist
    this.db = null
    this.listeners = []
  }

  // ---- IndexedDB -----------------------------------------------------------
  async open() {
    if (!this.persist || typeof indexedDB === 'undefined') return
    this.db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        for (const s of ['kv', 'cy', 'docs', 'files', 'audit']) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s)
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error || new Error('ブラウザの保存場所（IndexedDB）を開けませんでした'))
    })
    const all = async (name) => new Promise((resolve, reject) => {
      const out = []
      const tx = this.db.transaction(name, 'readonly')
      const req = tx.objectStore(name).openCursor()
      req.onsuccess = () => { const c = req.result; if (c) { out.push([c.key, c.value]); c.continue() } else resolve(out) }
      req.onerror = () => reject(req.error)
    })
    for (const [k, v] of await all('kv')) this.kv[k] = v
    for (const [k, v] of await all('cy')) {
      const [code, year] = String(k).split('\u0001')
      ;(this.cy[code] ||= {})[year] = v.data
      ;(this.cyUpdated[code] ||= {})[year] = v.updated_at
    }
    for (const [, v] of await all('docs')) { this.docsById[v.id] = v; this.nextDocId = Math.max(this.nextDocId, v.id + 1) }
    for (const [k, v] of await all('files')) this.files[k] = v instanceof Uint8Array ? v : new Uint8Array(v)
    const au = await all('audit')
    this.auditRows = au.map(([, v]) => v).sort((a, b) => a.id - b.id)
    for (const a of this.auditRows) this.nextAuditId = Math.max(this.nextAuditId, a.id + 1)
  }

  _put(store, key, value) {
    if (!this.db) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, 'readwrite')
      tx.objectStore(store).put(value, key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error || new Error('保存に失敗しました'))
      tx.onabort = () => reject(tx.error || new Error('保存に失敗しました（ブラウザの保存容量が足りない可能性があります）'))
    })
  }
  _del(store, key) {
    if (!this.db) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, 'readwrite')
      tx.objectStore(store).delete(key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  }
  _clear(store) {
    if (!this.db) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, 'readwrite')
      tx.objectStore(store).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  }
  _changed() { for (const f of this.listeners) { try { f() } catch { /* noop */ } } }

  // ---- 共通 --------------------------------------------------------------
  async log(target, action, before, after, who = '') {
    const row = { id: this.nextAuditId++, at: nowIso(), who, target, action,
      before: before === null || before === undefined ? null : JSON.stringify(before),
      after: after === null || after === undefined ? null : JSON.stringify(after) }
    this.auditRows.push(row)
    // 変更履歴は新しい 3,000件まで（ブラウザの保存容量を使いすぎないように）
    if (this.auditRows.length > 3000) {
      const drop = this.auditRows.splice(0, this.auditRows.length - 3000)
      for (const d of drop) await this._del('audit', d.id)
    }
    await this._put('audit', row.id, row)
  }

  getKv(key, def = null) { return key in this.kv ? clone(this.kv[key]) : def }
  async setKv(key, value, who = '') {
    const before = this.getKv(key)
    this.kv[key] = clone(value)
    await this._put('kv', key, this.kv[key])
    await this.log(key, 'update', before, value, who)
    this._changed()
  }

  // ---- グループ・会社 ------------------------------------------------------
  group() { return { ...this.defaultGroup(), ...(this.getKv('group') || {}) } }
  companies() { return this.getKv('companies', []) }

  // ---- 会社×年度 ---------------------------------------------------------
  getCy(code, year) { return clone(((this.cy[code] || {})[year]) ?? null) }
  async setCy(code, year, data, who = '', action = 'update') {
    const before = this.getCy(code, year)
    ;(this.cy[code] ||= {})[year] = clone(data)
    ;(this.cyUpdated[code] ||= {})[year] = nowIso()
    await this._put('cy', `${code}\u0001${year}`, { data: this.cy[code][year], updated_at: this.cyUpdated[code][year] })
    await this.log(`cy:${code}:${year}`, action, before, data, who)
    this._changed()
  }
  async deleteCy(code) {
    for (const y of Object.keys(this.cy[code] || {})) await this._del('cy', `${code}\u0001${y}`)
    delete this.cy[code]
    delete this.cyUpdated[code]
    this._changed()
  }
  allCy() { return clone(this.cy) }

  /** 計算に渡す全データ */
  state() {
    return { group: this.group(), companies: this.companies(), cy: this.allCy(),
      journals: (this.getKv('journals') || {}).lines || [],
      consol_items: this.getKv('consol_items') || { unrealized: [], retained: [] } }
  }

  // ---- 元資料 -------------------------------------------------------------
  async addDoc(code, year, filename, data, kind, extraction) {
    const sha = await sha256Hex(data)
    this.files[sha] = data
    await this._put('files', sha, data)
    const id = this.nextDocId++
    const d = { id, code, year, filename, sha256: sha, size: data.length, kind, uploaded_at: nowIso(), extraction: extraction ? clone(extraction) : null }
    this.docsById[id] = d
    await this._put('docs', id, d)
    await this.log(`doc:${id}`, 'upload', null, { code, year, filename, sha256: sha })
    this._changed()
    return id
  }
  doc(id) { const d = this.docsById[Number(id)]; return d ? clone(d) : null }
  docBytes(id) { const d = this.docsById[Number(id)]; return d ? this.files[d.sha256] : null }
  async verifyDoc(id) {
    const d = this.docsById[Number(id)]
    const b = d ? this.files[d.sha256] : null
    const actual = b ? await sha256Hex(b) : null
    return { stored: d ? d.sha256 : null, actual, ok: !!d && actual === d.sha256 }
  }
  async remapDocYears(mapping, archKeys = {}) {
    for (const d of Object.values(this.docsById)) {
      let ny = mapping[d.year]
      if (!ny) continue
      if (ny === 'arch') ny = archKeys[d.code] || 'arch:old'
      d.year = ny
      await this._put('docs', d.id, d)
    }
    this._changed()
  }
  cyYears(code) { return Object.keys(this.cy[code] || {}).sort() }
  docs(code = null) {
    return Object.values(this.docsById).filter((d) => !code || d.code === code).sort((a, b) => a.id - b.id)
      .map(({ extraction, ...rest }) => clone(rest))
  }
  audit(targetPrefix = null, limit = 200) {
    return this.auditRows.filter((r) => !targetPrefix || r.target.startsWith(targetPrefix)).slice(-limit).reverse().map(clone)
  }
  async reset() {
    // 文書の番号は使い回さない（Python 版の SQLite の AUTOINCREMENT と同じ。画面に残った控えと取り違えないように）
    this.kv = {}; this.cy = {}; this.cyUpdated = {}; this.docsById = {}; this.files = {}; this.auditRows = []
    for (const s of ['kv', 'cy', 'docs', 'files', 'audit']) await this._clear(s)
    this._changed()
  }

  // ---- バックアップ（書き出し・読み込み） ---------------------------------------
  dumpAll() {
    return { kv: clone(this.kv), cy: clone(this.cy), cyUpdated: clone(this.cyUpdated), docs: clone(Object.values(this.docsById)),
      files: this.files, audit: clone(this.auditRows) }
  }
  async loadAll(d) {
    const kv = d.kv || {}, cy = d.cy || {}, cyUpdated = d.cyUpdated || {}, docs = d.docs || [], files = d.files || {}, audit = d.audit || []
    if (this.db) {
      // 5つの保存場所を1回の書き込みで入れ替える（容量不足などで失敗したら、何も変わらない）
      await new Promise((resolve, reject) => {
        const names = ['kv', 'cy', 'docs', 'files', 'audit']
        const tx = this.db.transaction(names, 'readwrite')
        const st = Object.fromEntries(names.map((n) => [n, tx.objectStore(n)]))
        for (const n of names) st[n].clear()
        for (const [k, v] of Object.entries(kv)) st.kv.put(v, k)
        for (const [code, ys] of Object.entries(cy)) for (const [y, v] of Object.entries(ys)) st.cy.put({ data: v, updated_at: (cyUpdated[code] || {})[y] || nowIso() }, `${code}\u0001${y}`)
        for (const doc of docs) st.docs.put(doc, doc.id)
        for (const [k, v] of Object.entries(files)) st.files.put(v, k)
        for (const a of audit) st.audit.put(a, a.id)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error || new Error('バックアップの読み込みに失敗しました'))
        tx.onabort = () => reject(tx.error || new Error('バックアップの読み込みに失敗しました（ブラウザの保存容量が足りない可能性があります）。データは元のままです'))
      })
    }
    this.kv = kv; this.cy = cy; this.cyUpdated = cyUpdated; this.docsById = {}; this.files = files; this.auditRows = audit
    for (const doc of docs) { this.docsById[doc.id] = doc; this.nextDocId = Math.max(this.nextDocId, doc.id + 1) }
    for (const a of audit) this.nextAuditId = Math.max(this.nextAuditId, a.id + 1)
    this._changed()
  }
}
