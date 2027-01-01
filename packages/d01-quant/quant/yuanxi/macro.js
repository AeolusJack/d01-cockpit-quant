/**
 * YUANSHI-Macro main-engine adapter (engine='macro').
 *
 * The 7-day macro training room (tools/yuanshi_macro/live.py) runs a separate
 * research loop and writes its live predictions to
 *   <stateDir>/yuanxi/macro/live/forecasts.jsonl   (source='live' | 'warmup')
 * plus deploy.json, live/status.json, report.json and models/*.pt.
 *
 * This module is the read-only bridge that lets D-01's MAIN paper/live engine
 * trade the deployed macro model (`ys-macro-*` / `ys-macro-ft-*`) at the UTC
 * 4h/8h/12h/24h boundaries:
 *   - ONLY `source==='live'` rows are eligible; warmup rows (historical replay)
 *     are never used for main trading.
 *   - a live row is eligible only when `deploy.active===true`, its profile
 *     matches `${cfg.timeframe}|${cfg.horizonBars}`, its `entryMs` is exactly
 *     `slotStart - 1` (live.py uses Binance close_time = boundary - 1ms), it
 *     was generated (`ts`) by now, it has not expired (+ cfg.graceMs), and it
 *     is high-confidence: `highConf===true` AND `confidence >= deploy.threshold`.
 *   - low-confidence / missing / expired rows produce NO signal (the covered
 *     symbols stay in `staleKeys`; D-01's stalePolicy decides flatten/hold).
 *   - `covered` = `deploy.symbols` (or `deploy.universe`) ∩ D-01 defs. A
 *     full-market deploy lists the OKX USDT perps it was trained on
 *     (RKLBUSDT, ORCLUSDT, SOXLUSDT, XAUUSDT, …); an old 4-coin deploy without
 *     a list falls back to MTF_SYMBOLS (BTC/ETH/SOL/BNB). Non-covered symbols
 *     keep the classic D-01 combiner.
 *
 * It never writes macro files and never talks to the model service; the macro
 * loop owns all of them. `models` / `macroModels` are display-only version
 * records (kind='macro'); promote/reject/rollback stay with the training room.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { stateDir } from '../paths.js'
import { convictionFromSize } from './protocol.js'
import { mtfTimeframeMs, MTF_SYMBOLS } from './mtf-collector.js'
import { normalizeBase, macroDeployBases } from './market.js'

const BASE_PROFILES = Object.freeze(['4h', '8h', '12h', '24h'])
// Legacy macro deploy files carried no symbol list: they covered exactly the
// four MTF crypto majors. New full-market deploy files write `symbols` (or
// `universe`); only when neither is present/usable do we fall back to this.
const LEGACY_MACRO_BASES = Object.freeze([...MTF_SYMBOLS])
// Base length 1 is allowed: the real OKX fullmarket universe contains `OUSDT`
// (base `O`, the 172nd symbol). `normalizeBase` already accepts 1..24; keep this
// regex in sync so OUSDT is a covered target (with uncoveredPolicy=classic it
// would otherwise silently be traded by classic instead of the model/flat).
const TARGET_SYMBOL_RE = /^([A-Z0-9]{1,24})USDT$/
const MAX_MEANINGFUL_ABS_SIZE = 0.6

// Module-level cache of the parsed live forecast rows; keyed by file mtime+size
// so status (every 15s) and tick (60s) do not re-read/re-parse a ~300KB+ file
// when nothing changed. A half-written/truncated JSON line disables caching for
// that read so the next call re-reads.
const RUNTIME = {
  forecasts: { file: null, mtimeMs: 0, size: 0, rows: null },
  lastError: null,
}

/** Test hook: forget the parsed-forecast cache. */
export function resetMacroRuntimeForTests() {
  RUNTIME.forecasts = { file: null, mtimeMs: 0, size: 0, rows: null }
  RUNTIME.lastError = null
}

/** Read-only macro state paths (D-01 stateDir() + yuanxi/macro). */
export function macroPaths() {
  const macroDir = join(stateDir(), 'yuanxi', 'macro')
  const liveDir = join(macroDir, 'live')
  return {
    macroDir,
    deploy: join(macroDir, 'deploy.json'),
    report: join(macroDir, 'report.json'),
    evolution: join(macroDir, 'evolution.json'),
    modelsDir: join(macroDir, 'models'),
    liveDir,
    forecasts: join(liveDir, 'forecasts.jsonl'),
    liveStatus: join(liveDir, 'status.json'),
    liveRun: join(liveDir, 'run.json'),
    liveLedger: join(liveDir, 'ledger.json'),
  }
}

function readJsonSafe(file) {
  try {
    if (!existsSync(file)) return { value: null, error: null }
    const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    if (!text.trim()) return { value: null, error: null }
    const value = JSON.parse(text)
    return { value: value && typeof value === 'object' ? value : null, error: null }
  } catch (error) {
    return { value: null, error: String(error?.message ?? error).slice(0, 180) }
  }
}

const readDeploy = paths => readJsonSafe(paths.deploy).value
const readLiveStatus = paths => readJsonSafe(paths.liveStatus).value
const readReport = paths => readJsonSafe(paths.report).value

/** Parse live/forecasts.jsonl; returns {rows, error}. Missing file -> empty rows. */
function loadForecastRows(paths) {
  let stat = null
  try {
    stat = statSync(paths.forecasts)
  } catch {
    return { rows: [], error: null }
  }
  const cached = RUNTIME.forecasts
  if (cached.rows && cached.file === paths.forecasts && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return { rows: cached.rows, error: null }
  }
  try {
    const text = readFileSync(paths.forecasts, 'utf8').replace(/^\uFEFF/, '')
    const rows = []
    let incomplete = false
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const row = JSON.parse(trimmed)
        if (row && typeof row === 'object') rows.push(row)
      } catch {
        // A line still being appended: skip it and do not cache this read.
        incomplete = true
      }
    }
    if (!incomplete) RUNTIME.forecasts = { file: paths.forecasts, mtimeMs: stat.mtimeMs, size: stat.size, rows }
    return { rows, error: null }
  } catch (error) {
    return { rows: [], error: `cannot read live/forecasts.jsonl: ${String(error?.message ?? error).slice(0, 160)}` }
  }
}

function normalizeProfiles(profiles) {
  const raw = Array.isArray(profiles) ? profiles : []
  const list = raw
    .map(item => String(item ?? '').split('|')[0].trim())
    .filter(tf => tf && MTF_TIMEFRAMES_SAFE.includes(tf))
  const unique = [...new Set(list)]
  return unique.length ? unique : [...BASE_PROFILES]
}

