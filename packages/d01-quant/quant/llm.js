/**
 * The brain.
 *
 * One job: while a run is live, every N minutes read the whole weather — flows,
 * positioning, crowding, macro tape, the operator's own notes, what the book is
 * carrying — and answer a single question the rule engine cannot answer:
 *
 *   "Right now, who is wrong, and what would the other side of my fill love?"
 *
 * It is deliberately NOT a signal generator and NOT an indicator reader. The
 * rule engine already owns indicators, and so does everyone else on the venue;
 * a model that just re-reads RSI adds nothing but latency. So the prompt sends
 * price/indicator context only as "what the crowd is watching", and asks for
 * human-market reasoning instead: where the incremental money is, which side is
 * crowded, what the cheapest harvest would be, and what would prove it wrong.
 *
 * Its output is bounded on purpose. It can lean the score, raise or lower the
 * entry bar a little, tighten the trailing stop, or pause new entries. It can
 * never choose size, leverage, or place an order, and it is allowed — even
 * encouraged — to say "no edge here" and change nothing.
 *
 * Every call is written to `<archive>/brain/<ts>.json` so a later review can ask
 * "was the model right, and did we follow it".
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { request as netRequest } from '../net.js'
import { archiveDir } from './archive.js'
import { brainContext, trimBrief } from './context.js'
import { loadConfig } from './config.js'
import { stateDir } from './paths.js'

// ---- 1.0.104 LLM token-window ledger / budget --------------------------------
// Every actual paid API call records its usage in <state>/llm-usage.json.
// Periodic jobs (brain 60m, actor/news 60m, meta experiences 6h) share this
// daily budget so an auto-evolution loop can never turn into a runaway bill.
// The file is small and best-effort; losing one accounting write never blocks
// a trading decision.
export function llmUsageFile() { return join(stateDir(), 'llm-usage.json') }
function emptyUsage() { return { version: 1, updatedAt: 0, days: {}, byTask: {}, recent: [] } }
function readLlmUsage() {
  try {
    const raw = JSON.parse(readFileSync(llmUsageFile(), 'utf8'))
    if (!raw || typeof raw !== 'object') return emptyUsage()
    return { ...emptyUsage(), ...raw, days: raw.days && typeof raw.days === 'object' ? raw.days : {}, byTask: raw.byTask && typeof raw.byTask === 'object' ? raw.byTask : {}, recent: Array.isArray(raw.recent) ? raw.recent : [] }
  } catch { return emptyUsage() }
}
function dayKey(at = Date.now()) { return new Date(at).toISOString().slice(0, 10) }
function usageNumbers(usage = {}) {
  const prompt = Number(usage?.prompt_tokens) || 0
  const completion = Number(usage?.completion_tokens) || 0
  const cached = Number(usage?.prompt_cache_hit_tokens ?? usage?.prompt_tokens_details?.cached_tokens) || 0
  const total = Number(usage?.total_tokens) || prompt + completion
  return { prompt, completion, cached, total }
}
/** Record one real API call (exported for tests + diagnostics). */
export function recordLlmUsage({ task = 'generic', model = null, usage = null, ok = true, at = Date.now() } = {}) {
  try {
    const state = readLlmUsage()
    const n = usageNumbers(usage)
    const key = dayKey(at)
    const day = state.days[key] || { calls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, totalTokens: 0 }
    day.calls += 1; day.promptTokens += n.prompt; day.completionTokens += n.completion; day.cachedTokens += n.cached; day.totalTokens += n.total
    state.days[key] = day
    const t = state.byTask[task] || { calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    t.calls += 1; t.promptTokens += n.prompt; t.completionTokens += n.completion; t.totalTokens += n.total
    state.byTask[task] = t
    state.recent = [...(state.recent || []), { at, task, model, ok: Boolean(ok), promptTokens: n.prompt, completionTokens: n.completion, cachedTokens: n.cached, totalTokens: n.total }].slice(-200)
    const keep = Date.now() - 14 * 86400000
    for (const k of Object.keys(state.days)) if (Date.parse(k + 'T00:00:00Z') < keep) delete state.days[k]
    state.updatedAt = at
    mkdirSync(stateDir(), { recursive: true })
    const file = llmUsageFile(); const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(state, null, 2)); renameSync(tmp, file)
    return { ok: true, today: day }
  } catch { return { ok: false } }
}
export function llmUsageStatus(config = loadConfig(), now = Date.now()) {
  const state = readLlmUsage()
  const today = state.days[dayKey(now)] || { calls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, totalTokens: 0 }
  const hourAgo = now - 3600000
  const callsLastHour = (state.recent || []).filter(r => Number(r.at) > hourAgo).length
  const budget = Math.max(0, Number(config?.llm?.dailyTokenBudget ?? 300000) || 0)
  return {
    ok: true, at: now, file: llmUsageFile(), today, budget, remaining: budget > 0 ? Math.max(0, budget - Number(today.totalTokens || 0)) : null,
    callsLastHour, byTaskToday: Object.fromEntries(Object.entries(state.byTask || {}).map(([k, v]) => [k, v])),
    windowMinutes: { brain: Math.max(1, Number(config?.llm?.intervalMin) || 60), actors: Math.max(5, Number(config?.llm?.actorScanMinutes) || 60), metaHours: Math.max(1, Number(config?.llm?.metaEveryHours) || 6) },
    recent: (state.recent || []).slice(-20),
  }
}
function dailyBudgetExceeded(config, now = Date.now()) {
  const budget = Math.max(0, Number(config?.llm?.dailyTokenBudget ?? 300000) || 0)
  if (!(budget > 0)) return null
  const state = readLlmUsage(); const today = state.days[dayKey(now)] || { totalTokens: 0 }
  if (Number(today.totalTokens || 0) < budget) return null
  return { used: Number(today.totalTokens), budget }
}

