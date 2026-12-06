/**
 * Strategy library — seven independent rules plus a regime-aware combiner.
 *
 * Why a library instead of one model: each rule encodes a different market
 * assumption (trend continues / range reverts / shock overshoots / crowding
 * unwinds …). None of them works all the time, so the engine never picks one:
 * every rule votes on every tick, and the combiner scales each vote by how
 * well that rule's assumption matches the *current* regime. When the regime
 * flips, the weights flip with it — that is the "strategy switching" the
 * panel reports, and it is deliberately fast (the regime has its own
 * two-tick hysteresis instead of a slow model refit).
 *
 * Every rule has the same shape so the UI can show them side by side:
 *   score(ctx) -> { direction, strength, reason, levels? }
 *     direction  1 long, -1 short, 0 no opinion
 *     strength   0..1  how strongly the rule holds that view
 */

import { atr, bollinger, donchian, ema, rsi, slopePct } from './indicators.js'

const clamp = (value, low, high) => Math.min(high, Math.max(low, value))

function volumeRatio(candles, lookback = 20) {
  const slice = candles.slice(-lookback - 1, -1)
  if (!slice.length) return 1
  const avg = slice.reduce((sum, bar) => sum + (bar[5] || 0), 0) / slice.length
  const last = candles[candles.length - 1]?.[5] ?? 0
  return avg > 0 ? last / avg : 1
}

function barShape(candle) {
  if (!candle) return { bullish: false, body: 0, upper: 0, lower: 0, range: 0 }
  const [, open, high, low, close] = candle
  const range = Math.max(high - low, 1e-9)
  const body = Math.abs(close - open) / range
  const upper = (high - Math.max(open, close)) / range
  const lower = (Math.min(open, close) - low) / range
  return { bullish: close > open, body, upper, lower, range }
}

/** 1) Trend continuation on a pullback into the 20-EMA. */
function trendPullback(ctx) {
  const { features: f, regime } = ctx
  if (!(regime.id === 'trendUp' || regime.id === 'trendDown')) {
    return { direction: 0, strength: 0.25, reason: 'noTrend' }
  }
  const dir = regime.id === 'trendUp' ? 1 : -1
  const atrValue = f.atr && f.atr > 0 ? f.atr : f.price * 0.01
  // signed distance from the 20-EMA in ATR units: negative = pulled back against the trend
  const stretch = ((f.price - f.ema20) / atrValue) * dir
  const structure = f.ema50 ? (dir > 0 ? f.ema20 >= f.ema50 * 0.999 : f.ema20 <= f.ema50 * 1.001) : true
  const rsiOk = dir > 0 ? f.rsi >= 35 && f.rsi <= 74 : f.rsi >= 26 && f.rsi <= 65
  const slopeAgrees = dir > 0 ? (f.slope ?? 0) > 0 : (f.slope ?? 0) < 0
  const penalty = slopeAgrees ? 0 : 0.1
  if (!structure) return { direction: 0, strength: 0.2, reason: 'structureBroken' }
  if (stretch < -2.5) return { direction: 0, strength: 0.25, reason: 'tooDeep' }
  if (stretch > 2.2) return { direction: 0, strength: 0.15, reason: 'tooExtended' }
  if (!rsiOk) return { direction: 0, strength: 0.2, reason: 'rsiStretched' }
  const quality = 1 - Math.min(1, Math.abs(stretch - 0.2) / 2.2)
  const strength = clamp(0.42 + quality * 0.3 + ((f.adx ?? 20) - 20) / 120 - penalty, 0.28, 0.92)
  return {
    direction: dir,
    strength,
    reason: stretch < 0.4 ? 'pullbackToEma' : 'trendRiding',
  }
}

