/**
 * Evolution Memory — experience lifecycle, validation experiments, counter-
 * factual comparison and meta-brain proposals.
 *
 * 1.0.104 auto-evolution: a candidate is validated by the mechanical
 * normal-vs-mirror test and promoted/rejected automatically. Humans do not
 * gate the loop; they can veto a validated rule afterwards (disputed /
 * falsified / archived), which removes it from memory_core on rebuild.
 * Validation always stores its dataset window, fees and sample size so a
 * later reader can tell a real result from a convenient one.
 */
import { backtest } from '../backtest.js'
import { perpBars, ashareBars } from '../bars.js'
import { defOf } from '../engine.js'
import { loadConfig, publicConfig } from '../config.js'
import { completeJson } from '../llm.js'
import {
  getExperience, insertExperience, updateExperience, listExperiences, getEvent,
  insertExperiment, getExperiment, listExperiments, sha, metaGet, metaSet, upsertNode, upsertEdge, memoryDb, insertEvent,
} from './store.js'

export const EXPERIENCE_STATUS = ['candidate', 'validating', 'validated', 'disputed', 'falsified', 'expired', 'archived']
const TERMINAL = new Set(['validated', 'disputed', 'falsified', 'expired', 'archived'])
const TRANSITIONS = {
  candidate: ['validating', 'expired', 'archived'],
  validating: ['validated', 'disputed', 'falsified', 'expired', 'archived'],
  validated: ['disputed', 'expired', 'archived'],
  disputed: ['validating', 'expired', 'archived'],
  falsified: ['archived'],
  expired: ['archived'],
  archived: [],
}

export function canTransition(from, to) {
  return (TRANSITIONS[from] ?? []).includes(to)
}

export function proposeExperience(input = {}, { db = memoryDb(), source = 'user' } = {}) {
  const title = String(input.title ?? '').trim().slice(0, 120)
  const hypothesis = String(input.hypothesis ?? '').trim().slice(0, 1200)
  if (!title || !hypothesis) return { ok: false, error: '经验需要标题和可验证的假设' }
  const id = `exp:${sha(`${title}|${hypothesis}|${Date.now()}`, 12)}`
  const row = insertExperience(db, {
    id,
    title,
    hypothesis,
    scope: input.scope ?? {},
    status: 'candidate',
    supportIds: input.supportIds ?? [],
    counterIds: input.counterIds ?? [],
    dataset: input.dataset ?? {},
    asOf: input.asOf ?? Date.now(),
    metrics: input.metrics ?? {},
    version: Number(input.version ?? 1),
    testSpec: input.testSpec ?? null,
    lineage: input.lineage ?? {},
    parentId: input.parentId ?? null,
    source,
    note: input.note ?? null,
  })
  upsertNode(db, { nodeId: id, kind: 'experience', label: title, status: 'candidate', meta: { hypothesis: hypothesis.slice(0, 240), source } })
  if (input.parentId) upsertEdge(db, { edgeId: `edge:${input.parentId}->${id}`, fromId: input.parentId, toId: id, relation: 'derived_from' })
  return { ok: true, experience: row }
}

export function transitionExperience(id, status, { approvedBy = null, note = null, db = memoryDb() } = {}) {
  const current = getExperience(db, id)
  if (!current) return { ok: false, error: 'not found' }
  if (!EXPERIENCE_STATUS.includes(status)) return { ok: false, error: `unknown status ${status}` }
  if (!canTransition(current.status, status)) return { ok: false, error: `不能从 ${current.status} 转到 ${status}`, allowed: TRANSITIONS[current.status] ?? [] }
  if (status === 'validated' && !approvedBy) return { ok: false, error: '晋级为已验证需要确认来源（approvedBy；自动进化为 auto-evolve）' }
  const updated = updateExperience(db, id, {
    status,
    approvedBy: status === 'validated' ? String(approvedBy).slice(0, 80) : null,
    validatedAt: TERMINAL.has(status) ? Date.now() : null,
    note: note ?? current.note,
  })
  upsertNode(db, { nodeId: id, kind: 'experience', label: updated.title, status, meta: { hypothesis: String(updated.hypothesis).slice(0, 240) } })
  return { ok: true, experience: updated }
}

