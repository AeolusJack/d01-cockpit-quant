/**
 * Market Radar, Host half.
 *
 * Aggregates two live market surfaces behind a small local JSON API so the
 * browser never talks to an upstream third party directly:
 *
 * - A shares: Eastmoney push2 (indices, intraday trend, industry and concept
 *   boards, leaders, limit-up/limit-down pools).
 * - Crypto: Binance public spot tickers and klines (`data-api.binance.vision`,
 *   the unrestricted market-data endpoint), CoinGecko global cap, Alternative.me
 *   Fear & Greed, DefiLlama stablecoin supply and chain TVL.
 *
 * Every upstream read is cached with a short TTL and serves its last good value
 * while an upstream is failing, so the panel keeps rendering during an outage
 * instead of going blank. Nothing here needs a user account: all sources are
 * public, which keeps the panel free of credential handling.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

/** On-chain US equities: Binance TradFi futures (stocks, pre-IPO, commodities). */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { equityForecast, equityKlines, equitySnapshot } from './equity.js'
import { macroSnapshot } from './macro.js'
import { cacheKeys as netCacheKeys, proxyInfo, request as netRequest } from './net.js'
import { BUNDLE, REPO, installedVersion, versionState } from './update.js'
import { createSourceState } from './source-state.js'

/** Last good payloads, so an upstream outage never turns a panel blank. */
const refreshing = new Map()
const CACHE_DIR = process.env.D01_CACHE_DIR || join(homedir(), '.dsh', 'd01-market-radar', 'cache')
const CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000

const cachePath = (name) => join(CACHE_DIR, `${String(name).replace(/[^a-z0-9._-]+/gi, '_')}.json`)

async function readLastGood(name) {
  try {
    const raw = await readFile(cachePath(name), 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || parsed.at === undefined) return null
    if (Date.now() - parsed.at > CACHE_MAX_AGE_MS) return null
    return parsed
  } catch {
    return null
  }
}

async function writeLastGood(name, value) {
  try {
    await mkdir(CACHE_DIR, { recursive: true })
    await writeFile(cachePath(name), JSON.stringify({ at: Date.now(), value }), 'utf8')
  } catch {
    // best effort: a cache write must never break the response
  }
}

/** Eastmoney asks for a quote-site referer on some endpoints. */
const EM_HEADERS = { Referer: 'https://quote.eastmoney.com/', Accept: '*/*' }

export const inject = ['webServer']

/**
 * The outcome of the last in-panel update attempt.
 *
 * A reinstall disposes this plugin while the request that started it is still
 * in flight, so the result is kept in module state and read back by the next
 * install of this module rather than returned to the caller.
 */
let lastUpdate = null

/** The running plugin manager, when this Host has one. */
function pluginManagerOf(ctx) {
  const manager = typeof ctx.get === 'function' ? ctx.get('pluginManager') : ctx.pluginManager
  return typeof manager?.updateBundle === 'function' && typeof manager?.listBundles === 'function' ? manager : undefined
}

/**
 * How this copy of the bundle was installed, which decides whether the panel
 * may update it: a Git install updates to a pinned commit, a local directory
 * link cannot update itself.
 */
async function installState(ctx) {
  const manager = pluginManagerOf(ctx)
  if (manager === undefined) return { updatable: false, reason: 'no-plugin-manager' }
  try {
    const mine = (await manager.listBundles()).find(item => item.name === BUNDLE)
    if (mine === undefined) return { updatable: false, reason: 'bundle-not-listed' }
    const source = String(mine.source ?? '')
    const local = /^(link|file|path):/i.test(source)
    return {
      installed: mine.installed === true,
      version: mine.version ?? installedVersion(),
      source: source === '' ? null : source.replace(/^git\+/, '').replace(/#.*$/, ''),
      // `link:`/`path:` copies are edited in place; only a Git copy can be
      // reinstalled from the published commit the update check found.
      updatable: mine.installed === true && !local,
      reason: local ? 'local-install' : null,
    }
  } catch (error) {
    return { updatable: false, reason: String(error?.message ?? error).slice(0, 160) }
  }
}

/** Route prefix owned by this plugin. */
const BASE = '/market-radar/api'

// ---------------------------------------------------------------- primitives

/** Coerce an upstream field to a finite number, or a fallback. */
function num(value, fallback = null) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback
  if (typeof value === 'string' && value !== '' && value !== '-') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  return fallback
}

/** Read one upstream URL as JSON, tolerating a non-JSON content type. */
async function readJson(url, options = {}) {
  const { headers = {}, timeout = 9000, useProxy = false } = options
  const text = await netRequest(url, {
    timeout,
    useProxy,
    headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', ...headers },
  })
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`upstream returned non-JSON for ${url}`)
  }
}

/** key -> { value, at, pending }; stale values survive a failing refresh. */
const cacheStore = new Map()

/** Per-source circuit breaker (spec 15.4/15.5), keyed by the cache-key prefix. */
const sourceState = createSourceState()
const sourceIdOf = (key) => key.split(':')[0]

/**
 * Memoize one upstream read.
 * @param key - cache key (its `prefix:` segment names the upstream source).
 * @param ttl - milliseconds a fresh value stays usable.
 * @param loader - performs the read when the cached value is stale.
 */
async function cached(key, ttl, loader) {
  const sourceId = sourceIdOf(key)
  const now = Date.now()
  const entry = cacheStore.get(key) ?? {}
  cacheStore.set(key, entry)
  if (entry.value !== undefined && now - entry.at < ttl) return entry.value
  if (entry.pending) return entry.value !== undefined ? entry.value : entry.pending
  if (sourceState.isOpen(sourceId, now)) {
    if (entry.value !== undefined) return entry.value
    throw new Error(`upstream ${sourceId} is circuit-open`)
  }
  // Stale-while-revalidate: a slow upstream must not freeze the whole page when
  // we already have a recent snapshot. Refresh in the background and serve it.
  if (entry.value !== undefined) {
    entry.pending = (async () => {
      try {
        const value = await loader()
        entry.value = value
        entry.at = Date.now()
        entry.ttl = ttl
        sourceState.recordSuccess(sourceId)
        return value
      } catch (error) {
        sourceState.recordFailure(sourceId)
        return entry.value
      } finally {
        entry.pending = undefined
      }
    })()
    return entry.value
  }
  entry.pending = (async () => {
    try {
      const value = await loader()
      entry.value = value
      entry.at = Date.now()
      entry.ttl = ttl
      sourceState.recordSuccess(sourceId)
      return value
    } catch (error) {
      sourceState.recordFailure(sourceId)
      if (entry.value !== undefined) return entry.value
      throw error
    } finally {
      entry.pending = undefined
    }
  })()
  return entry.pending
}

/** Current Asia/Shanghai wall clock parts. */
function shanghaiNow() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false,
  }).formatToParts(new Date())
  const pick = type => parts.find(part => part.type === type)?.value ?? ''
  return {
    date: `${pick('year')}${pick('month')}${pick('day')}`,
    clock: `${pick('hour')}:${pick('minute')}`,
    minutes: Number(pick('hour')) * 60 + Number(pick('minute')),
    weekday: pick('weekday'),
  }
}

