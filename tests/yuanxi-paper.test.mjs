/**
 * A model target of zero (or a stale primary signal) must flatten the position
 * without opening the opposite side. `closeOnly` is the only paper.step change
 * this integration adds; this test pins its behaviour and ordering.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-yuanxi-paper-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const paper = await import('../packages/d01-quant/quant/paper.js')

function update(overrides = {}) {
  return {
    key: 'BTCUSDT',
    label: 'BTC',
    market: 'crypto',
    price: 100,
    high: 101,
    low: 99,
    atr: 2,
    regime: 'trendUp',
    conviction: 0.8,
    direction: 'long',
    stop: 95,
    target1: 110,
    target2: 120,
    stopDistance: 5,
    fundingApr: 0,
    dataQuality: 'live',
    ...overrides,
  }
}

function openLong() {
  paper.resetState(100000)
  const state = paper.loadState()
  const { state: next } = paper.step(state, [update()], { ts: 1_000_000 })
  assert.ok(next.positions.BTCUSDT, 'setup: expected an open position')
  return next
}

test('closeOnly flattens at the mark and does not reverse the position', () => {
  const state = openLong()
  const { state: next, events } = paper.step(state, [update({
    price: 102,
    high: 102,
    low: 101,
    direction: null,
    conviction: 0,
    closeOnly: true,
    closeReason: 'model-flat',
  })], { ts: 2_000_000 })
  assert.equal(Object.keys(next.positions).length, 0)
  assert.equal(next.trades.length, 1)
  assert.equal(next.trades[0].reason, 'model-flat')
  assert.equal(next.trades[0].exit, 102)
  assert.equal(events.length, 1)
  assert.equal(events[0].reason, 'model-flat')
})

test('closeOnly is a no-op when there is no position', () => {
  paper.resetState(100000)
  const state = paper.loadState()
  const { state: next } = paper.step(state, [update({ closeOnly: true, closeReason: 'model-unavailable', direction: null, conviction: 0 })], { ts: 1_000_000 })
  assert.equal(Object.keys(next.positions).length, 0)
  assert.equal(next.trades.length, 0)
  assert.equal(next.equity, 100000)
})

test('stop/target still take priority over closeOnly inside the same bar', () => {
  const state = openLong()
  const { state: next } = paper.step(state, [update({
    price: 94,
    high: 102,
    low: 94,
    direction: null,
    conviction: 0,
    closeOnly: true,
    closeReason: 'model-flat',
  })], { ts: 2_000_000 })
  assert.equal(Object.keys(next.positions).length, 0)
  assert.equal(next.trades[0].reason, 'stop')
  assert.equal(next.trades[0].exit, 95)
})

test('a closeOnly update never opens a fresh position even if it carries a direction', () => {
  paper.resetState(100000)
  const state = paper.loadState()
  const { state: next } = paper.step(state, [update({ direction: 'long', closeOnly: true, closeReason: 'model-flat' })], { ts: 1_000_000 })
  assert.equal(Object.keys(next.positions).length, 0)
  assert.equal(next.trades.length, 0)
})