function loadBarsFor(key, limit = 500, config = loadConfig(), endTime = null) {
  const def = defOf(key)
  const bars = def.market === 'cn'
    ? ashareBars(def.secid ?? def.key, Math.min(400, limit), 101)
    : perpBars(def.symbol ?? key, '1h', Math.min(1500, limit), { endTime })
  return Promise.resolve(bars).then(candles => ({ def, candles }))
}

function runVersion(def, config, candles, transformMode, startIndex = null) {
  return backtest(candles, {
    key: def.key,
    warmup: 150,
    startIndex: startIndex ?? undefined,
    step: 1,
    threshold: def.market === 'cn' ? 0.18 : 0.24,
    chan: def.market === 'cn',
    fees: config.fees,
    trail: config.exitPolicy?.trail ?? null,
    strategies: config.strategies ?? {},
    transformMode,
  })
}

function summaryOf(result) {
  return {
    trades: result.trades ?? 0,
    wins: result.wins ?? 0,
    losses: result.losses ?? 0,
    winRate: result.winRate ?? null,
    profitFactor: result.profitFactor ?? null,
    expectancy: result.expectancy ?? null,
    totalPnlPct: result.totalPnlPct ?? null,
    maxDrawdownPct: result.maxDrawdownPct ?? null,
    byRegime: result.byRegime ?? {},
  }
}

function compareVersions(normal, reverse, minTrades = 8) {
  const sample = Math.min(normal.trades ?? 0, reverse.trades ?? 0)
  const enough = sample >= minTrades
  const delta = (normal.expectancy ?? 0) - (reverse.expectancy ?? 0)
  const verdict = !enough
    ? { label: '样本不足', reason: `有效交易 ${sample} < ${minTrades}，按未知处理而不是 0` }
    : delta > 0.05
      ? { label: '方向一致', reason: `正向期望 ${normal.expectancy} 高于反向 ${reverse.expectancy}` }
      : delta < -0.05
        ? { label: '反向更强', reason: `反向期望 ${reverse.expectancy} 高于正向 ${normal.expectancy}` }
        : { label: '无差异', reason: '正反期望差在噪声范围内' }
  return { sample, enough, delta: Number(delta.toFixed(3)), verdict }
}

