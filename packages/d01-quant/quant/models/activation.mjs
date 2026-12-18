/**
 * One-click model activation: 用于实盘 / 用于模拟盘 (task-47).
 *
 * Flow (all mutations happen only after preflight + an audit "begin" event):
 *   1. validate target + model readiness + fullmarket loop dependencies + live gate
 *   2. capture `previous` {config, deploy, session, loop, positions}
 *   3. if running: stop session -> stop old loop -> (when confirmed) flatten positions
 *   4. deploy target model (macro: deployMacro; fullmarket: write deploy + start loop)
 *   5. write config: engine=macro, controlMode, autoFallback/fallback, timeframe,
 *      universe=model symbols, trading.mode / liveEnabled
 *   6. start loop -> start session -> verify (session/mode/deploy/universe/loop)
 *   7. on ANY failure: stop new loop, restore deploy + config, restart previous
 *      loop/session, verify, return {ok:false, rolledBack}
 *
 * Safety rules enforced here (not only in the UI):
 *   - every activate/rollback needs confirm:true
 *   - target=live requires liveEnabled + venue keys + real (non-simulated) env
 *     (never turns on liveEnabled itself)
 *   - target=live with tracked positions requires flatten:true (reject otherwise)
 *   - target=paper while currently armed live with positions also requires
 *     flatten:true (otherwise live positions would be orphaned on the exchange)
 *   - target=paper with paper positions may keep or flatten them
 *   - never stops/restarts a loop that is already dead; never writes default state
 *     (stateRoot is always explicit at the API boundary)
 *
 * All I/O goes through `deps` so unit tests can inject session/loop/venue mocks.
 */
import { existsSync } from 'node:fs'
import {
  CONTROL_MODES,
  DEFAULT_CONTROL_MODE,
  controlModeOf,
  effectiveControlMode,
  isValidControlMode,
  liveTradingReadiness,
  normalizeTarget,
} from './contracts.mjs'
import { buildModelCatalog, normalizeSymbols } from './catalog.mjs'
import { fullmarketCapabilities, fullmarketRuntime, v3Capabilities } from './fullmarket.mjs'
import { macroLiveScript, readDeployRaw, readLoopState } from './loops.mjs'
import { appendModelAudit, readRegistry, saveLastActivation } from './registry.mjs'
import { isSafeVersion, isoOf, readJsonSafe, sleep, statePaths, waitFor as defaultWaitFor } from './util.mjs'

const DEFAULT_GOALS = Object.freeze({ profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 })
const MAX_UNIVERSE_KEYS = 300

class ActivationFailure extends Error {
  constructor(code, message, details = null) {
    super(message)
    this.name = 'ActivationFailure'
    this.code = code
    this.details = details
  }
}

