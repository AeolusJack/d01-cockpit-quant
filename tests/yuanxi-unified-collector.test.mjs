/**
 * Unified-model multi-timeframe history collector tests.
 *
 * Everything is offline: an interval-aware fake Binance endpoint generates
 * deterministic closed klines for any `(symbol, interval, endTime, limit)`.
 * A temp D01_STATE_DIR is installed BEFORE importing the collector/paths so the
 * default cache directory is `<tmp>/state/yuanxi/cache/bars`; the whole temp
 * tree is removed on exit.
 *
 * Covered: need planning (defaults/clamp/cap), base+context lengths & correct
 * intervals, one fetch per (symbol, interval), disk cache layout/fields,
 * zero-request fresh hits, tail-only merge when new bars close, older-page
 * backfill when historyBars grows, partial failures + errors, all-failed throw,
 * noCache, corrupt-cache recovery and profile validation.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-yuanxi-unified-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const {
  UNIFIED_DEFAULT_PROFILES,
  UNIFIED_MIN_HISTORY,
  UNIFIED_MAX_HISTORY,
  UNIFIED_RETAIN_MIN,
  UNIFIED_CACHE_VERSION,
  UNIFIED_MAX_NEED,
  collectUnifiedHistory,
  computeUnifiedNeeds,
} = await import('../packages/d01-quant/quant/yuanxi/unified-collector.js')
const {
  MTF_TIMEFRAMES,
  MTF_DEFAULT_HISTORY,
  MTF_SYMBOLS,
  MTF_DEFAULT_CONTEXT,
  mtfContextsFor,
} = await import('../packages/d01-quant/quant/yuanxi/mtf-collector.js')
const { stateDir } = await import('../packages/d01-quant/quant/paths.js')

const MIN = 60_000
const H = 60 * MIN
const DAY = 24 * H
const NOW = Date.UTC(2026, 5, 1, 8, 10, 0) // 2026-06-01 08:10 UTC
const NEW_NOW = NOW + 15 * MIN // 08:25 UTC: 3m/5m caches are stale; 15m+ are still fresh
const BINANCE_MS = {
  '3m': 3 * MIN, '5m': 5 * MIN, '15m': 15 * MIN, '1h': H,
  '4h': 4 * H, '8h': 8 * H, '12h': 12 * H, '1d': DAY,
}
const INTERVAL_OF = { '3m': '3m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '8h': '8h', '12h': '12h', '24h': '1d' }
const TF_OF_INTERVAL = Object.fromEntries(Object.entries(INTERVAL_OF).map(([tf, interval]) => [interval, tf]))
const BASE_PRICE = { BTC: 60000, ETH: 3000, SOL: 150, BNB: 600 }
const ALL_TFS = Object.keys(MTF_TIMEFRAMES)

// ---------------------------------------------------------------------------
// Deterministic fake Binance klines
// ---------------------------------------------------------------------------

/**
 * One 12-column Binance kline whose values depend ONLY on (symbol, tfMs, ts),
 * so bars overlapping across fetches are identical and merge cleanly.
 * open = base + (barcount % 500)*0.05; high/low/close are consistent.
 */
function rawBar(symbol, tfMs, ts) {
  const h = Math.floor(ts / tfMs)
  const open = BASE_PRICE[symbol] + (h % 500) * 0.05
  const close = open * (1 + ((h % 7) - 3) * 0.0001)
  const high = Math.max(open, close) * 1.001
  const low = Math.min(open, close) * 0.999
  const volume = 1000 + (h % 100)
  const quote = volume * close
  const taker = quote * 0.55
  return [ts, open, high, low, close, volume, ts + tfMs - 1, quote, 100, quote / close, taker, 0]
}

/** Expected 8-column row exactly as mapBinanceRows returns it. */
function mappedBar(symbol, tfMs, ts) {
  const [t, open, high, low, close, volume, , quote, , , taker] = rawBar(symbol, tfMs, ts)
  return [t, open, high, low, close, volume, quote, taker]
}

function makeKlines(symbol, tfMs, lastOpen, count) {
  const rows = []
  for (let i = count - 1; i >= 0; i -= 1) rows.push(rawBar(symbol, tfMs, lastOpen - i * tfMs))
  return rows
}

/** Open timestamp of the newest bar that has closed by `nowMs` for `timeframe`. */
function latestClosedOpen(nowMs, timeframe) {
  const tfMs = MTF_TIMEFRAMES[timeframe]
  return Math.floor(nowMs / tfMs) * tfMs - tfMs
}

/** `count` expected mapped rows ending at `lastOpen`. */
function expectedSeries(symbol, timeframe, lastOpen, count) {
  const tfMs = MTF_TIMEFRAMES[timeframe]
  const rows = []
  for (let i = count - 1; i >= 0; i -= 1) rows.push(mappedBar(symbol, tfMs, lastOpen - i * tfMs))
  return rows
}

function makeFakeHttp() {
  const calls = []
  const state = { failAll: false, fail: new Set() }
  const http = {
    async json(url) {
      const u = new URL(url)
      assert.equal(u.hostname, 'fapi.binance.com', 'collector must use Binance fapi klines')
      assert.equal(u.pathname, '/fapi/v1/klines')
      const symbol = String(u.searchParams.get('symbol') ?? '').replace(/USDT$/, '')
      const interval = String(u.searchParams.get('interval'))
      const timeframe = TF_OF_INTERVAL[interval]
      const tfMs = BINANCE_MS[interval]
      const endTime = Number(u.searchParams.get('endTime'))
      const limit = Number(u.searchParams.get('limit'))
      const call = { url, symbol, interval, timeframe, endTime, limit }
      calls.push(call)
      assert.ok(tfMs, `unexpected interval ${interval}`)
      assert.equal(limit >= 1 && limit <= 1000, true, `limit ${limit} must be 1..1000`)
      if (state.failAll || state.fail.has(`${symbol}:${timeframe}`)) {
        // 400: a data error, not retried by fetchMtfKlines' transient-retry logic
        throw new Error(`upstream 400 for https://fapi.binance.com/fapi/v1/klines — simulated failure for ${symbol}:${interval}`)
      }
      const lastOpen = Math.floor(endTime / tfMs) * tfMs
      return makeKlines(symbol, tfMs, lastOpen, limit)
    },
  }
  return { http, calls, state }
}

// ---------------------------------------------------------------------------
// Independent need planner (mirrors the agreed contract, not the implementation)
// ---------------------------------------------------------------------------

const NEED_CAP = 50_000 // 50 pages × 1000 (also asserted through UNIFIED_MAX_NEED)

function expectedProfilePlan(profiles) {
  const needs = {}
  const raise = (tf, n) => { if (!(needs[tf] >= n)) needs[tf] = n }
  for (const raw of profiles) {
    const tf = raw.timeframe
    const tfMs = MTF_TIMEFRAMES[tf]
    let base = Number(raw.historyBars)
    if (raw.historyBars === undefined || raw.historyBars === null || !Number.isFinite(base)) base = MTF_DEFAULT_HISTORY[tf]
    base = Math.max(120, Math.min(10000, Math.round(base)))
    raise(tf, base)
    for (const ctx of mtfContextsFor(tf)) {
      raise(ctx, Math.min(NEED_CAP, Math.max(40, Math.ceil((base * tfMs) / MTF_TIMEFRAMES[ctx]) + 40)))
    }
  }
  return needs
}