/** Mechanical check: does the current configuration beat its mirror image? */
export async function validateExperience(id, { days = 180, step = 1, db = memoryDb() } = {}) {
  const experience = getExperience(db, id)
  if (!experience) return { ok: false, error: 'not found' }
  if (TERMINAL.has(experience.status) && experience.status !== 'validated') return { ok: false, error: `经验已 ${experience.status}，不再运行验证` }
  const spec = experience.testSpec ?? {}
  const key = spec.key ?? experience.scope?.key ?? experience.scope?.instrument ?? 'BTCUSDT'
  if (!defOf(key)) return { ok: false, code: 'instrument_not_found', error: `标的不在当前市场目录/已不可回测：${key}（该经验不再有用，自动清理）` }
  const config = loadConfig()
  let loaded
  try {
    loaded = await loadBarsFor(key, Math.min(500, Math.round((Math.max(7, days) * 24) / 1)), config)
  } catch (error) {
    return { ok: false, error: `K 线获取失败：${String(error?.message ?? error)}` }
  }
  const { def, candles } = loaded
  if (!candles?.length) return { ok: false, error: '没有可用 K 线' }
  const normal = runVersion(def, config, candles, 'normal')
  const reverse = runVersion(def, config, candles, 'reverse')
  const comparison = compareVersions(normal, reverse)
  const metrics = {
    normal: summaryOf(normal),
    reverse: summaryOf(reverse),
    sample: comparison.sample,
    verdict: comparison.verdict,
    applied: normal.applied,
    transformMode: spec.transformMode ?? 'normal',
  }
  const experimentId = `ex:${sha(`${id}|${Date.now()}`, 12)}`
  const row = insertExperiment(db, {
    id: experimentId,
    experienceId: id,
    baseline: { hypothesis: String(experience.hypothesis) },
    status: comparison.enough ? 'completed' : 'insufficient',
    dataset: { key: def.key, market: def.market, candles: candles.length, from: normal.from, to: normal.to, asOf: Date.now(), days },
    metrics,
    note: comparison.verdict.reason,
  })
  // 1.0.104: no human approval gate. The mechanical mirror test decides:
  //   enough + 方向一致  -> auto validated (verified by auto-evolve)
  //   enough + 反向更强  -> auto falsified
  //   enough + 无差异    -> auto expired (no edge, do not keep as core experience)
  //   insufficient      -> keep candidate for a later retry (pruned when stale)
  // Humans can still veto a validated experience later (disputed/falsified/archived).
  const outcome = experienceAutoOutcome(comparison)
  const nextStatus = outcome === 'insufficient' ? (experience.status === 'candidate' ? 'candidate' : experience.status) : outcome
  const autoNote = outcome === 'validated'
    ? `自动机械检验通过：${comparison.verdict.reason}；已自动晋级（auto-evolve），人工可事后标争议/证伪/归档否决。`
    : outcome === 'falsified'
      ? `自动机械检验：${comparison.verdict.reason}；已自动证伪。`
      : outcome === 'expired'
        ? `自动机械检验：${comparison.verdict.reason}；无优势，自动过期。`
        : `机械检验：${comparison.verdict.reason}；样本不足，保留候选待更多数据（不会进入核心）。`
  const updated = updateExperience(db, id, {
    status: nextStatus,
    approvedBy: outcome === 'validated' ? 'auto-evolve' : null,
    metrics,
    dataset: row.dataset,
    version: Number(experience.version ?? 1) + 1,
    validatedAt: outcome === 'validated' ? Date.now() : null,
    note: autoNote,
  })
  upsertNode(db, { nodeId: id, kind: 'experience', label: updated.title, status: updated.status, meta: { hypothesis: String(updated.hypothesis).slice(0, 240), lastVerdict: comparison.verdict.label, auto: true } })
  return { ok: true, experiment: row, experience: updated, comparison, auto: { outcome, status: nextStatus, approvedBy: outcome === 'validated' ? 'auto-evolve' : null } }
}

const AUTO_APPROVER = 'auto-evolve'

/** 1.0.104 pure decision used by the automatic experience lifecycle. */
export function experienceAutoOutcome(comparison = {}) {
  if (!comparison?.enough) return 'insufficient'
  const label = comparison?.verdict?.label
  if (label === '方向一致') return 'validated'
  if (label === '反向更强') return 'falsified'
  return 'expired'
}

function removeExperienceRows(db, id) {
  try { db.prepare('DELETE FROM memory_experiments WHERE experience_id = ?').run(id) } catch { /* best effort */ }
  try { db.prepare('DELETE FROM memory_graph_edges WHERE from_id = ? OR to_id = ?').run(id, id) } catch { /* best effort */ }
  try { db.prepare('DELETE FROM memory_graph_nodes WHERE node_id = ?').run(id) } catch { /* best effort */ }
  try { db.prepare('DELETE FROM memory_experiences WHERE id = ?').run(id) } catch { /* best effort */ }
}

/**
 * 1.0.104 automatic experience evolution (no human approval).
 * - validates fresh candidates with the mechanical mirror test;
 * - auto-promotes validated rules / auto-falsifies losers / expires no-edge;
 * - keeps only what evolution can use: validated rules + fresh candidates
 *   still awaiting enough data; prunes failed/stale/archived rows and their
 *   graph/experiment debris.
 */
