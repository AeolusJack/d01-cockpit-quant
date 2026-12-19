import { createHash } from 'node:crypto'
import { runPaper } from '../paper-run.js'

// Champion–challenger validation, fixed before a candidate is generated.
//
// History / why this changed (1.0.92):
//  - v1 used BTCUSDT 1h bars, 168h forward, minTrades 10. In continuous use no
//    candidate was ever due (7 days), and the validator only accepted
//    source='binance-perp' while perpBars actually served okx-swap, so even a
//    due candidate could never validate.
//  - v2 used a 4h forward window on BTCUSDT 1h: it did arrive, but over 4h
//    BTCUSDT produced ZERO classic trades → every candidate was rejected for
//    "not enough trades", and the 8 strategy weights mostly moved together, so
//    there was no behavioural difference to measure anyway.
//  - v3 (this file): a liquid 6-symbol basket, 5-minute bars, 150-bar warmup,
//    48-bar (4h) forward window; aggregate trades/net/stress/drawdown. The same
//    frozen costs/risk/venue are used for parent and challenger. A candidate
//    must improve net vs parent, improve the stressed replay vs the parent's
//    stressed replay, keep drawdown ≤ parent's, and trade at least minTrades.
//    No absolute "must be profitable" is required (the recent regime can be
//    losing for everyone); the comparison is relative to the frozen parent.
export const evaluationPolicy = Object.freeze({
  version: 'forward-5m-basket-4h-v3',
  keys: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT'],
  key: 'BTCUSDT',
  interval: '5m',
  barMs: 5 * 60 * 1000,
  warmup: 150,
  forwardBars: 48,
  hours: 4,
  minTrades: 5,
})

/** First 5m boundary after freeze; forward window = 48 bars (4h). */
export function evaluationWindow(candidate) {
  const bar = evaluationPolicy.barMs
  const first = Math.ceil(Date.parse(candidate.createdAt) / bar) * bar
  return {
    first,
    from: first - evaluationPolicy.warmup * bar,
    end: first + evaluationPolicy.forwardBars * bar,
  }
}

function replay(key, rows, strategies, fees) {
  return runPaper(rows, {
    key, warmup: evaluationPolicy.warmup, execution: 'next-open', fees, strategies,
  }).summary
}

/**
 * @param {object} candidate frozen baseline + proposed weights/tuning
 * @param {Array|Record<string, Array>} candles array (single key) or {key: rows}
 */
export function evaluateCandidate(candidate, candles, now = Date.now()) {
  const { first, from, end } = evaluationWindow(candidate)
  if (!candidate.parent || !Number.isFinite(first) || now < end) throw Error('缺少冻结基线或独立窗口尚未结束')
  const keys = Array.isArray(evaluationPolicy.keys) ? evaluationPolicy.keys : [evaluationPolicy.key]
  const byKey = Array.isArray(candles) ? { [keys[0]]: candles } : (candles && typeof candles === 'object' ? candles : {})
  const rowsByKey = {}
  const hash = createHash('sha256')
  for (const key of keys) {
    const rows = (byKey[key] || []).filter(row => row[0] >= from && row[0] < end)
    const sources = new Set(rows.map(row => row[6]?.source).filter(Boolean))
    const venueOk = sources.size === 1 && [...sources].every(s => s === 'binance-perp' || s === 'okx-swap')
    const contiguous = rows.every((row, i) => row[0] === from + i * evaluationPolicy.barMs)
    if (rows.length !== evaluationPolicy.warmup + evaluationPolicy.forwardBars || !contiguous || !venueOk) {
      throw Error(`验证需要连续完整的同场所 ${evaluationPolicy.interval} 线（${key}: ${rows.length}/${evaluationPolicy.warmup + evaluationPolicy.forwardBars}，source=${[...sources].join(',') || '—'}）`)
    }
    rowsByKey[key] = rows
    hash.update(key); hash.update(JSON.stringify(rows))
  }
  const baseline = { trades: 0, pnl: 0, drawdownPct: 0 }
  const normal = { trades: 0, pnl: 0, drawdownPct: 0 }
  const stressed = { trades: 0, pnl: 0, drawdownPct: 0 }
  const stressedBaseline = { trades: 0, pnl: 0, drawdownPct: 0 }
  const stressedFees = { ...candidate.fees, slippageBps: Number(candidate.fees?.slippageBps ?? 2) * 2 }
  const perKey = {}
  for (const key of keys) {
    const rows = rowsByKey[key]
    const b = replay(key, rows, candidate.parent, candidate.fees)
    const bs = replay(key, rows, candidate.parent, stressedFees)
    const n = replay(key, rows, { ...candidate.parent, weights: candidate.weights, tuning: candidate.tuning }, candidate.fees)
    const s = replay(key, rows, { ...candidate.parent, weights: candidate.weights, tuning: candidate.tuning }, stressedFees)
    for (const [agg, v] of [[baseline, b], [stressedBaseline, bs], [normal, n], [stressed, s]]) {
      agg.trades += Number(v.trades) || 0
      agg.pnl += Number(v.pnl) || 0
      agg.drawdownPct = Math.max(agg.drawdownPct, Number(v.maxDrawdownPct ?? v.drawdownPct) || 0)
    }
    perKey[key] = { baselineNet: Number(b.pnl.toFixed(2)), normalNet: Number(n.pnl.toFixed(2)), stressedNet: Number(s.pnl.toFixed(2)), baselineStressedNet: Number(bs.pnl.toFixed(2)), normalTrades: n.trades, baselineTrades: b.trades, normalDrawdownPct: n.maxDrawdownPct, baselineDrawdownPct: b.maxDrawdownPct }
  }
  const round2 = v => Number(v.toFixed(2))
  // Gate: enough trades in the aggregate basket, better net than the frozen
  // parent, better stressed replay than the parent's stressed replay, and no
  // worse drawdown. Relative improvement (not an absolute profit promise) —
  // parent and challenger are replayed on the exact same frozen forward rows.
  const passed = normal.trades >= evaluationPolicy.minTrades
    && normal.pnl > baseline.pnl + 1e-9
    && stressed.pnl > stressedBaseline.pnl + 1e-9
    && normal.drawdownPct <= baseline.drawdownPct + 1e-9
  return {
    independent: true, passed, policy: evaluationPolicy.version, from: first, to: end,
    venueSource: [...new Set(Object.values(rowsByKey).flatMap(rows => rows.map(r => r[6]?.source)).filter(Boolean))].join('+'),
    datasetHash: hash.digest('hex'), sample: normal.trades, baselineTrades: baseline.trades,
    baselineNet: round2(baseline.pnl), net: round2(normal.pnl), parentNet: round2(baseline.pnl),
    stressedNet: round2(stressed.pnl), baselineStressedNet: round2(stressedBaseline.pnl),
    drawdownPct: normal.drawdownPct, baselineDrawdownPct: baseline.drawdownPct,
    keys, perKey,
  }
}