function profilePlan(profiles) {
  const plans = {}
  for (const raw of profiles) {
    const tf = raw.timeframe
    const tfMs = MTF_TIMEFRAMES[tf]
    let base = Number(raw.historyBars)
    if (raw.historyBars === undefined || raw.historyBars === null || !Number.isFinite(base)) base = MTF_DEFAULT_HISTORY[tf]
    base = Math.max(120, Math.min(10000, Math.round(base)))
    const horizon = Number.isFinite(Number(raw.horizonBars)) ? Math.max(1, Math.min(24, Math.round(Number(raw.horizonBars)))) : 1
    const contexts = {}
    for (const ctx of mtfContextsFor(tf)) {
      contexts[ctx] = Math.min(NEED_CAP, Math.max(40, Math.ceil((base * tfMs) / MTF_TIMEFRAMES[ctx]) + 40))
    }
    plans[`${tf}|${horizon}`] = { timeframe: tf, horizon, base, contexts }
  }
  return plans
}

const cacheDir = name => join(ROOT, name)
const readCacheFile = (dir, base, tf) => JSON.parse(readFileSync(join(dir, `${base}-${tf}.json`), 'utf8'))

// ---------------------------------------------------------------------------
// 1. Default profiles + need planning
// ---------------------------------------------------------------------------

test('UNIFIED_DEFAULT_PROFILES covers the 8 timeframes; need planning matches the contract', () => {
  assert.equal(UNIFIED_DEFAULT_PROFILES.length, 8)
  assert.deepEqual(UNIFIED_DEFAULT_PROFILES.map(p => p.timeframe), Object.keys(MTF_TIMEFRAMES))
  for (const profile of UNIFIED_DEFAULT_PROFILES) assert.equal(profile.horizonBars, 1)
  assert.equal(Object.isFrozen(UNIFIED_DEFAULT_PROFILES), true)

  // Defaults: base = MTF_DEFAULT_HISTORY; contexts warmup-scaled.
  const defaults = computeUnifiedNeeds()
  assert.deepEqual(defaults, expectedProfilePlan(UNIFIED_DEFAULT_PROFILES))
  assert.deepEqual(defaults, { '3m': 10040, '5m': 6040, '15m': 6040, '1h': 9640, '4h': 3640, '8h': 1840, '12h': 1240, '24h': 600 })
  assert.equal(defaults['3m'], 10040, '3m maximum comes from the 15m profile context')
  assert.equal(defaults['1h'], 9640, '1h maximum comes from the 12h profile context')

  // Small history values (used below) shrink the plan.
  const small = [{ timeframe: '15m', historyBars: 120 }, { timeframe: '1h', historyBars: 120 }, { timeframe: '3m', historyBars: 120 }]
  assert.deepEqual(computeUnifiedNeeds(small), expectedProfilePlan(small))
  assert.deepEqual(computeUnifiedNeeds(small), { '3m': 640, '5m': 400, '15m': 520, '1h': 120, '4h': 70, '8h': 55, '12h': 50, '24h': 45 })
  const allSmall = UNIFIED_DEFAULT_PROFILES.map(p => ({ ...p, historyBars: 120 }))
  assert.deepEqual(computeUnifiedNeeds(allSmall), expectedProfilePlan(allSmall))
  assert.deepEqual(computeUnifiedNeeds(allSmall), { '3m': 640, '5m': 400, '15m': 520, '1h': 1480, '4h': 760, '8h': 400, '12h': 280, '24h': 120 })

  // historyBars clamp: 120..10000; invalid/missing falls back to MTF_DEFAULT_HISTORY.
  assert.deepEqual(computeUnifiedNeeds([{ timeframe: '24h', historyBars: 5 }]), { '24h': 120, '4h': 760, '8h': 400, '12h': 280 })
  assert.deepEqual(computeUnifiedNeeds([{ timeframe: '24h', historyBars: 20000 }]), { '24h': 10000, '4h': 50000, '8h': 30040, '12h': 20040 })
  assert.deepEqual(computeUnifiedNeeds([{ timeframe: '24h' }]), { '24h': 600, '4h': 3640, '8h': 1840, '12h': 1240 })
  assert.deepEqual(computeUnifiedNeeds([{ timeframe: '24h', historyBars: 'abc' }]), { '24h': 600, '4h': 3640, '8h': 1840, '12h': 1240 })
  assert.equal(UNIFIED_MIN_HISTORY, 120)
  assert.equal(UNIFIED_MAX_HISTORY, 10_000)
  assert.equal(UNIFIED_MAX_NEED, 50_000)
  assert.equal(UNIFIED_RETAIN_MIN, 20_000)
  assert.equal(UNIFIED_CACHE_VERSION, 1)
  assert.deepEqual([...MTF_SYMBOLS], ['BTC', 'ETH', 'SOL', 'BNB'])

  // invalid profile lists are rejected before any request
  assert.throws(() => computeUnifiedNeeds([{ timeframe: '7m' }]), /不支持的周期/)
  assert.throws(() => computeUnifiedNeeds([{ timeframe: '15m' }, { timeframe: '15m' }]), /重复的 unified profile/)
  assert.throws(() => computeUnifiedNeeds('15m'), /profiles 必须是数组/)
})

// ---------------------------------------------------------------------------
// 2. Base/context slices + one fetch per (symbol, interval)
// ---------------------------------------------------------------------------

