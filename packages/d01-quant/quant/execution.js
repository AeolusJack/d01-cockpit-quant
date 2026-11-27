/**
 * Execution layer: a visible order log plus the venue status the panel shows.
 *
 * Safety model (settings live in quant/state/config.json)
 * - mode 'paper' (default) → orders are simulated by quant/paper.js only.
 * - mode 'live' + liveEnabled true + keys for the selected venue → orders are sent.
 * - Anything short of that downgrades to `shadow`: the intent is logged, nothing is sent.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig, secretsOf, venueOf } from './config.js'
import { recordEvent, recordTrade } from './archive.js'

const here = dirname(fileURLToPath(import.meta.url))
const STATE_DIR = join(here, 'state')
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
