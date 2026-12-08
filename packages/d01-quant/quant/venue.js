/**
 * Binance USDⓈ-M futures venue adapter.
 *
 * Everything here is signed with HMAC-SHA256 and goes through net.js so it can
 * use the local proxy. Calls only ever run when trading.mode === 'live' and keys
 * are present — otherwise the execution layer keeps logging shadow orders.
 */
import { createHmac } from 'node:crypto'
import { request as netRequest } from '../net.js'
import { loadConfig, secretsOf, venueOf } from './config.js'

const TESTNET = 'https://testnet.binancefuture.com'
const MAINNET = 'https://fapi.binance.com'

export function apiBase(config = loadConfig()) {
  return config.trading?.testnet ? TESTNET : MAINNET
}

function sign(secret, query) {
  return createHmac('sha256', secret).update(query).digest('hex')
}

async function signed(method, path, params = {}, canSend) {
  const config = loadConfig()
  const sending = method === 'POST' && path === '/fapi/v1/order'
  if (sending) {
    const { venue, mode, liveEnabled } = venueOf(config)
    if (venue !== 'binance' || mode !== 'live' || !liveEnabled) throw new Error('交易未启用')
  }
  const keys = secretsOf(config)
  if (!keys.key || !keys.secret) throw new Error('缺少币安 API 密钥')
  const query = new URLSearchParams({ ...params, timestamp: String(Date.now()), recvWindow: '5000' }).toString()
  const url = `${apiBase(config)}${path}?${query}&signature=${sign(keys.secret, query)}`
  const body = await netRequest(url, {
    method, retryTransport: !sending, beforeSend: sending ? canSend : undefined,
    headers: { 'X-MBX-APIKEY': keys.key },
    useProxy: true,
    timeout: 10000,
  })
  const text = String(body ?? '').trim()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

async function publicGet(path, params = {}) {
  const query = new URLSearchParams(params).toString()
  const body = await netRequest(`${apiBase(loadConfig())}${path}${query ? `?${query}` : ''}`, { useProxy: true, timeout: 10000 })
  return JSON.parse(String(body))
}

let filterCache = { base: null, at: 0, map: new Map() }

/** LOT_SIZE / MIN_NOTIONAL for a symbol, cached for 10 minutes. */
export async function filters(symbol) {
  if (filterCache.base !== apiBase() || Date.now() - filterCache.at > 600000 || !filterCache.map.size) {
    const base = apiBase()
    const info = await publicGet('/fapi/v1/exchangeInfo')
    const map = new Map()
    for (const item of info.symbols ?? []) {
      const lot = (item.filters ?? []).find(filter => filter.filterType === 'LOT_SIZE')
      const notional = (item.filters ?? []).find(filter => filter.filterType === 'MIN_NOTIONAL')
      if (!(Number(lot?.stepSize) > 0 && Number(lot?.minQty) > 0)) continue
      map.set(item.symbol, {
        stepSize: Number(lot.stepSize),
        minQty: Number(lot.minQty),
        minNotional: Number(notional?.notional ?? 5),
        pricePrecision: item.pricePrecision ?? 2,
        quantityPrecision: item.quantityPrecision ?? 3,
      })
    }
    filterCache = { base, at: Date.now(), map }
  }
  const spec = filterCache.map.get(symbol)
  if (!spec) throw new Error('交易数量步长未知')
  return spec
}

/** Round a quantity down to the symbol's step size. */
export async function roundQty(symbol, qty) {
  const { stepSize } = await filters(symbol)
  const value = Number((Math.floor(qty / stepSize) * stepSize).toPrecision(15))
  return Number.isFinite(value) && value <= qty ? value : 0
}

export async function setLeverage(symbol, leverage) {
  const value = Math.min(125, Math.max(1, Math.round(Number(leverage) || 1)))
  return signed('POST', '/fapi/v1/leverage', { symbol, leverage: String(value) })
}

export async function setMarginType(symbol, mode) {
  const type = mode === 'cross' ? 'CROSSED' : 'ISOLATED'
  try {
    return await signed('POST', '/fapi/v1/marginType', { symbol, marginType: type })
  } catch (error) {
    // -4046: "No need to change margin type" — already what we want.
    if (String(error?.message ?? '').includes('-4046')) return { code: 200, msg: 'unchanged' }
    throw error
  }
}

export async function marketOrder({ symbol, side, qty, reduceOnly = false, closePosition = false, clientOrderId = null, canSend }) {
  if (!canSend?.()) return { ok: false, error: '提交授权失效' }
  const rounded = await roundQty(symbol, qty)
  const info = await filters(symbol)
  if (!rounded || rounded < info.minQty) return { ok: false, error: `数量 ${qty} 小于最小下单量 ${info.minQty}` }
  const params = { symbol, side, type: 'MARKET', quantity: String(rounded) }
  if (clientOrderId) params.newClientOrderId = String(clientOrderId).slice(0, 36)
  if (closePosition) {
    params.closePosition = 'true'
  } else if (reduceOnly) {
    params.reduceOnly = 'true'
  }
  return signed('POST', '/fapi/v1/order', params, canSend)
}

export async function positions() {
  const list = await signed('GET', '/fapi/v2/positionRisk')
  if (!Array.isArray(list) || list.some(row => !row?.symbol || row.positionAmt == null || row.positionAmt === '' || !Number.isFinite(Number(row.positionAmt)))) throw new Error('无效的持仓响应')
  return list
    .filter(item => Number(item.positionAmt) !== 0)
    .map(item => ({
      symbol: item.symbol,
      amt: Number(item.positionAmt),
      side: Number(item.positionAmt) > 0 ? 'long' : 'short',
      entryPrice: Number(item.entryPrice),
      markPrice: Number(item.markPrice),
      unrealised: Number(item.unRealizedProfit),
      leverage: Number(item.leverage),
      marginType: item.marginType,
      isolatedWallet: Number(item.isolatedWallet ?? 0),
      liquidationPrice: Number(item.liquidationPrice ?? 0),
    }))
}

export async function balance() {
  const account = await signed('GET', '/fapi/v2/balance')
  const usdt = (Array.isArray(account) ? account : []).find(item => item.asset === 'USDT')
  return {
    balance: Number(usdt?.balance ?? 0),
    available: Number(usdt?.availableBalance ?? 0),
    unrealised: Number(usdt?.crossUnPnl ?? 0),
  }
}

export function openOrders() {
  return signed('GET', '/fapi/v1/openOrders')
}

export async function account() {
  return signed('GET', '/fapi/v2/account')
}

/** Apply leverage + margin mode to every symbol in the quant universe. */
export async function applySettings(symbols, config = loadConfig()) {
  const leverage = config.margin?.leverage ?? 2
  const mode = config.margin?.mode ?? 'isolated'
  const results = []
  for (const symbol of symbols) {
    const row = { symbol, leverage: null, marginType: null, error: null }
    try {
      await setLeverage(symbol, leverage)
      row.leverage = leverage
    } catch (error) {
      row.error = String(error?.message ?? error)
    }
    try {
      await setMarginType(symbol, mode)
      row.marginType = mode
    } catch (error) {
      row.error = row.error ?? String(error?.message ?? error)
    }
    results.push(row)
  }
  return results
}

/** Ping the venue with the stored keys: proves keys, clock and permissions. */
export async function test() {
  const startedAt = Date.now()
  try {
    const time = await publicGet('/fapi/v1/time')
    const config = loadConfig()
    const mode = config.trading?.mode ?? 'paper'
    const keys = secretsOf(config)
    const hasKeys = Boolean(keys.key && keys.secret)
    const out = {
      venue: 'binance',
      ok: true,
      latencyMs: null,
      serverTime: time?.serverTime ?? null,
      testnet: Boolean(config.trading?.testnet),
      base: apiBase(config),
      keys: hasKeys,
      live: mode === 'live' && hasKeys,
      balance: null,
      costBps: (config.fees?.takerBps ?? 4) * 2 + (config.fees?.slippageBps ?? 2),
    }
    if (hasKeys) {
      const [bal, pos] = await Promise.all([balance(), positions()])
      out.balance = bal
      out.openPositions = pos.length
    }
    out.latencyMs = Date.now() - startedAt
    return out
  } catch (error) {
    return { venue: 'binance', ok: false, error: String(error?.message ?? error), latencyMs: Date.now() - startedAt }
  }
}

/** Read one order by exchange id. Used to confirm market fills explicitly. */
export async function orderStatus(symbol, orderId, clientOrderId) {
  const row = await signed('GET', '/fapi/v1/order', { symbol, ...(orderId ? { orderId: String(orderId) } : { origClientOrderId: clientOrderId }) })
  return {
    status: row?.status ?? 'unknown',
    filledQty: row?.executedQty == null ? null : Number(row.executedQty),
    avgPrice: Number(row?.avgPrice ?? 0),
    orderId: row?.orderId ?? orderId,
    raw: row,
  }
}

export async function orderFills(symbol, orderId) {
  const rows = await signed('GET', '/fapi/v1/userTrades', { symbol, orderId, limit: 1000 })
  return rows.filter(row => String(row.orderId) === String(orderId) && row.symbol === symbol).map(row => ({
    id: row.id?.toString(), qty: Number(row.qty), price: Number(row.price),
    fee: row.commission == null ? null : Number(row.commission), currency: row.commissionAsset, at: row.time,
  }))
}
