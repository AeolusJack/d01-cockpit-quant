/**
 * OKX v5 swap adapter — the execution venue the user actually trades on.
 *
 * One job: turn engine intent into OKX REST calls, and expose enough
 * read-back (balance, positions, instrument spec) for the panel to prove it
 * works before a single real order is sent.
 *
 * Sizing note: OKX counts size in *contracts*, and one contract is worth
 * `ctVal` of the base currency (0.01 BTC, 1 NVDA). The engine works in base
 * units, so orders are converted here and never anywhere else.
 */

import { cached, request, requestRaw } from '../net.js'
import { loadConfig, saveConfig, secretsOf } from './config.js'

const LIVE = 'https://www.okx.com'
const OKX_COOLDOWN = 4000

/**
 * OKX returns every auth failure as HTTP 401, and the only useful information is
 * in the JSON body (`code` + `msg`). Mapping the handful that actually happen
 * turns "测试连通 401" into an actionable sentence in the panel.
 */
const ERROR_HINTS = {
  50101: 'API Key 与当前环境不匹配：实盘密钥不能勾选「模拟盘」，模拟盘密钥也进不了实盘',
  50102: '时间戳过期（与服务器相差超过 30 秒），请校准系统时间',
  50103: '缺少 OK-ACCESS-KEY 请求头',
  50105: 'Passphrase 不正确（注意大小写与结尾符号，必须与创建密钥时一字不差）',
  50111: 'API Key 无效（已删除、被重置，或复制时多带了空格）',
  50113: '签名无效（Secret Key 不对，或密钥里混入了换行/空格）',
  50114: 'Passphrase 为空',
  51001: '交易对不存在或已下线',
  51008: '账户余额不足',
  51010: '当前账户模式不支持该操作（请在 OKX 切换为「合约模式」或「多币种保证金模式」）',
  51121: '下单数量必须是张数的整数倍',
  51169: '该交易对已暂停交易',
}

function okxError(code, msg, simulated) {
  const hint = ERROR_HINTS[String(code)] ?? null
  const error = new Error(`okx ${code}: ${msg}${hint ? ` — ${hint}` : ''}`)
  error.code = String(code)
  error.msg = msg
  error.hint = hint
  error.simulated = simulated
  return error
}


function num(value, fallback = null) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function okxOf(config = loadConfig()) {
  const secrets = secretsOf(config)
  return {
    apiKey: secrets.okxKey ?? null,
    apiSecret: secrets.okxSecret ?? null,
    passphrase: secrets.okxPassphrase ?? null,
    simulated: config.trading?.okx?.simulated !== false,
  }
}

function apiBase() {
  // OKX serves demo trading from the same host with a header, not a subdomain.
  return LIVE
}

async function sign(apiKey, apiSecret, passphrase, method, path, body) {
  const timestamp = new Date().toISOString()
  const payload = `${timestamp}${method.toUpperCase()}${path}${body ?? ''}`
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(apiSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))
  const signed = btoa(String.fromCharCode(...new Uint8Array(signature)))
  return {
    'OK-ACCESS-KEY': apiKey,
    'OK-ACCESS-SIGN': signed,
    'OK-ACCESS-TIMESTAMP': timestamp,
    'OK-ACCESS-PASSPHRASE': passphrase,
  }
}

/** Public endpoint helper (no credentials). */
async function pub(path) {
  const url = `${apiBase()}${path}`
  return cached(`okx.pub.${path}`, OKX_COOLDOWN, async () => {
    const text = await request(url, { timeout: 15000, useProxy: true })
    const body = JSON.parse(text)
    if (body.code !== '0') throw new Error(`okx ${body.code}: ${body.msg}`)
    return body
  })
}

/**
 * Signed helper: returns parsed data[0] or the raw array.
 * `simulatedOverride` lets the connectivity test retry the same call against the
 * other environment without touching the saved config.
 */
