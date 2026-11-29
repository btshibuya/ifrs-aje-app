// 別表五（一）の行の自動判定（Python 版 tests/test_engine.py の test_classify_row・test_classify_row_securities と同じ）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyRow } from '../src/engine/masters.js'

test('純資産の内訳・未納の税金は対象外、積立金の認容は将来加算', () => {
  assert.equal(classifyRow('利益準備金', 100).kind, 'exclude')
  assert.equal(classifyRow('圧縮積立金', 100).kind, 'exclude')
  assert.equal(classifyRow('圧縮積立金認容', -100).kind, 'taxable')
  assert.equal(classifyRow('賞与引当金', 100).note_item, '賞与引当金')
  assert.equal(classifyRow('未納法人税', -100).kind, 'exclude')
})

test('A18：その他有価証券評価差額金の行は対象外、投資有価証券（△）の行は純資産直入の将来加算一時差異', () => {
  assert.equal(classifyRow('その他有価証券評価差額金', 78_691_200).kind, 'exclude')
  const g = classifyRow('投資有価証券', -112_000_000)
  assert.deepEqual([g.kind, g.note_item, g.side], ['taxable', 'その他有価証券評価差額金', 'OCI'])
  assert.equal(classifyRow('その他有価証券', -100).side, 'OCI')
  // 期末がプラスの投資有価証券・評価損の行は、これまでどおり投資有価証券評価損（損益）
  for (const [label, amt] of [['投資有価証券', 100], ['投資有価証券評価損', 60_000_000], ['投資有価証券評価損', -100]]) {
    const r = classifyRow(label, amt)
    assert.deepEqual([r.note_item, r.side], [amt >= 0 ? '投資有価証券評価損' : 'その他', 'PL'], `${label} ${amt}`)
  }
})