/** 2) Donchian breakout — momentum ignition out of a compressed range. */
function breakRange(ctx) {
  const { features: f, candles, regime } = ctx
  const don = f.donchian
  if (!don || !f.price) return null
  const vr = volumeRatio(candles)
  const pad = (f.atrPct ?? 1) * 0.15 / 100
  const breakUp = f.price >= don.high * (1 - pad)
  const breakDown = f.price <= don.low * (1 + pad)
  if (breakUp && regime.id !== 'trendDown') {
    const strength = clamp(0.4 + (vr - 1) * 0.25 + ((f.atrPctile ?? 50) - 50) / 200, 0.25, 0.9)
    return { direction: 1, strength, reason: vr > 1.2 ? 'breakoutVolume' : 'breakout' }
  }
  if (breakDown && regime.id !== 'trendUp') {
    const strength = clamp(0.4 + (vr - 1) * 0.25, 0.25, 0.9)
    return { direction: -1, strength, reason: vr > 1.2 ? 'breakdownVolume' : 'breakdown' }
  }
  // price coiling right under the channel high inside an uptrend
  const roomUp = (don.high - f.price) / f.price
  const roomDown = (f.price - don.low) / f.price
  const atrFrac = (f.atrPct ?? 1) / 100
  if (regime.id === 'trendUp' && roomUp <= atrFrac * 0.8) {
    return { direction: 1, strength: 0.35, reason: 'pressureOnHigh' }
  }
  if (regime.id === 'trendDown' && roomDown <= atrFrac * 0.8) {
    return { direction: -1, strength: 0.35, reason: 'pressureOnLow' }
  }
  return { direction: 0, strength: 0.15, reason: 'insideRange' }
}

/** 3) Bollinger mean reversion — only trusted when the tape is actually ranging. */
function meanReversion(ctx) {
  const { features: f, regime } = ctx
  const bb = f.bb
  if (!bb || !bb.width) return null
  const z = (f.price - bb.mid) / ((bb.upper - bb.lower) / 4 || 1)
  if (regime.id === 'trendUp' || regime.id === 'trendDown') {
    return { direction: 0, strength: 0.15, reason: 'trendIgnoresReversion' }
  }
  if (z >= 1.85 && f.rsi >= 66) return { direction: -1, strength: clamp(0.35 + (Math.abs(z) - 1.8) * 0.5, 0.3, 0.85), reason: 'overboughtFade' }
  if (z <= -1.85 && f.rsi <= 34) return { direction: 1, strength: clamp(0.35 + (Math.abs(z) - 1.8) * 0.5, 0.3, 0.85), reason: 'oversoldFade' }
  return { direction: 0, strength: 0.2, reason: 'insideBands' }
}

/** 4) Shock fade — after a violent move, bet on the overshoot, not the story. */
function shockFade(ctx) {
  const { features: f, candles } = ctx
  if (!Number.isFinite(f.ret24)) return null
  const shape = barShape(candles[candles.length - 1])
  const violent = Math.abs(f.ret24) >= 5 || (f.atrPctile ?? 0) >= 92
  if (!violent) return { direction: 0, strength: 0.1, reason: 'calm' }
  if (f.ret24 <= -5 && (shape.bullish || (f.rsi ?? 50) <= 26)) {
    return { direction: 1, strength: clamp(0.45 + (-f.ret24 - 5) / 25, 0.4, 0.9), reason: 'capitulationBounce' }
  }
  if (f.ret24 >= 5 && (!shape.bullish || (f.rsi ?? 50) >= 76)) {
    return { direction: -1, strength: clamp(0.45 + (f.ret24 - 5) / 25, 0.4, 0.9), reason: 'blowoffFade' }
  }
  return { direction: 0, strength: 0.2, reason: 'shockFollowThrough' }
}

/**
 * 5) Funding / crowding — the "big money harvesting the crowd" rule.
 * Extremes in funding or account ratio mean one side is paying to hold a
 * position; historically that side gets squeezed first.
 */
function fundingCrowding(ctx) {
  const { extras } = ctx
  if (!extras) return null
  const apr = Number.isFinite(extras.fundingApr) ? extras.fundingApr : null
  const ratio = Number.isFinite(extras.longRatio) ? extras.longRatio : null
  if (apr === null && ratio === null) return { direction: 0, strength: 0, reason: 'noDerivatives' }
  const hotLongs = (apr !== null && apr >= 45) || (ratio !== null && ratio >= 0.72)
  const hotShorts = (apr !== null && apr <= -45) || (ratio !== null && ratio <= 0.28)
  if (hotLongs && (ratio === null || ratio >= 0.62)) {
    const strength = clamp(0.4 + Math.max(0, (apr ?? 0) - 45) / 200 + Math.max(0, (ratio ?? 0.6) - 0.7), 0.3, 0.9)
    return { direction: -1, strength, reason: 'longsPaying' }
  }
  if (hotShorts && (ratio === null || ratio <= 0.38)) {
    const strength = clamp(0.4 + Math.max(0, -(apr ?? 0) - 45) / 200, 0.3, 0.9)
    return { direction: 1, strength, reason: 'shortsPaying' }
  }
  if (extras.oiChange24h !== null && Math.abs(extras.oiChange24h) >= 12) {
    const dir = (extras.oiChange24h > 0 ? 1 : -1) * (extras.pricePct >= 0 ? 1 : -1)
    return { direction: dir, strength: 0.4, reason: 'openInterestSurge' }
  }
  return { direction: 0, strength: 0.15, reason: 'balanced' }
}