async function signedCall(method, path, payload, simulatedOverride, canSend) {
  const config = loadConfig()
  const sending = method === 'POST' && path === '/api/v5/trade/order'
  if (sending && (config.trading?.venue !== 'okx' || config.trading?.mode !== 'live' || !config.trading?.liveEnabled)) throw new Error('交易未启用')
  const { apiKey, apiSecret, passphrase, simulated: stored } = okxOf(config)
  if (!apiKey || !apiSecret || !passphrase) throw new Error('okx keys missing')
  const simulated = typeof simulatedOverride === 'boolean' ? simulatedOverride : stored
  const raw = payload ? JSON.stringify(payload) : ''
  const headers = await sign(apiKey, apiSecret, passphrase, method, path, raw)
  if (simulated) headers['x-simulated-trading'] = '1'
  headers['Content-Type'] = 'application/json'
  const res = await requestRaw(`${apiBase()}${path}`, {
    method, retryTransport: !sending, beforeSend: sending ? canSend : undefined,
    headers,
    body: payload ? raw : undefined,
    timeout: 15000,
    useProxy: true,
  })
  let body = null
  try {
    body = JSON.parse(res.text)
  } catch {
    throw new Error(`okx http ${res.status}: ${String(res.text ?? '').slice(0, 120)}`)
  }
  if (body.code !== '0') throw okxError(body.code, body.msg, simulated)
  if (!Array.isArray(body.data)) throw new Error('缺少 OKX 响应数据')
  return { rows: body.data, simulated, status: res.status }
}


let posModeCache = { at: 0, mode: 'net_mode' }
async function positionMode() {
  if (Date.now() - posModeCache.at < 60_000) return posModeCache.mode
  try {
    const rows = await signed('GET', '/api/v5/account/config')
    posModeCache = { at: Date.now(), mode: rows[0]?.posMode === 'long_short_mode' ? 'long_short_mode' : 'net_mode' }
  } catch { posModeCache = { at: Date.now(), mode: 'net_mode' } }
  return posModeCache.mode
}

async function signed(method, path, payload) {
  const { rows } = await signedCall(method, path, payload)
  return rows
}


/** Instrument catalogue: instId → {ctVal, lotSz, minSz, tickSz, maxLever, ccy}. */
export async function instruments() {
  const body = await pub('/api/v5/public/instruments?instType=SWAP')
  const map = new Map()
  for (const row of body.data ?? []) {
    if (row.state !== 'live' || row.ctType !== 'linear' || row.instId !== row.ctValCcy + '-USDT-SWAP') continue
    if (![row.ctVal, row.lotSz, row.minSz].every(v => Number.isFinite(Number(v)) && Number(v) > 0)) continue
    map.set(row.instId, {
      instId: row.instId,
      ctVal: num(row.ctVal, null),
      ccy: row.ctValCcy,
      lotSz: num(row.lotSz, 0.01) ?? 0.01,
      minSz: num(row.minSz, 0.01) ?? 0.01,
      tickSz: num(row.tickSz, 0.01) ?? 0.01,
      maxLever: num(row.lever, 1) ?? 1,
    })
  }
  return map
}

/** Binance-style key (NVDAUSDT) → OKX instId (NVDA-USDT-SWAP). */
export function instIdOf(key) {
  const raw = String(key ?? '').toUpperCase()
  if (raw.endsWith('-SWAP')) return raw
  const base = raw.replace(/USDT$/, '')
  return `${base}-USDT-SWAP`
}

/** How many base units one contract holds; missing instrument means "not listed here". */
export async function contractOf(key) {
  const map = await instruments()
  const instId = instIdOf(key)
  return map.get(instId) ?? null
}

