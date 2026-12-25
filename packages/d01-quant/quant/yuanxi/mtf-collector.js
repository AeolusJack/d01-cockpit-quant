/**
 * Multi-timeframe bars for the YUANSHI-MTF models.
 *
 * Source is Binance USDⓈ-M perpetual public klines for every execution venue:
 * the model only consumes price/volume structure, and the platform executes the
 * resulting direction on whichever venue is configured (paper / Binance / OKX).
 *
 * Only closed bars are returned. Live bars are cut at the latest entry grid
 * `entry = k × timeframe × horizonBars`; the last bar ends exactly at `entry`.
 */
import { json as netJson } from '../../net.js'

export const MTF_TIMEFRAMES = Object.freeze({
  '3m': 3 * 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '8h': 8 * 60 * 60_000,
  '12h': 12 * 60 * 60_000,
  '24h': 24 * 60 * 60_000,
})

/** Binance fapi interval names (24h maps to the daily UTC candle). */
export const MTF_BINANCE_INTERVAL = Object.freeze({
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '1h': '1h',
  '4h': '4h',
  '8h': '8h',
  '12h': '12h',
  '24h': '1d',
})

export const MTF_SYMBOLS = Object.freeze(['BTC', 'ETH', 'SOL', 'BNB'])

/** Default history bars per symbol; enough to cover many entry slots for pooling. */
export const MTF_DEFAULT_HISTORY = Object.freeze({
  '3m': 3000,
  '5m': 2500,
  '15m': 2000,
  '1h': 1500,
  '4h': 1200,
  '8h': 1000,
  '12h': 800,
  '24h': 600,
})

/**
 * Context intervals fed into the same MTF model alongside the base timeframe.
 * The model sees fast changes (3m/5m/15m) and slow structure (1h..24h) at the
 * same entry boundary; the base timeframe only sets the decision/entry cadence.
 *
 * Short intervals are omitted for slow base timeframes because their history
 * would cover hundreds of thousands of bars; every profile still gets both
 * faster and slower context. Keep this table in sync with the docs; the
 * service itself takes the list from the request / model meta.
 */
export const MTF_DEFAULT_CONTEXT = Object.freeze({
  '3m': Object.freeze(['5m', '15m', '1h', '4h', '8h', '12h', '24h']),
  '5m': Object.freeze(['3m', '15m', '1h', '4h', '8h', '12h', '24h']),
  '15m': Object.freeze(['3m', '5m', '1h', '4h', '8h', '12h', '24h']),
  '1h': Object.freeze(['15m', '4h', '8h', '12h', '24h']),
  '4h': Object.freeze(['1h', '8h', '12h', '24h']),
  '8h': Object.freeze(['1h', '4h', '12h', '24h']),
  '12h': Object.freeze(['1h', '4h', '8h', '24h']),
  '24h': Object.freeze(['4h', '8h', '12h']),
})

/** Names of the eight context features per interval (must match mtf.py). */
export const MTF_CONTEXT_FEATURES = Object.freeze(['r1', 'r4', 'r12', 'r24', 'vol24', 'range', 'trend', 'vol_ratio'])

export const MTF_MAX_HORIZON_BARS = 24
export const MTF_FAPI_KLINES = 'https://fapi.binance.com/fapi/v1/klines'
// Binance's kline weight is 10 for limit 1001-1500 but 5 for 501-1000, so
// pages of 1000 are the cheapest way to fetch the multi-interval history.
const MAX_PAGE = 1000

export function mtfTimeframeMs(timeframe) {
  const ms = MTF_TIMEFRAMES[String(timeframe)]
  if (!ms) throw new Error(`不支持的周期 ${timeframe}；可用：${Object.keys(MTF_TIMEFRAMES).join(' / ')}`)
  return ms
}

export function mtfHorizonBars(value, fallback = 1) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(1, Math.min(MTF_MAX_HORIZON_BARS, Math.round(n)))
}

