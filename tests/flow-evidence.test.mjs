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

test('spot fallback cannot populate perp CVD and sparse windows stay unknown', async () => {
  const { flowWindows } = await import('../packages/d01-quant/quant/bars.js')
  const hour = 3600000
  const spot = Array.from({ length: 4 }, (_,i) => [i*hour,1,1,1,1,1,{ source:'binance-spot', quote:8, buy:2 }])
  const rows = flowWindows(spot, spot, 4*hour+5)
  assert.equal(rows[1].spot.cvd, -16)
  assert.equal(rows[1].perp, null)
  assert.equal(rows[2].spot, null)
})

test('funding uses the reported settlement interval, with stale and missing rates unknown', async () => {
  const { fundingEvidence } = await import('../packages/d01-quant/quant/bar-evidence.js')
  const h = 3600000
  const rows = [1, 5].map(n => ({ symbol: 'T', fundingTime: n*h, fundingRate: '0.001' }))
  assert.equal(fundingEvidence('T',rows,5*h).annualizedPct,219)
  assert.equal(fundingEvidence('T',rows,15*h),null)
  assert.equal(fundingEvidence('T',[rows[0], {...rows[1], fundingRate:null}],5*h),null)
})