function floorTo(value, step) {
  if (!(step > 0)) return value
  // Prices/quantities arrive as binary floats: a full 0.1 NVDL / 0.01 MSTR
  // position is often stored as 0.09999999999999998 / 0.009999999999999997.
  // Without an epsilon the floor below turned it into 0 lots, so every stop /
  // target / de-risk close was rejected as "最小 0.1 张，当前分配不足".
  // The epsilon is far below one lot (1e-9) and only absorbs float dust.
  return Math.floor(value / step + 1e-9) * step
}

/** Base units → whole contracts, respecting lotSz and minSz. */
export function roundContractLots(baseQty, spec, { round = 'floor', minFillRatio = 0.9, maxOvershoot = 1.75, minLotClose = false } = {}) {
  if (!(spec?.ctVal > 0) || !(spec?.lotSz > 0) || !(Number(baseQty) > 0)) return null
  // Snap base qty to 8 decimals first: positions live in floating point, and
  // 0.1*(1-2e-16) must be treated as the intended 0.1 lot, not as dust.
  const raw = Number(Number(baseQty).toFixed(8)) / spec.ctVal
  if (round === 'nearest') {
    // Entries: nearest lot; if that underfills >10% of target, take the next lot
    // up; never take a lot that overshoots the target by >maxOvershoot (e.g. a
    // 4.5U BTC lot for a 1.7U target is skipped, not silently opened 2.6× big).
    const nearest = Math.round(raw / spec.lotSz) * spec.lotSz
    const ceil = Math.ceil(raw / spec.lotSz) * spec.lotSz
    let lots = nearest
    if (lots < raw * minFillRatio || lots < spec.minSz) lots = ceil
    if (lots < spec.minSz) lots = spec.minSz
    if (Number(lots) * spec.ctVal > Number(baseQty) * maxOvershoot) return null
    return Number(lots.toFixed(8))
  }
  const lots = floorTo(raw, spec.lotSz)
  if (!(lots >= spec.minSz)) {
    // Reducing an existing position must not fail just because a partial cut
    // (or a float-dust full close) is below OKX's minimum order size:
    // - 0.09999999999999998 NVDL → floor already gives 0.1 via the epsilon;
    // - a 0.5 BTW half-cut of a 1-lot position → round UP to the smallest
    //   executable lot (1), which de-risks the whole tiny position instead of
    //   retrying a rejected 0.5 order forever (166 rejected risk-derisks).
    // Entries keep the strict minimum / maxOvershoot rule below.
    if (!minLotClose) return null
    const up = Math.ceil(raw / spec.lotSz - 1e-9) * spec.lotSz
    if (!(up > 0)) return null
    return Number(Math.max(up, spec.minSz).toFixed(8))
  }
  return Number(lots.toFixed(8))
}

export async function contractsFor(key, baseQty, options = {}) {
  const spec = await contractOf(key)
  if (!(spec?.ctVal > 0)) return null
  return roundContractLots(baseQty, spec, options)
}

export async function setLeverage(key, leverage, mgnMode = 'isolated') {
  const instId = instIdOf(key)
  const mode = await positionMode()
  const sides = mode === 'long_short_mode' ? ['long', 'short'] : [undefined]
  let rows = []
  for (const posSide of sides) {
    rows = await signed('POST', '/api/v5/account/set-leverage', {
      instId,
      lever: String(leverage),
      mgnMode,
      ...(posSide ? { posSide } : {}),
    })
  }
  return { instId, mgnMode, leverage, ok: rows.length > 0 }
}

