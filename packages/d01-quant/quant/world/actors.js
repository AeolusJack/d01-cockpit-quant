// 人物 / 政策剧本的自动分析层：
// 抓公开新闻标题 → 规则识别 actor/action/impact → 生成草稿 → 自动确认写入 scenarios。
// 1.0.104: 不等待人工确认；人工可在剧本页删除/否决。LLM 只在“出现新标题”的
// 60 分钟窗口里批量调用一次（旧标题缓存跳过），避免每轮重复烧 token。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { listScenarios, saveScenario } from './scenarios.js'
import { brainReady, completeJson } from '../llm.js'
import { loadConfig } from '../config.js'
import { stateDir } from '../paths.js'

const FILE = () => join(stateDir(), 'world-drafts.json')
const CACHE_FILE = () => join(stateDir(), 'world-llm-cache.json')
const RULES = [
  { kind: 'policy', actor: '美联储', match: /美联储|鲍威尔|FOMC|联邦基金利率/, bullish: /降息|鸽派|暂停加息|宽松/, bearish: /加息|鹰派|缩表|推迟降息/, assets: ['BTC', 'QQQ', 'SPY', 'GLD'], trigger: 'FOMC 声明或点阵图变化', invalidation: '通胀与就业数据反向' },
  { kind: 'policy', actor: '中国央行', match: /央行|人民银行|降准|降息|MLF|LPR/, bullish: /降准|降息|宽松|投放/, bearish: /收紧|回笼|上调/, assets: ['000001', '399001', 'HSI', 'CNY'], trigger: '公开市场操作或 LPR 调整', invalidation: '信贷与汇率数据反向' },
  { kind: 'policy', actor: '美国政府', match: /特朗普|白宫|关税|贸易战|制裁|出口管制/, bullish: /豁免|谈判|缓和|达成协议/, bearish: /加征|制裁|管制|脱钩/, assets: ['SPY', 'QQQ', 'BTC', 'CNY'], trigger: '行政令、关税清单或谈判结果', invalidation: '政策豁免或延期' },
  { kind: 'policy', actor: 'OPEC+', match: /OPEC|欧佩克|减产|增产|原油产量/, bullish: /减产|延长减产/, bearish: /增产|退出减产/, assets: ['CL00Y', 'USO', 'XLE'], trigger: '部长级会议或产量配额', invalidation: '实际出口与库存反向' },
  { kind: 'actor', actor: '英伟达/黄仁勋', match: /英伟达|黄仁勋|NVIDIA|GPU|算力/, bullish: /订单|超预期|扩产|新品/, bearish: /砍单|调查|禁令|不及预期/, assets: ['NVDA', 'AMD', 'SMH', 'QQQ'], trigger: '财报、指引或供应链消息', invalidation: '订单与交付数据反向' },
  { kind: 'actor', actor: '马斯克/特斯拉', match: /马斯克|特斯拉|Tesla|FSD|Robotaxi/, bullish: /交付超预期|获批|新车型|订单/, bearish: /召回|调查|降价|交付不及/, assets: ['TSLA', 'QQQ'], trigger: '交付、财报或监管决定', invalidation: '交付与毛利率反向' },
  { kind: 'actor', actor: '苹果', match: /苹果|Apple|iPhone|库克/, bullish: /销量超预期|新品|回购/, bearish: /砍单|调查|需求疲软/, assets: ['AAPL', 'QQQ'], trigger: '财报、供应链或监管消息', invalidation: '销量与供应链数据反向' },
  { kind: 'actor', actor: '台积电/半导体', match: /台积电|TSMC|半导体|芯片|晶圆/, bullish: /扩产|订单|涨价|供不应求/, bearish: /砍单|库存|禁令|降价/, assets: ['TSM', 'NVDA', 'SMH'], trigger: '产能、订单或出口管制', invalidation: '库存与资本开支反向' },
  { kind: 'policy', actor: '日本央行', match: /日本央行|BOJ|日元|植田/, bullish: /宽松|维持利率/, bearish: /加息|收紧|干预/, assets: ['N225', 'JPY', 'TLT'], trigger: 'BOJ 会议或汇率干预', invalidation: '通胀与工资数据反向' },
]
let lastScan = 0
let lastError = null