const STYLES = {
  balanced: '平衡：既不追涨也不逆势，只在筹码和资金给出明确不对称时才加意见。',
  contrarian: '逆向：优先怀疑拥挤的一侧。多数人排队的方向，往往就是最省力的收割方向。',
  trend: '顺势：认资金和趋势的惯性，只在拥挤到极端（资金费率、涨跌分布走极端）时才反向提醒。',
}

const SYSTEM = [
  '你在一家自营交易台做了二十年，现在只做一件事：给一套自动化合约系统的“大脑”做判断。',
  '你不靠指标找方向。你看的是：钱从哪来、谁在接盘、谁被逼到墙角、什么事件会改变接下来几小时的天气。',
  '',
  '硬规则：',
  '1) 只能用输入里给出的数据，加上你自己掌握的历史常识。不许编造新闻、数据、人名、时间或价格。',
  '2) 不预测具体价格，不给仓位、杠杆、下单建议。你只能拨动四个小旋钮：开仓门槛、移动止损松紧、是否暂停开新仓、对个别标的的分数微调。',
  '3) 指标只是“别人在看什么”的证据，不是你自己的理由。只有指标支持、没有资金与筹码配合时，必须给 neutral 并说明。',
  '4) “现在没有优势”是允许而且被鼓励的答案。看不清就给 neutral、conviction 低于 0.4、所有旋钮保持原样。',
  '5) 输入里 missing 列出的数据块你没有，遇到就降低 conviction，不要假装知道。',
  '6) capital 是你的钱：本金、每笔风险、可承受回撤、杠杆都是给定的。仓位上限不是你能改的，但你要用它们判断「现在这套打法是浪费本金还是在增值」。',
  '7) past 是最近几轮的真实收场与「计划 vs 实际」。如果多数轮次没跑完计划时间就停，说明周期或风控本身有问题，这比单笔对错更值得指出；如果上一轮的 lastCall 判断被行情否定，先承认，再决定这一轮要不要更保守。',
  '',
  '内部快速判断（不要输出思考过程，不要写长篇推理）：',
  '① 今天的边际资金是谁？增量（稳定币、ETF 代理、新开户）还是存量对倒、杠杆推动？',
  '② 谁现在在做错？追高的散户、被套的杠杆多头、被逼的空头、还是抢跑的机构？',
  '③ 如果我是对手盘，最省力的收割方式是什么？需要什么样的走势才能触发它？',
  '④ 我手上的仓位和这一轮的进度，最怕哪种走法？',
  '⑤ 反证：出现什么，就说明我上面这套看法是错的？',
  '',
  '输出严格 JSON，不要多余文字。JSON 字段就是最终结论，不能用思考代替回答：',
  '{',
  '  "stance": "risk-on | neutral | risk-off",',
  '  "conviction": 0 到 1 的小数（你对这套判断的把握，不是行情幅度）,',
  '  "tape": "≤40字：今天这段盘的性质（例如：缩量反抽，主力在派发）",',
  '  "crowd": "≤40字：现在谁在做错、错在哪",',
  '  "edge": "≤40字：此刻我的优势来自哪里；没有优势就直说",',
  '  "ifWrong": "≤40字：出现什么就说明我错了",',
  '  "selfAudit": "≤40字：上一轮我判断对了吗？对在哪、错在哪；第一轮就写“无上一轮”",',
  '  "riskPosture": "normal | cautious | freeze（freeze＝暂停开新仓，不动已有仓位）",',
  '  "gateTweak": -0.2 到 0.2 的小数（正数＝提高开仓门槛，更挑；负数＝降低门槛，更积极；不确定给 0）,',
  '  "trailBias": "loosen | keep | tighten（拥挤或脆弱时收紧移动止损；趋势顺滑时放松）",',
  '  "adjust": {"交易对": -0.15}（最多 4 个，绝对值不超过系统给定的 maxTweak；没把握就别写）,',
  '  "veto": ["交易对"]（最多 4 个，只有明显不该碰时才用）,',
  '  "watch": ["≤30字：接下来两三小时盯什么，最多 3 条"],',
  '  "note": "≤50字：用简洁的产品语言概括给操作者"',
  '}',
].join('\n')


