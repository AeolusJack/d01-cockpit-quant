/**
 * Long-term archive for everything the quant engine produces.
 *
 * Goal: the operator can later replay and study "what did the machine actually
 * do" without touching the live state files. Every run leaves a durable record:
 *
 *   <dir>/sessions/<startedAt>.json   one file per run: goals, review, curve, trades
 *   <dir>/trades/<yyyy-mm-dd>.jsonl   one line per fill (open/close, fee, funding)
 *   <dir>/equity/<yyyy-mm-dd>.jsonl   one line per tick mark (equity, pnl, exposure)
 *   <dir>/events/<yyyy-mm-dd>.jsonl   decisions, risk actions, venue switches, llm notes
 *   <dir>/index.json                  session index, so the UI never scans directories
 *
 * The directory is configurable (`config.archive.dir`); the default lives inside
 * the plugin state so a fresh install needs no setup. Writes are append-only and
 * best-effort: an archive failure must never break trading.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { isAbsolute, join, resolve } from 'node:path'

import { loadConfig } from './config.js'
import { stateDir } from './paths.js'

const DEFAULT_DIR = join(stateDir(), 'archive')

function settings() {
  let config = {}
  try {
    config = loadConfig()
  } catch {
    config = {}
  }
  const raw = config?.archive ?? {}
  const dir = raw.dir ? (isAbsolute(raw.dir) ? raw.dir : resolve(here, '..', raw.dir)) : DEFAULT_DIR
  return {
    dir,
    enabled: raw.enabled !== false,
    keepDays: Number(raw.keepDays) > 0 ? Number(raw.keepDays) : 0,
  }
}

/** Absolute archive directory actually in use. */
export function archiveDir() {
  return settings().dir
}

function ensure(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function dayStamp(ts = Date.now()) {
  const date = new Date(ts)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function append(kind, record, ts) {
  const { dir, enabled } = settings()
  if (!enabled) return false
  try {
    const target = ensure(join(dir, kind))
    appendFileSync(join(target, `${dayStamp(ts)}.jsonl`), `${JSON.stringify(record)}\n`)
    return true
  } catch {
    return false
  }
}

function readIndex(dir) {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'))
    return {
      updatedAt: parsed.updatedAt ?? null,
      dir,
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
    }
  } catch {
    return { updatedAt: null, dir, sessions: [] }
  }
}

function writeIndex(dir, index) {
  try {
    ensure(dir)
    const tmp = join(dir, 'index.json.tmp')
    writeFileSync(tmp, JSON.stringify({ ...index, dir, updatedAt: Date.now() }, null, 2))
    renameSync(tmp, join(dir, 'index.json'))
  } catch {
    /* index is a convenience cache; session files remain authoritative */
  }
}

/** Metadata row for one run, kept small so the list view is cheap to load. */
function sessionRow(session, review, summary) {
  const base = session?.baselineEquity ?? summary?.equity ?? null
  const equity = summary?.equity ?? session?.review?.equity ?? null
  const pnl = base != null && equity != null ? Number((equity - base).toFixed(2)) : null
  return {
    id: String(session?.startedAt ?? Date.now()),
    startedAt: session?.startedAt ?? null,
    stoppedAt: session?.stoppedAt ?? null,
    status: session?.status ?? 'unknown',
    stopReason: session?.stopReason ?? null,
    goals: session?.goals ?? null,
    baselineEquity: base,
    equity,
    pnl,
    pnlPct: base ? Number((((equity ?? base) - base) / base * 100).toFixed(3)) : null,
    trades: summary?.trades ?? session?.trades ?? 0,
    winRate: summary?.winRate ?? null,
    profitFactor: summary?.profitFactor ?? null,
    maxDrawdownPct: summary?.maxDrawdownPct ?? null,
    review: review
      ? { verdict: review.verdict ?? null, headline: review.headline ?? null, findings: review.findings ?? [], nextIdeas: review.nextIdeas ?? [] }
      : null,
  }
}

function upsertIndexRow(dir, row) {
  const index = readIndex(dir)
  const rows = index.sessions.filter(item => item.id !== row.id)
  rows.push(row)
  rows.sort((left, right) => (right.startedAt ?? 0) - (left.startedAt ?? 0))
  writeIndex(dir, { ...index, sessions: rows.slice(0, 500) })
}

/**
 * Persist (or refresh) one run. Called on every tick while running so a crash
 * still leaves a usable record, and again at stop time with the review attached.
 */
export function recordSession({ session, review, summary, curve, instruments, events }) {
  const { dir, enabled } = settings()
  if (!enabled || !session?.startedAt) return false
  const row = sessionRow(session, review, summary)
  const payload = {
    ...row,
    mode: session.mode ?? null,
    venue: session.venue ?? null,
    review: review ?? session.review ?? null,
    summary: summary ?? null,
    curve: Array.isArray(curve) ? curve.slice(-2880) : [],
    instruments: Array.isArray(instruments)
      ? instruments.map(item => ({
        key: item.key,
        label: item.label,
        market: item.market,
        price: item.price,
        pct24: item.pct24,
        regime: item.regime?.id ?? null,
        net: item.signal?.net ?? null,
        direction: item.signal?.direction ?? null,
      }))
      : [],
    events: Array.isArray(events) ? events.slice(0, 200) : [],
    updatedAt: Date.now(),
  }
  try {
    const target = ensure(join(dir, 'sessions'))
    const file = join(target, `${row.id}.json`)
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(payload, null, 2))
    renameSync(tmp, file)
    upsertIndexRow(dir, row)
    return true
  } catch {
    return false
  }
}

