import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { applyCapitalReset, progressOf } from '../packages/d01-quant/quant/autotrain.js'

test('capital reset resets progress baseline (equity 100 vs old 5.85 must NOT show +1600%): profit 0, days 0, run trades 0; old journal kept for learning', () => {
  const old = { enabled: true, status: 'running', startEquity: 5.85, peakEquity: 5.9, startedAt: new Date(Date.now() - 3 * 86400000).toISOString(), riskScale: 1.2, journal: [{ pnl: 0.5, source: 'paper' }, { pnl: -0.2, source: 'paper' }, { pnl: 0.1, source: 'live' }], journalOffset: 0 }
  const before = progressOf(old, 5.85)
  assert.equal(before.trades, 3)
  const now = Date.now()
  const reset = applyCapitalReset(old, 100, { now, source: 'custom', liveEquity: 5.85 })
  assert.equal(reset.startEquity, 100)
  assert.equal(reset.peakEquity, 100)
  assert.equal(reset.journalOffset, 3)
  assert.equal(reset.journal.length, 3, 'old journal kept for classic evolution')
  assert.equal(reset.riskScale, 1)
  const p = progressOf(reset, 100)
  assert.equal(p.profitPct, 0)
  assert.equal(p.drawdownPct, 0)
  assert.equal(p.trades, 0)
  assert.equal(p.realizedPnl, 0)
  assert.equal(p.journalTotal, 3)
  assert.equal(p.bySource.paper.trades, 0)
  assert.equal(p.bySource.live.trades, 0)
  assert.ok(p.days < 0.001)
  // New-run trade after reset: only it counts in progress; journal still grows for learning.
  const after = { ...reset, journal: [...reset.journal, { pnl: 1, source: 'paper' }], startEquity: 100 }
  const p2 = progressOf(after, 101)
  assert.equal(p2.profitPct, 1)
  assert.equal(p2.trades, 1)
  assert.equal(p2.realizedPnl, 1)
  assert.equal(p2.bySource.paper.trades, 1)
  assert.equal(p2.journalTotal, 4)
  const liveReset = applyCapitalReset(old, 5.85, { now, source: 'live', liveEquity: 5.85 })
  const pLive = progressOf(liveReset, 5.85)
  assert.equal(pLive.profitPct, 0)
  assert.equal(liveReset.capitalSource, 'live')
})

test('IA separation: 运行台 keeps the paper/live side-by-side block with 看详情 → 自动训练; Training is paper-only (no AccountCard/TacticalPanel/ExecutionTable/live positions)', () => {
  const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')
  const deskStart = client.indexOf('function DeskView({ state, t, running })')
  const trainingStart = client.indexOf('function TrainingView({ state, t, onBack, onOpenSelfEvolve })')
  const dualStart = client.indexOf('function DualSessionsCard({ state, t, onOpenTraining })')
  assert.ok(deskStart > 0 && trainingStart > 0 && dualStart > 0)
  const training = client.slice(trainingStart, dualStart)
  const dual = client.slice(dualStart, deskStart)
  // Training: paper shadow only, back link, capital, evolution; no live account/signal/execution duplicates.
  assert.match(training, /const positions = train\?\.openPositions \?\? \[\]/)
  assert.doesNotMatch(training, /h\(AccountCard/)
  assert.doesNotMatch(training, /h\(TacticalPanel/)
  assert.doesNotMatch(training, /h\(ExecutionTable/)
  assert.doesNotMatch(training, /livePositions/)
  assert.match(training, /data-back-to-desk/)
  assert.match(training, /data-classic-evolution/)
  assert.match(training, /经典策略自动进化：候选/)
  assert.match(training, /自动训练 = paper 训练盘专属/)
  // Dual block: 看详情 button; Desk passes handler switching to training.
  assert.match(dual, /data-open-training/)
  assert.match(dual, /看详情 → 自动训练/)
  assert.match(client, /h\(DualSessionsCard, \{ state, t, onOpenTraining: \(\) => setTab\('training'\) \}\)/)
  assert.match(client, /h\(TrainingView, \{ state, t, onBack: \(\) => setTab\('desk'\), onOpenSelfEvolve: \(\) => setTab\('selfevo'\) \}\)/)
  // Desk still has the live operation essentials (so live control isn't lost) and the dual block.
  const desk = client.slice(deskStart, deskStart + 3000)
  assert.match(desk, /h\(DualSessionsCard/)
  assert.match(desk, /h\(RunCard/)
  assert.match(desk, /h\(RiskControlsPanel/)
})

test('capital endpoint resets autotrain baseline after resetting training ledger; old journal preserved for learning', () => {
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  assert.match(index, /resetAutotrainCapital\(capital, \{ source: capMode, liveEquity: liveEquityNow \}\)/)
  assert.equal((index.match(/resetAutotrainCapital\(capital, \{ source: capMode, liveEquity: liveEquityNow \}\)/g) || []).length, 1, 'single training-track path')
  assert.match(index, /只重置 \$\{dual \? 'paper shadow 训练盘' : '纸面训练盘'\}，live 主轨\/实盘会话完全未动/)
})
