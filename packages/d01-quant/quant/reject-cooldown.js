/**
 * Per-symbol rejection cooldown for live opening orders.
 *
 * A rejected opening order (e.g. OKX minimum lot > the risk/gross-cap
 * allocation on a small account) used to be retried on every tick, producing
 * an endless intent/sent/rejected stream for the same symbol.  The cooldown:
 *   - is keyed by ONE symbol only (never blocks other symbols);
 *   - expires after a TTL (default 10 minutes, config.rejectCooldownMin);
 *   - is reset early when the conditions that caused the rejection change:
 *     a deposit / equity increase (available grows), a new session or account,
 *     leverage / margin-mode / sizing / risk / fees / capital / universe
 *     changes, or the planned quantity bucket changes.
 * PnL noise does not reset it: available is only compared for a meaningful
 * INCREASE, and raw equity/price is deliberately not part of the context.
 *
 * Reduce-only closes never consult the cooldown.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from './paths.js'

export const DEFAULT_REJECT_COOLDOWN_MIN = 10
const RESET_ABS_USD = 0.05
const RESET_REL = 0.01

function cooldownFile() {
  return join(stateDir(), 'reject-cooldowns.json')
}

function readBook() {
  try {
    if (!existsSync(cooldownFile())) return { version: 1, cooldowns: {} }
    const parsed = JSON.parse(readFileSync(cooldownFile(), 'utf8'))
    return parsed && typeof parsed.cooldowns === 'object' && parsed.cooldowns ? parsed : { version: 1, cooldowns: {} }
  } catch {
    return { version: 1, cooldowns: {} }
  }
}

function writeBook(book) {
  try {
    const file = cooldownFile()
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(book, null, 2))
    renameSync(tmp, file)
  } catch {
    /* cooldown is advisory; a failed write must never block trading or closes */
  }
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = stable(value[key])
    return out
  }
  return value
}

function same(a, b) {
  return JSON.stringify(stable(a ?? null)) === JSON.stringify(stable(b ?? null))
}

function round(n, digits = 4) {
  const x = Number(n)
  if (!Number.isFinite(x)) return 0
  const p = 10 ** digits
  return Math.round(x * p) / p
}

/** TTL in ms; default 10 minutes; optional config.rejectCooldownMin. */
export function rejectCooldownMs(config = {}) {
  const raw = Number(config?.rejectCooldownMin ?? DEFAULT_REJECT_COOLDOWN_MIN)
  const min = Number.isFinite(raw) && raw > 0 ? Math.min(120, Math.max(0.5, raw)) : DEFAULT_REJECT_COOLDOWN_MIN
  return Math.round(min * 60_000)
}

/** Quantity bucket: stable under tiny price/rounding drift, changes when sizing really changes. */
export function qtyBucket(qty) {
  const n = Number(qty)
  if (!Number.isFinite(n) || n <= 0) return null
  return Number(n.toPrecision(2))
}

/**
 * Snapshot of the conditions relevant to opening this symbol.  The context is
 * stored with a rejection and compared when deciding whether the gate is
 * still closed.  Keep it free of PnL/price noise (no equity, no mark price).
 */
export function buildRejectContext({ request, info, config, available } = {}) {
  const cfg = config ?? {}
  const position = request?.position ?? {}
  return {
    runId: request?.runId ?? null,
    key: position.key ?? request?.key ?? null,
    side: position.side ?? null,
    accountFingerprint: info?.accountFingerprint ?? null,
    venue: info?.venue ?? null,
    simulated: Boolean(info?.simulated),
    leverage: Number(cfg.margin?.leverage ?? 1),
    marginMode: cfg.margin?.mode === 'cross' ? 'cross' : 'isolated',
    sizing: cfg.sizing ?? null,
    risk: cfg.risk ?? null,
    fees: cfg.fees ?? null,
    capital: cfg.capital ?? null,
    universe: Array.isArray(cfg.universe) ? [...cfg.universe].sort().join(',') : null,
    qtyBucket: qtyBucket(request?.qty),
    available: round(available ?? info?.available ?? 0, 4),
  }
}

/** Did a condition that could change the allocation change enough to reopen the gate? */
export function conditionsChanged(previous, current) {
  if (!previous || !current) return true
  for (const key of ['runId', 'key', 'side', 'accountFingerprint', 'venue', 'simulated', 'leverage', 'marginMode',
    'sizing', 'risk', 'fees', 'capital', 'universe', 'qtyBucket']) {
    if (!same(previous[key], current[key])) return true
  }
  // A deposit / margin increase (or a meaningful equity gain) reopens the gate.
  // Tiny PnL / fee drifts do not.
  const before = Number(previous.available ?? 0)
  const now = Number(current.available ?? 0)
  if (now - before >= Math.max(RESET_ABS_USD, Math.abs(before) * RESET_REL)) return true
  return false
}

function prune(book, now) {
  let changed = false
  for (const [key, row] of Object.entries(book.cooldowns ?? {})) {
    if (!row || !(Number(row.until) > now)) {
      delete book.cooldowns[key]
      changed = true
    }
  }
  return changed
}

/**
 * Is this symbol cooling down?  Expired / condition-changed records are removed
 * and the gate reopens automatically.
 * @returns {{active:boolean, until?:number, remainingMs?:number, error?:string, reason?:string}}
 */
export function activeCooldown(key, context, { now = Date.now() } = {}) {
  const book = readBook()
  const row = book.cooldowns?.[key]
  if (!row) return { active: false }
  if (prune(book, now)) writeBook(book)
  const fresh = book.cooldowns?.[key]
  if (!fresh) return { active: false, reason: 'expired' }
  if (conditionsChanged(fresh.context, context)) {
    delete book.cooldowns[key]
    writeBook(book)
    return { active: false, reason: 'conditions-changed' }
  }
  return { active: true, until: Number(fresh.until), remainingMs: Math.max(0, Number(fresh.until) - now), error: fresh.error ?? '' }
}

/** Record a rejected opening attempt for exactly one symbol. */
export function noteRejection({ key, error, context, now = Date.now(), ttlMs } = {}) {
  if (!key) return null
  const book = readBook()
  prune(book, now)
  const ttl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Number(ttlMs) : DEFAULT_REJECT_COOLDOWN_MIN * 60_000
  const row = {
    key,
    at: now,
    until: now + ttl,
    ttlMs: ttl,
    error: String(error ?? '').slice(0, 240),
    context,
  }
  book.cooldowns[key] = row
  writeBook(book)
  return row
}

/** Clear one symbol's cooldown (successful open, explicit close, etc.). */
export function clearCooldown(key) {
  const book = readBook()
  if (!book.cooldowns?.[key]) return false
  delete book.cooldowns[key]
  writeBook(book)
  return true
}

export function clearAllCooldowns() {
  writeBook({ version: 1, cooldowns: {} })
}

/** Read-only view (for diagnostics / UI); expired records are not included. */
export function listCooldowns({ now = Date.now() } = {}) {
  const book = readBook()
  const out = []
  for (const [key, row] of Object.entries(book.cooldowns ?? {})) {
    if (row && Number(row.until) > now) out.push({ key, until: row.until, at: row.at, error: row.error, ttlMs: row.ttlMs })
  }
  return out
}
