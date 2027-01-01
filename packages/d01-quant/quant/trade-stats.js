/**
 * Trade statistics helpers (1.0.108).
 *
 * A `risk-derisk` / `risk-lock` partial close is a realized cash flow, NOT a
 * completed round trip. Counting it as a "trade" made win rate 7% on tiny
 * accounts and poisoned reviews, scenarios, autotrain and the memory groups.
 * Every statistic and learner must use full round trips; partial closes are
 * reported separately.
 */

export const PARTIAL_REASONS = Object.freeze(['risk-derisk', 'risk-lock'])
const PARTIAL_SET = new Set(PARTIAL_REASONS)

export function isPartialClose(trade) {
  return PARTIAL_SET.has(String(trade?.reason ?? ''))
}
export function fullCloseTrades(trades = []) {
  return (Array.isArray(trades) ? trades : []).filter(t => t && !isPartialClose(t))
}
export function partialCloseTrades(trades = []) {
  return (Array.isArray(trades) ? trades : []).filter(t => t && isPartialClose(t))
}

/**
 * Precise net PnL. Old trades were rounded to cents (a $2-4 position could
 * turn +$0.004 into 0.00 and be classified as a loss); recompute from the
 * recorded entry/exit/qty and additive costs when possible.
 */
export function tradeNet(trade) {
  if (!trade) return 0
  const entry = Number(trade.entry), exit = Number(trade.exit), qty = Number(trade.qty)
  if (Number.isFinite(entry) && Number.isFinite(exit) && Number.isFinite(qty) && entry > 0 && exit > 0 && qty > 0) {
    const sign = trade.side === 'short' ? -1 : 1
    const gross = (exit - entry) * qty * sign
    const c = trade.costs
    if (c) {
      const hasCostParts = c.totalFees != null || c.entryFee != null || c.exitFee != null || c.entrySlippage != null || c.exitSlippage != null
      const storedNet = Number(c.netPnL)
      const fees = Number(c.totalFees ?? (Number(c.entryFee ?? 0) + Number(c.exitFee ?? 0) + Number(c.entrySlippage ?? 0) + Number(c.exitSlippage ?? 0)))
      // Test/legacy fixtures may only carry costs.netPnL with no fee parts.
      if (!hasCostParts && Number.isFinite(storedNet)) return storedNet
      if (Number.isFinite(fees)) {
        const rec = Number((gross - fees + Number(c.funding ?? trade.funding ?? 0)).toFixed(4))
        // Old rows stored costs.netPnL rounded to cents; when the recomputed
        // value differs only by that rounding, use the precise recomputation.
        if (Number.isFinite(storedNet) && Math.abs(rec - storedNet) > 0.011) return storedNet
        return rec
      }
      if (Number.isFinite(storedNet)) return storedNet
    }
    return Number((gross - Number(trade.fee ?? 0) + Number(trade.funding ?? 0)).toFixed(4))
  }
  const v = Number(trade.costs?.netPnL ?? trade.netPnL ?? trade.pnl ?? 0)
  return Number.isFinite(v) ? v : 0
}

export function tradeGross(trade) {
  const entry = Number(trade?.entry), exit = Number(trade?.exit), qty = Number(trade?.qty)
  if (Number.isFinite(entry) && Number.isFinite(exit) && Number.isFinite(qty) && entry > 0 && exit > 0 && qty > 0) {
    return (exit - entry) * qty * (trade.side === 'short' ? -1 : 1)
  }
  return tradeNet(trade) + Number(trade?.costs?.totalFees ?? trade?.fee ?? 0) - Number(trade?.costs?.funding ?? trade?.funding ?? 0)
}

export function tradeFees(trade) {
  const c = trade?.costs
  if (c) return Number(c.totalFees ?? (Number(c.entryFee ?? 0) + Number(c.exitFee ?? 0) + Number(c.entrySlippage ?? 0) + Number(c.exitSlippage ?? 0))) || 0
  return Number(trade?.fee ?? 0) || 0
}

/** Full-round-trip statistics; zero-PnL is break-even, never a loss. */
export function summarizeTrades(trades = []) {
  const rows = fullCloseTrades(trades)
  const values = rows.map(tradeNet)
  const wins = values.filter(v => v > 0)
  const losses = values.filter(v => v < 0)
  const breakeven = values.filter(v => v === 0)
  const grossWin = wins.reduce((a, b) => a + b, 0)
  const grossLoss = Math.abs(losses.reduce((a, b) => a + b, 0))
  const net = values.reduce((a, b) => a + b, 0)
  const fees = rows.reduce((s, t) => s + tradeFees(t), 0)
  return {
    n: rows.length,
    wins: wins.length,
    losses: losses.length,
    breakeven: breakeven.length,
    winRate: rows.length ? Number((wins.length / rows.length * 100).toFixed(1)) : null,
    net: Number(net.toFixed(4)),
    grossWin: Number(grossWin.toFixed(4)),
    grossLoss: Number(grossLoss.toFixed(4)),
    profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : null,
    avgWin: wins.length ? Number((grossWin / wins.length).toFixed(4)) : null,
    avgLoss: losses.length ? Number((grossLoss / losses.length).toFixed(4)) : null,
    expectancy: rows.length ? Number((net / rows.length).toFixed(4)) : null,
    fees: Number(fees.toFixed(4)),
  }
}

export function summarizePartialTrades(trades = []) {
  const rows = partialCloseTrades(trades)
  const values = rows.map(tradeNet)
  return {
    n: rows.length,
    wins: values.filter(v => v > 0).length,
    losses: values.filter(v => v < 0).length,
    net: Number(values.reduce((a, b) => a + b, 0).toFixed(4)),
  }
}

/** Group full closes by a key; never mixes partial closes. */
export function groupTrades(trades = [], keyFn = () => 'other') {
  const map = new Map()
  for (const t of fullCloseTrades(trades)) {
    const k = keyFn(t)
    if (k == null || k === '') continue
    const bucket = map.get(k) ?? { k, n: 0, wins: 0, losses: 0, breakeven: 0, net: 0 }
    const v = tradeNet(t)
    bucket.n += 1
    if (v > 0) bucket.wins += 1
    else if (v < 0) bucket.losses += 1
    else bucket.breakeven += 1
    bucket.net += v
    map.set(k, bucket)
  }
  return [...map.values()].map(b => ({
    k: b.k, n: b.n, wins: b.wins, losses: b.losses, breakeven: b.breakeven,
    winRate: b.n ? Number((b.wins / b.n * 100).toFixed(1)) : null,
    net: Number(b.net.toFixed(4)),
    avg: b.n ? Number((b.net / b.n).toFixed(4)) : null,
  })).sort((a, b) => b.n - a.n)
}