test('3 profiles: base/context lengths and intervals are correct; each (symbol, interval) is fetched once', async () => {
  const profiles = [
    { timeframe: '15m', historyBars: 120 },
    { timeframe: '1h', historyBars: 120 },
    { timeframe: '3m', historyBars: 120 },
  ]
  const symbols = ['BTC', 'ETH']
  const dir = cacheDir('case-3profiles')
  const fake = makeFakeHttp()
  const plans = profilePlan(profiles)
  const needs = expectedProfilePlan(profiles)
  assert.deepEqual(needs, { '3m': 640, '5m': 400, '15m': 520, '1h': 120, '4h': 70, '8h': 55, '12h': 50, '24h': 45 })

  const result = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir })

  assert.deepEqual(result.errors, {})
  assert.deepEqual(Object.keys(result.profiles), ['15m|1', '1h|1', '3m|1'])
  assert.deepEqual(result.cache, { hits: 0, partial: 0, misses: 16, fetchedPages: 16, saved: 16 })
  assert.equal(fake.calls.length, 16, '8 unique intervals × 2 symbols, one page each')

  // ---- one request per (symbol, interval), each ending at the latest CLOSED bar ----
  const seen = new Map()
  for (const call of fake.calls) {
    const key = `${call.symbol}:${call.timeframe}`
    seen.set(key, (seen.get(key) ?? 0) + 1)
    assert.equal(call.limit, needs[call.timeframe], `${key}: first page size == need`)
    assert.equal(call.endTime, Math.floor(NOW / MTF_TIMEFRAMES[call.timeframe]) * MTF_TIMEFRAMES[call.timeframe] - 1, `${key}: endTime excludes the forming bar`)
    assert.ok(call.endTime < NOW)
  }
  assert.equal(seen.size, 16)
  for (const count of seen.values()) assert.equal(count, 1, 'each (symbol, interval) fetched exactly once across all profiles')
  assert.equal(result.cache.fetchedPages, fake.calls.length)

  // ---- per profile: base slice, context slices, counts ----
  for (const [key, plan] of Object.entries(plans)) {
    const prof = result.profiles[key]
    assert.ok(prof, key)
    assert.equal(prof.timeframe, plan.timeframe)
    assert.equal(prof.horizon_bars, 1)
    assert.equal(prof.historyBars, 120)
    assert.deepEqual(Object.keys(prof.bars), symbols, `${key}: bars symbols`)
    for (const base of symbols) {
      const rows = prof.bars[base]
      assert.equal(rows.length, 120, `${key}/${base}: base length == baseCount`)
      const last = latestClosedOpen(NOW, plan.timeframe)
      assert.equal(rows.at(-1)[0], last, `${key}/${base}: base ends at latest closed ${plan.timeframe} bar`)
      assert.equal(rows[0][0], last - 119 * MTF_TIMEFRAMES[plan.timeframe])
      assert.deepEqual(rows, expectedSeries(base, plan.timeframe, last, 120), `${key}/${base}: raw mapped rows`)
      for (const row of rows) assert.ok(row[0] + MTF_TIMEFRAMES[plan.timeframe] <= NOW, 'base rows are closed')
    }
    assert.deepEqual(Object.keys(prof.context_bars).sort(), Object.keys(plan.contexts).sort(), `${key}: contexts`)
    assert.deepEqual(prof.counts, { base: 120, contexts: plan.contexts })
    for (const [ctxTf, ctxNeed] of Object.entries(plan.contexts)) {
      const bySymbol = prof.context_bars[ctxTf]
      assert.deepEqual(Object.keys(bySymbol), symbols, `${key}/${ctxTf}: symbols`)
      for (const base of symbols) {
        const rows = bySymbol[base]
        assert.equal(rows.length, ctxNeed, `${key}/${ctxTf}/${base}: length`)
        const last = latestClosedOpen(NOW, ctxTf)
        assert.equal(rows.at(-1)[0], last, `${key}/${ctxTf}/${base}: ends at latest closed ${ctxTf} bar`)
        assert.deepEqual(rows, expectedSeries(base, ctxTf, last, ctxNeed), `${key}/${ctxTf}/${base}: correct interval values`)
        for (const row of rows) assert.ok(row[0] + MTF_TIMEFRAMES[ctxTf] <= NOW, 'context rows are closed')
        // raw 8-column rows, same shape as mapBinanceRows
        assert.equal(rows[0].length, 8)
      }
    }
  }
  // context intervals are genuinely different slices (15m base is not its 3m context, etc.)
  const p15 = result.profiles['15m|1']
  assert.equal(p15.context_bars['3m'].BTC.at(-1)[0], latestClosedOpen(NOW, '3m'))
  assert.equal(p15.context_bars['1h'].BTC.at(-1)[0], latestClosedOpen(NOW, '1h'))
  assert.equal(p15.context_bars['3m'].BTC.at(-1)[0] - p15.context_bars['3m'].BTC.at(-2)[0], 3 * MIN)
  assert.equal(p15.context_bars['1h'].BTC.at(-1)[0] - p15.context_bars['1h'].BTC.at(-2)[0], H)
  assert.notDeepEqual(p15.bars.BTC.at(-1), p15.context_bars['3m'].BTC.at(-1))

  // ---- uniqueCounts: full merged rows per interval×symbol (= need on a cold fetch ≤ 1000) ----
  for (const tf of ALL_TFS) assert.deepEqual(result.uniqueCounts[tf], { BTC: needs[tf], ETH: needs[tf] }, `uniqueCounts ${tf}`)
  assert.deepEqual(result.counts, Object.fromEntries(Object.entries(result.profiles).map(([key, prof]) => [key, prof.counts])))
  assert.deepEqual(result.counts['15m|1'], { base: 120, contexts: plans['15m|1'].contexts })

  // ---- disk cache layout & fields: one JSON per (symbol, tf) ----
  for (const tf of ALL_TFS) {
    for (const base of symbols) {
      const file = readCacheFile(dir, base, tf)
      assert.equal(file.version, 1)
      assert.equal(file.symbol, base)
      assert.equal(file.timeframe, tf)
      assert.equal(file.fetchedAt, NOW)
      assert.equal(file.rows.length, needs[tf])
      assert.deepEqual(file.rows, expectedSeries(base, tf, latestClosedOpen(NOW, tf), needs[tf]))
    }
  }
})

test('all 8 default profiles (small history) return every profile key with correct base/context slices', async () => {
  const profiles = UNIFIED_DEFAULT_PROFILES.map(p => ({ ...p, historyBars: 120 }))
  const symbols = ['BTC']
  const dir = cacheDir('case-all8')
  const fake = makeFakeHttp()
  const needs = expectedProfilePlan(profiles)
  assert.deepEqual(needs, { '3m': 640, '5m': 400, '15m': 520, '1h': 1480, '4h': 760, '8h': 400, '12h': 280, '24h': 120 })

  const result = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.deepEqual(result.errors, {})
  assert.deepEqual(Object.keys(result.profiles), ALL_TFS.map(tf => `${tf}|1`))
  // 3m/5m/15m/4h/8h/12h/24h: 1 page; 1h needs 1480 -> 1000 + 485 = 2 pages.
  assert.equal(result.cache.fetchedPages, 9)
  assert.equal(fake.calls.length, 9)
  assert.equal(result.cache.saved, 8)

  const plans = profilePlan(profiles)
  for (const [key, plan] of Object.entries(plans)) {
    const prof = result.profiles[key]
    assert.equal(prof.timeframe, plan.timeframe)
    assert.equal(prof.horizon_bars, 1)
    assert.equal(prof.historyBars, 120)
    assert.equal(prof.bars.BTC.length, 120)
    assert.equal(prof.bars.BTC.at(-1)[0], latestClosedOpen(NOW, plan.timeframe))
    assert.deepEqual(prof.bars.BTC, expectedSeries('BTC', plan.timeframe, latestClosedOpen(NOW, plan.timeframe), 120))
    assert.deepEqual(Object.keys(prof.context_bars).sort(), mtfContextsFor(plan.timeframe).sort())
    for (const [ctxTf, ctxNeed] of Object.entries(plan.contexts)) {
      const rows = prof.context_bars[ctxTf].BTC
      assert.equal(rows.length, ctxNeed, `${key}/${ctxTf}`)
      assert.deepEqual(rows, expectedSeries('BTC', ctxTf, latestClosedOpen(NOW, ctxTf), ctxNeed))
    }
    assert.deepEqual(prof.counts, { base: 120, contexts: plan.contexts })
  }
  // uniqueCounts reflect merged rows: 1h was fetched in 2 pages (1485 >= 1480), others == need.
  assert.equal(result.uniqueCounts['1h'].BTC, 1485)
  for (const tf of ALL_TFS) {
    if (tf !== '1h') assert.equal(result.uniqueCounts[tf].BTC, needs[tf], tf)
  }
  // 1h fetched in two pages: first limit 1000, second = 1480-1000+5 = 485, contiguous cursor.
  const oneHourCalls = fake.calls.filter(c => c.timeframe === '1h')
  assert.equal(oneHourCalls.length, 2)
  assert.equal(oneHourCalls[0].limit, 1000)
  assert.equal(oneHourCalls[1].limit, 485)
  assert.equal(oneHourCalls[1].endTime, oneHourCalls[0].endTime - 1000 * H + 1 - 1)
  // cache file for 1h holds the full 1485-row merged series; base slice is its last 120.
  const cached1h = readCacheFile(dir, 'BTC', '1h')
  assert.equal(cached1h.rows.length, 1485)
  assert.deepEqual(result.profiles['1h|1'].bars.BTC, cached1h.rows.slice(-120))
})