const MTF_TIMEFRAMES_SAFE = Object.freeze(['3m', '5m', '15m', '1h', '4h', '8h', '12h', '24h'])

// `macroDeployBases` lives in ./market.js (shared with the paper-start control
// script) and is re-exported here for the macro tests/consumers.
export { macroDeployBases }

/**
 * Covered D-01 instruments for the deployed macro model: `deploy.symbols`
 * (or `deploy.universe`) intersected with the D-01 defs that are about to be
 * traded. Old deploys without a list keep the original BTC/ETH/SOL/BNB
 * coverage; any `*USDT` base is allowed (RKLBUSDT, ORCLUSDT, SOXLUSDT, XAUUSDT…).
 *
 * `macroTargets(defs)` reads `<stateDir>/yuanxi/macro/deploy.json` itself;
 * callers that already read the deploy (evaluateMacro) pass `{ deploy }` to
 * avoid a second file read. An explicit array is accepted as the symbol list.
 */
export function macroTargets(defs = [], options = {}) {
  let deploy
  if (Array.isArray(options)) deploy = { symbols: options }
  else if (options && typeof options === 'object' && 'deploy' in options) deploy = options.deploy
  else if (options && typeof options === 'object' && ('symbols' in options || 'universe' in options)) deploy = options
  else {
    try { deploy = readDeploy(macroPaths()) } catch { deploy = null }
  }
  const configured = macroDeployBases(deploy)
  const allowed = new Set(configured ?? LEGACY_MACRO_BASES)
  const out = []
  const seen = new Set()
  const seenBases = new Set()
  for (const def of defs ?? []) {
    if (!def || def.kind === 'index' || def.market === 'cn') continue
    const symbol = String(def.symbol ?? def.key ?? '').toUpperCase()
    const match = TARGET_SYMBOL_RE.exec(symbol)
    if (!match || !allowed.has(match[1])) continue
    const key = String(def.key ?? symbol)
    const base = match[1]
    // One base -> one model target/predictionId. Duplicate defs for the same
    // base would otherwise produce two identical `macro_<tf>_<slot>_<base>`
    // prediction ids.
    if (seen.has(key) || seenBases.has(base)) continue
    seen.add(key)
    seenBases.add(base)
    out.push({ key, symbol: base, label: def.label ?? base, venue: 'binance' })
  }
  // Liquidity-first ordering (user request: do not list symbols alphabetically).
  // `universe.json` is produced by the full-market collector and sorted by
  // 24h quote volume; it also carries `volume24hUsd` for every symbol. The old
  // 4-coin macro deploy has no fullmarket universe — keep its legacy order.
  try {
    const liq = liquidityMap(deploy)
    if (liq.size) {
      for (const row of out) {
        const v = liq.get(row.key)
        if (Number.isFinite(v)) row.liquidityUsd = v
      }
      out.sort((a, b) => {
        const av = Number.isFinite(a.liquidityUsd) ? a.liquidityUsd : -1
        const bv = Number.isFinite(b.liquidityUsd) ? b.liquidityUsd : -1
        return bv - av
      })
      out.forEach((row, index) => { row.liquidityRank = index + 1 })
    }
  } catch { /* liquidity metadata is best effort; never block trading on it */ }
  return out
}

/** Read {symbol -> volume24hUsd} from the full-market universe (best effort). */
function liquidityMap(deploy) {
  const map = new Map()
  const candidates = [
    process.env.D01_FULLMARKET_LIVE_DIR,
    deploy?.dataDir,
    'C:\\deepseek-harness\\fullmarket-live-data',
    join(homedir(), 'deepseek-harness', 'fullmarket-live-data'),
  ].map(value => String(value ?? '').trim()).filter(Boolean)
  for (const dir of candidates) {
    try {
      const file = join(dir, 'universe.json')
      if (!existsSync(file)) continue
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      const rows = Array.isArray(raw?.symbols) ? raw.symbols : Array.isArray(raw) ? raw : []
      for (const row of rows) {
        const key = String(row?.key ?? row?.symbol ?? '').toUpperCase()
        const v = Number(row?.volume24hUsd)
        if (key && Number.isFinite(v) && v > 0) map.set(key, v)
      }
      if (map.size) break
    } catch { /* try next candidate */ }
  }
  return map
}

function errorMessage(code, { tf, H, profileKey, profiles } = {}) {
  switch (code) {
    case 'macro_not_deployed': return '元始宏观模型尚未部署（deploy.json 缺失）；请先在训练室上线部署模型'
    case 'macro_inactive': return '元始宏观模型已下线（deploy.active=false）；请先在训练室重新上线'
    case 'macro_horizon_unsupported': return `engine=macro 仅支持 horizonBars=1（当前 ${H}）；live loop 只产出 |1 预测`
    case 'macro_profile_not_deployed': return `当前周期 ${profileKey ?? tf} 不在部署 profiles（${(profiles ?? []).join('/')}）中；请改用已部署周期或重新部署`
    case 'macro_forecasts_unreadable': return '元始宏观 live/forecasts.jsonl 不可读；本轮无信号'
    default: return null
  }
}

/**
 * Core slot evaluation shared by prepareMacro() and macroStatusView().
 * Pure read-only; no writes, no service calls.
 */