export async function marketOrder({ key, side, qty, reduceOnly = false, clientOrderId = null, canSend }) {
  if (!canSend?.()) return { ok: false, error: '提交授权失效' }
  const spec = await contractOf(key)
  if (!spec) return { ok: false, error: `OKX 未上架 ${instIdOf(key)}；该标的只观察，不在 OKX 下单` }
  // Closing must floor to whole lots (never exceed the position); opening uses
  // nearest/next-up lot so a manual 30% target isn't silently cut to a 0.09U
  // margin dust fill by lot-step flooring (COIN .01898→.01, SOL .026→.02).
  const sz = await contractsFor(key, qty, reduceOnly ? { round: 'floor', minLotClose: true } : { round: 'nearest', minFillRatio: 0.9, maxOvershoot: 1.75 })
  if (!sz) return { ok: false, error: `OKX 最小 ${spec.minSz} 张（约 ${(spec.minSz * spec.ctVal).toFixed(4)} ${spec.ccy}），当前分配不足` }
  const config = loadConfig()
  const mgnMode = config.margin?.mode === 'cross' ? 'cross' : 'isolated'
  // Make sure the exchange-side leverage matches the configured leverage at the
  // moment the order is sent. Changing leverage/universe mid-session only edits
  // config; without this push a newly added symbol keeps its old/OKX-default
  // leverage (e.g. AMZN opened at 3x while the local book assumed 20x).
  // Only opening orders: reducing/closing must never be blocked by a leverage
  // sync failure.
  if (!reduceOnly) {
    const desired = Math.max(1, Math.round(Number(config.margin?.leverage ?? 2)))
    const capped = Math.min(desired, Number(spec.maxLever) || desired)
    try {
      const res = await setLeverage(key, capped, mgnMode)
      if (!res?.ok) throw new Error('交易所未确认')
    } catch (error) {
      return { ok: false, error: `无法把 ${key} 杠杆设为 ${capped}x（${mgnMode}）：${String(error?.message ?? error).slice(0, 140)}` }
    }
  }
  const payload = {
    instId: instIdOf(key),
    tdMode: mgnMode,
    side: side === 'long' || side === 'BUY' ? 'buy' : 'sell',
    ordType: 'market',
    sz: String(sz),
  }
  const mode = await positionMode()
  if (mode === 'long_short_mode') {
    // OKX 双向持仓模式不接受 reduceOnly；用 posSide 区分开/平仓。
    // BUY+short 平空，SELL+long 平多。
    payload.posSide = payload.side === 'buy' ? (reduceOnly ? 'short' : 'long') : (reduceOnly ? 'long' : 'short')
  } else if (reduceOnly) {
    payload.reduceOnly = 'true'
  }
  if (clientOrderId) payload.clOrdId = String(clientOrderId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 32)
  const { rows } = await signedCall('POST', '/api/v5/trade/order', payload, undefined, canSend)
  const row = rows[0] ?? {}
  if (row.sCode && row.sCode !== '0') return { ok: false, error: `okx ${row.sCode}: ${row.sMsg}` }
  // Return the actually submitted BASE quantity (sz is contracts; ctVal converts
  // to coin/base units). The order ledger must record this, not the pre-rounded
  // target qty — otherwise a nearest/next-up lot (e.g. plan 2.49 DOT → sent 3)
  // looks like an overfill in settlement ("成交数量或金额待核对") and blocks live
  // forever.
  return { ok: true, orderId: row.ordId, sz, baseQty: Number((Number(sz) * Number(spec.ctVal)).toFixed(8)), instId: payload.instId }
}

function walletOf(row) {
  const details = row?.details ?? []
  const usdt = details.find(item => item.ccy === 'USDT') ?? {}
  return {
    balance: num(row?.totalEq, 0) ?? 0,
    available: num(usdt.availBal, 0) ?? 0,
    unrealised: num(row?.upl, 0) ?? 0,
    currency: 'USDT',
  }
}

export function openOrders() {
  return signed('GET', '/api/v5/trade/orders-pending?instType=SWAP')
}

export async function balance() {
  const rows = await signed('GET', '/api/v5/account/balance')
  return walletOf(rows[0])
}

