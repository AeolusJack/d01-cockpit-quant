/**
 * Portfolio book: the numbers a trader needs to judge a position at a glance.
 *
 * The paper ledger stores only what it needs to fill orders (entry, qty, stop,
 * targets). Everything risk-shaped — margin, liquidation, share of equity,
 * distance to the stop — is derived here so the ledger never has to grow fields
 * that could drift out of sync with the price.
 *
 * Decimal discipline: prices and notionals are rounded at the edge (6 and 2
 * places) so the panel does not print 59123.45678901.
 */

export const PERP_DEFAULTS = {
  // Isolated-margin approximation. A real exchange liquidation also depends on
  // the maintenance tier and any pending funding; 0.5% is a conservative floor.
  maintenanceMarginRate: 0.005,
  // Share of equity one symbol may occupy as *margin* (not notional).
  maxSymbolPct: 0.2,
  // Gross notional / equity. 1.5 means "at most 150% of the book in contracts".
  maxGrossPct: 1.5,
  minNotional: 25,
}

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback)
const round = (value, places) => Number(num(value).toFixed(places))

/** Longs get liquidated below entry, shorts above it. */
export function liquidationPrice({ side, entry, leverage, mmr = PERP_DEFAULTS.maintenanceMarginRate }) {
  const price = num(entry)
  const L = Math.max(1, num(leverage, 1))
  const m = Math.max(0, Math.min(0.5, num(mmr)))
  if (!(price > 0)) return null
  const liq = side === 'short' ? price * (1 + 1 / L - m) : price * (1 - 1 / L + m)
  return liq > 0 ? round(liq, 6) : 0
}

/**
 * How much of the normal risk budget a given tape deserves.
 * A trend with room deserves full size; a squeeze or a shock does not.
 */
export function regimeFactor(regime) {
  const id = String(regime?.id ?? regime ?? '').toLowerCase()
  const tone = String(regime?.tone ?? '').toLowerCase()
  if (id.includes('shock') || tone === 'shock' || tone === 'panic') return 0.35
  if (id.includes('squeeze')) return 0.5
  if (id.includes('range') || id.includes('chop')) return 0.6
  if (id.includes('trend') || id === 'bull' || id === 'bear' || tone === 'bull' || tone === 'bear') return 1
  return 0.7
}

/** One position, described for the book table. */
export function describePosition(position, { price, equity, perp = PERP_DEFAULTS } = {}) {
  const mark = num(price, num(position.lastPrice, num(position.entry)))
  const entry = num(position.entry)
  const qty = num(position.qty)
  const side = position.side === 'short' ? 'short' : 'long'
  const sign = side === 'long' ? 1 : -1
  const leverage = Math.max(1, num(position.leverage, num(perp.leverage, 1)))
  const notional = Math.abs(mark * qty)
  const margin = leverage > 0 ? notional / leverage : notional
  const riskUnit = Math.abs(num(position.stopDistance, Math.abs(entry - num(position.stop))))
  const stop = num(position.stop, null)
  const takeProfit = num(position.target1, null)
  const unrealised = num(position.unrealised, (mark - entry) * qty * sign)
  const liq = liquidationPrice({ side, entry, leverage, mmr: perp.maintenanceMarginRate })
  const equitySafe = Math.max(1, num(equity, 0))
  return {
    key: position.key,
    label: position.label ?? position.key,
    side,
    entry: round(entry, 6),
    price: round(mark, 6),
    qty: round(qty, 8),
    notional: round(notional, 2),
    margin: round(margin, 2),
    leverage: round(leverage, 2),
    pctOfEquity: round((margin / equitySafe) * 100, 2),
    notionalPctOfEquity: round((notional / equitySafe) * 100, 2),
    stop: stop === null ? null : round(stop, 6),
    stopPct: stop === null || !(mark > 0) ? null : round(((sign > 0 ? mark - stop : stop - mark) / mark) * 100, 2),
    takeProfit: takeProfit === null ? null : round(takeProfit, 6),
    takeProfitPct: takeProfit === null || !(mark > 0) ? null : round(((sign > 0 ? takeProfit - mark : mark - takeProfit) / mark) * 100, 2),
    liquidation: liq,
    liquidationPct: liq === null || !(mark > 0) ? null : round(((sign > 0 ? mark - liq : liq - mark) / mark) * 100, 2),
    riskAtStop: riskUnit > 0 ? round(riskUnit * qty, 2) : null,
    rNow: riskUnit > 0 ? round(((mark - entry) * sign) / riskUnit, 2) : null,
    unrealised: round(unrealised, 2),
    unrealisedPct: margin > 0 ? round((unrealised / margin) * 100, 2) : null,
    // 'breakeven' | 'trail' once the engine has moved the stop; null until then.
    trail: position.trail ?? null,
    regime: position.regime ?? null,
  }
}

