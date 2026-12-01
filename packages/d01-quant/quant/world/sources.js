// 全球资产目录与行情抓取。东财公网接口，无需 Key；失败时返回空值，
// 由上层标成“未知”，绝不补假价格。
import { emJson } from '../../net.js'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const TTL = 30_000
const state = { at: 0, value: null, pending: null }

// 只放已经人工验证过 secid 的标的；新增前先用 stock/get 验一次。
export const CATALOG = [
  // 美洲
  { key: 'SPX', secid: '100.SPX', name: '标普500', region: '美洲', group: '指数', weight: 4 },
  { key: 'NDX', secid: '100.NDX', name: '纳斯达克100', region: '美洲', group: '指数', weight: 4 },
  { key: 'DJIA', secid: '100.DJIA', name: '道琼斯', region: '美洲', group: '指数', weight: 3 },
  { key: 'TSX', secid: '100.TSX', name: '加拿大TSX', region: '美洲', group: '指数', weight: 2 },
  // 欧洲
  { key: 'GDAXI', secid: '100.GDAXI', name: '德国DAX', region: '欧洲', group: '指数', weight: 3 },
  { key: 'FTSE', secid: '100.FTSE', name: '英国富时100', region: '欧洲', group: '指数', weight: 3 },
  { key: 'SX5E', secid: '100.SX5E', name: '欧洲斯托克50', region: '欧洲', group: '指数', weight: 3 },
  // 亚太
  { key: 'HSI', secid: '100.HSI', name: '恒生指数', region: '亚太', group: '指数', weight: 3 },
  { key: 'N225', secid: '100.N225', name: '日经225', region: '亚太', group: '指数', weight: 3 },
  { key: 'KS11', secid: '100.KS11', name: '韩国KOSPI', region: '亚太', group: '指数', weight: 2 },
  { key: 'AS51', secid: '100.AS51', name: '澳洲ASX200', region: '亚太', group: '指数', weight: 2 },
  // 中国
  { key: 'SHCOMP', secid: '1.000001', name: '上证指数', region: '中国', group: '指数', weight: 4 },
  { key: 'SZSE', secid: '0.399001', name: '深证成指', region: '中国', group: '指数', weight: 3 },
  { key: 'CSI300', secid: '1.000300', name: '沪深300', region: '中国', group: '指数', weight: 4 },
  { key: 'CSI500', secid: '1.000905', name: '中证500', region: '中国', group: '指数', weight: 2 },
  // 美股行业 ETF（107 前缀）
  { key: 'XLK', secid: '107.XLK', name: '科技', region: '行业', group: '美股行业', weight: 3 },
  { key: 'XLF', secid: '107.XLF', name: '金融', region: '行业', group: '美股行业', weight: 3 },
  { key: 'XLE', secid: '107.XLE', name: '能源', region: '行业', group: '美股行业', weight: 2 },
  { key: 'XLV', secid: '107.XLV', name: '医疗', region: '行业', group: '美股行业', weight: 2 },
  { key: 'XLY', secid: '107.XLY', name: '可选消费', region: '行业', group: '美股行业', weight: 2 },
  { key: 'XLP', secid: '107.XLP', name: '必需消费', region: '行业', group: '美股行业', weight: 2 },
  { key: 'XLI', secid: '107.XLI', name: '工业', region: '行业', group: '美股行业', weight: 2 },
  { key: 'XLB', secid: '107.XLB', name: '材料', region: '行业', group: '美股行业', weight: 2 },
  { key: 'XLU', secid: '107.XLU', name: '公用事业', region: '行业', group: '美股行业', weight: 1 },
  { key: 'XLRE', secid: '107.XLRE', name: '地产', region: '行业', group: '美股行业', weight: 1 },
  { key: 'XLC', secid: '107.XLC', name: '通信', region: '行业', group: '美股行业', weight: 2 },
  // 跨市场/避险
  { key: 'EEM', secid: '107.EEM', name: '新兴市场ETF', region: '跨市场', group: 'ETF', weight: 2 },
  { key: 'FXI', secid: '107.FXI', name: '中国大盘ETF', region: '跨市场', group: 'ETF', weight: 2 },
  { key: 'EWJ', secid: '107.EWJ', name: '日本ETF', region: '跨市场', group: 'ETF', weight: 2 },
  { key: 'EWG', secid: '107.EWG', name: '德国ETF', region: '跨市场', group: 'ETF', weight: 2 },
  { key: 'INDA', secid: '107.INDA', name: '印度ETF', region: '跨市场', group: 'ETF', weight: 2 },
  { key: 'TLT', secid: '107.TLT', name: '美长债', region: '跨市场', group: 'ETF', weight: 3 },
  { key: 'GLD', secid: '107.GLD', name: '黄金ETF', region: '跨市场', group: 'ETF', weight: 3 },
  { key: 'USO', secid: '107.USO', name: '原油ETF', region: '跨市场', group: 'ETF', weight: 2 },
  { key: 'UUP', secid: '107.UUP', name: '美元ETF', region: '跨市场', group: 'ETF', weight: 2 },
  { key: 'HYG', secid: '107.HYG', name: '高收益债', region: '跨市场', group: 'ETF', weight: 2 },
  // 商品
  { key: 'GC00Y', secid: '101.GC00Y', name: 'COMEX黄金', region: '商品', group: '商品', weight: 3 },
  { key: 'CL00Y', secid: '102.CL00Y', name: 'NYMEX原油', region: '商品', group: '商品', weight: 3 },
]