function load() { try { const data = JSON.parse(readFileSync(FILE(), 'utf8')); return Array.isArray(data.items) ? data.items : [] } catch { return [] } }
function save(items) { mkdirSync(dirname(FILE()), { recursive: true }); writeFileSync(FILE(), JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), items: items.slice(-120) }, null, 2)) }
function hash(text) { let h = 0; for (const ch of text) h = ((h << 5) - h + ch.charCodeAt(0)) | 0; return Math.abs(h).toString(36) }
function newsKey(item) { return hash(`${item?.title ?? ''}|${item?.url ?? ''}`) }
function loadLlmCache() { try { const c = JSON.parse(readFileSync(CACHE_FILE(), 'utf8')); return { seen: c?.seen && typeof c.seen === 'object' ? c.seen : {}, lastLlmAt: Number(c?.lastLlmAt) || 0 } } catch { return { seen: {}, lastLlmAt: 0 } } }
function saveLlmCache(cache) {
  try {
    const cut = Date.now() - 7 * 86400000
    const seen = Object.fromEntries(Object.entries(cache.seen || {}).filter(([, at]) => Number(at) > cut).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, 2000))
    mkdirSync(stateDir(), { recursive: true })
    writeFileSync(CACHE_FILE(), JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), seen, lastLlmAt: cache.lastLlmAt || 0 }, null, 2))
  } catch { /* cache is best effort */ }
}

async function fetchNews() {
  try {
    const response = await fetch('https://np-listapi.eastmoney.com/comm/web/getNewsByColumns?client=web&biz=web_news_col&column=345&order=1&needInteractData=0&page_index=1&page_size=20&req_trace=1', { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(9000) })
    if (response.ok) {
      const body = await response.json()
      const list = body?.data?.list ?? []
      if (list.length) return list.map(item => ({ title: String(item.title ?? ''), summary: String(item.summary ?? ''), url: String(item.url ?? item.uniqueUrl ?? ''), source: '东方财富', at: item.showTime ?? item.date ?? '' }))
    }
  } catch { /* 换新浪 */ }
  try {
    const response = await fetch('https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=2516&num=20&versionNumber=1.2.8', { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(9000) })
    if (!response.ok) return []
    const body = await response.json()
    return (body?.result?.data ?? []).map(item => ({ title: String(item.title ?? ''), summary: String(item.intro ?? ''), url: String(item.url ?? ''), source: '新浪财经', at: item.ctime ?? '' }))
  } catch { return [] }
}

function normalizeLlm(result, news) {
  const items = Array.isArray(result?.items) ? result.items : []
  return items.slice(0, 6).map(item => {
    const headline = String(item.headline ?? '').slice(0, 180)
    const source = news.find(row => headline && (row.title.includes(headline.slice(0, 12)) || headline.includes(row.title.slice(0, 12)))) ?? {}
    const kind = item.kind === 'actor' || item.kind === 'company' ? 'actor' : 'policy'
    return {
      id: `dr_${hash(`${kind}|${item.actor}|${item.action}|${headline}`)}`,
      kind,
      actor: String(item.actor ?? '未知角色').slice(0, 40),
      action: String(item.action ?? '待确认动作').slice(0, 80),
      impact: ['bullish', 'bearish', 'neutral'].includes(item.impact) ? item.impact : 'neutral',
      probability: Math.min(0.85, Math.max(0.25, Number(item.probability) || 0.5)),
      horizon: ['1-3m', '6-12m', '1y+'].includes(item.horizon) ? item.horizon : '1-3m',
      assets: Array.isArray(item.assets) ? item.assets.map(v => String(v).toUpperCase()).slice(0, 10) : [],
      trigger: String(item.trigger ?? '待补充触发条件').slice(0, 120),
      invalidation: String(item.invalidation ?? '待补充失效条件').slice(0, 120),
      source: source.source ?? '模型分析', sourceUrl: source.url ?? '', headline,
      note: String(item.reason ?? '').slice(0, 200),
      origin: 'llm', confirmed: false, createdAt: new Date().toISOString(),
    }
  })
}