// ---------------------------------------------------------------------------
// 3. Fresh cache hit: zero requests, identical rows
// ---------------------------------------------------------------------------

test('fresh cache hit: second call makes zero requests and returns identical rows; default cache dir is stateDir()/yuanxi/cache/bars', async () => {
  const profiles = [{ timeframe: '5m', historyBars: 120 }, { timeframe: '15m', historyBars: 120 }]
  const symbols = ['BTC', 'ETH']
  const dir = cacheDir('case-hit')
  const fake = makeFakeHttp()
  const first = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir })
  const callsAfterFirst = fake.calls.length
  assert.equal(callsAfterFirst, 16)
  assert.deepEqual(first.cache, { hits: 0, partial: 0, misses: 16, fetchedPages: 16, saved: 16 })

  const second = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.equal(fake.calls.length, callsAfterFirst, 'cache hit: no network request at all')
  assert.deepEqual(second.cache, { hits: 16, partial: 0, misses: 0, fetchedPages: 0, saved: 0 })
  assert.deepEqual(second.profiles, first.profiles, 'identical base/context rows from cache')
  assert.deepEqual(second.uniqueCounts, first.uniqueCounts)
  assert.deepEqual(second.counts, first.counts)
  assert.deepEqual(second.errors, {})

  // Third call in a row is still a pure hit.
  const third = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.equal(fake.calls.length, callsAfterFirst)
  assert.equal(third.cache.hits, 16)

  // ---- default cache dir: D01_STATE_DIR → <root>/state/yuanxi/cache/bars ----
  const defaultDir = join(stateDir(), 'yuanxi', 'cache', 'bars')
  assert.equal(defaultDir, join(ROOT, 'state', 'yuanxi', 'cache', 'bars'))
  const smallFake = makeFakeHttp()
  const smallProfiles = [{ timeframe: '24h', historyBars: 120 }]
  const smallNeeds = expectedProfilePlan(smallProfiles)
  assert.deepEqual(smallNeeds, { '24h': 120, '4h': 760, '8h': 400, '12h': 280 })
  const small = await collectUnifiedHistory({ symbols: ['BNB'], profiles: smallProfiles, nowMs: NOW, http: smallFake.http })
  assert.deepEqual(small.errors, {})
  assert.equal(smallFake.calls.length, 4)
  assert.deepEqual(small.cache, { hits: 0, partial: 0, misses: 4, fetchedPages: 4, saved: 4 })
  for (const tf of ['24h', '4h', '8h', '12h']) {
    const file = readCacheFile(defaultDir, 'BNB', tf)
    assert.equal(file.version, 1)
    assert.equal(file.symbol, 'BNB')
    assert.equal(file.timeframe, tf)
    assert.equal(file.fetchedAt, NOW)
    assert.equal(file.rows.length, smallNeeds[tf])
  }
  const smallAgain = await collectUnifiedHistory({ symbols: ['BNB'], profiles: smallProfiles, nowMs: NOW, http: smallFake.http })
  assert.equal(smallFake.calls.length, 4, 'default cache dir also gives a zero-request hit')
  assert.deepEqual(smallAgain.cache, { hits: 4, partial: 0, misses: 0, fetchedPages: 0, saved: 0 })
  assert.deepEqual(smallAgain.profiles, small.profiles)

  // explicit cacheDir overrides the default location (uses a different directory only)
  const otherDir = cacheDir('case-hit-other')
  const otherFake = makeFakeHttp()
  const other = await collectUnifiedHistory({ symbols: ['BNB'], profiles: smallProfiles, nowMs: NOW, http: otherFake.http, cacheDir: otherDir })
  assert.equal(otherFake.calls.length, 4, 'override dir is cold, so it fetches')
  assert.deepEqual(other.cache, { hits: 0, partial: 0, misses: 4, fetchedPages: 4, saved: 4 })
  assert.equal(existsSync(join(otherDir, 'BNB-24h.json')), true)
  assert.deepEqual(other.profiles, small.profiles, 'same rows regardless of cache location')
})

// ---------------------------------------------------------------------------
// 4. Stale cache: tail-only merge
// ---------------------------------------------------------------------------

