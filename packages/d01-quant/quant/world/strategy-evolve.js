/**
 * Turn closed training trades into small, bounded changes to strategy weights
 * and the stop/target envelope; archive combinations that actually made money.
 *
 * Rules:
 * - never change a parameter on fewer than 5 attributed trades;
 * - one step per training tick, bounded to ±8%;
 * - stop/target only move after 20 closed trades;
 * - every accepted change is written to strategy-profiles.json with context.
 */
import { evaluateCandidate, evaluationWindow, evaluationPolicy } from './candidate-evaluation.js'
import { perpBars } from '../bars.js'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { loadConfig, saveConfig } from '../config.js'

const FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'strategy-profiles.json')
const TRACE_FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'strategy-traces.json')
const CANDIDATE_FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'strategy-candidates.json')
const MIN_WEIGHT_SAMPLE = 20
const MIN_PROMOTE_SAMPLE = 50

const clamp = (v, min, max) => Math.max(min, Math.min(max, Number(v) || 0))
const num = (v, d = 0) => Number.isFinite(Number(v)) ? Number(v) : d

function load() {
  try { return JSON.parse(readFileSync(FILE, 'utf8')) } catch { return { weights: {}, tuning: { stopMultiple: 1.35, targetMultiple: 2.1 }, library: [], updatedAt: null } }
}
function save(state) {
  mkdirSync(dirname(FILE), { recursive: true })
  state.library = (state.library ?? []).slice(-50)
  matchCache = { at: 0, library: [] }
  const tmp = `${FILE}.tmp`
  writeFileSync(tmp, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2))
  renameSync(tmp, FILE)
  return state
}

function statsOf(rows) {
  const n = rows.length
  const pnl = rows.reduce((sum, row) => sum + num(row.pnl), 0)
  const wins = rows.filter(row => num(row.pnl) > 0)
  const losses = rows.filter(row => num(row.pnl) < 0)
  const grossWin = wins.reduce((sum, row) => sum + num(row.pnl), 0)
  const grossLoss = Math.abs(losses.reduce((sum, row) => sum + num(row.pnl), 0))
  return { n, pnl: Number(pnl.toFixed(2)), winRate: n ? Math.round((wins.length / n) * 100) : null, profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : null }
}