/**
 * 6) Event drift — a gappy open with abnormal volume marks a repricing;
 * the first hour usually keeps going (post-earnings / headline drift).
 */
function eventDrift(ctx) {
  const { candles, features: f } = ctx
  if (candles.length < 2) return null
  const prev = candles[candles.length - 2]
  const last = candles[candles.length - 1]
  const gap = prev[4] > 0 ? (last[1] / prev[4] - 1) * 100 : 0
  const vr = volumeRatio(candles)
  const bias = ctx.market?.events?.score
  // 已确认事件的方向先进入，但没有价格确认时只给低强度，不替代技术面。
  if (Math.abs(gap) < 1.2 || vr < 1.4) {
    if (bias != null && Math.abs(bias) >= 0.18) {
      return { direction: Math.sign(bias), strength: clamp(0.3 + Math.abs(bias) * 0.45, 0.3, 0.72), reason: 'confirmedEventBias', note: `confirmed events ${ctx.market.events.count}` }
    }
    return { direction: 0, strength: 0.1, reason: 'noEvent' }
  }
  const dir = gap > 0 ? 1 : -1
  let strength = clamp(0.35 + Math.abs(gap) / 12 + (vr - 1.4) * 0.2, 0.3, 0.9)
  if (bias != null && Math.sign(bias) === dir) strength = clamp(strength + Math.min(0.1, Math.abs(bias) * 0.15), 0.3, 0.95)
  if (bias != null && Math.sign(bias) === -dir && Math.abs(bias) > 0.25) strength = clamp(strength - 0.12, 0.2, 0.7)
  return { direction: dir, strength, reason: gap > 0 ? 'gapUpDrift' : 'gapDownDrift' }
}

/**
 * 8) Capital follow — small accounts follow where the big money is actually
 * rotating, not where a single chart looks pretty. Uses the world flow view:
 * score = broad money pressure, breadth = participation, leaders/laggards.
 */
function capitalFollow(ctx) {
  const flow = ctx.market?.flow
  const f = ctx.features
  if (!flow || flow.score == null) return { direction: 0, strength: 0, reason: 'noFlow' }
  const heat = Number(flow.score)
  const pct = Number.isFinite(f.ret24) ? f.ret24 : 0
  const broad = Number(flow.breadth ?? 0.5)
  if (heat > 0.08 && pct > 0 && broad > 0.5) {
    return { direction: 1, strength: clamp(0.32 + heat * 0.6 + Math.min(0.18, pct / 20), 0.3, 0.88), reason: 'followInflow', note: flow.side }
  }
  if (heat < -0.08 && pct < 0 && broad < 0.5) {
    return { direction: -1, strength: clamp(0.32 + Math.abs(heat) * 0.6 + Math.min(0.18, Math.abs(pct) / 20), 0.3, 0.88), reason: 'followOutflow', note: flow.side }
  }
  return { direction: 0, strength: 0.12, reason: 'flowDivergent' }
}

/**
 * 9) Anti-quant — the book can be hunted. Extreme crowding plus a wick through
 * the obvious stop level is the footprint of a stop run; trade the reclaim, not
 * the first break. If the crowd is long and price leaves an upper wick after a
 * run-up, that is distribution, not a breakout.
 */
