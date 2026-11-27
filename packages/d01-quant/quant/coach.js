/**
 * Coach: ask the model to read your trading record and tune the machine.
 *
 * This is *not* the per-tick LLM overlay (`llm.js`, which nudges one score and
 * may never size a position). The coach runs once, when you press start: it
 * reads a **digest** of past runs, closed trades and your own notes, then
 * proposes a small, whitelisted patch to parameters and rule weights.
 *
 * Two design constraints, both deliberate:
 *
 * 1. **Bounded context.** Raw history grows without limit; a model call cannot.
 *    The digest folds N runs into one line each, aggregates every trade into
 *    reason/regime buckets, and keeps the newest K notes — then trims to a hard
 *    character budget. Nothing is sent that hasn't been summarised first.
 * 2. **Never silent.** A suggestion is written to disk and shown to you before
 *    it is applied. Applying is a separate, explicit step.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { request } from '../net.js'
import { archiveDir, getSession as archivedSession, listSessions } from './archive.js'
import { loadConfig, saveConfig } from './config.js'
import { listNotes, addNote } from './notes.js'
import { setStrategyWeight, toggleStrategy, strategyLibrary } from './library.js'

export const DIGEST_LIMITS = { sessions: 8, notes: 12, chars: 11000, noteChars: 160 }

const SYSTEM = [
  '你是一套合约量化系统的交易教练。你会收到这份系统的「阶段性摘要」：最近几轮运行的结果、成交聚合、以及使用者自己写的交易笔记。',
  '你的任务是让这套系统下一轮表现更好，而不是解释行情。请遵守：',
  '1) 只用摘要里出现过的证据下结论；证据不足就说「观察」，不要编。',
  '2) 建议必须落在给定的可调项里，并给出方向与幅度；幅度要小（参数一次只动一档，规则权重一次不超过 ±0.3）。',
  '3) 笔记里写到的纪律（比如「不要追高」「只做趋势阶段」）优先级高于统计结果，因为那是使用者本人的判断。',
  '4) 不要给出仓位大小、杠杆倍数、价格目标，这些不归你调。',
  '只输出 JSON，不要解释过程：',
  '{"verdict":"一句话结论，40 字内",',
  ' "patch":{"riskNegativeAction":"derisk|freeze|stop|null","trail":{"beAtR":1,"trailAtR":1.6,"trailR":0.8},"maxTrades":40,"onStop":"keep|close"},',
  ' "weights":{"trend":0.8},"disable":["momentum"],',
  ' "journal":["给使用者看的一条洞察，60 字内"],',
  ' "risks":["下一轮最需要盯的一件事，40 字内"]}',
].join('\n')

function settings() {
  const config = loadConfig()
  return { config, llm: config.llm ?? {} }
}

function coachDir() {
  const dir = join(archiveDir(), 'coach')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function clip(text, limit) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

function dayOf(ts) {
  return new Date(ts ?? Date.now()).toISOString().slice(0, 10)
}

/**
 * Build the bounded digest. Everything the model sees comes from here, so this
 * function is also the answer to "what exactly got sent to the model?".
 */
