/**
 * Model decision trace ("决策链 / 思维链面板" backend) — auditable inputs →
 * model output → arbitration → risk/plan → execution/output chain.
 *
 * Honest-attribution boundary:
 *  - These are REAL recorded/derived numbers: snapshot signals/plans, model
 *    live forecasts (up/down confidence/threshold/highConf), task-46
 *    arbitration audit (item.control), memory_core, world events, execution
 *    orders/events, reject cooldowns and current paper/session state.
 *  - This is NOT an LLM "inner monologue" / chain-of-thought. It is an
 *    input/output attribution chain. There is no hidden reasoning text here.
 *  - Attention weights are NOT available: macro/v2 have no attention; v3's
 *    same-entry cross-asset attention is only inside the trained model and is
 *    not exported by live forecasts/report. We never fabricate weights.
 *  - Probability: macro/v2 export binary up/down only → probFlat stays null
 *    with probSource='binary_up_down'. Never synthesise a 3-class flat prob.
 *
 * Ring: state/yuanxi/decision-traces.jsonl, ≤300 entries / ≤24h, deduped by
 * (slotMs, profile, key, version, controlMode, action), written only at the
 * end of real ticks (best effort; never breaks trading). Retention task-49
 * treats this file as hot/self-managed and does not trim/compress it.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stateDir } from '../paths.js'
import { loadConfig } from '../config.js'
import { getSession } from '../session.js'
import * as paper from '../paper.js'
import { recentEvents, recentOrders } from '../execution.js'
import { listCooldowns } from '../reject-cooldown.js'
import { listNotes } from '../notes.js'
import { memoryDb } from '../memory/store.js'
import { listEvents, eventBias } from '../world/events.js'
import { strategicScale } from '../world/index.js'
import { sessionInfo } from '../world/session.js'
import { macroPaths } from './macro.js'
import { resolveControlConfig } from './arbitration.js'
import { featureContractFor } from '../models/catalog.mjs'
import { attachExplanations, EXPLAIN_VERSION, EXPLAIN_SCHEMA } from './explain.js'

export const TRACE_SCHEMA = 'd01.yuanxi.decision-trace.v1'
export const TRACE_RING_MAX = 300
export const TRACE_MAX_AGE_MS = 24 * 3600 * 1000
export const TRACE_LIMIT_DEFAULT = 50
export const TRACE_LIMIT_MAX = 200

export const CONTROL_LABELS = Object.freeze({
  legacy: { zh: '旧行为（primary/advisory）', en: 'Legacy (primary/advisory)' },
  classic_only: { zh: '仅经典（模型只观察）', en: 'Classic only (model observes)' },
  model_only: { zh: '仅模型（covered 由模型独占）', en: 'Model only (covered)' },
  model_primary: { zh: '模型为主（可回退经典）', en: 'Model primary (fallback)' },
  model_primary_classic_aux: { zh: '模型为主 + 经典辅助', en: 'Model primary + classic aux' },
  classic_primary_model_aux: { zh: '经典为主 + 模型辅助', en: 'Classic primary + model aux' },
  blend: { zh: '加权融合（blend）', en: 'Weighted blend' },
  shadow_model: { zh: '影子模型（经典执行）', en: 'Shadow model (classic executes)' },
  shadow_classic: { zh: '影子经典（模型执行）', en: 'Shadow classic (model executes)' },
})

const REGIME_LABELS = Object.freeze({
  trendUp: '趋势上行', trendDown: '趋势下行', range: '区间震荡',
  breakUp: '向上突破', breakDown: '向下突破', volatile: '高波动', compression: '压缩待变',
})

const CLOSE_REASON_CODES = [
  [/manual/i, 'manual_close'],
  [/stop-loss|stoploss|stop_loss/i, 'closed_stop_loss'],
  [/take-profit|takeprofit|target/i, 'closed_take_profit'],
  [/trail/i, 'closed_trail'],
  [/risk|lock|derisk/i, 'closed_risk'],
  [/flip/i, 'closed_flip'],
  [/model-flat|model-unavailable|model/i, 'closed_other'],
]

export function ringFile() {
  return join(stateDir(), 'yuanxi', 'decision-traces.jsonl')
}

function truncate(value, max = 160) {
  const s = String(value ?? '')
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}
function numOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}
function round(value, digits = 4) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? Number(n.toFixed(digits)) : null
}
function parseJson(value, fallback = null) {
  if (value == null) return fallback
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return fallback }
}
function readJsonFile(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}
function safe(fn, fallback) {
  try { return fn() } catch { return fallback }
}
function stripUsdt(value) {
  return String(value ?? '').trim().toUpperCase().replace(/(?:-USDT-SWAP|\/USDT|_USDT|-USDT|USDT)$/, '')
}
function minuteBucket(ms, size = 15 * 60_000) {
  return Math.floor(Number(ms) / size) * size
}
function escapeRegExp(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }
function closeReasonCode(reason) {
  for (const [re, code] of CLOSE_REASON_CODES) if (re.test(String(reason ?? ''))) return code
  return 'closed_other'
}
function closeReasonText(reason) {
  const s = String(reason ?? '')
  if (/manual/i.test(s)) return '手动平仓'
  if (/stop-loss/i.test(s)) return '止损触发'
  if (/take-profit/i.test(s)) return '止盈触发'
  if (/trail/i.test(s)) return '移动止损'
  if (/session-stop/i.test(s)) return '会话停止平仓'
  if (/risk|lock|derisk/i.test(s)) return '风险处置'
  if (/flip/i.test(s)) return '反向翻转'
  if (/model-flat|model-unavailable/i.test(s)) return '模型退出'
  if (/deadline/i.test(s)) return '到期平仓'
  return s || '平仓'
}
const fmt = (value, digits = 2) => {
  const n = Number(value)
  return Number.isFinite(n) ? n.toFixed(digits) : '—'
}

// ---------------------------------------------------------------------------
// Ring persistence
// ---------------------------------------------------------------------------
export function readRingEntries() {
  try {
    const file = ringFile()
    if (!existsSync(file)) return []
    const text = readFileSync(file, 'utf8')
    const out = []
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      const row = parseJson(line, null)
      if (row && typeof row === 'object' && row.id) out.push(row)
    }
    return out
  } catch {
    return []
  }
}

/** Ring for API: dedupe by id (latest wins), drop > maxAge, newest first. */
export function readRing({ now = Date.now(), ringMax = TRACE_RING_MAX, maxAgeMs = TRACE_MAX_AGE_MS } = {}) {
  const rows = readRingEntries()
  const byId = new Map()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
    .filter(row => Number.isFinite(Number(row.ts)) && now - Number(row.ts) <= maxAgeMs)
    .sort((a, b) => Number(b.ts) - Number(a.ts))
    .slice(0, ringMax)
}

function writeRingEntries(entries) {
  const file = ringFile()
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, entries.map(row => JSON.stringify(row)).join('\n') + (entries.length ? '\n' : ''))
  renameSync(tmp, file)
}

/** Append only new dedupe ids; trim to max/age. Returns {appended, stored}. */
export function recordDecisionTraces(snapshot, { now = Date.now() } = {}) {
  if (!snapshot || !Array.isArray(snapshot.instruments) || !snapshot.instruments.length) return { appended: 0, stored: readRingEntries().length }
  const ctx = collectContext({ snapshot, now })
  const traces = buildTraces(snapshot, ctx, { now, compact: true })
  const existing = readRingEntries()
  const byId = new Map()
  for (const row of existing) if (row?.id) byId.set(row.id, row)
  let appended = 0
  for (const trace of traces) {
    if (!byId.has(trace.id)) {
      byId.set(trace.id, trace)
      appended += 1
    }
  }
  if (!appended) return { appended: 0, stored: byId.size }
  const cutoff = now - TRACE_MAX_AGE_MS
  const merged = [...byId.values()]
    .filter(row => Number(row.ts) >= cutoff)
    .sort((a, b) => Number(a.ts) - Number(b.ts))
    .slice(-TRACE_RING_MAX)
  writeRingEntries(merged)
  return { appended, stored: merged.length }
}

// ---------------------------------------------------------------------------
// Context (real sources; every read is guarded so trace never breaks a tick)
// ---------------------------------------------------------------------------
function modelFamilyOf({ deploy, report, status, yx }) {
  const raw = String(deploy?.modelFamily ?? deploy?.model ?? report?.model ?? '').toLowerCase()
  const kind = String(deploy?.modelKind ?? report?.modelKind ?? '').toLowerCase()
  const fcRaw = deploy?.featureContract ?? report?.featureContract
  const fcName = String(typeof fcRaw === 'string' ? fcRaw : (fcRaw?.name ?? '')).toLowerCase()
  const evDim = Number(fcRaw?.evidenceDim ?? report?.features?.evidenceFeatureDim ?? deploy?.evidenceFeatureDim ?? 0) || 0
  const isV3 = kind.includes('v3') || raw.includes('v3') || fcName === 'all' || evDim > 0
  let family = null
  if (raw.includes('fullmarket')) family = isV3 ? 'fullmarket_v3' : 'fullmarket_v2'
  else if (raw === 'macro' || raw.includes('macro-ft') || raw.includes('yuanshi-macro')) family = isV3 ? 'fullmarket_v3' : 'macro'
  else if (raw) family = isV3 ? 'fullmarket_v3' : raw
  else if (status?.engine === 'macro') {
    const covered = status?.coverage?.keys?.length ?? deploy?.symbols?.length ?? 0
    family = covered > 4 ? (isV3 ? 'fullmarket_v3' : 'fullmarket_v2') : 'macro'
  } else if (status?.engine || yx?.engine) family = status?.engine ?? yx?.engine ?? null
  return { family, isV3 }
}

