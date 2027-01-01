/**
 * Evolution Memory regression tests.
 *
 * Covers the storage/idempotency contract, tick capture (scenario + graph),
 * read-side trace/metrics/gaps, the experience lifecycle guard, and lineage.
 * Nothing here touches the real user state: D01_STATE_DIR points at a temp dir.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-memory-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const store = await import('../packages/d01-quant/quant/memory/store.js')
const capture = await import('../packages/d01-quant/quant/memory/capture.js')
const query = await import('../packages/d01-quant/quant/memory/query.js')
const metrics = await import('../packages/d01-quant/quant/memory/metrics.js')
const experiences = await import('../packages/d01-quant/quant/memory/experiences.js')
const lineage = await import('../packages/d01-quant/quant/memory/lineage.js')
const session = await import('../packages/d01-quant/quant/session.js')

const RUN_START = Date.now() - 3 * 3600000

function fakeSnapshot(overrides = {}) {
  const now = Date.now()
  const live = session.getSession()
  const instrument = {
    key: 'BTCUSDT', label: 'BTC', market: 'crypto', kind: 'perp', price: 100, pct24: 1.2,
    regime: { id: 'trend', label: '趋势', zh: '趋势' },
    signal: { net: 0.31, direction: 'long', conviction: 0.52, contributions: [{ id: 'trend', family: 'trend', score: 0.4 }] },
    features: { atrPct: 1.1 }, plan: { entry: 100, stop: 98 },
    lastBar: { ts: now - 60000 }, latency: { totalMs: 120 },
  }
  return {
    ts: now,
    session: live,
    stats: { equity: 100000, pnl: 0, pnlPct: 0, openPositions: [], exposure: 0 },
    venue: { live: false },
    config: { llm: { enabled: false, model: 'deepseek-chat' }, fees: { takerBps: 4, slippageBps: 2 }, strategy_runtime: { transform_mode: 'normal' } },
    instruments: [instrument],
    failures: [],
    dataNotes: [],
    llm: { last: null },
    strategies: { custom: [] },
    ...overrides,
  }
}

test('storage dedupes event ids and serialises payloads', () => {
  const db = store.memoryDb()
  const event = {
    eventId: 'ev_test_1', type: 'decision', runId: 'run-test', occurredAt: RUN_START,
    instrument: 'BTCUSDT', regime: 'trend', payload: { action: 'long', direction: 'long' },
    availability: 'complete',
  }
  assert.equal(store.insertEvent(db, event).inserted, true)
  assert.equal(store.insertEvent(db, event).inserted, false)
  const loaded = store.getEvent(db, 'ev_test_1')
  assert.equal(loaded.payload.action, 'long')
  assert.equal(loaded.runId, 'run-test')
  assert.equal(store.listEvents(db, { runId: 'run-test' }).total, 1)
})

test('tick capture writes a scenario, instruments and graph edges', () => {
  session.start({ profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40, equity: 100000 })
  const snapshot = fakeSnapshot()
  const result = capture.captureTick(snapshot)
  assert.notEqual(result.captured, undefined)
  const db = store.memoryDb()
  const ticks = db.prepare("SELECT COUNT(*) AS n FROM memory_events WHERE type = 'market.snapshot'").get().n
  assert.ok(ticks >= 1)
  const scenario = store.listScenarios(db, { runId: snapshot.session.runId })[0]
  assert.equal(scenario.runId, snapshot.session.runId)
  assert.ok(['complete', 'partial'].includes(scenario.completeness))
  const nodes = store.graphQuery(db, { limit: 100 })
  assert.ok(nodes.nodes.some(node => node.kind === 'instrument' && node.label === 'BTC'))
  assert.ok(nodes.edges.some(edge => edge.relation === 'evaluates'))
  assert.equal(capture.captureHealth().ok, true)
})

test('decision trace links execution, risk and review', () => {
  const db = store.memoryDb()
  const runId = session.getSession().runId
  const at = Date.now() - 1800000
  store.insertEvent(db, {
    eventId: 'ev_decision_trace', type: 'decision', runId, occurredAt: at,
    instrument: 'BTCUSDT', regime: 'trend', strategyId: 'trend', availability: 'complete',
    payload: { action: 'enter', direction: 'long', reason: 'trend 80%', strategyId: 'trend' },
  })
  store.insertEvent(db, {
    eventId: 'ev_order_trace', type: 'execution.order', runId, occurredAt: at + 1000,
    instrument: 'BTCUSDT', payload: { action: 'open', side: 'long', price: 100, market: 'crypto' },
  })
  store.insertEvent(db, {
    eventId: 'ev_risk_trace', type: 'risk.action', runId, occurredAt: at + 2000,
    instrument: 'BTCUSDT', payload: { action: 'derisk', reason: 'negative', note: '降低仓位' },
  })
  const trace = query.decisionTrace(db, runId)
  assert.equal(trace.runId, runId)
  assert.ok(trace.counts.decisions >= 1)
  assert.ok(trace.counts.orders >= 1)
  assert.ok(trace.chain.some(row => row.type === 'execution.order'))
  assert.ok(trace.events.some(row => row.type === 'risk.action'))
})

test('metrics keep missing evidence and small samples honest', () => {
  const db = store.memoryDb()
  const runId = session.getSession().runId
  store.insertEvent(db, {
    eventId: 'ev_close_metric', type: 'execution.order', runId, occurredAt: Date.now() - 1200000,
    instrument: 'BTCUSDT', strategyId: 'trend', regime: 'trend',
    payload: { action: 'close', pnl: 1.5, fee: 0.2, funding: 0, holdingMs: 3600000, market: 'crypto', direction: 'long' },
  })
  const result = metrics.computeMetrics(db, { from: Date.now() - 6 * 3600000, to: Date.now() + 60000 })
  assert.ok(result.evidence.decisions >= 1)
  assert.ok(result.system.trades >= 1)
  assert.ok(result.system.expectancy != null)
  assert.equal(result.cognitive.coveragePct != null, true)
  assert.ok(result.uncertainty.note.includes('因果'))
  const matrix = metrics.cognitiveMatrix(db, { from: Date.now() - 6 * 3600000, to: Date.now() + 60000 })
  assert.ok(matrix.cells.length >= 1)
  assert.ok(matrix.cells.every(cell => cell.status === 'covered' || cell.note?.includes('未知')))
})

test('experience lifecycle blocks unapproved promotion', () => {
  const db = store.memoryDb()
  const proposed = experiences.proposeExperience({
    title: '趋势状态正期望',
    hypothesis: '趋势状态中的做多信号应优于镜像执行。',
    scope: { key: 'BTCUSDT', regime: 'trend' },
    testSpec: { key: 'BTCUSDT', transformMode: 'normal' },
  }, { db })
  assert.equal(proposed.ok, true)
  const id = proposed.experience.id
  const premature = experiences.transitionExperience(id, 'validated', { db })
  assert.equal(premature.ok, false)
  assert.match(premature.error, /不能从 candidate/)
  const mechanical = experiences.transitionExperience(id, 'validating', { db })
  assert.equal(mechanical.ok, true)
  const blocked = experiences.transitionExperience(id, 'validated', { db })
  assert.equal(blocked.ok, false)
  assert.match(blocked.error, /确认来源|auto-evolve/)
  const allowed = experiences.transitionExperience(id, 'validated', { db, approvedBy: 'tester', note: '样本外确认' })
  assert.equal(allowed.ok, true)
  assert.equal(allowed.experience.status, 'validated')
  assert.equal(allowed.experience.approvedBy, 'tester')
  const illegal = experiences.transitionExperience(id, 'candidate', { db })
  assert.equal(illegal.ok, false)
})

test('review distillation creates candidate experiences with scope', () => {
  const db = store.memoryDb()
  const before = experiences.proposeExperience({
    title: '占位', hypothesis: '占位假设，用于保证经验表非空。', scope: { key: 'ETHUSDT' },
  }, { db })
  assert.equal(before.ok, true)
  const result = experiences.distillReview({
    trades: 9, winRate: 44, reasonText: '止损频繁',
    byRegime: [{ regime: 'chop', n: 5, pnl: -3.2, winRate: 20 }, { regime: 'trend', n: 6, pnl: 2.4, winRate: 66 }],
    instrumentsWatched: ['BTCUSDT'], findings: ['震荡里追单偏多'],
  }, null, { db })
  assert.equal(result.ok, true)
  assert.ok(result.created >= 1)
  assert.ok(result.experiences.some(item => item.scope?.regime === 'chop'))
})

test('lineage records run versions and diffs configs', () => {
  const db = store.memoryDb()
  const first = lineage.recordRunVersion(db, { runId: 'run-a', config: { fees: { takerBps: 4 }, llm: { enabled: false } }, startedAt: RUN_START })
  const second = lineage.recordRunVersion(db, { runId: 'run-b', config: { fees: { takerBps: 6 }, llm: { enabled: false } }, startedAt: RUN_START + 60000 })
  assert.ok(first && second)
  assert.notEqual(first, second)
  const view = lineage.lineageView(db, { limit: 50 })
  assert.ok(view.total >= 2)
  assert.ok(view.chains.some(chain => chain.kind === 'run'))
  const diff = lineage.diffVersions(db, first, second)
  assert.equal(diff.sameHash, false)
  assert.ok(diff.changes.some(change => change.path === 'fees.takerBps'))
})

test('evidence gaps and export preview include the missing trace', () => {
  const db = store.memoryDb()
  store.insertEvent(db, {
    eventId: 'ev_gap_1', type: 'decision', runId: 'run-gap', occurredAt: Date.now() - 3600000,
    instrument: 'ETHUSDT', payload: { action: 'wait' }, availability: 'unavailable',
  })
  const gaps = query.evidenceGaps(db, { limit: 20 })
  assert.ok(gaps.totalGaps >= 1)
  assert.ok(gaps.groups.some(group => group.availability === 'unavailable'))
  const pack = query.researchExport(db, { from: Date.now() - 86400000, to: Date.now() + 60000 })
  assert.equal(pack.manifest.schema, 'd01.memory.package.v1')
  assert.ok(pack.manifest.counts.events >= 1)
  assert.ok(Array.isArray(pack.events))
})

test('prune keeps recent ticks and reports what it removed', () => {
  const db = store.memoryDb()
  const old = Date.now() - 40 * 86400000
  store.insertEvent(db, {
    eventId: 'ev_old_tick', type: 'market.snapshot', runId: 'run-old', occurredAt: old,
    payload: { ts: old }, availability: 'complete',
  })
  const result = store.prune(db, { keepTickDays: 14, keepDailyDays: 30 })
  assert.ok(result.removedTicks >= 1)
  assert.equal(store.getEvent(db, 'ev_old_tick'), null)
})

test('legacy decisions are backfilled with evidence only when a snapshot proves it', () => {
  const db = store.memoryDb()
  const runId = 'run-backfill'
  const at = Date.now() - 3600000
  store.insertEvent(db, {
    eventId: 'ev_backfill_tick', type: 'market.snapshot', runId, occurredAt: at,
    instrument: 'BTCUSDT', availability: 'complete',
    payload: { instruments: [{ key: 'BTCUSDT', label: 'BTC', market: 'crypto', price: 101, lastBar: { ts: at, open: 99, high: 102, low: 98, close: 101 } }] },
  })
  store.insertEvent(db, {
    eventId: 'ev_backfill_decision', type: 'decision', runId, occurredAt: at + 1000,
    instrument: 'BTCUSDT', payload: { action: 'watch', direction: 'long', conviction: 0.3 },
  })
  const result = capture.backfillDecisionEvidence(db)
  assert.ok(result.filled >= 1)
  const loaded = store.getEvent(db, 'ev_backfill_decision')
  assert.equal(loaded.payload.backfilled, true)
  assert.equal(loaded.payload.evidence[0], `bars:BTCUSDT:${at}`)
  assert.equal(loaded.payload.evidence.includes(`snapshot:ev_backfill_tick`), true)
  assert.equal(loaded.payload.inputs.price, 101)
  assert.equal(loaded.payload.outputs.action, 'watch')
})

test('decision evidence survives venue suffix aliases', () => {
  session.start({ profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40, equity: 100000 })
  const snapshot = fakeSnapshot()
  const db = store.memoryDb()
  const evidence = capture.enrichDecision(db, snapshot, { key: 'BTC', action: 'watch' }, 'tick:test')
  assert.equal(evidence.evidence[0].startsWith('bars:BTCUSDT:'), true)
  assert.equal(evidence.evidence.includes('snapshot:tick:test'), true)
  assert.equal(evidence.evidenceRefs.signal.startsWith('signal:BTCUSDT:'), true)
  assert.equal(evidence.snapshotId.startsWith('scn:'), true)
})