/** One fill, with the costs the engine actually charged. */
const PLAN_FILE = 'sizing-plans.jsonl'
const PLAN_KEEP = 5000

export function sizingPlanFile() {
  return join(archiveDir(), PLAN_FILE)
}

/**
 * Keep the sizing trace of every entry so the plan can be audited, exported and
 * replayed later. One JSONL line per opened position.
 */
export function recordSizingPlan(entry) {
  const target = archiveDir()
  mkdirSync(target, { recursive: true })
  const file = join(target, PLAN_FILE)
  appendFileSync(file, `${JSON.stringify(entry)}\n`)
  try {
    if (statSync(file).size > 4 * 1024 * 1024) {
      const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
      writeFileSync(file, `${lines.slice(-PLAN_KEEP).join('\n')}\n`)
    }
  } catch { /* best effort trim */ }
  return entry
}

/**
 * Merge imported plan rows back into the local ledger. Rows are de-duplicated on
 * (ts, key) so exporting and re-importing the same file is a no-op.
 */
export function importSizingPlans(plans) {
  const existing = new Set(listSizingPlans(1e6).map(row => `${row.ts}:${row.key}`))
  let added = 0
  let skipped = 0
  for (const plan of plans) {
    if (!plan || !Number.isFinite(Number(plan.ts)) || !plan.key) { skipped += 1; continue }
    const id = `${plan.ts}:${plan.key}`
    if (existing.has(id)) { skipped += 1; continue }
    const target = archiveDir()
    mkdirSync(target, { recursive: true })
    appendFileSync(join(target, PLAN_FILE), `${JSON.stringify(plan)}\n`)
    existing.add(id)
    added += 1
  }
  return { added, skipped }
}

