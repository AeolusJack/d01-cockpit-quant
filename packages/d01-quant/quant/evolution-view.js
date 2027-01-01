/**
 * Evolution view v2 — read-only projection for the 演化 page.
 *
 * This module is deliberately side-effect free: it reads D-01 state files,
 * the model catalog and research artifacts, and never writes state, loops or
 * trading data. It returns:
 *   - `concept` (alias `conceptV2`): the new lane/node/edge graph, including
 *     the new lanes (models, control, evidence, lifecycle, decision chain,
 *     paper/live) plus the six legacy phases.
 *   - `thirdPerson`: a readable "system now" projection (layers, current
 *     state, what to watch).
 *   - `rawLog`: an index of the raw decision-trace log and a sanitized
 *     recent-20 view. Raw traces are kept for training/audit, not for the
 *     normal graph/trace page.
 *
 * Old top-level fields (`lanes/nodes/edges/totals/quality`) are kept as the
 * legacy six-phase concept so existing clients keep working. New clients read
 * `concept` / `thirdPerson` / `rawLog`.
 *
 * NOTE: trace records are NOT v3 training features. v3 consumes Evidence
 * Fabric aggregates (evidence / fills etc.); the decision trace is audit /
 * explanation material only. The rawLog copy says so explicitly.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stateRoot as defaultStateRoot } from './paths.js'
import { buildModelCatalog } from './models/catalog.mjs'
import { conceptGraph } from './memory/query.js'

export const EVOLUTION_VIEW_SCHEMA = 'd01.evolution.view.v2'
export const EVOLUTION_VIEW_VERSION = 'yuanshi.evolution.v2'
export const RAW_LOG_RECENT_LIMIT = 20
export const RAW_LOG_EXPORT_MAX = 500
export const RAW_LOG_TTL_NOTE = '原始决策轨迹默认只记录到日志，用于训练/审计；不在普通页面全量铺开。当前 trace 尚未进入 v3 训练特征（v3 用 Evidence Fabric 的聚合 evidence/fills 等；trace 仅作解释与审计辅助）。'

const CONTROL_LABELS = {
  legacy: '旧合约（legacy）',
  classic_only: '仅经典策略',
  model_only: '仅模型',
  model_primary: '模型主决策',
  model_primary_classic_aux: '模型主 + 经典辅助',
  classic_primary_model_aux: '经典主 + 模型辅助',
  blend: '模型/经典融合打分',
  shadow_model: '影子模型（经典执行）',
  shadow_classic: '影子经典（模型执行）',
}

const LANE_DEFS = [
  { id: 'models', label: '模型与接入', summary: '当前部署模型、家族/版本、训练队列、全证据 v3 可用性' },
  { id: 'control', label: '控制模式', summary: 'engine / controlMode、回退、冲突与 flat 判定' },
  { id: 'evidence', label: 'Evidence Fabric', summary: '8 组 73 维证据：记录、覆盖与 mask（真实覆盖）' },
  { id: 'lifecycle', label: '数据生命周期', summary: 'hot/warm/cold/archive 与 retention 最近运行' },
  { id: 'decisionChain', label: '决策链 / 解释', summary: '最近决策 trace 环与解释；原始日志只作训练/审计' },
  { id: 'dualTrack', label: '双轨（paper / live）', summary: '主纸面与实盘：会话、账本、持仓、成交（当前实盘未启用）' },
  { id: 'market', label: '市场输入', summary: '行情、状态、时效' },
  { id: 'decision', label: '信号与决策', summary: '策略加权后形成动作' },
  { id: 'execution', label: '风险与执行', summary: '风控闸门与纸面成交' },
  { id: 'review', label: '复盘', summary: '一次运行结束后的归因' },
  { id: 'experience', label: '经验与验证', summary: '提炼→自动检验→自动晋级（人工可否决）' },
  { id: 'evolution', label: '核心与进化', summary: '审计修正后的结构化资产 + 全市场自进化轮次' },
]

const LAYER_IDS = ['data', 'models', 'control', 'evidence', 'memory', 'evolution', 'execution', 'retention', 'trace', 'trainingRoom']

function str(value) { return value == null ? '' : String(value) }
function asArray(value) { return Array.isArray(value) ? value : [] }
function asObject(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {} }
function finite(value) { const n = Number(value); return Number.isFinite(n) ? n : null }
function int(value) { const n = finite(value); return n == null ? null : Math.round(n) }
function iso(value) {
  if (value == null || value === '') return null
  const date = typeof value === 'number' ? new Date(value) : new Date(String(value))
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}
function fmtBytes(bytes) {
  const n = finite(bytes)
  if (n == null) return '—'
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${Math.round(n)} B`
}
function safeJson(file) {
  try { return { value: JSON.parse(readFileSync(file, 'utf8')), error: null } } catch (error) { return { value: null, error: String(error?.message ?? error) } }
}
function safeStat(file) {
  try { const s = statSync(file); return { exists: true, bytes: s.size, mtimeMs: s.mtimeMs } } catch { return { exists: false, bytes: 0, mtimeMs: null } }
}
function safeLines(file) {
  try { return readFileSync(file, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean) } catch { return [] }
}

/** Decide where the new-view inputs live. All paths can be overridden in tests. */
export function resolveEvolutionSources({ stateRoot = defaultStateRoot(), catalog = null, sources = {}, env = process.env } = {}) {
  const root = String(stateRoot)
  const state = join(root, 'state')
  const fullmarketStateDir = sources.fullmarketStateDir
    || catalog?.sources?.fullmarket?.stateDir
    || (env?.YUANXI_FULLMARKET_STATE_DIR ? String(env.YUANXI_FULLMARKET_STATE_DIR) : null)
    || null
  const workspace = fullmarketStateDir ? dirname(fullmarketStateDir) : null
  const evidenceAuditFile = sources.evidenceAuditFile
    || (env?.YUANXI_EVIDENCE_AUDIT ? String(env.YUANXI_EVIDENCE_AUDIT) : null)
    || (workspace ? join(workspace, 'repos', 'Project-YUANSHI', 'data', 'yuanxi-macro', 'evidence', 'audit.json') : null)
    || (env?.YUANSHI_REPO ? join(String(env.YUANSHI_REPO), 'data', 'yuanxi-macro', 'evidence', 'audit.json') : null)
  return {
    stateDir: state,
    traceFile: sources.traceFile || join(state, 'yuanxi', 'decision-traces.jsonl'),
    retentionFile: sources.retentionFile || join(state, 'retention', 'status.json'),
    paperFile: sources.paperFile || join(state, 'paper.json'),
    sessionFile: sources.sessionFile || join(state, 'session.json'),
    snapshotFile: sources.snapshotFile || join(state, 'last-snapshot.json'),
    evolutionReportFile: sources.evolutionReportFile || (fullmarketStateDir ? join(fullmarketStateDir, 'evolution', 'evolution_report.json') : null),
    evolutionLineageFile: sources.evolutionLineageFile || (fullmarketStateDir ? join(fullmarketStateDir, 'evolution', 'lineage.jsonl') : null),
    evidenceAuditFile: evidenceAuditFile || null,
    fullmarketStateDir,
  }
}

/** Sanitized, whitelisted decision trace summary. Never includes full inputs or secrets. */
export function sanitizeTraceRecord(record) {
  const row = asObject(record)
  if (!Object.keys(row).length) return null
  const model = asObject(row.model)
  const arb = asObject(row.arbitration)
  const risk = asObject(row.risk)
  const out = asObject(row.outputs)
  const exec = asObject(row.execution)
  const ts = finite(row.ts)
  return {
    schema: 'd01.decision-trace.summary.v1',
    id: str(row.id) || null,
    ts,
    at: iso(ts),
    key: str(row.key) || null,
    label: str(row.label) || null,
    market: str(row.market) || null,
    kind: str(row.kind) || null,
    live: row.live === true,
    profile: row.profile ?? null,
    slotMs: finite(row.slotMs),
    title: str(row.title) || null,
    action: str(row.action) || null,
    reasonCode: str(row.reasonCode) || null,
    reason: str(row.reason) || null,
    modelVersion: str(model.version) || null,
    modelFamily: str(model.family) || null,
    modelPresent: model.present === true,
    modelValid: model.valid === true,
    modelDirection: str(model.direction) || null,
    highConf: model.highConf === true,
    modelStaleReason: str(model.staleReason) || null,
    modelCovered: model.covered === true,
    confidence: finite(model.confidence),
    threshold: finite(model.threshold),
    fallback: str(arb.fallback) || null,
    conflict: str(arb.conflict) || null,
    controlMode: str(arb.mode) || null,
    driver: str(arb.driver) || null,
    blocked: risk.block === true || row.action === 'blocked',
    blockReasons: asArray(risk.blockReasons).map(str).filter(Boolean),
    outputAction: str(out.action) || null,
    orderStatus: str(out.orderStatus) || null,
    outputReason: str(out.reason ?? out.reasonCode ?? '') || null,
    orders: int(exec.orders ?? exec.orderCount ?? exec.count) ?? null,
    explain: Boolean(row.reason || row.reasonCode || row.title),
  }
}

