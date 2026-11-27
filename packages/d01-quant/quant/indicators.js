/**
 * Indicator kit for the quant engine.
 *
 * Every function takes plain arrays (oldest first) and returns either a number
 * for "the latest value" or an array aligned with the input. Nothing here keeps
 * state, so a backtest and a live tick use exactly the same code.
 */

export const last = series => (series.length ? series[series.length - 1] : null)

export function sma(values, period) {
  if (values.length < period) return null
  let sum = 0
  for (let i = values.length - period; i < values.length; i += 1) sum += values[i]
  return sum / period
}

/** EMA of the whole series; the first value seeds the average. */
export function emaSeries(values, period) {
  if (!values.length) return []
  const k = 2 / (period + 1)
  const out = [values[0]]
  for (let i = 1; i < values.length; i += 1) out.push(values[i] * k + out[i - 1] * (1 - k))
  return out
}

export function ema(values, period) {
  return last(emaSeries(values, period))
}

/** Wilder RSI. */
export function rsi(values, period = 14) {
  if (values.length <= period) return null
  let gain = 0
  let loss = 0
  for (let i = 1; i <= period; i += 1) {
    const diff = values[i] - values[i - 1]
    if (diff >= 0) gain += diff
    else loss -= diff
  }
  let avgGain = gain / period
  let avgLoss = loss / period
  for (let i = period + 1; i < values.length; i += 1) {
    const diff = values[i] - values[i - 1]
    avgGain = (avgGain * (period - 1) + Math.max(0, diff)) / period
    avgLoss = (avgLoss * (period - 1) + Math.max(0, -diff)) / period
  }
  if (avgLoss === 0) return 100
  const rs = avgGain / avgLoss
  return 100 - 100 / (1 + rs)
}

/** Wilder ATR from candles [[ts,o,h,l,c,v], …]. */
export function atr(candles, period = 14) {
  if (candles.length <= period) return null
  const trueRange = index => {
    const [, , high, low, close] = candles[index]
    const prevClose = candles[index - 1][4]
    if (index === 0) return high - low
    return Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose))
  }
  let value = 0
  for (let i = 1; i <= period; i += 1) value += trueRange(i)
  value /= period
  for (let i = period + 1; i < candles.length; i += 1) {
    value = (value * (period - 1) + trueRange(i)) / period
  }
  return value
}

export function bollinger(values, period = 20, mult = 2) {
  if (values.length < period) return null
  const window = values.slice(-period)
  const mid = window.reduce((sum, value) => sum + value, 0) / period
  const variance = window.reduce((sum, value) => sum + (value - mid) ** 2, 0) / period
  const sd = Math.sqrt(variance)
  return { mid, upper: mid + sd * mult, lower: mid - sd * mult, widthPct: mid ? ((sd * mult * 2) / mid) * 100 : null }
}

/** Wilder ADX (trend strength, not direction). */
export function adx(candles, period = 14) {
  if (candles.length <= period * 2) return null
  let plus = 0
  let minus = 0
  let tr = 0
  const smooth = { plus: 0, minus: 0, tr: 0 }
  const dxs = []
  for (let i = 1; i < candles.length; i += 1) {
    const [, , high, low] = candles[i]
    const [, , prevHigh, prevLow] = candles[i - 1]
    const upMove = high - prevHigh
    const downMove = prevLow - low
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0
    const prevClose = candles[i - 1][4]
    const range = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose))
    if (i <= period) {
      plus += plusDm
      minus += minusDm
      tr += range
      if (i === period) {
        smooth.plus = plus
        smooth.minus = minus
        smooth.tr = tr
      }
      continue
    }
    smooth.plus = smooth.plus - smooth.plus / period + plusDm
    smooth.minus = smooth.minus - smooth.minus / period + minusDm
    smooth.tr = smooth.tr - smooth.tr / period + range
    const plusDi = smooth.tr ? (smooth.plus / smooth.tr) * 100 : 0
    const minusDi = smooth.tr ? (smooth.minus / smooth.tr) * 100 : 0
    const sum = plusDi + minusDi
    dxs.push(sum ? (Math.abs(plusDi - minusDi) / sum) * 100 : 0)
  }
  if (dxs.length < period) return null
  let value = dxs.slice(0, period).reduce((sum, item) => sum + item, 0) / period
  for (let i = period; i < dxs.length; i += 1) value = (value * (period - 1) + dxs[i]) / period
  return value
}

