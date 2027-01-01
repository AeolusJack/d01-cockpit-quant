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
import { contributorIds } from './attribution.js'

/**
 * @param {number[][]} candles  OHLCV array
 * @param {{ key?: string, label?: string, warmup?: number, threshold?: number,
 *           step?: number, chan?: boolean, transformMode?: string,
 *           startEquity?: number, fees?: object, trail?: object|false,
 *           strategies?: { disabled?: string[], weights?: Record<string, number> } }} options
 */
export function runPaper(candles = [], options = {}) {
  const strict = options.execution === 'next-open'
  if (strict && candles.some((row, i) => !Array.isArray(row) || row.length < 6 || !row.slice(0, 6).every(Number.isFinite)
    || Math.min(row[1], row[4]) < row[3] || Math.max(row[1], row[4]) > row[2] || row[3] <= 0
    || (i > 0 && row[0] <= candles[i - 1][0]))) throw new Error('严格回放需要有序且唯一的 OHLCV 时间序列')
  const warmup = Math.max(1, Number(options.warmup) || 120)
  const threshold = Number(options.threshold) || PAPER_DEFAULTS.threshold
  const stride = Math.max(1, options.step ?? 1)
  const useChan = options.chan === true
  const disabled = new Set((options.strategies?.disabled ?? []).map(String))
  const weights = options.strategies?.weights ?? {}
  const startEquity = Number(options.startEquity) > 0 ? Number(options.startEquity) : PAPER_DEFAULTS.startEquity
  const transformMode = options.transformMode ?? 'normal'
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
    const window = candles.slice(0, strict ? index : index + 1)
    const bar = candles[index]
    const features = featureSet(window)
    if (!features.price || !features.atr) continue
    if (!strict && (index - warmup) % stride !== 0) continue
    const regime = classifyRegimeStatic(features)
    const chan = useChan ? chanAnalyze(window) : undefined
    const combined = combine({ features, candles: window, regime, chan }, { threshold, disabled: [...disabled], weights })
    const raw = combined.direction
    const direction = transformMode === 'shadow' || raw === 'flat' ? null : (transformMode === 'reverse' ? reverseDirection(raw) : raw)
    const sign = direction === 'long' ? 1 : -1
    const price = strict ? bar[1] : features.price
    const stopDistance = Math.max(features.atr * (options.strategies?.tuning?.stopMultiple ?? 1.35), price * 0.0025)
    // Same update shape the live engine feeds paper.step.
    const observation = options.executionByTime?.[bar[0]] ?? {}
    const updates = [{
      limitPrice: observation.limitPrice, suspended: observation.suspended,
      lockedLimitUp: observation.lockedLimitUp, lockedLimitDown: observation.lockedLimitDown,
      key,
      label,
      price,
      open: strict ? bar[1] : null,
      signalAt: window.at(-1)[0],
      high: strict ? price : bar[2],
      low: strict ? price : bar[3],
      atr: features.atr,
      regime: regime.id,
      conviction: combined.conviction,
      direction: (index - warmup) % stride === 0 ? direction : null,
      strategyIds: contributorIds(combined.contributions ?? [], { includeModel: false }),
      contributions: Array.isArray(combined.contributions) ? combined.contributions.map(c => ({ id: c.id, family: c.family ?? null, direction: Number(c.direction) || 0, strength: Number(c.strength ?? 0) || 0, weight: Number(c.weight ?? 0) || 0, score: Number(c.score ?? 0) || 0, reason: c.reason ?? null })) : [],
      ensemble: null,
      stopDistance,
      stop: direction ? price - sign * stopDistance : null,
      target1: direction ? price + sign * stopDistance * (options.strategies?.tuning?.targetMultiple ?? 2.1) : null,
      target2: null,
      fundingApr: null,
    }]
    paperStep(state, updates, { threshold, ts: bar[0] ?? (Date.now() + index * 3600000), fees, trail })
    if (strict) {
      const mark = { ...updates[0], price: bar[4], high: bar[2], low: bar[3], direction: null }
      paperStep(state, [mark], { ts: bar[0], fees, trail: false, blockAll: true })
    }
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
      execution: strict ? 'next-open' : 'signal-close',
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
