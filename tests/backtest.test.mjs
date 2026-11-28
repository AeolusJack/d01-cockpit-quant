import { test } from 'node:test'
import assert from 'node:assert/strict'
import { backtest } from '../packages/d01-quant/quant/backtest.js'

// A gently trending, mildly oscillating series: enough structure for the
// strategy to occasionally flip without being a monotonic line.
function candles(n = 240) {
  return Array.from({ length: n }, (_, i) => {
    const base = 100 + i * 0.05
    const wave = Math.sin(i / 6) * 0.6
    const open = base + wave
    const high = open + 0.35
    const low = open - 0.35
    const close = base + Math.sin((i + 1) / 6) * 0.6
    return [open, high, low, close, 1000 + i]
  })
}

test('normal 模式返回有效统计与 applied.transformMode=normal', () => {
  const result = backtest(candles(), { warmup: 120 })
  assert.equal(result.applied.transformMode, 'normal')
  assert.equal(typeof result.trades, 'number')
  assert.ok(Number.isFinite(result.totalPnlPct))
})

test('reverse 模式回填 applied.transformMode=reverse 且不崩溃', () => {
  const result = backtest(candles(), { warmup: 120, transformMode: 'reverse' })
  assert.equal(result.applied.transformMode, 'reverse')
  assert.equal(typeof result.trades, 'number')
  assert.ok(Number.isFinite(result.totalPnlPct))
})

test('reverse 只反开仓方向，入场点个数与 normal 一致', () => {
  const normal = backtest(candles(), { warmup: 120 })
  const reversed = backtest(candles(), { warmup: 120, transformMode: 'reverse' })
  // Flipping every entry side must not change which bars fire, so the number of
  // entries is identical; only the sides (and therefore exits) differ.
  assert.equal(normal.trades, reversed.trades)
})