/** Whether the A-share session is open, closed, or on its lunch break. */
function cnSession() {
  const now = shanghaiNow()
  const tradingDay = !['Sat', 'Sun'].includes(now.weekday)
  if (!tradingDay) return { state: 'closed', label: 'weekend', clock: now.clock }
  if (now.minutes >= 570 && now.minutes < 690) return { state: 'open', label: 'morning', clock: now.clock }
  if (now.minutes >= 690 && now.minutes < 780) return { state: 'break', label: 'lunch', clock: now.clock }
  if (now.minutes >= 780 && now.minutes < 900) return { state: 'open', label: 'afternoon', clock: now.clock }
  return { state: 'closed', label: now.minutes < 570 ? 'pre-open' : 'after-close', clock: now.clock }
}

// ------------------------------------------------------------------ A shares

const INDEX_LIST = [
  ['1.000001', 'SSE'],
  ['0.399001', 'SZSE'],
  ['0.399006', 'ChiNext'],
  ['1.000300', 'HS300'],
  ['1.000688', 'STAR50'],
  ['0.399905', 'CSI500'],
  ['0.399852', 'CSI1000'],
]

/** One Eastmoney list query: returns the raw row array. */
async function emList({ fs, fields, fid = 'f3', order = 1, size = 20, page = 1 }) {
  const url = 'https://push2.eastmoney.com/api/qt/clist/get'
    + `?pn=${page}&pz=${size}&po=${order}&np=1&fltt=2&invt=2&fid=${fid}`
    + `&fs=${encodeURIComponent(fs)}&fields=${fields}`
  const payload = await readJson(url, { headers: EM_HEADERS })
  const diff = payload?.data?.diff
  if (!diff) return []
  return Array.isArray(diff) ? diff : Object.values(diff)
}

/** Index quotes from Sina: a backup when East Money drops the socket. */
const SINA_INDEX = [
  ['sh000001', 'SSE', '上证指数'],
  ['sz399001', 'SZSE', '深证成指'],
  ['sz399006', 'ChiNext', '创业板指'],
  ['sh000300', 'HS300', '沪深300'],
  ['sh000688', 'STAR50', '科创50'],
  ['sh000905', 'CSI500', '中证500'],
  ['sh000852', 'CSI1000', '中证1000'],
]

async function cnIndicesSina() {
  const list = SINA_INDEX.map(([symbol]) => symbol).join(',')
  // Sina serves GB18030; the name field may decode badly, so names come from the table.
  const text = await netRequest(`https://hq.sinajs.cn/list=${list}`, {
    headers: { Referer: 'https://finance.sina.com.cn/', Accept: '*/*' },
    timeout: 9000,
  })
  const rows = new Map()
  for (const line of String(text).split('\n')) {
    const match = line.match(/hq_str_([a-z0-9]+)="([^"]*)"/)
    if (!match) continue
    const fields = match[2].split(',')
    if (fields.length < 10) continue
    rows.set(match[1], fields)
  }
  return SINA_INDEX.flatMap(([symbol, key, name]) => {
    const fields = rows.get(symbol)
    if (!fields) return []
    const prevClose = num(fields[2])
    const price = num(fields[3]) ?? prevClose
    if (!price) return []
    const change = prevClose ? price - prevClose : 0
    return [{
      key,
      code: symbol.slice(2),
      name,
      price,
      pct: prevClose ? Number(((change / prevClose) * 100).toFixed(2)) : 0,
      change: Number(change.toFixed(2)),
      amount: num(fields[9], 0),
      up: null,
      down: null,
      flat: null,
      source: 'sina',
    }]
  })
}

/** Index board plus the intraday trend used by the sparkline. */
async function cnIndices() {
  const secids = INDEX_LIST.map(([id]) => id).join(',')
  const fields = 'f1,f2,f3,f4,f6,f12,f13,f14,f104,f105,f106'
  const url = `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=${fields}&secids=${secids}`
  const payload = await readJson(url, { headers: EM_HEADERS })
  const rows = payload?.data?.diff ?? []
  const byCode = new Map(rows.map(row => [String(row.f12), row]))
  return INDEX_LIST.map(([secid, key]) => {
    const row = byCode.get(secid.split('.')[1])
    if (!row) return null
    return {
      key,
      code: String(row.f12),
      name: row.f14,
      price: num(row.f2),
      pct: num(row.f3, 0),
      change: num(row.f4, 0),
      amount: num(row.f6, 0),
      up: num(row.f104, 0),
      down: num(row.f105, 0),
      flat: num(row.f106, 0),
    }
  }).filter(Boolean)
}

/** Intraday trend points for the headline index, sampled for a sparkline. */
async function cnTrend() {
  const url = 'https://push2.eastmoney.com/api/qt/stock/trends2/get'
    + '?secid=1.000001&fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f53&iscr=0&ndays=1'
  const payload = await readJson(url, { headers: EM_HEADERS })
  const rows = payload?.data?.trends ?? []
  const points = []
  for (const row of rows) {
    const [, price] = String(row).split(',')
    const value = num(price)
    if (value !== null) points.push(value)
  }
  const step = Math.max(1, Math.ceil(points.length / 90))
  return {
    prevClose: num(payload?.data?.preClose),
    points: points.filter((_, index) => index % step === 0),
  }
}

/** Shape one industry/concept board row. */
function shapeBoard(row, kind) {
  return {
    kind,
    code: String(row.f12 ?? ''),
    name: String(row.f14 ?? ''),
    pct: num(row.f3, 0),
    turnover: num(row.f6, 0),
    mainInflow: num(row.f62, 0),
    mainRatio: num(row.f184, null),
    up: num(row.f104, 0),
    down: num(row.f105, 0),
    leader: row.f128
      ? { name: String(row.f128), code: String(row.f140 ?? ''), pct: num(row.f136, 0) }
      : null,
  }
}

const BOARD_FIELDS = 'f2,f3,f6,f12,f14,f62,f104,f105,f128,f136,f140,f141,f184'

/** Industry boards (one page covers the whole industry space). */
async function cnIndustries() {
  const rows = await emList({ fs: 'm:90+t:2', fields: BOARD_FIELDS, fid: 'f3', order: 1, size: 120 })
  return rows.map(row => shapeBoard(row, 'industry'))
}

/** Concept boards: the strongest 60 by move plus the heaviest 40 by inflow. */
async function cnConcepts() {
  const [byMove, byFlow] = await Promise.all([
    emList({ fs: 'm:90+t:3', fields: BOARD_FIELDS, fid: 'f3', order: 1, size: 60 }),
    emList({ fs: 'm:90+t:3', fields: BOARD_FIELDS, fid: 'f62', order: 1, size: 40 }),
  ])
  const merged = new Map()
  for (const row of [...byMove, ...byFlow]) merged.set(String(row.f12), row)
  return [...merged.values()].map(row => shapeBoard(row, 'concept'))
}

