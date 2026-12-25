/**
 * YUANSHI bridge orchestration for D-01.
 *
 * This is deliberately a thin "tentacle": it gathers structured observations,
 * asks the external model service for a forecast, checks its time semantics, and
 * hands the engine a validated signal. Outcomes flow back the same way so the
 * model can keep learning from what actually happened.
 *
 * Nothing here touches exchange credentials or sends orders; the existing
 * engine / execution / risk modules remain the only path to a venue.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stateDir } from '../paths.js'
import { createYuanxiClient, normalizeBaseUrl, DEFAULT_YUANXI_BASE_URL } from './client.js'
import { createYuanxiCollector } from './collector.js'
import {
  HOUR_MS,
  HORIZON_MS,
  SLOT_MS,
  PREWINDOW_MS,
  SETTLE_DELAY_MS,
  YUANXI_BASES,
  nextEntryMs,
  activeEntryMs,
  inPrewindow,
  validateForecast,
  forecastToSignal,
} from './protocol.js'
import {
  readServiceSnapshot,
  startTrainingJob,
  promoteModelVersion,
  rejectModelVersion,
  summarizeModelForStatus,
  normalizeModel,
} from './learning.js'
import {
  prepareMtf,
  manualMtfRefresh,
  mtfStatusView,
  trainMtf,
  activateMtf,
} from './mtf.js'
import { trainUnified, activateUnified, unifiedClient } from './unified.js'
import { prepareMacro, macroStatusView } from './macro.js'
import { resolveControlConfig } from './arbitration.js'
import { MTF_TIMEFRAMES } from './mtf-collector.js'

const STATE_VERSION = 1
const SERVICE_TTL_MS = 8_000
const OUTCOME_CHECK_MS = 5 * 60_000
const OUTCOME_RETRY_MS = 5 * 60_000
const MAX_FORECAST_AGE_MS = 3 * HORIZON_MS
const REFRESH_CONCURRENCY = 3

function clamp(value, low, high, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(high, Math.max(low, n))
}

function round(value, digits = 8) {
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  const factor = 10 ** digits
  return Math.round(n * factor) / factor
}

function errorText(error, limit = 240) {
  return String(error?.message ?? error ?? 'unknown error').slice(0, limit)
}

function stateFile() {
  return join(stateDir(), 'yuanxi', 'state.json')
}

function emptyState() {
  return { version: STATE_VERSION, forecasts: {}, outcomes: {}, lastRefresh: null, lastOutcomeCheck: null, updatedAt: null }
}

const RUNTIME = {
  loaded: false,
  state: emptyState(),
  inFlight: null,
  maintenance: null,
  service: null,
  serviceInFlight: null,
  lastError: null,
  lastRefreshAttemptAt: 0,
}

function loadState(now = Date.now()) {
  if (RUNTIME.loaded) return RUNTIME.state
  RUNTIME.loaded = true
  try {
    const file = stateFile()
    if (!existsSync(file)) return RUNTIME.state
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object') {
      RUNTIME.state = {
        ...emptyState(),
        ...parsed,
        forecasts: parsed.forecasts && typeof parsed.forecasts === 'object' ? parsed.forecasts : {},
        outcomes: parsed.outcomes && typeof parsed.outcomes === 'object' ? parsed.outcomes : {},
      }
    }
  } catch (error) {
    // A corrupt bridge cache must never break the trading engine. Keep the
    // corrupt file for forensics and start clean; predictions live in the
    // model service ledger, so no training data is lost here.
    RUNTIME.lastError = `读取 YUANSHI 本地缓存失败：${errorText(error)}`
    try {
      const file = stateFile()
      if (existsSync(file)) renameSync(file, `${file}.corrupt-${Date.now()}`)
    } catch { /* best effort */ }
  }
  return RUNTIME.state
}