test('stale cache (new 3m/5m bars closed): only tail pages are fetched, merged rows keep old history', async () => {
  const profiles = [{ timeframe: '5m', historyBars: 120 }]
  const symbols = ['BTC', 'ETH']
  const dir = cacheDir('case-stale')
  const fake = makeFakeHttp()

  const first = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.equal(fake.calls.length, 16)
  assert.deepEqual(first.uniqueCounts, {
    '3m': { BTC: 240, ETH: 240 }, '5m': { BTC: 120, ETH: 120 }, '15m': { BTC: 80, ETH: 80 },
    '1h': { BTC: 50, ETH: 50 }, '4h': { BTC: 43, ETH: 43 }, '8h': { BTC: 42, ETH: 42 },
    '12h': { BTC: 41, ETH: 41 }, '24h': { BTC: 41, ETH: 41 },
  })
  const oldBase = first.profiles['5m|1'].bars.BTC
  const oldCtx3m = first.profiles['5m|1'].context_bars['3m'].BTC
  const oldCalls = fake.calls.length
  assert.equal(oldBase.at(-1)[0], latestClosedOpen(NOW, '5m')) // 08:05
  assert.equal(latestClosedOpen(NOW, '5m'), Date.UTC(2026, 5, 1, 8, 5, 0))
  assert.equal(oldCtx3m.at(-1)[0], latestClosedOpen(NOW, '3m')) // 08:06
  assert.equal(readCacheFile(dir, 'BTC', '15m').fetchedAt, NOW)

  // 15 minutes later: 3m (+5 bars) and 5m (+3 bars) caches are stale; 15m..24h remain fresh
  // (their last cached closed bar closed <= 2×tf ago), so only 3m/5m are topped up.
  const second = await collectUnifiedHistory({ symbols, profiles, nowMs: NEW_NOW, http: fake.http, cacheDir: dir })
  const newCalls = fake.calls.slice(oldCalls)
  assert.equal(newCalls.length, 4, 'only 2 stale intervals × 2 symbols -> 4 requests')
  assert.deepEqual([...new Set(newCalls.map(c => c.timeframe))].sort(), ['3m', '5m'])
  assert.deepEqual([...new Set(newCalls.map(c => c.symbol))].sort(), ['BTC', 'ETH'])
  for (const call of newCalls) {
    if (call.timeframe === '3m') {
      assert.equal(call.limit, 7, '3m tail page: 5 missing bars + 2 overlap')
      assert.equal(call.endTime, Math.floor(NEW_NOW / (3 * MIN)) * 3 * MIN - 1)
    } else {
      assert.equal(call.limit, 5, '5m tail page: 3 missing bars + 2 overlap')
      assert.equal(call.endTime, Math.floor(NEW_NOW / (5 * MIN)) * 5 * MIN - 1)
    }
    assert.ok(call.limit < 40, 'tail fetch must not re-download the whole history')
  }
  assert.deepEqual(second.errors, {})
  assert.deepEqual(second.cache, { hits: 12, partial: 4, misses: 0, fetchedPages: 4, saved: 4 })

  // merged counts: old rows + new bars; fresh-fresh intervals untouched
  assert.deepEqual(second.uniqueCounts, {
    '3m': { BTC: 245, ETH: 245 }, '5m': { BTC: 123, ETH: 123 }, '15m': { BTC: 80, ETH: 80 },
    '1h': { BTC: 50, ETH: 50 }, '4h': { BTC: 43, ETH: 43 }, '8h': { BTC: 42, ETH: 42 },
    '12h': { BTC: 41, ETH: 41 }, '24h': { BTC: 41, ETH: 41 },
  })

  // 5m base: last 120 of the 123 merged rows = old rows[3..] + 3 new bars
  const newBase = second.profiles['5m|1'].bars.BTC
  assert.equal(newBase.length, 120)
  assert.equal(newBase.at(-1)[0], Date.UTC(2026, 5, 1, 8, 20, 0))
  assert.deepEqual(newBase, [
    ...oldBase.slice(3),
    ...expectedSeries('BTC', '5m', latestClosedOpen(NEW_NOW, '5m'), 3),
  ])
  // 3m context: last 240 of 245 merged rows; the 5 new bars are at the tail
  const newCtx3m = second.profiles['5m|1'].context_bars['3m'].BTC
  assert.equal(newCtx3m.length, 240)
  assert.equal(newCtx3m.at(-1)[0], Date.UTC(2026, 5, 1, 8, 21, 0))
  assert.deepEqual(newCtx3m, expectedSeries('BTC', '3m', latestClosedOpen(NEW_NOW, '3m'), 240))
  assert.deepEqual(newCtx3m.slice(0, 235), oldCtx3m.slice(5))
  // old rows preserved verbatim in the middle of the merged base
  assert.deepEqual(newBase.slice(0, 117), oldBase.slice(3))

  // disk: stale files rewritten (rows merged, fetchedAt=new now); fresh files untouched
  const f5 = readCacheFile(dir, 'BTC', '5m')
  assert.equal(f5.rows.length, 123)
  assert.equal(f5.fetchedAt, NEW_NOW)
  assert.deepEqual(f5.rows.slice(0, 120), oldBase)
  assert.deepEqual(f5.rows.slice(120), expectedSeries('BTC', '5m', latestClosedOpen(NEW_NOW, '5m'), 3))
  const f3 = readCacheFile(dir, 'BTC', '3m')
  assert.equal(f3.rows.length, 245)
  assert.equal(f3.fetchedAt, NEW_NOW)
  const f15 = readCacheFile(dir, 'BTC', '15m')
  assert.equal(f15.rows.length, 80)
  assert.equal(f15.fetchedAt, NOW, 'fresh cached series are not rewritten on a partial refresh')
  assert.equal(second.cache.saved, 4)

  // a third call at the same clock is a pure hit again
  const before = fake.calls.length
  const third = await collectUnifiedHistory({ symbols, profiles, nowMs: NEW_NOW, http: fake.http, cacheDir: dir })
  assert.equal(fake.calls.length, before)
  assert.deepEqual(third.cache, { hits: 16, partial: 0, misses: 0, fetchedPages: 0, saved: 0 })
  assert.deepEqual(third.profiles, second.profiles)
})

// ---------------------------------------------------------------------------
// 5. Fresh cache but too short: backfill older rows only
// ---------------------------------------------------------------------------