export async function autoEvolveExperiences({ db = memoryDb(), now = Date.now(), maxValidate = 20, staleHours = 12, retryMinutes = 180, failedKeepHours = 1, prune = true, config = loadConfig() } = {}) {
  const all = () => db.prepare('SELECT * FROM memory_experiences ORDER BY updated_at ASC').all()
  const validated = [], falsified = [], expired = [], insufficient = [], pruned = [], errors = []
  const parse = text => { try { return JSON.parse(text || 'null') } catch { return null } }
  const before = all()
  const pending = before.filter(row => ['candidate', 'validating'].includes(row.status))
  let attempts = 0
  for (const row of pending) {
    if (attempts >= Math.max(0, Number(maxValidate) || 0)) break
    const metrics = parse(row.metrics)
    const hadVerdict = Boolean(metrics?.verdict?.label)
    const ageMin = (now - (Number(row.updated_at) || Number(row.created_at) || 0)) / 60000
    // Already-tested candidate: retry only after retryMinutes (more data may help).
    if (hadVerdict && ageMin < Math.max(0, Number(retryMinutes) || 0)) continue
    attempts += 1
    // "old" is measured from creation: an old candidate that after validation
    // still has insufficient evidence has no value to evolution and is dropped.
    const createdAt = Number(row.created_at) || Number(row.updated_at) || now
    const staleBefore = (now - createdAt) > Math.max(1, Number(staleHours) || 24) * 3600000
    let r
    try { r = await validateExperience(row.id, { db }) } catch (e) { r = { ok: false, error: String(e?.message ?? e) } }
    if (!r?.ok) {
      if (r?.code === 'instrument_not_found') { removeExperienceRows(db, row.id); pruned.push(row.id); continue }
      errors.push({ id: row.id, error: String(r?.error ?? 'validate failed').slice(0, 160) }); continue
    }
    const outcome = r.auto?.outcome
    if (outcome === 'validated') validated.push(row.id)
    else if (outcome === 'falsified') falsified.push(row.id)
    else if (outcome === 'expired') expired.push(row.id)
    else {
      insufficient.push(row.id)
      // an old stale candidate that still lacks enough evidence is not useful
      // to evolution; drop it instead of retrying forever.
      if (staleBefore) { removeExperienceRows(db, row.id); pruned.push(row.id) }
    }
  }
  if (prune) {
    const failedKeep = Number(failedKeepHours) === 0 ? 0 : Math.max(1, Number(failedKeepHours) || 1)
    const failedCut = now - failedKeep * 3600000
    const staleCut = now - Math.max(1, Number(staleHours) || 24) * 3600000
    const disputedCut = now - 7 * 86400000
    const rows = all()
    for (const row of rows) {
      const age = Number(row.updated_at) || Number(row.created_at) || 0
      const status = row.status
      const hadVerdict = Boolean(parse(row.metrics)?.verdict?.label)
      const created = Number(row.created_at) || age
      const drop = status === 'expired' || status === 'archived'
        || (status === 'falsified' && age < failedCut)
        || (status === 'disputed' && age < disputedCut)
        || (['candidate', 'validating'].includes(status) && created < staleCut && hadVerdict)
      if (!drop) continue
      removeExperienceRows(db, row.id)
      pruned.push(row.id)
    }
  }
  const kept = all()
  return {
    ok: true, at: now, attempted: attempts, validated, falsified, expired, insufficient, pruned,
    errors, kept: kept.length, keptValidated: kept.filter(r => r.status === 'validated').length,
    keptPending: kept.filter(r => ['candidate', 'validating'].includes(r.status)).length,
    keptStatuses: kept.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc }, {}),
    changed: validated.length + falsified.length + expired.length + pruned.length > 0,
    autoApprover: AUTO_APPROVER,
  }
}