export async function positions() {
  const rows = await signed('GET', '/api/v5/account/positions?instType=SWAP')
  if (rows.some(row => !row?.instId || row.pos == null || row.pos === '' || !Number.isFinite(Number(row.pos)))) throw new Error('无效的 OKX 持仓')
  const specs = rows.length ? await instruments() : new Map()
  return rows
    .filter(row => num(row.pos, 0))
    .map(row => ({
      symbol: row.instId,
      key: String(row.instId).replace('-USDT-SWAP', 'USDT'),
      baseQty: specs.get(row.instId)?.ctVal > 0 ? Math.abs(Number(row.pos)) * specs.get(row.instId).ctVal : null,
      amt: num(row.pos, 0) ?? 0,
      side: ['short', 'long'].includes(row.posSide) ? row.posSide : num(row.pos, 0) > 0 ? 'long' : 'short',
      entryPrice: num(row.avgPx, 0) ?? 0,
      markPrice: num(row.markPx, 0) ?? 0,
      unrealised: num(row.upl, 0) ?? 0,
      leverage: num(row.lever, 1) ?? 1,
      marginMode: row.mgnMode ?? 'isolated',
      liquidationPrice: num(row.liqPx, 0) ?? 0,
    }))
}

/** Apply leverage to every pool symbol; returns per-symbol result rows. */
export async function applySettings(keys, config) {
  const leverage = Math.max(1, Math.round(config.margin?.leverage ?? 2))
  const mgnMode = config.margin?.mode === 'cross' ? 'cross' : 'isolated'
  const rows = []
  for (const key of keys) {
    try {
      const spec = await contractOf(key)
      if (!spec) {
        rows.push({ key, ok: false, error: 'not listed on OKX' })
        continue
      }
      const capped = Math.min(leverage, spec.maxLever)
      await setLeverage(key, capped, mgnMode)
      rows.push({ key, instId: spec.instId, ok: true, leverage: capped, mgnMode })
    } catch (error) {
      rows.push({ key, ok: false, error: String(error?.message ?? error).slice(0, 120) })
    }
  }
  return rows
}

/**
 * Connectivity self-check shown in the panel.
 *
 * Distinguishes three outcomes that used to look identical ("401"):
 *   • public reachable, keys absent      → ok, keys:false
 *   • keys valid in the saved environment → ok, balance filled
 *   • keys valid in the *other* environment (OKX 50101) → auto-correct `simulated`
 *     and report which账 was actually read, instead of leaving the user stuck.
 */
export async function test() {
  const config = loadConfig()
  const { apiKey, apiSecret, passphrase, simulated } = okxOf(config)
  const started = Date.now()
  const out = {
    venue: 'okx',
    ok: false,
    base: apiBase(),
    simulated,
    env: simulated ? 'demo' : 'live',
    envLabel: simulated ? '模拟盘' : '实盘',
    keys: Boolean(apiKey && apiSecret && passphrase),
    keyMask: apiKey ? `${apiKey.slice(0, 4)}••••${apiKey.slice(-4)}` : null,
    latencyMs: null,
    instruments: null,
    balance: null,
    openPositions: null,
    error: null,
    code: null,
    hint: null,
    corrected: null,
  }

  const fillWallet = async (rows, usedSimulated) => {
    out.simulated = usedSimulated
    out.env = usedSimulated ? 'demo' : 'live'
    out.envLabel = usedSimulated ? '模拟盘' : '实盘'
    out.balance = walletOf(rows[0])
    try {
      const open = await positions()
      out.openPositions = open.length
    } catch {
      out.openPositions = null
    }
  }

  try {
    // Public first: it proves the network path and the proxy, independent of keys.
    const spec = await instruments()
    out.instruments = spec.size
  } catch (error) {
    out.latencyMs = Date.now() - started
    out.error = String(error?.message ?? error).slice(0, 200)
    out.hint = '连不上 OKX 公共接口，通常是网络/代理问题，可先运行 health 查看代理状态'
    return out
  }

  if (!out.keys) {
    out.latencyMs = Date.now() - started
    out.ok = true
    out.hint = '未配置密钥，仅公共行情可达（行情与看板不需要密钥）'
    return out
  }

  try {
    const res = await signedCall('GET', '/api/v5/account/balance')
    await fillWallet(res.rows, res.simulated)
    out.latencyMs = Date.now() - started
    out.ok = true
    return out
  } catch (error) {
    const code = error?.code ?? null
    if (code === '50101') {
      // 环境不匹配：用另一个环境再打一次，成功就顺手把配置改正。
      const alt = !simulated
      try {
        const res = await signedCall('GET', '/api/v5/account/balance', null, alt)
        saveConfig({ trading: { okx: { simulated: alt } } })
        await fillWallet(res.rows, alt)
        out.latencyMs = Date.now() - started
        out.ok = true
        out.corrected = alt ? 'demo' : 'live'
        out.hint = alt
          ? '这把密钥属于模拟盘环境，已自动切换为「模拟盘」'
          : '这把密钥属于实盘环境，已自动关闭「模拟盘」，现在读到的是实盘账户'
        return out
      } catch (second) {
        out.latencyMs = Date.now() - started
        out.error = String(second?.message ?? second).slice(0, 200)
        out.code = second?.code ?? null
        out.hint = second?.hint ?? '实盘与模拟盘都认证失败，请确认密钥未被重置'
        return out
      }
    }
    out.latencyMs = Date.now() - started
    out.error = String(error?.message ?? error).slice(0, 200)
    out.code = code
    out.hint = error?.hint ?? null
    return out
  }
}