async function analyzeWithLlm(news) {
  if (!brainReady()) return { items: [], error: 'LLM 未启用或缺少 apiKey，使用规则识别' }
  const digest = news.slice(0, 20).map((item, index) => `${index + 1}. ${item.title}\n${item.summary.slice(0, 140)}`).join('\n')
  const result = await completeJson({
    task: 'actors',
    maxTokens: 4500,
    system: [
      '你是全球宏观与资本市场的情景分析员。只依据用户给的新闻标题与摘要，不编造事实、人名、数字或网址。',
      '把新闻拆成“谁（actor）—做了什么/可能做什么（action）—偏多还是偏空（impact）—影响哪些标的—什么触发—什么失效”。',
      '只输出严格 JSON：{"items":[{"kind":"policy|actor","actor":"","action":"","impact":"bullish|bearish|neutral","probability":0.5,"horizon":"1-3m|6-12m|1y+","assets":["BTC"],"trigger":"","invalidation":"","headline":"引用输入里的原句","reason":"≤80字"}]}',
      '最多 5 条；没有明确角色与动作就返回 {"items":[]}。不要输出交易建议。',
    ].join('\n'),
    user: `今天是 ${new Date().toISOString().slice(0, 10)}。新闻：\n${digest}`,
  })
  return { items: normalizeLlm(result, news), error: null }
}

function draftsFromNews(news) {
  const drafts = []
  for (const item of news) {
    const text = `${item.title} ${item.summary}`
    for (const rule of RULES) {
      if (!rule.match.test(text)) continue
      const bullish = rule.bullish.test(text)
      const bearish = rule.bearish.test(text)
      if (!bullish && !bearish) continue
      const action = (text.match(rule.bullish) ?? text.match(rule.bearish) ?? [''])[0].slice(0, 24) || (bullish ? '偏多信号' : '偏空信号')
      const impact = bullish && !bearish ? 'bullish' : bearish && !bullish ? 'bearish' : 'neutral'
      const id = `dr_${hash(`${rule.actor}|${action}|${item.title}`)}`
      drafts.push({
        id, kind: rule.kind, actor: rule.actor, action, impact,
        probability: impact === 'neutral' ? 0.45 : 0.6, horizon: '1-3m',
        assets: rule.assets, trigger: rule.trigger, invalidation: rule.invalidation,
        source: item.source, sourceUrl: item.url, headline: item.title,
        note: item.summary.slice(0, 160), confirmed: false, createdAt: new Date().toISOString(),
      })
    }
  }
  // 同一 actor 只留最新一条，按标题去重
  const seen = new Set(), unique = []
  for (const draft of drafts.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))) {
    if (seen.has(draft.actor) || seen.has(draft.id)) continue
    seen.add(draft.actor); seen.add(draft.id); unique.push(draft)
  }
  return unique.slice(0, 8)
}