/**
 * The whole book: every position plus the four totals that answer
 * "how much of my money is at work, and how much can I lose if every stop fills".
 */
export function describeBook(state, marks = {}, { equity, perp = PERP_DEFAULTS, leverage } = {}) {
  const book = Object.values(state?.positions ?? {})
  const equityNow = Math.max(1, num(equity, num(state?.equity, 0)))
  const fallbackLeverage = Math.max(1, num(leverage, num(perp.leverage, 1)))
  const positions = book.map((position) => describePosition(position, {
    price: marks[position.key] ?? position.lastPrice ?? position.entry,
    equity: equityNow,
    perp: { ...perp, leverage: num(position.leverage, fallbackLeverage) },
  }))
  const grossNotional = positions.reduce((sum, position) => sum + position.notional, 0)
  const usedMargin = positions.reduce((sum, position) => sum + position.margin, 0)
  const riskAtStop = positions.reduce((sum, position) => sum + num(position.riskAtStop, 0), 0)
  const longs = positions.filter((position) => position.side === 'long').length
  return {
    positions,
    totals: {
      equity: round(equityNow, 2),
      open: positions.length,
      longs,
      shorts: positions.length - longs,
      grossNotional: round(grossNotional, 2),
      grossPctOfEquity: round((grossNotional / equityNow) * 100, 2),
      usedMargin: round(usedMargin, 2),
      usedMarginPct: round((usedMargin / equityNow) * 100, 2),
      freeMargin: round(equityNow - usedMargin, 2),
      riskAtStop: round(riskAtStop, 2),
      riskAtStopPct: round((riskAtStop / equityNow) * 100, 2),
      unrealised: round(positions.reduce((sum, position) => sum + position.unrealised, 0), 2),
      maxSymbolPct: round(num(perp.maxSymbolPct, PERP_DEFAULTS.maxSymbolPct) * 100, 1),
      maxGrossPct: round(num(perp.maxGrossPct, PERP_DEFAULTS.maxGrossPct) * 100, 0),
    },
  }
}

/**
 * Size one new entry.
 *
 * The order of constraints is deliberate: risk first (we never risk more than
 * the budget), then the per-symbol margin cap, then the gross cap. The tightest
 * one wins, and the tape's regime multiplies the risk budget before that.
 */
/**
 * Capital / liquidity / track-record aware single-position target.
 * Returns an equity percentage (not notional): 5%–30% auto band, 2%–50% manual.
 * Small books get a meaningful %; larger books get a lower base % and are
 * capped by 24h liquidity (via sizeEntry's liquidity cap) so they do not
 * blindly buy illiquid symbols.
 */
export function recommendedPositionPct({ equity = 0, liquidityUsd = null, performance = null, minPositionPct = 0.05, maxPositionPct = 0.30 } = {}) {
  const eq = Math.max(0, Number(equity) || 0)
  const minPct = Math.max(0.02, Math.min(0.30, Number(minPositionPct) || 0.05))
  const maxPct = Math.max(minPct, Math.min(0.60, Number(maxPositionPct) || 0.30))
  const base = eq < 20 ? 0.15 : eq < 100 ? 0.12 : eq < 1000 ? 0.10 : eq < 10000 ? 0.08 : 0.06
  const liq = Number(liquidityUsd)
  const liquidityMult = !(liq > 0) ? 1 : liq >= 50e6 ? 1 : liq >= 10e6 ? 0.9 : liq >= 3e6 ? 0.75 : liq >= 1e6 ? 0.6 : 0.4
  const n = Math.max(0, Number(performance?.n) || 0)
  const wr = Number(performance?.winRate)
  let performanceMult = 1
  if (n >= 8 && Number.isFinite(wr)) performanceMult = wr >= 0.55 ? 1.15 : wr >= 0.50 ? 1.05 : wr >= 0.45 ? 0.9 : wr >= 0.35 ? 0.75 : 0.6
  else if (n > 0 && n < 3) performanceMult = 0.85
  const raw = base * liquidityMult * performanceMult
  const pct = Math.max(minPct, Math.min(maxPct, raw))
  return { pct: Number(pct.toFixed(4)), band: [minPct, maxPct], base, liquidityMult, performanceMult, samples: n, winRate: Number.isFinite(wr) ? wr : null }
}

