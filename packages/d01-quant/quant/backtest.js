/**
 * Walk-forward backtest.
 *
 * For every bar we rebuild the same context the live engine would have seen at
 * that moment (features, regime, Chan structure, combination), then let one
 * position at a time live until its stop, trailing stop or target is touched.
 * No look-ahead: each decision only uses bars up to and including the current
 * one.
 *
 * The point is not to prove the rules make money; it is to show, per regime,
 * where they earn and where they bleed, so weight changes are evidence-driven.
 *
 * It must stay honest about what it does *not* model: one position at a time
 * (live runs up to six), no funding payments, no A-share T+1 or price limits,
 * and no brain overlay. Everything it *can* share with live — the strategy
 * library's enabled set and weights, the fee settings, the trailing-stop
 * rules — is passed in from the running config and echoed back in `applied`.
 */

import { featureSet } from './indicators.js'
import { classifyRegimeStatic } from './regime.js'
import { analyze as chanAnalyze } from './chan.js'
import { combine } from './strategies.js'
import { reverseDirection } from './signal-transform.js'

const FEE_BPS = 4
const SLIPPAGE_BPS = 2

function statsFrom(trades) {
  const wins = trades.filter(trade => trade.pnl > 0)
  const losses = trades.filter(trade => trade.pnl <= 0)
  const grossWin = wins.reduce((sum, trade) => sum + trade.pnl, 0)
  const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + trade.pnl, 0))
  const equityCurve = []
  let equity = 100
  for (const trade of trades) {
    equity += trade.pnl
    equityCurve.push(equity)
  }
  let peak = 100
  let maxDrawdown = 0
  for (const value of equityCurve) {
    peak = Math.max(peak, value)
    maxDrawdown = Math.max(maxDrawdown, (peak - value) / peak)
  }
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? Number(((wins.length / trades.length) * 100).toFixed(1)) : null,
    avgWin: wins.length ? Number((grossWin / wins.length).toFixed(2)) : null,
    avgLoss: losses.length ? Number((grossLoss / losses.length).toFixed(2)) : null,
    profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : null,
    expectancy: trades.length ? Number(((grossWin - grossLoss) / trades.length).toFixed(2)) : null,
    totalPnlPct: Number((equity - 100).toFixed(2)),
    maxDrawdownPct: Number((maxDrawdown * 100).toFixed(2)),
  }
}

/**
 * @param {number[][]} candles  OHLCV array
 * @param {{ key?: string, warmup?: number, threshold?: number, chan?: boolean,
 *           extras?: object, step?: number, fees?: object, trail?: object,
 *           strategies?: { disabled?: string[], weights?: Record<string, number> } }} options
 */
export function fundingCostPct(side, bars, fundingBps8h = 0, intervalMinutes = 60) {
  const sign = side === 'long' ? 1 : -1
  const hours = Math.max(0, Number(bars) || 0) * Math.max(1, Number(intervalMinutes) || 60) / 60
  // Positive funding is paid by longs and received by shorts.
  return -sign * (Math.max(0, Number(fundingBps8h) || 0) / 100) * (hours / 8)
}