const JSON_CONTRACT = [
  '输出契约（最高优先级）：',
  '- 你只输出一个 JSON 对象，不要输出 reasoning_content、思考过程、分析、Markdown 代码围栏或任何前后解释。',
  '- 第一个字符必须是 {，最后一个字符必须是 }；对象必须完整闭合。',
  '- 即使信息不足或没有优势，也必须按给定 schema 给出保守结论（neutral、低 conviction、空数组、0 调整），不能只思考不回答。',
  '- 不要复述输入，不要写“让我想想”“首先/其次”；直接给结论字段。',
  '- 所有字符串字段使用简体中文，短句，不换行。',
].join('\n')

function extractJsonObject(text) {
  const raw = String(text ?? '').trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try { return JSON.parse(raw.slice(start, end + 1)) } catch { return null }
}

function styleLine(style) {
  return STYLES[style] ?? STYLES.balanced
}

export function brainReady(config = loadConfig()) {
  return Boolean(config.llm?.enabled && config.llm?.apiKey && config.llm?.baseUrl)
}

/** Keep the old names so older routes keep working. */
export const llmReady = brainReady

/**
 * Cadence: an interval, plus a hard hourly cap so a short interval can never
 * turn into a runaway bill. A failed hour still counts against the cap — the
 * point is to bound cost, not to be fair to the model.
 */
export function brainDue(state, config = loadConfig()) {
  const minutes = Math.max(1, Number(config.llm?.intervalMin) || 15)
  const cap = Math.max(1, Number(config.llm?.maxCallsPerHour) || 6)
  const hourAgo = Date.now() - 3600000
  const recent = (state?.calls ?? []).filter(stamp => stamp > hourAgo).length
  if (recent >= cap) return false
  if (!state?.lastAt) return true
  return Date.now() - state.lastAt >= minutes * 60000
}

export const llmDue = (state, intervalMin) => brainDue(state, { llm: { intervalMin, maxCallsPerHour: 999 } })

function clampNumber(value, low, high, fallback = null) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Number(Math.max(low, Math.min(high, parsed)).toFixed(3))
}

function shortText(value, limit) {
  if (typeof value !== 'string') return null
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed ? trimmed.slice(0, limit) : null
}

function parseJson(text) {
  const raw = String(text ?? '')
    .trim()
    // Models often wrap the object in a fenced block; keep the insides.
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) {
    const head = raw.replace(/\s+/g, ' ').slice(0, 180)
    throw new Error(`模型没有返回 JSON：${head || '（空回答）'}`)
  }
  return JSON.parse(raw.slice(start, end + 1))
}

