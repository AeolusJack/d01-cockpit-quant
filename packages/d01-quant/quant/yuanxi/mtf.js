/**
 * YUANSHI-MTF: multi-timeframe model scheduling for D-01.
 *
 * A profile is `(timeframe, horizonBars)`. Every `timeframe × horizonBars` the
 * platform waits `delaySec` after the close of the last bar, asks the external
 * service for one forecast per covered symbol, and lets the normal engine /
 * risk / execution path act on the result until `exit + graceSec`.
 *
 * This module only prepares validated signal objects; the engine remains the
 * only code that opens or closes a position.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stateDir } from '../paths.js'
import { convictionFromSize, HOUR_MS } from './protocol.js'
import {
  collectMtfLiveBars,
  collectMtfHistory,
  mtfTimeframeMs,
  mtfHorizonBars,
  mtfLatestEntryMs,
  normalizeMtfSymbols,
  MTF_DEFAULT_HISTORY,
  MTF_SYMBOLS,
  mtfContextsFor,
} from './mtf-collector.js'

const STATE_VERSION = 1
const REFRESH_RETRY_MS = 15_000
const MIN_LIVE_BARS = 48

function errorText(error, limit = 240) {
  return String(error?.message ?? error ?? 'unknown error').slice(0, limit)
}

function stateFile() {
  return join(stateDir(), 'yuanxi', 'mtf-state.json')
}

function emptyState() {
  return { version: STATE_VERSION, forecasts: {}, lastRefresh: null, lastTrain: null, updatedAt: null }
}

const RUNTIME = {
  loaded: false,
  state: emptyState(),
  inFlight: null,
  lastRefreshAttemptAt: 0,
  lastError: null,
}

function loadState() {
  if (RUNTIME.loaded) return RUNTIME.state
  RUNTIME.loaded = true
  try {
    const file = stateFile()
    if (!existsSync(file)) return RUNTIME.state
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object') {
      RUNTIME.state = { ...emptyState(), ...parsed, forecasts: parsed.forecasts && typeof parsed.forecasts === 'object' ? parsed.forecasts : {} }
    }
  } catch (error) {
    RUNTIME.lastError = `读取 MTF 本地缓存失败：${errorText(error)}`
    try {
      const file = stateFile()
      if (existsSync(file)) renameSync(file, `${file}.corrupt-${Date.now()}`)
    } catch { /* best effort */ }
  }
  return RUNTIME.state
}

function saveState() {
  RUNTIME.state.updatedAt = new Date().toISOString()
  try {
    const file = stateFile()
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, `${JSON.stringify(RUNTIME.state, null, 2)}\n`)
    renameSync(tmp, file)
  } catch (error) {
    RUNTIME.lastError = `写入 MTF 本地缓存失败：${errorText(error)}`
  }
}

export function resetMtfRuntimeForTests() {
  try {
    const file = stateFile()
    if (existsSync(file)) rmSync(file, { force: true })
  } catch { /* best effort */ }
  RUNTIME.loaded = false
  RUNTIME.state = emptyState()
  RUNTIME.inFlight = null
  RUNTIME.lastRefreshAttemptAt = 0
  RUNTIME.lastError = null
}

function mtfTargets(defs, symbols = null) {
  const wanted = symbols ? new Set(normalizeMtfSymbols(symbols)) : null
  const out = []
  const seen = new Set()
  for (const def of defs ?? []) {
    if (!def || def.kind === 'index' || def.market === 'cn') continue
    const symbol = String(def.symbol ?? def.key ?? '').toUpperCase()
    const match = /^([A-Z0-9]+)USDT$/.exec(symbol)
    if (!match || !MTF_SYMBOLS.includes(match[1])) continue
    if (wanted && !wanted.has(match[1])) continue
    const key = String(def.key ?? symbol)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ key, symbol: match[1], label: def.label ?? match[1], venue: 'binance' })
  }
  return out
}

function slotKey(key, entryMs) {
  return `${key}|${entryMs}`
}

function stateKey(cfg) {
  return `${cfg.timeframe}|${cfg.horizonBars}`
}

function pruneForecasts(now, cfg) {
  const tfMs = mtfTimeframeMs(cfg.timeframe)
  const keepFrom = now - Math.max(2 * tfMs * cfg.horizonBars, 2 * HOUR_MS)
  let changed = false
  for (const [id, row] of Object.entries(RUNTIME.state.forecasts)) {
    if (!row || Number(row.entryMs) < keepFrom) {
      delete RUNTIME.state.forecasts[id]
      changed = true
    }
  }
  return changed
}

