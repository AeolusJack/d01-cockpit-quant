/**
 * Evolution Memory — public facade for the host routes, MCP tools and the
 * research-lab hooks. Keep this file as the only import surface so the
 * internal layout can change without touching callers.
 */
export {
  memoryDb, openMemoryDb, closeMemoryDb, memoryPath, memoryStats, prune, diskGuard,
  listEvents, countEvents, getEvent, insertEvent, listScenarios, getScenario, listExperiences,
  getExperience, listExperiments, listLineage, metaGet, metaSet, graphQuery,
} from './store.js'

export {
  captureTick, captureSession, captureScenario, captureExternalDecision, captureHealth, configFingerprint,
} from './capture.js'

export {
  decisionTrace, summarize, river, graph, neighbours, path, evidenceGaps, summary as memorySummary,
  researchExport, conceptGraph,
} from './query.js'

export { computeMetrics, cognitiveMatrix } from './metrics.js'

export {
  EXPERIENCE_STATUS, canTransition, proposeExperience, transitionExperience, validateExperience,
  validationPlan, distillReview, counterfactual, similarCases, metaPropose, autoEvolveExperiences, autoMetaPropose, simulateExternalDecision,
  experienceDetail,
} from './experiences.js'

export {
  configHashOf, recordRunVersion, recordStrategyVersion, recordPromptVersion, lineageView, diffVersions,
} from './lineage.js'

export {
  scanAudit, listAudit, fixAudit, autoFixAudit, auditSummary, auditGroups, ignoreAudit, AUDIT_EXPLAIN, RULES as AUDIT_RULES,
} from './audit.js'

export { structuredCore, coreStatus, gateFor } from './core.js'

export { growth } from './growth.js'

export { CONTRACT_VERSION, CONTRACT, contractAudit } from './contract.js'
