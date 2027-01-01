/**
 * Multi-timeframe history collector for the single parameterised YUANSHI
 * "unified" model, with a reusable on-disk bar cache.
 *
 * A unified training round needs 8 profiles (3m..24h, horizon_bars=1) and,
 * for each profile, the base bars plus the MTF context bars (see
 * MTF_DEFAULT_CONTEXT in mtf-collector.js). The same interval is needed by
 * several profiles (e.g. 3m is a context for 5m/15m and a base itself), so this
 * collector:
 *
 *   1. computes `need[tf]` = the maximum bar count any profile/context use
 *      requires for that interval;
 *   2. fetches every `(symbol, interval)` EXACTLY ONCE from Binance USDⓈ-M
 *      perpetual public klines (`fetchMtfKlines`), paginating <=1000 bars per
 *      page, only closed bars (`row[0] + tf <= nowMs`), at most 50 pages;
 *   3. persists each merged series to `<cacheDir>/<SYMBOL>-<tf>.json` as
 *      `{version:1, symbol, timeframe, fetchedAt, rows}` so later training
 *      rounds reuse history and only top up new bars.
 *
 * Cache semantics (`nowMs` is the logical clock; no wall-clock TTL):
 *   - hit     : cached rows >= need AND the last cached closed bar closed
 *               within 2*tf of nowMs -> NO network request at all;
 *   - partial : cache exists but is stale or too short -> fetch from the
 *               newest closed page (tail only: page limit ~= missing bars + 2)
 *               or, when the cache is fresh but too short, from before the
 *               oldest cached bar; merge + dedupe by ts (no forward fill; gaps
 *               are preserved);
 *   - miss    : no usable cache -> paginate backwards from the newest closed
 *               bar until >= need rows.
 *   Cache files keep the most recent `max(need, 20000)` rows. Failures (network,
 *   malformed payload, too few rows) are recorded in `errors` and never cached;
 *   an unreadable/corrupt cache file is treated as a miss and overwritten on
 *   the next successful fetch. `noCache: true` skips both reads and writes.
 *
 * Rows are passed through untouched as the 8-column arrays produced by
 * `mapBinanceRows` (`[ts, open, high, low, close, volume, quote, taker]`); the
 * service validates/canonicalises them.
 *
 * This module deliberately does NOT modify the existing MTF realtime/history
 * collectors or their default context map.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from '../paths.js'
import {
  MTF_TIMEFRAMES,
  MTF_DEFAULT_HISTORY,
  MTF_SYMBOLS,
  mtfTimeframeMs,
  mtfHorizonBars,
  mtfContextsFor,
  normalizeMtfSymbols,
  fetchMtfKlines,
} from './mtf-collector.js'

// ---------------------------------------------------------------------------
// Public constants
// ---------------------------------------------------------------------------

/** One profile per timeframe for the single parameterised unified model. */
export const UNIFIED_DEFAULT_PROFILES = Object.freeze(
  Object.keys(MTF_TIMEFRAMES).map(timeframe => Object.freeze({ timeframe, horizonBars: 1 })),
)

export const UNIFIED_MIN_HISTORY = 120
export const UNIFIED_MAX_HISTORY = 10_000
/** Cache files always keep at least this many rows once fetched. */
export const UNIFIED_RETAIN_MIN = 20_000
export const UNIFIED_PAGE_LIMIT = 1000
export const UNIFIED_MAX_PAGES = 50
/** A cache whose last closed bar closed at most this many tf-spans ago is "fresh". */
export const UNIFIED_FRESH_TF = 2
export const UNIFIED_CACHE_VERSION = 1
/** 50 pages × 1000 bars: hard ceiling for a single `need[tf]` (see README/report). */
export const UNIFIED_MAX_NEED = UNIFIED_PAGE_LIMIT * UNIFIED_MAX_PAGES
const FETCH_CONCURRENCY = 4
const MAX_ERR_LEN = 220

// ---------------------------------------------------------------------------
// Profile / need planning (pure, exported for unified.js diagnostics)
// ---------------------------------------------------------------------------