export function digest(limits = {}) {
  const budget = { ...DIGEST_LIMITS, ...limits }
  const rows = listSessions(budget.sessions)
  const runs = rows.map(row => {
    const record = archivedSession(row.id)
    const review = record?.review ?? null
    const trades = Array.isArray(record?.summary?.recentTrades) ? record.summary.recentTrades : []
    return { row, review, trades }
  })

  // Every closed trade in the window, aggregated — not one line per trade.
  const byReason = {}
  const byRegime = {}
  let wins = 0
  let total = 0
  let pnl = 0
  for (const { trades } of runs) {
    for (const trade of trades) {
      const value = Number(trade?.pnl ?? 0)
      total += 1
      pnl += value
      if (value > 0) wins += 1
      const reason = String(trade?.reason ?? 'unknown')
      const bucket = byReason[reason] ?? { n: 0, pnl: 0, wins: 0 }
      bucket.n += 1
      bucket.pnl += value
      if (value > 0) bucket.wins += 1
      byReason[reason] = bucket
      const regime = String(trade?.regime ?? 'unknown')
      const rb = byRegime[regime] ?? { n: 0, pnl: 0, wins: 0 }
      rb.n += 1
      rb.pnl += value
      if (value > 0) rb.wins += 1
      byRegime[regime] = rb
    }
  }

  const notes = listNotes({ limit: budget.notes })
  const config = loadConfig()
  const library = strategyLibrary()

  const payload = {
    说明: '这是阶段性摘要，不是原始数据。每轮一行，成交已按原因与阶段聚合。',
    当前参数: {
      风险动作: config.risk?.negative?.action ?? null,
      移动止损: config.exitPolicy?.trail ?? null,
      停止时平仓: config.exitPolicy?.onStop ?? 'keep',
      默认最多笔数: 40,
      门槛: { crypto: 0.24, us: 0.24, cn: 0.18 },
    },
    规则库: {
      内置: (library.builtin ?? []).map(rule => rule.id),
      自定义: (library.custom ?? []).map(rule => rule.id),
      已关闭: library.disabled ?? [],
      权重: library.weights ?? {},
    },
    最近轮次: runs.map(({ row, review }) => ({
      开始: row.startedAt ? new Date(row.startedAt).toLocaleString('zh-CN', { hour12: false }) : null,
      停止原因: row.stopReason,
      盈亏U: row.pnl,
      笔数: row.trades,
      胜率: row.winRate,
      复盘: (review?.findings ?? []).map(line => clip(line, 90)),
      本轮投票规则: (review?.strategies ?? []).slice(0, 4).map(rule => `${rule.id}×${rule.hits}`),
      建议: (review?.nextIdeas ?? []).map(line => clip(line, 80)),
    })),
    成交聚合: {
      合计: { 笔数: total, 胜率: total ? Math.round((wins / total) * 100) : null, 净额U: Number(pnl.toFixed(2)) },
      按退出原因: Object.entries(byReason).map(([reason, bucket]) => ({ 原因: reason, 笔数: bucket.n, 净额U: Number(bucket.pnl.toFixed(2)), 胜率: Math.round((bucket.wins / bucket.n) * 100) })),
      按阶段: Object.entries(byRegime).map(([regime, bucket]) => ({ 阶段: regime, 笔数: bucket.n, 净额U: Number(bucket.pnl.toFixed(2)), 胜率: Math.round((bucket.wins / bucket.n) * 100) })),
    },
    我的笔记: (notes.notes ?? []).map(note => ({
      日期: dayOf(note.ts),
      类型: note.kind,
      标的: note.symbol ?? null,
      标签: note.tags ?? [],
      内容: clip(note.text, budget.noteChars),
    })),
  }

  let text = JSON.stringify(payload)
  let trimmed = false
  // Hard budget: drop the oldest runs first, then the oldest notes, so the
  // newest evidence and the user's own words always survive.
  while (text.length > budget.chars && payload.最近轮次.length > 1) {
    payload.最近轮次.pop()
    trimmed = true
    text = JSON.stringify(payload)
  }
  while (text.length > budget.chars && payload.我的笔记.length > 1) {
    payload.我的笔记.pop()
    trimmed = true
    text = JSON.stringify(payload)
  }
  return {
    text,
    chars: text.length,
    runs: payload.最近轮次.length,
    notes: payload.我的笔记.length,
    trades: total,
    trimmed,
    budget: budget.chars,
  }
}

function clampNumber(value, min, max, fallback) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Number(Math.max(min, Math.min(max, parsed)).toFixed(3))
}

/** Whitelist + clamp. A model may only touch these, and only within range. */
function sanitize(parsed) {
  const patch = {}
  const risk = String(parsed?.patch?.riskNegativeAction ?? '').toLowerCase()
  if (['derisk', 'freeze', 'stop'].includes(risk)) patch.riskNegativeAction = risk
  const onStop = String(parsed?.patch?.onStop ?? '').toLowerCase()
  if (['keep', 'close'].includes(onStop)) patch.onStop = onStop
  if (parsed?.patch?.maxTrades !== undefined && parsed?.patch?.maxTrades !== null) {
    patch.maxTrades = Math.round(clampNumber(parsed.patch.maxTrades, 2, 400, 40))
  }
  const trail = parsed?.patch?.trail
  if (trail && typeof trail === 'object') {
    patch.trail = {
      beAtR: clampNumber(trail.beAtR, 0.3, 3, 1),
      trailAtR: clampNumber(trail.trailAtR, 0.5, 6, 1.6),
      trailR: clampNumber(trail.trailR, 0.2, 3, 0.8),
    }
  }
  const weights = {}
  for (const [id, value] of Object.entries(parsed?.weights ?? {})) {
    if (!/^[a-z0-9][a-z0-9-_]{0,40}$/i.test(id)) continue
    weights[id] = clampNumber(value, 0, 2, 1)
  }
  const disable = Array.isArray(parsed?.disable)
    ? parsed.disable.filter(id => typeof id === 'string' && /^[a-z0-9][a-z0-9-_]{0,40}$/i.test(id)).slice(0, 8)
    : []
  const journal = Array.isArray(parsed?.journal) ? parsed.journal.filter(item => typeof item === 'string').slice(0, 4).map(item => clip(item, 160)) : []
  const risks = Array.isArray(parsed?.risks) ? parsed.risks.filter(item => typeof item === 'string').slice(0, 4).map(item => clip(item, 120)) : []
  return { patch, weights, disable, journal, risks, verdict: clip(parsed?.verdict ?? '', 120) }
}