export function sizeEntry({ equity, price, stopDistance, perp = PERP_DEFAULTS, leverage, regime, openCount = 0, grossUsed = 0, riskPerTrade = 0.01, maxPositions = 6, maxLeverage = 1.5, bias = 1, source = 'auto', riskRoom = Infinity,
  positionMode = 'risk', singlePositionPct = 0, minPositionPct = 0.05, maxPositionPct = 0.30, liquidityUsd = null, maxVolumeParticipationPct = 0.0005, performance = null, exposureMult = 1, manualNotionalUsd = 0, minSinglePositionPct = 0.20, minSinglePositionUsd = 25, smallBookUsd = 100 }) {
  const eq = Number(equity)
  const entry = num(price)
  const stop = num(stopDistance)
  if (!Number.isFinite(eq) || eq <= 0 || !(entry > 0) || !(stop > 0)) return { qty: 0, reason: 'bad-input' }
  if (openCount >= maxPositions) return { qty: 0, reason: 'max-positions' }
  const L = Math.max(1, num(leverage, num(perp.leverage, 1)))
  const factor = regimeFactor(regime)
  const biasFactor = Math.max(0, Math.min(3, num(bias, 1)))
  // Tiny live accounts cannot reach the exchange's minimum contract with a
  // 1% risk budget. Scale risk up only for very small books so one minimum
  // lot is still expressible; normal accounts keep the configured 1%.
  // Book-size risk floors are dials too (defaults preserve the old 5% / 2% / 1%).
  const smallBookRisk = eq < 20 ? num(perp.smallBookRiskPct, 0.05) : eq < 100 ? num(perp.mediumBookRiskPct, 0.02) : 0.01
  const effectiveRisk = Math.max(num(riskPerTrade, 0.01), smallBookRisk)
  // For a sub-20 U book, riskRoom is itself too small to express one OKX
  // minimum lot. Use the small-book risk budget directly so the order can
  // reach the exchange; the stop still caps the actual loss.
  const riskBudget = eq < 20 ? eq * effectiveRisk * factor * biasFactor : Math.min(riskRoom, eq * effectiveRisk * factor * biasFactor)
  let qty = riskBudget / stop
  // Capital-aware policy: auto recommendation or the human dial. The risk
  // budget is a *floor* on intended size here (user explicitly asked not to
  // leave single-symbol positions at dust size); use equity × pct, bounded by
  // the liquidity cap, symbol cap and gross cap below.
  let positionPolicy = null
  let cappedByPolicy = null
  const fixedNotional = Math.max(0, Number(manualNotionalUsd) || 0)
  // Hard single-position floor:
  //  - small book (< smallBookUsd, default 100U): ratio-first — target is never
  //    below equity × minSinglePositionPct (default 20%); a few-U/几十-U account
  //    must not receive dust orders from hedge/weekend multipliers or lot floors.
  //  - larger book / fixed-USD mode: also enforce an absolute minSinglePositionUsd
  //    (default 25U) so fixed notional isn't set to a meaningless 5U on a big account.
  const minSinglePct = Math.max(0, Math.min(1, num(minSinglePositionPct, 0.20)))
  const smallBook = eq < Math.max(1, num(smallBookUsd, 100))
  const usdFloor = Math.max(0, num(minSinglePositionUsd, 25))
  if (positionMode === 'auto' || positionMode === 'manual' || fixedNotional > 0) {
    const minPct = Math.max(0.02, Math.min(0.30, Number(minPositionPct) || 0.05))
    const maxPct = Math.max(minPct, Math.min(0.60, Number(maxPositionPct) || 0.30))
    let pct
    let rec = null
    if (positionMode === 'manual') {
      // Goal mode may request >50% equity notional per position on a small book
      // (so a ~1U-margin position clears OKX's 0.01-contract minimum, e.g. SPY
      // ≈7.3U notional). Hard ceiling 300% equity notional; risk caps, gross
      // cap, min-notional and min-target rules below still apply. The ordinary
      // manual dial route remains capped at 50%.
      pct = Math.max(0.02, Math.min(3.0, Number(singlePositionPct) || 0.15))
    } else {
      rec = recommendedPositionPct({ equity: eq, liquidityUsd, performance, minPositionPct: minPct, maxPositionPct: maxPct })
      pct = rec.pct
    }
    const liq = Number(liquidityUsd)
    const liquidityCapUsd = liq > 0 ? liq * Math.max(0.0001, Math.min(0.02, Number(maxVolumeParticipationPct) || 0.0005)) : null
    const exposure = Math.max(0.1, Math.min(1.5, num(exposureMult, 1)))
    let targetNotional
    let minTargetNotional
    if (fixedNotional > 0) {
      targetNotional = fixedNotional * exposure
      minTargetNotional = smallBook ? 0 : usdFloor
      targetNotional = Math.max(targetNotional, minTargetNotional)
    } else {
      targetNotional = eq * pct * exposure
      // Small book: ratio-first hard floor. Larger book: use the USD floor
      // (minSinglePositionUsd) instead of a % floor, so a large account isn't
      // forced into 20% of equity per symbol (which would also fight the
      // liquidity/symbol/gross caps).
      minTargetNotional = smallBook ? eq * minSinglePct : usdFloor
      targetNotional = Math.max(targetNotional, minTargetNotional)
    }
    if (liquidityCapUsd != null) {
      if (liquidityCapUsd < eq * minPct) {
        return { qty: 0, reason: 'liquidity-too-low', liquidityUsd: liq, liquidityCapUsd: round(liquidityCapUsd, 2), minLiquidityNeededUsd: round(eq * minPct / Math.max(0.0001, Number(maxVolumeParticipationPct) || 0.0005), 0),
          positionPolicy: { mode: positionMode, requestedPct: pct, band: [minPct, maxPct], base: rec?.base ?? null, liquidityMult: rec?.liquidityMult ?? null, performanceMult: rec?.performanceMult ?? null, samples: rec?.samples ?? 0, winRate: rec?.winRate ?? null, liquidityCapUsd: round(liquidityCapUsd, 2) } }
      }
      if (liquidityCapUsd < targetNotional) { targetNotional = liquidityCapUsd; cappedByPolicy = 'liquidity-cap' }
      if (minTargetNotional > 0 && targetNotional < minTargetNotional) {
        return { qty: 0, reason: 'liquidity-below-min-position', liquidityUsd: liq, liquidityCapUsd: round(liquidityCapUsd, 2), minTargetNotional: round(minTargetNotional, 2),
          positionPolicy: { mode: fixedNotional > 0 ? 'fixed' : positionMode, requestedPct: pct, targetNotional: round(targetNotional, 2), minSinglePositionPct: minSinglePct, minSinglePositionUsd: usdFloor, smallBookUsd: num(smallBookUsd, 100), minTargetNotional: round(minTargetNotional, 2), cappedBy: 'liquidity-cap' } }
      }
    }
    if (positionMode === 'manual' || fixedNotional > 0) {
      // The human dial is authoritative (bounded by liquidity/symbol/gross caps
      // below); 5% gives a deliberately smaller position, 40% a bigger one.
      qty = targetNotional / entry
    } else {
      // Auto: the recommended equity % is the target. Only an extreme stop
      // (risk > 2× the effective per-trade risk budget) caps it; liquidity and
      // symbol/gross caps below still apply.
      const hardMult = Math.max(1, Math.min(5, num(perp.riskHardCapMult, 2)))
      // Small book: the fixed minimum ratio (minSinglePositionPct) wins over the
      // auto risk-hard cap — otherwise a 6U book with 1% risk could never reach
      // its 20% minimum and would always be skipped. Large books keep the cap.
      const rawRiskHardCap = eq * effectiveRisk * hardMult * entry / stop
      const riskHardCapNotional = smallBook ? Math.max(minTargetNotional, rawRiskHardCap) : rawRiskHardCap
      qty = Math.min(targetNotional, riskHardCapNotional) / entry
      if (riskHardCapNotional < targetNotional) cappedByPolicy = 'risk-hard-cap'
    }
    positionPolicy = {
      mode: fixedNotional > 0 ? 'fixed' : positionMode, requestedPct: round(pct, 4), band: [minPct, maxPct], manualNotionalUsd: fixedNotional > 0 ? fixedNotional : 0,
      minSinglePositionPct: minSinglePct, minSinglePositionUsd: usdFloor, smallBookUsd: num(smallBookUsd, 100), minTargetNotional: round(minTargetNotional, 2),
      base: rec?.base ?? null, liquidityMult: rec?.liquidityMult ?? null, performanceMult: rec?.performanceMult ?? null,
      samples: rec?.samples ?? 0, winRate: rec?.winRate ?? null,
      targetNotional: round(targetNotional, 2), exposureMult: round(exposure, 2), liquidityUsd: liq > 0 ? liq : null, liquidityCapUsd: liquidityCapUsd == null ? null : round(liquidityCapUsd, 2),
      maxVolumeParticipationPct: Math.max(0.0001, Math.min(0.02, Number(maxVolumeParticipationPct) || 0.0005)),
    }
  }
  const symbolMarginCap = eq * num(perp.maxSymbolPct, PERP_DEFAULTS.maxSymbolPct)
  const symbolNotionalCap = symbolMarginCap * L
  const grossNotionalCap = Math.min(eq * num(maxLeverage, 1.5), eq * num(perp.maxGrossPct, PERP_DEFAULTS.maxGrossPct))
  const grossRoom = Math.max(0, grossNotionalCap - num(grossUsed))
  let cappedBy = cappedByPolicy
  if (qty * entry > symbolNotionalCap) {
    qty = symbolNotionalCap / entry
    cappedBy = 'symbol-cap'
  }
  if (qty * entry > grossRoom) {
    qty = grossRoom / entry
    cappedBy = 'gross-cap'
  }
  // Small live accounts: the exchange minimum is per contract (often < 1 U
  // for fractional-contract equities), so a hard 25 U gate would make a
  // funded 5 U account unable to size anything at all. 1.0.124 extends this to
  // sub-1U live books: below 5U the app's min-notional is 5% of equity (floor
  // 0.005U) so 0.2–0.99U accounts can still express a 5%+ policy position.
  // 5–20U keeps 0.25U, 20–100U 0.5U, 100U+ the normal floor.
  const configuredMin = num(perp.minNotional, PERP_DEFAULTS.minNotional)
  // The 25 U venue floor must not swallow a 100–500 U book's policy-sized
  // position; scale it down to 5% of equity for small/medium books.
  const minNotional = eq < 5
    ? Math.min(configuredMin, Math.max(0.005, eq * 0.05))
    : eq < 100 ? Math.min(configuredMin, eq < 20 ? 0.25 : 0.5) : Math.min(configuredMin, Math.max(1, eq * 0.05))
  qty = Math.floor(qty * 1e8) / 1e8
  if (!(qty > 0) || qty * entry < minNotional - 0.01) return { qty: 0, reason: 'below-min-notional' }
  // Never fill a position materially below the minimum single-position target
  // (ratio floor for % mode / USD floor for fixed mode on larger books). If
  // liquidity/symbol/gross caps push it below 90% of that floor → skip instead
  // of opening a dust order the user explicitly does not want.
  const minTarget = Number(positionPolicy?.minTargetNotional) || 0
  if (minTarget > 0 && qty * entry < minTarget * 0.9) return { qty: 0, reason: 'below-min-position-target', minTargetNotional: minTarget, cappedBy, positionPolicy }
  return {
    qty: round(qty, 8),
    notional: round(qty * entry, 2),
    margin: round((qty * entry) / L, 2),
    leverage: round(L, 2),
    regimeFactor: round(factor, 2),
    bias: round(biasFactor, 2),
    source,
    riskBudget: round(riskBudget, 2),
    cappedBy,
    riskCap: round(riskBudget, 2),
    symbolCap: round(symbolNotionalCap, 2),
    grossCap: round(grossRoom, 2),
    positionPolicy,
    explain: explainSizing({ qty: round(qty, 8), entry, riskBudget, symbolNotionalCap, grossRoom, cappedBy, factor, biasFactor, L }),
  }
}