function positive(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function clampDays(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 7
  return Math.max(1, Math.min(30, Math.round(n)))
}

function resolveGoals({ goals, config, target, days }) {
  const base = config?.startGoals ?? {}
  const requested = goals && typeof goals === 'object' ? goals : {}
  const defaultHours = target === 'paper'
    ? Math.max(positive(base.hours, DEFAULT_GOALS.hours), days * 24)
    : positive(base.hours, DEFAULT_GOALS.hours)
  const pick = (requestedValue, fallback, min, max) => Math.max(min, Math.min(max, positive(requestedValue, fallback)))
  return {
    profitPct: pick(requested.profitPct, positive(base.profitPct, DEFAULT_GOALS.profitPct), 0.1, 100),
    lossPct: pick(requested.lossPct, positive(base.lossPct, DEFAULT_GOALS.lossPct), 0.1, 100),
    hours: pick(requested.hours, defaultHours, 1, 24 * 30),
    maxTrades: Math.round(pick(requested.maxTrades, positive(base.maxTrades, DEFAULT_GOALS.maxTrades), 1, 10000)),
  }
}

function readSessionRaw(stateRoot) {
  const value = readJsonSafe(statePaths(stateRoot).session, null).value
  return value && typeof value === 'object' ? value : { status: 'idle', desired: 'stopped' }
}

function readPositionsRaw(stateRoot) {
  const paper = readJsonSafe(statePaths(stateRoot).paper, null).value
  const positions = paper?.positions
  if (!positions || typeof positions !== 'object' || Array.isArray(positions)) return []
  return Object.entries(positions).map(([key, p]) => ({ key, side: p?.side ?? null, qty: Number(p?.qty ?? 0), label: p?.label ?? key }))
}

/** Snapshot only the config fields activation may touch (never includes secrets). */
function extractConfigSnapshot(config) {
  const y = config?.yuanxi ?? {}
  return {
    universe: Array.isArray(config?.universe) ? [...config.universe] : undefined,
    yuanxi: {
      enabled: y.enabled === true,
      engine: y.engine ?? null,
      mode: y.mode ?? null,
      timeframe: y.timeframe ?? null,
      horizonBars: y.horizonBars ?? null,
      autoFallback: y.autoFallback ?? null,
      fallbackEngine: y.fallbackEngine ?? null,
      stalePolicy: y.stalePolicy ?? null,
    },
    trading: {
      mode: config?.trading?.mode === 'live' ? 'live' : 'paper',
      liveEnabled: config?.trading?.liveEnabled === true,
      // task-54 dual-track: preserve the paper-shadow flag across activation /
      // failure rollback / rollback; a previous paper-only config restores false.
      parallelPaper: config?.trading?.parallelPaper === true,
    },
    hadControlMode: Object.prototype.hasOwnProperty.call(y, 'controlMode'),
    controlMode: y.controlMode ?? null,
    hadControl: Object.prototype.hasOwnProperty.call(y, 'control') && y.control !== null && typeof y.control === 'object',
    control: y.control && typeof y.control === 'object' ? JSON.parse(JSON.stringify(y.control)) : null,
    startGoals: config?.startGoals ? JSON.parse(JSON.stringify(config.startGoals)) : null,
    capital: config?.capital ? JSON.parse(JSON.stringify(config.capital)) : null,
  }
}

/** Config patch that restores every field activation may have changed. */
function restoreConfigPatch(snapshot) {
  const yuanxi = {
    ...(snapshot?.yuanxi ?? {}),
    // deepMerge treats null as "keep current", so an unset flat controlMode is
    // restored as '' (the same convention task-46 uses for control.mode).
    controlMode: snapshot?.controlMode ?? '',
  }
  if (snapshot?.hadControl) yuanxi.control = { ...(snapshot.control ?? {}), mode: snapshot.control?.mode ?? snapshot.controlMode ?? '' }
  else yuanxi.control = ''
  return {
    universe: snapshot?.universe,
    yuanxi,
    trading: { ...(snapshot?.trading ?? {}) },
  }
}

function buildActivationPatch({ config, entry, target, controlMode, restore = null, leaveParallel = false }) {
  // `restore` is the config snapshot captured before the last successful
  // activation. A /rollback re-activation passes it so rolling back to the old
  // 4-coin macro model also restores its autoFallback/fallbackEngine/timeframe/
  // stalePolicy instead of inheriting the full-market safety settings.
  const y = { ...(config?.yuanxi ?? {}) }
  for (const key of ['autoFallback', 'fallbackEngine', 'timeframe', 'stalePolicy']) {
    if (restore?.yuanxi && restore.yuanxi[key] !== null && restore.yuanxi[key] !== undefined) y[key] = restore.yuanxi[key]
  }
  const isMacro = entry.family === 'macro'
  const currentTf = String(y.timeframe ?? '')
  const chosenTf = entry.profiles.includes(currentTf) ? currentTf : (entry.profiles[0] ?? '4h')
  const hasRestore = Boolean(restore && typeof restore === 'object')
  const explicitMode = controlMode && isValidControlMode(controlMode) ? controlMode : null
  // Base control object: the pre-activation object when rolling back, else the
  // current task-46 config. `controlMode=null` only happens on a legacy restore.
  const baseControl = hasRestore && restore.hadControl && restore.control && typeof restore.control === 'object'
    ? { ...restore.control }
    : (y.control && typeof y.control === 'object' && !Array.isArray(y.control) ? { ...y.control } : {})
  const storedMode = explicitMode ?? (hasRestore ? (isValidControlMode(baseControl.mode) ? baseControl.mode : '') : null)
  let control = null
  if (storedMode !== null && storedMode !== '') {
    control = { ...baseControl, mode: storedMode }
    // task-46 controlActive disables the legacy provider autoFallback, so under a
    // model-execution control mode the safety default must be expressed in the
    // control object too: full-market never silently falls back to classic
    // (model_primary => modelPrimaryFallback=flat; uncovered symbols => flat).
    // Explicit mix modes (blend / *_aux) keep the user's chosen classic role.
    if (!isMacro && ['model_primary', 'model_only', 'shadow_classic'].includes(storedMode)) {
      control.uncoveredPolicy = 'flat'
      if (storedMode === 'model_primary') control.modelPrimaryFallback = 'flat'
    }
    // Direct activation of the old 4-coin macro (not a rollback that restores its
    // own config) should keep its legacy semantics under the default
    // model_primary: classic fallback when the model has no signal, classic for
    // uncovered symbols. (model_only is the way to get flat/strict behavior.)
    // Rollbacks pass `restore` and keep the old control object verbatim instead.
    if (!hasRestore && isMacro && storedMode === 'model_primary') {
      control.modelPrimaryFallback = 'classic'
      control.uncoveredPolicy = 'classic'
    }
  } else if (hasRestore) {
    // Legacy old-macro behavior: keep the old control object/mode (mode '').
    control = { ...baseControl, mode: isValidControlMode(baseControl.mode) ? baseControl.mode : '' }
  } else if (Object.keys(baseControl).length) {
    control = { ...baseControl, mode: isValidControlMode(baseControl.mode) ? baseControl.mode : '' }
  }
  // Flat yuanxi.controlMode (task-46 also accepts it): request > restored mode >
  // current configured mode > activation default (model_primary).
  const flatMode = explicitMode ?? (hasRestore
    ? (restore.hadControl && isValidControlMode(restore.control?.mode)
      ? restore.control.mode
      : (isValidControlMode(restore.controlMode) ? restore.controlMode : ''))
    : effectiveControlMode(config))
  const patch = {
    universe: [...entry.symbols],
    yuanxi: {
      enabled: true,
      engine: 'macro',
      mode: 'primary',
      timeframe: chosenTf,
      horizonBars: 1,
      // Full-market models never silently fall back to classic on missing/low-conf
      // forecasts (autoFallback=false; stalePolicy=flatten blocks new entries).
      // Direct macro activation restores the old 4-coin defaults (true/rules);
      // a rollback restores the snapshot's exact autoFallback/fallbackEngine.
      autoFallback: isMacro ? (hasRestore ? (y.autoFallback !== undefined ? Boolean(y.autoFallback) : true) : true) : false,
      fallbackEngine: isMacro ? (hasRestore ? (y.fallbackEngine === 'flat' ? 'flat' : 'rules') : 'rules') : 'flat',
      controlMode: flatMode,
    },
    trading: {
      mode: target === 'live' ? 'live' : 'paper',
      liveEnabled: target === 'live',
    },
  }
  // task-54: `parallelPaper` is owned by the dual-track feature. Activation never
  // clears it (so switching models while both tracks run keeps both); only an
  // explicit `leaveParallel:true` on target=paper writes it false.
  if (target === 'paper' && leaveParallel === true) patch.trading.parallelPaper = false
  if (isMacro) {
    // Keep the user's stale policy for the legacy 4-coin model.
    if (y.stalePolicy === 'hold') patch.yuanxi.stalePolicy = 'hold'
  } else {
    patch.yuanxi.stalePolicy = 'flatten'
  }
  if (control) patch.yuanxi.control = control
  return { patch, chosenTf }
}

function loopSnapshot(loop) {
  return {
    alive: loop?.alive === true,
    pid: loop?.pid ?? null,
    kind: loop?.kind ?? null,
    modelVersion: loop?.modelVersion ?? null,
    startedAt: loop?.startedAt ?? null,
    endsAt: loop?.endsAt ?? null,
  }
}

function synthesizePreviousEntry(previousVersion, previousDeploy) {
  if (!previousVersion || !previousDeploy || typeof previousDeploy !== 'object') return null
  const rawFamily = String(previousDeploy.modelFamily ?? '').toLowerCase()
  const symbols = normalizeSymbols(previousDeploy.symbols ?? previousDeploy.universe ?? [])
  const isFullmarket = rawFamily.includes('fullmarket') || rawFamily === 'market' || previousDeploy.liveLoop === 'fullmarket' || symbols.length > 4
  const ckptPath = previousDeploy.ckptPath ?? (previousDeploy.modelPath ? previousDeploy.modelPath : null)
  return {
    version: previousVersion,
    family: isFullmarket ? 'fullmarket' : 'macro',
    modelKind: previousDeploy.modelKind ?? (isFullmarket ? 'fullmarket' : 'macro'),
    ckptPath: ckptPath && !String(ckptPath).includes(':') ? ckptPath : ckptPath,
    threshold: previousDeploy.threshold ?? null,
    symbols,
    profiles: Array.isArray(previousDeploy.profiles) ? previousDeploy.profiles.map(p => String(p).split('|')[0]) : ['4h', '8h', '12h', '24h'],
    featureContract: previousDeploy.featureContract ?? null,
    featureSet: previousDeploy.featureSet ?? null,
    universeHash: previousDeploy.universeHash ?? null,
    architecture: previousDeploy.architecture ?? null,
    paramCount: previousDeploy.paramCount ?? null,
    synthesized: true,
  }
}

/** Keys a fullmarket deploy/loop adds that must not leak into a macro (4-coin) deploy. */
const FULLMARKET_DEPLOY_KEYS = [
  'modelKind', 'modelFamily', 'model', 'featureSet', 'featureContract', 'contractHash',
  'architecture', 'paramCount', 'ckptPath', 'universeHash', 'liveLoop', 'dataDir',
  'refreshCmd', 'target', 'profileKeys', 'symbols', 'universe', 'symbolsCount',
]

/**
 * `deployMacro` preserves unknown fields of the previous deploy.json. Switching
 * directly from a fullmarket deploy (172 symbols / modelFamily fullmarket /
 * liveLoop fullmarket) to an old macro version would otherwise leave those
 * stale fields behind and make the macro provider think it covers 172 symbols.
 * This rebuilds a clean macro deploy after `deployMacro` succeeded.
 */
function sanitizeMacroDeploy(deploy, entry, { days, now }) {
  const out = { ...(deploy && typeof deploy === 'object' ? deploy : {}) }
  for (const key of FULLMARKET_DEPLOY_KEYS) delete out[key]
  return {
    ...out,
    active: true,
    version: entry.version,
    modelFamily: 'macro',
    liveLoop: 'macro',
    profiles: Array.isArray(entry.profiles) && entry.profiles.length ? [...entry.profiles] : ['4h', '8h', '12h', '24h'],
    threshold: entry.threshold,
    thresholdTier: '20',
    days,
    updatedAt: now,
    lastDeployAt: now,
    lastDeployBy: 'model-activation',
    source: 'model-activation',
  }
}

function verifyActivationState({ deps, stateRoot, env, entry, target, controlMode, expectedPid }) {
  const reasons = []
  const cfg = deps.getConfig ? deps.getConfig() : {}
  const session = deps.getSession ? deps.getSession() : readSessionRaw(stateRoot)
  const loop = deps.readLoop ? deps.readLoop() : readLoopState(stateRoot)
  const deploy = deps.readDeploy ? deps.readDeploy() : readDeployRaw(stateRoot)
  if (String(session?.status ?? '') !== 'running') reasons.push(`session 状态=${session?.status ?? '—'}，未 running`)
  if ((cfg?.trading?.mode === 'live' ? 'live' : 'paper') !== target) reasons.push(`trading.mode=${cfg?.trading?.mode ?? '—'}，期望 ${target}`)
  if ((cfg?.trading?.liveEnabled === true) !== (target === 'live')) reasons.push(`trading.liveEnabled=${Boolean(cfg?.trading?.liveEnabled)}，期望 ${target === 'live' ? 'true' : 'false'}`)
  if (cfg?.yuanxi?.engine !== 'macro') reasons.push(`yuanxi.engine=${cfg?.yuanxi?.engine ?? '—'}，期望 macro`)
  if (target === 'live') {
    const live = liveTradingReadiness(cfg, env)
    if (!live.ok) reasons.push(...live.reasons)
  }
  if (!deploy || deploy.active !== true) reasons.push('deploy.active 不是 true')
  else if (String(deploy.version ?? '') !== String(entry.version)) reasons.push(`deploy.version=${deploy.version ?? '—'}，期望 ${entry.version}`)
  if (loop?.alive !== true) reasons.push('推理 loop 未运行（pid 不存活）')
  else if (expectedPid && Number(loop.pid) !== Number(expectedPid)) reasons.push(`loop pid=${loop.pid ?? '—'}，期望 ${expectedPid}`)
  const uni = Array.isArray(cfg?.universe) ? cfg.universe : []
  const missing = (entry.symbols ?? []).filter(key => !uni.includes(key))
  if (missing.length) reasons.push(`universe 缺少 ${missing.length} 个模型 symbols（如 ${missing.slice(0, 3).join(', ')}）`)
  if (controlMode && controlModeOf(cfg) !== controlMode) reasons.push(`controlMode=${controlModeOf(cfg)}，期望 ${controlMode}`)
  return { ok: reasons.length === 0, reasons }
}

/**
 * Activate a model for paper or live trading.
 *
 * @param {object} options
 * @param {string} options.version
 * @param {'paper'|'live'} options.target
 * @param {boolean} options.confirm      must be true
 * @param {boolean} [options.flatten]    required true when positions exist for live (or live→paper)
 * @param {string} [options.controlMode] task-46 arbitration mode
 * @param {object} [options.goals]       {profitPct, lossPct, hours, maxTrades}
 * @param {number} [options.days=7]
 * @param {string} options.stateRoot
 * @param {object} [options.env]
 * @param {object} [options.roots]       fullmarket path overrides (tests)
 * @param {object} [options.deps]        injected session/loop/config/venue ops
 */
export async function activateModel(options = {}) {
  const stateRoot = options.stateRoot
  const env = options.env ?? process.env
  const roots = options.roots ?? {}
  const deps = options.deps ?? {}
  if (!stateRoot) return { ok: false, code: 'state_root_required', error: 'activateModel 需要显式 stateRoot（禁止默认 state 隐式切换）' }
  const at = () => isoOf(deps.now ? deps.now() : Date.now())
  const audit = record => { try { (deps.appendAudit ?? (r => appendModelAudit(stateRoot, r)))({ action: 'activate', at: at(), ...record }) } catch { /* audit failures never block safety logic */ } }
  const execution = event => { try { deps.logEvent?.({ ...event, at: at() }) } catch { /* execution event is best-effort */ } }
  const waitFn = deps.waitFor ?? defaultWaitFor

  const version = String(options.version ?? '').trim()
  const target = normalizeTarget(options.target ?? 'paper')
  const confirm = options.confirm === true
  const flatten = options.flatten === true
  const isRollback = options.rollback === true
  const days = clampDays(options.days)

  const reject = (code, error, extra = {}) => {
    audit({ phase: 'rejected', code, error: String(error).slice(0, 400), target, version, confirm, flatten, rollback: isRollback, ...extra.audit })
    execution({ kind: 'model-activation', action: isRollback ? 'rollback' : 'activate', status: 'warn', note: `rejected ${code}: ${String(error).slice(0, 160)}` })
    return { ok: false, code, error, ...extra, target, version }
  }

  // ---- preflight: shape + confirmation + control mode ----------------------
  if (!target) return reject('bad_target', "target 必须是 'paper' 或 'live'")
  if (!version) return reject('bad_version', '缺少 version（模型版本）')
  if (!isSafeVersion(version)) return reject('bad_version', `版本名不合法：${version}`)
  if (!confirm) {
    return reject('confirm_required', '需要确认：请传 confirm:true（会停止当前会话/旧 loop、按确认平仓，并切换 trading.mode / universe / 引擎 / controlMode）', { requiresConfirm: true })
  }
  const config = deps.getConfig ? deps.getConfig() : {}
  // `restoreConfig` is only provided by rollbackModel (the config snapshot taken
  // before the last successful activation). When present, the old control mode /
  // control object is restored unless the request explicitly overrides it —
  // rolling back to the old 4-coin macro must return to its legacy arbitration
  // instead of inheriting the full-market model_primary/flat settings.
  const restoreSnapshot = options.restoreConfig && typeof options.restoreConfig === 'object' ? options.restoreConfig : null
  let controlMode = DEFAULT_CONTROL_MODE
  let controlModeSource = 'default'
  const requestedMode = options.controlMode
  if (requestedMode !== undefined && requestedMode !== null && requestedMode !== '') {
    if (!isValidControlMode(requestedMode)) return reject('bad_control_mode', `controlMode 必须是以下之一：${CONTROL_MODES.join(' / ')}`)
    controlMode = requestedMode
    controlModeSource = 'request'
  } else if (restoreSnapshot) {
    const oldMode = isValidControlMode(restoreSnapshot?.control?.mode)
      ? restoreSnapshot.control.mode
      : (isValidControlMode(restoreSnapshot?.controlMode) ? restoreSnapshot.controlMode : null)
    if (oldMode) { controlMode = oldMode; controlModeSource = 'restored' }
    else { controlMode = null; controlModeSource = 'restored-legacy' }
  } else {
    const configured = effectiveControlMode(config)
    controlMode = configured
    controlModeSource = controlModeOf(config) ? 'config' : 'default'
  }

  // ---- preflight: catalog + model readiness --------------------------------
  const catalog = deps.buildCatalog
    ? await deps.buildCatalog()
    : buildModelCatalog({
      stateRoot, env, roots, config, includeHidden: true,
      deploy: deps.readDeploy ? deps.readDeploy() : undefined,
      session: deps.getSession ? deps.getSession() : undefined,
      loop: deps.readLoop ? deps.readLoop() : undefined,
    })
  const entry = (catalog.models ?? []).find(item => item.version === version) ?? null
  if (!entry) {
    return reject('unknown_model', `模型 ${version} 不在注册表中；可用版本：${(catalog.models ?? []).map(m => m.version).join(', ') || '无'}`, { available: (catalog.models ?? []).map(m => m.version) })
  }
  // task-53: hidden models are omitted from the default catalog. A direct
  // activation of a hidden version must load it first; rollback (allowHidden)
  // may still return to a hidden previous version.
  if (entry.hidden === true && options.allowHidden !== true && !isRollback) {
    return reject('model_hidden', `模型 ${version} 已被隐藏（软移除）；请先 POST /d01/api/yuanxi/models/load {version} 加载后再用于实盘/模拟盘`, { hidden: true, hiddenAt: entry.hiddenAt ?? null })
  }
  const paperGate = entry.canActivate?.paper ?? { ok: false, reasons: ['模型目录未给出可接入性'] }
  const liveGate = entry.canActivate?.live ?? { ok: false, reasons: ['模型目录未给出可接入性'] }
  if (!entry.ready) {
    return reject('model_not_ready', `模型 ${version} 尚未就绪：${entry.error ?? 'checkpoint 不可用'}`, { reasons: Object.values(entry.unavailableReasons ?? {}).flat() })
  }
  const fullmarketBlocked = entry.family === 'fullmarket' && !paperGate.ok
  const blockedCode = liveOnly => (liveOnly ? 'live_not_ready' : (fullmarketBlocked ? 'fullmarket_unavailable' : 'model_unavailable'))
  if (target === 'paper' && !paperGate.ok) {
    return reject(blockedCode(false), `模型 ${version} 当前不能用于模拟盘：${paperGate.reasons.join('；')}`, { reasons: paperGate.reasons })
  }
  if (target === 'live' && !liveGate.ok) {
    return reject(blockedCode(paperGate.ok), `模型 ${version} 当前不能用于实盘：${liveGate.reasons.join('；')}`, { reasons: liveGate.reasons })
  }
  if (entry.threshold === null || entry.threshold === undefined) return reject('model_unavailable', `模型 ${version} 缺少有效阈值 threshold，不能接入`, { reasons: ['缺少 threshold'] })
  if (!Array.isArray(entry.symbols) || !entry.symbols.length) return reject('model_unavailable', `模型 ${version} 没有 symbols 覆盖列表`, { reasons: ['symbols 为空'] })
  if (entry.symbols.length > MAX_UNIVERSE_KEYS) return reject('model_unavailable', `模型 symbols 数量 ${entry.symbols.length} 超过 config 上限 ${MAX_UNIVERSE_KEYS}`, { reasons: ['symbols 过多'] })
  if (!entry.ckptPath || !existsSync(entry.ckptPath)) return reject('ckpt_missing', `模型 checkpoint 不可读：${entry.ckptPath ?? '（空）'}`, { reasons: ['ckpt 不存在'] })

  // Independent loop dependency probes (never trust a stale catalog only).
  if (entry.family === 'fullmarket') {
    const fmRuntime = fullmarketRuntime(env, roots)
    const fmCaps = fullmarketCapabilities(fmRuntime)
    const isV3 = entry.modelKind === 'fullmarket_v3' || entry.featureContract?.name === 'all' || (entry.featureContract?.evidenceDim ?? 0) > 0
    if (isV3) {
      const reasons = []
      if (entry.smoke) reasons.push(`试跑模型（smoke）不用于接入：symbols=${entry.symbolsCount}`)
      if ((entry.featureContract?.evidenceDim ?? 0) <= 0) reasons.push('ALL 契约的证据特征维度为 0（evidenceFeatureDim=0），未满足全证据模型接入条件')
      reasons.push(...v3Capabilities(fmRuntime).reasons)
      if (reasons.length) return reject('model_unavailable', `v3 全证据模型 ${version} 当前不能接入：${reasons.join('；')}`, { reasons })
    } else {
      const reasons = [...fmCaps.reasons]
      if (entry.smoke) reasons.push(`试跑模型（smoke）不用于接入：symbols=${entry.symbolsCount}`)
      if (entry.symbols.length < 172) reasons.push(`全市场模型需要 172 个 symbols（当前 ${entry.symbols.length}）`)
      if (reasons.length) return reject('fullmarket_unavailable', `全市场模型 ${version} 当前不能接入：${reasons.join('；')}`, { reasons })
    }
  } else {
    const macroLive = macroLiveScript(env, roots)
    if (!existsSync(macroLive)) return reject('macro_loop_unavailable', `宏观 live 推理脚本缺失：${macroLive}；无法启动 loop`, { reasons: [`缺少 ${macroLive}`] })
  }

  // ---- current runtime snapshot -------------------------------------------
  const session = deps.getSession ? deps.getSession() : readSessionRaw(stateRoot)
  let positions = []
  try { positions = (await deps.getPositions?.()) ?? readPositionsRaw(stateRoot) } catch { positions = readPositionsRaw(stateRoot) }
  positions = Array.isArray(positions) ? positions : []
  const loop = deps.readLoop ? deps.readLoop() : readLoopState(stateRoot)
  const deploy = deps.readDeploy ? deps.readDeploy() : readDeployRaw(stateRoot)
  const currentLive = liveTradingReadiness(config, env)
  const currentArmedLive = currentLive.armed === true
  // task-54: both tracks = mode live + liveEnabled + parallelPaper. Switching to
  // pure paper from both would stop the live main track; require an explicit
  // leaveParallel:true instead of silently downgrading.
  const currentBoth = config?.trading?.parallelPaper === true && config?.trading?.mode === 'live' && config?.trading?.liveEnabled === true
  const leaveParallel = options.leaveParallel === true
  if (target === 'paper' && currentBoth && !leaveParallel) {
    return reject('parallel_active', '当前为「实盘 + 模拟盘」双轨（parallelPaper=true）：切到纯模拟盘会停止实盘主轨。确需退出双轨请显式传 leaveParallel:true（或先关闭双轨），未执行任何变更。', {
      reasons: ['parallel_active'], requiresLeaveParallel: true,
    })
  }
  const currentRunning = String(session?.status ?? '') === 'running'
  const positionKeys = positions.map(p => p.key)

  // ---- preflight: position safety -----------------------------------------
  if (target === 'live' && positions.length > 0 && !flatten) {
    return reject('positions_require_flatten', `当前会话有 ${positions.length} 个持仓（${positionKeys.slice(0, 6).join(', ')}）；用于实盘必须传 flatten:true 并确认先停止会话、市价平掉这些持仓。未执行任何变更。`, {
      reasons: ['positions_require_flatten'], positions: positionKeys, requiresFlatten: true,
    })
  }
  if (target === 'paper' && positions.length > 0 && currentArmedLive && !flatten) {
    return reject('live_positions_require_flatten', `当前处于实盘且仍有 ${positions.length} 个持仓（${positionKeys.slice(0, 6).join(', ')}）；切到模拟盘前必须传 flatten:true 先平掉真实仓位，否则这些仓位会留在交易所却不再被实盘逻辑管理。未执行任何变更。`, {
      reasons: ['live_positions_require_flatten'], positions: positionKeys, requiresFlatten: true,
    })
  }
  if (target === 'live') {
    const liveNow = liveTradingReadiness(config, env)
    if (!liveNow.ok && !liveGate.ok) return reject('live_not_ready', `实盘条件未满足：${liveNow.reasons.join('；')}`, { reasons: liveNow.reasons })
  }

  // ---- previous snapshot for rollback --------------------------------------
  const previousVersion = deploy?.version ? String(deploy.version) : null
  const previousEntry = (previousVersion && catalog.models.find(m => m.version === previousVersion))
    || synthesizePreviousEntry(previousVersion, deploy)
  const previous = {
    version: previousVersion,
    target: currentArmedLive ? 'live' : 'paper',
    config: extractConfigSnapshot(config),
    deploy: deploy ? JSON.parse(JSON.stringify(deploy)) : null,
    session: {
      status: String(session?.status ?? 'idle'),
      desired: String(session?.desired ?? 'stopped'),
      goals: session?.goals ? JSON.parse(JSON.stringify(session.goals)) : null,
      runId: session?.runId ?? null,
      startedAt: session?.startedAt ?? null,
      trades: session?.trades ?? null,
      opens: session?.opens ?? null,
    },
    loop: loopSnapshot(loop),
    positions: positionKeys,
    days,
  }
  const daysForLoop = days
  const goals = resolveGoals({ goals: options.goals, config, target, days })
  let chosenTf = '4h'
  let newLoopStarted = false
  let newLoopPid = null
  const steps = []
  const warnings = []
  const beganAt = at()

  audit({
    phase: 'begin', target, version, rollback: isRollback, confirm: true, flatten,
    controlMode, controlModeSource, previousVersion, previousTarget: previous.target,
    currentRunning, currentArmedLive, positions: positionKeys, goals, days,
    rollbackOf: options.rollbackOf ?? null,
  })
  execution({
    kind: 'model-activation',
    action: isRollback ? 'rollback-begin' : 'activate-begin',
    status: 'pending',
    note: `${target === 'live' ? '实盘' : '模拟盘'} ← ${version}（上一版本 ${previousVersion ?? '—'}；持仓 ${positions.length}；flatten=${flatten}${isRollback ? '；rollback' : ''}）`,
  })

  try {
    // (1) stop the running session first (positions stay until the explicit flatten step).
    if (currentRunning) {
      if (typeof deps.stopSession !== 'function') throw new ActivationFailure('stop_session_unavailable', '当前环境未提供停止会话能力，拒绝切换')
      const r = await deps.stopSession({ reason: isRollback ? 'model-rollback' : 'model-activation' })
      if (r && r.error) throw new ActivationFailure('stop_session_failed', `停止当前会话失败：${r.error}`)
      const after = deps.getSession ? deps.getSession() : readSessionRaw(stateRoot)
      if (String(after?.status ?? '') === 'running') throw new ActivationFailure('stop_session_failed', '停止当前会话后状态仍为 running，拒绝继续切换')
      steps.push({ step: 'stop-session', ok: true, stopped: r?.stopped !== false })
    } else {
      steps.push({ step: 'stop-session', ok: true, skipped: true, already_stopped: true })
    }

    // (2) stop the old inference loop (whichever family) and verify it is really gone.
    const loopBefore = deps.readLoop ? deps.readLoop() : readLoopState(stateRoot)
    if (loopBefore?.alive) {
      if (typeof deps.stopLoop !== 'function') throw new ActivationFailure('stop_loop_unavailable', `旧推理 loop 仍在运行（pid=${loopBefore.pid ?? '—'}），当前环境不能停止它，拒绝切换`)
      const r = await deps.stopLoop({ reason: isRollback ? 'model-rollback' : 'model-activation' })
      if (r && r.ok === false) throw new ActivationFailure('stop_loop_failed', `停止旧 loop 失败：${r.error ?? '未知错误'}`, { loop: r })
      const aliveAfter = await waitFn(() => !((deps.readLoop ? deps.readLoop() : readLoopState(stateRoot))?.alive === true), { timeoutMs: deps.loopStopTimeoutMs ?? 3000, intervalMs: 100 })
      if (!aliveAfter) {
        const still = deps.readLoop ? deps.readLoop() : readLoopState(stateRoot)
        throw new ActivationFailure('stop_loop_failed', `旧 loop 仍在运行（pid=${still?.pid ?? loopBefore.pid ?? '—'}）；为避免双 loop 同时写 forecasts，已中止切换`, { loop: still })
      }
      steps.push({ step: 'stop-loop', ok: true, pid: loopBefore.pid ?? null, kind: loopBefore.kind ?? null, stopped: r?.stopped !== false, forced: r?.forced === true })
    } else {
      steps.push({ step: 'stop-loop', ok: true, skipped: true, already_stopped: true })
    }

    // (3) flatten tracked positions (only when confirmed).
    if (flatten && positions.length > 0) {
      if (typeof deps.flattenPositions !== 'function') throw new ActivationFailure('flatten_unavailable', '当前环境未提供平仓能力（flattenPositions），拒绝切换；未平仓')
      const r = await deps.flattenPositions({ reason: isRollback ? 'model-rollback' : 'model-activation', venueLive: currentArmedLive, keys: positionKeys })
      if (!r || r.ok === false || r.error) throw new ActivationFailure('flatten_failed', `平仓失败：${r?.error ?? '未知错误'}`, { flatten: r ?? null })
      const remaining = (await deps.getPositions?.()) ?? readPositionsRaw(stateRoot)
      if (Array.isArray(remaining) && remaining.length > 0) {
        throw new ActivationFailure('flatten_incomplete', `平仓后仍有 ${remaining.length} 个持仓（${remaining.map(p => p.key).slice(0, 6).join(', ')}），拒绝切换；请先手动确认平仓`, { remaining: remaining.map(p => p.key) })
      }
      steps.push({ step: 'flatten', ok: true, closed: (r.closed ?? []).length, venue: currentArmedLive ? 'live' : 'paper', closedKeys: (r.closed ?? []).map(t => t.key ?? null).filter(Boolean) })
    } else if (positions.length > 0) {
      steps.push({ step: 'flatten', ok: true, skipped: true, kept: positionKeys, note: 'paper 保留持仓（或未触发 flatten）' })
      warnings.push(`保留现有 ${positions.length} 个持仓（${positionKeys.slice(0, 6).join(', ')}），新会话继续管理`)
    } else {
      steps.push({ step: 'flatten', ok: true, skipped: true, note: '无持仓' })
    }

    // (4) deploy the target model.
    if (entry.family === 'macro') {
      if (typeof deps.deployMacro !== 'function') throw new ActivationFailure('deploy_unavailable', '当前环境未提供 deployMacro，无法部署旧 macro 模型')
      const r = await deps.deployMacro({ version: entry.version, stateRoot, env, days: daysForLoop, startLive: false })
      if (!r || r.ok === false) throw new ActivationFailure('deploy_failed', `写入 macro deploy 失败：${r?.error ?? '未知错误'}`, { deploy: r ?? null })
      if (r.deploy && r.deploy.version && String(r.deploy.version) !== entry.version) throw new ActivationFailure('deploy_failed', `deploy.version=${r.deploy.version} 与目标 ${entry.version} 不一致`)
      // Strip any stale fullmarket fields (symbols/modelFamily/liveLoop/...) that
      // deployMacro's "preserve unknown keys" behavior would carry over. The
      // index wiring provides deps.writeDeploy; unit mocks either provide it or
      // already return a clean deploy.
      const cleanDeploy = sanitizeMacroDeploy(r.deploy ?? (deps.readDeploy ? deps.readDeploy() : {}), entry, { days: daysForLoop, now: at() })
      if (typeof deps.writeDeploy === 'function') deps.writeDeploy(cleanDeploy)
      steps.push({ step: 'deploy', ok: true, family: 'macro', version: entry.version, previousVersion: r.previousVersion ?? previousVersion, staleFieldsStripped: Boolean(r.deploy && FULLMARKET_DEPLOY_KEYS.some(key => key in r.deploy)) })
    } else {
      if (typeof deps.deployFullmarket !== 'function') throw new ActivationFailure('deploy_unavailable', '当前环境未提供 deployFullmarket，无法写入全市场 deploy')
      const r = await deps.deployFullmarket(entry, { stateRoot, env, roots, target, days: daysForLoop })
      if (!r || r.ok === false) throw new ActivationFailure('deploy_failed', `写入全市场 deploy 失败：${r?.error ?? (Array.isArray(r?.reasons) ? r.reasons.join('；') : '未知错误')}`, { deploy: r ?? null })
      steps.push({ step: 'deploy', ok: true, family: 'fullmarket', version: entry.version, symbolsCount: entry.symbols.length })
    }

    // (5) config: engine/controlMode/universe/mode/liveEnabled (+ timeframe, fallback).
    const { patch, chosenTf: tf } = buildActivationPatch({ config, entry, target, controlMode, restore: options.restoreConfig ?? null, leaveParallel })
    chosenTf = tf
    if (typeof deps.saveConfig !== 'function') throw new ActivationFailure('config_unavailable', '当前环境未提供 saveConfig，拒绝切换')
    deps.saveConfig(patch)
    const cfgAfter = deps.getConfig ? deps.getConfig() : {}
    if (cfgAfter?.yuanxi?.engine !== 'macro') throw new ActivationFailure('config_write_failed', `config 写入后 yuanxi.engine=${cfgAfter?.yuanxi?.engine ?? '—'}，期望 macro`)
    if ((cfgAfter?.trading?.mode === 'live' ? 'live' : 'paper') !== target) throw new ActivationFailure('config_write_failed', `config 写入后 trading.mode=${cfgAfter?.trading?.mode ?? '—'}，期望 ${target}`)
    steps.push({
      step: 'config', ok: true, engine: 'macro', controlMode,
      trading: { mode: target, liveEnabled: target === 'live' },
      universeCount: entry.symbols.length, timeframe: chosenTf, horizonBars: 1,
      autoFallback: patch.yuanxi.autoFallback, fallbackEngine: patch.yuanxi.fallbackEngine,
    })

    // (6) start the loop for the target model.
    if (typeof deps.startLoop !== 'function') throw new ActivationFailure('start_loop_unavailable', '当前环境未提供启动推理 loop 能力，拒绝切换')
    const started = await deps.startLoop(entry, { stateRoot, env, roots, target, days: daysForLoop })
    if (!started || started.ok === false) {
      throw new ActivationFailure(started?.code ?? 'loop_start_failed', `启动推理 loop 失败：${started?.error ?? '未知错误'}`, { loop: started ?? null })
    }
    newLoopStarted = true
    newLoopPid = started.pid ?? null
    steps.push({ step: 'start-loop', ok: true, pid: newLoopPid, kind: started.kind ?? (entry.family === 'macro' ? 'macro' : 'fullmarket') })

    // (7) start the D-01 session (paper: capital plan + 7-day goals; live: venue capital).
    if (typeof deps.startSession !== 'function') throw new ActivationFailure('start_session_unavailable', '当前环境未提供启动会话能力，拒绝切换')
    const sessionStarted = await deps.startSession({ goals, target, controlMode, entry, days: daysForLoop, restored: false })
    if (!sessionStarted || sessionStarted.ok === false) {
      throw new ActivationFailure('session_start_failed', `启动会话失败：${sessionStarted?.error ?? '未知错误'}`, { session: sessionStarted ?? null })
    }
    steps.push({ step: 'start-session', ok: true, runId: sessionStarted.session?.runId ?? null, goals, target })

    // (8) verify the final state; retry briefly to let files/pids settle.
    let verified = verifyActivationState({ deps, stateRoot, env, entry, target, controlMode, expectedPid: newLoopPid })
    if (!verified.ok) {
      await waitFn(() => verifyActivationState({ deps, stateRoot, env, entry, target, controlMode, expectedPid: newLoopPid }).ok, { timeoutMs: deps.verifyTimeoutMs ?? 5000, intervalMs: deps.verifyIntervalMs ?? 120 })
      verified = verifyActivationState({ deps, stateRoot, env, entry, target, controlMode, expectedPid: newLoopPid })
    }
    if (!verified.ok) {
      throw new ActivationFailure('verification_failed', `切换后校验失败：${verified.reasons.join('；')}`, { verification: verified })
    }
    steps.push({ step: 'verify', ok: true })

    // ---- persist lastActivation (for /rollback) + audit/execution ---------
    const lastActivation = {
      schemaVersion: 1,
      version: entry.version,
      family: entry.family,
      previousVersion: previousVersion ?? null,
      target,
      previousTarget: previous.target,
      controlMode,
      days: daysForLoop,
      goals,
      at: at(),
      rollbackOf: options.rollbackOf ?? null,
      previous,
      result: {
        loop: { pid: newLoopPid, kind: started.kind ?? entry.family, version: entry.version },
        session: { runId: sessionStarted.session?.runId ?? null, goals },
        universe: entry.symbols,
        universeCount: entry.symbols.length,
        timeframe: chosenTf,
        autoFallback: patch.yuanxi.autoFallback,
        fallbackEngine: patch.yuanxi.fallbackEngine,
      },
      steps,
      warnings,
    }
    try {
      if (deps.saveLastActivation) await deps.saveLastActivation(lastActivation)
      else saveLastActivation(stateRoot, lastActivation)
    } catch (error) {
      warnings.push(`lastActivation 写入失败（不影响本次切换，但 /rollback 可能不可用）：${String(error?.message ?? error)}`)
    }
    audit({ phase: 'done', target, version, previousVersion, controlMode, rollback: isRollback, pid: newLoopPid, runId: sessionStarted.session?.runId ?? null, goals, days, warnings: warnings.length })
    execution({
      kind: 'model-activation', action: isRollback ? 'rollback' : 'activate', status: 'ok',
      note: `${target === 'live' ? '实盘' : '模拟盘'} ← ${version}（上一版本 ${previousVersion ?? '—'}；universe ${entry.symbols.length}；controlMode ${controlMode}；loop pid ${newLoopPid ?? '—'}；flatten=${flatten}）`,
    })
    return {
      ok: true,
      version: entry.version,
      family: entry.family,
      target,
      controlMode,
      controlModeSource,
      rollback: isRollback,
      rollbackOf: options.rollbackOf ?? null,
      previousVersion: previousVersion ?? null,
      previousTarget: previous.target,
      universe: entry.symbols,
      universeCount: entry.symbols.length,
      goals,
      days: daysForLoop,
      timeframe: chosenTf,
      engine: 'macro',
      trading: {
        mode: target,
        liveEnabled: target === 'live',
        liveReady: target === 'live',
        venue: target === 'live' ? currentLive.venue : null,
      },
      autoFallback: patch.yuanxi.autoFallback,
      fallbackEngine: patch.yuanxi.fallbackEngine,
      stalePolicy: patch.yuanxi.stalePolicy ?? null,
      loop: { pid: newLoopPid, kind: started.kind ?? entry.family, alive: true, startedAt: started.startedAt ?? null, endsAt: started.endsAt ?? null, refreshCmd: started.refreshCmd ?? null, dataDir: started.dataDir ?? null },
      session: { runId: sessionStarted.session?.runId ?? null, status: sessionStarted.session?.status ?? 'running', goals },
      verification: verified,
      steps,
      warnings,
      flattened: flatten && positions.length > 0 ? positionKeys : [],
      keptPositions: !flatten && positions.length > 0 ? positionKeys : [],
      rollbackAvailable: Boolean(previousVersion),
      rollbackTarget: previousVersion ? { version: previousVersion, target: previous.target } : null,
      audit: { file: statePaths(stateRoot).registryAudit, beganAt, finishedAt: at() },
    }
  } catch (error) {
    const failure = error instanceof ActivationFailure
      ? error
      : new ActivationFailure('activation_failed', String(error?.message ?? error))
    audit({ phase: 'failed', target, version, code: failure.code, error: String(failure.message).slice(0, 400), steps: steps.map(s => s.step), previousVersion })
    execution({ kind: 'model-activation', action: isRollback ? 'rollback' : 'activate', status: 'error', note: `${failure.code}: ${String(failure.message).slice(0, 180)}；开始回滚` })
    steps.push({ step: 'failed', ok: false, code: failure.code, error: failure.message })

    const rb = await performRollback({
      deps, stateRoot, env, roots, stateRootForAudit: stateRoot,
      previous, previousEntry, target, currentEntry: entry, newLoopStarted, newLoopPid, days: daysForLoop,
    })

    audit({
      phase: 'rollback', target, version, code: failure.code,
      rolledBack: rb.ok, errors: rb.errors,
      restored: { deploy: rb.restored?.deploy ?? false, config: rb.restored?.config ?? false, loop: rb.restored?.loop ?? false, session: rb.restored?.session ?? false },
      rollbackOf: previousVersion,
    })
    execution({
      kind: 'model-activation', action: 'rollback',
      status: rb.ok ? 'ok' : 'error',
      note: rb.ok
        ? `切换失败（${failure.code}）已回滚到 ${previousVersion ?? '未部署'}；loop=${rb.verified?.loopAlive ? 'running' : 'stopped'}；session=${rb.verified?.sessionStatus ?? '—'}`
        : `切换失败（${failure.code}）且回滚不完整：${rb.errors.slice(0, 3).join('；')}`,
    })
    return {
      ok: false,
      code: failure.code,
      error: failure.message,
      target,
      version,
      previousVersion: previousVersion ?? null,
      previousTarget: previous.target,
      rolledBack: rb.ok,
      rollback: rb,
      steps,
      warnings: [...warnings, ...(rb.warnings ?? [])],
      details: failure.details ?? null,
    }
  }
}

/**
 * Restore the previous deploy/config and restart the previous loop/session.
 * Best effort: every action is recorded; a failure here is reported as
 * rolledBack:false so the operator knows manual intervention is needed.
 */
async function performRollback({ deps, stateRoot, env, roots, previous, previousEntry, target, currentEntry, newLoopStarted, newLoopPid, days }) {
  const errors = []
  const warnings = []
  const auditActions = []
  const readLoop = () => (deps.readLoop ? deps.readLoop() : readLoopState(stateRoot))
  const readSession = () => (deps.getSession ? deps.getSession() : readSessionRaw(stateRoot))
  const sleepMs = ms => (typeof deps.sleep === 'function' ? deps.sleep(ms) : sleep(ms))
  const waitFn = deps.waitFor ?? defaultWaitFor

  // (a) stop any loop that is running now (the new one, or a leftover old one).
  try {
    const loopNow = readLoop()
    if (loopNow?.alive) {
      if (typeof deps.stopLoop !== 'function') errors.push(`无法停止当前 loop（pid=${loopNow.pid ?? '—'}）：环境未提供 stopLoop`)
      else {
        const r = await deps.stopLoop({ reason: 'model-activation-rollback' })
        if (r && r.ok === false) errors.push(`停止当前 loop 失败：${r.error ?? '未知错误'}`)
        else {
          const gone = await waitFn(() => !(readLoop()?.alive === true), { timeoutMs: deps.loopStopTimeoutMs ?? 3000, intervalMs: 100 })
          if (!gone) errors.push(`回滚时当前 loop 仍在运行（pid=${readLoop()?.pid ?? loopNow.pid ?? '—'}）`)
          else auditActions.push({ action: 'stop-loop', pid: loopNow.pid ?? null })
        }
      }
    }
  } catch (error) { errors.push(`回滚停止当前 loop 异常：${String(error?.message ?? error)}`) }

  // (b) restore deploy verbatim (or active=false when there was none).
  let deployRestored = false
  try {
    if (typeof deps.restoreDeploy !== 'function') errors.push('环境未提供 restoreDeploy，无法恢复 deploy.json')
    else {
      const r = await deps.restoreDeploy(previous.deploy)
      deployRestored = r !== false
      auditActions.push({ action: 'restore-deploy', hadPrevious: Boolean(previous.deploy), version: previous.version ?? null })
    }
  } catch (error) { errors.push(`恢复 deploy 失败：${String(error?.message ?? error)}`) }

  // (c) restore the config patch (engine/universe/controlMode/mode/liveEnabled/...).
  let configRestored = false
  try {
    if (typeof deps.saveConfig !== 'function') errors.push('环境未提供 saveConfig，无法恢复配置')
    else {
      const r = await deps.saveConfig(restoreConfigPatch(previous.config))
      configRestored = r !== false
      auditActions.push({ action: 'restore-config', previousTarget: previous.target, previousVersion: previous.version ?? null })
    }
  } catch (error) { errors.push(`恢复配置失败：${String(error?.message ?? error)}`) }

  // (d) restart the previous loop if it was alive before, then the old session.
  let loopRestored = null
  try {
    if (previous.loop?.alive === true) {
      if (!previous.version) {
        warnings.push('上一状态没有可识别的模型版本，旧 loop 无法自动恢复')
      } else if (!previousEntry) {
        errors.push(`无法恢复旧 loop：未找到上一版本 ${previous.version} 的模型记录`)
      } else if (typeof deps.startLoop !== 'function') {
        errors.push('环境未提供 startLoop，无法恢复旧 loop')
      } else {
        const r = await deps.startLoop(previousEntry, { stateRoot, env, roots, target: previous.target, days: previous.days ?? days })
        if (!r || r.ok === false) errors.push(`恢复旧 loop 失败：${r?.error ?? '未知错误'}`)
        else { loopRestored = r.pid ?? null; auditActions.push({ action: 'restart-previous-loop', pid: loopRestored, kind: r.kind ?? previousEntry.family }) }
      }
    }
  } catch (error) { errors.push(`恢复旧 loop 异常：${String(error?.message ?? error)}`) }

  let sessionRestored = false
  try {
    if (previous.session?.status === 'running') {
      if (!configRestored) errors.push('配置未恢复，放弃重启上一会话以免在错误模式下开仓')
      else if (typeof deps.startSession !== 'function') errors.push('环境未提供 startSession，无法恢复上一会话')
      else {
        const r = await deps.startSession({ goals: previous.session.goals ?? undefined, target: previous.target, entry: previousEntry, restored: true })
        if (!r || r.ok === false) errors.push(`恢复上一会话失败：${r?.error ?? '未知错误'}`)
        else { sessionRestored = true; auditActions.push({ action: 'restart-previous-session', runId: r.session?.runId ?? null }) }
      }
    }
  } catch (error) { errors.push(`恢复上一会话异常：${String(error?.message ?? error)}`) }

  // (e) verify rollback state (best effort).
  let verified = null
  try {
    await sleepMs(deps.rollbackSettleMs ?? 150)
    const cfg = deps.getConfig ? deps.getConfig() : {}
    const sessionNow = readSession()
    const loopNow = readLoop()
    const deployNow = deps.readDeploy ? deps.readDeploy() : readDeployRaw(stateRoot)
    const check = {
      deploy: previous.version
        ? Boolean(deployNow && deployNow.active === true && String(deployNow.version) === previous.version)
        : Boolean(deployNow && deployNow.active !== true),
      config: (cfg?.trading?.mode === 'live' ? 'live' : 'paper') === (previous.config?.trading?.mode === 'live' ? 'live' : 'paper')
        && (cfg?.trading?.liveEnabled === true) === (previous.config?.trading?.liveEnabled === true),
      loop: previous.loop?.alive === true ? loopNow?.alive === true : true,
      session: previous.session?.status === 'running' ? String(sessionNow?.status ?? '') === 'running' : true,
    }
    verified = {
      ...check,
      loopAlive: loopNow?.alive === true,
      loopPid: loopNow?.pid ?? null,
      loopKind: loopNow?.kind ?? null,
      sessionStatus: String(sessionNow?.status ?? 'idle'),
      deployVersion: deployNow?.version ?? null,
      deployActive: deployNow?.active === true,
      tradingMode: cfg?.trading?.mode ?? null,
      liveEnabled: cfg?.trading?.liveEnabled === true,
      universeCount: Array.isArray(cfg?.universe) ? cfg.universe.length : 0,
    }
    if (!check.deploy) errors.push(`回滚校验：deploy 未恢复到上一版本（当前 ${deployNow?.version ?? '—'}，active=${Boolean(deployNow?.active)}）`)
    if (!check.config) errors.push('回滚校验：trading.mode/liveEnabled 未恢复到上一状态')
    if (!check.loop) errors.push('回滚校验：上一 loop 未恢复运行')
    if (!check.session) errors.push('回滚校验：上一会话未恢复 running')
  } catch (error) {
    verified = { ok: false, error: String(error?.message ?? error) }
    errors.push(`回滚校验异常：${String(error?.message ?? error)}`)
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    actions: auditActions,
    restored: { deploy: deployRestored, config: configRestored, loop: previous.loop?.alive === true ? loopRestored !== null : null, session: previous.session?.status === 'running' ? sessionRestored : null },
    verified,
    previousVersion: previous.version ?? null,
    previousTarget: previous.target,
    previousLoopWasRunning: previous.loop?.alive === true,
    previousSessionWasRunning: previous.session?.status === 'running',
    flattenedBeforeFailure: undefined,
  }
}

/**
 * Roll back to the version/target that was active before the last successful
 * activation. This is itself an activation (safety rules and confirm apply).
 */
export async function rollbackModel(options = {}) {
  const { stateRoot, env = process.env, roots = {}, deps = {} } = options
  if (!stateRoot) return { ok: false, code: 'state_root_required', error: 'rollbackModel 需要显式 stateRoot' }
  let registry
  try { registry = deps.readRegistry ? deps.readRegistry() : readRegistry(stateRoot) } catch { registry = { lastActivation: null } }
  const last = registry?.lastActivation && typeof registry.lastActivation === 'object' ? registry.lastActivation : null
  const currentDeploy = deps.readDeploy ? deps.readDeploy() : readDeployRaw(stateRoot)
  const currentVersion = currentDeploy?.version ? String(currentDeploy.version) : null
  const targetVersion = String(options.version ?? last?.previousVersion ?? '').trim()
  if (!targetVersion) {
    return {
      ok: false, code: 'no_previous_version',
      error: '没有可回滚的上一版本：尚无成功激活记录（lastActivation.previousVersion 为空），或旧版本不可识别；可显式传 version 或直接「用于实盘/用于模拟盘」选择版本',
      currentVersion, lastActivation: last ? { version: last.version ?? null, previousVersion: last.previousVersion ?? null, target: last.target ?? null, at: last.at ?? null } : null,
    }
  }
  const fallbackTarget = options.target
    ?? (last?.previousTarget === 'live' || last?.previousTarget === 'paper' ? last.previousTarget : null)
    ?? (currentDeploy?.active === true ? (liveTradingReadiness(deps.getConfig ? deps.getConfig() : {}, env).armed ? 'live' : 'paper') : (last?.target ?? 'paper'))
  const target = normalizeTarget(fallbackTarget) ?? 'paper'
  const result = await activateModel({
    ...options,
    version: targetVersion,
    target,
    rollback: true,
    rollbackOf: last?.version ?? currentVersion,
    allowHidden: true,
    days: options.days ?? last?.days ?? 7,
    // Restore the old model's autoFallback/fallbackEngine/timeframe/stalePolicy
    // when rolling back the exact activation that replaced it.
    restoreConfig: last?.previous?.config && last?.previousVersion === targetVersion && last?.version === currentVersion
      ? last.previous.config
      : null,
  })
  return { ...result, rollbackOf: last?.version ?? currentVersion, fromVersion: currentVersion }
}

export { ActivationFailure, extractConfigSnapshot, restoreConfigPatch, resolveGoals }