function parseJson(text) {
  const raw = String(text ?? '').trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型没有返回 JSON')
  return JSON.parse(raw.slice(start, end + 1))
}

/** Ask the model for one suggestion. Never applies it. */
export async function suggest({ limits = {}, config = loadConfig() } = {}) {
  const startedAt = Date.now()
  const bundle = digest(limits)
  if (!config.llm?.apiKey || !config.llm?.baseUrl) {
    return { ok: false, error: '还没有配置模型密钥（设置 → 大模型）', digest: { chars: bundle.chars, runs: bundle.runs, notes: bundle.notes, trades: bundle.trades } }
  }
  if (!bundle.runs && !bundle.trades) {
    return { ok: false, error: '还没有可用的历史：至少跑完一轮、或写几条笔记之后再让 AI 复盘', digest: { chars: bundle.chars, runs: 0, notes: bundle.notes, trades: bundle.trades } }
  }
  try {
    const text = await request(`${String(config.llm.baseUrl).replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.llm.apiKey}` },
      body: JSON.stringify({
        model: config.llm.model || 'deepseek-chat',
        temperature: 0.2,
        max_tokens: 1200,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: bundle.text },
        ],
      }),
      timeout: Math.max(20000, Number(config.llm.timeoutMs ?? 25000)),
      useProxy: true,
    })
    const payload = JSON.parse(String(text))
    const suggestion = sanitize(parseJson(payload?.choices?.[0]?.message?.content ?? ''))
    const id = String(Date.now())
    const record = {
      id,
      at: id,
      ok: true,
      model: payload?.model ?? config.llm.model,
      usage: payload?.usage ?? null,
      latencyMs: Date.now() - startedAt,
      digest: { chars: bundle.chars, runs: bundle.runs, notes: bundle.notes, trades: bundle.trades, trimmed: bundle.trimmed },
      ...suggestion,
      applied: false,
    }
    writeFileSync(join(coachDir(), `${id}.json`), JSON.stringify(record, null, 2))
    return record
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error), latencyMs: Date.now() - startedAt, digest: { chars: bundle.chars, runs: bundle.runs, notes: bundle.notes, trades: bundle.trades } }
  }
}

export function history(limit = 10) {
  const dir = coachDir()
  let files = []
  try {
    files = readdirSync(dir).filter(name => name.endsWith('.json')).sort().reverse().slice(0, limit)
  } catch {
    files = []
  }
  return files.map(name => {
    try {
      return JSON.parse(readFileSync(join(dir, name), 'utf8'))
    } catch {
      return null
    }
  }).filter(Boolean)
}

/**
 * Apply a saved suggestion. Explicit, one shot, and it records what changed so
 * the next coach call can see whether the last advice actually helped.
 */
export function apply(id) {
  const dir = coachDir()
  const file = join(dir, `${id}.json`)
  if (!existsSync(file)) return { ok: false, error: '找不到这条建议' }
  const record = JSON.parse(readFileSync(file, 'utf8'))
  const changed = []
  const { patch = {}, weights = {}, disable = [], journal = [] } = record
  if (patch.riskNegativeAction) {
    saveConfig({ risk: { negative: { action: patch.riskNegativeAction } } })
    changed.push(`风险动作 → ${patch.riskNegativeAction}`)
  }
  if (patch.onStop) {
    saveConfig({ exitPolicy: { onStop: patch.onStop } })
    changed.push(`停止时 → ${patch.onStop === 'close' ? '平仓' : '保留仓位'}`)
  }
  if (patch.trail) {
    saveConfig({ exitPolicy: { trail: { ...patch.trail, enabled: true } } })
    changed.push(`移动止损 → 保本 ${patch.trail.beAtR}R / 跟踪 ${patch.trail.trailAtR}R 起 ${patch.trail.trailR}R`)
  }
  for (const [ruleId, weight] of Object.entries(weights)) {
    setStrategyWeight(ruleId, weight)
    changed.push(`规则 ${ruleId} 权重 → ${weight}`)
  }
  for (const ruleId of disable) {
    toggleStrategy(ruleId, false)
    changed.push(`关闭规则 ${ruleId}`)
  }
  for (const line of journal) {
    addNote({ text: line, kind: 'insight', tags: ['AI复盘'], symbol: null })
  }
  const next = { ...record, applied: true, appliedAt: Date.now(), changed }
  writeFileSync(file, JSON.stringify(next, null, 2))
  return { ok: true, id, changed, appliedAt: next.appliedAt }
}

export function coachReady(config = loadConfig()) {
  return Boolean(config.llm?.apiKey && config.llm?.baseUrl)
}
