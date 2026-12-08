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

test('unknown coverage and negative turnover cannot become observed flow', () => {
  const view = flowView({ instruments: [
    { key: 'A', pct: -1, turnover: -200 },
    { key: 'B', pct: 3, turnover: 100 },
    { key: 'C', pct: ' ' },
  ] })
  assert.equal(view.bigMoney, 3)
  assert.equal(view.breadth, 0.5)
  const noVolume = flowView({ instruments: [{ key: 'A', pct: 1 }] })
  assert.equal(noVolume.evidence.find(row => row.id === 'turnover').kind, 'unavailable')
})

test('CVD rejects incomplete or impossible quote-volume pairs', async () => {
  const { hourlyFlow } = await import('../packages/d01-quant/quant/bars.js')
  const hour = 3600000
  for (const invalid of [{ quote: null }, { buy: 60 }, { buy: -1 }, { quote: Infinity }]) {
    const rows = Array.from({ length: 24 }, (_, i) => [i * hour, 1, 1, 1, 1, 1, { source: 'fixture', quote: 50, buy: 10 }])
    Object.assign(rows[5][6], invalid)
    assert.equal(hourlyFlow(rows, 24 * hour), null)
  }
})