const STOCK_FIELDS = 'f2,f3,f6,f8,f10,f12,f13,f14,f20,f62,f100,f184'

/** Shape one individual stock row. */
function shapeStock(row) {
  return {
    code: String(row.f12 ?? ''),
    market: num(row.f13, 1),
    name: String(row.f14 ?? ''),
    price: num(row.f2),
    pct: num(row.f3, 0),
    amount: num(row.f6, 0),
    turnover: num(row.f8, null),
    volRatio: num(row.f10, null),
    marketCap: num(row.f20, 0),
    mainInflow: num(row.f62, 0),
    mainRatio: num(row.f184, null),
    sector: typeof row.f100 === 'string' ? row.f100 : '',
  }
}

/** Keep real, tradable main-board rows: drop ST, suspended, and stale listings. */
function tradable(row) {
  const name = String(row.f14 ?? '')
  if (!name || name.includes('ST') || name.startsWith('N') || name.startsWith('退')) return false
  const price = num(row.f2, 0)
  if (!price || price <= 0) return false
  const pct = num(row.f3, 0)
  return Math.abs(pct) < 45
}

const ALL_A = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23'

/** Leaders: the largest 24h moves and the heaviest main-force inflows. */
async function cnLeaders() {
  const [movers, inflows] = await Promise.all([
    emList({ fs: ALL_A, fields: STOCK_FIELDS, fid: 'f3', order: 1, size: 40 }),
    emList({ fs: ALL_A, fields: STOCK_FIELDS, fid: 'f62', order: 1, size: 30 }),
  ])
  return {
    gainers: movers.filter(tradable).slice(0, 8).map(shapeStock),
    inflows: inflows.filter(tradable).slice(0, 8).map(shapeStock),
  }
}

// Tencent + Sina fallbacks. East Money's push2 cluster drops the socket outright
// from time to time — every push2/push2ex host hangs up while quote.eastmoney.com
// and datacenter-web.eastmoney.com stay reachable. A dead board is worse than a
// slightly different one, so these loaders keep the panel populated.
const TX_HEADERS = { 'User-Agent': UA, Referer: 'https://gu.qq.com/' }
const SINA_RANK_HEADERS = { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' }

/**
 * Tencent sector board. Covers the same space as East Money's board list and
 * carries the leader stock (lzg) and the main-force net inflow (zljlr) directly.
 * Units: turnover and zljlr come back in 万元, so both are scaled to 元.
 */
async function txBoards(kind, boardType, size = 120) {
  const url = 'https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank'
    + `?board_type=${boardType}&sort_type=price&direct=down&offset=0&count=${size}`
  const payload = await readJson(url, { headers: TX_HEADERS })
  const rows = payload?.data?.rank_list ?? []
  return rows.map(row => {
    // zgb is "advancers / listed": 食品饮料 55 涨 of 122 只. Treating the second
    // number as decliners double-counts the market, so derive down = total - up.
    const [up, listed] = String(row.zgb ?? '').split('/').map(value => num(value, 0) ?? 0)
    return {
      kind,
      code: String(row.code ?? ''),
      name: String(row.name ?? ''),
      pct: num(row.zdf, 0) ?? 0,
      turnover: (num(row.turnover, 0) ?? 0) * 1e4,
      mainInflow: (num(row.zljlr, 0) ?? 0) * 1e4,
      mainRatio: null,
      up,
      down: Math.max(0, listed - up),
      leader: row.lzg?.name
        ? { name: String(row.lzg.name), code: String(row.lzg.code ?? ''), pct: num(row.lzg.zdf, 0) ?? 0 }
        : null,
    }
  })
}

/** Shape one Sina quote row (its field names differ from East Money's f-codes). */
function shapeSinaStock(row) {
  const symbol = String(row.symbol ?? '')
  return {
    code: String(row.code ?? symbol.replace(/^[a-z]+/, '')),
    market: symbol.startsWith('sh') ? 1 : 0,
    name: String(row.name ?? ''),
    price: num(row.trade),
    pct: num(row.changepercent, 0) ?? 0,
    amount: num(row.amount, 0) ?? 0,
    turnover: num(row.turnoverratio),
    volRatio: null,
    marketCap: (num(row.mktcap, 0) ?? 0) * 1e4,
    mainInflow: null,
    mainRatio: null,
    sector: '',
  }
}

/** Sina A-share rank by percent — the only free list left that sorts on 涨跌幅. */
async function sinaStockRank(asc, size = 100) {
  const url = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData'
    + `?page=1&num=${size}&sort=changepercent&asc=${asc ? 1 : 0}&node=hs_a&symbol=&_s_r_a=page`
  const payload = await readJson(url, { headers: SINA_RANK_HEADERS })
  const rows = Array.isArray(payload) ? payload : []
  return rows
    .filter(row => {
      const name = String(row.name ?? '')
      const price = num(row.trade, 0) ?? 0
      if (!name || name.includes('ST') || name.startsWith('N') || name.startsWith('退')) return false
      if (!price || price <= 0) return false
      return Math.abs(num(row.changepercent, 0) ?? 0) < 45
    })
    .map(shapeSinaStock)
}

/**
 * Tencent's stock rank cannot sort on main-force flow, but every row carries
 * zljlr. Pulling the 200 heaviest traded names and sorting them locally is a
 * good approximation of the inflow board without another data vendor.
 */
async function txTopInflow(limit = 8) {
  const url = 'https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList'
    + '?board_code=aStock&sort_type=turnover&direct=down&offset=0&count=200'
  const payload = await readJson(url, { headers: TX_HEADERS })
  const rows = payload?.data?.rank_list ?? []
  return rows
    .map(row => ({
      code: String(row.code ?? ''),
      market: String(row.code ?? '').startsWith('sh') ? 1 : 0,
      name: String(row.name ?? ''),
      price: num(row.zxj),
      pct: num(row.zdf, 0) ?? 0,
      amount: (num(row.turnover, 0) ?? 0) * 1e4,
      turnover: num(row.hsl),
      volRatio: num(row.lb),
      marketCap: (num(row.zsz, 0) ?? 0) * 1e8,
      mainInflow: (num(row.zljlr, 0) ?? 0) * 1e4,
      mainRatio: null,
      sector: '',
    }))
    .filter(row => row.name && !row.name.includes('ST'))
    .sort((a, b) => (b.mainInflow ?? 0) - (a.mainInflow ?? 0))
    .slice(0, limit)
}

/** Limit-up / limit-down counts from Sina's percent extremes (ladder needs East Money). */
async function sinaLimitStats() {
  const [up, down] = await Promise.all([sinaStockRank(false, 100), sinaStockRank(true, 100)])
  const limitUp = up.filter(row => (row.pct ?? 0) >= 9.7)
  const limitDown = down.filter(row => (row.pct ?? 0) <= -9.7)
  return {
    date: shanghaiNow().date,
    count: limitUp.length,
    downCount: limitDown.length,
    ladder: [],
    top: limitUp.slice(0, 10).map(row => ({
      code: row.code,
      name: row.name,
      pct: row.pct,
      boards: 1,
      breaks: 0,
      sector: '',
      turnover: row.turnover,
      fund: row.mainInflow ?? 0,
    })),
  }
}

/** Today's limit-up pool, with the consecutive-board ladder. */
async function cnLimitUp() {
  const { date } = shanghaiNow()
  const base = 'https://push2ex.eastmoney.com/getTopic'
  const query = '&ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt&Pageindex=0&pagesize=120&date='
  const [up, down] = await Promise.all([
    readJson(`${base}ZTPool?sort=fbt%3Aasc${query}${date}`, { headers: EM_HEADERS }).catch(() => null),
    readJson(`${base}DTPool?sort=fund%3Aasc${query}${date}`, { headers: EM_HEADERS }).catch(() => null),
  ])
  const pool = up?.data?.pool ?? []
  const ladder = new Map()
  for (const row of pool) {
    const boards = num(row.lbc, 1) ?? 1
    ladder.set(boards, (ladder.get(boards) ?? 0) + 1)
  }
  return {
    date: String(up?.data?.qdate ?? date),
    count: num(up?.data?.tc, pool.length) ?? pool.length,
    downCount: num(down?.data?.tc, (down?.data?.pool ?? []).length) ?? 0,
    ladder: [...ladder.entries()].sort((a, b) => b[0] - a[0]).map(([boards, count]) => ({ boards, count })),
    top: pool.slice(0, 10).map(row => ({
      code: String(row.c ?? ''),
      name: String(row.n ?? ''),
      pct: num(row.zdp, 0),
      boards: num(row.lbc, 1) ?? 1,
      breaks: num(row.zbc, 0) ?? 0,
      sector: String(row.hybk ?? ''),
      turnover: num(row.hs, null),
      fund: num(row.fund, 0),
    })),
  }
}

/** Median of a numeric array. */
function median(values) {
  const sorted = values.filter(value => Number.isFinite(value)).sort((a, b) => a - b)
  if (!sorted.length) return 0
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** Clamp a value into a range. */
function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value))
}