/** 1.0.104 automatic Meta-Brain proposals in a batched 6h token window. */
export async function autoMetaPropose({ db = memoryDb(), config = loadConfig(), metrics = null, now = Date.now(), everyHours = 6 } = {}) {
  if (!config.llm?.enabled || !config.llm?.apiKey || !config.llm?.baseUrl) return { ok: false, skipped: 'llm_off' }
  const last = metaGet(db, 'meta.auto', {}) || {}
  const everyMs = Math.max(1, Number(everyHours) || 6) * 3600000
  if (last.at && now - Number(last.at) < everyMs) return { ok: true, skipped: 'window', nextAt: Number(last.at) + everyMs, created: 0 }
  let dataAt = 0
  try { dataAt = db.prepare("SELECT MAX(occurred_at) AS at FROM memory_events WHERE type IN ('review','execution.order','decision')").get()?.at ?? 0 } catch { dataAt = 0 }
  if (last.dataAt && dataAt <= Number(last.dataAt)) return { ok: true, skipped: 'no-new-data', created: 0 }
  metaSet(db, 'meta.auto', { at: now, dataAt, running: true })
  let res
  try { res = await metaPropose({ db, config, metrics }) } catch (e) { res = { ok: false, error: String(e?.message ?? e) } }
  metaSet(db, 'meta.auto', { at: now, dataAt, created: Number(res?.created ?? 0), ok: Boolean(res?.ok), error: res?.ok ? null : String(res?.error ?? '').slice(0, 160) })
  return { ...res, auto: true, windowHours: Math.max(1, Number(everyHours) || 6) }
}

/**
 * Before a mechanical test can run, the hypothesis must name a falsifiable
 * comparison. This is what the UI shows the user before they approve anything.
 */
export function validationPlan(experience) {
  const spec = experience?.testSpec ?? {}
  return {
    key: spec.key ?? experience?.scope?.key ?? 'BTCUSDT',
    transformMode: spec.transformMode ?? 'normal',
    checks: ['同一数据集、同一费用口径', '正反变换镜像对照', '样本 >= 8 笔才给出方向判断', '机械检验通过即自动晋级；人工可事后否决'],
    caveat: '机械对照只检验方向是否优于镜像，不证明因果；自动晋级后可被人工标争议/证伪/归档否决，样本外与滚动验证仍由后续实验补充。',
  }
}

/** Turn a completed review into candidate lessons (rule-based, no LLM). */
export function distillReview(review, snapshot = null, { db = memoryDb() } = {}) {
  if (!review) return { ok: false, error: '没有复盘内容' }
  const created = []
  const byRegime = review.byRegime ?? []
  const worst = [...byRegime].filter(row => row.n >= 3).sort((a, b) => (a.pnl ?? 0) - (b.pnl ?? 0))[0]
  const best = [...byRegime].filter(row => row.n >= 3).sort((a, b) => (b.pnl ?? 0) - (a.pnl ?? 0))[0]
  const flow = snapshot?.market?.flow ?? null
  const marketContext = snapshot?.market ? {
    flow: flow?.side ?? null,
    flowScore: flow?.score ?? null,
    breadth: flow?.breadth ?? null,
    world: snapshot.market.world ?? null,
    session: snapshot.session?.label ?? null,
  } : null
  const scope = { key: review.instrumentsWatched?.[0] ?? snapshot?.instruments?.[0]?.key ?? 'BTCUSDT', ...(marketContext ? { marketContext } : {}) }
  if (worst && worst.pnl < 0) {
    const candidate = proposeExperience({
      title: `${worst.regime} 状态下的亏损集中`,
      hypothesis: `在 ${worst.regime} 状态中，当前策略的平均每笔收益为负（${worst.pnl}），降低该状态权重或暂停应改善整体期望。`,
      scope: { ...scope, regime: worst.regime },
      supportIds: [],
      dataset: { runId: review.session?.runId ?? null, asOf: Date.now(), n: worst.n },
      metrics: worst,
      testSpec: { key: scope.key, regime: worst.regime, transformMode: 'normal' },
      source: 'review',
      note: '由复盘规则自动提炼，需独立验证。',
    }, { db, source: 'review' })
    if (candidate.ok) created.push(candidate.experience)
  }
  if (best && best.pnl > 0) {
    const candidate = proposeExperience({
      title: `${best.regime} 是当前优势状态`,
      hypothesis: `在 ${best.regime} 状态中，当前策略保持正期望（${best.pnl}），可保留或小幅提高权重。`,
      scope: { ...scope, regime: best.regime },
      dataset: { runId: review.session?.runId ?? null, asOf: Date.now(), n: best.n },
      metrics: best,
      testSpec: { key: scope.key, regime: best.regime, transformMode: 'normal' },
      source: 'review',
      note: '由复盘规则自动提炼；优势可能来自样本偏差。',
    }, { db, source: 'review' })
    if (candidate.ok) created.push(candidate.experience)
  }
  for (const finding of review.findings ?? []) {
    if (created.length >= 4) break
    const text = String(finding).slice(0, 300)
    if (!text) continue
    const candidate = proposeExperience({
      title: `复盘发现：${text.slice(0, 40)}`,
      hypothesis: `${text} 若重复出现，应能通过冻结数据集复现。`,
      scope,
      dataset: { runId: review.session?.runId ?? null, asOf: Date.now() },
      testSpec: { key: scope.key, transformMode: 'normal' },
      source: 'review',
    }, { db, source: 'review' })
    if (candidate.ok) created.push(candidate.experience)
  }
  return { ok: true, created: created.length, experiences: created, note: created.length ? null : '复盘样本不足，未生成候选经验' }
}

