/**
 * D-01 data lifecycle / retention governance (task-49).
 *
 * The cockpit accumulates a few high-frequency, low-long-term-value streams
 * (per-tick market snapshots in memory.db, per-tick equity/event archives,
 * execution trail, world events, logs) next to critical audit/training data
 * (orders, trades, fills, notes, experiences, evolution, lineage, evidence,
 * scenarios, models, current forecast run).  This module implements one
 * auditable policy:
 *
 *   hot   recent 24h / bounded tails, used by the live UI and loops
 *   warm  last `warmDays` day-detail files stay plain `.jsonl`
 *   cold  older day files become `.jsonl.gz`; daily/hourly rollups are kept
 *   drop  high-frequency detail older than `coldDays` may be removed ONLY when
 *         a rollup for that day exists; critical data is NEVER removed
 *
 * Safety:
 *   - `--dry-run` (default for `planRetention`) is strictly read-only.
 *   - `--apply` first writes a backup under `state/retention-backup/<id>/`
 *     (manifest with sha256 + copies; memory.db via VACUUM INTO), then writes
 *     gz/rollups atomically (tmp -> rename), verifies gz, and only then
 *     removes/replaces sources.  Repeated runs are idempotent.
 *   - Corrupt/unreadable files are skipped and reported; they never abort the
 *     whole run and are never overwritten.
 *   - A process lock (`state/retention/run.lock`, stale 15 min) prevents
 *     concurrent apply runs.  Retention never throws into a trading tick:
 *     `retentionAutoTick()` catches everything.
 *
 * The retention budget/rollup files live under `state/archive/`; the cold
 * event/training store owned by data-lifecycle.js (`D01_COLD_DIR`) is left
 * untouched (its own maintain path still applies).
 */
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { stateDir } from './paths.js'

export const RETENTION_SCHEMA = 'd01.retention.v1'
export const ROLLUP_SCHEMA = 'd01.retention.rollup.v1'
export const BACKUP_SCHEMA = 'd01.retention.backup.v1'

export const DEFAULT_RETENTION_POLICY = Object.freeze({
  version: 1,
  warmDays: 2,                 // last N days keep plain .jsonl
  coldDays: 30,                // high-frequency detail TTL (only after rollup exists)
  rollupDays: 90,              // keep daily/hourly rollups
  snapshotHotHours: 24,        // memory_events market.snapshot hot window
  snapshotSampleMinutes: 5,    // capture sampling interval (see memory/capture.js)
  executionKeep: 200,          // execution.json hot tail
  executionMinAgeHours: 6,     // only archive execution events older than this
  worldEventsKeep: 120,        // world-events.json hot tail (older archived, never dropped)
  messagesKeep: 100,           // messages.json hot tail (older archived, never dropped)
  logRotateBytes: 512 * 1024,  // rotate inactive logs above this size
  logKeepTailLines: 200,
  archiveBudgetMb: 150,        // soft archive budget (trim oldest high-freq detail first)
  // 1.0.104: keep only the newest retention backup (one rollback point). Older
  // full copies are never read by evolution/trading and were 5 × ~150MB.
  backupKeep: 1,
  autoIntervalHours: 6,
  auto: true,
  vacuum: true,
})

// Day-detail directories.  `critical: true` means files are gz-compressed when
// older than warmDays but NEVER deleted by TTL/budget trimming.
const DETAIL_KINDS = [
  { kind: 'equity', critical: false, rollupKey: 'equity' },
  { kind: 'events', critical: false, rollupKey: 'events' },
  { kind: 'execution', critical: false, rollupKey: 'execution' },
  { kind: 'market-snapshots', critical: false, rollupKey: 'snapshots' },
  // world events, messages and trades are CRITICAL: gz-compressed when old, archived, NEVER TTL/budget-trimmed.
  { kind: 'world-events', critical: true, rollupKey: 'worldEvents' },
  { kind: 'messages', critical: true, rollupKey: 'messages' },
  { kind: 'trades', critical: true, rollupKey: 'trades' },
]
const CRITICAL_ARCHIVE_DIRS = ['trades', 'sessions', 'notes', 'strategies', 'rollup', 'logs']

const HOUR = 3600_000
const DAY = 86_400_000

// ---------------------------------------------------------------------------
// small utilities
// ---------------------------------------------------------------------------

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

export function sha256File(file) {
  try { return sha256(readFileSync(file)) } catch { return null }
}

function readJson(file, fallback = null) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback }
}

function writeJsonAtomic(file, value, pretty = false) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  writeFileSync(tmp, JSON.stringify(value, null, pretty ? 1 : 0))
  renameSync(tmp, file)
}

function writeTextAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}

function sizeOf(file) {
  try { return statSync(file).size } catch { return 0 }
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  let entries = []
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    const full = join(dir, e.name)
    if (e.isDirectory()) walkFiles(full, out)
    else if (e.isFile()) out.push(full)
  }
  return out
}

function bytesOf(dir) {
  return walkFiles(dir).reduce((sum, f) => sum + sizeOf(f), 0)
}

function dayOf(ms) {
  return new Date(Number(ms)).toISOString().slice(0, 10)
}

function hourOf(ms) {
  return new Date(Number(ms)).toISOString().slice(0, 13)
}

function dayStartMs(day) {
  const t = Date.parse(`${day}T00:00:00Z`)
  return Number.isFinite(t) ? t : null
}

function daysBetween(dayA, dayB) {
  const a = dayStartMs(dayA)
  const b = dayStartMs(dayB)
  if (a == null || b == null) return null
  return Math.round((b - a) / DAY)
}

function isoNow(ms) {
  return new Date(Number(ms)).toISOString()
}

function stampFor(ms) {
  return new Date(Number(ms)).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
}

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function clampNum(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

/** Merge defaults <- config.retention (or config.memory.retention) <- explicit policy. */
export function resolveRetentionPolicy({ stateDir: root = stateDir(), policy = null } = {}) {
  const config = readJson(join(root, 'config.json'), {}) ?? {}
  const fromConfig = (config.retention && typeof config.retention === 'object' && !Array.isArray(config.retention))
    ? config.retention
    : ((config.memory && config.memory.retention && typeof config.memory.retention === 'object') ? config.memory.retention : {})
  const merged = { ...DEFAULT_RETENTION_POLICY, ...fromConfig, ...(policy && typeof policy === 'object' ? policy : {}) }
  const out = {
    version: 1,
    warmDays: clampInt(merged.warmDays, 0, 365, DEFAULT_RETENTION_POLICY.warmDays),
    coldDays: clampInt(merged.coldDays, 1, 3650, DEFAULT_RETENTION_POLICY.coldDays),
    rollupDays: clampInt(merged.rollupDays, 1, 3650, DEFAULT_RETENTION_POLICY.rollupDays),
    snapshotHotHours: clampNum(merged.snapshotHotHours, 1, 24 * 30, DEFAULT_RETENTION_POLICY.snapshotHotHours),
    snapshotSampleMinutes: clampNum(merged.snapshotSampleMinutes, 0.5, 24 * 60, DEFAULT_RETENTION_POLICY.snapshotSampleMinutes),
    executionKeep: clampInt(merged.executionKeep, 20, 5000, DEFAULT_RETENTION_POLICY.executionKeep),
    executionMinAgeHours: clampNum(merged.executionMinAgeHours, 0, 24 * 30, DEFAULT_RETENTION_POLICY.executionMinAgeHours),
    worldEventsKeep: clampInt(merged.worldEventsKeep, 10, 5000, DEFAULT_RETENTION_POLICY.worldEventsKeep),
    messagesKeep: clampInt(merged.messagesKeep, 10, 5000, DEFAULT_RETENTION_POLICY.messagesKeep),
    logRotateBytes: clampInt(merged.logRotateBytes, 32 * 1024, 1024 * 1024 * 1024, DEFAULT_RETENTION_POLICY.logRotateBytes),
    logKeepTailLines: clampInt(merged.logKeepTailLines, 20, 20000, DEFAULT_RETENTION_POLICY.logKeepTailLines),
    archiveBudgetMb: clampNum(merged.archiveBudgetMb, 0.001, 1024 * 1024, DEFAULT_RETENTION_POLICY.archiveBudgetMb),
    backupKeep: clampInt(merged.backupKeep, 1, 50, DEFAULT_RETENTION_POLICY.backupKeep),
    autoIntervalHours: clampNum(merged.autoIntervalHours, 0.25, 168, DEFAULT_RETENTION_POLICY.autoIntervalHours),
    auto: merged.auto !== false,
    vacuum: merged.vacuum !== false,
  }
  return out
}

export function retentionRoots(root = stateDir()) {
  const r = resolve(String(root))
  return {
    state: r,
    retention: join(r, 'retention'),
    status: join(r, 'retention', 'status.json'),
    lock: join(r, 'retention', 'run.lock'),
    backups: join(r, 'retention-backup'),
    archive: join(r, 'archive'),
    rollup: join(r, 'archive', 'rollup'),
    memoryDb: join(r, 'memory.db'),
  }
}

// ---------------------------------------------------------------------------
// gz helpers
// ---------------------------------------------------------------------------

function gzPathFor(file) {
  return `${file}.gz`
}

function gunzipTextFile(file) {
  return gunzipSync(readFileSync(file)).toString('utf8')
}

/** Read a day-detail file whether it is plain `.jsonl` or `.jsonl.gz`; tolerant per line. */
function readJsonlFile(file) {
  if (!existsSync(file)) return { rows: [], bad: 0, bytes: 0, exists: false }
  let text
  try {
    text = file.endsWith('.gz') ? gunzipTextFile(file) : readFileSync(file, 'utf8')
  } catch {
    return { rows: [], bad: 1, bytes: sizeOf(file), exists: true, error: 'unreadable' }
  }
  const rows = []
  let bad = 0
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim()
    if (!s) continue
    try {
      const row = JSON.parse(s)
      if (row && typeof row === 'object') rows.push(row)
      else bad += 1
    } catch { bad += 1 }
  }
  return { rows, bad, bytes: sizeOf(file), exists: true }
}