function contractView({ family, deploy, report, activeModel, isV3 }) {
  const fcRaw = deploy?.featureContract ?? report?.featureContract
  const fcName = typeof fcRaw === 'string' ? fcRaw : fcRaw?.name
  const featureSet = deploy?.featureSet ?? report?.featureSet ?? activeModel?.featureSet ?? null
  let contract = null
  try {
    contract = featureContractFor({
      family: family === 'macro' ? 'macro' : (family ? 'fullmarket' : 'macro'),
      featureSet,
      featureContract: fcName ?? (isV3 ? 'all' : undefined),
      contractHash: deploy?.contractHash ?? report?.contractHash ?? (typeof fcRaw === 'object' ? fcRaw?.hash : null),
      features: report?.features,
      report,
      inputDim: deploy?.inputDim ?? activeModel?.inputDim ?? report?.data?.inputDim,
    })
  } catch { contract = null }
  if (!contract) return null
  const groupsRaw = contract.featureGroups ?? null
  const groups = groupsRaw && typeof groupsRaw === 'object' && !Array.isArray(groupsRaw)
    ? Object.entries(groupsRaw).map(([name, dim]) => ({ name, dim: numOrNull(dim) }))
    : (Array.isArray(groupsRaw) ? groupsRaw.slice(0, 20).map(g => ({ name: String(g?.name ?? g?.group ?? '?'), dim: numOrNull(g?.dim ?? g?.size ?? g?.width ?? g?.value) })) : null)
  return {
    name: contract.name ?? null,
    featureSet: contract.featureSet ?? featureSet ?? null,
    hash: contract.hash ?? null,
    hashSource: contract.hashSource ?? null,
    version: contract.version ?? null,
    inputDim: numOrNull(contract.inputDim),
    evidenceDim: numOrNull(contract.evidenceDim),
    allEvidence: Boolean(contract.allEvidence),
    groups,
    rawGroups: groupsRaw,
  }
}

function collectContext({ snapshot = null, now = Date.now(), config = null } = {}) {
  const errors = []
  const addError = message => { if (message && errors.length < 8 && !errors.includes(message)) errors.push(message) }
  const cfg = config ?? snapshot?.config ?? safe(() => loadConfig(), null) ?? {}
  const controlCfg = resolveControlConfig(cfg?.yuanxi ?? {})
  const controlMode = snapshot?.yuanxi?.control?.mode ?? controlCfg.mode ?? null
  const mode = controlMode ?? 'legacy'
  const label = CONTROL_LABELS[mode] ?? { zh: mode, en: mode }

  const session = safe(() => getSession(), null) ?? { status: 'idle', trades: 0, opens: 0, goals: {} }
  const paperState = safe(() => paper.loadState(), null) ?? { positions: {}, trades: [], equity: 0 }
  const positions = paperState.positions && typeof paperState.positions === 'object' ? paperState.positions : {}
  const sessionTrades = numOrNull(session.trades) ?? 0
  const sessionOpens = numOrNull(session.opens) ?? 0
  const maxTrades = numOrNull(session.goals?.maxTrades) ?? 0

  const eventLog = safe(() => recentEvents(200).events ?? [], [])
  const orders = safe(() => recentOrders(300), [])
  orders.sort((a, b) => Number(b.updatedAt ?? b.createdAt ?? 0) - Number(a.updatedAt ?? a.createdAt ?? 0))
  const cooldowns = safe(() => listCooldowns({ now }), [])
  const worldEventRows = safe(() => listEvents(), [])
  const notesResult = safe(() => listNotes({ limit: 500 }), { total: 0, notes: [] })
  let memoryRows = []
  let experiences = { total: 0, recent: [] }
  try {
    const db = memoryDb()
    memoryRows = db.prepare('SELECT instrument, regime, quality, samples, win_rate, expectancy, constraints, updated_at FROM memory_core').all()
    const total = Number(db.prepare('SELECT COUNT(*) AS c FROM memory_experiences').get()?.c ?? 0)
    const recent = db.prepare('SELECT id, title, status, scope, updated_at FROM memory_experiences ORDER BY updated_at DESC LIMIT 3').all()
      .map(row => ({ id: row.id, title: truncate(row.title, 90), status: row.status, scope: row.scope ?? null, updatedAt: row.updated_at ?? null }))
    experiences = { total: Number.isFinite(total) ? total : recent.length, recent }
  } catch (error) {
    addError(`memory: ${truncate(error?.message ?? error, 120)}`)
  }

  const macroPath = safe(() => macroPaths(), {})
  const deploy = macroPath.deploy ? readJsonFile(macroPath.deploy) : null
  const report = macroPath.report ? readJsonFile(macroPath.report) : null
  const yx = snapshot?.yuanxi ?? null
  const status = yx?.status ?? null
  const statusMacro = status?.macro ?? {}
  const activeModel = Array.isArray(status?.models) ? (status.models.find(m => m.active) ?? null) : null
  const { family, isV3 } = modelFamilyOf({ deploy, report, status, yx: yx ?? {} })
  const featureContract = contractView({ family, deploy, report, activeModel, isV3 })
  const activeVersion = status?.activeVersion ?? statusMacro.activeVersion ?? activeModel?.version ?? deploy?.version ?? null
  const threshold = numOrNull(statusMacro.threshold ?? deploy?.threshold ?? report?.threshold)
  const stalePolicy = status?.config?.stalePolicy ?? cfg?.yuanxi?.stalePolicy ?? 'flatten'
  const modelInfo = {
    activeVersion: activeVersion ? String(activeVersion) : null,
    family,
    featureSet: featureContract?.featureSet ?? deploy?.featureSet ?? report?.featureSet ?? activeModel?.featureSet ?? null,
    featureContract,
    threshold,
    coveredCount: Array.isArray(yx?.covered) ? yx.covered.length : 0,
    signalsCount: Array.isArray(yx?.signals) ? yx.signals.length : 0,
    stalePolicy,
    deploy: deploy ? { version: deploy.version ?? null, active: deploy.active === true, modelFamily: deploy.modelFamily ?? null, modelKind: deploy.modelKind ?? null, symbols: Array.isArray(deploy.symbols) ? deploy.symbols.length : null } : null,
  }
  const attention = isV3
    ? { available: false, weights: null, reason: 'not_exported_in_live_forecasts', note: 'v3 的 same-entry cross-asset attention 仅在训练侧模型内部；live forecasts/report 未导出权重，D-01 不伪造。' }
    : { available: false, weights: null, reason: 'not_supported_for_family', note: '该模型家族（macro/v2/其他）没有 attention 输出。' }
  modelInfo.attention = attention
  modelInfo.attribution = 'model_output_only'

  const forecasts = Array.isArray(status?.forecasts) ? status.forecasts : []
  const forecastByKey = new Map(forecasts.map(row => [String(row.key), row]))
  const coveredSet = new Set(Array.isArray(yx?.covered) ? yx.covered : [])
  // task-56: v3 live inference (YS live_v3) may attach per-run evidence coverage /
  // evidenceMode to forecast rows or live status. Only read what is actually there;
  // absent fields stay null (never fabricated).
  const statusEvidence = status?.evidenceCoverage ?? status?.macro?.evidenceCoverage ?? status?.evidence ?? null
  const forecastEvidence = forecasts.find(f => f && (f.evidenceCoverage || f.evidenceMode)) ?? null
  const perRunCoverage = forecastEvidence?.evidenceCoverage ?? statusEvidence ?? null
  const evidenceMode = forecastEvidence?.evidenceMode ?? status?.evidenceMode ?? status?.macro?.evidenceMode ?? null

  const tradeEventsByKey = new Map()
  const notExecutedByKey = new Map()
  for (const event of eventLog) {
    if (!event?.key) continue
    if (event.kind === 'trade' && ['open', 'close'].includes(event.action)) {
      if (!tradeEventsByKey.has(event.key)) tradeEventsByKey.set(event.key, event)
    }
    if (event.kind === 'decision' && event.action === 'not_executed' && !notExecutedByKey.has(event.key)) notExecutedByKey.set(event.key, event)
  }
  const eventsByKey = new Map()
  for (const event of eventLog) {
    if (!event?.key) continue
    const list = eventsByKey.get(event.key) ?? []
    if (list.length < 8) list.push(event)
    eventsByKey.set(event.key, list)
  }
  const ordersByKey = new Map()
  for (const order of orders) {
    if (!order?.key) continue
    if (!ordersByKey.has(order.key)) ordersByKey.set(order.key, order)
  }
  const cooldownByKey = new Map(cooldowns.map(row => [row.key, { active: true, ...row, remainingMs: Math.max(0, Number(row.until) - now) }]))
  const memoryByKey = new Map()
  for (const row of memoryRows) {
    const list = memoryByKey.get(row.instrument) ?? []
    list.push(row)
    memoryByKey.set(row.instrument, list)
  }
  const notesByKey = new Map()
  for (const note of (notesResult.notes ?? [])) {
    const keys = new Set([note.symbol, ...(note.assets ?? [])].filter(Boolean).map(stripUsdt))
    for (const key of keys) {
      const list = notesByKey.get(key) ?? []
      list.push(note)
      notesByKey.set(key, list)
    }
  }

  const snapshotTs = numOrNull(snapshot?.ts)
  const ageMs = snapshotTs ? Math.max(0, now - snapshotTs) : null
  const stats = snapshot?.stats ?? null
  const equity = numOrNull(stats?.equity) ?? numOrNull(paperState.equity) ?? 0
  const core = snapshot?.core ?? null
  const riskAssess = snapshot?.risk ?? null
  const worldScore = numOrNull(snapshot?.market?.world)
  const worldScale = numOrNull(core?.worldScale) ?? (worldScore == null ? null : strategicScale(worldScore).scale)
  const flowRaw = snapshot?.market?.flow ?? null
  const flow = flowRaw && typeof flowRaw === 'object' ? {
    score: numOrNull(flowRaw.score), breadth: numOrNull(flowRaw.breadth), side: flowRaw.side ?? null,
    sniperRisk: flowRaw.sniperRisk ?? null, label: flowRaw.label ?? null,
  } : null
  let sessionClock = null
  try { const s = sessionInfo('us', new Date(now)); sessionClock = { market: s.market, phase: s.phase, localTime: s.localTime, riskMult: numOrNull(s.riskMult), thresholdMult: numOrNull(s.thresholdMult), netMult: numOrNull(s.netMult) } } catch { /* optional */ }

  let reportCoverage = null
  try {
    const c = report?.evidenceCoverage ?? report?.data?.evidenceCoverage ?? report?.coverage?.evidence ?? null
    if (c && typeof c === 'object') reportCoverage = c
  } catch { reportCoverage = null }
  const effectiveCoverage = reportCoverage ?? (perRunCoverage && typeof perRunCoverage === 'object' ? perRunCoverage : null)
  const evidence = {
    available: effectiveCoverage != null,
    source: reportCoverage != null ? 'model_report' : (effectiveCoverage != null ? 'per_run_forecast_or_status' : 'model_report_contract_only'),
    featureGroups: featureContract?.groups ?? null,
    evidenceDim: featureContract?.evidenceDim ?? null,
    allEvidence: Boolean(featureContract?.allEvidence),
    inputDim: featureContract?.inputDim ?? null,
    coverage: effectiveCoverage,
    evidenceMode: evidenceMode ?? null,
    coverageNote: reportCoverage != null
      ? '来自模型 report 的 evidence coverage 摘要；逐样本/逐特征值不在 D-01 运行时暴露。'
      : effectiveCoverage != null
        ? `来自本轮 live 预测/状态的 evidence 覆盖摘要（evidenceMode=${evidenceMode ?? effectiveCoverage?.evidenceMode ?? '—'}）；逐样本/逐特征值不在 D-01 运行时暴露，不伪造。`
        : 'D-01 状态未持久化逐样本 evidence 覆盖（train/val/test tail/sparse 数值不在 trace 可读范围）；仅展示契约组维度/evidenceDim/report 可得摘要，不伪造覆盖数值。',
    note: 'Evidence Fabric 特征由训练/推理侧构造；trace 只展示契约组维度与可得摘要，不展示全量特征向量、不展示 attention 权重。',
  }

  const frozenBy = snapshot?.frozenBy ?? null
  const blockReasonsFor = item => {
    const out = []
    if (snapshot?.frozen) out.push({ code: 'risk_frozen', reason: `风控/大脑冻结（${frozenBy ?? 'risk'}），暂停新开仓` })
    if (core?.worldBlock) out.push({ code: 'world_block', reason: `世界模型闸门阻止开新仓（worldScore=${fmt(worldScore)}）` })
    if (core?.portfolio?.block) out.push({ code: 'portfolio_block', reason: `组合风险：${(core.portfolio.reasons ?? []).join('；') || '总敞口/持仓限制'}` })
    if (riskAssess && riskAssess.group === 'negative' && ['stop', 'freeze', 'derisk'].includes(riskAssess.action)) out.push({ code: 'risk_frozen', reason: `风险监控：${riskAssess.summary ?? riskAssess.action}` })
    if (item?.dataQuality && item.dataQuality !== 'live') out.push({ code: 'data_degraded', reason: `行情数据降级（${item.dataQuality}）` })
    if (snapshot?.recovery?.blocked) out.push({ code: 'order_pending', reason: '订单待回放（recovery blocked）' })
    return out
  }

  return {
    now, config: cfg, controlCfg, controlMode, mode, label, session, paperState, positions,
    positionsCount: Object.keys(positions).length, sessionTrades, sessionOpens, maxTrades,
    eventLog, orders, ordersByKey, cooldowns, cooldownByKey, eventsByKey, tradeEventsByKey, notExecutedByKey,
    worldEventRows, memoryByKey, notesByKey, notesTotal: numOrNull(notesResult.total) ?? 0, experiences, evidence,
    deploy, report, yx, status, statusMacro, modelInfo, attention, forecastByKey, coveredSet,
    snapshotTs, ageMs, stale: !snapshotTs || ageMs > 180000,
    stats, equity, core, riskAssess, worldScore, worldScale, flow, sessionClock,
    frozen: Boolean(snapshot?.frozen), frozenBy, blockReasonsFor, errors,
  }
}