function evaluateMacro({ cfg = {}, defs = [], now = Date.now() } = {}) {
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const paths = macroPaths()
  // Read the deploy before targets: deploy.symbols is what makes a symbol a
  // covered target for the full-market model (old deploys -> 4 MTF bases).
  const deploy = readDeploy(paths)
  const targets = macroTargets(defs, { deploy })
  const targetByBase = new Map(targets.map(t => [t.symbol, t]))
  const covered = new Set(targets.map(t => t.key))
  const tf = String(cfg?.timeframe ?? '12h')
  const H = Number.isFinite(Number(cfg?.horizonBars)) ? Math.max(1, Math.round(Number(cfg.horizonBars))) : 1
  const graceMs = Number.isFinite(Number(cfg?.graceMs)) ? Math.max(0, Number(cfg.graceMs)) : 0
  const profileKey = `${tf}|${H}`
  let tfMs = null
  try { tfMs = mtfTimeframeMs(tf) } catch { tfMs = null }
  const span = tfMs !== null ? tfMs * H : null
  const slot = span !== null ? Math.floor(nowMs / span) * span : null

  const liveStatus = readLiveStatus(paths)
  const report = readReport(paths)
  const profiles = normalizeProfiles(deploy?.profiles)
  const thresholdRaw = Number(deploy?.threshold)
  const threshold = Number.isFinite(thresholdRaw) ? thresholdRaw : 0.05

  let errorCode = null
  let rowsError = null
  const signals = new Map()
  const details = new Map()
  // Per-target non-signal reason for the status view ('' / unset => signal or deploy-level error).
  const reasons = new Map()
  // Per-target non-signal analysis (best low-confidence row) — declared in the
  // outer scope because evaluateMacro returns it for macroStatusView.
  const analysis = new Map()
  let liveRowCount = 0
  let slotLiveRows = 0

  if (tfMs === null) errorCode = 'macro_profile_not_deployed'
  else if (!deploy) errorCode = 'macro_not_deployed'
  else if (deploy.active !== true) errorCode = 'macro_inactive'
  else if (H !== 1) errorCode = 'macro_horizon_unsupported'
  else if (!profiles.includes(tf)) errorCode = 'macro_profile_not_deployed'

  if (errorCode === null) {
    const loaded = loadForecastRows(paths)
    rowsError = loaded.error
    if (rowsError) errorCode = 'macro_forecasts_unreadable'
    else {
      // Pick the newest eligible live row per base symbol. Only live rows of the
      // CURRENTLY DEPLOYED version are eligible: rows generated for an older
      // version earlier in this slot are never reused after a manual deploy /
      // rollback (reason version_mismatch until the next live boundary).
      // Warmup rows, other profiles, other slots, low-confidence rows and
      // not-yet-made/expired rows are skipped here and never become signals.
      const best = new Map()
      const analysisFor = key => {
        if (!analysis.has(key)) analysis.set(key, { matchingRows: 0, lowConf: false, awaiting: false, expired: false, mismatchRows: 0, best: null })
        return analysis.get(key)
      }
      const expectedVersion = String(deploy.version ?? '')
      for (const row of loaded.rows) {
        if (!row || row.source !== 'live') continue
        liveRowCount += 1
        // Forecast rows carry the asset as a key (`RKLBUSDT`), a base (`RKLB`)
        // or an OKX instId (`RKLB-USDT-SWAP`); map all of them to the same
        // target. Rows for symbols outside deploy.symbols are ignored.
        const rawSymbol = String(row.symbol ?? row.base ?? row.key ?? row.asset ?? '').toUpperCase()
        const base = normalizeBase(rawSymbol)
        const target = base ? targetByBase.get(base) : null
        if (!target) continue
        const rowProfile = String(row.profile ?? '')
        if (!(rowProfile === profileKey || rowProfile === tf)) continue
        const entryMs = Number(row.entryMs)
        if (!Number.isFinite(entryMs)) continue
        const tsMs = Date.parse(String(row.ts ?? ''))
        if (!Number.isFinite(tsMs)) continue
        // 1.0.109: reject stale/late forecasts. A loop restarted mid-slot used
        // to emit forecasts 2-8h after entry; D-01 accepted them as the current
        // slot. On-time rows are created at boundary+grace (within seconds); we
        // allow at most lateGraceMs (default 15 min) lateness.
        const lateGraceMs = Number.isFinite(Number(cfg?.lateGraceMs)) ? Math.max(0, Number(cfg.lateGraceMs)) : 15 * 60000
        if (tsMs > entryMs + lateGraceMs) { analysisFor(target.key).late = true; continue }
        if (entryMs === slot - 1) slotLiveRows += 1
        if (entryMs !== slot - 1) continue
        const info = analysisFor(target.key)
        const rowVersion = String(row.version ?? row.modelVersion ?? '')
        if (rowVersion !== expectedVersion) { info.mismatchRows += 1; continue }
        info.matchingRows += 1
        if (nowMs < tsMs) { info.awaiting = true; continue }
        let validUntilMs = Number(row.validUntilMs)
        if (!Number.isFinite(validUntilMs)) validUntilMs = slot + span
        if (!(nowMs < validUntilMs + graceMs)) { info.expired = true; continue }
        const confidence = Number(row.confidence)
        const prob = Number(row.prob)
        let direction = row.direction === 'long' || row.direction === 'short'
          ? row.direction
          : (Number.isFinite(prob) ? (prob > 0.5 ? 'long' : prob < 0.5 ? 'short' : 'flat') : 'flat')
        const qualified = row.highConf === true && Number.isFinite(confidence) && confidence >= threshold - 1e-9
          && Number.isFinite(prob) && (direction === 'long' || direction === 'short')
        // Remember the strongest non-qualified row for the status/trace view so a
        // low-confidence slot can be explained (`low_confidence`, confidence vs
        // threshold, raw trinary probUp/probDown/probFlat) instead of a generic
        // "model_unavailable / no_valid_forecast".  Display-only; no signal.
        {
          const candidateLow = {
            confidence: Number.isFinite(confidence) ? confidence : null,
            prob: Number.isFinite(prob) ? prob : null,
            probUp: Number.isFinite(Number(row.probUp)) ? Number(row.probUp) : null,
            probDown: Number.isFinite(Number(row.probDown)) ? Number(row.probDown) : null,
            probFlat: Number.isFinite(Number(row.probFlat)) ? Number(row.probFlat) : null,
            netPred: Number.isFinite(Number(row.netPred)) ? Number(row.netPred) : null,
            direction,
            highConf: row.highConf === true,
            threshold,
            tsMs,
          }
          if (!info.best || (candidateLow.confidence ?? -1) > (info.best.confidence ?? -1)) info.best = candidateLow
        }
        if (!qualified) { info.lowConf = true; continue }
        const version = rowVersion
        const candidate = {
          base, tsMs, entryMs, validUntilMs, confidence, prob, direction, version,
          highConf: true, raw: row,
        }
        // targets are deduped by base, so key and base are 1:1; keying by the
        // D-01 key keeps the lookup explicit for multi-market pools.
        const previous = best.get(target.key)
        if (!previous || tsMs > previous.tsMs || (tsMs === previous.tsMs && confidence >= previous.confidence)) best.set(target.key, candidate)
      }

      for (const target of targets) {
        const c = best.get(target.key)
        if (!c) continue
        const sign = c.direction === 'long' ? 1 : -1
        // size: 0.30 (barely high-conf) .. 0.60 (confidence 0.50). Model risk
        // bias + D-01 risk kernel still apply downstream.
        const absSize = Math.min(MAX_MEANINGFUL_ABS_SIZE, Math.max(0.3, 0.3 + 0.6 * c.confidence))
        const size = sign * absSize
        const conviction = convictionFromSize(size)
        const net = sign * conviction
        const modelNet = sign * (2 * c.confidence)
        const predictionId = `macro_${tf}_${slot}_${c.base}`
        const validUntilMs = slot + span + graceMs
        const forecast = {
          schema: 'yuanshi.forecast.v1',
          prediction_id: predictionId,
          model_version: c.version,
          entry_ms: slot,
          exit_ms: slot + span,
          made_at: c.tsMs,
          late: false,
          venue: 'binance',
          symbol: c.base,
          direction: c.direction,
          size,
          net,
          up: c.prob,
          down: 1 - c.prob,
          confidence: c.confidence,
          prob: c.prob,
          highConf: true,
          threshold,
          threshold_used: Number.isFinite(Number(c.raw.thresholdUsed)) ? Number(c.raw.thresholdUsed) : threshold,
          timeframe: tf,
          horizon_bars: H,
          source: 'macro_live',
        }
        const signal = {
          forecast,
          direction: c.direction,
          conviction,
          net,
          size,
          modelNet,
          modelVersion: c.version,
          predictionId,
          entryMs: slot,
          validUntilMs,
          late: false,
          confidence: c.confidence,
          profile: profileKey,
          source: 'macro_live',
        }
        signals.set(target.key, signal)
        details.set(target.key, { ...c, signal, predictionId, validUntilMs })
      }

      // Reasons for targets without a tradable signal (UI maps these to grey
      // "waiting for live" / "low confidence" states, never red errors):
      //   version_mismatch  live rows exist for this slot/profile but were made
      //                     by a different model version (e.g. just after a
      //                     manual deploy/rollback; effective next live boundary)
      //   low_confidence    a current-version row exists but highConf!==true or
      //                     confidence < deploy.threshold
      //   awaiting_live     current-version row exists but now < its ts
      //   expired           current-version row exists but now >= validUntil+grace
      //   no_forecast       no live row at all for this slot/profile/symbol
      for (const target of targets) {
        if (signals.has(target.key)) { reasons.set(target.key, null); continue }
        const info = analysis.get(target.key)
        let reason = 'no_forecast'
        if (info) {
          if (info.matchingRows > 0) {
            if (info.lowConf) reason = 'low_confidence'
            else if (info.awaiting) reason = 'awaiting_live'
            else if (info.expired) reason = 'expired'
            else reason = 'low_confidence'
          } else if (info.mismatchRows > 0) reason = 'version_mismatch'
        }
        reasons.set(target.key, reason)
      }
    }
  }
  if (errorCode !== null) {
    // Deploy-level reasons for every covered target.
    let reason = 'no_forecast'
    if (errorCode === 'macro_not_deployed' || errorCode === 'macro_inactive') reason = 'deploy_inactive'
    else if (errorCode === 'macro_horizon_unsupported' || errorCode === 'macro_profile_not_deployed') reason = 'unsupported'
    for (const target of targets) reasons.set(target.key, reason)
  }

  const staleKeys = targets.filter(t => !signals.has(t.key)).map(t => t.key)
  const error = errorCode ? errorMessage(errorCode, { tf, H, profileKey, profiles }) : null
  const status = {
    enabled: true,
    engine: 'macro',
    activeVersion: deploy?.version ?? null,
    deployed: Boolean(deploy && deploy.active === true),
    loopRunning: Boolean(liveStatus?.running),
    liveState: liveStatus?.state ?? null,
    timeframe: tf,
    horizonBars: H,
    profile: profileKey,
    slot,
    nextEntryMs: slot !== null ? slot + span : null,
    readyAt: slot !== null ? slot + graceMs : null,
    threshold,
    profiles,
    liveForecasts: liveRowCount,
    slotLiveForecasts: slotLiveRows,
    stalePolicy: cfg?.stalePolicy ?? null,
    lastError: error ?? rowsError ?? null,
  }
  if (rowsError && !errorCode) status.lastError = rowsError
  if (errorCode) status.errorCode = errorCode

  return {
    nowMs, targets, covered, deploy, liveStatus, report, profiles, threshold, tf, H, tfMs, span, slot, graceMs,
    profileKey, signals, details, reasons, staleKeys, error, errorCode, rowsError, status, paths, analysis,
  }
}