function parseUnifiedProfiles(profiles) {
  if (!Array.isArray(profiles)) throw new TypeError('profiles 必须是数组')
  const out = []
  const seen = new Set()
  for (const raw of profiles) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('profile 必须是对象')
    const timeframe = String(raw.timeframe)
    const tfMs = mtfTimeframeMs(timeframe) // throws a clear error for unknown timeframes
    const horizonBars = mtfHorizonBars(raw.horizonBars, 1)
    const key = `${timeframe}|${horizonBars}`
    if (seen.has(key)) throw new Error(`重复的 unified profile：${key}`)
    seen.add(key)

    let baseCount = Number(raw.historyBars)
    if (raw.historyBars === undefined || raw.historyBars === null || !Number.isFinite(baseCount)) {
      baseCount = Number(MTF_DEFAULT_HISTORY[timeframe]) || 1500
    }
    baseCount = Math.max(UNIFIED_MIN_HISTORY, Math.min(UNIFIED_MAX_HISTORY, Math.round(baseCount)))

    const contexts = mtfContextsFor(timeframe).map(ctxTf => {
      const ctxMs = mtfTimeframeMs(ctxTf)
      // Warmup-scaled requirement from the MTF training contract; capped so it
      // can always be fetched within UNIFIED_MAX_PAGES pages.
      const rawNeed = Math.max(40, Math.ceil((baseCount * tfMs) / ctxMs) + 40)
      return { timeframe: ctxTf, need: Math.min(UNIFIED_MAX_NEED, rawNeed) }
    })
    out.push({ key, timeframe, tfMs, horizonBars, baseCount, contexts })
  }
  return out
}

function planFromParsed(parsed) {
  const needs = {}
  const raise = (tf, count) => { if (!(needs[tf] >= count)) needs[tf] = count }
  for (const profile of parsed) {
    raise(profile.timeframe, profile.baseCount)
    for (const ctx of profile.contexts) raise(ctx.timeframe, ctx.need)
  }
  return needs
}

/**
 * Compute `need[tf]` for a profile list: max over every use of that interval
 * (base for its own profile, or context for another profile), with context
 * needs warmup-scaled as `max(40, ceil(baseCount * tfMs / ctxMs) + 40)`.
 *
 * @param {Array<{timeframe:string,horizonBars?:number,historyBars?:number}>} [profiles]
 * @returns {Record<string, number>} e.g. defaults -> 3m:10040, 5m:6040, ... 24h:600
 */
export function computeUnifiedNeeds(profiles = UNIFIED_DEFAULT_PROFILES) {
  return planFromParsed(parseUnifiedProfiles(profiles))
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

async function mapLimit(items, limit, fn) {
  const list = [...items]
  const results = new Array(list.length)
  let cursor = 0
  async function worker() {
    while (cursor < list.length) {
      const index = cursor
      cursor += 1
      results[index] = await fn(list[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, list.length)) }, () => worker()))
  return results
}

const errorText = (error, limit = MAX_ERR_LEN) => String(error?.message ?? error ?? 'unknown error').slice(0, limit)

function cacheFile(cacheDir, base, timeframe) {
  return join(cacheDir, `${base}-${timeframe}.json`)
}

/**
 * Validate cached rows and keep only closed bars at/before `nowMs`.
 * Returns null when the cache is structurally unusable (treated as a miss).
 * Rows stay 8-column arrays; duplicates keep the last occurrence; result sorted.
 */
function usableCachedRows(rawRows, tfMs, nowMs) {
  if (!Array.isArray(rawRows)) return null
  const byTs = new Map()
  for (const row of rawRows) {
    if (!Array.isArray(row) || row.length < 8) return null
    const nums = row.slice(0, 8).map(Number)
    if (!nums.every(Number.isFinite)) return null
    const [ts, open, high, low, close, volume, quote, taker] = nums
    if (!Number.isInteger(ts) || ts <= 0 || ts % tfMs !== 0) return null
    if (!(open > 0 && high > 0 && low > 0 && close > 0 && volume >= 0 && quote > 0 && taker >= 0)) return null
    if (taker > quote + 1e-6) return null
    if (high < Math.max(open, close, low) || low > Math.min(open, high, close)) return null
    if (ts + tfMs > nowMs) continue // never use a bar that has not closed yet
    byTs.set(ts, row.slice(0, 8))
  }
  return [...byTs.values()].sort((a, b) => a[0] - b[0])
}

