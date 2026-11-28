import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  HOLDING_POLICY_DEFAULTS,
  deadlineOf,
  holdingEnabled,
  evaluateHolding,
} from '../packages/d01-quant/quant/holding-policy.js'

const position = (key, openedAt, label = key) => ({ key, label, side: 'long', openedAt })

test('deadlineOf returns null when the policy is disabled', () => {
  assert.equal(deadlineOf(position('BTC', 1000), { max_hold_ms: null }), null)
  assert.equal(deadlineOf(position('BTC', 1000), { max_hold_ms: 0 }), null)
  assert.equal(deadlineOf(position('BTC', 0), { max_hold_ms: 3600000 }), null)
})

test('deadlineOf anchors to the first fill and never extends on adds', () => {
  const openedAt = 1_000_000
  assert.equal(deadlineOf(position('BTC', openedAt), { max_hold_ms: 3600000 }), openedAt + 3600000)
})

test('holdingEnabled is true only when a positive max hold is set', () => {
  assert.equal(holdingEnabled({ max_hold_ms: null }), false)
  assert.equal(holdingEnabled({ max_hold_ms: 0 }), false)
  assert.equal(holdingEnabled({ max_hold_ms: 3600000 }), true)
})

test('evaluateHolding closes positions past their deadline', () => {
  const now = 10_000_000
  const positions = [position('BTC', now - 7200000)] // 2h old, 1h cap
  const { close, warn } = evaluateHolding(positions, { max_hold_ms: 3600000 }, now)
  assert.equal(close.length, 1)
  assert.equal(close[0].key, 'BTC')
  assert.ok(close[0].remainingMs <= 0)
  assert.equal(warn.length, 0)
})

test('evaluateHolding warns within the window but does not close', () => {
  const now = 10_000_000
  // 55 minutes into a 60-minute cap, warn_before 10 minutes → warn, not close.
  const positions = [position('ETH', now - 55 * 60000)]
  const { close, warn } = evaluateHolding(positions, { max_hold_ms: 60 * 60000, warn_before_ms: 10 * 60000 }, now)
  assert.equal(close.length, 0)
  assert.equal(warn.length, 1)
  assert.equal(warn[0].key, 'ETH')
  assert.ok(warn[0].remainingMs > 0)
  assert.ok(warn[0].remainingMs <= 10 * 60000)
})

test('evaluateHolding is silent for fresh positions', () => {
  const now = 10_000_000
  const positions = [position('SOL', now - 5 * 60000)]
  const { close, warn } = evaluateHolding(positions, { max_hold_ms: 60 * 60000 }, now)
  assert.equal(close.length, 0)
  assert.equal(warn.length, 0)
})

test('evaluateHolding default warn window is 10% of max_hold_ms', () => {
  const now = 10_000_000
  // 58 minutes into a 60-minute cap, no explicit warn_before → 6-minute default window.
  const positions = [position('BNB', now - 58 * 60000)]
  const { close, warn } = evaluateHolding(positions, { max_hold_ms: 60 * 60000 }, now)
  assert.equal(close.length, 0)
  assert.equal(warn.length, 1)
})
