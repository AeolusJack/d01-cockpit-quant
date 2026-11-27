/**
 * Walk-forward backtest.
 *
 * For every bar we rebuild the same context the live engine would have seen at
 * that moment (features, regime, Chan structure, combination), then let one
 * position at a time live until its stop or target is touched. No look-ahead:
 * each decision only uses bars up to and including the current one.
 *
 * The point is not to prove the rules make money; it is to show, per regime,
 * where they earn and where they bleed, so weight changes are evidence-driven.
 */

import { featureSet } from './indicators.js'
import { classifyRegimeStatic } from './regime.js'
import { analyze as chanAnalyze } from './chan.js'
import { combine } from './strategies.js'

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
 *           extras?: object, risk?: number, step?: number }} options
 */
export function backtest(candles, options = {}) {
  const warmup = options.warmup ?? 120
  const threshold = options.threshold ?? 0.24
  const stride = Math.max(1, options.step ?? 1)
  const useChan = options.chan === true
  const extras = options.extras ?? undefined
  const trades = []
  const byRegime = {}
  let open = null
  let equity = 100

  const close = (price, reason, index) => {
    if (!open) return
    const sign = open.side === 'long' ? 1 : -1
    const gross = ((price - open.entry) / open.entry) * 100 * sign
    const costPct = (FEE_BPS * 2 + SLIPPAGE_BPS) / 100
    const pnl = gross - costPct
    equity += pnl
    const trade = {
      side: open.side,
      entry: open.entry,
      exit: price,
      entryIndex: open.index,
      exitIndex: index,
      bars: index - open.index,
      pnl: Number(pnl.toFixed(3)),
      reason,
      regime: open.regime,
      conviction: open.conviction,
    }
    trades.push(trade)
    const bucket = byRegime[trade.regime] ?? { trades: 0, wins: 0, pnl: 0 }
    bucket.trades += 1
    bucket.pnl = Number((bucket.pnl + pnl).toFixed(3))
    if (pnl > 0) bucket.wins += 1
    byRegime[trade.regime] = bucket
    open = null
  }

  for (let index = warmup; index < candles.length; index += 1) {
    const window = candles.slice(0, index + 1)
    const bar = candles[index]
    if (open) {
      const sign = open.side === 'long' ? 1 : -1
      if (sign > 0 && bar[3] <= open.stop) close(open.stop, 'stop', index)
      else if (sign < 0 && bar[2] >= open.stop) close(open.stop, 'stop', index)
      else if (sign > 0 && bar[2] >= open.target) close(open.target, 'target', index)
      else if (sign < 0 && bar[3] <= open.target) close(open.target, 'target', index)
      if (open) continue
    }
    if ((index - warmup) % stride !== 0) continue
    const features = featureSet(window)
    if (!features.price || !features.atr) continue
    const regime = classifyRegimeStatic(features)
    const chan = useChan ? chanAnalyze(window) : undefined
    const combined = combine({ features, candles: window, regime, extras, chan }, { threshold })
    if (combined.direction === 'flat' || combined.conviction < threshold) continue
    const sign = combined.direction === 'long' ? 1 : -1
    const stopDistance = Math.max(features.atr * 1.35, features.price * 0.0025)
    open = {
      side: combined.direction,
      entry: features.price,
      stop: features.price - sign * stopDistance,
      target: features.price + sign * stopDistance * 2.1,
      index,
      regime: regime.id,
      conviction: combined.conviction,
    }
  }
  if (open) close(candles[candles.length - 1][4], 'eod', candles.length - 1)

  return {
    key: options.key ?? null,
    from: candles[warmup]?.[0] ?? null,
    to: candles[candles.length - 1]?.[0] ?? null,
    bars: candles.length - warmup,
    threshold,
    ...statsFrom(trades),
    byRegime: Object.entries(byRegime).map(([regime, bucket]) => ({
      regime,
      trades: bucket.trades,
      winRate: Number(((bucket.wins / bucket.trades) * 100).toFixed(1)),
      pnl: bucket.pnl,
    })).sort((a, b) => b.trades - a.trades),
    trades: trades.slice(-40),
  }
}
