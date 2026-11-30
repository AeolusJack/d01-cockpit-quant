// 全球资产目录与行情抓取。东财公网接口，无需 Key；失败时返回空值，
// 由上层标成“未知”，绝不补假价格。
import { emJson } from '../../net.js'

const TTL = 60_000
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

function chunk(list, size) { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out }

async function fetchOne(item) {
  const url = `https://push2.eastmoney.com/api/qt/stock/get?fltt=2&secid=${item.secid}&fields=f57,f58,f43,f170`
  const data = await emJson(url, { timeout: 7000 })
  const row = data?.data
  if (!row || !row.f57) throw new Error(`no quote for ${item.secid}`)
  return { key: item.key, name: row.f58 ?? item.name, price: Number(row.f43), pct: Number(row.f170) }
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
  return { quotes: out, missing }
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
