import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.D01_STATE_DIR = mkdtempSync(join(tmpdir(), 'd01-108-'))
const tradeStats = await import('../packages/d01-quant/quant/trade-stats.js')
const paper = await import('../packages/d01-quant/quant/paper.js')
const session = await import('../packages/d01-quant/quant/session.js')
const lessons = await import('../packages/d01-quant/quant/memory/failure-lessons.js')
const ladder = await import('../packages/d01-quant/quant/world/challenger-ladder.js')
const balance = await import('../packages/d01-quant/quant/balance.js')

const full = (key, pnl, extra = {}) => ({
  key, side: 'long', entry: 100, exit: 100 + pnl, qty: 1, pnl,
  reason: 'target', regime: 'trendUp', closedAt: Date.now(), ...extra,
  costs: { entryFee: 0, exitFee: 0, entrySlippage: 0, exitSlippage: 0, funding: 0, totalFees: 0, netPnL: pnl },
})
const partial = (key, pnl) => ({ ...full(key, pnl), reason: 'risk-derisk', entry: 100, exit: 100 + pnl, qty: 0.5 })

test('1.0.108 trade stats: partial risk cuts are NOT trades; zero is breakeven', () => {
  const trades = [full('AAVEUSDT', 3), full('AEONUSDT', -2), partial('AAVEUSDT', -1), partial('AAVEUSDT', 0.5), full('XUSDT', 0)]
  const s = tradeStats.summarizeTrades(trades)
  assert.equal(s.n, 3)
  assert.equal(s.wins, 1)
  assert.equal(s.losses, 1)
  assert.equal(s.breakeven, 1)
  assert.equal(s.winRate, 33.3)
  assert.equal(s.profitFactor, 1.5)
  assert.equal(s.net, 1)
  const ps = tradeStats.summarizePartialTrades(trades)
  assert.equal(ps.n, 2)
  assert.equal(ps.net, -0.5)
  assert.equal(tradeStats.isPartialClose({ reason: 'risk-lock' }), true)
})

test('1.0.108 paper.summarise reports full round trips and partial closes separately', () => {
  const state = {
    startEquity: 100, equity: 101, peakEquity: 101, curve: [{ equity: 100 }, { equity: 101 }],
    positions: {}, trades: [full('AAVEUSDT', 2), partial('AAVEUSDT', -0.75), full('AEONUSDT', -1)],
  }
  const s = paper.summarise(state)
  assert.equal(s.trades, 2)
  assert.equal(s.fullTrades, 2)
  assert.equal(s.wins, 1)
  assert.equal(s.losses, 1)
  assert.equal(s.winRate, 50)
  assert.equal(s.partialCloses, 1)
  assert.equal(s.partialPnl, -0.75)
  assert.equal(s.recentTrades.length, 2)
  assert.equal(s.recentTrades.every(t => t.reason !== 'risk-derisk'), true)
})

test('1.0.108 buildReview uses ALL full round trips of the run, not recent 12, and excludes partials', () => {
  const startedAt = Date.now() - 3600000
  const trades = []
  for (let i = 0; i < 20; i += 1) trades.push(full(i % 2 ? 'AAVEUSDT' : 'AEONUSDT', i % 3 === 0 ? -1 : 1, { closedAt: Date.now() - 1000 - i, regime: i % 2 ? 'trendUp' : 'trendDown' }))
  for (let i = 0; i < 5; i += 1) trades.push(partial('AEONUSDT', -0.2, { closedAt: Date.now() - 500 }))
  const summary = paper.summarise({ startEquity: 100, equity: 104, peakEquity: 104, curve: [], positions: {}, trades })
  const review = session.buildReview({ session: { status: 'running', runId: 'r', startedAt, baselineEquity: 100, goals: { profitPct: 3, lossPct: 2, hours: 24 } }, summary, trades, instruments: [] })
  assert.equal(review.trades, 20)
  assert.equal(review.partialCloses, 5)
  assert.equal(review.trades, review.wins + review.losses + review.breakeven)
  assert.equal(review.periodic, true)
  assert.ok(review.reviewedAt > 0)
  assert.equal(review.bySymbol.some(r => r.key === 'AAVEUSDT'), true)
  assert.equal(review.byRegime.length, 2)
})