/** Latest entry boundary `<= nowMs` for a timeframe × horizon grid. */
export function mtfLatestEntryMs(nowMs, timeframe, horizonBars = 1) {
  const tf = mtfTimeframeMs(timeframe)
  const span = tf * mtfHorizonBars(horizonBars)
  return Math.floor(Number(nowMs) / span) * span
}

export function normalizeMtfSymbols(input) {
  const raw = Array.isArray(input) ? input : typeof input === 'string' ? input.split(',') : []
  const out = []
  for (const item of raw) {
    const base = String(item ?? '').trim().toUpperCase().replace(/USDT$/, '')
    if (!MTF_SYMBOLS.includes(base)) throw new Error(`不支持的 MTF 品种 ${item}；可用：${MTF_SYMBOLS.join(' / ')}`)
    if (!out.includes(base)) out.push(base)
  }
  return out
}

export function mtfContextsFor(timeframe) {
  const list = MTF_DEFAULT_CONTEXT[String(timeframe)]
  if (!list) throw new Error(`不支持的周期 ${timeframe}`)
  return [...list]
}

/** Validate an explicit context list; empty means the legacy base-only model. */
export function normalizeMtfContexts(input, timeframe = null) {
  const raw = Array.isArray(input) ? input : typeof input === 'string' ? input.split(',') : []
  const out = []
  for (const item of raw) {
    const tf = String(item ?? '').trim()
    if (!MTF_TIMEFRAMES[tf]) throw new Error(`不支持的上下文周期 ${item}；可用：${Object.keys(MTF_TIMEFRAMES).join(' / ')}`)
    if (timeframe != null && tf === timeframe) continue
    if (!out.includes(tf)) out.push(tf)
  }
  return out
}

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

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function retryable(error) {
  const message = String(error?.message ?? error)
  if (/upstream (429|5\d\d)\b/.test(message)) return true
  if (/upstream 4\d\d\b/.test(message)) return false
  return true
}

async function requestJson(http, url, options) {
  const client = http ?? { json: (target, opts) => netJson(target, opts) }
  let lastError = null
  for (let attempt = 0; attempt <= 2; attempt += 1) {
    try {
      return await client.json(url, options)
    } catch (error) {
      lastError = error
      if (attempt === 2 || !retryable(error)) break
      await sleep(500 * (attempt + 1))
    }
  }
  throw lastError
}

/**
 * Raw Binance klines → `[ts, open, high, low, close, volume, quote, takerBuyQuote]`.
 * Invalid rows are rejected instead of silently coerced.
 */
export function mapBinanceRows(raw) {
  if (!Array.isArray(raw)) {
    const message = raw && typeof raw === 'object' ? `${raw.code ?? ''} ${raw.msg ?? ''}`.trim() : 'unexpected payload'
    throw new Error(`Binance klines 返回异常：${message || 'unknown'}`)
  }
  const out = []
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 11) continue
    const parsed = [0, 1, 2, 3, 4, 5, 7, 10].map(index => Number(row[index]))
    if (!parsed.every(Number.isFinite)) throw new Error('Binance kline 含非有限数值')
    const [ts, open, high, low, close, volume, quote, taker] = parsed
    if (!Number.isInteger(ts) || ts <= 0) throw new Error('Binance kline 时间戳非法')
    if (!(open > 0 && high > 0 && low > 0 && close > 0)) throw new Error('Binance kline 价格非正')
    if (high < Math.max(open, close, low) || low > Math.min(open, high, close)) throw new Error('Binance kline OHLC 不自洽')
    if (!(volume >= 0 && quote > 0 && taker >= 0 && taker <= quote + 1e-6)) throw new Error('Binance kline 成交量/主动买入额非法')
    out.push([ts, open, high, low, close, volume, quote, taker])
  }
  return out.sort((a, b) => a[0] - b[0])
}