// ---------------------------------------------------------------------------
// Per-instrument trace
// ---------------------------------------------------------------------------
function eventMatchesAsset(asset, key) {
  const a = stripUsdt(asset)
  const k = stripUsdt(key)
  return Boolean(a && k && (a === k || a === String(key).toUpperCase() || k === String(asset).toUpperCase()))
}

function memoryView(rows, regime) {
  if (!Array.isArray(rows) || !rows.length) return { available: false, note: 'memory_core 无该标的记录' }
  const exact = rows.find(row => row.regime === regime && regime)
  const wildcard = rows.find(row => row.regime === '*' || row.regime == null)
  const row = exact ?? wildcard ?? rows[0]
  return {
    available: true,
    regime: row.regime ?? null,
    exact: Boolean(exact),
    samples: numOrNull(row.samples),
    winRate: numOrNull(row.win_rate),
    expectancy: numOrNull(row.expectancy),
    quality: row.quality ?? 'unknown',
    constraints: parseJson(row.constraints, []) ?? [],
    updatedAt: numOrNull(row.updated_at),
    note: '来自 memory_core（历史决策/成交聚合）；exact=false 表示用 * 通配/其他 regime 行。',
  }
}

function classicView(item, ctrl) {
  const signal = item.signal ?? {}
  if (item.fastPath === true) return null
  const th = numOrNull(ctrl?.entryThreshold) ?? numOrNull(signal.threshold) ?? 0.24
  const net = numOrNull(ctrl?.classicNet) ?? numOrNull(signal.baseNet)
  const direction = ctrl?.classicDirection ?? (net == null ? null : net >= th ? 'long' : net <= -th ? 'short' : 'flat')
  const conviction = numOrNull(ctrl?.classicConviction) ?? (net == null ? null : Math.abs(net))
  const rows = Array.isArray(signal.contributions) ? signal.contributions : []
  const classicRows = rows.filter(row => row && row.id !== 'yuanshi' && row.family !== 'model')
  const topContributions = [...classicRows]
    .sort((a, b) => Math.abs(Number(b.score ?? 0)) - Math.abs(Number(a.score ?? 0)))
    .slice(0, 3)
    .map(row => ({
      id: row.id ?? null,
      family: row.family ?? null,
      direction: numOrNull(row.direction),
      side: row.direction > 0 ? 'long' : row.direction < 0 ? 'short' : null,
      score: round(row.score, 4),
      weight: round(row.weight, 4),
      strength: round(row.strength, 4),
      reason: row.reason ? truncate(row.reason, 80) : null,
    }))
  return {
    direction: direction ?? 'flat',
    conviction: round(conviction, 4),
    net: round(net, 4),
    threshold: round(th, 4),
    regime: item.regime?.id ?? null,
    topContributions,
    contributionsCount: classicRows.length,
  }
}

function buildModelView({ item, ctrl, forecast, ctx, inputsClassic }) {
  const signal = item.signal ?? {}
  const yx = item.yuanxi ?? null
  const covered = yx?.covered === true || ctx.coveredSet.has(item.key) || Boolean(forecast && yx)
  const valid = yx ? yx.valid === true : (signal.engine === 'yuanxi' && signal.direction !== 'flat')
  const engineModel = signal.engine === 'yuanxi'
  const rawForecast = signal.forecast && typeof signal.forecast === 'object' ? signal.forecast : null
  const probUp = numOrNull(forecast?.up ?? forecast?.probUp ?? forecast?.prob_up ?? rawForecast?.probUp ?? rawForecast?.up)
  let probDown = numOrNull(forecast?.down ?? forecast?.probDown ?? forecast?.prob_down ?? rawForecast?.probDown ?? rawForecast?.down)
  if (probDown == null && probUp != null && (forecast?.up !== undefined || rawForecast?.up !== undefined)) probDown = round(1 - probUp, 6)
  const probFlat = numOrNull(forecast?.probFlat ?? forecast?.prob_flat ?? rawForecast?.probFlat ?? rawForecast?.flat)
  const probSource = probFlat != null ? 'trinary' : (probUp != null || probDown != null ? 'binary_up_down' : null)
  const confidence = numOrNull(forecast?.confidence ?? signal.confidence ?? rawForecast?.confidence)
  const modelThreshold = numOrNull(forecast?.threshold ?? ctx.modelInfo.threshold)
  const highConf = forecast?.highConf != null ? forecast.highConf === true : (confidence != null && modelThreshold != null ? confidence >= modelThreshold : null)
  const direction = forecast?.direction ?? ctrl?.modelDirection ?? (valid ? (engineModel ? signal.direction : null) : null) ?? (covered ? 'flat' : null)
  const conviction = numOrNull(ctrl?.modelConviction)
    ?? numOrNull(forecast?.conviction)
    ?? (engineModel ? numOrNull(signal.conviction) : null)
  const modelNet = numOrNull(ctrl?.modelSigned)
    ?? numOrNull(signal.modelNet)
    ?? (valid && ['long', 'short'].includes(direction) && confidence != null ? round((direction === 'long' ? 1 : -1) * 2 * confidence, 4) : null)
  const size = numOrNull(forecast?.size) ?? numOrNull(yx?.size) ?? numOrNull(signal.modelSize)
  const net = numOrNull(forecast?.net) ?? numOrNull(signal.modelNet) ?? (engineModel && valid ? numOrNull(signal.net) : null)
  const stale = covered && !valid
  const staleReason = stale ? (forecast?.reason ?? yx?.reason ?? null) : null
  const version = yx?.modelVersion ?? forecast?.modelVersion ?? forecast?.version ?? signal.modelVersion ?? (valid ? ctx.modelInfo.activeVersion : null) ?? null
  const predictionId = forecast?.predictionId ?? signal.predictionId ?? null
  const entryMs = numOrNull(forecast?.entryMs) ?? numOrNull(signal.entryMs) ?? numOrNull(ctx.statusMacro?.slot) ?? null
  const validUntilMs = numOrNull(forecast?.validUntilMs) ?? numOrNull(signal.validUntilMs) ?? null
  return {
    present: Boolean(covered || valid || forecast || version),
    valid: Boolean(valid),
    covered: Boolean(covered),
    version: version ? String(version) : null,
    family: ctx.modelInfo.family,
    predictionId: predictionId ? String(predictionId) : null,
    direction: covered ? (direction ?? 'flat') : null,
    conviction: round(conviction, 4),
    net: round(net, 4),
    size: round(size, 6),
    modelNet: round(modelNet, 4),
    confidence: round(confidence, 4),
    threshold: round(modelThreshold, 4),
    highConf,
    probUp: round(probUp, 6),
    probDown: round(probDown, 6),
    probFlat: round(probFlat, 6),
    probSource,
    entryMs,
    validUntilMs,
    stale,
    staleReason,
    attention: ctx.attention,
    attribution: 'model_output_only',
    note: ctx.modelInfo.family === 'fullmarket_v3'
      ? 'v3 全证据模型输出（含 same-entry attention，权重未导出）；本页展示模型输出与输入摘要。'
      : '模型输出+输入摘要（macro/v2 只有 up/down 二分类，无 attention 权重）；本页不展示生成式推理或注意力权重。',
  }
}

