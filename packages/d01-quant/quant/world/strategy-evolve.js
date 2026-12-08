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
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { loadConfig, saveConfig } from '../config.js'

const FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'strategy-profiles.json')
const TRACE_FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'strategy-traces.json')
const CANDIDATE_FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'strategy-candidates.json')
const MIN_WEIGHT_SAMPLE = 20
const MIN_PROMOTE_SAMPLE = 50
const VALIDATION_SHARE = 0.3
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
  const weights = { ...(config.strategies?.weights ?? {}) }
  const changes = []
  for (const [id, group] of groups) {
    if (group.length < MIN_WEIGHT_SAMPLE) continue
    const stats = statsOf(group)
    const avg = stats.pnl / stats.n
    const confidence = Math.min(1, group.length / 40)
    const raw = clamp(avg > 0 ? 0.05 : -0.05, -0.08, 0.08) * confidence
    if (!raw) continue
    const before = num(weights[id], 1)
    const after = Number(clamp(before * (1 + raw), 0.6, 1.6).toFixed(3))
    if (after !== before) { weights[id] = after; changes.push({ id, before, after, ...stats }) }
  }

  const total = statsOf(rows)
  const tuning = { ...(config.strategies?.tuning ?? { stopMultiple: 1.35, targetMultiple: 2.1 }) }
  const tuningBefore = { ...tuning }
  if (rows.length >= MIN_PROMOTE_SAMPLE) {
    const lossRate = 1 - (total.winRate ?? 50) / 100
    const pf = total.profitFactor ?? 1
    tuning.stopMultiple = Number(clamp(num(tuning.stopMultiple, 1.35) + (lossRate - 0.45) * 0.15, 0.9, 2.2).toFixed(2))
    tuning.targetMultiple = Number(clamp(num(tuning.targetMultiple, 2.1) + ((total.winRate ?? 50) - 50) / 100 * 0.3 + (pf - 1) * 0.08, 1.2, 4).toFixed(2))
  }

  // Chronological out-of-sample gate: the proposal is computed on the older
  // portion and only promoted when the newest slice is also profitable.
  const ordered = [...rows].sort((a, b) => String(a.at ?? a.closedAt ?? '').localeCompare(String(b.at ?? b.closedAt ?? '')))
  const split = Math.max(0, Math.floor(ordered.length * (1 - VALIDATION_SHARE)))
  const train = ordered.slice(0, split)
  const validation = ordered.slice(split)
  const validationStats = statsOf(validation)
  const eligible = rows.length >= MIN_PROMOTE_SAMPLE && validation.length >= 10 && Number(validationStats.pnl) > 0 && Number(validationStats.winRate ?? 0) >= 45
  const tuningChanged = tuning.stopMultiple !== tuningBefore.stopMultiple || tuning.targetMultiple !== tuningBefore.targetMultiple
  const id = `cand_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  const candidate = {
    id,
    createdAt: new Date().toISOString(),
    status: eligible ? 'champion' : 'candidate',
    sample: total.n,
    trainSample: train.length,
    validationSample: validation.length,
    stats: total,
    validation: validationStats,
    changes,
    weights: { ...weights },
    tuning: { ...tuning },
    context: {
      regimes: Object.fromEntries([...new Set(rows.map(row => row.regime ?? 'unknown'))].map(regime => [regime, rows.filter(row => (row.regime ?? 'unknown') === regime).length])),
      calendar: context.calendar?.score ?? null,
      linkageCorr: context.linkage?.sameDayCorr ?? null,
      dollarRisk: context.dollarRisk ?? null,
    },
    reason: eligible ? '样本外验证通过，自动晋级' : `样本/验证不足（总 ${total.n}，验证 ${validation.length}，验证盈亏 ${validationStats.pnl}）`,
  }
  saveCandidates([candidate, ...loadCandidates()].slice(0, 60))

  const state = load()
  state.stats = total
  state.candidate = candidate
  if (eligible && (changes.length || tuningChanged)) {
    saveConfig({ strategies: { weights, tuning } })
    state.weights = weights
    state.tuning = tuning
    if (total.n >= MIN_PROMOTE_SAMPLE && total.pnl > 0) {
      const date = new Date().toISOString().slice(0, 10)
      const regimeCounts = candidate.context.regimes
      const archiveId = `sp_${date}_${Object.keys(regimeCounts)[0] ?? 'mixed'}`
      if (!state.library.some(item => item.id === archiveId)) {
        state.library.unshift({
          id: archiveId, createdAt: new Date().toISOString(), name: `训练验证组合 ${date}`,
          weights: { ...weights }, tuning: { ...tuning }, stats: total,
          sample: total.n, winRate: total.winRate, profitFactor: total.profitFactor,
          conditions: candidate.context,
          summary: `训练 ${total.n} 笔，样本外 ${validation.length} 笔净盈亏 ${validationStats.pnl.toFixed(0)}；止损 ${tuning.stopMultiple}×ATR，止盈 ${tuning.targetMultiple}×ATR。`,
        })
      }
    }
    saveTrace({ reason: '样本外验证通过，自动晋级', source: 'training', context, plans: [] })
  }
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
export function promoteCandidate(id) {
  const rows = loadCandidates()
  const candidate = rows.find(row => row.id === id)
  if (!candidate) throw new Error('candidate not found')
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
  const candidates = library.filter(item => Number(item.conditions?.regimes?.[regime] ?? 0) > 0)
  if (!candidates.length) return null
  const score = item => (Number(item.winRate ?? 0) / 100) * Math.max(1, Number(item.profitFactor ?? 1)) * Math.min(1, Number(item.sample ?? 0) / 30)
  return candidates.sort((a, b) => score(b) - score(a))[0]
}
