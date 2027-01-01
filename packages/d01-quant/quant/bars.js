/**
 * Unified bar loader for the quant engine.
 *
 * Four markets, one shape: [[ts, open, high, low, close, volume], …] ascending.
 * Everything goes through net.js so a blocked direct route falls back to the
 * local proxy, and through net.cached so a 60s tick never re-downloads history.
 *
 * Full-market pool (~172 OKX USDT perps) protection:
 *   - every outbound bars request goes through one shared limiter
 *     (`D01_BARS_CONCURRENCY`, default 6; cache hits and disk-cache reads do
 *     not take a slot), so 172 symbols cannot launch 344 requests at once;
 *   - 1h bars stay on a 60s cache TTL; 1d bars use `D01_BARS_1D_TTL_SEC`
 *     (default 300s) because a daily candle only changes once a day;
 *   - transient network/timeout/5xx failures get `D01_BARS_RETRIES` (default 1)
 *     retry; 429/451/other 4xx are never retried immediately (the existing
 *     fallback chain + last-good disk cache handles them).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cached, emJson, json } from '../net.js'
import { stateDir } from './paths.js'
import { venueInfo } from './execution.js'
import { isFullmarketSymbol } from './yuanxi/market.js'
import { createLimiter, envInt, retryTransient } from './yuanxi/concurrency.js'
import { okxSwapBars, readFullmarketSnapshot } from './bars-okx.js'

/**
 * Last-good bar cache.
 *
 * A quant run must not die because one upstream answers 451 (geo block), 429 or
 * times out. Every successful fetch is mirrored to disk; when the network says
 * no, the engine is handed the last bars it actually saw and the degradation is
 * recorded in `staleSources()` so the panel and the health route can say out loud
 * that these numbers are old instead of showing an empty board.
 */
const BAR_CACHE_DIR = join(stateDir(), 'cache', 'bars')
const LAST_GOOD_MAX_ROWS = 3000
const stale = new Map()

function cacheFile(key) {
  const slug = String(key).replace(/[^a-z0-9._-]+/gi, '_').slice(0, 120)
  return join(BAR_CACHE_DIR, `${slug}.json`)
}

function remember(key, rows) {
  try {
    if (!existsSync(BAR_CACHE_DIR)) mkdirSync(BAR_CACHE_DIR, { recursive: true })
    const file = cacheFile(key)
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify({ key, savedAt: Date.now(), rows: rows.slice(-LAST_GOOD_MAX_ROWS) }))
    renameSync(tmp, file)
    stale.delete(key)
  } catch {
    // A cache that cannot be written must never fail the fetch that fed it.
  }
}

function recall(key) {
  try {
    const file = cacheFile(key)
    if (!existsSync(file)) return null
    const payload = JSON.parse(readFileSync(file, 'utf8'))
    if (!Array.isArray(payload?.rows) || !payload.rows.length) return null
    return { rows: payload.rows, savedAt: payload.savedAt ?? null }
  } catch {
    return null
  }
}

/** Success mirrors to disk; failure falls back to the last mirrored answer. */
async function withLastGood(key, loader) {
  try {
    const rows = await loader()
    if (Array.isArray(rows) && rows.length) {
      remember(key, rows)
      return rows
    }
    throw new Error('empty bars')
  } catch (error) {
    const good = recall(key)
    if (good) {
      stale.set(key, { at: Date.now(), savedAt: good.savedAt, error: String(error?.message ?? error).slice(0, 160) })
      return good.rows
    }
    throw error
  }
}

/**
 * US equity bars when the perp venue is geo-blocked.
 *
 * fapi carries the TradFi perps (NVDAUSDT, SPYUSDT …) but answers 451 from a
 * restricted network, and the proxy exit here is blocked too. Tencent's public
 * US kline endpoint still serves the underlying equity, daily only. Daily data
 * is exact for the 1d slot; for the 1h slot it is a *degraded* stand-in, so the
 * timeframe is recorded in `degradedSources()` instead of being passed off as
 * hourly.
 */
const CRYPTO_BASES = new Set([
  'BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT',
  'LTC', 'BCH', 'TRX', 'TON', 'SUI', 'APT', 'ARB', 'OP', 'NEAR', 'FIL',
])