function arbitrationSummary({ ctrl, signal, ctx, model }) {
  if (!ctrl) {
    if (signal.engine === 'yuanxi') return '旧 primary：covered 由模型执行（legacy，无协同仲裁字段）'
    if (ctx.coveredSet.has(signal.key)) return '旧经典/回退执行（legacy，无协同仲裁字段）'
    return '旧语义：非 covered 走经典执行（legacy）'
  }
  const parts = []
  const label = CONTROL_LABELS[ctrl.mode]?.zh ?? ctrl.mode
  parts.push(label)
  const driverText = ctrl.driver === 'model' ? '模型驱动' : ctrl.driver === 'classic' ? '经典驱动' : '空仓观望'
  parts.push(driverText)
  if (ctrl.agree === 'agree') parts.push(`同向一致，加成 ×${fmt(ctrl.riskMultiplier ?? 1)}`)
  else if (ctrl.agree === 'lead') parts.push(`经典无信号，模型领跑 ×${fmt(ctrl.riskMultiplier ?? 1)}`)
  if (ctrl.conflict === 'strong') {
    const actionText = { flat: '空仓观望', reduce: '减仓保留', model: '模型覆盖', classic: '经典覆盖' }[ctrl.conflictAction] ?? ctrl.conflictAction ?? 'flat'
    parts.push(`强反向冲突 → ${actionText}${ctrl.conflictAction === 'reduce' ? `（风险×${fmt(ctrl.conflictSize ?? ctx.controlCfg.conflictSize)}）` : ''}`)
  } else if (ctrl.conflict === 'weak') parts.push('弱反向信号（忽略/辅助策略处理）')
  else if (ctrl.conflict === 'below_threshold') parts.push(`融合分 ${fmt(ctrl.score, 4)} 低于阈值 ${fmt(ctx.controlCfg.blendThreshold ?? 0.24)}`)
  else if (ctrl.conflict === 'aux_unavailable') parts.push('辅助侧缺失/弱 → 按 auxPolicy 处理')
  if (ctrl.fallback === 'classic') parts.push('模型无效 → 回退经典')
  else if (ctrl.fallback === 'flat') parts.push('模型无效 → 空仓(stalePolicy)')
  else if (ctrl.fallback === 'stale') parts.push('模型无效 → 空仓(stalePolicy)')
  if (ctrl.vetoed) parts.push('LLM veto → 空仓')
  return parts.join('；')
}

function buildArbitration({ ctrl, signal, ctx, model, inputsClassic }) {
  if (ctrl) {
    const classic = {
      direction: ctrl.classicDirection ?? inputsClassic?.direction ?? null,
      conviction: round(ctrl.classicConviction, 4),
      net: round(ctrl.classicNet, 4),
      threshold: round(ctrl.entryThreshold ?? inputsClassic?.threshold, 4),
    }
    return {
      mode: ctrl.mode,
      legacy: false,
      engine: ctrl.engine ?? null,
      driver: ctrl.driver ?? 'flat',
      classic,
      model: { direction: ctrl.modelDirection ?? null, conviction: round(ctrl.modelConviction, 4), signed: round(ctrl.modelSigned, 4), modelNet: model.modelNet ?? null },
      agree: ctrl.agree ?? null,
      conflict: ctrl.conflict ?? 'none',
      conflictAction: ctrl.conflictAction ?? null,
      agreeBoost: round(ctx.controlCfg.agreeBoost, 4),
      conflictSize: round(ctx.controlCfg.conflictSize, 4),
      classicVetoConviction: round(ctx.controlCfg.classicVetoConviction, 4),
      modelVetoConfidence: round(ctx.controlCfg.modelVetoConfidence, 4),
      riskMultiplier: round(ctrl.riskMultiplier ?? 1, 4),
      effectiveSize: round(ctrl.effectiveSize, 6),
      score: round(ctrl.score, 4),
      weights: ctrl.weights ?? null,
      fallback: ctrl.fallback ?? null,
      modelLead: ctrl.modelLead === true,
      vetoed: Boolean(ctrl.vetoed),
      llmAdjust: signal.llmAdjust ?? null,
      llmAdjustIgnored: signal.llmAdjustIgnored ?? null,
      summary: arbitrationSummary({ ctrl, signal, ctx, model }),
    }
  }
  // Legacy (no control mode): derive only what the old semantics actually say;
  // conflict/boost fields stay null — never invent arbitration numbers.
  const legacyDriver = signal.engine === 'yuanxi' ? (signal.direction === 'flat' ? 'flat' : 'model') : (signal.direction === 'flat' ? 'flat' : 'classic')
  return {
    mode: 'legacy',
    legacy: true,
    engine: signal.engine ?? 'classic',
    driver: legacyDriver,
    classic: inputsClassic ? { direction: inputsClassic.direction, conviction: inputsClassic.conviction, net: inputsClassic.net, threshold: inputsClassic.threshold } : null,
    model: { direction: model.direction ?? null, conviction: model.conviction ?? null, signed: model.modelNet ?? null, modelNet: model.modelNet ?? null },
    agree: null,
    conflict: null,
    conflictAction: null,
    agreeBoost: null,
    conflictSize: null,
    classicVetoConviction: null,
    modelVetoConfidence: null,
    riskMultiplier: 1,
    effectiveSize: model.size ?? null,
    fallback: null,
    modelLead: false,
    vetoed: Boolean(signal.vetoed),
    llmAdjust: signal.llmAdjust ?? null,
    llmAdjustIgnored: signal.llmAdjustIgnored ?? null,
    summary: arbitrationSummary({ ctrl: null, signal, ctx, model }),
  }
}

function orderViewOf(order) {
  if (!order) return null
  const fills = Array.isArray(order.fills) ? order.fills.slice(0, 3).map(f => ({ qty: numOrNull(f.qty), price: numOrNull(f.price), fee: numOrNull(f.fee), currency: f.currency ?? null })) : null
  let fee = null
  if (Array.isArray(order.fills) && order.fills.length && order.fills.every(f => Number.isFinite(Number(f.fee)))) fee = round(order.fills.reduce((sum, f) => sum + Number(f.fee), 0), 6)
  let slippageBps = null
  if (numOrNull(order.avgPrice) != null && numOrNull(order.price) != null && Number(order.price) > 0) {
    const dir = order.side === 'BUY' ? 1 : -1
    slippageBps = round(dir * ((Number(order.avgPrice) - Number(order.price)) / Number(order.price)) * 10000, 2)
  }
  return {
    clientOrderId: order.clientOrderId ?? null,
    status: order.status ?? null,
    side: order.side ?? null,
    qty: numOrNull(order.qty),
    filledQty: numOrNull(order.filledQty),
    avgPrice: numOrNull(order.avgPrice),
    price: numOrNull(order.price),
    fees: order.fees && typeof order.fees === 'object' ? { takerBps: numOrNull(order.fees.takerBps), slippageBps: numOrNull(order.fees.slippageBps) } : null,
    fee,
    feeKind: order.feeKind ?? null,
    slippageBps,
    deviationUsd: numOrNull(order.executionDeviationUsd),
    error: order.error ? truncate(order.error, 160) : null,
    reason: order.reason ?? null,
    reduceOnly: order.reduceOnly === true,
    venue: order.venue ?? null,
    updatedAt: numOrNull(order.updatedAt),
    createdAt: numOrNull(order.createdAt),
    fills,
    history: Array.isArray(order.history) ? order.history.slice(-3).map(h => ({ at: h.at ?? null, status: h.status ?? null })) : null,
  }
}

function positionView(position, { key, context, ctx }) {
  if (!position) return null
  const mark = numOrNull(context?.marks?.get?.(key)) ?? numOrNull(position.lastPrice) ?? numOrNull(position.entry)
  const sign = position.side === 'long' ? 1 : -1
  const computedPnl = mark != null && position.entry != null && position.qty != null
    ? (mark - Number(position.entry)) * Number(position.qty) * sign + (Number(position.accruedFunding) || 0)
    : null
  const openedAt = numOrNull(position.openedAt)
  return {
    side: position.side ?? null,
    qty: numOrNull(position.qty),
    entry: numOrNull(position.entry),
    lastPrice: mark,
    mark,
    unrealised: round(position.unrealised ?? computedPnl, 2),
    pnl: round(position.unrealised ?? computedPnl, 2),
    notional: numOrNull(position.notional),
    margin: numOrNull(position.margin),
    leverage: numOrNull(position.leverage),
    stop: numOrNull(position.stop),
    target1: numOrNull(position.target1),
    target2: numOrNull(position.target2),
    openedAt,
    inherited: Boolean(ctx.session?.startedAt && openedAt != null && openedAt < Number(ctx.session.startedAt)),
    riskBudget: numOrNull(position.riskBudget),
    cappedBy: position.cappedBy ?? null,
    planExplain: position.planExplain ?? null,
    bias: numOrNull(position.bias),
    planSource: position.planSource ?? null,
    regime: position.regime ?? null,
  }
}