/** Compare the recorded decision against its mirror on the same bars. */
export async function counterfactual(eventId, { db = memoryDb(), days = 30 } = {}) {
  const event = getEvent(db, eventId)
  if (!event) return { ok: false, error: 'event not found' }
  if (event.type !== 'decision') return { ok: false, error: '只支持对 decision 事件做反事实比较' }
  const key = event.instrument
  const config = loadConfig()
  const asOf = Number(event.occurredAt)
  if (!(asOf > 0)) return { ok: false, error: '缺少决策时间' }
  const horizonMs = Math.max(1, Number(days)) * 86400000
  let loaded
  try {
    // Load enough history for warmup and the full post-decision horizon, ending
    // at the horizon rather than "today". The simulation is then started at the
    // decision bar, so bars after the decision are never used to choose it.
    loaded = await loadBarsFor(key, 1500, config, asOf + horizonMs)
  } catch (error) {
    return { ok: false, error: `K 线获取失败：${String(error?.message ?? error)}` }
  }
  const { def } = loaded
  const candles = loaded.candles.filter(row => row[0] <= asOf + horizonMs)
  const startIndex = candles.findIndex(row => row[0] >= asOf)
  if (startIndex < 150 || candles[startIndex][0] - asOf > (def.market === 'cn' ? 4 * 86400000 : 3600000)) return { ok: false, error: '决策窗口或预热历史不足' }
  if (!candles.length || startIndex >= candles.length) return { ok: false, error: '原决策时点没有可用 K 线' }
  const normal = runVersion(def, config, candles, 'normal', startIndex)
  const reverse = runVersion(def, config, candles, 'reverse', startIndex)
  const comparison = compareVersions(normal, reverse, 4)
  const experimentId = `cf:${sha(`${eventId}|${Date.now()}`, 12)}`
  const experiment = insertExperiment(db, {
    id: experimentId,
    experienceId: null,
    baseline: { hypothesis: `反事实：${event.payload?.direction ?? '—'} ${event.instrument} 若反向执行，结果是否更好？` },
    status: 'completed',
    dataset: { key: def.key, market: def.market, candles: candles.length, from: normal.from, to: normal.to, asOf, startIndex, days, eventId },
    metrics: { normal: summaryOf(normal), reverse: summaryOf(reverse), sample: comparison.sample, verdict: comparison.verdict },
    note: comparison.verdict.reason,
    config: { eventId, strategyVersion: 'current-research', originalVersionVerified: false },
  })
  return {
    ok: true,
    eventId,
    decision: { action: event.payload?.action, direction: event.payload?.direction, time: event.occurredAt },
    experiment,
    caveat: '反事实从原决策 K 线开始，窗口截止到决策后 N 天，开仓判断不使用未来 K 线；仍不等于当时真实可得收益。',
  }
}

