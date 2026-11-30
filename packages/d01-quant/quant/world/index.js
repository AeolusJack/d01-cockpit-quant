// 世界模型 v1：只做“可解释的粗判断”，不假装已经能预测。
// 数据缺失一律 unknown；所有分数都给出参与项，页面上可以逐项核对。
import { CATALOG, loadGlobalQuotes } from './sources.js'

const clamp = (value, min = -1, max = 1) => Math.max(min, Math.min(max, value))
const avg = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function heatOf(pct, weight) {
  if (pct == null) return 0
  const scale = weight >= 3 ? 3 : 2.5
  return clamp(pct / scale)
}

function assetRow(meta, quote) {
  const pct = num(quote?.pct)
  return {
    key: meta.key,
    name: quote?.name || meta.name,
    region: meta.region,
    group: meta.group,
    weight: meta.weight,
    price: num(quote?.price),
    pct,
    heat: heatOf(pct, meta.weight),
    source: 'eastmoney',
    at: Date.now(),
  }
}

function snapshotRows(snapshot) {
  const rows = []
  for (const item of snapshot?.instruments ?? []) {
    const pct = num(item.pct24)
    const atr = num(item.features?.atrPct)
    const adx = num(item.features?.adx)
    const width = num(item.features?.widthPctile)
    const vol = atr == null ? '未知' : atr >= 2.5 ? '高波动' : atr >= 1 ? '中波动' : '低波动'
    const style = adx != null && adx >= 25 ? '趋势型' : width != null && width <= 30 ? '压缩待变' : '区间型'
    rows.push({
      key: item.key,
      name: item.label || item.key,
      region: item.market === 'cn' ? '中国' : item.market === 'crypto' ? '加密' : '美股',
      group: item.market === 'cn' ? 'A股个股' : item.market === 'crypto' ? '加密' : '美股个股',
      weight: item.market === 'crypto' ? 2 : 2,
      price: num(item.price),
      pct,
      heat: heatOf(pct, 2),
      source: item.source ?? (item.market === 'cn' ? 'eastmoney' : 'venue'),
      at: Date.now(),
      profile: { vol, style, atrPct: atr, adx, widthPctile: width, regime: item.regime?.id ?? null },
    })
  }
  return rows
}

export async function worldView() {
  const { quotes, missing, error } = await loadGlobalQuotes()
  // 延迟引入，避免 world 模块和 engine 形成循环依赖。
  const { lastGood } = await import('../engine.js')
  const snapshot = lastGood()
  const globals = CATALOG.map(meta => assetRow(meta, quotes.get(meta.key)))
  const locals = snapshotRows(snapshot)
  const byRegion = {}
  for (const asset of [...globals, ...locals]) {
    byRegion[asset.region] ??= []
    byRegion[asset.region].push(asset)
  }
  const find = key => globals.find(row => row.key === key) ?? null
  const spx = find('SPX'), ndx = find('NDX'), tlt = find('TLT'), uup = find('UUP'), gld = find('GLD')
  const risk = avg([spx?.pct, ndx?.pct].filter(v => v != null))
  const liquidity = avg([tlt?.pct != null ? tlt.pct : null, uup?.pct != null ? -uup.pct : null].filter(v => v != null))
  const items = snapshot?.instruments ?? []
  const up = items.filter(row => Number(row.pct24) > 0).length
  const breadth = items.length >= 6 ? (up / items.length) * 2 - 1 : null
  const known = [risk, liquidity, breadth].filter(v => v != null)
  const worldScore = known.length >= 2 ? avg(known) : null
  const dials = [
    { id: 'risk', label: '风险偏好', value: risk, note: risk == null ? '缺标普/纳指报价' : `标普 ${spx?.pct ?? '—'}% · 纳指 ${ndx?.pct ?? '—'}%` },
    { id: 'liquidity', label: '流动性', value: liquidity, note: liquidity == null ? '缺长债/美元报价' : `长债 ${tlt?.pct ?? '—'}% · 美元 ${uup?.pct ?? '—'}%` },
    { id: 'breadth', label: '市场宽度', value: breadth, note: breadth == null ? '可交易样本不足' : `样本上涨占比 ${Math.round((breadth + 1) / 2 * 100)}%（${up}/${items.length}）` },
    { id: 'policy', label: '政策', value: null, note: '待接入政策/人物剧本（人工确认）' },
    { id: 'actors', label: '人物/地缘', value: null, note: '待接入 actor 剧本（人工确认）' },
    { id: 'notes', label: '笔记', value: null, note: '待接入第一手笔记索引' },
  ]
  const totalWeight = [...globals, ...locals].reduce((sum, row) => sum + (row.weight ?? 1), 0)
  return {
    at: Date.now(),
    version: 'world-v1',
    world: { score: worldScore, confidence: worldScore == null ? 0 : Number((known.length / 3 * 0.5).toFixed(2)), label: worldScore == null ? '未知' : worldScore > 0.15 ? '偏多' : worldScore < -0.15 ? '偏空' : '中性' },
    dials,
    assets: [...globals, ...locals],
    byRegion,
    totals: { assets: globals.length + locals.length, global: globals.length, local: locals.length, weight: totalWeight },
    gold: gld ? { pct: gld.pct } : null,
    missing,
    source: { name: '东方财富 + 本地快照', error: error ?? null, at: Date.now() },
    explanation: '世界分只由风险偏好、流动性、市场宽度三项可观测代理合成；政策/人物/笔记尚未接入，显示为未知。点任一格子可看它的涨跌、权重和所属分组。',
  }
}
