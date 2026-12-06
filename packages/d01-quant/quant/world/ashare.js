// A 股结构筛选：先判断市场阶段，再决定推荐方式；盘中/盘后共用一份快照。
// 数据来自东财公开行情，只做研究，不接券商、不下单。
const CLIST = 'https://push2.eastmoney.com/api/qt/clist/get'
const STOCK = 'https://push2.eastmoney.com/api/qt/stock/get'
const FIELDS = 'f12,f14,f2,f3,f8,f10,f62,f184,f100,f20'
const INDEXES = [
  { key: 'sh', secid: '1.000001', label: '上证指数' },
  { key: 'sz', secid: '0.399001', label: '深证成指' },
  { key: 'cyb', secid: '0.399006', label: '创业板指' },
]
let cache = { at: 0, data: null }

async function getJson(url, ms = 9000) {
  const response = await fetch(url, { headers: { referer: 'https://quote.eastmoney.com/', 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(ms) })
  if (!response.ok) throw new Error(`eastmoney ${response.status}`)
  return response.json()
}

async function loadIndexes() {
  const out = []
  for (const item of INDEXES) {
    try {
      const json = await getJson(`${STOCK}?secid=${item.secid}&fields=f43,f57,f58,f170`)
      const data = json?.data ?? {}
      out.push({ ...item, price: Number(data.f43) / 100, pct: Number(data.f170) / 100 })
    } catch { out.push({ ...item, price: null, pct: null }) }
  }
  return out
}

async function loadList() {
  const params = new URLSearchParams({
    pn: '1', pz: '120', po: '1', np: '1', fltt: '2', invt: '2', fid: 'f3',
    fs: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23', fields: FIELDS,
  })
  const json = await getJson(`${CLIST}?${params}`)
  const rows = json?.data?.diff
  if (!Array.isArray(rows)) throw new Error('A 股列表为空')
  return rows.map(row => ({
    code: String(row.f12 ?? ''), name: String(row.f14 ?? ''),
    price: Number(row.f2), pct: Number(row.f3), turnover: Number(row.f8),
    volumeRatio: Number(row.f10), mainNet: Number(row.f62), mainPct: Number(row.f184),
    industry: String(row.f100 ?? ''), marketCap: Number(row.f20),
  })).filter(row => row.code && row.name && Number.isFinite(row.price) && Number.isFinite(row.pct))
}

function stageOf(indexes, breadth) {
  const pcts = indexes.map(item => item.pct).filter(Number.isFinite)
  const avg = pcts.length ? pcts.reduce((sum, value) => sum + value, 0) / pcts.length : 0
  if (avg <= -1.5 && breadth < 0.35) return { id: 'structural-bear', label: '结构性熊市 / 防守', tone: 'bad', avg, note: '指数与个股共振走弱，抱团也容易补跌；优先空仓或只做最强主线回踩。' }
  if (avg >= 1.2 && breadth > 0.6) return { id: 'structural-bull', label: '结构性牛市 / 进攻', tone: 'good', avg, note: '指数与个股共振走强，主线容错高；可持有强趋势，但不追高位加速。' }
  if (avg < -0.3 && breadth < 0.45) return { id: 'weak-rotation', label: '弱势轮动 / 抱团', tone: 'warn', avg, note: '资金缩圈抱团，只有少数主线有持续性；换手不足的跟风股容易一日游。' }
  if (avg > 0.3 && breadth > 0.5) return { id: 'strong-rotation', label: '强势轮动 / 结构市', tone: 'good', avg, note: '指数不强但个股活跃，适合做主线和低位补涨，不适合追高。' }
  return { id: 'range', label: '震荡 / 等待', tone: 'muted', avg, note: '方向不明，等大盘到关键位或主线放量确认；不满足条件就空仓。' }
}

function scoreRow(row, stage) {
  let score = 0
  score += Math.max(-1, Math.min(1, row.pct / 6)) * 0.32
  score += Math.max(-1, Math.min(1, row.mainPct / 8)) * 0.3
  score += Math.max(-1, Math.min(1, row.mainNet / 8e7)) * 0.18
  if (row.turnover >= 3 && row.turnover <= 18) score += 0.12
  else if (row.turnover > 25) score -= 0.12
  if (row.volumeRatio >= 1 && row.volumeRatio <= 3) score += 0.08
  if (stage.id === 'structural-bear') score -= 0.18
  return score
}

export async function ashareView({ force = false } = {}) {
  if (!force && cache.data && Date.now() - cache.at < 180000) return cache.data
  const [indexes, rows] = await Promise.all([loadIndexes(), loadList()])
  const indexPcts = indexes.map(item => item.pct).filter(Number.isFinite)
  const breadth = indexPcts.length ? indexPcts.filter(pct => pct > 0).length / indexPcts.length : 0
  const stage = stageOf(indexes, breadth)
  const noTrade = stage.id === 'structural-bear' || (stage.avg < -2 && breadth < 0.25)
  const scored = rows
    .filter(row => !/ST|退/.test(row.name) && !/^688/.test(row.code))
    .map(row => ({ ...row, score: Number(scoreRow(row, stage).toFixed(3)) }))
    .sort((a, b) => b.score - a.score)
  const picks = scored.filter(row => row.score > 0.05).slice(0, 8)
  const hour = new Date().getHours()
  const session = hour >= 9 && hour < 15 ? '盘中' : '盘后'
  return {
    ok: true, at: new Date().toISOString(), session, stage, breadth, indexes, noTrade,
    picks: noTrade ? [] : picks,
    avoided: scored.filter(row => row.pct < -3 || row.turnover > 28).slice(0, 6),
    nextDay: noTrade ? [] : picks.filter(row => row.turnover >= 3 && row.turnover <= 12 && row.mainNet > 0).slice(0, 4),
    note: noTrade ? '今天不适合新开仓：等指数止跌、上涨家数回到 40% 以上，或主线放量再评估。' : stage.note,
  }
}
