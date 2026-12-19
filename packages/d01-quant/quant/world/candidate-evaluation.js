import { createHash } from 'node:crypto'
import { runPaper } from '../paper-run.js'

// Fixed before a candidate is generated. Every candidate sees the same venue,
// cost schedule, risk book, comparison strategy and first post-freeze window.
// 1.0.91: 168h was so long that no classic candidate could ever promote during
// continuous operation (7 days of waiting; all 35 candidates sat "waiting").
// Use a bounded 4h forward window + small step sizes + stress/drawdown gates
// (plus meta step-scale & champion/challenger rollback) so classic evolution
// actually completes a learn→validate→land loop in hours, not a week.
export const evaluationPolicy = { key: 'BTCUSDT', warmup: 150, hours: 4, minTrades: 2 }
const HOUR = 3600000
export function evaluationWindow(candidate) {
  const first = Math.ceil(Date.parse(candidate.createdAt) / HOUR) * HOUR
  return { first, from: first - evaluationPolicy.warmup * HOUR, end: first + evaluationPolicy.hours * HOUR }
}
export function evaluateCandidate(candidate, candles, now = Date.now()) {
  const { first, from, end } = evaluationWindow(candidate)
  if (!candidate.parent || !Number.isFinite(first) || now < end) throw Error('缺少冻结基线或独立窗口尚未结束')
  const rows = candles.filter(row => row[0] >= from && row[0] < end)
  // `perpBars` normally serves OKX swap now (Binance fapi may be rate-limited);
  // the old hard requirement source==='binance-perp' made every verification
  // fail forever once the feed fell back to OKX. Accept any single consistent
  // exchange source (binance-perp or okx-swap), same instrument/venue, no gaps.
  const sources = new Set(rows.map(row => row[6]?.source).filter(Boolean))
  const venueOk = sources.size === 1 && [...sources].every(s => s === 'binance-perp' || s === 'okx-swap')
  if (rows.length !== evaluationPolicy.warmup + evaluationPolicy.hours
    || rows.some((row,i) => row[0] !== from + i * HOUR) || !venueOk) throw Error('验证需要连续完整的同场所合约小时线')
  const replay = (strategies, fees) => runPaper(rows, { key: evaluationPolicy.key, warmup: evaluationPolicy.warmup,
    execution: 'next-open', fees, strategies }).summary
  const baseline = replay(candidate.parent, candidate.fees)
  const challenger = { ...candidate.parent, weights: candidate.weights, tuning: candidate.tuning }
  const normal = replay(challenger, candidate.fees)
  const stressed = replay(challenger, { ...candidate.fees, slippageBps: candidate.fees.slippageBps * 2 })
  const passed = normal.trades >= evaluationPolicy.minTrades && normal.pnl > Math.max(0, baseline.pnl) && stressed.pnl > 0 && normal.maxDrawdownPct <= baseline.maxDrawdownPct
  return { independent: true, passed, policy: 'forward-hourly-v2-4h', from: first, to: end, venueSource: [...sources][0],
    datasetHash: createHash('sha256').update(JSON.stringify(rows)).digest('hex'), sample: normal.trades,
    net: normal.pnl, parentNet: baseline.pnl, cashNet: 0, stressedNet: stressed.pnl, drawdownPct: normal.maxDrawdownPct }
}
