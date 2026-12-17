/**
 * YUANSHI observation-packet and outcome collector (D-01 side).
 *
 * Pulls the raw public series required by Project-YUANSHI/perps/features.py
 * from Binance (fapi + data-api.binance.vision / api.binance.com spot), OKX,
 * FRED and Farside, applies strict causal truncation at
 * `anchor = entry_ms - 2h`, validates every series, and returns a
 * `yuanshi.observation.v1` packet. Also computes matured outcome labels using
 * the same formula as `perps/features.py::labels`.
 *
 * Design notes
 *  - All HTTP goes through an injectable `http = { json(url, opts), text(url, opts) }`.
 *    The default uses D-01's `net.js` (`json` / `request`), so direct/proxy
 *    fallback and TLS handling stay in one place. Tests inject a plain mock.
 *  - `createYuanxiCollector({ http, cacheTtlMs, maxConcurrent })` returns a
 *    reusable instance. The provider creates one instance per refresh and
 *    shares it across targets, so repeated reference series (BTC/QQQ/XAU
 *    bars, flows, macro) are fetched once. Cache keys are `<url>|anchor=<ms>`
 *    and ONLY successfully fetched + validated series are cached; failures
 *    (network, rate limit, malformed data) are never cached. Concurrent
 *    requests for the same key are de-duplicated in flight even when the TTL
 *    is 0. Default TTL is 20 minutes (URLs/keys contain the anchor, so a new
 *    slot never reuses an older slot's data).
 *  - Causality: every request is bounded by `anchor` and every series is
 *    filtered to `ts <= anchor`; a final packet-wide check rejects any row
 *    with a timestamp beyond `anchor`. The anchor bar itself is only read once
 *    it has closed (at `anchor + 1h`; collection refuses to run earlier).
 *  - Never substitute spot bars for perpetual bars. Spot only falls back from
 *    the Binance data-api mirror to api.binance.com. Missing / malformed data
 *    fails the whole packet with an error naming the series; nothing is
 *    zero-filled.
 *
 * Aligned with the YUANSHI service validator (yuanxi_service/packet.py):
 *  - required keys per (venue, symbol); all timestamps are integer ms <= anchor,
 *    strictly increasing;
 *  - target-venue bars: >= 48 contiguous hourly bars ending at anchor (we fetch 72);
 *    all other Binance bar-like series (binance-<S>-bars, premium, spot, refs)
 *    cover the last 48 target timestamps hourly (72 contiguous ending at anchor);
 *  - okx-<S>-bars: 8 columns ([ts,o,h,l,c,vol,quote,0]); when OKX is the target
 *    venue it must be 48 contiguous bars ending at anchor; as a cross-venue
 *    reference missing hours are tolerated (features use as-of semantics);
 *  - funding: raw fundingTime (not rounded), covers anchor-72h..anchor, adjacent
 *    gaps <= 8h + 60s, last event within 8h + 60s of anchor; 5 days are fetched;
 *  - OI: >= ~72h of hourly history and per-target-ts as-of availability within
 *    3h with >= 24 prior rows (limit=100 fetched; merged on common timestamps);
 *  - flows: per-target-ts latest available flow within 6 days (40 most recent
 *    rows with available <= anchor); macro: within 8 days (160-day FRED window,
 *    last 120 rows).
 */
import { json as netJson, request as netRequest } from '../../net.js'
import {
  HOUR_MS,
  HORIZON_MS,
  SLOT_MS,
  YUANXI_BASES,
  OBSERVATION_SCHEMA,
  computeOutcome,
} from './protocol.js'

// ---------------------------------------------------------------------------
// Public constants
// ---------------------------------------------------------------------------

export const SUPPORTED_BASES = Object.freeze([...YUANXI_BASES])
export const SUPPORTED_VENUES = Object.freeze(['binance', 'okx'])

const DAY_MS = 24 * HOUR_MS

const BINANCE_FAPI = 'https://fapi.binance.com'
const BINANCE_VISION = 'https://data-api.binance.vision'
const BINANCE_SPOT = 'https://api.binance.com'
const OKX_BASE = 'https://www.okx.com'
const FRED_BASE = 'https://fred.stlouisfed.org/graph/fredgraph.csv'
const FARSIDE_BASE = 'https://farside.co.uk'

/** Default HTTP client: D-01's net.js (direct first, then local proxy fallback). */
export const DEFAULT_HTTP = {
  json: (url, options = {}) => netJson(url, options),
  text: (url, options = {}) => netRequest(url, options),
}

export const DEFAULT_CACHE_TTL_MS = 20 * 60_000
export const DEFAULT_MAX_CONCURRENT = 8
export const DEFAULT_TIMEOUT_MS = 20_000
/** FRED measured ~9s and Farside ~4.7s on the reference network: give them room. */
export const SLOW_SOURCE_TIMEOUT_MS = 30_000
/** Transient-failure retry: up to 2 retries per request (500ms, then 1000ms). */
export const DEFAULT_MAX_RETRIES = 2
export const DEFAULT_RETRY_DELAY_MS = 500

const BARS_LIMIT = 72
const BARS_MIN = 48
const FUNDING_LOOKBACK_MS = 5 * DAY_MS
const FUNDING_WINDOW_MS = 72 * HOUR_MS
const FUNDING_SKEW_MS = 60_000
const FUNDING_MAX_GAP_MS = HORIZON_MS + FUNDING_SKEW_MS
const OI_LIMIT = 100
const OI_LOOKBACK_MS = 72 * HOUR_MS
const OI_ASOF_MS = 3 * HOUR_MS
const OI_MIN_PRIOR = 24
const OUTCOME_BARS_LIMIT = 24
const OUTCOME_BARS_MIN = 12
const FLOW_DELAY_MS = 72 * HOUR_MS
const FLOW_MAX_AGE_MS = 6 * DAY_MS
const FLOW_LIMIT = 40
const FLOW_MIN_ROWS = 5
const MACRO_DELAY_DAYS = Object.freeze({ VIXCLS: 3, DFII10: 3, DTWEXBGS: 10, DGS10: 3 })
const MACRO_CODES = Object.freeze(['VIXCLS', 'DFII10', 'DTWEXBGS', 'DGS10'])
const MACRO_LOOKBACK_DAYS = 160
const MACRO_KEEP_ROWS = 120
const MACRO_MIN_ROWS = 30
const MACRO_MAX_AGE_MS = 8 * DAY_MS
const FUNDS = Object.freeze({ BTC: 'bitcoin', ETH: 'ethereum' })
const FLOW_SYMBOLS = Object.freeze(['BTC', 'ETH'])

const MONTHS = Object.freeze({
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
})

const OUTCOME_FIELDS = Object.freeze([
  'entry_price', 'exit_price', 'high', 'low', 'funding_paid', 'net', 'up', 'down', 'label_ready_at',
])

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function fail(message, code = 'COLLECT_FAILED', extra = {}) {
  const error = new Error(message)
  error.code = code
  Object.assign(error, extra)
  return error
}