const US_EQUITY = {
  NVDA: 'OQ', TSLA: 'OQ', META: 'OQ', AAPL: 'OQ', MSFT: 'OQ', AMZN: 'OQ',
  GOOGL: 'OQ', AVGO: 'OQ', COIN: 'OQ', MSTR: 'OQ', QQQ: 'OQ',
  SPY: 'AM', DIA: 'AM', IWM: 'AM', VTI: 'AM',
}
const TENCENT_US = 'https://web.ifzq.gtimg.cn/appstock/app/usfqkline/get'
const degraded = new Map()

// ---- full-market fetch budget ------------------------------------------------
// One module-level limiter shared by every bars source so the engine, the API
// and the macro runner cannot multiply the outbound burst between them.
let barLimit = null
function limit() {
  // Default 6 (not 8+): OKX public candles is roughly 40 req / 2s. With
  // ~300ms proxy latency, 6 in flight is ~40 req / 2s; the eval concurrency
  // (8) can be higher because it queues behind this HTTP budget.
  if (!barLimit) barLimit = createLimiter(envInt('D01_BARS_CONCURRENCY', 6, { min: 1, max: 32 }))
  return barLimit
}
function barRetries() {
  return envInt('D01_BARS_RETRIES', 1, { min: 0, max: 3 })
}
// 1h (and other intraday) bars are re-read every tick; daily bars change rarely.
function ttlFor(interval) {
  return String(interval ?? '').toLowerCase() === '1d'
    ? envInt('D01_BARS_1D_TTL_SEC', 300, { min: 60, max: 3600 }) * 1000
    : 60_000
}
/** One outbound request under the global bars limiter (+ transient retry). */
function limited(fn, { retries = barRetries() } = {}) {
  return retryTransient(() => limit()(fn), { retries, delayMs: 350 })
}

// Pre-fullmarket curated perp bases. For these, paper mode keeps the exact old
// FAPI-first tape (so the legacy 4-coin / 20-symbol behaviour does not change).
// New fullmarket-only contracts (RKLB/ORCL/SOXL/XAU/… or alts the collector
// lists) prefer OKX SWAP even in paper mode: Binance often does not list them,
// so trying FAPI first would only add a guaranteed failed request per symbol.
const LEGACY_PAPER_BASES = new Set([
  ...CRYPTO_BASES, ...Object.keys(US_EQUITY), 'SPCX', 'PLTR', 'AMD', 'MU',
])

function baseAsset(symbol) {
  return String(symbol).replace(/USDT$/, '')
}

export async function usEquityDaily(symbol, limit = 260) {
  const base = baseAsset(symbol)
  const marks = [...new Set([US_EQUITY[base], 'OQ', 'AM', 'N'].filter(Boolean))]
  const key = `q.bars.us.${base}.${limit}`
  return cached(key, 120000, () => withLastGood(key, async () => {
    let lastError = null
    for (const mark of marks) {
      try {
        const payload = await limited(() => json(`${TENCENT_US}?param=us${base}.${mark},day,,,${Math.min(640, limit)},qfq`, { timeout: 12000 }))
        const node = payload?.data?.[`us${base}.${mark}`]
        const rows = node?.qfqday ?? node?.day
        if (!Array.isArray(rows) || rows.length < 5) throw new Error(`tencent us ${base}.${mark} empty`)
        return rows.map(row => {
          const [day, open, close, high, low, volume] = row
          const at = Date.parse(`${day}T00:00:00-05:00`)
          return [at, num(open), num(high), num(low), num(close), num(volume)]
        }).filter(row => row[1] !== null && row[4] !== null)
      } catch (error) {
        lastError = error
      }
    }
    throw lastError ?? new Error(`no US source for ${base}`)
  }))
}

/** Which series are being served from the disk cache right now, and why. */

/** Entry quality for one instrument: live, disk-cache, or degraded timeframe. */
export function qualityOf(def) {
  const prefixes = def?.market === 'cn'
    ? [`q.bars.cn.${def.secid}.`]
    : [`q.bars.perp.${def?.symbol}.`, `q.bars.okx.v3.${def?.symbol}.`]
  for (const key of degraded.keys()) if (prefixes.some(prefix => key.startsWith(prefix))) return 'degraded'
  for (const key of stale.keys()) if (prefixes.some(prefix => key.startsWith(prefix))) return 'cached'
  return 'live'
}

export function staleSources() {
  const cachedRows = [...stale.entries()].map(([key, info]) => ({
    kind: 'cache',
    key,
    reason: info.error,
    savedAt: info.savedAt,
    ageMs: info.savedAt ? Date.now() - info.savedAt : null,
  }))
  const degradedRows = [...degraded.entries()].map(([key, info]) => ({
    kind: 'degraded',
    key,
    reason: info.reason,
    savedAt: info.at ?? null,
    ageMs: info.at ? Date.now() - info.at : null,
  }))
  return [...cachedRows, ...degradedRows]
}

