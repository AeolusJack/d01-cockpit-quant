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