function saveState() {
  const state = RUNTIME.state
  state.updatedAt = new Date().toISOString()
  try {
    const file = stateFile()
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`)
    renameSync(tmp, file)
  } catch (error) {
    RUNTIME.lastError = `写入 YUANSHI 本地缓存失败：${errorText(error)}`
  }
}

/** Test hook: forget in-memory runtime so a temp D01_STATE_DIR can be reused. */
export function resetYuanxiRuntimeForTests() {
  try {
    const file = stateFile()
    if (existsSync(file)) rmSync(file, { force: true })
  } catch { /* best effort */ }
  RUNTIME.loaded = false
  RUNTIME.state = emptyState()
  RUNTIME.inFlight = null
  RUNTIME.maintenance = null
  RUNTIME.service = null
  RUNTIME.serviceInFlight = null
  RUNTIME.lastError = null
  RUNTIME.lastRefreshAttemptAt = 0
}

/** Canonical engine id: yuanshi | mtf | ys | rules. Legacy 'unified' -> 'yuanshi'. */
export function normalizeYuanxiEngine(value) {
  if (value === 'macro' || value === 'mtf' || value === 'ys' || value === 'rules') return value
  // 'yuanshi', legacy 'unified', missing and unknown values all use the new default.
  return 'yuanshi'
}

export function resolveYuanxiConfig(config) {
  const raw = config?.yuanxi ?? {}
  let baseUrl = DEFAULT_YUANXI_BASE_URL
  try { baseUrl = normalizeBaseUrl(raw.baseUrl) } catch { baseUrl = String(raw.baseUrl ?? '').trim() || DEFAULT_YUANXI_BASE_URL }
  // "Classic × model" control (classic_only/model_only/.../blend/shadow).
  // mode:null (no yuanxi.control / yuanxi.controlMode) = legacy primary/advisory.
  // When a control mode is set, the legacy provider-level autoFallback handover
  // is disabled: otherwise a zero-signal tick would set enabled=false/covered=[]
  // and the control mode could no longer decide between model/classic per
  // symbol (model_only would silently become "classic owns all"). Each mode's
  // own fallback rules (modelPrimaryFallback/uncoveredPolicy/classic fallback)
  // take over instead. Legacy (no control mode) autoFallback is unchanged.
  const control = resolveControlConfig(raw)
  const controlActive = Boolean(control.mode)
  return {
    enabled: Boolean(raw.enabled),
    mode: raw.mode === 'advisory' ? 'advisory' : 'primary',
    // Engine identifiers: 'yuanshi' = the single parameter-conditioned unified
    // model family (version prefix stays `ys-unified-*`); 'mtf' = separately
    // trained per-timeframe models; 'ys' = frozen 1h/8h 43-factor ensemble;
    // 'macro' = the deployed YUANSHI-Macro live model (ys-macro-* /
    // ys-macro-ft-*, read from the macro loop's live forecasts at UTC
    // 4h/8h/12h/24h boundaries); 'rules' = classic D-01 strategies only.
    // Legacy 'unified' is an alias of 'yuanshi'; missing/unknown values
    // normalize to 'yuanshi'.
    engine: normalizeYuanxiEngine(raw.engine),
    // No valid signal from a model engine -> 'rules' hands control back to the
    // classic D-01 combiner; 'flat' keeps the bridge in charge under
    // stalePolicy. CPU-only service is NOT a fallback reason.
    autoFallback: raw.autoFallback !== false && !controlActive,
    fallbackEngine: raw.fallbackEngine === 'flat' ? 'flat' : 'rules',
    timeframe: MTF_TIMEFRAMES[raw.timeframe] ? raw.timeframe : '12h',
    horizonBars: clamp(raw.horizonBars, 1, 24, 1),
    delayMs: clamp(raw.delaySec, 0, 60, 5) * 1000,
    graceMs: clamp(raw.graceSec, 0, 300, 30) * 1000,
    historyBars: raw.historyBars == null || raw.historyBars === '' ? null : clamp(raw.historyBars, 120, 10000, null),
    baseUrl,
    token: process.env.D01_YUANXI_TOKEN || raw.token || null,
    venue: ['binance', 'okx'].includes(raw.venue) ? raw.venue : 'auto',
    stalePolicy: raw.stalePolicy === 'hold' ? 'hold' : 'flatten',
    prewindowMs: clamp(raw.prewindowMin, 20, 120, 58) * 60_000,
    settleDelayMs: clamp(raw.settleDelayMin, 0, 1440, 120) * 60_000,
    requestTimeoutMs: clamp(raw.requestTimeoutMs, 1000, 60000, 7000),
    minAbsSize: clamp(raw.minAbsSize, 0, 0.6, 0),
    allowLateResearch: raw.allowLateResearch === true,
    // null means "show the service's authoritative flag"; only an explicit
    // boolean in config overrides the display (it does not reconfigure the
    // separate model process).
    autoTrainEnabled: raw.autoTrainEnabled === true ? true : raw.autoTrainEnabled === false ? false : null,
    autoPromote: raw.autoPromote === true ? true : raw.autoPromote === false ? false : null,
    control,
  }
}

function resolveVenue(cfg, marketVenue) {
  if (cfg.venue === 'binance' || cfg.venue === 'okx') return cfg.venue
  return marketVenue === 'okx' ? 'okx' : 'binance'
}

/**
 * Which instruments can the model actually score? YUANSHI 0.2 covers the
 * crypto majors in its PAIRS table; equities/metals and A-shares stay with the
 * classic combiner unless a later model explicitly extends the universe.
 */
export function yuanxiTargets(defs, venue) {
  const out = []
  const seen = new Set()
  for (const def of defs ?? []) {
    if (!def || def.kind === 'index' || def.market === 'cn') continue
    const symbol = String(def.symbol ?? def.key ?? '').toUpperCase()
    const match = /^([A-Z0-9]+)USDT$/.exec(symbol)
    if (!match || !YUANXI_BASES.includes(match[1])) continue
    const key = String(def.key ?? symbol)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ key, symbol: match[1], venue, label: def.label ?? match[1] })
  }
  return out
}

function makeClient(cfg, override) {
  return override ?? createYuanxiClient({ baseUrl: cfg.baseUrl, token: cfg.token, timeoutMs: cfg.requestTimeoutMs })
}

function makeCollector(override) {
  return override ?? createYuanxiCollector()
}

function forecastSlotKey(venue, key, entryMs) {
  return `${venue}|${key}|${entryMs}`
}

function pruneForecasts(now) {
  const cutoff = now - MAX_FORECAST_AGE_MS
  let changed = false
  for (const [id, row] of Object.entries(RUNTIME.state.forecasts)) {
    if (!row || !Number.isFinite(Number(row.entryMs)) || Number(row.entryMs) < cutoff) {
      delete RUNTIME.state.forecasts[id]
      changed = true
    }
  }
  return changed
}

function forecastsForKey(venue, key) {
  return Object.values(RUNTIME.state.forecasts)
    .filter(row => row && row.venue === venue && row.key === key)
    .sort((a, b) => Number(a.entryMs) - Number(b.entryMs))
}

function activeForecast(venue, key, now) {
  const rows = forecastsForKey(venue, key)
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]
    if (Number(row.entryMs) <= now && now < Number(row.entryMs) + HORIZON_MS) return row
  }
  return null
}

function latestForecast(venue, key) {
  const rows = forecastsForKey(venue, key)
  return rows.length ? rows[rows.length - 1] : null
}

function everSeen(venue, key, now) {
  // A forecast prepared in the pre-window is still "upcoming"; it must not
  // count as having seen a tradable model signal yet. Otherwise enabling the
  // bridge mid-slot could flatten a classic position before the first entry.
  return forecastsForKey(venue, key).some(row => Number(row.entryMs) <= now)
}

function safeValidate(forecast, target, now, cfg, allowLate = false) {
  try {
    return validateForecast(forecast, {
      nowMs: now,
      venue: target.venue,
      symbol: target.symbol,
      entryMs: Number(forecast?.entry_ms),
      allowLate,
      minAbsSize: cfg.minAbsSize,
    })
  } catch (error) {
    return { ok: false, tradable: false, late: true, expired: false, errors: [errorText(error)] }
  }
}

function signalFor(row, target, now, cfg) {
  if (!row?.forecast) return null
  const forecast = row.forecast
  const checked = safeValidate(forecast, target, now, cfg, false)
  if (!checked?.ok || !checked?.tradable) return null
  let mapped
  try {
    mapped = forecastToSignal(forecast, {
      nowMs: now,
      venue: target.venue,
      symbol: target.symbol,
      entryMs: Number(forecast.entry_ms),
      allowLate: false,
      minAbsSize: cfg.minAbsSize,
    })
  } catch {
    return null
  }
  if (!mapped || mapped.tradable === false || mapped.direction === undefined) return null
  return {
    forecast,
    direction: mapped.direction,
    conviction: mapped.conviction,
    net: mapped.net,
    size: mapped.size,
    modelNet: mapped.modelNet ?? forecast.net,
    modelVersion: forecast.model_version ?? mapped.modelVersion ?? null,
    predictionId: forecast.prediction_id ?? null,
    entryMs: Number(forecast.entry_ms),
    validUntilMs: Number(forecast.exit_ms ?? Number(forecast.entry_ms) + HORIZON_MS),
    late: Boolean(forecast.late) || Number(forecast.made_at) >= Number(forecast.entry_ms),
  }
}

function publicConfigView(cfg) {
  return {
    enabled: cfg.enabled,
    mode: cfg.mode,
    engine: cfg.engine,
    autoFallback: cfg.autoFallback,
    fallbackEngine: cfg.fallbackEngine,
    timeframe: cfg.timeframe,
    horizonBars: Math.round(cfg.horizonBars),
    delaySec: Math.round(cfg.delayMs / 1000),
    graceSec: Math.round(cfg.graceMs / 1000),
    historyBars: cfg.historyBars,
    baseUrl: cfg.baseUrl,
    venue: cfg.venue,
    stalePolicy: cfg.stalePolicy,
    prewindowMin: Math.round(cfg.prewindowMs / 60_000),
    settleDelayMin: Math.round(cfg.settleDelayMs / 60_000),
    requestTimeoutMs: cfg.requestTimeoutMs,
    minAbsSize: cfg.minAbsSize,
    allowLateResearch: cfg.allowLateResearch,
    autoTrainEnabled: cfg.autoTrainEnabled,
    autoPromote: cfg.autoPromote,
    hasToken: Boolean(cfg.token),
    // Only when a control mode is configured; legacy status config keeps its shape.
    ...(cfg.control?.mode ? { control: cfg.control } : {}),
  }
}

/** Presentation fields shared by every status shape (legacy ys, mtf/yuanshi, rules). */
function serviceStatusView(snapshot, now, { activeVersion } = {}) {
  const health = snapshot?.health ?? null
  return {
    ok: Boolean(snapshot?.ok),
    error: snapshot?.ok ? null : (snapshot?.errors?.[0]?.error ?? 'YUANSHI 服务不可用'),
    activeVersion: activeVersion === undefined ? (snapshot?.active ?? null) : activeVersion,
    autoTrain: health?.auto_train ?? null,
    autoPromote: health?.auto_promote ?? null,
    device: health?.device ?? null,
    cudaAvailable: health?.cuda_available ?? null,
    gpuName: health?.gpu_name ?? null,
    torchVersion: health?.torch_version ?? null,
    torchCudaVersion: health?.torch_cuda_version ?? null,
    version: health?.version ?? null,
    nowMs: Number(health?.now_ms ?? snapshot?.at ?? now),
    datasets: snapshot?.dataset ?? null,
    errors: snapshot?.errors ?? [],
  }
}

function signalFallbackInfo(cfg, active, reason, extra = {}) {
  return { active, from: cfg.engine, to: cfg.fallbackEngine, reason, ...extra }
}

/**
 * Apply the auto-fallback policy to a prepared model signal set.
 *  - signals present -> normal bridge; fallback inactive, reason null;
 *  - no signals + autoFallback=false -> unchanged, fallback_disabled / wouldFallback;
 *  - no signals + fallbackEngine='flat' -> stay in charge (empty signals); stalePolicy governs;
 *  - no signals + fallbackEngine='rules' -> hand control back to classic D-01
 *    (enabled:false, empty coverage/signals) so the classic combiner owns all symbols.
 */
function applySignalFallback(result, cfg) {
  const signals = result?.signals instanceof Map ? result.signals : new Map()
  if (signals.size > 0) return { ...result, fallback: signalFallbackInfo(cfg, false, null) }
  let reason = 'no_valid_signal'
  if (result?.error) reason = 'model_error'
  else if (result?.status?.service === false || (RUNTIME.service && RUNTIME.service.ok === false)) reason = 'service_unavailable'
  else if (result?.status?.lastRefresh && result.status.lastRefresh.ok === false) reason = 'model_error'
  if (!cfg.autoFallback) {
    return { ...result, fallback: signalFallbackInfo(cfg, false, 'fallback_disabled', { wouldFallback: true }) }
  }
  if (cfg.fallbackEngine === 'flat') {
    return { ...result, fallback: signalFallbackInfo(cfg, true, reason) }
  }
  return {
    enabled: false,
    mode: cfg.mode,
    engine: cfg.engine,
    venue: null,
    covered: new Set(),
    signals: new Map(),
    staleKeys: [],
    neverSeen: new Set(),
    ...(result?.error ? { error: result.error } : {}),
    fallback: signalFallbackInfo(cfg, true, reason),
    status: result?.status,
  }
}

/** Status-time fallback decision (no side effects). */
function statusFallback(cfg, { serviceOk, activeVersion, validCount }) {
  if (serviceOk && activeVersion && validCount > 0) return signalFallbackInfo(cfg, false, null)
  const reason = !serviceOk ? 'service_unavailable' : !activeVersion ? 'no_active_model' : 'no_valid_forecast'
  if (!cfg.autoFallback) return signalFallbackInfo(cfg, false, reason, { wouldFallback: true })
  return signalFallbackInfo(cfg, true, reason)
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0
  async function run() {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      try {
        results[index] = { ok: true, value: await worker(items[index], index) }
      } catch (error) {
        results[index] = { ok: false, error }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()))
  return results
}

async function syncServiceStatus(cfg, { client, force = false, now = Date.now() } = {}) {
  loadState(now)
  const fresh = RUNTIME.service && now - Number(RUNTIME.service.at ?? 0) < SERVICE_TTL_MS
  if (!force && fresh) return RUNTIME.service
  if (RUNTIME.serviceInFlight && !force) return RUNTIME.serviceInFlight
  const run = (async () => {
    let snapshot
    try {
      snapshot = await readServiceSnapshot(makeClient(cfg, client))
    } catch (error) {
      snapshot = {
        ok: false,
        at: Date.now(),
        errors: [{ block: 'service', error: errorText(error) }],
        health: null,
        active: null,
        models: [],
        jobs: [],
        dataset: null,
      }
    }
    RUNTIME.service = snapshot
    if (!snapshot.ok) RUNTIME.lastError = snapshot.errors?.[0]?.error ?? 'YUANSHI 服务不可用'
    return snapshot
  })()
  RUNTIME.serviceInFlight = run
  try {
    return await run
  } finally {
    if (RUNTIME.serviceInFlight === run) RUNTIME.serviceInFlight = null
  }
}

async function runRefresh({ targets, entryMs, cfg, now, allowLate, force, client, collector }) {
  loadState(now)
  const service = makeClient(cfg, client)
  const gather = makeCollector(collector)
  const errors = {}
  let saved = 0
  let late = 0
  const settled = await mapLimit(targets, REFRESH_CONCURRENCY, async target => {
    let packet
    try {
      packet = await gather.collectObservationPacket({ venue: target.venue, symbol: target.symbol, entryMs, nowMs: now })
    } catch (error) {
      errors[target.key] = `采集失败：${errorText(error)}`
      return null
    }
    if (!packet || Number(packet.entry_ms) !== Number(entryMs)) {
      errors[target.key] = '采集器返回的 entry_ms 不匹配'
      return null
    }
    let result
    try {
      result = await service.forecast(packet)
    } catch (error) {
      errors[target.key] = `预测失败：${errorText(error)}`
      return null
    }
    const forecast = result?.forecast
    if (!forecast || typeof forecast !== 'object' || !forecast.prediction_id) {
      errors[target.key] = '模型服务未返回有效预测'
      return null
    }
    const numberEntry = Number(forecast.entry_ms)
    if (numberEntry !== Number(entryMs) || forecast.venue !== target.venue || forecast.symbol !== target.symbol) {
      errors[target.key] = '模型返回的标的/时点与请求不一致'
      return null
    }
    const isLate = Boolean(forecast.late) || Number(forecast.made_at) >= numberEntry
    const stored = { ...forecast, late: isLate }
    const slot = forecastSlotKey(target.venue, target.key, entryMs)
    const existing = RUNTIME.state.forecasts[slot]
    if (existing?.forecast && existing.forecast.prediction_id !== stored.prediction_id) {
      // A different prediction for the same slot means the service ledger was
      // reset or a wrong service answered. Keep the first sealed forecast.
      errors[target.key] = '同一时点出现不同预测，保留已封存版本'
      return null
    }
    RUNTIME.state.forecasts[slot] = {
      key: target.key,
      label: target.label,
      venue: target.venue,
      symbol: target.symbol,
      entryMs: numberEntry,
      forecast: stored,
      receivedAt: Date.now(),
      late: isLate,
      lateAllowed: Boolean(allowLate),
    }
    saved += 1
    if (isLate) late += 1
    return { key: target.key, label: target.label, venue: target.venue, symbol: target.symbol, forecast: stored, late: isLate }
  })
  pruneForecasts(now)
  const errorCount = Object.keys(errors).length
  const report = {
    at: Date.now(),
    entryMs: Number(entryMs),
    venue: targets[0]?.venue ?? cfg.venue,
    ok: errorCount === 0 && saved === targets.length,
    saved,
    expected: targets.length,
    late,
    errors,
    allowLate: Boolean(allowLate),
    forecasts: settled.filter(row => row.ok && row.value).map(row => row.value),
  }
  RUNTIME.state.lastRefresh = report
  RUNTIME.lastError = errorCount ? `${errorCount} 个标的刷新失败：${Object.values(errors)[0]}` : null
  saveState()
  return report
}

function launchRefresh(args) {
  if (RUNTIME.inFlight) return RUNTIME.inFlight
  RUNTIME.lastRefreshAttemptAt = Number.isFinite(Number(args.now)) ? Number(args.now) : Date.now()
  const run = runRefresh(args)
  RUNTIME.inFlight = run
  run.finally(() => {
    if (RUNTIME.inFlight === run) RUNTIME.inFlight = null
    // The fresh prediction is also the natural moment to settle anything that
    // has matured. Never block the trading tick on outcome backfill.
    void maybeSettle(args.cfg, { now: args.now, client: args.client, collector: args.collector }).catch(() => {})
  }).catch(() => {})
  return run
}

async function maybeSettle(cfg, { now = Date.now(), client, collector, force = false } = {}) {
  loadState(now)
  if (RUNTIME.maintenance) return RUNTIME.maintenance
  const last = Number(RUNTIME.state.lastOutcomeCheck ?? 0)
  if (!force && now - last < OUTCOME_CHECK_MS) return null
  // Mark the attempt before awaiting the network so a dead service cannot
  // turn every 60s tick into a fresh 7s maintenance call.
  RUNTIME.state.lastOutcomeCheck = now
  saveState()
  const run = settleOutcomes({ cfg, now, client, collector, force }).catch(error => {
    RUNTIME.lastError = `结算回流失败：${errorText(error)}`
    saveState()
    return null
  }).finally(() => {
    if (RUNTIME.maintenance === run) RUNTIME.maintenance = null
  })
  RUNTIME.maintenance = run
  return run
}

export async function settleYuanxiOutcomes({ config, now = Date.now(), main, client, collector, force = false, marketVenue = 'binance' } = {}) {
  const state = config?.yuanxi ? config : { yuanxi: config ?? {} }
  const cfg = resolveYuanxiConfig(state)
  return settleOutcomes({ cfg, now, client, collector, force })
}

async function settleOutcomes({ cfg, now, client, collector, force = false }) {
  loadState(now)
  const service = makeClient(cfg, client)
  const gather = makeCollector(collector)
  const payload = await service.predictions({ status: 'open', limit: 500 })
  const predictions = Array.isArray(payload?.predictions) ? payload.predictions : []
  const due = predictions.filter(p => {
    const exit = Number(p.exit_ms ?? Number(p.entry_ms) + HORIZON_MS)
    return Number.isFinite(exit) && exit + cfg.settleDelayMs <= now
  })
  const summary = { at: now, open: predictions.length, due: due.length, settled: 0, failed: 0, skipped: 0, errors: {} }
  for (const prediction of due) {
    const id = String(prediction.prediction_id ?? '')
    if (!id) { summary.skipped += 1; continue }
    const prior = RUNTIME.state.outcomes[id]
    if (prior?.status === 'settled') { summary.skipped += 1; continue }
    if (!force && prior?.lastAttemptAt && now - Number(prior.lastAttemptAt) < OUTCOME_RETRY_MS) { summary.skipped += 1; continue }
    try {
      const entryMs = Number(prediction.entry_ms)
      const exitMs = Number(prediction.exit_ms ?? entryMs + HORIZON_MS)
      const outcome = await gather.collectOutcome({ venue: prediction.venue, symbol: prediction.symbol, entryMs, exitMs, nowMs: now })
      if (outcome?.ok === false) throw new Error(outcome.error ?? 'outcome unavailable')
      const body = {
        prediction_id: id,
        entry_ms: entryMs,
        exit_ms: exitMs,
        entry_price: Number(outcome.entry_price),
        exit_price: Number(outcome.exit_price),
        high: Number(outcome.high),
        low: Number(outcome.low),
        funding_paid: Number(outcome.funding_paid),
        label_ready_at: Number(outcome.label_ready_at ?? now),
      }
      if (![body.entry_price, body.exit_price, body.high, body.low, body.funding_paid].every(Number.isFinite)) {
        throw new Error('outcome 包含非有限数值')
      }
      await service.outcomes([body])
      RUNTIME.state.outcomes[id] = { status: 'settled', at: now, labelReadyAt: body.label_ready_at }
      summary.settled += 1
    } catch (error) {
      summary.failed += 1
      summary.errors[id] = errorText(error)
      RUNTIME.state.outcomes[id] = {
        ...(RUNTIME.state.outcomes[id] ?? {}),
        status: 'failed',
        lastAttemptAt: now,
        error: errorText(error),
      }
    }
  }
  RUNTIME.state.lastOutcomeCheck = now
  pruneForecasts(now)
  saveState()
  return summary
}

/**
 * Called by the engine before evaluating instruments. It never throws: a broken
 * or unreachable model bridge degrades to "no valid forecast" and the engine's
 * primary-mode policy decides whether to hold or flatten covered symbols.
 */
export async function prepareYuanxi({ defs = [], config, marketVenue = 'binance', now = Date.now(), awaitRefresh = false, client, collector, http } = {}) {
  const cfg = resolveYuanxiConfig(config)
  // engine='rules': classic D-01 strategies own every symbol; no model call and
  // no service dependency. The status view still explains the active mode.
  if (cfg.engine === 'rules') {
    return {
      enabled: false,
      mode: cfg.mode,
      engine: 'rules',
      venue: null,
      covered: new Set(),
      signals: new Map(),
      staleKeys: [],
      neverSeen: new Set(),
      fallback: { active: true, from: 'rules', to: 'rules', reason: 'rules_engine' },
      status: { enabled: false, engine: 'rules', service: RUNTIME.service?.ok ?? null },
    }
  }
  if (!cfg.enabled) {
    return {
      enabled: false,
      mode: cfg.mode,
      engine: cfg.engine,
      venue: null,
      covered: new Set(),
      signals: new Map(),
      staleKeys: [],
      neverSeen: new Set(),
      fallback: { active: false, from: cfg.engine, to: cfg.fallbackEngine, reason: 'disabled' },
      status: { enabled: false, engine: cfg.engine, service: RUNTIME.service?.ok ?? null },
    }
  }
  if (cfg.engine === 'mtf' || cfg.engine === 'yuanshi') {
    const api = makeClient(cfg, client)
    const result = await prepareMtf({ cfg, defs, now, awaitRefresh, client: cfg.engine === 'yuanshi' ? unifiedClient(api) : api, http })
    return applySignalFallback(result, cfg)
  }
  if (cfg.engine === 'macro') {
    // Read-only adapter over the macro loop's live forecasts (source='live'
    // only, high-confidence only). No service call, no manual refresh. The
    // auto-fallback policy still applies: with autoFallback=false a no-signal
    // tick stays enabled + covered and D-01's stalePolicy handles it.
    const prepared = applySignalFallback(prepareMacro({ cfg, defs, now }), cfg)
    // task-55: attach the per-target status rows so trace/decision explanation
    // can distinguish low_confidence / no_forecast / expired / version_mismatch
    // (macroStatusView already computes `reason` + best lowConf row values).
    // Display-only: signals are unchanged; never throws into the trading path.
    if (prepared && !Array.isArray(prepared.status?.forecasts)) {
      try {
        const view = macroStatusView({ cfg, defs, now })
        if (Array.isArray(view?.forecasts)) prepared.status = { ...(prepared.status ?? {}), forecasts: view.forecasts }
      } catch { /* status detail is optional; the signal path must not fail */ }
    }
    return prepared
  }
  loadState(now)
  try {
    const venue = resolveVenue(cfg, marketVenue)
    const targets = yuanxiTargets(defs, venue)
    const covered = new Set(targets.map(t => t.key))
    const entryMs = nextEntryMs(now)
    const prewindow = inPrewindow(now, entryMs, cfg.prewindowMs)
    const allStored = targets.length > 0 && targets.every(t => Boolean(RUNTIME.state.forecasts[forecastSlotKey(venue, t.key, entryMs)]))
    if (prewindow && targets.length && !allStored && !RUNTIME.inFlight && now - RUNTIME.lastRefreshAttemptAt > 20_000) {
      const args = { targets, entryMs, cfg, now, allowLate: false, client, collector }
      launchRefresh(args)
      if (awaitRefresh && RUNTIME.inFlight) {
        try { await RUNTIME.inFlight } catch { /* recorded in lastRefresh */ }
      }
    }
    // Service health is refreshed in the background; a slow control plane must
    // never sit inside the trade tick.
    void syncServiceStatus(cfg, { client, now }).catch(() => {})
    if (cfg.enabled) void maybeSettle(cfg, { now, client, collector }).catch(() => {})

    const signals = new Map()
    const staleKeys = []
    const neverSeen = new Set()
    for (const target of targets) {
      const row = activeForecast(venue, target.key, now)
      const signal = row ? signalFor(row, target, now, cfg) : null
      if (signal) signals.set(target.key, signal)
      else {
        staleKeys.push(target.key)
        if (!everSeen(venue, target.key, now)) neverSeen.add(target.key)
      }
    }
    return applySignalFallback({
      enabled: true,
      mode: cfg.mode,
      venue,
      covered,
      signals,
      staleKeys,
      neverSeen,
      status: {
        enabled: true,
        service: RUNTIME.service?.ok ?? null,
        activeVersion: RUNTIME.service?.active ?? null,
        lastError: RUNTIME.lastError,
        lastRefresh: RUNTIME.state.lastRefresh,
        inPrewindow: prewindow,
        nextEntryMs: entryMs,
        stalePolicy: cfg.stalePolicy,
      },
    }, cfg)
  } catch (error) {
    RUNTIME.lastError = `YUANSHI bridge 异常：${errorText(error)}`
    return applySignalFallback({
      enabled: true,
      mode: cfg.mode,
      venue: null,
      covered: new Set(),
      signals: new Map(),
      staleKeys: [],
      neverSeen: new Set(),
      error: RUNTIME.lastError,
      status: { enabled: true, service: false, lastError: RUNTIME.lastError },
    }, cfg)
  }
}

/**
 * Manual refresh for the UI / research. Only a boundary inside its pre-window
 * can produce an on-time signal; `allowLate` explicitly asks for a replay-grade
 * forecast for the current slot (never auto-traded).
 */
export async function manualYuanxiRefresh({ config, defs = [], now = Date.now(), allowLate = false, marketVenue = 'binance', client, collector, http } = {}) {
  loadState(now)
  const cfg = resolveYuanxiConfig(config)
  if (cfg.engine === 'rules') {
    return { ok: false, code: 'rules_engine', error: '当前 engine=rules（经典规则策略），不调用模型、不刷新预测；如需预测请切换 engine=yuanshi/mtf/ys', nextEntryMs: nextEntryMs(now) }
  }
  if (cfg.engine === 'macro') {
    // The macro live loop writes its own live forecasts at UTC 4h/8h/12h/24h
    // boundaries; D-01 never calls the model service or re-runs the loop.
    return {
      ok: false, code: 'macro_live',
      error: 'engine=macro 使用元始宏观 loop 的 live 预测（4h/8h/12h/24h 边界，自动写入）；不手工刷新。请等待 live loop 下一 tick 或在训练室查看/部署。',
      nextEntryMs: nextEntryMs(now),
    }
  }
  if (cfg.engine === 'mtf' || cfg.engine === 'yuanshi') {
    const api = makeClient(cfg, client)
    return manualMtfRefresh({ cfg, defs, now, client: cfg.engine === 'yuanshi' ? unifiedClient(api) : api, http })
  }
  const venue = resolveVenue(cfg, marketVenue)
  const targets = yuanxiTargets(defs, venue)
  if (!targets.length) {
    return { ok: false, code: 'no_targets', error: '当前标的池没有 YUANSHI 支持的加密永续（BTC/ETH/SOL/BNB）', nextEntryMs: nextEntryMs(now) }
  }
  const upcoming = nextEntryMs(now)
  let entryMs
  let late = false
  if (inPrewindow(now, upcoming, cfg.prewindowMs)) {
    entryMs = upcoming
  } else if (allowLate) {
    const active = activeEntryMs(now)
    entryMs = active ?? upcoming
    late = entryMs <= now
  } else {
    return {
      ok: false,
      code: 'not_in_prewindow',
      error: `当前不在下一时点 ${new Date(upcoming).toISOString()} 的准备窗口内；研究回放可显式传 allowLate=true`,
      nextEntryMs: upcoming,
      prewindowStartsAt: upcoming - cfg.prewindowMs,
    }
  }
  try {
    const report = await runRefresh({ targets, entryMs, cfg, now, allowLate, force: true, client, collector })
    return { ...report, ok: report.ok && report.saved > 0, late: late || report.late > 0, nextEntryMs: nextEntryMs(now) }
  } catch (error) {
    RUNTIME.lastError = `手工刷新失败：${errorText(error)}`
    return { ok: false, error: RUNTIME.lastError, entryMs, late, nextEntryMs: nextEntryMs(now) }
  }
}

function forecastView(row, target, now, cfg) {
  const base = {
    key: target.key,
    label: target.label,
    venue: target.venue,
    symbol: target.symbol,
    modelVersion: row?.forecast?.model_version ?? null,
    predictionId: row?.forecast?.prediction_id ?? null,
    entryMs: row?.forecast?.entry_ms ?? null,
    validUntilMs: row?.forecast?.exit_ms ?? (row?.forecast?.entry_ms != null ? Number(row.forecast.entry_ms) + HORIZON_MS : null),
    madeAt: row?.forecast?.made_at ?? null,
    ageMin: row?.forecast?.made_at != null ? round((now - Number(row.forecast.made_at)) / 60_000, 1) : null,
    late: Boolean(row?.forecast?.late) || (row?.forecast?.made_at != null && Number(row.forecast.made_at) >= Number(row.forecast.entry_ms)),
    direction: 'flat',
    size: null,
    net: null,
    up: null,
    down: null,
    conviction: null,
    valid: false,
    upcoming: false,
    reason: 'no_forecast',
  }
  if (!row?.forecast) return base
  const forecast = row.forecast
  const checked = safeValidate(forecast, target, now, cfg, false)
  const upcoming = Number(forecast.entry_ms) > now
  const rawDirection = forecast.size > 0 ? 'long' : forecast.size < 0 ? 'short' : 'flat'
  return {
    ...base,
    direction: rawDirection,
    size: Number.isFinite(Number(forecast.size)) ? Number(forecast.size) : null,
    net: Number.isFinite(Number(forecast.net)) ? Number(forecast.net) : null,
    up: Number.isFinite(Number(forecast.up)) ? Number(forecast.up) : null,
    down: Number.isFinite(Number(forecast.down)) ? Number(forecast.down) : null,
    conviction: checked?.conviction ?? null,
    valid: Boolean(checked?.ok && checked?.tradable),
    upcoming,
    late: Boolean(checked?.late ?? base.late),
    reason: checked?.ok && checked?.tradable ? null : (checked?.reason ?? checked?.errors?.[0] ?? (upcoming ? 'upcoming' : 'invalid')),
  }
}

export async function yuanxiStatus({ config, defs = [], now = Date.now(), marketVenue = 'binance', client, collector, refreshService = false, forceService = false } = {}) {
  const state = config?.yuanxi ? config : { yuanxi: config ?? {} }
  const cfg = resolveYuanxiConfig(state)
  loadState(now)
  if (cfg.engine === 'macro') {
    // Macro status is read from the macro loop's files (deploy/live/report/
    // models). No service/model endpoints are called for it; optional GPU/device
    // info comes from cached service health or a single short health probe when
    // a client is supplied. service.ok/activeVersion are macro-driven.
    let snapshot = RUNTIME.service?.health ? RUNTIME.service : null
    if (!snapshot && client) {
      try {
        const probe = makeClient(cfg, client)
        const health = await Promise.race([
          probe.health(),
          new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('health probe timeout')), 1500); timer.unref?.() }),
        ])
        if (health && typeof health === 'object') snapshot = { ok: Boolean(health.ok), at: now, health }
      } catch { /* optional device info only; never blocks macro status */ }
    }
    return macroStatusView({ cfg, defs, now, snapshot, configView: publicConfigView(cfg) })
  }
  let snapshot = null
  try {
    snapshot = await syncServiceStatus(cfg, { client, force: forceService || refreshService, now })
  } catch (error) {
    snapshot = { ok: false, at: now, errors: [{ block: 'service', error: errorText(error) }], health: null, active: null, models: [], jobs: [], dataset: null }
  }
  if (cfg.engine === 'rules') {
    const upcoming = nextEntryMs(now)
    return {
      ok: true,
      at: now,
      engine: 'rules',
      config: publicConfigView(cfg),
      service: serviceStatusView(snapshot, now, { activeVersion: null }),
      coverage: { venue: 'binance', keys: [], covered: [] },
      forecasts: [],
      models: [],
      jobs: [],
      dataset: null,
      prewindow: { nextEntryMs: upcoming, startsAt: upcoming - cfg.prewindowMs, open: false, inFlight: false },
      lastRefresh: null,
      lastOutcomeCheck: null,
      lastError: RUNTIME.lastError,
      fallback: { active: true, from: 'rules', to: 'rules', reason: 'rules_engine' },
    }
  }
  if (cfg.engine === 'mtf' || cfg.engine === 'yuanshi') {
    const api = makeClient(cfg, client)
    return mtfStatusView({
      cfg,
      defs,
      now,
      snapshot,
      client: cfg.engine === 'yuanshi' ? unifiedClient(api) : api,
      configView: publicConfigView(cfg),
    })
  }
  const venue = resolveVenue(cfg, marketVenue)
  const targets = yuanxiTargets(defs, venue)
  const forecasts = targets.map(target => {
    const active = activeForecast(venue, target.key, now)
    const row = active ?? latestForecast(venue, target.key)
    return forecastView(row, target, now, cfg)
  })
  const upcoming = nextEntryMs(now)
  return {
    ok: true,
    at: now,
    engine: cfg.engine,
    config: publicConfigView(cfg),
    service: serviceStatusView(snapshot, now),
    coverage: { venue, keys: targets.map(t => t.key), covered: targets.map(t => ({ key: t.key, symbol: t.symbol, venue: t.venue })) },
    forecasts,
    models: (snapshot?.models ?? []).map(summarizeModelForStatus),
    jobs: snapshot?.jobs ?? [],
    dataset: snapshot?.dataset ?? null,
    prewindow: { nextEntryMs: upcoming, startsAt: upcoming - cfg.prewindowMs, open: inPrewindow(now, upcoming, cfg.prewindowMs), inFlight: Boolean(RUNTIME.inFlight) },
    lastRefresh: RUNTIME.state.lastRefresh,
    lastOutcomeCheck: RUNTIME.state.lastOutcomeCheck,
    lastError: RUNTIME.lastError,
    fallback: statusFallback(cfg, {
      serviceOk: Boolean(snapshot?.ok),
      activeVersion: snapshot?.active ?? null,
      validCount: forecasts.filter(f => f.valid === true).length,
    }),
  }
}

export async function startYuanxiTraining({ config, overrides = {}, client, now = Date.now(), http } = {}) {
  const cfg = resolveYuanxiConfig(config)
  if (cfg.engine === 'macro') {
    throw new Error('engine=macro 不支持在此训练/微调；请使用元始训练室（yuanshi-macro-train.mjs deploy / finetune；live loop 自动微调）')
  }
  if (cfg.engine === 'yuanshi' || overrides?.unified === true) {
    const api = unifiedClient(makeClient(cfg, client))
    const result = await trainUnified({
      cfg,
      timeframes: overrides?.timeframes ?? overrides?.timeframe ?? null,
      horizonBars: overrides?.horizonBars ?? overrides?.horizon_bars ?? 1,
      symbols: overrides?.symbols ?? null,
      historyBars: overrides?.historyBars ?? overrides?.history_bars ?? null,
      options: overrides?.options ?? null,
      client: api,
      now,
      http,
    })
    const model = result?.model ?? null
    return {
      raw: result,
      job: model
        ? {
          id: model.version,
          status: 'completed',
          created_at: model.created_at ?? null,
          finished_at: new Date().toISOString(),
          modelVersion: model.version,
          version: model.version,
          gate: model.gate ?? null,
          metrics: model.metrics ?? null,
          kind: 'unified',
          profiles: model.profiles ?? null,
          device: model.device ?? null,
        }
        : null,
    }
  }
  if (cfg.engine === 'mtf' || overrides?.mtf === true) {
    const result = await trainMtf({
      cfg,
      timeframe: overrides?.timeframe ?? null,
      horizonBars: overrides?.horizonBars ?? overrides?.horizon_bars ?? null,
      symbols: overrides?.symbols ?? null,
      historyBars: overrides?.historyBars ?? overrides?.history_bars ?? null,
      options: overrides?.options ?? null,
      client: makeClient(cfg, client),
      now,
      http,
    })
    const model = result?.model ?? null
    return {
      raw: result,
      job: model
        ? {
          id: model.version,
          status: 'completed',
          created_at: model.created_at ?? null,
          finished_at: new Date().toISOString(),
          modelVersion: model.version,
          version: model.version,
          gate: model.gate ?? null,
          metrics: model.metrics ?? null,
          timeframe: model.timeframe ?? cfg.timeframe,
          horizonBars: model.horizon_bars ?? cfg.horizonBars,
        }
        : null,
    }
  }
  if (cfg.engine === 'rules') {
    throw new Error('engine=rules 仅使用经典 D-01 规则策略，不训练/不调用模型；请切换 engine=yuanshi/mtf/ys，或显式传 unified/mtf 覆盖')
  }
  return startTrainingJob(makeClient(cfg, client), overrides)
}

export async function promoteYuanxiVersion({ config, version, reason, client } = {}) {
  const cfg = resolveYuanxiConfig(config)
  if (String(version ?? '').startsWith('ys-macro')) {
    throw new Error('YUANSHI-Macro 版本由训练室 deploy.json 管理（上线/下线/微调），不支持 promote；请在元始训练室操作')
  }
  if (String(version ?? '').startsWith('ys-unified-')) {
    const raw = await activateUnified({ version: String(version), client: makeClient(cfg, client), reason })
    return { raw, model: normalizeModel(raw?.model ?? null) }
  }
  if (String(version ?? '').startsWith('ys-mtf-')) {
    const raw = await activateMtf({ cfg, version: String(version), client: makeClient(cfg, client), reason })
    return { raw, model: normalizeModel(raw?.model ?? null) }
  }
  return promoteModelVersion(makeClient(cfg, client), version, reason)
}

export async function rejectYuanxiVersion({ config, version, reason, client } = {}) {
  const cfg = resolveYuanxiConfig(config)
  if (String(version ?? '').startsWith('ys-macro')) {
    throw new Error('YUANSHI-Macro 版本由训练室 deploy.json 管理（上线/下线/微调），不支持 reject；请在元始训练室操作')
  }
  if (String(version ?? '').startsWith('ys-unified-')) {
    throw new Error('YUANSHI-Unified 版本通过重新训练或 activate 回退管理，不支持 reject')
  }
  if (String(version ?? '').startsWith('ys-mtf-')) {
    throw new Error('YUANSHI-MTF 版本通过重新训练或 activate 回退管理，不支持 reject')
  }
  return rejectModelVersion(makeClient(cfg, client), version, reason)
}

export async function performYuanxiMaintenance({ config, now = Date.now(), client, collector, force = true } = {}) {
  const cfg = resolveYuanxiConfig(config)
  const result = await settleOutcomes({ cfg, now, client, collector, force })
  await syncServiceStatus(cfg, { client, force: true, now }).catch(() => {})
  return result
}

/** Read-only accessors used by routes/tests. */
export function yuanxiRuntimeInfo() {
  return {
    inFlight: Boolean(RUNTIME.inFlight),
    maintenance: Boolean(RUNTIME.maintenance),
    serviceAt: RUNTIME.service?.at ?? null,
    lastError: RUNTIME.lastError,
  }
}