test('1.0.108 balance deadlock: old 30%/10%/min2/5% values are clamped to feasible policy and no longer block a 3-position book', () => {
  const cfg = { balance: { enabled: true, maxSideSharePct: 30, maxNetExposurePct: 10, minBalancePositions: 2, cryptoMaxSharePct: 5, usMaxSharePct: 5, otherMaxSharePct: 5 }, risk: { maxPositions: 20 } }
  const open = [
    { key: 'A', side: 'long', qty: 1, market: 'crypto', entry: 10, lastPrice: 10 },
    { key: 'B', side: 'short', qty: 2, market: 'crypto', entry: 10, lastPrice: 10 },
    { key: 'C', side: 'short', qty: 2, market: 'crypto', entry: 10, lastPrice: 10 },
  ]
  const updates = ['D', 'E'].map((k, i) => ({ key: k, market: 'crypto', direction: i ? 'short' : 'long', conviction: 0.5 }))
  const r = balance.evaluateBalance({ updates, openPositions: open, prices: { A: 10, B: 10, C: 10 }, equity: 4.7, config: cfg })
  assert.equal(r.maxSideSharePct, 60)
  assert.equal(r.maxNetExposurePct, 30)
  assert.equal(r.minBalancePositions, 4)
  assert.equal(r.perSymbol.D.block, null)
  assert.equal(r.perSymbol.E.block, null)
})

test('1.0.108 failure memory: dedupe + loss guards from full round trips (AEON-like losing cluster); partial closes ignored', () => {
  const trades = []
  for (let i = 0; i < 6; i += 1) trades.push(full('AEONUSDT', -2, { entry: 100, exit: 98, qty: 1 }))
  for (let i = 0; i < 20; i += 1) trades.push(partial('AEONUSDT', 1))
  for (let i = 0; i < 5; i += 1) trades.push(full('AAVEUSDT', 3))
  const learned = lessons.learnFromTrades(trades, { now: Date.now() })
  assert.ok(learned.guards.symbols.includes('AEONUSDT'))
  assert.equal(learned.guards.symbols.includes('AAVEUSDT'), false)
  const g = lessons.activeLossGuards()
  assert.equal(g.symbols.has('AEONUSDT'), true)
  assert.equal(g.symbols.has('AAVEUSDT'), false)
  const a = lessons.recordFailureLesson({ title: 'T', lesson: 'L', signature: 'sig-test' })
  const b = lessons.recordFailureLesson({ title: 'T', lesson: 'L2', signature: 'sig-test' })
  assert.equal(a.lesson.id, b.lesson.id)
  assert.equal(b.lesson.count, 2)
  assert.ok(lessons.getFailureLessons().lessons.length >= 1)
  const p = lessons.failureLessonsPromptText({ limit: 5 })
  assert.match(p, /AEONUSDT/)
})

test('1.0.108 classic cumulative: overlapping rolling windows are deduped by window start; no evidence inflation', () => {
  const starts = Array.from({ length: 12 }, (_, i) => 1000 + i * 4 * 3600000)
  const attempt = (anchor, diffs) => ({ at: new Date(anchor).toISOString(), anchor: new Date(anchor).toISOString(), windows: 12, windowStarts: starts.map(s => anchor - 12 * 4 * 3600000 + (s - 1000)), windowDiffs: diffs, windowPass: diffs.map(d => d > 0), passed: false, meanNetDiff: diffs.reduce((a, b) => a + b, 0) / 12, wins: diffs.filter(d => d > 0).length, losses: diffs.filter(d => d < 0).length, passCount: diffs.filter(d => d > 0).length, totalNetDiff: diffs.reduce((a, b) => a + b, 0) })
  const a1 = attempt(1000, Array(12).fill(10))
  const a2 = attempt(1000 + 4 * 3600000, Array(12).fill(10))
  const c = ladder.classicCumulative([a1, a2])
  assert.equal(c.distinctWindows, 13, '11 of 12 windows overlap; only 13 unique windows, not 24')
  assert.equal(c.windows, 13)
  assert.equal(c.wins, 13)
  assert.equal(c.countedWindows, 24)
  assert.equal(c.promote, true, '13 unique positive windows across 2 audits is enough; duplicated 11 windows are not counted twice')
  const a3 = attempt(1000 + 4 * 3600000, [...Array(6).fill(-10), ...Array(6).fill(-10)])
  const c2 = ladder.classicCumulative([a1, a3])
  assert.ok(c2.distinctWindows > 12)
})

test('1.0.108 safer defaults: no default flip, fee 5bps, negative action freeze, live min equity guard present', async () => {
  const cfg = await import('../packages/d01-quant/quant/config.js')
  const c = cfg.loadConfig()
  assert.equal(c.fees.takerBps >= 5, true)
  assert.equal(c.exitPolicy.allowFlip, false)
  assert.equal(c.risk.negative.action, 'freeze')
  // 1.0.124: default live minimum is 0 (disabled); the live equity gate still
  // exists and honours any explicit positive user minimum.
  const { liveEquityGate } = await import('../packages/d01-quant/quant/live-min.js')
  assert.equal(Number(c.risk.minLiveEquityUsd ?? 0), 0)
  assert.equal(liveEquityGate(0.8, c.risk.minLiveEquityUsd).blocked, false)
  assert.equal(liveEquityGate(4.37, 5).blocked, true)
})
