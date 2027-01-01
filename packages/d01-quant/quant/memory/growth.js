/**
 * D-01 Evolution Memory — growth ladder (private enhancement).
 *
 * Nine levels derived from durable evidence only: how much was recorded, how
 * often runs were reviewed, whether hypotheses were actually tested, whether
 * coverage grew, and whether the audit queue is clean. Levels are cumulative:
 * a level is reached only when every criterion in it (and below) passes, so the
 * badge cannot be farmed by one metric.
 */
import { memoryDb } from './store.js'
import { computeMetrics } from './metrics.js'

const LEVELS = [
  { level: 1, name: '记录者', motto: '先把发生过的事留下来', criteria: [
    { key: 'events', label: '记忆事件', need: 1 },
  ] },
  { level: 2, name: '观察者', motto: '样本开始有统计意义', criteria: [
    { key: 'events', label: '记忆事件', need: 500 },
    { key: 'decisions', label: '决策记录', need: 50 },
    { key: 'completenessPct', label: '决策证据完整率', need: 80, unit: '%' },
  ] },
  { level: 3, name: '复盘者', motto: '一次运行结束能说清盈亏从哪来', criteria: [
    { key: 'reviews', label: '复盘记录', need: 1 },
    { key: 'decisions', label: '决策记录', need: 100 },
    { key: 'reviewCoveragePct', label: '复盘覆盖率', need: 30, unit: '%' },
  ] },
  { level: 4, name: '归纳者', motto: '从复盘里提炼可检验的假设', criteria: [
    { key: 'proposed', label: '提出过的经验（含已证伪）', need: 3 },
    { key: 'decisions', label: '决策记录', need: 200 },
    { key: 'reviews', label: '复盘记录', need: 2 },
  ] },
  { level: 5, name: '检验者', motto: '假设要跑正反两面才算数', criteria: [
    { key: 'experiments', label: '独立实验', need: 1 },
    { key: 'validatingPlus', label: '已验证/验证中的经验', need: 1 },
    { key: 'decisions', label: '决策记录', need: 300 },
  ] },
  { level: 6, name: '沉淀者', motto: '经验经自动验证晋级，能反过来约束决策', criteria: [
    { key: 'validated', label: '已验证经验', need: 3 },
    { key: 'reviewCoveragePct', label: '复盘覆盖率', need: 50, unit: '%' },
    { key: 'proposed', label: '提出过的经验（含已证伪）', need: 5 },
  ] },
  { level: 7, name: '覆盖者', motto: '知道自己在哪些场景仍然无知', criteria: [
    { key: 'cognitivePct', label: '认知覆盖', need: 60, unit: '%' },
    { key: 'contexts', label: '定义场景', need: 10 },
    { key: 'decisions', label: '决策记录', need: 500 },
  ] },
  { level: 8, name: '稳定者', motto: '后半段的期望没有比前半段更差', criteria: [
    { key: 'validated', label: '已验证经验', need: 5 },
    { key: 'completenessPct', label: '证据完整率', need: 95, unit: '%' },
    { key: 'benchmarkDeltaPct', label: '前后半段期望变化', need: -10, unit: '%', higherIsBetter: true },
  ] },
  { level: 9, name: '进化者', motto: '长期、干净、可解释地自我修正', criteria: [
    { key: 'spanDays', label: '连续积累天数', need: 30, unit: '天' },
    { key: 'decisions', label: '决策记录', need: 1000 },
    { key: 'validated', label: '已验证经验', need: 8 },
    { key: 'cognitivePct', label: '认知覆盖', need: 80, unit: '%' },
    { key: 'reviewCoveragePct', label: '复盘覆盖率', need: 70, unit: '%' },
    { key: 'criticalPending', label: '未处理关键审计', need: 0, lowerIsBetter: true },
  ] },
]

