/**
 * Evolution Memory — capture plane.
 *
 * Turns the engine's existing snapshot + execution log into durable, replayable
 * evidence. It never blocks trading: every write is wrapped, and an error only
 * marks the memory subsystem as degraded in `/memory/summary`.
 *
 * Event families:
 *   session.start / market.snapshot / brain.report / decision /
 *   risk.action / execution.order / execution.trail / review / external.decision
 *
 * Every event keeps: run id, trace id, occurrence + observation time, parent
 * event ids, a payload hash, the evidence ids it cites and a completeness
 * grade (complete / partial / unavailable / not_applicable).
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig, publicConfig } from '../config.js'
import { recentEvents } from '../execution.js'
import { getSession } from '../session.js'
import { stateDir } from '../paths.js'
import { recordRunVersion } from './lineage.js'
import {
  memoryDb, insertEvent, insertEvidence, upsertScenario, getScenario,
  upsertNode, upsertEdge, metaGet, metaSet, sha, makeEventId,
} from './store.js'
import { distillReview } from './experiences.js'

const HOUR = 3600000
const BAR_STALE = { crypto: 4 * HOUR, us: 4 * HOUR, cn: 3 * 86400000 }
const VERSION = 1

let lastError = null
let lastCaptureAt = 0
const lineageRuns = new Set()
// task-49: market.snapshot sampling state. Per-tick snapshots are the main
// memory.db growth source (~19KB/row); decisions/orders/risk/reviews are still
// written on every tick. The first tick of a run, a state change, or every
// `snapshotSampleMinutes` writes a snapshot.
const snapshotSampling = { runId: null, lastAt: 0, fingerprint: null, intervalMs: 300000, skipped: 0, captured: 0 }
// 1.0.125: sampling state MUST be per run. The live primary and the paper-shadow
// training run alternate on every tick; one shared state saw runId change every
// tick → "first_tick" on both → ~116 huge snapshots/hour and ~6.4k decisions/hour
// (memory.db grew to 740MB + 562MB WAL). Each run now keeps its own 5-min window.
const samplingByRun = new Map()
function samplingStateFor(runId) {
  const key = String(runId ?? '~')
  let st = samplingByRun.get(key)
  if (!st) { st = { runId: key, lastAt: 0, fingerprint: null, intervalMs: 300000, skipped: 0, captured: 0 }; samplingByRun.set(key, st) }
  return st
}
// Decision heartbeat sampling (default 15min per instrument unless direction flips).
// Memory/decision-log/river keep enough samples; raw per-tick 172 decisions do not
// need to be persisted every tick (the root cause of ~900MB/day growth).
const decisionSampling = new Map()
export function decisionSamplePolicy(snapshot) {
  const cfg = snapshot?.config ?? {}
  const r = (cfg.memory && cfg.memory.retention && typeof cfg.memory.retention === 'object' ? cfg.memory.retention : {})
  let minutes = Number(r.decisionMinutes ?? r.decisionSampleMinutes ?? 15)
  const env = Number(process.env.D01_DECISION_SAMPLE_MINUTES)
  if (Number.isFinite(env) && env >= 0) minutes = env
  return { enabled: Number.isFinite(minutes) && minutes > 0, minutes: Math.max(0.5, minutes || 15) }
}
export function shouldCaptureDecision(entry, snapshot, now = Date.now()) {
  const policy = decisionSamplePolicy(snapshot)
  if (!policy.enabled) return true
  const key = String(entry?.key ?? entry?.instrument ?? '')
  if (!key) return true
  const dir = String(entry?.direction ?? '')
  const prev = decisionSampling.get(key)
  if (!prev || prev.dir !== dir || now - prev.at >= policy.minutes * 60000) {
    decisionSampling.set(key, { at: now, dir })
    return true
  }
  return false
}
export function resetDecisionSamplingForTests() { decisionSampling.clear() }

/** Sampling policy: config.memory.retention / config.retention.sample + env override. Pure. */
export function snapshotSamplePolicy(snapshot) {
  const cfg = snapshot?.config ?? {}
  const r = (cfg.retention && typeof cfg.retention === 'object' ? cfg.retention.sample : null)
    ?? (cfg.memory && cfg.memory.retention && typeof cfg.memory.retention === 'object' ? cfg.memory.retention : {})
    ?? {}
  let minutes = Number(r.snapshotMinutes ?? r.snapshotSampleMinutes ?? 5)
  const env = Number(process.env.D01_SNAPSHOT_SAMPLE_MINUTES)
  if (Number.isFinite(env) && env >= 0) minutes = env
  if (!Number.isFinite(minutes) || minutes <= 0) return { enabled: false, minutes: 0, intervalMs: 0, onChange: r.onChange !== false }
  const m = Math.max(0.5, minutes)
  return { enabled: true, minutes: m, intervalMs: Math.round(m * 60000), onChange: r.onChange !== false }
}

/**
 * Fingerprint of the *state* that makes a snapshot worth keeping: run lifecycle,
 * freeze, risk level, open positions, trade counts, disabled strategies, venue.
 * Equity/price noise is deliberately excluded (that is what sampling removes).
 */
export function snapshotFingerprint(snapshot) {
  const s = snapshot ?? {}
  const stats = s.stats ?? {}
  const positions = (Array.isArray(stats.openPositions) ? stats.openPositions : [])
    .map(p => `${p.key ?? p.symbol ?? ''}:${p.side ?? ''}:${p.qty ?? ''}`).sort().join('|')
  const disabled = s.strategies && Array.isArray(s.strategies.disabled) ? s.strategies.disabled.slice().sort().join(',') : ''
  const risk = s.risk?.level ?? s.risk?.state ?? s.risk?.action ?? (s.core?.level ?? '')
  const parts = [
    `run=${s.session?.runId ?? ''}`, `status=${s.session?.status ?? ''}`, `frozen=${s.frozen === true}`, `frozenBy=${s.frozenBy ?? ''}`,
    `risk=${risk}`, `positions=${positions}`, `posN=${positions ? positions.split('|').length : 0}`,
    `trades=${stats.trades ?? ''}`, `wins=${stats.wins ?? ''}`, `losses=${stats.losses ?? ''}`,
    `disabled=${disabled}`, `venue=${s.venue?.live === true ? 'live' : 'paper'}`, `sessionExtreme=${s.session?.extreme === true}`,
  ]
  return createHash('sha1').update(parts.join(';')).digest('hex')
}

/**
 * Decide whether this tick should persist a market.snapshot event.
 * Always: first tick of a run (also after process restart), state change,
 * or when the interval elapsed. Never if sampling is disabled (0 minutes).
 */
export function shouldCaptureSnapshot(snapshot, now = Date.now(), state = snapshotSampling) {
  const policy = snapshotSamplePolicy(snapshot)
  const runId = snapshot?.session?.runId ?? null
  const fp = snapshotFingerprint(snapshot)
  const st = state ?? snapshotSampling
  const base = { fingerprint: fp, intervalMs: policy.intervalMs }
  if (!policy.enabled) return { ...base, capture: true, reason: 'sampling_disabled' }
  if (st.runId !== runId) return { ...base, capture: true, reason: 'first_tick' }
  if (policy.onChange && st.fingerprint !== fp) return { ...base, capture: true, reason: 'state_changed' }
  if (now - st.lastAt >= policy.intervalMs) return { ...base, capture: true, reason: 'interval' }
  return { ...base, capture: false, reason: 'sampled' }
}