export function clearDegraded() {
  degraded.clear()
}

const VISION = 'https://data-api.binance.vision'
const FAPI = 'https://fapi.binance.com'
const EM_KLINE = 'https://push2his.eastmoney.com/api/qt/stock/kline/get'

const num = value => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const shape = row => [num(row[0]), num(row[1]), num(row[2]), num(row[3]), num(row[4]), num(row[5] ?? 0)]

/** Binance error bodies arrive as JSON with a non-2xx status; keep the message short. */
function binanceRows(raw, source) {
  if (!Array.isArray(raw)) {
    const message = raw && typeof raw === 'object' ? `${raw.code ?? ''} ${raw.msg ?? ''}`.trim() : 'unexpected payload'
    throw new Error(`binance klines failed: ${message || 'unknown'}`)
  }
  return raw.map(row => {
    const bar = shape(row)
    const quote = row[7] == null ? null : num(row[7])
    const buy = row[10] == null ? null : num(row[10])
    if (quote != null && buy != null && buy >= 0 && buy <= quote) bar.push({ source, quote, buy })
    return bar
  }).filter(row => row[0] !== null && row[4] !== null)
}

async function binancePage(base, symbol, interval, limit, endTime) {
  const url = `${base}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${Math.min(1000, limit)}`
    + (endTime ? `&endTime=${endTime}` : '')
  const rows = binanceRows(await json(url, { timeout: 15000, useProxy: base === FAPI }), base === FAPI ? 'binance-perp' : 'binance-spot')
  return rows
}

/** Spot crypto (BTC, ETH): the vision mirror needs no proxy and serves 1000 bars per call. */
export async function cryptoBars(symbol, interval = '1h', limit = 500) {
  const key = `q.bars.spot.${symbol}.${interval}.${limit}`
  return cached(key, 60000, () => withLastGood(key, async () => {
    const out = []
    let endTime = null
    while (out.length < limit) {
      const page = await limited(() => binancePage(VISION, symbol, interval, Math.min(1000, limit - out.length), endTime))
      if (!page.length) break
      out.unshift(...page)
      if (page.length < 200) break
      endTime = page[0][0] - 1
    }
    return out.sort((a, b) => a[0] - b[0]).slice(-limit)
  }))
}


/** Freshness check for a tape row (same 2h bar-start window as usableMark). */
function rowsFresh(rows, now = Date.now()) {
  const last = rows?.[rows.length - 1]
  return Array.isArray(last) && Number.isFinite(last[0]) && last[0] <= now + 5 * 60_000 && now - last[0] < 2 * 3600000
}

/** Drop stale/degraded markers for a symbol once a real, fresh OKX/FAPI tape arrives. */
function clearQuality(symbol) {
  const prefixes = [`q.bars.perp.${symbol}.`, `q.bars.okx.v3.${symbol}.`]
  for (const key of [...degraded.keys()]) if (prefixes.some(prefix => key.startsWith(prefix))) degraded.delete(key)
  for (const key of [...stale.keys()]) if (prefixes.some(prefix => key.startsWith(prefix))) stale.delete(key)
}

