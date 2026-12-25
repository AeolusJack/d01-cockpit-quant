// 世界模型 v1：只做“可解释的粗判断”，不假装已经能预测。
// 数据缺失一律 unknown；所有分数都给出参与项，页面上可以逐项核对。
import { memoryDb } from '../memory/store.js'
import { isLockHeld } from '../runtime-lock.js'
import { scoreOutlook } from './forecast-history.js'
import { CATALOG, loadGlobalQuotes, loadSectors } from './sources.js'
import { listScenarios, scenarioDials, scenarioCalibration } from './scenarios.js'
import { autoSettleScenarios, scenarioLearningSnapshot } from './scenario-learn.js'
import { eventShockFor, eventShockSummary } from './event-shock.js'
import { inboxSummary, listInbox, pruneQuoteGaps, scanQuoteGaps } from './inbox.js'
import { listNotes } from '../notes.js'
import { buildStrategyProfile, loadWorldOverride } from './profile.js'
import { calendarView } from './calendar.js'
import { linkageView, linkageRisk } from './linkage.js'
import { strategyProfile } from './strategy-evolve.js'
import { flowView } from './flow.js'
import { sessionInfo } from './session.js'
import { loadJin10News } from './news.js'
import { loadBinanceQuotes } from './sources.js'
import { loadBlockBeats } from './blockbeats.js'

const clamp = (value, min = -1, max = 1) => Math.max(min, Math.min(max, value))

function mergeNews(...lists) {
  const seen = new Set()
  const rows = []
  for (const list of lists) {
    for (const row of Array.isArray(list) ? list : []) {
      const key = row?.title || row?.content
      if (!key || seen.has(key)) continue
      seen.add(key)
      rows.push(row)
    }
  }
  const time = row => {
    const value = row?.at ? new Date(row.at).getTime() : 0
    return Number.isFinite(value) ? value : 0
  }
  return rows.sort((a, b) => time(b) - time(a)).slice(0, 30)
}

const withDeadline = (promise, ms, fallback) => Promise.race([
  Promise.resolve(promise).catch(() => fallback),
  new Promise(resolve => setTimeout(() => resolve(fallback), ms)),
])
const avg = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null
let lastWorldScore = null
let lastProfile = null
let lastGapScan = 0
/** 世界分 → 战略风险预算；只影响新开仓 sizing，不改止损止盈。 */
export function strategicScale(score) {
  if (score == null || !Number.isFinite(Number(score))) return { scale: 1, block: false }
  const value = Number(score)
  return { scale: value > 0.15 ? 1.15 : value < -0.15 ? 0.6 : 1, block: value < -0.6 }
}

export function currentWorldScore() { return lastWorldScore }
export function currentWorldProfile() { return lastProfile }