export function recordSnapshotDecision(snapshot, decision, now, state = snapshotSampling) {
  const st = state ?? snapshotSampling
  if (!decision.capture) { st.skipped = (st.skipped ?? 0) + 1; return }
  st.runId = snapshot?.session?.runId ?? null
  st.lastAt = now
  st.fingerprint = decision.fingerprint
  st.intervalMs = decision.intervalMs
  st.captured = (st.captured ?? 0) + 1
}

/** Test hook: reset the per-process sampling window. */
export function resetSnapshotSamplingForTests() {
  snapshotSampling.runId = null; snapshotSampling.lastAt = 0; snapshotSampling.fingerprint = null; snapshotSampling.skipped = 0; snapshotSampling.captured = 0
  samplingByRun.clear()
}

/** Observability for /memory/summary + retention docs. */
export function snapshotSamplingStats() {
  if (!samplingByRun.size) return { runId: snapshotSampling.runId, lastAt: snapshotSampling.lastAt || null, intervalMs: snapshotSampling.intervalMs, captured: snapshotSampling.captured, skipped: snapshotSampling.skipped, runs: 0 }
  const rows = [...samplingByRun.values()]
  return {
    runId: rows[rows.length - 1]?.runId ?? null,
    lastAt: Math.max(...rows.map(r => r.lastAt || 0)) || null,
    intervalMs: rows[0]?.intervalMs ?? snapshotSampling.intervalMs,
    captured: rows.reduce((sum, r) => sum + (r.captured ?? 0), 0),
    skipped: rows.reduce((sum, r) => sum + (r.skipped ?? 0), 0),
    runs: rows.length,
  }
}

/**
 * 1.0.125 payload slimming. Raw snapshots carried every instrument's features,
 * plan, tradePlan and 4 contributions (~345KB each); decisions carried the full
 * signal/reasoning/inputs (~5.8KB). Keep everything the UI/audit/memory queries
 * read (features, plan, compact signal, reasoning summary, evidence refs), drop
 * the duplicated verbose parts. Storage precision is unchanged where it matters.
 */
export function slimSnapshotInstruments(rows = []) {
  return (Array.isArray(rows) ? rows : []).map(row => ({
    key: row.key, label: row.label, market: row.market, kind: row.kind, price: row.price,
    pct24: row.pct24 ?? null, regime: row.regime ?? null, regimeLabel: row.regimeLabel ?? null,
    lastBarTs: row.lastBarTs ?? null,
    signal: row.signal ? { net: row.signal.net ?? null, direction: row.signal.direction ?? null, conviction: row.signal.conviction ?? null, baseNet: row.signal.baseNet ?? null, vetoed: row.signal.vetoed === true } : null,
  }))
}
export function slimSnapshotPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload
  return { ...payload, instruments: slimSnapshotInstruments(payload.instruments) }
}
export function slimDecisionPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload
  const p = { ...payload }
  if (p.signal) p.signal = { net: p.signal.net ?? null, baseNet: p.signal.baseNet ?? null, direction: p.signal.direction ?? null, conviction: p.signal.conviction ?? null, threshold: p.signal.threshold ?? null, weightedTotal: p.signal.weightedTotal ?? null, weightTotal: p.signal.weightTotal ?? null, engine: p.signal.engine ?? null, modelVersion: p.signal.modelVersion ?? null, vetoed: p.signal.vetoed === true, llmAdjust: p.signal.llmAdjust ?? null }
  if (Array.isArray(p.reasoning)) p.reasoning = p.reasoning.slice(0, 4).map(r => ({ id: r.id, family: r.family, direction: r.direction, strength: r.strength, weight: r.weight, score: r.score, reason: String(r.reason ?? r.note ?? '').slice(0, 180) }))
  if (p.inputs && typeof p.inputs === 'object') p.inputs = { key: p.inputs.key, label: p.inputs.label, market: p.inputs.market, price: p.inputs.price, pct24: p.inputs.pct24 ?? null, regime: p.inputs.regime ?? null, regimeLabel: p.inputs.regimeLabel ?? null, features: p.inputs.features ?? null, lastBar: p.inputs.lastBar ?? null, source: p.inputs.source ?? null, latencyMs: p.inputs.latencyMs ?? null }
  if (p.outputs) p.outputs = { action: p.outputs.action ?? null, direction: p.outputs.direction ?? null, conviction: p.outputs.conviction ?? null, threshold: p.outputs.threshold ?? null, status: p.outputs.status ?? null, reason: p.outputs.reason ?? null }
  if (p.risk && typeof p.risk === 'object') p.risk = { level: p.risk.level ?? null, group: p.risk.group ?? null, summary: p.risk.summary ?? null, triggers: Array.isArray(p.risk.triggers) ? p.risk.triggers.slice(0, 3) : [] }
  return p
}

export function captureHealth() {
  return { ok: !lastError, error: lastError, lastAt: lastCaptureAt || null }
}

function guard(fn, fallback = null) {
  try {
    return fn()
  } catch (error) {
    lastError = String(error?.message ?? error)
    return fallback
  }
}

export function instrumentEvidence(snapshot, item) {
  const bar = item.lastBar ?? null
  const age = bar?.ts ? Date.now() - Number(bar.ts) : Infinity
  const quality = item.evidence?.quality ?? item.dataQuality ?? null
  const stale = snapshot.stale === true || (quality != null && quality !== 'live') || age < 0 || age > (BAR_STALE[item.market] ?? 4 * HOUR)
  const availability = !bar ? 'unavailable' : stale ? 'partial' : 'complete'
  const hash = sha(JSON.stringify([item.key, bar?.ts ?? null, bar?.close ?? item.price, item.spark?.slice(-24) ?? []]))
  const evidenceId = `bars:${item.key}:${bar?.ts ?? 'none'}`
  return {
    evidenceId,
    kind: 'bars',
    hash,
    source: item.evidence?.source ?? 'unknown',
    availability,
    retention: 'standard',
    meta: { key: item.key, market: item.market, lastBar: bar ?? null, stale, quality, provenance: item.evidence ?? null },
  }
}

function compactInstrument(snapshot, item, evidenceId) {
  return {
    key: item.key,
    label: item.label,
    market: item.market,
    kind: item.kind,
    price: item.price,
    pct24: item.pct24 ?? null,
    regime: item.regime?.id ?? null,
    regimeLabel: item.regime?.label ?? item.regime?.zh ?? null,
    signal: {
      net: item.signal?.net ?? null,
      direction: item.signal?.direction ?? null,
      conviction: item.signal?.conviction ?? null,
      baseNet: item.signal?.baseNet ?? null,
      llmAdjust: item.signal?.llmAdjust ?? null,
      vetoed: item.signal?.vetoed === true,
      contributions: (item.signal?.contributions ?? []).slice(0, 4),
    },
    features: item.features ?? null,
    plan: item.plan ?? null, tradePlan: item.tradePlan ?? null,
    lastBarTs: item.lastBar?.ts ?? null,
    source: item.evidence?.source ?? 'unknown',
    latencyMs: item.latency?.totalMs ?? null,
    evidence: evidenceId,
  }
}

function nodeId(kind, value) {
  return `${kind}:${String(value)}`
}

function touchNode(db, kind, value, patch = {}) {
  upsertNode(db, {
    nodeId: nodeId(kind, value),
    kind,
    label: patch.label ?? String(value),
    ...patch,
    lastSeen: patch.lastSeen ?? Date.now(),
  })
}

