/**
 * Cost engine — spec 21.4.
 *
 * Computes the fee / slippage / spread / funding / borrow / tax / execution
 * deviation for a round-trip position and aggregates them into an auditable PnL
 * report. Money is handled as fixed-point decimal (BigInt, scale 1e18) so a
 * cost breakdown never accumulates JS float drift (spec 21.4: 十进制定点).
 *
 * This is a research/lab foundation (P1 COST); it does not touch the ledger and
 * is not yet wired into the live engine (tracked in SPEC-GAPS.md).
 */

const SCALE = 10n ** 18n

/** Parse a decimal string/number into scaled fixed-point. */
export function d(value) {
  if (typeof value === 'bigint') return value * SCALE
  let s = String(value).trim()
  let neg = false
  if (s.startsWith('-')) { neg = true; s = s.slice(1) } else if (s.startsWith('+')) { s = s.slice(1) }
  const [intPart = '0', fracPart = ''] = s.split('.')
  const frac = (fracPart + '0'.repeat(18)).slice(0, 18)
  let v = BigInt(intPart) * SCALE + BigInt(frac)
  if (fracPart.length > 18 && Number(fracPart[18]) >= 5) v += 1n
  return neg ? -v : v
}

/** Format scaled fixed-point back to a decimal string, rounding to `dp`. */
export function str(value, dp = 8) {
  const neg = value < 0n
  let abs = neg ? -value : value
  if (dp < 18) {
    const factor = 10n ** BigInt(18 - dp)
    abs = ((abs + factor / 2n) / factor) * factor
  }
  const intPart = abs / SCALE
  const fracPart = abs % SCALE
  const fracStr = fracPart.toString().padStart(18, '0').slice(0, dp).replace(/0+$/, '')
  return `${neg ? '-' : ''}${intPart}${fracStr ? '.' + fracStr : ''}`
}

const add = (a, b) => a + b
const mul = (a, b) => (a * b) / SCALE
/** a / b in scaled space. */
const div = (a, b) => (a * SCALE) / b

/** value is already scaled; bps (an integer) is scaled here, then multiplied. */
const bpsMul = (value, bps) => mul(value, d(String(bps))) / 10000n

/**
 * One round-trip cost breakdown.
 * @param {object} trade
 * @param {'long'|'short'} trade.side
 * @param {string|number} trade.entryPrice
 * @param {string|number} trade.exitPrice
 * @param {string|number} trade.qty
 * @param {number} [trade.feeBps=4]   taker fee in basis points (per side).
 * @param {number} [trade.slippageBps=2] slippage in basis points (per side).
 * @param {number} [trade.spreadBps=0]  spread cost in basis points.
 * @param {string|number} [trade.funding='0']   total funding (positive = paid).
 * @param {string|number} [trade.borrow='0']    borrow interest (positive = paid).
 * @param {string|number} [trade.tax='0']       tax (positive = paid).
 * @param {string|number} [trade.executionDeviation='0'] fill-vs-mark deviation cost.
 * @returns {{ side, grossPnL, fee, slippage, spread, funding, borrow, tax, deviation, totalCost, netPnL, notional, costRatioPct }} all money fields are decimal strings.
 */
export function costBreakdown(trade = {}) {
  const {
    side = 'long',
    entryPrice,
    exitPrice,
    qty,
    feeBps = 4,
    slippageBps = 2,
    spreadBps = 0,
    funding = '0',
    borrow = '0',
    tax = '0',
    executionDeviation = '0',
  } = trade

  const entry = d(entryPrice)
  const exit = d(exitPrice)
  const size = d(qty)
  const notionalIn = mul(entry, size)
  const notionalOut = mul(exit, size)
  const gross = side === 'short' ? notionalIn - notionalOut : notionalOut - notionalIn

  const fee = add(bpsMul(notionalIn, feeBps), bpsMul(notionalOut, feeBps))
  const slippage = add(bpsMul(notionalIn, slippageBps), bpsMul(notionalOut, slippageBps))
  const spread = add(bpsMul(notionalIn, spreadBps), bpsMul(notionalOut, spreadBps))
  const fundingCost = d(funding)
  const borrowCost = d(borrow)
  const taxCost = d(tax)
  const deviationCost = d(executionDeviation)

  const totalCost = [fee, slippage, spread, fundingCost, borrowCost, taxCost, deviationCost].reduce(add, 0n)
  const net = gross - totalCost
  const costRatio = div(totalCost, notionalIn || 1n) * 100n

  return {
    side,
    grossPnL: str(gross),
    fee: str(fee),
    slippage: str(slippage),
    spread: str(spread),
    funding: str(fundingCost),
    borrow: str(borrowCost),
    tax: str(taxCost),
    deviation: str(deviationCost),
    totalCost: str(totalCost),
    netPnL: str(net),
    notional: str(notionalIn),
    costRatioPct: str(costRatio, 4),
  }
}

/**
 * Aggregate a list of round trips into a simulation report (spec 21.4 lists the
 * minimum fields: gross PnL, fee, funding, net PnL, slippage, cost ratio,
 * turnover, fill rate, max exposure).
 * @param {Array<object>} trades - one object per round trip (see costBreakdown).
 * @param {{ filled?: number, attempted?: number }} [meta] - fill-rate counters.
 */
export function simulationReport(trades = [], meta = {}) {
  const lines = trades.map(costBreakdown)
  const sumField = field => lines.reduce((acc, line) => add(acc, d(line[field])), 0n)
  const grossPnL = sumField('grossPnL')
  const fee = sumField('fee')
  const funding = sumField('funding')
  const netPnL = sumField('netPnL')
  const slippage = sumField('slippage')
  const totalCost = sumField('totalCost')
  const turnover = sumField('notional')
  const maxExposure = lines.reduce((acc, line) => (d(line.notional) > acc ? d(line.notional) : acc), 0n)
  const costRatio = div(totalCost, turnover || 1n) * 100n
  const filled = meta.filled ?? lines.length
  const attempted = meta.attempted ?? lines.length

  return {
    grossPnL: str(grossPnL),
    fee: str(fee),
    funding: str(funding),
    netPnL: str(netPnL),
    slippage: str(slippage),
    totalCost: str(totalCost),
    costRatioPct: str(costRatio, 4),
    turnover: str(turnover),
    fillRate: attempted ? Number((filled / attempted).toFixed(4)) : 1,
    maxExposure: str(maxExposure),
    trades: lines.length,
  }
}