export async function scanActorDrafts({ force = false } = {}) {
  const now = Date.now()
  const cfg = loadConfig()
  const windowMin = Math.max(5, Number(cfg.llm?.actorScanMinutes ?? 60) || 60)
  if (!force && now - lastScan < windowMin * 60 * 1000) return { created: [], cached: true }
  lastScan = now
  const news = await fetchNews()
  if (!news.length) { lastError = '新闻源暂不可用'; return { created: [], error: lastError } }
  const existing = new Set(listScenarios().map(item => item.id))
  const current = load()
  const currentIds = new Set(current.map(item => item.id))
  let llmDrafts = []
  let llmError = null
  let llmSkipped = null
  let llmBatch = 0
  const cache = loadLlmCache()
  const fresh = news.filter(item => !cache.seen[newsKey(item)]).slice(0, 20)
  // Token window: only send headlines we have never sent before, batched in one
  // request. No new headlines → zero LLM calls this window.
  if (!fresh.length) {
    llmSkipped = 'no-new-headlines'
  } else {
    llmBatch = fresh.length
    try {
      const llm = await analyzeWithLlm(fresh)
      llmDrafts = llm.items
      llmError = llm.error
      for (const item of fresh) cache.seen[newsKey(item)] = now
      cache.lastLlmAt = now
      saveLlmCache(cache)
    } catch (err) { llmError = `模型分析失败：${String(err?.message ?? err).slice(0, 120)}` }
  }
  const ruleDrafts = draftsFromNews(news)
  const merged = [...llmDrafts, ...ruleDrafts]
  const seen = new Set()
  const created = merged.filter(item => {
    if (existing.has(item.id) || currentIds.has(item.id) || seen.has(item.id)) return false
    seen.add(item.id); return true
  })
  if (created.length) save([...current, ...created])
  lastError = llmError
  const auto = autoConfirmDrafts({ force: true })
  return { created, scanned: news.length, llm: Boolean(llmDrafts.length), llmSkipped, llmBatch, llmError, auto }
}

const INFLUENCE = [
  [/美联储|鲍威尔|FOMC|白宫|特朗普|美国政府|OPEC|欧佩克/, 0.92],
  [/中国央行|人民银行|日本央行|BOJ|财政部/, 0.82],
  [/英伟达|黄仁勋|NVIDIA|台积电|TSMC/, 0.76],
  [/苹果|特斯拉|马斯克/, 0.68],
]
export function influenceOf(draft = {}) {
  const rule = INFLUENCE.find(([pattern]) => pattern.test(`${draft.actor ?? ''} ${draft.headline ?? ''}`))
  const confidence = Number(draft.confidence ?? 60) / 100
  return Number(Math.min(1, (rule?.[1] ?? 0.5) + Math.max(0, confidence - 0.5) * 0.2).toFixed(2))
}
export function autoConfirmDrafts({ now = Date.now(), force = false } = {}) {
  const items = load()
  const keep = []
  const confirmed = []
  const expired = []
  for (const draft of items) {
    const ageHours = Math.max(0, (now - Date.parse(draft.createdAt ?? new Date(now).toISOString())) / 3600000)
    const influence = influenceOf(draft)
    const ttl = influence >= 0.75 ? 4 : influence >= 0.55 ? 12 : 24
    if (force || (ageHours >= ttl && influence >= 0.6)) {
      const scenario = saveScenario({ ...draft, confirmed: true, confirmedBy: 'auto', confirmedAt: new Date(now).toISOString(), autoRule: `影响力 ${influence} · 自动确认（人工可删除/否决）` })
      confirmed.push({ id: draft.id, actor: draft.actor, influence, scenarioId: scenario.id })
    } else if (ageHours >= 24) {
      expired.push({ id: draft.id, actor: draft.actor, influence })
    } else {
      keep.push(draft)
    }
  }
  save(keep)
  return { confirmed, expired, pending: keep.length }
}

export function listActorDrafts() { return load().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) }
export function discardActorDraft(id) { save(load().filter(item => item.id !== id)) }
export function confirmActorDraft(id) {
  const draft = load().find(item => item.id === id)
  if (!draft) throw new Error('草稿不存在')
  const scenario = saveScenario({ ...draft, confirmed: true, confirmedBy: 'human', confirmedAt: new Date().toISOString(), source: `${draft.source} · ${draft.sourceUrl || draft.headline}` })
  discardActorDraft(id)
  return scenario
}
export function actorDraftSummary() { const items = load(); return { total: items.length, policy: items.filter(item => item.kind === 'policy').length, actor: items.filter(item => item.kind === 'actor').length, llmReady: brainReady(), error: lastError, items: items.map(item => ({ ...item, influence: influenceOf(item), ttlHours: influenceOf(item) >= 0.75 ? 4 : influenceOf(item) >= 0.55 ? 12 : 24 })) } }