function edge(db, from, to, relation, evidence, weight = 1, at = Date.now()) {
  if (!from || !to || from === to) return
  upsertEdge(db, {
    edgeId: `${from}->${relation}->${to}`,
    fromId: from, toId: to,
    relation, evidence, weight,
    firstSeen: at, lastSeen: at,
  })
}

function instrumentsOf(snapshot) {
  return Array.isArray(snapshot?.instruments) ? snapshot.instruments : []
}

function availabilityOf(snapshot) {
  const items = instrumentsOf(snapshot)
  if (!items.length) return 'unavailable'
  const failures = snapshot.failures?.length ?? 0
  const stale = items.filter(item => {
    const bar = item.lastBar
    if (!bar) return true
    return Date.now() - Number(bar.ts) > (BAR_STALE[item.market] ?? 4 * HOUR)
  }).length
  if (stale === items.length) return 'unavailable'
  if (failures || stale) return 'partial'
  return 'complete'
}

function ensureScenario(db, snapshot) {
  const session = snapshot.session ?? {}
  const runId = session.runId
  if (!runId) return null
  const existing = getScenario(db, `scn:${runId}`)
  const instruments = instrumentsOf(snapshot)
  const latestBar = instruments.reduce((max, item) => Math.max(max, Number(item.lastBar?.ts ?? 0)), 0)
  const stats = snapshot.stats ?? {}
  const metrics = {
    equity: stats.equity ?? null,
    cash: stats.cash ?? null,
    startEquity: stats.startEquity ?? null,
    pnl: stats.pnl ?? null,
    pnlPct: stats.pnlPct ?? null,
    openPnl: stats.openPnl ?? null,
    trades: stats.trades ?? snapshot.review?.trades ?? session.trades ?? 0,
    wins: stats.wins ?? null,
    losses: stats.losses ?? null,
    openPositions: stats.openPositions?.length ?? 0,
    winRate: stats.winRate ?? snapshot.review?.winRate ?? null,
    avgWin: stats.avgWin ?? null,
    avgLoss: stats.avgLoss ?? null,
    profitFactor: stats.profitFactor ?? null,
    expectancy: stats.expectancy ?? null,
    maxDrawdownPct: stats.maxDrawdownPct ?? null,
    sharpe: stats.sharpe ?? null,
    fees: stats.costs?.totalFees ?? null,
    funding: stats.costs?.totalFunding ?? null,
    slippage: stats.costs?.totalSlippage ?? null,
    netPnL: stats.costs?.netPnL ?? null,
  }
  const tickIds = db.prepare("SELECT event_id FROM memory_events WHERE type = 'market.snapshot' AND run_id = ? ORDER BY occurred_at DESC LIMIT 200").all(runId).map(row => row.event_id)
  const scenario = {
    snapshotId: `scn:${runId}`,
    runId,
    instrument: '*' ,
    source: 'engine',
    revision: snapshot.dataNotes?.join(',') ?? 'live',
    strategyId: (snapshot.strategies?.custom ?? []).map(rule => rule.id).join(',') || null,
    model: snapshot.llm?.last?.model ?? snapshot.config?.llm?.model ?? null,
    promptVersion: null,
    dataAsOf: latestBar || Date.now(),
    windowStart: existing?.windowStart ?? session.startedAt ?? Date.now(),
    windowEnd: session.status === 'running' ? null : (session.stoppedAt ?? Date.now()),
    metrics,
    eventIds: tickIds,
    completeness: availabilityOf(snapshot),
    environment: snapshot.venue?.live ? 'live' : 'paper',
  }
  upsertScenario(db, scenario)
  return scenario
}

function insertTick(db, snapshot) {
  const session = snapshot.session ?? {}
  const at = Number(snapshot.ts ?? Date.now())
  const evidenceIds = []
  const rows = []
  for (const item of instrumentsOf(snapshot)) {
    const evidence = instrumentEvidence(snapshot, item)
    insertEvidence(db, evidence)
    evidenceIds.push(evidence.evidenceId)
    rows.push(compactInstrument(snapshot, item, evidence.evidenceId))
  }
  const tickId = makeEventId('market.snapshot', session.runId, at, { ts: at, runId: session.runId })
  const regimeCounts = {}
  for (const row of rows) {
    if (!row.regime) continue
    regimeCounts[row.regime] = (regimeCounts[row.regime] ?? 0) + 1
  }
  const positions = (snapshot.stats?.openPositions ?? []).map(position => ({
    key: position.key,
    label: position.label,
    side: position.side,
    qty: position.qty,
    entry: position.entry,
    lastPrice: position.lastPrice ?? null,
    unrealised: position.unrealised ?? null,
    margin: position.margin ?? null,
    leverage: position.leverage ?? null,
    notional: position.notional ?? null,
    stop: position.stop ?? null,
    target1: position.target1 ?? null,
    target2: position.target2 ?? null,
    openedAt: position.openedAt ?? null,
    holdingMs: position.holdingMs ?? null,
  }))
  const payload = {
    ts: at,
    session: {
      runId: session.runId ?? null,
      status: session.status ?? null,
      startedAt: session.startedAt ?? null,
      goals: session.goals ?? null,
      extreme: session.extreme === true,
    },
    equity: snapshot.stats?.equity ?? null,
    pnl: snapshot.stats?.pnl ?? null,
    pnlPct: snapshot.stats?.pnlPct ?? null,
    openPositions: positions,
    exposure: snapshot.stats?.exposure ?? null,
    stats: snapshot.stats ? {
      equity: snapshot.stats.equity ?? null,
      cash: snapshot.stats.cash ?? null,
      startEquity: snapshot.stats.startEquity ?? null,
      pnl: snapshot.stats.pnl ?? null,
      pnlPct: snapshot.stats.pnlPct ?? null,
      openPnl: snapshot.stats.openPnl ?? null,
      trades: snapshot.stats.trades ?? null,
      wins: snapshot.stats.wins ?? null,
      losses: snapshot.stats.losses ?? null,
      winRate: snapshot.stats.winRate ?? null,
      avgWin: snapshot.stats.avgWin ?? null,
      avgLoss: snapshot.stats.avgLoss ?? null,
      profitFactor: snapshot.stats.profitFactor ?? null,
      expectancy: snapshot.stats.expectancy ?? null,
      maxDrawdownPct: snapshot.stats.maxDrawdownPct ?? null,
      sharpe: snapshot.stats.sharpe ?? null,
      openPositions: positions,
      costs: snapshot.stats.costs ?? null,
    } : null,
    // 1.0.125: slim snapshot rows (~345KB → ~30KB each); full rows are still used
    // above for graph edges before this payload is built.
    instruments: slimSnapshotInstruments(rows),
    failures: snapshot.failures ?? [],
    dataNotes: snapshot.dataNotes ?? [],
    timing: snapshot.timing ?? null,
    risk: snapshot.risk ? { level: snapshot.risk.level, group: snapshot.risk.group, summary: snapshot.risk.summary, triggers: snapshot.risk.triggers ?? [] } : null,
    market: snapshot.byMarket ?? null,
    regimeCounts,
    strategies: snapshot.strategies ? {
      weights: snapshot.strategies.weights ?? {},
      disabled: snapshot.strategies.disabled ?? [],
      custom: (snapshot.strategies.custom ?? []).length,
    } : null,
    core: snapshot.core ?? null,
    configHash: configFingerprint(snapshot.config),
    extensions: snapshot.memory?.extensions ?? null,
    frozen: snapshot.frozen === true,
  }
  const availability = availabilityOf(snapshot)
  const { inserted } = insertEvent(db, {
    eventId: tickId,
    type: 'market.snapshot',
    runId: session.runId,
    traceId: session.runId,
    environment: snapshot.venue?.live ? 'live' : 'paper',
    occurredAt: at,
    observedAt: Date.now(),
    parentIds: [],
    payload,
    instrument: rows.length === 1 ? rows[0].key : '*',
    status: snapshot.frozen ? 'frozen' : 'live',
    availability,
    source: 'engine',
  })
  if (!inserted) return tickId

  const runNode = nodeId('run', session.runId)
  touchNode(db, 'run', session.runId, {
    label: `运行 ${session.runId}`,
    status: session.status,
    firstSeen: session.startedAt ?? at,
    lastSeen: at,
    meta: { startedAt: session.startedAt ?? null, goals: session.goals ?? null },
  })
  const snapNode = nodeId('snapshot', `scn:${session.runId}`)
  touchNode(db, 'snapshot', `scn:${session.runId}`, {
    label: '研究快照',
    status: availability,
    firstSeen: session.startedAt ?? at,
    lastSeen: at,
    meta: { runId: session.runId, completeness: availability },
  })
  edge(db, snapNode, runNode, 'freezes', tickId, 1, at)
  for (const row of rows) {
    const instNode = nodeId('instrument', row.key)
    touchNode(db, 'instrument', row.key, {
      label: row.label ?? row.key, instrument: row.key, market: row.market,
      firstSeen: at, lastSeen: at, meta: { market: row.market, kind: row.kind },
    })
    edge(db, runNode, instNode, 'evaluates', tickId, 1, at)
    if (row.regime) {
      const regimeNode = nodeId('regime', row.regime)
      touchNode(db, 'regime', row.regime, { label: row.regimeLabel ?? row.regime, firstSeen: at, lastSeen: at })
      edge(db, instNode, regimeNode, 'in_regime', tickId, 1, at)
    }
    for (const contribution of row.signal?.contributions?.slice(0, 2) ?? []) {
      const stratNode = nodeId('strategy', contribution.id)
      touchNode(db, 'strategy', contribution.id, {
        label: contribution.id, strategyId: contribution.id, firstSeen: at, lastSeen: at,
        meta: { family: contribution.family ?? null, custom: contribution.custom === true },
      })
      edge(db, instNode, stratNode, 'uses', tickId, Math.abs(Number(contribution.score ?? 0)) || 1, at)
    }
  }
  const model = snapshot.llm?.last?.model ?? null
  if (model) {
    const modelNode = nodeId('model', model)
    touchNode(db, 'model', model, { label: model, model, firstSeen: at, lastSeen: at, meta: { promptVersion: null } })
    edge(db, runNode, modelNode, 'consults', tickId, 1, at)
  }
  if (rows.length) {
    const latest = rows[0]
    edge(db, nodeId('instrument', latest.key), nodeId('snapshot', `scn:${session.runId}`), 'observed_in', tickId, 1, at)
  }
  return tickId
}

