/** 1.0.125: ONE pause persists & daily schedule survives restarts; memory DB sampling/slimming/retention/maintenance stops unbounded growth. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { preservedNextTrainAt } from '../scripts/one-core.mjs'
import {
  slimDecisionPayload, slimSnapshotPayload, slimSnapshotInstruments, shouldCaptureDecision, resetDecisionSamplingForTests,
  decisionSamplePolicy, shouldCaptureSnapshot,
} from '../packages/d01-quant/quant/memory/capture.js'
import { openMemoryDb, sha } from '../packages/d01-quant/quant/memory/store.js'
import { compactMemoryPayloads, optimizeMemory } from '../packages/d01-quant/quant/memory/maintenance.js'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-125-'))
const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')
const HOUR = 3600000

test('1.0.125 ONE daily schedule survives pause/restart (1-day window not reset to 90s first-train delay)', () => {
  const now = 1_800_000_000_000
  // stored next +10h → keep it
  let r = preservedNextTrainAt({ priorNextAt: new Date(now + 10 * HOUR).toISOString(), priorLastTrainAt: new Date(now - 14 * HOUR).toISOString(), trainEveryMin: 1440, firstTrainDelaySec: 90, now })
  assert.equal(r.nextAt, now + 10 * HOUR); assert.equal(r.preserved, true); assert.equal(r.source, 'stored_next')
  // next missing/past but last + 24h still future → derive from last
  r = preservedNextTrainAt({ priorNextAt: null, priorLastTrainAt: new Date(now - 2 * HOUR).toISOString(), trainEveryMin: 1440, firstTrainDelaySec: 90, now })
  assert.equal(r.nextAt, now + 22 * HOUR); assert.equal(r.preserved, true); assert.equal(r.source, 'last_plus_interval')
  // first ever → first delay
  r = preservedNextTrainAt({ priorNextAt: null, priorLastTrainAt: null, trainEveryMin: 1440, firstTrainDelaySec: 90, now })
  assert.equal(r.nextAt, now + 90_000); assert.equal(r.preserved, false); assert.equal(r.source, 'first_delay')
  // missed whole window → train after first delay, not immediately
  r = preservedNextTrainAt({ priorNextAt: new Date(now - HOUR).toISOString(), priorLastTrainAt: new Date(now - 30 * HOUR).toISOString(), trainEveryMin: 1440, firstTrainDelaySec: 90, now })
  assert.equal(r.nextAt, now + 90_000); assert.equal(r.preserved, false)
  const evo = read('scripts/one-evolve.mjs')
  assert.match(evo, /preservedNextTrainAt\(\{ priorNextAt: priorStatus\.nextTrainAt, priorLastTrainAt: priorStatus\.lastTrainAt/)
  assert.match(evo, /scheduleSource: scheduled\.source/)
  assert.match(read('scripts/one-core.mjs'), /export function preservedNextTrainAt/)
})

test('1.0.125 ONE pause: stop flips config.enabled=false + state disabled, so /one/status autoStart cannot respawn it', async () => {
  const one = await import('../scripts/yuanshi-one.mjs')
  const root = join(ROOT, 'one-state')
  mkdirSync(root, { recursive: true })
  const stopped = await one.stopOneEvolve({ stateRoot: root })
  assert.equal(stopped.ok, true); assert.equal(stopped.paused, true)
  assert.match(stopped.note, /已暂停/)
  const cfg = JSON.parse(readFileSync(join(root, 'state', 'yuanxi', 'one', 'config.json'), 'utf8'))
  assert.equal(cfg.enabled, false, 'pause persists: autoStart will not respawn')
  const view = one.getOneStatus({ stateRoot: root, autoStart: true })
  assert.equal(view.enabled, false); assert.equal(view.running, false); assert.notEqual(view.state, 'running')
  // source: enabled=false is written before stop file/kill; UI shows paused + start button; schedule readable
  const src = read('scripts/yuanshi-one.mjs')
  assert.match(src, /1\.0\.125: pause must be persistent/)
  assert.match(src, /enabled: false, pausedAt: new Date\(\)\.toISOString\(\)/)
  assert.match(src, /state: 'disabled', training: 'idle', pid: null/)
  const ui = read('packages/cockpit/client.js')
  assert.match(ui, /'data-one-schedule': 'true'/)
  assert.match(ui, /暂停\/重启\/自动恢复不重置已排定窗口/)
  assert.match(ui, /const oneEvery = m =>/)
  assert.match(ui, /n >= 1440 && n % 1440 === 0 \? `\$\{n \/ 1440\} 天`/)
})

test('1.0.125 capture: per-run snapshot sampling (fix alternating live/shadow first_tick), decision heartbeat sampling, slim payloads', () => {
  // per-run states: alternating runs must not each see runId change
  const stA = { runId: 'live-run', lastAt: 0, fingerprint: null, intervalMs: 300000, skipped: 0, captured: 0 }
  const stB = { runId: 'shadow-run', lastAt: 0, fingerprint: null, intervalMs: 300000, skipped: 0, captured: 0 }
  const snapA = { config: { memory: { retention: { snapshotMinutes: 5 } } }, session: { runId: 'live-run', status: 'running' }, stats: { openPositions: [], trades: 0 }, frozen: false }
  const snapB = { ...snapA, session: { runId: 'shadow-run', status: 'running' } }
  const t = 1_800_000_000_000
  let a = shouldCaptureSnapshot(snapA, t, stA); assert.equal(a.capture, true); const fpA = a.fingerprint
  let b = shouldCaptureSnapshot(snapB, t + 1000, stB); assert.equal(b.capture, true); const fpB = b.fingerprint
  a = shouldCaptureSnapshot(snapA, t + 2000, { ...stA, lastAt: t, fingerprint: fpA, runId: 'live-run' }); assert.equal(a.capture, false, 'same run within 5min is sampled, not first_tick')
  b = shouldCaptureSnapshot(snapB, t + 3000, { ...stB, lastAt: t + 1000, fingerprint: fpB, runId: 'shadow-run' }); assert.equal(b.capture, false)
  const capture = read('packages/d01-quant/quant/memory/capture.js')
  assert.match(capture, /const samplingByRun = new Map\(\)/)
  assert.match(capture, /const sampleState = samplingStateFor\(session\.runId\)/)
  assert.match(capture, /const sampleState = samplingStateFor\(trainingSession\.runId\)/)
  assert.match(capture, /shouldCaptureSnapshot\(snapshot, nowMs, sampleState\)/)
  assert.match(capture, /shouldCaptureSnapshot\(captureSnap, nowMs, sampleState\)/)
  // decision heartbeat sampling
  resetDecisionSamplingForTests()
  const cfg = { config: { memory: { retention: { decisionMinutes: 15 } } } }
  assert.equal(decisionSamplePolicy(cfg).minutes, 15)
  assert.equal(shouldCaptureDecision({ key: 'BTCUSDT', direction: 'long' }, cfg, t), true, 'first capture')
  assert.equal(shouldCaptureDecision({ key: 'BTCUSDT', direction: 'long' }, cfg, t + 60_000), false, 'same key+dir within 15min skipped')
  assert.equal(shouldCaptureDecision({ key: 'BTCUSDT', direction: 'short' }, cfg, t + 2 * 60_000), true, 'direction flip captured immediately')
  assert.equal(shouldCaptureDecision({ key: 'BTCUSDT', direction: 'short' }, cfg, t + 18 * 60_000), true, '15min heartbeat')
  assert.equal(shouldCaptureDecision({ key: 'BTCUSDT', direction: 'long' }, { config: { memory: { retention: { decisionMinutes: 0 } } } }, t + 18 * 60_000), true, '0 disables sampling')
  resetDecisionSamplingForTests()
  // payload slimming keeps audit/UI/contract fields, drops verbose duplicates
  const bigDecision = {
    key: 'BTCUSDT', label: 'BTC', action: 'candidate', direction: 'long', conviction: 0.7, threshold: 0.24, reason: 'x'.repeat(120), price: 100, regime: 'trendUp',
    features: { rsi: 55, atrPct: 1.2 }, plan: { entry: 100, stop: 95, target1: 110 },
    signal: { net: 0.7, baseNet: 0.6, direction: 'long', conviction: 0.7, threshold: 0.24, engine: 'classic', contributions: Array.from({ length: 20 }, (_, i) => ({ id: 's' + i, score: 0.1, reason: 'r'.repeat(150) })) },
    reasoning: Array.from({ length: 12 }, (_, i) => ({ id: 's' + i, family: 'trend', direction: 'long', score: 0.2, reason: 'r'.repeat(200) })),
    inputs: { key: 'BTCUSDT', label: 'BTC', market: 'crypto', price: 100, pct24: 1, regime: 'trendUp', features: { rsi: 55 }, lastBar: { ts: 1, open: 1, high: 2, low: 1, close: 2 }, sparkTail: Array(50).fill(1), source: 'okx', latencyMs: 10 },
    outputs: { action: 'candidate', direction: 'long', conviction: 0.7, threshold: 0.24, status: 'candidate', reason: 'x'.repeat(120) },
    risk: { level: 'ok', summary: 'ok', triggers: [1, 2, 3, 4, 5, 6] }, evidence: ['bars:BTCUSDT:1'], evidenceRefs: { bars: 'bars:BTCUSDT:1' },
    dataQuality: { availability: 'complete' }, portfolio: { equity: 500 }, configHash: 'h',
  }
  const s = slimDecisionPayload(bigDecision)
  const raw = JSON.stringify(bigDecision).length; const slim = JSON.stringify(s).length
  assert.ok(slim < raw * 0.5, `decision ${raw} → ${slim}`)
  assert.equal(s.signal.contributions, undefined, 'verbose signal contributions dropped from memory row')
  assert.ok(s.features && s.plan && s.inputs.price === 100 && s.inputs.lastBar && s.reasoning.length <= 4 && s.outputs.action === 'candidate')
  assert.ok(JSON.stringify(s).length < 3500)
  const inst = slimSnapshotInstruments([{ key: 'BTCUSDT', label: 'BTC', market: 'crypto', kind: 'crypto', price: 100, pct24: 1, regime: 'trendUp', regimeLabel: '上升', lastBarTs: 1, signal: { net: 0.7, direction: 'long', conviction: 0.7, baseNet: 0.6, contributions: Array.from({ length: 30 }, (_, i) => ({ id: 'x' + i, reason: 'r'.repeat(200) })) }, features: { a: 1 }, plan: { a: 1 }, evidence: 'e' }])
  assert.equal(inst[0].signal.contributions, undefined); assert.equal(inst[0].signals, undefined); assert.equal(inst[0].signal.direction, 'long'); assert.equal(inst[0].lastBarTs, 1); assert.ok(JSON.stringify(inst).length < 400)
  const slimSnap = slimSnapshotPayload({ ts: 1, instruments: [{ key: 'X', price: 1, signal: { direction: 'long', contributions: ['x'.repeat(1000)] }, features: { a: 1 }, plan: { b: 1 } }], stats: { equity: 1 } })
  assert.equal(slimSnap.instruments[0].features, undefined); assert.ok(JSON.stringify(slimSnap).length < 300); assert.equal(slimSnap.stats.equity, 1)
})

test('1.0.125 memory maintenance: prune old decisions/snapshots, compact legacy big payloads, keep execution orders, checkpoint/WAL bounded', () => {
  const dir = join(ROOT, 'maint'); mkdirSync(dir, { recursive: true })
  const db = openMemoryDb(join(dir, 'memory.db'))
  const now = Date.now(); const old = now - 10 * 86400000
  const ins = db.prepare('INSERT INTO memory_events(event_id,type,occurred_at,payload,payload_hash,created_at) VALUES (?,?,?,?,?,?)')
  const bigSnap = { ts: old, equity: 1, instruments: Array.from({ length: 50 }, (_, i) => ({ key: 'K' + i, price: 1, features: { data: 'x'.repeat(300) }, plan: { data: 'y'.repeat(100) }, signal: { direction: 'long', contributions: Array.from({ length: 8 }, () => ({ reason: 'z'.repeat(200) })) } })) }
  const bigDec = { key: 'BTCUSDT', action: 'candidate', direction: 'long', signal: { net: 1, direction: 'long', contributions: Array.from({ length: 20 }, (_, i) => ({ id: 's' + i, reason: 'r'.repeat(200) })) }, reasoning: Array.from({ length: 20 }, (_, i) => ({ id: 's' + i, reason: 'r'.repeat(200) })), inputs: { key: 'BTCUSDT', price: 1, features: { a: 1 } }, outputs: { action: 'candidate' } }
  ins.run('snap-old', 'market.snapshot', old, JSON.stringify(bigSnap), 'h', old)
  ins.run('dec-old', 'decision', old, JSON.stringify(bigDec), 'h', old)
  ins.run('dec-recent', 'decision', now - HOUR, JSON.stringify(bigDec), 'h', now - HOUR)
  ins.run('exec-old', 'execution.order', old, JSON.stringify({ key: 'BTCUSDT', action: 'close', pnl: 1 }), 'h', old)
  const r = optimizeMemory({ db, now, vacuum: false, compact: true, doPrune: true, keepTickDays: 5, keepDecisionDays: 7 })
  assert.equal(r.ok, true)
  assert.equal(r.pruned.removedTicks, 1); assert.equal(r.pruned.removedDecisions, 1, 'old decision pruned; recent kept')
  assert.ok(r.compaction.changed >= 1, 'legacy payloads compacted')
  const left = db.prepare('SELECT event_id, payload FROM memory_events ORDER BY event_id').all()
  const ids = left.map(x => x.event_id)
  assert.deepEqual(ids.sort(), ['dec-recent', 'exec-old'], 'execution order kept, old high-frequency rows pruned')
  const recentPayload = JSON.parse(left.find(x => x.event_id === 'dec-recent').payload)
  assert.ok(JSON.stringify(recentPayload).length < JSON.stringify(bigDec).length * 0.6, 'recent decision payload compacted too')
  assert.equal(recentPayload.signal.contributions, undefined); assert.equal(recentPayload.inputs.price, 1)
  assert.ok(left.find(x => x.event_id === 'exec-old').payload.includes('"pnl":1'))
  assert.ok((db.prepare("SELECT value FROM memory_meta WHERE key = 'maintenance.payload_slim.v1'").get()?.value ?? '').includes('changed'))
  const second = compactMemoryPayloads({ db, now })
  assert.equal(second.skipped, true, 'one-time compaction guarded by meta')
  db.close()
  const idx = read('packages/d01-quant/index.js')
  assert.match(idx, /endpoint\('memory\/optimize'/)
  assert.match(idx, /memoryMaintenanceTick\(\{ db, now: Date\.now\(\) \}\)/)
  const store = read('packages/d01-quant/quant/memory/store.js')
  assert.match(store, /PRAGMA wal_autocheckpoint = 200/)
  assert.match(store, /removedDecisions/)
})