function forecastsForKey(key, cfg) {
  return Object.values(RUNTIME.state.forecasts)
    .filter(row => row && row.key === key && row.timeframe === cfg.timeframe && Number(row.horizonBars) === cfg.horizonBars)
    .sort((a, b) => Number(a.entryMs) - Number(b.entryMs))
}

function latestUsableForecast(key, cfg, now) {
  const rows = forecastsForKey(key, cfg)
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]
    if (now >= Number(row.madeAt) && now < Number(row.validUntilMs)) return row
  }
  return null
}

function everSeen(key, cfg) {
  return forecastsForKey(key, cfg).length > 0
}

function signalFromRow(row) {
  const f = row?.forecast
  if (!f) return null
  const direction = ['long', 'short', 'flat'].includes(f.direction) ? f.direction : null
  if (!direction) return null
  const size = Number.isFinite(Number(f.size)) ? Math.max(-0.6, Math.min(0.6, Number(f.size))) : 0
  if (direction !== 'flat' && Math.abs(size) < 1e-12) {
    // A non-flat label with zero size is malformed; fail closed.
    return null
  }
  const conviction = direction === 'flat' ? 0 : convictionFromSize(size)
  const net = direction === 'long' ? conviction : direction === 'short' ? -conviction : 0
  return {
    forecast: f,
    direction,
    conviction,
    net,
    size: direction === 'flat' ? 0 : size,
    modelNet: Number(f.net),
    modelVersion: f.model_version ?? row.modelVersion ?? null,
    predictionId: f.prediction_id ?? `mtf_${row.entryMs}_${row.symbol}`,
    entryMs: Number(row.entryMs),
    validUntilMs: Number(row.validUntilMs),
    late: false,
  }
}

async function runMtfRefresh({ targets, cfg, entryMs, now, client, http }) {
  loadState()
  const tfMs = mtfTimeframeMs(cfg.timeframe)
  const span = tfMs * cfg.horizonBars
  const symbols = [...new Set(targets.map(t => t.symbol))]
  const errors = {}
  let saved = 0
  let modelVersion = null
  try {
    const collected = await collectMtfLiveBars({
      symbols,
      timeframe: cfg.timeframe,
      horizonBars: cfg.horizonBars,
      entryMs,
      nowMs: now,
      contexts: mtfContextsFor(cfg.timeframe),
      http,
    })
    Object.assign(errors, collected.errors ?? {})
    const payload = await client.mtfForecast({
      timeframe: cfg.timeframe,
      horizon_bars: cfg.horizonBars,
      bars: collected.bars,
      context_bars: collected.contextBars ?? {},
    })
    modelVersion = payload?.model_version ?? null
    const forecasts = payload?.forecasts ?? {}
    const skipped = payload?.skipped ?? {}
    for (const target of targets) {
      const f = forecasts[target.symbol]
      if (!f) {
        errors[target.key] = `未返回预测：${skipped[target.symbol] ?? 'missing'}`
        continue
      }
      const madeAt = Number(f.made_at)
      const entry = Number(f.entry_ms)
      if (!Number.isFinite(madeAt) || entry !== entryMs) {
        errors[target.key] = '模型返回的 entry_ms/made_at 与请求不一致'
        continue
      }
      const forecast = {
        ...f,
        entry_ms: entry,
        exit_ms: entry + span,
        made_at: madeAt,
        timeframe: cfg.timeframe,
        horizon_bars: cfg.horizonBars,
      }
      const validUntilMs = entry + span + cfg.graceMs
      RUNTIME.state.forecasts[slotKey(target.key, entry)] = {
        key: target.key,
        label: target.label,
        symbol: target.symbol,
        timeframe: cfg.timeframe,
        horizonBars: cfg.horizonBars,
        entryMs: entry,
        madeAt,
        validUntilMs,
        modelVersion: forecast.model_version ?? modelVersion,
        forecast,
        receivedAt: Date.now(),
      }
      saved += 1
    }
  } catch (error) {
    errors._refresh = errorText(error)
  }
  pruneForecasts(now, cfg)
  const report = {
    at: Date.now(),
    entryMs,
    timeframe: cfg.timeframe,
    horizonBars: cfg.horizonBars,
    ok: Object.keys(errors).filter(key => key !== '_refresh').length === 0 && saved > 0,
    saved,
    expected: targets.length,
    errors,
    modelVersion,
  }
  RUNTIME.state.lastRefresh = report
  RUNTIME.lastError = Object.keys(errors).length ? Object.values(errors)[0] : null
  saveState()
  return report
}