function deriveOutcome({ item, ctrl, forecast, yx, position, newPosition, lastTrade, latestOrder, cooldown, session, ctx, now, plan, model, classic }) {
  const signal = item.signal ?? {}
  const key = item.key
  const label = item.label ?? key
  const dir = signal.direction
  const conv = numOrNull(signal.conviction) ?? 0
  const threshold = numOrNull(signal.threshold) ?? numOrNull(ctrl?.entryThreshold) ?? 0.24
  const qualified = (dir === 'long' || dir === 'short') && conv >= threshold && Boolean(plan)
  const running = session?.status === 'running'
  const sideText = side => side === 'long' ? '多' : side === 'short' ? '空' : '—'
  const entryReason = () => {
    const bits = [`${dir === 'long' ? '做多' : '做空'} ${label}：最终 conviction ${fmt(conv)} ≥ 阈值 ${fmt(threshold)}`]
    if (ctrl) {
      if (ctrl.driver === 'classic') bits.push(`经典驱动（net ${fmt(ctrl.classicNet)}）`)
      else bits.push(`模型驱动（${model.version ?? '模型'}）`)
      if (ctrl.agree === 'agree') bits.push(`经典同向加成 ×${fmt(ctrl.riskMultiplier)}`)
      if (ctrl.fallback === 'classic') bits.push('模型无效 → 经典回退')
      if (ctrl.agree === 'lead') bits.push('经典无信号 → 模型领跑（modelLeadOnClassicFlat）')
    } else if (signal.engine === 'yuanxi') bits.push('legacy primary：模型执行')
    else bits.push('经典执行')
    return bits.join('；')
  }
  const holdReason = () => {
    const side = position?.side ?? 'long'
    const bits = [`已有${sideText(side)}持仓（${fmt(position?.qty, 4)} @ ${fmt(position?.entry)}），继续持有；止损 ${fmt(position?.stop)} / 目标 ${fmt(position?.target1)}`]
    if (signal.direction === 'flat' && ctrl) bits.push(`本轮仲裁 driver=${ctrl.driver}${ctrl.conflict && ctrl.conflict !== 'none' ? `，conflict=${ctrl.conflict}` : ''}；不新开，由止损/目标/模型退出规则管理`)
    else if (signal.direction !== position?.side) bits.push(`信号方向=${signal.direction ?? '—'}；未触发退出阈值，继续持有`)
    return bits.join('；')
  }
  if (position) {
    if (newPosition) return { action: 'open', reasonCode: 'entry', reason: entryReason(), orderStatus: latestOrder?.status === 'filled' || lastTrade?.action === 'open' ? 'filled' : 'filled' }
    return { action: 'hold', reasonCode: 'position_open', reason: holdReason(), orderStatus: latestOrder ? (['filled'].includes(latestOrder.status) ? 'filled' : ['rejected', 'canceled', 'expired', 'unknown'].includes(latestOrder.status) ? 'rejected' : 'pending') : 'none' }
  }
  if (lastTrade && lastTrade.action === 'close' && (now - Number(lastTrade.ts ?? 0) <= 30 * 60_000)) {
    const code = closeReasonCode(lastTrade.reason)
    const pnlText = numOrNull(lastTrade.pnl) != null ? `，已实现 ${fmt(lastTrade.pnl)} U` : ''
    return { action: 'close', reasonCode: code, reason: `${closeReasonText(lastTrade.reason)}：${label} ${sideText(lastTrade.side)} ${fmt(lastTrade.qty, 4)} @ ${fmt(lastTrade.price)}${pnlText}（${lastTrade.reason ?? 'close'}）`, orderStatus: 'filled' }
  }
  if (latestOrder && !['filled', 'rejected', 'canceled', 'expired'].includes(latestOrder.status)) {
    return { action: 'waiting', reasonCode: 'order_pending', reason: `订单 ${latestOrder.status} 待成交/待回报（${latestOrder.clientOrderId ?? '—'} ${latestOrder.side ?? ''} ${fmt(latestOrder.qty, 4)} @ ${fmt(latestOrder.price)}）；成交后下一 tick 更新`, orderStatus: 'pending' }
  }
  if (latestOrder && ['rejected', 'canceled', 'expired', 'unknown'].includes(latestOrder.status) && (latestOrder.error || latestOrder.status === 'rejected')) {
    return { action: 'rejected', reasonCode: 'order_rejected', reason: `订单 ${latestOrder.status}：${latestOrder.error ?? '被拒绝'}（${latestOrder.clientOrderId ?? '—'}）`, orderStatus: 'rejected' }
  }
  if (cooldown) {
    const secs = Math.max(0, Math.ceil((cooldown.remainingMs ?? 0) / 1000))
    return { action: 'cooldown', reasonCode: 'cooldown', reason: `拒单冷却中（剩余 ${secs}s）：${cooldown.error ?? '上一次开仓被拒绝'}`, orderStatus: 'none' }
  }
  if (!running) {
    return { action: 'waiting', reasonCode: 'session_not_running', reason: `会话未运行（${session?.status ?? 'idle'}），不新开仓；当前只展示最近判定`, orderStatus: 'none' }
  }
  const blocks = ctx.blockReasonsFor(item)
  if (blocks.length) {
    return { action: 'blocked', reasonCode: blocks[0].code, reason: blocks.map(b => b.reason).join('；'), orderStatus: latestOrder?.status === 'rejected' ? 'rejected' : 'none' }
  }
  const forecastOutcome = () => {
    if (!(yx?.covered === true)) return null
    const reason = forecast?.reason ?? yx?.reason ?? null
    const confTxt = `confidence ${fmt(forecast?.confidence)} / threshold ${fmt(forecast?.threshold ?? ctx.modelInfo.threshold)}`
    if (reason === 'low_confidence' || reason === 'lowConf') return { action: 'skip', reasonCode: 'low_confidence', reason: `模型低置信（${confTxt}），不交易${ctrl?.fallback === 'classic' ? '；本模式已回退经典评估' : ''}`, orderStatus: 'none' }
    if (reason === 'expired') return { action: 'skip', reasonCode: 'model_expired', reason: `模型预测已过期（validUntilMs=${forecast?.validUntilMs ?? '—'}），不交易`, orderStatus: 'none' }
    if (reason === 'version_mismatch') return { action: 'skip', reasonCode: 'version_mismatch', reason: `live 预测版本与当前 active 版本不一致（${forecast?.modelVersion ?? '—'}），不交易`, orderStatus: 'none' }
    if (reason === 'awaiting_live' || reason === 'upcoming') return { action: 'waiting', reasonCode: 'awaiting_live', reason: `等待 live 预测落地（slot ${ctx.statusMacro?.slot ?? '—'}）；当前无有效信号`, orderStatus: 'none' }
    if (reason === 'no_forecast') return { action: 'waiting', reasonCode: 'no_forecast', reason: '该 covered 标的暂无模型预测行（no_forecast），等待下一轮推理', orderStatus: 'none' }
    if (['deploy_inactive', 'unsupported', 'model_inactive'].includes(reason)) return { action: 'blocked', reasonCode: 'model_unavailable', reason: `模型不可用（${reason}）`, orderStatus: 'none' }
    if (reason) return { action: 'skip', reasonCode: 'model_unavailable', reason: `模型无有效信号（${reason}）`, orderStatus: 'none' }
    return { action: 'skip', reasonCode: 'model_unavailable', reason: 'covered 但无有效模型信号（stale/lowConf），按规则不交易', orderStatus: 'none' }
  }

  if (!qualified) {
    if (ctrl) {
      const thTxt = ctrl.entryThreshold ?? threshold
      if (ctrl.conflict === 'below_threshold') return { action: 'skip', reasonCode: 'blend_below_threshold', reason: `blend 融合分 ${fmt(ctrl.score, 4)} 的绝对值 < 阈值 ${fmt(ctx.controlCfg.blendThreshold ?? 0.24)}；空仓观望（冲突被权重压平）`, orderStatus: 'none' }
      if (ctrl.conflict === 'strong' && ctrl.driver === 'flat') return { action: 'skip', reasonCode: 'conflict_flat', reason: `强反向冲突，conflictAction=${ctrl.conflictAction ?? 'flat'} → 空仓观望（模型 ${ctrl.modelDirection ?? '—'} / 经典 ${ctrl.classicDirection ?? '—'}）`, orderStatus: 'none' }
      if (ctrl.conflict === 'weak' && ctrl.driver === 'flat') return { action: 'skip', reasonCode: 'conflict_flat', reason: `弱反向 + auxPolicy=${ctx.controlCfg.auxPolicy ?? 'ignore'} → 空仓观望（模型 ${ctrl.modelDirection ?? '—'} / 经典 ${ctrl.classicDirection ?? '—'}）`, orderStatus: 'none' }
      if (ctrl.conflict === 'aux_unavailable' && ctrl.driver === 'flat') return { action: 'skip', reasonCode: 'conflict_flat', reason: '经典/辅助侧无信号且 auxPolicy=veto → 空仓观望', orderStatus: 'none' }
      if (ctrl.conflict === 'veto') return { action: 'skip', reasonCode: 'conflict_flat', reason: 'LLM overlay veto → 空仓观望', orderStatus: 'none' }
      if (ctrl.mode === 'blend') {
        if (model.valid && model.direction === 'flat' && (classic?.direction === 'flat' || !classic)) return { action: 'skip', reasonCode: 'model_flat', reason: '模型输出 flat + 经典无方向；blend 空仓观望', orderStatus: 'none' }
        if ((ctrl.conflict === 'aux_unavailable' || ctrl.conflict === 'strong') && ctrl.engine === 'yuanxi') return { action: 'skip', reasonCode: 'conflict_flat', reason: `blend 冲突/融合结果无方向（score ${fmt(ctrl.score, 4)}，阈值 ${fmt(ctx.controlCfg.blendThreshold ?? 0.24)}）`, orderStatus: 'none' }
      }
      if (model.valid && model.direction === 'flat' && ctrl.driver === 'flat') return { action: 'skip', reasonCode: 'model_flat', reason: `模型输出 flat（${model.version ?? '—'}）；${ctrl.mode} 空仓观望`, orderStatus: 'none' }
      if (ctrl.mode === 'classic_primary_model_aux' && ctrl.engine === 'classic' && classic?.direction === 'flat') {
        return { action: 'skip', reasonCode: 'classic_flat', reason: `经典无入场信号（net ${fmt(classic?.net)} / 阈值 ${fmt(classic?.threshold ?? thTxt)}）；modelLeadOnClassicFlat=false → 模型不领跑`, orderStatus: 'none' }
      }
      if (ctrl.mode === 'classic_only' || ctrl.mode === 'shadow_model' || (ctrl.driver === 'classic' && classic?.direction === 'flat')) {
        return { action: 'watch', reasonCode: 'below_threshold', reason: `经典净分 ${fmt(classic?.net ?? signal.baseNet)} / conviction ${fmt(classic?.conviction ?? conv)} 未达入场阈值 ${fmt(classic?.threshold ?? threshold)}，观望`, orderStatus: 'none' }
      }
      if (ctrl.engine === 'classic' || ctrl.driver === 'flat') {
        const fo = (yx?.covered === true && yx?.valid !== true) ? forecastOutcome() : null
        if (fo && ['low_confidence', 'model_expired', 'version_mismatch', 'awaiting_live', 'no_forecast', 'model_unavailable'].includes(fo.reasonCode) && !(ctrl.fallback === 'classic' && classic?.direction === 'flat')) {
          // model is the reason there is no entry (model-driven / fallback flat / stale)
          if (ctrl.mode === 'model_primary' || ctrl.mode === 'model_primary_classic_aux' || ctrl.mode === 'model_only' || ctrl.mode === 'shadow_classic') return fo
        }
        const fo2 = (yx?.covered === true && yx?.valid !== true && ctrl.driver === 'flat') ? forecastOutcome() : null
        if (fo2 && ctrl.driver === 'flat') return fo2
        return { action: 'watch', reasonCode: 'below_threshold', reason: `经典净分 ${fmt(classic?.net ?? signal.baseNet)} 未达阈值 ${fmt(classic?.threshold ?? threshold)}，观望`, orderStatus: 'none' }
      }
    }
    const fo = forecastOutcome()
    if (fo) return fo
    if (signal.engine === 'classic' || classic?.direction === 'flat') return { action: 'watch', reasonCode: 'below_threshold', reason: `经典净分 ${fmt(classic?.net ?? signal.baseNet)} / 阈值 ${fmt(classic?.threshold ?? threshold)} 未达入场门槛，观望`, orderStatus: 'none' }
    return { action: 'watch', reasonCode: 'below_threshold', reason: `最终 conviction ${fmt(conv)} < 阈值 ${fmt(threshold)}，继续观察`, orderStatus: 'none' }
  }

  // Qualified entry (no position, running, not blocked). If the tick decided
  // not to execute it, the decision log says why; otherwise the book should
  // have it — a missing position is reported honestly instead of claimed as open.
  const notExec = ctx.notExecutedByKey.get(key)
  if (notExec && now - Number(notExec.ts ?? 0) <= 15 * 60_000) {
    return { action: 'blocked', reasonCode: 'not_executed', reason: `信号达标但本轮未成交：${truncate(notExec.reason ?? '见执行日志', 180)}`, orderStatus: latestOrder?.status === 'rejected' ? 'rejected' : 'none' }
  }
  return {
    action: 'blocked',
    reasonCode: 'not_opened',
    reason: `信号达标（${dir === 'long' ? '做多' : '做空'} conviction ${fmt(conv)} ≥ ${fmt(threshold)}）但账本无持仓、无成交/订单记录；可能受最小手数/敞口/仓位上限/待回放等限制，具体见执行日志`,
    orderStatus: latestOrder?.status === 'rejected' ? 'rejected' : 'none',
  }
}

