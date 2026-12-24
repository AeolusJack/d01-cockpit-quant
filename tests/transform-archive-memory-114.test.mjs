import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-114-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const engine = await import('../packages/d01-quant/quant/engine.js')
const archive = await import('../packages/d01-quant/quant/archive.js')
const capture = await import('../packages/d01-quant/quant/memory/capture.js')
const store = await import('../packages/d01-quant/quant/memory/store.js')
const metrics = await import('../packages/d01-quant/quant/memory/metrics.js')

const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')

test('1.0.114 transform mode is final: reverse flips entry and mirrors stop/targets; shadow blocks new entries', () => {
  const make = () => ({ key: 'ETHUSDT', price: 100, atr: 2, direction: 'long', signalDirection: 'long', conviction: 0.7, stop: 97, target1: 104, target2: 108, planId: 'ensemble-long-ETHUSDT', modelVersion: 'ensemble' })
  const normal = engine.applyExecutionTransform([make()], 'normal')
  assert.equal(normal[0].direction, 'long', 'normal unchanged')
  const rev = engine.applyExecutionTransform([make()], 'reverse')[0]
  assert.equal(rev.direction, 'short')
  assert.equal(rev.signalDirection, 'short')
  assert.ok(rev.stop > rev.price, 'reversed short stop is above entry')
  assert.ok(rev.target1 < rev.price && rev.target2 < rev.target1, 'reversed targets mirror below entry')
  assert.ok(Math.abs((rev.stop - 100) - 3) < 1e-9 && Math.abs((100 - rev.target1) - 4) < 1e-9)
  assert.match(rev.modelVersion, /reverse/)
  const sh = engine.applyExecutionTransform([make()], 'shadow')[0]
  assert.equal(sh.direction, null)
  assert.equal(sh.conviction, 0)
  assert.equal(sh.modelVersion, 'shadow')
})

test('1.0.114 archive finalizes stale running rows but keeps genuinely active sessions running', () => {
  const dir = join(ROOT, 'state', 'archive')
  mkdirSync(join(dir, 'sessions'), { recursive: true })
  const now = Date.now()
  const oldId = String(now - 3 * 86400000)
  const activeId = String(now - 60000)
  const stoppedId = String(now - 2 * 86400000)
  const mkFile = (id, status, extra = {}) => writeFileSync(join(dir, 'sessions', `${id}.json`), JSON.stringify({ id, startedAt: Number(id), stoppedAt: status === 'running' ? null : now - 86400000, status, stopReason: null, updatedAt: now - 120000, ...extra }, null, 2))
  mkFile(oldId, 'running')
  mkFile(activeId, 'running')
  mkFile(stoppedId, 'stopped', { stopReason: 'manual' })
  writeFileSync(join(dir, 'index.json'), JSON.stringify({ sessions: [
    { id: activeId, startedAt: Number(activeId), status: 'running', stoppedAt: null },
    { id: oldId, startedAt: Number(oldId), status: 'running', stoppedAt: null },
    { id: stoppedId, startedAt: Number(stoppedId), status: 'stopped', stoppedAt: now - 86400000, stopReason: 'manual' },
  ] }, null, 2))
  const res = archive.reconcileArchive([activeId])
  assert.equal(res.reconciled, 1, 'only the stale running row is finalized')
  const rows = archive.listSessions(60, { activeIds: [activeId] })
  const old = rows.find(r => r.id === oldId)
  const active = rows.find(r => r.id === activeId)
  assert.equal(active.status, 'running', 'active shadow/live row stays running')
  assert.equal(old.status, 'stopped', 'old superseded row is no longer running')
  assert.equal(old.stopReason, 'superseded')
  assert.equal(old.stoppedAt, now - 120000, 'stoppedAt uses last activity, not now')
  const detail = archive.getSession(oldId, { activeIds: [activeId] })
  assert.equal(detail.status, 'stopped')
  assert.equal(detail.stopReason, 'superseded')
})