/** @param {{journal?: any[], context?: object}} input */
export function evolveFromJournal({ journal = [], context = {} } = {}) {
  const rows = (Array.isArray(journal) ? journal : []).filter(row => row && row.pnl != null)
  if (rows.length < 5) return { ...load(), skipped: 'fewer than 5 closed trades' }

  const groups = new Map()
  for (const row of rows) {
    for (const id of (row.strategyIds ?? [])) {
      if (!groups.has(id)) groups.set(id, [])
      groups.get(id).push(row)
    }
  }
  const config = loadConfig()
  // Meta-learning "how to learn": shrink the step when the sample is thin or
  // recent challengers are being rejected; keep each change small & bounded so
  // continuous evolution never runs to an extreme. This is deterministic and
  // auditable (stepScale/meta are written into every candidate).
  const priorCandidates = loadCandidates()
  const decided = priorCandidates.slice(0, 30).filter(c => ['champion', 'insufficient', 'eligible'].includes(c.status))
  const rejected = decided.filter(c => c.status === 'insufficient').length
  const recentRejectRate = decided.length ? Number((rejected / decided.length).toFixed(3)) : 0
  const sampleConfidence = Number(Math.min(1, rows.length / 80).toFixed(3))
  const stepScale = Number(clamp((0.45 + 0.55 * sampleConfidence) * (1 - 0.35 * recentRejectRate), 0.35, 1).toFixed(3))
  const meta = {
    stepScale, sampleConfidence, recentRejectRate, recentDecided: decided.length,
    bounds: { weightMin: 0.65, weightMax: 1.58, stepMaxPct: 8, stopMultiple: [0.9, 2.2], targetMultiple: [1.2, 4] },
    reason: `学习步幅 ${stepScale}：样本信心 ${sampleConfidence}（${rows.length} 笔），近 ${decided.length} 个已验证候选中拒绝 ${rejected} 个；步幅=基准×(样本信心)×(1−0.35×拒绝率)，限制在 0.35–1.0，避免小样本/连续失败时过度调参。`,
  }
  const weights = { ...(config.strategies?.weights ?? {}) }
  const changes = []
  for (const [id, group] of groups) {
    if (group.length < MIN_WEIGHT_SAMPLE) continue
    const stats = statsOf(group)
    const avg = stats.pnl / stats.n
    const confidence = Math.min(1, group.length / 40)
    const raw = clamp(avg > 0 ? 0.05 : -0.05, -0.08, 0.08) * confidence * stepScale
    if (!raw) continue
    const before = num(weights[id], 1)
    const after = Number(clamp(before * (1 + raw), 0.65, 1.58).toFixed(3))
    if (after !== before) { weights[id] = after; changes.push({ id, before, after, ...stats }) }
  }

  const total = statsOf(rows)
  const tuning = { ...(config.strategies?.tuning ?? { stopMultiple: 1.35, targetMultiple: 2.1 }) }
  if (rows.length >= MIN_PROMOTE_SAMPLE) {
    const lossRate = 1 - (total.winRate ?? 50) / 100
    const pf = total.profitFactor ?? 1
    tuning.stopMultiple = Number(clamp(num(tuning.stopMultiple, 1.35) + (lossRate - 0.45) * 0.15, 0.9, 2.2).toFixed(2))
    tuning.targetMultiple = Number(clamp(num(tuning.targetMultiple, 2.1) + ((total.winRate ?? 50) - 50) / 100 * 0.3 + (pf - 1) * 0.08, 1.2, 4).toFixed(2))
  }

  const digest = createHash('sha256').update(JSON.stringify([rows, config.strategies, config.fees, weights, tuning])).digest('hex')
  const id = 'cand_' + digest.slice(0, 24)
  const previous = priorCandidates.find(row => row.id === id)
  if (previous) return { ...load(), candidate: previous }
  const newest = priorCandidates[0]
  if (newest && newest.status === 'candidate' && JSON.stringify(newest.weights) === JSON.stringify(weights) && JSON.stringify(newest.tuning) === JSON.stringify(tuning)) {
    // Same proposed parameters as the newest waiting candidate — don't spam
    // duplicate candidates/validation calls with a new id just because journal grew.
    return { ...load(), candidate: newest, skipped: 'duplicate-params' }
  }
  const candidate = {
    id,
    createdAt: new Date().toISOString(),
    status: 'candidate',
    sample: total.n,
    parent: config.strategies,
    fees: { takerBps: config.fees?.takerBps ?? 4, slippageBps: config.fees?.slippageBps ?? 2 },
    trainSample: rows.length,
    validationSample: 0,
    stats: total,
    validation: null,
    changes,
    weights: { ...weights },
    tuning: { ...tuning },
    meta,
    context: {
      regimes: Object.fromEntries([...new Set(rows.map(row => row.regime ?? 'unknown'))].map(regime => [regime, rows.filter(row => (row.regime ?? 'unknown') === regime).length])),
      calendar: context.calendar?.score ?? null,
      linkageCorr: context.linkage?.sameDayCorr ?? null,
      dollarRisk: context.dollarRisk ?? null,
    },
    reason: `候选由最近 ${rows.length} 笔已平仓交易归因生成；${meta.reason} 拟对 ${changes.length} 个策略权重做小幅调整（上限±8%/单次，范围0.65–1.58）；进入 4h 独立前瞻窗口，过门自动晋级，失败保留旧权重。`,
  }
  saveCandidates([candidate, ...loadCandidates()].slice(0, 60))

  const state = load()
  state.stats = total
  state.candidate = candidate
  return save(state)
}

/** Champion–Challenger archive: candidates never mutate live weights until promoted. */
function loadCandidates() {
  try { return JSON.parse(readFileSync(CANDIDATE_FILE, 'utf8')) } catch { return [] }
}
function saveCandidates(rows) {
  mkdirSync(dirname(CANDIDATE_FILE), { recursive: true })
  const tmp = `${CANDIDATE_FILE}.tmp`
  writeFileSync(tmp, JSON.stringify(rows.slice(0, 60), null, 2))
  renameSync(tmp, CANDIDATE_FILE)
}
export function listCandidates() { return loadCandidates() }
export async function verifyCandidate(id) {
  let candidate = loadCandidates().find(row => row.id === id)
  if (!candidate?.parent) throw Error('候选缺少冻结基线')
  const { end } = evaluationWindow(candidate)
  if (Date.now() < end) throw Error('独立验证窗口尚未结束')
  const bars = await perpBars(evaluationPolicy.key, '1h', evaluationPolicy.warmup + evaluationPolicy.hours, { endTime: end - 1 })
  const result = evaluateCandidate(candidate, bars)
  const rows = loadCandidates()
  candidate = rows.find(row => row.id === id)
  if (!candidate || candidate.status === 'champion') throw Error('候选状态已变化')
  candidate.validation = result
  candidate.validationSample = result.sample
  candidate.status = result.passed ? 'eligible' : 'insufficient'
  saveCandidates(rows)
  return result
}