function dayFileCandidates(dir, day) {
  return [join(dir, `${day}.jsonl`), join(dir, `${day}.jsonl.gz`)]
}

function readDayRows(dir, day) {
  // plain jsonl wins (it is the newer/active source); else gz.
  const plain = join(dir, `${day}.jsonl`)
  if (existsSync(plain)) return readJsonlFile(plain)
  const gz = join(dir, `${day}.jsonl.gz`)
  if (existsSync(gz)) return readJsonlFile(gz)
  return { rows: [], bad: 0, bytes: 0, exists: false }
}

/** Atomically write (or merge) rows into archive/<kind>/<day>.jsonl.gz. */
function writeDayGz(dir, day, rows, { merge = true, keyField = 'id' } = {}) {
  const target = join(dir, `${day}.jsonl.gz`)
  mkdirSync(dir, { recursive: true })
  let existing = []
  if (merge && existsSync(target)) existing = readJsonlFile(target).rows
  const seen = new Set()
  const merged = []
  const keyOf = r => {
    const k = keyField && r && r[keyField] != null ? String(r[keyField]) : null
    return k
  }
  for (const r of [...existing, ...rows]) {
    const k = keyOf(r)
    if (k != null) {
      if (seen.has(k)) continue
      seen.add(k)
    }
    merged.push(r)
  }
  const text = merged.map(r => JSON.stringify(r)).join('\n') + (merged.length ? '\n' : '')
  const gz = gzipSync(Buffer.from(text, 'utf8'), { level: 6 })
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, gz)
  // verify before publishing
  const check = gunzipSync(readFileSync(tmp)).toString('utf8')
  if (check !== text) { try { rmSync(tmp, { force: true }) } catch {} throw new Error(`gz verify failed: ${target}`) }
  renameSync(tmp, target)
  return { path: target, rows: merged.length, added: merged.length - existing.length, bytes: sizeOf(target), fromRows: existing.length }
}

function appendTextGz(target, text) {
  // Merge old gz text + new text as lines; used by logs (not deduped).
  mkdirSync(dirname(target), { recursive: true })
  const old = existsSync(target) ? gunzipTextFile(target) : ''
  const merged = old + text
  const gz = gzipSync(Buffer.from(merged, 'utf8'), { level: 6 })
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, gz)
  if (gunzipSync(readFileSync(tmp)).toString('utf8') !== merged) { try { rmSync(tmp, { force: true }) } catch {} throw new Error(`gz verify failed: ${target}`) }
  renameSync(tmp, target)
  return { path: target, bytes: sizeOf(target) }
}

// ---------------------------------------------------------------------------
// memory.db inspection / snapshot archive (node:sqlite, WAL-safe)
// ---------------------------------------------------------------------------

function pidAlive(pid) {
  const n = Number(pid)
  if (!Number.isFinite(n) || n <= 0) return false
  try { process.kill(n, 0); return true } catch (e) { return e && e.code === 'EPERM' }
}

function memoryDbFile(root) {
  return join(root, 'memory.db')
}

/** Read-only inventory of memory_events + snapshot archival candidates. */
function inspectMemory(root, policy, now) {
  const dbFile = memoryDbFile(root)
  if (!existsSync(dbFile)) return { available: false }
  const cutoff = now - policy.snapshotHotHours * HOUR
  let db = null
  try {
    db = new DatabaseSync(dbFile, { readOnly: true })
    const byType = {}
    const stmt = db.prepare('SELECT type, COUNT(*) AS n, COALESCE(SUM(LENGTH(payload)),0) AS bytes FROM memory_events GROUP BY type ORDER BY n DESC')
    for (const r of stmt.all()) byType[String(r.type)] = { rows: Number(r.n), bytes: Number(r.bytes) }
    const snap = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(payload)),0) AS bytes, MIN(occurred_at) AS minTs, MAX(occurred_at) AS maxTs FROM memory_events WHERE type = 'market.snapshot'").get()
    const old = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(payload)),0) AS bytes FROM memory_events WHERE type = 'market.snapshot' AND occurred_at < ?").get(cutoff)
    const dayRows = db.prepare("SELECT occurred_at FROM memory_events WHERE type = 'market.snapshot' AND occurred_at < ? ORDER BY occurred_at ASC").all(cutoff)
    const days = {}
    for (const r of dayRows) { const d = dayOf(r.occurred_at); days[d] = (days[d] ?? 0) + 1 }
    const total = db.prepare('SELECT COUNT(*) AS n FROM memory_events').get()
    return {
      available: true,
      totalEvents: Number(total.n),
      byType,
      snapshots: {
        rows: Number(snap.n), bytes: Number(snap.bytes),
        oldestTs: snap.minTs == null ? null : Number(snap.minTs), newestTs: snap.maxTs == null ? null : Number(snap.maxTs),
        hotHours: policy.snapshotHotHours,
        olderThanCutoff: Number(old.n), olderBytes: Number(old.bytes), archiveDays: days,
      },
    }
  } catch (error) {
    return { available: true, error: `memory.db: ${String(error?.message ?? error).slice(0, 160)}` }
  } finally {
    try { db?.close() } catch {}
  }
}

/** Archive + delete memory market.snapshot rows older than snapshotHotHours. */
function archiveMemorySnapshots(root, policy, now, { apply = false, log = null } = {}) {
  const dbFile = memoryDbFile(root)
  if (!existsSync(dbFile)) return { rows: 0, days: {}, archiveFiles: [], bytesArchive: 0, deleted: 0, error: null }
  const cutoff = now - policy.snapshotHotHours * HOUR
  const dir = join(root, 'archive', 'market-snapshots')
  let db = null
  try {
    db = new DatabaseSync(dbFile, apply ? {} : { readOnly: true })
    if (apply) db.exec('PRAGMA busy_timeout = 5000')
    const oldRows = db.prepare("SELECT COUNT(*) AS n FROM memory_events WHERE type = 'market.snapshot' AND occurred_at < ?").get(cutoff)
    if (!Number(oldRows.n)) return { rows: 0, days: {}, archiveFiles: [], bytesArchive: 0, deleted: 0, error: null }
    if (!apply) {
      const dayRows = db.prepare("SELECT occurred_at FROM memory_events WHERE type = 'market.snapshot' AND occurred_at < ?").all(cutoff)
      const days = {}
      for (const r of dayRows) { const d = dayOf(r.occurred_at); days[d] = (days[d] ?? 0) + 1 }
      return { rows: Number(oldRows.n), days, archiveFiles: Object.keys(days).sort().map(d => join(dir, `${d}.jsonl.gz`)), bytesArchive: 0, deleted: 0, error: null, estimated: true }
    }
    const rows = db.prepare("SELECT * FROM memory_events WHERE type = 'market.snapshot' AND occurred_at < ? ORDER BY occurred_at ASC").all(cutoff)
    const byDay = {}
    for (const r of rows) { const d = dayOf(r.occurred_at); (byDay[d] = byDay[d] ?? []).push(r) }
    const archiveFiles = []
    let bytesArchive = 0
    for (const day of Object.keys(byDay).sort()) {
      const res = writeDayGz(dir, day, byDay[day], { merge: true, keyField: 'event_id' })
      archiveFiles.push(res.path); bytesArchive += res.bytes
    }
    // all rows were archived + verified before deleting; delete in one transaction
    let deleted = 0
    db.exec('BEGIN IMMEDIATE')
    try {
      const del = db.prepare('DELETE FROM memory_events WHERE event_id = ? AND type = ?')
      for (const r of rows) deleted += Number(del.run(r.event_id, 'market.snapshot').changes ?? 0)
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch {}
      throw error
    }
    let vacuumed = false
    if (policy.vacuum) {
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.exec('VACUUM'); vacuumed = true } catch { /* locked -> next run */ }
    }
    return { rows: rows.length, days: Object.fromEntries(Object.entries(byDay).map(([d, rs]) => [d, rs.length])), archiveFiles, bytesArchive, deleted, vacuumed, error: null }
  } catch (error) {
    return { rows: 0, days: {}, archiveFiles: [], bytesArchive: 0, deleted: 0, error: `memory snapshot archive: ${String(error?.message ?? error).slice(0, 160)}` }
  } finally {
    try { db?.close() } catch {}
  }
}

// ---------------------------------------------------------------------------
// archive rollups
// ---------------------------------------------------------------------------

function sumBy(rows, fn) {
  let s = 0
  for (const r of rows) { const v = fn(r); if (Number.isFinite(v)) s += v }
  return s
}

function rollupTradeStats(rows) {
  const filled = rows.filter(r => String(r.status ?? '').toLowerCase() === 'filled')
  const opens = filled.filter(r => String(r.action ?? '').toLowerCase() === 'open')
  const closes = filled.filter(r => ['close', 'sell', 'cover', 'exit', 'stop', 'target'].includes(String(r.action ?? '').toLowerCase()) || r.pnl != null)
  const pnls = rows.map(r => Number(r.pnl)).filter(Number.isFinite)
  const wins = pnls.filter(v => v > 0).length
  const losses = pnls.filter(v => v < 0).length
  return {
    count: rows.length,
    filled: filled.length,
    opens: opens.length,
    closes: closes.length,
    volume: Number(sumBy(filled, r => Number(r.qty) * Number(r.price)).toFixed(4)),
    fees: Number(sumBy(rows, r => Number(r.fee)).toFixed(8)),
    pnl: pnls.length ? Number(pnls.reduce((a, b) => a + b, 0).toFixed(8)) : null,
    wins, losses,
    winRate: wins + losses > 0 ? Number((wins / (wins + losses)).toFixed(4)) : null,
  }
}