/** Similar cases: same instrument and/or regime, with their next close outcome. */
export function similarCases({ db = memoryDb(), instrument = null, regime = null, strategyId = null, limit = 12 } = {}) {
  const where = []
  const params = []
  if (instrument) { where.push('instrument = ?'); params.push(instrument) }
  if (regime) { where.push('regime = ?'); params.push(regime) }
  if (strategyId) { where.push("json_extract(payload, '$.strategyId') = ?"); params.push(strategyId) }
  where.push("type = 'decision'")
  const rows = db.prepare(`SELECT * FROM memory_events WHERE ${where.join(' AND ')} ORDER BY occurred_at DESC LIMIT ?`).all(...params, Math.min(200, Number(limit) * 4))
  const cases = []
  for (const row of rows) {
    const payload = JSON.parse(row.payload ?? '{}')
    const close = db.prepare(`
      SELECT * FROM memory_events WHERE type = 'execution.order' AND run_id = ? AND instrument = ?
        AND occurred_at >= ? AND json_extract(payload, '$.action') = 'close'
      ORDER BY occurred_at ASC LIMIT 1
    `).get(row.run_id, row.instrument, row.occurred_at)
    const closePayload = close ? JSON.parse(close.payload ?? '{}') : null
    cases.push({
      eventId: row.event_id,
      at: row.occurred_at,
      runId: row.run_id,
      instrument: row.instrument,
      regime: row.regime,
      action: payload.action,
      direction: payload.direction,
      reason: payload.reason,
      outcome: closePayload ? { pnl: closePayload.pnl ?? null, closedAt: close.occurred_at, source: 'recorded' } : { pnl: null, source: 'unrecorded', note: '该决策没有对应的平仓记录，结果未知' },
    })
    if (cases.length >= Number(limit)) break
  }
  return {
    query: { instrument, regime, strategyId },
    cases,
    supports: cases.filter(item => (item.outcome.pnl ?? 0) > 0).length,
    counters: cases.filter(item => (item.outcome.pnl ?? 0) <= 0 && item.outcome.source === 'recorded').length,
    unknown: cases.filter(item => item.outcome.source !== 'recorded').length,
    note: '结果来自当时记录，缺失的平仓保持未知，不以 0 计入。',
  }
}

/** Meta Brain: ask the configured model for falsifiable candidate lessons. */
export async function metaPropose({ db = memoryDb(), config = loadConfig(), metrics = null } = {}) {
  if (!config.llm?.enabled || !config.llm?.apiKey || !config.llm?.baseUrl) {
    return { ok: false, error: '未配置外部模型（llm.enabled/apiKey/baseUrl），Meta Brain 保持离线' }
  }
  const recent = listExperiences(db, { limit: 20 })
  const brief = {
    metrics: metrics ?? {},
    recent: recent.map(exp => ({ title: exp.title, hypothesis: exp.hypothesis, status: exp.status, metrics: exp.metrics })),
  }
  const prompt = [
    '你是个人交易研究系统的审查者。只输出 JSON。',
    '基于给定指标与近期经验，提出最多 3 条可证伪的候选经验。',
    '不要声称因果；每条必须给出 scope（key/regime）、可复现的检验方向与风险提示。',
    'scope.key 与 testSpec.key 必须是可回测的标的代码（如 BTCUSDT/ETHUSDT/SOLUSDT/BNBUSDT/AAOIUSDT），不要写 regime: / yuanshi: 等标签。',
    '格式：{"items":[{"title":"","hypothesis":"","scope":{"key":""},"testSpec":{"key":"","transformMode":"normal"},"reason":""}]}',
  ].join('\n')
  let parsed
  try {
    parsed = await completeJson({ task: 'meta', system: prompt, user: JSON.stringify(brief), maxTokens: 6000 })
  } catch (error) {
    return { ok: false, error: `Meta Brain 请求失败：${String(error?.message ?? error)}` }
  }
  const items = Array.isArray(parsed?.items) ? parsed.items : []
  const created = []
  for (const item of items.slice(0, 3)) {
    const title = String(item?.title ?? '').trim()
    const hypothesis = String(item?.hypothesis ?? '').trim()
    if (!title || !hypothesis) continue
    // Meta-Brain may only propose testable keys from the live market catalog;
    // free-form labels like "regime:trendUp" or "yuanshi:short:crypto" are not
    // backtestable and used to create useless candidates. Drop them at source.
    const key = String(item?.testSpec?.key ?? item?.scope?.key ?? 'BTCUSDT').trim()
    if (!defOf(key)) continue
    const result = proposeExperience({
      title,
      hypothesis,
      scope: { ...(item.scope ?? {}), key },
      testSpec: { transformMode: 'normal', ...(item.testSpec ?? {}), key },
      dataset: { source: 'meta_brain', asOf: Date.now() },
      source: 'meta',
      note: String(item.reason ?? '').slice(0, 400),
    }, { db, source: 'meta' })
    if (result.ok) created.push(result.experience)
  }
  metaSet(db, 'meta.last', { at: Date.now(), created: created.length })
  return { ok: true, created: created.length, experiences: created, provider: config.llm.model ?? null }
}