// 腾讯行情作为第二数据源：东财单只失败时补位，仍失败则保持未知。
const TENCENT = {
  SPX: 'us.INX', NDX: 'us.NDX', DJIA: 'us.DJI', HSI: 'hkHSI',
  SHCOMP: 's_sh000001', SZSE: 's_sz399001', CSI300: 's_sh000300', CSI500: 's_sh000905',
  GC00Y: 'hf_GC', CL00Y: 'hf_CL',
  TLT: 'usTLT', GLD: 'usGLD', UUP: 'usUUP', EEM: 'usEEM', FXI: 'usFXI',
  EWJ: 'usEWJ', EWG: 'usEWG', INDA: 'usINDA', USO: 'usUSO', HYG: 'usHYG',
  XLK: 'usXLK', XLF: 'usXLF', XLE: 'usXLE', XLV: 'usXLV', XLY: 'usXLY',
  XLP: 'usXLP', XLI: 'usXLI', XLB: 'usXLB', XLU: 'usXLU', XLRE: 'usXLRE', XLC: 'usXLC',
}
const SINA = { FTSE: 'int_ftse', N225: 'int_nikkei', HSI: 'int_hangseng', SPX: 'int_sp500', DJIA: 'int_dji' }

const SINA_B = {
  TSX: 'b_SPTSX', GDAXI: 'b_DAX', SX5E: 'b_SX5E',
  KS11: 'b_KOSPI', AS51: 'b_ASX', FTSE: 'b_FTSE',
}

function chunk(list, size) { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out }

async function fetchOne(item) {
  const url = `https://push2.eastmoney.com/api/qt/stock/get?fltt=2&secid=${item.secid}&fields=f57,f58,f43,f170`
  const data = await emJson(url, { timeout: 7000 })
  const row = data?.data
  if (!row || !row.f57) throw new Error(`no quote for ${item.secid}`)
  return { key: item.key, name: row.f58 ?? item.name, price: Number(row.f43), pct: Number(row.f170), origin: 'eastmoney' }
}