/** Read the raw decision trace ring and derive counts/recent summaries. Read-only. */
export function readTraceLog(file, { recentLimit = RAW_LOG_RECENT_LIMIT, statsLimit = 500 } = {}) {
  const stat = safeStat(file)
  const lines = safeLines(file)
  const parsed = []
  for (const line of lines) { try { const obj = JSON.parse(line); if (obj && typeof obj === 'object') parsed.push(obj) } catch { /* skip broken line */ } }
  const recent = parsed.slice(-recentLimit).reverse().map(sanitizeTraceRecord).filter(Boolean)
  const sample = parsed.slice(-Math.max(1, statsLimit))
  const actions = {}
  const reasons = {}
  let dataDegraded = 0, modelUnavailable = 0, belowThreshold = 0, blocked = 0, modelValid = 0, modelPresent = 0, highConf = 0, conflict = 0, fallbackFlat = 0, withExplain = 0, modeMatched = 0
  const modelStaleReasons = {}
  let lastTs = null
  for (const row of sample) {
    const model = asObject(row.model)
    const arb = asObject(row.arbitration)
    actions[str(row.action) || 'unknown'] = (actions[str(row.action) || 'unknown'] ?? 0) + 1
    reasons[str(row.reasonCode) || 'unknown'] = (reasons[str(row.reasonCode) || 'unknown'] ?? 0) + 1
    if (row.reasonCode === 'data_degraded' || row.action === 'blocked') blocked += 1
    if (row.reasonCode === 'data_degraded') dataDegraded += 1
    if (row.reasonCode === 'model_unavailable') modelUnavailable += 1
    if (row.reasonCode === 'below_threshold') belowThreshold += 1
    if (model.valid === true) modelValid += 1
    if (model.present === true) modelPresent += 1
    if (model.highConf === true) highConf += 1
    if (model.staleReason) modelStaleReasons[str(model.staleReason)] = (modelStaleReasons[str(model.staleReason)] ?? 0) + 1
    if (str(arb.conflict) && str(arb.conflict) !== 'none') conflict += 1
    if (str(arb.fallback) === 'flat') fallbackFlat += 1
    if (row.reason || row.reasonCode || row.title) withExplain += 1
    if (arb.mode) modeMatched += 1
    const ts = finite(row.ts)
    if (ts != null && (lastTs == null || ts > lastTs)) lastTs = ts
  }
  return {
    available: stat.exists && parsed.length > 0,
    exists: stat.exists,
    pathHint: 'state/yuanxi/decision-traces.jsonl',
    count: parsed.length,
    bytes: stat.bytes || null,
    updatedAt: lastTs != null ? iso(lastTs) : (stat.mtimeMs != null ? iso(stat.mtimeMs) : null),
    recentLimit,
    statsLimit: sample.length,
    recent,
    stats: {
      actions, reasons, dataDegraded, modelUnavailable, belowThreshold, blocked,
      modelValid, modelPresent, highConf, conflict, fallbackFlat, withExplain, modeMatched,
      modelStaleReasons,
      lowConfidence: modelStaleReasons.low_confidence ?? 0,
      noValidForecast: modelStaleReasons.no_valid_forecast ?? 0,
      sampleSize: sample.length,
    },
  }
}

function readRetention(file) {
  const data = safeJson(file).value
  if (!data || typeof data !== 'object') return null
  const tiers = asObject(data.tiers)
  const summary = asObject(data.summary)
  return {
    lastRunAt: iso(data.lastRunAt), mode: data.mode ?? null, dryRun: data.dryRun === true,
    errors: asArray(data.errors).length, warnings: asArray(data.warnings).length,
    runs: asArray(data.runs).length, nextDueAt: iso(data.nextDueAt),
    backup: data.backup ? { id: data.backup.id ?? null, bytes: finite(data.backup.bytes), files: asArray(data.backup.files).length, enabled: data.backup.enabled === true } : null,
    tiers: {
      hot: finite(tiers.hot), warm: finite(tiers.warm), cold: finite(tiers.cold), archive: finite(tiers.archive),
      backup: finite(tiers.backup), models: finite(tiers.models), cache: finite(tiers.cache), total: finite(tiers.total),
    },
    summary: {
      executionArchived: finite(summary.executionArchived), worldArchived: finite(summary.worldArchived),
      messagesArchived: finite(summary.messagesArchived), memorySnapshotsArchived: finite(summary.memorySnapshotsArchived),
      rollupsWritten: finite(summary.rollupsWritten), compressedFiles: finite(summary.compressedFiles),
      ttlDroppedFiles: finite(summary.ttlDroppedFiles), budgetTrimmedFiles: finite(summary.budgetTrimmedFiles),
      archiveBytesBefore: finite(summary.archiveBytesBefore), archiveBytesAfter: finite(summary.archiveBytesAfter),
    },
  }
}

function readEvolution(file, lineageFile) {
  const data = safeJson(file).value
  if (!data || typeof data !== 'object') return null
  const rounds = asArray(data.rounds)
  const accepted = rounds.filter(r => r.promoted === true || r.gate?.accepted === true).length
  const rejected = rounds.length - accepted
  const last = rounds[rounds.length - 1] ?? null
  const lineage = safeLines(lineageFile || '').length
  return {
    version: data.version ?? null, generatedAt: iso(data.generatedAt),
    rounds: rounds.length, accepted, rejected,
    lastRound: last ? {
      round: last.round ?? null, at: iso(last.at), promoted: last.promoted === true,
      incumbent: last.incumbent ?? null, candidate: last.candidate ?? null,
      gateAccepted: last.gate?.accepted === true,
      wins: finite(last.gate?.wins), activeAfterRound: last.activeAfterRound ?? null,
      elapsedSec: finite(last.elapsedSec),
    } : null,
    lineageLines: lineage || null,
    activeAfterRound: last?.activeAfterRound ?? null,
  }
}

function evidenceSummary(audit) {
  if (!audit || typeof audit !== 'object') return null
  const coverage = asObject(audit.coverage)
  const now = asObject(coverage.now)
  const tailKey = Object.keys(coverage).find(key => key.startsWith('tail'))
  const tail = asObject(coverage.tail_since_2026_12_04 ?? (tailKey ? coverage[tailKey] : null))
  const records = asObject(audit.records)
  const byKind = asObject(records.by_kind)
  const recordTotal = Object.values(byKind).reduce((sum, n) => sum + (Number(n) || 0), 0)
  const dimsByGroup = asObject(now.feature_counts_by_group)
  const declaredGroups = asObject(audit.evidence_groups)
  const groupMap = Object.keys(declaredGroups).length ? declaredGroups : dimsByGroup
  const groups = Object.keys(groupMap)
  const dims = finite(audit.evidence_dim) ?? finite(now.features) ?? 73
  const groupsCount = groups.length || 8
  return {
    available: true,
    generatedAt: iso(audit.generated_at),
    dims, groupsCount,
    groups: groups.map(id => ({ id, dims: int(groupMap[id]) ?? 0 })),
    records: recordTotal,
    recordKinds: Object.keys(byKind).length,
    recordsByKind: byKind,
    tail: { cells: finite(tail.cells), maskRatio: finite(tail.feature_mask_ratio), from: iso(tail.first_ts), to: iso(tail.last_ts) },
    now: { cells: finite(now.cells), maskRatio: finite(now.feature_mask_ratio) },
    findings: asArray(audit.findings).length,
    limitations: asArray(audit.limitations).map(str),
  }
}

function readPaper(paperFile, session) {
  const paper = safeJson(paperFile).value
  if (paper && typeof paper === 'object') {
    return {
      available: true,
      equity: finite(paper.equity),
      positions: Object.keys(asObject(paper.positions)).length,
      trades: asArray(paper.trades).length,
      opens: finite(session?.opens),
      sessionTrades: finite(session?.trades),
      sessionStatus: session?.status ?? null,
      runId: session?.runId ?? null,
      goals: session?.goals ?? null,
    }
  }
  return {
    available: false, equity: null, positions: null, trades: null,
    opens: finite(session?.opens), sessionTrades: finite(session?.trades),
    sessionStatus: session?.status ?? null, runId: session?.runId ?? null, goals: session?.goals ?? null,
  }
}

/**
 * Build the full v2 projection.
 * Options are injectable so tests can use temp state + fixture catalog without
 * touching the default state root or the live workspace.
 */