function num(value) {
  if (value == null || value === '') return null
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
    source: quote?.origin ?? 'unknown',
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

export function outlookFor({ risk, breadth, trend126, policy, valuation = null, scenarios = [] }) {
  function forecast(horizon, tag, features, threshold, basis) {
    const known = Object.values(features).filter(Number.isFinite)
    const score = avg(known)
    const calibration = scenarioCalibration(scenarios.filter(row => row.horizon === tag))
    return { horizon, features, calibration, basis, score,
      direction: score == null ? '未知' : score > threshold ? '偏多' : score < -threshold ? '偏空' : '震荡',
      coverage: known.length / Object.keys(features).length,
      confidence: null }
  }
  return {
    short: forecast('1–3 个月', '1-3m', { risk, breadth }, 0.15, '风险偏好与市场宽度'),
    long: forecast('6–12 个月', '6-12m', { trend126, policy, valuation }, 0.10,
      `126 日趋势 · 政策${policy == null ? '未知' : '有剧本'} · 估值${valuation == null ? '未知' : '有数据'}`),
    invalidation: ['短期市场宽度反转', '长期日线趋势反转或政策剧本失效'],
  }
}

let worldCache = { at: 0, value: null, pending: null }
export async function worldView({ includeSectors = true, force = false } = {}) {
  if (includeSectors) {
    const [view, sectors] = await Promise.all([
      worldView({ includeSectors: false, force }), withDeadline(loadSectors({ force }), 5000, []),
    ])
    return { ...view, sectors }
  }
  const now = Date.now()
  if (!force && worldCache.value && now - worldCache.at < 15_000) return worldCache.value
  if (worldCache.pending) return worldCache.pending
  worldCache.pending = (async () => {
  const { quotes, missing, error, providers } = await withDeadline(loadGlobalQuotes(), 7000, { quotes: new Map(), missing: CATALOG.map(item => item.key), providers: {}, error: '行情源超时，先显示本地快照' })
  const [jin10, binance, blockbeats] = await Promise.all([
    withDeadline(loadJin10News(), 3500, []),
    withDeadline(loadBinanceQuotes(), 3500, []),
    withDeadline(loadBlockBeats(), 4500, null),
  ])
  const news = mergeNews(blockbeats?.news, jin10)
  // 行情缺口自动生成人工确认任务，10 分钟最多一次，避免刷屏。
  pruneQuoteGaps(CATALOG.filter(item => quotes.has(item.key)).map(item => item.key))
  if (missing.length && Date.now() - lastGapScan > 600000) { lastGapScan = Date.now(); scanQuoteGaps(missing) }
  // 延迟引入，避免 world 模块和 engine 形成循环依赖。
  const { lastGood } = await import('../engine.js')
  const snapshot = lastGood()
  const globals = CATALOG.map(meta => assetRow(meta, quotes.get(meta.key)))
  const locals = snapshotRows(snapshot)
  const localCrypto = new Set(locals.filter(row => row.region === '加密').map(row => String(row.key).replace('USDT', '')))
  const cryptos = binance.filter(row => !localCrypto.has(row.key)).map(row => ({
    key: row.key,
    name: row.name,
    region: '加密',
    group: '主流币',
    weight: row.quoteVolume ? Math.max(1, Math.min(4, Math.log10(row.quoteVolume) - 5)) : 2,
    price: row.price,
    pct: row.pct,
    heat: heatOf(row.pct, 2),
    source: 'binance',
    at: Date.now(),
    profile: { vol: Math.abs(row.pct) >= 4 ? '高波动' : '中波动', style: '24h连续交易' },
  }))
  const byRegion = {}
  for (const asset of [...globals, ...locals, ...cryptos]) {
    byRegion[asset.region] ??= []
    byRegion[asset.region].push(asset)
  }
  const find = key => globals.find(row => row.key === key) ?? null
  const spx = find('SPX'), ndx = find('NDX'), tlt = find('TLT'), uup = find('UUP'), gld = find('GLD')
  const riskRaw = avg([spx?.pct, ndx?.pct].filter(v => v != null))
  const risk = riskRaw == null ? null : clamp(riskRaw / 2)
  const liquidity = avg([tlt?.pct != null ? tlt.pct : null, uup?.pct != null ? -uup.pct : null].filter(v => v != null))
  const items = (snapshot?.instruments ?? []).filter(row => Number.isFinite(row.pct24) && (!row.dataQuality || row.dataQuality === 'live'))
  const up = items.filter(row => Number(row.pct24) > 0).length
  const breadth = items.length >= 6 ? (up / items.length) * 2 - 1 : null
  const known = [risk, liquidity, breadth].filter(v => v != null)
  const worldScore = known.length >= 2 ? avg(known) : null
  lastWorldScore = worldScore
  const capitulation = (breadth != null && risk != null && breadth < -0.35 && risk < 0.1) ? -0.8 : null
  // 1.0.121: settle due scenarios automatically (24h/7d/30d windows) before
  // reading dials/calibration, then build a fresh event shock for both tracks.
  let scenarioSettlement = null
  try { scenarioSettlement = autoSettleScenarios({ now, instruments: snapshot?.instruments ?? [], force: false }) } catch { /* best effort */ }
  const scenarios = listScenarios()
  const shock = eventShockFor({ scenarios, now })
  const scenarioView = scenarioDials(scenarios)
  const trend126 = avg(items.map(row => row.trend126).filter(Number.isFinite).map(Math.sign))
  const policy = scenarioDials(scenarios.filter(row => row.horizon === '6-12m' && !row.outcome)).policy
  const outlook = outlookFor({ risk, breadth, trend126, policy, scenarios })
  if (isLockHeld()) scoreOutlook(memoryDb(), outlook, spx)
  const bottomLights = [
    { id: 'valuation', label: '估值', value: null, note: '指数 PE 分位待接入' },
    { id: 'policy', label: '政策', value: scenarioView.policy, note: scenarioView.policy == null ? '没有已确认政策剧本' : `${scenarioView.policyCount} 条政策/宏观剧本合成` },
    { id: 'liquidity', label: '流动性', value: liquidity, note: liquidity == null ? '缺长债/美元' : liquidity > 0.15 ? '宽松' : liquidity < -0.15 ? '收紧' : '中性' },
    { id: 'capitulation', label: '投降', value: capitulation, note: capitulation == null ? '未出现广谱下跌' : '下跌家数占优且风险偏弱' },
  ]
  const flow = flowView(snapshot)
  const session = sessionInfo('us')
  let noteView = { score: null, bull: 0, bear: 0, total: 0, recent: [] }
  try {
    const noteRows = listNotes({ limit: 60 }).notes ?? []
    const bullTags = new Set(['偏多', '看多', '做多', '多头'])
    const bearTags = new Set(['偏空', '看空', '做空', '空头'])
    const bull = noteRows.filter(note => (note.tags ?? []).some(tag => bullTags.has(tag))).length
    const bear = noteRows.filter(note => (note.tags ?? []).some(tag => bearTags.has(tag))).length
    const knownNotes = bull + bear
    noteView = { score: knownNotes ? clamp((bull - bear) / knownNotes) : null, bull, bear, total: noteRows.length, recent: noteRows.slice(0, 3).map(note => ({ id: note.id, text: String(note.text ?? '').slice(0, 80), tags: note.tags ?? [], actors: note.actors ?? [] })) }
  } catch { /* 笔记读取失败不阻断世界页 */ }
  const dials = [
    { id: 'risk', label: '风险偏好', value: risk, note: risk == null ? '缺标普/纳指报价' : `标普 ${spx?.pct ?? '—'}% · 纳指 ${ndx?.pct ?? '—'}%` },
    { id: 'liquidity', label: '流动性', value: liquidity, note: liquidity == null ? '缺长债/美元报价' : `长债 ${tlt?.pct ?? '—'}% · 美元 ${uup?.pct ?? '—'}%` },
    { id: 'breadth', label: '市场宽度', value: breadth, note: breadth == null ? '可交易样本不足' : `样本上涨占比 ${Math.round((breadth + 1) / 2 * 100)}%（${up}/${items.length}）` },
    { id: 'policy', label: '政策', value: scenarioView.policy, note: scenarioView.policy == null ? '没有已确认政策剧本' : `${scenarioView.policyCount} 条政策/宏观剧本合成` },
    { id: 'actors', label: '人物/地缘', value: scenarioView.actors, note: scenarioView.actors == null ? '没有已确认人物剧本' : `${scenarioView.actorCount} 条人物/公司剧本合成` },
    { id: 'notes', label: '笔记', value: noteView.score, note: noteView.total ? `${noteView.total} 条笔记 · 明确偏多 ${noteView.bull} / 偏空 ${noteView.bear}` : '还没有笔记；在交易笔记里记一条并打 #偏多/#偏空' },
    { id: 'flow', label: '资金博弈', value: flow.score, note: flow.score == null ? flow.note : `${flow.side} · 成交额代理 ${flow.bigMoney ?? '未知'}% · 宽度 ${flow.breadth == null ? '—' : Math.round(flow.breadth * 100) + '%'}` },
  ]
  const calendar = calendarView()
  const linkage = await linkageView()
  const dollarPct = Number(uup?.pct)
  const linkageScore = linkageRisk(linkage, Number.isFinite(dollarPct) ? dollarPct : null)
  // Calendar and cross-market linkage tilt the strategic gate a little. They
  // never change exits; they only shift new-entry risk budget.
  lastWorldScore = worldScore == null ? null : clamp(worldScore + (calendar.score ?? 0) * 0.15 + linkageScore * 0.2 + (flow.score ?? 0) * 0.12)
  const profile = buildStrategyProfile({ worldScore, dials, calibration: scenarioCalibration(), notes: noteView, override: loadWorldOverride(), eventShock: shock })
  const registry = strategyProfile()
  lastProfile = profile
  const totalWeight = [...globals, ...locals].reduce((sum, row) => sum + (row.weight ?? 1), 0)
  return {
    at: Date.now(),
    version: 'world-v1',
    world: { score: worldScore, confidence: worldScore == null ? 0 : Number((known.length / 3 * 0.5).toFixed(2)), label: worldScore == null ? '未知' : worldScore > 0.15 ? '偏多' : worldScore < -0.15 ? '偏空' : '中性' },
    dials,
    outlook,
    scenarios: { ...scenarioView, items: scenarios, calibration: scenarioCalibration(scenarios), settlement: scenarioSettlement, learning: scenarioLearningSnapshot({ now }) },
    eventShock: eventShockSummary(shock),
    calendar,
    session,
    flow,
    linkage: { ...linkage, risk: linkageScore },
    strategies: registry,
    notes: noteView,
    profile,
    bottom: { lights: bottomLights, score: avg(bottomLights.map(l => l.value).filter(v => v != null)), label: bottomLights.filter(l => l.value != null && l.value > 0).length < 2 ? '未确认' : (bottomLights.find(l => l.id === 'valuation')?.value == null ? '政策/流动性偏暖' : '偏底部') },
    assets: [...globals, ...locals, ...cryptos],
    crypto: cryptos,
    news,
    blockbeats,
    sectors: [],
    inbox: { summary: inboxSummary(), items: listInbox() },
    byRegion,
    totals: { assets: globals.length + locals.length + cryptos.length, global: globals.length, local: locals.length, crypto: cryptos.length, weight: totalWeight },
    gold: gld ? { pct: gld.pct } : null,
    missing,
    source: { name: '东方财富 + 腾讯 + 新浪 + 币安 + 金十 + 律动', providers: { ...(providers ?? {}), binance: cryptos.length, jin10: jin10.length, blockbeats: blockbeats?.news?.length ?? 0 }, error: error ?? null, at: Date.now() },
    explanation: '世界分只由风险偏好、流动性、市场宽度三项可观测代理合成；政策/人物来自已确认剧本，笔记按 #偏多/#偏空 标签参与，未标注则显示未知。点任一格子可看它的涨跌、权重和所属分组。',
  }
  })().then(value => { worldCache.value = value; worldCache.at = Date.now(); return value })
    .finally(() => { worldCache.pending = null })
  return worldCache.pending
}
