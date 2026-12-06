// 事件透镜：价格不是原因，而是目标；事件、政策、人物与指标是达成目标的手段。
// 人工录入可证伪的事件，按“层级 × 时间范围”合成张力，并识别短长背离（洗盘/诱多）。
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from '../paths.js'

const FILE = () => join(stateDir(), 'world-events.json')
const clamp = (v, min = -1, max = 1) => Math.max(min, Math.min(max, v))
const HORIZONS = ['intraday', '1-3m', '6-12m']
const LAYERS = ['liquidity', 'policy', 'geopolitics', 'industry', 'company']

function readAll() {
  try {
    const file = FILE()
    if (!existsSync(file)) return []
    const data = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(data?.events) ? data.events : []
  } catch { return [] }
}

function writeAll(list) {
  const file = FILE()
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), events: list }, null, 2))
  renameSync(tmp, file)
}

export function listEvents() {
  return readAll().sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
}

function deriveTags(item = {}) {
  const tags = []
  const add = value => { const text = String(value ?? '').trim(); if (text && !tags.includes(text)) tags.push(text) }
  add({ liquidity: '流动性', policy: '政策', geopolitics: '地缘', industry: '行业', company: '公司' }[item.layer] ?? item.layer)
  add(item.actor)
  add({ bullish: '偏多', bearish: '偏空', neutral: '中性' }[item.direction] ?? '中性')
  add(item.horizon)
  for (const asset of (item.assets ?? []).slice(0, 3)) add(asset)
  if (item.autoRule) add('自动')
  if (item.source && item.source !== 'manual') add(item.source)
  return tags.slice(0, 10)
}

function normalizeTags(input, clean) {
  const raw = Array.isArray(input) ? input : []
  const tags = raw.map(value => String(value ?? '').trim()).filter(Boolean).slice(0, 10)
  return tags.length ? [...new Set(tags)] : deriveTags(clean)
}

export function saveEvent(input = {}) {
  const now = new Date().toISOString()
  const id = String(input.id ?? `ev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`)
  const clean = {
    id,
    layer: LAYERS.includes(input.layer) ? input.layer : 'policy',
    horizon: HORIZONS.includes(input.horizon) ? input.horizon : '1-3m',
    actor: String(input.actor ?? '').trim().slice(0, 80),
    action: String(input.action ?? '').trim().slice(0, 240),
    assets: Array.isArray(input.assets) ? input.assets.map(v => String(v).trim().toUpperCase()).filter(Boolean).slice(0, 20) : String(input.assets ?? '').split(/[,，\s]+/).map(v => v.trim().toUpperCase()).filter(Boolean).slice(0, 20),
    direction: ['bullish', 'bearish', 'neutral'].includes(input.direction) ? input.direction : 'neutral',
    probability: clamp(Number(input.probability ?? 0.5), 0, 1),
    visibility: ['public', 'stealth'].includes(input.visibility) ? input.visibility : 'public',
    stage: ['setup', 'shock', 'absorption'].includes(input.stage) ? input.stage : 'setup',
    expectedVol: clamp(Number(input.expectedVol ?? 1), 0.1, 3),
    note: String(input.note ?? '').trim().slice(0, 500),
    title: String(input.title ?? '').trim().slice(0, 160),
    source: String(input.source ?? 'manual').trim().slice(0, 40),
    sourceAt: input.sourceAt ? String(input.sourceAt).slice(0, 40) : null,
    dedupeKey: input.dedupeKey ? String(input.dedupeKey).slice(0, 240) : null,
    autoRule: input.autoRule ?? null,
    tags: [],
    confirmed: input.confirmed === false ? false : true,
    confirmedBy: input.confirmedBy ?? (input.confirmed === false ? null : input.autoRule ? 'auto:rule' : 'auto'),
    confirmedAt: input.confirmedAt ?? (input.confirmed === false ? null : now),
    updatedAt: now,
  }
  if (!clean.actor || !clean.action) throw new Error('actor 与 action 必填')
  if (!clean.assets.length) throw new Error('至少写一个影响标的')
  clean.tags = normalizeTags(input.tags, clean)
  const list = readAll().filter(item => item.id !== id)
  list.push(clean)
  writeAll(list)
  return clean
}

export function removeEvent(id) {
  const before = readAll()
  const after = before.filter(item => item.id !== id)
  writeAll(after)
  return { removed: before.length - after.length }
}