test('fresh cache with a larger historyBars backfills only older bars (no refetch of cached range)', async () => {
  const symbols = ['BTC', 'ETH']
  const dir = cacheDir('case-backfill')
  const fake = makeFakeHttp()
  const first = await collectUnifiedHistory({ symbols, profiles: [{ timeframe: '5m', historyBars: 120 }], nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.equal(fake.calls.length, 16)
  const oldBase = first.profiles['5m|1'].bars.BTC
  const oldFirstTs = oldBase[0][0]
  assert.equal(oldFirstTs, latestClosedOpen(NOW, '5m') - 119 * 5 * MIN)
  const oldCacheFirst = Object.fromEntries(ALL_TFS.map(tf => [tf, readCacheFile(dir, 'BTC', tf).rows[0][0]]))
  const callsBefore = fake.calls.length

  const second = await collectUnifiedHistory({ symbols, profiles: [{ timeframe: '5m', historyBars: 300 }], nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.deepEqual(second.errors, {})
  const newCalls = fake.calls.slice(callsBefore)
  // all 8 intervals are fresh but short -> one older page per (symbol, interval) = 16
  assert.equal(newCalls.length, 16)
  assert.deepEqual(second.cache, { hits: 0, partial: 16, misses: 0, fetchedPages: 16, saved: 16 })
  const expectedLimits = { '5m': 185, '3m': 305, '15m': 65, '1h': 20, '4h': 9, '8h': 7, '12h': 7, '24h': 6 }
  for (const call of newCalls) {
    assert.equal(call.limit, expectedLimits[call.timeframe], `${call.symbol}:${call.timeframe} older-page limit`)
    // every backfill request starts just BEFORE the oldest cached bar of that (symbol, tf)
    assert.equal(call.endTime, oldCacheFirst[call.timeframe] - 1, `${call.symbol}:${call.timeframe} continues before cached history`)
  }
  // merged rows = old + (need-old+5); counts are deterministic.
  assert.deepEqual(second.uniqueCounts, {
    '3m': { BTC: 545, ETH: 545 }, '5m': { BTC: 305, ETH: 305 }, '15m': { BTC: 145, ETH: 145 },
    '1h': { BTC: 70, ETH: 70 }, '4h': { BTC: 52, ETH: 52 }, '8h': { BTC: 49, ETH: 49 },
    '12h': { BTC: 48, ETH: 48 }, '24h': { BTC: 47, ETH: 47 },
  })
  // base now has 300 rows, contiguous, ending at the same latest closed bar
  const newBase = second.profiles['5m|1'].bars.BTC
  assert.equal(newBase.length, 300)
  assert.equal(newBase.at(-1)[0], latestClosedOpen(NOW, '5m'))
  assert.deepEqual(newBase, expectedSeries('BTC', '5m', latestClosedOpen(NOW, '5m'), 300))
  assert.deepEqual(newBase.slice(-120), oldBase, 'the previously cached tail is preserved inside the new base')
  assert.deepEqual(second.profiles['5m|1'].counts, {
    base: 300,
    contexts: { '3m': 540, '15m': 140, '1h': 65, '4h': 47, '8h': 44, '12h': 43, '24h': 42 },
  })
  assert.equal(second.profiles['5m|1'].context_bars['3m'].BTC.length, 540)
  assert.deepEqual(second.profiles['5m|1'].context_bars['3m'].BTC, expectedSeries('BTC', '3m', latestClosedOpen(NOW, '3m'), 540))
  // cache file holds the full merged 545/305 rows
  assert.equal(readCacheFile(dir, 'BTC', '5m').rows.length, 305)
  assert.equal(readCacheFile(dir, 'BTC', '3m').rows.length, 545)
  // a follow-up call at the same clock and size is a pure hit
  const third = await collectUnifiedHistory({ symbols, profiles: [{ timeframe: '5m', historyBars: 300 }], nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.equal(fake.calls.length, callsBefore + 16)
  assert.equal(third.cache.hits, 16)
  assert.deepEqual(third.profiles, second.profiles)
})

// ---------------------------------------------------------------------------
// 6. Partial failure & all-failed
// ---------------------------------------------------------------------------

test('failed (symbol, interval) is recorded in errors and skipped; successful data still returned', async () => {
  const profiles = [{ timeframe: '5m', historyBars: 120 }, { timeframe: '15m', historyBars: 120 }]
  const symbols = ['BTC', 'ETH']
  const dir = cacheDir('case-fail')
  const fake = makeFakeHttp()
  fake.state.fail.add('ETH:5m') // ETH base for the 5m profile fails
  fake.state.fail.add('BTC:3m') // BTC 3m context fails (3m is context for both profiles)

  const result = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.deepEqual(Object.keys(result.errors).sort(), ['BTC:3m', 'ETH:5m'])
  assert.match(result.errors['ETH:5m'], /400/)
  assert.match(result.errors['BTC:3m'], /400/)
  assert.equal(fake.calls.length, 16, '14 successful series + 2 failed attempts')
  assert.deepEqual(result.cache, { hits: 0, partial: 0, misses: 14, fetchedPages: 14, saved: 14 })

  // both profiles still present: 5m has BTC (ETH base failed), 15m has both.
  assert.deepEqual(Object.keys(result.profiles), ['5m|1', '15m|1'])
  const p5 = result.profiles['5m|1']
  const p15 = result.profiles['15m|1']
  assert.deepEqual(Object.keys(p5.bars), ['BTC'])
  assert.deepEqual(Object.keys(p15.bars), ['BTC', 'ETH'])
  assert.equal(p5.bars.BTC.length, 120)
  assert.deepEqual(p5.bars.BTC, expectedSeries('BTC', '5m', latestClosedOpen(NOW, '5m'), 120))
  // context_bars only contain base-ok symbols; a context with no data at all is omitted.
  // 5m profile: its only base-ok symbol is BTC, whose 3m fetch failed -> no '3m' context at all.
  assert.deepEqual(Object.keys(p5.context_bars).sort(), ['15m', '1h', '24h', '4h', '8h', '12h'].sort())
  assert.equal('3m' in p5.context_bars, false)
  assert.deepEqual(p5.counts, {
    base: 120,
    contexts: { '15m': 80, '1h': 50, '4h': 43, '8h': 42, '12h': 41, '24h': 41 },
  })
  for (const [ctxTf, bySymbol] of Object.entries(p5.context_bars)) {
    assert.deepEqual(Object.keys(bySymbol), ['BTC'], `5m/${ctxTf}: only base-ok symbols`)
    assert.equal(bySymbol.BTC.length, profilePlan(profiles)['5m|1'].contexts[ctxTf])
  }
  // 15m profile: both base symbols; 3m only ETH (BTC failed); 5m only BTC (ETH failed); rest both.
  assert.deepEqual(Object.keys(p15.context_bars['3m']), ['ETH'])
  assert.deepEqual(Object.keys(p15.context_bars['5m']), ['BTC'])
  for (const ctxTf of ['1h', '4h', '8h', '12h', '24h']) assert.deepEqual(Object.keys(p15.context_bars[ctxTf]).sort(), ['BTC', 'ETH'])
  assert.deepEqual(p15.counts, {
    base: 120,
    contexts: { '3m': 640, '5m': 400, '1h': 70, '4h': 48, '8h': 44, '12h': 43, '24h': 42 },
  })
  assert.equal(p15.context_bars['3m'].ETH.length, 640)
  assert.deepEqual(p15.context_bars['3m'].ETH, expectedSeries('ETH', '3m', latestClosedOpen(NOW, '3m'), 640))
  assert.equal(p15.context_bars['5m'].BTC.length, 400)

  // uniqueCounts: only successful (tf, symbol) pairs; failed timestamps never appear.
  assert.deepEqual(result.uniqueCounts['3m'], { ETH: 640 })
  // 5m rows: BTC succeeded with the interval-wide need 400 (5m is a context of the 15m
  // profile and the base of the 5m profile); ETH:5m failed so it is absent.
  assert.deepEqual(result.uniqueCounts['5m'], { BTC: 400 })
  assert.deepEqual(result.uniqueCounts['15m'], { BTC: 120, ETH: 120 })
  assert.deepEqual(result.uniqueCounts['1h'], { BTC: 70, ETH: 70 })
  // failed series were not written to disk; successful ones were.
  assert.equal(existsSync(join(dir, 'ETH-5m.json')), false)
  assert.equal(existsSync(join(dir, 'BTC-3m.json')), false)
  assert.equal(existsSync(join(dir, 'BTC-5m.json')), true)
  assert.equal(existsSync(join(dir, 'ETH-3m.json')), true)

  // ---- all base series of a profile fail: that profile is omitted, others survive ----
  const fake2 = makeFakeHttp()
  fake2.state.fail.add('BTC:5m')
  fake2.state.fail.add('ETH:5m')
  const dir2 = cacheDir('case-fail-base')
  const res2 = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake2.http, cacheDir: dir2 })
  assert.deepEqual(Object.keys(res2.profiles), ['15m|1'], '5m profile omitted when its base failed for every symbol')
  assert.deepEqual(Object.keys(res2.errors).sort(), ['BTC:5m', 'ETH:5m'])
  assert.deepEqual(Object.keys(res2.profiles['15m|1'].bars).sort(), ['BTC', 'ETH'])
  assert.equal('5m' in res2.profiles['15m|1'].context_bars, false, '5m context missing for all symbols -> omitted')
  assert.deepEqual(Object.keys(res2.profiles['15m|1'].context_bars).sort(), ['3m', '1h', '4h', '8h', '12h', '24h'].sort())
  assert.equal('5m' in res2.uniqueCounts, false)
  assert.deepEqual(res2.uniqueCounts['3m'], { BTC: 640, ETH: 640 })
  assert.deepEqual(res2.cache, { hits: 0, partial: 0, misses: 14, fetchedPages: 14, saved: 14 })

  // ---- everything fails: throw one round-level error carrying all errors ----
  const fake3 = makeFakeHttp()
  fake3.state.failAll = true
  const dir3 = cacheDir('case-fail-all')
  let thrown = null
  try {
    await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake3.http, cacheDir: dir3 })
  } catch (error) { thrown = error }
  assert.ok(thrown, 'all-failed round must throw')
  assert.equal(thrown.code, 'UNIFIED_HISTORY_FAILED')
  assert.match(thrown.message, /无法采集统一模型历史数据/)
  assert.equal(Object.keys(thrown.errors).length, 16)
  assert.match(thrown.errors['BTC:5m'], /400/)
  assert.equal(existsSync(dir3), false, 'no cache files/dir for a fully failed round')
})

// ---------------------------------------------------------------------------
// 7. noCache
// ---------------------------------------------------------------------------

test('noCache skips cache reads and writes; normal calls still populate/use the cache', async () => {
  const profiles = [{ timeframe: '5m', historyBars: 120 }]
  const symbols = ['BTC']
  const dir = cacheDir('case-nocache')
  const fake = makeFakeHttp()

  // cold + noCache: fetch, write nothing, do not even create the directory
  const r1 = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir, noCache: true })
  assert.equal(fake.calls.length, 8)
  assert.deepEqual(r1.errors, {})
  assert.deepEqual(r1.cache, { hits: 0, partial: 0, misses: 8, fetchedPages: 8, saved: 0 })
  assert.equal(existsSync(dir), false, 'noCache must not create the cache dir')

  // second noCache call refetches everything (no read)
  const r2 = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir, noCache: true })
  assert.equal(fake.calls.length, 16)
  assert.deepEqual(r2.cache, { hits: 0, partial: 0, misses: 8, fetchedPages: 8, saved: 0 })
  assert.deepEqual(r2.profiles, r1.profiles)
  assert.equal(existsSync(dir), false)

  // normal call populates the cache
  const r3 = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.equal(fake.calls.length, 24)
  assert.deepEqual(r3.cache, { hits: 0, partial: 0, misses: 8, fetchedPages: 8, saved: 8 })
  assert.equal(existsSync(join(dir, 'BTC-5m.json')), true)
  const before = readFileSync(join(dir, 'BTC-5m.json'), 'utf8')

  // noCache on a populated cache ignores it and leaves the files untouched
  const r4 = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir, noCache: true })
  assert.equal(fake.calls.length, 32, 'noCache must not read the populated cache')
  assert.deepEqual(r4.cache, { hits: 0, partial: 0, misses: 8, fetchedPages: 8, saved: 0 })
  assert.deepEqual(r4.profiles, r3.profiles)
  assert.equal(readFileSync(join(dir, 'BTC-5m.json'), 'utf8'), before, 'noCache leaves existing cache files untouched')

  // and the normal path still hits afterwards
  const r5 = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.equal(fake.calls.length, 32)
  assert.equal(r5.cache.hits, 8)
  assert.deepEqual(r5.profiles, r3.profiles)
})