function buildTrace(item, ctx, { now, compact = false } = {}) {
  const key = item.key
  const label = item.label ?? key
  const signal = item.signal ?? {}
  const ctrl = item.control && typeof item.control === 'object' ? item.control : null
  const yx = item.yuanxi ?? null
  const forecast = ctx.forecastByKey.get(key) ?? null
  const position = ctx.positions[key] ?? null
  const lastTradeEvent = ctx.tradeEventsByKey.get(key) ?? null
  const lastTrade = lastTradeEvent ? {
    ts: numOrNull(lastTradeEvent.ts), action: lastTradeEvent.action ?? null, side: lastTradeEvent.side ?? null,
    qty: numOrNull(lastTradeEvent.qty), price: numOrNull(lastTradeEvent.price ?? lastTradeEvent.exit),
    pnl: numOrNull(lastTradeEvent.pnl), fee: numOrNull(lastTradeEvent.fee), reason: lastTradeEvent.reason ?? null,
    status: lastTradeEvent.status ?? null,
  } : null
  const latestOrderRaw = ctx.ordersByKey.get(key) ?? null
  const latestOrder = latestOrderRaw ? orderViewOf(latestOrderRaw) : null
  const cooldown = ctx.cooldownByKey.get(key) ?? null
  const regimeId = item.regime?.id ?? null
  const regimeLabel = regimeId ? (REGIME_LABELS[regimeId] ?? regimeId) : null
  const mark = numOrNull(item.price)
  const marks = new Map([[key, mark]])
  const posView = positionView(position, { key, context: { marks }, ctx })
  const openedAt = numOrNull(position?.openedAt)
  const lastOpenEvent = lastTrade?.action === 'open' ? lastTrade : null
  const newPosition = Boolean(position && (
    (openedAt != null && ctx.snapshotTs != null && openedAt >= ctx.snapshotTs - 15_000 && openedAt <= now + 5_000)
    || (lastOpenEvent && ctx.snapshotTs != null && lastOpenEvent.ts >= ctx.snapshotTs - 15_000 && lastOpenEvent.ts <= now + 5_000 && openedAt != null && Math.abs(openedAt - lastOpenEvent.ts) <= 60_000)
  ))
  const planRaw = item.plan && typeof item.plan === 'object' ? item.plan : null
  const plan = {
    present: Boolean(planRaw || posView),
    source: position ? 'position' : (planRaw ? 'signal-plan' : 'none'),
    direction: planRaw?.direction ?? position?.side ?? null,
    entry: numOrNull(position?.entry ?? planRaw?.entry),
    stop: numOrNull(position?.stop ?? planRaw?.stop),
    target1: numOrNull(position?.target1 ?? planRaw?.target1),
    target2: numOrNull(position?.target2 ?? planRaw?.target2),
    stopDistance: numOrNull(planRaw?.stopDistance ?? (position && position.stop != null && position.entry != null ? Math.abs(Number(position.entry) - Number(position.stop)) : null)),
    atr: numOrNull(item.features?.atr),
    leverage: numOrNull(position?.leverage ?? ctx.config?.margin?.leverage),
    planId: item.tradePlan?.planId ?? position?.planId ?? null,
    decisionId: item.tradePlan?.decisionId ?? position?.decisionId ?? null,
    planSource: position?.planSource ?? null,
    explain: position?.planExplain ?? null,
    planExplain: position?.planExplain ?? null,
    reference: Boolean(item.reference),
    note: position ? 'entry/stop/target/riskBudget/cappedBy/planExplain 来自实际持仓' : 'entry/stop/target 来自 signal.plan；riskBudget/cappedBy/planExplain 仅成交后由风险核生成（未开仓为 null，不猜）',
  }
  const inputsClassic = classicView(item, ctrl)
  const model = buildModelView({ item, ctrl, forecast, ctx, inputsClassic })
  const arbitration = buildArbitration({ ctrl, signal, ctx, model, inputsClassic })
  const outcome = deriveOutcome({ item, ctrl, forecast, yx, position, newPosition, lastTrade, latestOrder, cooldown, session: ctx.session, ctx, now, plan, model, classic: inputsClassic })
  const action = outcome.action

  // ---- inputs ----
  const ev = eventBias(key, ctx.worldEventRows)
  const base = stripUsdt(key)
  const matchedEvents = ctx.worldEventRows
    .filter(e => e.confirmed && Array.isArray(e.assets) && e.assets.some(asset => eventMatchesAsset(asset, key)))
    .slice(0, 3)
    .map(e => ({ id: e.id ?? null, title: truncate(e.title || e.action || e.actor || '', 100), layer: e.layer ?? null, direction: e.direction ?? null, probability: numOrNull(e.probability), horizon: e.horizon ?? null, confirmed: true }))
  const noteRows = ctx.notesByKey.get(base) ?? []
  const exp = ctx.memoryByKey.get(key) ?? []
  const classicThreshold = inputsClassic?.threshold ?? null
  const baseNet = numOrNull(signal.baseNet)
  const llm = {
    enabled: Boolean(ctx.config?.llm?.enabled),
    vetoed: Boolean(signal.vetoed),
    adjust: numOrNull(signal.llmAdjust),
    adjustIgnored: numOrNull(signal.llmAdjustIgnored),
  }
  const inputs = {
    price: mark,
    lastBar: item.lastBar ? {
      ts: numOrNull(item.lastBar.ts), open: numOrNull(item.lastBar.open), high: numOrNull(item.lastBar.high),
      low: numOrNull(item.lastBar.low), close: numOrNull(item.lastBar.close), volume: numOrNull(item.lastBar.volume),
    } : null,
    barsQuality: item.dataQuality ?? null,
    market: {
      regime: regimeId, regimeLabel,
      worldScore: ctx.worldScore, worldScale: ctx.worldScale, worldBlock: Boolean(ctx.core?.worldBlock),
      session: ctx.sessionClock,
      flow: ctx.flow,
      breadth: ctx.flow?.breadth ?? null,
    },
    worldEvents: { score: round(ev?.score, 4), count: ev?.count ?? 0, confirmed: ev?.confirmed ?? 0, top: matchedEvents },
    memory: memoryView(exp, regimeId),
    experiences: { total: ctx.experiences.total, recent: ctx.experiences.recent.map(r => ({ id: r.id, title: r.title, status: r.status, updatedAt: r.updatedAt })) },
    notes: { matched: noteRows.length, total: ctx.notesTotal, recent: noteRows.slice(0, 2).map(note => ({ id: note.id ?? null, ts: note.ts ?? null, text: truncate(note.text, 120), tags: (note.tags ?? []).slice(0, 4) })) },
    evidence: ctx.evidence,
    featureContract: ctx.modelInfo.featureContract,
    classic: inputsClassic,
    fastPath: Boolean(item.fastPath),
    llm,
  }

  // ---- risk ----
  const posBias = numOrNull(position?.bias)
  const riskMultiplier = round(ctrl?.riskMultiplier ?? 1, 4) ?? 1
  const cfgBias = numOrNull(ctx.config?.sizing?.bias?.[key]) ?? 1
  const effectiveBias = posBias ?? round(cfgBias * riskMultiplier, 4)
  const riskPerTradePct = numOrNull(ctx.config?.sizing?.riskPerTrade) ?? 0.01
  const portfolio = ctx.core?.portfolio ? {
    ok: ctx.core.portfolio.ok === true, block: ctx.core.portfolio.block === true,
    scale: numOrNull(ctx.core.portfolio.scale),
    notional: numOrNull(ctx.core.portfolio.notional), notionalPct: numOrNull(ctx.core.portfolio.notionalPct),
    heat: numOrNull(ctx.core.portfolio.heat), heatPct: numOrNull(ctx.core.portfolio.heatPct),
    limits: ctx.core.portfolio.limits ?? null, reasons: Array.isArray(ctx.core.portfolio.reasons) ? ctx.core.portfolio.reasons.slice(0, 6) : [],
  } : null
  const blockReasons = ctx.blockReasonsFor(item)
  const riskMonitor = ctx.riskAssess ? {
    group: ctx.riskAssess.group ?? null, level: ctx.riskAssess.level ?? null, action: ctx.riskAssess.action ?? null,
    summary: ctx.riskAssess.summary ?? null,
    triggers: (ctx.riskAssess.triggers ?? []).slice(0, 4).map(t => ({ group: t.group ?? null, id: t.id ?? null, key: t.key ?? null, value: numOrNull(t.value), threshold: numOrNull(t.threshold), action: t.action ?? null })),
  } : null
  const risk = {
    riskBudget: posView?.riskBudget ?? null,
    riskBudgetSource: posView ? 'position' : 'unavailable',
    // Only an explicitly-labelled estimate for entries: equity × riskPerTrade × effective bias.
    // Actual riskBudget is decided by paper.sizeEntry / platform risk kernel on execution.
    riskBudgetEstimate: posView ? null : round(Number(ctx.equity) * riskPerTradePct * effectiveBias, 2),
    riskPerTradePct: round(Number(riskPerTradePct) * 100, 4),
    bias: posBias,
    configBias: round(cfgBias, 4),
    riskMultiplier,
    effectiveBias: round(effectiveBias, 4),
    cappedBy: posView?.cappedBy ?? null,
    atr: numOrNull(item.features?.atr),
    leverage: numOrNull(position?.leverage ?? ctx.config?.margin?.leverage),
    portfolio,
    world: { score: ctx.worldScore, scale: ctx.worldScale, block: Boolean(ctx.core?.worldBlock), blockReasons: ctx.core?.worldBlock ? ['worldBlock'] : [] },
    frozen: ctx.frozen,
    frozenBy: ctx.frozenBy,
    sessionRisk: numOrNull(ctx.core?.sessionRisk),
    sniperRisk: ctx.core?.sniperRisk ?? null,
    riskMonitor,
    blockReasons,
    explain: posView?.planExplain ?? null,
  }

  // ---- execution ----
  const events = (ctx.eventsByKey.get(key) ?? []).slice(0, compact ? 3 : 5).map(e => ({
    ts: numOrNull(e.ts), kind: e.kind ?? null, action: e.action ?? null, status: e.status ?? null,
    side: e.side ?? null, price: numOrNull(e.price ?? e.exit), qty: numOrNull(e.qty), pnl: numOrNull(e.pnl), fee: numOrNull(e.fee),
    reason: e.reason ?? null, note: e.note ? truncate(e.note, 140) : null,
  }))
  const ordersSlice = latestOrder ? (compact ? { ...latestOrder, fills: latestOrder.fills ? latestOrder.fills.slice(0, 2) : null, history: null } : latestOrder) : null
  const execution = {
    session: {
      runId: ctx.session?.runId ?? null, status: ctx.session?.status ?? 'idle',
      startedAt: numOrNull(ctx.session?.startedAt), trades: ctx.sessionTrades, closedTrades: ctx.sessionTrades,
      opens: ctx.sessionOpens, positionsCount: ctx.positionsCount, maxTrades: ctx.maxTrades,
      goals: ctx.session?.goals ?? null, asOf: now, serverNow: now,
    },
    position: posView,
    positionSource: posView ? (posView.inherited ? 'inherited' : 'this-run') : null,
    order: ordersSlice,
    events,
    cooldown: cooldown ? { active: true, until: numOrNull(cooldown.until), remainingMs: Math.max(0, numOrNull(cooldown.remainingMs) ?? 0), ttlMs: numOrNull(cooldown.ttlMs), error: cooldown.error ?? '' } : null,
    lastTrade,
    counts: { opens: ctx.sessionOpens, trades: ctx.sessionTrades, closedTrades: ctx.sessionTrades, maxTrades: ctx.maxTrades, positionsCount: ctx.positionsCount },
    note: 'order 来自 orders.json 最近该 key 订单；events 来自 execution.json；cooldown 来自 reject-cooldowns.json；position/counts 来自当前 paper 账本 + session（manual close 后无需等 tick）',
  }

  // ---- outputs / updates ----
  const actionDirection = action === 'close' ? 'flat' : action === 'open' || action === 'hold' ? (position?.side ?? signal.direction ?? null) : (signal.direction ?? 'flat')
  const outputs = {
    action,
    direction: actionDirection ?? null,
    size: round(ctrl?.effectiveSize ?? signal.modelSize ?? model.size, 6),
    open: action === 'open',
    orderStatus: outcome.orderStatus ?? 'none',
    reasonCode: outcome.reasonCode,
    reason: outcome.reason,
  }
  let updates
  if (action === 'open') {
    updates = { derived: true, note: '本次 open 事件：新开仓；opens +1（余额/equity 变化见 orders/trades）', positionBefore: 'flat', positionAfter: position?.side ?? signal.direction ?? null, positionChanged: true, opensDelta: 1, tradesDelta: null, equityDelta: null }
  } else if (action === 'close') {
    updates = { derived: true, note: '最近平仓事件（≤30min）；trades +1（含手动平仓/自动退出；stop 后 flatten 不计）；equityDelta 为该笔已实现 pnl', positionBefore: lastTrade?.side ?? null, positionAfter: 'flat', positionChanged: true, opensDelta: null, tradesDelta: 1, equityDelta: numOrNull(lastTrade?.pnl) }
  } else if (action === 'hold') {
    updates = { derived: true, note: '持仓未变；deltas 不在无前后快照时猜测', positionBefore: position?.side ?? null, positionAfter: position?.side ?? null, positionChanged: false, opensDelta: null, tradesDelta: null, equityDelta: null }
  } else {
    updates = { derived: true, note: '未开仓/无新事件；deltas 不猜', positionBefore: position?.side ?? null, positionAfter: position?.side ?? 'flat', positionChanged: Boolean(position), opensDelta: null, tradesDelta: null, equityDelta: null }
  }

  // ---- ids / metadata ----
  const profile = forecast?.profile ?? ctx.statusMacro?.profile ?? ctx.status?.prewindow?.profile ?? null
  const slotMs = numOrNull(model.entryMs) ?? numOrNull(ctx.statusMacro?.slot) ?? numOrNull(ctx.status?.prewindow?.entryMs) ?? minuteBucket(now)
  const controlModeKey = ctrl?.mode ?? ctx.mode ?? 'legacy'
  // 1.0.117: include the model execution state + reasonCode in the dedupe key.
  // Previously (slot,key,version,mode,action) stayed identical while model.valid
  // flipped false→true, highConf changed, staleReason changed or fallback moved;
  // the audit ring therefore kept only the first (often "模型无效"/low-conf)
  // snapshot of a slot and never showed later valid decisions. State transitions
  // are now new trace rows; the ring keeps the latest 300.
  const modelStateKey = [model.valid === true ? 'valid' : 'invalid', model.highConf === true ? 'hc' : 'lo', String(model.staleReason ?? ''), String(arbitration?.fallback ?? '')].join(',')
  const dedupeKey = [slotMs, profile ?? '-', key, model.version ?? '-', controlModeKey, action, outcome.reasonCode ?? '', modelStateKey].join('|')
  const id = 'trc_' + createHash('sha1').update(dedupeKey).digest('hex').slice(0, 16)
  const title = `${label} · ${action}${outcome.reasonCode ? ` (${outcome.reasonCode})` : ''}`
  return {
    schema: TRACE_SCHEMA,
    id,
    ts: now,
    asOf: now,
    tickTs: ctx.snapshotTs,
    snapshotAgeMs: ctx.ageMs,
    slotMs,
    profile,
    key,
    label,
    market: item.market ?? null,
    kind: item.kind ?? null,
    title,
    action,
    reasonCode: outcome.reasonCode,
    reason: outcome.reason,
    live: ctx.session?.status === 'running' && !ctx.stale,
    inputs,
    model,
    arbitration,
    risk,
    plan,
    execution,
    outputs,
    updates,
    attribution: { kind: 'auditable_io_chain_not_llm_cot', modelOutputOnly: true, attentionAvailable: false },
  }
}