export function listSizingPlans(limit = 200) {
  const file = sizingPlanFile()
  if (!existsSync(file)) return []
  const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
  return lines.slice(-Math.max(1, limit)).map((line) => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
}

export function recordTrade(trade) {
  if (!trade) return false
  return append('trades', { ...trade, archivedAt: Date.now() }, trade.ts ?? Date.now())
}

/** One equity mark per tick: the raw material for later curve analysis. */
export function recordEquity(point) {
  if (!point) return false
  return append('equity', { ...point, archivedAt: Date.now() }, point.ts ?? Date.now())
}

/** Decisions, risk reactions, venue switches, model notes. */
export function recordEvent(event) {
  if (!event) return false
  return append('events', { ...event, archivedAt: Date.now() }, event.ts ?? Date.now())
}

/**
 * 1.0.114: close out archived rows that are still marked "running" even though
 * their session is no longer active. Before this, runs superseded by a new
 * session (or stopped without review) stayed "运行中" in 历史库 forever. Called
 * on read with the ids of the sessions that are genuinely running right now
 * (live primary + paper shadow). The row/file are finalized once; active runs
 * are never touched.
 */
export function reconcileArchive(activeIds = null) {
  if (!Array.isArray(activeIds)) return { reconciled: 0 }
  const { dir } = settings()
  const index = readIndex(dir)
  const active = new Set(activeIds.filter(Boolean).map(id => String(id)))
  let reconciled = 0
  for (const row of index.sessions ?? []) {
    if (row.status !== 'running' || row.stoppedAt) continue
    if (active.has(String(row.id))) continue
    const file = join(dir, 'sessions', `${row.id}.json`)
    let payload = null
    try { payload = JSON.parse(readFileSync(file, 'utf8')) } catch { payload = null }
    const stoppedAt = Number(payload?.updatedAt ?? payload?.stoppedAt ?? row.startedAt ?? Date.now()) || Date.now()
    const stopReason = payload?.stopReason ?? 'superseded'
    row.status = 'stopped'
    row.stopReason = stopReason
    row.stoppedAt = stoppedAt
    if (payload) {
      payload.status = 'stopped'
      payload.stopReason = stopReason
      payload.stoppedAt = stoppedAt
      try {
        const tmp = `${file}.tmp`
        writeFileSync(tmp, JSON.stringify(payload, null, 2))
        renameSync(tmp, file)
      } catch { /* index row is still fixed even if file write fails */ }
    }
    reconciled += 1
  }
  if (reconciled) writeIndex(dir, { ...index, sessions: index.sessions })
  return { reconciled }
}

/** Session list for the history view, newest first. */
export function listSessions(limit = 60, { activeIds = null } = {}) {
  if (Array.isArray(activeIds)) reconcileArchive(activeIds)
  const { dir } = settings()
  const index = readIndex(dir)
  if (index.sessions.length) return index.sessions.slice(0, limit)
  // Fallback: rebuild from files when the index was lost.
  try {
    const rows = readdirSync(join(dir, 'sessions'))
      .filter(name => name.endsWith('.json'))
      .map(name => {
        try {
          const parsed = JSON.parse(readFileSync(join(dir, 'sessions', name), 'utf8'))
          return sessionRow(parsed, parsed.review, parsed.summary)
        } catch {
          return null
        }
      })
      .filter(Boolean)
      .sort((left, right) => (right.startedAt ?? 0) - (left.startedAt ?? 0))
    return rows.slice(0, limit)
  } catch {
    return []
  }
}

/** Full archived run, including curve, trades and review. */
export function getSession(id, { activeIds = null } = {}) {
  if (Array.isArray(activeIds)) reconcileArchive(activeIds)
  const { dir } = settings()
  const safe = String(id ?? '').replace(/[^0-9-]/g, '')
  if (!safe) return null
  try {
    return JSON.parse(readFileSync(join(dir, 'sessions', `${safe}.json`), 'utf8'))
  } catch {
    return null
  }
}

/** Trades recorded on one day (or today), for the drill-down view. */
export function tradesOf(day) {
  const { dir } = settings()
  const target = day ? String(day).slice(0, 10) : dayStamp()
  // task-49: older critical trade days are gzip-compressed by retention (never deleted).
  // Read plain `.jsonl` first; fall back to `.jsonl.gz` so history stays readable.
  const parse = text => text.split('\n').filter(line => line.trim()).map(line => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
  try {
    return parse(readFileSync(join(dir, 'trades', `${target}.jsonl`), 'utf8'))
  } catch {
    try {
      return parse(gunzipSync(readFileSync(join(dir, 'trades', `${target}.jsonl.gz`))).toString('utf8'))
    } catch {
      return []
    }
  }
}

/** Aggregate counters + on-disk size, shown in the history header. */
export function archiveStats() {
  const { dir, enabled, keepDays } = settings()
  const index = readIndex(dir)
  const sizes = {}
  let bytes = 0
  for (const kind of ['sessions', 'trades', 'equity', 'events']) {
    let total = 0
    try {
      const folder = join(dir, kind)
      for (const name of readdirSync(folder)) {
        try {
          total += statSync(join(folder, name)).size
        } catch {
          /* ignore */
        }
      }
    } catch {
      total = 0
    }
    sizes[kind] = total
    bytes += total
  }
  return {
    dir,
    enabled,
    keepDays,
    sessions: index.sessions.length,
    updatedAt: index.updatedAt,
    bytes,
    sizes,
  }
}

/** Drop archives older than keepDays (0 keeps everything). */
export function prune() {
  const { dir, keepDays } = settings()
  if (!keepDays) return { removed: 0 }
  const cutoff = Date.now() - keepDays * 86400000
  let removed = 0
  for (const kind of ['trades', 'equity', 'events']) {
    try {
      for (const name of readdirSync(join(dir, kind))) {
        if (name.endsWith('.gz')) continue // compressed day files are managed by retention (TTL/budget), not legacy prune
        const stamp = Date.parse(name.replace('.jsonl', 'T00:00:00'))
        if (Number.isFinite(stamp) && stamp < cutoff) {
          try {
            writeFileSync(join(dir, kind, name), '')
          } catch {
            /* ignore */
          }
          removed += 1
        }
      }
    } catch {
      /* folder missing */
    }
  }
  return { removed }
}
