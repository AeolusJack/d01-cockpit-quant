/**
 * YUANSHI-Unified: one parameter-conditioned model for every timeframe and
 * horizon. The platform keeps the same scheduling / risk / execution path as
 * MTF (prepareMtf, mtfStatusView, activate), but talks to /v1/unified/* and
 * trains all profiles in a single request from cached multi-interval bars.
 */
import {
  MTF_DEFAULT_HISTORY,
  MTF_SYMBOLS,
  MTF_TIMEFRAMES,
  mtfHorizonBars,
  normalizeMtfSymbols,
} from './mtf-collector.js'
import { UNIFIED_DEFAULT_PROFILES, collectUnifiedHistory } from './unified-collector.js'
import { recordMtfLastTrain } from './mtf.js'

export { UNIFIED_DEFAULT_PROFILES }

/** Present the /v1/unified/* client through the MTF-shaped interface. */
export function unifiedClient(client) {
  if (!client) return client
  if (client.__yuanxiUnified) return client
  const api = {
    ...client,
    __yuanxiUnified: true,
    mtfModels: (...args) => client.unifiedModels(...args),
    mtfTrain: (...args) => client.unifiedTrain(...args),
    mtfForecast: (...args) => client.unifiedForecast(...args),
    mtfActivate: (...args) => client.unifiedActivate(...args),
  }
  return api
}

/**
 * Engine-name alias: engine 'yuanshi' selects its family client as
 * `${engine}Client` (see scripts/yuanshi-control.mjs). Same object/factory as
 * `unifiedClient`; the `ys-unified-*` model family name is unchanged.
 */
export const yuanshiClient = unifiedClient

/** Build the requested profile list from a timeframe subset. */
export function unifiedProfileList({ timeframes = null, horizonBars = 1 } = {}) {
  const H = mtfHorizonBars(horizonBars)
  const requested = Array.isArray(timeframes)
    ? timeframes
    : typeof timeframes === 'string'
      ? timeframes.split(',')
      : null
  if (!requested || !requested.length) {
    // Default: all eight timeframes at H=1. A caller can pass horizonBars to
    // train a different horizon grid for every timeframe in the same model.
    if (H === 1) return UNIFIED_DEFAULT_PROFILES.map(p => ({ timeframe: p.timeframe, horizonBars: 1 }))
    return Object.keys(MTF_TIMEFRAMES).map(tf => ({ timeframe: tf, horizonBars: H }))
  }
  const out = []
  for (const raw of requested) {
    const tf = String(raw ?? '').trim()
    if (!MTF_TIMEFRAMES[tf]) throw new Error(`不支持的周期 ${raw}；可用：${Object.keys(MTF_TIMEFRAMES).join(' / ')}`)
    if (!out.some(p => p.timeframe === tf && p.horizonBars === H)) out.push({ timeframe: tf, horizonBars: H })
  }
  return out
}

/**
 * Collect cached multi-interval history for all profiles and train one unified
 * model. A single training request covers every requested timeframe/horizon.
 */
export async function trainUnified({
  cfg = null,
  timeframes = null,
  horizonBars = 1,
  symbols = null,
  historyBars = null,
  client,
  now = Date.now(),
  http,
  options = null,
} = {}) {
  if (!client) throw new Error('缺少模型服务客户端')
  const bases = normalizeMtfSymbols(symbols == null || symbols === '' ? MTF_SYMBOLS : symbols)
  const profileList = unifiedProfileList({ timeframes, horizonBars })
  const override = historyBars == null || historyBars === ''
    ? null
    : Math.max(120, Math.min(10000, Math.round(Number(historyBars) || 0)))
  const wanted = profileList.map(profile => ({
    timeframe: profile.timeframe,
    horizonBars: profile.horizonBars,
    historyBars: override ?? (cfg?.historyBars ?? MTF_DEFAULT_HISTORY[profile.timeframe] ?? 1500),
  }))
  const history = await collectUnifiedHistory({ symbols: bases, profiles: wanted, nowMs: now, http })
  const profiles = {}
  for (const [key, row] of Object.entries(history.profiles ?? {})) {
    profiles[key] = {
      timeframe: row.timeframe,
      horizon_bars: row.horizon_bars,
      bars: row.bars,
      context_bars: row.context_bars ?? {},
    }
  }
  const body = { profiles }
  if (options && typeof options === 'object' && Object.keys(options).length) body.options = options
  const api = unifiedClient(client)
  const result = await api.mtfTrain(body)
  const model = result?.model ?? null
  if (!model) throw new Error('模型服务未返回训练后的统一模型信息')
  const profileKeys = Object.keys(profiles)
  recordMtfLastTrain({
    at: Date.now(),
    kind: 'unified',
    profiles: profileKeys,
    version: model.version ?? null,
    status: model.status ?? null,
    gate: model.gate ?? null,
    metrics: model.metrics ?? null,
    counts: history.counts ?? null,
    uniqueCounts: history.uniqueCounts ?? null,
    cache: history.cache ?? null,
    errors: history.errors ?? {},
    device: model.device ?? null,
  })
  return {
    ...result,
    dataErrors: history.errors ?? {},
    counts: history.counts ?? null,
    uniqueCounts: history.uniqueCounts ?? null,
    cache: history.cache ?? null,
    profileKeys,
    device: model.device ?? result?.device ?? null,
  }
}

export async function activateUnified({ version, client, reason } = {}) {
  if (!version) throw new Error('缺少要激活的统一模型版本')
  return unifiedClient(client).mtfActivate(version, reason ?? 'activated from D-01')
}