/** Build the whole A-share payload. */
async function cnSnapshot() {
  // East Money sockets drop often; a missing slice should degrade the panel, not
  // fail the whole snapshot. Each loader keeps its last good value via cached(),
  // and falls back to an empty shape on a cold failure.
  const settled = await Promise.allSettled([
    cached('cn.indices', 15000, cnIndices),
    cached('cn.trend', 60000, cnTrend),
    cached('cn.industries', 20000, cnIndustries),
    cached('cn.concepts', 20000, cnConcepts),
    cached('cn.leaders', 20000, cnLeaders),
    cached('cn.pool', 60000, cnLimitUp),
  ])
  const pick = (index, fallback) => (settled[index].status === 'fulfilled' && settled[index].value != null
    ? settled[index].value
    : fallback)
  let indices = pick(0, [])
  if (!indices.length) {
    try {
      indices = await cnIndicesSina()
    } catch {
      indices = []
    }
  }
  const trend = pick(1, { prevClose: 0, points: [] })
  let industries = pick(2, [])
  let concepts = pick(3, [])
  let leaders = pick(4, { gainers: [], inflows: [] })
  let pool = pick(5, { date: null, count: 0, downCount: 0, ladder: [], top: [] })
  const degraded = settled.filter(item => item.status === 'rejected').length

  // East Money returns an empty board instead of an error when push2 hangs up,
  // so fill each empty slice from the Tencent / Sina fallbacks.
  const missing = [!industries.length, !concepts.length, !leaders.gainers.length || !leaders.inflows.length, !pool.count]
  const filled = []
  if (missing[0]) {
    industries = await cached('cn.industries.tx', 20000, () => txBoards('industry', 'hy')).catch(() => [])
    if (industries.length) filled.push('industries')
  }
  if (missing[1]) {
    concepts = await cached('cn.concepts.tx', 20000, () => txBoards('concept', 'gn', 90)).catch(() => [])
    if (concepts.length) filled.push('concepts')
  }
  if (missing[2]) {
    const [gainers, inflows] = await Promise.all([
      leaders.gainers.length ? leaders.gainers : cached('cn.gainers.sina', 20000, () => sinaStockRank(false, 100)).catch(() => []),
      leaders.inflows.length ? leaders.inflows : cached('cn.inflows.tx', 20000, () => txTopInflow(8)).catch(() => []),
    ])
    leaders = { gainers: gainers.slice(0, 8), inflows: inflows.slice(0, 8) }
    if (leaders.gainers.length || leaders.inflows.length) filled.push('leaders')
  }
  if (missing[3]) {
    const stats = await cached('cn.pool.sina', 60000, sinaLimitStats).catch(() => null)
    if (stats && stats.count) {
      pool = stats
      filled.push('pool')
    }
  }
  const fallback = filled

  const breadth = indices.reduce((acc, index) => {
    if (index.key === 'SSE' || index.key === 'SZSE') {
      acc.up += index.up ?? 0
      acc.down += index.down ?? 0
      acc.flat += index.flat ?? 0
    }
    return acc
  }, { up: 0, down: 0, flat: 0 })
  // The Sina index fallback carries no advance/decline counts. Every stock sits
  // in exactly one industry board, so the industry rows' up/down add up to the
  // whole market — a real number instead of a misleading 0%.
  if (!breadth.up && !breadth.down && industries.length) {
    for (const board of industries) {
      breadth.up += board.up ?? 0
      breadth.down += board.down ?? 0
    }
    if (breadth.up || breadth.down) breadth.source = 'boards'
  }
  const total = breadth.up + breadth.down + breadth.flat
  const ratio = total ? breadth.up / total : 0
  const breadthKnown = total > 0

  const ranked = [...industries].sort((a, b) => b.pct - a.pct)
  const byFlow = [...industries].sort((a, b) => b.mainInflow - a.mainInflow)
  const inflowTotal = industries.reduce((sum, board) => sum + (board.mainInflow ?? 0), 0)
  const inflowPositive = industries.filter(board => (board.mainInflow ?? 0) > 0).length
  const avgIndexPct = indices.reduce((sum, index) => sum + index.pct, 0) / Math.max(1, indices.length)
  const indexByKey = new Map(indices.map(index => [index.key, index]))
  const hs300 = indexByKey.get('HS300')
  const csi1000 = indexByKey.get('CSI1000')

  const biasScore = clamp(
    (ratio - 0.5) * 120 * (breadthKnown ? 1 : 0)
      + avgIndexPct * 7
      + clamp((pool.count - pool.downCount * 2) / 4, -20, 20),
    -100,
    100,
  )

  const signals = []
  signals.push({ id: 'breadth', tone: ratio < 0.35 ? 'bear' : ratio > 0.6 ? 'bull' : 'neutral', value: Math.round(ratio * 1000) / 10, data: { up: breadth.up, down: breadth.down, flat: breadth.flat } })
  signals.push({ id: 'indexMove', tone: avgIndexPct < -1 ? 'bear' : avgIndexPct > 1 ? 'bull' : 'neutral', value: Math.round(avgIndexPct * 100) / 100, data: { sse: indexByKey.get('SSE')?.pct ?? 0, chinext: indexByKey.get('ChiNext')?.pct ?? 0 } })
  signals.push({ id: 'limitPool', tone: pool.count <= pool.downCount ? 'bear' : pool.count > pool.downCount * 4 ? 'bull' : 'neutral', value: pool.count, data: { up: pool.count, down: pool.downCount } })
  if (ranked.length) {
    signals.push({ id: 'sectorRotation', tone: ranked[0].pct > 2 ? 'bull' : 'neutral', value: Math.round(ranked[0].pct * 100) / 100, data: { lead: ranked.slice(0, 3).map(board => ({ name: board.name, pct: board.pct })), lag: ranked.slice(-3).map(board => ({ name: board.name, pct: board.pct })) } })
    signals.push({ id: 'mainFlow', tone: inflowTotal < 0 ? 'bear' : 'bull', value: Math.round(inflowTotal / 1e8), data: { total: Math.round(inflowTotal / 1e8), positive: inflowPositive, count: industries.length } })
  }
  if (hs300 && csi1000) {
    const spread = (hs300.pct ?? 0) - (csi1000.pct ?? 0)
    signals.push({ id: 'style', tone: 'neutral', value: Math.round(spread * 100) / 100, data: { large: hs300.pct ?? 0, small: csi1000.pct ?? 0 } })
  }
  if (leaders.gainers.length) {
    const top = leaders.gainers[0]
    signals.push({ id: 'leaderPulse', tone: top.pct > 6 ? 'bull' : 'neutral', value: top.pct, data: { name: top.name, pct: top.pct, sector: top.sector } })
  }

  return {
    ts: Date.now(),
    session: cnSession(),
    indices,
    trend,
    breadth: { ...breadth, ratio: Math.round(ratio * 1000) / 10 },
    boards: {
      industries: ranked,
      concepts: [...concepts].sort((a, b) => b.pct - a.pct),
      flowIn: byFlow.slice(0, 8),
      flowOut: byFlow.slice(-8).reverse(),
      mainInflowTotal: Math.round(inflowTotal),
      mainInflowPositive: inflowPositive,
      medianPct: industries.length ? Math.round(median(industries.map(board => board.pct)) * 100) / 100 : 0,
    },
    leaders,
    pool,
    bias: {
      score: Math.round(biasScore),
      tone: biasScore < -35 ? 'bear' : biasScore > 35 ? 'bull' : 'neutral',
    },
    signals,
    degraded,
    fallback,
  }
}