async function mapLimit(items, limit, worker) {
  const out = []
  let cursor = 0
  async function run() {
    while (cursor < items.length) {
      const index = cursor++
      out[index] = await worker(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
  return out
}


async function fetchTencent(items) {
  const out = new Map()
  const pairs = items.map(item => [item, TENCENT[item.key]]).filter(([, code]) => code)
  for (const group of chunk(pairs, 25)) {
    try {
      const query = group.map(([, code]) => code).join(',')
      const response = await fetch(`https://qt.gtimg.cn/q=${query}`, { signal: AbortSignal.timeout(7000) })
      if (!response.ok) continue
      const text = new TextDecoder('gbk').decode(await response.arrayBuffer())
      for (const line of text.split(';')) {
        const match = line.match(/v_([^=]+)="([^"]*)"/)
        if (!match) continue
        const fields = match[2].split(',')
        const tilde = match[2].includes('~') ? match[2].split('~') : null
        let price = NaN
        let pct = NaN
        let name = ''
        if (match[1].startsWith('hf_')) {
          price = Number(fields[0]); pct = Number(fields[1]); name = fields[13] || ''
        } else if (match[1].startsWith('s_')) {
          price = Number(tilde[3]); const change = Number(tilde[4]); pct = Number(tilde[5]); name = tilde[1] || ''
          if (!Number.isFinite(pct) && Number.isFinite(change) && price) pct = change / (price - change) * 100
        } else {
          price = Number(tilde[3]); const prev = Number(tilde[4]); name = tilde[1] || ''
          // 腾讯美股字段：31=涨跌额、32=涨跌幅、33=最高、34=最低；用 33 会把最高价当涨幅。
          pct = Number(tilde[32])
          if (!Number.isFinite(pct) || Math.abs(pct) > 30) pct = prev ? (price / prev - 1) * 100 : NaN
        }
        if (!Number.isFinite(price) || !Number.isFinite(pct) || Math.abs(pct) > 60) continue
        const item = group.find(([, code]) => code === match[1])?.[0]
        if (item) out.set(item.key, { key: item.key, name: name || item.name, price, pct, origin: 'tencent' })
      }
    } catch { /* 第二源失败就保留缺失，绝不补假值 */ }
  }
  return out
}


async function fetchSina(items) {
  const out = new Map()
  const pairs = items.map(item => [item, SINA[item.key]]).filter(([, code]) => code)
  if (!pairs.length) return out
  try {
    const query = pairs.map(([, code]) => code).join(',')
    const response = await fetch(`https://hq.sinajs.cn/list=${query}`, {
      headers: { Referer: 'https://finance.sina.com.cn' },
      signal: AbortSignal.timeout(7000),
    })
    if (!response.ok) return out
    const text = new TextDecoder('gbk').decode(await response.arrayBuffer())
    for (const line of text.split(';')) {
      const match = line.match(/hq_str_([^=]+)="([^"]*)"/)
      if (!match || !match[2]) continue
      const fields = match[2].split(',')
      const price = Number(fields[1]), change = Number(fields[2]), pct = Number(fields[3])
      if (!Number.isFinite(price) || !Number.isFinite(pct)) continue
      const item = pairs.find(([, code]) => code === match[1])?.[0]
      if (item) out.set(item.key, { key: item.key, name: fields[0] || item.name, price, pct, origin: 'sina' })
      void change
    }
  } catch { /* 第三源失败保留未知 */ }
  return out
}

async function fetchSinaB(items) {
  const out = new Map()
  const pairs = items.map(item => [item, SINA_B[item.key]]).filter(([, code]) => code)
  if (!pairs.length) return out
  try {
    const query = pairs.map(([, code]) => code).join(',')
    const response = await fetch(`https://hq.sinajs.cn/list=${query}`, {
      headers: { referer: 'https://finance.sina.com.cn', 'user-agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) return out
    const text = new TextDecoder('gbk').decode(await response.arrayBuffer())
    for (const line of text.split('\n')) {
      const match = line.match(/hq_str_([^=]+)="([^"]*)"/)
      if (!match) continue
      const fields = match[2].split(',')
      const price = Number(fields[1]), pct = Number(fields[3])
      if (!Number.isFinite(price) || !Number.isFinite(pct)) continue
      const item = pairs.find(([, code]) => code === match[1])?.[0]
      if (item) out.set(item.key, { key: item.key, name: fields[0] || item.name, price, pct, origin: 'sina_b' })
    }
  } catch { /* 第四源失败保留未知 */ }
  return out
}

async function loadQuotes() {
  const out = new Map()
  const missing = []
  const settled = await mapLimit(CATALOG, 5, async item => {
    try { return { item, row: await fetchOne(item) } } catch { return { item, row: null } }
  })
  for (const { item, row } of settled) {
    if (row) out.set(row.key, row)
    else missing.push(item.key)
  }
  const stillMissing = CATALOG.filter(item => missing.includes(item.key))
  if (stillMissing.length) {
    const fallback = await fetchTencent(stillMissing)
    for (const [key, row] of fallback) {
      out.set(key, row)
      const index = missing.indexOf(key)
      if (index >= 0) missing.splice(index, 1)
    }
  }
  const stillAfterTencent = CATALOG.filter(item => missing.includes(item.key))
  if (stillAfterTencent.length) {
    const fallback = await fetchSina(stillAfterTencent)
    for (const [key, row] of fallback) {
      out.set(key, row)
      const index = missing.indexOf(key)
      if (index >= 0) missing.splice(index, 1)
    }
  }
  const stillAfterSina = CATALOG.filter(item => missing.includes(item.key))
  if (stillAfterSina.length) {
    const fallback = await fetchSinaB(stillAfterSina)
    for (const [key, row] of fallback) {
      out.set(key, row)
      const index = missing.indexOf(key)
      if (index >= 0) missing.splice(index, 1)
    }
  }
  const manual = manualQuoteMap()
  for (const key of [...missing]) {
    const row = manual.get(key)
    if (row) { out.set(key, row); missing.splice(missing.indexOf(key), 1) }
  }
  const count = origin => [...out.values()].filter(row => row.origin === origin).length
  return { quotes: out, missing, providers: { eastmoney: count('eastmoney'), tencent: count('tencent'), sina: count('sina'), sina_b: count('sina_b'), manual: count('manual') } }
}

export function loadGlobalQuotes({ force = false } = {}) {
  const now = Date.now()
  if (!force && state.value && now - state.at < TTL) return Promise.resolve(state.value)
  if (state.pending) return state.pending
  state.pending = (async () => {
    try {
      const result = await loadQuotes()
      state.value = result
      state.at = Date.now()
      return result
    } catch (err) {
      if (state.value) return state.value
      return { quotes: new Map(), missing: CATALOG.map(item => item.key), error: String(err?.message ?? err) }
    } finally {
      state.pending = null
    }
  })()
  return state.pending
}


// —— 行业板块（东财 BK 板块，约 100 个）——
const sectorState = { at: 0, value: null, pending: null }
export function loadSectors({ force = false } = {}) {
  if (!force && sectorState.value && Date.now() - sectorState.at < TTL) return Promise.resolve(sectorState.value)
  if (sectorState.pending) return sectorState.pending
  sectorState.pending = (async () => {
    try {
      const url = 'https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=120&po=1&np=1&fltt=2&invt=2&fid=f3&fs=m:90+t:2&fields=f12,f14,f3,f62,f104,f105'
      const data = await emJson(url, { timeout: 8000 })
      const rows = (data?.data?.diff ?? []).map(row => ({
        code: row.f12, name: row.f14,
        pct: Number.isFinite(Number(row.f3)) ? Number(row.f3) : null,
        netFlow: Number.isFinite(Number(row.f62)) ? Number(row.f62) : null,
        up: Number(row.f104) || 0, down: Number(row.f105) || 0,
      })).filter(row => row.name)
      sectorState.value = rows; sectorState.at = Date.now(); return rows
    } catch {
      return sectorState.value ?? []
    } finally { sectorState.pending = null }
  })()
  return sectorState.pending
}

// —— 人工确认后的行情覆盖（仅补 missing，7 天过期）——
const MANUAL = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'manual-quotes.json')
export function manualQuoteMap() {
  try {
    const data = JSON.parse(readFileSync(MANUAL, 'utf8'))
    const out = new Map()
    for (const [key, row] of Object.entries(data?.quotes ?? {})) {
      const at = Date.parse(row?.asOf ?? '')
      if (Number.isFinite(at) && Date.now() - at > 7 * 864e5) continue
      if (Number.isFinite(Number(row?.price)) && Number.isFinite(Number(row?.pct))) out.set(key, { key, name: row.name || key, price: Number(row.price), pct: Number(row.pct), origin: 'manual', at })
    }
    return out
  } catch { return new Map() }
}
export function saveManualQuotes(rows = []) {
  let data = { version: 1, quotes: {} }
  try { data = JSON.parse(readFileSync(MANUAL, 'utf8')) } catch { /* first write */ }
  for (const row of rows) {
    if (!row?.key || !Number.isFinite(Number(row.price)) || !Number.isFinite(Number(row.pct))) continue
    data.quotes[row.key] = { key: row.key, name: row.name ?? row.key, price: Number(row.price), pct: Number(row.pct), asOf: row.asOf ?? new Date().toISOString(), source: row.source ?? 'manual' }
  }
  mkdirSync(dirname(MANUAL), { recursive: true })
  writeFileSync(MANUAL, JSON.stringify(data, null, 2))
  return data
}

// Daily bars for cross-market linkage. Cached for 6h; failures are surfaced as
// null so the UI can say "样本不足" instead of inventing a correlation.
const dailyCache = new Map()
export async function loadDailyBars(secid, limit = 160) {
  const key = `${secid}:${limit}`
  const hit = dailyCache.get(key)
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.value
  try {
    const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(secid)}&klt=101&fqt=1&lmt=${limit}&end=20500101&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61`
    const data = await emJson(url, { timeout: 8000 })
    const rows = (data?.data?.klines ?? []).map(line => {
      const [date, open, close, high, low, volume, amount, amplitude, pct, change, turnover] = String(line).split(',')
      return { date, open: Number(open), close: Number(close), high: Number(high), low: Number(low), volume: Number(volume), amount: Number(amount), pct: Number(pct), change: Number(change), turnover: Number(turnover) }
    }).filter(row => row.date && Number.isFinite(row.close))
    dailyCache.set(key, { at: Date.now(), value: rows })
    return rows
  } catch {
    dailyCache.set(key, { at: Date.now(), value: null })
    return null
  }
}


// —— 币安公开行情（vision 域名优先；api.binance.com 在部分地区被断连）——
const binanceState = { at: 0, value: [], pending: null }
const BINANCE_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'LTCUSDT', 'BCHUSDT', 'TRXUSDT']
const BINANCE_NAMES = { BTCUSDT: '比特币', ETHUSDT: '以太坊', SOLUSDT: 'Solana', BNBUSDT: 'BNB', XRPUSDT: 'XRP', DOGEUSDT: '狗狗币', ADAUSDT: 'Cardano', AVAXUSDT: 'Avalanche', LINKUSDT: 'Chainlink', LTCUSDT: '莱特币', BCHUSDT: '比特币现金', TRXUSDT: 'TRON' }
export function loadBinanceQuotes({ force = false } = {}) {
  if (!force && binanceState.at && Date.now() - binanceState.at < 30_000) return Promise.resolve(binanceState.value)
  if (binanceState.pending) return binanceState.pending
  binanceState.pending = (async () => {
    const symbols = encodeURIComponent(JSON.stringify(BINANCE_SYMBOLS))
    for (const host of ['https://data-api.binance.vision', 'https://api.binance.com']) {
      try {
        const response = await fetch(`${host}/api/v3/ticker/24hr?symbols=${symbols}`, { signal: AbortSignal.timeout(7000) })
        if (!response.ok) continue
        const data = await response.json()
        const rows = (Array.isArray(data) ? data : []).map(row => {
          const pct = Number(row.priceChangePercent)
          const price = Number(row.lastPrice)
          if (!Number.isFinite(pct) || !Number.isFinite(price)) return null
          return { key: String(row.symbol).replace('USDT', ''), symbol: row.symbol, name: BINANCE_NAMES[row.symbol] ?? row.symbol, price, pct, quoteVolume: Number(row.quoteVolume) || null, origin: 'binance' }
        }).filter(Boolean)
        if (rows.length) { binanceState.value = rows; binanceState.at = Date.now() }
        return rows
      } catch { /* try next host */ }
    }
    return binanceState.value
  })().finally(() => { binanceState.pending = null })
  return binanceState.pending
}
