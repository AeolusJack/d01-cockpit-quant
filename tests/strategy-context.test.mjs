import test from 'node:test'
import assert from 'node:assert/strict'
import { combine } from '../packages/d01-quant/quant/strategies.js'

const base = {
  regime: { id: 'trendUp' },
  features: { price: 100, ret24: 2, atr: 1, ema20: 99, ema50: 98, rsi: 55, slope: 0.2, adx: 30, atrPct: 1, atrPctile: 60, donchian: { high: 110, low: 90 } },
  candles: [[1, 99, 101, 98, 100, 100], [2, 100, 102, 99, 101, 120]],
  chan: null,
}

test('capital follow agrees only when flow and price are both positive', () => {
  const ctx = { ...base, market: { flow: { score: 0.5, breadth: 0.6, side: '多头主导' } } }
  const out = combine(ctx, { disabled: ['trend', 'breakout', 'reversion', 'shock', 'funding', 'event', 'chan'], weights: {} })
  const row = out.contributions.find(item => item.id === 'capital')
  assert.ok(row, 'capital contribution exists')
  assert.equal(row.direction, 1)
  assert.ok(out.net > 0)
})

test('anti-quant buys the stop-run reclaim when longs are crowded', () => {
  const ctx = {
    ...base,
    features: { ...base.features, ret24: -2 },
    extras: { longRatio: 0.82, fundingApr: 80, pricePct: -2 },
    candles: [[1, 99, 101, 98, 100, 100], [2, 100, 101, 94, 99, 100]],
  }
  const out = combine(ctx, { disabled: ['trend', 'breakout', 'reversion', 'shock', 'funding', 'event', 'chan', 'capital'], weights: {} })
  const row = out.contributions.find(item => item.id === 'antiQuant')
  assert.ok(row, 'antiQuant contribution exists')
  assert.equal(row.direction, 1)
  assert.equal(row.reason, 'longStopHuntReclaim')
})
