/**
 * task-49 data retention governance tests (isolated temp state, no network, no default state).
 *
 * Covers: dry-run strictly read-only; warm→gz + rollup integrity; cold TTL only with
 * a rollup (and only for high-frequency detail); critical data never deleted
 * (orders/trades/sessions/notes/world-events archives/current run/forecasts/evidence);
 * hot trims (execution/world/messages/log); memory.snapshot archive+delete (>24h) and
 * backup/restore of memory.db; idempotent apply; corrupt files don't crash; archive
 * budget trims oldest high-freq detail first; capture 5-min/state-change sampling;
 * CLI --dry-run/--apply/--restore --state-dir; gz trades reader; storage API summary.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createHash, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..')
const BASE = mkdtempSync(join(tmpdir(), 'd01-retention-'))
process.env.D01_STATE_DIR = join(BASE, 'app') // archive.js / data-lifecycle.js read env at import time
delete process.env.D01_SNAPSHOT_SAMPLE_MINUTES

const R = await import('../packages/d01-quant/quant/retention.js')
const A = await import('../packages/d01-quant/quant/archive.js')
const C = await import('../packages/d01-quant/quant/memory/capture.js')
const { storageStatus } = await import('../packages/d01-quant/quant/data-lifecycle.js')
const { closeMemoryDb } = await import('../packages/d01-quant/quant/memory/store.js')

const NOW = Date.parse('2026-12-18T12:00:00Z')
const HOUR = 3600_000
const DAY = 86_400_000
const sha = f => createHash('sha256').update(readFileSync(f)).digest('hex')
const today = '2026-12-18'
const dAgo = n => new Date(NOW - n * DAY).toISOString().slice(0, 10)
const tsOf = (dayStr, h = 0, m = 0) => Date.parse(`${dayStr}T00:00:00Z`) + h * HOUR + m * 60_000

function mkdirs(root) {
  const st = join(root, 'state')
  for (const d of ['archive/equity', 'archive/events', 'archive/trades', 'archive/sessions', 'archive/notes', 'archive/strategies', 'yuanxi/macro/live', 'yuanxi/macro/run', 'yuanxi/run', 'yuanxi/macro/experience', 'archive/rollup']) mkdirSync(join(st, d), { recursive: true })
  return st
}
function wj(file, value) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)) }
function wjl(file, rows) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n') }
function readRows(dir, day) {
  const plain = join(dir, `${day}.jsonl`)
  const parse = text => text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  if (existsSync(plain)) return parse(readFileSync(plain, 'utf8'))
  const gz = join(dir, `${day}.jsonl.gz`)
  if (existsSync(gz)) return parse(gunzipSync(readFileSync(gz)).toString('utf8'))
  return null
}
function allArchRows(dir) {
  if (!existsSync(dir)) return []
  const rows = []
  for (const name of readdirSync(dir)) {
    if (!/\.jsonl(?:\.gz)?$/.test(name)) continue
    const f = join(dir, name)
    const text = name.endsWith('.gz') ? gunzipSync(readFileSync(f)).toString('utf8') : readFileSync(f, 'utf8')
    for (const line of text.split('\n')) { if (line.trim()) { try { rows.push(JSON.parse(line)) } catch {} } }
  }
  return rows
}
function treeHashes(root, { exclude = [] } = {}) {
  const out = {}
  const walk = dir => {
    if (!existsSync(dir)) return
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name)
      const rel = full.slice(root.length + 1).replace(/\\/g, '/')
      if (exclude.some(x => rel === x || rel.startsWith(x + '/'))) continue
      if (e.isDirectory()) walk(full)
      else out[rel] = sha(full)
    }
  }
  walk(root)
  return out
}
function makeMemoryDb(state, now) {
  const dbFile = join(state, 'memory.db')
  const db = new DatabaseSync(dbFile)
  db.exec(`CREATE TABLE memory_events (event_id TEXT PRIMARY KEY, type TEXT NOT NULL, schema_version INTEGER DEFAULT 2, workspace_id TEXT, run_id TEXT, trace_id TEXT, environment TEXT, occurred_at INTEGER NOT NULL, observed_at INTEGER, persist_seq INTEGER, parent_ids TEXT, payload TEXT, payload_hash TEXT, instrument TEXT, regime TEXT, strategy_id TEXT, model TEXT, status TEXT, availability TEXT, legacy INTEGER, source TEXT, created_at INTEGER)`)
  const ins = db.prepare('INSERT INTO memory_events(event_id,type,occurred_at,run_id,payload,created_at) VALUES (?,?,?,?,?,?)')
  // old snapshots (30h/29h ago → older than 24h hot window)
  for (let i = 0; i < 6; i += 1) ins.run(`old-snap-${i}`, 'market.snapshot', now - 30 * HOUR + i * 60_000, 'run-old', JSON.stringify({ ts: now - 30 * HOUR + i * 60_000, equity: 100 + i, note: 'x'.repeat(200) }), now)
  // recent snapshots (keep in hot)
  for (let i = 0; i < 3; i += 1) ins.run(`new-snap-${i}`, 'market.snapshot', now - 30 * 60_000 + i * 60_000, 'run-now', JSON.stringify({ ts: now - 30 * 60_000 + i * 60_000, equity: 200 + i }), now)
  // decisions/orders (never archived/deleted by retention)
  ins.run('dec-old-1', 'decision', now - 40 * HOUR, 'run-old', JSON.stringify({ action: 'watch' }), now)
  ins.run('dec-new-1', 'decision', now - 10 * 60_000, 'run-now', JSON.stringify({ action: 'long' }), now)
  ins.run('ord-old-1', 'execution.order', now - 40 * HOUR, 'run-old', JSON.stringify({ action: 'open' }), now)
  db.close()
}

// ===========================================================================
// main fixture (root = BASE/app so archive.js env matches)
// ===========================================================================
const MAIN = join(BASE, 'app')
const STATE = mkdirs(MAIN)
const D_OLD = dAgo(47) // 2026-11-01: cold TTL (only when rollup exists)
const D_WARM = dAgo(2) // 2026-12-16: compress to gz (critical trades only compressed)
let MAIN_BEFORE = {}

function buildMain() {
  // --- archive equity ---
  wjl(join(STATE, 'archive/equity', `${today}.jsonl`), Array.from({ length: 5 }, (_, i) => ({ ts: NOW - HOUR + i * 60_000, equity: 100 + i, pnl: i, pnlPct: 0.1 * i })))
  wjl(join(STATE, 'archive/equity', `${D_WARM}.jsonl`), Array.from({ length: 4 }, (_, i) => ({ ts: tsOf(D_WARM, 1, i * 10), equity: 90 + i, pnl: i })))
  wjl(join(STATE, 'archive/equity', `${D_OLD}.jsonl`), Array.from({ length: 3 }, (_, i) => ({ ts: tsOf(D_OLD, 1, i * 10), equity: 80 + i, pnl: i })))
  // --- archive events ---
  wjl(join(STATE, 'archive/events', `${today}.jsonl`), Array.from({ length: 4 }, (_, i) => ({ id: `evt-${i}`, ts: NOW - HOUR + i * 60_000, kind: 'decision', action: 'watch', status: 'near-threshold' })))
  wjl(join(STATE, 'archive/events', `${D_WARM}.jsonl`), Array.from({ length: 2 }, (_, i) => ({ id: `evt-w-${i}`, ts: tsOf(D_WARM, 2, i), kind: 'decision', action: 'watch', status: 'near-threshold' })))
  wjl(join(STATE, 'archive/events', `${D_OLD}.jsonl`), Array.from({ length: 2 }, (_, i) => ({ id: `evt-o-${i}`, ts: tsOf(D_OLD, 2, i), kind: 'decision', action: 'watch', status: 'near-threshold' })))
  // --- archive trades (CRITICAL: gz, never dropped) ---
  wjl(join(STATE, 'archive/trades', `${today}.jsonl`), [{ id: 'tr-1', ts: NOW - HOUR, kind: 'trade', action: 'open', key: 'AMZNUSDT', qty: 0.03, price: 260.18, fee: 0.004, status: 'filled' }, { id: 'tr-2', ts: NOW - 30 * 60_000, kind: 'trade', action: 'close', key: 'AMZNUSDT', pnl: -0.42, fee: 0.004, status: 'filled', qty: 0.03, price: 246.18 }])
  wjl(join(STATE, 'archive/trades', `${D_WARM}.jsonl`), [{ id: 'tr-w-1', ts: tsOf(D_WARM, 1), kind: 'trade', action: 'open', qty: 1, price: 10, fee: 0.1, status: 'filled' }, { id: 'tr-w-2', ts: tsOf(D_WARM, 2), kind: 'trade', action: 'close', qty: 1, price: 12, pnl: 2, fee: 0.1, status: 'filled' }])
  wjl(join(STATE, 'archive/trades', `${D_OLD}.jsonl`), [{ id: 'tr-o-1', ts: tsOf(D_OLD, 1), kind: 'trade', action: 'open', key: 'AMZNUSDT', qty: 0.01, price: 250, fee: 0.01, status: 'filled' }])
  // --- critical: sessions / notes / strategies ---
  wj(join(STATE, 'archive/sessions', '1797582956158.json'), { id: '1797582956158', startedAt: 1797582956158, review: { verdict: 'ok' } })
  wjl(join(STATE, 'archive/notes', `${D_OLD}.jsonl`), [{ id: 'note-1', ts: tsOf(D_OLD), text: 'keep the AMZN thesis' }])
  wjl(join(STATE, 'archive/strategies', `${D_OLD}.jsonl`), [{ id: 'strat-1', ts: tsOf(D_OLD), name: 'trend' }])
  // --- execution.json: 300 events, newest first; newest 60 within 1h; rest at -8h; keep 200 → archive 100 ---
  const events = []
  for (let i = 0; i < 300; i += 1) {
    const ts = i < 60 ? NOW - HOUR + i * 1000 : NOW - 8 * HOUR + (i - 60) * 1000
    events.push({ id: `ex-${i}`, ts, kind: i % 3 === 0 ? 'order' : 'decision', action: i % 3 === 0 ? 'open' : 'watch', status: 'filled', key: 'AMZNUSDT', reason: 'r'.repeat(40) })
  }
  wj(join(STATE, 'execution.json'), { events, updatedAt: NOW })
  // --- world-events: 150; keep 120 → archive 30 (archived, never dropped) ---
  const we = Array.from({ length: 150 }, (_, i) => ({ id: `we-${i}`, ts: NOW - (150 - i) * HOUR, updatedAt: new Date(NOW - (150 - i) * HOUR).toISOString(), layer: 'policy', dedupeKey: `dk-${i}`, title: `world event ${i}` }))
  wj(join(STATE, 'world-events.json'), { version: 1, updatedAt: new Date(NOW).toISOString(), events: we })
  wj(join(STATE, 'world-scenarios.json'), { version: 1, scenarios: [{ id: 'sc-1', title: 'AMZN earnings' }] })
  // --- messages: 130 → keep 100, archive 30 ---
  wj(join(STATE, 'messages.json'), { version: 1, updatedAt: new Date(NOW).toISOString(), items: Array.from({ length: 130 }, (_, i) => ({ id: `msg-${i}`, ts: NOW - (130 - i) * HOUR, text: `message ${i}` })) })
  // --- critical state files ---
  wj(join(STATE, 'orders.json'), { orders: [{ clientOrderId: 'AMZN-1', key: 'AMZNUSDT', status: 'filled', qty: 0.03, price: 260.18 }], updatedAt: NOW })
  wj(join(STATE, 'last-snapshot.json'), { ts: NOW, note: 'rewritten every tick, never archived' })
  wj(join(STATE, 'config.json'), { configVersion: 99, archive: { enabled: true } })
  // --- current run: forecasts/outcomes/experience/evolution/report are PROTECTED ---
  wjl(join(STATE, 'yuanxi/macro/live/forecasts.jsonl'), Array.from({ length: 12 }, (_, i) => ({ slot: NOW - i * HOUR, forecast: i })))
  wjl(join(STATE, 'yuanxi/macro/live/outcomes.jsonl'), Array.from({ length: 12 }, (_, i) => ({ slot: NOW - i * HOUR, outcome: i })))
  wjl(join(STATE, 'yuanxi/macro/experience/experience.jsonl'), Array.from({ length: 8 }, (_, i) => ({ id: `exp-${i}`, note: 'keep' })))
  wj(join(STATE, 'yuanxi/macro/evolution.json'), { version: 1, steps: 8 })
  wj(join(STATE, 'yuanxi/macro/report.json'), { ok: true })
  // live log: large but pid alive → protected
  writeFileSync(join(STATE, 'yuanxi/macro/live/log.jsonl'), Array.from({ length: 500 }, (_, i) => JSON.stringify({ i, msg: 'live loop log '.repeat(10) })).join('\n') + '\n')
  wj(join(STATE, 'yuanxi/macro/live/run.json'), { pid: process.pid, startedAt: NOW - 2 * HOUR })
  // training run log: large, pid dead → rotated
  writeFileSync(join(STATE, 'yuanxi/macro/run/log.jsonl'), Array.from({ length: 600 }, (_, i) => JSON.stringify({ i, msg: 'training log '.repeat(10) })).join('\n') + '\n')
  wj(join(STATE, 'yuanxi/macro/run/run.json'), { pid: 999999, startedAt: NOW - 5 * HOUR })
  writeFileSync(join(STATE, 'yuanxi/run/app-service.log'), 'service log '.repeat(200) + '\n')
  // task-50 trace ring: counted/tracked only, never trimmed/compressed by retention
  writeFileSync(join(STATE, 'yuanxi/decision-traces.jsonl'), Array.from({ length: 3 }, (_, i) => JSON.stringify({ id: `trace-${i}`, ts: NOW - i * 60_000 })).join('\n') + '\n')
  // --- synthetic memory.db with old/recent snapshots + decisions/orders ---
  makeMemoryDb(STATE, NOW)
  MAIN_BEFORE = treeHashes(MAIN)
}

test('dry-run is strictly read-only and reports the plan', () => {
  buildMain()
  const plan = R.planRetention({ stateDir: STATE, now: NOW, policy: { logRotateBytes: 32 * 1024, logKeepTailLines: 20 } })
  assert.equal(plan.ok, true)
  assert.equal(plan.dryRun, true)
  assert.equal(plan.stateDir, STATE)
  assert.equal(plan.memory.snapshots.olderThanCutoff, 6)
  assert.equal(plan.actions.execution.events, 100)
  assert.equal(plan.actions.world.events, 30)
  assert.equal(plan.actions.messages.events, 30)
  assert.equal(plan.actions.memory.rows, 6)
  assert.equal(plan.actions.ttl.length, 2, 'old equity+events TTL; trades critical never in TTL')
  assert.ok(plan.actions.ttl.every(t => ['equity', 'events'].includes(t.kind)))
  assert.ok(plan.actions.compress.some(c => c.kind === 'trades' && c.day === D_WARM), 'critical trades are gz-compressed (never dropped)')
  assert.ok(plan.actions.rollups.some(r => r.day === D_OLD))
  assert.ok(plan.actions.logs.some(l => l.name === 'macro-train-log'), 'dead training log rotated')
  assert.ok(plan.logs.some(l => l.name === 'macro-live-log' && l.protected), 'current live loop log protected')
  assert.ok(plan.logs.some(l => l.name === 'app-service-log' && l.protected))
  // dry-run must not write anything at all
  assert.deepEqual(treeHashes(MAIN), MAIN_BEFORE, 'dry-run changed no file (and created none)')
  assert.equal(existsSync(join(STATE, 'retention')), false)
  assert.equal(existsSync(join(STATE, 'retention-backup')), false)
  assert.equal(existsSync(join(STATE, 'archive/rollup/daily-2026-12-18.json')), false)
  // policy from config / explicit override
  const p2 = R.resolveRetentionPolicy({ stateDir: STATE, policy: { warmDays: 5, archiveBudgetMb: 80 } })
  assert.equal(p2.warmDays, 5)
  assert.equal(p2.coldDays, 30)
  assert.equal(p2.snapshotSampleMinutes, 5)
  assert.equal(p2.archiveBudgetMb, 80)
})

let APPLIED = null
test('apply: hot trims + memory snapshot archive + rollups + gz + TTL; critical untouched', () => {
  const policy = { logRotateBytes: 32 * 1024, logKeepTailLines: 20 }
  const res = R.runRetention({ mode: 'apply', stateDir: STATE, now: NOW, policy })
  APPLIED = res
  const det = res.details
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  assert.deepEqual(res.errors, [])
  assert.ok(res.backup.id.startsWith('retention-'))
  const backupDir = join(STATE, 'retention-backup', res.backup.id)
  assert.ok(existsSync(join(backupDir, 'manifest.json')))
  const manifest = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8'))
  for (const p of ['execution.json', 'world-events.json', 'messages.json', 'memory.db', 'yuanxi/macro/run/log.jsonl']) assert.ok(manifest.files.some(e => e.path === p), `backup contains ${p}`)

  // ---- execution: keep 200, archive 100 (all older than 6h), nothing lost ----
  const ex = JSON.parse(readFileSync(join(STATE, 'execution.json'), 'utf8'))
  assert.equal(ex.events.length, 200)
  const exArch = readRows(join(STATE, 'archive/execution'), today)
  assert.equal(exArch.length, 100)
  const allEx = new Set([...ex.events.map(e => e.id), ...exArch.map(e => e.id)])
  assert.equal(allEx.size, 300, 'all 300 execution events preserved (hot tail + archive gz)')
  assert.equal(det.execution.archived, 100)
  assert.ok(ex.events[0].id === 'ex-0' && ex.events[ex.events.length - 1].id === 'ex-199')
  assert.ok(exArch.some(e => e.id === 'ex-299'))

  // ---- world-events: keep newest 120, archive 30 (never dropped) ----
  const wdoc = JSON.parse(readFileSync(join(STATE, 'world-events.json'), 'utf8'))
  assert.equal(wdoc.events.length, 120)
  assert.equal(wdoc.events[0].id, 'we-149')
  const weArch = allArchRows(join(STATE, 'archive/world-events'))
  assert.equal(weArch.length, 30)
  assert.equal(new Set([...wdoc.events, ...weArch].map(e => e.id)).size, 150, 'all 150 world events archived or hot')

  // ---- messages: keep 100, archive 30 ----
  const mdoc = JSON.parse(readFileSync(join(STATE, 'messages.json'), 'utf8'))
  assert.equal(mdoc.items.length, 100)
  assert.equal(mdoc.items[0].id, 'msg-129')
  const mArch = allArchRows(join(STATE, 'archive/messages'))
  assert.equal(mArch.length, 30)
  assert.equal(new Set([...mdoc.items, ...mArch].map(m => m.id)).size, 130)

  // ---- memory snapshots: old 6 archived to gz then deleted; recent 3 + decisions/orders kept ----
  const db = new DatabaseSync(join(STATE, 'memory.db'), { readOnly: true })
  const oldLeft = db.prepare("SELECT COUNT(*) AS n FROM memory_events WHERE type='market.snapshot' AND occurred_at < ?").get(NOW - 24 * HOUR).n
  const recent = db.prepare("SELECT COUNT(*) AS n FROM memory_events WHERE type='market.snapshot' AND occurred_at >= ?").get(NOW - 24 * HOUR).n
  const decisions = db.prepare("SELECT COUNT(*) AS n FROM memory_events WHERE type='decision'").get().n
  const orderEvents = db.prepare("SELECT COUNT(*) AS n FROM memory_events WHERE type='execution.order'").get().n
  db.close()
  assert.equal(oldLeft, 0, 'old snapshots removed from hot DB after archive')
  assert.equal(recent, 3, 'recent snapshots kept hot')
  assert.equal(decisions, 2, 'decisions untouched')
  assert.equal(orderEvents, 1, 'execution.order untouched')
  const snapArch = readRows(join(STATE, 'archive/market-snapshots'), '2026-12-17')
  assert.equal(snapArch.length, 6)
  assert.equal(det.memory.rows, 6)
  assert.equal(det.memory.deleted, 6)
  const snapRollup = JSON.parse(readFileSync(join(STATE, 'archive/rollup/daily-2026-12-17.json'), 'utf8'))
  assert.equal(snapRollup.snapshots.count, 6)

  // ---- warm→cold gz + rollup integrity (D_WARM age 2) ----
  assert.equal(existsSync(join(STATE, 'archive/equity', `${D_WARM}.jsonl`)), false)
  assert.ok(existsSync(join(STATE, 'archive/equity', `${D_WARM}.jsonl.gz`)))
  assert.equal(readRows(join(STATE, 'archive/equity'), D_WARM).length, 4)
  assert.equal(readRows(join(STATE, 'archive/events'), D_WARM).length, 2)
  // critical trades older days are gz, never dropped
  assert.ok(existsSync(join(STATE, 'archive/trades', `${D_WARM}.jsonl.gz`)))
  assert.equal(readRows(join(STATE, 'archive/trades'), D_WARM).length, 2)
  assert.ok(existsSync(join(STATE, 'archive/trades', `${D_OLD}.jsonl.gz`)), 'old trades archived (gz), never deleted')
  assert.equal(readRows(join(STATE, 'archive/trades'), D_OLD).length, 1)
  // gz reader fallback in archive.js: tradesOf reads .jsonl.gz for old days
  assert.equal(A.tradesOf(D_WARM).length, 2)
  assert.equal(A.tradesOf(D_OLD).length, 1)

  // ---- cold TTL: old high-frequency equity/events dropped ONLY after rollup exists; trades/notes/sessions remain ----
  assert.equal(existsSync(join(STATE, 'archive/equity', `${D_OLD}.jsonl`)), false)
  assert.equal(existsSync(join(STATE, 'archive/equity', `${D_OLD}.jsonl.gz`)), false)
  assert.equal(existsSync(join(STATE, 'archive/events', `${D_OLD}.jsonl`)), false)
  const oldRollup = JSON.parse(readFileSync(join(STATE, 'archive/rollup/daily-' + D_OLD + '.json'), 'utf8'))
  assert.equal(oldRollup.equity.points, 3)
  assert.equal(oldRollup.events.count, 2)
  assert.equal(oldRollup.trades.count, 1)
  assert.ok(existsSync(join(STATE, 'archive/trades', `${D_OLD}.jsonl.gz`)), 'critical trades not dropped by TTL')
  assert.ok(existsSync(join(STATE, 'archive/notes', `${D_OLD}.jsonl`)), 'notes untouched')
  assert.ok(existsSync(join(STATE, 'archive/strategies', `${D_OLD}.jsonl`)), 'strategies untouched')
  assert.ok(existsSync(join(STATE, 'archive/sessions', '1797582956158.json')), 'sessions untouched')
  assert.equal(det.ttl.length, 2)
  assert.deepEqual(det.ttl.map(t => t.kind).sort(), ['equity', 'events'])

  // ---- rollups: daily + hourly, equity/trade/event stats ----
  const rd = JSON.parse(readFileSync(join(STATE, 'archive/rollup', `daily-${today}.json`), 'utf8'))
  assert.equal(rd.schema, 'd01.retention.rollup.v1')
  assert.equal(rd.equity.points, 5)
  assert.equal(rd.equity.open, 100)
  assert.equal(rd.equity.close, 104)
  assert.equal(rd.trades.count, 2)
  assert.equal(rd.trades.closes, 1)
  assert.equal(rd.trades.pnl, -0.42)
  assert.equal(rd.events.count, 4)
  assert.equal(rd.events.decisions, 4)
  assert.equal(rd.execution.count, 100, 'rollup includes freshly archived execution events')
  // world-events/messages archives span several UTC days: sum the rollups for those days
  const allDaily = readdirSync(join(STATE, 'archive/rollup')).filter(n => n.startsWith('daily-')).map(n => JSON.parse(readFileSync(join(STATE, 'archive/rollup', n), 'utf8')))
  assert.equal(allDaily.reduce((s, r) => s + (r.worldEvents?.count ?? 0), 0), 30, 'world-events rollup counts sum to 30 (never dropped)')
  assert.equal(allDaily.reduce((s, r) => s + (r.messages?.count ?? 0), 0), 30, 'messages rollup counts sum to 30')
  const rh = JSON.parse(readFileSync(join(STATE, 'archive/rollup', `hourly-${today}.json`), 'utf8'))
  assert.ok(Array.isArray(rh.hourly) && rh.hourly.length >= 1)
  assert.ok(rh.hourly.every(b => typeof b.hour === 'string' && b.points >= 0))

  // ---- logs: dead training log rotated+archived, live loop/app-service/current-run protected ----
  assert.ok(det.logs.some(l => l.file.includes('macro/run/log.jsonl')))
  const runLog = readFileSync(join(STATE, 'yuanxi/macro/run/log.jsonl'), 'utf8')
  assert.equal(runLog.trim().split('\n').length, 20, 'kept tail lines (clamped to logKeepTailLines min 20)')
  const logArch = readdirSync(join(STATE, 'archive/logs'))
  assert.ok(logArch.some(n => n.startsWith('macro-train-log-') && n.endsWith('.jsonl.gz')))
  const logGz = gunzipSync(readFileSync(join(STATE, 'archive/logs', logArch.find(n => n.startsWith('macro-train-log-'))))).toString('utf8')
  assert.equal(logGz.trim().split('\n').length, 600, 'full old log archived before truncation')
  assert.equal(readdirSync(join(STATE, 'yuanxi/macro/live')).some(n => n === 'log.jsonl'), true)

  // ---- critical data: content hashes unchanged for never-touched files ----
  for (const rel of ['orders.json', 'world-scenarios.json', 'last-snapshot.json', 'config.json', 'yuanxi/macro/live/forecasts.jsonl', 'yuanxi/macro/live/outcomes.jsonl', 'yuanxi/macro/experience/experience.jsonl', 'yuanxi/macro/evolution.json', 'yuanxi/macro/report.json', 'yuanxi/macro/live/log.jsonl', 'yuanxi/macro/live/run.json', 'yuanxi/run/app-service.log', 'yuanxi/decision-traces.jsonl', 'archive/sessions/1797582956158.json', 'archive/notes/2026-11-01.jsonl', 'archive/strategies/2026-11-01.jsonl']) {
    assert.equal(sha(join(STATE, rel)), MAIN_BEFORE[`state/${rel}`], `${rel} must be untouched`)
  }
  assert.equal(det.memory.vacuumed === true || det.memory.vacuumed === false, true)

  // ---- storage API summary (data-lifecycle storageStatus.retention + tracks.decisionTraces) ----
  const st = R.retentionStatus({ stateDir: STATE, now: NOW })
  assert.ok(st.lastRunAt)
  assert.ok(st.tiers.archive > 0 && st.tiers.cold > 0)
  assert.equal(st.tracks.decisionTraces.exists, true)
  assert.equal(st.tracks.decisionTraces.rows, 3)
  assert.equal(st.tracks.decisionTraces.ringMax, 300)
  const ss = storageStatus()
  assert.ok(ss.retention && ss.retention.ok !== false, 'storage/status includes retention summary')
  assert.ok(ss.retention.tiers.archive >= st.tiers.archive)
  assert.equal(ss.retention.policy.warmDays, 2)
  assert.ok(ss.retention.nextDueAt)
})

test('apply is idempotent: second run is a no-op, no new backup, identical hashes', () => {
  assert.ok(APPLIED)
  const before = treeHashes(MAIN, { exclude: ['state/retention/status.json'] })
  const policy2 = { logRotateBytes: 32 * 1024, logKeepTailLines: 20 }
  const res2 = R.runRetention({ mode: 'apply', stateDir: STATE, now: NOW, policy: policy2 })
  assert.equal(res2.ok, true)
  assert.equal(res2.noop, true)
  assert.equal(res2.backup, null)
  assert.equal(res2.summary.actionCount, 0)
  const after = treeHashes(MAIN, { exclude: ['state/retention/status.json'] })
  assert.deepEqual(after, before, 'second apply changed nothing (no data mutation, no new backup)')
  const backups = readdirSync(join(STATE, 'retention-backup'))
  assert.equal(backups.length, 1)
  // status reflects noop run + history
  const status = JSON.parse(readFileSync(join(STATE, 'retention/status.json'), 'utf8'))
  assert.equal(status.ok, true)
  assert.equal(status.noop, true)
  assert.ok(Array.isArray(status.runs) && status.runs.length >= 2)
})

test('backup restore recovers trimmed/compressed/deleted data and memory.db rows', () => {
  const res = APPLIED
  const backupDir = join(STATE, 'retention-backup', res.backup.id)
  const manifest = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8'))
  // exercise further damage after apply: corrupt a hot file, then restore must bring back backup copies
  writeFileSync(join(STATE, 'execution.json'), '{"events":[]}')
  // restore is a maintenance-window operation: close the in-process DB handle first
  // (the CLI --restore runs in its own process; stop D-01 before restoring memory.db).
  try { closeMemoryDb() } catch {}
  const restored = R.restoreRetentionBackup({ backup: res.backup.id, stateDir: STATE })
  assert.equal(restored.ok, true, JSON.stringify(restored.errors))
  assert.ok(restored.restored.includes('execution.json'))
  assert.ok(restored.restored.includes('memory.db'))
  // every file in the manifest is byte-identical to the pre-apply hash
  for (const entry of manifest.files) {
    const rel = entry.path
    if (rel === 'memory.db') continue // VACUUM INTO snapshot differs byte-wise; rows verified below
    assert.equal(sha(join(STATE, rel)), MAIN_BEFORE[`state/${rel}`], `restored ${rel} matches pre-apply`)
  }
  // old snapshot rows are back in memory.db after restore
  const db = new DatabaseSync(join(STATE, 'memory.db'), { readOnly: true })
  const oldSnaps = db.prepare("SELECT COUNT(*) AS n FROM memory_events WHERE type='market.snapshot' AND occurred_at < ?").get(NOW - 24 * HOUR).n
  db.close()
  assert.equal(oldSnaps, 6, 'restoring memory.db brings back archived snapshot rows')
  // restored old plain files exist again; derived gz/rollups remain as harmless extra archive copies
  assert.ok(existsSync(join(STATE, 'archive/equity', `${D_OLD}.jsonl`)))
  assert.ok(existsSync(join(STATE, 'archive/rollup', `daily-${D_OLD}.json`)))
  // unknown backup id is a clean error
  assert.equal(R.restoreRetentionBackup({ backup: 'nope', stateDir: STATE }).ok, false)
  assert.equal(R.restoreRetentionBackup({ backup: '../x', stateDir: STATE }).ok, false)
})

// ===========================================================================
// corrupt / unreadable files: never crash, never overwrite the corrupt source
// ===========================================================================
test('corrupt JSON/JSONL files are skipped with warnings and left untouched', () => {
  const root = join(BASE, 'corrupt')
  const st = mkdirs(root)
  writeFileSync(join(st, 'execution.json'), '{not-json')
  writeFileSync(join(st, 'world-events.json'), '{"events": [')
  writeFileSync(join(st, 'messages.json'), '{"items": 1}')
  wjl(join(st, 'archive/equity', `${dAgo(5)}.jsonl`), [{ ts: tsOf(dAgo(5)), equity: 1 }])
  writeFileSync(join(st, 'archive/equity', `${dAgo(5)}.jsonl`), '{"ts":1,"equity":2}\nNOT JSON\n{"ts":2,"equity":3}\n')
  const badEx = sha(join(st, 'execution.json')); const badWe = sha(join(st, 'world-events.json'))
  const plan = R.planRetention({ stateDir: st, now: NOW })
  assert.equal(plan.ok, true)
  assert.ok(plan.warnings.some(w => w.includes('execution.json')))
  assert.ok(plan.warnings.some(w => w.includes('world-events.json')))
  assert.equal(plan.actions.execution, null)
  assert.equal(plan.actions.world, null)
  const res = R.runRetention({ mode: 'apply', stateDir: st, now: NOW, policy: { warmDays: 2 } })
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  assert.equal(sha(join(st, 'execution.json')), badEx, 'corrupt execution.json is not overwritten')
  assert.equal(sha(join(st, 'world-events.json')), badWe, 'corrupt world-events.json is not overwritten')
  // tolerant jsonl compression + rollup still worked for the readable lines
  const rows = readRows(join(st, 'archive/equity'), dAgo(5))
  assert.equal(rows.length, 2)
  const roll = JSON.parse(readFileSync(join(st, 'archive/rollup', `daily-${dAgo(5)}.json`), 'utf8'))
  assert.equal(roll.equity.points, 2)
})

// ===========================================================================
// budget: trim oldest high-frequency detail first; never critical
// ===========================================================================
test('over-budget archive trims oldest high-frequency detail only (trades/sessions/rollups kept)', () => {
  const root = join(BASE, 'budget')
  const st = mkdirs(root)
  const days = [dAgo(10), dAgo(9), dAgo(8)]
  for (const day of days) {
    const rows = Array.from({ length: 60 }, (_, i) => ({ ts: tsOf(day, 1, i), equity: 100 + i, pad: randomBytes(1200).toString('hex') }))
    wjl(join(st, 'archive/equity', `${day}.jsonl`), rows)
    wjl(join(st, 'archive/trades', `${day}.jsonl`), [{ id: `t-${day}`, ts: tsOf(day), action: 'open', status: 'filled', qty: 1, price: 10, fee: 0.1 }])
  }
  wj(join(st, 'archive/sessions', 's-budget.json'), { id: 's-budget', review: { verdict: 'keep' } })
  wj(join(st, 'config.json'), { configVersion: 99 })
  const policy = { archiveBudgetMb: 0.11, warmDays: 2, coldDays: 30, rollupDays: 90 } // ~115KB budget: gz detail 2-3 days exceeds it, newest fits
  const plan = R.planRetention({ stateDir: st, now: NOW, policy })
  assert.equal(plan.actions.compress.filter(c => c.kind === 'equity').length, 3)
  assert.equal(plan.actions.compress.filter(c => c.kind === 'trades').length, 3)
  const res = R.runRetention({ mode: 'apply', stateDir: st, now: NOW, policy })
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  const trims = res.details.budgetTrims
  assert.ok(trims.length >= 1, 'budget trimming happened')
  assert.ok(trims.every(t => t.kind === 'equity'), 'only high-frequency non-critical detail trimmed')
  assert.ok(trims.every(t => !t.path.includes('trades') && !t.path.includes('sessions') && !t.path.includes('rollup')))
  // oldest detail trimmed first; newest day's equity stays
  const trimmedDays = trims.map(t => t.day).sort()
  assert.deepEqual(trimmedDays, days.slice(0, trimmedDays.length).sort(), 'trimmed in oldest-first order')
  assert.ok(trimmedDays.includes(days[0]))
  assert.ok(existsSync(join(st, 'archive/equity', `${days[2]}.jsonl.gz`)), 'newest detail remains')
  assert.ok(!existsSync(join(st, 'archive/equity', `${days[0]}.jsonl.gz`)), 'oldest detail removed after rollup')
  // rollups exist for every trimmed day; critical files kept
  for (const d of days) assert.ok(existsSync(join(st, 'archive/rollup', `daily-${d}.json`)), `rollup ${d} exists`)
  for (const d of days) assert.ok(existsSync(join(st, 'archive/trades', `${d}.jsonl.gz`)), 'critical trades kept as gz')
  assert.ok(existsSync(join(st, 'archive/sessions', 's-budget.json')))
  const stInfo = R.retentionStatus({ stateDir: st, now: NOW })
  assert.ok(stInfo.tiers.archive <= Math.round(policy.archiveBudgetMb * 1024 * 1024), `archive ${stInfo.tiers.archive} within budget`)
})

// ===========================================================================
// capture sampling: first tick / state change / interval; decisions unaffected
// ===========================================================================
test('market.snapshot sampling: first tick, state change, 5-minute interval, new run; env override', () => {
  const t = 1_800_000_000_000
  const base = { config: { memory: { retention: { snapshotMinutes: 5 } } }, session: { runId: 'run-a', status: 'running' }, stats: { openPositions: [], trades: 2, wins: 1, losses: 1 }, frozen: false, risk: { level: 'normal' }, strategies: { disabled: [] }, venue: { live: true } }
  const state = { runId: null, lastAt: 0, fingerprint: null, skipped: 0, captured: 0 }
  let d = C.shouldCaptureSnapshot(base, t, state)
  assert.equal(d.capture, true); assert.equal(d.reason, 'first_tick')
  C.recordSnapshotDecision(base, d, t, state)
  assert.equal(state.captured, 1)
  // same state 10s later -> sampled out
  d = C.shouldCaptureSnapshot({ ...base, stats: { ...base.stats, equity: 123.45 } }, t + 10_000, state)
  assert.equal(d.capture, false); assert.equal(d.reason, 'sampled')
  C.recordSnapshotDecision(base, d, t + 10_000, state)
  assert.equal(state.skipped, 1)
  // state change: position opened -> immediately captured
  const withPos = { ...base, stats: { ...base.stats, openPositions: [{ key: 'AMZNUSDT', side: 'long', qty: 0.03 }] } }
  d = C.shouldCaptureSnapshot(withPos, t + 20_000, state)
  assert.equal(d.capture, true); assert.equal(d.reason, 'state_changed')
  C.recordSnapshotDecision(withPos, d, t + 20_000, state)
  // state change: freeze / risk level / trade count
  assert.equal(C.shouldCaptureSnapshot({ ...withPos, frozen: true }, t + 25_000, state).capture, true)
  assert.equal(C.shouldCaptureSnapshot({ ...withPos, risk: { level: 'caution' } }, t + 25_000, state).capture, true)
  assert.equal(C.shouldCaptureSnapshot({ ...withPos, stats: { ...withPos.stats, trades: 3 } }, t + 25_000, state).capture, true)
  // same state 4m59s later -> still sampled; at 5m -> interval
  d = C.shouldCaptureSnapshot(withPos, t + 20_000 + 5 * 60_000 - 1000, state)
  assert.equal(d.capture, false)
  d = C.shouldCaptureSnapshot(withPos, t + 20_000 + 5 * 60_000, state)
  assert.equal(d.capture, true); assert.equal(d.reason, 'interval')
  C.recordSnapshotDecision(withPos, d, t + 20_000 + 5 * 60_000, state)
  // new run always first tick
  d = C.shouldCaptureSnapshot({ ...withPos, session: { runId: 'run-b', status: 'running' } }, t + 21 * 60_000, state)
  assert.equal(d.capture, true); assert.equal(d.reason, 'first_tick')
  // sampling disabled via env=0
  process.env.D01_SNAPSHOT_SAMPLE_MINUTES = '0'
  try {
    d = C.shouldCaptureSnapshot(base, t + 22 * 60_000, { runId: 'run-a', lastAt: t, fingerprint: 'same' })
    assert.equal(d.capture, true); assert.equal(d.reason, 'sampling_disabled')
  } finally { delete process.env.D01_SNAPSHOT_SAMPLE_MINUTES }
  // config override minutes
  const p1 = C.snapshotSamplePolicy({ config: { memory: { retention: { snapshotMinutes: 1 } } } })
  assert.equal(p1.intervalMs, 60_000)
  const p0 = C.snapshotSamplePolicy({ config: { retention: { sample: { snapshotMinutes: 0 } } } })
  assert.equal(p0.enabled, false)
  // fingerprint ignores equity noise, includes positions
  assert.equal(C.snapshotFingerprint(base), C.snapshotFingerprint({ ...base, stats: { ...base.stats, equity: 999999 } }))
  assert.notEqual(C.snapshotFingerprint(base), C.snapshotFingerprint(withPos))
  // reset test hook
  C.resetSnapshotSamplingForTests()
  assert.equal(C.snapshotSamplingStats().captured, 0)
})

// ===========================================================================
// CLI: --dry-run (no writes) / --apply / --restore / --state-dir (root or state) / --now / --json
// ===========================================================================
test('CLI dry-run/apply/restore with --state-dir and --now', () => {
  const root = join(BASE, 'cli')
  const st = mkdirs(root)
  wjl(join(st, 'archive/equity', `${dAgo(3)}.jsonl`), [{ ts: tsOf(dAgo(3), 1), equity: 10 }, { ts: tsOf(dAgo(3), 2), equity: 11 }])
  wjl(join(st, 'archive/trades', `${dAgo(3)}.jsonl`), [{ id: 'ct-1', ts: tsOf(dAgo(3), 1), action: 'open', status: 'filled', qty: 1, price: 5, fee: 0.01 }])
  wj(join(st, 'orders.json'), { orders: [{ id: 'AMZN-keep' }] })
  wj(join(st, 'config.json'), { configVersion: 99 })
  const script = join(REPO, 'scripts', 'data-retention.mjs')
  const run = args => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, D01_STATE_DIR: '' } })
  const nowIso = new Date(NOW).toISOString()
  // dry-run via actual state dir path (accepts …/state as well as root)
  const before = treeHashes(root)
  const dry = run(['--dry-run', '--state-dir', st, '--now', nowIso, '--json'])
  assert.equal(dry.status, 0, dry.stderr)
  const plan = JSON.parse(dry.stdout)
  assert.equal(plan.dryRun, true)
  assert.equal(plan.stateDir, st)
  assert.ok(plan.actions.compress.length >= 1)
  assert.deepEqual(treeHashes(root), before, 'CLI dry-run created/changed nothing')
  assert.equal(existsSync(join(st, 'retention')), false)
  // apply
  const ap = run(['--apply', '--state-dir', st, '--now', nowIso, '--json'])
  assert.equal(ap.status, 0, ap.stderr)
  const applied = JSON.parse(ap.stdout)
  assert.equal(applied.ok, true)
  assert.ok(applied.backup?.id)
  assert.ok(existsSync(join(st, 'retention/status.json')))
  // trades are never deleted by CLI apply; equity compressed
  assert.ok(existsSync(join(st, 'archive/trades', `${dAgo(3)}.jsonl.gz`)))
  assert.ok(existsSync(join(st, 'archive/equity', `${dAgo(3)}.jsonl.gz`)))
  // second apply noop
  const ap2 = run(['--apply', '--state-dir', st, '--now', nowIso, '--json'])
  assert.equal(ap2.status, 0, ap2.stderr)
  assert.equal(JSON.parse(ap2.stdout).noop, true)
  // restore via CLI
  const rs = run(['--restore', applied.backup.id, '--state-dir', root, '--json'])
  assert.equal(rs.status, 0, rs.stderr)
  const restored = JSON.parse(rs.stdout)
  assert.equal(restored.ok, true)
  assert.ok(existsSync(join(st, 'archive/equity', `${dAgo(3)}.jsonl`)), 'original plain file restored')
  assert.equal(sha(join(st, 'orders.json')), before['state/orders.json'])
  // invalid now → usage error (non-zero)
  const bad = run(['--dry-run', '--now', 'not-a-date'])
  assert.notEqual(bad.status, 0)
})

test('static wiring: retention route/auto-schedule + CloudCard storage summary (no run-control/trace rewrite)', () => {
  const idx = readFileSync(join(REPO, 'packages/d01-quant/index.js'), 'utf8')
  assert.ok(idx.includes("endpoint('storage/retention'"))
  assert.ok(idx.includes("endpoint('storage/retention/run'"))
  assert.ok(idx.includes('retentionAutoTick()'))
  assert.ok(idx.includes("'d01-quant: retention auto'"))
  const client = readFileSync(join(REPO, 'packages/d01-quant/client.js'), 'utf8')
  assert.ok(client.includes('storage.retention'))
  assert.ok(client.includes('storage/retention/run'))
  assert.ok(client.includes('存储与保留'))
  const dl = readFileSync(join(REPO, 'packages/d01-quant/quant/data-lifecycle.js'), 'utf8')
  assert.ok(dl.includes('retentionStatus'))
  const cap = readFileSync(join(REPO, 'packages/d01-quant/quant/memory/capture.js'), 'utf8')
  assert.ok(cap.includes('shouldCaptureSnapshot'))
  assert.ok(cap.includes("insertTick(db, snapshot)"))
})

test('cleanup temp dirs', () => {
  try { rmSync(BASE, { recursive: true, force: true }) } catch {}
})
