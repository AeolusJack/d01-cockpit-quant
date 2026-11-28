// Provider contracts + canonical payload validation + deterministic RiskGate
// (spec 14.3 / 14.6, P1 foundation).
//
// Pure module: validates the three canonical shapes that flow between the
// market data hub, the brain and the decision layer, and enforces the hard rule
// that a decision can never target the live environment and can never be
// approved by the model's own confidence — only a local deterministic gate.

export const SNAPSHOT_FIELDS = [
  'snapshot_id', 'as_of', 'observed_at', 'data_source', 'environment',
  'instrument_id', 'sequence', 'quality',
]

export const BRAIN_REPORT_FIELDS = [
  'report_id', 'snapshot_id', 'producer', 'created_at', 'valid_until',
]

export const DECISION_FIELDS = [
  'proposal_id', 'snapshot_id', 'strategy_version', 'environment', 'intent',
  'created_at', 'valid_until',
]

/** Only paper and replay are legal decision environments; live is forbidden. */
export const DECISION_ENVIRONMENTS = ['paper', 'replay']

export function validateSnapshot(snapshot) {
  const errors = []
  if (!snapshot) return { ok: false, errors: ['snapshot 缺失'] }
  for (const field of SNAPSHOT_FIELDS) {
    if (snapshot[field] === null || snapshot[field] === undefined || snapshot[field] === '') {
      errors.push(`MarketSnapshot 缺少字段: ${field}`)
    }
  }
  if (snapshot.stale_after && snapshot.observed_at && snapshot.stale_after <= snapshot.observed_at) {
    errors.push('stale_after 必须晚于 observed_at')
  }
  return { ok: errors.length === 0, errors }
}

export function validateBrainReport(report) {
  const errors = []
  if (!report) return { ok: false, errors: ['report 缺失'] }
  for (const field of BRAIN_REPORT_FIELDS) {
    if (report[field] === null || report[field] === undefined || report[field] === '') {
      errors.push(`BrainReport 缺少字段: ${field}`)
    }
  }
  if (report.valid_until && report.created_at && report.valid_until <= report.created_at) {
    errors.push('valid_until 必须晚于 created_at')
  }
  return { ok: errors.length === 0, errors }
}

export function validateDecisionProposal(decision) {
  const errors = []
  if (!decision) return { ok: false, errors: ['decision 缺失'] }
  for (const field of DECISION_FIELDS) {
    if (decision[field] === null || decision[field] === undefined || decision[field] === '') {
      errors.push(`DecisionProposal 缺少字段: ${field}`)
    }
  }
  if (decision.environment && !DECISION_ENVIRONMENTS.includes(decision.environment)) {
    errors.push(`DecisionProposal 环境必须为 paper|replay，禁止 live（收到: ${decision.environment}）`)
  }
  if (decision.valid_until && decision.created_at && decision.valid_until <= decision.created_at) {
    errors.push('valid_until 必须晚于 created_at')
  }
  return { ok: errors.length === 0, errors }
}

/**
 * Deterministic local gate. Never trusts model self-reported confidence to
 * grant risk capacity (spec 14.3: "模型自报信心不可直接换风险额度").
 */
export function riskGate(decision, { now = Date.now() } = {}) {
  const shape = validateDecisionProposal(decision)
  if (!shape.ok) return { ok: false, reason: `决策形状非法: ${shape.errors.join('; ')}` }
  if (decision.environment !== 'paper' && decision.environment !== 'replay') {
    return { ok: false, reason: `环境 ${decision.environment} 不允许主动风险` }
  }
  if (decision.valid_until && now > decision.valid_until) {
    return { ok: false, reason: '决策已过期' }
  }
  return { ok: true, reason: null }
}