export function donchian(candles, period = 20) {
  if (candles.length < period) return null
  const window = candles.slice(-period)
  const high = Math.max(...window.map(candle => candle[2]))
  const low = Math.min(...window.map(candle => candle[3]))
  return { high, low, mid: (high + low) / 2, widthPct: low ? ((high - low) / low) * 100 : null }
}

/** Percentile rank (0..100) of the newest sample inside the lookback window. */
export function percentileRank(series, lookback = 100) {
  if (series.length < 5) return null
  const window = series.slice(-lookback).filter(value => Number.isFinite(value))
  if (window.length < 5) return null
  const newest = window[window.length - 1]
  const below = window.filter(value => value <= newest).length
  return (below / window.length) * 100
}

/** Rolling realised volatility (%) from closes. */
export function realisedVol(values, period = 24) {
  if (values.length <= period) return null
  const returns = []
  for (let i = values.length - period; i < values.length; i += 1) {
    if (i === 0) continue
    returns.push(Math.log(values[i] / values[i - 1]))
  }
  if (returns.length < 2) return null
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1)
  return Math.sqrt(variance) * 100
}

/** Linear-regression slope in % per bar. */
export function slopePct(values, period = 20) {
  if (values.length < period) return null
  const window = values.slice(-period)
  const n = window.length
  const meanX = (n - 1) / 2
  const meanY = window.reduce((sum, value) => sum + value, 0) / n
  let numerator = 0
  let denominator = 0
  for (let i = 0; i < n; i += 1) {
    numerator += (i - meanX) * (window[i] - meanY)
    denominator += (i - meanX) ** 2
  }
  if (!denominator) return null
  const slope = numerator / denominator
  return meanY ? (slope / meanY) * 100 : null
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function pctChange(values, back = 1) {
  if (values.length <= back) return null
  const from = values[values.length - 1 - back]
  if (!from) return null
  return ((values[values.length - 1] - from) / Math.abs(from)) * 100
}

/** Everything the strategies need, computed once per bar set. */
export function featureSet(candles) {
  const closes = candles.map(candle => candle[4])
  const price = closes[closes.length - 1] ?? null
  const atrValue = atr(candles, 14)
  const bb = bollinger(closes, 20, 2)
  const donch = donchian(candles, 20)
  const ema20Series = emaSeries(closes, 20)
  const ema50Series = emaSeries(closes, 50)
  const ema200Series = emaSeries(closes, 200)
  const ema20 = last(ema20Series)
  const ema50 = last(ema50Series)
  const ema200 = last(ema200Series)
  const widths = []
  for (let index = 19; index < closes.length; index += 1) {
    const window = closes.slice(index - 19, index + 1)
    const mid = window.reduce((sum, item) => sum + item, 0) / window.length
    const sd = Math.sqrt(window.reduce((sum, item) => sum + (item - mid) ** 2, 0) / window.length)
    if (mid > 0) widths.push((sd * 4) / mid * 100)
  }
  const widthPctile = widths.length ? percentileRank(widths, 100) : null
  return {
    price,
    closes,
    ema20,
    ema50,
    ema200,
    ema20Series,
    ema50Series,
    ema200Series,
    emaGapPct: ema20 !== null && ema50 !== null && ema50 > 0 ? (ema20 / ema50 - 1) * 100 : null,
    rsi: rsi(closes, 14),
    atr: atrValue,
    atrPct: atrValue && price ? (atrValue / price) * 100 : null,
    bb,
    adx: adx(candles, 14),
    donchian: donch,
    donchWidthPct: donch && donch.high > 0 ? ((donch.high - donch.low) / price) * 100 : null,
    vol: realisedVol(closes, 24),
    slope: slopePct(closes, 20),
    ret1: pctChange(closes, 1),
    ret6: pctChange(closes, 6),
    ret24: pctChange(closes, 24),
    widthPctile,
    bbWidthPct: bb?.width ?? null,
    bbWidthPctile: widthPctile,
    atrPctile: percentRankOfAtr(candles),
    volumeZ: null,
  }
}

/** Percentile of the current ATR(14) inside its own recent history. */
function percentRankOfAtr(candles) {
  if (candles.length < 40) return null
  const history = []
  for (let index = 20; index <= candles.length; index += 1) {
    const value = atr(candles.slice(0, index), 14)
    if (value !== null && value > 0) history.push(value)
  }
  if (history.length < 10) return null
  const current = history[history.length - 1]
  return percentileRank(history.slice(-120), 100) ?? (history.filter(value => value <= current).length / history.length) * 100
}
