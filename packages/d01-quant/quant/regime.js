/**
 * Regime detection: "what kind of market is this right now".
 *
 * The whole point of the quant tab is that no single strategy works all the
 * time, so before any strategy runs we classify the tape into one of five
 * states. Two clocks vote: the fast one (1h bars) reacts within hours, the slow
 * one (daily bars) says whether the big picture agrees. A disagreement lowers
 * confidence instead of blocking a trade — the user asked for fast switching.
 *
 * Switching has one bar of hysteresis (two consecutive confirmations) for the
 * normal states and none for `shock`, so a crash is never missed because the
 * detector was still collecting evidence.
 */
import { adx, atr, bollinger, clamp, ema, percentileRank, pctChange, realisedVol, rsi } from './indicators.js'

export const REGIMES = {
  trendUp: { id: 'trendUp', tone: 'bull', zh: '上升趋势', en: 'Uptrend' },
  trendDown: { id: 'trendDown', tone: 'bear', zh: '下降趋势', en: 'Downtrend' },
  range: { id: 'range', tone: 'neutral', zh: '区间震荡', en: 'Range' },
  squeeze: { id: 'squeeze', tone: 'neutral', zh: '波动压缩', en: 'Squeeze' },
  shock: { id: 'shock', tone: 'warn', zh: '剧烈冲击', en: 'Shock' },
}

const clampPct = value => (value === null || value === undefined ? null : value)

function widthSeries(closes, period = 20) {
  const out = []
  for (let index = period - 1; index < closes.length; index += 1) {
    const window = closes.slice(index - period + 1, index + 1)
    const mid = window.reduce((sum, value) => sum + value, 0) / period
    const sd = Math.sqrt(window.reduce((sum, value) => sum + (value - mid) ** 2, 0) / period)
    out.push(mid ? ((sd * 4) / mid) * 100 : 0)
  }
  return out
}

function fastFeatures(bars) {
  const closes = bars.map(candle => candle[4])
  const price = closes[closes.length - 1]
  const atrValue = atr(bars, 14)
  const atrPct = atrValue && price ? (atrValue / price) * 100 : null
  const atrSeries = []
  for (let index = 40; index <= bars.length; index += 1) {
    const slice = bars.slice(0, index)
    const value = atr(slice, 14)
    if (value && slice[slice.length - 1][4]) atrSeries.push((value / slice[slice.length - 1][4]) * 100)
  }
  const bb = bollinger(closes, 20, 2)
  const ema20 = ema(closes, 20)
  const ema60 = ema(closes, 60)
  const emaGapPct = ema20 && ema60 ? ((ema20 - ema60) / ema60) * 100 : null
  return {
    price,
    ret1: pctChange(closes, 1),
    ret6: pctChange(closes, 6),
    ret24: pctChange(closes, 24),
    adx: adx(bars, 14),
    atrPct,
    atrPctile: percentileRank(atrSeries, 120),
    bbWidthPct: bb?.widthPct ?? null,
    bbWidthPctile: percentileRank(widthSeries(closes, 20), 120),
    rsi: rsi(closes, 14),
    vol: realisedVol(closes, 24),
    emaGapPct,
  }
}

function slowFeatures(bars) {
  if (!bars?.length || bars.length < 40) return null
  const closes = bars.map(candle => candle[4])
  const ema10 = ema(closes, 10)
  const ema30 = ema(closes, 30)
  return {
    emaGapPct: ema10 && ema30 ? ((ema10 - ema30) / ema30) * 100 : null,
    adx: adx(bars, 14),
    ret20: pctChange(closes, 20),
  }
}

function classifyFast(features) {
  const { adx: adxValue, emaGapPct, bbWidthPctile, atrPctile, ret24, ret6 } = features
  if (Number.isFinite(ret24) && Math.abs(ret24) >= 5 && (atrPctile ?? 0) >= 80) return 'shock'
  if (Number.isFinite(ret6) && Math.abs(ret6) >= 6) return 'shock'
  if ((bbWidthPctile ?? 100) <= 18 && (adxValue ?? 100) < 18) return 'squeeze'
  if ((adxValue ?? 0) >= 20 && emaGapPct !== null && Math.abs(emaGapPct) >= 0.04) {
    return emaGapPct > 0 ? 'trendUp' : 'trendDown'
  }
  return 'range'
}

function classifySlow(features) {
  if (!features) return null
  const { emaGapPct, adx: adxValue } = features
  if ((adxValue ?? 0) >= 20 && emaGapPct !== null && Math.abs(emaGapPct) >= 0.3) {
    return emaGapPct > 0 ? 'trendUp' : 'trendDown'
  }
  return 'range'
}

const memory = new Map()

/**
 * Classify the tape and apply one bar of hysteresis.
 * `key` scopes the memory (one per symbol), so BTC and NVDA switch independently.
 */
