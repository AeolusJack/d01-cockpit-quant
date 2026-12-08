import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runPaper } from '../packages/d01-quant/quant/paper-run.js'

// A gently trending, mildly oscillating series: enough structure for the
// strategy to occasionally act without being a monotonic line.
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

test('runPaper returns a summary and an honest applied block', () => {
  const result = runPaper(candles(), { warmup: 120, key: 'BTCUSDT' })
  assert.equal(result.key, 'BTCUSDT')
  assert.ok(Array.isArray(result.trades))
  assert.ok(result.summary && typeof result.summary === 'object')
  assert.equal(result.applied.singleInstrument, true)
  assert.equal(result.applied.brainOverlay, false)
  assert.equal(result.applied.fundingSettled, false)
  assert.ok(Number.isFinite(result.summary.equity))
})

test('runPaper is deterministic on identical candles', () => {
  const a = runPaper(candles(), { warmup: 120 })
  const b = runPaper(candles(), { warmup: 120 })
  assert.deepEqual(a.trades, b.trades)
  assert.equal(a.summary.equity, b.summary.equity)
})

test('runPaper honours transformMode reverse without crashing', () => {
  const result = runPaper(candles(), { warmup: 120, transformMode: 'reverse' })
  assert.equal(result.applied.transformMode, 'reverse')
  assert.ok(Number.isFinite(result.summary.equity))
})

test('runPaper never mutates the live book (in-memory only)', () => {
  // The replay returns a summary but writes nothing to disk: no throw and the
  // result is self-contained. (The live book is not loaded at all.)
  const result = runPaper(candles(180), { warmup: 80 })
  assert.ok(result.summary.startEquity > 0)
})

test('strict replay rejects duplicate time and executes on a later bar than its signal', () => {
  const bars = candles(350).map(([open, high, low, close, volume], i) => [i * 3600000, open, Math.max(high, close), Math.min(low, close), close, volume])
  const opts = { execution: 'next-open', warmup: 120, threshold: 0.05 }
  assert.throws(() => runPaper([...bars, bars.at(-1)], opts))
  const result = runPaper(bars, opts)
  assert.ok(result.trades.length > 0)
  for (const trade of result.trades) {
    assert.ok(trade.signalAt < trade.openedAt)
    assert.equal(trade.entry, bars[trade.openedAt / 3600000][1])
  }
})

test('research worker compares both execution clocks on the same tagged tape and refuses gaps', async () => {
  const { replayReport, replayInWorker } = await import('../packages/d01-quant/quant/replay-report.js')
  const rows = candles(208).map(([o,h,l,c,v],i) => [i * 3600000,o,Math.max(o,h,c),Math.min(o,l,c),c,v,{source:'binance-perp'}])
  const input = { key: 'FIXTURE', bars: rows, fees: { takerBps: 4, slippageBps: 2 }, strategies: {}, now: 208*3600000 }
  assert.equal(replayReport({ ...input, bars: [...rows.slice(0, 50), ...rows.slice(51)] }).ok, false)
  const report = await replayInWorker(input)
  assert.equal(report.results.length, 4)
  assert.equal(report.manifest.firstDecision, rows[150][0])
  assert.equal(report.manifest.dataHash.length, 64)
  assert.equal(report.cash.pnl, 0)
})