export function promoteCandidate(id) {
  const rows = loadCandidates()
  const candidate = rows.find(row => row.id === id)
  if (!candidate) throw new Error('candidate not found')
  if (candidate.validation?.independent !== true || !candidate.validation?.passed) throw new Error('候选缺少独立验证')
  if (JSON.stringify(loadConfig().strategies) !== JSON.stringify(candidate.parent)) throw Error('当前策略已偏离冻结基线')
  saveConfig({ strategies: { weights: candidate.weights, tuning: candidate.tuning } })
  candidate.status = 'champion'
  candidate.promotedAt = new Date().toISOString()
  saveCandidates(rows)
  saveTrace({ reason: `人工晋级候选 ${id}`, source: 'promotion', plans: [] })
  return candidate
}

/** A trace is both a parameter snapshot and the plans that were live when it
 * was taken. It is deliberately append-only; rolling back writes a new trace. */
export function saveTrace({ reason = '手动保存', source = 'manual', context = {}, plans = [] } = {}) {
  const config = loadConfig()
  const profile = load()
  let traces = []
  try { traces = JSON.parse(readFileSync(TRACE_FILE, 'utf8')) } catch { traces = [] }
  const trace = {
    id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    at: new Date().toISOString(),
    reason,
    source,
    weights: { ...(config.strategies?.weights ?? {}) },
    tuning: { ...(config.strategies?.tuning ?? { stopMultiple: 1.35, targetMultiple: 2.1 }) },
    library: (profile.library ?? []).length,
    worldScore: context.worldScore ?? null,
    calendarScore: context.calendar?.score ?? null,
    linkageCorr: context.linkage?.sameDayCorr ?? null,
    pnl: context.pnl ?? null,
    equity: context.equity ?? null,
    session: context.session ?? null,
    flow: context.flow ?? null,
    news: Array.isArray(context.news) ? context.news.slice(0, 6) : [],
    plans: (Array.isArray(plans) ? plans : []).slice(0, 20),
  }
  traces.unshift(trace)
  traces = traces.slice(0, 40)
  mkdirSync(dirname(TRACE_FILE), { recursive: true })
  const tmp = `${TRACE_FILE}.tmp`
  writeFileSync(tmp, JSON.stringify(traces, null, 2))
  renameSync(tmp, TRACE_FILE)
  return trace
}

export function listTraces() {
  try { return JSON.parse(readFileSync(TRACE_FILE, 'utf8')) } catch { return [] }
}

export function rollbackTrace(id) {
  const traces = listTraces()
  const trace = traces.find(item => item.id === id)
  if (!trace) throw new Error('strategy trace not found')
  saveConfig({ strategies: { weights: trace.weights ?? {}, tuning: trace.tuning ?? {} } })
  saveTrace({ reason: `回退到 ${new Date(trace.at).toLocaleString('zh-CN', { hour12: false })}`, source: 'rollback', plans: trace.plans, context: {} })
  return trace
}

export function strategyProfile() { return load() }

/** The most profitable archived combination for the current regime, if any.
 * Matching is deliberately conservative: the archive only exists after a
 * combination made money over at least 20 closed trades. */
let matchCache = { at: 0, library: [] }
export function matchStrategy(regime) {
  if (Date.now() - matchCache.at > 5000) matchCache = { at: Date.now(), library: load().library ?? [] }
  const library = matchCache.library
  const candidates = library.filter(item => item.approved === true && Number(item.conditions?.regimes?.[regime] ?? 0) > 0)
  if (!candidates.length) return null
  const score = item => (Number(item.winRate ?? 0) / 100) * Math.max(1, Number(item.profitFactor ?? 1)) * Math.min(1, Number(item.sample ?? 0) / 30)
  return candidates.sort((a, b) => score(b) - score(a))[0]
}