/** USDⓈ-M perpetual (crypto or TradFi equity): needs the proxy in restricted regions. */
export async function perpBars(symbol, interval = '1h', limit = 400, { endTime = null } = {}) {
  const key = `q.bars.perp.${symbol}.${interval}.${limit}.${endTime ?? 'latest'}`
  const okxCachedKey = `q.bars.okx.v3.${symbol}.${interval}.${limit}.${endTime ?? 'latest'}`
  const okxStoreKey = `q.bars.okx.v3.${symbol}.${interval}.${limit}`
  const ttl = ttlFor(interval)
  // OKX SWAP 1h (task-55): the fullmarket paper pool uses the same OKX tape the
  // macro model is served on. Sources, in order:
  //   1. collector authoritative snapshot `fullmarket-live-data/bars/<SYM>.npz`
  //      — PAPER ONLY, real OKX SWAP 1h, used only while fresh (< 2h);
  //   2. direct OKX SWAP candles — shared token bucket 8 req/s + burst 4 with
  //      429/50011 retries (the old concurrency-6 burst got the IP throttled,
  //      which is why most symbols silently fell back to spot/Tencent daily);
  //   3. legacy Binance FAPI -> spot mirror -> Tencent daily (degraded, honest).
  // Live execution NEVER uses the collector snapshot; it goes to OKX directly.
  const isFullmarket = /USDT$/.test(symbol) && isFullmarketSymbol(symbol)
  const isPaperFullmarket = isFullmarket && venueInfo().live !== true
  const okxLive = venueInfo().venue === 'okx' && venueInfo().live
  const okxFirst = okxLive || isPaperFullmarket
  const okxRows = async () => {
    const rows = await cached(okxCachedKey, ttl, () => withLastGood(okxStoreKey, async () => {
      if (isPaperFullmarket && endTime == null && interval === '1h') {
        const snapshot = readFullmarketSnapshot(symbol, { limit, now: Date.now() })
        if (snapshot?.rows?.length) return snapshot.rows
      }
      return okxSwapBars(symbol, interval, limit, { endTime })
    }))
    if (rows?.length) return rows
    throw new Error('empty okx bars')
  }
  // Fullmarket symbols (incl. legacy BTC/ETH/US names once the fullmarket catalog
  // is present) go OKX-first in paper; legacy 4-coin without a fullmarket catalog
  // keeps the old FAPI-first order. Live OKX always goes OKX-first/direct.
  if (/USDT$/.test(symbol) && okxFirst) {
    try {
      const rows = await okxRows()
      if (rows?.length) {
        if (rowsFresh(rows)) clearQuality(symbol)
        return rows
      }
    } catch { /* OKX may not list this contract; fall back to the read-only Binance tape. */ }
  }
  return cached(key, ttl, () => withLastGood(key, async () => {
    const page = async (base, useProxy, perCall) => {
      const out = []
      let cursor = endTime
      while (out.length < limit) {
        const path = base === FAPI
          ? `${base}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${Math.min(perCall, limit - out.length)}`
          : `${base}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${Math.min(perCall, limit - out.length)}`
        const url = path + (cursor ? `&endTime=${cursor}` : '')
        const rows = binanceRows(await limited(() => json(url, { timeout: 15000, useProxy })), base === FAPI ? 'binance-perp' : 'binance-spot')
        if (!rows.length) break
        out.unshift(...rows)
        if (rows.length < 200) break
        cursor = rows[0][0] - 1
      }
      return out.sort((a, b) => a[0] - b[0]).slice(-limit)
    }
    try {
      const rows = await page(FAPI, true, 1500)
      degraded.delete(key)
      if (rowsFresh(rows)) clearQuality(symbol)
      return rows
    } catch (error) {
      // Fullmarket (OKX USDT perps: RKLB/ORCL/SOXL/XAU/new alts) contracts are
      // often not listed on Binance, or fapi is geo-blocked. Try the OKX SWAP
      // tape before the spot mirror / Tencent daily fallback so the pool gets
      // real hourly bars instead of a missing symbol or a daily proxy.
      if (/USDT$/.test(symbol) && !okxFirst && isFullmarketSymbol(symbol)) {
        try {
          const rows = await okxRows()
          if (rows?.length) {
            if (rowsFresh(rows)) clearQuality(symbol)
            return rows
          }
        } catch { /* OKX also unavailable; keep the old fallback chain */ }
      }
      // A geo block on fapi is the common failure; the spot mirror of the same
      // symbol carries the same tape for crypto, so try it before the disk cache.
      if (/USDT$/.test(symbol)) {
        try {
          const rows = await page(VISION, false, 1000)
          degraded.set(key, { at: Date.now(), reason: '现货替代永续，仅供研究' })
          return rows
        } catch {
          // crypto mirror miss; an equity name may still be reachable below
        }
      }
      // Anything that is not a crypto pair is treated as a US equity: the
      // perp venue carries TradFi names under the same USDT suffix, and the
      // public equity endpoint knows the ones this build has never seen.
      const base = baseAsset(symbol)
      if (!CRYPTO_BASES.has(base)) {
        try {
          const rows = await usEquityDaily(symbol, interval === '1d' ? 260 : 320)
          if (rows.length >= 5) {
            if (interval !== '1d') {
              degraded.set(key, { at: Date.now(), reason: `美股永续源被区域限制（fapi 451），改用腾讯日线代替 ${interval}` })
            }
            return rows
          }
        } catch {
          // not an equity either; fall through to the original error
        }
      }
      throw error
    }
  }))
}