/**
 * External Brain / Decision closed loop, simulation only: an outside decision
 * is recorded, mirrored against the same bars, and never touches the venue.
 */
export async function simulateExternalDecision(input = {}, { db = memoryDb() } = {}) {
  const instrument = input.instrument ?? input.key
  const action = String(input.action ?? '').toLowerCase()
  if (!instrument) return { ok: false, error: '缺少 instrument' }
  if (!['long', 'short', 'wait', 'close'].includes(action)) return { ok: false, error: 'action 仅支持 long/short/wait/close' }
  const eventId = `ext:${sha(`${instrument}|${action}|${Date.now()}`, 12)}`
  const config = loadConfig()
  const normal = action === 'wait' ? null : await loadBarsFor(instrument, 400, config).then(({ def, candles }) => ({ def, candles, result: runVersion(def, config, candles, 'normal') })).catch(() => null)
  const reverse = action === 'wait' || !normal ? null : runVersion(normal.def, config, normal.candles, 'reverse')
  const comparison = normal && reverse ? compareVersions(normal.result, reverse, 4) : null
  const target = normal ? { key: normal.def.key, market: normal.def.market } : { key: instrument, market: null }
  const experimentId = `ext-exp:${sha(eventId, 12)}`
  const experiment = insertExperiment(db, {
    id: experimentId,
    experienceId: null,
    baseline: { hypothesis: `外部决策 ${action} ${instrument}（仅模拟）` },
    status: 'simulated',
    dataset: { key: target.key, market: target.market, candles: normal?.candles?.length ?? 0, from: normal?.result?.from ?? null, to: normal?.result?.to ?? null, asOf: Date.now() },
    metrics: comparison ? { normal: normal.result.stats, reverse: reverse?.stats ?? null, sample: comparison.sample, verdict: comparison.verdict } : { skipped: true },
    note: comparison ? comparison.verdict.reason : 'wait 决策不产生委托，仅记录',
    config: { external: true, source: String(input.source ?? 'external') },
  })
  const event = {
    eventId, type: 'external.decision', occurredAt: Date.now(), observedAt: Date.now(),
    status: 'draft', availability: comparison?.enough ? 'complete' : 'partial',
    instrument: String(instrument), payload: { instrument: String(instrument), action, note: input.note ?? null, source: input.source ?? 'external', simulationOnly: true, experimentId, comparison: comparison?.verdict ?? null, explicit: true },
  }
  const result = insertEvent(db, event)
  metaSet(db, 'external.last', { at: Date.now(), instrument: String(instrument), action, simulationOnly: true })
  return {
    ok: true,
    eventId: result.inserted ? result.eventId : result.eventId,
    experiment,
    comparison,
    constraints: ['仅记录与模拟，未提交真实委托', '不修改风控/账户/密钥', '外部决策不能自行晋级为已验证经验'],
  }
}

export function experienceDetail(id, { db = memoryDb() } = {}) {
  const experience = getExperience(db, id)
  if (!experience) return null
  return {
    ...experience,
    allowed: TRANSITIONS[experience.status] ?? [],
    plan: validationPlan(experience),
    experiments: listExperiments(db, { experienceId: id, limit: 20 }),
  }
}