function resolveDecisionItem(items, key) {
  const raw = String(key ?? '').trim()
  if (!raw) return null
  const exact = items.find(entry => entry.key === raw) ?? null
  if (exact) return exact
  const base = raw.replace(/USDT$/i, '').toUpperCase()
  return items.find(entry => String(entry.key ?? '').replace(/USDT$/i, '').toUpperCase() === base) ?? null
}

export function enrichDecision(db, snapshot, execEntry, latestTick = null) {
  const items = instrumentsOf(snapshot)
  const item = resolveDecisionItem(items, execEntry.key)
  const contributions = item?.signal?.contributions ?? []
  const contribution = contributions[0] ?? null
  const bar = item?.lastBar ?? null
  const age = bar?.ts ? Date.now() - Number(bar.ts) : Infinity
  const stale = Number.isFinite(age) && age > (BAR_STALE[item?.market] ?? 4 * HOUR)
  // 证据引用不能只是个空数组：优先指向同一次 tick 的 bars evidence，
  // 回放时才能从“决策”跳到“当时看到的那根 K 线”。
  const runId = snapshot.session?.runId ?? 'unknown'
  const snapshotRef = latestTick ?? `scn:${runId}`
  const evidenceId = item ? `bars:${item.key}:${bar?.ts ?? 'none'}` : null
  // 一条决策至少要能回到“当时那根 K 线”和“当时那张快照”。
  // 标的别名（SPYUSDT/SPY）先归一，避免明明看过行情却记成没证据。
  const evidence = []
  if (evidenceId) evidence.push(evidenceId)
  if (snapshotRef) evidence.push(`snapshot:${snapshotRef}`)
  const availability = !item ? 'partial' : (!bar ? 'unavailable' : stale ? 'partial' : 'complete')
  return {
    key: execEntry.key ?? null,
    label: execEntry.label ?? item?.label ?? null,
    market: item?.market ?? null,
    action: execEntry.action ?? null,
    direction: item?.signal?.direction ?? null,
    conviction: execEntry.conviction ?? item?.signal?.conviction ?? null,
    threshold: execEntry.threshold ?? null,
    reason: execEntry.reason ?? null,
    status: execEntry.status ?? null,
    price: item?.price ?? null,
    regime: item?.regime?.id ?? null,
    features: item?.features ?? null,
    plan: item?.plan ?? null,
    signal: item?.signal ?? null,
    strategyId: contribution?.id ?? null,
    llm: snapshot.llm?.last ? {
      stance: snapshot.llm.last.stance,
      conviction: snapshot.llm.last.conviction,
      veto: snapshot.llm.last.veto ?? [],
      adjust: snapshot.llm.last.adjust ?? {},
      note: snapshot.llm.last.note ?? null,
    } : null,
    // 以下字段是这一轮补全的“输入/输出/证据”，让决策不再只剩一个结论。
    evidence,
    evidenceRefs: {
      bars: evidenceId,
      snapshot: snapshotRef,
      signal: item?.signal ? `signal:${item.key}:${bar?.ts ?? 'none'}` : null,
      regime: item?.regime?.id ? `regime:${item.key}:${item.regime.id}` : null,
      plan: item?.plan ? `plan:${item.key}:${bar?.ts ?? 'none'}` : null,
    },
    snapshotId: `scn:${runId}`,
    tickEventId: latestTick,
    observedAt: Date.now(),
    inputs: item ? {
      key: item.key,
      label: item.label,
      market: item.market,
      price: item.price,
      pct24: item.pct24 ?? null,
      regime: item.regime?.id ?? null,
      regimeLabel: item.regime?.label ?? item.regime?.zh ?? null,
      features: item.features ?? null,
      fundingApr: item.extras?.fundingApr ?? null,
      lastBar: bar ? { ts: bar.ts, open: bar.open, high: bar.high, low: bar.low, close: bar.close } : null,
      sparkTail: Array.isArray(item.spark) ? item.spark.slice(-12) : null,
      source: item.evidence?.source ?? 'unknown',
      latencyMs: item.latency?.totalMs ?? null,
    } : null,
    outputs: {
      action: execEntry.action ?? null,
      direction: item?.signal?.direction ?? null,
      conviction: execEntry.conviction ?? item?.signal?.conviction ?? null,
      threshold: execEntry.threshold ?? null,
      status: execEntry.status ?? null,
      reason: execEntry.reason ?? null,
    },
    reasoning: contributions.map(entry => ({
      id: entry.id, family: entry.family, direction: entry.direction,
      strength: entry.strength, weight: entry.weight, score: entry.score,
      reason: entry.reason ?? null, note: entry.note ?? null,
    })),
    dataQuality: {
      availability,
      lastBarTs: bar?.ts ?? null,
      stale,
      source: item?.evidence?.source ?? 'unknown',
      latencyMs: item?.latency?.totalMs ?? null,
    },
    portfolio: {
      equity: snapshot.stats?.equity ?? null,
      pnlPct: snapshot.stats?.pnlPct ?? null,
      openPositions: (snapshot.stats?.openPositions ?? []).length,
      exposure: snapshot.stats?.exposure ?? null,
    },
    risk: snapshot.risk ? {
      level: snapshot.risk.level ?? null,
      group: snapshot.risk.group ?? null,
      summary: snapshot.risk.summary ?? null,
      triggers: (snapshot.risk.triggers ?? []).slice(0, 8),
    } : null,
    configHash: configFingerprint(snapshot.config),
    evidenceAvailability: availability,
  }
}