function errorText(error, limit = 300) {
  return String(error?.message ?? error ?? 'unknown error').slice(0, limit)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

/** UTC calendar date `YYYY-MM-DD` for a millisecond timestamp. */
function utcDate(ms) {
  const date = new Date(ms)
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`
}

/** Target bar timestamps the service will align every other series against. */
function targetTimestamps(anchorMs) {
  const out = []
  for (let i = 47; i >= 0; i -= 1) out.push(anchorMs - i * HOUR_MS)
  return out
}

function createLimiter(limit) {
  const max = Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_MAX_CONCURRENT
  let active = 0
  const queue = []
  const pump = () => {
    while (active < max && queue.length) {
      const job = queue.shift()
      active += 1
      Promise.resolve()
        .then(job.fn)
        .then(job.resolve, job.reject)
        .finally(() => {
          active -= 1
          pump()
        })
    }
  }
  return fn => new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject })
    pump()
  })
}

function normalizeHttp(http) {
  const client = http ?? DEFAULT_HTTP
  if (!client || typeof client.json !== 'function' || typeof client.text !== 'function') {
    throw new TypeError('http must provide json(url, opts) and text(url, opts)')
  }
  return client
}

/**
 * Classify an upstream failure as transient. Only those are retried:
 *  - transport/TLS/proxy/timeout errors ("network failed", socket reset, ...);
 *  - HTTP 429, 5xx, or a Cloudflare challenge (403 "Just a moment...").
 * 4xx data errors (bad symbol, bad parameter, geo-block 451, ...) are NOT
 * retried — retrying cannot fix them and would only delay the failure.
 */
function isTransientError(error) {
  const message = String(error?.message ?? error ?? '')
  const status = /upstream (\d{3})\b/.exec(message)
  if (status) {
    const code = Number(status[1])
    if (code === 429 || code >= 500) return true
    if (code === 403 && /just a moment|cloudflare|challenge/i.test(message)) return true
    return false
  }
  if (/just a moment|cloudflare|challenge-platform/i.test(message)) return true
  return /network failed|fetch failed|socket|tls|secure|timeout|timed out|aborted|econn|etimedout|eai_again|enotfound|epipe|und_err|other side closed|proxy connect|no proxy available|terminated/i.test(message)
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Series keys required by the YUANSHI service for a (venue, symbol) target.
 * Pure helper exported for tests / provider diagnostics.
 */
export function requiredSeriesKeys(venue, symbol) {
  if (!SUPPORTED_VENUES.includes(venue)) throw new TypeError(`unsupported venue ${venue}`)
  if (!SUPPORTED_BASES.includes(symbol)) throw new TypeError(`unsupported symbol ${symbol}`)
  const keys = []
  const add = key => { if (!keys.includes(key)) keys.push(key) }
  add(`${venue}-${symbol}-bars`)
  add(`${venue}-${symbol}-funding`)
  add(`binance-${symbol}-bars`)
  add(`binance-${symbol}-premium`)
  add(`binance-${symbol}-spot`)
  add(`okx-${symbol}-bars`)
  if (symbol === 'BTC' || symbol === 'ETH') add(`${symbol}-oi`)
  add('binance-BTC-bars')
  add('binance-QQQ-bars')
  add('binance-XAU-bars')
  add('BTC-flow')
  add('ETH-flow')
  for (const code of MACRO_CODES) add(code)
  return keys
}

// ---------------------------------------------------------------------------
// Row parsers / validators
// ---------------------------------------------------------------------------

/** Validate one OHLCV row: all finite, o/h/l/c/v/q > 0, OHLC self-consistent. */
function validOhlcvRow({ ts, open, high, low, close, volume, quote, taker, label }) {
  if (!Number.isInteger(ts)) throw fail(`${label}: timestamp must be an integer ms value (got ${String(ts)})`, 'BAD_SERIES')
  for (const [name, value] of [['open', open], ['high', high], ['low', low], ['close', close], ['volume', volume], ['quote', quote]]) {
    if (!isFiniteNumber(value) || !(value > 0)) throw fail(`${label}: ${name} must be a finite positive number at ts=${ts}`, 'BAD_SERIES')
  }
  if (!(high >= Math.max(open, close, low))) throw fail(`${label}: high < max(open, close, low) at ts=${ts}`, 'BAD_SERIES')
  if (!(low <= Math.min(open, high, close))) throw fail(`${label}: low > min(open, high, close) at ts=${ts}`, 'BAD_SERIES')
  if (taker !== undefined) {
    if (!isFiniteNumber(taker) || taker < 0 || taker > quote + 1e-5) throw fail(`${label}: taker_buy_quote out of range at ts=${ts}`, 'BAD_SERIES')
  }
}

/** Binance klines (fapi / spot mirror) -> raw 8-col rows. */
function parseBinanceKlines(payload, label) {
  if (!Array.isArray(payload)) {
    const detail = payload && typeof payload === 'object' ? `${payload.code ?? ''} ${payload.msg ?? ''}`.trim() : 'unexpected payload'
    throw fail(`${label}: unexpected klines payload${detail ? ` (${detail})` : ''}`, 'BAD_SERIES')
  }
  const rows = []
  for (const row of payload) {
    if (!Array.isArray(row) || row.length < 11) throw fail(`${label}: malformed kline row (expected 12 columns)`, 'BAD_SERIES')
    const ts = Number(row[0])
    const open = Number(row[1])
    const high = Number(row[2])
    const low = Number(row[3])
    const close = Number(row[4])
    const volume = Number(row[5])
    const quote = Number(row[7])
    const taker = Number(row[10])
    validOhlcvRow({ ts, open, high, low, close, volume, quote, taker, label })
    rows.push([ts, open, high, low, close, volume, quote, taker])
  }
  return rows
}

/** Binance premiumIndexKlines -> [ts, premium] (premium can be negative). */
function parseBinancePremium(payload, label) {
  if (!Array.isArray(payload)) {
    const detail = payload && typeof payload === 'object' ? `${payload.code ?? ''} ${payload.msg ?? ''}`.trim() : 'unexpected payload'
    throw fail(`${label}: unexpected premium payload${detail ? ` (${detail})` : ''}`, 'BAD_SERIES')
  }
  const rows = []
  for (const row of payload) {
    if (!Array.isArray(row) || row.length < 5) throw fail(`${label}: malformed premium kline row`, 'BAD_SERIES')
    const ts = Number(row[0])
    const premium = Number(row[4])
    if (!Number.isInteger(ts) || !isFiniteNumber(premium)) throw fail(`${label}: bad premium row at ts=${String(row[0])}`, 'BAD_SERIES')
    rows.push([ts, premium])
  }
  return rows
}

/** OKX history-candles -> [ts,o,h,l,c,volume,quote,0]; confirmed bars only. */
function parseOkxKlines(payload, label) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw fail(`${label}: unexpected OKX payload`, 'BAD_SERIES')
  if (payload.code !== undefined && String(payload.code) !== '0') {
    throw fail(`${label}: OKX error code=${payload.code} ${payload.msg ?? ''}`.trim(), 'BAD_SERIES')
  }
  if (!Array.isArray(payload.data)) throw fail(`${label}: OKX payload has no data array`, 'BAD_SERIES')
  const rows = []
  for (const row of payload.data) {
    if (!Array.isArray(row) || row.length < 9) throw fail(`${label}: malformed OKX candle row`, 'BAD_SERIES')
    if (String(row[8]) !== '1') continue // only confirmed candles
    const ts = Number(row[0])
    const open = Number(row[1])
    const high = Number(row[2])
    const low = Number(row[3])
    const close = Number(row[4])
    const volume = Number(row[5])
    const quote = Number(row[7])
    validOhlcvRow({ ts, open, high, low, close, volume, quote, taker: undefined, label: `${label} (ts=${ts})` })
    rows.push([ts, open, high, low, close, volume, quote, 0])
  }
  return rows
}

/**
 * Deduplicate/filter/sort bars, keep the last `limit` rows with ts <= anchor,
 * then enforce shape (optionally contiguous ending at anchor).
 */
function finalizeBars(rows, { anchorMs, label, limit, minRows, requireContiguous = true, requireLastAnchor = true }) {
  const map = new Map()
  for (const row of rows) {
    if (!(row[0] <= anchorMs)) continue
    map.set(row[0], row)
  }
  let out = [...map.values()].sort((a, b) => a[0] - b[0])
  if (out.length > limit) out = out.slice(-limit)
  if (!out.length) throw fail(`${label}: no bars at or before anchor ${anchorMs}`, 'BAD_SERIES')
  if (requireContiguous || requireLastAnchor) {
    if (requireLastAnchor && out[out.length - 1][0] !== anchorMs) {
      throw fail(`${label}: anchor bar missing (last bar ts=${out[out.length - 1][0]}, anchor=${anchorMs})`, 'BAD_SERIES')
    }
    if (out.length < minRows) throw fail(`${label}: too few bars (${out.length} < ${minRows}) ending at anchor ${anchorMs}`, 'BAD_SERIES')
  } else if (out.length < minRows) {
    throw fail(`${label}: too few bars (${out.length} < ${minRows})`, 'BAD_SERIES')
  }
  if (requireContiguous) {
    for (let i = 1; i < out.length; i += 1) {
      if (out[i][0] - out[i - 1][0] !== HOUR_MS) {
        throw fail(`${label}: non-contiguous hourly bars at ts=${out[i][0]}`, 'BAD_SERIES')
      }
    }
  }
  return out
}

function validFundingRow(row) {
  if (!Array.isArray(row) || row.length < 2) return false
  const ts = row[0]
  const rate = row[1]
  return Number.isInteger(ts) && isFiniteNumber(rate)
}

/**
 * Funding validation shared by Binance/OKX and prediction/outcome fetches.
 * Raw fundingTime is kept un-rounded (service allows ±60s around the hour).
 *  - all ts <= rawEndMs (rawEndMs is anchor for forecasts, anchor+60s for outcomes);
 *  - coverage: first row at or before anchor-72h;
 *  - adjacent gaps <= 8h+60s (checked across the 72h window and its predecessor);
 *  - last row within 8h+60s of anchor.
 */
function validateFunding(rows, anchorMs, label) {
  const sorted = rows.filter(validFundingRow).sort((a, b) => a[0] - b[0])
  if (!sorted.length) throw fail(`${label}: no funding events`, 'BAD_SERIES')
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i][0] <= sorted[i - 1][0]) throw fail(`${label}: funding timestamps are not strictly increasing`, 'BAD_SERIES')
  }
  const windowStart = anchorMs - FUNDING_WINDOW_MS
  if (sorted[0][0] > windowStart) {
    throw fail(`${label}: funding does not cover anchor-72h (first event at ${new Date(sorted[0][0]).toISOString()})`, 'BAD_SERIES')
  }
  for (const [ts] of sorted) {
    const aligned = Math.round(ts / HOUR_MS) * HOUR_MS
    if (Math.abs(ts - aligned) > FUNDING_SKEW_MS) throw fail(`${label}: funding timestamp ${ts} is more than 60s off the hour`, 'BAD_SERIES')
  }
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i][0] < windowStart) continue
    const gap = sorted[i][0] - sorted[i - 1][0]
    if (!(gap > 0) || gap > FUNDING_MAX_GAP_MS) {
      throw fail(`${label}: funding gap ${Math.round(gap / 60_000)}min exceeds 8h at ${new Date(sorted[i][0]).toISOString()}`, 'BAD_SERIES')
    }
  }
  const last = sorted[sorted.length - 1][0]
  if (last < anchorMs - FUNDING_MAX_GAP_MS) {
    throw fail(`${label}: last funding event is ${Math.round((anchorMs - last) / 60_000)}min before anchor (max 8h)`, 'BAD_SERIES')
  }
  return sorted
}

function parseFredCsv(text, code, delayDays, anchorMs, label) {
  if (typeof text !== 'string' || !text.trim()) throw fail(`${label}: empty FRED response`, 'BAD_SERIES')
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (lines.length < 2) throw fail(`${label}: FRED CSV has no data rows`, 'BAD_SERIES')
  const header = lines[0].split(',').map(cell => cell.trim())
  let valueIndex = header.findIndex(name => name === code)
  if (valueIndex < 0) valueIndex = header.length - 1
  const map = new Map()
  let sawDatedRow = false
  for (const line of lines.slice(1)) {
    const cells = line.split(',').map(cell => cell.trim())
    const dateText = cells[0]
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText ?? '')
    if (!match) continue
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    const observed = Date.UTC(year, month - 1, day)
    const check = new Date(observed)
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
      throw fail(`${label}: invalid FRED observation_date ${dateText}`, 'BAD_SERIES')
    }
    sawDatedRow = true
    const raw = cells[valueIndex] ?? ''
    if (raw === '' || raw === '.') continue
    const value = Number(raw)
    if (!isFiniteNumber(value)) throw fail(`${label}: non-numeric FRED value "${raw}" on ${dateText}`, 'BAD_SERIES')
    const available = observed + delayDays * DAY_MS
    if (available <= anchorMs) map.set(available, value)
  }
  if (!sawDatedRow) throw fail(`${label}: FRED CSV structure not recognised (no observation_date rows)`, 'BAD_SERIES')
  return [...map.entries()].map(([ts, value]) => [ts, value]).sort((a, b) => a[0] - b[0])
}

/** Validate macro rows against every target timestamp's as-of freshness. */
function validateMacro(rows, code, anchorMs, label) {
  let out = rows
  if (out.length > MACRO_KEEP_ROWS) out = out.slice(-MACRO_KEEP_ROWS)
  if (out.length < MACRO_MIN_ROWS) throw fail(`${label}: too few macro rows (${out.length} < ${MACRO_MIN_ROWS})`, 'BAD_SERIES')
  for (let i = 1; i < out.length; i += 1) {
    if (!(out[i][0] > out[i - 1][0])) throw fail(`${label}: macro availability is not strictly increasing`, 'BAD_SERIES')
  }
  const targets = targetTimestamps(anchorMs)
  for (const t of targets) {
    let lo = 0
    let hi = out.length - 1
    let found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (out[mid][0] <= t) { found = mid; lo = mid + 1 } else hi = mid - 1
    }
    if (found < 0 || t - out[found][0] > MACRO_MAX_AGE_MS) {
      throw fail(`${label}: stale macro data at ts=${t} (${found < 0 ? 'no observation available' : `${Math.round((t - out[found][0]) / DAY_MS)}d old`})`, 'BAD_SERIES')
    }
  }
  return out
}

function parseFarsideDate(text) {
  const match = /^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/.exec(text)
  if (!match) return null
  const month = MONTHS[match[2].toLowerCase()]
  if (month === undefined) return null
  const day = Number(match[1])
  const year = Number(match[3])
  const ms = Date.UTC(year, month, day)
  const check = new Date(ms)
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month || check.getUTCDate() !== day) return null
  return ms
}

function stripHtml(cell) {
  return cell
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#8722;|&minus;/gi, '-')
    .replace(/\u00a0/g, ' ')
    .trim()
}

/** Farside ETF flow table -> [available_ms, usd_million] sorted ascending, filtered available <= anchor. */
function parseFarsideHtml(html, anchorMs, label) {
  if (typeof html !== 'string' || !html.trim()) throw fail(`${label}: empty Farside response`, 'BAD_SERIES')
  const rowMatches = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
  if (!rowMatches.length) throw fail(`${label}: Farside HTML has no <tr> rows (structure changed?)`, 'BAD_SERIES')
  const map = new Map()
  let datedRows = 0
  for (const rowMatch of rowMatches) {
    const cells = [...rowMatch[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(match => stripHtml(match[1]))
    if (!cells.length) continue
    const dateMs = parseFarsideDate(cells[0])
    if (dateMs === null) {
      if (/^\d{1,2}\s+[A-Za-z]{3}\s+\d{4}$/.test(cells[0])) throw fail(`${label}: invalid Farside date "${cells[0]}"`, 'BAD_SERIES')
      continue
    }
    datedRows += 1
    let raw = String(cells[cells.length - 1]).replace(/,/g, '').replace(/\s/g, '').replace(/\$/g, '')
    if (/^\(.*\)$/.test(raw)) raw = `-${raw.slice(1, -1)}`
    raw = raw.replace(/[\u2212\u2013\u2014]/g, '-')
    if (raw === '' || raw === '-' || /^n\/?a$/i.test(raw)) continue
    const value = Number(raw)
    if (!isFiniteNumber(value)) throw fail(`${label}: cannot parse Farside USD-million value "${cells[cells.length - 1]}"`, 'BAD_SERIES')
    const available = dateMs + FLOW_DELAY_MS
    if (available <= anchorMs) map.set(available, value)
  }
  if (!datedRows) throw fail(`${label}: Farside HTML has no dated <td> rows (structure changed?)`, 'BAD_SERIES')
  const rows = [...map.entries()].map(([ts, value]) => [ts, value]).sort((a, b) => a[0] - b[0])
  return rows
}

/** Validate flow rows against every target timestamp's as-of freshness (<= 6 days). */
function validateFlows(rows, anchorMs, label) {
  let out = rows
  if (out.length > FLOW_LIMIT) out = out.slice(-FLOW_LIMIT)
  if (out.length < FLOW_MIN_ROWS) throw fail(`${label}: too few flow rows (${out.length} < ${FLOW_MIN_ROWS})`, 'BAD_SERIES')
  for (let i = 1; i < out.length; i += 1) {
    if (!(out[i][0] > out[i - 1][0])) throw fail(`${label}: flow availability is not strictly increasing`, 'BAD_SERIES')
  }
  const targets = targetTimestamps(anchorMs)
  for (const t of targets) {
    let lo = 0
    let hi = out.length - 1
    let found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (out[mid][0] <= t) { found = mid; lo = mid + 1 } else hi = mid - 1
    }
    if (found < 0 || t - out[found][0] > FLOW_MAX_AGE_MS) {
      throw fail(`${label}: stale ETF flow at ts=${t} (${found < 0 ? 'no flow available' : `${Math.round((t - out[found][0]) / DAY_MS)}d old`})`, 'BAD_SERIES')
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Collector factory
// ---------------------------------------------------------------------------

/**
 * Create a reusable collector instance.
 *
 * @param {object} [options]
 * @param {{json:Function,text:Function}} [options.http] injectable HTTP client
 *   (`json(url, opts)` / `text(url, opts)`); defaults to D-01 `net.js`.
 * @param {number} [options.cacheTtlMs=20min] TTL for successful series results;
 *   0 disables caching (in-flight de-duplication still applies).
 * @param {number} [options.maxConcurrent=8] max concurrent series loaders.
 * @param {number} [options.maxRetries=2] retries per HTTP request for transient
 *   failures only (network/TLS/proxy/timeout, HTTP 429/5xx, Cloudflare
 *   challenge). 4xx data errors are never retried.
 * @param {number} [options.retryDelayMs=500] base backoff; attempt n waits
 *   `retryDelayMs * n` (500ms, then 1000ms). Tests may pass 0.
 * @returns {{
 *   collectObservationPacket: Function,
 *   collectOutcome: Function,
 *   requiredSeriesKeys: Function,
 *   clearCache: Function,
 *   cacheSize: Function,
 *   stats: {requests:number, retries:number, cacheHits:number, pendingHits:number},
 *   http: object, cacheTtlMs: number, maxConcurrent: number,
 *   maxRetries: number, retryDelayMs: number
 * }}
 */
export function createYuanxiCollector({
  http = DEFAULT_HTTP,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  maxConcurrent = DEFAULT_MAX_CONCURRENT,
  maxRetries = DEFAULT_MAX_RETRIES,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
} = {}) {
  const client = normalizeHttp(http)
  const ttl = Number.isFinite(Number(cacheTtlMs)) && Number(cacheTtlMs) > 0 ? Number(cacheTtlMs) : 0
  const concurrency = Number.isInteger(maxConcurrent) && maxConcurrent > 0 ? maxConcurrent : DEFAULT_MAX_CONCURRENT
  const retries = Number.isInteger(maxRetries) && maxRetries >= 0 ? maxRetries : DEFAULT_MAX_RETRIES
  const retryDelay = Number.isFinite(Number(retryDelayMs)) && Number(retryDelayMs) >= 0 ? Number(retryDelayMs) : DEFAULT_RETRY_DELAY_MS
  const limiter = createLimiter(concurrency)
  const cache = new Map()
  const pending = new Map()
  const stats = { requests: 0, retries: 0, cacheHits: 0, pendingHits: 0 }

  /**
   * Cache + in-flight dedupe around a full "fetch + parse + validate" loader.
   * The key MUST include the anchor (`<url>|anchor=<ms>`): the same URL shape
   * at a different anchor must never reuse an older slot's rows. Only resolved
   * (validated) values are cached; failures propagate and are not stored.
   */
  async function load(key, loader) {
    if (ttl > 0) {
      const hit = cache.get(key)
      if (hit && Date.now() - hit.at < ttl) {
        stats.cacheHits += 1
        return hit.value
      }
    }
    const inflight = pending.get(key)
    if (inflight) {
      stats.pendingHits += 1
      return inflight
    }
    const run = (async () => {
      const value = await limiter(loader)
      if (ttl > 0) cache.set(key, { at: Date.now(), value })
      return value
    })()
    pending.set(key, run)
    try {
      return await run
    } finally {
      if (pending.get(key) === run) pending.delete(key)
    }
  }

  function clearCache() {
    cache.clear()
  }

  /**
   * Single HTTP call with transient retries (500ms, 1000ms backoff).
   * `requests` counts every attempt; `retries` counts retried attempts.
   * Non-transient errors (4xx data errors, malformed payloads) bubble up
   * immediately without a retry. Only the *successful* result ever reaches
   * the series cache (see `load`); failures are never cached.
   */
  async function callWithRetry(label, kind, url, requestOptions) {
    let lastError = null
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      stats.requests += 1
      try {
        if (kind === 'json') return await client.json(url, requestOptions)
        return await client.text(url, requestOptions)
      } catch (error) {
        lastError = error
        if (attempt >= retries || !isTransientError(error)) break
        stats.retries += 1
        await sleep(retryDelay * (attempt + 1))
      }
    }
    throw new Error(`${label}: ${errorText(lastError)}`)
  }

  async function callJson(label, url, timeout = DEFAULT_TIMEOUT_MS) {
    return callWithRetry(label, 'json', url, { timeout })
  }

  async function callText(label, url, timeout = SLOW_SOURCE_TIMEOUT_MS, requestOptions = {}) {
    return callWithRetry(label, 'text', url, { timeout, ...requestOptions })
  }

  // ---- Binance ------------------------------------------------------------

  async function loadBinanceBars(symbol, anchorMs, { limit = BARS_LIMIT, minRows = BARS_MIN, label }) {
    const end = anchorMs + HOUR_MS - 1
    const url = `${BINANCE_FAPI}/fapi/v1/klines?symbol=${symbol}USDT&interval=1h&limit=${limit}&endTime=${end}`
    const key = `${url}|anchor=${anchorMs}`
    return load(key, async () => {
      const raw = await callJson(label, url, DEFAULT_TIMEOUT_MS)
      const parsed = parseBinanceKlines(raw, label)
      return finalizeBars(parsed, { anchorMs, label, limit, minRows, requireContiguous: true, requireLastAnchor: true })
    })
  }

  async function loadBinancePremium(symbol, anchorMs, label) {
    const end = anchorMs + HOUR_MS - 1
    const url = `${BINANCE_FAPI}/fapi/v1/premiumIndexKlines?symbol=${symbol}USDT&interval=1h&limit=${BARS_LIMIT}&endTime=${end}`
    const key = `${url}|anchor=${anchorMs}`
    return load(key, async () => {
      const raw = await callJson(label, url, DEFAULT_TIMEOUT_MS)
      const parsed = parseBinancePremium(raw, label)
      const map = new Map()
      for (const row of parsed) if (row[0] <= anchorMs) map.set(row[0], row)
      let rows = [...map.values()].sort((a, b) => a[0] - b[0])
      if (rows.length > BARS_LIMIT) rows = rows.slice(-BARS_LIMIT)
      if (rows.length < BARS_MIN) throw fail(`${label}: too few premium bars (${rows.length} < ${BARS_MIN})`, 'BAD_SERIES')
      if (rows[rows.length - 1][0] !== anchorMs) throw fail(`${label}: anchor bar missing (last ts=${rows[rows.length - 1][0]}, anchor=${anchorMs})`, 'BAD_SERIES')
      for (let i = 1; i < rows.length; i += 1) {
        if (rows[i][0] - rows[i - 1][0] !== HOUR_MS) throw fail(`${label}: non-contiguous premium bars at ts=${rows[i][0]}`, 'BAD_SERIES')
      }
      return rows
    })
  }

  /**
   * Binance spot bars: data-api.binance.vision first, api.binance.com second.
   * Never falls back to fapi/perpetual data.
   */
  async function loadBinanceSpot(symbol, anchorMs, label) {
    const end = anchorMs + HOUR_MS - 1
    const query = `symbol=${symbol}USDT&interval=1h&limit=${BARS_LIMIT}&endTime=${end}`
    const primaryUrl = `${BINANCE_VISION}/api/v3/klines?${query}`
    const fallbackUrl = `${BINANCE_SPOT}/api/v3/klines?${query}`
    const key = `${primaryUrl}|anchor=${anchorMs}`
    return load(key, async () => {
      let firstError = null
      try {
        const raw = await callJson(`${label} (vision)`, primaryUrl, DEFAULT_TIMEOUT_MS)
        return finalizeBars(parseBinanceKlines(raw, `${label} (vision)`), { anchorMs, label, limit: BARS_LIMIT, minRows: BARS_MIN, requireContiguous: true, requireLastAnchor: true })
      } catch (error) {
        firstError = error
      }
      try {
        const raw = await callJson(`${label} (api.binance.com)`, fallbackUrl, DEFAULT_TIMEOUT_MS)
        return finalizeBars(parseBinanceKlines(raw, `${label} (api.binance.com)`), { anchorMs, label, limit: BARS_LIMIT, minRows: BARS_MIN, requireContiguous: true, requireLastAnchor: true })
      } catch (error) {
        throw fail(`${label}: spot unavailable (vision: ${errorText(firstError, 140)} | api.binance.com: ${errorText(error, 140)})`, 'BAD_SERIES')
      }
    })
  }

  async function loadBinanceFunding(symbol, anchorMs, rawEndMs, label) {
    const start = anchorMs - FUNDING_LOOKBACK_MS
    const url = `${BINANCE_FAPI}/fapi/v1/fundingRate?symbol=${symbol}USDT&startTime=${start}&endTime=${rawEndMs}&limit=1000`
    const key = `${url}|anchor=${anchorMs}`
    return load(key, async () => {
      const raw = await callJson(label, url, DEFAULT_TIMEOUT_MS)
      if (!Array.isArray(raw)) {
        const detail = raw && typeof raw === 'object' ? `${raw.code ?? ''} ${raw.msg ?? ''}`.trim() : 'unexpected payload'
        throw fail(`${label}: unexpected funding payload${detail ? ` (${detail})` : ''}`, 'BAD_SERIES')
      }
      const map = new Map()
      for (const item of raw) {
        if (!item || typeof item !== 'object') throw fail(`${label}: malformed funding row`, 'BAD_SERIES')
        const ts = Number(item.fundingTime)
        const rate = Number(item.fundingRate)
        if (!Number.isInteger(ts) || !isFiniteNumber(rate)) throw fail(`${label}: bad funding row (fundingTime=${String(item.fundingTime)})`, 'BAD_SERIES')
        if (ts >= start && ts <= rawEndMs) map.set(ts, [ts, rate])
      }
      return validateFunding([...map.values()], anchorMs, label)
    })
  }

  // ---- OKX ----------------------------------------------------------------

  /**
   * OKX history-candles. `after` is exclusive: `after=anchor+1h` returns bars
   * with ts < anchor+1h (i.e. through the anchor bar). Rows arrive descending;
   * only `confirm === '1'` rows are kept. Pages backwards until 72 bars (or the
   * requested limit) are covered.
   */
  async function loadOkxBars(symbol, anchorMs, { limit = BARS_LIMIT, minRows = BARS_MIN, requireContiguous = true, requireLastAnchor = true, label }) {
    const instId = `${symbol}-USDT-SWAP`
    const firstUrl = `${OKX_BASE}/api/v5/market/history-candles?instId=${instId}&bar=1H&limit=100&after=${anchorMs + HOUR_MS}`
    const key = `${firstUrl}|anchor=${anchorMs}`
    return load(key, async () => {
      const map = new Map()
      let after = anchorMs + HOUR_MS
      let pages = 0
      for (; pages < 5; pages += 1) {
        const url = `${OKX_BASE}/api/v5/market/history-candles?instId=${instId}&bar=1H&limit=100&after=${after}`
        const raw = await callJson(label, url, DEFAULT_TIMEOUT_MS)
        const rows = parseOkxKlines(raw, label)
        if (!rows.length) break
        let minTs = Infinity
        for (const row of rows) {
          if (row[0] > anchorMs) continue
          map.set(row[0], row)
          if (row[0] < minTs) minTs = row[0]
        }
        // Enough history once we reach anchor-(limit-1)h, or the page made no
        // progress / was short.
        if (minTs <= anchorMs - (limit - 1) * HOUR_MS) break
        const rawPageLength = Array.isArray(raw?.data) ? raw.data.length : 0
        if (rawPageLength < 2 || minTs >= after) break
        after = minTs
      }
      if (!map.size) throw fail(`${label}: no confirmed OKX bars at or before anchor ${anchorMs}`, 'BAD_SERIES')
      return finalizeBars([...map.values()], { anchorMs, label, limit, minRows, requireContiguous, requireLastAnchor })
    })
  }

  async function loadOkxFunding(symbol, anchorMs, rawEndMs, label) {
    const instId = `${symbol}-USDT-SWAP`
    const start = anchorMs - FUNDING_LOOKBACK_MS
    const firstUrl = `${OKX_BASE}/api/v5/public/funding-rate-history?instId=${instId}&limit=100&after=${rawEndMs + 1}`
    const key = `${firstUrl}|anchor=${anchorMs}`
    return load(key, async () => {
      const map = new Map()
      let after = rawEndMs + 1
      for (let page = 0; page < 4; page += 1) {
        const url = `${OKX_BASE}/api/v5/public/funding-rate-history?instId=${instId}&limit=100&after=${after}`
        const raw = await callJson(label, url, DEFAULT_TIMEOUT_MS)
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail(`${label}: unexpected OKX funding payload`, 'BAD_SERIES')
        if (raw.code !== undefined && String(raw.code) !== '0') throw fail(`${label}: OKX funding error code=${raw.code} ${raw.msg ?? ''}`.trim(), 'BAD_SERIES')
        const data = raw.data
        if (!Array.isArray(data)) throw fail(`${label}: OKX funding payload has no data array`, 'BAD_SERIES')
        if (!data.length) break
        let minTs = Infinity
        for (const item of data) {
          if (!item || typeof item !== 'object') throw fail(`${label}: malformed OKX funding row`, 'BAD_SERIES')
          const ts = Number(item.fundingTime)
          const rateRaw = item.realizedRate ?? item.fundingRate
          const rate = Number(rateRaw)
          if (!Number.isInteger(ts) || !isFiniteNumber(rate)) throw fail(`${label}: bad OKX funding row (fundingTime=${String(item.fundingTime)})`, 'BAD_SERIES')
          if (ts < minTs) minTs = ts
          if (ts >= start && ts <= rawEndMs) map.set(ts, [ts, rate])
        }
        if (!Number.isFinite(minTs) || minTs <= start) break
        if (data.length < 2 || minTs >= after) break
        after = minTs
      }
      return validateFunding([...map.values()], anchorMs, label)
    })
  }

  // ---- Open interest + long/short account ratio (BTC/ETH only) -------------

  async function loadOpenInterest(symbol, anchorMs, label) {
    const oiUrl = `${BINANCE_FAPI}/futures/data/openInterestHist?symbol=${symbol}USDT&period=1h&limit=${OI_LIMIT}`
    const ratioUrl = `${BINANCE_FAPI}/futures/data/globalLongShortAccountRatio?symbol=${symbol}USDT&period=1h&limit=${OI_LIMIT}`
    const key = `${oiUrl}|${ratioUrl}|anchor=${anchorMs}`
    return load(key, async () => {
      const [oiRaw, ratioRaw] = await Promise.all([
        callJson(`${label} openInterestHist`, oiUrl, DEFAULT_TIMEOUT_MS),
        callJson(`${label} globalLongShortAccountRatio`, ratioUrl, DEFAULT_TIMEOUT_MS),
      ])
      const asArray = (payload, what) => {
        if (!Array.isArray(payload)) {
          const detail = payload && typeof payload === 'object' ? `${payload.code ?? ''} ${payload.msg ?? ''}`.trim() : 'unexpected payload'
          throw fail(`${label}: ${what} unexpected payload${detail ? ` (${detail})` : ''}`, 'BAD_SERIES')
        }
        return payload
      }
      const oiMap = new Map()
      for (const item of asArray(oiRaw, 'openInterestHist')) {
        if (!item || typeof item !== 'object') throw fail(`${label}: malformed openInterestHist row`, 'BAD_SERIES')
        const ts = Number(item.timestamp)
        const oi = Number(item.sumOpenInterest)
        if (!Number.isInteger(ts) || ts % HOUR_MS !== 0) throw fail(`${label}: bad OI timestamp ${String(item.timestamp)}`, 'BAD_SERIES')
        if (!isFiniteNumber(oi) || !(oi > 0)) throw fail(`${label}: bad sumOpenInterest at ts=${ts}`, 'BAD_SERIES')
        if (ts <= anchorMs) oiMap.set(ts, oi)
      }
      const ratioMap = new Map()
      for (const item of asArray(ratioRaw, 'globalLongShortAccountRatio')) {
        if (!item || typeof item !== 'object') throw fail(`${label}: malformed globalLongShortAccountRatio row`, 'BAD_SERIES')
        const ts = Number(item.timestamp)
        const ratio = Number(item.longShortRatio)
        if (!Number.isInteger(ts) || ts % HOUR_MS !== 0) throw fail(`${label}: bad ratio timestamp ${String(item.timestamp)}`, 'BAD_SERIES')
        if (!isFiniteNumber(ratio) || !(ratio > 0)) throw fail(`${label}: bad longShortRatio at ts=${ts}`, 'BAD_SERIES')
        if (ts <= anchorMs) ratioMap.set(ts, ratio)
      }
      const common = [...oiMap.keys()].filter(ts => ratioMap.has(ts)).sort((a, b) => a - b)
      let rows = common.map(ts => [ts, oiMap.get(ts), ratioMap.get(ts)])
      if (rows.length > OI_LIMIT) rows = rows.slice(-OI_LIMIT)
      if (rows.length < OI_MIN_PRIOR + 1) throw fail(`${label}: too few merged OI rows (${rows.length} < ${OI_MIN_PRIOR + 1})`, 'BAD_SERIES')

      // Mirror the service's as-of requirement for every target timestamp:
      // for t in last 48 hours, the row used at t-1h must be at most 3h old and
      // have at least 24 earlier rows (oi4/oi24 lags need >= 72h of history).
      for (const t of targetTimestamps(anchorMs)) {
        const probe = t - HOUR_MS
        let lo = 0
        let hi = rows.length - 1
        let found = -1
        while (lo <= hi) {
          const mid = (lo + hi) >> 1
          if (rows[mid][0] <= probe) { found = mid; lo = mid + 1 } else hi = mid - 1
        }
        if (found < 0) throw fail(`${label}: OI history does not reach ${new Date(probe).toISOString()}`, 'BAD_SERIES')
        if (probe - rows[found][0] > OI_ASOF_MS) throw fail(`${label}: OI stale at ${new Date(probe).toISOString()} (${Math.round((probe - rows[found][0]) / HOUR_MS)}h old)`, 'BAD_SERIES')
        if (found < OI_MIN_PRIOR) throw fail(`${label}: OI history before ${new Date(rows[found][0]).toISOString()} has only ${found} rows (< ${OI_MIN_PRIOR}); need >= 72h`, 'BAD_SERIES')
      }
      return rows
    })
  }

  // ---- Farside flows -------------------------------------------------------

  async function loadFlow(symbol, anchorMs, label) {
    const slug = FUNDS[symbol]
    if (!slug) throw fail(`${label}: unsupported flow symbol ${symbol}`, 'BAD_INPUT')
    const url = `${FARSIDE_BASE}/${slug}-etf-flow-all-data/`
    const key = `${url}|anchor=${anchorMs}`
    return load(key, async () => {
      // Farside is behind Cloudflare and answers 403 "Just a moment..." on
      // direct requests from the reference network; D-01's local HTTP proxy
      // serves the real page. Try the proxy first (net.js `proxyOnly`), then
      // fall back to a direct request for networks where direct works.
      // (The injected mock ignores these options.)
      let html
      let proxyError = null
      try {
        html = await callText(label, url, SLOW_SOURCE_TIMEOUT_MS, { proxyOnly: true })
      } catch (error) {
        proxyError = error
      }
      if (html === undefined) {
        try {
          html = await callText(label, url, SLOW_SOURCE_TIMEOUT_MS)
        } catch (directError) {
          throw fail(`${label}: ${errorText(proxyError, 140)} | direct: ${errorText(directError, 140)}`, 'BAD_SERIES')
        }
      }
      return validateFlows(parseFarsideHtml(html, anchorMs, label), anchorMs, label)
    })
  }

  // ---- FRED macro ----------------------------------------------------------

  async function loadMacro(code, anchorMs, label) {
    const delayDays = MACRO_DELAY_DAYS[code]
    if (delayDays === undefined) throw fail(`${label}: unknown FRED code ${code}`, 'BAD_INPUT')
    const coed = utcDate(anchorMs)
    const cosd = utcDate(anchorMs - MACRO_LOOKBACK_DAYS * DAY_MS)
    const url = `${FRED_BASE}?id=${code}&cosd=${cosd}&coed=${coed}`
    const key = `${url}|anchor=${anchorMs}`
    return load(key, async () => {
      const text = await callText(label, url, SLOW_SOURCE_TIMEOUT_MS)
      return validateMacro(parseFredCsv(text, code, delayDays, anchorMs, label), code, anchorMs, label)
    })
  }

  // ---- Packet assembly -----------------------------------------------------

  /**
   * Collect one `yuanshi.observation.v1` packet.
   *
   * @param {object} opts
   * @param {'binance'|'okx'} opts.venue target venue
   * @param {'BTC'|'ETH'|'SOL'|'BNB'} opts.symbol base asset
   * @param {number} opts.entryMs entry (8h UTC boundary); anchor = entryMs - 2h
   * @param {number} opts.nowMs verification clock; must be >= entryMs - 1h so
   *   the anchor bar is confirmed/closed
   * @param {object} [opts.http] per-call HTTP override (bypasses this
   *   instance's cache by using a fresh TTL=0 collector)
   * @returns {Promise<{schema:string, entry_ms:number, venue:string,
   *   symbol:string, series:Record<string, number[][]>}>}
   */
  async function collectObservationPacket(opts = {}) {
    if (opts.http && opts.http !== http) {
      return createYuanxiCollector({ http: opts.http, cacheTtlMs: 0, maxConcurrent: concurrency, maxRetries: retries, retryDelayMs: retryDelay })
        .collectObservationPacket({ ...opts, http: undefined })
    }
    const { venue, symbol, entryMs, nowMs } = opts ?? {}
    if (!SUPPORTED_VENUES.includes(venue)) throw fail(`unsupported venue "${String(venue)}" (supported: ${SUPPORTED_VENUES.join('/')})`, 'BAD_INPUT')
    if (!SUPPORTED_BASES.includes(symbol)) throw fail(`unsupported symbol "${String(symbol)}" (supported: ${SUPPORTED_BASES.join('/')})`, 'BAD_INPUT')
    if (!Number.isInteger(entryMs) || entryMs % SLOT_MS !== 0) throw fail(`entryMs must be an integer 8h UTC boundary (00/08/16); got ${String(entryMs)}`, 'BAD_INPUT')
    if (!isFiniteNumber(nowMs)) throw fail(`nowMs must be a finite number; got ${String(nowMs)}`, 'BAD_INPUT')
    const anchor = entryMs - 2 * HOUR_MS
    // The anchor bar opens at `anchor` and closes at `anchor + 1h`. Before that
    // its OHLC is still forming, so it must not enter a causal packet.
    if (nowMs < anchor + HOUR_MS) {
      throw fail(`too_early: anchor bar ts=${anchor} closes at ${new Date(anchor + HOUR_MS).toISOString()} (now=${new Date(nowMs).toISOString()})`, 'TOO_EARLY')
    }

    const plan = new Map()
    const need = (key, loader) => { if (!plan.has(key)) plan.set(key, loader) }

    // Launch slow shared sources first (flows / macro) so the tail latency of
    // FRED/Farside overlaps the fast exchange calls. Output order is rebuilt
    // from requiredSeriesKeys() below, independent of launch order.
    for (const flowSymbol of FLOW_SYMBOLS) {
      need(`${flowSymbol}-flow`, () => loadFlow(flowSymbol, anchor, `flow ${flowSymbol}-flow`))
    }
    for (const code of MACRO_CODES) {
      need(code, () => loadMacro(code, anchor, `macro ${code}`))
    }

    // Target-venue bars/funding.
    if (venue === 'binance') {
      need(`binance-${symbol}-bars`, () => loadBinanceBars(symbol, anchor, { label: `${venue}-${symbol}-bars` }))
      need(`binance-${symbol}-funding`, () => loadBinanceFunding(symbol, anchor, anchor, `${venue}-${symbol}-funding`))
    } else {
      need(`okx-${symbol}-bars`, () => loadOkxBars(symbol, anchor, { label: `${venue}-${symbol}-bars`, requireContiguous: true, requireLastAnchor: true, minRows: BARS_MIN, limit: BARS_LIMIT }))
      need(`okx-${symbol}-funding`, () => loadOkxFunding(symbol, anchor, anchor, `${venue}-${symbol}-funding`))
    }
    // Binance perp bars as target (venue=binance) or cross-venue reference (okx).
    need(`binance-${symbol}-bars`, () => loadBinanceBars(symbol, anchor, { label: `binance-${symbol}-bars` }))
    // OKX bars as cross-venue reference for Binance targets: missing hours are
    // tolerated by the service/features (as-of); still require >= 1 valid row.
    if (venue === 'binance') {
      need(`okx-${symbol}-bars`, () => loadOkxBars(symbol, anchor, { label: `okx-${symbol}-bars`, requireContiguous: false, requireLastAnchor: false, minRows: 1, limit: BARS_LIMIT }))
    }
    need(`binance-${symbol}-premium`, () => loadBinancePremium(symbol, anchor, `binance-${symbol}-premium`))
    need(`binance-${symbol}-spot`, () => loadBinanceSpot(symbol, anchor, `binance-${symbol}-spot`))
    if (symbol === 'BTC' || symbol === 'ETH') {
      need(`${symbol}-oi`, () => loadOpenInterest(symbol, anchor, `${symbol}-oi`))
    }
    for (const ref of ['BTC', 'QQQ', 'XAU']) {
      need(`binance-${ref}-bars`, () => loadBinanceBars(ref, anchor, { label: `binance-${ref}-bars` }))
    }

    let required
    try {
      required = requiredSeriesKeys(venue, symbol)
    } catch (error) {
      throw fail(errorText(error), 'BAD_INPUT')
    }
    for (const key of required) {
      if (!plan.has(key)) throw fail(`collector bug: no loader planned for required series ${key}`, 'COLLECT_FAILED')
    }

    const results = new Map()
    await Promise.all([...plan.entries()].map(async ([key, loader]) => {
      try {
        results.set(key, await loader())
      } catch (error) {
        throw fail(`${key}: ${errorText(error)}`, error?.code ?? 'COLLECT_FAILED', { series: key, cause: error })
      }
    }))

    const series = {}
    for (const key of required) {
      const rows = results.get(key)
      if (!Array.isArray(rows) || !rows.length) throw fail(`${key}: empty series`, 'BAD_SERIES', { series: key })
      let previous = -Infinity
      for (const row of rows) {
        if (!Array.isArray(row) || row.length < 2) throw fail(`${key}: malformed row`, 'BAD_SERIES', { series: key })
        if (!Number.isInteger(row[0]) || row[0] <= previous) throw fail(`${key}: timestamps must be integers in strictly increasing order (ts=${String(row[0])})`, 'BAD_SERIES', { series: key })
        if (row[0] > anchor) throw fail(`${key}: future timestamp ${row[0]} beyond anchor ${anchor}`, 'BAD_SERIES', { series: key })
        for (const value of row) {
          if (!isFiniteNumber(value)) throw fail(`${key}: non-finite value in row ts=${row[0]}`, 'BAD_SERIES', { series: key })
        }
        previous = row[0]
      }
      series[key] = rows
    }
    const packet = {
      schema: OBSERVATION_SCHEMA,
      entry_ms: entryMs,
      venue,
      symbol,
      series,
    }
    // Final JSON-serialisability guard (no NaN/undefined/Infinity/BigInt).
    JSON.stringify(packet)
    return packet
  }

  // ---- Outcome -------------------------------------------------------------

  /**
   * Collect the matured outcome data for one prediction (no prediction_id).
   *
   * Fetches target-venue hourly bars through the exit bar and funding covering
   * (entry, exit], then applies `protocol.computeOutcome` (identical to YS
   * `perps.features.labels`). Refuses to run before the exit bar has closed:
   * `nowMs >= exitMs + 1h`, otherwise throws an error with `code='NOT_MATURED'`
   * and a `not_matured` message.
   *
   * @param {object} opts
   * @param {'binance'|'okx'} opts.venue
   * @param {'BTC'|'ETH'|'SOL'|'BNB'} opts.symbol
   * @param {number} opts.entryMs entry (8h UTC boundary)
   * @param {number} opts.exitMs must equal entryMs + 8h
   * @param {number} opts.nowMs verification/collection clock
   * @param {object} [opts.http] per-call HTTP override
   * @returns {Promise<{entry_price:number, exit_price:number, high:number,
   *   low:number, funding_paid:number, net:number, up:number, down:number,
   *   label_ready_at:number}>}
   */
  async function collectOutcome(opts = {}) {
    if (opts.http && opts.http !== http) {
      return createYuanxiCollector({ http: opts.http, cacheTtlMs: 0, maxConcurrent: concurrency, maxRetries: retries, retryDelayMs: retryDelay })
        .collectOutcome({ ...opts, http: undefined })
    }
    const { venue, symbol, entryMs, exitMs, nowMs } = opts ?? {}
    if (!SUPPORTED_VENUES.includes(venue)) throw fail(`unsupported venue "${String(venue)}"`, 'BAD_INPUT')
    if (!SUPPORTED_BASES.includes(symbol)) throw fail(`unsupported symbol "${String(symbol)}"`, 'BAD_INPUT')
    if (!Number.isInteger(entryMs) || entryMs % SLOT_MS !== 0) throw fail(`entryMs must be an integer 8h UTC boundary; got ${String(entryMs)}`, 'BAD_INPUT')
    if (!Number.isInteger(exitMs) || exitMs !== entryMs + HORIZON_MS) throw fail(`exitMs must equal entryMs + 8h; got ${String(exitMs)}`, 'BAD_INPUT')
    if (!isFiniteNumber(nowMs)) throw fail(`nowMs must be a finite number; got ${String(nowMs)}`, 'BAD_INPUT')
    if (nowMs < exitMs + HOUR_MS) {
      throw fail(`not_matured: exit bar ts=${exitMs} closes at ${new Date(exitMs + HOUR_MS).toISOString()} (now=${new Date(nowMs).toISOString()})`, 'NOT_MATURED')
    }

    const barsLabel = `outcome ${venue}-${symbol}-bars`
    const fundingLabel = `outcome ${venue}-${symbol}-funding`
    const barsPromise = venue === 'binance'
      ? loadBinanceBars(symbol, exitMs, { limit: OUTCOME_BARS_LIMIT, minRows: OUTCOME_BARS_MIN, label: barsLabel })
      : loadOkxBars(symbol, exitMs, { limit: OUTCOME_BARS_LIMIT, minRows: OUTCOME_BARS_MIN, label: barsLabel, requireContiguous: true, requireLastAnchor: true })
    // Funding events may sit a few ms/seconds after the nominal hour; fetch
    // through exit+60s and let computeOutcome align (round to hour) and apply
    // the (entry, exit] membership rule.
    const fundingEnd = exitMs + FUNDING_SKEW_MS
    const fundingPromise = venue === 'binance'
      ? loadBinanceFunding(symbol, exitMs, fundingEnd, fundingLabel)
      : loadOkxFunding(symbol, exitMs, fundingEnd, fundingLabel)

    const [bars, funding] = await Promise.all([
      barsPromise.catch(error => { throw fail(`${barsLabel}: ${errorText(error)}`, error?.code ?? 'COLLECT_FAILED', { series: barsLabel, cause: error }) }),
      fundingPromise.catch(error => { throw fail(`${fundingLabel}: ${errorText(error)}`, error?.code ?? 'COLLECT_FAILED', { series: fundingLabel, cause: error }) }),
    ])

    const result = computeOutcome({ bars, funding, entryMs, exitMs, nowMs })
    if (!result?.ok) {
      const code = result?.code ?? 'OUTCOME_FAILED'
      const prefix = code === 'NOT_MATURED' ? 'not_matured' : 'outcome unavailable'
      throw fail(`${prefix}: ${result?.error ?? 'computeOutcome failed'}`, code)
    }
    const outcome = {}
    for (const field of OUTCOME_FIELDS) {
      if (!isFiniteNumber(result[field])) throw fail(`outcome field ${field} is not finite`, 'OUTCOME_FAILED')
      outcome[field] = result[field]
    }
    return outcome
  }

  return {
    collectObservationPacket,
    collectOutcome,
    requiredSeriesKeys,
    clearCache,
    cacheSize: () => cache.size,
    stats,
    http: client,
    cacheTtlMs: ttl,
    maxConcurrent: concurrency,
    maxRetries: retries,
    retryDelayMs: retryDelay,
  }
}

// ---------------------------------------------------------------------------
// Module-level convenience functions backed by a shared default instance
// ---------------------------------------------------------------------------

let defaultCollector = null

function getDefaultCollector() {
  if (!defaultCollector) defaultCollector = createYuanxiCollector()
  return defaultCollector
}

/**
 * Collect one observation packet using the shared default collector (net.js
 * transport, 20-minute URL+anchor cache). Pass `opts.http` to use an injected
 * mock client; that path uses a fresh TTL=0 collector so tests stay isolated.
 */
export async function collectObservationPacket(opts = {}) {
  if (opts?.http) {
    return createYuanxiCollector({ http: opts.http, cacheTtlMs: 0, retryDelayMs: 0 }).collectObservationPacket({ ...opts, http: undefined })
  }
  return getDefaultCollector().collectObservationPacket(opts)
}

/**
 * Collect one matured outcome using the shared default collector. Pass
 * `opts.http` to use an injected mock client.
 */
export async function collectOutcome(opts = {}) {
  if (opts?.http) {
    return createYuanxiCollector({ http: opts.http, cacheTtlMs: 0, retryDelayMs: 0 }).collectOutcome({ ...opts, http: undefined })
  }
  return getDefaultCollector().collectOutcome(opts)
}

export default {
  createYuanxiCollector,
  collectObservationPacket,
  collectOutcome,
  requiredSeriesKeys,
  SUPPORTED_BASES,
  SUPPORTED_VENUES,
  DEFAULT_HTTP,
}