/** Everything the model says is untrusted: clamp it before the engine sees it. */
function sanitize(parsed, config) {
  const llm = config.llm ?? {}
  const maxTweak = Number(llm.maxTweak ?? 0.3)
  const gateRange = Number(llm.gateRange ?? 0.2)
  const stance = ['risk-on', 'neutral', 'risk-off'].includes(parsed?.stance) ? parsed.stance : 'neutral'
  const adjust = {}
  for (const [key, value] of Object.entries(parsed?.adjust ?? {})) {
    if (Object.keys(adjust).length >= 4) break
    const clamped = clampNumber(value, -maxTweak, maxTweak)
    if (clamped) adjust[String(key).toUpperCase()] = clamped
  }
  const veto = Array.isArray(parsed?.veto)
    ? parsed.veto.filter(item => typeof item === 'string').map(item => item.toUpperCase()).slice(0, 4)
    : []
  const watch = Array.isArray(parsed?.watch)
    ? parsed.watch.map(item => shortText(item, 40)).filter(Boolean).slice(0, 3)
    : []
  const posture = ['normal', 'cautious', 'freeze'].includes(parsed?.riskPosture) ? parsed.riskPosture : 'normal'
  const gateTweak = llm.allowGate === false ? 0 : clampNumber(parsed?.gateTweak, -gateRange, gateRange, 0) ?? 0
  const trailBias = ['loosen', 'keep', 'tighten'].includes(parsed?.trailBias) ? parsed.trailBias : 'keep'
  return {
    stance,
    conviction: clampNumber(parsed?.conviction, 0, 1, 0.3) ?? 0.3,
    tape: shortText(parsed?.tape, 60),
    crowd: shortText(parsed?.crowd, 60),
    edge: shortText(parsed?.edge, 60),
    ifWrong: shortText(parsed?.ifWrong, 60),
    selfAudit: shortText(parsed?.selfAudit, 60),
    riskPosture: llm.allowFreeze === false && posture === 'freeze' ? 'cautious' : posture,
    gateTweak,
    trailBias: llm.allowTrail === false ? 'keep' : trailBias,
    adjust,
    veto,
    watch,
    note: shortText(parsed?.note, 80),
  }
}

export function brainAuditDir() {
  return join(archiveDir(), 'brain')
}

/** Read the stored verdicts, newest first — the panel and the exporter share this. */
export function brainAudits({ limit = 200 } = {}) {
  const dir = brainAuditDir()
  let names = []
  try {
    names = readdirSync(dir).filter(name => name.endsWith('.json'))
  } catch {
    return []
  }
  const rows = []
  for (const name of names) {
    try {
      const row = JSON.parse(readFileSync(join(dir, name), 'utf8'))
      rows.push({
        at: row.at ?? Number(name.replace(/\.json$/, '')) ?? null,
        stance: row.stance ?? row.bias ?? null,
        conviction: row.conviction ?? null,
        gateTweak: row.gateTweak ?? null,
        trailBias: row.trailBias ?? null,
        riskPosture: row.riskPosture ?? null,
        tape: row.tape ?? null,
        crowd: row.crowd ?? null,
        edge: row.edge ?? null,
        ifWrong: row.ifWrong ?? null,
        selfAudit: row.selfAudit ?? null,
        watch: row.watch ?? null,
        note: row.note ?? null,
        model: row.model ?? null,
        finishReason: row.finishReason ?? null,
        error: row.error ?? null,
        chars: row.brief?.chars ?? null,
        runs: row.brief?.book?.run ? 1 : null,
      })
    } catch {
      /* a half-written verdict is not worth failing the list */
    }
  }
  return rows.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, Math.max(1, Number(limit) || 200))
}

export function clearBrainAudits() {
  const dir = brainAuditDir()
  let removed = 0
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue
      try {
        unlinkSync(join(dir, name))
        removed += 1
      } catch {
        /* keep going: one locked file is not a reason to stop */
      }
    }
  } catch {
    return { ok: true, removed }
  }
  return { ok: true, removed }
}