function antiQuant(ctx) {
  const { extras, features: f, candles } = ctx
  if (!extras || candles.length < 2) return null
  const ratio = Number.isFinite(extras.longRatio) ? extras.longRatio : null
  const apr = Number.isFinite(extras.fundingApr) ? extras.fundingApr : null
  if (ratio == null && apr == null) return { direction: 0, strength: 0, reason: 'noDerivatives' }
  const shape = barShape(candles[candles.length - 1])
  const ret = Number.isFinite(f.ret24) ? f.ret24 : 0
  const hotLongs = (ratio != null && ratio >= 0.72) || (apr != null && apr >= 60)
  const hotShorts = (ratio != null && ratio <= 0.28) || (apr != null && apr <= -60)
  const sweepDown = shape.lower >= 0.42 && shape.body < 0.55 && ret < -0.6
  const sweepUp = shape.upper >= 0.42 && shape.body < 0.55 && ret > 0.6
  if (hotLongs && sweepDown) return { direction: 1, strength: clamp(0.5 + shape.lower * 0.35, 0.45, 0.88), reason: 'longStopHuntReclaim' }
  if (hotLongs && sweepUp) return { direction: -1, strength: clamp(0.46 + shape.upper * 0.35, 0.4, 0.85), reason: 'longTrapDistribution' }
  if (hotShorts && sweepUp) return { direction: -1, strength: clamp(0.48 + shape.upper * 0.32, 0.42, 0.86), reason: 'shortSqueezeFade' }
  if (hotShorts && sweepDown) return { direction: 1, strength: clamp(0.46 + shape.lower * 0.3, 0.4, 0.82), reason: 'shortStopHuntReclaim' }
  return { direction: 0, strength: 0.1, reason: 'noHuntPattern' }
}

/** 7) Chan theory buy/sell points — A-share structure signal. */
function chanPoints(ctx) {
  const chan = ctx.chan
  if (!chan || !Array.isArray(chan.points) || !chan.points.length) {
    return { direction: 0, strength: 0, reason: 'noChan' }
  }
  const lastIndex = ctx.candles.length - 1
  const recent = chan.points.filter(point => lastIndex - point.index <= 6)
  if (!recent.length) return { direction: 0, strength: 0.1, reason: 'noFreshPoint' }
  const point = recent[recent.length - 1]
  const bullish = point.type.startsWith('buy')
  const grade = Number(point.type.slice(-1)) || 1
  const strength = clamp(0.85 - (grade - 1) * 0.12 - (lastIndex - point.index) * 0.04, 0.3, 0.95)
  return {
    direction: bullish ? 1 : -1,
    strength,
    reason: point.type,
    levels: { price: point.price, ts: point.ts },
    note: point.note,
  }
}

export const STRATEGIES = [
  {
    id: 'trend',
    family: 'trend',
    name: { zh: '趋势回踩', en: 'Trend pullback' },
    explain: {
      zh: '当行情在涨（或跌）而价格回踩到 20 日均线附近时顺势买入（卖出）。逻辑：趋势里回踩是给上车机会，追高反而危险。',
      en: 'In a trend, buy the pullback into the 20-EMA instead of chasing the breakout.',
    },
    score: trendPullback,
  },
  {
    id: 'breakout',
    family: 'momentum',
    name: { zh: '区间突破', en: 'Range breakout' },
    explain: {
      zh: '价格冲出最近 20 根 K 线的最高/最低点，并且成交量放大时跟进。逻辑：横盘越久，突破后的第一段往往最快。',
      en: 'Follow a close beyond the 20-bar Donchian channel when volume expands.',
    },
    score: breakRange,
  },
  {
    id: 'reversion',
    family: 'reversion',
    name: { zh: '均值回归', en: 'Mean reversion' },
    explain: {
      zh: '价格偏离布林带太远（涨太猛或跌太狠）就反向做，赌它回到中轨。逻辑：震荡市里「极端」比「趋势」更容易回归。',
      en: 'Fade a 2-sigma Bollinger stretch back toward the mid band while the tape ranges.',
    },
    score: meanReversion,
  },
  {
    id: 'shock',
    family: 'event',
    name: { zh: '冲击反手', en: 'Shock fade' },
    explain: {
      zh: '一天里暴涨暴跌超过 5% 时，等第一根反向的 K 线出现再做反向。逻辑：恐慌和亢奋的最后一棒经常是错的，赚的是「过度反应」的钱。',
      en: 'After a >5% single-day move, trade the first reversal candle rather than the story.',
    },
    score: shockFade,
  },
  {
    id: 'funding',
    family: 'derivatives',
    name: { zh: '费率拥挤', en: 'Funding crowding' },
    explain: {
      zh: '看合约里谁在付钱给谁：多头付高额资金费、或做多账户占比超过 72%，往往说明多头太拥挤，容易被反向收割；空头拥挤时反过来。',
      en: 'Fade the side that pays funding or owns >72% of accounts — crowded books get harvested.',
    },
    score: fundingCrowding,
  },
  {
    id: 'event',
    family: 'event',
    name: { zh: '事件漂移', en: 'Event drift' },
    explain: {
      zh: '开盘跳空超过 1.2% 且成交量翻倍，说明有新闻或财报在重新定价，顺着跳空方向做，赚开盘后惯性的那段。',
      en: 'A gap >1.2% on triple-normal volume marks a repricing; ride the first-hour drift.',
    },
    score: eventDrift,
  },
  {
    id: 'capital',
    family: 'flow',
    name: { zh: '资金跟随', en: 'Capital follow' },
    explain: {
      zh: '不猜顶底，先看钱往哪走：全球资金博弈为正、市场宽度过半、标的当日同向上涨才做多；资金流出且标的同向下跌才做空。小资金的优势是转身快，不是逆势接刀。',
      en: 'Follow broad money pressure and participation; only trade with both flow and price agreeing.',
    },
    score: capitalFollow,
  },
  {
    id: 'antiQuant',
    family: 'derivatives',
    name: { zh: '反量化狙击', en: 'Anti-quant hunt' },
    explain: {
      zh: '当多头/空头极度拥挤，价格又插针扫过最明显的止损位后收回，说明这一下是冲着止损去的：做收回方向，不做第一根破位。若拥挤多头在拉升后留长上影，则视为派发。',
      en: 'Fade the stop-run reclaim after a wick through the obvious level; treat an upper wick after crowded longs as distribution.',
    },
    score: antiQuant,
  },
  {
    id: 'chan',
    family: 'structure',
    name: { zh: '缠论买点', en: 'Chan points' },
    explain: {
      zh: '用缠论的笔和中枢找「一买/二买/三买」（背驰后的转折与回抽确认），只在 A 股用。逻辑：结构走完，位置比幅度更重要。',
      en: 'Chan theory strokes and centers locate first/second/third buy points; A-shares only.',
    },
    score: chanPoints,
  },
]

