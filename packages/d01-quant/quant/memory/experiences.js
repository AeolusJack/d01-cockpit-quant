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
import { getFailureLessons, learnExperienceFailure, recordFailureLesson } from './failure-lessons.js'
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
  if (typeof id !== 'string' || !id.trim()) return { ok: false, error: '缺少经验 id' }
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

function runVersion(def, config, candles, transformMode, startIndex = null, includeTrades = false) {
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
    includeTrades,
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

/**
 * 1.0.121 risk-avoidance experience lane. A "pause/skip this regime or symbol"
 * hypothesis cannot be tested by normal-vs-mirror (mirror is the opposite
 * direction, not "do nothing"); the old mirror-only validator therefore
 * falsified almost every risk lesson. Risk lessons are now validated by
 * skipping the risky subset and comparing DRAWDOWN / total PnL / loss cluster:
 * validated = dropping the subset reduces max drawdown or improves total PnL
 * and the subset itself is a losing cluster. This is how survival lessons
 * (pause a losing symbol / regime) become durable constraints.
 */
function riskStatsFrom(list = []) {
  const rows = Array.isArray(list) ? list : []
  const wins = rows.filter(t => Number(t.pnl) > 0)
  const losses = rows.filter(t => Number(t.pnl) <= 0)
  const grossWin = wins.reduce((s, t) => s + Number(t.pnl || 0), 0)
  const grossLoss = Math.abs(losses.reduce((s, t) => s + Number(t.pnl || 0), 0))
  const curve = []
  let equity = 100
  for (const t of rows) { equity += Number(t.pnl || 0); curve.push(equity) }
  let peak = 100; let dd = 0
  for (const v of curve) { peak = Math.max(peak, v); dd = Math.max(dd, (peak - v) / peak) }
  return {
    trades: rows.length, wins: wins.length, losses: losses.length,
    winRate: rows.length ? Number(((wins.length / rows.length) * 100).toFixed(1)) : null,
    avgWin: wins.length ? Number((grossWin / wins.length).toFixed(2)) : null,
    avgLoss: losses.length ? Number((grossLoss / losses.length).toFixed(2)) : null,
    profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : null,
    expectancy: rows.length ? Number(((grossWin - grossLoss) / rows.length).toFixed(2)) : null,
    totalPnlPct: Number((equity - 100).toFixed(2)),
    maxDrawdownPct: Number((dd * 100).toFixed(2)),
  }
}

export function compareRiskAvoid({ trades = [], regime = null, side = null, minTrades = 8 } = {}) {
  const subset = (trades ?? []).filter(t => (!regime || t.regime === regime) && (!side || t.side === side))
  const rest = (trades ?? []).filter(t => !subset.includes(t))
  const sub = riskStatsFrom(subset); const rem = riskStatsFrom(rest); const all = riskStatsFrom(trades)
  const sample = sub.trades
  const enough = sample >= minTrades
  const ddCut = Number((all.maxDrawdownPct - rem.maxDrawdownPct).toFixed(2))
  const pnlGain = Number((rem.totalPnlPct - all.totalPnlPct).toFixed(2))
  const riskCluster = sample > 0 && (sub.totalPnlPct < 0 || ((sub.expectancy ?? 0) < 0 && (sub.winRate ?? 100) < 45))
  let verdict
  if (!enough) verdict = { label: '样本不足', reason: `该状态/子集只有 ${sample} 笔 < ${minTrades}，按未知处理（不会当成安全）` }
  else if (!riskCluster) verdict = { label: '风险规避无效', reason: `该子集本身不是亏损簇（${sample} 笔净 ${sub.totalPnlPct}%，胜率 ${sub.winRate}%）；暂停没有依据` }
  else if (ddCut >= 0.5 || pnlGain >= 1) verdict = { label: '风险规避有效', reason: `去掉该子集后：最大回撤 ${all.maxDrawdownPct}%→${rem.maxDrawdownPct}%，总收益 ${all.totalPnlPct}%→${rem.totalPnlPct}%；子集 ${sample} 笔净 ${sub.totalPnlPct}%` }
  else verdict = { label: '无差异', reason: `该子集是亏损簇，但去掉后回撤/收益改善不足（回撤 ${all.maxDrawdownPct}%→${rem.maxDrawdownPct}%，收益 ${all.totalPnlPct}%→${rem.totalPnlPct}%）` }
  return { intent: 'risk-avoid', sample, enough, subset: sub, rest: rem, all, ddCut, pnlGain, delta: pnlGain, verdict }
}

/** Mechanical check: does the current configuration beat its mirror image? */
export async function validateExperience(id, { days = 180, step = 1, db = memoryDb() } = {}) {
  if (typeof id !== 'string' || !id.trim()) return { ok: false, error: '缺少经验 id（请先点开一条经验再校验）' }
  const experience = getExperience(db, id)
  if (!experience) return { ok: false, error: 'not found' }
  if (TERMINAL.has(experience.status) && experience.status !== 'validated') return { ok: false, error: `经验已 ${experience.status}，不再运行验证` }
  const spec = experience.testSpec ?? {}
  const riskAvoid = spec.intent === 'risk-avoid' || spec.claim === 'risk_avoid'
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
  const normal = runVersion(def, config, candles, 'normal', null, riskAvoid)
  const reverse = riskAvoid ? null : runVersion(def, config, candles, 'reverse')
  // 1.0.108: regime-conditioned hypotheses are tested on the trades of that
  // regime only. The old validator ignored testSpec.regime and compared the
  // global strategy, so regime lessons ("trendUp 做多无优势") were judged on
  // unrelated trades and always falsified.
  let comparison
  let regimeSample = null
  const regime = spec.regime ? String(spec.regime) : null
  if (riskAvoid) {
    comparison = compareRiskAvoid({ trades: normal.tradeList ?? [], regime, side: spec.side ? String(spec.side) : null })
  } else if (regime && normal.byRegime?.[regime] && reverse.byRegime?.[regime]) {
    const rn = normal.byRegime[regime], rr = reverse.byRegime[regime]
    const nn = { trades: rn.trades ?? 0, wins: rn.wins ?? 0, expectancy: rn.trades ? (rn.pnl ?? 0) / rn.trades : 0 }
    const nr = { trades: rr.trades ?? 0, wins: rr.wins ?? 0, expectancy: rr.trades ? (rr.pnl ?? 0) / rr.trades : 0 }
    comparison = compareVersions(nn, nr)
    regimeSample = { regime, normal: nn, reverse: nr }
  } else if (regime) {
    comparison = { sample: 0, enough: false, delta: 0, verdict: { label: '样本不足', reason: `regime ${regime} 在回测中没有足够成交样本，按未知处理` } }
    regimeSample = { regime, normal: { trades: 0 }, reverse: { trades: 0 } }
  } else {
    comparison = compareVersions(normal, reverse)
  }
  const metrics = riskAvoid
    ? {
        intent: 'risk-avoid',
        normal: summaryOf(normal),
        risk: { subset: comparison.subset, rest: comparison.rest, all: comparison.all, ddCut: comparison.ddCut, pnlGain: comparison.pnlGain },
        sample: comparison.sample,
        verdict: comparison.verdict,
        applied: normal.applied,
        transformMode: 'normal',
        regime: regime || null,
        regimeSample: null,
        // core.js reads expectancy/netPnl<0 to build a risk constraint; the
        // risky subset's negative expectancy is the evidence for avoiding it.
        expectancy: comparison.subset?.expectancy ?? 0,
        netPnl: comparison.subset?.totalPnlPct ?? 0,
        pnl: comparison.subset?.totalPnlPct ?? 0,
      }
    : {
        normal: summaryOf(normal),
        reverse: summaryOf(reverse),
        sample: comparison.sample,
        verdict: comparison.verdict,
        applied: normal.applied,
        transformMode: spec.transformMode ?? 'normal',
        regime: regime || null,
        regimeSample,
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
  const autoNote = riskAvoid
    ? `风险规避机械检验：${comparison.verdict.reason}；${outcome === 'validated' ? '已自动晋级（生存规则，暂停/降风险优先于收益）' : outcome === 'falsified' ? '暂停无依据，自动证伪' : outcome === 'expired' ? '改善不足，自动过期' : '样本不足，保留候选' }。`
    : outcome === 'validated'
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
  if (label === '方向一致' || label === '风险规避有效') return 'validated'
  if (label === '反向更强' || label === '风险规避无效') return 'falsified'
  return 'expired'
}

/**
 * 1.0.121: seed risk-avoidance candidates from durable failure lessons when no
 * fresh review loss cluster exists. Count>=2 failure-lesson hits for a symbol
 * become a "should we pause new entries?" risk hypothesis (validated by
 * compareRiskAvoid, not by mirror).
 */
export function proposeRiskAvoidCandidates({ db = memoryDb(), now = Date.now() } = {}) {
  const created = []
  try {
    const lessons = getFailureLessons().lessons ?? []
    const groups = new Map()
    for (const item of lessons) {
      const key = String(item?.scope?.key ?? (String(item?.title ?? '').match(/^([A-Z0-9]+USDT)/)?.[1] ?? '')).trim()
      if (!key || !defOf(key)) continue
      const g = groups.get(key) ?? { key, count: 0, lesson: item.lesson ?? '', title: item.title ?? '' }
      g.count += Number(item.count ?? 1) || 1
      groups.set(key, g)
    }
    const recent = new Set(listExperiences(db, { limit: 40 }).map(x => x.title))
    for (const g of [...groups.values()].filter(x => x.count >= 2).sort((a, b) => b.count - a.count).slice(0, 2)) {
      const title = `风险规避：${g.key} 近期失败教训累积 ${g.count} 次，是否应暂停新开仓`
      if (recent.has(title)) continue
      try {
        const row = insertExperience(db, {
          id: `exp:${sha(`${title}|${now}`, 12)}`, title,
          hypothesis: `${g.key} 在失败记忆中反复出现（累计 ${g.count} 次）：${g.lesson || g.title}；暂停该标的新开仓应能降低最大回撤/亏损（风险规避检验：对比去掉该标的后回撤与总收益，不要求提高收益）。`,
          scope: { key: g.key, side: 'both' }, status: 'candidate', supportIds: [], counterIds: [],
          dataset: { source: 'failure_lessons', asOf: now, n: g.count }, asOf: now, metrics: { n: g.count, source: 'failure_lessons' },
          version: 1, testSpec: { key: g.key, intent: 'risk-avoid', claim: 'risk_avoid', transformMode: 'normal' },
          lineage: {}, parentId: null, source: 'failure_lessons', note: '由失败记忆自动提炼：风险规避型经验；通过后暂停该标的/状态新开仓（生存优先）。',
        })
        if (row) { upsertNode(db, { nodeId: row.id, kind: 'experience', label: title, status: 'candidate', meta: { source: 'failure_lessons' } }); created.push(row); recent.add(title) }
      } catch { /* best effort */ }
    }
  } catch { /* failure lessons optional */ }
  return { ok: true, created }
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
export async function autoEvolveExperiences({ db = memoryDb(), now = Date.now(), maxValidate = 20, staleHours = 12, retryMinutes = 180, failedKeepHours = 168, prune = true, config = loadConfig() } = {}) {
  const all = () => db.prepare('SELECT * FROM memory_experiences ORDER BY updated_at ASC').all()
  const validated = [], falsified = [], expired = [], insufficient = [], pruned = [], errors = [], failureLessons = []
  const parse = text => { try { return JSON.parse(text || 'null') } catch { return null } }
  try { proposeRiskAvoidCandidates({ db, now }) } catch { /* best effort */ }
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
    if (outcome === 'falsified' || outcome === 'expired') {
      // 1.0.108: failures are learning evidence. Persist a durable failure
      // lesson BEFORE any retention pruning, and keep the experience row for
      // failedKeepHours (default 7 days) instead of deleting it in 1h.
      try {
        const exp = getExperience(db, row.id) || row
        const lesson = learnExperienceFailure(exp, r.metrics, outcome, { now })
        if (lesson?.ok) failureLessons.push(lesson.lesson?.id || row.id)
      } catch { /* best effort */ }
    }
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
    const failedKeep = Number(failedKeepHours) === 0 ? 0 : Math.max(1, Number(failedKeepHours) || 168)
    const failedCut = now - failedKeep * 3600000
    const staleCut = now - Math.max(1, Number(staleHours) || 24) * 3600000
    const disputedCut = now - 7 * 86400000
    const rows = all()
    for (const row of rows) {
      const age = Number(row.updated_at) || Number(row.created_at) || 0
      const status = row.status
      const hadVerdict = Boolean(parse(row.metrics)?.verdict?.label)
      const created = Number(row.created_at) || age
      const drop = (status === 'expired' && age < failedCut)
        || (status === 'archived' && age < disputedCut)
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
    errors, failureLessons: failureLessons.length, kept: kept.length, keptValidated: kept.filter(r => r.status === 'validated').length,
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
  const riskAvoid = spec.intent === 'risk-avoid' || spec.claim === 'risk_avoid'
  return {
    key: spec.key ?? experience?.scope?.key ?? 'BTCUSDT',
    transformMode: spec.transformMode ?? 'normal',
    intent: riskAvoid ? 'risk-avoid' : 'alpha',
    checks: riskAvoid
      ? ['同一数据集、同一费用口径', '去掉该标的/状态子集后：最大回撤是否下降 / 总收益是否改善', '子集本身必须是亏损簇（净收益<0 或低胜率负期望）', '样本 >= 8 笔才给判断；检验通过即自动晋级为风险规避经验（网格 gate 会暂停该标的/状态新开仓）']
      : ['同一数据集、同一费用口径', '正反变换镜像对照', '样本 >= 8 笔才给出方向判断', '机械检验通过即自动晋级；人工可事后否决'],
    caveat: riskAvoid
      ? '风险规避检验看“避开该子集能否降低回撤/亏损”，不要求提高收益；单次未触发不等于无效（是结构性风险簇才保留）。样本外与滚动验证仍由后续实验补充。'
      : '机械对照只检验方向是否优于镜像，不证明因果；自动晋级后可被人工标争议/证伪/归档否决，样本外与滚动验证仍由后续实验补充。',
  }
}

/** Turn a completed review into candidate lessons (rule-based, no LLM). */
export function distillReview(review, snapshot = null, { db = memoryDb(), now = Date.now() } = {}) {
  if (!review) return { ok: false, error: '没有复盘内容' }
  const created = []
  const failedLessons = []
  const recent = new Set()
  try {
    for (const row of db.prepare('SELECT title FROM memory_experiences WHERE created_at > ?').all(now - 12 * 3600000)) recent.add(row.title)
  } catch { /* best effort */ }
  const byRegime = Array.isArray(review.byRegime) ? review.byRegime : []
  const bySymbol = Array.isArray(review.bySymbol) ? review.bySymbol : []
  const worst = [...byRegime].filter(row => Number(row.n) >= 3).sort((a, b) => (a.pnl ?? 0) - (b.pnl ?? 0))[0]
  const best = [...byRegime].filter(row => Number(row.n) >= 3).sort((a, b) => (b.pnl ?? 0) - (a.pnl ?? 0))[0]
  const usableKey = (k) => { try { return Boolean(k) && Boolean(defOf(k)) } catch { return false } }
  const snapKey = snapshot?.instruments?.find(i => usableKey(i?.key))?.key
  const symbolKeys = bySymbol.map(r => r.key).filter(usableKey)
  const key = symbolKeys[0] || (usableKey(snapKey) ? snapKey : 'BTCUSDT')
  const flow = snapshot?.market?.flow ?? null
  const marketContext = snapshot?.market ? { flow: flow?.side ?? null, flowScore: flow?.score ?? null, breadth: flow?.breadth ?? null, world: snapshot.market.world ?? null, session: snapshot.session?.label ?? null } : null
  const scope = { key, ...(marketContext ? { marketContext } : {}) }
  const pushCandidate = (input) => {
    if (created.length >= 4) return
    if (recent.has(input.title)) return
    const candidate = proposeExperience({ ...input, supportIds: [], dataset: { runId: review.session?.runId ?? review.sessionStartedAt ?? null, ...(input.dataset || {}), asOf: now, n: input.n ?? input.dataset?.n ?? 0 }, source: 'review' }, { db, source: 'review' })
    if (candidate.ok) { created.push(candidate.experience); recent.add(input.title) }
  }
  // Regime hypotheses are genuinely regime-conditioned in 1.0.108; use the
  // average (pnl / n), not the total, and never claim a total is a per-trade mean.
  // 1.0.121 risk-avoidance lane: a losing regime/symbol becomes a survival
  // hypothesis validated by "skip subset → lower drawdown/loss", not by the
  // mirror test (which falsified nearly every risk lesson).
  if (worst && worst.pnl < 0 && Number(worst.n) >= 3) {
    pushCandidate({
      title: `风险规避：${worst.regime} 状态（${key}）是否应暂停/降权`,
      hypothesis: `在 ${key} 的 ${worst.regime} 状态开仓近期 ${worst.n} 笔完整回合净 ${worst.pnl}U（均 ${(worst.pnl / Math.max(1, worst.n)).toFixed(3)}U/笔）；暂停或降权该状态应能降低最大回撤/亏损、提高生存率（风险规避检验：去掉该子集后看回撤与总收益，而不是看是否跑赢镜像）。`,
      scope: { ...scope, regime: worst.regime }, metrics: { n: worst.n, totalPnl: worst.pnl, avgPnl: Number((worst.pnl / Math.max(1, worst.n)).toFixed(4)), intent: 'risk-avoid' },
      testSpec: { key, regime: worst.regime, intent: 'risk-avoid', claim: 'risk_avoid', transformMode: 'normal' }, source: 'review', note: '由复盘亏损簇自动提炼：验证避开该状态是否降低回撤/亏损；通过后作为生存规则暂停该标的状态新开仓。',
    })
  }
  {
    const worstNeg = [...bySymbol].filter(r => Number(r.n) >= 4 && Number(r.pnl) < 0 && usableKey(r.key)).sort((a, b) => (a.pnl ?? 0) - (b.pnl ?? 0))[0]
    if (worstNeg) {
      pushCandidate({
        title: `风险规避：${worstNeg.key} 是否应暂停新开仓`,
        hypothesis: `${worstNeg.key} 近期 ${worstNeg.n} 笔完整回合净 ${worstNeg.pnl}U、胜率 ${worstNeg.winRate ?? '—'}%；暂停该标的新开仓应能降低最大回撤/亏损（风险规避检验：对比去掉该标的后回撤与总收益）。`,
        scope: { key: worstNeg.key, side: 'both' }, metrics: { n: worstNeg.n, totalPnl: worstNeg.pnl, avgPnl: worstNeg.avg, winRate: worstNeg.winRate, intent: 'risk-avoid' },
        testSpec: { key: worstNeg.key, intent: 'risk-avoid', claim: 'risk_avoid', transformMode: 'normal' }, source: 'review', note: '由亏损标的自动提炼：通过后网格 gate 会暂停该标的/状态新开仓（生存优先，不要求提高收益）。',
      })
    }
  }
  if (worst && worst.pnl < 0) {
    pushCandidate({
      title: `${worst.regime} 状态：当前规则方向是否相对镜像有正 edge`,
      hypothesis: `在 ${worst.regime} 状态中，当前规则方向的扣费后期望相对其镜像应更高（近期 ${worst.n} 笔完整回合净 ${worst.pnl}U，均 ${(worst.pnl / Math.max(1, worst.n)).toFixed(3)}U/笔）；若无优势/反向更强则降权或暂停。`,
      scope: { ...scope, regime: worst.regime }, metrics: { n: worst.n, totalPnl: worst.pnl, avgPnl: Number((worst.pnl / Math.max(1, worst.n)).toFixed(4)) },
      testSpec: { key, regime: worst.regime, transformMode: 'normal', claim: 'regime_direction_edge' }, source: 'review', note: '由复盘规则自动提炼：按 regime 过滤后的正反镜像检验；失败进入失败记忆。',
    })
  }
  if (best && best.pnl > 0) {
    pushCandidate({
      title: `${best.regime} 状态：当前规则方向的正 edge 复核`,
      hypothesis: `在 ${best.regime} 状态中，当前规则方向相对镜像保持正期望（近期 ${best.n} 笔完整回合净 ${best.pnl}U，均 ${(best.pnl / Math.max(1, best.n)).toFixed(3)}U/笔）。`,
      scope: { ...scope, regime: best.regime }, metrics: { n: best.n, totalPnl: best.pnl, avgPnl: Number((best.pnl / Math.max(1, best.n)).toFixed(4)) },
      testSpec: { key, regime: best.regime, transformMode: 'normal', claim: 'regime_direction_edge' }, source: 'review', note: '由复盘规则自动提炼；优势可能来自样本偏差，按 regime 过滤后复检。',
    })
  }
  // Positive symbol clusters with enough full round trips become testable
  // positive candidates; negative symbols/regimes/sides become durable failure
  // lessons + loss guards (no fake "avoid" experience that the mirror test can
  // never confirm).
  for (const row of bySymbol.filter(r => Number(r.n) >= 4 && usableKey(r.key)).sort((a, b) => (b.pnl ?? 0) - (a.pnl ?? 0)).slice(0, 2)) {
    if (Number(row.pnl) <= 0) continue
    pushCandidate({
      title: `${row.key}：近期 ${row.n} 笔完整回合净 +${(row.pnl ?? 0).toFixed(2)}U`,
      hypothesis: `在 ${row.key} 上，当前规则方向相对镜像有正 edge（近期 ${row.n} 笔完整回合胜率 ${row.winRate ?? '—'}%，净 ${row.pnl}U）。`,
      scope: { key: row.key, side: 'both' }, metrics: { n: row.n, totalPnl: row.pnl, avgPnl: row.avg, winRate: row.winRate },
      testSpec: { key: row.key, transformMode: 'normal', claim: 'symbol_direction_edge' }, source: 'review', note: '由完整回合盈利簇提炼；须过正反镜像复检才晋级。',
    })
  }
  for (const row of bySymbol.filter(r => Number(r.n) >= 3 && Number(r.pnl) < 0).sort((a, b) => (a.pnl ?? 0) - (b.pnl ?? 0)).slice(0, 3)) {
    try {
      const l = recordFailureLesson({
        title: `标的 ${row.key} 近期亏损`, lesson: `${row.key} 完整回合 ${row.n} 笔，胜率 ${row.winRate ?? '—'}%，净 ${Number(row.pnl).toFixed(2)}U（均 ${Number(row.avg ?? 0).toFixed(4)}U/笔）→ 暂停/降权该标的，先观察。`,
        scope: { key: row.key, symbol: row.key }, evidence: { n: row.n, winRate: row.winRate, net: row.pnl, avg: row.avg }, source: 'review', signature: `review-symbol|${row.key}`, now,
      }); if (l.ok) failedLessons.push(l.lesson.id)
    } catch { /* best effort */ }
  }
  for (const row of byRegime.filter(r => Number(r.n) >= 3 && Number(r.pnl) < 0).slice(0, 2)) {
    try {
      const l = recordFailureLesson({
        title: `regime ${row.regime} 近期亏损`, lesson: `「${row.regime}」完整回合 ${row.n} 笔，胜率 ${row.winRate ?? '—'}%，净 ${Number(row.pnl).toFixed(2)}U → 该阶段降频/小仓，避免追单。`,
        scope: { regime: row.regime }, evidence: { n: row.n, winRate: row.winRate, net: row.pnl }, source: 'review', signature: `review-regime|${row.regime}`, now,
      }); if (l.ok) failedLessons.push(l.lesson.id)
    } catch { /* best effort */ }
  }
  for (const row of (Array.isArray(review.bySide) ? review.bySide : []).filter(r => Number(r.n) >= 5 && Number(r.pnl) < 0).slice(0, 2)) {
    try {
      const l = recordFailureLesson({
        title: `${row.key === 'long' ? '做多' : '做空'}方向近期亏损`, lesson: `${row.key === 'long' ? '做多' : '做空'}完整回合 ${row.n} 笔，胜率 ${row.winRate ?? '—'}%，净 ${Number(row.pnl).toFixed(2)}U → 该方向需收敛，已进入亏损保护候选。`,
        scope: { side: row.key }, evidence: { n: row.n, winRate: row.winRate, net: row.pnl }, source: 'review', signature: `review-side|${row.key}`, now,
      }); if (l.ok) failedLessons.push(l.lesson.id)
    } catch { /* best effort */ }
  }
  return { ok: true, created: created.length, experiences: created, failureLessons: failedLessons.length, note: created.length ? null : (failedLessons.length ? '已将亏损簇写入失败记忆/亏损保护' : '本次复盘没有可提炼的正向候选或新失败教训') }
}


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
    '可提出两类：默认是方向/期望优势（正反镜像检验）；也可以是风险规避（testSpec.intent="risk-avoid"，可带 regime 或 side；验证看去掉该标的/状态子集是否降低最大回撤/亏损）。当前系统更需要能提高生存率的稳定风险规避经验。',
    '不要声称因果；每条必须给出 scope（key/regime）、可复现的检验方向与风险提示。',
    'scope.key 与 testSpec.key 必须是可回测的标的代码（如 BTCUSDT/ETHUSDT/SOLUSDT/BNBUSDT/AAOIUSDT），不要写 regime: / yuanshi: 等标签。',
    '格式：{"items":[{"title":"","hypothesis":"","scope":{"key":"","regime":""},"testSpec":{"key":"","transformMode":"normal","intent":"risk-avoid"},"reason":""}]}',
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
  if (typeof id !== 'string' || !id.trim()) return null
  const experience = getExperience(db, id)
  if (!experience) return null
  return {
    ...experience,
    allowed: TRANSITIONS[experience.status] ?? [],
    plan: validationPlan(experience),
    experiments: listExperiments(db, { experienceId: id, limit: 20 }),
  }
}