/**
 * Prepare macro signals for the main engine. Shape matches provider.prepareYuanxi:
 * `{enabled, mode, engine:'macro', venue:'binance', covered, signals, staleKeys,
 *   neverSeen, status, error?}`.
 *
 * No signal (not deployed / inactive / wrong profile or horizon / low
 * confidence / before `ts` / expired / no live row) => signals empty, all
 * targets in staleKeys; covered still contains every target from
 * `deploy.symbols` (old deploys: the 4 MTF crypto majors) so the provider's
 * applySignalFallback + stalePolicy decide what happens. Non-covered symbols
 * never enter `covered` and keep the classic D-01 combiner.
 */
export function prepareMacro({ cfg = {}, defs = [], now = Date.now() } = {}) {
  try {
    const ev = evaluateMacro({ cfg, defs, now })
    RUNTIME.lastError = ev.error
    const result = {
      enabled: true,
      mode: cfg.mode,
      engine: 'macro',
      venue: 'binance',
      covered: ev.covered,
      signals: ev.signals,
      staleKeys: ev.staleKeys,
      neverSeen: new Set(),
      status: ev.status,
    }
    if (ev.error) result.error = ev.error
    return result
  } catch (error) {
    RUNTIME.lastError = `YUANSHI-Macro 异常：${String(error?.message ?? error).slice(0, 200)}`
    let slot = null
    try { const span = mtfTimeframeMs(cfg?.timeframe ?? '12h') * (Number(cfg?.horizonBars) || 1); slot = Math.floor(Number(now) / span) * span } catch { /* ignore */ }
    return {
      enabled: true,
      mode: cfg.mode,
      engine: 'macro',
      venue: 'binance',
      covered: new Set(),
      signals: new Map(),
      staleKeys: [],
      neverSeen: new Set(),
      error: RUNTIME.lastError,
      status: {
        enabled: true, engine: 'macro', activeVersion: null, deployed: false, loopRunning: false, liveState: null,
        timeframe: cfg?.timeframe ?? null, horizonBars: cfg?.horizonBars ?? null, nextEntryMs: slot !== null ? slot : null,
        lastError: RUNTIME.lastError,
      },
    }
  }
}

/**
 * Read a per-version metadata sidecar `models/<version>.json` (written by the
 * trainer when a checkpoint is produced). Tolerant: missing/bad JSON -> null.
 */
function readModelSidecar(modelsDir, version) {
  try {
    const v = String(version ?? '')
    if (!v || /[\\/]/.test(v)) return null
    const file = join(modelsDir, `${v}.json`)
    if (!existsSync(file)) return null
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
  } catch {
    return null
  }
}