/**
 * Any rule — built in or dropped in by the operator — may hand back a plain
 * number, a boolean, or a half-filled object. One bad shape used to throw inside
 * the combine loop and take every instrument down with it (the panel then showed
 * no stages and no signals at all), so every result is normalised here and
 * anything unusable is skipped instead of thrown.
 */
function normalizeScore(result) {
  if (result === null || result === undefined) return null
  if (typeof result === 'number') {
    if (!Number.isFinite(result)) return null
    return { direction: Math.sign(result), strength: Math.min(1, Math.abs(result)), reason: 'customScore', note: null }
  }
  if (typeof result === 'boolean') {
    return { direction: result ? 1 : 0, strength: result ? 1 : 0, reason: 'customScore', note: null }
  }
  if (typeof result !== 'object') return null
  const rawDirection = Number(result.direction)
  const rawStrength = Number(result.strength)
  const hasDirection = Number.isFinite(rawDirection)
  const hasStrength = Number.isFinite(rawStrength)
  if (!hasDirection && !hasStrength) return null
  const direction = hasDirection ? Math.max(-1, Math.min(1, rawDirection)) : Math.sign(rawStrength)
  const strength = hasStrength ? Math.min(1, Math.abs(rawStrength)) : Math.abs(direction)
  return { direction, strength, reason: result.reason ?? null, note: result.note ?? null }
}

/** How much each rule is trusted in each regime (0 = ignore, 1 = full). */
export const AFFINITY = {
  trendUp: { trend: 1, breakout: 0.75, reversion: 0.15, shock: 0.3, funding: 0.55, event: 0.5, capital: 0.85, antiQuant: 0.55, chan: 0.85 },
  trendDown: { trend: 1, breakout: 0.75, reversion: 0.15, shock: 0.3, funding: 0.55, event: 0.5, capital: 0.85, antiQuant: 0.55, chan: 0.85 },
  range: { trend: 0.25, breakout: 0.45, reversion: 1, shock: 0.2, funding: 0.5, event: 0.4, capital: 0.55, antiQuant: 0.7, chan: 0.7 },
  squeeze: { trend: 0.2, breakout: 1, reversion: 0.45, shock: 0.25, funding: 0.5, event: 0.6, capital: 0.6, antiQuant: 0.9, chan: 0.6 },
  shock: { trend: 0.35, breakout: 0.3, reversion: 0.3, shock: 1, funding: 0.7, event: 0.85, capital: 0.65, antiQuant: 0.95, chan: 0.5 },
}