/**
 * 旧决策只存了结论。这里用同一 run、同一标的、时间不晚于决策的最近一份快照，
 * 回填证据引用与当时输入；只补有据可查的字段，标 backfilled=true，绝不编造。
 */
export function backfillDecisionEvidence(db, { limit = 800 } = {}) {
  const rows = db.prepare(`
    SELECT event_id, run_id, occurred_at, instrument, payload
    FROM memory_events
    WHERE type = 'decision'
      AND (json_extract(payload, '$.evidence') IS NULL OR json_array_length(json_extract(payload, '$.evidence')) = 0)
    ORDER BY occurred_at ASC LIMIT ?`).all(limit)
  const snapStmt = db.prepare(`
    SELECT event_id, payload FROM memory_events
    WHERE type = 'market.snapshot' AND run_id = ? AND occurred_at <= ?
    ORDER BY occurred_at DESC LIMIT 1`)
  const update = db.prepare('UPDATE memory_events SET payload = ?, payload_hash = ? WHERE event_id = ?')
  let filled = 0
  for (const row of rows) {
    let payload
    try { payload = JSON.parse(row.payload || '{}') } catch { continue }
    const snap = snapStmt.get(row.run_id, row.occurred_at)
    if (!snap) continue
    let snapshot
    try { snapshot = JSON.parse(snap.payload || '{}') } catch { continue }
    const item = resolveDecisionItem(snapshot.instruments ?? [], row.instrument ?? payload.key)
    if (!item) {
      // 同一 run 里确实找不到标的快照，说明这是采集上线前的历史决策。
      // 不能编造证据，也不能让它长期以“待处理”出现：标成历史已知。
      payload.evidence = Array.isArray(payload.evidence) ? payload.evidence : []
      payload.evidenceLegacy = true
      payload.evidenceMissingReason = 'no-instrument-in-same-run-snapshot'
      update.run(JSON.stringify(payload), sha(JSON.stringify(payload)), row.event_id)
      continue
    }
    const bar = item.lastBar ?? null
    payload.evidence = [`bars:${item.key}:${bar?.ts ?? 'none'}`, `snapshot:${snap.event_id}`]
    payload.evidenceRefs = payload.evidenceRefs ?? { bars: payload.evidence[0], snapshot: `snapshot:${snap.event_id}` }
    payload.snapshotId = payload.snapshotId ?? `scn:${row.run_id}`
    payload.tickEventId = payload.tickEventId ?? snap.event_id
    payload.backfilled = true
    payload.evidenceLegacy = false
    if (!payload.inputs) {
      payload.inputs = {
        key: item.key, label: item.label, market: item.market, price: item.price,
        pct24: item.pct24 ?? null, regime: item.regime?.id ?? null,
        features: item.features ?? null, lastBar: bar,
        source: item.source ?? 'live', latencyMs: item.latencyMs ?? null,
      }
    }
    if (!payload.outputs) {
      payload.outputs = { action: payload.action, direction: payload.direction, conviction: payload.conviction, threshold: payload.threshold, status: payload.status, reason: payload.reason }
    }
    if (!payload.dataQuality) {
      payload.dataQuality = { availability: payload.evidenceAvailability ?? 'partial', lastBarTs: bar?.ts ?? null, source: item.source ?? 'upstream', latencyMs: item.latencyMs ?? null }
    }
    update.run(JSON.stringify(payload), sha(JSON.stringify(payload)), row.event_id)
    filled += 1
  }
  return { filled, scanned: rows.length }
}