export function buildEvolutionView({
  stateRoot = defaultStateRoot(),
  db = null,
  legacy = null,
  config = null,
  catalog = null,
  from = 0,
  to = Date.now(),
  now = Date.now(),
  sources = {},
  env = process.env,
} = {}) {
  const root = String(stateRoot)
  const generatedAt = iso(now) || new Date().toISOString()
  const cfg = config || safeJson(join(root, 'state', 'config.json')).value || {}
  let cat = catalog
  let catalogError = null
  if (!cat) {
    try { cat = buildModelCatalog({ stateRoot: root, config: cfg, now }) } catch (error) { catalogError = String(error?.message ?? error); cat = null }
  }
  const src = resolveEvolutionSources({ stateRoot: root, catalog: cat, sources, env })
  const current = asObject(cat?.current)
  const models = asArray(cat?.models)
  const training = asArray(cat?.training)
  const caps = asObject(cat?.capabilities)
  const v3 = asObject(caps.v3)
  const activeModel = asObject(current.activeModel)
  const activeLoop = asObject(current.loop)
  const trading = asObject(current.trading)
  const session = asObject(current.session)
  const paper = readPaper(src.paperFile, session)
  const snapshot = safeJson(src.snapshotFile).value
  const dataNotes = asArray(snapshot?.dataNotes)
  const degradedNotes = dataNotes.filter(note => str(note?.kind) === 'degraded').length
  const failedNotes = dataNotes.filter(note => str(note?.kind) === 'failed' || str(note?.kind) === 'error').length
  const snapshotYx = asObject(snapshot?.yuanxi)
  const universeCount = finite(current.universeCount) ?? asArray(cfg?.universe).length ?? finite(snapshot?.universeSize) ?? 0
  const coveredCount = asArray(snapshotYx.covered).length || null

  // legacy six-phase projection (kept top-level for old clients)
  let legacyRaw = legacy
  if (!legacyRaw && db) {
    try { legacyRaw = conceptGraph(db, { from, to }) } catch { legacyRaw = null }
  }
  legacyRaw = asObject(legacyRaw)
  const legacyClean = {
    lanes: asArray(legacyRaw.lanes), nodes: asArray(legacyRaw.nodes), edges: asArray(legacyRaw.edges),
    totals: asObject(legacyRaw.totals), quality: asObject(legacyRaw.quality),
  }

  const trace = readTraceLog(src.traceFile)
  const retention = readRetention(src.retentionFile)
  const evolution = readEvolution(src.evolutionReportFile, src.evolutionLineageFile)
  const evidence = evidenceSummary(safeJson(src.evidenceAuditFile || '').value)
  const yuanxiCfg = asObject(cfg?.yuanxi)
  const explicitControl = str(current.controlMode || current.effectiveControlMode || yuanxiCfg.controlMode) || ''
  const controlMode = explicitControl || 'legacy'
  const effectiveControlMode = str(current.effectiveControlMode || controlMode)
  const engine = str(current.engine || asObject(cfg?.yuanxi).engine) || null
  const autoFallback = yuanxiCfg.autoFallback === true
  const fallbackEngine = str(yuanxiCfg.fallbackEngine || 'flat')
  const stalePolicy = str(yuanxiCfg.stalePolicy || 'flatten')
  const tradingMode = trading.mode === 'live' ? 'live' : 'paper'
  const liveEnabled = trading.liveEnabled === true
  const liveReady = trading.liveReady === true
  const activeVersion = str(current.active || activeModel.version) || null
  const v3Models = models.filter(m => m.family === 'fullmarket' && (m.featureContract?.allEvidence === true || /v3/i.test(str(m.version))))
  const activeEntry = models.find(m => m.active === true) || models.find(m => m.version === activeVersion) || null
  const activeParamCount = finite(activeModel.paramCount) ?? finite(activeEntry?.paramCount)
  const evidenceModels = v3Models.filter(m => finite(m.featureContract?.evidenceDim) > 0 || m.featureContract?.allEvidence === true).length
  const activeUsesEvidence = activeModel.featureContract?.allEvidence === true || (finite(activeModel.featureContract?.evidenceDim) ?? 0) > 0
  const trainingJobs = training.length
  const trainingRunning = training.filter(t => str(t.state) === 'training' || str(t.state) === 'running').length

  // ---- concept lanes / nodes / edges --------------------------------------
  const nodes = new Map()
  const addNode = (node = {}) => {
    const count = finite(node.count) ?? 0
    const empty = node.empty === true || count <= 0
    if (empty && node.keepEmpty !== true) return null
    const clean = {
      id: node.id, lane: node.lane, kind: node.kind || 'concept', label: str(node.label),
      count: empty ? 0 : count, unit: node.unit || 'count',
      display: node.display || (node.unit === 'bytes' ? fmtBytes(count) : String(empty ? 0 : count)),
      status: node.status || (empty ? 'empty' : 'ok'),
      empty, desc: str(node.desc), hint: str(node.hint),
      updatedAt: node.updatedAt ?? null,
      ...(node.meta ? { meta: node.meta } : {}),
      ...(node.filter ? { filter: node.filter } : {}),
      ...(node.samples ? { samples: node.samples } : {}),
      ...(node.keepEmpty ? { keepEmpty: undefined } : {}),
    }
    delete clean.keepEmpty
    nodes.set(clean.id, clean)
    return clean
  }
  const newNodes = []
  const add = node => { const n = addNode(node); if (n) newNodes.push(n); return n }

  // old six-phase nodes are carried into concept.nodes (ids c:*)
  for (const old of legacyClean.nodes) {
    if (!old || !old.id) continue
    addNode({
      ...old,
      unit: 'count', display: String(finite(old.count) ?? 0), status: 'ok', empty: false,
    })
  }

  // models lane
  add({
    id: 'n:model:active', lane: 'models', kind: 'model', label: activeVersion ? '当前部署模型' : '未部署模型',
    count: activeVersion ? 1 : 0, keepEmpty: true, status: activeVersion ? 'ok' : 'empty',
    desc: activeVersion ? `${activeVersion}${activeModel.family ? ` · ${activeModel.family}` : ''}` : 'deploy 未指向可用模型',
    hint: activeParamCount ? `${activeParamCount} 参数 · 阈值 ${activeModel.threshold ?? '—'}` : '见模型管理',
    updatedAt: iso(activeLoop.lastTickAt || current.deploy?.updatedAt),
    meta: {
      version: activeVersion, family: activeModel.family ?? null, label: activeModel.label ?? null,
      featureSet: activeModel.featureSet ?? null, threshold: activeModel.threshold ?? null,
      paramCount: activeParamCount, profiles: activeModel.profiles ?? null,
      symbolsCount: activeModel.symbolsCount ?? null, allEvidence: activeModel.featureContract?.allEvidence === true,
      evidenceDim: activeModel.featureContract?.evidenceDim ?? null, source: activeModel.source ?? null,
    },
  })
  add({
    id: 'n:model:all', lane: 'models', kind: 'model', label: '已登记/发现模型',
    count: models.length, keepEmpty: true,
    desc: `${models.filter(m => m.active === true).length} 个当前部署 · ${models.filter(m => m.state === 'archived').length} 个 archived`,
    hint: '统一 + 宏观 + 全市场 + v3；隐藏/加载/重训以后端模型管理为准',
    meta: { ready: models.filter(m => m.state === 'ready' || m.active === true).length, archived: models.filter(m => m.state === 'archived').length, v3: v3Models.length },
  })
  add({
    id: 'n:model:v3', lane: 'models', kind: 'model', label: '全证据 v3 模型',
    count: v3Models.length, keepEmpty: true, status: v3Models.length ? 'ok' : 'empty',
    desc: v3Models.length ? `${v3Models.length} 个 v3 版本（其中 ${evidenceModels} 个用 73 维证据）` : '尚无 v3 版本',
    hint: v3.liveReady === true || v3.ok === true ? 'v3 live 推理已就绪' : 'v3 live 推理未就绪（当前不可切换）',
    meta: { models: v3Models.map(m => m.version), evidenceModels, liveReady: v3.ok === true || v3.liveReady === true, reason: asArray(v3.reasons)[0] ?? null },
  })
  add({
    id: 'n:model:training', lane: 'models', kind: 'training', label: '训练队列',
    count: trainingJobs, keepEmpty: true, status: trainingRunning > 0 ? 'ok' : (trainingJobs > 0 ? 'warn' : 'empty'),
    desc: trainingJobs ? `${trainingRunning} 个运行中 / ${trainingJobs} 个作业` : '当前没有训练作业（手动重训/自动重训由模型管理与训练室触发）',
    hint: trainingJobs ? '见模型管理' : '训练作业 0；训练中的模型不会自动激活',
    meta: { jobs: trainingJobs, running: trainingRunning },
  })
  add({
    id: 'n:model:external', lane: 'models', kind: 'model', label: '导入/注册模型',
    count: finite(cat?.registry?.importedCount) ?? 0, keepEmpty: true,
    desc: `${finite(cat?.registry?.importedCount) ?? 0} 个受控导入（registry/${finite(cat?.registry?.importedCount) ?? 0}）`,
    hint: '导入/注册需手动激活；不是自动上线',
    meta: { importedCount: finite(cat?.registry?.importedCount) ?? 0 },
  })

  // control lane
  const controlLabel = CONTROL_LABELS[effectiveControlMode] || effectiveControlMode
  add({
    id: 'n:control:mode', lane: 'control', kind: 'control', label: '控制模式',
    count: (engine || explicitControl) ? 1 : 0, keepEmpty: true, status: (engine || explicitControl) ? 'ok' : 'empty',
    desc: `${controlLabel}（${effectiveControlMode}）`, hint: 'engine=macro 时由控制模式决定模型/经典/冲突/回退',
    meta: { mode: controlMode, effective: effectiveControlMode, explicit: current.controlModeExplicit ?? null, engine, mode2: current.config?.mode ?? yuanxiCfg.mode ?? null },
  })
  add({
    id: 'n:control:engine', lane: 'control', kind: 'control', label: '主引擎',
    count: engine ? 1 : 0, keepEmpty: true, desc: engine ? `engine=${engine}` : '未配置 engine',
    hint: `enabled=${yuanxiCfg.enabled === true ? 'true' : 'false'} · mode=${current.config?.mode ?? yuanxiCfg.mode ?? 'primary'}`,
    meta: { engine, enabled: yuanxiCfg.enabled === true, mode: current.config?.mode ?? yuanxiCfg.mode ?? null },
  })
  add({
    id: 'n:control:fallback', lane: 'control', kind: 'control', label: '模型无信号回退',
    count: autoFallback ? 1 : 0, keepEmpty: true, status: autoFallback ? 'ok' : 'warn',
    desc: `autoFallback=${autoFallback ? 'true' : 'false'} · fallbackEngine=${fallbackEngine} · stalePolicy=${stalePolicy}`,
    hint: autoFallback ? '无有效模型信号时按 fallbackEngine 回退' : '无有效模型信号时保持 flat（不回退 rules）',
    meta: { autoFallback, fallbackEngine, stalePolicy },
  })
  add({
    id: 'n:control:conflicts', lane: 'control', kind: 'control', label: '模型/经典冲突',
    count: trace.stats.conflict, keepEmpty: true, status: trace.stats.conflict > 0 ? 'warn' : 'ok',
    desc: `最近 ${trace.stats.sampleSize} 条 trace：conflict=${trace.stats.conflict}`,
    hint: '冲突数来自 trace 的 arbitration.conflict（真实聚合）',
    meta: { sampleSize: trace.stats.sampleSize, conflict: trace.stats.conflict },
  })
  add({
    id: 'n:control:flat', lane: 'control', kind: 'control', label: '无有效信号 → flat 判定',
    count: trace.stats.fallbackFlat, keepEmpty: true, status: trace.stats.fallbackFlat > 0 ? 'warn' : 'ok',
    desc: `最近 ${trace.stats.sampleSize} 条 trace 中 ${trace.stats.fallbackFlat} 条 fallback=flat（模型无有效信号或被阻断）`,
    hint: '不是错误；表示不新开仓（stalePolicy=flatten）',
    meta: { fallbackFlat: trace.stats.fallbackFlat, modelUnavailable: trace.stats.modelUnavailable, belowThreshold: trace.stats.belowThreshold, dataDegraded: trace.stats.dataDegraded },
  })

  // evidence lane
  if (evidence) {
    for (const group of evidence.groups) {
      add({
        id: `n:evidence:group:${group.id}`, lane: 'evidence', kind: 'evidence', label: group.id,
        count: group.dims, unit: 'dims', display: `${group.dims} 维`,
        desc: `Evidence Fabric 组 ${group.id}`, hint: '73 维 = 8 组；当前覆盖见证据节点',
        meta: { group: group.id, dims: group.dims },
      })
    }
    add({
      id: 'n:evidence:records', lane: 'evidence', kind: 'evidence', label: '证据记录',
      count: evidence.records, keepEmpty: true,
      desc: `${evidence.records} 条 · ${evidence.recordKinds} 种来源`,
      hint: evidence.generatedAt ? `审计快照 ${evidence.generatedAt}` : '来自 Evidence Fabric 审计',
      updatedAt: evidence.generatedAt, meta: { kinds: evidence.recordKinds, recordsByKind: evidence.recordsByKind },
    })
    add({
      id: 'n:evidence:tail', lane: 'evidence', kind: 'evidence', label: '尾段覆盖（有证据）',
      count: evidence.tail.cells, keepEmpty: true,
      desc: `${evidence.tail.cells ?? 0} 格 · mask ${evidence.tail.maskRatio == null ? '—' : `${(evidence.tail.maskRatio * 100).toFixed(1)}%`}`,
      hint: '尾部可用证据的 4h 网格；历史段几乎全 mask（evidence 是 recent-only）',
      meta: { cells: evidence.tail.cells, maskRatio: evidence.tail.maskRatio, from: evidence.tail.from, to: evidence.tail.to },
    })
    add({
      id: 'n:evidence:findings', lane: 'evidence', kind: 'evidence', label: '证据审计发现',
      count: evidence.findings, keepEmpty: true, status: evidence.findings > 0 ? 'warn' : 'ok',
      desc: `${evidence.findings} 条 findings`, hint: '见 Evidence Fabric 审计；不伪造覆盖',
      meta: { findings: evidence.findings },
    })
  } else {
    add({
      id: 'n:evidence:missing', lane: 'evidence', kind: 'evidence', label: 'Evidence 审计缺失',
      count: 0, keepEmpty: true, status: 'empty',
      desc: '未找到 evidence/audit.json；不显示推测覆盖', hint: '运行 Evidence Fabric 审计后刷新',
    })
  }

  // lifecycle lane
  if (retention) {
    for (const [tier, key] of [['hot', 'hot'], ['warm', 'warm'], ['cold', 'cold'], ['archive', 'archive'], ['backup', 'backup']]) {
      const bytes = retention.tiers[key]
      add({
        id: `n:life:${tier}`, lane: 'lifecycle', kind: 'storage', label: `retention ${tier}`,
        count: bytes ?? 0, unit: 'bytes', display: fmtBytes(bytes), keepEmpty: true,
        desc: fmtBytes(bytes), hint: 'retention tiers 真实字节数（非样本数）',
        meta: { bytes: bytes ?? null, unit: 'bytes' },
      })
    }
    add({
      id: 'n:life:lastRun', lane: 'lifecycle', kind: 'retention', label: '最近 retention run',
      count: retention.runs, keepEmpty: true, status: retention.errors > 0 ? 'warn' : 'ok',
      desc: `${retention.lastRunAt ?? '—'} · mode=${retention.mode ?? '—'} · errors=${retention.errors} · warnings=${retention.warnings}`,
      hint: `archived: execution ${retention.summary.executionArchived ?? 0} / world ${retention.summary.worldArchived ?? 0} · rollups ${retention.summary.rollupsWritten ?? 0} · backup ${retention.backup?.id ?? '—'}`,
      updatedAt: retention.lastRunAt,
      meta: { lastRunAt: retention.lastRunAt, mode: retention.mode, errors: retention.errors, warnings: retention.warnings, backup: retention.backup, summary: retention.summary },
    })
  } else {
    add({
      id: 'n:life:missing', lane: 'lifecycle', kind: 'retention', label: 'retention 状态缺失',
      count: 0, keepEmpty: true, status: 'empty', desc: '未找到 state/retention/status.json', hint: 'retention 尚未运行或状态不可读',
    })
  }

  // decision chain lane
  add({
    id: 'n:trace:ring', lane: 'decisionChain', kind: 'trace', label: '决策 trace 环',
    count: trace.count, keepEmpty: true,
    desc: trace.available ? `${trace.count} 条 · ${fmtBytes(trace.bytes)} · 最近 ${trace.recent.length} 条可摘要` : '暂无决策 trace',
    hint: '原始日志只写日志/训练审计；默认不铺开；最近摘要见 rawLog.recent',
    updatedAt: trace.updatedAt, meta: { bytes: trace.bytes, pathHint: trace.pathHint, recentLimit: trace.recentLimit, statsLimit: trace.statsLimit },
  })
  add({
    id: 'n:trace:explain', lane: 'decisionChain', kind: 'trace', label: '带解释的判定',
    count: trace.stats.withExplain, keepEmpty: true,
    desc: `${trace.stats.withExplain}/${trace.stats.sampleSize} 条含 title/reason/reasonCode`,
    hint: 'reason 来自决策当时，不是 LLM 思维链；attribution 标明 auditable_io_chain_not_llm_cot',
    meta: { sampleSize: trace.stats.sampleSize, withExplain: trace.stats.withExplain },
  })
  add({
    id: 'n:trace:blocked', lane: 'decisionChain', kind: 'trace', label: '被阻断的判定',
    count: trace.stats.blocked, keepEmpty: true, status: trace.stats.blocked > 0 ? 'warn' : 'ok',
    desc: `data_degraded ${trace.stats.dataDegraded} / blocked ${trace.stats.blocked}（最近 ${trace.stats.sampleSize} 条）`,
    hint: '数据降级时 action=blocked，不是错误；主纸面不会强开',
    meta: { blocked: trace.stats.blocked, dataDegraded: trace.stats.dataDegraded, actions: trace.stats.actions, reasons: trace.stats.reasons },
  })

  // dual-track lane
  add({
    id: 'n:track:paper', lane: 'dualTrack', kind: 'track', label: '主纸面 paper',
    count: paper.trades ?? 0, keepEmpty: true, status: paper.sessionStatus === 'running' ? 'ok' : (paper.sessionStatus ? 'warn' : 'empty'),
    desc: `权益 ${paper.equity == null ? '—' : paper.equity} · 持仓 ${paper.positions ?? '—'} · 纸面成交 ${paper.trades ?? '—'} · session ${paper.sessionStatus ?? '—'}`,
    hint: paper.goals ? `本轮 goals: ${JSON.stringify(paper.goals)}` : '主 D-01 纸面账本（state/paper.json）',
    meta: { equity: paper.equity, positions: paper.positions, trades: paper.trades, opens: paper.opens, sessionTrades: paper.sessionTrades, sessionStatus: paper.sessionStatus, runId: paper.runId, goals: paper.goals, replayed: paper.replayed ?? null },
  })
  add({
    id: 'n:track:live', lane: 'dualTrack', kind: 'track', label: '实盘 live',
    count: liveEnabled ? 1 : 0, keepEmpty: true, status: liveEnabled ? 'ok' : 'empty',
    desc: liveEnabled ? `trading.mode=${tradingMode} · liveEnabled=true · venue=${trading.venue ?? '—'}` : `未启用：trading.mode=${tradingMode} · liveEnabled=false${liveReady ? '' : ' · liveReady=false'}`,
    hint: liveEnabled ? '真实下单由 D-01 原流程执行' : (asArray(trading.reasons)[0] || '未开启实盘；当前无真实订单'),
    meta: { mode: tradingMode, liveEnabled, liveReady, venue: trading.venue ?? null, keysReady: trading.keysReady ?? null, simulated: trading.simulated ?? null, reasons: asArray(trading.reasons) },
  })

  // evolution lane (old id 'evolution'): fullmarket self-evolution rounds + memory lineage
  add({
    id: 'n:evo:rounds', lane: 'evolution', kind: 'evolution', label: '自进化轮次',
    count: evolution?.rounds ?? 0, keepEmpty: true,
    desc: evolution ? `${evolution.rounds} 轮 · accepted ${evolution.accepted} / rejected ${evolution.rejected}` : '未找到 fullmarket evolution 报告',
    hint: evolution?.lastRound ? `最近一轮 ${evolution.lastRound.at ?? '—'} · promoted=${evolution.lastRound.promoted} · gate.accepted=${evolution.lastRound.gateAccepted}` : '自进化 v2 报告',
    updatedAt: evolution?.generatedAt ?? null,
    meta: evolution ? { version: evolution.version, rounds: evolution.rounds, accepted: evolution.accepted, rejected: evolution.rejected, activeAfterRound: evolution.activeAfterRound, lastRound: evolution.lastRound } : null,
  })
  add({
    id: 'n:evo:rejected', lane: 'evolution', kind: 'evolution', label: '被门控拒绝的候选',
    count: evolution?.rejected ?? 0, keepEmpty: true, status: (evolution?.rejected ?? 0) > 0 ? 'warn' : 'ok',
    desc: evolution ? `${evolution.rejected} 个候选未通过门控（accepted ${evolution.accepted}）` : '—',
    hint: '候选须在门控指标上胜出才晋升；rejected 不代表已部署版本变差',
    meta: evolution ? { rejected: evolution.rejected, accepted: evolution.accepted } : null,
  })
  add({
    id: 'n:evo:lineage', lane: 'evolution', kind: 'evolution', label: '候选 lineage',
    count: evolution?.lineageLines ?? 0, keepEmpty: true,
    desc: evolution?.lineageLines ? `${evolution.lineageLines} 行 lineage` : 'lineage 为空/不可读',
    hint: 'fullmarket-state/evolution/lineage.jsonl',
    meta: evolution ? { lineageLines: evolution.lineageLines } : null,
  })

  // ---- real edges (only when both endpoints exist and count > 0) -----------
  const edges = []
  const edge = (from, to, relation, count, label, extra = {}) => {
    const n = finite(count) ?? 0
    if (!nodes.has(from) || !nodes.has(to) || n <= 0) return
    edges.push({ from, to, relation, label, count: n, ...extra })
  }
  // model decisions: only when the model actually produced valid forecasts
  edge('c:decision', 'n:model:active', 'based_on', trace.stats.modelValid, '模型有效信号决策', { sampleSize: trace.stats.sampleSize })
  // decisions governed by the control mode: trace rows carry arbitration.mode
  edge('n:trace:ring', 'n:control:mode', 'governed_by', trace.stats.modeMatched || trace.count, 'trace 受控制模式约束', { sampleSize: trace.stats.sampleSize })
  // decision trace ring records decisions
  edge('c:decision', 'n:trace:ring', 'traced_by', trace.count, '决策写入 trace 环')
  // v3 evidence use (v3 models are based on the 73-dim evidence fabric)
  edge('n:model:v3', 'n:evidence:tail', 'based_on', evidenceModels, 'v3 模型使用 73 维证据（含 mask）')
  edge('n:model:v3', 'n:evidence:records', 'based_on', evidenceModels, 'v3 模型训练读取证据记录')
  // active model -> evidence only if the deployed model actually uses evidence
  edge('n:model:active', 'n:evidence:records', 'based_on', activeUsesEvidence ? 1 : 0, '当前部署模型使用证据')
  // self-evolution evaluates the v3 incumbent
  edge('n:model:v3', 'n:evo:rounds', 'evaluated_by', evolution?.rounds ?? 0, '自进化对 v3 incumbent 做门控评估')
  // memory core lives in the hot tier (memory.db)
  edge('c:core', 'n:life:hot', 'retained_by', retention?.tiers?.hot ?? 0, '核心资产在 hot（memory.db）', { unit: 'bytes' })
  // paper track produced closed paper trades (only when the ledger has trades)
  edge('n:track:paper', 'c:close', 'produced', paper.trades ?? 0, '纸面账本平仓成交')
  edge('n:track:paper', 'c:open', 'produced', paper.opens ?? 0, '本轮纸面开仓')

  const laneCounts = {}
  // A lane is non-empty only when it has at least one node with real data.
  // Empty placeholder nodes are still listed in concept.nodes for the UI.
  for (const node of nodes.values()) if (!node.empty) laneCounts[node.lane] = (laneCounts[node.lane] || 0) + 1
  const lanes = LANE_DEFS.map(def => ({
    ...def,
    id: def.id,
    note: def.summary,
    count: laneCounts[def.id] || 0,
    empty: (laneCounts[def.id] || 0) === 0,
    i18nKey: `cockpit.evolution.v2.lane.${def.id}`,
    labelEn: undefined,
  }))

  // ---- raw log + export ----------------------------------------------------
  const rawLog = {
    available: trace.available,
    kind: 'decision-traces.jsonl',
    pathHint: trace.pathHint,
    count: trace.count,
    bytes: trace.bytes,
    updatedAt: trace.updatedAt,
    recentLimit: RAW_LOG_RECENT_LIMIT,
    recent: trace.recent,
    stats: trace.stats,
    export: {
      url: `/d01/api/memory/decision-log?format=jsonl&limit=${RAW_LOG_EXPORT_MAX}`,
      defaultLimit: 100,
      maxLimit: RAW_LOG_EXPORT_MAX,
      formats: ['jsonl', 'json'],
      note: '导出脱敏摘要（id/ts/key/action/reasonCode/reason/model 摘要/arbitration 摘要），不含完整 inputs 特征、持仓明细或密钥。',
    },
    note: RAW_LOG_TTL_NOTE,
    modelNote: '模型提示口径：modelValid=false 表示“执行层当前没有可交易的有效原始模型预测”（low_confidence=置信度未达门槛；no_valid_forecast=等待下一时段/预测迟到/过期/版本不符）。它不等于模型崩溃或进程故障；校准后的 highConf 仅用于展示，不改变执行。',
  }

  const concept = {
    version: EVOLUTION_VIEW_VERSION,
    schema: EVOLUTION_VIEW_SCHEMA,
    generatedAt,
    range: { from, to },
    lanes: lanes.map(({ labelEn: _labelEn, ...rest }) => rest),
    nodes: [...nodes.values()],
    edges,
    legacyEdges: legacyClean.edges.map(e => ({ from: e.from, to: e.to, relation: e.relation ?? null, label: e.relation ?? null, count: e.count ?? 0, legacy: true })),
    totals: {
      lanes: LANE_DEFS.length,
      nodes: nodes.size,
      edges: edges.length,
      legacyEdges: legacyClean.edges.length,
      emptyNodes: [...nodes.values()].filter(n => n.empty).length,
    },
  }

  // ---- third person layers -------------------------------------------------
  const v3Reason = asArray(v3.reasons)[0] || (v3.ok === true || v3.liveReady === true ? null : 'v3 live 推理未就绪')
  const v3Ready = v3.ok === true || v3.liveReady === true
  const activeIsV3 = v3Ready && Boolean(activeVersion && /v3/i.test(activeVersion))
  const degradedTotal = Math.max(degradedNotes, trace.stats.dataDegraded)
  const evidenceHeadline = evidence
    ? `${evidence.groupsCount} 组 / ${evidence.dims} 维 · ${evidence.records} 条证据 · 尾段 ${evidence.tail.cells ?? 0} 格（mask ${evidence.tail.maskRatio == null ? '—' : `${(evidence.tail.maskRatio * 100).toFixed(1)}%`}）`
    : 'Evidence 审计不可读（不显示推测覆盖）'
  const evolutionHeadline = evolution
    ? `自进化 ${evolution.rounds} 轮 · accepted ${evolution.accepted} / rejected ${evolution.rejected}；最近一轮 activeAfterRound=${evolution.activeAfterRound ?? '—'}`
    : '自进化报告不可读'
  const layers = [
    {
      id: 'data', title: '全市场数据 / OKX', titleKey: 'cockpit.evolution.v2.layer.data', role: '行情输入与覆盖',
      status: degradedTotal > 0 || failedNotes > 0 ? 'warn' : (universeCount > 0 ? 'ok' : 'empty'),
      headline: universeCount > 0
        ? `${universeCount} 品种覆盖${coveredCount != null ? `（快照 covered ${coveredCount}）` : ''} · 数据降级备注 ${degradedNotes} 条${failedNotes ? ` / failed ${failedNotes}` : ''} · 最近 ${trace.stats.sampleSize} 条决策中 ${trace.stats.dataDegraded} 条 data_degraded`
        : '尚未读到品种覆盖（快照/配置不可用）',
      metrics: [
        { label: 'universe', value: universeCount },
        { label: 'degraded notes', value: degradedNotes },
        { label: 'blocked traces', value: trace.stats.dataDegraded },
        { label: '引擎/周期', value: `${engine ?? '—'} · ${current.config?.timeframe ?? yuanxiCfg.timeframe ?? '—'}` },
      ],
      empty: universeCount === 0,
      warnings: [
        ...(degradedTotal > 0 ? [`数据降级：${degradedNotes} 条 dataNotes（degraded）与 ${trace.stats.dataDegraded} 条 trace 被 data_degraded 阻断；主纸面不会在降级数据上强开。`] : []),
        ...(failedNotes > 0 ? [`数据抓取失败 ${failedNotes} 条（failed）。`] : []),
      ],
      evidence: [{ label: '品种/覆盖', value: `${universeCount} / ${coveredCount ?? '—'}`, source: 'last-snapshot + catalog.current' }, { label: '降级备注', value: `${degradedNotes} 条`, source: 'state/last-snapshot.json dataNotes' }, { label: 'trace 阻断', value: `${trace.stats.dataDegraded} 条`, source: 'state/yuanxi/decision-traces.jsonl' }],
    },
    {
      id: 'models', title: '模型与接入', titleKey: 'cockpit.evolution.v2.layer.models', role: '主引擎部署的是哪个模型',
      status: activeVersion ? (v3.ok === true || v3.liveReady === true ? 'ok' : 'warn') : 'empty',
      headline: activeVersion
        ? `当前部署 ${activeVersion}（${activeModel.family ?? '—'}${activeParamCount ? ` · ${activeParamCount} 参数` : ''} · 阈值 ${activeModel.threshold ?? '—'}）· 已登记/发现 ${models.length} 个模型`
        : '未读到当前部署模型',
      metrics: [
        { label: 'active', value: activeVersion ?? '—' },
        { label: 'family', value: activeModel.family ?? '—' },
        { label: 'featureSet', value: activeModel.featureSet ?? '—' },
        { label: 'v3 模型', value: `${v3Models.length} 个（${evidenceModels} 个含 73 维证据）` },
        { label: 'v3 liveReady', value: v3.ok === true || v3.liveReady === true ? 'true' : 'false' },
        { label: '训练队列', value: `${trainingJobs} 个作业 / ${trainingRunning} 运行中` },
      ],
      empty: !activeVersion && models.length === 0,
      warnings: [
        ...(v3.ok === true || v3.liveReady === true ? [] : [`v3 全证据模型未 live-ready：${v3Reason ?? '缺少兼容的 live 推理循环'}`]),
        ...(v3Ready && !activeIsV3 ? [`v3 全证据模型 live 推理已就绪（${v3Models.length} 个版本），但当前部署仍是 ${activeVersion ?? '—'}；未自动切换，v3 尚无运行成绩/edge。`] : []),
        ...(trainingJobs === 0 ? ['训练队列为空（0 个作业）；手动重训/自动重训入口见模型管理与训练室。'] : []),
      ],
      evidence: [{ label: '当前部署', value: activeVersion ?? '—', source: 'deploy.json + model catalog' }, { label: 'v3 可用性', value: v3.ok === true || v3.liveReady === true ? 'ready' : 'false', source: 'catalog.capabilities.v3' }, { label: '模型清单', value: `${models.length} 个`, source: 'model catalog' }],
    },
    {
      id: 'control', title: '控制模式', titleKey: 'cockpit.evolution.v2.layer.control', role: '谁来决定方向/仓位，何时回退',
      status: 'ok',
      headline: `engine=${engine ?? '—'} · controlMode=${effectiveControlMode}（${controlLabel}）· autoFallback=${autoFallback ? 'true' : 'false'} / fallbackEngine=${fallbackEngine} · stalePolicy=${stalePolicy}`,
      metrics: [
        { label: 'engine', value: engine ?? '—' },
        { label: 'controlMode', value: effectiveControlMode },
        { label: 'fallback', value: `auto=${autoFallback ? 'on' : 'off'} · ${fallbackEngine}` },
        { label: 'recent flat 判定', value: `${trace.stats.fallbackFlat}/${trace.stats.sampleSize}` },
        { label: '冲突', value: trace.stats.conflict },
      ],
      empty: false,
      warnings: [
        ...(!autoFallback && fallbackEngine === 'flat' ? ['autoFallback=false：模型无有效信号时保持 flat，不会回退 rules；这是配置选择，不是故障。'] : []),
        ...(trace.stats.modelValid === 0 && trace.stats.sampleSize > 0 ? [`最近 ${trace.stats.sampleSize} 条 trace 的 model.valid 全为 false（无有效模型信号）。`] : []),
      ],
      evidence: [{ label: 'config', value: `engine=${engine ?? '—'} · control=${effectiveControlMode}`, source: 'state/config.json' }, { label: 'trace arbitration', value: `fallback flat ${trace.stats.fallbackFlat} 条`, source: 'decision-traces.jsonl' }],
    },
    {
      id: 'evidence', title: 'Evidence Fabric', titleKey: 'cockpit.evolution.v2.layer.evidence', role: '8 组 73 维证据层的真实覆盖',
      status: evidence ? 'warn' : 'empty',
      headline: evidenceHeadline,
      metrics: evidence ? [
        { label: '组 / 维', value: `${evidence.groupsCount} / ${evidence.dims}` },
        { label: '记录', value: evidence.records },
        { label: '尾段覆盖', value: `${evidence.tail.cells ?? '—'} 格 · mask ${evidence.tail.maskRatio == null ? '—' : `${(evidence.tail.maskRatio * 100).toFixed(1)}%`}` },
        { label: '最新快照', value: `${evidence.now.cells ?? '—'} 格 · mask ${evidence.now.maskRatio == null ? '—' : `${(evidence.now.maskRatio * 100).toFixed(1)}%`}` },
        { label: '审计 findings', value: evidence.findings },
        { label: '当前部署用 evidence', value: activeUsesEvidence ? '是' : '否' },
      ] : [{ label: '状态', value: '不可读' }],
      empty: !evidence,
      warnings: evidence ? [
        ...(activeUsesEvidence ? [] : [`当前部署 ${activeVersion ?? '—'}（${activeModel.family ?? '—'} / ${activeModel.featureSet ?? '—'}）不消费 73 维 evidence；使用 evidence 的是 v3 系列（${v3Models.length} 个），v3 liveReady=${v3.ok === true || v3.liveReady === true ? 'true' : 'false'}。`]),
        ...(evidence.tail.maskRatio != null && evidence.tail.maskRatio > 0.01 ? [`证据偏稀疏：尾段 mask ${(evidence.tail.maskRatio * 100).toFixed(1)}%、最新快照 mask ${evidence.now.maskRatio == null ? '—' : `${(evidence.now.maskRatio * 100).toFixed(1)}%`}；历史段几乎全 mask（recent-only）。`] : []),
        ...(evidence.findings > 0 ? [`Evidence 审计有 ${evidence.findings} 条 findings；详见 audit.json。`] : []),
      ] : ['未找到 Evidence Fabric 审计文件；不显示推测覆盖。'],
      evidence: evidence ? [{ label: '证据审计', value: evidence.generatedAt ?? '—', source: 'Project-YUANSHI/data/yuanxi-macro/evidence/audit.json' }, { label: '记录', value: `${evidence.records} 条 / ${evidence.recordKinds} 种`, source: 'audit.records' }, { label: '覆盖', value: `tail ${evidence.tail.cells ?? '—'} 格 / now ${evidence.now.cells ?? '—'} 格`, source: 'audit.coverage' }] : [],
    },
    {
      id: 'memory', title: '记忆与证据资产', titleKey: 'cockpit.evolution.v2.layer.memory', role: 'memory.db 里的决策/复盘/经验/核心',
      status: (legacyClean.totals.decisions ?? 0) > 0 || (legacyClean.totals.reviews ?? 0) > 0 ? 'ok' : 'empty',
      headline: `内存事件：决策 ${legacyClean.totals.decisions ?? 0} · 委托 ${legacyClean.totals.orders ?? 0} · 复盘 ${legacyClean.totals.reviews ?? 0} · 核心 ${legacyClean.totals.coreCells ?? 0} · 待审计 ${legacyClean.totals.auditPending ?? 0} · 经验 ${legacyClean.totals.experiences ?? 0}`,
      metrics: [
        { label: '决策', value: legacyClean.totals.decisions ?? 0 },
        { label: '委托', value: legacyClean.totals.orders ?? 0 },
        { label: '复盘', value: legacyClean.totals.reviews ?? 0 },
        { label: '核心资产', value: legacyClean.totals.coreCells ?? 0 },
        { label: '待审计', value: legacyClean.totals.auditPending ?? 0 },
        { label: '经验', value: legacyClean.totals.experiences ?? 0 },
      ],
      empty: !(legacyClean.totals.decisions || legacyClean.totals.orders || legacyClean.totals.reviews || legacyClean.totals.coreCells || legacyClean.totals.experiences),
      warnings: [
        ...((legacyClean.totals.auditPending ?? 0) > 0 ? [`仍有 ${legacyClean.totals.auditPending} 条待审计数据（不合格不进入核心）。`] : []),
        ...(legacyClean.quality?.completenessPct != null && legacyClean.quality.completenessPct < 100 ? [`决策证据完整度 ${legacyClean.quality.completenessPct}%。`] : []),
      ],
      evidence: [{ label: '来源', value: 'memory.db 旧六阶段投影（concept.legacy）', source: 'quant/memory/query.js' }, { label: '质量', value: legacyClean.quality?.note ?? '—', source: 'concept.quality' }],
    },
    {
      id: 'evolution', title: '自进化 / 门控', titleKey: 'cockpit.evolution.v2.layer.evolution', role: '候选是否通过门控、active 是否变化',
      status: evolution ? (evolution.rejected > 0 && evolution.accepted === 0 ? 'warn' : 'ok') : 'empty',
      headline: evolutionHeadline,
      metrics: evolution ? [
        { label: '轮次', value: evolution.rounds },
        { label: 'accepted', value: evolution.accepted },
        { label: 'rejected', value: evolution.rejected },
        { label: 'lineage 行', value: evolution.lineageLines ?? '—' },
        { label: '当前部署', value: activeVersion ?? '—' },
      ] : [{ label: '状态', value: '不可读' }],
      empty: !evolution,
      warnings: evolution ? [
        ...(evolution.rejected > 0 ? [`自进化 ${evolution.rejected} 轮被门控拒绝（accepted ${evolution.accepted}）；候选未晋升，active 不变。`] : []),
        ...(evolution.activeAfterRound && activeVersion && evolution.activeAfterRound !== activeVersion ? [`最近一轮 activeAfterRound=${evolution.activeAfterRound}，当前部署=${activeVersion}（后续 deploy/切换所致，不是自进化晋升）。`] : []),
      ] : ['未找到 fullmarket 自进化报告（fullmarket-state/evolution/evolution_report.json）。'],
      evidence: evolution ? [{ label: '报告', value: evolution.generatedAt ?? '—', source: 'fullmarket-state/evolution/evolution_report.json' }, { label: '最近一轮', value: evolution.lastRound ? `round ${evolution.lastRound.round ?? '—'} · %${evolution.lastRound.wins ?? '—'} 胜出` : '—', source: 'evolution_report.rounds' }] : [],
    },
    {
      id: 'execution', title: '执行与纸面账本', titleKey: 'cockpit.evolution.v2.layer.execution', role: 'paper / live 两轨的会话、持仓与成交',
      status: paper.sessionStatus === 'running' ? (degradedTotal > 0 ? 'warn' : 'ok') : (paper.sessionStatus ? 'warn' : 'empty'),
      headline: `paper 权益 ${paper.equity ?? '—'} · 持仓 ${paper.positions ?? '—'} · 纸面成交 ${paper.trades ?? '—'}（session opens ${paper.opens ?? '—'} / trades ${paper.sessionTrades ?? '—'}）· session ${paper.sessionStatus ?? '—'}；live：${liveEnabled ? '已启用' : '未启用'}`,
      metrics: [
        { label: '权益', value: paper.equity ?? '—' },
        { label: '持仓', value: paper.positions ?? '—' },
        { label: '纸面成交', value: paper.trades ?? '—' },
        { label: 'session', value: paper.sessionStatus ?? '—' },
        { label: 'trading.mode', value: tradingMode },
        { label: 'liveEnabled', value: liveEnabled ? 'true' : 'false' },
      ],
      empty: !paper.available && !paper.sessionStatus,
      warnings: [
        ...(degradedTotal > 0 ? [`数据降级：最近 ${trace.stats.sampleSize} 条判定中 ${trace.stats.dataDegraded} 条被 data_degraded 阻断，主纸面不会强开。`] : []),
        ...(liveEnabled ? [] : [`实盘未启用：trading.mode=${tradingMode}、liveEnabled=false${liveReady ? '' : '、liveReady=false'}；当前没有真实订单。`]),
      ],
      evidence: [
        { label: '主纸面', value: `equity ${paper.equity ?? '—'} / positions ${paper.positions ?? '—'} / trades ${paper.trades ?? '—'}`, source: 'state/paper.json' },
        { label: '会话', value: `${paper.sessionStatus ?? '—'}${paper.runId ? ` · ${paper.runId}` : ''}`, source: 'session/catalog.current' },
        { label: '实盘', value: `mode=${tradingMode} · liveEnabled=${liveEnabled} · venue=${trading.venue ?? '—'}`, source: 'config + catalog.current.trading' },
      ],
    },
    {
      id: 'retention', title: '数据生命周期 / retention', titleKey: 'cockpit.evolution.v2.layer.retention', role: '热/温/冷/归档与保留策略',
      status: retention ? (retention.errors > 0 ? 'warn' : 'ok') : 'empty',
      headline: retention
        ? `hot ${fmtBytes(retention.tiers.hot)} · warm ${fmtBytes(retention.tiers.warm)} · cold ${fmtBytes(retention.tiers.cold)} · archive ${fmtBytes(retention.tiers.archive)} · 最近 run ${retention.lastRunAt ?? '—'}`
        : 'retention 状态不可读',
      metrics: retention ? [
        { label: 'hot', value: fmtBytes(retention.tiers.hot) },
        { label: 'warm', value: fmtBytes(retention.tiers.warm) },
        { label: 'cold', value: fmtBytes(retention.tiers.cold) },
        { label: 'archive', value: fmtBytes(retention.tiers.archive) },
        { label: 'backup', value: fmtBytes(retention.tiers.backup) },
        { label: 'errors / warnings', value: `${retention.errors} / ${retention.warnings}` },
      ] : [{ label: '状态', value: '不可读' }],
      empty: !retention,
      warnings: [
        ...(retention && retention.errors > 0 ? [`retention 最近运行有 ${retention.errors} 条错误。`] : []),
        ...(retention && retention.warnings > 0 ? [`retention 最近运行有 ${retention.warnings} 条警告。`] : []),
      ],
      evidence: retention ? [{ label: '最近 run', value: `${retention.lastRunAt ?? '—'} · mode=${retention.mode ?? '—'}`, source: 'state/retention/status.json' }, { label: '归档', value: `execution ${retention.summary.executionArchived ?? 0} / world ${retention.summary.worldArchived ?? 0}`, source: 'retention.summary' }] : [],
    },
    {
      id: 'trace', title: '决策链 / 解释', titleKey: 'cockpit.evolution.v2.layer.trace', role: '最近判定与解释；原始日志只作训练/审计',
      status: trace.available ? (trace.stats.dataDegraded > 0 || trace.stats.modelValid === 0 ? 'warn' : 'ok') : 'empty',
      headline: trace.available
        ? `trace 环 ${trace.count} 条 · ${fmtBytes(trace.bytes)}；最近 ${trace.stats.sampleSize} 条：data_degraded ${trace.stats.dataDegraded} · blocked ${trace.stats.blocked} · model_unavailable ${trace.stats.modelUnavailable} · below_threshold ${trace.stats.belowThreshold} · model.valid ${trace.stats.modelValid}`
        : '暂无决策 trace',
      metrics: [
        { label: 'trace 总数', value: trace.count },
        { label: '带解释', value: `${trace.stats.withExplain}/${trace.stats.sampleSize}` },
        { label: 'data_degraded', value: trace.stats.dataDegraded },
        { label: 'blocked', value: trace.stats.blocked },
        { label: 'model.valid', value: trace.stats.modelValid },
        { label: '原始日志', value: '仅日志/审计，不默认铺开' },
      ],
      empty: !trace.available,
      warnings: [
        ...(trace.stats.modelValid === 0 && trace.stats.sampleSize > 0 ? [`最近 ${trace.stats.sampleSize} 条 trace 的 model.valid 全为 false；当前无有效模型信号。`] : []),
        ...(trace.stats.dataDegraded > 0 ? [`最近 ${trace.stats.dataDegraded} 条 trace 因 data_degraded 被阻断。`] : []),
      ],
      evidence: [{ label: 'trace 环', value: `${trace.count} 条 · ${trace.pathHint}`, source: 'state/yuanxi/decision-traces.jsonl' }, { label: '原始日志用途', value: '训练/审计；尚未进入 v3 训练特征（辅助）', source: 'EVOLUTION-VIEW.md / rawLog.note' }],
    },
    {
      id: 'trainingRoom', title: '训练室 / 再训练', titleKey: 'cockpit.evolution.v2.layer.trainingRoom', role: '训练队列、自进化、v3 可用性',
      status: trainingJobs > 0 ? 'ok' : (v3.ok === true || v3.liveReady === true ? 'ok' : 'warn'),
      headline: `训练作业 ${trainingJobs}（运行中 ${trainingRunning}） · 自进化 ${evolution?.rounds ?? 0} 轮（accepted ${evolution?.accepted ?? 0} / rejected ${evolution?.rejected ?? 0}） · v3 liveReady=${v3.ok === true || v3.liveReady === true ? 'true' : 'false'}`,
      metrics: [
        { label: '训练作业', value: trainingJobs },
        { label: '运行中', value: trainingRunning },
        { label: '自进化 accepted', value: evolution?.accepted ?? 0 },
        { label: '自进化 rejected', value: evolution?.rejected ?? 0 },
        { label: 'v3 liveReady', value: v3.ok === true || v3.liveReady === true ? 'true' : 'false' },
        { label: '训练室', value: '元始页「元始训练室」；模型管理在设置/元始' },
      ],
      empty: trainingJobs === 0 && !(evolution?.rounds),
      warnings: [
        ...(trainingJobs === 0 ? [`当前没有训练作业（训练队列 0）；自进化 ${evolution?.rounds ?? 0} 轮中 ${evolution?.rejected ?? 0} 轮被门控拒绝（见 evolution 层）。`] : []),
        ...(v3.ok === true || v3.liveReady === true ? [] : [`v3 live 未就绪：${v3Reason ?? '缺少 live_v3.py/契约'}；v3 仅登记/展示，不接入。`]),
      ],
      evidence: [{ label: '训练作业', value: `${trainingJobs} 个 · 运行中 ${trainingRunning}`, source: 'model catalog.training' }, { label: '自进化', value: `${evolution?.rounds ?? 0} 轮 / rejected ${evolution?.rejected ?? 0}`, source: 'fullmarket-state/evolution' }, { label: 'v3', value: v3.ok === true || v3.liveReady === true ? 'ready' : 'not ready', source: 'catalog.capabilities.v3' }],
    },
  ].map(layer => ({ ...layer, i18nKey: layer.titleKey, empty: layer.empty === true }))

  // ---- what to watch (real, current) ---------------------------------------
  const whatToWatch = []
  if (degradedTotal > 0) {
    whatToWatch.push({
      id: 'data_degraded', severity: 'error', title: '数据降级阻断开仓',
      detail: `dataNotes degraded ${degradedNotes} 条；最近 ${trace.stats.sampleSize} 条判定中 ${trace.stats.dataDegraded} 条因 data_degraded 被 blocked。主纸面权益 ${paper.equity ?? '—'}、持仓 ${paper.positions ?? '—'}；不会在降级数据上强开。`,
    })
  }
  if (trace.stats.modelValid === 0 && trace.stats.sampleSize > 0) {
    whatToWatch.push({
      id: 'model_no_valid_signal', severity: 'warn', title: '当前没有有效模型信号',
      detail: `最近 ${trace.stats.sampleSize} 条 trace 的 model.valid 全为 false（model_unavailable ${trace.stats.modelUnavailable} / below_threshold ${trace.stats.belowThreshold}）；控制模式 ${effectiveControlMode}，fallback=${fallbackEngine}${autoFallback ? '' : '（autoFallback=false）'}，stalePolicy=${stalePolicy}。`,
    })
  }
  if (evidence) {
    if (!activeUsesEvidence) {
      whatToWatch.push({
        id: 'evidence_not_used_by_active', severity: 'warn', title: '73 维 Evidence 尚未进入当前部署模型',
        detail: `当前部署 ${activeVersion ?? '—'}（${activeModel.family ?? '—'} / ${activeModel.featureSet ?? '—'}，allEvidence=${activeUsesEvidence ? 'true' : 'false'}）；使用 73 维 evidence 的是 v3 系列（${v3Models.length} 个），v3 liveReady=${v3.ok === true || v3.liveReady === true ? 'true' : 'false'}。`,
      })
    }
    whatToWatch.push({
      id: 'evidence_sparse', severity: 'warn', title: 'Evidence 覆盖仍稀疏',
      detail: `8 组 73 维、${evidence.records} 条证据；尾段 ${evidence.tail.cells ?? '—'} 格 mask ${evidence.tail.maskRatio == null ? '—' : `${(evidence.tail.maskRatio * 100).toFixed(1)}%`}，最新快照 ${evidence.now.cells ?? '—'} 格 mask ${evidence.now.maskRatio == null ? '—' : `${(evidence.now.maskRatio * 100).toFixed(1)}%`}；历史段几乎全 mask（recent-only）。`,
    })
  }
  if (!v3Ready) {
    whatToWatch.push({
      id: 'v3_live_not_ready', severity: 'warn', title: 'v3 全证据模型未 live-ready',
      detail: v3Reason || '缺少兼容的 v3 live 推理循环；v3 目前只登记/展示，不接入主引擎。',
    })
  }
  if (v3Ready && !activeIsV3) {
    whatToWatch.push({
      id: 'v3_live_ready_not_active', severity: 'info', title: 'v3 live 已就绪，但当前部署仍是 fullmarket v2',
      detail: `v3 liveReady=true（${v3Models.length} 个 v3 版本，${evidenceModels} 个含 73 维证据）；当前部署 ${activeVersion ?? '—'}（${activeModel.family ?? '—'} / ${activeModel.featureSet ?? '—'}）。不会自动切到 v3；v3 尚无运行成绩/edge，是否切换由模型管理与用户决定。`,
    })
  }
  if (evolution && evolution.rejected > 0) {
    whatToWatch.push({
      id: 'evolution_rejected', severity: 'warn', title: `自进化 ${evolution.rounds} 轮中 ${evolution.rejected} 轮被门控拒绝`,
      detail: `accepted ${evolution.accepted} / rejected ${evolution.rejected}；候选未晋升，当前部署仍为 ${activeVersion ?? '—'}（最近一轮 activeAfterRound=${evolution.activeAfterRound ?? '—'}）。`,
    })
  }
  if (!liveEnabled) {
    whatToWatch.push({
      id: 'live_disabled', severity: 'info', title: '实盘未启用：当前只有 paper',
      detail: `trading.mode=${tradingMode}、liveEnabled=false、liveReady=${liveReady}${asArray(trading.reasons).length ? `；${asArray(trading.reasons).join('；')}` : ''}。真实下单需配置交易所并显式启用，风险由用户承担。`,
    })
  }
  if (trainingJobs === 0) {
    whatToWatch.push({
      id: 'training_idle', severity: 'info', title: '训练队列为空',
      detail: `training jobs 0；自进化 ${evolution?.rounds ?? 0} 轮（accepted ${evolution?.accepted ?? 0} / rejected ${evolution?.rejected ?? 0}）；v3 liveReady=${v3.ok === true || v3.liveReady === true ? 'true' : 'false'}。`,
    })
  }

  const currentState = {
    engine, controlMode, effectiveControlMode, autoFallback, fallbackEngine, stalePolicy,
    tradingMode, liveEnabled, liveReady, liveReasons: asArray(trading.reasons),
    activeModel: activeVersion ? {
      version: activeVersion, family: activeModel.family ?? null, featureSet: activeModel.featureSet ?? null,
      paramCount: activeParamCount, threshold: activeModel.threshold ?? null,
      allEvidence: activeModel.featureContract?.allEvidence === true,
    } : null,
    activeLoop: { alive: activeLoop.alive === true, pid: activeLoop.pid ?? null, kind: activeLoop.kind ?? null, modelVersion: activeLoop.modelVersion ?? null, target: activeLoop.target ?? null, ticks: activeLoop.ticks ?? 0, nextTickAt: iso(activeLoop.nextTickAt), lastError: activeLoop.lastError ?? null },
    paper: { equity: paper.equity, positions: paper.positions, trades: paper.trades, opens: paper.opens, sessionStatus: paper.sessionStatus, runId: paper.runId, goals: paper.goals },
    data: { universeCount, covered: coveredCount, degradedNotes, failedNotes, blockedTraces: trace.stats.dataDegraded },
    evidence: evidence ? { groups: evidence.groupsCount, dims: evidence.dims, records: evidence.records, tailCells: evidence.tail.cells, tailMaskRate: evidence.tail.maskRatio, nowCells: evidence.now.cells, nowMaskRate: evidence.now.maskRatio, findings: evidence.findings, activeModelUsesEvidence: activeUsesEvidence } : { available: false },
    evolution: evolution ? { rounds: evolution.rounds, accepted: evolution.accepted, rejected: evolution.rejected, activeAfterRound: evolution.activeAfterRound } : { rounds: 0, accepted: 0, rejected: 0 },
    trainingJobs, trainingRunning,
    v3: { liveReady: v3.ok === true || v3.liveReady === true, models: v3Models.length, evidenceModels, reason: v3Reason },
    modelCount: models.length,
  }
  const summary = `系统当前：engine=${engine ?? '—'}，部署 ${activeVersion ?? '未部署'}（${activeModel.family ?? '—'}）；controlMode=${effectiveControlMode}（${controlLabel}），无有效信号 fallback=${fallbackEngine}${autoFallback ? '' : '（autoFallback=false）'}；主纸面 ${paper.sessionStatus ?? '—'}，权益 ${paper.equity ?? '—'}、持仓 ${paper.positions ?? '—'}、纸面成交 ${paper.trades ?? '—'}；实盘${liveEnabled ? '已启用' : '未启用'}；数据降级 ${degradedNotes} 条 / 最近 ${trace.stats.dataDegraded} 条判定被阻断；evidence ${evidence ? `${evidence.groupsCount} 组 ${evidence.dims} 维 / ${evidence.records} 条` : '不可读'}；自进化 ${evolution?.rounds ?? 0} 轮（accepted ${evolution?.accepted ?? 0} / rejected ${evolution?.rejected ?? 0}）；v3 liveReady=${v3.ok === true || v3.liveReady === true ? 'true' : 'false'}。`

  const thirdPerson = {
    version: EVOLUTION_VIEW_VERSION,
    schema: EVOLUTION_VIEW_SCHEMA,
    generatedAt,
    titleKey: 'cockpit.evolution.v2.thirdPerson',
    summary,
    currentState,
    layers,
    whatToWatch,
    disclaimer: '第三视角只读展示当前系统：模型版本/部署/控制模式/数据降级/Evidence 覆盖/自进化均来自真实 state 与报告；空/未启用显示为空态，不伪造。trace 仅用于解释与审计，尚未进入 v3 训练特征；65% 目标未达、不保证盈利。',
  }

  const legacyOut = { ...legacyClean, range: legacyRaw.range ?? { from, to }, cached: legacyRaw.cached ?? false, builtAt: legacyRaw.builtAt ?? null }
  return {
    ok: true,
    schema: EVOLUTION_VIEW_SCHEMA,
    version: EVOLUTION_VIEW_VERSION,
    generatedAt,
    // legacy top-level (old clients)
    ...legacyOut,
    // new
    concept,
    conceptV2: concept,
    thirdPerson,
    rawLog,
    legacy: legacyOut,
    catalogError: catalogError || undefined,
    sources: { evidenceAuditFile: src.evidenceAuditFile, evolutionReportFile: src.evolutionReportFile, traceFile: src.traceFile, retentionFile: src.retentionFile, paperFile: src.paperFile, snapshotFile: src.snapshotFile },
  }
}