function buildTraces(snapshot, ctx, { now = Date.now(), compact = false } = {}) {
  const items = Array.isArray(snapshot?.instruments) ? snapshot.instruments : []
  return items.map(item => {
    try { return buildTrace(item, ctx, { now, compact }) } catch (error) {
      // One malformed instrument must never break the whole trace view.
      return {
        schema: TRACE_SCHEMA, id: `trc_err_${createHash('sha1').update(String(item?.key ?? '?')).digest('hex').slice(0, 12)}`,
        ts: now, asOf: now, tickTs: ctx.snapshotTs, snapshotAgeMs: ctx.ageMs, slotMs: minuteBucket(now), profile: null,
        key: item?.key ?? null, label: item?.label ?? item?.key ?? '—', market: item?.market ?? null, kind: item?.kind ?? null,
        title: `${item?.label ?? item?.key ?? '—'} · error`, action: 'waiting', reasonCode: 'other',
        reason: `trace 构建失败：${truncate(error?.message ?? error, 120)}`, live: false,
        inputs: null, model: null, arbitration: null, risk: null, plan: null, execution: null,
        outputs: { action: 'waiting', direction: null, size: null, open: false, orderStatus: 'none', reasonCode: 'other', reason: `trace 构建失败：${truncate(error?.message ?? error, 120)}` },
        updates: null, attribution: { kind: 'auditable_io_chain_not_llm_cot', modelOutputOnly: true, attentionAvailable: false },
      }
    }
  })
}