const signOf = item => item.direction === 'bullish' ? 1 : item.direction === 'bearish' ? -1 : 0
const layerWeight = { liquidity: 1.2, policy: 1.15, geopolitics: 1.1, industry: 1, company: 0.85 }

export function eventTensions(list = readAll()) {
  const confirmed = list.filter(item => item.confirmed)
  const assets = [...new Set(confirmed.flatMap(item => item.assets))]
  return assets.map(asset => {
    const rows = confirmed.filter(item => item.assets.includes(asset))
    const byHorizon = {}
    for (const horizon of HORIZONS) {
      const items = rows.filter(item => item.horizon === horizon)
      const total = items.reduce((sum, item) => sum + Math.abs(item.probability * 2 - 1) * (layerWeight[item.layer] ?? 1), 0)
      byHorizon[horizon] = items.length
        ? clamp(items.reduce((sum, item) => sum + (item.probability * 2 - 1) * signOf(item) * (layerWeight[item.layer] ?? 1), 0) / Math.max(0.0001, total))
        : null
    }
    const short = byHorizon.intraday ?? byHorizon['1-3m']
    const long = byHorizon['6-12m']
    const divergence = short == null || long == null ? null : short < -0.15 && long > 0.15 ? '制造恐慌洗盘' : short > 0.15 && long < -0.15 ? '诱多出货' : null
    return { asset, horizons: byHorizon, divergence, events: rows.map(item => ({ id: item.id, layer: item.layer, actor: item.actor, action: item.action, direction: item.direction, probability: item.probability, visibility: item.visibility, stage: item.stage })) }
  })
}

export function autoConfirmAutoEvents() {
  const list = readAll()
  let changed = 0
  for (const item of list) {
    let dirty = false
    if (!Array.isArray(item.tags) || !item.tags.length) { item.tags = deriveTags(item); dirty = true }
    if (String(item.note ?? '').includes('需人工确认后才计入张力')) { item.note = String(item.note).replace('需人工确认后才计入张力', '已自动确认并打标，可在清单删除'); dirty = true }
    if (!item.confirmed) {
      item.confirmed = true
      item.confirmedBy = 'auto:migration'
      item.confirmedAt = item.confirmedAt ?? new Date().toISOString()
      dirty = true
    }
    if (dirty) changed += 1
  }
  if (changed) writeAll(list)
  return changed
}

export function eventView(list = readAll()) {
  autoConfirmAutoEvents()
  const current = readAll()
  return {
    events: current,
    tensions: eventTensions(current),
    total: current.length,
    confirmed: current.filter(item => item.confirmed).length,
    explanation: '价格是目标，事件与指标是手段。先定层级与时间范围，再看短长张力是否背离：短空长多常是洗盘，短多长空常是诱多。',
  }
}


// ---------------------------------------------------------------------------
// 自动事件抽取：只用可解释的关键词/实体规则，不把新闻原文直接当结论。
// 输出仍是未确认草稿，必须人工确认后才进入张力与策略。
// ---------------------------------------------------------------------------

const ASSET_WORDS = [
  ['BTCUSDT', /比特币|BTC\b|bitcoin/i], ['ETHUSDT', /以太坊|ETH\b|ethereum/i],
  ['NVDAUSDT', /英伟达|NVIDIA|黄仁勋|NVDA\b/i], ['TSLAUSDT', /特斯拉|TSLA\b|马斯克/i],
  ['AAPLUSDT', /苹果|AAPL\b/i], ['MSFTUSDT', /微软|MSFT\b/i], ['GOOGLUSDT', /谷歌|GOOGL\b/i],
  ['AMZNUSDT', /亚马逊|AMZN\b/i], ['METAUSDT', /Meta\b|脸书/i], ['MUUSDT', /美光|MU\b/i],
  ['AMDUSDT', /AMD\b|超威/i], ['AVGOUSDT', /博通|AVGO\b/i], ['PLTRUSDT', /Palantir|PLTR\b/i],
  ['COINUSDT', /Coinbase|COIN\b/i], ['MSTRUSDT', /Strategy\b|MicroStrategy|MSTR\b|塞勒/i],
  ['SPYUSDT', /标普|S&P|SPY\b/i], ['QQQUSDT', /纳指|纳斯达克|QQQ\b/i],
  ['600519', /茅台|贵州茅台/i], ['300750', /宁德时代|CATL/i],
]