/**
 * A-share bars. Sina serves a clean JSON array (no Referer needed) for both
 * stocks and indices; Eastmoney is kept as a fallback because it occasionally
 * hangs up on the kline host from this network.
 *   secid → sina symbol:  1.600519 → sh600519,  0.000001 → sz000001
 */
export async function ashareBars(secid, limit = 400, klt = 101) {
  const key = `q.bars.cn.${secid}.${klt}.${limit}`
  return cached(key, 120000, () => withLastGood(key, async () => {
    const [market, code] = String(secid).split('.')
    const sinaSymbol = `${market === '1' ? 'sh' : 'sz'}${String(code).padStart(6, '0')}`
    const scale = { 101: 240, 102: 240, 60: 60, 30: 30, 15: 15, 5: 5 }[klt] ?? 240
    try {
      const rows = await limited(() => json(
        `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData`
        + `?symbol=${sinaSymbol}&scale=${scale}&ma=no&datalen=${Math.min(1023, limit)}`,
        { timeout: 12000 },
      ))
      const shaped = (Array.isArray(rows) ? rows : []).map(row => {
        const stamp = String(row.day)
        const at = Date.parse(stamp.length > 10 ? `${stamp.replace(' ', 'T')}+08:00` : `${stamp}T00:00:00+08:00`)
        return [at, num(row.open), num(row.high), num(row.low), num(row.close), num(row.volume)]
      }).filter(row => row[1] !== null && row[4] !== null)
      if (shaped.length >= 20) return shaped
    } catch {
      // fall through to Eastmoney
    }
    const url = `${EM_KLINE}?secid=${secid}&klt=${klt}&fqt=1&lmt=${limit}&end=20500101`
      + '&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57'
    let lastError = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        // This loop already retries up to 3 times; only the concurrency slot is
        // needed here, not a second transient retry layer.
        const payload = await limited(() => emJson(url, { timeout: 12000 }), { retries: 0 })
        const rows = payload?.data?.klines
        if (!Array.isArray(rows)) throw new Error(`eastmoney kline rc=${payload?.rc}`)
        return rows.map(line => {
          const [ts, open, close, high, low, volume] = String(line).split(',')
          const at = Date.parse(`${ts}T00:00:00+08:00`)
          return [at, num(open), num(high), num(low), num(close), num(volume)]
        }).filter(row => row[1] !== null && row[4] !== null)
      } catch (error) {
        lastError = error
        await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)))
      }
    }
    throw lastError ?? new Error('eastmoney kline failed')
  }))
}

/** Contract metadata (tick size is irrelevant here, but the label and sector are not). */
export async function perpMeta(symbol) {
  return cached('q.perp.meta', 600000, async () => {
    const payload = await limited(() => json(`${FAPI}/fapi/v1/exchangeInfo`, { timeout: 20000, useProxy: true }))
    const map = new Map()
    for (const item of payload?.symbols ?? []) {
      if (item.contractType !== 'TRADIFI_PERPETUAL' && item.contractType !== 'PERPETUAL') continue
      map.set(item.symbol, {
        symbol: item.symbol,
        base: item.baseAsset,
        type: item.contractType,
        quote: item.quoteAsset,
      })
    }
    return map
  })
}

/** Rolling quote-volume delta over 24 consecutive completed hourly bars. */
export function hourlyFlow(rows, now = Date.now(), hours = 24) {
  const hour = 3600000
  const window = rows.filter(row => row[0] + hour <= now).slice(-hours)
  const source = window[0]?.[6]?.source
  if (![1, 4, 24, 168].includes(hours) || !source || window.length !== hours || now - window.at(-1)[0] >= 2 * hour) return null
  if (!window.every((row, i) => row[6]?.source === source && Number.isFinite(row[6].buy) && Number.isFinite(row[6].quote)
      && row[6].buy >= 0 && row[6].buy <= row[6].quote && row[0] === window[0][0] + i * hour)) return null
  return { source, from: window[0][0], at: window.at(-1)[0] + hour, hours, unit: 'USDT', turnover: window.reduce((n, row) => n + row[6].quote, 0),
    cvd: window.reduce((n, row) => n + 2 * row[6].buy - row[6].quote, 0) }
}


export function flowWindows(spot, perp, now = Date.now()) {
  const series = (rows, source, hours) => {
    const result = hourlyFlow(rows, now, hours)
    return result?.source === source ? result : null
  }
  return [1, 4, 24, 168].map(hours => ({
    hours, spot: series(spot, 'binance-spot', hours), perp: series(perp, 'binance-perp', hours),
  }))
}