const CAP_LABELS = {
  'symbol-cap': '单标的占用上限',
  'gross-cap': '总敞口上限',
  'liquidity-cap': '24h 流动性参与上限',
  'risk-hard-cap': '极端止损风险硬上限',
}

/** One-line, human readable trace of how a size was chosen. */
export function explainSizing({ qty, entry, riskBudget, symbolNotionalCap, grossRoom, cappedBy, factor, biasFactor, L }) {
  const parts = []
  parts.push(`风险预算 ${round(riskBudget, 2)} U`)
  if (biasFactor !== 1) parts.push(`人工/模型系数 ×${round(biasFactor, 2)}`)
  if (factor !== 1) parts.push(`行情系数 ×${round(factor, 2)}`)
  parts.push(`止损距离 ${round(entry / Math.max(qty, 1e-9), 4)}`)
  parts.push(`手数 ${round(qty, 7)}`)
  parts.push(`名义 ${round(qty * entry, 2)} U（${round(L, 2)}x）`)
  if (cappedBy) parts.push(`${CAP_LABELS[cappedBy] ?? cappedBy}命中（上限 ${round(cappedBy === 'symbol-cap' ? symbolNotionalCap : grossRoom, 2)} U）`)
  else parts.push('未触上限')
  return parts.join(' · ')
}