// -------------------------------------------------------------------- crypto

const MAJORS = ['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT']
const STABLE_BASES = new Set(['USDT', 'USDC', 'FDUSD', 'TUSD', 'DAI', 'USDP', 'BUSD', 'EUR', 'GBP', 'AEUR', 'USDE', 'USD1', 'XUSD', 'USDD', 'PYUSD', 'RLUSD', 'BFUSD', 'FRAX', 'EURC'])
// Wrapped / staked twins quote the same asset at the same price: they only double-count.
const WRAPPED_BASES = new Set(['WBTC', 'WBETH', 'WBNB', 'WSTETH', 'STETH', 'RETH', 'CBETH', 'BETH', 'WETH'])
// Tokenised equities that trade on the same spot books but are not a coin market.
const TOKENIZED_BASES = new Set(['NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'GOOGL', 'META', 'SPY', 'QQQ', 'COIN', 'MSTR', 'AMD', 'PLTR', 'HOOD', 'CRCL', 'SPCX'])
// Leveraged-ETF wrappers (SOXLB = 3x semis bull, SOXSB = its bear twin) look like
// coins on the tape but move on the underlying index, so they poison a movers board.
const EXOTIC_BASES = new Set(['SOXLB', 'SOXSB', 'SOXL', 'SOXS', 'TQQQ', 'SQQQ', 'SPXL', 'SPXS', 'TSLL', 'TSLQ', 'CONL', 'MSTX', 'MSTU', 'NVDL', 'NVDS', 'GGLL', 'AMDL'])
// 3x/5x leveraged tokens (BTC3L, ETH5S…) and the older UP/DOWN/BULL/BEAR series.
const LEVERAGED = /(?:UP|DOWN|BULL|BEAR|[2-5]L|[2-5]S)USDT$/

/** True when a spot pair is a real, single, non-synthetic coin market. */
function isCleanPair(base) {
  if (STABLE_BASES.has(base) || WRAPPED_BASES.has(base) || TOKENIZED_BASES.has(base) || EXOTIC_BASES.has(base)) return false
  if (/^(?:[A-Z]+[2-5][LS])$/.test(base)) return false
  return true
}

/** Shape one Binance 24h ticker. */
function shapeTicker(row) {
  return {
    symbol: row.symbol,
    base: row.symbol.replace(/USDT$/, ''),
    price: num(row.lastPrice, 0),
    pct: num(row.priceChangePercent, 0),
    quoteVolume: num(row.quoteVolume, 0),
    high: num(row.highPrice, 0),
    low: num(row.lowPrice, 0),
  }
}

/** Every USDT spot pair with enough turnover to matter, plus the majors. */
const CRYPTO_BOARD_SYMBOLS = [
  'BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT','DOGEUSDT','ADAUSDT','AVAXUSDT','LINKUSDT','DOTUSDT',
  'TRXUSDT','TONUSDT','SHIBUSDT','LTCUSDT','BCHUSDT','UNIUSDT','ATOMUSDT','ETCUSDT','FILUSDT','APTUSDT',
  'ARBUSDT','OPUSDT','SUIUSDT','NEARUSDT','INJUSDT','SEIUSDT','TIAUSDT','PEPEUSDT','WIFUSDT','ORDIUSDT',
  'AAVEUSDT','MKRUSDT','RUNEUSDT','FETUSDT','RENDERUSDT','JUPUSDT','PYTHUSDT','STRKUSDT','WUSDT','ENAUSDT',
]

async function cryptoBoard() {
  const symbols = encodeURIComponent(JSON.stringify(CRYPTO_BOARD_SYMBOLS))
  const rows = await readJson(`https://data-api.binance.vision/api/v3/ticker/24hr?symbols=${symbols}`, { timeout: 8000 })
  const tickers = []
  for (const row of rows) {
    const symbol = String(row.symbol ?? '')
    if (!symbol.endsWith('USDT')) continue
    const base = symbol.slice(0, -4)
    if (LEVERAGED.test(symbol) || !isCleanPair(base)) continue
    const quoteVolume = num(row.quoteVolume, 0) ?? 0
    if (quoteVolume < 5e6) continue
    tickers.push(shapeTicker(row))
  }
  const majors = MAJORS.map(symbol => tickers.find(ticker => ticker.symbol === symbol)).filter(Boolean)
  // Movers come from liquid pairs only: a $20M-turnover pair cannot print +250%
  // unless something real happened, so the leader board stays readable.
  const liquid = tickers.filter(ticker => ticker.quoteVolume >= 2e7 && Math.abs(ticker.pct) <= 45)
  const byPct = [...liquid].sort((a, b) => b.pct - a.pct)
  const byVolume = [...tickers].sort((a, b) => b.quoteVolume - a.quoteVolume)
  const up = tickers.filter(ticker => ticker.pct > 0).length
  return {
    tickers,
    majors,
    // A rising tape has fewer than eight real losers; padding the board with the
    // smallest gainers reads like a bug, so each side filters on sign first.
    gainers: byPct.filter(ticker => ticker.pct > 0).slice(0, 8),
    losers: byPct.filter(ticker => ticker.pct < 0).slice(-8).reverse(),
    volume: byVolume.slice(0, 8),
    upRatio: tickers.length ? up / tickers.length : 0,
    medianPct: Math.round(median(tickers.map(ticker => ticker.pct)) * 100) / 100,
    totalVolume: tickers.reduce((sum, ticker) => sum + ticker.quoteVolume, 0),
    universe: tickers.length,
  }
}

/**
 * Top coins by market cap — the leader board a trader actually recognises, and
 * the only list where "龙头" means something. Coinlore supplies caps that the
 * exchange books do not expose at all.
 */
async function cryptoTop(limit = 20) {
  const rows = await withRetry(
    () => readJson(`https://api.coinlore.net/api/tickers/?start=0&limit=40`, { timeout: 14000 }),
    2,
    600,
  )
  const list = Array.isArray(rows?.data) ? rows.data : []
  if (!list.length) throw new Error('coinlore: empty tickers')
  // Staked / wrapped twins (STETH, WBTC, WETH…) quote the same asset twice and
  // would push real leaders off a 20-row board.
  const clean = list.filter(row => isCleanPair(String(row.symbol ?? '').toUpperCase()))
  const total = clean.reduce((sum, row) => sum + (num(row.market_cap_usd, 0) ?? 0), 0) || 1
  return clean.slice(0, limit).map(row => {
    const mcap = num(row.market_cap_usd, 0) ?? 0
    return {
      rank: num(row.rank, 0) ?? 0,
      symbol: String(row.symbol ?? '').toUpperCase(),
      name: String(row.name ?? ''),
      price: num(row.price_usd, 0),
      pct: num(row.percent_change_24h, 0),
      mcap,
      share: mcap / total,
    }
  })
}

/** Retry a flaky public endpoint a couple of times before giving up. */
async function withRetry(run, attempts = 2, delay = 400) {
  let lastError
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await run()
    } catch (error) {
      lastError = error
      if (attempt < attempts - 1) await new Promise(resolve => setTimeout(resolve, delay * (attempt + 1)))
    }
  }
  throw lastError
}