function rollupEventStats(rows) {
  const byKind = {}, byAction = {}, byStatus = {}
  let decisions = 0, orders = 0, errors = 0, trades = 0
  for (const r of rows) {
    const k = String(r.kind ?? r.type ?? 'unknown'); byKind[k] = (byKind[k] ?? 0) + 1
    if (r.action != null) byAction[String(r.action)] = (byAction[String(r.action)] ?? 0) + 1
    if (r.status != null) byStatus[String(r.status)] = (byStatus[String(r.status)] ?? 0) + 1
    if (k === 'decision') decisions += 1
    if (k === 'order' || k === 'execution.order') orders += 1
    if (k === 'trade') trades += 1
    if (/error|fail/i.test(String(r.status ?? '')) || k === 'error') errors += 1
  }
  return { count: rows.length, decisions, orders, trades, errors, byKind, byAction, byStatus }
}

function rollupEquityStats(rows) {
  const pts = rows
    .map(r => ({ ts: Number(r.ts ?? r.archivedAt), equity: Number(r.equity), pnl: Number(r.pnl), pnlPct: Number(r.pnlPct) }))
    .filter(r => Number.isFinite(r.ts) && Number.isFinite(r.equity))
    .sort((a, b) => a.ts - b.ts)
  if (!pts.length) return null
  const eqs = pts.map(p => p.equity)
  const last = pts[pts.length - 1]
  return {
    points: pts.length,
    open: eqs[0], close: eqs[eqs.length - 1],
    high: Math.max(...eqs), low: Math.min(...eqs),
    pnl: Number.isFinite(last.pnl) ? last.pnl : (eqs[eqs.length - 1] - eqs[0]),
    pnlPct: Number.isFinite(last.pnlPct) ? last.pnlPct : null,
    firstTs: pts[0].ts, lastTs: last.ts,
  }
}

function buildHourly(equityRows, tradeRows, eventRows) {
  const buckets = {}
  const touch = ts => {
    if (!Number.isFinite(ts)) return null
    const h = hourOf(ts)
    if (!buckets[h]) buckets[h] = { hour: h, equityOpen: null, equityClose: null, equityLow: null, equityHigh: null, points: 0, trades: 0, events: 0 }
    return buckets[h]
  }
  for (const r of equityRows) {
    const ts = Number(r.ts ?? r.archivedAt); const eq = Number(r.equity)
    if (!Number.isFinite(ts) || !Number.isFinite(eq)) continue
    const b = touch(ts); if (!b) continue
    if (b.equityOpen === null) b.equityOpen = eq
    b.equityClose = eq
    b.equityLow = b.equityLow === null ? eq : Math.min(b.equityLow, eq)
    b.equityHigh = b.equityHigh === null ? eq : Math.max(b.equityHigh, eq)
    b.points += 1
  }
  for (const r of tradeRows) { const b = touch(Number(r.ts ?? r.archivedAt)); if (b) b.trades += 1 }
  for (const r of eventRows) { const b = touch(Number(r.ts ?? r.archivedAt)); if (b) b.events += 1 }
  return Object.keys(buckets).sort().map(h => buckets[h])
}

/**
 * Build daily + hourly rollups for a UTC day from archive detail files.
 * Reads `.jsonl` or `.jsonl.gz`; corrupt lines are skipped.  Pure/read-only.
 */
export function buildDayRollup(root, day) {
  const archive = join(root, 'archive')
  const eq = readDayRows(join(archive, 'equity'), day)
  const ev = readDayRows(join(archive, 'events'), day)
  const tr = readDayRows(join(archive, 'trades'), day)
  const ex = readDayRows(join(archive, 'execution'), day)
  const we = readDayRows(join(archive, 'world-events'), day)
  const ms = readDayRows(join(archive, 'messages'), day)
  const sn = readDayRows(join(archive, 'market-snapshots'), day)
  const hasSource = ['equity', 'events', 'trades', 'execution', 'world-events', 'messages', 'market-snapshots']
    .some((k, i) => [eq, ev, tr, ex, we, ms, sn][i].rows.length > 0)
  const execution = ex.rows.length ? rollupEventStats(ex.rows) : null
  const rollup = {
    schema: ROLLUP_SCHEMA,
    day,
    generatedAt: isoNow(Date.now()),
    equity: rollupEquityStats(eq.rows),
    trades: tr.rows.length ? rollupTradeStats(tr.rows) : null,
    events: ev.rows.length ? rollupEventStats(ev.rows) : null,
    execution,
    worldEvents: we.rows.length ? { count: we.rows.length } : null,
    messages: ms.rows.length ? { count: ms.rows.length } : null,
    snapshots: sn.rows.length ? { count: sn.rows.length } : null,
    hourly: buildHourly(eq.rows, tr.rows, ev.rows),
    sources: { equity: eq.rows.length, events: ev.rows.length, trades: tr.rows.length, execution: ex.rows.length, worldEvents: we.rows.length, messages: ms.rows.length, snapshots: sn.rows.length },
  }
  return { rollup, hasSource }
}

function rollupComparable(r) {
  if (!r) return null
  const { generatedAt, ...rest } = r
  return JSON.stringify(rest)
}

function rollupCovers(rollup, rollupKey) {
  if (!rollup) return false
  const v = rollup[rollupKey]
  if (rollupKey === 'equity') return Boolean(v && v.points > 0)
  if (rollupKey === 'worldEvents' || rollupKey === 'messages' || rollupKey === 'snapshots') return Boolean(v && v.count > 0)
  if (rollupKey === 'execution') return Boolean(v && v.count > 0)
  return Boolean(v && v.count > 0)
}

// ---------------------------------------------------------------------------
// inventory / tiers
// ---------------------------------------------------------------------------

const STATE_MODEL_HINTS = ['models', 'service', 'unified', 'macro']
function isModelOrCache(rel) {
  const p = rel.replace(/\\/g, '/')
  if (p.startsWith('archive/') || p.startsWith('retention/') || p.startsWith('retention-backup/')) return false
  if (p.startsWith('yuanxi/cache/') || p.includes('/cache/')) return 'cache'
  if (p.startsWith('yuanxi/macro/models/') || p.startsWith('yuanxi/service/') || p.startsWith('yuanxi/unified/') || p.startsWith('yuanxi/model-registry/')) return 'models'
  return null
}

function inventory(root, policy, now) {
  const files = walkFiles(root)
  const tiers = { hot: 0, warm: 0, cold: 0, archive: 0, backup: 0, models: 0, cache: 0, total: 0 }
  const counts = { files: files.length, archiveFiles: 0, compressedFiles: 0, rollupFiles: 0, backupDirs: 0 }
  for (const f of files) {
    const rel = relative(root, f).replace(/\\/g, '/')
    const sz = sizeOf(f)
    tiers.total += sz
    if (rel.startsWith('retention-backup/')) { tiers.backup += sz; continue }
    if (rel.startsWith('retention/')) { continue }
    if (rel.startsWith('archive/')) {
      tiers.archive += sz; counts.archiveFiles += 1
      if (rel.endsWith('.gz')) { tiers.cold += sz; counts.compressedFiles += 1 } else tiers.warm += sz
      if (rel.startsWith('archive/rollup/')) counts.rollupFiles += 1
      continue
    }
    const kind = isModelOrCache(rel)
    if (kind === 'models') { tiers.models += sz; continue }
    if (kind === 'cache') { tiers.cache += sz; continue }
    tiers.hot += sz
  }
  try {
    counts.backupDirs = readdirSync(join(root, 'retention-backup'), { withFileTypes: true }).filter(e => e.isDirectory()).length
  } catch { /* none */ }
  return { tiers, counts, bytes: tiers }
}

// ---------------------------------------------------------------------------
// planning (read-only)
// ---------------------------------------------------------------------------