export async function fetchMtfKlines({ symbol, timeframe, limit = 200, endTime, http, useProxy = true, timeout = 20_000 } = {}) {
  const base = String(symbol).toUpperCase().replace(/USDT$/, '')
  if (!MTF_SYMBOLS.includes(base)) throw new Error(`不支持的 MTF 品种 ${symbol}`)
  const interval = MTF_BINANCE_INTERVAL[timeframe]
  if (!interval) throw new Error(`不支持的周期 ${timeframe}`)
  const query = new URLSearchParams({
    symbol: `${base}USDT`,
    interval,
    limit: String(Math.max(1, Math.min(MAX_PAGE, Math.round(Number(limit) || 200)))),
  })
  if (endTime != null) query.set('endTime', String(Math.floor(Number(endTime))))
  const raw = await requestJson(http, `${MTF_FAPI_KLINES}?${query}`, { useProxy, timeout })
  return mapBinanceRows(raw)
}

/**
 * Collect live bars ending at a specific entry boundary.
 * `entryMs` defaults to the latest grid boundary <= nowMs.
 */
export async function collectMtfLiveBars({
  symbols = MTF_SYMBOLS,
  timeframe,
  horizonBars = 1,
  nowMs = Date.now(),
  entryMs = null,
  limit = 96,
  contexts = [],
  http,
} = {}) {
  const tfMs = mtfTimeframeMs(timeframe)
  const H = mtfHorizonBars(horizonBars)
  const span = tfMs * H
  const entry = entryMs == null ? Math.floor(nowMs / span) * span : Number(entryMs)
  if (!Number.isFinite(entry) || entry % span !== 0) throw new Error(`entryMs ${entryMs} 不在 ${timeframe}×${H} 的入场网格上`)
  if (nowMs < entry) throw new Error('现在早于入场边界，无法采集该时段已收盘 K 线')
  const bases = normalizeMtfSymbols(symbols)
  const bars = {}
  const errors = {}
  await Promise.all(bases.map(async base => {
    try {
      const rows = await fetchMtfKlines({ symbol: base, timeframe, limit: Math.max(limit, 60), endTime: entry - 1, http })
      const closed = rows.filter(row => row[0] + tfMs <= entry).slice(-limit)
      if (closed.length < 48) throw new Error(`已收盘 K 线不足 48 根（${closed.length}）`)
      for (let i = 1; i < closed.length; i += 1) {
        if (closed[i][0] - closed[i - 1][0] !== tfMs) throw new Error('最近 K 线不连续')
      }
      if (closed.at(-1)[0] + tfMs !== entry) throw new Error(`最后一根 K 线未结束于入场边界 ${new Date(entry).toISOString()}`)
      bars[base] = closed
    } catch (error) {
      errors[base] = String(error?.message ?? error).slice(0, 220)
    }
  }))
  if (!Object.keys(bars).length) {
    throw new Error(`无法采集 ${timeframe} 实时 K 线：${Object.values(errors)[0] ?? 'unknown'}`)
  }
  // Context bars: latest closed bars at or before the same entry boundary. A
  // context interval may not close exactly at the base entry (e.g. 1h context
  // for a 15m entry), so keep the last bar with ts + tf <= entry.
  const ctxList = normalizeMtfContexts(contexts, timeframe)
  const contextBars = {}
  if (ctxList.length) {
    const okBases = Object.keys(bars)
    await mapLimit(ctxList, 2, async ctxTf => {
      const ctxMs = mtfTimeframeMs(ctxTf)
      const bySymbol = {}
      await Promise.all(okBases.map(async base => {
        try {
          const rows = await fetchMtfKlines({ symbol: base, timeframe: ctxTf, limit: 60, endTime: entry - 1, http })
          const closed = rows.filter(row => row[0] + ctxMs <= entry).slice(-60)
          if (closed.length < 2) throw new Error(`上下文已收盘 K 线不足（${closed.length}）`)
          bySymbol[base] = closed
        } catch (error) {
          errors[`ctx:${base}:${ctxTf}`] = String(error?.message ?? error).slice(0, 220)
        }
      }))
      if (Object.keys(bySymbol).length) contextBars[ctxTf] = bySymbol
    })
  }
  return { entryMs: entry, bars, contextBars, errors }
}