/**
 * Global market cap and dominance. CoinGecko is the nicer payload but is
 * unreachable from networks where only the market-data hosts resolve, so
 * coinlore is the primary source and CoinGecko the fallback.
 */
async function cryptoGlobal() {
  try {
    const rows = await withRetry(() => readJson('https://api.coinlore.net/api/global/', { timeout: 10000 }), 2, 500)
    const row = Array.isArray(rows) ? rows[0] : null
    if (!row) throw new Error('coinlore: empty payload')
    return {
      totalMarketCap: num(row.total_mcap, 0),
      totalVolume: num(row.total_volume, 0),
      mcapChange24h: num(row.mcap_change, 0),
      btcDominance: num(row.btc_d, 0),
      ethDominance: num(row.eth_d, 0),
      activeCryptos: num(row.coins_count, 0),
      source: 'coinlore',
    }
  } catch (primaryError) {
    const payload = await withRetry(() => readJson('https://api.coingecko.com/api/v3/global', { timeout: 10000 }), 2, 600)
    const data = payload?.data
    if (!data) throw primaryError
    return {
      totalMarketCap: num(data.total_market_cap?.usd, 0),
      totalVolume: num(data.total_volume?.usd, 0),
      mcapChange24h: num(data.market_cap_change_percentage_24h_usd, 0),
      btcDominance: num(data.market_cap_percentage?.btc, 0),
      ethDominance: num(data.market_cap_percentage?.eth, 0),
      activeCryptos: num(data.active_cryptocurrencies, 0),
      source: 'coingecko',
    }
  }
}

/** Fear & Greed index. */
async function cryptoFearGreed() {
  const payload = await readJson('https://api.alternative.me/fng/?limit=8', { timeout: 12000 })
  const rows = payload?.data ?? []
  const latest = rows[0]
  if (!latest) throw new Error('fng: empty payload')
  return {
    value: num(latest.value, 50),
    label: String(latest.value_classification ?? ''),
    history: rows.map(row => num(row.value, 50)).reverse(),
  }
}

/** Stablecoin supply, the closest public proxy for dry powder entering crypto. */
async function cryptoStables() {
  const payload = await readJson('https://stablecoins.llama.fi/stablecoins?includePrices=true', { timeout: 20000 })
  const assets = payload?.peggedAssets ?? []
  let total = 0
  let prevWeek = 0
  const bySymbol = []
  for (const asset of assets) {
    if (asset.pegType !== 'peggedUSD') continue
    const circulating = num(asset.circulating?.peggedUSD, 0) ?? 0
    const prev = num(asset.circulatingPrevWeek?.peggedUSD, 0) ?? 0
    total += circulating
    prevWeek += prev
    bySymbol.push({ symbol: String(asset.symbol ?? ''), name: String(asset.name ?? ''), supply: circulating, week: prev ? circulating - prev : 0 })
  }
  bySymbol.sort((a, b) => b.supply - a.supply)
  return {
    total,
    weekChange: prevWeek ? total - prevWeek : 0,
    weekChangePct: prevWeek ? ((total - prevWeek) / prevWeek) * 100 : 0,
    top: bySymbol.slice(0, 5),
  }
}

/** Total DeFi TVL and the biggest chains, from DefiLlama. */
async function cryptoChains() {
  const rows = await readJson('https://api.llama.fi/v2/chains', { timeout: 20000 })
  const total = rows.reduce((sum, row) => sum + (num(row.tvl, 0) ?? 0), 0)
  const sorted = [...rows].sort((a, b) => (num(b.tvl, 0) ?? 0) - (num(a.tvl, 0) ?? 0))
  return {
    total,
    top: sorted.slice(0, 6).map(row => ({ name: String(row.name ?? ''), tvl: num(row.tvl, 0) ?? 0 })),
  }
}