function inspectJsonTails(root, policy, now) {
  const out = {}
  // execution.json: {events:[... newest first]}
  try {
    const file = join(root, 'execution.json')
    const doc = readJson(file, null)
    if (doc && Array.isArray(doc.events)) {
      const minTs = now - policy.executionMinAgeHours * HOUR
      const events = doc.events.map(e => (e && typeof e === 'object' ? e : {}))
      const archive = []
      const kept = events.map((e, i) => ({ e, i })).filter(({ e, i }) => !(i >= policy.executionKeep && Number(e.ts) < minTs)).map(({ e }) => e)
      const keptSet = new Set(kept)
      for (const e of events) if (!keptSet.has(e) && Number(e.ts) < minTs) archive.push(e)
      if (archive.length) {
        const days = {}
        for (const e of archive) { const d = dayOf(Number(e.ts) || now); days[d] = (days[d] ?? 0) + 1 }
        out.execution = { file, events: archive.length, kept: kept.length, days, bytesBefore: sizeOf(file), archiveFiles: Object.keys(days).sort().map(d => join(root, 'archive', 'execution', `${d}.jsonl.gz`)) }
      }
    } else if (existsSync(file) && doc == null) out.executionError = 'execution.json: unreadable JSON (skipped)'
  } catch (error) { out.executionError = `execution.json: ${String(error?.message ?? error).slice(0, 100)}` }
  // world-events.json: {events:[...]}
  try {
    const file = join(root, 'world-events.json')
    const doc = readJson(file, null)
    if (doc && Array.isArray(doc.events)) {
      const timeOf = e => { const t = Date.parse(e?.updatedAt ?? e?.ts ?? '') || Number(e?.ts) || 0; return t }
      const sorted = doc.events.map((e, i) => ({ e, i })).sort((a, b) => timeOf(b.e) - timeOf(a.e) || a.i - b.i).map(x => x.e)
      const kept = sorted.slice(0, policy.worldEventsKeep)
      const archive = sorted.slice(policy.worldEventsKeep)
      if (archive.length) {
        const days = {}
        for (const e of archive) { const d = dayOf(timeOf(e) || now); days[d] = (days[d] ?? 0) + 1 }
        out.world = { file, events: archive.length, kept: kept.length, days, bytesBefore: sizeOf(file), archiveFiles: Object.keys(days).sort().map(d => join(root, 'archive', 'world-events', `${d}.jsonl.gz`)) }
      }
    } else if (existsSync(file) && doc == null) out.worldError = 'world-events.json: unreadable JSON (skipped)'
  } catch (error) { out.worldError = `world-events.json: ${String(error?.message ?? error).slice(0, 100)}` }
  // messages.json: {items:[...]}
  try {
    const file = join(root, 'messages.json')
    const doc = readJson(file, null)
    const list = doc && Array.isArray(doc.items) ? doc.items : (Array.isArray(doc) ? doc : null)
    if (list) {
      const timeOf = m => Date.parse(m?.ts ?? m?.at ?? m?.createdAt ?? m?.time ?? '') || Number(m?.ts) || 0
      const sorted = list.map((m, i) => ({ m, i })).sort((a, b) => timeOf(b.m) - timeOf(a.m) || a.i - b.i).map(x => x.m)
      const archive = sorted.slice(policy.messagesKeep)
      if (archive.length) {
        const days = {}
        for (const m of archive) { const d = dayOf(timeOf(m) || now); days[d] = (days[d] ?? 0) + 1 }
        out.messages = { file, events: archive.length, kept: Math.min(list.length, policy.messagesKeep), days, bytesBefore: sizeOf(file), archiveFiles: Object.keys(days).sort().map(d => join(root, 'archive', 'messages', `${d}.jsonl.gz`)) }
      }
    } else if (existsSync(file) && doc == null) out.messagesError = 'messages.json: unreadable JSON (skipped)'
  } catch (error) { out.messagesError = `messages.json: ${String(error?.message ?? error).slice(0, 100)}` }
  return out
}

function inspectLogs(root, policy, now) {
  const out = []
  const candidates = [
    { file: join(root, 'yuanxi', 'macro', 'run', 'log.jsonl'), pidFile: join(root, 'yuanxi', 'macro', 'run', 'run.json'), name: 'macro-train-log' },
    { file: join(root, 'yuanxi', 'macro', 'live', 'log.jsonl'), pidFile: join(root, 'yuanxi', 'macro', 'live', 'run.json'), name: 'macro-live-log' },
  ]
  for (const c of candidates) {
    if (!existsSync(c.file)) continue
    const sz = sizeOf(c.file)
    if (sz <= policy.logRotateBytes) continue
    const run = readJson(c.pidFile, null)
    const pid = Number(run?.pid)
    if (pid && pidAlive(pid)) { out.push({ ...c, bytes: sz, protected: true, reason: 'active run (pid alive) — not rotated' }); continue }
    out.push({ ...c, bytes: sz, protected: false, keepTailLines: policy.logKeepTailLines })
  }
  const serviceLog = join(root, 'yuanxi', 'run', 'app-service.log')
  if (existsSync(serviceLog)) out.push({ file: serviceLog, name: 'app-service-log', bytes: sizeOf(serviceLog), protected: true, reason: 'current service log — reported only, never truncated in place' })
  return out
}

/** Compute rollup actions (which days changed) from current archive files. Read-only. */
function computeRollups(root) {
  const archive = join(root, 'archive')
  const sourceDays = new Set()
  for (const k of ['equity', 'events', 'trades', 'execution', 'world-events', 'messages', 'market-snapshots']) {
    const d = join(archive, k)
    if (!existsSync(d)) continue
    for (const name of readdirSync(d)) {
      const m = /^(\d{4}-\d{2}-\d{2})\.jsonl(?:\.gz)?$/.exec(name)
      if (m) sourceDays.add(m[1])
    }
  }
  const rollups = []
  const warnings = []
  for (const day of [...sourceDays].sort()) {
    try {
      const prevDaily = readJson(join(archive, 'rollup', `daily-${day}.json`), null)
      // Rollups are cumulative snapshots. Once the high-frequency detail for a day has
      // been TTL-dropped, keep the existing rollup frozen instead of recomputing it from
      // the remaining critical files (which would silently lose equity/event stats).
      const hfPresent = ['equity', 'events', 'execution', 'world-events', 'messages', 'market-snapshots']
        .some(k => dayFileCandidates(join(archive, k), day).some(f => existsSync(f)))
      if (prevDaily && !hfPresent) continue
      const { rollup, hasSource } = buildDayRollup(root, day)
      if (!hasSource) continue
      const dailyFile = join(archive, 'rollup', `daily-${day}.json`)
      const hourlyFile = join(archive, 'rollup', `hourly-${day}.json`)
      const prevHourly = readJson(hourlyFile, null)
      const dailyChanged = rollupComparable(prevDaily) !== rollupComparable(rollup)
      const hourlyPayload = { schema: ROLLUP_SCHEMA, day, hourly: rollup.hourly }
      const hourlyChanged = rollupComparable(prevHourly) !== JSON.stringify(hourlyPayload)
      if (dailyChanged || hourlyChanged) rollups.push({ day, dailyFile, hourlyFile, dailyChanged, hourlyChanged, daily: rollup, hourly: hourlyPayload })
    } catch (error) { warnings.push(`rollup ${day}: ${String(error?.message ?? error).slice(0, 100)}`) }
  }
  return { rollups, warnings }
}

/**
 * Build the full retention plan without writing anything.  Used by --dry-run
 * and as the first phase of --apply.
 */
