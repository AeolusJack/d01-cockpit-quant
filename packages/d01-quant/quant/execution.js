/**
 * Execution layer: a visible order log plus the venue status the panel shows.
 *
 * Safety model (settings live in quant/state/config.json)
 * - mode 'paper' (default) → orders are simulated by quant/paper.js only.
 * - mode 'live' + liveEnabled true + keys for the selected venue → orders are sent.
 * - Anything short of that downgrades to `shadow`: the intent is logged, nothing is sent.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig, secretsOf, venueOf } from './config.js'
import { recordEvent, recordTrade } from './archive.js'
import { stateDir } from './paths.js'

const STATE_DIR = stateDir()
const LOG_FILE = join(STATE_DIR, 'execution.json')
const LOG_LIMIT = 400

function ensureDir() {
  if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true })
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJson(file, value) {
  ensureDir()
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(value))
  renameSync(tmp, file)
}

export function recentEvents(limit = 40) {
  const file = readJson(LOG_FILE, { events: [] })
  return { events: (file.events ?? []).slice(0, Math.max(1, limit)), total: (file.events ?? []).length }
}

export function logEvent(event) {
  const file = readJson(LOG_FILE, { events: [] })
  const entry = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    ts: Date.now(),
    ...event,
  }
  const events = [entry, ...(file.events ?? [])].slice(0, LOG_LIMIT)
  writeJson(LOG_FILE, { events, updatedAt: Date.now() })
  // Mirror into the long-term archive: fills become trades, everything else events.
  try {
    if (entry.kind === 'trade') recordTrade(entry)
    else recordEvent(entry)
  } catch {
    /* archiving is best effort and must never block trading */
  }
  return entry
}

/** Who would receive an order right now, and are we actually armed? */
export function venueInfo() {
  const config = loadConfig()
  const secrets = secretsOf(config)
  const { venue, ready, mode, liveEnabled } = venueOf(config)
  const log = readJson(LOG_FILE, { events: [] })
  const events = log.events ?? []
  const last = events[0] ?? null
  const live = mode === 'live' && liveEnabled && ready
  return {
    venue,
    accountFingerprint: ready ? createHash('sha256').update(JSON.stringify([
      venue, venue === 'okx' ? config.trading?.okx?.simulated !== false : Boolean(config.trading?.testnet),
      venue === 'okx' ? secrets.okxKey : secrets.key,
    ])).digest('hex') : null,
    mode,
    liveEnabled,
    live,
    shadow: mode === 'live' && !live,
    configured: ready,
    keys: {
      binance: Boolean(secrets.key && secrets.secret),
      okx: Boolean(secrets.okxKey && secrets.okxSecret && secrets.okxPassphrase),
    },
    simulated: venue === 'okx' ? config.trading?.okx?.simulated !== false : Boolean(config.trading?.testnet),
    maxNotionalUsd: config.trading?.maxNotionalUsd ?? 500,
    apiBase: venue === 'okx'
      ? 'https://www.okx.com'
      : config.trading?.testnet ? 'https://testnet.binancefuture.com' : 'https://fapi.binance.com',
    updatedAt: log.updatedAt ?? null,
    lastEventAt: last?.ts ?? null,
    orderCount: events.filter(event => event.kind === 'order').length,
  }
}

/** Record a decision that did not produce an order (skip / hold / blocked). */
export function logDecision(event) {
  return logEvent({ kind: 'decision', ...event })
}

// ---------------------------------------------------------------------------
// Live order ledger
//
// `execution.json` is the human-readable event log. The order ledger is the
// machine state: every intent gets a clientOrderId before it leaves the
// process, and every status transition is persisted so a restart can see
// "sent but never confirmed" instead of silently treating it as filled.
// ---------------------------------------------------------------------------
const ORDER_FILE = join(STATE_DIR, 'orders.json')
const ORDER_LIMIT = 500

const finalStates = new Set(['filled', 'rejected', 'expired', 'canceled'])
function readOrders() {
  if (!existsSync(ORDER_FILE)) return []
  const rows = JSON.parse(readFileSync(ORDER_FILE, 'utf8')).orders
  if (!Array.isArray(rows)) throw new Error('订单账本无法解析')
  return rows
}

export function recentOrders(limit = 50) {
  return readOrders().slice(0, Math.max(1, limit))
}

export function orderView(limit = 30) {
  const rows = readOrders()
  const pending = rows.filter(row => !finalStates.has(row.status))
  const visible = [...pending, ...rows.filter(row => finalStates.has(row.status))].slice(0, limit)
  return {
    total: rows.length, pending: pending.length,
    rows: visible.map(({ clientOrderId, key, venue, simulated, status, reduceOnly, qty, filledQty, avgPrice,
      reservedNotional, executionDeviationUsd, feeKind, fills, history, reconciledAt }) => ({
      clientOrderId, key, venue, simulated, status, reduceOnly, qty, filledQty, avgPrice, reservedNotional, executionDeviationUsd,
      feeKind, feeCurrencies: [...new Set((fills ?? []).map(row => row.currency).filter(Boolean))], history, reconciledAt,
    })),
  }
}

export function orderByClientId(clientOrderId) {
  return readOrders().find(order => order.clientOrderId === clientOrderId) ?? null
}

/** Orders that left the process but never reached a terminal state. */
export function pendingOrders({ olderThanMs = 0 } = {}) {
  const cutoff = Date.now() - Math.max(0, Number(olderThanMs) || 0)
  return readOrders().filter(order => !finalStates.has(order.status) && Number(order.updatedAt ?? 0) <= cutoff)
}

/**
 * Conservative startup recovery: we cannot safely infer a fill from a missing
 * acknowledgement. Mark old in-flight orders unknown and let the live gate stay
 * closed until the operator reconciles them against the exchange.
 */
export function recoverStaleOrders({ olderThanMs = 10 * 60_000 } = {}) {
  const stale = pendingOrders({ olderThanMs })
  for (const order of stale) {
    updateOrder(order.clientOrderId, {
      status: 'unknown',
      error: order.error ?? '启动时未确认的订单；请到交易所核对后手动处理',
      recoveredAt: Date.now(),
    })
  }
  return stale
}

export function recordOrder(order) {
  const rows = readOrders()
  const now = Date.now()
  const existing = rows.find(row => row.clientOrderId === order.clientOrderId)
  const entry = {
    ...existing,
    ...order,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    history: [...(existing?.history ?? []), { at: now, status: order.status }].slice(-20),
  }
  const orders = [entry, ...rows.filter(row => row.clientOrderId !== entry.clientOrderId)].filter((row, i) => i < ORDER_LIMIT || !finalStates.has(row.status))
  writeJson(ORDER_FILE, { orders, updatedAt: now })
  if (existing?.status !== entry.status || existing?.filledQty !== entry.filledQty) {
    try {
      const { clientOrderId, key, venue, side, qty, price, status, orderId, filledQty, avgPrice, reason } = entry
      logEvent({ kind: 'order', clientOrderId, key, venue, side, qty, price, status, orderId, filledQty, avgPrice, reason })
    } catch { /* The order ledger is authoritative. */ }
  }
  return entry
}

export function updateOrder(clientOrderId, patch) {
  const existing = orderByClientId(clientOrderId)
  if (!existing) return null
  return recordOrder({ ...existing, ...patch, clientOrderId })
}