function launchRefresh(args) {
  if (RUNTIME.inFlight) return RUNTIME.inFlight
  RUNTIME.lastRefreshAttemptAt = Number.isFinite(Number(args.now)) ? Number(args.now) : Date.now()
  const run = runMtfRefresh(args)
  RUNTIME.inFlight = run
  run.finally(() => {
    if (RUNTIME.inFlight === run) RUNTIME.inFlight = null
  }).catch(() => {})
  return run
}

function publicMtfStatus({ cfg, defs, now, snapshot, client, activeVersion, models, mtfError, configView }) {
  loadState()
  const targets = mtfTargets(defs)
  const tfMs = mtfTimeframeMs(cfg.timeframe)
  const span = tfMs * cfg.horizonBars
  const gridEntry = Math.floor(now / span) * span
  const forecasts = targets.map(target => {
    const rows = forecastsForKey(target.key, cfg)
    const usable = latestUsableForecast(target.key, cfg, now)
    const row = usable ?? rows.at(-1) ?? null
    const base = {
      key: target.key,
      label: target.label,
      venue: 'binance',
      symbol: target.symbol,
      modelVersion: row?.modelVersion ?? null,
      predictionId: row?.forecast?.prediction_id ?? null,
      entryMs: row?.entryMs ?? null,
      validUntilMs: row?.validUntilMs ?? null,
      madeAt: row?.madeAt ?? null,
      ageMin: row ? Number(((now - Number(row.madeAt)) / 60000).toFixed(1)) : null,
      late: false,
      direction: row?.forecast?.direction ?? 'flat',
      size: row?.forecast?.size ?? null,
      net: row?.forecast?.net ?? null,
      up: row?.forecast?.up ?? null,
      down: row?.forecast?.down ?? null,
      conviction: row?.forecast?.direction === 'flat' ? 0 : (row ? convictionFromSize(row.forecast?.size) : null),
      valid: Boolean(usable),
      upcoming: false,
      reason: 'no_forecast',
    }
    if (!row) return base
    if (usable) return { ...base, valid: true, reason: null }
    if (now < Number(row.madeAt)) return { ...base, upcoming: true, valid: false, reason: 'not_ready' }
    if (now >= Number(row.validUntilMs)) return { ...base, valid: false, reason: 'expired' }
    return { ...base, valid: false, reason: 'invalid' }
  })
  const serviceOk = Boolean(snapshot?.ok) && !mtfError
  const validCount = forecasts.filter(f => f.valid === true).length
  const autoFallback = cfg.autoFallback !== false
  const fallbackEngine = cfg.fallbackEngine === 'flat' ? 'flat' : 'rules'
  // Status-time fallback decision: only a healthy service with an active model
  // AND at least one valid forecast counts as "model is driving". A CPU-only
  // service is healthy (device='cpu', cudaAvailable=false) and never falls back.
  let fallback
  if (serviceOk && activeVersion && validCount > 0) {
    fallback = { active: false, from: cfg.engine ?? 'mtf', to: fallbackEngine, reason: null }
  } else {
    const reason = !serviceOk ? 'service_unavailable' : !activeVersion ? 'no_active_model' : 'no_valid_forecast'
    fallback = autoFallback
      ? { active: true, from: cfg.engine ?? 'mtf', to: fallbackEngine, reason }
      : { active: false, from: cfg.engine ?? 'mtf', to: fallbackEngine, reason, wouldFallback: true }
  }
  return {
    ok: true,
    at: now,
    engine: cfg.engine ?? 'mtf',
    config: configView,
    service: {
      ok: serviceOk,
      error: snapshot?.ok ? (mtfError ?? null) : (snapshot?.errors?.[0]?.error ?? 'YUANSHI 服务不可用'),
      activeVersion: activeVersion ?? null,
      autoTrain: null,
      autoPromote: null,
      device: snapshot?.health?.device ?? null,
      cudaAvailable: snapshot?.health?.cuda_available ?? null,
      gpuName: snapshot?.health?.gpu_name ?? null,
      torchVersion: snapshot?.health?.torch_version ?? null,
      torchCudaVersion: snapshot?.health?.torch_cuda_version ?? null,
      version: snapshot?.health?.version ?? null,
      nowMs: Number(snapshot?.health?.now_ms ?? snapshot?.at ?? now),
      datasets: snapshot?.dataset ?? null,
      errors: [...(snapshot?.errors ?? []), ...(mtfError ? [{ block: 'mtf_models', error: mtfError }] : [])],
    },
    coverage: { venue: 'binance', keys: targets.map(t => t.key), covered: targets.map(t => ({ key: t.key, symbol: t.symbol, venue: 'binance' })) },
    forecasts,
    models: models ?? [],
    jobs: [],
    dataset: snapshot?.dataset ?? null,
    prewindow: {
      entryMs: gridEntry,
      readyAt: gridEntry + cfg.delayMs,
      nextEntryMs: gridEntry + span,
      startsAt: gridEntry + span + cfg.delayMs,
      open: now >= gridEntry + cfg.delayMs,
      inFlight: Boolean(RUNTIME.inFlight),
    },
    lastRefresh: RUNTIME.state.lastRefresh,
    lastOutcomeCheck: null,
    lastError: RUNTIME.lastError,
    fallback,
  }
}