export function regimeOf({ barsFast, barsSlow, extras = {}, key = 'default' }) {
  if (!barsFast || barsFast.length < 60) {
    return {
      id: 'range',
      tone: REGIMES.range.tone,
      confidence: 0.2,
      warm: false,
      fast: null,
      slow: null,
      features: {},
      ageMs: 0,
      pending: null,
    }
  }
  const features = fastFeatures(barsFast)
  const slow = slowFeatures(barsSlow)
  const fastId = classifyFast(features)
  const slowId = classifySlow(slow)

  // A tight 1h tape inside a decisive daily trend is a pause, not a range:
  // let the slow clock supply direction so the panel does not call it flat.
  const slowDriven = fastId === 'range'
    && (slowId === 'trendUp' || slowId === 'trendDown')
    && (slow?.adx ?? 0) >= 25
    && Math.abs(slow?.emaGapPct ?? 0) >= 3
  const regimeId = slowDriven ? slowId : fastId
  const emit = (regime, previous, pending) => ({ ...finish(regime, previous, pending), slowDriven })

  let confidence = 0.5
  if (slowId && slowId === fastId) confidence += 0.25
  if (slowId && slowId !== fastId) confidence -= 0.1
  if (slowDriven) confidence = 0.42
  const { adx: adxValue, atrPctile, bbWidthPctile } = features
  if (regimeId === 'trendUp' || regimeId === 'trendDown') {
    confidence += clamp(((adxValue ?? 20) - 22) / 30, 0, 0.2)
  }
  if (regimeId === 'squeeze') confidence += clamp((25 - (bbWidthPctile ?? 20)) / 40, 0, 0.2)
  if (regimeId === 'shock') confidence += clamp(((atrPctile ?? 80) - 70) / 60, 0, 0.2)
  if (extras.breadth !== undefined && extras.breadth !== null) {
    const agrees = (regimeId === 'trendUp' && extras.breadth > 55) || (regimeId === 'trendDown' && extras.breadth < 45)
    if (agrees) confidence += 0.05
  }
  confidence = clamp(confidence, 0.15, 0.95)
  if (slowDriven) confidence = Math.min(confidence, 0.5)

  // hysteresis: shock flips instantly, the rest needs two confirmations
  const previous = memory.get(key)
  const candidate = { id: regimeId, confidence }
  if (!previous) {
    memory.set(key, { id: regimeId, since: Date.now(), pending: null, pendingCount: 0 })
    return emit(candidate, previous, null)
  }
  if (previous.id === regimeId) {
    memory.set(key, { ...previous, pending: null, pendingCount: 0, confidence })
    return emit(candidate, previous, null)
  }
  const pendingCount = previous.pending === regimeId ? previous.pendingCount + 1 : 1
  const needed = regimeId === 'shock' ? 1 : 2
  if (pendingCount >= needed) {
    const next = { id: regimeId, since: Date.now(), pending: null, pendingCount: 0, previous: previous.id }
    memory.set(key, next)
    return emit(candidate, previous, null)
  }
  memory.set(key, { ...previous, pending: regimeId, pendingCount })
  return emit({ ...candidate, id: previous.id, confidence: previous.confidence ?? 0.4 }, previous, regimeId)
}

function finish(regime, previous, pending) {
  const meta = REGIMES[regime.id] ?? REGIMES.range
  return {
    id: regime.id,
    tone: meta.tone,
    confidence: Number(regime.confidence.toFixed(2)),
    fast: null,
    slow: null,
    ageMs: previous?.since ? Date.now() - previous.since : 0,
    pending: pending && pending !== regime.id ? pending : null,
  }
}

/**
 * Pure regime call from an indicators.featureSet — same rules as the live
 * classifier but without the confirmation memory, so a backtest can replay it
 * bar by bar without side effects.
 */
export function classifyRegimeStatic(features) {
  if (!features) return { id: 'range', confidence: 0.4, label: REGIMES.range.zh }
  const id = classifyFast({
    adx: features.adx,
    emaGapPct: features.emaGapPct ?? null,
    bbWidthPctile: features.bbWidthPctile ?? features.widthPctile ?? null,
    atrPctile: features.atrPctile ?? null,
    ret24: features.ret24,
    ret6: features.ret6,
  })
  return { id, confidence: 0.5, label: REGIMES[id]?.zh ?? id }
}

export function regimeMeta(id) {  return REGIMES[id] ?? REGIMES.range
}

/** Convenience wrapper used by the snapshot route. */
export function describeRegime(barsFast, barsSlow, extras, key) {
  const result = regimeOf({ barsFast, barsSlow, extras, key })
  const features = barsFast && barsFast.length >= 60 ? fastFeatures(barsFast) : {}
  const slow = slowFeatures(barsSlow)
  return {
    ...result,
    features: {
      adx: features.adx ?? null,
      atrPct: clampPct(features.atrPct),
      atrPctile: clampPct(features.atrPctile),
      bbWidthPct: clampPct(features.bbWidthPct),
      bbWidthPctile: clampPct(features.bbWidthPctile),
      ret24: clampPct(features.ret24),
      rsi: clampPct(features.rsi),
      vol: clampPct(features.vol),
      emaGapPct: clampPct(features.emaGapPct),
    },
    slow: slow ? { adx: slow.adx, emaGapPct: slow.emaGapPct, ret20: slow.ret20 } : null,
  }
}
