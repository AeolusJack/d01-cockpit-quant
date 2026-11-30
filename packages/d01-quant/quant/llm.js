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
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { request as netRequest } from '../net.js'
import { archiveDir } from './archive.js'
import { brainContext, trimBrief } from './context.js'
import { loadConfig } from './config.js'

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
  '内部按这个顺序想（不要输出思考过程）：',
  '① 今天的边际资金是谁？增量（稳定币、ETF 代理、新开户）还是存量对倒、杠杆推动？',
  '② 谁现在在做错？追高的散户、被套的杠杆多头、被逼的空头、还是抢跑的机构？',
  '③ 如果我是对手盘，最省力的收割方式是什么？需要什么样的走势才能触发它？',
  '④ 我手上的仓位和这一轮的进度，最怕哪种走法？',
  '⑤ 反证：出现什么，就说明我上面这套看法是错的？',
  '',
  '输出严格 JSON，不要多余文字：',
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
  '  "note": "≤50字：给操作者的一句话，说人话"',
  '}',
].join('\n')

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
  const url = `${String(config.llm.baseUrl ?? '').replace(/\/$/, '')}/chat/completions`
  // Reasoning models spend most of the budget thinking, so both knobs are floors
  // rather than the old 900 tokens / 25 seconds, which returned an empty content.
  const timeout = Math.max(60000, Number(config.llm.timeoutMs ?? 90000))
  let maxTokens = Math.max(1600, Number(config.llm.maxTokens ?? 3000))

  async function askOnce() {
    const body = JSON.stringify({
      model: config.llm.model || 'deepseek-chat',
      temperature: 0.35,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: `${SYSTEM}\n\n当前风格设定：${styleLine(config.llm.style)}` },
        { role: 'user', content: `触发原因：${reason}\n\n盘面简报：\n${JSON.stringify(brief)}` },
      ],
    })
    const text = await netRequest(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.llm.apiKey}` },
      body,
      timeout,
      useProxy: true,
    })
    const payload = JSON.parse(String(text))
    const choice = payload?.choices?.[0] ?? null
    return {
      payload,
      finish: choice?.finish_reason ?? null,
      content: String(choice?.message?.content ?? ''),
      reasoning: String(choice?.message?.reasoning_content ?? ''),
    }
  }

  try {
    let attempt = await askOnce()
    if ((attempt.finish === 'length' || !attempt.content.trim()) && maxTokens < 8000) {
      maxTokens = Math.min(8000, maxTokens * 2)
      attempt = await askOnce()
    }
    if (!attempt.content.trim()) {
      throw new Error(
        attempt.reasoning
          ? `模型只写了思考过程（${attempt.reasoning.length} 字）就结束了，没有给结论；把 max_tokens 调大或换非推理模型`
          : `模型返回空回答（finish_reason=${attempt.finish ?? 'unknown'}，max_tokens=${maxTokens}）`,
      )
    }
    const parsed = parseJson(attempt.content)
    const shaped = sanitize(parsed, config)
    const answer = {
      ok: true,
      at: Date.now(),
      latencyMs: Date.now() - startedAt,
      model: attempt.payload?.model ?? config.llm.model,
      usage: attempt.payload?.usage ?? null,
      finishReason: attempt.finish,
      maxTokens,
      reason,
      briefChars: JSON.stringify(brief).length,
      ...shaped,
      // The old one-shot test route speaks in bias terms; keep it working.
      bias: shaped.stance,
    }
    audit({ ...answer, brief })
    return answer
  } catch (error) {
    const failure = { ok: false, at: Date.now(), latencyMs: Date.now() - startedAt, error: String(error?.message ?? error), reason, maxTokens }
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
export async function completeJson({ system = '只输出严格 JSON，不要解释。', user = '', maxTokens = 1600 } = {}) {
  const config = loadConfig()
  if (!brainReady(config)) throw new Error('LLM 未启用或缺少 apiKey，请在量化设置里配置模型')
  const base = { model: config.llm.model || 'deepseek-chat', temperature: 0.2, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }
  let lastText = ''
  let budget = Math.max(800, Number(maxTokens) || 1600)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await netRequest(`${String(config.llm.baseUrl).replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.llm.apiKey}` },
      body: JSON.stringify({ ...base, max_tokens: budget }),
      timeout: Math.max(60000, Number(config.llm.timeoutMs ?? 90000)),
      useProxy: true,
    })
    const body = typeof response === 'string' ? JSON.parse(response) : response
    const text = body?.choices?.[0]?.message?.content ?? ''
    lastText = String(text)
    const match = lastText.match(/\{[\s\S]*\}/)
    if (match) return JSON.parse(match[0])
    // 推理型模型可能把预算耗在 reasoning 上，内容为空；加倍预算再要一次。
    budget = Math.min(8000, budget * 2)
  }
  throw new Error(`模型没有返回 JSON：${lastText.slice(0, 160) || '（空内容）'}`)
}
