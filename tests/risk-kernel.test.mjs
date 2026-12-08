import test from 'node:test'
import assert from 'node:assert/strict'
import { portfolioRisk } from '../packages/d01-quant/quant/risk.js'

test('risk kernel blocks account heat above the limit', () => {
  const view = portfolioRisk({
    equity: 100,
    positions: [{ key: 'BTCUSDT', side: 'long', entry: 100, stop: 90, qty: 1, price: 100 }],
    config: { risk: { maxHeatPct: 5 } },
  })
  assert.equal(view.ok, false)
  assert.match(view.reasons[0], /止损热/)
})

test('risk kernel passes a small uncrowded book and scales near the heat limit', () => {
  const ok = portfolioRisk({
    equity: 1000,
    positions: [{ key: 'ETHUSDT', side: 'long', entry: 100, stop: 98, qty: 1, price: 100 }],
    config: { risk: { maxHeatPct: 5 } },
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.scale, 1)
  const warm = portfolioRisk({
    equity: 100,
    positions: [{ key: 'ETHUSDT', side: 'long', entry: 100, stop: 96, qty: 1, price: 100 }],
    config: { risk: { maxHeatPct: 5 } },
  })
  assert.equal(warm.scale, 0.5)
})

test('overlapping same-factor and correlated positions consume candidate budget once', async () => {
  const { correlations, entryRoom } = await import('../packages/d01-quant/quant/risk.js')
  const series = Array.from({ length: 30 }, (_, i) => [i, Math.sin(i)])
  const rows = ['A', 'B'].map(key => ({ key, hourlyReturns: series, dataQuality: 'live' }))
  const matrix = correlations(rows)
  assert.ok(matrix.A.B > 0.999)
  const held = [{ key: 'A', market: 'us', side: 'long', qty: 1, entry: 100, stop: 75 }]
  const candidate = { key: 'B', market: 'crypto', direction: 'long', price: 100, stopDistance: 5 }
  assert.equal(entryRoom(1000, held, candidate, {}, matrix), 15)
  assert.equal(entryRoom(1000, held, { ...candidate, market: 'us' }), 15)
  assert.equal(entryRoom(1000, held, { ...candidate, direction: 'short' }, {}, matrix), 40)
  assert.deepEqual(correlations([rows[0], { ...rows[1], hourlyReturns: series.slice(0, 23) }]), {})
})

test('unknown equity, stop or risk limits block additional exposure', () => {
  const position = { key: 'test', side: 'long', entry: 100, lastPrice: 120, stop: 108, qty: 1, notional: 100 }
  for (const equity of [null, 0, -1, Infinity]) assert.equal(portfolioRisk({ equity }).ok, false)
  assert.equal(portfolioRisk({ equity: 1000, positions: [{ ...position, stop: null }] }).ok, false)
  assert.equal(portfolioRisk({ equity: 1000, config: { risk: { maxHeatPct: 'unknown' } } }).ok, false)
  const book = portfolioRisk({ equity: 1000, positions: [position] })
  assert.equal(book.notional, 120)
  assert.equal(book.heat, 12)
})
