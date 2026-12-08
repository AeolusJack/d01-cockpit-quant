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

test('degraded quotes cannot close or trail an existing position', () => {
  const state = fresh()
  paper.step(state, [update()])
  const before = structuredClone(state.positions)
  paper.step(state, [update({ price: 70, low: 70, dataQuality: 'degraded' })])
  assert.deepEqual(state.positions, before)
})

test('zero equity and nonpositive protective prices reject entry', () => {
  for (const [equity, stop] of [[0, 95], [10000, -1]]) {
    const state = fresh()
    state.equity = equity
    paper.step(state, [update({ stop })])
    assert.deepEqual(state.positions, {})
  }
})

test('shadow and unknown transform modes carry no entry direction', () => {
  for (const mode of ['shadow','invalid']) assert.equal(engine.entryDirection('long', mode), null)
  assert.equal(engine.entryDirection('long', 'reverse'), 'short')
})

test('a marked venue holding cannot be filled or mixed with new paper entries on mode switch', () => {
  const state = fresh()
  paper.step(state, [update()])
  state.positions.BTCUSDT.clientOrderId = 'fixture'
  const before = structuredClone(state.positions)
  paper.step(state, [update({ low: 88 }), update({ key: 'OTHER' })])
  assert.deepEqual(state.positions, before)
})

test('cached snapshot marks must still match the current venue and time', async () => {
  const { usableMark } = await import('../packages/d01-quant/quant/bar-evidence.js')
  const item = { dataQuality: 'live', price: 123, evidence: { source: 'binance-perp', barStart: 10000 } }
  assert.equal(usableMark(item, { live: true, venue: 'binance' }, 12000), true)
  assert.equal(usableMark(item, { live: true, venue: 'okx' }, 12000), true)
  assert.equal(usableMark({ ...item, evidence: { ...item.evidence, source: 'unknown' } }, { live: true, venue: 'okx' }, 12000), false)
  assert.equal(usableMark(item, { live: false }, 7210000), false)
})

test('a current mark loss reduces available sizing equity before processing the next symbol', () => {
  const state = fresh()
  state.equity = 100
  state.positions.HELD = { key:'HELD', entry:100, qty:2, side:'long', stop:45, lastPrice:100 }
  const updates = [update({ key:'NEW' }), update({ key:'HELD', price:50, low:50, high:50, direction:null })]
  assert.equal(paper.equityOf(state,{ HELD:50 }),0)
  paper.step(state,updates,{ trail:false })
  assert.equal(state.positions.NEW,undefined)
})