function summaryOf(trace) {
  return {
    key: trace.key, label: trace.label, action: trace.action, reasonCode: trace.reasonCode,
    direction: trace.outputs?.direction ?? null, driver: trace.arbitration?.driver ?? null,
    engine: trace.arbitration?.engine ?? null, ts: trace.ts, slotMs: trace.slotMs,
    reason: trace.reason,
    hasPosition: Boolean(trace.execution?.position), positionSide: trace.execution?.position?.side ?? null,
    confidence: trace.model?.confidence ?? null, threshold: trace.model?.threshold ?? null,
    controlMode: trace.arbitration?.mode ?? 'legacy',
    lastTradePnl: trace.execution?.lastTrade?.pnl ?? null,
  }
}

// ---------------------------------------------------------------------------
// Public API view
// ---------------------------------------------------------------------------
function traceViewCore({ snapshot = null, symbol = '', limit = TRACE_LIMIT_DEFAULT, now = Date.now(), config = null } = {}) {
  const lim = Math.max(1, Math.min(TRACE_LIMIT_MAX, Math.floor(Number(limit) || TRACE_LIMIT_DEFAULT)))
  const requested = String(symbol ?? '').trim().toUpperCase()
  const wantKey = requested && requested !== 'ALL' ? requested : ''
  const rawRing = safe(() => readRingEntries(), [])
  const ring = safe(() => readRing({ now }), [])
  const retention = {
    ringPath: 'yuanxi/decision-traces.jsonl',
    ringMax: TRACE_RING_MAX,
    maxAgeHours: 24,
    stored: rawRing.length,
    active: ring.length,
    oldestAt: ring.length ? Math.min(...ring.map(r => Number(r.ts) || now)) : null,
    newestAt: ring.length ? Math.max(...ring.map(r => Number(r.ts) || 0)) : null,
    managedBy: 'trace-ring',
    trackKey: 'tracks.decisionTraces',
    trackRetention: 'hot-only; never trimmed or compressed by data-retention',
    note: 'hot-only ring; capped by writer (≤300/24h); data-retention task-49 does not trim/compress/move it and reports it under tracks.decisionTraces',
  }
  const base = {
    ok: true, schema: TRACE_SCHEMA, generatedAt: now, serverNow: now, empty: false,
    selected: null, current: null, symbols: [], recent: [],
    limits: { ringMax: TRACE_RING_MAX, maxLimit: TRACE_LIMIT_MAX, limit: lim, returned: 0, symbols: 0, current: 0, ringStored: rawRing.length },
    retention, errors: [],
  }
  if (!snapshot || !Array.isArray(snapshot.instruments) || !snapshot.instruments.length) {
    const ctx = collectContext({ snapshot: snapshot ?? null, now, config })
    const recent = wantKey ? ring.filter(row => row.key === wantKey) : ring
    return {
      ...base, empty: true, error: null, message: '还没有盘面快照（等待首次 tick / last-snapshot.json 可读）',
      control: controlMeta(ctx), model: modelMeta(ctx), attribution: attributionMeta(ctx),
      selected: wantKey || null, current: null, symbols: [], recent: recent.slice(0, lim),
      limits: { ...base.limits, returned: Math.min(recent.length, lim), ringStored: rawRing.length }, errors: ctx.errors,
    }
  }
  let ctx
  try { ctx = collectContext({ snapshot, now, config }) } catch (error) {
    return {
      ...base, ok: false, empty: true, code: 'trace_unavailable', error: `trace 构建失败：${truncate(error?.message ?? error, 180)}`,
      control: null, model: null, attribution: attributionMeta(null), recent: (wantKey ? ring.filter(row => row.key === wantKey) : ring).slice(0, lim),
    }
  }
  let traces
  try { traces = buildTraces(snapshot, ctx, { now, compact: false }) } catch (error) {
    return {
      ...base, ok: false, empty: true, code: 'trace_unavailable', error: `trace 构建失败：${truncate(error?.message ?? error, 180)}`,
      control: controlMeta(ctx), model: modelMeta(ctx), attribution: attributionMeta(ctx),
      recent: (wantKey ? ring.filter(row => row.key === wantKey) : ring).slice(0, lim), errors: ctx.errors,
    }
  }
  const symbols = traces.map(summaryOf)
  let selected = wantKey || null
  if (!selected) {
    const pos = traces.find(t => t.execution?.position)
    const active = traces.find(t => t.outputs?.action === 'open' || (t.outputs?.direction === 'long' || t.outputs?.direction === 'short'))
    selected = (pos ?? active ?? traces[0])?.key ?? null
  }
  const current = selected ? (traces.find(t => t.key === selected) ?? null) : null
  const filteredRing = wantKey ? ring.filter(row => row.key === wantKey) : ring
  const recent = filteredRing.slice(0, lim)
  return {
    ...base,
    ok: true, empty: false, error: null,
    message: current ? null : (wantKey ? `当前快照没有 ${wantKey}（可能不在 universe/covered）；可查看 recent` : null),
    control: controlMeta(ctx), model: modelMeta(ctx), attribution: attributionMeta(ctx),
    selected, current, symbols, recent,
    snapshot: { ts: ctx.snapshotTs, ageMs: ctx.ageMs, stale: ctx.stale },
    limits: { ...base.limits, returned: recent.length, symbols: symbols.length, current: current ? 1 : 0, ringStored: rawRing.length },
    errors: ctx.errors,
  }
}

/**
 * Public trace view + plain-language explanations (task-56).
 *
 * The raw trace chain (`inputs/model/arbitration/risk/plan/execution/outputs/
 * updates`) is unchanged and stays the source of truth.  This wrapper is
 * additive:
 *   - `current.explain`            full plain-language explain for the selected symbol
 *   - `recent[i].explain`          full explain for each returned ring entry
 *   - `explain` (top level)        compact index: {version, schema, locale,
 *                                  generatedAt, currentId, currentKey, recent:[...]}
 * Pass `explain: '0'|false|'none'` to disable (existing fields/order unchanged;
 * top-level `explain` is then null). `locale: 'zh'` (default) or `'en'`.
 * Explanations are deterministic templates (explain.js), never an LLM call and
 * never fabricated attention/CoT. A failure here must never break the trace.
 */
export function traceView(opts = {}) {
  const view = traceViewCore(opts)
  const locale = String(opts?.locale ?? 'zh').toLowerCase().startsWith('en') ? 'en' : 'zh'
  const rawExplain = opts?.explain
  const on = !(rawExplain === false || rawExplain === 0 || ['0', 'false', 'none', 'off', 'no'].includes(String(rawExplain ?? '').toLowerCase()))
  if (!on) return { ...view, explain: null }
  const now = Number.isFinite(Number(opts?.now)) ? Number(opts.now) : Date.now()
  try {
    return attachExplanations(view, { locale, now, enabled: true })
  } catch {
    // Plain-language layer is best-effort; the raw trace must always render.
    return { ...view, explain: null }
  }
}

function controlMeta(ctx) {
  const mode = ctx.mode
  const label = CONTROL_LABELS[mode] ?? { zh: mode, en: mode }
  const modelOwned = mode === 'legacy'
    ? Boolean(ctx.yx?.enabled && ctx.yx?.mode === 'primary')
    : ['model_only', 'model_primary', 'model_primary_classic_aux', 'shadow_classic'].includes(mode)
  return {
    mode,
    legacy: mode === 'legacy',
    label: label.zh,
    labelEn: label.en,
    engine: ctx.yx?.engine ?? ctx.status?.engine ?? null,
    modelOwned,
  }
}

function modelMeta(ctx) {
  const info = ctx.modelInfo ?? {}
  return {
    activeVersion: info.activeVersion ?? null,
    family: info.family ?? null,
    featureSet: info.featureSet ?? null,
    featureContract: info.featureContract ?? null,
    threshold: info.threshold ?? null,
    coveredCount: info.coveredCount ?? 0,
    signalsCount: info.signalsCount ?? 0,
    stalePolicy: info.stalePolicy ?? null,
    attention: info.attention ?? ctx.attention ?? { available: false, weights: null, reason: 'unknown' },
    attribution: 'model_output_only',
    deploy: info.deploy ?? null,
  }
}

function attributionMeta(ctx) {
  return {
    kind: 'auditable_io_chain_not_llm_cot',
    modelOutputOnly: true,
    attentionAvailable: false,
    notes: [
      '本面板展示可核查的输入、输出与归因记录；不包含生成式推理文本。',
      '模型概率/置信度/threshold/highConf 来自 live forecast / signal；macro/v2 只有 up/down 二分类，probFlat=null（不造三分类）。',
      'attention 权重不可得：macro/v2 无 attention；v3 仅训练侧 same-entry attention，live forecasts/report 未导出。',
      'evidence 覆盖：D-01 只展示契约组维度/可得 report 摘要；逐样本 train/val/test 数值不在运行时暴露，不伪造。',
    ],
  }
}

export default {
  TRACE_SCHEMA, TRACE_RING_MAX, TRACE_MAX_AGE_MS, TRACE_LIMIT_DEFAULT, TRACE_LIMIT_MAX,
  ringFile, readRingEntries, readRing, recordDecisionTraces, traceView,
}
