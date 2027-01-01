/**
 * Regression tests for the round-trip cost breakdown recorded on paper trades
 * (spec 21.4). The `costs` field is additive audit data: it must never change
 * the book maths (equity / pnl / fills), only expose the fee + slippage +
 * funding components that were previously lumped together or dropped at close.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-paper-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const paper = await import('../packages/d01-quant/quant/paper.js')

function openLong() {
  paper.resetState(100000)
  const state = paper.loadState()
  const { state: next } = paper.step(state, [{
    key: 'BTCUSDT',
    label: 'BTC/USDT',
    price: 100,
    high: 101,
    low: 99,
    atr: 2,
    regime: 'bull',
    conviction: 1,
    strategyIds: ['trend', 'breakout'],
    direction: 'long',
    stop: 95,
    target1: 110,
    target2: 120,
    stopDistance: 5,
    fundingApr: 0,
  }], { ts: 1_000_000 })
  return next
}

test('closed trade records an additive round-trip cost breakdown', () => {
  const state = openLong()
  assert.equal(Object.keys(state.positions).length, 1)
  const trade = paper.closeInstrument(state, 'BTCUSDT', 108, 'manual', { ts: 2_000_000 })
  assert.ok(trade, 'expected a closed trade')
  assert.ok(trade.costs, 'expected a costs breakdown on the trade')

  // long 200 @ 100 -> 108, fee 4bps + slippage 2bps each side, no funding.
  const c = trade.costs
  const near = (a, b) => Math.abs(a - b) < 0.01
  assert.ok(near(c.entryFee, 8), `entryFee ${c.entryFee}`)
  assert.ok(near(c.entrySlippage, 4), `entrySlippage ${c.entrySlippage}`)
  assert.ok(near(c.exitFee, 8.64), `exitFee ${c.exitFee}`)
  assert.ok(near(c.exitSlippage, 4.32), `exitSlippage ${c.exitSlippage}`)
  assert.ok(near(c.funding, 0), `funding ${c.funding}`)
  assert.ok(near(c.totalFees, 24.96), `totalFees ${c.totalFees}`)
  assert.ok(near(c.totalCost, 24.96), `totalCost ${c.totalCost}`)

  // Book consistency: the pre-existing pnl excluded entry cost (charged at open),
  // so full round-trip net PnL = pnl - entryFee.
  const entryFee = 12 // 200 * 100 * (4+2)bps
  assert.ok(near(trade.pnl, 1587.04), `pnl ${trade.pnl}`)
  assert.ok(near(c.netPnL, trade.pnl - entryFee), `netPnL ${c.netPnL} vs pnl-entryFee`)
})

test('summarise aggregates the full cost picture (spec 21.4)', () => {
  const state = openLong()
  paper.closeInstrument(state, 'BTCUSDT', 108, 'manual', { ts: 2_000_000 })
  const summary = paper.summarise(state)
  assert.ok(summary.costs, 'expected aggregated costs')
  const near = (a, b) => Math.abs(a - b) < 0.01
  assert.ok(near(summary.costs.grossPnL, 1600), `grossPnL ${summary.costs.grossPnL}`)
  assert.ok(near(summary.costs.totalFees, 24.96), `totalFees ${summary.costs.totalFees}`)
  assert.ok(near(summary.costs.totalSlippage, 8.32), `totalSlippage ${summary.costs.totalSlippage}`)
  assert.ok(near(summary.costs.totalFunding, 0), `totalFunding ${summary.costs.totalFunding}`)
  assert.ok(near(summary.costs.netPnL, 1575.04), `netPnL ${summary.costs.netPnL}`)
  assert.ok(near(summary.costs.turnover, 41600), `turnover ${summary.costs.turnover}`)
  assert.ok(summary.costs.costRatioPct > 0, 'costRatioPct should be positive')
})

test('1.0.101: a 1h bar that started before entry cannot trigger stop/target on pre-entry prices; a post-entry bar still does', () => {
  const barBefore = { key: 'BTCUSDT', label: 'BTC/USDT', price: 100, high: 120, low: 90, open: 100, barStart: 500_000, atr: 2, regime: 'bull', conviction: 0, direction: null, stop: 95, target1: 110, stopDistance: 5 }
  let state = openLong()
  let r = paper.step(state, [barBefore], { ts: 1_100_000, trail: false })
  assert.equal(r.events.length, 0, 'pre-entry high/low must not close the position')
  assert.ok(r.state.positions.BTCUSDT)
  // Current mark itself through the stop still exits even inside the entry bar.
  state = openLong()
  r = paper.step(state, [{ ...barBefore, price: 94 }], { ts: 1_100_000, trail: false })
  assert.equal(r.events.length, 1); assert.equal(r.events[0].reason, 'stop')
  // A bar starting after entry may use its high/low: target hit intrabar.
  state = openLong()
  r = paper.step(state, [{ ...barBefore, high: 115, low: 99, barStart: 2_000_000 }], { ts: 2_100_000, trail: false })
  assert.equal(r.events.length, 1); assert.equal(r.events[0].reason, 'target')
  // And a post-entry low through stop exits at the stop.
  state = openLong()
  r = paper.step(state, [{ ...barBefore, high: 101, low: 94, barStart: 2_000_000 }], { ts: 2_100_000, trail: false })
  assert.equal(r.events.length, 1); assert.equal(r.events[0].reason, 'stop')
})

test('costs field does not change book equity', () => {
  const state = openLong()
  const equityAfterOpen = state.equity
  paper.closeInstrument(state, 'BTCUSDT', 108, 'manual', { ts: 2_000_000 })
  // 100000 - 12 entry cost + 1587.04 pnl = 101575.04
  const near = (a, b) => Math.abs(a - b) < 0.01
  assert.ok(near(state.equity, 101575.04), `equity ${state.equity}`)
  assert.ok(state.equity > equityAfterOpen, 'equity should increase on a winner')
})

test('strategy attribution survives open -> close', () => {
  const state = openLong()
  assert.deepEqual(state.positions.BTCUSDT.strategyIds, ['trend', 'breakout'])
  const trade = paper.closeInstrument(state, 'BTCUSDT', 110, 'manual', { ts: 1_010_000 })
  assert.deepEqual(trade.strategyIds, ['trend', 'breakout'])
})

test('paper limits use the decision quote and a locked down market retains a long', () => {
  const state = paper.resetState(1000)
  const update = { key: 'T', price: 100, low: 98, high: 101, conviction: 1, direction: 'long', stopDistance: 5, stop: 95, target1: 110 }
  for (const constraint of [{ limitPrice: 99 }, { lockedLimitUp: true }, { suspended: true }]) {
    paper.step(state, [{ ...update, ...constraint }])
    assert.deepEqual(state.positions, {})
  }
  paper.step(state, [{ ...update, limitPrice: 100 }], { fees: { takerBps: 10, slippageBps: 2 } })
  paper.step(state, [{ ...update, low: 90, lockedLimitDown: true }])
  const qty = state.positions.T.qty
  const trade = paper.closeInstrument(state, 'T', 100, 'manual', { fees: { takerBps: 2, slippageBps: 0 } })
  assert.equal(trade.costs.entryFee, Number((qty * 0.1).toFixed(2)))
  assert.equal(trade.costs.fundingKind, 'unknown')
})

test('initialize manual capital only on a book without exposure or realised history', () => {
  const book = paper.resetState(100000)
  const plan = { source: 'manual', equity: 1000 }
  assert.equal(paper.canInitializeCapital(book, plan), true)
  assert.equal(paper.canInitializeCapital({ ...book, positions: { BTC: { qty: 1 } } }, plan), false)
  assert.equal(paper.canInitializeCapital({ ...book, trades: [{ pnl: 0 }] }, plan), false)
  assert.equal(paper.canInitializeCapital({ ...book, orderCheckpoints: { pending: { qty: 0 } } }, plan), false)
})

test('a gap through a protective stop fills at the worse opening price', () => {
  const state = openLong()
  const { events } = paper.step(state, [{ key: 'BTCUSDT', price: 92, open: 90, low: 89, high: 94 }], { trail: false })
  assert.equal(events[0].exit, 90)
})