/**
 * Run every rule, weight it by regime affinity and return one net view.
 * `net` is a signed conviction in [-1, 1]: positive means long.
 */
export function combine(ctx, options = {}) {
  const threshold = Number.isFinite(options.threshold) ? options.threshold : 0.24
  const regimeId = ctx.regime?.id ?? 'range'
  const affinity = { ...(AFFINITY[regimeId] ?? AFFINITY.range) }
  if (options.affinityOverride) Object.assign(affinity, options.affinityOverride)
  const pool = options.extra?.length ? [...STRATEGIES, ...options.extra] : STRATEGIES
  const disabled = new Set((options.disabled ?? []).map(String))
  const tuning = options.weights ?? {}
  const contributions = []
  let weighted = 0
  let totalWeight = 0
  for (const strategy of pool) {
    if (disabled.has(strategy.id)) continue
    if (strategy.enabled === false) continue
    if (strategy.id === 'chan' && !ctx.chan) continue
    if (strategy.id === 'funding' && !ctx.extras) continue
    let result = null
    try {
      result = strategy.score(ctx)
    } catch {
      result = null
    }
    if (!result) continue
    // Trust = regime affinity × the operator's tuning × the rule's own weight.
    // Disabling a rule and nudging its weight are the two knobs the panel exposes,
    // so they have to be visible in this single multiplication.
    const base = strategy.affinity?.[regimeId] ?? affinity[strategy.id] ?? 0.4
    const tune = Number(tuning[strategy.id])
    const own = Number(strategy.weight)
    const weight = base
      * (Number.isFinite(tune) && tune >= 0 ? tune : 1)
      * (Number.isFinite(own) && own >= 0 ? own : 1)
    if (!(weight > 0)) continue
    const view = normalizeScore(result)
    if (!view) continue
    const signed = view.direction * view.strength
    weighted += signed * weight
    totalWeight += weight
    contributions.push({
      id: strategy.id,
      family: strategy.family,
      direction: view.direction,
      strength: Number(view.strength.toFixed(3)),
      weight: Number(weight.toFixed(3)),
      score: Number((signed * weight).toFixed(3)),
      reason: view.reason,
      note: view.note,
      custom: strategy.custom === true,
      file: strategy.file ?? null,
    })
  }
  const net = totalWeight > 0 ? clamp(weighted / totalWeight, -1, 1) : 0
  contributions.sort((a, b) => Math.abs(b.score) - Math.abs(a.score))
  const conviction = Math.abs(net)
  return {
    net: Number(net.toFixed(3)),
    direction: net >= threshold ? 'long' : net <= -threshold ? 'short' : 'flat',
    conviction: Number(conviction.toFixed(3)),
    contributions,
    weightedTotal: Number(weighted.toFixed(4)),
    weightTotal: Number(totalWeight.toFixed(4)),
    affinity,
  }
}

/**
 * Attach an executable plan to a combined view: stop from ATR, targets as a
 * multiple of the stop distance, size from a fixed risk budget.
 */
export function planFor({ net, direction }, { price, atrValue, risk = 100, targetMultiple = 2.1, stopMultiple = 1.35 }) {
  if (direction === 'flat' || !Number.isFinite(price)) return null
  const sign = direction === 'long' ? 1 : -1
  const stopDistance = Math.max((atrValue ?? price * 0.01) * stopMultiple, price * 0.0025)
  const stop = price - sign * stopDistance
  const target1 = price + sign * stopDistance * targetMultiple
  const target2 = price + sign * stopDistance * targetMultiple * 1.7
  const stopDistancePct = (stopDistance / price) * 100
  return {
    direction,
    entry: Number(price.toFixed(6)),
    stop: Number(stop.toFixed(6)),
    target1: Number(target1.toFixed(6)),
    target2: Number(target2.toFixed(6)),
    stopDistancePct: Number(stopDistancePct.toFixed(3)),
    riskReward: Number(targetMultiple.toFixed(2)),
    unitsPer10k: Number((100 / stopDistancePct).toFixed(1)),
    unitsPerRisk: Number((risk / stopDistancePct).toFixed(1)),
  }
}

export function catalog() {
  return STRATEGIES.map(strategy => ({
    id: strategy.id,
    family: strategy.family,
    name: strategy.name,
    explain: strategy.explain,
  }))
}