export function planRetention({ stateDir: rootArg = stateDir(), now = Date.now(), policy = null } = {}) {
  const root = resolve(String(rootArg))
  const nowMs = Number(now) || Date.now()
  const pol = resolveRetentionPolicy({ stateDir: root, policy })
  const today = dayOf(nowMs)
  const dirs = retentionRoots(root)
  const warnings = []
  const memoryInfo = inspectMemory(root, pol, nowMs)
  const tails = inspectJsonTails(root, pol, nowMs)
  for (const k of ['executionError', 'worldError', 'messagesError']) if (tails[k]) warnings.push(tails[k])

  // ---- memory snapshot archive plan (read-only) ----
  let memoryPlan = { rows: 0, days: {}, archiveFiles: [], bytesArchive: 0, error: memoryInfo.error ?? null }
  if (memoryInfo.available && !memoryInfo.error && memoryInfo.snapshots.olderThanCutoff > 0) {
    memoryPlan = { rows: memoryInfo.snapshots.olderThanCutoff, days: memoryInfo.snapshots.archiveDays, archiveFiles: Object.keys(memoryInfo.snapshots.archiveDays).sort().map(d => join(root, 'archive', 'market-snapshots', `${d}.jsonl.gz`)), bytesArchive: 0, estimated: true }
  } else if (memoryInfo.error) { warnings.push(memoryInfo.error) }

  // ---- rollups (compute for days with any source file) ----
  const archive = dirs.archive
  const { rollups, warnings: rollupWarnings } = computeRollups(root)
  warnings.push(...rollupWarnings)

  // ---- TTL first (so we never compress a file we are about to drop) ----
  const compress = []
  const ttl = []
  const plannedDaily = new Map(rollups.map(r => [r.day, r.daily]))
  const coveredFor = (day, key) => rollupCovers(plannedDaily.get(day), key) || rollupCovers(readJson(join(archive, 'rollup', `daily-${day}.json`), null), key)
  const ttlPaths = new Set()
  for (const spec of DETAIL_KINDS) {
    if (spec.critical) continue // trades / world-events / messages: archived + gz, NEVER dropped by TTL
    const d = join(archive, spec.kind)
    if (!existsSync(d)) continue
    for (const name of readdirSync(d)) {
      const m = /^(\d{4}-\d{2}-\d{2})\.jsonl(?:\.gz)?$/.exec(name)
      if (!m) continue
      const day = m[1]
      const age = daysBetween(day, today)
      if (age == null || age < pol.coldDays) continue
      if (!coveredFor(day, spec.rollupKey)) continue // TTL only when a rollup for that day exists (or is written this run)
      const file = join(d, name)
      ttl.push({ path: file, day, kind: spec.kind, bytes: sizeOf(file), critical: false, reason: `age ${age}d >= coldDays ${pol.coldDays}; rollup exists` })
      ttlPaths.add(file)
    }
  }
  // ---- compress old plain day detail (warm -> cold); skip files that TTL will drop ----
  for (const spec of DETAIL_KINDS) {
    const d = join(archive, spec.kind)
    if (!existsSync(d)) continue
    for (const name of readdirSync(d)) {
      const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)
      if (!m) continue
      const day = m[1]
      const age = daysBetween(day, today)
      if (age == null) continue
      const file = join(d, name)
      if (ttlPaths.has(file)) continue
      if (age >= pol.warmDays) compress.push({ path: file, gzPath: gzPathFor(file), day, kind: spec.kind, bytesBefore: sizeOf(file), critical: spec.critical })
    }
  }
  // old rollups
  const dropRollups = []
  try {
    for (const name of readdirSync(join(archive, 'rollup'))) {
      const m = /^(?:daily|hourly)-(\d{4}-\d{2}-\d{2})\.json$/.exec(name)
      if (!m) continue
      const age = daysBetween(m[1], today)
      if (age != null && age > pol.rollupDays) dropRollups.push({ path: join(archive, 'rollup', name), day: m[1], bytes: sizeOf(join(archive, 'rollup', name)) })
    }
  } catch {}

  // ---- project archive bytes & budget ----
  const archiveBytesBefore = bytesOf(archive)
  let projectedArchiveBytes = archiveBytesBefore
  for (const t of ttl) projectedArchiveBytes -= t.bytes
  for (const c of compress) {
    if (ttlPaths.has(c.gzPath)) continue
    projectedArchiveBytes -= Math.max(0, c.bytesBefore - Math.max(256, Math.round(c.bytesBefore * 0.18)))
  }
  for (const r of dropRollups) projectedArchiveBytes -= r.bytes
  for (const r of rollups) projectedArchiveBytes += 1024 + 200 * (r.daily.hourly?.length ?? 0) // rough for plan
  const outTailsBytes = (tails.execution ? Math.round(tails.execution.bytesBefore * 0.3) - tails.execution.bytesBefore : 0)
    + (tails.world ? Math.round(tails.world.bytesBefore * 0.65) - tails.world.bytesBefore : 0)
    + (tails.messages ? -Math.round(tails.messages.bytesBefore * 0.3) : 0)
  // archive additions from tails (gz) roughly 8% of original
  if (tails.execution) projectedArchiveBytes += Math.round(tails.execution.bytesBefore * 0.08)
  if (tails.world) projectedArchiveBytes += Math.round(tails.world.bytesBefore * 0.06)
  if (tails.messages) projectedArchiveBytes += Math.round(tails.messages.bytesBefore * 0.06)
  if (memoryPlan.rows) projectedArchiveBytes += Math.round((memoryPlan.bytesArchive || Math.max(1024, memoryInfo.snapshots.olderBytes * 0.12)))
  const budgetBytes = Math.round(pol.archiveBudgetMb * 1024 * 1024)
  const budgetTrims = []
  if (projectedArchiveBytes > budgetBytes) {
    // oldest high-frequency detail only (never critical dirs / rollups < rollupDays)
    const trimmable = []
    for (const spec of DETAIL_KINDS) {
      if (spec.critical) continue
      const d = join(archive, spec.kind)
      if (!existsSync(d)) continue
      for (const name of readdirSync(d)) {
        const m = /^(\d{4}-\d{2}-\d{2})\.jsonl(?:\.gz)?$/.exec(name)
        if (!m) continue
        const day = m[1]
        if (!coveredFor(day, spec.rollupKey)) continue
        const file = join(d, name)
        const already = ttl.some(t => t.path === file) || compress.some(c => c.path === file)
        trimmable.push({ path: file, day, kind: spec.kind, bytes: already ? 0 : sizeOf(file) })
      }
    }
    trimmable.sort((a, b) => a.day.localeCompare(b.day) || a.kind.localeCompare(b.kind))
    let projected = projectedArchiveBytes
    for (const item of trimmable) {
      if (projected <= budgetBytes) break
      budgetTrims.push({ ...item, reason: `archive budget ${pol.archiveBudgetMb}MB exceeded` })
      projected -= item.bytes
    }
    projectedArchiveBytes = projected
  }

  const actionCount = (tails.execution ? 1 : 0) + (tails.world ? 1 : 0) + (tails.messages ? 1 : 0)
    + (memoryPlan.rows ? 1 : 0) + inspectLogs(root, pol, nowMs).filter(l => !l.protected).length
    + rollups.length + compress.length + ttl.length + dropRollups.length + budgetTrims.length

  return {
    ok: true, schema: RETENTION_SCHEMA, mode: 'dry-run', dryRun: true,
    now: nowMs, nowIso: isoNow(nowMs), today, stateDir: root, archiveDir: archive,
    policy: pol,
    inventory: inventory(root, pol, nowMs),
    memory: memoryInfo,
    logs: inspectLogs(root, pol, nowMs),
    actions: {
      execution: tails.execution ?? null, world: tails.world ?? null, messages: tails.messages ?? null,
      memory: memoryPlan.rows ? memoryPlan : null,
      logs: inspectLogs(root, pol, nowMs).filter(l => !l.protected),
      rollups, compress, ttl, dropRollups, budgetTrims,
    },
    summary: {
      actionCount,
      executionArchive: tails.execution?.events ?? 0,
      worldArchive: tails.world?.events ?? 0,
      messagesArchive: tails.messages?.events ?? 0,
      memorySnapshotsArchive: memoryPlan.rows ?? 0,
      rollups: rollups.length,
      compressFiles: compress.length,
      compressBytes: compress.reduce((s, c) => s + c.bytesBefore, 0),
      ttlFiles: ttl.length,
      ttlBytes: ttl.reduce((s, t) => s + t.bytes, 0),
      dropRollupFiles: dropRollups.length,
      budgetTrimFiles: budgetTrims.length,
      budgetTrimBytes: budgetTrims.reduce((s, t) => s + t.bytes, 0),
      archiveBytesBefore,
      archiveBytesProjected: projectedArchiveBytes,
      archiveBudgetBytes: budgetBytes,
      estimated: true,
    },
    warnings,
  }
}

// ---------------------------------------------------------------------------
// backup / restore
// ---------------------------------------------------------------------------

function listBackups(root) {
  const dir = join(root, 'retention-backup')
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort()
  } catch { return [] }
}

function backupFiles(root, id, files, extraPaths = []) {
  const dir = join(root, 'retention-backup', id)
  const filesDir = join(dir, 'files')
  mkdirSync(filesDir, { recursive: true })
  const entries = []
  const seen = new Set()
  for (const f of [...files, ...extraPaths]) {
    if (!f) continue
    const abs = resolve(String(f))
    const rel = relative(root, abs).replace(/\\/g, '/')
    if (!rel || rel.startsWith('..') || seen.has(rel)) continue
    seen.add(rel)
    if (!existsSync(abs)) continue
    const dst = join(filesDir, rel)
    mkdirSync(dirname(dst), { recursive: true })
    try {
      const buf = readFileSync(abs)
      writeFileSync(dst, buf)
      entries.push({ path: rel, bytes: buf.length, sha256: sha256(buf) })
    } catch (error) {
      entries.push({ path: rel, error: String(error?.message ?? error).slice(0, 120) })
    }
  }
  const manifest = { schema: BACKUP_SCHEMA, id, createdAt: isoNow(Date.now()), root, files: entries, count: entries.filter(e => !e.error).length, bytes: entries.reduce((s, e) => s + (e.bytes ?? 0), 0) }
  writeJsonAtomic(join(dir, 'manifest.json'), manifest, true)
  return manifest
}

/** Copy the live memory.db into the backup via VACUUM INTO (consistent WAL snapshot). */
function backupMemoryDb(root, id) {
  const dbFile = join(root, 'memory.db')
  if (!existsSync(dbFile)) return null
  const dir = join(root, 'retention-backup', id, 'files')
  mkdirSync(dir, { recursive: true })
  const dst = join(dir, 'memory.db')
  let db = null
  try {
    db = new DatabaseSync(dbFile)
    db.exec('PRAGMA busy_timeout = 5000')
    const esc = dst.replace(/'/g, "''")
    db.exec(`VACUUM INTO '${esc}'`)
    return { path: 'memory.db', bytes: sizeOf(dst), sha256: sha256File(dst), vacuumInto: true }
  } catch {
    try { writeFileSync(dst, readFileSync(dbFile)); return { path: 'memory.db', bytes: sizeOf(dst), sha256: sha256File(dst), copied: true } } catch { return null }
  } finally { try { db?.close() } catch {} }
}

export function listRetentionBackups({ stateDir: rootArg = stateDir() } = {}) {
  const root = resolve(String(rootArg))
  return listBackups(root).map(id => {
    const m = readJson(join(root, 'retention-backup', id, 'manifest.json'), null)
    return m ? { id, createdAt: m.createdAt, count: m.count, bytes: m.bytes } : { id, createdAt: null, count: 0, bytes: 0 }
  })
}

/**
 * Restore files listed in a retention backup manifest.  Copies are atomic;
 * if memory.db is restored the -wal/-shm sidecars are removed so SQLite opens
 * the restored snapshot.  Intended for maintenance windows (stop D-01 first).
 */
export function restoreRetentionBackup({ backup, stateDir: rootArg = stateDir() } = {}) {
  const root = resolve(String(rootArg))
  const id = String(backup ?? '').trim()
  if (!id || /[\\/]/.test(id) || id === '.' || id === '..') return { ok: false, error: 'invalid backup id' }
  const dir = join(root, 'retention-backup', id)
  const manifest = readJson(join(dir, 'manifest.json'), null)
  if (!manifest || !Array.isArray(manifest.files)) return { ok: false, error: `backup manifest missing: ${id}` }
  const restored = []
  const errors = []
  for (const entry of manifest.files) {
    if (!entry || !entry.path) continue
    const rel = String(entry.path).replace(/\\/g, '/')
    if (rel.startsWith('..') || rel.includes('..')) { errors.push({ path: rel, error: 'unsafe path' }); continue }
    const src = join(dir, 'files', rel)
    if (!existsSync(src)) { errors.push({ path: rel, error: 'backup file missing' }); continue }
    const dst = join(root, rel)
    try {
      mkdirSync(dirname(dst), { recursive: true })
      const tmp = `${dst}.restore-${process.pid}-${Date.now()}`
      const buf = readFileSync(src)
      try {
        writeFileSync(tmp, buf)
        renameSync(tmp, dst)
      } catch {
        // Windows: an open SQLite handle can block rename-over-existing; a direct
        // write is still allowed and is the best effort while the app is running.
        // (Preferred: stop D-01 first; CLI restore runs in its own process.)
        try { rmSync(tmp, { force: true }) } catch {}
        writeFileSync(dst, buf)
      }
      if (rel === 'memory.db') { for (const side of ['memory.db-wal', 'memory.db-shm']) { try { rmSync(join(root, side), { force: true }) } catch {} } }
      restored.push(rel)
    } catch (error) { errors.push({ path: rel, error: String(error?.message ?? error).slice(0, 120) }) }
  }
  return { ok: errors.length === 0, backup: id, restored, errors, restoredCount: restored.length }
}

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

function acquireLock(root, now) {
  const dir = join(root, 'retention')
  mkdirSync(dir, { recursive: true })
  const lock = join(dir, 'run.lock')
  try {
    const cur = readJson(lock, null)
    if (cur && Number(cur.at) && now - Number(cur.at) < 15 * 60_000 && pidAlive(cur.pid)) {
      return { ok: false, holder: cur }
    }
  } catch {}
  try {
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: now }))
    return { ok: true, lock }
  } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
}