function readCachedSeries(cacheDir, base, timeframe, tfMs, nowMs) {
  const file = cacheFile(cacheDir, base, timeframe)
  let parsed
  try {
    if (!existsSync(file)) return null
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  if (parsed.version !== UNIFIED_CACHE_VERSION) return null
  if (parsed.symbol !== base || parsed.timeframe !== timeframe) return null
  const rows = usableCachedRows(parsed.rows, tfMs, nowMs)
  return rows && rows.length ? rows : null
}

function writeCachedSeries(cacheDir, base, timeframe, rows, fetchedAt) {
  mkdirSync(cacheDir, { recursive: true })
  const file = cacheFile(cacheDir, base, timeframe)
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify({
    version: UNIFIED_CACHE_VERSION,
    symbol: base,
    timeframe,
    fetchedAt,
    rows,
  }))
  renameSync(tmp, file)
}

// ---------------------------------------------------------------------------
// One (symbol, timeframe) series: cache lookup + tail/backfill fetch + merge
// ---------------------------------------------------------------------------

/**
 * @returns {Promise<{rows: number[][], cached: boolean, fetched: number}>}
 */
async function collectSeries({ base, timeframe, tfMs, need, nowMs, http, cacheDir, noCache, stats, errors }) {
  const retain = Math.max(need, UNIFIED_RETAIN_MIN)
  // `lastClosedClose` is the close time of the newest hourly/tf bar that has
  // closed by nowMs. The newest closed bar OPENS at `lastClosedOpen`.
  const lastClosedClose = Math.floor(nowMs / tfMs) * tfMs
  const lastClosedOpen = lastClosedClose - tfMs

  const byTs = new Map()
  let cachedRows = null
  let cachedFirstTs = null
  let cachedLastTs = null
  let hadCache = false
  let fresh = false

  if (!noCache && cacheDir) {
    cachedRows = readCachedSeries(cacheDir, base, timeframe, tfMs, nowMs)
    if (cachedRows && cachedRows.length) {
      // Never let an old file grow memory: keep the newest `retain` rows.
      if (cachedRows.length > retain) cachedRows = cachedRows.slice(-retain)
      cachedRows = cachedRows.filter(row => row[0] <= lastClosedOpen)
      if (cachedRows.length) {
        hadCache = true
        for (const row of cachedRows) byTs.set(row[0], row)
        cachedFirstTs = cachedRows[0][0]
        cachedLastTs = cachedRows[cachedRows.length - 1][0]
        fresh = nowMs - (cachedLastTs + tfMs) <= UNIFIED_FRESH_TF * tfMs && cachedLastTs + tfMs <= nowMs
      }
    }
  }

  // ---- pure cache hit: enough rows and the tail is fresh -> zero requests ----
  if (hadCache && fresh && byTs.size >= need) {
    stats.hits += 1
    return { rows: [...byTs.values()].sort((a, b) => a[0] - b[0]).slice(-retain), cached: true, fetched: 0 }
  }

  // ---- network topology -----------------------------------------------------
  // - no usable cache: start at the newest closed bar and paginate backwards;
  // - cache stale : tail-fill from the newest closed bar until it connects to
  //   the cached tail (page limit = missing bars + 2), then (only if still
  //   short) continue BEFORE the oldest cached bar;
  // - cache fresh but too short: no tail needed; go straight before the oldest
  //   cached bar and backfill older rows.
  let connected = !hadCache || fresh
  let cursor
  if (hadCache && fresh) cursor = cachedFirstTs - 1
  else cursor = lastClosedClose - 1

  const gapBars = hadCache ? Math.max(1, Math.round((lastClosedOpen - cachedLastTs) / tfMs)) : 0
  const tailLimit = hadCache
    ? Math.min(UNIFIED_PAGE_LIMIT, Math.max(2, gapBars + 2))
    : Math.min(UNIFIED_PAGE_LIMIT, need)

  let pages = 0
  let firstPage = true
  while (pages < UNIFIED_MAX_PAGES) {
    if (connected && byTs.size >= need) break

    let limit
    if (!connected) {
      limit = firstPage ? tailLimit : UNIFIED_PAGE_LIMIT
    } else if (firstPage && !hadCache) {
      limit = Math.min(UNIFIED_PAGE_LIMIT, need)
    } else {
      limit = Math.min(UNIFIED_PAGE_LIMIT, Math.max(1, need - byTs.size + 5))
    }

    const page = await fetchMtfKlines({ symbol: base, timeframe, limit, endTime: cursor, http })
    pages += 1
    stats.fetchedPages += 1
    if (!page.length) break

    let earliest = Infinity
    let pageAdded = 0
    for (const row of page) {
      // Only confirmed/closed bars at or before the newest closed bar.
      if (!(row[0] + tfMs <= nowMs)) continue
      if (row[0] > lastClosedOpen) continue
      if (row[0] < earliest) earliest = row[0]
      if (!byTs.has(row[0])) {
        byTs.set(row[0], row)
        pageAdded += 1
      }
    }
    firstPage = false
    if (!Number.isFinite(earliest)) break

    if (!connected && hadCache && earliest <= cachedLastTs + tfMs) connected = true
    if (connected && byTs.size >= need) break

    // Next page: just before the oldest bar seen so far. When a stale cache has
    // just been connected to, "older" means before the oldest CACHED bar (the
    // cached rows already cover the overlap region).
    let nextCursor = earliest - 1
    if (connected && hadCache) nextCursor = Math.min(cachedFirstTs, earliest) - 1
    if (nextCursor >= cursor) break
    cursor = nextCursor
    if (connected && pageAdded === 0) break
  }

  const rows = [...byTs.values()].sort((a, b) => a[0] - b[0]).slice(-retain)
  if (rows.length < need) {
    throw new Error(`历史 K 线不足（${rows.length} < ${need} 根）`)
  }

  if (hadCache) stats.partial += 1
  else stats.misses += 1

  if (!noCache && cacheDir) {
    try {
      writeCachedSeries(cacheDir, base, timeframe, rows, nowMs)
      stats.saved += 1
    } catch (error) {
      // A cache write failure must not lose the fetched data; surface it as a
      // separate error key (never as a series failure).
      errors[`cache:${base}:${timeframe}`] = errorText(error)
    }
  }
  return { rows, cached: hadCache, fetched: pages }
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Collect the multi-timeframe training history for the unified model.
 *
 * @param {object} [options]
 * @param {string[]} [options.symbols=MTF_SYMBOLS] bases (BTC/ETH/SOL/BNB;
 *   'BTCUSDT'-style input is normalised like the MTF collector)
 * @param {Array<{timeframe:string,horizonBars?:number,historyBars?:number}>} [options.profiles=UNIFIED_DEFAULT_PROFILES]
 * @param {number} [options.nowMs=Date.now()] logical clock; only bars that
 *   closed at/before it are fetched or used
 * @param {{json:Function}} [options.http] injectable HTTP client (tests)
 * @param {string|null} [options.cacheDir=null] defaults to
 *   `join(stateDir(), 'yuanxi', 'cache', 'bars')`
 * @param {boolean} [options.noCache=false] skip cache reads and writes
 * @returns {Promise<{
 *   profiles: Record<string, {timeframe:string, horizon_bars:number,
 *     bars: Record<string, number[][]>,
 *     context_bars: Record<string, Record<string, number[][]>>,
 *     counts: {base:number, contexts: Record<string, number>},
 *     historyBars: number}>,
 *   counts: Record<string, {base:number, contexts: Record<string, number>}>,
 *   uniqueCounts: Record<string, Record<string, number>>,
 *   errors: Record<string, string>,
 *   cache: {hits:number, partial:number, misses:number, fetchedPages:number, saved:number}
 * }>}
 *
 * Per profile: `bars[symbol]` = last `historyBars` rows of that base
 * timeframe; `context_bars[ctxTf][symbol]` = last `ctxNeed` rows of the context
 * interval; only symbols whose base fetch succeeded appear in `bars` and in
 * `context_bars`; a profile whose base interval failed for every symbol is
 * omitted. `counts` mirrors the per-profile slice lengths; `uniqueCounts[tf]`
 * reports the full merged/cached row count per symbol used this round.
 *
 * Fetch failures are recorded as `errors['SYMBOL:tf']` (partial results are
 * returned); cache write failures as `errors['cache:SYMBOL:tf']`. Throws only
 * when no profile has any usable base bars.
 */
export async function collectUnifiedHistory({
  symbols = MTF_SYMBOLS,
  profiles = UNIFIED_DEFAULT_PROFILES,
  nowMs = Date.now(),
  http,
  cacheDir = null,
  noCache = false,
} = {}) {
  const now = Number(nowMs)
  if (!Number.isFinite(now)) throw new Error('nowMs 必须是有限数字')
  const bases = normalizeMtfSymbols(symbols)
  const parsed = parseUnifiedProfiles(profiles) // config errors throw immediately
  const stats = { hits: 0, partial: 0, misses: 0, fetchedPages: 0, saved: 0 }
  const errors = {}
  const skipCache = noCache === true

  if (!parsed.length || !bases.length) {
    return { profiles: {}, counts: {}, uniqueCounts: {}, errors, cache: stats }
  }

  const needs = planFromParsed(parsed)
  let dir = null
  if (!skipCache) {
    dir = cacheDir ? String(cacheDir) : join(stateDir(), 'yuanxi', 'cache', 'bars')
  }

  // Exactly one task per (symbol, interval): the union of every base timeframe
  // and every context timeframe across all requested profiles.
  const tasks = []
  for (const timeframe of Object.keys(needs)) {
    const tfMs = mtfTimeframeMs(timeframe)
    for (const base of bases) {
      tasks.push({ base, timeframe, tfMs, need: needs[timeframe] })
    }
  }

  const series = new Map() // `${base}:${tf}` -> merged rows (full <= retain)
  await mapLimit(tasks, FETCH_CONCURRENCY, async task => {
    try {
      const result = await collectSeries({
        base: task.base,
        timeframe: task.timeframe,
        tfMs: task.tfMs,
        need: task.need,
        nowMs: now,
        http,
        cacheDir: dir,
        noCache: skipCache,
        stats,
        errors,
      })
      series.set(`${task.base}:${task.timeframe}`, result.rows)
    } catch (error) {
      errors[`${task.base}:${task.timeframe}`] = errorText(error)
    }
  })

  // uniqueCounts: merged/cached rows per (interval, symbol) actually available.
  const uniqueCounts = {}
  for (const timeframe of Object.keys(needs)) {
    const bySymbol = {}
    for (const base of bases) {
      const rows = series.get(`${base}:${timeframe}`)
      if (rows) bySymbol[base] = rows.length
    }
    if (Object.keys(bySymbol).length) uniqueCounts[timeframe] = bySymbol
  }

  // Per-profile base + context slices. Context symbols are restricted to the
  // symbols whose base series succeeded so each profile stays self-consistent.
  const outProfiles = {}
  const counts = {}
  for (const profile of parsed) {
    const bars = {}
    for (const base of bases) {
      const rows = series.get(`${base}:${profile.timeframe}`)
      if (rows) bars[base] = rows.slice(-profile.baseCount)
    }
    const okBases = Object.keys(bars)
    if (!okBases.length) continue // base interval failed for every symbol -> skip profile

    const contextBars = {}
    const contextCounts = {}
    for (const ctx of profile.contexts) {
      const bySymbol = {}
      for (const base of okBases) {
        const rows = series.get(`${base}:${ctx.timeframe}`)
        if (rows) bySymbol[base] = rows.slice(-ctx.need)
      }
      if (Object.keys(bySymbol).length) {
        contextBars[ctx.timeframe] = bySymbol
        contextCounts[ctx.timeframe] = ctx.need
      }
    }

    const profileCounts = { base: profile.baseCount, contexts: contextCounts }
    outProfiles[profile.key] = {
      timeframe: profile.timeframe,
      horizon_bars: profile.horizonBars,
      bars,
      context_bars: contextBars,
      counts: profileCounts,
      historyBars: profile.baseCount,
    }
    counts[profile.key] = profileCounts
  }

  if (!Object.keys(outProfiles).length) {
    const first = Object.values(errors)[0] ?? '所有周期均失败'
    const error = new Error(`无法采集统一模型历史数据：${first}`)
    error.code = 'UNIFIED_HISTORY_FAILED'
    error.errors = errors
    error.cache = stats
    throw error
  }

  return { profiles: outProfiles, counts, uniqueCounts, errors, cache: stats }
}

export default {
  UNIFIED_DEFAULT_PROFILES,
  collectUnifiedHistory,
  computeUnifiedNeeds,
}