async function fetchHistoryRows({ base, timeframe, wanted, nowMs, http, minRows }) {
  const tfMs = mtfTimeframeMs(timeframe)
  const byTs = new Map()
  let cursor = nowMs
  let guard = 0
  while (byTs.size < wanted && guard < 50) {
    guard += 1
    const page = await fetchMtfKlines({ symbol: base, timeframe, limit: Math.min(MAX_PAGE, wanted - byTs.size + 5), endTime: cursor, http })
    if (!page.length) break
    let added = 0
    for (const row of page) {
      if (row[0] + tfMs > nowMs) continue
      if (!byTs.has(row[0])) { byTs.set(row[0], row); added += 1 }
    }
    const earliest = page[0][0]
    if (!Number.isFinite(earliest) || earliest >= cursor || added === 0) break
    cursor = earliest - 1
  }
  const rows = [...byTs.values()].sort((a, b) => a[0] - b[0]).slice(-wanted)
  if (rows.length < minRows) throw new Error(`历史 K 线不足（${rows.length} 根）`)
  return rows
}

/**
 * Paginate closed history backwards from now for training. Per-symbol failures
 * are reported; the service can still train on the symbols that succeeded.
 * `contexts` additionally fetches each context interval for the same window
 * plus warmup bars, for the multi-interval feature vector.
 */
export async function collectMtfHistory({
  symbols = MTF_SYMBOLS,
  timeframe,
  horizonBars = 1,
  count = null,
  nowMs = Date.now(),
  contexts = [],
  http,
} = {}) {
  const tfMs = mtfTimeframeMs(timeframe)
  const H = mtfHorizonBars(horizonBars)
  const wanted = Math.max(120, Math.round(Number(count) || MTF_DEFAULT_HISTORY[timeframe] || 1500))
  const bases = normalizeMtfSymbols(symbols)
  const bars = {}
  const errors = {}
  await Promise.all(bases.map(async base => {
    try {
      bars[base] = await fetchHistoryRows({ base, timeframe, wanted, nowMs, http, minRows: 80 + H })
    } catch (error) {
      errors[base] = String(error?.message ?? error).slice(0, 220)
    }
  }))
  if (!Object.keys(bars).length) {
    throw new Error(`无法采集 ${timeframe} 历史 K 线：${Object.values(errors)[0] ?? 'unknown'}`)
  }
  const counts = Object.fromEntries(Object.entries(bars).map(([key, rows]) => [key, rows.length]))
  const contextBars = {}
  const contextCounts = {}
  const ctxList = normalizeMtfContexts(contexts, timeframe)
  if (ctxList.length) {
    const okBases = Object.keys(bars)
    await mapLimit(ctxList, 2, async ctxTf => {
      const ctxMs = mtfTimeframeMs(ctxTf)
      const ctxWanted = Math.max(40, Math.ceil(wanted * tfMs / ctxMs) + 40)
      const bySymbol = {}
      await Promise.all(okBases.map(async base => {
        try {
          bySymbol[base] = await fetchHistoryRows({ base, timeframe: ctxTf, wanted: ctxWanted, nowMs, http, minRows: 30 })
        } catch (error) {
          errors[`ctx:${base}:${ctxTf}`] = String(error?.message ?? error).slice(0, 220)
        }
      }))
      if (Object.keys(bySymbol).length) {
        contextBars[ctxTf] = bySymbol
        contextCounts[ctxTf] = Object.fromEntries(Object.entries(bySymbol).map(([key, rows]) => [key, rows.length]))
      }
    })
  }
  return { bars, contextBars, errors, counts, contextCounts }
}