function captureExecution(db, snapshot, afterTs) {
  const runId = snapshot.session?.runId
  if (!runId) return 0
  const session = snapshot.session
  const { events } = recentEvents(120)
  let count = 0
  const items = instrumentsOf(snapshot)
  const byKey = new Map(items.map(item => [item.key, item]))
  const latestTick = db.prepare("SELECT event_id FROM memory_events WHERE type = 'market.snapshot' AND run_id = ? ORDER BY occurred_at DESC LIMIT 1").get(runId)?.event_id
  const floor = Math.max(afterTs ?? 0, Number(session.startedAt ?? 0) - 60000)
  const runNode = nodeId('run', runId)
  const openOrders = db.prepare("SELECT event_id FROM memory_events WHERE type = 'execution.order' AND run_id = ? ORDER BY occurred_at DESC LIMIT 40").all(runId).map(row => row.event_id)
  let lastOpen = openOrders[0] ? nodeId('execution', openOrders[0]) : null

  for (const entry of [...events].reverse()) {
    if (Number(entry.ts ?? 0) < floor) continue
    const eventId = `exec:${entry.id}`
    if (db.prepare('SELECT 1 FROM memory_events WHERE event_id = ?').get(eventId)) continue
    const at = Number(entry.ts ?? Date.now())
    let type = null
    let payload = { ...entry }
    let instrument = entry.key ?? null
    let regime = null
    let strategyId = null
    let status = entry.status ?? entry.action ?? null
    let availability = 'complete'
    let parentIds = latestTick ? [latestTick] : []
    let model = null

    if (entry.kind === 'trade') {
      type = 'execution.order'
      const item = byKey.get(entry.key)
      regime = item?.regime?.id ?? null
      strategyId = item?.signal?.contributions?.[0]?.id ?? null
      const linkedDecision = db.prepare("SELECT event_id FROM memory_events WHERE type = 'decision' AND run_id = ? AND instrument = ? AND occurred_at <= ? ORDER BY occurred_at DESC LIMIT 1").get(runId, entry.key, at)?.event_id ?? null
      const plan = entry.plan ?? item?.plan ?? null
      const notional = Number(entry.price ?? 0) && Number(entry.qty ?? 0) ? Math.abs(Number(entry.price) * Number(entry.qty)) : null
      const leverage = snapshot.config?.margin?.leverage ?? item?.plan?.leverage ?? null
      const margin = notional && leverage ? notional / Number(leverage) : (entry.margin ?? null)
      const intended = Number(plan?.entry ?? 0) || null
      const fill = Number(entry.price ?? 0) || null
      const slippageBps = intended && fill ? Number((((fill - intended) / intended) * 10000).toFixed(2)) : null
      const holdingMs = entry.holdingMs ?? entry.heldMs ?? null
      payload = {
        ...entry,
        market: item?.market ?? null,
        regime,
        strategyId,
        fee: entry.fee ?? null,
        funding: entry.funding ?? null,
        fees: {
          commission: entry.fee ?? null,
          funding: entry.funding ?? null,
          slippage: entry.slippage ?? null,
          total: Number(entry.fee ?? 0) - Number(entry.funding ?? 0),
        },
        pnl: entry.pnl ?? null,
        notional,
        margin,
        leverage,
        slippageBps,
        holdingMs,
        exitReason: entry.reason ?? null,
        plan,
        signal: item?.signal ?? null,
        evidence: item ? [`bars:${item.key}:${item.lastBar?.ts ?? 'none'}`] : [],
        snapshotId: `scn:${runId}`,
        tickEventId: latestTick,
        decisionEventId: linkedDecision,
      }
      if (linkedDecision) parentIds = [...new Set([...parentIds, linkedDecision])]
      availability = entry.status === 'filled' ? 'complete' : 'partial'
    } else if (entry.kind === 'decision') {
      if (!shouldCaptureDecision(entry, snapshot, at)) continue
      type = 'decision'
      const enriched = enrichDecision(db, snapshot, entry, latestTick)
      regime = enriched.regime
      strategyId = enriched.strategyId
      payload = slimDecisionPayload(enriched)
      availability = enriched.evidenceAvailability
      parentIds = latestTick ? [latestTick] : []
    } else if (entry.kind === 'risk') {
      type = 'risk.action'
      regime = snapshot.risk?.group ?? null
      payload = {
        ...entry,
        risk: snapshot.risk ?? null,
        portfolio: {
          equity: snapshot.stats?.equity ?? null,
          pnlPct: snapshot.stats?.pnlPct ?? null,
          openPositions: (snapshot.stats?.openPositions ?? []).length,
          exposure: snapshot.stats?.exposure ?? null,
        },
        configHash: configFingerprint(snapshot.config),
      }
    } else if (entry.kind === 'llm') {
      type = 'brain.report'
      model = snapshot.llm?.last?.model ?? null
      const last = snapshot.llm?.last ?? null
      payload = {
        ...entry,
        report: last,
        model,
        promptVersion: configFingerprint({ model: snapshot.config?.llm?.model, style: snapshot.config?.llm?.style, allowGate: snapshot.config?.llm?.allowGate, gateRange: snapshot.config?.llm?.gateRange }),
        latencyMs: entry.latencyMs ?? last?.latencyMs ?? null,
        usage: last?.usage ?? null,
        structured: Boolean(last),
      }
      availability = entry.status === 'ok' && snapshot.llm?.last ? 'complete' : 'partial'
      if (model) {
        const modelNode = nodeId('model', model)
        touchNode(db, 'model', model, { label: model, model, firstSeen: at, lastSeen: at })
        edge(db, runNode, modelNode, 'consults', eventId, 1, at)
      }
    } else if (entry.kind === 'trail') {
      type = 'execution.trail'
    } else if (entry.kind === 'session') {
      type = entry.action === 'stop' ? 'session.stop' : 'session.event'
    } else if (entry.kind === 'order') {
      type = 'execution.order'
    } else if (entry.kind === 'core') {
      type = 'core.guard'
      payload = {
        ...entry,
        gate: entry.action ?? null,
        quality: entry.quality ?? null,
      }
    } else {
      continue
    }

    const { inserted } = insertEvent(db, {
      eventId,
      type,
      runId,
      traceId: latestTick ?? runId,
      environment: snapshot.venue?.live ? 'live' : 'paper',
      occurredAt: at,
      observedAt: Date.now(),
      parentIds,
      payload,
      instrument,
      regime,
      strategyId,
      model,
      status,
      availability,
      source: 'execution',
    })
    if (!inserted) continue
    count += 1

    const eventNode = nodeId(type === 'decision' ? 'decision' : type === 'execution.order' ? 'execution' : type.replace('.', '_'), eventId)
    const kind = type === 'decision' ? 'decision'
      : type === 'execution.order' ? 'execution'
        : type === 'brain.report' ? 'brain'
          : type === 'risk.action' ? 'risk'
            : type === 'review' ? 'review'
              : type.split('.')[0]
    touchNode(db, kind, eventId, {
      label: instrument ? `${instrument} ${entry.action ?? entry.kind ?? ''}` : (entry.action ?? type),
      instrument, strategyId, model, status, firstSeen: at, lastSeen: at,
      meta: { type, regime, availability },
    })
    edge(db, runNode, eventNode, 'contains', eventId, 1, at)
    if (type === 'decision') {
      const instNode = instrument ? nodeId('instrument', instrument) : null
      if (instNode) edge(db, instNode, eventNode, 'produces', eventId, 1, at)
      if (strategyId) edge(db, eventNode, nodeId('strategy', strategyId), 'uses', eventId, 1, at)
      if (regime) edge(db, eventNode, nodeId('regime', regime), 'in_regime', eventId, 1, at)
      if (snapshot.llm?.last && model) edge(db, nodeId('model', model), eventNode, 'informs', eventId, 1, at)
      if (latestTick) edge(db, latestTick, eventNode, 'supports', eventId, 1, at)
      edge(db, eventNode, nodeId('snapshot', `scn:${runId}`), 'based_on', eventId, 1, at)
    }
    if (type === 'execution.order') {
      if (lastOpen) edge(db, lastOpen, eventNode, 'leads_to', eventId, 1, at)
      if (instrument) edge(db, nodeId('instrument', instrument), eventNode, 'produced', eventId, 1, at)
      edge(db, runNode, eventNode, 'contains', eventId, 1, at)
      if (entry.action === 'open') lastOpen = eventNode
    }
    if (type === 'risk.action') {
      edge(db, runNode, eventNode, 'reacts', eventId, 1, at)
    }
    if (type === 'session.stop') {
      touchNode(db, 'run', runId, { status: 'stopped', label: `运行 ${runId}`, lastSeen: at })
    }
  }
  return count
}

function captureReview(db, snapshot) {
  const session = snapshot.session ?? {}
  const review = snapshot.review
  if (!review || !session.runId) return
  // 1.0.108: periodic reviews share the run but have distinct reviewedAt;
  // key each review by its own timestamp so every interim review is captured
  // (the old run+start key silently ignored all but the first one).
  const eventId = `rev:${session.runId}:${review.reviewedAt ?? review.sessionStartedAt ?? session.startedAt ?? 0}`
  if (db.prepare('SELECT 1 FROM memory_events WHERE event_id = ?').get(eventId)) return 0
  const at = Number(review.reviewedAt ?? review.at ?? session.stoppedAt ?? Date.now())
  const trades = db.prepare("SELECT event_id FROM memory_events WHERE type = 'execution.order' AND run_id = ? AND payload LIKE '%\"action\":\"close\"%'").all(session.runId).map(row => row.event_id)
  insertEvent(db, {
    eventId,
    type: 'review',
    runId: session.runId,
    traceId: session.runId,
    environment: snapshot.venue?.live ? 'live' : 'paper',
    occurredAt: at,
    observedAt: Date.now(),
    parentIds: trades.slice(0, 12),
    payload: review,
    status: 'complete',
    availability: review.trades > 0 ? 'complete' : 'not_applicable',
    source: 'engine',
  })
  const reviewNode = nodeId('review', session.runId)
  touchNode(db, 'review', session.runId, {
    label: `复盘 ${session.runId}`, status: review.trades > 0 ? 'complete' : 'not_applicable',
    firstSeen: at, lastSeen: at,
  })
  edge(db, nodeId('run', session.runId), reviewNode, 'summarized_by', eventId, 1, at)
  for (const tradeId of trades.slice(0, 12)) edge(db, tradeId, reviewNode, 'reviewed_in', eventId, 1, at)
  if (session.reviewed) {
    /* already recorded */
  }
  // 复盘一旦落库就自动提炼候选经验，让“运行 → 复盘 → 规律”闭环不依赖手动点按钮。
  // 晋级仍必须人工确认；这里只生成 candidate。
  try {
    const result = distillReview(review, snapshot, { db })
    return result?.created ?? 0
  } catch {
    return 0
  }
}

