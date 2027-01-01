/**
 * D-01 quant - Host half.
 *
 * Owns the trading machine: regime detection, the strategy combiner, the paper
 * or live book, the execution trace, the run session (start / stop / goals /
 * review), the settings store, the risk monitor and the optional LLM overlay.
 * All state lives next to this package, so the panel can be opened, closed or
 * reloaded without losing a run.
 *
 * Routes use the host session and same-origin JSON under /d01/api.
 */
import { snapshot as quantSnapshot, setError as setQuantError, errorOf as quantErrorOf, catalogOf, recoveryStatus, recoverExecution, closePaper, closePaperShadow, stopPaperShadow, flattenRemainingLive, lastGood, runControlView as engineRunControlView, resumeIfNeeded, resetReconcile, UNIVERSE, defOf, libraryDefinitions } from './quant/engine.js'
import { normalizeUniverseKeys } from './quant/yuanxi/market.js'
import { evaluatePlaybook } from './quant/playbook.js'
import { evaluateBalance } from './quant/balance.js'
import { buildDualView, dualEnabled, migratePaperToShadow, shadowFiles, PAPER_SESSION_FILE } from './quant/dual.js'
import { liveTradingReadiness } from './quant/models/contracts.mjs'
import { resolveControlConfig, toStoredControlConfig } from './quant/yuanxi/arbitration.js'
import { backtest as runBacktestSeries } from './quant/backtest.js'
import { ashareBars, cryptoBars, flowWindows, perpBars } from './quant/bars.js'
import { PAPER_DEFAULTS, canInitializeCapital, loadState, resetState as resetPaperState, summarise } from './quant/paper.js'
import { markedTrainingView } from './quant/training-view.js'
import { liveEquityGate } from './quant/live-min.js'
import { memoryMaintenanceTick, optimizeMemory } from './quant/memory/maintenance.js'
import { capitalPlan, venueCapital } from './quant/capital.js'
import { historyDefaults } from './quant/defaults.js'
import { logEvent, recentEvents, orderView, venueInfo, pendingOrders, resolveStaleOrders } from './quant/execution.js'
import { finalizeTrades, getSession, start as startSession, stop as stopSession } from './quant/session.js'
import { traceView } from './quant/yuanxi/trace.js'
import { explainView } from './quant/yuanxi/explain.js'
import { userStrategyInfo } from './quant/user.js'
import { clearSecrets, isMasked, loadConfig, publicConfig, saveConfig, saveSizing, resetConfig, universeOf, secretsOf } from './quant/config.js'
import { storageStatus, maintain, trainingInfo, exportTraining, hotBytes, queryCold } from './quant/data-lifecycle.js'
import { retentionStatus, runRetention, retentionAutoTick, listRetentionBackups } from './quant/retention.js'
import { applySettings, positions as venuePositions, balance as venueBalance, test as venueTest } from './quant/venue.js'
import {
  applySettings as okxApplySettings,
  balance as okxBalance,
  instruments as okxInstruments,
  positions as okxPositions,
  test as okxTest,
} from './quant/venue-okx.js'
import { askBrainNow as brainAsk } from './quant/engine.js'
import {
  memoryDb, memorySummary, listEvents, getEvent, decisionTrace, graph as memoryGraph,
  neighbours as memoryNeighbours, path as memoryPath, river as memoryRiver,
  listScenarios, getScenario, computeMetrics, cognitiveMatrix, similarCases, evidenceGaps,
  listExperiences, getExperience, experienceDetail, listExperiments, proposeExperience,
  transitionExperience, validateExperience, autoEvolveExperiences, autoMetaPropose, distillReview, counterfactual, metaPropose,
  simulateExternalDecision, lineageView, diffVersions, researchExport, captureSession,
  captureHealth, prune as pruneMemory, recordStrategyVersion, configFingerprint,
  conceptGraph, scanAudit, listAudit, fixAudit, autoFixAudit, auditSummary, ignoreAudit,
  structuredCore, coreStatus, growth as growthOf, contractAudit, CONTRACT_VERSION,
} from './quant/memory/index.js'
import { insertEvent as insertMemoryEvent } from './quant/memory/store.js'
import { llmReady, llmUsageStatus } from './quant/llm.js'
import { archiveStats, getSession as getArchivedSession, importSizingPlans, listSessions, listSizingPlans, prune, tradesOf } from './quant/archive.js'
import { addNote, listNotes, notesSummary, removeNote, updateNote } from './quant/notes.js'
import { exportBundle } from './quant/export.js'
import { importBundle, inspectBundle } from './quant/importer.js'
import { CLOUD_DEFAULTS, autoExportIfDue, cloudStatus, exportCloud, restoreCloud } from './quant/cloud.js'
import { brainAudits, clearBrainAudits } from './quant/llm.js'
import { saveStrategyFile, strategyLibrary, removeStrategyFile, strategyTemplate, toggleStrategy, setStrategyWeight } from './quant/library.js'
import { CHANNEL_TYPES, NOTIFY_KINDS, imStatus, publicNotify, testNotify } from './quant/notify.js'
import { bindIm } from './quant/im-channel.js'
import { apply as coachApply, coachReady, digest, history as coachHistory, suggest as coachSuggest } from './quant/coach.js'
import { currentWorldScore, worldView } from './quant/world/index.js'
import { ashareView } from './quant/world/ashare.js'
import { brainView } from './quant/world/brain.js'
import { listTraces as listStrategyTraces, rollbackTrace as rollbackStrategyTrace, saveTrace as saveStrategyTrace } from './quant/world/strategy-evolve.js'
import { loadSectors } from './quant/world/sources.js'
import { loadJin10News } from './quant/world/news.js'
import { loadBlockBeats } from './quant/world/blockbeats.js'
import { loadWorldOverride, saveWorldOverride } from './quant/world/profile.js'
import { autoStopAutotrain, autotrainStatus, checkpointAutotrain, progressOf, recordAutotrain, resetAutotrainCapital, setAutoSession, startAutotrain, stopAutotrain } from './quant/autotrain.js'
import { autoEvolveClassic, classicEvolutionStatus } from './quant/classic-evolve.js'
import { solveGoalPreset } from './quant/goal-preset.js'
import { listInbox, inboxSummary, scanQuoteGaps, resolveInboxTask } from './quant/world/inbox.js'
import { listMessages, messagesSummary, markAllRead, markRead, pushMessage } from './quant/messages.js'
import { knowledgeSnapshot } from './quant/memory/knowledge-snapshot.js'
import { learnFromTrades, getFailureLessons, activeLossGuards, getLossGuards, failureLessonsPromptText } from './quant/memory/failure-lessons.js'
import { applyAdaptiveLearning, adaptivePolicyView } from './quant/online-learner.js'
import { knowledgeCore } from './quant/knowledge.js'
import { actorDraftSummary, autoConfirmDrafts, confirmActorDraft, discardActorDraft, listActorDrafts, scanActorDrafts } from './quant/world/actors.js'
import { saveManualQuotes } from './quant/world/sources.js'
import { saveEvent, removeEvent, eventView, ingestNewsEvents, confirmEvents } from './quant/world/events.js'
import { recordScenarioOutcome } from './quant/world/scenarios.js'
import { autoSettleScenarios, scenarioLearningSnapshot } from './quant/world/scenario-learn.js'
import { listScenarios as worldScenarios, saveScenario as saveWorldScenario, removeScenario as removeWorldScenario } from './quant/world/scenarios.js'
import { cacheKeys, proxyInfo } from './net.js'
import { stateDir, stateRoot } from './quant/paths.js'
import { sizeEntry, PERP_DEFAULTS } from './quant/portfolio.js'
import { entryRoom, correlations } from './quant/risk.js'
import { markedBook } from './quant/paper.js'
import { replayInWorker } from './quant/replay-report.js'
import { acquireLock, clearHandoff, forceReleaseLockFile, isLockHeld, lockStatus, readHandoff, releaseLock, requestHandoff } from './quant/runtime-lock.js'
import { createControlPlane } from './quant/agent-control.js'
import { openAgentDb, closeAgentDb } from './quant/agent-db.js'
import { createRequire } from 'node:module'
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  yuanxiStatus,
  manualYuanxiRefresh,
  performYuanxiMaintenance,
  startYuanxiTraining,
  promoteYuanxiVersion,
  rejectYuanxiVersion,
} from './quant/yuanxi/provider.js'
import { normalizeBaseUrl } from './quant/yuanxi/client.js'
import { MTF_TIMEFRAMES } from './quant/yuanxi/mtf-collector.js'
import {
  readMacroStatus,
  startTraining as startMacroTraining,
  stopTraining as stopMacroTraining,
  deployMacro,
  undeployMacro,
  startLiveMacro,
  stopLiveMacro,
  finetuneMacro,
} from '../../scripts/yuanshi-macro-train.mjs'
import { getOneStatus, startOneEvolve, stopOneEvolve, requestOneTrain, configureOne, rollbackOneActive } from '../../scripts/yuanshi-one.mjs'
import { runSelfEvolution, selfEvolutionView } from '../../scripts/self-evolve.mjs'
import { runRollbackMonitor, rollbackStatus } from '../../scripts/rollback-monitor.mjs'
import { runConsistencyCheck, consistencyStatus } from '../../scripts/consistency-check.mjs'
// Model registry + one-click "用于实盘 / 用于模拟盘" activation (task-47).
// All paths are stateRoot-scoped; importing/activating never happens at module
// load, only on an explicit POST from the operator's confirm dialog.
import { buildModelCatalog } from './quant/models/catalog.mjs'
import { buildEvolutionView, readDecisionLog } from './quant/evolution-view.js'
import { importModel, registerArtifact, appendModelAudit, readRegistry, saveLastActivation } from './quant/models/registry.mjs'
import { activateModel, rollbackModel } from './quant/models/activation.mjs'
// task-53: hide/load/detail lifecycle + training-room retrain / auto-gate.
import { getModelDetail, hideModel, loadModel } from './quant/models/lifecycle.mjs'
import { cancelRetrain, getAutoSettings, getRetrainStatus, runAutoTick, setAutoSettings, startRetrain } from './quant/models/training.mjs'
import {
  readDeployRaw,
  writeDeployRaw,
  restoreDeployRaw,
  deployFullmarketModel,
  startModelLoop,
  stopModelLoop,
  readLoopState,
} from './quant/models/loops.mjs'
import { waitFor as waitModelLoop } from './quant/models/util.mjs'

const BASE = '/d01/api'

/**
 * Single source of truth for the activation `deployFullmarket` wrapper (the
 * 1.0.65 bug dropped `entry` here and threw "Cannot read properties of
 * undefined (reading 'version')"). Exported so the real wiring path can be
 * exercised by tests with target=paper AND target=live, without touching the
 * default state (callers pass stateRoot/env/roots through opts).
 */
export function deployFullmarketThroughIndex(entry, opts = {}, env = process.env) {
  return deployFullmarketModel({ stateRoot: stateRoot(), env, entry, ...opts })
}

const listPlanHistory = limit => listSizingPlans(limit)
const importPlanHistory = plans => importSizingPlans(plans)

export const inject = ['webServer']

const require = createRequire(import.meta.url)
const PKG = (() => {
  try { return require('../../package.json') } catch { return {} }
})()

// Progress of the last one-click bundle update, surfaced by `update/state`.
let updateJob = null
const ASSETS_DIR = join(import.meta.dirname, 'assets')

// Where the free community edition lives. Kept in one place so the About card,
// the README and the MCP capabilities all agree on the same links.
const LINKS = {
  repo: 'https://github.com/AeolusJack/d01-cockpit-quant',
  star: 'https://github.com/AeolusJack/d01-cockpit-quant',
  issues: 'https://github.com/AeolusJack/d01-cockpit-quant/issues',
  releases: 'https://github.com/AeolusJack/d01-cockpit-quant/releases',
  docs: 'https://github.com/AeolusJack/d01-cockpit-quant#readme',
  sponsor: {
    chain: 'BNB Smart Chain (BEP20)',
    asset: 'USDT',
    address: '0xfE309e458bbd7227b41197Ea4Aa2E8BF8aEfb50F',
    minUsdt: '0.1',
  },
  community: { name: '飞书交流群' },
  assets: { feishu: `${BASE}/asset/feishu`, sponsor: `${BASE}/asset/sponsor` },
}

/** Read a JSON body for the few POST routes (notes, export, strategy files). */
function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', chunk => {
      raw += chunk
      if (raw.length > 2_000_000) {
        reject(new Error('payload too large'))
        req.destroy()
      }
    })
    req.on('end', () => {
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('invalid json body'))
      }
    })
    req.on('error', reject)
  })
}

function paperDefaults() {
  const config = loadConfig()
  return {
    startEquity: PAPER_DEFAULTS.startEquity,
    riskPerTrade: PAPER_DEFAULTS.riskPerTrade,
    maxLeverage: PAPER_DEFAULTS.maxLeverage,
    maxPositions: PAPER_DEFAULTS.maxPositions,
    threshold: { crypto: 0.24, us: 0.24, cn: 0.18 },
    feeBps: config.fees?.takerBps ?? PAPER_DEFAULTS.feeBps,
    slippageBps: config.fees?.slippageBps ?? PAPER_DEFAULTS.slippageBps,
  }
}

function marksOf() {
  const snapshot = lastGood()
  return snapshot
    ? Object.fromEntries(snapshot.instruments.map(item => [item.key, item.price]))
    : {}
}

function equityNow() {
  const state = loadState()
  const summary = summarise(state, marksOf())
  return { equity: summary.equity ?? state.equity, summary, state }
}

/** 1.0.109: real exchange wallet equity for live session baselines / stop-loss. */
async function realLiveEquity(fallback = 0) {
  if (!venueInfo().live) return Number(fallback) || 0
  try {
    const info = venueInfo()
    const w = info.venue === 'okx' ? await okxBalance() : await venueBalance()
    const eq = Number.isFinite(Number(w?.balance)) ? Number(w.balance) : Number(w?.available ?? 0)
    return eq > 0 ? eq : (Number(fallback) || 0)
  } catch { return Number(fallback) || 0 }
}

/**
 * Fresh run-control projection for /snapshot (cache path), /close and /session.
 * Re-reads the current session + paper book so an old lastGood snapshot can
 * never pin the panel to an old session's progress/counters. elapsedHours uses
 * server now; trades includes manual closes; positionsCount is the whole book.
 */
function freshSessionView(now = Date.now()) {
  return engineRunControlView({ now })
}

// ---- task-54 dual-track (live primary + parallel paper shadow) helpers ------
function dualGoalsFromUrl(url, fallback = {}) {
  const g = fallback?.goals ?? fallback ?? {}
  const num = (param, def, min = 0.01) => {
    const raw = url.searchParams.get(param)
    if (raw === null || raw === '') return def
    const n = Number(raw)
    return Number.isFinite(n) && n >= min ? n : def
  }
  return {
    profitPct: num('profit', Number(g.profitPct) > 0 ? Number(g.profitPct) : 3),
    lossPct: num('loss', Number(g.lossPct) > 0 ? Number(g.lossPct) : 2),
    hours: num('hours', Number(g.hours) > 0 ? Number(g.hours) : 24),
    maxTrades: num('trades', Number(g.maxTrades) > 0 ? Number(g.maxTrades) : 40),
  }
}

async function livePositionsForDual() {
  try {
    const venue = venueInfo().venue === 'binance' ? 'binance' : 'okx'
    const rows = venue === 'okx' ? await okxPositions() : await venuePositions()
    const list = Array.isArray(rows) ? rows : []
    return { ok: true, venue, positions: list.map(row => row.key ?? row.symbol ?? row.instId ?? '?').filter(Boolean) }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error).slice(0, 160), positions: [] }
  }
}

/**
 * POST /start?target=both — first explicit enable of both tracks.
 * live primary + parallel paper shadow; same model/loop/forecasts (loop is NOT
 * restarted). Requires confirm=1 + live readiness (keys/liveEnabled/non-sim).
 * Refuses when the real account has positions or pending orders (never silently
 * flattens/closes). Current paper session/ledger is copied to the shadow slots
 * so paper history is preserved; the live primary starts a fresh session/ledger.
 */
async function startBothTrack(url) {
  const confirm = ['1', 'true', 'yes'].includes(String(url.searchParams.get('confirm') ?? '').toLowerCase())
  if (!confirm) {
    return { ok: false, code: 'confirm_required', error: '开启双轨会启用真实实盘执行（live 主轨 + paper shadow）；请传 confirm=1 明确确认。' }
  }
  const config = loadConfig()
  const probe = { ...config, trading: { ...(config.trading ?? {}), mode: 'live', liveEnabled: true } }
  const readiness = liveTradingReadiness(probe, process.env)
  if (!readiness.ok || !readiness.keysReady) {
    return { ok: false, code: 'live_not_ready', error: `实盘条件未满足：${readiness.reasons.join('；')}`, reasons: readiness.reasons }
  }
  const plan = await capitalPlan({ force: false })
  const mode = config.trading?.mode === 'live' ? 'live' : 'paper'
  const alreadyDual = dualEnabled(config)
  // The real-account flatness / pending checks guard a NEW enable only. If both
  // is already on/running (idempotent /start?target=both), normal live positions
  // or pending orders must not make the call look like a dangerous flatten.
  if (!alreadyDual) {
    const livePositions = await livePositionsForDual()
    if (!livePositions.ok) {
      return { ok: false, code: 'live_positions_unknown', error: `读不到真实账户持仓（${livePositions.error}）；无法确认安全，拒绝开启双轨。` }
    }
    if (livePositions.positions.length) {
      return {
        ok: false, code: 'live_positions_require_flatten',
        error: `真实账户仍有 ${livePositions.positions.length} 个持仓（${livePositions.positions.slice(0, 6).join(', ')}）；双轨不会静默平仓。请先在实盘平仓或通过 models/activate 的 flatten 流程处理后再开启。`,
        positions: livePositions.positions,
      }
    }
    // A historical unconfirmed order (>10min, no exchange position in that
    // symbol) must not block enabling dual-track forever: archive it as orphan
    // (audit kept) before the pending check. Only when the real account is flat.
    try { resolveStaleOrders({ olderThanMs: 10 * 60_000, remoteKeys: new Set(livePositions.positions) }) } catch { /* best effort */ }
    if (pendingOrders().length) {
      return { ok: false, code: 'live_pending_orders', error: `仍有 ${pendingOrders().length} 笔待成交/待回放订单；先等结算或处理后再开启双轨。` }
    }
  }
  const dir = stateDir()
  const liveSessionBefore = getSession()
  const paperSessionBefore = getSession('paper')
  // Independent goals per track: first paper->both reuses the current paper
  // goals for the live run and preserves the paper shadow's own goals; live-only
  // -> both keeps live goals and starts the shadow from defaults/current shadow.
  const liveGoals = dualGoalsFromUrl(url, liveSessionBefore)
  const paperGoals = dualGoalsFromUrl(url, mode === 'paper' ? liveSessionBefore : (alreadyDual ? paperSessionBefore : liveGoals))
  const backups = {
    paper: existsSync(join(dir, 'paper.json')) ? readFileSync(join(dir, 'paper.json')) : null,
    session: existsSync(join(dir, 'session.json')) ? readFileSync(join(dir, 'session.json')) : null,
  }
  let configTouched = false
  try {
    if (mode === 'paper') {
      // Preserve the current paper run as the paper shadow BEFORE resetting the
      // primary ledger for live. The current paper primary is authoritative on
      // a paper-only -> both enable (overwrite a stale shadow left by an older
      // both run); if the current paper files are absent, start the shadow fresh.
      if (!existsSync(join(dir, 'paper.json'))) { try { rmSync(join(dir, 'paper-parallel.json'), { force: true }) } catch { /* best effort */ } }
      if (!existsSync(join(dir, 'session.json'))) { try { rmSync(join(dir, 'session-paper.json'), { force: true }) } catch { /* best effort */ } }
      migratePaperToShadow({ overwrite: true })
      if (!existsSync(join(dir, 'paper-parallel.json'))) resetPaperState(plan.equity, 'paper')
    } else if (!alreadyDual) {
      // live-only -> both: brand-new paper shadow ledger/session; live untouched.
      resetPaperState(plan.equity, 'paper')
      try { rmSync(join(dir, 'session-paper.json'), { force: true }) } catch { /* best effort */ }
    } else if (!existsSync(join(dir, 'paper-parallel.json'))) {
      resetPaperState(plan.equity, 'paper')
    }
    // Paper shadow session: keep a migrated running paper run; otherwise start.
    if (getSession('paper').status !== 'running') {
      const ps = loadState('paper')
      const startedPaper = startSession({ ...paperGoals, equity: Number(ps.equity ?? plan.equity) }, 'paper')
      if (!startedPaper?.ok) throw new Error(`paper shadow 会话启动失败：${startedPaper?.error ?? 'unknown'}`)
    }
    // Live primary: fresh ledger/session when coming from paper-only; when
    // already live, keep the existing live run if running, else start it.
    const liveStartEq = await realLiveEquity(plan.equity)
    if (mode === 'paper') {
      resetPaperState(liveStartEq)
      // The legacy session.json still holds the paper run (already copied to
      // session-paper.json above). Remove it so startSession() creates a clean
      // live primary run instead of refusing "already running"; backups restore
      // it if anything fails before the switch completes.
      try { rmSync(join(dir, 'session.json'), { force: true }) } catch { /* best effort */ }
      const startedLive = startSession({ ...liveGoals, equity: liveStartEq })
      if (!startedLive?.ok) throw new Error(`live 主轨会话启动失败：${startedLive?.error ?? 'unknown'}`)
    } else if (getSession().status !== 'running') {
      const lstate = loadState()
      if (canInitializeCapital(lstate, { ...plan, equity: liveStartEq })) resetPaperState(liveStartEq)
      const startedLive = startSession({ ...liveGoals, equity: liveStartEq })
      if (!startedLive?.ok) throw new Error(`live 主轨会话启动失败：${startedLive?.error ?? 'unknown'}`)
    }
    if (config.trading?.mode !== 'live' || config.trading?.liveEnabled !== true || config.trading?.parallelPaper !== true) {
      saveConfig({ trading: { mode: 'live', liveEnabled: true, parallelPaper: true } })
      configTouched = true
    }
    if (!alreadyDual && mode === 'paper') {
      try { logEvent({ kind: 'session', action: 'dual-enable', status: 'ok', note: `双轨开启：live 主轨 + paper shadow；paper 历史已迁移保留；同一模型/loop 复用；confirm=1` }) } catch { /* best effort */ }
    }
    const fresh = freshSessionView()
    return {
      ok: true, target: 'both', primary: 'live', alreadyDual,
      session: fresh.session, sessions: fresh.sessions, dual: fresh.dual, progress: fresh.progress, stats: fresh.stats,
      goals: liveGoals, liveGoals, paperGoals, migratedPaperHistory: mode === 'paper', note: 'live 主轨 + paper shadow；同一 active 模型/loop/forecasts；不重启 loop；paper 不触真实资金。',
    }
  } catch (error) {
    // Roll back the primary legacy files/config if we failed before returning.
    try {
      if (mode === 'paper' && backups.paper) writeFileSync(join(dir, 'paper.json'), backups.paper)
      if (mode === 'paper' && backups.session) writeFileSync(join(dir, 'session.json'), backups.session)
    } catch { /* best effort */ }
    if (configTouched) {
      try { saveConfig({ trading: { mode: config.trading?.mode === 'live' ? 'live' : 'paper', liveEnabled: config.trading?.liveEnabled === true, parallelPaper: config.trading?.parallelPaper === true } }) } catch { /* best effort */ }
    }
    return { ok: false, code: 'dual_enable_failed', error: `开启双轨失败，已尽力回滚主轨文件：${String(error?.message ?? error).slice(0, 200)}` }
  }
}

/** POST /start?target=paper while both is active: start ONLY the paper shadow. */
async function startPaperShadowTrack(url) {
  if (getSession('paper').status === 'running') {
    const fresh = freshSessionView()
    return { ok: false, error: 'already running', target: 'paper', primary: 'live', session: fresh.sessions?.paper?.session ?? null, sessions: fresh.sessions, dual: fresh.dual, progress: fresh.progress }
  }
  const goals = dualGoalsFromUrl(url, getSession('paper'))
  const ps = loadState('paper')
  const result = startSession({ ...goals, equity: Number(ps.equity ?? PAPER_DEFAULTS.startEquity) }, 'paper')
  const fresh = freshSessionView()
  return { ...result, target: 'paper', primary: 'live', sessions: fresh.sessions, dual: fresh.dual, progress: fresh.progress }
}

/**
 * Local capability / entitlement contract (spec 19.1 feature gates, 24.1 local
 * capability contract, 28.2 entitlement matrix). The community edition ships
 * the engine + research + local import/export, and leaves every gated or
 * commercial feature disabled. Effective entitlement is the intersection of
 * this contract with the operator's own settings, not a permission grant.
 */
const CAPABILITIES = {
  product: 'd01-quant',
  edition: 'community',
  schema: 'd01.capability.v1',
  features: {
    engine: true,
    paper: true,
    backtest: true,
    replay: true,
    brain: true,
    local_import: true,
    local_export: true,
    llm_context: true,
    live_review: false,
    live_trading: false,
    paid_credits: false,
    public_market: false,
    executable_market_strategy: false,
    referral_rewards: false,
    shadow_strategy: false,
    position_lifecycle: false,
    cost_engine: false,
    research_lab: false,
    agent_control: false,
    yuanxi_model_bridge: true,
  },
}

// "Classic × model" control: flat API/UI param -> control field names.
// `controlMode` (and every other control* param) is accepted on /config/save
// and as `body.control` on /yuanxi/config; server-side resolveControlConfig
// clamps numbers/enums and an empty mode means legacy (`mode:''` is stored
// because deepMerge cannot clear a key with null).
const CONTROL_PARAMS = Object.freeze({
  controlMode: 'mode',
  controlModelWeight: 'modelWeight',
  controlClassicWeight: 'classicWeight',
  controlConflictAction: 'conflictAction',
  controlAgreeBoost: 'agreeBoost',
  controlConflictSize: 'conflictSize',
  controlClassicVetoConviction: 'classicVetoConviction',
  controlModelVetoConfidence: 'modelVetoConfidence',
  controlModelPrimaryFallback: 'modelPrimaryFallback',
  controlAuxPolicy: 'auxPolicy',
  controlBlendThreshold: 'blendThreshold',
  controlModelLeadOnClassicFlat: 'modelLeadOnClassicFlat',
  controlUncoveredPolicy: 'uncoveredPolicy',
})
function controlPatchFromParams(params, current = {}) {
  const patch = {}
  let touched = false
  for (const [param, key] of Object.entries(CONTROL_PARAMS)) {
    if (!params.has(param)) continue
    touched = true
    const raw = params.get(param)
    patch[key] = raw === '' ? null : raw
  }
  if (!touched) return null
  // `current` is the raw yuanxi config (may use flat controlMode / no control
  // object yet) — normalise it first so editing one field never drops the mode.
  const merged = { ...resolveControlConfig(current), ...patch }
  return toStoredControlConfig({ control: merged })
}

async function runBacktest(key, limit, step, transformMode) {
  // defOf knows the curated universe, every *USDT perp (crypto/stock/ETF/
  // commodity) and A-share codes; UNIVERSE alone only had the curated 22.
  const def = defOf(key) ?? UNIVERSE[0]
  const config = loadConfig()
  const bars = def.market === 'cn'
    ? await ashareBars(def.secid ?? def.key, limit, 101)
    : await perpBars(def.symbol, '1h', limit)
  return buildBacktest(def, config, bars, step, transformMode)
}

function buildBacktest(def, config, bars, step, transformMode) {
  const result = runBacktestSeries(bars, {
    key: def.key,
    warmup: 150,
    // stride 1 by default: skipping bars could step over the exact bar a rule
    // flipped on, which made replays look better than the live machine.
    step: Math.min(6, Math.max(1, step)),
    threshold: def.market === 'cn' ? 0.18 : 0.24,
    chan: def.market === 'cn',
    fees: config.fees,
    trail: config.exitPolicy?.trail ?? null,
    strategies: config.strategies ?? {},
    transformMode,
  })
  return { ...result, symbol: def.key, market: def.market }
}