/**
 * Sanitized training/audit export of the raw decision log.
 * Returns JSONL text or records; never returns full model inputs or secrets.
 */
export function readDecisionLog({ stateRoot = defaultStateRoot(), limit = 100, format = 'json', now = Date.now(), sources = {}, env = process.env } = {}) {
  const root = String(stateRoot)
  const src = resolveEvolutionSources({ stateRoot: root, sources, env })
  const lim = Math.max(1, Math.min(RAW_LOG_EXPORT_MAX, Math.round(Number(limit) || 100)))
  const lines = safeLines(src.traceFile)
  const parsed = []
  for (const line of lines) { try { const obj = JSON.parse(line); if (obj && typeof obj === 'object') parsed.push(obj) } catch { /* skip */ } }
  const chosen = parsed.slice(-lim).map(sanitizeTraceRecord).filter(Boolean)
  const base = {
    ok: true,
    generatedAt: iso(now) || new Date().toISOString(),
    count: chosen.length,
    total: parsed.length,
    limit: lim,
    maxLimit: RAW_LOG_EXPORT_MAX,
    redacted: true,
    note: RAW_LOG_TTL_NOTE + ' 导出为脱敏摘要，不含完整 inputs/特征向量/持仓明细/密钥。',
  }
  if (format === 'jsonl') {
    return { ...base, format: 'jsonl', jsonl: chosen.map(row => JSON.stringify(row)).join('\n') }
  }
  return { ...base, format: 'json', records: chosen }
}

export const EVOLUTION_VIEW_INTERNALS = { CONTROL_LABELS, LANE_DEFS, LAYER_IDS }