/**
 * Called by provider.prepareYuanxi for engine=mtf. Never throws; returns the same
 * `{enabled, mode, venue, covered, signals, staleKeys, neverSeen, status}` shape
 * as the 8h bridge.
 */
export async function prepareMtf({ cfg, defs = [], now = Date.now(), awaitRefresh = false, client, http } = {}) {
  loadState()
  try {
    const targets = mtfTargets(defs)
    const tfMs = mtfTimeframeMs(cfg.timeframe)
    const span = tfMs * cfg.horizonBars
    const entryMs = Math.floor(now / span) * span
    const readyAt = entryMs + cfg.delayMs
    const covered = new Set(targets.map(t => t.key))
    const allStored = targets.length > 0 && targets.every(t => Boolean(RUNTIME.state.forecasts[slotKey(t.key, entryMs)]))
    // The service requires the requested entry to still be the latest grid
    // boundary at the time it receives the request. Do not start a fetch that
    // would cross the next boundary; the next tick will use the new entry.
    const msToNextEntry = entryMs + span - now
    if (now >= readyAt && msToNextEntry > 3000 && targets.length && !allStored && !RUNTIME.inFlight && now - RUNTIME.lastRefreshAttemptAt > REFRESH_RETRY_MS) {
      launchRefresh({ targets, cfg, entryMs, now, client, http })
    }
    if (awaitRefresh && RUNTIME.inFlight) {
      try { await RUNTIME.inFlight } catch { /* recorded in lastRefresh */ }
    }
    const signals = new Map()
    const staleKeys = []
    const neverSeen = new Set()
    for (const target of targets) {
      const row = latestUsableForecast(target.key, cfg, now)
      const signal = row ? signalFromRow(row) : null
      if (signal) signals.set(target.key, signal)
      else {
        staleKeys.push(target.key)
        if (!everSeen(target.key, cfg)) neverSeen.add(target.key)
      }
    }
    return {
      enabled: true,
      mode: cfg.mode,
      venue: 'binance',
      covered,
      signals,
      staleKeys,
      neverSeen,
      status: {
        enabled: true,
        engine: cfg.engine ?? 'mtf',
        timeframe: cfg.timeframe,
        horizonBars: cfg.horizonBars,
        activeVersion: null,
        lastError: RUNTIME.lastError,
        lastRefresh: RUNTIME.state.lastRefresh,
        nextEntryMs: entryMs + span,
        readyAt,
        inFlight: Boolean(RUNTIME.inFlight),
        stalePolicy: cfg.stalePolicy,
      },
    }
  } catch (error) {
    RUNTIME.lastError = `YUANSHI-MTF 异常：${errorText(error)}`
    return {
      enabled: true,
      mode: cfg.mode,
      venue: 'binance',
      covered: new Set(),
      signals: new Map(),
      staleKeys: [],
      neverSeen: new Set(),
      error: RUNTIME.lastError,
      status: { enabled: true, engine: cfg.engine ?? 'mtf', service: false, lastError: RUNTIME.lastError },
    }
  }
}

/** Manual refresh for the latest entry boundary that is at least 1.5s old. */
export async function manualMtfRefresh({ cfg, defs = [], now = Date.now(), client, http } = {}) {
  loadState()
  const targets = mtfTargets(defs)
  if (!targets.length) return { ok: false, code: 'no_targets', error: '当前标的池没有 YUANSHI-MTF 支持的加密永续（BTC/ETH/SOL/BNB）' }
  const tfMs = mtfTimeframeMs(cfg.timeframe)
  const span = tfMs * cfg.horizonBars
  const entryMs = Math.floor((now - 1500) / span) * span
  if (RUNTIME.inFlight) {
    try { await RUNTIME.inFlight } catch { /* ignore */ }
  }
  const run = runMtfRefresh({ targets, cfg, entryMs, now, client, http })
  RUNTIME.inFlight = run
  RUNTIME.lastRefreshAttemptAt = now
  try {
    const report = await run
    return { ...report, ok: report.ok && report.saved > 0, entryMs, nextEntryMs: entryMs + span }
  } catch (error) {
    RUNTIME.lastError = `MTF 手工刷新失败：${errorText(error)}`
    return { ok: false, code: 'refresh_failed', error: RUNTIME.lastError, entryMs }
  } finally {
    if (RUNTIME.inFlight === run) RUNTIME.inFlight = null
  }
}