function releaseLock(lockPath) {
  try { rmSync(lockPath, { force: true }) } catch {}
}

function tailLines(text, n) {
  const lines = text.split(/\r?\n/)
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines.slice(-n).join('\n') + (lines.length ? '\n' : '')
}

/**
 * Apply the retention plan.  Backup -> archives/rollups -> gz -> TTL -> budget.
 * Returns a result object (never throws for per-file problems).  `dryRun:true`
 * behaves exactly like planRetention (no writes at all).
 */
export function runRetention({ mode = 'apply', stateDir: rootArg = stateDir(), now = Date.now(), policy = null, backup = true, dryRun = false, log = null } = {}) {
  const apply = mode === 'apply' && dryRun !== true
  const root = resolve(String(rootArg))
  const nowMs = Number(now) || Date.now()
  const plan = planRetention({ stateDir: root, now: nowMs, policy })
  if (!apply) return plan
  const pol = plan.policy
  const dirs = retentionRoots(root)
  const t0 = Date.now()
  const errors = []
  const warnings = [...(plan.warnings ?? [])]
  const lock = acquireLock(root, nowMs)
  if (!lock.ok) {
    return { ...plan, ok: false, mode: 'apply', dryRun: false, error: lock.holder ? `retention already running (pid ${lock.holder.pid})` : (lock.error ?? 'lock failed'), errors: [{ error: 'lock' }], elapsedMs: Date.now() - t0 }
  }
  const backupId = `retention-${stampFor(nowMs)}`
  const backupInfo = { id: backupId, enabled: backup !== false, files: [], memoryDb: false }
  try {
    // Idempotent no-op: nothing to compress/archive/trim -> no backup, no file writes,
    // only refresh the status timestamp/nextDue (so repeated --apply is stable).
    if (plan.summary.actionCount === 0) {
      const inv0 = inventory(root, pol, nowMs)
      const prev0 = readJson(dirs.status, null)
      const runs0 = Array.isArray(prev0?.runs) ? prev0.runs.slice(-19) : []
      const elapsed0 = Date.now() - t0
      runs0.push({ at: isoNow(nowMs), mode: 'apply', ok: true, elapsedMs: elapsed0, backupId: null, actionCount: 0, archiveBytes: inv0.tiers.archive, errors: 0 })
      const st0 = {
        schema: RETENTION_SCHEMA, ok: true, mode: 'apply', dryRun: false, lastRunAt: isoNow(nowMs), lastRunMs: nowMs, elapsedMs: elapsed0,
        backup: null, noop: true,
        summary: { executionArchived: 0, worldArchived: 0, messagesArchived: 0, memorySnapshotsArchived: 0, memorySnapshotsDeleted: 0, logsRotated: 0, rollupsWritten: 0, compressedFiles: 0, compressedBytesBefore: 0, compressedBytesAfter: 0, ttlDroppedFiles: 0, ttlDroppedBytes: 0, rollupsDropped: 0, budgetTrimmedFiles: 0, budgetTrimmedBytes: 0, archiveBytesBefore: inv0.tiers.archive, archiveBytesAfter: inv0.tiers.archive, actionCount: 0 },
        errors: [], warnings: plan.warnings ?? [],
        archive: { bytes: inv0.tiers.archive, warmBytes: inv0.tiers.warm, coldBytes: inv0.tiers.cold, files: inv0.counts.archiveFiles, compressedFiles: inv0.counts.compressedFiles, rollupFiles: inv0.counts.rollupFiles },
        tiers: inv0.tiers, policy: pol, nextDueAt: isoNow(nowMs + pol.autoIntervalHours * HOUR), details: {}, runs: runs0,
      }
      writeJsonAtomic(dirs.status, st0, false)
      if (log) log(`[retention] apply noop: nothing due; status refreshed (elapsed=${elapsed0}ms)`)
      return st0
    }
    // ---------- 0) backup every existing file the plan may mutate/remove ----------
    const toBackup = new Set()
    const A = plan.actions
    if (A.execution) { toBackup.add(A.execution.file); for (const f of A.execution.archiveFiles) toBackup.add(f) }
    if (A.world) { toBackup.add(A.world.file); for (const f of A.world.archiveFiles) toBackup.add(f) }
    if (A.messages) { toBackup.add(A.messages.file); for (const f of A.messages.archiveFiles) toBackup.add(f) }
    if (A.memory) for (const f of A.memory.archiveFiles) toBackup.add(f)
    for (const l of A.logs) toBackup.add(l.file)
    for (const r of A.rollups) { toBackup.add(r.dailyFile); toBackup.add(r.hourlyFile) }
    for (const c of A.compress) { toBackup.add(c.path); toBackup.add(c.gzPath) }
    for (const t of A.ttl) toBackup.add(t.path)
    for (const r of A.dropRollups) toBackup.add(r.path)
    for (const t of A.budgetTrims) toBackup.add(t.path)
    // existing rollup targets (tiny) + log-archive targets (append-merged)
    try { for (const f of walkFiles(join(dirs.archive, 'rollup'))) toBackup.add(f) } catch {}
    for (const l of A.logs) toBackup.add(join(dirs.archive, 'logs', `${l.name}-${dayOf(nowMs)}.jsonl.gz`))
    // if the archive is anywhere near the budget, every high-frequency detail file is a
    // potential trim candidate -> include the plain/gz originals in the backup (recoverable)
    if (plan.summary.budgetTrimFiles > 0 || plan.summary.archiveBytesBefore > 0.5 * plan.summary.archiveBudgetBytes) {
      for (const spec of DETAIL_KINDS) {
        if (spec.critical) continue
        const d = join(dirs.archive, spec.kind)
        if (existsSync(d)) for (const f of walkFiles(d)) toBackup.add(f)
      }
    }
    if (backup !== false) {
      mkdirSync(dirs.backups, { recursive: true })
      const manifest = backupFiles(root, backupId, [...toBackup])
      // Always include a consistent memory.db snapshot (VACUUM INTO = committed WAL
      // contents included; a checkpoint-equivalent snapshot) so a backup can always
      // roll back hot DB state even when this run does not modify memory.db.
      {
        const mem = backupMemoryDb(root, backupId)
        if (mem) { manifest.files.push(mem); manifest.count += 1; manifest.bytes += mem.bytes ?? 0; backupInfo.memoryDb = true; writeJsonAtomic(join(dirs.backups, backupId, 'manifest.json'), manifest, true) }
      }
      // prune old backups (keep newest backupKeep; never delete the one just made)
      const all = listBackups(root)
      for (const old of all.slice(0, Math.max(0, all.length - pol.backupKeep))) {
        try { rmSync(join(dirs.backups, old), { recursive: true, force: true }) } catch {}
      }
      backupInfo.files = manifest.files.map(e => e.path); backupInfo.bytes = manifest.bytes
      if (log) log(`[retention] backup ${backupId}: ${manifest.count} files, ${(manifest.bytes / 1024).toFixed(1)}KB`)
    }

    const result = { execution: null, world: null, messages: null, memory: null, logs: [], rollups: [], compress: [], ttl: [], dropRollups: [], budgetTrims: [] }

    // ---------- 1) execution trail: keep recent, archive the rest (never lost) ----------
    if (A.execution) {
      try {
        const doc = readJson(A.execution.file, null)
        if (!doc || !Array.isArray(doc.events)) throw new Error('execution.json changed/unreadable; skipped')
        const minTs = nowMs - pol.executionMinAgeHours * HOUR
        const events = doc.events
        const keep = []
        const archive = []
        events.forEach((e, i) => {
          if (i >= pol.executionKeep && Number(e?.ts) < minTs) archive.push(e)
          else keep.push(e)
        })
        const byDay = {}
        for (const e of archive) { const d = dayOf(Number(e?.ts) || nowMs); (byDay[d] = byDay[d] ?? []).push(e) }
        const archivedFiles = []
        for (const day of Object.keys(byDay).sort()) {
          const res = writeDayGz(join(dirs.archive, 'execution'), day, byDay[day], { merge: true, keyField: 'id' })
          archivedFiles.push({ path: res.path, added: res.added, rows: res.rows, bytes: res.bytes })
        }
        const next = { ...doc, events: keep, updatedAt: nowMs, retention: { archivedAt: isoNow(nowMs), archivedEvents: archive.length, archiveFiles: archivedFiles.map(f => relative(root, f.path).replace(/\\/g, '/')) } }
        writeJsonAtomic(A.execution.file, next)
        result.execution = { archived: archive.length, kept: keep.length, archivedFiles, bytesBefore: A.execution.bytesBefore, bytesAfter: sizeOf(A.execution.file) }
      } catch (error) { errors.push(`execution: ${String(error?.message ?? error).slice(0, 140)}`) }
    }

    // ---------- 2) world-events: keep newest hot tail, archive older (never dropped) ----------
    if (A.world) {
      try {
        const doc = readJson(A.world.file, null)
        if (!doc || !Array.isArray(doc.events)) throw new Error('world-events.json changed/unreadable; skipped')
        const timeOf = e => Date.parse(e?.updatedAt ?? e?.ts ?? '') || Number(e?.ts) || 0
        const sorted = doc.events.map((e, i) => ({ e, i })).sort((a, b) => timeOf(b.e) - timeOf(a.e) || a.i - b.i).map(x => x.e)
        const kept = sorted.slice(0, pol.worldEventsKeep)
        const archive = sorted.slice(pol.worldEventsKeep)
        const byDay = {}
        for (const e of archive) { const d = dayOf(timeOf(e) || nowMs); (byDay[d] = byDay[d] ?? []).push(e) }
        const archivedFiles = []
        for (const day of Object.keys(byDay).sort()) {
          const res = writeDayGz(join(dirs.archive, 'world-events'), day, byDay[day], { merge: true, keyField: 'id' })
          archivedFiles.push({ path: res.path, added: res.added, rows: res.rows, bytes: res.bytes })
        }
        const next = { ...doc, events: kept, updatedAt: isoNow(nowMs), retention: { archivedAt: isoNow(nowMs), archivedEvents: archive.length, archiveFiles: archivedFiles.map(f => relative(root, f.path).replace(/\\/g, '/')) } }
        writeJsonAtomic(A.world.file, next)
        result.world = { archived: archive.length, kept: kept.length, archivedFiles, bytesBefore: A.world.bytesBefore, bytesAfter: sizeOf(A.world.file) }
      } catch (error) { errors.push(`world-events: ${String(error?.message ?? error).slice(0, 140)}`) }
    }

    // ---------- 3) messages: keep newest hot tail, archive older (never dropped) ----------
    if (A.messages) {
      try {
        const doc = readJson(A.messages.file, null)
        const isArr = Array.isArray(doc)
        const list = isArr ? doc : (doc && Array.isArray(doc.items) ? doc.items : null)
        if (!list) throw new Error('messages.json changed/unreadable; skipped')
        const timeOf = m => Date.parse(m?.ts ?? m?.at ?? m?.createdAt ?? m?.time ?? '') || Number(m?.ts) || 0
        const sorted = list.map((m, i) => ({ m, i })).sort((a, b) => timeOf(b.m) - timeOf(a.m) || a.i - b.i).map(x => x.m)
        const kept = sorted.slice(0, pol.messagesKeep)
        const archive = sorted.slice(pol.messagesKeep)
        const byDay = {}
        for (const m of archive) { const d = dayOf(timeOf(m) || nowMs); (byDay[d] = byDay[d] ?? []).push(m) }
        const archivedFiles = []
        for (const day of Object.keys(byDay).sort()) {
          const res = writeDayGz(join(dirs.archive, 'messages'), day, byDay[day], { merge: true, keyField: 'id' })
          archivedFiles.push({ path: res.path, added: res.added, rows: res.rows, bytes: res.bytes })
        }
        const next = isArr ? kept : { ...doc, items: kept, updatedAt: isoNow(nowMs) }
        writeJsonAtomic(A.messages.file, next)
        result.messages = { archived: archive.length, kept: kept.length, archivedFiles, bytesBefore: A.messages.bytesBefore, bytesAfter: sizeOf(A.messages.file) }
      } catch (error) { errors.push(`messages: ${String(error?.message ?? error).slice(0, 140)}`) }
    }

    // ---------- 4) memory market.snapshot: archive old rows to gz then delete from DB ----------
    if (A.memory && A.memory.rows > 0) {
      try {
        const mem = archiveMemorySnapshots(root, pol, nowMs, { apply: true, log })
        if (mem.error) throw new Error(mem.error)
        result.memory = mem
      } catch (error) { errors.push(`memory: ${String(error?.message ?? error).slice(0, 140)}`) }
    }

    // ---------- 5) rotate inactive logs (full gz archive + tail) ----------
    for (const l of A.logs) {
      try {
        const text = readFileSync(l.file, 'utf8')
        const archiveName = `${l.name}-${dayOf(nowMs)}.jsonl.gz`
        const target = join(dirs.archive, 'logs', archiveName)
        // archive the full current log (append-merge: never lose earlier archived content)
        const gz = appendTextGz(target, text.endsWith('\n') ? text : text + '\n')
        writeTextAtomic(l.file, tailLines(text, pol.logKeepTailLines))
        result.logs.push({ file: relative(root, l.file).replace(/\\/g, '/'), archive: relative(root, target).replace(/\\/g, '/'), archiveBytes: gz.bytes, bytesBefore: l.bytes, bytesAfter: sizeOf(l.file), keptTailLines: pol.logKeepTailLines })
      } catch (error) { errors.push(`log ${relative(root, l.file)}: ${String(error?.message ?? error).slice(0, 120)}`) }
    }

    // ---------- 6) rollups first (must exist before any detail gets dropped) ----------
    // Recompute after tail/memory archives so today's rollup includes the freshly
    // archived execution/world events; second run then sees identical rollups -> idempotent.
    const rollupActions = computeRollups(root).rollups
    for (const r of rollupActions) {
      try {
        if (r.dailyChanged) writeJsonAtomic(r.dailyFile, r.daily, true)
        if (r.hourlyChanged) writeJsonAtomic(r.hourlyFile, r.hourly, true)
        result.rollups.push({ day: r.day, daily: r.dailyChanged, hourly: r.hourlyChanged, bytes: sizeOf(r.dailyFile) + sizeOf(r.hourlyFile) })
      } catch (error) { errors.push(`rollup ${r.day}: ${String(error?.message ?? error).slice(0, 120)}`) }
    }

    // ---------- 7) gzip older day detail (verify -> atomic rename -> remove source) ----------
    for (const c of A.compress) {
      try {
        if (!existsSync(c.path)) continue
        const text = readFileSync(c.path, 'utf8')
        const lines = text.split(/\r?\n/).filter(s => s.trim())
        const gz = gzipSync(Buffer.from(text.endsWith('\n') || !text ? text : text + '\n', 'utf8'), { level: 6 })
        const tmp = `${c.gzPath}.tmp-${process.pid}-${Date.now()}`
        writeFileSync(tmp, gz)
        const check = gunzipSync(readFileSync(tmp)).toString('utf8')
        if (check.split(/\r?\n/).filter(s => s.trim()).length !== lines.length) throw new Error('gz line-count verification failed')
        mkdirSync(dirname(c.gzPath), { recursive: true })
        renameSync(tmp, c.gzPath)
        rmSync(c.path, { force: true })
        result.compress.push({ path: relative(root, c.path).replace(/\\/g, '/'), gz: relative(root, c.gzPath).replace(/\\/g, '/'), day: c.day, kind: c.kind, rows: lines.length, bytesBefore: c.bytesBefore, bytesAfter: sizeOf(c.gzPath) })
      } catch (error) { errors.push(`compress ${relative(root, c.path)}: ${String(error?.message ?? error).slice(0, 120)}`) }
    }

    // ---------- 8) cold TTL for high-frequency detail (only when rollup exists) ----------
    for (const t of A.ttl) {
      try {
        if (!existsSync(t.path)) continue
        const rollup = readJson(join(dirs.archive, 'rollup', `daily-${t.day}.json`), null)
        const spec = DETAIL_KINDS.find(s => s.kind === t.kind)
        const covered = spec ? rollupCovers(rollup, spec.rollupKey) : false
        if (!spec || spec.critical || !covered) { warnings.push(`ttl skipped ${relative(root, t.path)}: no rollup`); continue }
        const sz = sizeOf(t.path)
        rmSync(t.path, { force: true })
        result.ttl.push({ path: relative(root, t.path).replace(/\\/g, '/'), day: t.day, kind: t.kind, bytes: sz })
      } catch (error) { errors.push(`ttl ${relative(root, t.path)}: ${String(error?.message ?? error).slice(0, 120)}`) }
    }
    for (const r of A.dropRollups) {
      try { if (existsSync(r.path)) { rmSync(r.path, { force: true }); result.dropRollups.push({ path: relative(root, r.path).replace(/\\/g, '/'), day: r.day, bytes: r.bytes }) } } catch (error) { errors.push(`rollup ttl: ${String(error?.message ?? error).slice(0, 100)}`) }
    }

    // ---------- 9) soft archive budget: trim oldest high-freq detail that has rollups ----------
    const budgetBytes = Math.round(pol.archiveBudgetMb * 1024 * 1024)
    let archiveNow = bytesOf(dirs.archive)
    const trimCandidates = []
    for (const spec of DETAIL_KINDS) {
      if (spec.critical) continue
      const d = join(dirs.archive, spec.kind)
      if (!existsSync(d)) continue
      for (const name of readdirSync(d)) {
        const m = /^(\d{4}-\d{2}-\d{2})\.jsonl(?:\.gz)?$/.exec(name)
        if (!m) continue
        const file = join(d, name)
        if (result.ttl.some(t => join(root, t.path) === file)) continue
        let covered = false
        try { covered = rollupCovers(readJson(join(dirs.archive, 'rollup', `daily-${m[1]}.json`), null), spec.rollupKey) } catch {}
        if (covered) trimCandidates.push({ path: file, day: m[1], kind: spec.kind, bytes: sizeOf(file) })
      }
    }
    trimCandidates.sort((a, b) => a.day.localeCompare(b.day) || a.kind.localeCompare(b.kind))
    for (const c of trimCandidates) {
      if (archiveNow <= budgetBytes) break
      if (!existsSync(c.path)) continue
      try { rmSync(c.path, { force: true }); archiveNow -= c.bytes; result.budgetTrims.push({ path: relative(root, c.path).replace(/\\/g, '/'), day: c.day, kind: c.kind, bytes: c.bytes, reason: `archive budget ${pol.archiveBudgetMb}MB` }) } catch (error) { errors.push(`budget trim: ${String(error?.message ?? error).slice(0, 100)}`) }
    }

    // ---------- 10) status ----------
    const elapsedMs = Date.now() - t0
    const inv = inventory(root, pol, nowMs)
    const status = {
      schema: RETENTION_SCHEMA, ok: errors.length === 0, mode: 'apply', dryRun: false,
      lastRunAt: isoNow(nowMs), lastRunMs: nowMs, elapsedMs,
      backup: backup === false ? null : backupInfo,
      summary: {
        executionArchived: result.execution?.archived ?? 0,
        worldArchived: result.world?.archived ?? 0,
        messagesArchived: result.messages?.archived ?? 0,
        memorySnapshotsArchived: result.memory?.rows ?? 0,
        memorySnapshotsDeleted: result.memory?.deleted ?? 0,
        logsRotated: result.logs.length,
        rollupsWritten: result.rollups.length,
        compressedFiles: result.compress.length,
        compressedBytesBefore: result.compress.reduce((s, c) => s + c.bytesBefore, 0),
        compressedBytesAfter: result.compress.reduce((s, c) => s + c.bytesAfter, 0),
        ttlDroppedFiles: result.ttl.length,
        ttlDroppedBytes: result.ttl.reduce((s, t) => s + t.bytes, 0),
        rollupsDropped: result.dropRollups.length,
        budgetTrimmedFiles: result.budgetTrims.length,
        budgetTrimmedBytes: result.budgetTrims.reduce((s, t) => s + t.bytes, 0),
        archiveBytesBefore: plan.summary.archiveBytesBefore,
        archiveBytesAfter: inv.tiers.archive,
      },
      errors, warnings,
      archive: { bytes: inv.tiers.archive, warmBytes: inv.tiers.warm, coldBytes: inv.tiers.cold, files: inv.counts.archiveFiles, compressedFiles: inv.counts.compressedFiles, rollupFiles: inv.counts.rollupFiles },
      tiers: inv.tiers,
      policy: pol,
      nextDueAt: isoNow(nowMs + pol.autoIntervalHours * HOUR),
      details: result,
    }
    const prev = readJson(dirs.status, null)
    const runs = Array.isArray(prev?.runs) ? prev.runs.slice(-19) : []
    runs.push({ at: status.lastRunAt, mode: 'apply', ok: status.ok, elapsedMs, backupId: backup === false ? null : backupId, actionCount: plan.summary.actionCount, archiveBytes: inv.tiers.archive, errors: errors.length })
    status.runs = runs
    writeJsonAtomic(dirs.status, status, false)
    if (log) log(`[retention] apply done: backup=${backupInfo.id} actions=${plan.summary.actionCount} compressed=${result.compress.length} ttl=${result.ttl.length} memory=${result.memory?.rows ?? 0} errors=${errors.length} elapsed=${elapsedMs}ms archive=${(inv.tiers.archive / 1024 / 1024).toFixed(2)}MB`)
    return status
  } catch (error) {
    errors.push(`fatal: ${String(error?.message ?? error).slice(0, 200)}`)
    return { ...plan, ok: false, mode: 'apply', dryRun: false, errors, warnings, error: errors[errors.length - 1], elapsedMs: Date.now() - t0, backup: backup === false ? null : backupInfo }
  } finally {
    releaseLock(dirs.lock)
  }
}

