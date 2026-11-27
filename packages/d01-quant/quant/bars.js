/**
 * Unified bar loader for the quant engine.
 *
 * Four markets, one shape: [[ts, open, high, low, close, volume], …] ascending.
 * Everything goes through net.js so a blocked direct route falls back to the
 * local proxy, and through net.cached so a 60s tick never re-downloads history.
 */
import { cached, emJson, json } from '../net.js'

const VISION = 'https://data-api.binance.vision'
const FAPI = 'https://fapi.binance.com'
const EM_KLINE = 'https://push2his.eastmoney.com/api/qt/stock/kline/get'

const num = value => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const shape = row => [num(row[0]), num(row[1]), num(row[2]), num(row[3]), num(row[4]), num(row[5] ?? 0)]

/** Binance error bodies arrive as JSON with a non-2xx status; keep the message short. */
function binanceRows(raw) {
  if (!Array.isArray(raw)) {
    const message = raw && typeof raw === 'object' ? `${raw.code ?? ''} ${raw.msg ?? ''}`.trim() : 'unexpected payload'
    throw new Error(`binance klines failed: ${message || 'unknown'}`)
  }
  return raw.map(shape).filter(row => row[0] !== null && row[4] !== null)
}

async function binancePage(base, symbol, interval, limit, endTime) {
  const url = `${base}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${Math.min(1000, limit)}`
    + (endTime ? `&endTime=${endTime}` : '')
  const rows = binanceRows(await json(url, { timeout: 15000, useProxy: base === FAPI }))
  return rows
}

/** Spot crypto (BTC, ETH): the vision mirror needs no proxy and serves 1000 bars per call. */
export async function cryptoBars(symbol, interval = '1h', limit = 500) {
  const key = `q.bars.spot.${symbol}.${interval}.${limit}`
  return cached(key, 60000, async () => {
    const out = []
    let endTime = null
    while (out.length < limit) {
      const page = await binancePage(VISION, symbol, interval, Math.min(1000, limit - out.length), endTime)
      if (!page.length) break
      out.unshift(...page)
      if (page.length < 200) break
      endTime = page[0][0] - 1
    }
    return out.slice(-limit)
  })
}

/** USDⓈ-M perpetual (crypto or TradFi equity): needs the proxy in restricted regions. */
export async function perpBars(symbol, interval = '1h', limit = 400) {
  const key = `q.bars.perp.${symbol}.${interval}.${limit}`
  return cached(key, 60000, async () => {
    const out = []
    let endTime = null
    while (out.length < limit) {
      const url = `${FAPI}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${Math.min(1500, limit - out.length)}`
        + (endTime ? `&endTime=${endTime}` : '')
      const page = binanceRows(await json(url, { timeout: 15000, useProxy: true }))
      if (!page.length) break
      out.unshift(...page)
      if (page.length < 200) break
      endTime = page[0][0] - 1
    }
    return out.slice(-limit)
  })
}

/**
 * A-share bars. Sina serves a clean JSON array (no Referer needed) for both
 * stocks and indices; Eastmoney is kept as a fallback because it occasionally
 * hangs up on the kline host from this network.
 *   secid → sina symbol:  1.600519 → sh600519,  0.000001 → sz000001
 */
export async function ashareBars(secid, limit = 400, klt = 101) {
  const key = `q.bars.cn.${secid}.${klt}.${limit}`
  return cached(key, 120000, async () => {
    const [market, code] = String(secid).split('.')
    const sinaSymbol = `${market === '1' ? 'sh' : 'sz'}${String(code).padStart(6, '0')}`
    const scale = { 101: 240, 102: 240, 60: 60, 30: 30, 15: 15, 5: 5 }[klt] ?? 240
    try {
      const rows = await json(
        `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData`
        + `?symbol=${sinaSymbol}&scale=${scale}&ma=no&datalen=${Math.min(1023, limit)}`,
        { timeout: 12000 },
      )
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
        const payload = await emJson(url, { timeout: 12000 })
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
  })
}

/** Contract metadata (tick size is irrelevant here, but the label and sector are not). */
export async function perpMeta(symbol) {
  return cached('q.perp.meta', 600000, async () => {
    const payload = await json(`${FAPI}/fapi/v1/exchangeInfo`, { timeout: 20000, useProxy: true })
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
