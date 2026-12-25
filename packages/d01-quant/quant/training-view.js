/**
 * 1.0.123 single source of truth for the auto-training page: the paper shadow
 * session card and the auto-training account/progress/positions card must show
 * the SAME marked equity, run PnL and floating PnL.
 *
 * Autotrain state only stores checkpoints (stale raw cash equity / last recorded
 * position marks), while /session marks the paper book with the last snapshot
 * prices. We mark the same book with the same marks before returning
 * /autotrain/status, so both areas agree without waiting for the next tick.
 */
import { summarise } from './paper.js'

export function markedTrainingView(book, marks = {}) {
  const state = book ?? {}
  const priceMap = marks && typeof marks === 'object' ? marks : {}
  const summary = summarise(state, priceMap)
  const openPositions = (summary.openPositions ?? []).map(position => {
    const entry = Number(position.entry ?? 0)
    const price = Number(priceMap[position.key] ?? position.lastPrice ?? position.price ?? entry)
    const pct = entry > 0 ? Number((((price - entry) / entry) * (position.side === 'short' ? -100 : 100)).toFixed(4)) : 0
    return {
      ...position,
      price,
      lastPrice: price,
      unrealised: Number(position.unrealised ?? 0),
      // Display rounds to 2 decimals; stored precision stays 4 decimals.
      unrealisedPct: pct,
    }
  })
  return { equity: Number(summary.equity ?? state.equity ?? 0), cash: Number(summary.cash ?? state.equity ?? 0), openPositions, openPnl: Number(summary.openPnl ?? 0) }
}