// ---------------------------------------------------------------------------
// 8. Corrupt / old-version cache files are misses and get rebuilt
// ---------------------------------------------------------------------------

test('corrupt or wrong-version cache files are treated as misses, rebuilt and reported as hits/misses correctly', async () => {
  const profiles = [{ timeframe: '15m', historyBars: 120 }]
  const symbols = ['BTC']
  const dir = cacheDir('case-corrupt')
  const fake = makeFakeHttp()
  const first = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.equal(fake.calls.length, 8)
  assert.equal(first.cache.saved, 8)

  writeFileSync(join(dir, 'BTC-15m.json'), '{not valid json')
  writeFileSync(join(dir, 'BTC-5m.json'), JSON.stringify({ version: 99, symbol: 'BTC', timeframe: '5m', fetchedAt: NOW, rows: [] }))
  const before = fake.calls.length
  const second = await collectUnifiedHistory({ symbols, profiles, nowMs: NOW, http: fake.http, cacheDir: dir })
  const newCalls = fake.calls.slice(before)
  assert.deepEqual(newCalls.map(c => c.timeframe).sort(), ['15m', '5m'], 'only the two unusable cache files are refetched')
  assert.deepEqual(second.cache, { hits: 6, partial: 0, misses: 2, fetchedPages: 2, saved: 2 })
  assert.deepEqual(second.errors, {})
  assert.deepEqual(second.profiles, first.profiles, 'rebuilt rows are identical')
  assert.deepEqual(second.uniqueCounts, first.uniqueCounts)
  const repaired15 = readCacheFile(dir, 'BTC', '15m')
  assert.equal(repaired15.version, 1)
  assert.equal(repaired15.rows.length, 120)
  const repaired5 = readCacheFile(dir, 'BTC', '5m')
  assert.equal(repaired5.version, 1)
  assert.equal(repaired5.rows.length, 400)
})

// ---------------------------------------------------------------------------
// 9. Profile options (horizonBars key, duplicates, invalid input) & empty lists
// ---------------------------------------------------------------------------