/** Candles for one symbol and interval. */
async function cryptoKlines(symbol, interval, limit) {
  const safeSymbol = /^[A-Z0-9]{4,20}$/.test(symbol) ? symbol : 'BTCUSDT'
  const safeInterval = ['15m', '1h', '4h', '1d', '1w'].includes(interval) ? interval : '1h'
  const safeLimit = clamp(Number(limit) || 120, 20, 400)
  const url = `https://data-api.binance.vision/api/v3/klines?symbol=${safeSymbol}&interval=${safeInterval}&limit=${safeLimit}`
  const rows = await readJson(url, { timeout: 12000 })
  return {
    symbol: safeSymbol,
    interval: safeInterval,
    candles: rows.map(row => [
      Number(row[0]), Number(row[1]), Number(row[2]), Number(row[3]), Number(row[4]), Number(row[5]),
    ]),
  }
}

/** Build the whole crypto payload. */
export async function cryptoSnapshot() {
  // Optional panels must never hold the board hostage: a slow Coinlore/DefiLlama
  // request used to make /crypto take 20s and surface as a client timeout.
  const optional = promise => Promise.race([
    promise.catch(() => null),
    new Promise(resolve => setTimeout(() => resolve(null), 5000)),
  ])
  const [board, global, fear, stables, chains, top] = await Promise.all([
    cached('crypto.board', 15000, cryptoBoard),
    optional(cached('crypto.global', 120000, cryptoGlobal)),
    optional(cached('crypto.fear', 600000, cryptoFearGreed)),
    optional(cached('crypto.stables', 900000, cryptoStables)),
    optional(cached('crypto.chains', 900000, cryptoChains)),
    optional(cached('crypto.top', 600000, cryptoTop)),
  ])

  const [btc, eth] = MAJORS.map(symbol => board.tickers.find(ticker => ticker.symbol === symbol) ?? null)
  const altPct = median(board.tickers.filter(ticker => !['BTCUSDT', 'ETHUSDT'].includes(ticker.symbol)).map(ticker => ticker.pct))
  const btcPct = btc?.pct ?? 0
  const biasScore = clamp(
    btcPct * 4
      + (board.upRatio - 0.5) * 100
      + ((fear?.value ?? 50) - 50) * 0.6,
    -100,
    100,
  )

  const signals = []
  signals.push({ id: 'cryptoBreadth', tone: board.upRatio < 0.35 ? 'bear' : board.upRatio > 0.6 ? 'bull' : 'neutral', value: Math.round(board.upRatio * 1000) / 10, data: { upRatio: Math.round(board.upRatio * 1000) / 10, medianPct: board.medianPct, universe: board.universe } })
  signals.push({ id: 'btcLead', tone: btcPct < -1 ? 'bear' : btcPct > 1 ? 'bull' : 'neutral', value: btcPct, data: { btc: btcPct, alt: Math.round(altPct * 100) / 100 } })
  if (fear) signals.push({ id: 'sentiment', tone: fear.value < 25 ? 'warn' : fear.value > 70 ? 'bull' : 'neutral', value: fear.value, data: { value: fear.value, label: fear.label } })
  if (stables) signals.push({ id: 'stableSupply', tone: stables.weekChange < 0 ? 'bear' : 'bull', value: Math.round(stables.weekChange / 1e6), data: { total: Math.round(stables.total / 1e9), week: Math.round(stables.weekChange / 1e9 * 10) / 10 } })
  if (global) signals.push({ id: 'dominance', tone: 'neutral', value: Math.round(global.btcDominance * 10) / 10, data: { btc: Math.round(global.btcDominance * 10) / 10, eth: Math.round(global.ethDominance * 10) / 10, mcapChange: Math.round((global.mcapChange24h ?? 0) * 100) / 100 } })

  return {
    ts: Date.now(),
    majors: board.majors,
    top,
    gainers: board.gainers,
    losers: board.losers,
    volume: board.volume,
    breadth: { upRatio: Math.round(board.upRatio * 1000) / 10, medianPct: board.medianPct, universe: board.universe, totalVolume: board.totalVolume },
    global,
    fear,
    stables,
    chains,
    bias: {
      score: Math.round(biasScore),
      tone: biasScore < -35 ? 'bear' : biasScore > 35 ? 'bull' : 'neutral',
    },
    signals,
  }
}

// --------------------------------------------------------------------- routes

/** Send a JSON response. */
function json(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  })
  res.end(text)
}