// ---------------------------------------------------------------------------
// status / auto tick
// ---------------------------------------------------------------------------

/** Compact storage/retention summary for the API/UI (no raw logs, no file lists). */
export function retentionStatus({ stateDir: rootArg = stateDir(), now = Date.now() } = {}) {
  const root = resolve(String(rootArg))
  const nowMs = Number(now) || Date.now()
  const dirs = retentionRoots(root)
  let policy
  try { policy = resolveRetentionPolicy({ stateDir: root }) } catch { policy = { ...DEFAULT_RETENTION_POLICY } }
  const inv = inventory(root, policy, nowMs)
  const last = readJson(dirs.status, null)
  const lastRunMs = Number(last?.lastRunMs ?? 0) || null
  const nextDueMs = lastRunMs ? lastRunMs + Number(policy.autoIntervalHours) * HOUR : nowMs
  const lock = readJson(dirs.lock, null)
  const backups = listBackups(root)
  let backupBytes = 0
  for (const id of backups) backupBytes += bytesOf(join(root, 'retention-backup', id))
  let latestBackup = null
  try {
    const bm = readJson(join(root, 'retention-backup', backups[backups.length - 1] ?? '', 'manifest.json'), null)
    if (bm) latestBackup = { id: bm.id, createdAt: bm.createdAt, count: bm.count, bytes: bm.bytes }
  } catch {}
  // task-50 trace ring is owned by market-engine-dev (self-capped <=300 rows / 24h):
  // retention only reports it as a protected hot track — it never trims/compresses it.
  let decisionTraces = { path: 'yuanxi/decision-traces.jsonl', exists: false, bytes: 0, rows: 0, ringMax: 300, maxAgeHours: 24, managedBy: 'trace-ring', retention: 'hot-only; never trimmed or compressed by data-retention' }
  try {
    const dt = join(root, 'yuanxi', 'decision-traces.jsonl')
    if (existsSync(dt)) {
      const buf = readFileSync(dt)
      decisionTraces = { ...decisionTraces, exists: true, bytes: buf.length, rows: buf.toString('utf8').split(/\r?\n/).filter(s => s.trim()).length }
    }
  } catch {}
  return {
    schema: RETENTION_SCHEMA,
    ok: true,
    at: isoNow(nowMs),
    enabled: policy.auto !== false,
    auto: policy.auto !== false,
    lastRunAt: last?.lastRunAt ?? null,
    lastRun: last ? { at: last.lastRunAt ?? null, ok: last.ok, elapsedMs: last.elapsedMs ?? null, backupId: last.backup?.id ?? null, summary: last.summary ?? null, errors: Array.isArray(last.errors) ? last.errors.length : 0 } : null,
    nextDueAt: isoNow(nextDueMs),
    due: nowMs >= nextDueMs,
    running: Boolean(lock && Number(lock.at) && nowMs - Number(lock.at) < 15 * 60_000 && pidAlive(lock.pid)),
    tiers: {
      hot: inv.tiers.hot, warm: inv.tiers.warm, cold: inv.tiers.cold, archive: inv.tiers.archive,
      backup: inv.tiers.backup, models: inv.tiers.models, cache: inv.tiers.cache, total: inv.tiers.total,
    },
    archive: { bytes: inv.tiers.archive, warmBytes: inv.tiers.warm, coldBytes: inv.tiers.cold, files: inv.counts.archiveFiles, compressedFiles: inv.counts.compressedFiles, rollupFiles: inv.counts.rollupFiles, backupCount: backups.length, backupBytes, latestBackup },
    policy: {
      warmDays: policy.warmDays, coldDays: policy.coldDays, rollupDays: policy.rollupDays,
      snapshotHotHours: policy.snapshotHotHours, snapshotSampleMinutes: policy.snapshotSampleMinutes,
      executionKeep: policy.executionKeep, worldEventsKeep: policy.worldEventsKeep, messagesKeep: policy.messagesKeep,
      archiveBudgetMb: policy.archiveBudgetMb, autoIntervalHours: policy.autoIntervalHours, auto: policy.auto,
    },
    retention: {
      // UI-facing labels (compact)
      title: '存储与保留',
      summary: `热 ${(inv.tiers.hot / 1048576).toFixed(1)}MB · 归档 ${(inv.tiers.archive / 1048576).toFixed(1)}MB · 冷 ${(inv.tiers.cold / 1048576).toFixed(1)}MB`,
      hotMb: Number((inv.tiers.hot / 1048576).toFixed(2)),
      archiveMb: Number((inv.tiers.archive / 1048576).toFixed(2)),
      coldMb: Number((inv.tiers.cold / 1048576).toFixed(2)),
      backupMb: Number((inv.tiers.backup / 1048576).toFixed(2)),
      lastRunAt: last?.lastRunAt ?? null,
      nextDueAt: isoNow(nextDueMs),
    },
    lastError: last && last.ok === false ? (last.errors?.[0] ?? null) : null,
    tracks: { decisionTraces },
  }
}