function audit(result) {
  try {
    const config = loadConfig()
    if (config?.llm?.keepAudit === false) return
    const keep = Math.max(20, Math.min(5000, Number(config?.llm?.auditMax ?? 200) || 200))
    const dir = brainAuditDir()
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${Date.now()}.json`), JSON.stringify(result, null, 2), 'utf8')
    const files = readdirSync(dir).filter(name => name.endsWith('.json')).sort()
    for (const name of files.slice(0, Math.max(0, files.length - keep))) {
      try {
        unlinkSync(join(dir, name))
      } catch {
        /* a locked file is not worth failing the call */
      }
    }
  } catch {
    /* auditing is best effort, never a reason to skip a decision */
  }
}


/**
 * One JSON-only chat call shared by the brain, coach, audit and actors.
 * Reasoning models can burn the whole budget on `reasoning_content`; this
 * helper budgets for that, parses JSON out of either field, retries with a
 * larger budget, then falls back to a non-reasoning model when configured.
 */
export async function requestJson({
  config = loadConfig(),
  system = '',
  user = '',
  maxTokens = 16000,
  temperature = 0.2,
  timeout = null,
  task = 'generic',
} = {}) {
  const cfg = config?.llm ?? {}
  const exhausted = dailyBudgetExceeded(config)
  if (exhausted) {
    const error = new Error(`LLM 日 token 预算已用尽（${exhausted.used}/${exhausted.budget}，task=${task}）；自动任务本日剩余时间暂停，次日 UTC 自动恢复，可在设置调高 dailyTokenBudget`)
    error.code = 'LLM_DAILY_BUDGET'
    throw error
  }
  const model = cfg.model || 'deepseek-chat'
  const isReasoner = /reasoner|r1|think|flash|v4/i.test(model)
  const cap = isReasoner ? 64000 : 8192
  const configured = Number(cfg.maxTokens) || 0
  let budget = Math.max(8000, Math.min(cap, Number(maxTokens) || configured || (isReasoner ? 16000 : 6000)))
  const wait = Math.max(60000, Number(timeout ?? cfg.timeoutMs ?? 120000))
  const problems = []
  let lastReasoning = 0

  async function call(useModel, tokens, extra = '') {
    const body = JSON.stringify({
      model: useModel,
      temperature,
      max_tokens: tokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: `${user}${extra}` },
      ],
    })
    const raw = await netRequest(`${String(cfg.baseUrl ?? '').replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body,
      timeout: wait,
      useProxy: true,
    })
    const payload = typeof raw === 'string' ? JSON.parse(raw) : raw
    const choice = payload?.choices?.[0] ?? null
    const content = String(choice?.message?.content ?? '')
    const reasoning = String(choice?.message?.reasoning_content ?? '')
    lastReasoning = reasoning.length
    recordLlmUsage({ task, model: useModel, usage: payload?.usage ?? null, ok: Boolean(choice) })
    return { payload, choice, content, reasoning, tokens, model: useModel }
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const extra = attempt === 0
      ? ''
      : '\n\n上一次回答没有给出完整 JSON（只有思考或被截断）。这次停止思考，直接输出一个完整、闭合的 JSON 对象。'
    let r
    try {
      r = await call(model, budget, extra)
    } catch (error) {
      problems.push(`${model}@${budget}: ${String(error?.message ?? error).slice(0, 160)}`)
      budget = Math.min(cap, budget * 2)
      continue
    }
    // Some providers put the JSON into reasoning_content and leave content empty.
    let candidate = r.content.trim()
    if (!candidate && r.reasoning.trim()) {
      const fromReasoning = extractJsonObject(r.reasoning)
      if (fromReasoning) candidate = JSON.stringify(fromReasoning)
    }
    if (candidate) {
      try {
        const parsed = parseJson(candidate)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return {
            json: parsed,
            meta: {
              model: r.model,
              finish: r.choice?.finish_reason ?? null,
              maxTokens: r.tokens,
              reasoningChars: r.reasoning.length,
              usage: r.payload?.usage ?? null,
            },
          }
        }
      } catch (error) {
        problems.push(`${r.model}@${r.tokens}: ${String(error?.message ?? error).slice(0, 160)}`)
      }
    } else {
      problems.push(`${r.model}@${r.tokens}: 空 content${r.reasoning ? `，reasoning ${r.reasoning.length} 字` : ''}`)
    }
    if (r.tokens < cap) budget = Math.min(cap, r.tokens * 2)
    else break
  }

  const fallback = String(cfg.fallbackModel ?? '').trim() || (isReasoner ? 'deepseek-chat' : '')
  if (fallback && fallback !== model) {
    const tokens = Math.max(8000, Math.min(8192, budget))
    try {
      const r = await call(fallback, tokens, '\n\n请直接输出结论 JSON，不要输出任何思考过程。')
      const candidate = r.content.trim() || (r.reasoning.trim() ? JSON.stringify(extractJsonObject(r.reasoning) ?? '') : '')
      if (candidate) {
        const parsed = parseJson(candidate)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return {
            json: parsed,
            meta: { model: r.model, finish: r.choice?.finish_reason ?? null, maxTokens: r.tokens, reasoningChars: r.reasoning.length, usage: r.payload?.usage ?? null },
          }
        }
      }
      problems.push(`${fallback}: 仍然没有 JSON`)
    } catch (error) {
      problems.push(`${fallback}: ${String(error?.message ?? error).slice(0, 160)}`)
    }
  }
  throw new Error(`模型没有给出 JSON 结论（${problems.join(' | ')}；最后 reasoning ${lastReasoning} 字）。已自动加倍预算并尝试降级模型，仍失败。`)
}