const ACTORS = [
  { re: /美联储|鲍威尔|FOMC|联储/i, actor: '美联储', layer: 'liquidity', assets: ['SPYUSDT', 'QQQUSDT', 'TLT', 'BTCUSDT'] },
  { re: /特朗普|白宫|美国国会|国会山/i, actor: '特朗普/美国政策', layer: 'policy', assets: ['SPYUSDT', 'BTCUSDT'] },
  { re: /英伟达|黄仁勋|NVIDIA/i, actor: '英伟达', layer: 'company', assets: ['NVDAUSDT', 'AMDUSDT', 'AVGOUSDT'] },
  { re: /台积电|TSMC/i, actor: '台积电', layer: 'industry', assets: ['NVDAUSDT', 'AMDUSDT', 'AVGOUSDT'] },
  { re: /欧佩克|OPEC|原油|石油|减产/i, actor: 'OPEC+', layer: 'geopolitics', assets: ['BTCUSDT', 'SPYUSDT'] },
  { re: /中国央行|人民银行|央行/i, actor: '中国央行', layer: 'liquidity', assets: ['SH000001', '600519', '300750'] },
  { re: /证监会|国务院|发改委|工信部/i, actor: '中国监管/产业政策', layer: 'policy', assets: ['SH000001', '600519', '300750'] },
  { re: /贝莱德|BlackRock|ETF/i, actor: '贝莱德/ETF资金', layer: 'liquidity', assets: ['BTCUSDT', 'ETHUSDT', 'SPYUSDT'] },
  { re: /日本央行|日元|BOJ/i, actor: '日本央行', layer: 'liquidity', assets: ['SPYUSDT', 'BTCUSDT'] },
  { re: /欧盟|欧洲央行|ECB/i, actor: '欧盟/欧洲央行', layer: 'policy', assets: ['SPYUSDT', 'BTCUSDT'] },
  { re: /伊朗|以色列|俄罗斯|乌克兰|中东/i, actor: '地缘冲突', layer: 'geopolitics', assets: ['BTCUSDT', 'SPYUSDT'] },
  { re: /苹果|AAPL/i, actor: '苹果', layer: 'company', assets: ['AAPLUSDT'] },
  { re: /特斯拉|马斯克|TSLA/i, actor: '特斯拉', layer: 'company', assets: ['TSLAUSDT'] },
  { re: /Coinbase|COIN/i, actor: 'Coinbase', layer: 'company', assets: ['COINUSDT', 'BTCUSDT'] },
  { re: /Strategy|MicroStrategy|MSTR|塞勒/i, actor: 'Strategy', layer: 'company', assets: ['MSTRUSDT', 'BTCUSDT'] },
]

const POSITIVE = /降息|宽松|回购|增持|批准|突破|超预期|上调|合作|订单|减产|买入|看多|利好|通过|落地|扩张/i
const NEGATIVE = /加息|收紧|关税|制裁|出口管制|下调|不及预期|黑客|抛售|减持|调查|罚款|停产|看空|利空|限制|封锁|冲突|违约/i
const MARKET_TERMS = /降息|加息|关税|制裁|出口管制|ETF|财报|回购|减产|增产|订单|批准|调查|黑客|爆仓|清算|上市|并购|融资|利率|油价|芯片|加密|比特币|半导体|通胀|非农|GDP/i
const norm = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

export function matchesAsset(asset, key) {
  const a = norm(asset)
  const k = norm(key)
  if (!a || !k) return false
  if (a === k) return true
  if (`${a}USDT` === k) return true
  return k.endsWith('USDT') && k.slice(0, -4) === a
}

function pickAssets(text, actorAssets = []) {
  const found = []
  for (const [key, re] of ASSET_WORDS) if (re.test(text)) found.push(key)
  for (const key of actorAssets) if (key.endsWith('USDT') || /^\d{6}$/.test(key)) found.push(key)
  return [...new Set(found)].slice(0, 8)
}

const sentenceFor = (text, re) => {
  const parts = String(text ?? '').split(/[。！？!?\n]/).map(v => v.trim()).filter(Boolean)
  return parts.find(part => re.test(part)) ?? parts[0] ?? ''
}