/**
 * Auto schedule tick: called from index.js startup + interval.  Runs apply only
 * when due and enabled; never throws; never blocks trading (caller should not
 * await on the hot path or wraps in catch).
 */
export function retentionAutoTick({ stateDir: rootArg = stateDir(), now = Date.now(), policy = null, log = null, force = false } = {}) {
  try {
    if (String(process.env.D01_RETENTION_AUTO ?? '').trim() === '0') return { ok: true, skipped: 'disabled' }
    const root = resolve(String(rootArg))
    const pol = resolveRetentionPolicy({ stateDir: root, policy })
    if (!force && pol.auto === false) return { ok: true, skipped: 'auto_disabled' }
    const st = retentionStatus({ stateDir: root, now })
    if (!force && st.running) return { ok: true, skipped: 'running' }
    if (!force && st.lastRunAt && !st.due) return { ok: true, skipped: 'not_due', nextDueAt: st.nextDueAt }
    const result = runRetention({ mode: 'apply', stateDir: root, now, policy: pol, backup: true, log })
    return { ok: result.ok !== false, ran: true, summary: result.summary ?? null, errors: result.errors ?? [], backup: result.backup?.id ?? null }
  } catch (error) {
    return { ok: false, ran: false, error: String(error?.message ?? error).slice(0, 200) }
  }
}

export default {
  DEFAULT_RETENTION_POLICY, RETENTION_SCHEMA, ROLLUP_SCHEMA, BACKUP_SCHEMA,
  resolveRetentionPolicy, retentionRoots, planRetention, runRetention, retentionStatus,
  retentionAutoTick, restoreRetentionBackup, listRetentionBackups, buildDayRollup,
}