/** A valid sidecar threshold: finite and within 0..0.5. */
function sidecarThresholdOf(sidecar) {
  if (!sidecar) return null
  const n = Number(sidecar.threshold)
  return Number.isFinite(n) && n >= 0 && n <= 0.5 ? Math.round(n * 1e8) / 1e8 : null
}

/**
 * Display-only macro version records. Never routed through the unified/MTF
 * registry promote/rollback.
 *
 * - baseline: report.json.version -> models/model.pt (parent null)
 * - fine-tunes: models/ft-<stamp>.pt -> ys-macro-ft-<stamp> (parent = baseline)
 * - named full checkpoints: models/ys-macro-<version>.pt -> version = basename
 *   minus .pt (e.g. ys-macro-20261218-072500.pt -> ys-macro-20261218-072500);
 *   parent null (a full retrain, not a fine-tune of the baseline)
 * - same version in several files: exact named file > deploy.modelPath > ft/model.pt
 * - the currently deployed version/modelPath is always included (even if its
 *   file is missing from modelsDir)
 * - best.pt / last.pt are aliases and are NOT listed.
 *
 * @param {{deploy?: object|null, report?: object|null, modelsDir?: string, now?: number}} [options]
 * @returns {Array<{version:string, kind:'macro', source:'macro',
 *   status:'active'|'archived', active:boolean, parent:string|null,
 *   created_at:string|null, modelPath:string, profiles:string[],
 *   gate:{passed:boolean,note:string}, metrics:object|null}>}
 */
export function macroModelsForStatus({ deploy, report, modelsDir, now = Date.now() } = {}) {
  const paths = macroPaths()
  const dir = modelsDir ?? paths.modelsDir
  const dep = deploy === undefined ? readDeploy(paths) : deploy
  const rep = report === undefined ? readReport(paths) : report
  const baselineVersion = rep?.version ? String(rep.version) : null
  const baselineProfiles = normalizeProfiles(dep?.profiles ?? BASE_PROFILES)
  const baselineMetrics = rep?.overall && typeof rep.overall === 'object'
    ? {
      overall_acc: rep.overall.acc ?? null,
      overall_net_mean: rep.overall.netMean ?? null,
      high_conf_acc: rep.overall.highConfAcc ?? null,
      high_conf_coverage: rep.overall.highConfCoverage ?? null,
      samples: rep.overall.samples ?? null,
    }
    : null

  let files = []
  try { files = readdirSync(dir).filter(name => name.endsWith('.pt')) } catch { files = [] }
  const statOf = name => { try { return statSync(join(dir, name)).mtimeMs } catch { return null } }
  // version -> {modelPath, priority, mtimeMs}; named(3) > deploy.modelPath(2) > ft/model.pt(1) > missing deploy fallback(0)
  const candidates = new Map()
  const put = (version, modelPath, priority, mtimeMs) => {
    if (!version || !modelPath) return
    const prev = candidates.get(version)
    if (!prev || priority > prev.priority) candidates.set(version, { modelPath, priority, mtimeMs: Number.isFinite(mtimeMs) ? mtimeMs : null })
  }
  const parentFor = version => {
    if (!baselineVersion || version === baselineVersion) return null
    return version.startsWith('ys-macro-ft-') ? baselineVersion : null
  }

  // baseline from report.version -> models/model.pt
  if (baselineVersion && files.includes('model.pt')) {
    put(baselineVersion, 'models/model.pt', 1, statOf('model.pt'))
  }
  // fine-tunes from ft-*.pt filenames
  for (const name of files) {
    if (name === 'best.pt' || name === 'last.pt' || name === 'model.pt') continue
    if (/^ft-.+\.pt$/.test(name)) put(`ys-macro-${name.replace(/\.pt$/, '')}`, `models/${name}`, 1, statOf(name))
    // named full checkpoints: version = filename minus .pt (exact named file wins)
    else if (/^ys-macro-.+\.pt$/.test(name)) put(name.replace(/\.pt$/, ''), `models/${name}`, 3, statOf(name))
  }
  // deploy.modelPath is authoritative over derived names when that file exists
  if (dep?.version && typeof dep.modelPath === 'string' && dep.modelPath.trim()) {
    const modelPath = dep.modelPath.trim().replace(/\\/g, '/')
    const file = modelPath.split('/').pop()
    if (files.includes(file)) put(String(dep.version), modelPath, 2, statOf(file))
  }
  // deployed version/modelPath always present
  if (dep?.version) {
    const version = String(dep.version)
    if (!candidates.has(version)) {
      const modelPath = typeof dep.modelPath === 'string' && dep.modelPath.trim()
        ? dep.modelPath.trim().replace(/\\/g, '/')
        : `models/${version.replace(/^ys-macro-/, '')}.pt`
      const file = modelPath.split('/').pop()
      put(version, modelPath, 0, files.includes(file) ? statOf(file) : null)
    }
  }

  // Merge per-version sidecar metadata (label/threshold/featureSet/paramCount/
  // inputDim/metrics/parent). Without a sidecar the previous defaults apply.
  const entries = [...candidates.entries()].map(([version, c]) => {
    const sidecar = readModelSidecar(dir, version)
    const defaultLabel = version === baselineVersion ? 'baseline' : (version.startsWith('ys-macro-ft-') ? '微调模型' : '宏观模型')
    const label = sidecar && typeof sidecar.label === 'string' && sidecar.label.trim() ? sidecar.label.trim() : defaultLabel
    const threshold = sidecarThresholdOf(sidecar)
    const featureSet = sidecar && typeof sidecar.featureSet === 'string' && sidecar.featureSet.trim() ? sidecar.featureSet.trim() : null
    const paramCount = sidecar && Number.isFinite(Number(sidecar.paramCount)) ? Number(sidecar.paramCount) : null
    const inputDim = sidecar && Number.isFinite(Number(sidecar.inputDim)) ? Number(sidecar.inputDim) : null
    const sidecarMetrics = sidecar?.metrics && typeof sidecar.metrics === 'object' && !Array.isArray(sidecar.metrics) && Object.keys(sidecar.metrics).length
      ? sidecar.metrics : null
    const hasSidecarParent = Boolean(sidecar && Object.prototype.hasOwnProperty.call(sidecar, 'parent'))
    const parent = hasSidecarParent ? (sidecar.parent == null ? null : String(sidecar.parent)) : parentFor(version)
    return {
      version,
      kind: 'macro',
      source: 'macro',
      status: 'archived',
      active: false,
      parent,
      label,
      ...(threshold !== null ? { threshold } : {}),
      ...(featureSet ? { featureSet } : {}),
      ...(paramCount !== null ? { paramCount } : {}),
      ...(inputDim !== null ? { inputDim } : {}),
      created_at: c.mtimeMs !== null ? new Date(c.mtimeMs).toISOString() : null,
      modelPath: c.modelPath,
      profiles: baselineProfiles,
      gate: { passed: true, note: 'macro deploy/fine-tune gate' },
      metrics: sidecarMetrics ?? (version === baselineVersion ? baselineMetrics : null),
      ...(c.mtimeMs !== null ? { mtimeMs: c.mtimeMs } : {}),
    }
  })

  const activeVersion = dep?.active === true && dep?.version ? String(dep.version) : null
  const list = entries.map(entry => {
    const active = activeVersion !== null && entry.version === activeVersion
    return { ...entry, active, status: active ? 'active' : 'archived' }
  })
  // active first, then baseline, then the newest fine-tunes / named checkpoints.
  list.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1
    const aBase = a.version === baselineVersion ? 0 : 1
    const bBase = b.version === baselineVersion ? 0 : 1
    if (aBase !== bBase) return aBase - bBase
    return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''))
  })
  return list
}