/**
 * Ask the brain once. Never throws: a failed call leaves the engine running on
 * pure quant rules and the operator sees the error in the run log.
 */
export async function consult({ instruments = [], summary = null, session = null, progress = null, risk = null, last = null, config = loadConfig(), reason = 'interval' } = {}) {
  const startedAt = Date.now()
  if (!brainReady(config)) return { ok: false, error: '盘面大脑没启动：设置 → 盘面大脑，先打开开关并填入 Key', latencyMs: 0 }
  let brief = null
  try {
    brief = trimBrief(await brainContext({ instruments, summary, session, progress, risk, config, last }))
  } catch (error) {
    return { ok: false, error: `上下文采集失败：${String(error?.message ?? error)}`, latencyMs: Date.now() - startedAt }
  }
  const result = await requestJson({
    config,
    task: 'brain',
    system: `${SYSTEM}\n\n${JSON_CONTRACT}`,
    user: `触发原因：${reason}\n\n盘面简报：\n${JSON.stringify(brief)}`,
    maxTokens: Math.max(16000, Number(config.llm.maxTokens ?? 16000)),
    temperature: 0.35,
  }).catch(error => ({ error }))

  try {
    if (result.error) throw result.error
    const parsed = result.json
    const shaped = sanitize(parsed, config)
    const answer = {
      ok: true,
      at: Date.now(),
      latencyMs: Date.now() - startedAt,
      model: result.meta.model ?? config.llm.model,
      usage: result.meta.usage ?? null,
      finishReason: result.meta.finish,
      maxTokens: result.meta.maxTokens,
      reasoningChars: result.meta.reasoningChars ?? 0,
      reason,
      briefChars: JSON.stringify(brief).length,
      ...shaped,
      bias: shaped.stance,
    }
    audit({ ...answer, brief })
    return answer
  } catch (error) {
    const failure = { ok: false, at: Date.now(), latencyMs: Date.now() - startedAt, error: String(error?.message ?? error), reason, maxTokens: result?.meta?.maxTokens ?? null, reasoningChars: result?.meta?.reasoningChars ?? null }
    audit({ ...failure, brief })
    return failure
  }
}

/** Legacy name used by the older `/d01/api/llm/test` route. */
export const decide = consult

/**
 * 通用 JSON 补全：给剧本分析、数据补全等“非交易决策”场景复用同一套
 * config.llm（baseUrl / apiKey / model），避免各处再读一套模型设置。
 */
export async function completeJson({ system = '只输出严格 JSON，不要解释。', user = '', maxTokens = 16000, task = 'generic' } = {}) {
  const config = loadConfig()
  if (!brainReady(config)) throw new Error('LLM 未启用或缺少 apiKey，请在量化设置里配置模型')
  const result = await requestJson({ config, task, system: `${system}\n\n${JSON_CONTRACT}`, user, maxTokens })
  return result.json
}