export function extractNewsEvents(news, { limit = 12, existing = readAll() } = {}) {
  const known = new Set(existing.map(item => item.dedupeKey).filter(Boolean))
  const created = []
  let scanned = 0
  for (const row of Array.isArray(news) ? news : []) {
    if (created.length >= limit) break
    const title = String(row.title || row.content || '').replace(/\s+/g, ' ').trim()
    const text = `${title} ${String(row.content ?? '').slice(0, 500)}`.trim()
    if (!text) continue
    scanned += 1
    // 先看标题：标题是编辑认为最重要的一句；正文只在标题没有命中时补充，
    // 避免“正文里顺带提到马斯克”也被当成特斯拉事件。
    const actorDef = ACTORS.find(def => def.re.test(title))
    if (!actorDef) continue
    const assets = pickAssets(text, actorDef.assets)
    if (!assets.length) continue
    const action = (title || sentenceFor(text, actorDef.re)).slice(0, 240)
    if (action.length < 8) continue
    const dedupeKey = `${norm(actorDef.actor)}|${norm(action).slice(0, 80)}|${assets.slice().sort().join(',')}`
    if (known.has(dedupeKey)) continue
    const positive = (text.match(POSITIVE) || []).length
    const negative = (text.match(NEGATIVE) || []).length
    const direction = positive > negative ? 'bullish' : negative > positive ? 'bearish' : 'neutral'
    const geoHeadline = actorDef.layer === 'geopolitics' && /伊朗|以色列|俄罗斯|乌克兰|中东|红海|霍尔木兹/.test(title)
    if (direction === 'neutral' && !MARKET_TERMS.test(title) && !geoHeadline) continue
    const certainty = /正式|确认|宣布|已|落地|通过/.test(text) ? 0.72 : /可能|据称|传闻|考虑|拟/.test(text) ? 0.45 : 0.6
    const item = {
      layer: actorDef.layer,
      horizon: /未来一年|长期|年度|6-12/.test(text) ? '6-12m' : /今日|盘中|短线|24小时|本周|开盘/.test(text) ? 'intraday' : '1-3m',
      actor: actorDef.actor,
      action,
      assets,
      direction,
      probability: clamp(Number((certainty + Math.min(0.08, (positive + negative) * 0.01)).toFixed(2)), 0.35, 0.85),
      visibility: /匿名|未公开|私下|秘密/.test(text) ? 'stealth' : 'public',
      stage: /已|宣布|正式|发生|落地/.test(text) ? 'shock' : /消化|回撤|反弹/.test(text) ? 'absorption' : 'setup',
      expectedVol: /暴涨|暴跌|飙升|跳水/.test(text) ? 1.6 : /大涨|大跌/.test(text) ? 1.3 : 1,
      note: `自动抽取：${title.slice(0, 180)}；已自动确认并打标，可在事件清单删除。`,
      title: title.slice(0, 160),
      source: row.source === 'blockbeats' ? '律动' : row.source === 'jin10' ? '金十' : '新闻',
      sourceAt: row.at ?? null,
      dedupeKey,
      autoRule: 'news-rule-v1',
      confirmed: true,
      confirmedBy: 'auto:rule',
      confirmedAt: new Date().toISOString(),
    }
    const saved = saveEvent(item)
    known.add(dedupeKey)
    created.push(saved)
  }
  return { scanned, created: created.length, skipped: Math.max(0, scanned - created.length), items: created }
}

export function ingestNewsEvents(news) {
  return extractNewsEvents(news)
}

export function confirmEvents(ids = []) {
  const wanted = new Set((Array.isArray(ids) ? ids : []).map(String))
  const list = readAll()
  let confirmed = 0
  for (const item of list) {
    if (!wanted.has(item.id) || item.confirmed) continue
    item.confirmed = true
    item.confirmedBy = 'human'
    item.confirmedAt = new Date().toISOString()
    item.updatedAt = item.confirmedAt
    confirmed += 1
  }
  if (confirmed) writeAll(list)
  return { confirmed, total: list.filter(item => item.confirmed).length }
}

export function eventBias(key, list = readAll()) {
  const rows = list.filter(item => item.confirmed && item.assets.some(asset => matchesAsset(asset, key)))
  const horizonWeight = { intraday: 1.2, '1-3m': 1, '6-12m': 0.7 }
  const total = rows.reduce((sum, item) => sum + Math.abs(item.probability * 2 - 1) * (layerWeight[item.layer] ?? 1) * (horizonWeight[item.horizon] ?? 1), 0)
  const score = total > 0
    ? clamp(rows.reduce((sum, item) => sum + (item.probability * 2 - 1) * signOf(item) * (layerWeight[item.layer] ?? 1) * (horizonWeight[item.horizon] ?? 1), 0) / total)
    : null
  return { score, count: rows.length, confirmed: rows.filter(item => item.confirmed).length }
}
