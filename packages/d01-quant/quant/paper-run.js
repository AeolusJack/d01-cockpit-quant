/**
 * Paper execution replay (`run_paper`).
 *
 * Unlike `backtest.js` — a single-position walk-forward with a simplified
 * book — this runs the *real* paper book (`paper.step`) over historical bars.
 * That matters: the live engine and the replay then share the exact same
 * sizing, entry-cost charging, funding accrual, trailing-stop ladder and
 * stop/target/flip exits, so "what would the machine have done on these bars"
 * is answered by the same code that runs it.
 *
 * It is deliberately single-instrument (one key per call), no look-ahead (each
 * bar only sees bars up to and including itself), fully in-memory (it never
 * touches `paper.json`), and honest about what it cannot know: funding APR is
 * not present in OHLCV candles, so funding stays off; and there is no brain
 * overlay here.
 */

import { featureSet } from './indicators.js'
import { classifyRegimeStatic } from './regime.js'
import { analyze as chanAnalyze } from './chan.js'
import { combine } from './strategies.js'
import { reverseDirection } from './signal-transform.js'
import { step as paperStep, summarise as paperSummarise, PAPER_DEFAULTS } from './paper.js'

/**
 * @param {number[][]} candles  OHLCV array
 * @param {{ key?: string, label?: string, warmup?: number, threshold?: number,
 *           step?: number, chan?: boolean, transformMode?: string,
 *           startEquity?: number, fees?: object, trail?: object|false,
 *           strategies?: { disabled?: string[], weights?: Record<string, number> } }} options
 */
export function runPaper(candles = [], options = {}) {
  const warmup = Math.max(1, Number(options.warmup) || 120)
  const threshold = Number(options.threshold) || PAPER_DEFAULTS.threshold
  const stride = Math.max(1, options.step ?? 1)
  const useChan = options.chan === true
  const disabled = new Set((options.strategies?.disabled ?? []).map(String))
  const weights = options.strategies?.weights ?? {}
  const startEquity = Number(options.startEquity) > 0 ? Number(options.startEquity) : PAPER_DEFAULTS.startEquity
  const transformMode = options.transformMode === 'reverse' ? 'reverse' : 'normal'
  const fees = {
    takerBps: Number(options.fees?.takerBps ?? PAPER_DEFAULTS.feeBps),
    slippageBps: Number(options.fees?.slippageBps ?? PAPER_DEFAULTS.slippageBps),
    fundingAware: options.fees?.fundingAware ?? PAPER_DEFAULTS.fundingAware,
  }
  const trail = options.trail === false || options.trail?.enabled === false
    ? null
    : {
      beAtR: Number(options.trail?.beAtR ?? 1) || 1,
      trailAtR: Number(options.trail?.trailAtR ?? 1.6) || 1.6,
      trailR: Number(options.trail?.trailR ?? 0.8) || 0.8,
    }
  const key = options.key ?? 'paper'
  const label = options.label ?? key

  // Fresh in-memory book. It mirrors paper.blankState() without writing disk.
  const state = {
    version: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    startEquity,
    equity: startEquity,
    cash: startEquity,
    peakEquity: startEquity,
    positions: {},
    trades: [],
    curve: [],
  }

  for (let index = warmup; index < candles.length; index += 1) {
    const window = candles.slice(0, index + 1)
    const bar = candles[index]
    const features = featureSet(window)
    if (!features.price || !features.atr) continue
    if ((index - warmup) % stride !== 0) continue
    const regime = classifyRegimeStatic(features)
    const chan = useChan ? chanAnalyze(window) : undefined
    const combined = combine({ features, candles: window, regime, chan }, { threshold, disabled: [...disabled], weights })
    const raw = combined.direction
    const direction = raw === 'flat' ? null : (transformMode === 'reverse' ? reverseDirection(raw) : raw)
    const sign = direction === 'long' ? 1 : -1
    const stopDistance = Math.max(features.atr * 1.35, features.price * 0.0025)
    // Same update shape the live engine feeds paper.step.
    const observation = options.executionByTime?.[bar[0]] ?? {}
    const updates = [{
      limitPrice: observation.limitPrice, suspended: observation.suspended,
      lockedLimitUp: observation.lockedLimitUp, lockedLimitDown: observation.lockedLimitDown,
      key,
      label,
      price: features.price,
      high: bar[2],
      low: bar[3],
      atr: features.atr,
      regime: regime.id,
      conviction: combined.conviction,
      direction,
      stopDistance,
      stop: direction ? features.price - sign * stopDistance : null,
      target1: direction ? features.price + sign * stopDistance * 2.1 : null,
      target2: null,
      fundingApr: null,
    }]
    paperStep(state, updates, { threshold, ts: bar[0] ?? (Date.now() + index * 3600000), fees, trail })
  }

  const summary = paperSummarise(state)
  const reasons = {}
  for (const trade of state.trades) reasons[trade.reason] = (reasons[trade.reason] ?? 0) + 1

  return {
    key,
    from: candles[warmup]?.[0] ?? null,
    to: candles[candles.length - 1]?.[0] ?? null,
    bars: candles.length - warmup,
    applied: {
      threshold,
      stride,
      chan: useChan,
      transformMode,
      startEquity,
      fees,
      trail,
      fundingAware: fees.fundingAware,
      // Honest limitations, echoed so the caller never mistakes this for live.
      fundingSettled: false,
      brainOverlay: false,
      singleInstrument: true,
    },
    summary,
    trades: state.trades,
    reasons,
  }
}