/** Funding rate for one swap (public), used when Binance data is unavailable. */
export async function fundingRate(key) {
  try {
    const body = await pub(`/api/v5/public/funding-rate?instId=${instIdOf(key)}`)
    const row = body.data?.[0] ?? {}
    return num(row.fundingRate, null)
  } catch {
    return null
  }
}

/** Read one order by exchange id. Used to confirm market fills explicitly. */
export async function orderStatus(key, orderId, clientOrderId) {
  const params = new URLSearchParams({ instId: instIdOf(key), ...(orderId ? { ordId: String(orderId) } : { clOrdId: clientOrderId }) })
  const rows = await signed('GET', `/api/v5/trade/order?${params.toString()}`)
  const row = rows[0] ?? {}
  const spec = await contractOf(key)
  if (!(spec?.ctVal > 0)) throw new Error('未知合约面值')
  return {
    status: row.state ?? 'unknown',
    filledQty: row.accFillSz == null ? null : Number(row.accFillSz) * spec.ctVal,
    avgPrice: num(row.avgPx, 0) ?? 0,
    orderId: row.ordId ?? orderId,
    raw: row,
  }
}

export async function orderFills(key, orderId) {
  const instId = instIdOf(key)
  const spec = await contractOf(key)
  if (!(spec?.ctVal > 0)) throw new Error('未知合约面值')
  const params = new URLSearchParams({ instType: 'SWAP', instId, ordId: String(orderId), limit: '100' })
  const rows = await collectFillPages(async after => {
    if (after) params.set('after', after)
    return signed('GET', `/api/v5/trade/fills-history?${params}`)
  })
  return rows.filter(row => String(row.ordId) === String(orderId) && row.instId === instId).map(row => ({
    id: row.tradeId, qty: Number(row.fillSz) * spec.ctVal, price: Number(row.fillPx),
    fee: row.fee == null ? null : -Number(row.fee), currency: row.feeCcy, at: Number(row.ts),
  }))
}


/** OKX paginates backward by billId. A stalled cursor never proves completeness. */
export async function collectFillPages(loadPage) {
  const all = []
  const seen = new Set()
  let after = null
  for (let page = 0; page < 100; page++) {
    const rows = await loadPage(after)
    if (!Array.isArray(rows)) throw Error('无效成交页')
    all.push(...rows)
    if (rows.length < 100) return all
    after = rows.at(-1)?.billId
    if (!after || seen.has(after)) throw Error('成交分页游标异常')
    seen.add(after)
  }
  throw Error('成交历史超过单次核对上限')
}