function liveSummary(liveStatus) {
  if (!liveStatus || typeof liveStatus !== 'object') return null
  return {
    running: Boolean(liveStatus.running),
    state: liveStatus.state ?? null,
    pid: Number.isFinite(Number(liveStatus.pid)) ? Number(liveStatus.pid) : null,
    ticks: liveStatus.ticks ?? null,
    lastTickAt: liveStatus.lastTickAt ?? null,
    nextTickAt: liveStatus.nextTickAt ?? null,
    startedAt: liveStatus.startedAt ?? null,
    endsAt: liveStatus.endsAt ?? null,
    days: liveStatus.days ?? null,
    modelVersion: liveStatus.modelVersion ?? null,
    forecasts: liveStatus.forecasts ?? null,
    outcomes: liveStatus.outcomes ?? null,
    trades: liveStatus.trades ?? null,
    closedTrades: liveStatus.closedTrades ?? null,
    openPositions: liveStatus.openPositions ?? null,
    equity: liveStatus.equity ?? null,
    initialCapital: liveStatus.initialCapital ?? null,
    returnPct: liveStatus.returnPct ?? null,
    accuracy: liveStatus.accuracy ?? null,
    highConfAccuracy: liveStatus.highConfAccuracy ?? null,
    highConfCoverage: liveStatus.highConfCoverage ?? null,
    highConfSamples: liveStatus.highConfSamples ?? null,
    experienceSamples: liveStatus.experienceSamples ?? null,
    evolution: liveStatus.evolution ?? null,
    lastFineTuneAt: liveStatus.lastFineTuneAt ?? null,
    lastError: liveStatus.lastError ?? null,
  }
}

/**
 * Status view for engine='macro' (same shape as mtfStatusView / publicMtfStatus).
 * Reads macro files only; does not call the model service. Service health fields
 * (device/CUDA) are taken from the optional snapshot; `service.ok` is driven by
 * the macro deployment (deploy.json present), `service.activeVersion` is the
 * deployed macro version.
 */
