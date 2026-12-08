import { test } from 'node:test'
import assert from 'node:assert/strict'
const { diffPositions } = await import('../packages/d01-quant/quant/reconcile.js')

test('empty paper and empty venue agree', () => {
  assert.equal(diffPositions({}, []).ok, true)
})

test('a live-only position is extra and blocks', () => {
  const diff = diffPositions({}, [{ key: 'BTCUSDT', side: 'long' }])
  assert.equal(diff.ok, false)
  assert.equal(diff.extra.length, 1)
})

test('a paper-only position is missing and blocks', () => {
  const diff = diffPositions({ BTCUSDT: { side: 'long' } }, [])
  assert.equal(diff.ok, false)
  assert.equal(diff.missing.length, 1)
})

test('opposite sides are flagged', () => {
  const diff = diffPositions({ BTCUSDT: { side: 'long' } }, [{ key: 'BTCUSDT', side: 'short' }])
  assert.equal(diff.ok, false)
  assert.equal(diff.flipped.length, 1)
})

test('matching side and key agree', () => {
  assert.equal(diffPositions({ BTCUSDT: { side: 'long', qty: 2 } }, [{ key: 'BTCUSDT', side: 'long', baseQty: 2 }]).ok, true)
})

test('missing or corrupt quantity and unidentified remote rows block reconciliation', () => {
  for (const qty of [undefined, null, NaN, Infinity, -1, 0]) {
    assert.equal(diffPositions({ BTCUSDT: { side: 'long', qty } }, [{ key: 'BTCUSDT', side: 'long', baseQty: 1 }]).ok, false)
  }
  assert.equal(diffPositions({}, [{ amt: 1 }]).ok, false)
})
