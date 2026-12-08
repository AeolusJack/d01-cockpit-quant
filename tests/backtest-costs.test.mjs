import test from 'node:test'
import assert from 'node:assert/strict'
import { backtest, fundingCostPct } from '../packages/d01-quant/quant/backtest.js'

function candles(n = 320) {
  return Array.from({ length: n }, (_, i) => {
    const base = 100 + i * 0.05
    const wave = Math.sin(i / 6) * 0.8
    const open = base + wave
    return [open, open + 0.5, open - 0.5, base + Math.sin((i + 1) / 6) * 0.8, 1000 + i]
  })
}

test('funding is paid by longs and received by shorts', () => {
  assert.ok(fundingCostPct('long', 8, 8) < 0)
  assert.equal(fundingCostPct('short', 8, 8), -fundingCostPct('long', 8, 8))
  assert.equal(Math.abs(fundingCostPct('long', 8, 0)), 0)
})

test('backtest reports the funding assumption and window', () => {
  const result = backtest(candles(), { warmup: 120, startIndex: 260, fees: { fundingBps8h: 8 } })
  assert.equal(result.applied.fundingAware, true)
  assert.equal(result.bars, 60)
})
