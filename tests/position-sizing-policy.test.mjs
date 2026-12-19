import test from 'node:test'
import assert from 'node:assert/strict'
import { PERP_DEFAULTS, recommendedPositionPct, sizeEntry } from '../packages/d01-quant/quant/portfolio.js'
import { performanceFromTrades, loadLiquidityMap } from '../packages/d01-quant/quant/sizing-policy.js'

const perp = { ...PERP_DEFAULTS, maxSymbolPct: 0.2, maxGrossPct: 1.5, minNotional: 25 }

test('auto sizing: 6 U book recommended ~15%, but the fixed single-position minimum ratio (20%) raises target to 1.2U (not dust)', () => {
  const rec = recommendedPositionPct({ equity: 6, liquidityUsd: 50e6 })
  assert.equal(rec.pct, 0.15)
  assert.deepEqual(rec.band, [0.05, 0.3])
  const plan = sizeEntry({ equity: 6, price: 100, stopDistance: 20, leverage: 10, perp, positionMode: 'auto', liquidityUsd: 50e6, performance: null })
  assert.ok(plan.qty > 0)
  assert.equal(plan.notional, 1.2)
  assert.ok(plan.notional >= 0.5, `expected a meaningful notional, got ${plan.notional}`)
  assert.equal(plan.positionPolicy.mode, 'auto')
  assert.equal(plan.positionPolicy.requestedPct, 0.15)
  assert.equal(plan.positionPolicy.targetNotional, 1.2)
  assert.equal(plan.positionPolicy.minSinglePositionPct, 0.2)
})

test('manual dial: 15% of 6 U is raised to fixed min 20% = 1.2U (margin 0.12U, not 0.09U); 40% is allowed and bigger', () => {
  const a = sizeEntry({ equity: 6, price: 100, stopDistance: 20, leverage: 10, perp, positionMode: 'manual', singlePositionPct: 0.15, liquidityUsd: 50e6 })
  assert.equal(a.notional, 1.2)
  assert.equal(a.margin, 0.12)
  assert.equal(a.positionPolicy.mode, 'manual')
  const b = sizeEntry({ equity: 6, price: 100, stopDistance: 20, leverage: 10, perp, positionMode: 'manual', singlePositionPct: 0.40, liquidityUsd: 50e6 })
  assert.equal(b.notional, 2.4)
  assert.ok(b.notional > a.notional)
})

test('liquidity-aware: large book skips a thin symbol instead of pushing size through it; liquid symbol is capped by 24h volume participation', () => {
  const thin = sizeEntry({ equity: 100000, price: 100, stopDistance: 20, leverage: 10, perp, positionMode: 'auto', liquidityUsd: 3e6 })
  assert.equal(thin.qty, 0)
  assert.equal(thin.reason, 'liquidity-too-low')
  assert.equal(thin.liquidityCapUsd, 1500)
  const huge = sizeEntry({ equity: 10e6, price: 100, stopDistance: 20, leverage: 10, perp, positionMode: 'auto', liquidityUsd: 3e9 })
  assert.ok(huge.qty > 0)
  assert.ok(huge.notional <= huge.positionPolicy.liquidityCapUsd + 0.01)
  assert.ok(huge.notional < 10e6 * 0.10, 'liquidity participation cap must bind before the 10% target for a huge book')
})

test('track record shifts auto recommendation within the widened band; small/negative samples are discounted', () => {
  const base = recommendedPositionPct({ equity: 1000, liquidityUsd: 50e6, performance: null }).pct
  const good = recommendedPositionPct({ equity: 1000, liquidityUsd: 50e6, performance: { n: 12, winRate: 0.6 } }).pct
  const bad = recommendedPositionPct({ equity: 1000, liquidityUsd: 50e6, performance: { n: 12, winRate: 0.3 } }).pct
  assert.equal(base, 0.08)
  assert.equal(good, 0.092)
  assert.equal(bad, 0.05)
  const few = recommendedPositionPct({ equity: 1000, liquidityUsd: 50e6, performance: { n: 2, winRate: 1 } }).pct
  assert.equal(few, 0.068)
  const perf = performanceFromTrades([
    { key: 'BTCUSDT', reason: 'manual-close', pnl: 1 }, { key: 'BTCUSDT', reason: 'risk-derisk', pnl: 5 },
    { key: 'BTCUSDT', reason: 'stop', pnl: -0.5 }, { key: 'ETHUSDT', reason: 'risk-lock', pnl: 2 },
  ])
  assert.deepEqual(perf.BTCUSDT, { n: 2, wins: 1, pnl: 0.5, winRate: 0.5 })
  assert.equal(perf.ETHUSDT, undefined, 'partial risk closes are not wins/losses')
})

test('ultra-small book still has a floor; all-in / zero-stop / dust inputs are rejected', () => {
  const tiny = sizeEntry({ equity: 2, price: 100, stopDistance: 20, leverage: 10, perp, positionMode: 'auto', liquidityUsd: 50e6 })
  assert.ok(tiny.qty > 0)
  assert.ok(tiny.notional >= 0.25)
  assert.equal(sizeEntry({ equity: 6, price: 100, stopDistance: 0, leverage: 10, perp, positionMode: 'auto' }).qty, 0)
  assert.equal(sizeEntry({ equity: 0, price: 100, stopDistance: 20, leverage: 10, perp, positionMode: 'auto' }).qty, 0)
  assert.equal(loadLiquidityMap().BTCUSDT > 1e9, true, 'universe 24h USD liquidity is loaded for real symbols')
})