/**
 * Main tick entry: called at the end of `buildSnapshot`. Swallows every error.
 */
export function captureTick(snapshot) {
  return guard(() => {
    const contractKey = 'contract.since.v2'
    if (!metaGet(memoryDb(), contractKey)) metaSet(memoryDb(), contractKey, Date.now())
    if (!snapshot || !snapshot.session?.runId) return { captured: 0 }
    const mem = memoryDb()
    if (metaGet(mem, 'backfill.decision-evidence.v1') !== 'done') {
      try {
        backfillDecisionEvidence(mem)
        metaSet(mem, 'backfill.decision-evidence.v1', 'done')
      } catch { /* 回填失败不阻塞采集；下次 tick 再试 */ }
    }
    const session = snapshot.session
    const stoppedAt = Number(session.stoppedAt ?? 0)
    const active = session.status === 'running' || (stoppedAt && Date.now() - stoppedAt < 10 * 60000)
    if (!active) return { captured: 0 }
    const db = memoryDb()
    const after = Number(metaGet(db, 'capture.exec_after', 0)) || 0
    const nowMs = Date.now()
    const sampleState = samplingStateFor(session.runId)
    const sample = shouldCaptureSnapshot(snapshot, nowMs, sampleState)
    let snapshotCaptured = false
    if (sample.capture) {
      insertTick(db, snapshot)
      snapshotCaptured = true
    }
    recordSnapshotDecision(snapshot, sample, nowMs, sampleState)
    if (!lineageRuns.has(session.runId)) {
      try {
        recordRunVersion(db, { runId: session.runId, config: snapshot.config, startedAt: Number(session.startedAt ?? Date.now()) })
        lineageRuns.add(session.runId)
      } catch { /* lineage failure must not stop capture */ }
    }
    const before = captureExecution(db, snapshot, after)
    ensureScenario(db, snapshot)
    captureReview(db, snapshot)
    if (before > 0) metaSet(db, 'capture.exec_after', Date.now())
    lastCaptureAt = Date.now()
    lastError = null
    return { captured: before, snapshotCaptured, snapshotSample: sample.reason }
  }, { captured: 0, error: lastError })
}

/**
 * 1.0.114: memory capture for the paper-shadow TRAINING session. captureTick
 * only looks at snapshot.session (the live primary); with live stopped the DB
 * went silent, so 认知盲区 stayed at the same 4/5 rows for days and the training
 * decisions never reached memory. Record a sampled market snapshot + the
 * active long/short decisions under the shadow runId/environment=paper.
 */
export function captureTrainingTick(snapshot, trainingSession = null) {
  return guard(() => {
    if (!snapshot || !trainingSession?.runId || trainingSession.status !== 'running') return { captured: 0 }
    const mem = memoryDb()
    const instruments = instrumentsOf(snapshot)
    if (!instruments.length) return { captured: 0 }
    const shadowStats = snapshot.sessions?.paper?.stats ?? {}
    const ts = Number(snapshot.ts ?? Date.now())
    const captureSnap = {
      ...snapshot,
      ts,
      session: { ...trainingSession, status: 'running' },
      stats: {
        ...(snapshot.stats ?? {}), ...shadowStats,
        equity: shadowStats.equity ?? snapshot.sessions?.paper?.equity ?? null,
        pnl: shadowStats.pnl ?? null,
        openPositions: shadowStats.openPositions ?? [],
      },
      venue: { ...(snapshot.venue ?? {}), live: false, paper: true, shadow: true },
    }
    const nowMs = Date.now()
    const sampleState = samplingStateFor(trainingSession.runId)
    const sample = shouldCaptureSnapshot(captureSnap, nowMs, sampleState)
    if (!lineageRuns.has(trainingSession.runId)) {
      try {
        recordRunVersion(mem, { runId: trainingSession.runId, config: snapshot.config, startedAt: Number(trainingSession.startedAt ?? ts) })
        lineageRuns.add(trainingSession.runId)
      } catch { /* lineage failure must not stop capture */ }
    }
    if (!sample.capture) {
      recordSnapshotDecision(captureSnap, sample, nowMs, sampleState)
      return { captured: 0, snapshotCaptured: false, snapshotSample: sample.reason }
    }
    insertTick(mem, captureSnap)
    const tickRow = mem.prepare("SELECT event_id FROM memory_events WHERE type = 'market.snapshot' AND run_id = ? ORDER BY occurred_at DESC LIMIT 1").get(trainingSession.runId)
    let inserted = 0
    let index = 0
    const active = instruments.filter(item => item.kind !== 'index' && item.market !== 'cn' && ['long', 'short'].includes(item.signal?.direction))
    for (const item of active) {
      const regime = item.regime?.id ?? null
      const entry = {
        id: `shadow:${trainingSession.runId}:${ts}:${item.key}`,
        key: item.key, label: item.label ?? item.key,
        action: 'candidate', direction: item.signal?.direction,
        conviction: item.signal?.conviction ?? null,
        threshold: item.signal?.threshold ?? null, status: 'candidate',
        reason: item.ensemble?.reason ?? item.trendAlign?.reason ?? '训练盘候选（paper shadow）',
        price: item.price, regime,
      }
      if (!shouldCaptureDecision(entry, captureSnap, nowMs)) { index += 1; continue }
      try {
        const payload = enrichDecision(mem, captureSnap, entry, tickRow?.event_id ?? null)
        insertEvent(mem, {
          eventId: `dec:${trainingSession.runId}:${ts}:${item.key}`,
          type: 'decision', runId: trainingSession.runId, traceId: trainingSession.runId,
          environment: 'paper', occurredAt: ts + index, observedAt: nowMs,
          parentIds: tickRow?.event_id ? [tickRow.event_id] : [],
          payload: { ...slimDecisionPayload(payload), environment: 'paper', track: 'paper-shadow' },
          instrument: item.key, regime, strategyId: payload.strategyId ?? null,
          status: 'candidate', availability: 'complete', source: 'engine',
        })
        inserted += 1
      } catch { /* one bad decision must not stop the rest */ }
      index += 1
    }
    try { ensureScenario(mem, captureSnap) } catch { /* best effort */ }
    recordSnapshotDecision(captureSnap, sample, nowMs, sampleState)
    lastCaptureAt = nowMs
    lastError = null
    return { captured: inserted, snapshotCaptured: true, snapshotSample: sample.reason, runId: trainingSession.runId }
  }, { captured: 0 })
}