test('1.0.114 captureTrainingTick records paper-shadow decisions in memory; cognitive 4/5 becomes 5/5 after a training tick', () => {
  const db = store.memoryDb()
  const now = Date.now()
  const oldRun = 'live-old-114'
  const instrument = (key, regime, direction, conv) => ({
    key, label: key.replace('USDT', ''), market: 'crypto', kind: 'perp', price: 100, pct24: 1,
    regime: { id: regime }, signal: { net: direction === 'long' ? conv : -conv, direction, conviction: conv, contributions: [{ id: 'trend', family: 'trend', score: conv }] },
    features: { atrPct: 1 }, plan: { entry: 100, stop: 98 }, lastBar: { ts: now - 60000 }, latency: { totalMs: 10 },
  })
  // Pretend four earlier decisions already exist for ETHUSDT|trendUp (the user's 4/5 rows).
  for (let i = 0; i < 4; i += 1) {
    store.insertEvent(db, { eventId: `old114-${i}`, type: 'decision', runId: oldRun, occurredAt: now - 600000 + i, instrument: 'ETHUSDT', regime: 'trendUp', payload: { key: 'ETHUSDT', direction: 'long' }, availability: 'complete', environment: 'paper' })
  }
  const trainingSession = { runId: 'shadow-run-114', status: 'running', startedAt: now - 120000, baselineEquity: 500, goals: {}, trades: 0 }
  const snapshot = {
    ts: now, session: { runId: 'live-stopped', status: 'stopped', stoppedAt: now - 3600000 },
    sessions: { paper: { stats: { equity: 503, pnl: 3, openPositions: [] } } },
    stats: { equity: 4.37, pnl: 0, openPositions: [] }, venue: { live: true },
    config: { llm: { enabled: false }, fees: { takerBps: 4, slippageBps: 2 }, strategy_runtime: { transform_mode: 'normal' } },
    instruments: [instrument('ETHUSDT', 'trendUp', 'long', 0.66), instrument('SOLUSDT', 'range', 'short', 0.58)],
    failures: [], dataNotes: [], llm: { last: null }, strategies: { custom: [] },
  }
  const res = capture.captureTrainingTick(snapshot, trainingSession)
  assert.ok(res.captured >= 2, 'two active shadow decisions captured')
  const rows = db.prepare("SELECT event_id, run_id, environment, instrument, regime FROM memory_events WHERE type = 'decision' AND run_id = ?").all('shadow-run-114')
  assert.equal(rows.length, 2)
  assert.ok(rows.every(r => r.environment === 'paper'))
  assert.deepEqual(rows.map(r => r.instrument).sort(), ['ETHUSDT', 'SOLUSDT'])
  const m = metrics.computeMetrics(db, { from: now - 86400000, to: now + 1000, minSamples: 5, dueDays: 7, environment: 'all' })
  assert.ok(m.cognitive.activeContexts >= 2)
  assert.equal(m.cognitive.unknown.some(x => x.key === 'ETHUSDT' && x.regime === 'trendUp'), false, 'ETHUSDT|trendUp reached 5/5 and left the blind-spot list')
  assert.ok(m.cognitive.coveredContexts >= 1)
  assert.ok(m.cognitive.unknown.some(x => x.key === 'SOLUSDT' && x.cases === 1), 'SOLUSDT is now 1/5, not a frozen 4/5')
})

test('1.0.114 UI/API wiring: tactical effective direction, archive activeIds, training capture, adaptive/ manual trace, archive shadow', () => {
  const client = read('packages/d01-quant/client.js')
  const idx = read('packages/d01-quant/index.js')
  const eng = read('packages/d01-quant/quant/engine.js')
  // tactical page shows mode + effective direction and triggers immediate tick on mode click
  assert.match(client, /'data-tactical-mode': transform/)
  assert.match(client, /'data-effective-summary': 'true'/)
  assert.match(client, /'data-tactical-row': 'true', 'data-tactical-key': item\.key, 'data-effective-direction': eff/)
  assert.match(client, /await loadAll\(\{ tick: true \}\)/)
  // archive reconcile with active ids
  assert.match(idx, /const activeIds = \[getSession\(\), getSession\('paper'\)\]\.filter\(s => s\?\.status === 'running'\)\.map\(s => String\(s\.startedAt\)\)/)
  assert.match(idx, /listSessions\(limit, \{ activeIds \}\)/)
  // shadow archive + memory training capture
  assert.match(eng, /const shadowArchive = dualCfg \? getSession\('paper'\) : null/)
  assert.match(eng, /recordSession\(\{\s*\n\s*session: shadowArchive/)
  assert.match(eng, /captureTrainingTick\(lastSnapshot, trainingSession\)/)
  // adaptive trace auto-save + manual trace button
  assert.match(eng, /saveTrace\(\{\s*\n\s*reason: `在线自适应/)
  assert.match(idx, /saveStrategyTrace\(\{ reason: `在线自适应（手动）/)
  assert.match(client, /'data-save-strategy-trace': 'true'/)
  assert.match(client, /普通 tick 不入轨迹/)
})