export function macroStatusView({ cfg = {}, defs = [], now = Date.now(), snapshot = null, configView = null } = {}) {
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  let ev
  try {
    ev = evaluateMacro({ cfg, defs, now: nowMs })
  } catch (error) {
    const message = `YUANSHI-Macro 异常：${String(error?.message ?? error).slice(0, 200)}`
    return {
      ok: true, at: nowMs, engine: 'macro', config: configView, error: message,
      service: { ok: false, error: message, activeVersion: null, nowMs, device: snapshot?.health?.device ?? null, cudaAvailable: snapshot?.health?.cuda_available ?? null, gpuName: snapshot?.health?.gpu_name ?? null, torchVersion: snapshot?.health?.torch_version ?? null, torchCudaVersion: snapshot?.health?.torch_cuda_version ?? null },
      coverage: { venue: 'binance', keys: [], covered: [] },
      forecasts: [], models: [], macroModels: [], jobs: [], dataset: null,
      prewindow: { entryMs: null, readyAt: null, nextEntryMs: null, startsAt: null, open: false, inFlight: false },
      lastRefresh: null, lastOutcomeCheck: null, lastError: message,
      fallback: { active: false, from: 'macro', to: cfg?.fallbackEngine === 'flat' ? 'flat' : 'rules', reason: 'model_error' },
    }
  }
  const { targets, deploy, liveStatus, report, profiles, threshold, tf, H, span, slot, graceMs, profileKey, signals, details, reasons, error, analysis } = ev
  const effectiveProfiles = profiles
  const models = macroModelsForStatus({ deploy, report, modelsDir: ev.paths.modelsDir, now: nowMs })
  const deployed = Boolean(deploy && deploy.active === true)
  const activeVersion = deploy?.version ? String(deploy.version) : null

  // ---- Cross-sectional direction calibration (bias correction) ------------
  // The v3 ALL model was trained on a down-heavy sample (test alwaysDown acc
  // 52.3%; predicted down ~90%): its ABSOLUTE probability is structurally
  // short-biased. BTC/ETH could therefore read "short" while trend/classic
  // (independently) read "long". For a full live cross-section (>=50 names)
  // map direction/size/net/up/down to RELATIVE cross-sectional rank instead:
  // top 20% = high-confidence relative long, bottom 20% = high-confidence
  // relative short, middle = low-confidence reference (flat/not tradable).
  // Raw absolute values (prob, direction, confidence, netPred, probUp/Down)
  // stay on every row as raw* for audit. Small fixtures (<50 rows) keep the
  // original absolute mapping so unit tests/legacy small pools are unchanged.
  const calRows = targets.map(target => {
    const detail = details.get(target.key)
    const signal = detail?.signal ?? null
    const why = reasons.get(target.key) ?? 'no_forecast'
    const low = why === 'low_confidence' ? (analysis?.get(target.key)?.best ?? null) : null
    if (signal || low) {
      const raw = detail?.raw ?? null
      return {
        key: target.key,
        prob: signal ? (detail?.prob ?? raw?.prob ?? null) : low.prob,
        rawDirection: signal ? (detail?.direction ?? raw?.direction ?? null) : (low.direction ?? null),
        rawConfidence: signal ? (detail?.confidence ?? raw?.confidence ?? null) : low.confidence,
        rawNetPred: Number.isFinite(Number(raw?.netPred)) ? Number(raw.netPred) : (Number.isFinite(Number(low?.netPred)) ? Number(low.netPred) : null),
        rawProbUp: Number.isFinite(Number(raw?.probUp)) ? Number(raw.probUp) : (Number.isFinite(Number(low?.probUp)) ? Number(low.probUp) : null),
        rawProbDown: Number.isFinite(Number(raw?.probDown)) ? Number(raw.probDown) : (Number.isFinite(Number(low?.probDown)) ? Number(low.probDown) : null),
      }
    }
    return { key: target.key, prob: null }
  }).filter(r => Number.isFinite(Number(r.prob)))
  const CAL_THRESHOLD = 0.30 // top 20% / bottom 20% by cross-sectional rank
  const CAL = calRows.length >= 50
  const calByKey = new Map()
  let calibration = null
  if (CAL) {
    const sorted = [...calRows].sort((a, b) => Number(b.prob) - Number(a.prob))
    const n = sorted.length
    const probVals = sorted.map(r => Number(r.prob))
    const medianProb = probVals[Math.floor(n / 2)]
    const netVals = sorted.map(r => r.rawNetPred).filter(v => v != null).sort((a, b) => a - b)
    const medianNetPred = netVals.length ? netVals[Math.floor(netVals.length / 2)] : 0
    const metaBase = { mode: 'cross_section_relative', universe: n, highConfPct: 0.2, confidenceThreshold: CAL_THRESHOLD, medianProb, medianNetPred, note: '绝对概率存在做空偏置（训练/行情下跌样本多，模型预测做空占比高）；方向/仓位/净收益/上行/下行改为全市场横截面相对校准：概率分位前20%=高置信偏多、后20%=高置信偏空，中间=低置信参考；raw*字段保留原始绝对预测，供审计。' }
    sorted.forEach((r, i) => {
      const pct = n > 1 ? (n - 1 - i) / (n - 1) : 0.5
      const dir = pct > 0.5 ? 'long' : pct < 0.5 ? 'short' : 'flat'
      const conf = Math.abs(pct - 0.5)
      const high = conf >= CAL_THRESHOLD
      const sign = dir === 'long' ? 1 : dir === 'short' ? -1 : 0
      const absSize = sign ? Math.min(MAX_MEANINGFUL_ABS_SIZE, Math.max(0.3, 0.3 + 0.6 * conf)) : null
      calByKey.set(r.key, {
        dir, pct, conf, high, size: sign ? sign * absSize : null,
        relNet: r.rawNetPred != null ? Number((r.rawNetPred - medianNetPred).toFixed(10)) : null,
        rawDirection: r.rawDirection, rawProb: Number(r.prob), rawConfidence: r.rawConfidence, rawNetPred: r.rawNetPred, rawProbUp: r.rawProbUp, rawProbDown: r.rawProbDown,
        calibration: { ...metaBase, rankPct: Number(pct.toFixed(4)) },
      })
    })
    calibration = { ...metaBase, rows: n, calibratedAt: nowMs }
  }
  const forecasts = targets.map(target => {
    const detail = details.get(target.key)
    const signal = detail?.signal ?? null
    if (signal) {
      return {
        key: target.key,
        label: target.label,
        venue: 'binance',
        symbol: target.symbol,
        modelVersion: signal.modelVersion,
        version: signal.modelVersion,
        predictionId: signal.predictionId,
        entryMs: signal.entryMs,
        madeAt: detail.tsMs,
        validUntilMs: signal.validUntilMs,
        late: false,
        direction: signal.direction,
        size: signal.size,
        // Show the model's real expected net return / up-down probabilities
        // (fullmarket rows: netPred, probUp, probDown). Previously net was the
        // signed conviction score and up/down were marginal prob, not the
        // actual up/down probabilities.
        net: Number.isFinite(Number(detail.raw?.netPred)) ? Number(detail.raw.netPred) : signal.net,
        up: Number.isFinite(Number(detail.raw?.probUp)) ? Number(detail.raw.probUp) : detail.prob,
        down: Number.isFinite(Number(detail.raw?.probDown)) ? Number(detail.raw.probDown) : (1 - detail.prob),
        conviction: signal.conviction,
        confidence: detail.confidence,
        prob: detail.prob,
        highConf: true,
        threshold,
        valid: true,
        covered: true,
        upcoming: false,
        reason: null,
        source: 'macro_live',
      }
    }
    const why = reasons.get(target.key) ?? 'no_forecast'
    const low = why === 'low_confidence' ? (analysis?.get(target.key)?.best ?? null) : null
    return {
      key: target.key,
      label: target.label,
      venue: 'binance',
      symbol: target.symbol,
      modelVersion: activeVersion,
      version: activeVersion,
      predictionId: null,
      entryMs: slot,
      madeAt: null,
      validUntilMs: slot !== null && span !== null ? slot + span + graceMs : null,
      late: false,
        direction: 'flat',
        // Display-only model direction/size/net/up/down for low-confidence rows.
        // direction stays 'flat' and valid=false (never a tradable signal); the
        // table shows what the model actually predicted instead of all “—”.
        predDirection: low?.direction ?? null,
        size: (() => {
          const d = low?.direction
          const sign = d === 'long' ? 1 : d === 'short' ? -1 : 0
          if (!sign) return null
          const conf = Number.isFinite(Number(low.confidence)) ? Number(low.confidence) : 0
          return sign * Math.min(MAX_MEANINGFUL_ABS_SIZE, Math.max(0.3, 0.3 + 0.6 * conf))
        })(),
        net: low && Number.isFinite(Number(low.netPred)) ? Number(low.netPred) : null,
        up: low && Number.isFinite(Number(low.probUp)) ? Number(low.probUp) : (low && Number.isFinite(Number(low.prob)) ? Number(low.prob) : null),
        down: low && Number.isFinite(Number(low.probDown)) ? Number(low.probDown) : (low && Number.isFinite(Number(low.prob)) ? 1 - Number(low.prob) : null),
      lowConfidence: Boolean(low),
      lowConfDirection: low?.direction ?? null,
      conviction: null,
      confidence: low?.confidence ?? null,
      prob: low?.prob ?? null,
      probUp: low?.probUp ?? null,
      probDown: low?.probDown ?? null,
      probFlat: low?.probFlat ?? null,
      highConf: false,
      threshold,
      valid: false,
      covered: Boolean(low),
      upcoming: false,
      // New non-signal reasons (UI maps to grey states): no_forecast /
      // low_confidence / awaiting_live / version_mismatch / expired /
      // deploy_inactive / unsupported. Never a tradable forecast.
      reason: why,
      source: 'macro',
    }
  })
  // Apply the calibrated view to forecast rows (display + status). Raw
  // evaluateMacro signals/orders are untouched (classic/trend/risk layers still
  // execute as before); the calibrated rows are what the 元始 forecast table and
  // trace consumer see, with raw* fields available for audit.
  if (CAL) {
    for (const row of forecasts) {
      const cal = calByKey.get(row.key)
      if (!cal) continue
      row.calibrated = true
      row.predDirection = cal.dir
      row.rawDirection = cal.rawDirection
      row.rawProb = cal.rawProb
      row.rawConfidence = cal.rawConfidence
      row.rawNetPred = cal.rawNetPred
      row.rawProbUp = cal.rawProbUp
      row.rawProbDown = cal.rawProbDown
      row.size = cal.size
      row.net = cal.relNet
      row.up = cal.pct
      row.down = 1 - cal.pct
      row.confidence = cal.conf
      row.highConf = cal.high
      // `valid` is the tradable/effective flag for the CALIBRATED view (same
      // meaning as `highConf`), not raw coverage. 1.0.97 temporarily kept the
      // raw valid flag here; because raw highConf was 100% short, the top-20%
      // calibrated LONGS (sourced from raw low-confidence rows) stayed
      // valid:false while calibrated SHORTS stayed valid:true — the UI then
      // showed "valid" only shorts and long rows as expired/low. Raw coverage
      // is `covered` (true for all 172 rows with a raw forecast); raw validity
      // is still auditable via raw* and prep.signals (execution unchanged).
      row.valid = cal.high
      row.covered = true
      row.reason = cal.high ? null : 'low_confidence'
      row.lowConfidence = !cal.high
      row.lowConfDirection = cal.high ? null : cal.dir
      row.direction = cal.high ? cal.dir : 'flat'
      row.threshold = CAL_THRESHOLD
      row.calibration = cal.calibration
      if (cal.high) {
        row.source = 'macro_live_calibrated'
        row.validUntilMs = row.validUntilMs ?? (slot !== null && span !== null ? slot + span : null)
      } else {
        row.source = row.source === 'macro_live' ? 'macro_calibrated_low' : row.source
      }
    }
  }
  // Add display/sort metadata (liquidity from universe.json, heat from model
  // attention/confidence). These are advisory ranking fields only; they never
  // change signals, sizing, risk or execution.
  forecasts.forEach((row, index) => {
    const target = targets[index] ?? {}
    row.liquidityUsd = Number.isFinite(Number(target.liquidityUsd)) ? Number(target.liquidityUsd) : null
    row.liquidityRank = Number.isFinite(Number(target.liquidityRank)) ? Number(target.liquidityRank) : null
    const conf = Number.isFinite(Number(row.confidence)) ? Number(row.confidence) : 0
    row.heat = Number(((row.highConf === true ? 1 : 0) + conf).toFixed(6))
  })
  // Count effective/tradable rows in the calibrated VIEW (35 long + 35 short
  // in a full 172 cross-section), not raw signals.size (61, all short). The
  // engine still executes raw prep.signals; this count drives display/fallback.
  const validCount = forecasts.filter(f => f.valid === true).length
  const autoFallback = cfg.autoFallback !== false
  const fallbackEngine = cfg.fallbackEngine === 'flat' ? 'flat' : 'rules'
  let fallback
  if (deployed && validCount > 0) {
    fallback = { active: false, from: 'macro', to: fallbackEngine, reason: null }
  } else {
    const reason = !deploy ? 'no_active_model' : deploy.active !== true ? 'model_inactive' : (error ? 'no_valid_forecast' : 'no_valid_forecast')
    fallback = autoFallback
      ? { active: true, from: 'macro', to: fallbackEngine, reason, wouldFallback: true }
      : { active: false, from: 'macro', to: fallbackEngine, reason, wouldFallback: true }
  }
  const health = snapshot?.health ?? null
  const service = {
    ok: Boolean(deploy),
    error: deploy ? null : (error ?? 'macro deploy.json 缺失'),
    activeVersion,
    autoTrain: null,
    autoPromote: null,
    device: health?.device ?? null,
    cudaAvailable: health?.cuda_available ?? null,
    gpuName: health?.gpu_name ?? null,
    torchVersion: health?.torch_version ?? null,
    torchCudaVersion: health?.torch_cuda_version ?? null,
    version: health?.version ?? null,
    nowMs,
    datasets: null,
    errors: [],
    // Macro-specific live-loop health (display only).
    loopRunning: Boolean(liveStatus?.running),
    liveState: liveStatus?.state ?? null,
    livePid: Number.isFinite(Number(liveStatus?.pid)) ? Number(liveStatus.pid) : null,
    liveTicks: liveStatus?.ticks ?? null,
    liveLastTickAt: liveStatus?.lastTickAt ?? null,
    liveNextTickAt: liveStatus?.nextTickAt ?? null,
    liveEquity: liveStatus?.equity ?? null,
    liveReturnPct: liveStatus?.returnPct ?? null,
    liveLastError: liveStatus?.lastError ?? null,
    deployed,
    threshold,
    profiles: effectiveProfiles,
  }
  const prewindow = {
    entryMs: slot,
    readyAt: slot !== null ? slot + graceMs : null,
    nextEntryMs: slot !== null && span !== null ? slot + span : null,
    startsAt: slot !== null && span !== null ? slot + span + graceMs : null,
    open: slot !== null ? nowMs >= slot + graceMs : false,
    inFlight: false,
    profile: profileKey,
  }
  return {
    ok: true,
    at: nowMs,
    engine: 'macro',
    config: configView,
    service,
    coverage: { venue: 'binance', keys: targets.map(t => t.key), covered: targets.map(t => ({ key: t.key, symbol: t.symbol, venue: 'binance' })) },
    forecasts,
    models,
    macroModels: models,
    activeVersion,
    deployed,
    calibration,
    loopRunning: Boolean(liveStatus?.running),
    liveState: liveStatus?.state ?? null,
    macro: {
      activeVersion,
      deployed,
      loopRunning: Boolean(liveStatus?.running),
      liveState: liveStatus?.state ?? null,
      timeframe: tf,
      horizonBars: H,
      profile: profileKey,
      threshold,
      profiles: effectiveProfiles,
      slot,
      validSignals: validCount,
      live: liveSummary(liveStatus),
    },
    jobs: [],
    dataset: null,
    prewindow,
    lastRefresh: null,
    lastOutcomeCheck: null,
    lastError: error,
    ...(error ? { error } : {}),
    fallback,
  }
}

export default {
  prepareMacro,
  macroStatusView,
  macroModelsForStatus,
  macroTargets,
  macroDeployBases,
  macroPaths,
  resetMacroRuntimeForTests,
}