export function growth(db) {
  db = db ?? memoryDb()
  const first = db.prepare('SELECT MIN(occurred_at) AS at FROM memory_events').get()?.at ?? 0
  const from = first || Date.now() - 86400000
  const since = from - 1000
  const metrics = computeMetrics(db, { from: since, to: Date.now(), minSamples: 3, dueDays: 7 })
  const count = sql => Number(db.prepare(sql).get()?.n ?? 0)
  const spanDays = first ? Math.max(0, Math.floor((Date.now() - first) / 86400000)) : 0
  const benchmark = metrics.system?.benchmark?.deltaPct
  const have = {
    events: count('SELECT COUNT(*) AS n FROM memory_events'),
    decisions: count("SELECT COUNT(*) AS n FROM memory_events WHERE type = 'decision'"),
    reviews: count("SELECT COUNT(*) AS n FROM memory_events WHERE type = 'review'"),
    experiments: count('SELECT COUNT(*) AS n FROM memory_experiments'),
    candidates: count("SELECT COUNT(*) AS n FROM memory_experiences WHERE status = 'candidate'"),
    proposed: count('SELECT COUNT(*) AS n FROM memory_experiences'),
    validating: count("SELECT COUNT(*) AS n FROM memory_experiences WHERE status = 'validating'"),
    validated: count("SELECT COUNT(*) AS n FROM memory_experiences WHERE status = 'validated'"),
    completenessPct: metrics.evidence?.completenessPct ?? 0,
    reviewCoveragePct: metrics.review?.coveragePct ?? 0,
    cognitivePct: metrics.cognitive?.coveragePct ?? 0,
    contexts: metrics.cognitive?.definedContexts ?? 0,
    criticalPending: count("SELECT COUNT(*) AS n FROM memory_audit WHERE status = 'pending' AND severity = 'critical'"),
    spanDays,
    benchmarkDeltaPct: benchmark === null || benchmark === undefined ? 0 : Number(benchmark),
  }
  have.validatingPlus = have.validating + have.validated
  const rows = LEVELS.map(level => {
    const criteria = level.criteria.map(criterion => {
      const value = Number(have[criterion.key] ?? 0)
      let ok
      if (criterion.lowerIsBetter) ok = value <= criterion.need
      else if (criterion.key === 'benchmarkDeltaPct') ok = value >= criterion.need
      else ok = value >= criterion.need
      const displayNeed = criterion.lowerIsBetter ? `≤${criterion.need}` : criterion.need
      return { ...criterion, have: value, needText: displayNeed, ok }
    })
    return { ...level, criteria, passed: criteria.every(criterion => criterion.ok) }
  })
  let level = 0
  for (const row of rows) {
    if (!row.passed) break
    level = row.level
  }
  const next = rows.find(row => row.level === level + 1) ?? null
  const nextProgress = next
    ? Math.round((next.criteria.filter(criterion => criterion.ok).length / next.criteria.length) * 100)
    : 100
  const evidenceScore = Math.round(Math.min(100,
    0.35 * Math.min(1, have.events / 1000) * 100
    + 0.25 * Math.min(1, have.decisions / 1000) * 100
    + 0.25 * Math.min(1, have.completenessPct / 100) * 100
    + 0.15 * Math.min(1, have.reviewCoveragePct / 100) * 100))
  const evaluationScore = Math.round(Math.min(100,
    0.35 * Math.min(1, have.validated / 8) * 100
    + 0.25 * Math.min(1, have.experiments / 20) * 100
    + 0.20 * Math.max(0, Math.min(1, (have.benchmarkDeltaPct + 20) / 40)) * 100
    + 0.20 * (have.criticalPending === 0 ? 100 : 0)))
  return {
    level,
    name: level ? rows[level - 1].name : '尚未开始',
    motto: level ? rows[level - 1].motto : '让引擎先记下第一笔真实决策',
    score: Math.round((level / 9) * 100),
    // Evidence and evaluation are deliberately separate: a long journal is not
    // the same as a validated method.
    dimensions: {
      evidence: { score: evidenceScore, label: '记录与证据', events: have.events, decisions: have.decisions, completenessPct: have.completenessPct },
      evaluation: { score: evaluationScore, label: '验证与修正', experiments: have.experiments, validated: have.validated, benchmarkDeltaPct: have.benchmarkDeltaPct, criticalPending: have.criticalPending },
    },
    next,
    nextProgress,
    levels: rows,
    totals: have,
    spanDays,
  }
}