/** Register the read-only data routes. */
function registerRoutes(ctx) {
  const disposers = []

  /**
   * Local capability / entitlement contract (spec 24.1 + 28.2). A pure market
   * board: public market data only, no account, no trading, no commercial gating.
   */
  const CAPABILITIES = {
    product: 'market-radar',
    edition: 'community',
    schema: 'd01.capability.v1',
    features: {
      a_share_market: true,
      crypto_market: true,
      macro: true,
      equity: true,
      self_update: true,
      live_trading: false,
      account_access: false,
      paid_credits: false,
      public_market: false,
      executable_market_strategy: false,
      referral_rewards: false,
    },
  }

  /** One JSON endpoint that warms its cache instead of failing on first error. */
  const endpoint = (suffix, load, method = 'GET') => disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: `${BASE}/${suffix}`,
    ...(suffix.startsWith('update') ? {} : { auth: 'anonymous' }),
    handler: async (req, res) => {
      if (suffix.startsWith('update') && ['same-site', 'cross-site'].includes(req.headers?.['sec-fetch-site'])) {
        json(res, 403, { error: 'origin denied' })
        return
      }
      if ((req.method ?? 'GET') !== method) {
        json(res, 405, { error: 'method not allowed' })
        return
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      // 查询串进缓存名：klines?key=BTC 与 klines?key=NOPE 是两份数据，不能互相顶替。
      const cacheKey = method === 'GET' ? `${suffix}${url.search}` : null
      // Serve a recent last-good snapshot immediately and refresh behind it.
      // A blocked upstream otherwise turns a 1-minute-old cache into a 25s wait / 502.
      if (cacheKey) {
        const last = await readLastGood(cacheKey)
        if (last && Date.now() - last.at < 10 * 60 * 1000) {
          json(res, 200, {
            ...last.value,
            stale: { at: last.at, ageMs: Date.now() - last.at, reason: 'cache-hit' },
          })
          if (!refreshing.has(cacheKey)) {
            refreshing.set(cacheKey, (async () => {
              try {
                const fresh = await load(url)
                await writeLastGood(cacheKey, fresh)
              } catch { /* keep serving the cached snapshot */ } finally {
                refreshing.delete(cacheKey)
              }
            })())
          }
          return
        }
      }
      try {
        const payload = await load(url)
        if (cacheKey) void writeLastGood(cacheKey, payload)
        json(res, 200, payload)
      } catch (error) {
        ctx.logger?.warn?.(`[market-radar] ${suffix} failed: ${error?.message ?? error}`)
        const last = cacheKey ? await readLastGood(cacheKey) : null
        if (last) {
          json(res, 200, {
            ...last.value,
            stale: { at: last.at, ageMs: Date.now() - last.at, error: String(error?.message ?? error) },
          })
          return
        }
        json(res, 502, { error: String(error?.message ?? error) })
      }
    },
  }))

  endpoint('cn', () => cached('cn.snapshot', 1, cnSnapshot))
  endpoint('crypto', () => cached('crypto.snapshot', 1, cryptoSnapshot))
  endpoint('equity', () => cached('equity.snapshot', 5000, equitySnapshot))
  // 宏观层：全球指数/商品来自新浪，事件日历来自 ForexFactory，
  // 广度与币圈情绪借道已经算好的 equity / crypto 快照，避免重复抓取。
  endpoint('macro', () => cached('macro.snapshot', 60000, async () => {
    const [equity, crypto] = await Promise.all([
      cached('equity.snapshot', 5000, equitySnapshot).catch(() => null),
      cached('crypto.snapshot', 5000, cryptoSnapshot).catch(() => null),
    ])
    return macroSnapshot({
      breadth: equity?.breadth ?? null,
      sectors: equity?.sectors ?? [],
      crypto: crypto ? { upRatio: crypto.breadth?.upRatio ?? null, fear: crypto.fear?.value ?? null } : null,
    })
  }))
  endpoint('equity/klines', (url) => {
    const key = url.searchParams.get('key') ?? 'NVDA'
    const interval = url.searchParams.get('interval') ?? '1h'
    const limit = url.searchParams.get('limit') ?? '160'
    return cached(`equity.klines.${key}.${interval}.${limit}`, 30000, () => equityKlines(key, interval, Number(limit)))
  })
  endpoint('equity/forecast', (url) => {
    const key = url.searchParams.get('key') ?? 'NVDA'
    const interval = url.searchParams.get('interval') ?? '1h'
    return cached(`equity.forecast.${key}.${interval}`, 30000, () => equityForecast(key, interval))
  })
  endpoint('klines', (url) => {
    const symbol = url.searchParams.get('symbol') ?? 'BTCUSDT'
    const interval = url.searchParams.get('interval') ?? '1h'
    const limit = url.searchParams.get('limit') ?? '120'
    return cached(`klines.${symbol}.${interval}.${limit}`, 20000, () => cryptoKlines(symbol, interval, limit))
  })
  // ---- version and self-update -------------------------------------------
  // The panel shows the installed version and, when the published one is
  // newer, offers one click that hands the update to the running plugin
  // manager — the same path the plugin manager UI takes, so a panel update and
  // a manual update cannot drift apart.
  endpoint('update', async (url) => ({
    ...(await versionState({ force: url?.searchParams?.get('force') === '1' })),
    install: await installState(ctx),
    last: lastUpdate,
  }))

  endpoint('update/apply', async () => {
    const manager = pluginManagerOf(ctx)
    if (manager === undefined) return { ok: false, error: 'no-plugin-manager' }
    const state = await versionState()
    if (state.error) return { ok: false, error: state.error }
    if (state.current === null) return { ok: false, error: 'no-installed-version' }
    if (!state.behind) return { ok: true, started: false, reason: 'up-to-date' }
    const install = await installState(ctx)
    if (!install.updatable) return { ok: false, error: install.reason ?? 'not-updatable', install }
    const spec = `git+${REPO}.git#${state.commit}`
    const previous = install.source ?? null
    lastUpdate = { at: Date.now(), state: 'running', from: state.current, to: state.latest, commit: state.commit }
    // Reinstalling the bundle disposes this plugin, so the response must not
    // wait for the update: the caller polls `update` until the version moves.
    void Promise.resolve()
      .then(async () => {
        const settled = (application, error) => {
          lastUpdate = {
            ...lastUpdate,
            state: application === 'failed' || application === 'cancelled' ? 'failed' : 'done',
            application,
            error: application === 'failed' || application === 'cancelled' ? error ?? 'update failed' : null,
            at: Date.now(),
          }
        }
        let result
        try {
          result = await manager.updateBundle(BUNDLE, state.latest, { spec })
        } catch (error) {
          settled('failed', String(error?.message ?? error).slice(0, 300))
          return
        }
        const application = result?.result?.application ?? 'unknown'
        const diagnostic = String(result?.result?.error?.diagnostic ?? '')
        // DSH only replaces a registry copy or a Git copy pinned to a full commit. An install from a
        // branch (`github:owner/repo`, which is what pasting the repository URL produces) is refused
        // here, so run the same remove → install → restore sequence by hand: the first in-panel update
        // also pins the install, and every later update takes the fast path above.
        const unpinned = result?.step === 'check' && /neither from a registry under its own name nor from a Git commit/i.test(diagnostic)
        if (!unpinned) {
          settled(application, diagnostic)
          return
        }
        const removed = await manager.removeBundle(BUNDLE).catch(error => ({ application: 'failed', error }))
        if (removed?.application === 'failed' || removed?.application === 'cancelled') {
          settled('failed', String(removed?.error?.diagnostic ?? removed?.error?.message ?? 'remove failed'))
          return
        }
        const installed = await manager.installBundle(spec, { enabled: true }).catch(error => ({ application: 'failed', error }))
        if (installed?.application === 'failed' || installed?.application === 'cancelled') {
          if (previous !== null) await manager.installBundle(previous, { enabled: true }).catch(() => null)
          settled('failed', String(installed?.error?.diagnostic ?? installed?.error?.message ?? 'install failed'))
          return
        }
        settled(installed?.application ?? 'applied', null)
      })
      .catch(error => {
        lastUpdate = { ...lastUpdate, state: 'failed', error: String(error?.message ?? error).slice(0, 300), at: Date.now() }
      })
    return { ok: true, started: true, from: state.current, to: state.latest, commit: state.commit }
  }, 'POST')

  endpoint('health', () => Promise.resolve({
    ok: true,
    build: 'r6-macro',
    session: cnSession(),
    proxy: proxyInfo(),
    cached: [
      ...cacheStore.entries().map(([key, entry]) => ({ key, ageMs: entry.at ? Date.now() - entry.at : null })),
      ...netCacheKeys(),
    ],
    sources: [...cacheStore.entries()].map(([key, entry]) => ({
      key,
      ageMs: entry.at ? Date.now() - entry.at : null,
      ttlMs: entry.ttl ?? null,
      state: entry.value === undefined ? 'unavailable'
        : entry.ttl && entry.at && Date.now() - entry.at > entry.ttl ? 'stale' : 'fresh',
    })),
    breakers: sourceState.snapshot(),
  }))

  endpoint('capabilities', () => Promise.resolve(CAPABILITIES))

  // ---- quant engine -------------------------------------------------------
  // The trading engine now lives in the D-01 量化 plugin (@local/d01-quant).
  // /quant/* routes were removed here so this plugin stays a pure market board.

  return () => { for (const dispose of disposers) dispose() }
}

/**
 * Host plugin entry.
 * @param ctx - the Host context.
 */
export function apply(ctx) {
  ctx.effect(() => registerRoutes(ctx), 'market-radar: data routes')
}
