import test from 'node:test'
import assert from 'node:assert/strict'
import { flowView } from '../packages/d01-quant/quant/world/flow.js'

test('flow separates observed breadth from inferred turnover pressure', () => {
  const view = flowView({ instruments: [
    { key: 'BTCUSDT', label: 'BTC', pct: 2, quote: { turnover: 100 }, fundingApr: 10 },
    { key: 'ETHUSDT', label: 'ETH', pct: -1, quote: { turnover: 50 }, fundingApr: -4 },
    { key: 'SOLUSDT', label: 'SOL', pct: 0.5, quote: { turnover: 20 }, openInterest: 2000000 },
  ] })
  assert.equal(view.evidence[0].kind, 'observed')
  assert.equal(view.evidence[1].kind, 'inferred')
  assert.equal(view.fundingAvg, 3)
  assert.equal(view.openInterestCoverage, 1)
  assert.ok(view.confidence > 0.5 && view.confidence <= 0.95)
})
