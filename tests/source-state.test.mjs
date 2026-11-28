/**
 * Circuit breaker + source-state classification (spec 15.4 / 15.5).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CIRCUIT_COOLDOWN_MS, CIRCUIT_THRESHOLD, createSourceState } from '../packages/market-radar/source-state.js'

test('fresh source is unknown until an event', () => {
  const state = createSourceState()
  assert.equal(state.stateOf('em').state, 'unknown')
  assert.equal(state.isOpen('em'), false)
})

test('success marks the source healthy', () => {
  const state = createSourceState()
  state.recordSuccess('em', 1000)
  assert.equal(state.stateOf('em', 1001).state, 'healthy')
})

test('failures below the threshold degrade, not trip', () => {
  const state = createSourceState()
  for (let i = 0; i < CIRCUIT_THRESHOLD - 1; i += 1) state.recordFailure('em', 1000 + i)
  assert.equal(state.stateOf('em', 2000).state, 'degraded')
  assert.equal(state.isOpen('em', 2000), false)
})

test('consecutive failures trip the breaker open', () => {
  const state = createSourceState()
  for (let i = 0; i < CIRCUIT_THRESHOLD; i += 1) state.recordFailure('em', 1000 + i)
  assert.equal(state.isOpen('em', 2000), true)
  assert.equal(state.stateOf('em', 2000).state, 'open')
})

test('breaker half-opens after the cooldown', () => {
  const state = createSourceState()
  for (let i = 0; i < CIRCUIT_THRESHOLD; i += 1) state.recordFailure('em', 1000 + i)
  // The breaker opens at the moment of the threshold-th failure (1004), so the
  // cooldown is measured from there, not from the first failure.
  const now = 1000 + CIRCUIT_THRESHOLD - 1 + CIRCUIT_COOLDOWN_MS + 1
  assert.equal(state.isOpen('em', now), false)
  assert.equal(state.stateOf('em', now).state, 'half-open')
})

test('a half-open probe that succeeds closes the breaker', () => {
  const state = createSourceState()
  for (let i = 0; i < CIRCUIT_THRESHOLD; i += 1) state.recordFailure('em', 1000 + i)
  const now = 1000 + CIRCUIT_THRESHOLD - 1 + CIRCUIT_COOLDOWN_MS + 1
  state.recordSuccess('em', now)
  assert.equal(state.isOpen('em', now), false)
  assert.equal(state.stateOf('em', now).state, 'healthy')
})

test('a half-open probe that fails re-opens the breaker', () => {
  const state = createSourceState()
  for (let i = 0; i < CIRCUIT_THRESHOLD; i += 1) state.recordFailure('em', 1000 + i)
  const now = 1000 + CIRCUIT_THRESHOLD - 1 + CIRCUIT_COOLDOWN_MS + 1
  state.recordFailure('em', now)
  assert.equal(state.isOpen('em', now), true)
  assert.equal(state.stateOf('em', now).state, 'open')
})

test('sources are tracked independently', () => {
  const state = createSourceState()
  for (let i = 0; i < CIRCUIT_THRESHOLD; i += 1) state.recordFailure('em', 1000 + i)
  state.recordSuccess('binance', 1000)
  assert.equal(state.stateOf('em', 2000).state, 'open')
  assert.equal(state.stateOf('binance', 2000).state, 'healthy')
  const snapshot = state.snapshot(2000)
  assert.equal(snapshot.length, 2)
  assert.deepEqual(new Set(snapshot.map(s => s.sourceId)), new Set(['em', 'binance']))
})
