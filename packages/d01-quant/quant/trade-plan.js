import { createHash } from 'node:crypto'

/** Identifies the observation and the resulting intent independently of a venue order. */
export function identifyPlan({ key, evidence, signal, runId, configHash, purpose, geometry }) {
  const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32)
  const decisionId = 'decision_' + hash([runId, key, evidence?.source, evidence?.barStart,
    evidence?.receivedAt, signal?.net, signal?.direction, signal?.threshold, configHash])
  const planId = 'plan_' + hash([decisionId, purpose, geometry])
  return { revision: 1, planId, decisionId, runId: runId ?? null, configHash, purpose,
    evidence: evidence ?? null, geometry, alternative: '等待下一次合格行情' }
}