test('horizonBars is part of the profile key; invalid profiles/symbols fail before fetching; empty input returns empty result', async () => {
  const dir = cacheDir('case-profile')
  const fake = makeFakeHttp()
  const profiles = [{ timeframe: '15m', horizonBars: 4, historyBars: 120 }]
  const needs = expectedProfilePlan(profiles)
  const result = await collectUnifiedHistory({ symbols: ['btcusdt'], profiles, nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.deepEqual(Object.keys(result.profiles), ['15m|4'])
  assert.equal(result.profiles['15m|4'].timeframe, '15m')
  assert.equal(result.profiles['15m|4'].horizon_bars, 4)
  assert.equal(result.profiles['15m|4'].historyBars, 120)
  assert.deepEqual(result.profiles['15m|4'].bars.BTC, expectedSeries('BTC', '15m', latestClosedOpen(NOW, '15m'), 120))
  assert.equal(fake.calls.length, 8)
  assert.equal(result.cache.misses, 8)
  for (const call of fake.calls) assert.equal(call.limit, needs[call.timeframe])

  // config errors throw before any HTTP call
  const guard = makeFakeHttp()
  await assert.rejects(
    () => collectUnifiedHistory({ symbols: ['BTC'], profiles: [{ timeframe: '15m' }, { timeframe: '15m', horizonBars: 1 }], nowMs: NOW, http: guard.http, cacheDir: cacheDir('case-dup') }),
    /重复的 unified profile/,
  )
  await assert.rejects(
    () => collectUnifiedHistory({ symbols: ['BTC'], profiles: [{ timeframe: '7m' }], nowMs: NOW, http: guard.http }),
    /不支持的周期/,
  )
  await assert.rejects(
    () => collectUnifiedHistory({ symbols: ['DOGE'], profiles: [{ timeframe: '15m', historyBars: 120 }], nowMs: NOW, http: guard.http }),
    /不支持的 MTF 品种/,
  )
  await assert.rejects(
    () => collectUnifiedHistory({ symbols: ['BTC'], profiles: [{ timeframe: '15m', historyBars: 120 }], nowMs: NaN, http: guard.http }),
    /nowMs/,
  )
  assert.equal(guard.calls.length, 0, 'invalid configuration makes no HTTP request')

  // nothing requested -> empty, non-throwing result (cache stats untouched)
  const emptyProfiles = await collectUnifiedHistory({ symbols: ['BTC'], profiles: [], nowMs: NOW, http: guard.http, cacheDir: cacheDir('case-empty') })
  assert.deepEqual(emptyProfiles, { profiles: {}, counts: {}, uniqueCounts: {}, errors: {}, cache: { hits: 0, partial: 0, misses: 0, fetchedPages: 0, saved: 0 } })
  const emptySymbols = await collectUnifiedHistory({ symbols: [], profiles: [{ timeframe: '15m', historyBars: 120 }], nowMs: NOW, http: guard.http })
  assert.deepEqual(emptySymbols.profiles, {})
  assert.deepEqual(emptySymbols.cache, { hits: 0, partial: 0, misses: 0, fetchedPages: 0, saved: 0 })
  assert.equal(guard.calls.length, 0)
})

// ---------------------------------------------------------------------------
// 10. Default profiles with their DEFAULT historyBars (multi-page per interval)
// ---------------------------------------------------------------------------

test('default profiles & default historyBars (1 symbol): multi-page fetch reaches every need and slices match', async () => {
  const dir = cacheDir('case-default-full')
  const fake = makeFakeHttp()
  const needs = expectedProfilePlan(UNIFIED_DEFAULT_PROFILES)
  assert.deepEqual(needs, { '3m': 10040, '5m': 6040, '15m': 6040, '1h': 9640, '4h': 3640, '8h': 1840, '12h': 1240, '24h': 600 })
  // pages per interval at 1000 bars/page, with the last page = remaining + 5
  const pages = { '3m': 11, '5m': 7, '15m': 7, '1h': 10, '4h': 4, '8h': 2, '12h': 2, '24h': 1 }
  const lastLimits = { '3m': 45, '5m': 45, '15m': 45, '1h': 645, '4h': 645, '8h': 845, '12h': 245, '24h': 600 }
  const unique = { '3m': 10045, '5m': 6045, '15m': 6045, '1h': 9645, '4h': 3645, '8h': 1845, '12h': 1245, '24h': 600 }
  assert.equal(Object.values(pages).reduce((a, b) => a + b, 0), 44)

  const result = await collectUnifiedHistory({ symbols: ['BTC'], profiles: UNIFIED_DEFAULT_PROFILES, nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.deepEqual(result.errors, {})
  assert.equal(fake.calls.length, 44, '8 unique intervals × their page counts, each interval fetched once')
  assert.equal(result.cache.fetchedPages, 44)
  assert.equal(result.cache.misses, 8, '8 unique (symbol, interval) series')
  assert.equal(result.cache.saved, 8)
  assert.equal(result.cache.hits, 0)
  assert.equal(result.cache.partial, 0)
  assert.deepEqual(Object.keys(result.profiles), ALL_TFS.map(tf => `${tf}|1`))
  assert.deepEqual(result.uniqueCounts, Object.fromEntries(ALL_TFS.map(tf => [tf, { BTC: unique[tf] }])))

  // page structure per interval: (pages-1) × 1000 + lastLimit; first page starts at newest closed bar.
  for (const tf of ALL_TFS) {
    const calls = fake.calls.filter(c => c.timeframe === tf)
    assert.equal(calls.length, pages[tf], `${tf}: page count`)
    for (let i = 0; i < calls.length - 1; i += 1) assert.equal(calls[i].limit, 1000, `${tf}: full page ${i}`)
    assert.equal(calls.at(-1).limit, lastLimits[tf], `${tf}: last page`)
    assert.equal(calls[0].endTime, Math.floor(NOW / MTF_TIMEFRAMES[tf]) * MTF_TIMEFRAMES[tf] - 1)
    // each subsequent page continues exactly before the previous page's oldest bar
    for (let i = 1; i < calls.length; i += 1) {
      assert.equal(calls[i].endTime, calls[i - 1].endTime - calls[i - 1].limit * MTF_TIMEFRAMES[tf], `${tf}: page ${i} cursor`)
    }
    const file = readCacheFile(dir, 'BTC', tf)
    assert.equal(file.rows.length, unique[tf], `${tf}: cache rows == merged page total`)
    assert.equal(file.fetchedAt, NOW)
    assert.deepEqual(file.rows, expectedSeries('BTC', tf, latestClosedOpen(NOW, tf), unique[tf]))
  }

  // representative slices: base = last baseCount; context = last ctxNeed (from the longer merged series)
  const expected = {
    '3m|1': { base: 3000, ctx: { '5m': 1840 } },
    '15m|1': { base: 2000, ctx: { '3m': 10040 } },
    '1h|1': { base: 1500, ctx: { '15m': 6040 } },
    '12h|1': { base: 800, ctx: { '1h': 9640 } },
    '24h|1': { base: 600, ctx: { '4h': 3640, '8h': 1840, '12h': 1240 } },
  }
  for (const [key, spec] of Object.entries(expected)) {
    const prof = result.profiles[key]
    const tf = prof.timeframe
    assert.equal(prof.bars.BTC.length, spec.base, `${key}: base length`)
    assert.deepEqual(prof.bars.BTC, expectedSeries('BTC', tf, latestClosedOpen(NOW, tf), unique[tf]).slice(-spec.base), `${key}: base = last baseCount of merged series`)
    for (const [ctxTf, ctxNeed] of Object.entries(spec.ctx)) {
      if (ctxNeed === null) continue
      assert.equal(prof.context_bars[ctxTf].BTC.length, ctxNeed, `${key}/${ctxTf}: context length`)
      assert.deepEqual(prof.context_bars[ctxTf].BTC, expectedSeries('BTC', ctxTf, latestClosedOpen(NOW, ctxTf), unique[ctxTf]).slice(-ctxNeed), `${key}/${ctxTf}: context = last ctxNeed of merged series`)
    }
  }
  // 3m profile: its longest context is 15m (needs ceil(3000*3/15)+40 = 640), 24h only 47.
  assert.equal(result.profiles['3m|1'].context_bars['15m'].BTC.length, 640)
  assert.equal(result.profiles['3m|1'].context_bars['24h'].BTC.length, 47)
  assert.deepEqual(result.profiles['3m|1'].counts, {
    base: 3000,
    contexts: { '5m': 1840, '15m': 640, '1h': 190, '4h': 78, '8h': 59, '12h': 53, '24h': 47 },
  })

  // a second call at the same clock is a zero-request hit across all 8 series
  const before = fake.calls.length
  const again = await collectUnifiedHistory({ symbols: ['BTC'], profiles: UNIFIED_DEFAULT_PROFILES, nowMs: NOW, http: fake.http, cacheDir: dir })
  assert.equal(fake.calls.length, before)
  assert.equal(again.cache.hits, 8)
  assert.equal(again.cache.fetchedPages, 0)
  assert.deepEqual(again.profiles, result.profiles)
  assert.deepEqual(again.uniqueCounts, result.uniqueCounts)
})