/**
 * 1.0.120: paper-shadow executions were never written to memory_events.
 * captureExecution() only reads the primary execution.json via snapshot.session;
 * the training shadow writes execution-paper.json. The time river therefore had
 * decisions/snapshots for training days but ZERO opens/trades/pnl and its order
 * list showed only live orders (often action:'' → "未平"). Capture every
 * open/close from execution-paper.json, map it to the paper session run that
 * was active at that timestamp, dedupe against legacy events, and store the
 * after-fee net PnL (`pnlNet`) so river PnL matches the training ledger's net.
 * Safe to call every tick: deterministic event ids + existence checks.
 */
export function capturePaperShadowOrders() {
  return guard(() => {
    const dir = stateDir()
    const sessionFile = join(dir, 'session-paper.json')
    const logFile = join(dir, 'execution-paper.json')
    if (!existsSync(sessionFile) || !existsSync(logFile)) return { captured: 0 }
    let session; let log
    try { session = JSON.parse(readFileSync(sessionFile, 'utf8')) } catch { return { captured: 0 } }
    try { log = JSON.parse(readFileSync(logFile, 'utf8')) } catch { return { captured: 0 } }
    const entries = Array.isArray(log?.events) ? log.events : []
    const runs = [...(session.history || []), { runId: session.runId, startedAt: session.startedAt, stoppedAt: session.stoppedAt }]
      .filter(r => r && r.runId && Number(r.startedAt) > 0)
      .map(r => ({ runId: r.runId, startedAt: Number(r.startedAt), stoppedAt: Number(r.stoppedAt || Date.now()) }))
      .sort((a, b) => a.startedAt - b.startedAt)
    const db = memoryDb()
    let inserted = 0
    for (const entry of entries) {
      if (!entry || entry.kind !== 'trade' || !['open', 'close'].includes(entry.action)) continue
      const at = Number(entry.ts ?? 0)
      if (!(at > 0)) continue
      let run = null
      // A goal-stop flatten closes milliseconds after stoppedAt; allow 5min.
      for (const r of runs) if (at >= r.startedAt - 1000 && at <= r.stoppedAt + 5 * 60000) run = r
      if (!run) continue
      const eventId = `exec:paper:${entry.id}`
      if (db.prepare('SELECT 1 FROM memory_events WHERE event_id = ?').get(eventId)) continue
      // Legacy 12-21 paper opens were captured as live-style events; don't duplicate.
      const dup = db.prepare("SELECT 1 FROM memory_events WHERE type='execution.order' AND environment='paper' AND instrument=? AND occurred_at BETWEEN ? AND ? AND json_extract(payload,'$.action')=?").get(entry.key, at - 2000, at + 2000, entry.action)
      if (dup) continue
      const gross = Number(entry.pnl)
      const fee = Number(entry.fee ?? 0) || 0
      const funding = Number(entry.funding ?? 0) || 0
      const pnlNet = entry.action === 'close' && Number.isFinite(gross) ? Number((gross - fee - funding).toFixed(6)) : null
      try {
        const res = insertEvent(db, {
          eventId, type: 'execution.order', runId: run.runId, traceId: run.runId, environment: 'paper',
          occurredAt: at, observedAt: Date.now(), parentIds: [],
          payload: { ...entry, environment: 'paper', track: 'paper-shadow', account: 'paper', pnlNet, grossPnl: Number.isFinite(gross) ? gross : null, fee, funding },
          instrument: entry.key ?? null, status: entry.status ?? 'filled', availability: 'complete', source: 'paper-shadow',
        })
        if (res?.inserted) inserted += 1
      } catch { /* one bad order must not stop the rest */ }
    }
    return { captured: inserted }
  }, { captured: 0 })
}

/** Session lifecycle hook for /start and /stop (before the first tick exists). */
export function captureSession(action, session, extra = {}) {
  return guard(() => {
    const db = memoryDb()
    const at = action === 'stop' ? Number(session.stoppedAt ?? Date.now()) : Number(session.startedAt ?? Date.now())
    const runId = session.runId ?? null
    if (!runId) return null
    const eventId = `ses:${action}:${runId}`
    insertEvent(db, {
      eventId,
      type: `session.${action}`,
      runId,
      traceId: runId,
      environment: extra.live ? 'live' : 'paper',
      occurredAt: at,
      observedAt: Date.now(),
      parentIds: [],
      payload: {
        goals: session.goals ?? null,
        extreme: session.extreme === true,
        reason: extra.reason ?? null,
        equity: extra.equity ?? null,
        configHash: extra.configHash ?? configFingerprint(loadConfig()),
        config: publicConfig(),
        transform: extra.transform ?? null,
        venue: extra.venue ?? null,
      },
      status: action,
      availability: 'complete',
      source: 'api',
    })
    touchNode(db, 'run', runId, {
      label: `运行 ${runId}`, status: action === 'start' ? 'running' : 'stopped',
      firstSeen: at, lastSeen: at,
      meta: { goals: session.goals ?? null, extreme: session.extreme === true },
    })
    if (action === 'stop') {
      const review = extra.review
      if (review) {
        insertEvent(db, {
          eventId: `rev:${runId}:${review.sessionStartedAt ?? at}`,
          type: 'review', runId, traceId: runId,
          occurredAt: at, observedAt: Date.now(), parentIds: [],
          payload: review, status: 'complete',
          availability: review.trades > 0 ? 'complete' : 'not_applicable', source: 'api',
        })
      }
    }
    return eventId
  })
}

/** A scenario frozen for research replay (used by the research view). */
export function captureScenario(snapshot, label = 'manual') {
  return guard(() => {
    const db = memoryDb()
    const scenario = ensureScenario(db, snapshot)
    if (!scenario) return null
    metaSet(db, 'scenario.last', scenario.snapshotId)
    upsertNode(db, {
      nodeId: nodeId('snapshot', scenario.snapshotId), kind: 'snapshot',
      label: `快照 ${label}`, status: scenario.completeness,
      firstSeen: scenario.windowStart, lastSeen: Date.now(),
      meta: { label, runId: scenario.runId },
    })
    return scenario
  })
}

/** External decision proposal, accepted only as a simulation draft. */
export function captureExternalDecision(payload, meta = {}) {
  return guard(() => {
    const db = memoryDb()
    const at = Date.now()
    const eventId = makeEventId('external.decision', meta.runId ?? 'external', at, payload)
    insertEvent(db, {
      eventId, type: 'external.decision', runId: meta.runId ?? 'external',
      traceId: meta.traceId ?? null, occurredAt: at, observedAt: at,
      payload: { ...payload, mode: 'simulation-only', principal: meta.principal ?? null },
      status: 'draft', availability: 'partial', source: 'external',
      instrument: payload.instrument ?? null, model: payload.model ?? null,
    })
    touchNode(db, 'external', eventId, {
      label: payload.action ? `外部决策 ${payload.action}` : '外部决策',
      instrument: payload.instrument ?? null, status: 'draft', firstSeen: at, lastSeen: at,
      meta: { mode: 'simulation-only' },
    })
    return eventId
  })
}

export function configFingerprint(config) {
  const omit = new Set(['apiKey', 'apiSecret', 'passphrase', 'keyMask', 'has', 'hasKeys', 'hasKey', 'missing', 'notify'])
  return sha(JSON.stringify(config ?? loadConfig(), (key, value) => omit.has(key) ? undefined : value))
}
