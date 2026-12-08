/**
 * P0 regression: the world-model block-all flag must not be swallowed by the
 * per-symbol core gate Set, and reverse entries must mirror their exits.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-p0-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const paper = await import('../packages/d01-quant/quant/paper.js')
const engine = await import('../packages/d01-quant/quant/engine.js')

function fresh() {
  paper.resetState(100000)
  return paper.loadState()
}
const update = (over = {}) => ({
  key: 'BTCUSDT', label: 'BTC', price: 100, high: 101, low: 99,
  atr: 2, regime: 'bull', conviction: 1, direction: 'long',
  stop: 95, target1: 110, target2: 120, stopDistance: 5,
  strategyIds: ['trend'], ...over,
})

test('blockAll prevents every entry even when the core set is empty', () => {
  const state = fresh()
  const out = paper.step(state, [update()], { blockOpen: new Set(), blockAll: true })
  assert.equal(Object.keys(out.state.positions).length, 0)
})

test('an empty core Set alone does not block', () => {
  const state = fresh()
  const out = paper.step(state, [update()], { blockOpen: new Set(), blockAll: false })
  assert.equal(Object.keys(out.state.positions).length, 1)
})

test('a symbol Set still blocks only that symbol', () => {
  const state = fresh()
  const out = paper.step(state, [update()], { blockOpen: new Set(['BTCUSDT']) })
  assert.equal(Object.keys(out.state.positions).length, 0)
})

test('a long plan whose stop is above entry is rejected', () => {
  const state = fresh()
  const out = paper.step(state, [update({ stop: 105, target1: 110 })], {})
  assert.equal(Object.keys(out.state.positions).length, 0)
})

test('a short plan whose stop is below entry is rejected', () => {
  const state = fresh()
  const out = paper.step(state, [update({ direction: 'short', stop: 95, target1: 90 })], {})
  assert.equal(Object.keys(out.state.positions).length, 0)
})

test('reverse mirrors stop and both targets around the entry', () => {
  const plan = { entry: 100, stop: 95, target1: 110, target2: 120 }
  const short = engine.exitPlanFor(plan, 100, 'long', 'short')
  assert.equal(short.stopDistance, 5)
  assert.equal(short.stop, 105)
  assert.equal(short.target1, 90)
  assert.equal(short.target2, 80)
  const long = engine.exitPlanFor(plan, 100, 'long', 'long')
  assert.equal(long.stop, 95)
  assert.equal(long.target1, 110)
})

test('cached or degraded bars do not enter a new position', () => {
  const cached = fresh()
  const blocked = paper.step(cached, [update({ dataQuality: 'cached' })], {})
  assert.equal(Object.keys(blocked.state.positions).length, 0)
  const live = fresh()
  const allowed = paper.step(live, [update({ dataQuality: 'live' })], {})
  assert.equal(Object.keys(allowed.state.positions).length, 1)
})

test('shadow suppresses entries while valid marks can still stop an open position', () => {
  const state = fresh()
  const shadow = engine.entryDirection('long', 'shadow')
  assert.equal(shadow, null)
  paper.step(state, [update({ direction: shadow })])
  assert.deepEqual(state.positions, {})
  paper.step(state, [update()])
  paper.step(state, [update({ direction: shadow, low: 90, dataQuality: 'live' })])
  assert.deepEqual(state.positions, {})
})

test('degraded bars cannot manufacture an exit or move a live stop', () => {
  const state = fresh()
  paper.step(state, [update()])
  const before = structuredClone(state.positions)
  const proposals = []
  paper.step(state, [update({ low: 1, price: 111, dataQuality: 'cached' })], { proposals })
  assert.deepEqual(proposals, [])
  assert.deepEqual(state.positions, before)
})

test('invalid levels and unknown directions cannot open positions', () => {
  for (const fields of [{ stop: 0 }, { direction: 'short', stop: 110, target1: -1 }, { direction: 'sell', stop: 110, target1: 90 }]) {
    const state = fresh()
    paper.step(state, [update(fields)])
    assert.deepEqual(state.positions, {})
  }
})