const readOnlyViews = new Set(['health', 'about', 'capabilities', 'session', 'capital', 'knowledge', 'config', 'defaults', 'catalog',
  'snapshot', 'execution', 'archive', 'archive/session', 'archive/trades', 'messages', 'notes', 'memory/summary', 'memory/concept', 'memory/evolution', 'memory/decision-log', 'autotrain/status', 'yuanxi/status',
  'yuanxi/macro/status', 'yuanxi/models', 'yuanxi/models/detail',
  // Read-only SPA views must keep working during a transient single-writer
  // handoff (second instance / restart): before this, the self-evolution page
  // showed "读取自进化记录失败：423 Locked" while another host held runtime.lock.
  'evolution/self', 'yuanxi/one/status', 'llm/usage'])

function readOnlyRoute(suffix, url) {
  if (suffix === 'config') return !url.search
  return readOnlyViews.has(suffix)
}

export function apply(ctx) {
  // Hand the runtime to the IM bridge; it resolves 'dshIm' lazily on every send,
  // so the load order between D-01 and the IM plugin does not matter.
  bindIm(ctx)
  // Single-writer guard (spec 15.1 / 16.4): exactly one instance may mutate the
  // shared state directory. A second instance stays read-only and its session
  // loop is disabled; the lock is released on dispose and on process exit.
  ctx.effect(() => {
    const result = acquireLock()
    if (!result.acquired) {
      const pid = result.holder?.pid ?? 'unknown'
      ctx.logger?.warn?.(`[d01-quant] state dir owned by another instance (pid ${pid}); running read-only`)
    }
    process.once('exit', () => releaseLock())
    return () => releaseLock()
  }, 'd01-quant: runtime lock')

  // Desktop handoff: a second host may ask the current writer to release the
  // state directory, but only while no session is running. This turns a
  // permanent 423 into a deliberate, single-writer handoff.
  ctx.effect(() => {
    const timer = setInterval(() => {
      if (!isLockHeld()) return
      const request = readHandoff()
      if (!request) return
      if (Date.now() - Number(request.at ?? 0) > 60_000) { clearHandoff(); return }
      if (getSession().status === 'running') return
      clearHandoff()
      releaseLock()
    }, 2_000)
    return () => clearInterval(timer)
  }, 'd01-quant: writer handoff')

  // 人物 / 政策剧本的自动分析：启动后先扫一次，此后每 60 分钟（token 窗口）。
  // 1.0.104: 生成后自动确认写入（人工可删除/否决）；LLM 只在出现新标题时批量调用一次。
  ctx.effect(() => {
    let timer = null
    const run = async () => {
      if (!isLockHeld()) return
      try {
        const result = await scanActorDrafts()
        for (const item of result.created ?? []) {
          pushMessage({
            category: item.kind === 'policy' ? 'policy' : 'actor',
            title: `剧本已自动建档 · ${item.actor}`,
            body: `${item.action} · ${item.impact === 'bullish' ? '偏多' : item.impact === 'bearish' ? '偏空' : '中性'} · ${item.headline ?? ''}（自动确认；可删除/否决）`,
            meta: { draftId: item.id },
            action: { type: 'open-panel', view: 'world' },
            dedupeKey: `draft:${item.id}`,
          })
        }
        for (const item of result.auto?.confirmed ?? []) {
          pushMessage({ category: 'policy', title: `剧本已自动建档 · ${item.actor}`, body: `影响力 ${item.influence}，超过时限自动确认；可在剧本页回退/删除。`, meta: { scenarioId: item.scenarioId, auto: true }, action: { type: 'open-panel', view: 'world' }, dedupeKey: `auto-confirm:${item.scenarioId}` })
        }
      } catch { /* 新闻失败不阻断插件 */ }
    }
    void run()
    timer = setInterval(() => { void run() }, 60 * 60 * 1000)
    return () => { if (timer) clearInterval(timer) }
  }, 'd01-quant: actor draft scan')

  // 新闻事件后台自动入库：启动 30 秒后首扫，此后每 5 分钟。
  // 抽取后立即自动确认并打标；只有新增才推消息，避免刷屏。
  let newsScanBusy = false
  const autoIngestNews = async () => {
    if (!isLockHeld() || newsScanBusy) return { scanned: 0, created: 0, skipped: 0, busy: true }
    newsScanBusy = true
    try {
      const [jin, bb] = await Promise.all([
        loadJin10News().catch(() => []),
        loadBlockBeats().catch(() => null),
      ])
      const news = [
        ...(Array.isArray(bb?.news) ? bb.news : []),
        ...(Array.isArray(jin) ? jin : []),
      ]
      const result = ingestNewsEvents(news)
      if (result.created > 0) {
        pushMessage({
          category: 'policy',
          title: `实时事件自动入库 · ${result.created} 条`,
          body: '已自动确认并打标，可在事件页删除不需要的条目。',
          action: { type: 'open-panel', view: 'events' },
          dedupeKey: `events-auto:${new Date().toISOString().slice(0, 13)}`,
        })
      }
      return result
    } catch { return { scanned: 0, created: 0, skipped: 0, error: true } }
    finally { newsScanBusy = false }
  }
  ctx.effect(() => {
    let timer = null
    const first = setTimeout(() => { void autoIngestNews() }, 30 * 1000)
    timer = setInterval(() => { void autoIngestNews() }, 5 * 60 * 1000)
    return () => { clearTimeout(first); if (timer) clearInterval(timer) }
  }, 'd01-quant: news event auto ingest')

  ctx.effect(() => {
    let timer = null
    const run = () => {
      if (hotBytes() <= 5 * 1024 * 1024 * 1024) return
      void maintain({ hotCapGb: 5, retentionDays: 14, vacuum: true }).catch(() => {})
    }
    const first = setTimeout(run, 5 * 60 * 1000)
    timer = setInterval(run, 6 * 60 * 60 * 1000)
    return () => { clearTimeout(first); if (timer) clearInterval(timer) }
  }, 'd01-quant: hot data maintenance')

  // task-49: data-retention auto schedule. Startup + every 30 min; only runs
  // apply when due (default 6h since lastRun), always backs up first, never
  // blocks trading (async-ish fire-and-forget, all errors swallowed).
  ctx.effect(() => {
    const run = () => { try { retentionAutoTick() } catch { /* retention must never break the host */ } }
    const first = setTimeout(run, 20 * 1000)
    const timer = setInterval(run, 30 * 60 * 1000)
    if (typeof first.unref === 'function') first.unref()
    if (typeof timer.unref === 'function') timer.unref()
    return () => { clearTimeout(first); clearInterval(timer) }
  }, 'd01-quant: retention auto')

  ctx.effect(() => {
    const disposers = []
    const endpoint = (suffix, load, method = 'GET') => {
      disposers.push(ctx.webServer.register({
        kind: 'exact',
        path: `${BASE}/${suffix}`,
        handler: async (req, res) => {
          try {
            const requestMethod = String(req.method ?? 'GET').toUpperCase()
            if (requestMethod === 'OPTIONS') { res.statusCode = 204; res.end(); return }
            const headers = req.headers ?? {}
            if (['cross-site', 'same-site'].includes(headers['sec-fetch-site']) || (headers.origin && headers.origin !== 'http://' + headers.host && headers.origin !== 'https://' + headers.host)) {
              res.writeHead(403).end()
              return
            }
            if (requestMethod !== method) {
              res.statusCode = 405
              res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
              return
            }
            const url = new URL(req.url ?? '/', 'http://localhost')
            if (suffix === 'runtime/takeover' && requestMethod === 'POST') {
              if (isLockHeld()) {
                res.statusCode = 200
                res.setHeader('content-type', 'application/json; charset=utf-8')
                res.end(JSON.stringify({ ok: true, held: true }))
                return
              }
              requestHandoff('desktop')
              for (let attempt = 0; attempt < 24; attempt += 1) {
                await new Promise(resolve => setTimeout(resolve, 250))
                const result = acquireLock()
                if (result.acquired) {
                  clearHandoff()
                  res.statusCode = 200
                  res.setHeader('content-type', 'application/json; charset=utf-8')
                  res.end(JSON.stringify({ ok: true, held: true, handedOff: true }))
                  return
                }
              }
              if (url.searchParams.get('force') === '1' && getSession().status !== 'running') {
                forceReleaseLockFile()
                const forced = acquireLock()
                if (forced.acquired) {
                  res.statusCode = 200
                  res.setHeader('content-type', 'application/json; charset=utf-8')
                  res.end(JSON.stringify({ ok: true, held: true, forced: true }))
                  return
                }
              }
              res.statusCode = 409
              res.setHeader('content-type', 'application/json; charset=utf-8')
              res.end(JSON.stringify({ ok: false, error: '另一个 D-01 实例正在运行；请先停止该实例的量化/退出它，再点接管写入' }))
              return
            }
            if (!isLockHeld() && (method !== 'GET' || !readOnlyRoute(suffix, url))) {
              res.statusCode = 423
              res.setHeader('content-type', 'application/json; charset=utf-8')
              res.end(JSON.stringify({ ok: false, error: '另一实例持有写入锁' }))
              return
            }
            const payload = await load(url, req)
            res.statusCode = 200
            res.setHeader('content-type', 'application/json; charset=utf-8')
            res.setHeader('cache-control', 'no-store')
            res.end(JSON.stringify(payload))
          } catch (error) {
            res.statusCode = 500
            res.setHeader('content-type', 'application/json; charset=utf-8')
            res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }))
          }
        },
      }))
    }

    endpoint('runtime/takeover', async () => ({ ok: true }), 'POST')

    endpoint('health', async () => {
      const config = loadConfig()
      const archived = archiveStats()
      const session = getSession()
      return {
        ok: true,
        build: 'd01-r3',
        session: session.status,
        runId: session.runId ?? null,
        venue: venueInfo(),
        config: { universe: universeOf(config).length, margin: config.margin, onStop: config.exitPolicy?.onStop, llm: { enabled: config.llm?.enabled, ready: llmReady(config), intervalMin: config.llm?.intervalMin } },
        proxy: proxyInfo(),
        cached: cacheKeys(),
        universe: UNIVERSE.length,
        // curated UNIVERSE + the collector's fullmarket universe.json (~172 OKX
        // perps incl. stocks/ETFs/commodities); the pool the panel can tick.
        library: libraryDefinitions().length,
        storage: { state: stateDir(), archive: archived.dir },
        archive: { enabled: archived.enabled, sessions: archived.sessions, bytes: archived.bytes, updatedAt: archived.updatedAt },
        lock: lockStatus(),
        tickError: quantErrorOf(),
      }
    })

    endpoint('knowledge/snapshot', async url => knowledgeSnapshot(url.searchParams.get('category'), memoryDb(), {
      limit: bounded(url.searchParams.get('limit'), 50, 500), offset: Number(url.searchParams.get('offset')) || 0,
      generation: Number(url.searchParams.get('generation')) || undefined,
    }))
    endpoint('knowledge', async () => knowledgeCore())

    endpoint('capabilities', async () => CAPABILITIES)

  endpoint('live/account', async () => {
    const info = venueInfo()
    if (!info.live) return { ok: true, paper: true, equity: 0, available: 0, positions: [] }
    try {
      const [wallet, rows] = info.venue === 'okx'
        ? await Promise.all([okxBalance(), okxPositions()])
        : await Promise.all([venueBalance(), venuePositions()])
      const equity = Number.isFinite(wallet?.balance) ? wallet.balance : Number(wallet?.available ?? 0)
      const available = Number(wallet?.available ?? 0)
      const liveGate = liveEquityGate(equity, loadConfig().risk?.minLiveEquityUsd)
      return {
        ok: true,
        paper: false,
        equity,
        available,
        minLiveEquityUsd: liveGate.minLiveEquityUsd,
        liveGuard: { blocked: liveGate.blocked, reason: liveGate.reason ? `${liveGate.reason}500U 纸面训练继续。` : null },
        positions: Array.isArray(rows) ? rows.map(row => ({ key: row.key ?? row.symbol, side: row.side, qty: row.baseQty ?? Math.abs(row.amt ?? row.qty ?? 0), entry: row.entryPrice ?? row.entry ?? 0, price: row.markPrice ?? row.price ?? 0, unrealised: row.unrealised ?? 0 })) : [],
      }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error).slice(0, 160) }
    }
  })

  endpoint('about', async () => ({
    ok: true,
    product: 'd01-suite',
    name: 'D-01 Cockpit · 量化',
    edition: 'community',
    version: (() => { try { return JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')).version } catch { return PKG.version ?? '0.0.0' } })(),
    schema: 'd01.about.v1',
    links: LINKS,
  }))

  const cmpVersion = (a, b) => {
    const pa = String(a ?? '').split('.').map(n => Number.parseInt(n, 10) || 0)
    const pb = String(b ?? '').split('.').map(n => Number.parseInt(n, 10) || 0)
    for (let i = 0; i < 3; i += 1) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
    return 0
  }

  // "Check again" from the About card. Prefer the host plugin manager (it knows
  // the installed spec and its latest version); fall back to the raw manifest on
  // GitHub for installs the manager cannot resolve. Never throws: a null latest
  // means "could not check", which the card renders as a retry hint.
  // One-click update: the host's own version section is hidden for a bundle
  // installed straight from Git, so D-01 ships its own button. The reinstall
  // disposes this plugin, so the response cannot wait for it — it starts the job
  // and the panel polls `update/check` until the installed version moves.
  endpoint('update/apply', async () => {
    const manager = typeof ctx.get === 'function' ? ctx.get('pluginManager') : ctx.pluginManager
    if (!manager || typeof manager.removeBundle !== 'function' || typeof manager.installBundle !== 'function') {
      return { ok: false, error: 'no-plugin-manager' }
    }
    const installed = PKG.version ?? '0.0.0'
    let latest = null
    try {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 5000)
      const res = await fetch('https://raw.githubusercontent.com/AeolusJack/d01-cockpit-quant/private-evolution/package.json', { signal: ctrl.signal })
      clearTimeout(timer)
      if (res.ok) latest = (await res.json())?.version ?? null
    } catch { /* offline: fall through and reinstall from the branch */ }
    // The raw manifest can lag behind master for a minute or two after a push;
    // never treat an older tag as an update, or the button downgrades itself.
    if (!latest) return { ok: false, error: 'version-unavailable' }
    if (cmpVersion(latest, installed) <= 0) {
      return { ok: true, started: false, reason: 'up-to-date', installed }
    }
    const spec = 'git+https://github.com/AeolusJack/d01-cockpit-quant.git#private-evolution'
    updateJob = { state: 'running', from: installed, to: latest, spec, at: Date.now(), error: null }
    void Promise.resolve()
      .then(async () => {
        let removed
        try {
          removed = await manager.removeBundle('d01-suite')
        } catch (error) {
          updateJob = { ...updateJob, state: 'failed', error: String(error?.message ?? error).slice(0, 200), at: Date.now() }
          return
        }
        const failed = removed?.application === 'failed' || removed?.application === 'cancelled'
        if (failed) {
          updateJob = { ...updateJob, state: 'failed', error: String(removed?.error?.diagnostic ?? 'remove failed'), at: Date.now() }
          return
        }
        try {
          const installedResult = await manager.installBundle(spec, { enabled: true })
          const bad = installedResult?.application === 'failed' || installedResult?.application === 'cancelled'
          updateJob = {
            ...updateJob,
            state: bad ? 'failed' : 'done',
            error: bad ? String(installedResult?.error?.diagnostic ?? 'install failed') : null,
            at: Date.now(),
          }
        } catch (error) {
          updateJob = { ...updateJob, state: 'failed', error: String(error?.message ?? error).slice(0, 200), at: Date.now() }
        }
      })
      .catch((error) => {
        updateJob = { ...updateJob, state: 'failed', error: String(error?.message ?? error).slice(0, 200), at: Date.now() }
      })
    return { ok: true, started: true, from: installed, to: latest, spec }
  }, 'POST')

  endpoint('update/state', async () => ({ ok: true, job: updateJob }))

  endpoint('update/check', async () => {
    const installed = PKG.version ?? '0.0.0'
    let latest = null
    let source = 'plugin-manager'
    try {
      const manager = typeof ctx.get === 'function' ? ctx.get('pluginManager') : ctx.pluginManager
      if (manager && typeof manager.listBundles === 'function') {
        const list = await manager.listBundles()
        const mine = (list ?? []).find(item => item?.name === 'd01-suite')
        latest = mine?.latestVersion ?? null
      }
    } catch { /* plugin manager unavailable */ }
    if (latest === null) {
      source = 'github'
      try {
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 5000)
        const res = await fetch('https://raw.githubusercontent.com/AeolusJack/d01-cockpit-quant/private-evolution/package.json', { signal: ctrl.signal })
        clearTimeout(timer)
        if (res.ok) {
          const remote = await res.json()
          latest = remote?.version ?? null
        }
      } catch { /* offline */ }
    }
    return {
      ok: true,
      installed,
      latest,
      upToDate: latest === null ? null : cmpVersion(latest, installed) <= 0,
      source,
      checkedAt: Date.now(),
    }
  })

    // Binary assets (community QR + sponsor QR) live in assets/ next to this
    // package; served here so the About card can show them without file access.
    const asset = (name, file) => {
      disposers.push(ctx.webServer.register({
        kind: 'exact',
        path: `${BASE}/asset/${name}`,
        auth: 'anonymous',
        handler: async (req, res) => {
          try {
            const bytes = readFileSync(join(ASSETS_DIR, file))
            res.statusCode = 200
            res.setHeader('content-type', 'image/png')
            res.setHeader('cache-control', 'public, max-age=86400')
            res.end(bytes)
          } catch {
            res.statusCode = 404
            res.end()
          }
        },
      }))
    }
    asset('feishu', 'feishu-group.png')
    asset('sponsor', 'biyapay-usdt.png')
    // human can approve / reject / reset an external takeover from the web UI.
    // Each request opens a short-lived control plane that re-hydrates from the
    // SQLite lease, keeping the UI in sync with a separate MCP process.
    const withControl = fn => {
      const db = openAgentDb(stateDir())
      try {
        return fn(createControlPlane({ db }))
      } finally {
        closeAgentDb(db)
      }
    }
    endpoint('agent', async () => withControl(plane => ({ ok: true, ...plane.status(), audit: plane.auditLog({ limit: 20 }) })))
    endpoint('agent/approve', async () => withControl(plane => plane.approve()), 'POST')
    endpoint('agent/reject', async () => withControl(plane => plane.reject()), 'POST')
    endpoint('agent/reset', async () => withControl(plane => plane.reset()), 'POST')

    endpoint('ashare/screen', async url => {
      try { return await ashareView({ force: url.searchParams.get('force') === '1' }) } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    })

    endpoint('manual/plan', async url => {
      const key = String(url.searchParams.get('key') ?? '').trim().toUpperCase()
      const horizon = url.searchParams.get('horizon') === 'short' ? 'short' : 'swing'
      const snap = lastGood()
      const item = (snap?.instruments ?? []).find(row => row.key === key)
      if (!item) return { ok: false, error: '没有这个标的的当前快照，先刷新盘面。' }
      const price = Number(item.price)
      const atr = item.features?.atr
      const threshold = item.signal?.threshold
      const net = item.signal?.net
      const config = loadConfig()
      const riskPct = config.sizing?.riskPerTrade ?? PAPER_DEFAULTS.riskPerTrade
      const { equity, grossUsed, positions } = markedBook(loadState(), marksOf())
      const research = { sourceDecisionId: item.tradePlan?.decisionId ?? null, sourcePlanId: item.tradePlan?.planId ?? null, executionAllowed: false, evidence: item.evidence, alternative: '等待下一次合格行情', confidence: null }
      if (item.dataQuality !== 'live' || !(Date.now() - item.evidence?.receivedAt < 120000)
        || ![price, atr, threshold, equity, riskPct].every(v => Number.isFinite(v) && v > 0) || !Number.isFinite(net)) {
        return { ok: true, plan: { ...research, key, horizon, action: 'wait', reasons: ['行情、账户或风险输入不足'], note: '等待刷新', positionPct: null } }
      }
      const direction = net >= threshold ? 'long' : net <= -threshold ? 'short' : 'wait'
      if (direction === 'wait') {
        return { ok: true, plan: { key, horizon, action: 'wait', price, atr, net, threshold, ...research, reasons: (item.signal?.contributions ?? []).slice(0, 4).map(row => `${row.id}: ${row.reason ?? row.family}`), invalidation: `净分回到 ±${threshold.toFixed(2)} 以内或出现反向确认事件`, positionPct: 0, note: '现在不在可开仓区间；等价格到关键位、净分过阈值再动手。' } }
      }
      const sign = direction === 'long' ? 1 : -1
      const pullback = horizon === 'swing' ? atr * 0.35 : atr * 0.15
      const stopAtr = horizon === 'swing' ? 1.8 : 1.1
      const targetR = horizon === 'swing' ? 3 : 1.6
      const entry = Math.max(0.01, price - sign * pullback)
      const stop = entry - sign * atr * stopAtr
      const target = entry + sign * Math.abs(entry - stop) * targetR
      if (!(stop > 0 && target > 0)) return { ok: true, plan: { ...research, key, horizon, action: 'wait', note: '保护价无效', positionPct: null } }
      const stopDistance = Math.abs(entry - stop)
      const riskRoom = entryRoom(equity, positions, { key, market: item.market, direction, price: entry, stopDistance }, config.risk, correlations(snap.instruments))
      const sizing = sizeEntry({ equity, price: entry, stopDistance, riskPerTrade: riskPct, grossUsed, openCount: positions.length,
        riskRoom, leverage: config.margin?.leverage, perp: { ...PERP_DEFAULTS, ...config.sizing } })
      const qty = sizing.qty
      if (!qty) return { ok: true, plan: { ...research, key, horizon, action: 'wait', note: '组合风险或最小名义额限制', positionPct: 0 } }
      const notional = qty * entry
      return {
        ok: true,
        plan: {
          key, label: item.label, horizon, action: direction, price, entry, stop, target,
          atr, net, threshold, ...research,
          positionPct: equity ? (notional / equity) * 100 : 0, qty, notional,
          reasons: (item.signal?.contributions ?? []).filter(row => row.direction !== 0).slice(0, 4).map(row => `${row.id}: ${row.reason ?? row.family} · ${row.note ?? ''}`.trim()),
          invalidation: `跌破/站回 ${stop.toFixed(2)}，或收盘价重新收回 ${entry.toFixed(2)} 区间；事件被证伪也退出。`,
          note: direction === 'long' ? '顺多头净分，回踩分批；不要追高。' : '顺空头净分，反弹分批；不要追空。',
        },
      }
    })

    endpoint('snapshot', async (url) => {
    const wantTick = url.searchParams.get('tick') === '1'
    const writer = isLockHeld()
    if (!wantTick || !writer) {
      const cached = lastGood({ fromDisk: !writer })
      if (cached) {
        // Never return the cached snapshot's old session/progress/stats: merge
        // the current session + paper book so run-control is live even between
        // ticks (or when only the disk last-snapshot is available).
        const now = Date.now()
        const fresh = freshSessionView(now)
        return {
          ...cached,
          stats: { ...(cached.stats ?? {}), ...fresh.stats },
          session: fresh.session,
          progress: fresh.progress,
          sessions: fresh.sessions,
          dual: fresh.dual,
          serverNow: now,
          sessionAsOf: now,
          recovery: recoveryStatus(),
          venue: venueInfo(),
          config: publicConfig(),
        }
      }
      if (!writer) return { ok: false, stale: true, instruments: [], session: getSession(), venue: venueInfo(), error: '等待主实例首次快照' }
    }
      return quantSnapshot({ tick: wantTick })
    })
    endpoint('world', async () => worldView({ includeSectors: false }))
    endpoint('world-live', async url => worldView({ includeSectors: false, force: url.searchParams.get('force') === '1' }))
    endpoint('world-live/sectors', async () => ({ ok: true, sectors: await (await worldView({ includeSectors: true })).sectors }))
    setTimeout(() => { if (isLockHeld()) void worldView({ includeSectors: false }).catch(() => {}) }, 2000)
    endpoint('world/sectors', async () => {
      let sectors = await loadSectors().catch(() => [])
      if (!sectors.length) sectors = await loadSectors({ force: true }).catch(() => [])
      return { sectors }
    })
    endpoint('world/override', async () => loadWorldOverride())
    endpoint('autotrain/status', async () => {
      let state = autotrainStatus()
      const cfg = loadConfig()
      const dual = dualEnabled(cfg)
      const paperOnly = cfg.trading?.mode === 'paper'
      const account = dual ? 'paper' : (paperOnly ? '' : null)
      // Auto-train is the paper training track: in dual mode its equity/positions
      // are the paper shadow ledger (paper-parallel.json), not the live primary.
      // 1.0.123: the auto-training card and the paper-shadow session card must
      // agree. Mark the same paper book with the same last-snapshot prices as
      // buildDualView instead of showing autotrain's stale raw cash equity.
      const trainingBook = account !== null ? loadState(account) : loadState()
      let trainingMarks = {}
      try { trainingMarks = marksOf() ?? {} } catch { trainingMarks = {} }
      const markedTraining = account !== null ? markedTrainingView(trainingBook, trainingMarks) : null
      const trainingEquity = markedTraining ? Number(markedTraining.equity) : Number(trainingBook.equity ?? 0)
      const trainingOpenPositions = markedTraining ? markedTraining.openPositions : (state.openPositions ?? [])
      const trainingSource = dual ? 'paper-shadow' : (cfg.trading?.mode === 'paper' ? 'paper' : 'live')
      let trainingSession = dual ? getSession('paper') : (paperOnly ? getSession() : null)
      // 1.0.119: self-heal legacy goal-stop states. The paper session can stop
      // itself on profit/loss/time and pre-1.0.119 left autotrain enabled/running
      // with a stale openPositions list (UI: "训练中 · 模拟盘未运行" + phantom
      // 训练持仓). Reconcile once: journal the stop-flatten closes from the
      // ledger, finalize session trades/review, then end autotrain (passed for
      // profit, failed for loss) and clear openPositions.
      if (account !== null && state.enabled === true && state.status === 'running' && trainingSession && trainingSession.status !== 'running' && state.autoSession !== false) {
        try {
          const book = trainingBook
          const runStart = Number(trainingSession.startedAt ?? state.startedAt ?? 0)
          const runClosed = (book.trades ?? []).filter(t => t && Number(t.closedAt ?? 0) >= runStart && !['risk-derisk', 'risk-lock'].includes(String(t.reason ?? '')))
          const equity = trainingEquity
          try {
            recordAutotrain({ equity, closed: runClosed, trades: book.trades ?? [], openPositions: Object.values(book.positions ?? {}), source: 'paper', adjustRisk: true })
          } catch { /* best effort */ }
          try { if (runClosed.length) finalizeTrades(runClosed.length, account) } catch { /* best effort */ }
          try { autoStopAutotrain(trainingSession.stopReason || 'goal', { equity }) } catch { /* best effort */ }
          state = autotrainStatus()
          trainingSession = account === 'paper' ? getSession('paper') : getSession()
        } catch { /* reconciliation must never break status */ }
      }
      const lastSnap = lastGood() ?? {}
      return {
        ...state, trainingSource, trainingEquity, trainingSession,
        // Current marks for floating PnL (autotrain checkpoint openPositions are
        // stale between ticks); same numbers as the paper-shadow session card.
        openPositions: trainingOpenPositions,
        trainingSessionRunning: trainingSession?.status === 'running',
        trainingAccount: dual ? 'paper' : (cfg.trading?.mode === 'paper' ? 'primary' : null),
        progress: progressOf(state, trainingEquity), evolution: classicEvolutionStatus(),
        // 1.0.113: prove the training/shadow tick is alive from the UI.
        lastShadowTickAt: lastSnap?.shadowTick?.lastAt ?? null,
        lastSnapshotAt: lastSnap?.ts ?? null,
      }
    })
    endpoint('evolution/classic', async () => classicEvolutionStatus())
    endpoint('evolution/self', async () => {
      try { return { ...selfEvolutionView({ stateRoot: stateRoot() }), adaptive: adaptivePolicyView() } } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    })

    endpoint('learning/adaptive', async () => adaptivePolicyView())
    endpoint('learning/adaptive/learn-now', async () => {
      try {
        const r = applyAdaptiveLearning({ trades: loadState('paper')?.trades ?? [], source: 'paper-shadow-500U' })
        logEvent({ kind: 'learning', action: 'adaptive-manual', status: 'ok', note: `在线自适应（手动）处理 ${r.processed} 笔；权重 ${r.weightsChanged?.join(', ') || '—'}${r.tuning ? `；止损×${r.tuning.stopAtrMult} 目标×${r.tuning.target1R}R` : ''}` })
        if (r.changed) {
          try { saveStrategyTrace({ reason: `在线自适应（手动）${r.processed} 笔 · 权重 ${r.weightsChanged?.join(', ') || '调整'}${r.tuning ? ` · 止损×${r.tuning.stopAtrMult} 目标×${r.tuning.target1R}R` : ''}`, source: 'adaptive', plans: [] }) } catch { /* trace best effort */ }
        }
        return { ok: r.ok !== false, ...r, view: adaptivePolicyView() }
      } catch (error) { return { ok: false, error: String(error?.message ?? error).slice(0, 200) } }
    }, 'POST')
    endpoint('flatten-remaining', async () => {
      try { const r = await flattenRemainingLive('manual-flatten-remaining'); return { ok: r.ok !== false, ...r } } catch (error) { return { ok: false, error: String(error?.message ?? error).slice(0, 200) } }
    }, 'POST')
    endpoint('evolution/self/tick', async () => {
      try {
        const classic = await autoEvolveClassic()
        runSelfEvolution({ stateRoot: stateRoot(), now: Date.now() })
        return { ok: true, classic, view: selfEvolutionView({ stateRoot: stateRoot() }) }
      } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    }, 'POST')
    endpoint('evolution/rollback', async () => {
      try { return { ok: true, ...(rollbackStatus(stateRoot()) || {}) } } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    })
    endpoint('evolution/rollback/tick', async () => {
      try { const rollback = await runRollbackMonitor({ stateRoot: stateRoot(), now: Date.now() }); return { ok: true, rollback } } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    }, 'POST')
    endpoint('evolution/consistency', async () => {
      try { return { ok: true, ...(consistencyStatus(stateRoot()) || {}) } } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    })
    endpoint('evolution/consistency/tick', async () => {
      try { const consistency = runConsistencyCheck({ stateRoot: stateRoot(), runtimeRoot: join(import.meta.dirname, '..', '..') }); return { ok: true, consistency } } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    }, 'POST')
    // 1.0.110: the automatic-training tab is a PAPER-TRAINING surface. It must
    // never start/stop the live primary session and must honour the chosen
    // training capital (custom / keep / explicit live-reset). All routes below
    // operate on account='paper' (dual shadow) or the paper-only primary; a
    // live-only setup has no training book and is refused.
    async function startTrainingTrack(body = {}) {
      const cfg = loadConfig()
      const dual = dualEnabled(cfg)
      const paperOnly = cfg.trading?.mode === 'paper'
      if (!dual && !paperOnly) {
        return { ok: false, error: '自动训练只在 paper 训练盘运行：当前是仅实盘（没有 paper shadow）。请先在运行台开启双轨/纸面训练；此操作不会动用实盘资金或实盘会话。', trainingSource: 'live-only' }
      }
      const account = dual ? 'paper' : ''
      const trainingSource = dual ? 'paper-shadow' : 'paper'
      let train = autotrainStatus()
      const ledger = dual ? loadState('paper') : loadState()
      const currentEquity = Number(ledger?.equity ?? 0)
      const rawMode = String(body.capitalMode ?? '').toLowerCase()
      const capMode = rawMode === 'custom' ? 'custom' : rawMode === 'live' ? 'live' : 'keep'
      let capital = currentEquity
      if (capMode === 'custom') {
        capital = Number(body.capitalUsd)
        if (!Number.isFinite(capital) || capital <= 0) return { ok: false, error: '训练资金无效：自定义 U 需要 > 0', capitalSource: capMode }
      } else if (capMode === 'live') {
        capital = await realLiveEquity(currentEquity)
      }
      if (!Number.isFinite(capital) || capital <= 0) return { ok: false, error: '训练资金无效', capitalSource: capMode }
      capital = Number(Math.min(1e7, Math.max(1, capital)).toFixed(4))
      const targetDays = Math.max(1, Math.min(365, Number(body.targetDays ?? train.targetDays ?? 30) || 30))
      const targetProfitPct = Math.max(1, Math.min(200, Number(body.targetProfitPct ?? train.targetProfitPct ?? 8) || 8))
      const minTrades = Math.max(1, Math.min(10000, Number(body.minTrades ?? train.minTrades ?? 30) || 30))
      const maxDrawdownPct = Math.max(1, Math.min(80, Number(body.maxDrawdownPct ?? train.maxDrawdownPct ?? 12) || 12))
      const goals = { profitPct: targetProfitPct, lossPct: maxDrawdownPct, hours: Math.max(1, Math.round(targetDays * 24)), maxTrades: 100000, equity: capital }
      const session = getSession(account)
      const liveEquityNow = venueInfo().live ? await realLiveEquity(currentEquity) : null
      const restartRequested = body.restart === true
      const capitalDiffers = Math.abs(Number(session.baselineEquity ?? 0) - capital) >= 0.01
      const shouldReset = (capMode === 'custom' || capMode === 'live') && (capitalDiffers || restartRequested || session.status !== 'running')
      let restarted = false
      let message = ''
      if (shouldReset) {
        try { if (session.status === 'running') stopSession('autotrain-restart', currentEquity, account) } catch { /* best effort */ }
        resetPaperState(capital, account)
        const started = startSession(goals, account)
        if (!started?.ok) return { ok: false, error: `训练盘启动失败：${started?.error ?? 'unknown'}`, capitalSource: capMode, capitalUsd: capital }
        startAutotrain({ targetDays, targetProfitPct, minTrades, maxDrawdownPct }, capital)
        resetAutotrainCapital(capital, { source: capMode, liveEquity: liveEquityNow })
        setAutoSession(true)
        restarted = true
        const sourceLabel = capMode === 'custom' ? '自定义' : `实盘资金 ${Number(liveEquityNow).toFixed(2)}U（仅作为训练盘基准复制，不动实盘账户）`
        message = `自动训练资金重设为 ${capital}U（${sourceLabel}）；只重置 ${dual ? 'paper shadow 训练盘' : '纸面训练盘'}，live 主轨/实盘会话完全未动`
        logEvent({ kind: 'session', action: 'autotrain-capital', status: 'ok', note: message })
        try { pushMessage({ category: 'system', title: '训练盘资金已重设', body: message, dedupeKey: `autotrain:capital:${Date.now()}` }) } catch { /* best effort */ }
        train = autotrainStatus()
      } else {
        // keep the current training ledger/capital; only start/enable the training track
        if (session.status !== 'running') {
          const started = startSession({ ...goals, equity: currentEquity }, account)
          if (!started?.ok) return { ok: false, error: `训练盘启动失败：${started?.error ?? 'unknown'}`, capitalSource: 'keep' }
        }
        if (train.enabled !== true || train.status !== 'running') startAutotrain({ targetDays, targetProfitPct, minTrades, maxDrawdownPct }, currentEquity)
        setAutoSession(true)
        message = `自动训练已启动：保持当前训练资金 ${currentEquity}U（${dual ? 'paper shadow 训练盘' : '纸面训练盘'}）；未使用/未改动实盘资金与实盘会话`
        logEvent({ kind: 'session', action: 'autotrain-start', status: 'ok', note: message })
        train = autotrainStatus()
      }
      const freshLedger = dual ? loadState('paper') : loadState()
      const trainingEquity = Number(freshLedger?.equity ?? capital)
      const trainingSession = getSession(account)
      // 1.0.113: kick one shadow tick immediately instead of waiting for the
      // 60s loop. Safe with live stopped: buildSnapshot's shadow path only
      // touches the paper account/session and never the live ledger/venue.
      try {
        setTimeout(() => { if (isLockHeld()) void quantSnapshot({ tick: true }).catch(() => {}) }, 700)
      } catch { /* best effort */ }
      return {
        ok: true, ...autotrainStatus(), restarted, capitalSource: capMode, capitalUsd: capital,
        trainingSource, trainingEquity, trainingSession, trainingSessionRunning: trainingSession?.status === 'running',
        trainingAccount: dual ? 'paper' : 'primary', session: trainingSession,
        progress: progressOf(autotrainStatus(), trainingEquity), message,
      }
    }
    endpoint('autotrain/start', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      if ('fast' in body) saveConfig({ training: { ...loadConfig().training, fast: Boolean(body.fast) } })
      return await startTrainingTrack(body)
    }, 'POST')
    // Start/apply training capital. Modes: keep (default; current training book,
    // no reset), custom (use capitalUsd), live (explicitly copy live wallet as
    // training capital — never places orders or changes live session).
    endpoint('autotrain/session/start', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      return await startTrainingTrack({ ...body, restart: body.restart !== false })
    }, 'POST')
    // 1.0.115: closes produced by stop/manual-close happen outside a shadow tick.
    // Journal them into the paper-training autotrain ring so classic evolution
    // (which needs >=5 closed trades) does not starve after a stop/restart.
    function journalTrainingClosed(closed = []) {
      if (!Array.isArray(closed) || !closed.length) return 0
      try {
        const cfg = loadConfig()
        const dual = dualEnabled(cfg)
        const ledger = dual ? loadState('paper') : loadState()
        recordAutotrain({
          equity: Number(ledger.equity ?? 0),
          closed,
          trades: Array.isArray(ledger.trades) ? ledger.trades : [],
          openPositions: Object.values(ledger.positions ?? {}),
          source: 'paper', adjustRisk: true,
        })
        return closed.length
      } catch { return 0 }
    }
    endpoint('autotrain/stop', async () => {
      const cfg = loadConfig()
      const dual = dualEnabled(cfg)
      const paperOnly = cfg.trading?.mode === 'paper'
      const account = dual ? 'paper' : (paperOnly ? '' : null)
      const before = autotrainStatus()
      // 1.0.110: stop ONLY the training (paper) session. The old code called
      // getSession()/stopSession() without an account and stopped the LIVE
      // primary session from the auto-training tab.
      if (account !== null && before.autoSession && getSession(account).status === 'running') {
        const eq = Number((dual ? loadState('paper') : loadState()).equity ?? 0)
        const result = stopSession('autotrain-stop', eq, account)
        let closedByStop = []
        if (result.stopped) {
          if (cfg.exitPolicy?.onStop === 'close') {
            try { closedByStop = dual ? await closePaperShadow(['all'], 'autotrain-stop') : await closePaper(['all'], 'autotrain-stop') } catch { /* best effort */ }
          }
          // Record BEFORE stopAutotrain disables learning; preserves journal &
          // lets classic generate a candidate from the stop-closed trades.
          if (closedByStop.length) journalTrainingClosed(closedByStop)
          logEvent({ kind: 'session', action: 'stop', status: 'autotrain-stop', note: `自动训练停止，仅停止 ${dual ? 'paper shadow' : 'paper'} 训练会话；live 主轨未动` })
        }
      }
      const state = stopAutotrain('manual')
      const eq = Number((dual ? loadState('paper') : loadState()).equity ?? 0)
      const trainingSession = account === null ? null : getSession(account)
      return { ...state, progress: progressOf(state, eq), trainingSource: dual ? 'paper-shadow' : (paperOnly ? 'paper' : 'live'), trainingEquity: eq, trainingSession, trainingSessionRunning: trainingSession?.status === 'running' }
    }, 'POST')
    endpoint('world/override/save', async (url, req) => saveWorldOverride(await readJson(req)), 'POST')
    endpoint('world/inbox', async () => ({ ok: true, items: listInbox(), summary: inboxSummary() }))
    endpoint('world/inbox/scan', async () => {
      const view = await worldView()
      const created = scanQuoteGaps(view.missing)
      if (created.length) pushMessage({ category: 'data', title: `新增 ${created.length} 个行情缺口待确认`, body: created.map(item => item.title.replace('行情缺口：', '')).join('、'), action: { type: 'open-panel', view: 'world' }, dedupeKey: `scan:${new Date().toISOString().slice(0, 10)}` })
      return { ok: true, created }
    }, 'POST')
    endpoint('world/inbox/resolve', async (url, req) => {
      const body = await readJson(req)
      const task = resolveInboxTask(body.id, { action: body.action, payload: body.payload, note: body.note })
      if (task.category === 'quote' && task.status === 'confirmed') {
        const rows = Array.isArray(task.result) ? task.result : [task.result].filter(Boolean)
        saveManualQuotes(rows)
      }
      return { ok: true, task }
    }, 'POST')
    endpoint('world/actors', async () => ({ ok: true, items: listActorDrafts(), summary: actorDraftSummary() }))
    endpoint('world/actors/scan', async () => {
      const result = await scanActorDrafts({ force: true })
      for (const item of result.created ?? []) pushMessage({ category: item.kind === 'policy' ? 'policy' : 'actor', title: `剧本已自动建档 · ${item.actor}`, body: `${item.action} · ${item.headline ?? ''}`, meta: { draftId: item.id }, action: { type: 'open-panel', view: 'world' }, dedupeKey: `draft:${item.id}` })
      return { ok: true, ...result, summary: actorDraftSummary() }
    }, 'POST')
    endpoint('world/actors/confirm', async (url, req) => {
      const body = await readJson(req)
      const scenario = confirmActorDraft(body.id)
      pushMessage({ category: scenario.kind === 'policy' || scenario.kind === 'macro' ? 'policy' : 'actor', title: `剧本已建档 · ${scenario.actor}`, body: `${scenario.action} · ${Math.round((scenario.probability ?? 0) * 100)}% · ${scenario.horizon}`, meta: { id: scenario.id }, action: { type: 'open-panel', view: 'world' }, dedupeKey: `confirmed:${scenario.id}` })
      return { ok: true, scenario }
    }, 'POST')
    endpoint('world/actors/discard', async (url, req) => { const body = await readJson(req); discardActorDraft(body.id); return { ok: true } }, 'POST')
    endpoint('world/actors/auto-confirm', async () => ({ ok: true, ...autoConfirmDrafts({ force: true }) }), 'POST')
    endpoint('messages', async url => {
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 20)))
      const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0))
      const category = url.searchParams.get('category') ?? null
      const unread = url.searchParams.get('unread') === '1'
      return { ok: true, items: listMessages(limit, offset, { category, unread }), summary: messagesSummary(), limit, offset, category, hasMore: listMessages(limit + 1, offset, { category, unread }).length > limit }
    })
    endpoint('messages/read', async (url, req) => { const body = await readJson(req); return { ok: true, summary: body.id ? markRead(body.id) : markAllRead() } }, 'POST')
    endpoint('messages/archive', async (url, req) => archiveMessage((await readJson(req)).id), 'POST')
    endpoint('world/strategy/traces', async () => listStrategyTraces())
    endpoint('experience-cloud', async () => brainView())
    endpoint('world/strategy/trace', async (url, req) => {
      const body = await readJson(req)
      const snapshot = loadState().snapshot ?? {}
      const plans = (snapshot.instruments ?? []).map(item => ({
        key: item.key,
        label: item.label,
        net: item.signal?.net ?? null,
        side: item.signal?.direction ?? null,
        threshold: item.signal?.threshold ?? null,
        stop: item.plan?.stop ?? null,
        target: item.plan?.takeProfit ?? null,
        strategies: (item.signal?.contributions ?? []).slice(0, 3).map(row => row.id),
      })).filter(item => item.net != null).sort((a, b) => Math.abs(b.net) - Math.abs(a.net))
      const world = await worldView({ includeSectors: false }).catch(() => null)
      const state = loadState()
      const train = autotrainStatus()
      const progress = progressOf(train, state.equity)
      const context = {
        ...(body.context ?? {}),
        worldScore: currentWorldScore(),
        pnl: progress.realizedPnl,
        equity: progress.equity,
        session: world?.session ?? null,
        flow: world?.flow ?? null,
        calendar: world?.calendar ?? null,
        linkage: world?.linkage ?? null,
        news: (world?.scenarios?.items ?? []).slice(0, 6).map(item => `${item.actor}: ${item.action}`),
      }
      return saveStrategyTrace({ ...body, plans: Array.isArray(body.plans) && body.plans.length ? body.plans : plans, context })
    }, 'POST')
    endpoint('world/strategy/rollback', async (url, req) => rollbackStrategyTrace((await readJson(req)).id), 'POST')
    endpoint('world/scenarios', async () => ({ ok: true, items: worldScenarios() }))
    endpoint('world/scenarios/save', async (url, req) => {
      const body = await readJson(req)
      // 1.0.121: record the creation-time prices of affected assets so the
      // automatic outcome evaluator can compare creation→now even when no
      // decision event happens between the two moments.
      let baseline = null
      try {
        const snap = lastGood()
        const prices = {}
        const byKey = new Map((snap?.instruments ?? []).map(i => [String(i.key), Number(i.price)]))
        for (const raw of Array.isArray(body.assets) ? body.assets : String(body.assets ?? '').split(/[,，\s]+/)) {
          const asset = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
          if (!asset) continue
          const key = asset.endsWith('USDT') ? asset : `${asset}USDT`
          const price = byKey.get(key)
          if (Number.isFinite(price) && price > 0) prices[key] = price
        }
        if (Object.keys(prices).length) baseline = { at: Date.now(), prices }
      } catch { /* baseline optional */ }
      const scenario = saveWorldScenario(baseline ? { ...body, baseline } : body)
      if (!scenario.confirmed) pushMessage({
        category: scenario.kind === 'policy' || scenario.kind === 'macro' ? 'policy' : 'actor',
        title: `新${scenario.kind === 'policy' || scenario.kind === 'macro' ? '政策' : '人物'}剧本待确认`,
        body: `${scenario.actor} · ${scenario.action} · ${Math.round((scenario.probability ?? 0) * 100)}% · ${scenario.horizon}`,
        meta: { id: scenario.id, impact: scenario.impact },
        action: { type: 'open-panel', view: 'world' },
        dedupeKey: `scenario:${scenario.id}`,
      })
      return scenario
    }, 'POST')
    endpoint('world/scenarios/delete', async (url, req) => removeWorldScenario((await readJson(req)).id), 'POST')
    endpoint('world/scenarios/outcome', async (url, req) => { const body = await readJson(req); return recordScenarioOutcome(body.id, body.result) }, 'POST')
    // 1.0.121: manual trigger for the same automatic settlement run by the
    // memory loop / world view (horizon windows 24h/7d/30d).
    endpoint('world/scenarios/auto-evaluate', async () => {
      const snap = lastGood()
      const result = autoSettleScenarios({ instruments: snap?.instruments ?? [], force: false })
      try { if (result.evaluated) logEvent({ kind: 'world', action: 'auto-settle', status: 'ok', note: `自动结算 ${result.evaluated} 条：命中 ${result.hit} / 未中 ${result.miss} / 无效 ${result.flat}；跳过 ${result.skipped}` }) } catch { /* log optional */ }
      return { ok: true, ...result, learning: scenarioLearningSnapshot() }
    }, 'POST')
    endpoint('world/events', async () => eventView())
    endpoint('world/events/save', async (url, req) => saveEvent(await readJson(req)), 'POST')
    endpoint('world/events/delete', async (url, req) => removeEvent((await readJson(req)).id), 'POST')
    endpoint('world/events/scan', async () => {
      const view = await worldView({ includeSectors: false }).catch(() => null)
      const result = ingestNewsEvents(view?.news ?? [])
      logEvent({ kind: 'world', action: 'events-scan', status: 'ok', note: `扫描 ${result.scanned} 条，新增 ${result.created} 条` })
      return { ok: true, ...result, view: eventView() }
    }, 'POST')
    endpoint('world/events/auto-scan', async () => ({ ok: true, ...(await autoIngestNews()), view: eventView() }), 'POST')
    endpoint('world/events/confirm', async (url, req) => {
      const body = await readJson(req)
      const result = confirmEvents(body.ids ?? [])
      logEvent({ kind: 'world', action: 'events-confirm', status: 'ok', note: `确认 ${result.confirmed} 条` })
      return { ok: true, ...result, view: eventView() }
    }, 'POST')

    const settings = params => {
      const patch = {}
      const num = value => (value === null || value === '' ? null : Number(value))
      if (params.has('onStop')) patch.exitPolicy = { onStop: params.get('onStop') === 'close' ? 'close' : 'keep' }
      if (params.has('margin') || params.has('leverage')) {
        const current = loadConfig().margin
        patch.margin = {
          mode: params.get('margin') === 'cross' ? 'cross' : (params.get('margin') === 'isolated' ? 'isolated' : current.mode),
          leverage: Number.isFinite(num(params.get('leverage'))) ? num(params.get('leverage')) : current.leverage,
        }
      }
      if (params.has('takerBps') || params.has('slippageBps') || params.has('fundingAware')) {
        const current = loadConfig().fees
        patch.fees = {
          takerBps: Number.isFinite(num(params.get('takerBps'))) ? num(params.get('takerBps')) : current.takerBps,
          slippageBps: Number.isFinite(num(params.get('slippageBps'))) ? num(params.get('slippageBps')) : current.slippageBps,
          fundingAware: params.has('fundingAware') ? params.get('fundingAware') === '1' : current.fundingAware,
        }
      }
      if (params.has('uiMode') || params.has('uiTabs') || params.has('uiTop') || params.has('uiMenuV2')) {
        const current = loadConfig().ui ?? {}
        const rawMode = params.get('uiMode')
        const mode = ['simple', 'pro', 'custom'].includes(rawMode) ? rawMode : (current.mode ?? 'pro')
        const list = key => String(params.get(key) ?? '').split(',').map(item => item.trim()).filter(Boolean).slice(0, 30)
        patch.ui = {
          ...current,
          mode,
          ...(params.has('uiTabs') ? { tabs: list('uiTabs') } : {}),
          ...(params.has('uiTop') ? { top: list('uiTop') } : {}),
          ...(params.has('uiMenuV2') ? { menuV2: params.get('uiMenuV2') === '1' } : {}),
        }
      }
      if (params.has('universe')) {
        const list = String(params.get('universe') ?? '').split(',').map(item => item.trim().toUpperCase()).filter(Boolean)
        // Full-market pool (~172 OKX USDT perps incl. stocks/ETFs/commodities).
        // 300 is the hard bound; the old 40 silently dropped most of the pool.
        patch.universe = normalizeUniverseKeys(list)
      }
      if (Object.keys(CONTROL_PARAMS).some(key => params.has(key))) {
        // Classic × model arbitration config (see yuanxi/arbitration.js).
        // Empty controlMode => legacy (stored as mode:'' so deepMerge can clear).
        const control = controlPatchFromParams(params, loadConfig().yuanxi ?? {})
        if (control) patch.yuanxi = { ...(patch.yuanxi ?? {}), control }
      }
      if (params.has('venue') || params.has('okxSimulated') || params.has('testnet') || params.has('liveEnabled')) {
        const current = loadConfig().trading
        patch.trading = {
          ...current,
          venue: params.get('venue') === 'binance' ? 'binance' : params.get('venue') === 'okx' ? 'okx' : current.venue,
          testnet: params.has('testnet') ? params.get('testnet') === '1' : current.testnet,
          liveEnabled: params.has('liveEnabled') ? params.get('liveEnabled') === '1' : current.liveEnabled,
          okx: {
            ...(current.okx ?? {}),
            simulated: params.has('okxSimulated') ? params.get('okxSimulated') === '1' : (current.okx?.simulated !== false),
          },
        }
      }
      if (params.has('llmEnabled') || params.has('llmInterval') || params.has('llmBaseUrl') || params.has('llmModel') || params.has('llmKey') || params.has('llmMaxTweak')
        || params.has('llmStyle') || params.has('llmAllowGate') || params.has('llmAllowFreeze') || params.has('llmAllowTrail') || params.has('llmMaxCalls')
        || params.has('llmFallbackModel') || params.has('llmKeepAudit') || params.has('llmAuditMax')) {
        const current = loadConfig().llm
        patch.llm = {
          enabled: params.has('llmEnabled') ? params.get('llmEnabled') === '1' : current.enabled,
          intervalMin: Number.isFinite(num(params.get('llmInterval'))) ? num(params.get('llmInterval')) : current.intervalMin,
          baseUrl: params.get('llmBaseUrl') || current.baseUrl,
          model: params.get('llmModel') || current.model,
          fallbackModel: params.get('llmFallbackModel') || current.fallbackModel || 'deepseek-chat',
          apiKey: params.get('llmKey') || current.apiKey,
          maxTweak: Number.isFinite(num(params.get('llmMaxTweak'))) ? num(params.get('llmMaxTweak')) : current.maxTweak,
          style: ['balanced', 'contrarian', 'trend'].includes(params.get('llmStyle')) ? params.get('llmStyle') : current.style,
          allowGate: params.has('llmAllowGate') ? params.get('llmAllowGate') === '1' : current.allowGate,
          allowFreeze: params.has('llmAllowFreeze') ? params.get('llmAllowFreeze') === '1' : current.allowFreeze,
          allowTrail: params.has('llmAllowTrail') ? params.get('llmAllowTrail') === '1' : current.allowTrail,
          maxCallsPerHour: Number.isFinite(num(params.get('llmMaxCalls'))) ? num(params.get('llmMaxCalls')) : current.maxCallsPerHour,
          keepAudit: params.has('llmKeepAudit') ? params.get('llmKeepAudit') === '1' : current.keepAudit !== false,
          auditMax: Number.isFinite(num(params.get('llmAuditMax'))) ? num(params.get('llmAuditMax')) : current.auditMax ?? 200,
          maxTokens: current.maxTokens,
          timeoutMs: current.timeoutMs,
        }
      }
      if (params.has('negativeAction') || params.has('drawdownPct') || params.has('velocityPct') || params.has('fundingApr') || params.has('basisBps')) {
        const current = loadConfig().risk.negative
        patch.risk = {
          ...loadConfig().risk,
          negative: {
            action: params.get('negativeAction') || current.action,
            drawdownPct: Number.isFinite(num(params.get('drawdownPct'))) ? num(params.get('drawdownPct')) : current.drawdownPct,
            velocityPct: Number.isFinite(num(params.get('velocityPct'))) ? num(params.get('velocityPct')) : current.velocityPct,
            fundingApr: Number.isFinite(num(params.get('fundingApr'))) ? num(params.get('fundingApr')) : current.fundingApr,
            basisBps: Number.isFinite(num(params.get('basisBps'))) ? num(params.get('basisBps')) : current.basisBps,
          },
        }
      }
      if (params.has('positiveAction') || params.has('givebackPct') || params.has('armPct')) {
        const config = loadConfig()
        patch.risk = {
          ...(patch.risk ?? config.risk),
          positive: {
            action: params.get('positiveAction') || config.risk.positive.action,
            givebackPct: Number.isFinite(num(params.get('givebackPct'))) ? num(params.get('givebackPct')) : config.risk.positive.givebackPct,
            armPct: Number.isFinite(num(params.get('armPct'))) ? num(params.get('armPct')) : config.risk.positive.armPct,
          },
        }
      }
      if (params.has('archiveDir') || params.has('archiveEnabled') || params.has('archiveKeepDays')) {
        const current = loadConfig().archive ?? {}
        patch.archive = {
          dir: params.has('archiveDir') ? (params.get('archiveDir') || null) : (current.dir ?? null),
          enabled: params.has('archiveEnabled') ? params.get('archiveEnabled') === '1' : current.enabled !== false,
          keepDays: Number.isFinite(num(params.get('archiveKeepDays'))) ? num(params.get('archiveKeepDays')) : (current.keepDays ?? 0),
        }
      }
      if (params.has('capitalSource') || params.has('capitalVenue') || params.has('manualUsd') || params.has('useFraction')) {
        const current = loadConfig().capital ?? {}
        patch.capital = {
          source: params.get('capitalSource') === 'venue' ? 'venue' : (params.has('capitalSource') ? 'manual' : (current.source ?? 'manual')),
          venue: params.get('capitalVenue') === 'binance' ? 'binance' : (params.has('capitalVenue') ? 'okx' : (current.venue ?? 'okx')),
          manualUsd: Number.isFinite(num(params.get('manualUsd'))) ? num(params.get('manualUsd')) : (current.manualUsd ?? 100000),
          useFraction: Number.isFinite(num(params.get('useFraction'))) ? num(params.get('useFraction')) : (current.useFraction ?? 1),
        }
      }
      if (params.get('reset') === '1') {
        resetConfig()
        logEvent({ kind: 'config', action: 'reset', status: 'ok', note: 'settings reset to defaults' })
        return { ok: true, config: publicConfig() }
      }
      if (Object.keys(patch).length) {
        saveConfig(patch)
        logEvent({ kind: 'config', action: 'save', status: 'ok', reason: Object.keys(patch)[0] ?? 'config', note: Object.keys(patch).join(' · ') })
      }
      return { ok: true, config: publicConfig() }
    }
    endpoint('config', async url => {
      if (url.searchParams.has('llmKey')) return { ok: false, error: '请通过设置页保存' }
      return settings(url.searchParams)
    })
    endpoint('config/save', async (_url, req) => settings(new URLSearchParams(await readJson(req))), 'POST')

    endpoint('config/strategy-runtime', async (_url, req) => {
      const body = await readJson(req)
      const mode = ['normal', 'reverse', 'shadow'].includes(body.mode) ? body.mode : null
      if (!mode) return { ok: false, error: 'mode 必须是 normal / reverse / shadow' }
      saveConfig({ strategy_runtime: { transform_mode: mode } })
      logEvent({ kind: 'config', action: 'strategy-runtime', status: 'ok', note: `执行模式：${mode}` })
      return { ok: true, mode, config: publicConfig() }
    }, 'POST')

    endpoint('keys', async (_url, req) => {
      const params = new URLSearchParams(await readJson(req))
      const current = loadConfig().trading
      const patch = { trading: { ...current, okx: { ...(current.okx ?? {}) } } }
      // 只接受「真的新值」：空串代表「这次没改」，掩码代表「原样回显」，都不能覆盖已存密钥。
      const wanted = name => {
        if (!params.has(name)) return null
        const value = String(params.get(name) ?? '').trim()
        if (!value || isMasked(value)) return null
        return value
      }
      const key = wanted('key')
      const secret = wanted('secret')
      const okxKey = wanted('okxKey')
      const okxSecret = wanted('okxSecret')
      const okxPassphrase = wanted('okxPassphrase')
      if (key) patch.trading.apiKey = key
      if (secret) patch.trading.apiSecret = secret
      if (params.has('testnet')) patch.trading.testnet = params.get('testnet') === '1'
      if (params.has('liveEnabled')) patch.trading.liveEnabled = params.get('liveEnabled') === '1'
      if (okxKey) patch.trading.okx.apiKey = okxKey
      if (okxSecret) patch.trading.okx.apiSecret = okxSecret
      if (okxPassphrase) patch.trading.okx.passphrase = okxPassphrase
      if (params.has('okxSimulated')) patch.trading.okx.simulated = params.get('okxSimulated') === '1'
      if (params.get('clear')) clearSecrets(params.get('clear'))
      const touched = ['key', 'secret', 'testnet', 'liveEnabled', 'okxKey', 'okxSecret', 'okxPassphrase', 'okxSimulated']
        .filter(name => params.has(name))
      const applied = [key && 'bnKey', secret && 'bnSecret', okxKey && 'okxKey', okxSecret && 'okxSecret', okxPassphrase && 'okxPassphrase']
        .filter(Boolean)
      if (touched.length) {
        saveConfig(patch)
        const secrets = secretsOf()
        logEvent({
          kind: 'venue',
          action: 'keys',
          status: secrets.okxKey || secrets.key ? 'configured' : 'cleared',
          note: applied.length ? applied.join(', ') : 'no new secret supplied',
        })
      }
      return { ok: true, applied, config: publicConfig(), venue: venueInfo() }
    }, 'POST')

    endpoint('venue/test', async (url) => {
      const venue = url.searchParams.get('venue') === 'binance'
        ? 'binance'
        : url.searchParams.get('venue') === 'okx' ? 'okx' : (venueInfo().venue ?? 'okx')
      const result = venue === 'okx' ? await okxTest() : await venueTest()
      logEvent({ kind: 'venue', action: 'test', status: result.ok ? 'ok' : 'error', note: `${venue}${result.ok ? ` 延迟 ${result.latencyMs}ms` : ` ${String(result.error ?? '').slice(0, 140)}`}` })
      return result
    })

    endpoint('venue/apply', async () => {
      const config = loadConfig()
      const symbols = universeOf(config)
      if ((config.trading?.venue ?? 'okx') === 'okx') {
        const rows = await okxApplySettings(symbols, config)
        const ok = rows.filter(row => row.ok).length
        logEvent({ kind: 'venue', action: 'apply', status: 'ok', note: `${ok}/${rows.length} 个合约已下发 ${config.margin.leverage}x / ${config.margin.mode}（OKX）` })
        return { ok: true, rows, margin: config.margin, venue: 'okx' }
      }
      const perps = symbols.filter(key => {
        const def = defOf(key)
        return Boolean(def && def.kind !== 'index' && def.market !== 'cn')
      })
      const rows = await applySettings(perps, config)
      logEvent({ kind: 'venue', action: 'apply', status: 'ok', note: `${rows.length} 个合约已下发 ${config.margin.leverage}x / ${config.margin.mode}（币安）` })
      return { ok: true, rows, margin: config.margin, venue: 'binance' }
    })

    endpoint('venue/positions', async (url) => {
      const venue = url.searchParams.get('venue') ?? venueInfo().venue ?? 'okx'
      try {
        if (venue === 'okx') {
          const [list, bal] = await Promise.all([okxPositions(), okxBalance()])
          return { ok: true, venue, positions: list, balance: bal }
        }
        const [list, bal] = await Promise.all([venuePositions(), venueBalance()])
        return { ok: true, venue, positions: list, balance: bal }
      } catch (error) {
        return { ok: false, venue, error: String(error?.message ?? error), positions: [], balance: null }
      }
    })

    endpoint('venue/instruments', async (url) => {
      const venue = url.searchParams.get('venue') ?? 'okx'
      if (venue !== 'okx') return { ok: true, venue, contracts: [] }
      const map = await okxInstruments()
      return { ok: true, venue, count: map.size, sample: [...map.keys()].filter(id => /^(NVDA|TSLA|BTC|ETH|SPY|QQQ|SPCX)-/.test(id)).slice(0, 12) }
    })

    // 1.0.108: make the three books + live-equity guard explicit. `equity/stats`
    // are the primary mirror ledger (full round trips only).
    const sessionGuardFor = (fresh, capital) => {
      const liveEquity = Number(capital?.equity ?? capital?.plan?.equity ?? 0)
      const liveGate = liveEquityGate(liveEquity, loadConfig().risk?.minLiveEquityUsd)
      const statsObj = fresh.stats || {}
      return {
        statsObj,
        books: { primary: Number(fresh.equity ?? 0), live: liveEquity || null },
        statsBasis: statsObj.statsBasis ?? 'full round trips only; partial risk cuts reported separately',
        liveGuard: { blocked: venueInfo().live && liveEquity > 0 && liveGate.blocked, minLiveEquityUsd: liveGate.minLiveEquityUsd, equity: liveEquity || null, reason: venueInfo().live && liveEquity > 0 && liveGate.reason ? `${liveGate.reason}纸面训练继续。` : null },
      }
    }
    endpoint('session', async () => {
      const fresh = freshSessionView()
      const capital = await capitalPlan()
      const sg = sessionGuardFor(fresh, capital)
      return {
        progress: fresh.progress, serverNow: fresh.asOf,
        session: fresh.session, equity: fresh.equity, stats: sg.statsObj,
        sessions: fresh.sessions, dual: fresh.dual,
        venue: venueInfo(), config: publicConfig(), capital,
        books: sg.books, statsBasis: sg.statsBasis, liveGuard: sg.liveGuard,
      }
    })

    endpoint('capital', async (url) => ({
      plan: await capitalPlan({ force: url.searchParams.get('force') === '1' }),
      venue: await venueCapital({ force: url.searchParams.get('force') === '1' }),
    }))

    endpoint('defaults', async () => ({ ...historyDefaults(), current: loadConfig().startGoals ?? null }))

    endpoint('defaults/apply', async (_url, req) => {
      const body = await readJson(req)
      const input = body?.goals ?? body ?? {}
      const next = {
        profitPct: Number(input.profitPct) > 0 ? Number(input.profitPct) : null,
        lossPct: Number(input.lossPct) > 0 ? Number(input.lossPct) : null,
        hours: Number(input.hours) > 0 ? Number(input.hours) : null,
        maxTrades: Number(input.maxTrades) > 0 ? Number(input.maxTrades) : null,
      }
      if (Object.values(next).every(value => value === null)) {
        return { ok: false, error: '没有可用的默认值（历史样本不足，或参数为空）' }
      }
      const config = loadConfig()
      const merged = {
        profitPct: next.profitPct ?? config.startGoals?.profitPct ?? 3,
        lossPct: next.lossPct ?? config.startGoals?.lossPct ?? 2,
        hours: next.hours ?? config.startGoals?.hours ?? 24,
        maxTrades: next.maxTrades ?? config.startGoals?.maxTrades ?? 40,
      }
      saveConfig({ startGoals: merged })
      logEvent({ kind: 'config', action: 'apply', status: 'ok', reason: 'startGoals', note: `默认参数改为 止盈 ${merged.profitPct}% · 止损 ${merged.lossPct}% · ${merged.hours}h · ${merged.maxTrades} 笔` })
      return { ok: true, startGoals: merged, config: publicConfig() }
    }, 'POST')

    endpoint('start', async (url) => {
      // Dual-track entry (task-54): both = live primary + parallel paper shadow.
      // Explicit target only; paper-only/live-only legacy flow below is unchanged.
      const targetRaw = String(url.searchParams.get('target') ?? '').trim().toLowerCase()
      const target = ['paper', 'live', 'both'].includes(targetRaw) ? targetRaw : ''
      const targetConfig = loadConfig()
      if (target === 'both') return await startBothTrack(url)
      if (target === 'paper' && dualEnabled(targetConfig)) return await startPaperShadowTrack(url)
      if (target === 'live' && targetConfig.trading?.mode !== 'live') {
        return { ok: false, code: 'live_mode_required', error: '当前是模拟盘模式；/start?target=live 不会自动从 paper 切到 live。请用 /start?target=both（confirm=1）或 models/activate target=live。' }
      }
      // A new explicit run must not inherit a previous 50101/reconcile failure.
      resetReconcile()
      // Use the cached venue balance so the button responds immediately; the
      // panel can force a refresh separately when keys/venue change.
      const plan = await capitalPlan({ force: false })
      const paper = loadState()
      const paperStart = Number(paper.startEquity ?? PAPER_DEFAULTS.startEquity)
      // 「按总资金做仓位」只有在账本本金就是这个数时才成立，否则 1% 会被算在旧本金上。
      if (getSession().status !== 'running' && canInitializeCapital(paper, plan) && !pendingOrders().length) {
        resetPaperState(plan.equity)
        logEvent({ kind: 'capital', action: 'resize', status: 'ok', note: `本金 ${paperStart} → ${plan.equity} U（${plan.note}）` })
      }
      let { equity } = equityNow()
      // 1.0.109: in live mode the session baseline/loss limit must use REAL
      // exchange equity, not the paper mirror; otherwise a real -14% loss can
      // sit under a paper -8% reading and never trigger the configured stop.
      if (venueInfo().live && target !== 'paper') {
        try {
          const info = venueInfo()
          const w = info.venue === 'okx' ? await okxBalance() : await venueBalance()
          const realEq = Number.isFinite(Number(w?.balance)) ? Number(w.balance) : Number(w?.available ?? 0)
          if (realEq > 0) equity = realEq
        } catch { /* fall back to ledger */ }
      }
      const extreme = ['1', 'true', 'yes'].includes(String(url.searchParams.get('extreme') ?? '').toLowerCase())
      const result = startSession({
        profitPct: url.searchParams.get('profit'),
        lossPct: url.searchParams.get('loss'),
        hours: url.searchParams.get('hours'),
        maxTrades: url.searchParams.get('trades'),
        equity,
        extreme,
      })
      const config = loadConfig()
      if (config.margin && venueInfo().live) {
        const symbols = universeOf(config).filter(key => {
          const def = defOf(key)
          return Boolean(def && def.kind !== 'index' && def.market !== 'cn')
        })
        const apply = venueInfo().venue === 'okx' ? okxApplySettings : applySettings
        apply(symbols, config).catch(() => null)
      }
      try {
        captureSession('start', result.session, {
          configHash: configFingerprint(config),
          transform: config.strategy_runtime?.transform_mode ?? 'normal',
          live: venueInfo().live === true,
        })
      } catch { /* memory capture must not block a start */ }
      logEvent({
        kind: 'session',
        action: 'start',
        status: 'running',
        note: `${extreme ? '极端模式 · ' : ''}止盈 ${result.session?.goals?.profitPct ?? '—'}% · 止损 ${result.session?.goals?.lossPct ?? '—'}% · 周期 ${result.session?.goals?.hours ?? '—'}h · 最多 ${result.session?.goals?.maxTrades ?? '—'} 笔`,
      })
      const fresh = freshSessionView()
      return { ...result, primary: target === 'paper' && targetConfig.trading?.mode === 'paper' ? 'paper' : (targetConfig.trading?.mode === 'live' ? 'live' : targetConfig.trading?.mode === 'paper' ? 'paper' : 'paper'), sessions: fresh.sessions, dual: fresh.dual }
    })

    endpoint('stop', async (url) => {
      const reason = url.searchParams.get('reason') ?? 'manual'
      const config = loadConfig()
      const targetRaw = String(url.searchParams.get('target') ?? '').trim().toLowerCase()
      const target = ['paper', 'live', 'both'].includes(targetRaw) ? targetRaw : ''
      const dual = dualEnabled(config)
      const modeLive = config.trading?.mode === 'live'
      // Stop ONLY the paper shadow (dual) — live primary untouched.
      if (target === 'paper' && dual) {
        const paperResult = await stopPaperShadow(reason)
        const fresh = freshSessionView()
        return {
          ...paperResult, closed: (paperResult.closed ?? []).length,
          target: 'paper', primary: 'live', paperStopped: paperResult.stopped === true, paperClosed: (paperResult.closed ?? []).length,
          sessions: fresh.sessions, dual: fresh.dual, progress: fresh.progress,
        }
      }
      // target=paper on a live-only setup: there is no paper track to stop.
      if (target === 'paper' && modeLive) {
        const fresh = freshSessionView()
        return { stopped: false, stoppedAny: false, idempotent: true, target: 'paper', primary: 'live', error: 'paper shadow 未启用（parallelPaper=false）', sessions: fresh.sessions, dual: fresh.dual, progress: fresh.progress }
      }
      // Primary stop (paper-only or live primary; default/live/both).
      const { equity, state } = equityNow()
      const result = stopSession(reason, equity)
      let primaryOut
      // Idempotent: if the run was already stopped (e.g. a goal boundary fired,
      // then a stale panel poll asked to stop again), do not close positions a
      // second time and do not log a spurious session event.
      if (result.stopped) {
        let closed = []
        if (config.exitPolicy?.onStop === 'close' && Object.keys(state.positions).length) {
          closed = await closePaper(['all'], 'session-stop')
        }
        // 1.0.109: even when the tracked ledger is now flat, close any leftover
        // exchange position (lot residue / untracked fill / late settlement).
        let leftover = null
        if (config.exitPolicy?.onStop === 'close' && venueInfo().live) {
          try { leftover = await flattenRemainingLive('session-stop:manual') } catch { /* best effort */ }
        }
        logEvent({ kind: 'session', action: 'stop', status: reason, note: `权益 ${Math.round(equity)} U${closed.length ? ` · 平掉 ${closed.length} 个仓位` : ''}${leftover?.acted?.length ? ` · 强平残留 ${leftover.acted.filter(a => a.action === 'close-remote').length}/${leftover.acted.length}` : ''}` })
        try { captureSession('stop', result.session, { reason, equity }) } catch { /* never block */ }
        primaryOut = { ...result, closed: closed.length, leftover }
      } else {
        // Already stopped: surface the existing review without mutating anything.
        primaryOut = { ...result, closed: 0, idempotent: true }
      }
      let paperStopped = false
      let paperClosed = 0
      if (target === 'both') {
        // Stop the paper shadow independently too (its own exitPolicy flatten only).
        if (dual && getSession('paper').status === 'running') {
          const paperResult = await stopPaperShadow(reason)
          paperStopped = paperResult.stopped === true
          paperClosed = (paperResult.closed ?? []).length
          if (paperClosed) journalTrainingClosed(paperResult.closed)
        }
      }
      // `target=both` in paper-only is just the primary paper stop (no live track).
      try {
        const snap = await quantSnapshot({ tick: false })
        const fresh = freshSessionView()
        return {
          ...primaryOut, review: snap.review ?? null, target: target || (modeLive ? 'live' : 'paper'),
          primary: modeLive ? 'live' : 'paper', paperStopped, paperClosed,
          sessions: fresh.sessions, dual: fresh.dual, progress: fresh.progress,
        }
      } catch {
        return { ...primaryOut, target: target || (modeLive ? 'live' : 'paper'), paperStopped, paperClosed }
      }
    })

    endpoint('close', async (url) => {
      const key = url.searchParams.get('key')
      const targetRaw = String(url.searchParams.get('target') ?? '').trim().toLowerCase()
      const target = ['paper', 'live', 'both'].includes(targetRaw) ? targetRaw : ''
      const config = loadConfig()
      const dual = dualEnabled(config)
      const modeLive = config.trading?.mode === 'live'
      // target=paper: close ONLY the paper shadow (never the live ledger/venue).
      if (target === 'paper') {
        if (dual) {
          const paperTrades = await closePaperShadow(key ? [key] : ['all'], 'manual-close')
          journalTrainingClosed(paperTrades)
          const fresh = freshSessionView()
          return {
            ok: true, target: 'paper', primary: 'live', trades: paperTrades, paperTrades,
            stats: fresh.sessions?.paper?.stats ?? fresh.stats, session: fresh.sessions?.paper?.session ?? null,
            progress: fresh.sessions?.paper?.progress ?? null, sessions: fresh.sessions, dual: fresh.dual, serverNow: fresh.asOf,
          }
        }
        if (modeLive) {
          const fresh = freshSessionView()
          return { ok: false, code: 'paper_track_inactive', error: 'paper shadow 未启用（parallelPaper=false）；未平任何仓位', target: 'paper', sessions: fresh.sessions, dual: fresh.dual }
        }
        // paper-only: target=paper is the primary paper ledger → legacy closePaper below.
      }
      if (target === 'live' && !modeLive) {
        const fresh = freshSessionView()
        return { ok: false, code: 'live_track_inactive', error: '当前是模拟盘模式；target=live 不会平 paper 账本，也不存在 live 轨', target: 'live', sessions: fresh.sessions, dual: fresh.dual }
      }
      if (target === 'both') {
        // Paper shadow first (isolated, no real orders), then live primary via closePaper.
        const paperTrades = dual ? await closePaperShadow(key ? [key] : ['all'], 'manual-close') : []
        journalTrainingClosed(paperTrades)
        const trades = await closePaper(key ? [key] : ['all'], 'manual-close')
        const fresh = freshSessionView()
        return {
          ok: true, target: 'both', primary: modeLive ? 'live' : 'paper', trades, paperTrades,
          stats: fresh.stats, session: fresh.session, progress: fresh.progress, serverNow: fresh.asOf,
          sessions: fresh.sessions, dual: fresh.dual,
        }
      }
      const trades = await closePaper(key ? [key] : ['all'], 'manual-close')
      if (!modeLive) journalTrainingClosed(trades) // paper-only primary is the training book
      // Return the fresh run-control projection immediately (manual close
      // increments session.trades for a running session; stop-flatten does not).
      const fresh = freshSessionView()
      return { ok: true, target: target || (modeLive ? 'live' : 'paper'), primary: modeLive ? 'live' : 'paper', trades, stats: fresh.stats, session: fresh.session, progress: fresh.progress, sessions: fresh.sessions, dual: fresh.dual, serverNow: fresh.asOf }
    })

    endpoint('execution', async (url) => {
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? '40')))
      return { ...recentEvents(limit), orders: orderView(limit), venue: venueInfo(), user: userStrategyInfo(), session: getSession().status, config: publicConfig() }
    })

    endpoint('catalog', async () => ({ strategies: catalogOf(), paper: paperDefaults() }))

    // ---- archive: the long-term record used for strategy evolution ----
    endpoint('archive', async (url) => {
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? '60')))
      // 1.0.114: only the sessions actually running now may be labelled running;
      // old superseded archive rows are finalized as stopped on read.
      const activeIds = [getSession(), getSession('paper')].filter(s => s?.status === 'running').map(s => String(s.startedAt))
      return { stats: archiveStats(), sessions: listSessions(limit, { activeIds }), activeIds }
    })

    endpoint('archive/session', async (url) => {
      const id = url.searchParams.get('id')
      const activeIds = [getSession(), getSession('paper')].filter(s => s?.status === 'running').map(s => String(s.startedAt))
      const session = getArchivedSession(id, { activeIds })
      if (!session) return { ok: false, error: 'not found' }
      return { ok: true, session, trades: tradesOf(new Date(session.startedAt ?? Date.now()).toISOString().slice(0, 10)) }
    })

    endpoint('archive/trades', async (url) => ({ trades: tradesOf(url.searchParams.get('day')) }))

    endpoint('archive/prune', async () => prune())

    endpoint('research/flow', async url => {
      const key = url.searchParams.get('key') ?? 'BTCUSDT'
      if (!['BTCUSDT', 'ETHUSDT'].includes(key)) return { ok: false, error: '缺少可比现货与合约' }
      const [spot, perp] = await Promise.allSettled([cryptoBars(key, '1h', 170), perpBars(key, '1h', 170)])
      return { ok: true, key, windows: flowWindows(spot.value ?? [], perp.value ?? []) }
    })

    endpoint('research/replay', async url => {
      const key = url.searchParams.get('key') ?? 'BTCUSDT'
      const def = defOf(key)
      if (!def) return { ok: false, error: '合约不在研究标的列表' }
      if (def.kind === 'index' || def.market === 'cn') return { ok: false, error: '研究回放只支持永续合约（OKX USDT perp）' }
      const { fees, strategies } = loadConfig()
      const bars = await perpBars(def.symbol, '1h', 420)
      return replayInWorker({ key, bars, fees, strategies, now: Date.now() })
    })

    endpoint('backtest', async (url) => {
      const key = url.searchParams.get('key') ?? 'BTCUSDT'
      const limit = Number(url.searchParams.get('limit') ?? '700')
      const step = Number(url.searchParams.get('step') ?? '1')
      return runBacktest(key, limit, step)
    })

    /** Shadow comparison: the same bars run normal vs reversed, on one fetch. */
    endpoint('backtest/compare', async (url) => {
      const key = url.searchParams.get('key') ?? 'BTCUSDT'
      const limit = Number(url.searchParams.get('limit') ?? '700')
      const step = Number(url.searchParams.get('step') ?? '1')
      const def = defOf(key) ?? UNIVERSE[0]
      const config = loadConfig()
      const bars = def.market === 'cn'
        ? await ashareBars(def.secid ?? def.key, limit, 101)
        : await perpBars(def.symbol, '1h', limit)
      const normal = buildBacktest(def, config, bars, step)
      const reverse = buildBacktest(def, config, bars, step, 'reverse')
      return { ok: true, symbol: normal.symbol, market: normal.market, normal, reverse }
    })

    endpoint('llm/test', async () => {
      const snap = lastGood()
      if (!snap) return { ok: false, error: '还没有行情快照，先刷新一次' }
      const answer = await brainAsk('test')
      logEvent({ kind: 'llm', action: 'test', status: answer.ok ? 'ok' : 'error', note: answer.ok ? `${answer.stance ?? answer.bias} · ${answer.tape ?? answer.note ?? ''}` : String(answer.error).slice(0, 160), latencyMs: answer.latencyMs })
      return answer
    })

    /** The brain's last verdict plus how the cadence currently stands. */
    endpoint('brain', async () => {
      const snap = lastGood()
      const config = loadConfig()
      const llm = snap?.llm ?? null
      return {
        enabled: Boolean(config.llm?.enabled),
        ready: llmReady(config),
        intervalMin: config.llm?.intervalMin ?? 15,
        style: config.llm?.style ?? 'balanced',
        allowGate: config.llm?.allowGate !== false,
        allowFreeze: config.llm?.allowFreeze !== false,
        allowTrail: config.llm?.allowTrail !== false,
        maxCallsPerHour: config.llm?.maxCallsPerHour ?? 6,
        callsLastHour: llm?.callsLastHour ?? 0,
        asked: llm?.asked ?? 0,
        nextAt: llm?.nextAt ?? null,
        running: (snap?.session?.status ?? 'idle') === 'running',
        last: llm?.last ?? null,
        error: llm?.error ?? null,
        frozenBy: snap?.frozenBy ?? null,
        frozenUntil: snap?.frozenUntil ?? null,
      }
    })

    /** Ask once, outside the interval (the "think now" button). */
    endpoint('brain/ask', async () => {
      const answer = await brainAsk('manual')
      return answer
    }, 'POST')

    endpoint('mode', async (url) => {
      const mode = url.searchParams.get('set')
      if (mode !== 'paper' && mode !== 'live') {
        return { ok: false, error: 'set must be paper or live', venue: venueInfo() }
      }
      saveConfig({ trading: mode === 'live' ? { mode: 'live', liveEnabled: true } : { mode: 'paper', liveEnabled: false } })
      logEvent({ kind: 'venue', action: 'switch', status: mode, note: 'mode changed via panel' })
      return { ok: true, venue: venueInfo(), config: publicConfig() }
    })

    // 极端模式也存成默认值：训练样本要连贯，所以它不只是单轮的勾选。
    endpoint('mode/extreme', async (_url, req) => {
      const body = await readJson(req)
      const extreme = body?.extreme === true || body?.extreme === 'true'
      saveConfig({ mode: { extreme, extremeNote: extreme ? 'panel default' : null } })
      logEvent({ kind: 'mode', action: extreme ? 'extreme-on' : 'extreme-off', status: extreme ? 'extreme' : 'normal', note: 'default toggled via panel' })
      return { ok: true, config: publicConfig() }
    }, 'POST')

    endpoint('reset', async () => {
      if (getSession().status === 'running' || venueInfo().live || pendingOrders().length) throw new Error('请先停止会话并核对所有订单')
      resetPaperState()
      logEvent({ kind: 'paper', action: 'reset', status: 'ok', note: 'paper book reset' })
      return { ok: true, resetAt: Date.now() }
    })
    // ---- sizing plan --------------------------------------------------------
    // 仓位规划是可审计的：这里是当前生效的参数、每个标的的人为/模型覆盖，
    // 以及历史每一次开仓的规划依据（导出后可以拿去做回放或训练）。
    endpoint('plan', async (_url, req) => {
      const config = loadConfig()
      const sizing = { ...(config.sizing ?? {}) }
      return {
        ok: true,
        sizing,
        leverage: config.margin?.leverage ?? 1,
        marginMode: config.margin?.mode ?? 'isolated',
        riskPerTrade: sizing.riskPerTrade ?? 0.01,
        recent: listPlanHistory(30),
      }
    })

    endpoint('plan/apply', async (_url, req) => {
      const body = await readJson(req)
      const current = loadConfig()
      const sizing = { ...(current.sizing ?? {}) }
      const num = value => (Number.isFinite(Number(value)) ? Number(value) : undefined)
      if (num(body?.riskPerTrade) !== undefined) sizing.riskPerTrade = Math.max(0, Math.min(0.1, num(body.riskPerTrade)))
      if (num(body?.maxSymbolPct) !== undefined) sizing.maxSymbolPct = Math.max(0.01, Math.min(1, num(body.maxSymbolPct)))
      if (num(body?.maxGrossPct) !== undefined) sizing.maxGrossPct = Math.max(0.1, Math.min(5, num(body.maxGrossPct)))
      if (num(body?.minNotional) !== undefined) sizing.minNotional = Math.max(1, num(body.minNotional))
      // 单标的仓位拨盘：自动（资金档+流动性+近期胜率）或手动（占权益 %）。
      if (body?.positionMode === 'auto' || body?.positionMode === 'manual') sizing.positionMode = body.positionMode
      if (num(body?.singlePositionPct) !== undefined) sizing.singlePositionPct = Math.max(0.02, Math.min(0.5, num(body.singlePositionPct)))
      if (num(body?.minPositionPct) !== undefined) sizing.minPositionPct = Math.max(0.02, Math.min(0.3, num(body.minPositionPct)))
      if (num(body?.maxPositionPct) !== undefined) sizing.maxPositionPct = Math.max(0.05, Math.min(0.6, num(body.maxPositionPct)))
      if (num(body?.maxVolumeParticipationPct) !== undefined) sizing.maxVolumeParticipationPct = Math.max(0.0001, Math.min(0.02, num(body.maxVolumeParticipationPct)))
      if (sizing.positionMode === 'manual') sizing.singlePositionPct = Math.max(0.02, Math.min(0.5, num(sizing.singlePositionPct) ?? 0.15))
      if (num(sizing.minPositionPct) !== undefined && num(sizing.maxPositionPct) !== undefined && sizing.maxPositionPct < sizing.minPositionPct) sizing.maxPositionPct = sizing.minPositionPct
      // 人为 / 模型给单个标的加权重（bias）或直接覆盖参数（overrides）。
      if (body?.bias && typeof body.bias === 'object') {
        const bias = { ...(sizing.bias ?? {}) }
        for (const [key, value] of Object.entries(body.bias)) {
          const n = num(value)
          if (n === undefined) { delete bias[key]; continue }
          const clamped = Math.max(0, Math.min(3, n))
          if (clamped === 1) delete bias[key]
          else bias[key] = clamped
        }
        sizing.bias = bias
      }
      if (body?.overrides && typeof body.overrides === 'object') {
        sizing.overrides = body.overrides
      }
      if (body?.clearBias === true) sizing.bias = {}
      if (body?.clearOverrides === true) sizing.overrides = {}
      saveSizing(sizing)
      const leverage = num(body?.leverage)
      if (leverage !== undefined) {
        saveConfig({ margin: { ...current.margin, leverage: Math.max(1, Math.min(20, leverage)) } })
      }
      logEvent({
        kind: 'plan',
        action: 'apply',
        status: 'ok',
        note: `规划参数更新：风险 ${((sizing.riskPerTrade ?? 0.01) * 100).toFixed(2)}% · 单标的 ${((sizing.maxSymbolPct ?? 0.2) * 100).toFixed(0)}% · 总敞口 ${((sizing.maxGrossPct ?? 1.5) * 100).toFixed(0)}%`,
      })
      return { ok: true, sizing: loadConfig().sizing, leverage: loadConfig().margin?.leverage ?? 1 }
    }, 'POST')

    // ---- 资金目标模式：从“想用多少资金/单笔范围/仓位数”反解风控与仓位拨盘 ----
    // 只调整 sizing/risk/balance 的可调拨盘；不改杠杆、止损/止盈、熔断、强制开仓与已有持仓。
    // dryRun:true 只返回预览（不写配置），UI 在输入变化时调用；不带 dryRun 才落盘。
    endpoint('plan/goal', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const current = loadConfig()
      const info = venueInfo()
      if (!info.live) return { ok: false, error: '资金目标模式只适用于实盘账户；模拟盘可在下方手动微调单笔占权益。' }
      let wallet = null; let rows = []
      try {
        if (info.venue === 'okx') [wallet, rows] = await Promise.all([okxBalance(), okxPositions()])
        else [wallet, rows] = await Promise.all([venueBalance(), venuePositions()])
      } catch (error) { return { ok: false, error: `读取交易所账户失败：${String(error?.message ?? error).slice(0, 140)}` } }
      const accEquity = Number.isFinite(Number(wallet?.balance)) ? Number(wallet.balance) : Number(wallet?.available ?? 0)
      const accAvailable = Number(wallet?.available ?? 0)
      if (!(accEquity > 0)) return { ok: false, error: '交易所权益无效，无法计算资金目标。' }
      const plan = solveGoalPreset({
        equity: accEquity, leverage: Number(current.margin?.leverage ?? 10),
        usedMargin: Math.max(0, accEquity - accAvailable), openPositions: Array.isArray(rows) ? rows.length : 0,
        sizing: current.sizing ?? {}, risk: current.risk ?? {}, balance: current.balance ?? {},
        goals: body?.goals && typeof body.goals === 'object' ? body.goals : {},
      })
      if (body?.dryRun === true) return { ok: true, dryRun: true, feasible: plan.feasible, error: plan.error ?? null, plan }
      if (!plan.feasible) return { ok: false, feasible: false, error: plan.error ?? plan.warnings?.[0] ?? '目标不可行', plan }
      try {
        saveConfig({ sizing: plan.patch.sizing, risk: plan.patch.risk, balance: plan.patch.balance })
      } catch (error) { return { ok: false, error: `保存失败：${String(error?.message ?? error).slice(0, 140)}` } }
      logEvent({ kind: 'plan', action: 'goal', status: 'ok', note: `资金目标已应用：占用 ${plan.result.targetUtilizationPct}% · ${plan.result.positions} 笔 × 单笔保证金 ${plan.result.perPositionMarginUsd}U · 仓位上限 ${plan.result.maxPositionsSetting}` })
      const latest = loadConfig()
      return { ok: true, applied: true, plan, config: { sizing: latest.sizing, risk: latest.risk, balance: latest.balance } }
    }, 'POST')

    // ── 风控 & 仓位限制拨盘（所有限制可手动；保存后下一 tick 热生效）─────────
    const CONTROLS_RECOMMENDED = {
      risk: { maxPositions: 6, maxHeatPct: 8, maxPortfolioNotionalPct: 150, maxPerMarket: 8, maxSameSide: 10, maxFactorHeatPct: 4,
        cooldownMinutes: 20, freezeMinutes: 45, brainFreezeMinutes: 20,
        negative: { action: 'derisk', drawdownPct: 2.5, velocityPct: 1.2, fundingApr: 120, basisBps: 45 },
        positive: { action: 'notify', givebackPct: 1.2, armPct: 1.5 } },
      sizing: { maxSymbolPct: 0.2, maxGrossPct: 1.5, minNotional: 25, minPositionPct: 0.05, maxPositionPct: 0.30,
        maxVolumeParticipationPct: 0.0005, riskPerTrade: 0.01, smallBookRiskPct: 0.05, mediumBookRiskPct: 0.02,
        riskHardCapMult: 2, maxLeverage: 1.5 },
      leverage: 10, entryThreshold: 0.24,
    }
    endpoint('controls', async () => {
      const c = loadConfig()
      return { ok: true, risk: c.risk ?? {}, sizing: c.sizing ?? {}, playbook: c.playbook ?? {}, balance: c.balance ?? {}, trendAlign: c.trendAlign ?? {}, forcedEntry: c.forcedEntry ?? {}, leverage: Number(c.margin?.leverage ?? 1),
        entryThreshold: Number(c.yuanxi?.control?.entryThreshold ?? 0.24), recommended: CONTROLS_RECOMMENDED,
        effective: 'next_tick', tickMs: 60000 }
    })
    // 时段/形态辅助的可见性兜底：会话停止/未 tick 时也能用最近快照+当前时间显示
    // “此刻窗口是否生效、会怎么调”（仅展示/预估，不会下单；重启 run 后实际生效）。
    endpoint('playbook', async () => {
      const snap = lastGood({ fromDisk: true }) || lastGood() || {}
      const config = loadConfig()
      const playbook = evaluatePlaybook({ now: Date.now(), instruments: snap.instruments ?? [], config })
      const inst = snap.instruments ?? []
      // 关键：多空均衡必须按“此刻交易所真实持仓/权益”计算，不能再用旧快照。
      // 平掉所有仓后旧快照仍可能是 6 笔 → 会出现“持仓 0 但净敞口 82.7%/crypto 6/1”的幽灵限制。
      let liveNow = null
      try {
        const info = venueInfo()
        if (info.live) {
          const [wallet, rows] = info.venue === 'okx'
            ? await Promise.all([okxBalance(), okxPositions()])
            : await Promise.all([venueBalance(), venuePositions()])
          const mkt = new Map(inst.map(i => [i.key, i.market]))
          liveNow = {
            equity: Number.isFinite(wallet?.balance) ? Number(wallet.balance) : Number(wallet?.available ?? 0),
            positions: (Array.isArray(rows) ? rows : []).map(row => {
              const key = String(row.key ?? row.symbol ?? '')
              return { key, side: row.side, qty: row.baseQty ?? Math.abs(row.amt ?? row.qty ?? 0), entry: row.entryPrice ?? row.entry ?? 0, price: row.markPrice ?? row.price ?? 0, market: mkt.get(key) ?? 'other' }
            }).filter(p => p.key),
          }
        }
      } catch { liveNow = null }
      const prices = { ...Object.fromEntries(inst.map(i => [i.key, i.price])), ...Object.fromEntries((liveNow?.positions ?? []).map(p => [p.key, p.price])) }
      const openPositions = liveNow ? liveNow.positions : (snap.stats?.openPositions?.length ? snap.stats.openPositions : (snap.stats?.book?.positions?.length ? snap.stats.book.positions : (snap.stats?.openPositions ?? [])))
      const equityNow = liveNow && Number.isFinite(liveNow.equity) ? liveNow.equity : Number(snap.stats?.equity ?? snap.reconcile?.equity ?? 0)
      const balance = evaluateBalance({
        updates: inst.map(i => ({ key: i.key, direction: i.signal?.direction, market: i.market, conviction: i.signal?.conviction, price: i.price })),
        openPositions, prices, equity: equityNow, config,
      })
      const session = getSession()
      return { ok: true, playbook, balance, asOf: Date.now(), session: session.status, stopReason: session.stopReason ?? null,
        balanceSource: liveNow ? 'live' : 'snapshot', liveEquity: liveNow?.equity ?? null,
        note: session.status === 'running' ? 'next tick applies' : 'session not running: advisory estimate only; restart a run to apply' }
    })
    endpoint('controls/apply', async (_url, req) => {
      const body = await readJson(req)
      const current = loadConfig()
      const num = value => (Number.isFinite(Number(value)) ? Number(value) : undefined)
      const clamp = (v, lo, hi, fb) => { const n = num(v); return n === undefined ? fb : Math.max(lo, Math.min(hi, n)) }
      const risk = { ...(current.risk ?? {}) }
      const br = body?.risk && typeof body.risk === 'object' ? body.risk : {}
      if (num(br.maxPositions) !== undefined) risk.maxPositions = Math.round(clamp(br.maxPositions, 1, 20, 6))
      if (num(br.maxHeatPct) !== undefined) risk.maxHeatPct = clamp(br.maxHeatPct, 1, 25, 8)
      if (num(br.maxPortfolioNotionalPct) !== undefined) risk.maxPortfolioNotionalPct = clamp(br.maxPortfolioNotionalPct, 20, 500, 150)
      if (num(br.maxPerMarket) !== undefined) risk.maxPerMarket = Math.round(clamp(br.maxPerMarket, 1, 30, 8))
      if (num(br.maxSameSide) !== undefined) risk.maxSameSide = Math.round(clamp(br.maxSameSide, 1, 30, 10))
      if (num(br.maxFactorHeatPct) !== undefined) risk.maxFactorHeatPct = clamp(br.maxFactorHeatPct, 0.5, 20, 4)
      if (num(br.cooldownMinutes) !== undefined) risk.cooldownMinutes = clamp(br.cooldownMinutes, 0, 180, 20)
      if (num(br.freezeMinutes) !== undefined) risk.freezeMinutes = clamp(br.freezeMinutes, 1, 240, 45)
      if (num(br.brainFreezeMinutes) !== undefined) risk.brainFreezeMinutes = clamp(br.brainFreezeMinutes, 1, 240, 20)
      const neg = { ...(risk.negative ?? {}) }
      const bn = br.negative && typeof br.negative === 'object' ? br.negative : {}
      if (['derisk', 'freeze', 'notify', 'stop'].includes(bn.action)) neg.action = bn.action
      if (num(bn.drawdownPct) !== undefined) neg.drawdownPct = clamp(bn.drawdownPct, 0.2, 30, 2.5)
      if (num(bn.velocityPct) !== undefined) neg.velocityPct = clamp(bn.velocityPct, 0.1, 20, 1.2)
      if (num(bn.fundingApr) !== undefined) neg.fundingApr = clamp(bn.fundingApr, 1, 1000, 120)
      if (num(bn.basisBps) !== undefined) neg.basisBps = clamp(bn.basisBps, 1, 500, 45)
      risk.negative = neg
      const pos = { ...(risk.positive ?? {}) }
      const bp = br.positive && typeof br.positive === 'object' ? br.positive : {}
      if (['notify', 'lock', 'freeze', 'stop'].includes(bp.action)) pos.action = bp.action
      if (num(bp.givebackPct) !== undefined) pos.givebackPct = clamp(bp.givebackPct, 0.1, 20, 1.2)
      if (num(bp.armPct) !== undefined) pos.armPct = clamp(bp.armPct, 0.1, 30, 1.5)
      risk.positive = pos
      const sizing = { ...(current.sizing ?? {}) }
      const bs = body?.sizing && typeof body.sizing === 'object' ? body.sizing : {}
      if (bs.positionMode === 'auto' || bs.positionMode === 'manual') sizing.positionMode = bs.positionMode
      if (num(bs.singlePositionPct) !== undefined) sizing.singlePositionPct = clamp(bs.singlePositionPct, 0.02, 0.5, 0.15)
      if (num(bs.minPositionPct) !== undefined) sizing.minPositionPct = clamp(bs.minPositionPct, 0.01, 0.3, 0.05)
      if (num(bs.maxPositionPct) !== undefined) sizing.maxPositionPct = clamp(bs.maxPositionPct, 0.05, 0.6, 0.3)
      if (num(bs.maxVolumeParticipationPct) !== undefined) sizing.maxVolumeParticipationPct = clamp(bs.maxVolumeParticipationPct, 0.0001, 0.02, 0.0005)
      if (num(bs.riskPerTrade) !== undefined) sizing.riskPerTrade = clamp(bs.riskPerTrade, 0.001, 0.2, 0.01)
      if (num(bs.smallBookRiskPct) !== undefined) sizing.smallBookRiskPct = clamp(bs.smallBookRiskPct, 0.001, 0.3, 0.05)
      if (num(bs.mediumBookRiskPct) !== undefined) sizing.mediumBookRiskPct = clamp(bs.mediumBookRiskPct, 0.001, 0.2, 0.02)
      if (num(bs.riskHardCapMult) !== undefined) sizing.riskHardCapMult = clamp(bs.riskHardCapMult, 1, 5, 2)
      if (num(bs.maxSymbolPct) !== undefined) sizing.maxSymbolPct = clamp(bs.maxSymbolPct, 0.01, 1, 0.2)
      if (num(bs.maxGrossPct) !== undefined) sizing.maxGrossPct = clamp(bs.maxGrossPct, 0.1, 5, 1.5)
      if (num(bs.minNotional) !== undefined) sizing.minNotional = clamp(bs.minNotional, 1, 1000, 25)
      if (num(bs.maxLeverage) !== undefined) sizing.maxLeverage = clamp(bs.maxLeverage, 1, 5, 1.5)
      if (bs.profitLockEnabled !== undefined) sizing.profitLockEnabled = bs.profitLockEnabled === true || bs.profitLockEnabled === 'on' || bs.profitLockEnabled === 'true'
      if (num(bs.profitLockTriggerPct) !== undefined) sizing.profitLockTriggerPct = clamp(bs.profitLockTriggerPct, 5, 100, 20)
      if (num(bs.profitLockRatioPct) !== undefined) sizing.profitLockRatioPct = clamp(bs.profitLockRatioPct, 10, 100, 50)
      if (num(bs.manualNotionalUsd) !== undefined) sizing.manualNotionalUsd = clamp(bs.manualNotionalUsd, 0, 1000000, 0)
      if (num(bs.minSinglePositionPct) !== undefined) sizing.minSinglePositionPct = clamp(bs.minSinglePositionPct, 0.05, 0.50, 0.20)
      if (num(bs.minSinglePositionUsd) !== undefined) sizing.minSinglePositionUsd = clamp(bs.minSinglePositionUsd, 0, 5000, 25)
      if (num(bs.smallBookUsd) !== undefined) sizing.smallBookUsd = clamp(bs.smallBookUsd, 10, 5000, 100)
      if (num(sizing.maxPositionPct) !== undefined && num(sizing.minPositionPct) !== undefined && sizing.maxPositionPct < sizing.minPositionPct) sizing.maxPositionPct = sizing.minPositionPct
      if (num(body?.entryThreshold) !== undefined) {
        const entryThreshold = clamp(body.entryThreshold, 0.05, 0.9, 0.24)
        saveConfig({ yuanxi: { control: { ...(current.yuanxi?.control ?? {}), entryThreshold } } })
      }
      const leverage = num(body?.margin?.leverage ?? body?.leverage)
      // 时段/形态辅助拨盘（playbook）：美股高波动窗口、周末区间、1h 放量回踩。
      let playbookPatch = {}
      if (body?.playbook && typeof body.playbook === 'object') {
        const book = { ...(current.playbook ?? {}) }
        const bp = body.playbook
        if (bp.usVolatileEnabled !== undefined) book.usVolatileEnabled = bp.usVolatileEnabled === true || bp.usVolatileEnabled === 'on' || bp.usVolatileEnabled === 'true'
        if (num(bp.usStartHour) !== undefined) book.usStartHour = clamp(bp.usStartHour, 0, 23.75, 7.5)
        if (num(bp.usSplitHour) !== undefined) book.usSplitHour = clamp(bp.usSplitHour, 0, 23.75, 10.5)
        if (num(bp.usEndHour) !== undefined) book.usEndHour = clamp(bp.usEndHour, 0.25, 24, 11.5)
        if (num(book.usSplitHour) <= num(book.usStartHour)) book.usSplitHour = Math.min(23.75, num(book.usStartHour) + 0.5)
        if (num(book.usEndHour) <= num(book.usSplitHour)) book.usEndHour = Math.min(24, num(book.usSplitHour) + 0.5)
        if (num(bp.usSizeMult) !== undefined) book.usSizeMult = clamp(bp.usSizeMult, 0.2, 1.2, 0.7)
        if (num(bp.usThresholdAddPct) !== undefined) book.usThresholdAddPct = clamp(bp.usThresholdAddPct, 0, 20, 3)
        if (num(bp.usStopWidenPct) !== undefined) book.usStopWidenPct = clamp(bp.usStopWidenPct, 80, 200, 120)
        if (num(bp.usChaseGuardAtr) !== undefined) book.usChaseGuardAtr = clamp(bp.usChaseGuardAtr, 1, 5, 2)
        if (bp.weekendModeEnabled !== undefined) book.weekendModeEnabled = bp.weekendModeEnabled === true || bp.weekendModeEnabled === 'on' || bp.weekendModeEnabled === 'true'
        if (num(bp.weekendSizeMult) !== undefined) book.weekendSizeMult = clamp(bp.weekendSizeMult, 0.2, 1.2, 0.85)
        if (num(bp.weekendRsiLow) !== undefined) book.weekendRsiLow = clamp(bp.weekendRsiLow, 5, 50, 32)
        if (num(bp.weekendRsiHigh) !== undefined) book.weekendRsiHigh = clamp(bp.weekendRsiHigh, 50, 95, 68)
        if (num(bp.weekendBoostPct) !== undefined) book.weekendBoostPct = clamp(bp.weekendBoostPct, 0, 20, 5)
        if (num(book.weekendRsiHigh) <= num(book.weekendRsiLow)) book.weekendRsiHigh = Math.min(95, num(book.weekendRsiLow) + 5)
        if (bp.volumeRetestEnabled !== undefined) book.volumeRetestEnabled = bp.volumeRetestEnabled === true || bp.volumeRetestEnabled === 'on' || bp.volumeRetestEnabled === 'true'
        if (num(bp.volumeSpikeMult) !== undefined) book.volumeSpikeMult = clamp(bp.volumeSpikeMult, 1, 5, 1.8)
        if (num(bp.volumeProxyAtr) !== undefined) book.volumeProxyAtr = clamp(bp.volumeProxyAtr, 0.5, 4, 1.6)
        if (num(bp.volumeRetestMinPct) !== undefined) book.volumeRetestMinPct = clamp(bp.volumeRetestMinPct, 0, 3, 0.15)
        if (num(bp.volumeRetestMaxPct) !== undefined) book.volumeRetestMaxPct = clamp(bp.volumeRetestMaxPct, 0.2, 6, 1.2)
        if (num(book.volumeRetestMaxPct) <= num(book.volumeRetestMinPct)) book.volumeRetestMaxPct = Math.min(6, num(book.volumeRetestMinPct) + 0.2)
        if (num(bp.volumeRetestBoostPct) !== undefined) book.volumeRetestBoostPct = clamp(bp.volumeRetestBoostPct, 0, 20, 5)
        playbookPatch = { playbook: book }
      }
      // 多空均衡 / 对冲 & 市场权重 / 市场配额（加密 vs 美股/其它）。
      let balancePatch = {}
      if (body?.balance && typeof body.balance === 'object') {
        const b = { ...(current.balance ?? {}) }
        const bb = body.balance
        if (bb.enabled !== undefined) b.enabled = bb.enabled === true || bb.enabled === 'on' || bb.enabled === 'true'
        if (num(bb.maxSideSharePct) !== undefined) b.maxSideSharePct = clamp(bb.maxSideSharePct, 30, 100, 70)
        if (num(bb.maxNetExposurePct) !== undefined) b.maxNetExposurePct = clamp(bb.maxNetExposurePct, 10, 300, 60)
        if (num(bb.minBalancePositions) !== undefined) b.minBalancePositions = Math.round(clamp(bb.minBalancePositions, 2, 20, 4))
        if (num(bb.hedgeBoostPct) !== undefined) b.hedgeBoostPct = clamp(bb.hedgeBoostPct, 0, 30, 5)
        if (num(bb.hedgeSizeMultPct) !== undefined) b.hedgeSizeMultPct = clamp(bb.hedgeSizeMultPct, 30, 200, 100)
        if (num(bb.cryptoWeight) !== undefined) b.cryptoWeight = clamp(bb.cryptoWeight, 0.1, 3, 1)
        if (num(bb.usWeight) !== undefined) b.usWeight = clamp(bb.usWeight, 0.1, 3, 1.1)
        if (num(bb.otherWeight) !== undefined) b.otherWeight = clamp(bb.otherWeight, 0.1, 3, 0.9)
        if (num(bb.cryptoMaxSharePct) !== undefined) b.cryptoMaxSharePct = clamp(bb.cryptoMaxSharePct, 5, 100, 70)
        if (num(bb.usMaxSharePct) !== undefined) b.usMaxSharePct = clamp(bb.usMaxSharePct, 5, 100, 70)
        if (num(bb.otherMaxSharePct) !== undefined) b.otherMaxSharePct = clamp(bb.otherMaxSharePct, 5, 100, 40)
        balancePatch = { balance: b }
      }
      saveConfig({ risk, ...(leverage !== undefined ? { margin: { ...(current.margin ?? {}), leverage: Math.max(1, Math.min(20, leverage)) } } : {}), ...playbookPatch, ...balancePatch })
      // 阶段趋势对齐（trendUp→多 / trendDown→空；经典净分同向确认）。
      let trendPatch = {}
      if (body?.trendAlign && typeof body.trendAlign === 'object') {
        const t = { ...(current.trendAlign ?? {}) }
        const bt = body.trendAlign
        if (bt.enabled !== undefined) t.enabled = bt.enabled === true || bt.enabled === 'on' || bt.enabled === 'true'
        if (num(bt.minClassic) !== undefined) t.minClassic = clamp(bt.minClassic, 0, 0.5, 0.08)
        if (bt.flatNonTrend !== undefined) t.flatNonTrend = bt.flatNonTrend === true || bt.flatNonTrend === 'on' || bt.flatNonTrend === 'true'
        if (num(bt.stopAtrMult) !== undefined) t.stopAtrMult = clamp(bt.stopAtrMult, 0.5, 3, 1.2)
        if (num(bt.target1R) !== undefined) t.target1R = clamp(bt.target1R, 0.8, 4, 1.5)
        if (num(bt.target2R) !== undefined) t.target2R = clamp(bt.target2R, 0.8, 6, 2.2)
        if (num(t.target2R) < num(t.target1R)) t.target2R = Math.min(6, num(t.target1R) + 0.5)
        trendPatch = { trendAlign: t }
      }
      if (Object.keys(trendPatch).length) saveConfig(trendPatch)
      // 强制开仓阀门 / 多空对冲腿。
      let forcePatch = {}
      if (body?.forcedEntry && typeof body.forcedEntry === 'object') {
        const f = { ...(current.forcedEntry ?? {}) }
        const bf = body.forcedEntry
        if (bf.enabled !== undefined) f.enabled = bf.enabled === true || bf.enabled === 'on' || bf.enabled === 'true'
        if (num(bf.afterMinutes) !== undefined) f.afterMinutes = Math.round(clamp(bf.afterMinutes, 1, 240, 15))
        if (num(bf.minPositions) !== undefined) f.minPositions = Math.round(clamp(bf.minPositions, 1, 10, 2))
        if (bf.bothSides !== undefined) f.bothSides = bf.bothSides === true || bf.bothSides === 'on' || bf.bothSides === 'true'
        if (num(bf.sideMinPositions) !== undefined) f.sideMinPositions = Math.round(clamp(bf.sideMinPositions, 1, 10, 2))
        if (num(bf.hedgeSizePct) !== undefined) f.hedgeSizePct = clamp(bf.hedgeSizePct, 10, 100, 30)
        if (num(bf.maxPriceUsd) !== undefined) f.maxPriceUsd = clamp(bf.maxPriceUsd, 0.000001, 100000, 50)
        if (num(bf.convictionBonus) !== undefined) f.convictionBonus = clamp(bf.convictionBonus, 0, 0.2, 0.02)
        forcePatch = { forcedEntry: f }
      }
      if (Object.keys(forcePatch).length) saveConfig(forcePatch)
      saveSizing(sizing)
      const fresh = loadConfig()
      logEvent({ kind: 'controls', action: 'apply', status: 'ok', note: `风控拨盘更新：maxPositions=${fresh.risk?.maxPositions} maxHeatPct=${fresh.risk?.maxHeatPct}% maxPortfolioNotionalPct=${fresh.risk?.maxPortfolioNotionalPct}% minPositionPct=${Number((fresh.sizing?.minPositionPct ?? 0.05) * 100).toFixed(1)}% leverage=${fresh.margin?.leverage} entryThreshold=${fresh.yuanxi?.control?.entryThreshold ?? 0.24}` })
      return { ok: true, risk: fresh.risk, sizing: fresh.sizing, playbook: fresh.playbook, balance: fresh.balance, trendAlign: fresh.trendAlign, forcedEntry: fresh.forcedEntry, leverage: fresh.margin?.leverage ?? 1,
        entryThreshold: Number(fresh.yuanxi?.control?.entryThreshold ?? 0.24), appliedAt: Date.now(), effective: 'next_tick', tickMs: 60000 }
    }, 'POST')

    endpoint('plan/history', async url => {
      const limit = Number(url.searchParams.get('limit') ?? 200)
      return { ok: true, plans: listPlanHistory(Number.isFinite(limit) ? limit : 200) }
    })

    endpoint('plan/export', async () => {
      const plans = listPlanHistory(5000)
      logEvent({ kind: 'plan', action: 'export', status: 'ok', note: `导出 ${plans.length} 条规划记录` })
      return { ok: true, format: 'd01-sizing-plan', version: 1, exportedAt: Date.now(), plans }
    })

    endpoint('plan/import', async (_url, req) => {
      const body = await readJson(req)
      const plans = Array.isArray(body?.plans) ? body.plans : []
      const result = importPlanHistory(plans)
      logEvent({ kind: 'plan', action: 'import', status: 'ok', note: `导入 ${result.added} 条规划记录（跳过重复 ${result.skipped}）` })
      return { ok: true, ...result }
    }, 'POST')

    // ---- operator notes ----------------------------------------------------
    // 碎片化的复盘、判断、错误，和归档写在同一个目录（archive.dir），
    // 导出时和历史数据一起打包，方便以后拿去做策略训练。
    endpoint('notes', async url => {
      const params = url.searchParams
      return {
        ok: true,
        ...listNotes({
          q: params.get('q') ?? '',
          tag: params.get('tag') ?? '',
          kind: params.get('kind') ?? '',
          symbol: params.get('symbol') ?? '',
          actor: params.get('actor') ?? '',
          asset: params.get('asset') ?? '',
          limit: Number(params.get('limit') ?? 200),
        }),
        summary: notesSummary(),
      }
    })

    endpoint('notes/add', async (_url, req) => {
      const body = await readJson(req)
      const result = addNote(body)
      if (result.ok) logEvent({ kind: 'note', action: 'add', status: 'ok', note: String(body.text ?? '').slice(0, 80) })
      return result
    }, 'POST')

    endpoint('notes/update', async (_url, req) => {
      const body = await readJson(req)
      return updateNote(body.id, body)
    }, 'POST')

    endpoint('notes/remove', async (_url, req) => {
      const body = await readJson(req)
      const result = removeNote(body.id)
      if (result.ok) logEvent({ kind: 'note', action: 'remove', status: 'ok', note: String(body.id) })
      return result
    }, 'POST')

    // ---- export ------------------------------------------------------------
    endpoint('export', async (_url, req) => {
      const body = req.method === 'POST' ? await readJson(req) : {}
      const kinds = Array.isArray(body.kinds) && body.kinds.length ? body.kinds : undefined
      const result = exportBundle({ kinds, dir: body.dir ?? '' })
      if (result.ok) {
        logEvent({
          kind: 'export',
          action: 'bundle',
          status: 'ok',
          note: `${(result.counts?.sessions ?? 0)} 轮 · ${(result.counts?.trades ?? 0)} 笔 · ${(result.counts?.notes ?? 0)} 条笔记 → ${result.dir}`,
        })
      }
      return result
    }, 'POST')

    /** Read back a folder this plugin exported (dryRun only inspects it). */
    endpoint('import/inspect', async (url) => inspectBundle(url.searchParams.get('dir') ?? ''))

    endpoint('import', async (_url, req) => {
      const body = await readJson(req)
      const result = importBundle(body.dir ?? '', {
        kinds: Array.isArray(body.kinds) ? body.kinds : [],
        mode: body.mode === 'replace' ? 'replace' : 'merge',
        dryRun: body.dryRun === true,
      })
      if (result.ok && !result.dryRun) {
        const parts = Object.entries(result.imported ?? {}).map(([kind, count]) => `${kind} ${count}`).join(' · ')
        logEvent({
          kind: 'import',
          action: 'bundle',
          status: 'ok',
          note: `${parts || '没有可导入的数据'} ← ${result.dir}`,
        })
      }
      return result
    }, 'POST')

    // ---- tape brain: the verdict trail ------------------------------------
    endpoint('brain/audits', async (url) => {
      const limit = Number(url.searchParams.get('limit') ?? '200')
      const rows = brainAudits({ limit: Number.isFinite(limit) ? limit : 200 })
      return { ok: true, total: rows.length, rows }
    })

    endpoint('brain/audits/clear', async () => {
      const result = clearBrainAudits()
      logEvent({ kind: 'brain', action: 'clear', status: 'ok', note: `清掉 ${result.removed} 条判断记录` })
      return result
    }, 'POST')

    // ---- strategy library --------------------------------------------------
    endpoint('strategies', async () => ({ ok: true, ...(await strategyLibrary()) }))

    endpoint('strategies/template', async () => ({ ok: true, code: strategyTemplate() }))

    endpoint('strategies/toggle', async (_url, req) => {
      const body = await readJson(req)
      const result = toggleStrategy(body.id, body.enabled !== false)
      if (result.ok) logEvent({ kind: 'strategy', action: result.enabled ? 'enable' : 'disable', status: 'ok', note: String(body.id) })
      return result
    }, 'POST')

    endpoint('strategies/weight', async (_url, req) => {
      const body = await readJson(req)
      return setStrategyWeight(body.id, body.weight)
    }, 'POST')

    endpoint('strategies/save', async (_url, req) => {
      const body = await readJson(req)
      const result = await saveStrategyFile({ filename: body.filename, code: body.code, overwrite: body.overwrite !== false })
      if (result.ok) {
        try { recordStrategyVersion(memoryDb(), { file: result.file ?? body.filename, content: body.code, ids: result.ids }) } catch { /* lineage is best effort */ }
      }
      logEvent({
        kind: 'strategy',
        action: 'save',
        status: result.ok ? 'ok' : 'error',
        note: `${body.filename ?? '—'}${result.ok ? ` · ${result.ids.join(', ')}` : ` · ${result.error}`}`.slice(0, 160),
      })
      return result
    }, 'POST')

    endpoint('strategies/remove', async (_url, req) => {
      const body = await readJson(req)
      const result = removeStrategyFile(body.filename)
      if (result.ok) logEvent({ kind: 'strategy', action: 'remove', status: 'ok', note: String(body.filename) })
      return result
    }, 'POST')

    // ---- notifications -----------------------------------------------------
    // 打损/止盈之后必须有人知道。渠道密钥只落 config.json，读接口只给掩码。
    endpoint('notify', async () => ({
      ok: true,
      ...publicNotify(),
      types: CHANNEL_TYPES,
      kinds: NOTIFY_KINDS,
    }))

    endpoint('notify/save', async (_url, req) => {
      const body = await readJson(req)
      const patch = {}
      if (typeof body.enabled === 'boolean') patch.enabled = body.enabled
      if (Array.isArray(body.on)) patch.on = body.on.filter(kind => NOTIFY_KINDS.includes(kind))
      if (Number.isFinite(Number(body.quietMs))) patch.quietMs = Number(body.quietMs)
  if (typeof body.preferIm === 'boolean') patch.preferIm = body.preferIm
  if (typeof body.imTargetId === 'string') patch.imTargetId = body.imTargetId.slice(0, 120) || null
      if (Array.isArray(body.channels)) {
        patch.channels = body.channels.map((channel, index) => ({
          id: String(channel.id ?? `ch-${index + 1}`),
          type: CHANNEL_TYPES.includes(channel.type) ? channel.type : 'webhook',
          name: String(channel.name ?? '').slice(0, 40),
          url: typeof channel.url === 'string' ? channel.url.slice(0, 400) : null,
          key: typeof channel.key === 'string' ? channel.key.slice(0, 400) : null,
          chat: typeof channel.chat === 'string' ? channel.chat.slice(0, 60) : null,
      targetId: typeof channel.targetId === 'string' ? channel.targetId.slice(0, 120) : null,
          enabled: channel.enabled !== false,
        }))
      }
      saveConfig({ notify: patch })
      logEvent({ kind: 'config', action: 'notify', status: 'ok', note: `通知${patch.enabled === false ? '关闭' : '更新'} · ${(patch.channels ?? []).length} 个渠道` })
      return { ok: true, ...publicNotify() }
    }, 'POST')

    endpoint('notify/test', async (_url, req) => {
      const body = req.method === 'POST' ? await readJson(req) : {}
      const result = await testNotify({ channelId: body.channelId ?? null })
      logEvent({ kind: 'config', action: 'notify-test', status: result.ok ? 'ok' : 'error', note: (result.sent ?? []).map(item => `${item.type}:${item.ok ? 'ok' : item.error}`).join(' · ').slice(0, 160) })
      return result
    }, 'POST')

    endpoint('notify/im', async () => {
    const state = await imStatus()
    return { ok: true, ...state }
  })

  // ---- coach: one bounded call before a run starts ------------------------
    endpoint('coach', async url => {
      const limit = Math.min(30, Math.max(1, Number(url.searchParams.get('limit') ?? '8')))
      return { ok: true, ready: coachReady(), history: coachHistory(limit), digest: digest() }
    })

    endpoint('coach/suggest', async (_url, req) => {
      const body = req.method === 'POST' ? await readJson(req) : {}
      const result = await coachSuggest({ limits: body.limits ?? {} })
      logEvent({
        kind: 'coach',
        action: 'suggest',
        status: result.ok ? 'ok' : 'error',
        note: result.ok
          ? `${result.verdict || '已生成建议'} · 摘要 ${result.digest?.chars ?? 0} 字 · ${result.digest?.runs ?? 0} 轮`
          : String(result.error ?? '失败').slice(0, 120),
      })
      return result
    }, 'POST')

    endpoint('coach/apply', async (_url, req) => {
      const body = await readJson(req)
      const result = coachApply(String(body.id ?? ''))
      logEvent({ kind: 'coach', action: 'apply', status: result.ok ? 'ok' : 'error', note: `${body.id ?? '—'} · ${(result.changed ?? []).join(' / ')}`.slice(0, 200) })
      return result
    }, 'POST')


    // ---- evolution memory --------------------------------------------------
    // Read-only history for the panel and the MCP surface. Every list is
    // bounded; the panel never asks for "everything".
    const mem = () => memoryDb()
    // 审计一改，核心资产立即重算；失败不影响审计结果，页面下次刷新会看到旧版本号。
    const rebuildCore = (days = 30) => {
      try { return structuredCore(mem(), { from: Date.now() - days * 86400000 }) } catch { return null }
    }

    // 1.0.104 auto-evolution loop: no human approval gate.
    // Every 15 minutes (one batch window): (a) at most once per 6h auto Meta-Brain
    // proposals if LLM is configured; (b) mechanical validation + auto promotion
    // of experience candidates; (c) prune failed/stale/archived experiences so
    // only validated rules and fresh candidates remain. Humans can still veto
    // any validated rule from the UI (/memory/experience/transition).
    ctx.effect(() => {
      let timer = null
      let busy = false
      const run = async () => {
        if (!isLockHeld() || busy) return
        busy = true
        try {
          const db = mem()
          const cfg = loadConfig()
          // 1.0.125: bound memory DB growth (new writes are slimmed + sampled in
          // capture.js; this prunes old high-frequency rows / truncates WAL).
          try {
            const mt = memoryMaintenanceTick({ db, now: Date.now() })
            if (mt.ran) logEvent({ kind: 'memory', action: 'maintenance', status: 'ok', note: `snapshot -${mt.pruned?.removedTicks ?? 0} / decision -${mt.pruned?.removedDecisions ?? 0} / compact ${mt.compaction?.changed ?? 0} / ${mt.beforeMB}MB→${mt.afterMB}MB${mt.vacuumed ? ' · vacuum' : ''}` })
          } catch { /* maintenance must never break the memory loop */ }
          // 1.0.121: settle world scenarios whose horizon window elapsed, so
          // hit/miss/flat labels are produced automatically (not only manual).
          try {
            const settled = autoSettleScenarios({ force: false })
            if (settled.evaluated) logEvent({ kind: 'world', action: 'auto-settle', status: 'ok', note: `自动结算 ${settled.evaluated} 条：命中 ${settled.hit} / 未中 ${settled.miss} / 无效 ${settled.flat}；跳过 ${settled.skipped}` })
            // Rebuild core after new validated risk-avoid lessons? autoEvolve below does when changed.
          } catch { /* settlement must never break memory loop */ }
          let meta = null
          try {
            const metrics = computeMetrics(db, { from: Date.now() - 7 * 86400000, to: Date.now() })
            meta = await autoMetaPropose({ db, config: cfg, metrics, everyHours: Math.max(1, Number(cfg.llm?.metaEveryHours) || 6) })
            if (meta?.ok && meta.created) {
              logEvent({ kind: 'memory', action: 'auto-meta', status: 'ok', note: `自动提出 ${meta.created} 条候选经验（${meta.windowHours}h 窗口，自动验证）` })
              for (const exp of meta.experiences ?? []) {
                pushMessage({ category: 'system', title: `经验自动候选 · ${exp.title}`, body: '自动验证通过即晋级；人工可事后标争议/证伪/归档否决。', action: { type: 'open-panel', view: 'evolution' }, dedupeKey: `exp-auto:${exp.id}` })
              }
            }
          } catch (error) { logEvent({ kind: 'memory', action: 'auto-meta', status: 'error', note: String(error?.message ?? error).slice(0, 160) }) }
          // Auto-distill a completed review into candidate lessons (no manual
          // "从最近复盘提炼" click required). The candidate is then validated in
          // the same automatic loop below.
          try {
            const snap = lastGood()
            const reviews = []
            if (snap?.review) reviews.push({ review: snap.review, snapshot: snap, label: 'primary' })
            try {
              const ps = JSON.parse(readFileSync(join(stateDir(), 'session-paper.json'), 'utf8'))
              if (ps?.review) reviews.push({ review: ps.review, snapshot: snap || {}, label: 'paper' })
            } catch { /* no shadow session */ }
            for (const { review, snapshot, label } of reviews) {
              const distilled = distillReview(review, snapshot, { db })
              if (distilled?.created || distilled?.failureLessons) {
                logEvent({ kind: 'memory', action: 'auto-distill', status: 'ok', note: `[${label}] 自动从复盘（${new Date(review.reviewedAt ?? review.at ?? Date.now()).toISOString().slice(11, 16)}）提炼 ${distilled.created} 条候选 / ${distilled.failureLessons || 0} 条失败教训` })
              }
            }
          } catch { /* best effort */ }
          // 1.0.108: derive durable failure lessons + loss guards from FULL round
          // trips of BOTH tracks (partial risk cuts are ignored). The engine
          // reads loss-guards.json every tick and blocks known losing symbols /
          // regime-sides for a few hours; this is the direct "learn from losses"
          // feedback into live and shadow trading.
          try {
            const allTrades = [...(loadState()?.trades ?? []), ...(loadState('paper')?.trades ?? [])]
            const learned = learnFromTrades(allTrades, { now: Date.now() })
            if (learned.lessonCount || learned.guards.symbols.length || learned.guards.sides.length) {
              logEvent({ kind: 'memory', action: 'learn-failures', status: 'ok', note: `失败记忆新增/更新 ${learned.lessonCount} 条；亏损保护：暂停标的 [${learned.guards.symbols.join(', ')}]，方向 [${learned.guards.sides.join(', ')}]` })
            }
          } catch (error) { logEvent({ kind: 'memory', action: 'learn-failures', status: 'error', note: String(error?.message ?? error).slice(0, 160) }) }
          // 1.0.109: online adaptive learner from the 500U paper-shadow ledger only.
          try {
            const lr = applyAdaptiveLearning({ trades: loadState('paper')?.trades ?? [], source: 'paper-shadow-500U' })
            if (lr.processed) logEvent({ kind: 'learning', action: 'adaptive', status: 'ok', note: `在线自适应（周期）${lr.processed} 笔 · 权重 ${lr.weightsChanged?.length ? lr.weightsChanged.join(', ') : '—'}${lr.tuning ? ` · 止损×${lr.tuning.stopAtrMult} 目标×${lr.tuning.target1R}R` : ''}` })
          } catch (error) { logEvent({ kind: 'learning', action: 'adaptive', status: 'error', note: String(error?.message ?? error).slice(0, 160) }) }
          const result = await autoEvolveExperiences({ db, maxValidate: 4, staleHours: 24, failedKeepHours: 168 })
          if (result.changed) {
            rebuildCore()
            logEvent({ kind: 'memory', action: 'auto-evolve', status: 'ok', note: `自动验证 ${result.attempted} 条：晋级 ${result.validated.length} / 证伪 ${result.falsified.length} / 过期 ${result.expired.length} / 样本不足 ${result.insufficient.length} / 失败教训 ${result.failureLessons || 0} / 清理 ${result.pruned.length}；保留 ${result.kept}` })
            for (const id of result.validated) {
              const exp = getExperience(db, id)
              if (exp) pushMessage({ category: 'system', title: `经验已自动晋级 · ${exp.title}`, body: '机械正反检验通过；已自动写入核心。人工可事后标争议/证伪/归档否决。', meta: { experienceId: id }, action: { type: 'open-panel', view: 'evolution' }, dedupeKey: `exp-validated:${id}` })
            }
          }
        } catch (error) {
          logEvent({ kind: 'memory', action: 'auto-evolve', status: 'error', note: String(error?.message ?? error).slice(0, 180) })
        } finally { busy = false }
      }
      timer = setTimeout(() => { void run(); timer = setInterval(() => { void run() }, 15 * 60 * 1000) }, 20_000)
      return () => { if (timer) clearInterval(timer) }
    }, 'd01-quant: experience auto-evolution')
    const bounded = (value, fallback, max) => Math.min(max, Math.max(1, Number(value ?? fallback)))
    const rangeOf = url => {
      const to = Number(url.searchParams.get('to') ?? Date.now())
      const from = Number(url.searchParams.get('from') ?? to - 30 * 86400000)
      return { from: Number.isFinite(from) ? from : 0, to: Number.isFinite(to) ? to : Date.now() }
    }

    endpoint('memory/summary', async () => {
      const summary = memorySummary(mem())
      return {
        ok: true, ...summary, capture: captureHealth(), session: getSession(), live: venueInfo().live === true,
        failureLessons: getFailureLessons().lessons.length,
        lossGuards: (() => { const g = getLossGuards(); const a = activeLossGuards(); return { symbols: [...a.symbols], sides: [...a.sides], updatedAt: g.updatedAt ?? null } })(),
        failureLessonText: failureLessonsPromptText({ limit: 6 }),
      }
    })

    endpoint('memory/failure-lessons', async () => {
      const store = getFailureLessons(); const guards = activeLossGuards()
      return { ok: true, updatedAt: store.updatedAt, lessons: store.lessons, guards: { symbols: guards.raw.symbols, sides: guards.raw.sides, updatedAt: guards.raw.updatedAt ?? null }, activeGuards: { symbols: [...guards.symbols], sides: [...guards.sides] }, total: store.lessons.length }
    })

    endpoint('memory/events', async (url) => {
      const { from, to } = rangeOf(url)
      return {
        ok: true,
        ...listEvents(mem(), {
          type: url.searchParams.get('type') ?? null,
          runId: url.searchParams.get('runId') ?? null,
          instrument: url.searchParams.get('instrument') ?? null,
          status: url.searchParams.get('status') ?? null,
          from, to,
          q: url.searchParams.get('q') ?? null,
          limit: bounded(url.searchParams.get('limit'), 40, 200),
          offset: Math.max(0, Number(url.searchParams.get('offset') ?? 0)),
          order: url.searchParams.get('order') === 'asc' ? 'asc' : 'desc',
        }),
      }
    })

    endpoint('memory/event', async (url) => {
      const id = url.searchParams.get('id')
      const event = id ? getEvent(mem(), id) : null
      return event ? { ok: true, event } : { ok: false, error: 'event not found' }
    })

    endpoint('memory/trace', async (url) => {
      const runId = url.searchParams.get('runId') || getSession().runId || memorySummary(mem()).lastRun?.runId
      const trace = runId ? decisionTrace(mem(), runId) : null
      return trace ? { ok: true, ...trace } : { ok: false, error: '还没有可回溯的运行轨迹' }
    })

    endpoint('memory/graph', async (url) => {
      const { from, to } = rangeOf(url)
      const kinds = (url.searchParams.get('kinds') ?? '').split(',').map(item => item.trim()).filter(Boolean)
      const asOf = url.searchParams.get('asOf')
      return {
        ok: true,
        ...memoryGraph(mem(), {
          from, to,
          asOf: asOf ? Number(asOf) : undefined,
          kinds: kinds.length ? kinds : undefined,
          instrument: url.searchParams.get('instrument') ?? undefined,
          strategyId: url.searchParams.get('strategyId') ?? undefined,
          status: url.searchParams.get('status') ?? undefined,
          limit: bounded(url.searchParams.get('limit'), 300, 1200),
        }),
      }
    })

    endpoint('memory/neighbours', async (url) => {
      const node = url.searchParams.get('node')
      if (!node) return { ok: false, error: 'node required' }
      return { ok: true, ...memoryNeighbours(mem(), node, { asOf: url.searchParams.get('asOf'), limit: bounded(url.searchParams.get('limit'), 120, 400) }) }
    })

    endpoint('memory/path', async (url) => {
      const from = url.searchParams.get('from')
      const to = url.searchParams.get('to')
      const result = memoryPath(mem(), from, to)
      return result ? { ok: true, path: result } : { ok: false, error: '两个节点之间没有可见路径' }
    })

    endpoint('memory/river', async (url) => {
      const { from, to } = rangeOf(url)
      return { ok: true, ...memoryRiver(mem(), { from, to, environment: url.searchParams.get('environment') ?? 'all' }) }
    })

    endpoint('memory/snapshots', async (url) => ({
      ok: true,
      snapshots: listScenarios(mem(), { runId: url.searchParams.get('runId') ?? undefined, limit: bounded(url.searchParams.get('limit'), 20, 100) }),
    }))

    endpoint('memory/scenario', async (url) => {
      const id = url.searchParams.get('id')
      const scenario = id ? getScenario(mem(), id) : null
      return scenario ? { ok: true, scenario } : { ok: false, error: 'snapshot not found' }
    })

    endpoint('memory/metrics', async (url) => {
      const { from, to } = rangeOf(url)
      return {
        ok: true,
        ...computeMetrics(mem(), {
          from, to,
          minSamples: bounded(url.searchParams.get('minSamples'), 5, 200),
          dueDays: bounded(url.searchParams.get('dueDays'), 7, 90),
          environment: url.searchParams.get('environment') ?? 'all',
        }),
      }
    })

    endpoint('memory/cognitive', async (url) => {
      const { from, to } = rangeOf(url)
      return { ok: true, ...cognitiveMatrix(mem(), { from, to, minSamples: bounded(url.searchParams.get('minSamples'), 5, 200) }) }
    })

    endpoint('memory/similar', async (url) => ({
      ok: true,
      ...similarCases({
        db: mem(),
        instrument: url.searchParams.get('instrument') ?? null,
        regime: url.searchParams.get('regime') ?? null,
        strategyId: url.searchParams.get('strategyId') ?? null,
        limit: bounded(url.searchParams.get('limit'), 12, 50),
      }),
    }))

    endpoint('memory/gaps', async (url) => ({ ok: true, ...evidenceGaps(mem(), { limit: bounded(url.searchParams.get('limit'), 120, 500) }) }))

    endpoint('memory/experiences', async (url) => {
      const experiences = listExperiences(mem(), {
        status: url.searchParams.get('status') ?? undefined,
        limit: bounded(url.searchParams.get('limit'), 50, 200),
      })
      const counts = {}
      try { for (const row of mem().prepare('SELECT status, COUNT(*) AS n FROM memory_experiences GROUP BY status').all()) counts[row.status] = row.n } catch { /* best effort */ }
      return { ok: true, experiences, counts }
    })

    endpoint('memory/experience', async (url) => {
      const id = url.searchParams.get('id')
      const detail = id ? experienceDetail(id, { db: mem() }) : null
      return detail ? { ok: true, experience: detail } : { ok: false, error: 'experience not found' }
    })

    endpoint('memory/experiments', async (url) => ({
      ok: true,
      experiments: listExperiments(mem(), {
        experienceId: url.searchParams.get('experienceId') ?? undefined,
        status: url.searchParams.get('status') ?? undefined,
        limit: bounded(url.searchParams.get('limit'), 50, 120),
      }),
    }))

    endpoint('memory/lineage', async (url) => ({ ok: true, ...lineageView(mem(), { limit: bounded(url.searchParams.get('limit'), 200, 500) }) }))

    endpoint('memory/lineage/diff', async (url) => {
      const a = url.searchParams.get('a')
      const b = url.searchParams.get('b')
      const result = a && b ? diffVersions(mem(), a, b) : null
      return result ? { ok: true, ...result } : { ok: false, error: '缺少版本 id 或版本不存在' }
    })

    endpoint('memory/export', async (url) => {
      const { from, to } = rangeOf(url)
      const pack = researchExport(mem(), { from, to })
      return { ok: true, ...pack }
    })

    /** Bar-aligned markers for the market-radar K-line overlay. */
    endpoint('memory/markers', async (url) => {
      const key = url.searchParams.get('key')
      if (!key) return { ok: true, markers: [] }
      const runId = url.searchParams.get('runId') ?? null
      const limit = bounded(url.searchParams.get('limit'), 80, 300)
      const rows = mem().prepare(`
        SELECT event_id, type, occurred_at, run_id, payload, status FROM memory_events
        WHERE instrument = ? AND type IN ('decision','execution.order') ${runId ? 'AND run_id = ?' : ''}
        ORDER BY occurred_at DESC LIMIT ?
      `).all(...(runId ? [key, runId, limit] : [key, limit]))
      const markers = rows.map(row => {
        const payload = JSON.parse(row.payload ?? '{}')
        return {
          eventId: row.event_id,
          type: row.type,
          at: row.occurred_at,
          runId: row.run_id,
          action: payload.action ?? null,
          direction: payload.direction ?? null,
          reason: payload.reason ?? payload.note ?? null,
          price: payload.price ?? null,
          status: row.status,
          traceable: true,
        }
      })
      return { ok: true, key, runId, markers }
    })

    endpoint('memory/experiences/propose', async (_url, req) => {
      const body = await readJson(req)
      const result = proposeExperience(body, { db: mem(), source: 'user' })
      if (result.ok) { logEvent({ kind: 'memory', action: 'propose', status: 'ok', note: String(result.experience?.title ?? '').slice(0, 120) }); rebuildCore() }
      return result
    }, 'POST')

    endpoint('memory/experience/transition', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      if (typeof body?.id !== 'string' || !body.id.trim()) return { ok: false, error: '缺少经验 id' }
      const result = transitionExperience(body.id, body.status, { approvedBy: body.approvedBy ?? null, note: body.note ?? null, db: mem() })
      if (result.ok) { logEvent({ kind: 'memory', action: 'transition', status: 'ok', note: `${body.id} → ${body.status}` }); rebuildCore() }
      return result
    }, 'POST')

    endpoint('memory/experience/validate', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      if (typeof body?.id !== 'string' || !body.id.trim()) return { ok: false, error: '缺少经验 id（请先点开一条经验再校验）' }
      const result = await validateExperience(body.id, { days: Number(body.days ?? 180), step: Number(body.step ?? 1), db: mem() })
      logEvent({ kind: 'memory', action: 'validate', status: result.ok ? 'ok' : 'error', note: String(body.id ?? '') })
      if (result.ok) rebuildCore()
      return result
    }, 'POST')

    endpoint('memory/distill', async () => {
      const snap = lastGood()
      const review = snap?.review
      if (!review) return { ok: false, error: '还没有复盘可提炼' }
      const result = distillReview(review, snap, { db: mem() })
      if (result.created) { logEvent({ kind: 'memory', action: 'distill', status: 'ok', note: `新增 ${result.created} 条候选经验` }); rebuildCore() }
      return result
    }, 'POST')

    endpoint('memory/counterfactual', async (_url, req) => {
      const body = await readJson(req)
      return counterfactual(String(body.eventId ?? ''), { db: mem(), days: Number(body.days ?? 30) })
    }, 'POST')

    endpoint('memory/meta', async (url) => {
      const { from, to } = rangeOf(url)
      const metrics = computeMetrics(mem(), { from, to })
      return metaPropose({ db: mem(), metrics })
    }, 'POST')

    endpoint('memory/external/simulate', async (_url, req) => {
      const body = await readJson(req)
      const result = await simulateExternalDecision(body, { db: mem() })
      logEvent({ kind: 'memory', action: 'external', status: result.ok ? 'ok' : 'error', note: `${body.instrument ?? '—'} ${body.action ?? '—'} · 仅模拟` })
      return result
    }, 'POST')

    endpoint('memory/prune', async (_url, req) => {
      const body = await readJson(req)
      const result = pruneMemory(mem(), {
        keepDailyDays: Number(body.keepDailyDays ?? 30),
        keepTickDays: Number(body.keepTickDays ?? 14),
        keepDecisionDays: Number(body.keepDecisionDays ?? 14),
      })
      logEvent({ kind: 'memory', action: 'prune', status: 'ok', note: JSON.stringify(result).slice(0, 160) })
      return { ok: true, ...result }
    }, 'POST')

    // 1.0.125: on-demand DB health pass. Compacts legacy 345KB snapshots / 5.8KB
    // decisions, prunes old high-frequency rows, truncates WAL and VACUUMs.
    endpoint('memory/optimize', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const result = optimizeMemory({
        db: mem(),
        vacuum: body?.vacuum !== false,
        compact: body?.compact !== false,
        forceCompact: body?.forceCompact === true,
        doPrune: body?.prune !== false,
        keepTickDays: Number(body?.keepTickDays ?? 5),
        keepDecisionDays: Number(body?.keepDecisionDays ?? 7),
      })
      logEvent({ kind: 'memory', action: 'optimize', status: 'ok', note: `snapshot -${result.pruned?.removedTicks ?? 0} / decision -${result.pruned?.removedDecisions ?? 0} / compact ${result.compaction?.changed ?? 0} / ${result.beforeMB}MB→${result.afterMB}MB${result.vacuumed ? ' · vacuum' : ''}` })
      return result
    }, 'POST')

    // 1.0.104: manual trigger for the same automatic experience loop (no
    // approval needed; this simply runs it now instead of waiting 15 minutes).
    // Also useful for tests/diagnostics. Human veto remains experience/transition.
    endpoint('memory/auto-evolve', async (_url, req) => {
      const body = req.method === 'POST' ? await readJson(req).catch(() => ({})) : {}
      const result = await autoEvolveExperiences({ db: mem(), maxValidate: Number(body.maxValidate ?? 20), staleHours: Number(body.staleHours ?? 12), failedKeepHours: body.failedKeepHours !== undefined ? Number(body.failedKeepHours) : 1 })
      if (result.changed) rebuildCore()
      logEvent({ kind: 'memory', action: 'auto-evolve', status: 'ok', note: `手动触发：晋级 ${result.validated.length} / 证伪 ${result.falsified.length} / 过期 ${result.expired.length} / 清理 ${result.pruned.length}` })
      return result
    }, 'POST')

    // LLM token-window / budget visibility (read-only).
    endpoint('llm/usage', async () => ({ ok: true, ...llmUsageStatus() }))

    endpoint('memory/concept', async (url) => {
      const from = Number(url.searchParams.get('from') ?? 0) || 0
      const to = Number(url.searchParams.get('to') ?? 0) || Date.now()
      const view = buildEvolutionView({ stateRoot: stateRoot(), db: mem(), config: loadConfig(), from, to })
      // 1.0.108: failure memory + active loss guards travel with the evolution view.
      const fl = getFailureLessons(); const lg = getLossGuards(); const ag = activeLossGuards()
      return { ...view, failureLessons: { lessons: fl.lessons.slice(0, 40), total: fl.lessons.length, updatedAt: fl.updatedAt ?? null, guards: { symbols: ag.raw.symbols ?? {}, sides: ag.raw.sides ?? {}, updatedAt: lg.updatedAt ?? null, activeSymbols: [...ag.symbols], activeSides: [...ag.sides] } } }
    })
    endpoint('memory/evolution', async (url) => {
      const from = Number(url.searchParams.get('from') ?? 0) || 0
      const to = Number(url.searchParams.get('to') ?? 0) || Date.now()
      const view = buildEvolutionView({ stateRoot: stateRoot(), db: mem(), config: loadConfig(), from, to })
      // 1.0.110: failure memory + guards must travel with the EVOLUTION view
      // (the 1.0.108 patch accidentally attached it to memory/concept only, so
      // the 规律与验证 UI showed "失败教训 0 条" even when 32 existed).
      const fl = getFailureLessons(); const lg = getLossGuards(); const ag = activeLossGuards()
      return { ...view, failureLessons: { lessons: fl.lessons.slice(0, 40), total: fl.lessons.length, updatedAt: fl.updatedAt ?? null, guards: { symbols: ag.raw.symbols ?? {}, sides: ag.raw.sides ?? {}, updatedAt: lg.updatedAt ?? null, activeSymbols: [...ag.symbols], activeSides: [...ag.sides] } } }
    })
    endpoint('memory/decision-log', async (url) => readDecisionLog({
      stateRoot: stateRoot(),
      limit: bounded(url.searchParams.get('limit'), 100, 500),
      format: url.searchParams.get('format') === 'jsonl' ? 'jsonl' : 'json',
    }))
    endpoint('memory/concept/rebuild', async () => ({ ok: true, ...conceptGraph(mem(), { force: true }) }), 'POST')

    endpoint('memory/growth', async () => ({ ok: true, ...growthOf(mem()) }))

    endpoint('memory/contract', async (url) => {
      const result = contractAudit(mem(), { limit: Math.min(2000, Number(url.searchParams.get('limit') ?? 400) || 400), since: Number(url.searchParams.get('since') ?? 0) || 0 })
      return { ok: true, ...result }
    })

    endpoint('memory/audit', async (url) => {
      const result = listAudit(mem(), {
        status: url.searchParams.get('status') ?? 'pending',
        severity: url.searchParams.get('severity') ?? '',
        rule: url.searchParams.get('rule') ?? '',
        limit: Math.min(200, Number(url.searchParams.get('limit') ?? 60) || 60),
      })
      return { ok: true, ...result }
    })

    endpoint('memory/audit/scan', async () => {
      const result = scanAudit(mem())
      const core = rebuildCore()
      logEvent({ kind: 'memory', action: 'audit-scan', status: 'ok', note: `发现 ${result.created} 条新问题` })
      return { ok: true, ...result, coreBuilt: core?.built ?? 0 }
    }, 'POST')

    endpoint('memory/audit/fix', async (_url, req) => {
      const body = await readJson(req)
      if (!body?.id) return { ok: false, error: '缺少审计 id' }
      try {
        const result = fixAudit(mem(), body.id, { patch: body.patch, note: body.note, actor: body.actor ?? 'human' })
        if (result.ok) rebuildCore()
        logEvent({ kind: 'memory', action: 'audit-fix', status: result.ok ? 'ok' : 'error', note: `${body.id} ${result.error ?? '已修正'}` })
        return result
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    }, 'POST')

    endpoint('memory/audit/auto', async (_url, req) => {
      const body = await readJson(req)
      const result = await autoFixAudit(mem(), { config: loadConfig(), limit: Number(body.limit ?? 30) || 30, useLlm: body.useLlm !== false, rule: String(body.rule ?? '') })
      const core = rebuildCore()
      logEvent({ kind: 'memory', action: 'audit-auto', status: 'ok', note: `修复 ${result.fixed} 条，AI ${result.ai ? '已调用' : '未调用'}` })
      return { ok: true, ...result, coreBuilt: core?.built ?? 0 }
    }, 'POST')

    endpoint('memory/audit/ignore', async (_url, req) => {
      const body = await readJson(req)
      const result = ignoreAudit(mem(), { rule: String(body.rule ?? ''), ids: Array.isArray(body.ids) ? body.ids : [], note: body.note })
      if (result.ok) rebuildCore()
      logEvent({ kind: 'memory', action: 'audit-ignore', status: result.ok ? 'ok' : 'error', note: `${body.rule ?? 'ids'} ${result.changed ?? 0} 条标记为历史已知` })
      return result
    }, 'POST')

    endpoint('memory/core', async () => ({ ok: true, config: publicConfig().memory?.core ?? null, ...coreStatus(mem()) }))

    endpoint('memory/core/rebuild', async (url) => {
      const days = Math.max(1, Number(url.searchParams.get('days') ?? 30) || 30)
      const result = structuredCore(mem(), { from: Date.now() - days * 86400000, to: Date.now() })
      logEvent({ kind: 'memory', action: 'core-build', status: 'ok', note: `${result.built} 个核心单元` })
      return { ok: true, ...result }
    }, 'POST')

    endpoint('memory/import', async (_url, req) => {
      const body = await readJson(req)
      if (body?.manifest?.schema !== 'd01.memory.package.v1') return { ok: false, error: '不是 d01.memory.package.v1 记忆包' }
      const db = mem()
      let importedEvents = 0
      for (const event of (Array.isArray(body.events) ? body.events : []).slice(0, 3000)) {
        if (!event?.type || !event?.occurredAt) continue
        const inserted = insertMemoryEvent(db, {
          ...event,
          eventId: `imp:${event.eventId ?? event.type + event.occurredAt}`,
          legacy: true,
          source: 'import',
          workspaceId: event.workspaceId ?? 'd01-local',
        })
        if (inserted.inserted) importedEvents += 1
      }
      let importedExperiences = 0
      for (const item of (Array.isArray(body.experiences) ? body.experiences : []).slice(0, 200)) {
        const result = proposeExperience({
          title: item.title, hypothesis: item.hypothesis, scope: item.scope, metrics: item.metrics,
          dataset: item.dataset, note: `导入自记忆包（${item.status ?? 'candidate'}）：${item.note ?? ''}`,
        }, { db, source: 'import' })
        if (result.ok) importedExperiences += 1
      }
      logEvent({ kind: 'memory', action: 'import', status: 'ok', note: `${importedEvents} 事件 · ${importedExperiences} 经验` })
      return { ok: true, importedEvents, importedExperiences, note: '导入内容作为历史草稿，不参与自动晋级。' }
    }, 'POST')


    const cloudOf = () => ({ ...CLOUD_DEFAULTS, ...(loadConfig().cloud ?? {}) })
    endpoint('storage/status', async () => storageStatus())
    endpoint('storage/cold/query', async (url) => queryCold({
      from: Number(url.searchParams.get('from') ?? 0),
      to: Number(url.searchParams.get('to') ?? Date.now()),
      type: url.searchParams.get('type') ?? '',
      q: url.searchParams.get('q') ?? '',
      limit: Number(url.searchParams.get('limit') ?? 200),
    }))
    endpoint('storage/maintain', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      return maintain({
        hotCapGb: Number(body?.hotCapGb) > 0 ? Number(body.hotCapGb) : undefined,
        retentionDays: Number(body?.retentionDays) > 0 ? Number(body.retentionDays) : undefined,
        vacuum: body?.vacuum !== false,
        force: body?.force === true,
      })
    }, 'POST')
    endpoint('storage/training', async () => trainingInfo())
    endpoint('storage/retention', async () => retentionStatus())
    endpoint('storage/retention/run', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      // Manual "立即整理": apply only (backup first, critical data never deleted).
      const result = runRetention({ mode: 'apply', backup: body?.backup !== false, log: null })
      return { ok: result.ok !== false, ...result }
    }, 'POST')
    endpoint('storage/retention/backups', async () => ({ ok: true, backups: listRetentionBackups() }))
    endpoint('storage/training/export', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      return exportTraining({ limit: Math.max(1000, Math.min(500000, Number(body?.limit) || 100000)) })
    }, 'POST')

    endpoint('cloud/status', async () => ({ ok: true, ...(await cloudStatus(cloudOf())) }))
    endpoint('cloud/config', async (_url, req) => {
      const body = await readJson(req)
      const patch = {}
      if (typeof body.repoPath === 'string' && body.repoPath.trim()) patch.repoPath = body.repoPath.trim()
      if (typeof body.remote === 'string') patch.remote = body.remote.trim()
      if (typeof body.auto === 'boolean') patch.auto = body.auto
      saveConfig({ cloud: { ...cloudOf(), ...patch } })
      return { ok: true, ...(await cloudStatus(cloudOf())) }
    }, 'POST')
    endpoint('cloud/export', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const cloud = cloudOf()
      const result = await exportCloud(cloud, { click: 'manual', force: body?.force === true, push: body?.push === true, version: PKG.version })
      saveConfig({ cloud: { ...cloud, lastExportAt: result.manifest?.generatedAt ?? Date.now(), lastSnapshot: result.month, lastCommit: result.commit, lastError: result.pushError ?? null } })
      return { ok: result.ok, ...result }
    }, 'POST')
    endpoint('cloud/restore', async (_url, req) => {
      const body = await readJson(req)
      if (body?.confirm !== 'restore') throw new Error('恢复会覆盖本机数据；请传入 confirm=restore')
      const result = await restoreCloud({ repoPath: cloudOf().repoPath, snapshot: body.snapshot ?? 'latest' })
      return { ok: true, ...result }
    }, 'POST')

    // ---- YUANSHI external-model bridge ------------------------------------
    // The model is a separate Python service. These routes are the only bridge
    // between it and the cockpit: observations go out, forecasts come back, and
    // outcomes/training are operator-visible. No route here sends an order.
    const yuanxiError = error => ({
      ok: false,
      error: String(error?.message ?? error),
      code: error?.code ?? null,
      details: error?.details ?? null,
    })
    const yuanxiDefsNow = config => universeOf(config).map(defOf).filter(Boolean)
    const yuanxiMarketVenue = () => {
      const info = venueInfo()
      return info.live ? info.venue : 'binance'
    }

    endpoint('yuanxi/status', async () => {
      const config = loadConfig()
      return yuanxiStatus({
        config,
        defs: yuanxiDefsNow(config),
        now: Date.now(),
        marketVenue: yuanxiMarketVenue(),
        forceService: false,
      })
    })

    // Model decision trace / "决策链" (task-50): auditable inputs → model output
    // → arbitration → risk/plan → execution. Read-only: the live chain is
    // derived from lastGood + live forecasts/orders/cooldowns/paper/session;
    // only real ticks append to the bounded recent ring. No secrets, no full
    // feature vectors, no fabricated attention/chain-of-thought.
    endpoint('yuanxi/decision-trace', async url => {
      const now = Date.now()
      try {
        return traceView({
          snapshot: lastGood(),
          symbol: url.searchParams.get('symbol') ?? url.searchParams.get('key') ?? '',
          limit: url.searchParams.get('limit') ?? undefined,
          now,
          // task-56: plain-language explanation layer (additive; explain=0 disables).
          locale: url.searchParams.get('locale') ?? 'zh',
          explain: url.searchParams.get('explain') ?? 'all',
        })
      } catch (error) {
        return {
          ok: false, schema: 'd01.yuanxi.decision-trace.v1', code: 'trace_unavailable',
          error: `trace 不可用：${String(error?.message ?? error).slice(0, 180)}`,
          generatedAt: now, serverNow: now, empty: true,
          control: null, model: null, attribution: null,
          selected: null, current: null, symbols: [], recent: [],
          limits: { ringMax: 300, maxLimit: 200, limit: 50, returned: 0, symbols: 0, current: 0, ringStored: 0 },
          retention: null, errors: [String(error?.message ?? error).slice(0, 140)],
        }
      }
    })

    // task-56: plain-language decision explanation (human-readable layer over the
    // same traceView; no duplicate rules, no LLM call, no attention/CoT fabrication).
    // GET /d01/api/yuanxi/decision-explain?symbol=&limit=10&locale=zh|en
    // Returns {ok, schema:'d01.yuanxi.decision-explain.v1', locale, selected,
    //          current:{id,key,label,action,reasonCode,ts,headline,explain},
    //          recent:[same, ...], control, model, snapshot, limits, errors}
    endpoint('yuanxi/decision-explain', async url => {
      const now = Date.now()
      try {
        const locale = url.searchParams.get('locale') ?? 'zh'
        const rawLimit = Number(url.searchParams.get('limit') ?? 10)
        const limit = Math.max(1, Math.min(50, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 10))
        const view = traceView({
          snapshot: lastGood(),
          symbol: url.searchParams.get('symbol') ?? url.searchParams.get('key') ?? '',
          limit,
          now,
          locale,
          explain: 'all',
        })
        const out = explainView(view, { locale, limit, now })
        return { ...out, ok: view?.ok !== false, errors: [...(out.errors ?? []), ...(view?.errors ?? [])].slice(0, 8) }
      } catch (error) {
        return {
          ok: false, schema: 'd01.yuanxi.decision-explain.v1', code: 'explain_unavailable',
          error: `decision explain 不可用：${String(error?.message ?? error).slice(0, 180)}`,
          generatedAt: now, serverNow: now, locale: 'zh', selected: null, current: null, recent: [],
          control: null, model: null, snapshot: null, limits: { limit: 10, returned: 0, recentAvailable: 0 },
          errors: [String(error?.message ?? error).slice(0, 140)],
        }
      }
    })

    endpoint('yuanxi/config', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const patch = {}
      if ('enabled' in body) patch.enabled = body.enabled === true
      if ('mode' in body) patch.mode = body.mode === 'advisory' ? 'advisory' : 'primary'
      // Canonical engine ids: yuanshi | macro | mtf | ys | rules. Legacy
      // 'unified' is stored as 'yuanshi'; unknown values normalize to 'yuanshi'.
      // 'macro' = main engine trades the deployed YUANSHI-Macro live model.
      if ('engine' in body) patch.engine = body.engine === 'macro' || body.engine === 'mtf' || body.engine === 'ys' || body.engine === 'rules' ? body.engine : 'yuanshi'
      if ('autoFallback' in body) patch.autoFallback = body.autoFallback === true
      if ('fallbackEngine' in body) patch.fallbackEngine = body.fallbackEngine === 'flat' ? 'flat' : 'rules'
      if ('timeframe' in body) {
        if (!MTF_TIMEFRAMES[body.timeframe]) return { ok: false, error: `不支持的周期 ${String(body.timeframe)}；可用：${Object.keys(MTF_TIMEFRAMES).join(' / ')}` }
        patch.timeframe = body.timeframe
      }
      if ('horizonBars' in body) patch.horizonBars = Math.max(1, Math.min(24, Math.round(Number(body.horizonBars) || 1)))
      if ('delaySec' in body) patch.delaySec = Math.max(0, Math.min(60, Number(body.delaySec) || 0))
      if ('graceSec' in body) patch.graceSec = Math.max(0, Math.min(300, Number(body.graceSec) || 0))
      if ('historyBars' in body) patch.historyBars = body.historyBars == null || body.historyBars === '' ? null : Math.max(120, Math.min(10000, Math.round(Number(body.historyBars) || 0)))
      if ('venue' in body) patch.venue = ['auto', 'binance', 'okx'].includes(body.venue) ? body.venue : 'auto'
      if ('stalePolicy' in body) patch.stalePolicy = body.stalePolicy === 'hold' ? 'hold' : 'flatten'
      if ('baseUrl' in body) {
        try { patch.baseUrl = normalizeBaseUrl(body.baseUrl) } catch (error) { return yuanxiError(error) }
      }
      if ('prewindowMin' in body) patch.prewindowMin = Math.max(20, Math.min(120, Number(body.prewindowMin) || 58))
      if ('settleDelayMin' in body) patch.settleDelayMin = Math.max(0, Math.min(1440, Number(body.settleDelayMin) || 0))
      if ('requestTimeoutMs' in body) patch.requestTimeoutMs = Math.max(1000, Math.min(60000, Number(body.requestTimeoutMs) || 7000))
      if ('minAbsSize' in body) patch.minAbsSize = Math.max(0, Math.min(0.6, Number(body.minAbsSize) || 0))
      if ('allowLateResearch' in body) patch.allowLateResearch = body.allowLateResearch === true
      // Classic × model control (object or flat control* fields). Empty/absent
      // mode means legacy; clamping/enum validation lives in arbitration.js.
      if ('control' in body || Object.keys(CONTROL_PARAMS).some(key => key in body)) {
        const flat = {}
        for (const [param, key] of Object.entries(CONTROL_PARAMS)) {
          if (param in body) flat[key] = body[param] === '' || body[param] === null ? null : body[param]
        }
        if (body.control === '' || body.control === null) flat.mode = null
        if (typeof body.control === 'string' && body.control !== '') flat.mode = body.control
        const incoming = body.control && typeof body.control === 'object' && !Array.isArray(body.control) ? body.control : {}
        // Start from the resolved current config (supports flat controlMode and
        // avoids dropping the mode when only one field is patched).
        const merged = { ...resolveControlConfig(loadConfig().yuanxi ?? {}), ...incoming, ...flat }
        patch.control = toStoredControlConfig({ control: merged })
      }
      if (typeof body.token === 'string') patch.token = body.token
      if (!Object.keys(patch).length) return { ok: false, error: '没有可保存的 YUANSHI 配置' }
      saveConfig({ yuanxi: patch })
      logEvent({ kind: 'yuanxi', action: 'config', status: 'ok', note: `enabled=${Boolean(patch.enabled ?? loadConfig().yuanxi?.enabled)} mode=${patch.mode ?? loadConfig().yuanxi?.mode ?? 'primary'}` })
      return { ok: true, config: publicConfig().yuanxi }
    }, 'POST')

    endpoint('yuanxi/refresh', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const config = loadConfig()
      try {
        const result = await manualYuanxiRefresh({
          config,
          defs: yuanxiDefsNow(config),
          now: Date.now(),
          allowLate: body?.allowLate === true,
          marketVenue: yuanxiMarketVenue(),
        })
        logEvent({
          kind: 'yuanxi', action: 'refresh', status: result.ok ? 'ok' : 'warn',
          note: `entry=${result.entryMs ?? '—'} saved=${result.saved ?? 0}/${result.expected ?? 0}${result.late ? ' late' : ''}${result.error ? ` · ${String(result.error).slice(0, 120)}` : ''}`,
        })
        return result
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'refresh', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return yuanxiError(error)
      }
    }, 'POST')

    endpoint('yuanxi/train', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const source = body?.overrides && typeof body.overrides === 'object' ? body.overrides : body
      const keys = ['min_samples', 'min_train_samples', 'min_val_samples', 'min_new', 'min_improve', 'direction_tolerance', 'steps', 'lr', 'weight_decay', 'batch_size', 'val_fraction', 'auto_promote', 'reason',
        'timeframe', 'timeframes', 'horizonBars', 'historyBars', 'symbols', 'options', 'mtf', 'unified']
      const overrides = {}
      for (const key of keys) if (source && source[key] !== undefined) overrides[key] = source[key]
      try {
        const result = await startYuanxiTraining({ config: loadConfig(), overrides })
        logEvent({ kind: 'yuanxi', action: 'train', status: 'ok', note: `job=${result.job?.id ?? '—'} status=${result.job?.status ?? '—'}` })
        return { ok: true, job: result.job, raw: result.raw }
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'train', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return yuanxiError(error)
      }
    }, 'POST')

    endpoint('yuanxi/mtf/train', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const config = loadConfig()
      const base = config.yuanxi ?? {}
      const timeframe = body?.timeframe ?? base.timeframe ?? '15m'
      const horizonBars = body?.horizonBars ?? base.horizonBars ?? 1
      if (!MTF_TIMEFRAMES[timeframe]) return { ok: false, error: `不支持的周期 ${String(timeframe)}` }
      const forced = {
        ...config,
        yuanxi: {
          ...base,
          engine: 'mtf',
          timeframe,
          horizonBars: Math.max(1, Math.min(24, Math.round(Number(horizonBars) || 1))),
        },
      }
      const overrides = {
        timeframe,
        horizonBars: forced.yuanxi.horizonBars,
        historyBars: body?.historyBars ?? body?.bars ?? null,
        symbols: body?.symbols ?? null,
        options: body?.options ?? null,
      }
      try {
        const result = await startYuanxiTraining({ config: forced, overrides })
        const model = result?.raw?.model ?? null
        logEvent({ kind: 'yuanxi', action: 'mtf-train', status: model?.status === 'active' ? 'ok' : 'warn', note: `tf=${timeframe} H=${forced.yuanxi.horizonBars} version=${model?.version ?? '—'} gate=${model?.gate?.passed ?? false}` })
        return { ok: true, model, raw: result?.raw ?? null, job: result?.job ?? null }
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'mtf-train', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return yuanxiError(error)
      }
    }, 'POST')

    endpoint('yuanxi/unified/train', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const config = loadConfig()
      const base = config.yuanxi ?? {}
      const requested = body?.timeframes ?? body?.timeframe ?? null
      const timeframes = Array.isArray(requested)
        ? requested
        : typeof requested === 'string' && requested.trim()
          ? requested.split(',').map(s => s.trim()).filter(Boolean)
          : Object.keys(MTF_TIMEFRAMES)
      const horizonBars = Math.max(1, Math.min(24, Math.round(Number(body?.horizonBars ?? 1) || 1)))
      const forced = {
        ...config,
        yuanxi: {
          ...base,
          engine: 'yuanshi',
          timeframe: MTF_TIMEFRAMES[timeframes[0]] ? timeframes[0] : (base.timeframe ?? '12h'),
          horizonBars,
        },
      }
      const overrides = {
        timeframes,
        horizonBars,
        historyBars: body?.historyBars ?? body?.bars ?? null,
        symbols: body?.symbols ?? null,
        options: body?.options ?? null,
        unified: true,
      }
      try {
        const result = await startYuanxiTraining({ config: forced, overrides })
        const model = result?.raw?.model ?? null
        logEvent({ kind: 'yuanxi', action: 'unified-train', status: model?.gate?.passed ? 'ok' : 'warn', note: `unified version=${model?.version ?? '—'} profiles=${Object.keys(model?.profiles ?? {}).length} passed=${(model?.gate?.passed_profiles ?? []).length}` })
        return { ok: true, model, raw: result?.raw ?? null, job: result?.job ?? null }
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'unified-train', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return yuanxiError(error)
      }
    }, 'POST')

    endpoint('yuanxi/promote', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      if (!body?.version) return { ok: false, error: '缺少要晋升的模型版本 version' }
      try {
        const result = await promoteYuanxiVersion({ config: loadConfig(), version: String(body.version), reason: body.reason })
        logEvent({ kind: 'yuanxi', action: 'promote', status: 'ok', note: `version=${body.version}` })
        pushMessage({ category: 'system', title: 'YUANSHI 模型已晋升', body: `active → ${body.version}。旧版本已归档，可在模型列表回退。`, action: { type: 'open-panel', view: 'yuanxi' }, dedupeKey: `yuanxi:promote:${body.version}` })
        return { ok: true, model: result.model, raw: result.raw }
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'promote', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return yuanxiError(error)
      }
    }, 'POST')

    endpoint('yuanxi/reject', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      if (!body?.version) return { ok: false, error: '缺少要拒绝的模型版本 version' }
      try {
        const result = await rejectYuanxiVersion({ config: loadConfig(), version: String(body.version), reason: body.reason })
        logEvent({ kind: 'yuanxi', action: 'reject', status: 'ok', note: `version=${body.version}` })
        return { ok: true, model: result.model, raw: result.raw }
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'reject', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return yuanxiError(error)
      }
    }, 'POST')

    endpoint('yuanxi/settle', async () => {
      try {
        const result = await performYuanxiMaintenance({ config: loadConfig(), now: Date.now(), force: true })
        logEvent({ kind: 'yuanxi', action: 'settle', status: result.failed ? 'warn' : 'ok', note: `due=${result.due} settled=${result.settled} failed=${result.failed}` })
        return { ok: true, ...result }
      } catch (error) {
        return yuanxiError(error)
      }
    }, 'POST')

    // YUANSHI macro training room (元始宏观训练室). Reads the Python trainer's
    // state files under <stateRoot>/state/yuanxi/macro/ and starts/stops
    // Project-YUANSHI/tools/yuanshi_macro/train.py through the Node control
    // script (argv arrays only, no shell strings; state root is D-01's own).
    endpoint('yuanxi/macro/status', async url => {
      const rawLog = Number(url.searchParams.get('log'))
      const log = Number.isFinite(rawLog) ? Math.max(1, Math.min(2000, Math.round(rawLog))) : 120
      try {
        return readMacroStatus(stateRoot(), { log })
      } catch (error) {
        return { ok: false, code: 'macro_status_failed', error: String(error?.message ?? error) }
      }
    })

    endpoint('yuanxi/macro/start', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
      const maxHours = Number(payload.maxHours ?? 4)
      if (!Number.isFinite(maxHours) || maxHours < 1 || maxHours > 24) {
        return { ok: false, code: 'bad_max_hours', error: 'maxHours 必须在 1..24 之间' }
      }
      let epochs = null
      if (payload.epochs !== undefined && payload.epochs !== null && payload.epochs !== '') {
        const n = Number(payload.epochs)
        if (!Number.isInteger(n) || n < 1 || n > 10000) {
          return { ok: false, code: 'bad_epochs', error: 'epochs 必须是 1..10000 的整数' }
        }
        epochs = n
      }
      const quick = payload.quick === true
      const online = payload.online === true
      try {
        const result = await startMacroTraining({ stateRoot: stateRoot(), maxHours, quick, online, epochs })
        logEvent({
          kind: 'yuanxi', action: 'macro-start', status: result.ok ? 'ok' : 'warn',
          note: result.ok
            ? `pid=${result.pid} maxHours=${maxHours}${quick ? ' quick' : ''}${online ? ' online' : ''}${epochs ? ` epochs=${epochs}` : ''}`
            : `${result.code ?? 'error'}${result.pid ? ` pid=${result.pid}` : ''} ${String(result.error ?? '').slice(0, 100)}`,
        })
        return result
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'macro-start', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'macro_start_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    endpoint('yuanxi/macro/stop', async () => {
      try {
        const result = await stopMacroTraining({ stateRoot: stateRoot() })
        logEvent({
          kind: 'yuanxi', action: 'macro-stop',
          status: result.stopped || result.already_stopped ? 'ok' : 'warn',
          note: `pid=${result.pid ?? '—'} stopped=${Boolean(result.stopped)} already=${Boolean(result.already_stopped)}${result.forced ? ' forced' : ''}`,
        })
        return result
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'macro-stop', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'macro_stop_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    // Macro model go-live / take-offline, the 7-day paper-trading loop and the
    // manual gated fine-tune. deploy.json / live/* / evolution.json are owned
    // by the trainer's live.py; the Node control plane starts/stops it.
    endpoint('yuanxi/macro/deploy', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
      const active = payload.active !== false
      // days is optional: omitted => keep the existing deploy's days (or 7 for a fresh deploy).
      let days
      if (payload.days !== undefined && payload.days !== null && payload.days !== '') {
        const rawDays = Number(payload.days)
        if (!Number.isFinite(rawDays) || rawDays < 1 || rawDays > 30) {
          return { ok: false, code: 'bad_days', error: 'days 必须在 1..30 之间' }
        }
        days = Math.round(rawDays)
      }
      // version selects the checkpoint to deploy (manual deploy / rollback):
      // ys-macro-*.pt named full checkpoint, ys-macro-ft-* (ft-*.pt) or baseline
      // report.version (model.pt). Omitted => keep current deploy.version.
      const version = payload.version !== undefined && payload.version !== null && String(payload.version).trim()
        ? String(payload.version).trim() : null
      let threshold
      if (payload.threshold !== undefined && payload.threshold !== null && payload.threshold !== '') {
        threshold = Number(payload.threshold)
        if (!Number.isFinite(threshold) || threshold < 0 || threshold > 0.5) {
          return { ok: false, code: 'bad_threshold', error: 'threshold 必须在 0..0.5 之间' }
        }
      }
      const startLive = payload.startLive !== false
      try {
        const result = active
          ? await deployMacro({ stateRoot: stateRoot(), env: process.env, days, threshold, startLive, version })
          : await undeployMacro({ stateRoot: stateRoot(), env: process.env })
        logEvent({
          kind: 'yuanxi', action: 'macro-deploy',
          status: result.ok === false ? 'warn' : 'ok',
          note: active
            ? (result.ok === false
              ? `deploy failed: ${result.code ?? 'error'} ${String(result.error ?? '').slice(0, 100)}`
              : `version=${result.deploy?.version ?? '—'} previous=${result.previousVersion ?? '—'} changed=${Boolean(result.changed)} threshold=${result.deploy?.threshold ?? '—'} profiles=${(result.deploy?.profiles ?? []).join(',')} days=${result.deploy?.days ?? days ?? '—'}${result.already_running ? ` live already pid=${result.pid}` : (result.live?.pid ? ` live pid=${result.live.pid}` : ' live=not_started')}`)
            : `undeploy active=false stopped=${Boolean(result.stopped)}${result.pid ? ` pid=${result.pid}` : ''}${result.forced ? ' forced' : ''}`,
        })
        return result
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'macro-deploy', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'macro_deploy_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    endpoint('yuanxi/macro/live/start', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
      let days = 7
      if (payload.days !== undefined && payload.days !== null && payload.days !== '') {
        const n = Number(payload.days)
        if (!Number.isFinite(n) || n < 1 || n > 30) return { ok: false, code: 'bad_days', error: 'days 必须在 1..30 之间' }
        days = Math.round(n)
      }
      try {
        const result = await startLiveMacro({ stateRoot: stateRoot(), env: process.env, days })
        logEvent({
          kind: 'yuanxi', action: 'macro-live-start',
          status: result.ok === false ? 'warn' : 'ok',
          note: result.ok
            ? (result.already_running ? `already_running pid=${result.pid}` : `pid=${result.pid} days=${result.days} endsAt=${result.endsAt ?? '—'}`)
            : `${result.code ?? 'error'} ${String(result.error ?? '').slice(0, 100)}`,
        })
        return result
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'macro-live-start', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'macro_live_start_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    endpoint('yuanxi/macro/live/stop', async () => {
      try {
        const result = await stopLiveMacro({ stateRoot: stateRoot(), env: process.env })
        logEvent({
          kind: 'yuanxi', action: 'macro-live-stop',
          status: result.stopped || result.already_stopped ? 'ok' : 'warn',
          note: `pid=${result.pid ?? '—'} stopped=${Boolean(result.stopped)} already=${Boolean(result.already_stopped)}${result.forced ? ' forced' : ''}`,
        })
        return result
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'macro-live-stop', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'macro_live_stop_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    endpoint('yuanxi/macro/finetune', async () => {
      try {
        const result = await finetuneMacro({ stateRoot: stateRoot(), env: process.env })
        logEvent({
          kind: 'yuanxi', action: 'macro-finetune',
          status: result.ok === false ? 'warn' : (result.accepted ? 'ok' : 'warn'),
          note: result.ok === false
            ? `${result.code ?? 'error'} ${String(result.error ?? '').slice(0, 100)}`
            : `accepted=${result.accepted} round=${result.round?.versionAfter ?? '—'} exit=${result.exitCode} elapsed=${result.elapsedMs ?? '—'}ms`,
        })
        return result
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'macro-finetune', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'macro_finetune_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    // YUANSHI-ONE: single model (v3 ALL 434) + continuous observation/evolution.
    // Default-on worker; status auto-starts it when enabled; training candidates
    // live in one/candidates and only gated candidates auto-land (one/active).
    endpoint('yuanxi/one/status', async () => {
      try { return { ...getOneStatus({ stateRoot: stateRoot() }) } } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    })
    endpoint('yuanxi/one/start', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      try { return { ...(await startOneEvolve({ stateRoot: stateRoot(), enabled: body?.enabled !== false })) } } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    }, 'POST')
    endpoint('yuanxi/one/stop', async () => {
      try { return { ...(await stopOneEvolve({ stateRoot: stateRoot() })) } } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    }, 'POST')
    endpoint('yuanxi/one/train-now', async () => {
      try { return { ...(await requestOneTrain({ stateRoot: stateRoot() })) } } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    }, 'POST')
    endpoint('yuanxi/one/config', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      try { return { ...(await configureOne({ stateRoot: stateRoot(), patch: body && typeof body === 'object' ? body : {} })) } } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    }, 'POST')
    endpoint('yuanxi/one/rollback', async () => {
      try { return { ...(await rollbackOneActive({ stateRoot: stateRoot() })) } } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    }, 'POST')

    // ── 模型与接入 (task-47): 注册表 / 导入 / 登记 / 一键用于实盘·模拟盘 / 回滚 ──
    // GET yuanxi/models is read-only (catalog + training + active + reasons).
    // POST activate/rollback are the ONLY paths that switch deploy / loop /
    // session / trading.mode; they require confirm:true, write audit + execution
    // events, and roll back previous state on failure. Nothing here runs at
    // plugin load; the live default state is only touched if the operator
    // explicitly calls activate (we never do that in development/tests).
    const modelCatalogNow = (opts = {}) => buildModelCatalog({
      stateRoot: stateRoot(),
      env: process.env,
      config: loadConfig(),
      deploy: readDeployRaw(stateRoot()),
      session: getSession(),
      loop: readLoopState(stateRoot()),
      includeHidden: opts.includeHidden === true || opts.includeHidden === '1' || opts.includeHidden === 'true',
      q: opts.q ?? '',
      family: opts.family ?? null,
      sourceClass: opts.sourceClass ?? null,
      hiddenOnly: opts.hiddenOnly === true || opts.hiddenOnly === '1' || opts.hiddenOnly === 'true',
    })

    // Real dependencies for the activation orchestrator (all closures over the
    // same D-01 primitives the Start/Stop/Close routes already use). Tests drive
    // activateModel() directly with mocks, never through this closure.
    const modelActivationDeps = () => ({
      getConfig: () => loadConfig(),
      saveConfig: patch => saveConfig(patch),
      getSession: () => getSession(),
      getPositions: () => {
        const st = loadState()
        return Object.entries(st?.positions ?? {}).map(([key, p]) => ({ key, side: p?.side ?? null, qty: Number(p?.qty ?? 0), label: p?.label ?? key }))
      },
      // Stop the current run WITHOUT closing positions; flatten is a separate,
      // explicitly confirmed step below so a failed stop can never close by accident.
      stopSession: async ({ reason } = {}) => {
        const { equity } = equityNow()
        const result = stopSession(reason ?? 'model-activation', equity)
        if (result?.stopped) {
          try { captureSession('stop', result.session, { reason: reason ?? 'model-activation', equity }) } catch { /* never block */ }
        }
        return result
      },
      // Mirrors POST /start (capital plan, paper-book resize, session start,
      // live leverage apply, memory capture, execution event) so the activated
      // model really runs under the same session machinery.
      startSession: async ({ goals, target } = {}) => {
        resetReconcile()
        const plan = await capitalPlan({ force: false })
        const paper = loadState()
        if (getSession().status !== 'running' && canInitializeCapital(paper, plan) && !pendingOrders().length) {
          resetPaperState(plan.equity)
        }
        const { equity } = equityNow()
        const result = startSession({
          profitPct: goals?.profitPct,
          lossPct: goals?.lossPct,
          hours: goals?.hours,
          maxTrades: goals?.maxTrades,
          equity,
          extreme: false,
        })
        if (result?.ok) {
          const config = loadConfig()
          if (config.margin && venueInfo().live) {
            const symbols = universeOf(config).filter(key => {
              const def = defOf(key)
              return Boolean(def && def.kind !== 'index' && def.market !== 'cn')
            })
            const apply = venueInfo().venue === 'okx' ? okxApplySettings : applySettings
            apply(symbols, config).catch(() => null)
          }
          try {
            captureSession('start', result.session, {
              configHash: configFingerprint(config),
              transform: config.strategy_runtime?.transform_mode ?? 'normal',
              live: venueInfo().live === true,
              activation: true,
            })
          } catch { /* memory capture must not block an activation */ }
          logEvent({
            kind: 'session', action: 'start', status: 'running',
            note: `模型接入（${target === 'live' ? '实盘' : '模拟盘'}）· 止盈 ${result.session?.goals?.profitPct ?? '—'}% · 止损 ${result.session?.goals?.lossPct ?? '—'}% · 周期 ${result.session?.goals?.hours ?? '—'}h · 最多 ${result.session?.goals?.maxTrades ?? '—'} 笔`,
          })
        }
        return result
      },
      // Flatten tracked positions using the existing close path: paper positions
      // close in the paper book; when the venue is armed live, closePaper submits
      // reduceOnly market orders through the normal order-settlement pipeline.
      // Live fills can settle asynchronously: replay pending orders for a bounded
      // window and report whatever is still open (activation then refuses/rolls back).
      flattenPositions: async ({ reason } = {}) => {
        const st = loadState()
        if (!Object.keys(st?.positions ?? {}).length) return { ok: true, closed: [] }
        try {
          const closed = await closePaper(['all'], reason ?? 'model-activation')
          const waitMs = Math.max(0, Math.min(60000, Number(process.env.D01_MODEL_ACTIVATION_FLATTEN_WAIT_MS ?? 10000) || 0))
          const deadline = Date.now() + waitMs
          while (Date.now() < deadline && Object.keys(loadState()?.positions ?? {}).length) {
            await new Promise(resolve => setTimeout(resolve, 350))
            try { await recoverExecution() } catch { /* pending close may still settle next poll */ }
          }
          const remaining = Object.keys(loadState()?.positions ?? {})
          return {
            ok: remaining.length === 0,
            closed: (closed ?? []).map(t => ({ key: t?.key ?? null, qty: t?.qty ?? null, price: t?.exit ?? null, pnl: t?.pnl ?? null, venue: t?.venue ?? null })),
            remaining,
            error: remaining.length ? `平仓后仍有 ${remaining.length} 个持仓未确认平掉（${remaining.slice(0, 6).join(', ')}）；请检查交易所订单` : undefined,
          }
        } catch (error) {
          return { ok: false, error: String(error?.message ?? error), closed: [] }
        }
      },
      readLoop: () => readLoopState(stateRoot()),
      stopLoop: () => stopModelLoop({ stateRoot: stateRoot(), env: process.env }),
      startLoop: (entry, opts) => startModelLoop(entry, { stateRoot: stateRoot(), env: process.env, ...opts }),
      deployMacro: opts => deployMacro({ stateRoot: stateRoot(), env: process.env, ...opts }),
      // BUGFIX (1.0.65): the activation orchestrator calls deps.deployFullmarket(entry, opts);
      // the wrapper previously dropped `entry`, so deployFullmarketModel received entry=undefined
      // and threw "Cannot read properties of undefined (reading 'version')" at buildFullmarketDeploy.
      // The old loop had already been stopped and positions flattened before this step, so the
      // first real "用于模拟盘" click (fullmarket v2) failed after closing AMZN. Keep entry explicit.
      deployFullmarket: (entry, opts) => deployFullmarketModel({ stateRoot: stateRoot(), env: process.env, entry, ...opts }),
      readDeploy: () => readDeployRaw(stateRoot()),
      // Used to strip stale fullmarket fields (symbols/modelFamily/liveLoop/...)
      // after deployMacro preserves unknown keys of a previous fullmarket deploy.
      writeDeploy: deploy => writeDeployRaw(stateRoot(), deploy),
      restoreDeploy: previous => restoreDeployRaw(stateRoot(), previous),
      appendAudit: record => appendModelAudit(stateRoot(), record),
      saveLastActivation: value => saveLastActivation(stateRoot(), value),
      readRegistry: () => readRegistry(stateRoot()),
      logEvent: event => logEvent(event),
      now: () => Date.now(),
      waitFor: (predicate, opts) => waitModelLoop(predicate, opts),
      verifyTimeoutMs: 8000,
      verifyIntervalMs: 150,
    })

    // task-53: training-room deps = activation deps + the activation function
    // itself (used only for gate-passed paper auto-promotion; never live).
    const modelTrainingDeps = () => ({
      ...modelActivationDeps(),
      activateModel: args => activateModel(args),
    })

    endpoint('yuanxi/models', async url => {
      try {
        const p = url?.searchParams
        return {
          ok: true,
          ...modelCatalogNow({
            includeHidden: p?.get('includeHidden') === '1' || p?.get('includeHidden') === 'true',
            q: p?.get('q') ?? '',
            family: p?.get('family') ?? null,
            sourceClass: p?.get('sourceClass') ?? null,
            hiddenOnly: p?.get('hiddenOnly') === '1',
          }),
        }
      } catch (error) {
        return { ok: false, code: 'models_failed', error: String(error?.message ?? error) }
      }
    })

    endpoint('yuanxi/models/detail', async url => {
      try {
        const version = url?.searchParams?.get('version') ?? ''
        return getModelDetail({
          stateRoot: stateRoot(), env: process.env, version,
          includeHidden: url?.searchParams?.get('includeHidden') !== '0',
          config: loadConfig(),
        })
      } catch (error) {
        return { ok: false, code: 'model_detail_failed', error: String(error?.message ?? error) }
      }
    })

    endpoint('yuanxi/models/import', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
      try {
        const result = importModel({ stateRoot: stateRoot(), env: process.env, body: payload })
        logEvent({
          kind: 'yuanxi', action: 'model-import',
          status: result.ok ? 'ok' : 'warn',
          note: result.ok
            ? `${result.version} ${result.already_registered ? 'already-registered' : 'imported'} (${result.origin ?? 'copy'}) sha=${String(result.sha256 ?? '').slice(0, 12)}…${result.copied ? ' copied' : ' reference'}`
            : `${result.code ?? 'error'} ${String(result.error ?? '').slice(0, 110)}`,
        })
        return result
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'model-import', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'model_import_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    endpoint('yuanxi/models/register', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
      try {
        const result = registerArtifact({ stateRoot: stateRoot(), env: process.env, body: payload })
        logEvent({
          kind: 'yuanxi', action: 'model-register',
          status: result.ok ? 'ok' : 'warn',
          note: result.ok
            ? `${result.registered ?? 'artifact'} ${result.id ?? ''} ${result.version ?? ''}${result.sha256 ? ` sha=${String(result.sha256).slice(0, 12)}…` : ''}`.trim()
            : `${result.code ?? 'error'} ${String(result.error ?? '').slice(0, 110)}`,
        })
        return result
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'model-register', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'model_register_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    endpoint('yuanxi/models/activate', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
      try {
        return await activateModel({
          stateRoot: stateRoot(), env: process.env, deps: modelActivationDeps(),
          version: payload.version, target: payload.target, confirm: payload.confirm === true,
          flatten: payload.flatten === true, controlMode: payload.controlMode,
          goals: payload.goals, days: payload.days,
        })
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'model-activate', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'model_activate_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    endpoint('yuanxi/models/rollback', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
      try {
        return await rollbackModel({
          stateRoot: stateRoot(), env: process.env, deps: modelActivationDeps(),
          confirm: payload.confirm === true, flatten: payload.flatten === true,
          controlMode: payload.controlMode, goals: payload.goals, days: payload.days,
          target: payload.target, version: payload.version,
        })
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'model-rollback', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'model_rollback_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    // ── 模型生命周期 + 训练室继续训练 + 自动再训练/门控（task-53）──────────────
    // hide/remove: soft-hide only (hidden.json; no file deletion, no loop/session
    // stop; active model + retrain base are refused). load/restore: un-hide or
    // validated external import. detail: description + lineage/children/jobs.
    const modelHideHandler = async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
      try {
        return hideModel({ stateRoot: stateRoot(), env: process.env, body: payload, deps: { logEvent, getConfig: loadConfig } })
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'model-hide', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'model_hide_failed', error: String(error?.message ?? error) }
      }
    }
    endpoint('yuanxi/models/hide', modelHideHandler, 'POST')
    endpoint('yuanxi/models/remove', modelHideHandler, 'POST')

    const modelLoadHandler = async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
      try {
        return loadModel({ stateRoot: stateRoot(), env: process.env, body: payload, deps: { logEvent, getConfig: loadConfig } })
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'model-load', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'model_load_failed', error: String(error?.message ?? error) }
      }
    }
    endpoint('yuanxi/models/load', modelLoadHandler, 'POST')
    endpoint('yuanxi/models/restore', modelLoadHandler, 'POST')

    endpoint('yuanxi/models/retrain', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
      try {
        return startRetrain({ stateRoot: stateRoot(), env: process.env, body: payload, deps: modelTrainingDeps(), trigger: 'manual' })
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'model-retrain', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'model_retrain_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    endpoint('yuanxi/models/retrain/status', async url => {
      try {
        return getRetrainStatus({
          stateRoot: stateRoot(), env: process.env,
          jobId: url?.searchParams?.get('jobId') ?? null,
          deps: modelTrainingDeps(),
        })
      } catch (error) {
        return { ok: false, code: 'retrain_status_failed', error: String(error?.message ?? error) }
      }
    })

    endpoint('yuanxi/models/retrain/cancel', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
      try {
        return await cancelRetrain({ stateRoot: stateRoot(), env: process.env, body: payload, deps: modelTrainingDeps() })
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'model-retrain-cancel', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'model_retrain_cancel_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    endpoint('yuanxi/models/auto/tick', async (_url, req) => {
      const body = await readJson(req).catch(() => ({}))
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
      try {
        return await runAutoTick({
          stateRoot: stateRoot(), env: process.env, body: payload, deps: modelTrainingDeps(),
          trigger: payload.force === true ? 'manual' : 'auto',
        })
      } catch (error) {
        logEvent({ kind: 'yuanxi', action: 'auto-train-tick', status: 'error', note: String(error?.message ?? error).slice(0, 160) })
        return { ok: false, code: 'auto_train_tick_failed', error: String(error?.message ?? error) }
      }
    }, 'POST')

    // GET + POST share /yuanxi/models/auto (endpoint() is single-method), so this
    // one route is registered directly with the same origin/method/lock checks.
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: `${BASE}/yuanxi/models/auto`,
      handler: async (req, res) => {
        try {
          const method = String(req.method ?? 'GET').toUpperCase()
          if (method === 'OPTIONS') { res.statusCode = 204; res.end(); return }
          const headers = req.headers ?? {}
          if (['cross-site', 'same-site'].includes(headers['sec-fetch-site']) || (headers.origin && headers.origin !== 'http://' + headers.host && headers.origin !== 'https://' + headers.host)) {
            res.writeHead(403).end()
            return
          }
          if (!['GET', 'POST'].includes(method)) {
            res.statusCode = 405
            res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
            return
          }
          if (method === 'POST' && !isLockHeld()) {
            res.statusCode = 423
            res.setHeader('content-type', 'application/json; charset=utf-8')
            res.end(JSON.stringify({ ok: false, error: '另一实例持有写入锁' }))
            return
          }
          let payload
          if (method === 'GET') {
            payload = { ok: true, ...getAutoSettings({ stateRoot: stateRoot(), deps: modelTrainingDeps() }) }
          } else {
            const body = await readJson(req).catch(() => ({}))
            payload = setAutoSettings({ stateRoot: stateRoot(), env: process.env, body: body && typeof body === 'object' && !Array.isArray(body) ? body : {}, deps: modelTrainingDeps() })
          }
          res.statusCode = 200
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.setHeader('cache-control', 'no-store')
          res.end(JSON.stringify(payload))
        } catch (error) {
          res.statusCode = 500
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ ok: false, code: 'auto_train_failed', error: String(error?.message ?? error) }))
        }
      },
    }))

    // Background auto-retrain tick: every 5min (D01_AUTO_TRAIN_TICK_MS override),
    // only while holding the write lock AND yuanxi.autoTrain.enabled===true
    // (default disabled -> zero side effects). Never promotes live.
    const autoTickMs = Math.max(60000, Number(process.env.D01_AUTO_TRAIN_TICK_MS || 300000) || 300000)
    let autoTickRunning = false
    const autoTickTimer = setInterval(() => {
      try {
        if (!isLockHeld() || autoTickRunning) return
        const autoCfg = loadConfig()?.yuanxi?.autoTrain
        if (!autoCfg || autoCfg.enabled !== true) return
        autoTickRunning = true
        void runAutoTick({ stateRoot: stateRoot(), env: process.env, body: {}, deps: modelTrainingDeps(), trigger: 'auto' })
          .catch(() => null)
          .finally(() => { autoTickRunning = false })
      } catch { /* never break the plugin */ }
    }, autoTickMs)
    autoTickTimer.unref?.()
    disposers.push(() => clearInterval(autoTickTimer))

    return () => { for (const dispose of disposers) dispose() }
  }, 'd01-quant: routes')


  // Monthly cloud snapshot: cheap no-op until the month changes. The app and
  // DSH both apply this host, so it works in either shell.
  ctx.effect(() => {
    let timer = null
    const run = async () => {
      if (!isLockHeld()) return
      try {
        const cloud = { ...CLOUD_DEFAULTS, ...(loadConfig().cloud ?? {}) }
        const result = await autoExportIfDue(cloud, PKG.version)
        if (result) {
          saveConfig({ cloud: { ...cloud, lastExportAt: result.manifest?.generatedAt ?? Date.now(), lastSnapshot: result.month, lastCommit: result.commit, lastError: result.pushError ?? null } })
          logEvent({ kind: 'cloud', action: 'auto-export', status: result.ok ? 'ok' : 'warn', note: `快照 ${result.month}${result.pushError ? ` · ${result.pushError}` : ''}` })
        }
      } catch (error) {
        logEvent({ kind: 'cloud', action: 'auto-export', status: 'error', note: String(error?.message ?? error) })
      }
    }
    timer = setTimeout(() => { void run(); timer = setInterval(run, 6 * 3600 * 1000) }, 12000)
    return () => { clearTimeout(timer); clearInterval(timer) }
  }, 'd01-quant: cloud archive')

  // The live machine trades while the live session is running; in dual mode the
  // paper-shadow training track also needs its own tick while it is running.
  ctx.effect(() => {
    if (isLockHeld() && venueInfo().live) void recoverExecution().catch(setQuantError)
    const loop = { timer: null, busy: false }
    const tick = async () => {
      if (loop.busy) return
      if (!isLockHeld()) return          // read-only instance: never mutate
      // Watchdog: a run the user asked for must survive a process swap, so if
      // the intent says running but the session came back stopped, put it back
      // before deciding the loop has nothing to do.
      const live = getSession()
      if (live.desired === 'running' && live.status !== 'running') resumeIfNeeded('loop-watchdog')
      const liveRunning = getSession().status === 'running'
      // 1.0.113: shadow tick independence. The old early-return keyed only on the
      // LIVE session, so with live stopped/manual (the normal training setup)
      // the paper shadow never ticked: no candidates, no opens, no journal.
      const shadowRunning = dualEnabled(loadConfig()) && getSession('paper').status === 'running'
      if (!liveRunning && !shadowRunning) {
        if (venueInfo().live && pendingOrders().length) await recoverExecution().catch(setQuantError)
        return
      }
      loop.busy = true
      try {
        await quantSnapshot({ tick: true })
      } catch (error) {
        setQuantError(error)
        ctx.logger?.warn?.(`[d01-quant] tick failed: ${error?.message ?? error}`)
      } finally {
        loop.busy = false
      }
    }
    loop.timer = setInterval(() => { void tick() }, 60000)
    loop.timer.unref?.()
    loop.checkpoint = setInterval(() => { try { if (isLockHeld()) checkpointAutotrain() } catch { /* never block the loop */ } }, 30000)
    loop.checkpoint.unref?.()
    return () => { if (loop.timer) clearInterval(loop.timer); if (loop.checkpoint) clearInterval(loop.checkpoint) }
  }, 'd01-quant: session loop')
  // Classic-strategy automatic evolution: autotrain.recordAutotrain creates a
  // candidate after closed trades; this scheduler independently verifies it once
  // the walk-forward window ends and auto-promotes if passed (weights/tuning),
  // so classic strategies keep improving with trade accumulation — fully auto.
  ctx.effect(() => {
    if (!isLockHeld()) return undefined
    let busy = false
    const run = async () => {
      if (busy || !isLockHeld()) return
      busy = true
      try { await autoEvolveClassic() } catch (error) { ctx.logger?.warn?.(`[d01-quant] classic auto-evolve failed: ${error?.message ?? error}`) }
      try { runSelfEvolution({ stateRoot: stateRoot(), now: Date.now() }) } catch (error) { ctx.logger?.warn?.(`[d01-quant] self-evolve meta failed: ${error?.message ?? error}`) }
      try { await runRollbackMonitor({ stateRoot: stateRoot(), now: Date.now() }) } catch (error) { ctx.logger?.warn?.(`[d01-quant] rollback monitor failed: ${error?.message ?? error}`) }
      try { runConsistencyCheck({ stateRoot: stateRoot(), runtimeRoot: join(import.meta.dirname, '..', '..') }) } catch (error) { ctx.logger?.warn?.(`[d01-quant] consistency check failed: ${error?.message ?? error}`) }
      busy = false
    }
    const first = setTimeout(() => { void run() }, 15000); first.unref?.()
    const timer = setInterval(() => { void run() }, 5 * 60 * 1000); timer.unref?.()
    return () => { clearTimeout(first); clearInterval(timer) }
  }, 'd01-quant: classic auto-evolve')
}