export async function mtfStatusView({ cfg, defs = [], now = Date.now(), snapshot, client, configView } = {}) {
  loadState()
  let payload = null
  let mtfError = null
  if (client) {
    try {
      payload = await client.mtfModels()
    } catch (error) {
      mtfError = errorText(error)
    }
  } else {
    mtfError = '缺少模型服务客户端'
  }
  const key = stateKey(cfg)
  const activeMap = payload?.active && typeof payload.active === 'object' ? payload.active : {}
  const activeVersion = activeMap[key] ?? null
  const requestedTf = cfg.timeframe
  const requestedH = cfg.horizonBars
  const models = (Array.isArray(payload?.versions) ? payload.versions : [])
    .filter(row => {
      if (!row) return false
      // Unified models cover every timeframe/horizon with one set of weights;
      // keep the version visible when it has an entry for the selected profile.
      if (row.kind === 'unified' || row.profiles) return Boolean(row.profiles?.[`${requestedTf}|${requestedH}`])
      return row.timeframe === requestedTf && Number(row.horizon_bars) === requestedH
    })
    .map(row => {
      const profile = row.profiles?.[`${requestedTf}|${requestedH}`]
      const gatePassed = row.kind === 'unified' || row.profiles
        ? profile?.gate?.passed === true
        : row.gate?.passed === true
      const status = row.version === activeVersion ? 'active' : gatePassed ? (row.status === 'rejected' ? 'rejected' : 'archived') : 'rejected'
      return {
        ...row,
        status,
        created_at: row.created_at ?? null,
        parent: row.parent ?? null,
        gatePassed,
        promotable: status === 'archived' && gatePassed,
      }
    })
  return publicMtfStatus({ cfg, defs, now, snapshot, client, activeVersion, models, mtfError, configView })
}

/** Record a training result in the shared MTF/unified state file. */
export function recordMtfLastTrain(entry) {
  loadState()
  RUNTIME.state.lastTrain = entry
  saveState()
}

/**
 * Fetch history from Binance and ask the service to train a (timeframe, H)
 * model. A passing model becomes active for that profile immediately; a rejected
 * one is stored but leaves any previous active model untouched.
 */
export async function trainMtf({
  cfg,
  timeframe = null,
  horizonBars = null,
  symbols = null,
  historyBars = null,
  client,
  now = Date.now(),
  http,
  options = null,
} = {}) {
  loadState()
  const tf = timeframe || cfg.timeframe
  const H = mtfHorizonBars(horizonBars == null ? cfg.horizonBars : horizonBars)
  const bases = normalizeMtfSymbols(symbols == null || symbols === '' ? MTF_SYMBOLS : symbols)
  const count = Math.max(120, Math.min(10000, Math.round(Number(historyBars) || MTF_DEFAULT_HISTORY[tf] || 1500)))
  const contexts = mtfContextsFor(tf)
  const history = await collectMtfHistory({ symbols: bases, timeframe: tf, horizonBars: H, count, nowMs: now, contexts, http })
  const body = { timeframe: tf, horizon_bars: H, bars: history.bars, contexts, context_bars: history.contextBars ?? {} }
  if (options && typeof options === 'object' && Object.keys(options).length) body.options = options
  const result = await client.mtfTrain(body)
  const model = result?.model ?? null
  if (!model) throw new Error('模型服务未返回训练后的模型信息')
  recordMtfLastTrain({
    at: Date.now(),
    timeframe: tf,
    horizonBars: H,
    version: model.version ?? null,
    status: model.status ?? null,
    gate: model.gate ?? null,
    metrics: model.metrics ?? null,
    counts: history.counts,
    contextCounts: history.contextCounts ?? {},
    contexts,
    errors: history.errors,
  })
  return { ...result, dataErrors: history.errors, counts: history.counts, contextCounts: history.contextCounts ?? {}, contexts, timeframe: tf, horizonBars: H }
}

export async function activateMtf({ cfg, version, client, reason } = {}) {
  if (!version) throw new Error('缺少要激活的 MTF 版本')
  const result = await client.mtfActivate(version, reason ?? 'activated from D-01')
  return result
}