export function backtest(candles, options = {}) {
  const warmup = options.warmup ?? 120
  const threshold = options.threshold ?? 0.24
  const stride = Math.max(1, options.step ?? 1)
  const startIndex = Math.max(warmup, Number(options.startIndex ?? warmup))
  const fundingBps8h = Math.max(0, Number(options.fees?.fundingBps8h ?? options.fundingBps8h ?? 0) || 0)
  const intervalMinutes = Math.max(1, Number(options.intervalMinutes ?? 60) || 60)
  const useChan = options.chan === true
  const extras = options.extras ?? undefined
  const disabled = new Set((options.strategies?.disabled ?? []).map(String))
  const weights = options.strategies?.weights ?? {}
  const takerBps = Number(options.fees?.takerBps ?? FEE_BPS)
  const slippageBps = Number(options.fees?.slippageBps ?? SLIPPAGE_BPS)
  const trailCfg = options.trail === false || options.trail?.enabled === false
    ? null
    : {
      beAtR: Number(options.trail?.beAtR ?? 1) || 1,
      trailAtR: Number(options.trail?.trailAtR ?? 1.6) || 1.6,
      trailR: Number(options.trail?.trailR ?? 0.8) || 0.8,
    }
  const trades = []
  const byRegime = {}
  const trailEvents = []
  let open = null
  let equity = 100

  const close = (price, reason, index) => {
    if (!open) return
    const sign = open.side === 'long' ? 1 : -1
    const gross = ((price - open.entry) / open.entry) * 100 * sign
    const costPct = (takerBps * 2 + slippageBps) / 100
    const funding = fundingCostPct(open.side, index - open.index, fundingBps8h, intervalMinutes)
    const pnl = gross - costPct + funding
    equity += pnl
    const trade = {
      side: open.side,
      entry: open.entry,
      exit: price,
      entryIndex: open.index,
      exitIndex: index,
      bars: index - open.index,
      pnl: Number(pnl.toFixed(3)),
      funding: Number(funding.toFixed(3)),
      reason,
      regime: open.regime,
      conviction: open.conviction,
      peakR: Number((open.peakR ?? 0).toFixed(2)),
      trail: open.trail ?? 'none',
    }
    trades.push(trade)
    const bucket = byRegime[trade.regime] ?? { trades: 0, wins: 0, pnl: 0 }
    bucket.trades += 1
    bucket.pnl = Number((bucket.pnl + pnl).toFixed(3))
    if (pnl > 0) bucket.wins += 1
    byRegime[trade.regime] = bucket
    open = null
  }

  for (let index = startIndex; index < candles.length; index += 1) {
    const window = candles.slice(0, index + 1)
    const bar = candles[index]
    if (open) {
      const sign = open.side === 'long' ? 1 : -1
      // Trailing stop first: the same 1R break-even, 1.6R-then-0.8R rule the
      // paper book uses, so the replay can be compared with the live run.
      if (trailCfg) {
        const distance = open.stopDistance
        if (distance > 0) {
          const extreme = sign > 0 ? bar[2] : bar[3]
          const gainR = ((extreme - open.entry) * sign) / distance
          if (gainR > (open.peakR ?? 0)) open.peakR = gainR
          const peakR = open.peakR ?? 0
          if (peakR >= trailCfg.trailAtR) {
            const next = extreme - sign * trailCfg.trailR * distance
            const better = sign > 0 ? next > open.stop : next < open.stop
            if (better) {
              open.stop = Number(next.toFixed(6))
              if (open.trail !== 'trail') trailEvents.push({ index, mode: 'trail', r: Number(peakR.toFixed(2)) })
              open.trail = 'trail'
            }
          } else if (peakR >= trailCfg.beAtR) {
            const better = sign > 0 ? open.entry > open.stop : open.entry < open.stop
            if (better) {
              open.stop = open.entry
              if (!open.trail) trailEvents.push({ index, mode: 'breakeven', r: Number(peakR.toFixed(2)) })
              open.trail = open.trail ?? 'breakeven'
            }
          }
        }
      }
      if (sign > 0 && bar[3] <= open.stop) close(open.stop, open.trail === 'trail' ? 'stop-trail' : open.trail === 'breakeven' ? 'stop-breakeven' : 'stop', index)
      else if (sign < 0 && bar[2] >= open.stop) close(open.stop, open.trail === 'trail' ? 'stop-trail' : open.trail === 'breakeven' ? 'stop-breakeven' : 'stop', index)
      else if (sign > 0 && bar[2] >= open.target) close(open.target, 'target', index)
      else if (sign < 0 && bar[3] <= open.target) close(open.target, 'target', index)
      if (open) continue
    }
    if ((index - warmup) % stride !== 0) continue
    const features = featureSet(window)
    if (!features.price || !features.atr) continue
    const regime = classifyRegimeStatic(features)
    const chan = useChan ? chanAnalyze(window) : undefined
    const combined = combine({ features, candles: window, regime, extras, chan }, { threshold, disabled: [...disabled], weights })
    // Shadow mode: reverse every entry direction so a strategy and its mirror
    // can be compared on the same bars without re-running the whole engine.
    const direction = options.transformMode === 'reverse'
      ? reverseDirection(combined.direction)
      : combined.direction
    if (direction === 'flat' || combined.conviction < threshold) continue
    const sign = direction === 'long' ? 1 : -1
    const stopDistance = Math.max(features.atr * 1.35, features.price * 0.0025)
    open = {
      side: direction,
      entry: features.price,
      stop: features.price - sign * stopDistance,
      target: features.price + sign * stopDistance * 2.1,
      stopDistance,
      peakR: 0,
      trail: 'none',
      index,
      regime: regime.id,
      conviction: combined.conviction,
    }
  }
  if (open) close(candles[candles.length - 1][4], 'eod', candles.length - 1)

  const reasons = {}
  for (const trade of trades) reasons[trade.reason] = (reasons[trade.reason] ?? 0) + 1

  return {
    key: options.key ?? null,
    from: candles[startIndex - 1]?.[0] ?? null,
    to: candles[candles.length - 1]?.[0] ?? null,
    bars: candles.length - startIndex,
    threshold,
    // What this replay actually shared with the running machine, so the panel
    // can say so instead of implying "same rules" without qualification.
    applied: {
      threshold,
      stride,
      chan: useChan,
      transformMode: options.transformMode === 'reverse' ? 'reverse' : 'normal',
      fees: { takerBps, slippageBps, fundingBps8h, intervalMinutes },
      trail: trailCfg,
      disabled: [...disabled],
      weights,
      singlePosition: true,
      fundingAware: fundingBps8h > 0,
      brainOverlay: false,
    },
    trailEvents: trailEvents.length,
    reasons,
    // 1.0.108: regime-conditioned comparisons for experience validation.
    byRegime,
    ...(options.includeTrades === true ? { tradeList: trades } : {}),
    ...statsFrom(trades),
  }
}
