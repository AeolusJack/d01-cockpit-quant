/**
 * Risk monitor — watches both directions of pain and picks a fast reaction.
 *
 * Negative risk (the account is being hurt):
 *   drawdown   equity fell this far from the run peak
 *   velocity   equity fell this fast over the last few ticks
 *   funding    an open position is paying an extreme funding rate
 *   basis      an open position is stretched far from the index
 *   regimeFlip an open position sits against the freshly classified regime
 *
 * Positive risk (profit is being given back):
 *   giveback   once a run was up by armPct, it has surrendered givebackPct
 *   exhaustion an open winner is at an extreme RSI (momentum is spent)
 *
 * The monitor returns a decision, never an order: the engine applies it as
 * de-risk (close half), lock (close half of winners) or stop (end the run).
 */

function num(value, fallback = null) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

const DEFAULT_NEGATIVE = { action: 'derisk', drawdownPct: 2.5, velocityPct: 1.2, fundingApr: 120, basisBps: 45 }
const DEFAULT_POSITIVE = { action: 'notify', givebackPct: 1.2, armPct: 1.5 }

/**
 * Peak-to-now drawdown, in percent.
 *
 * While a run is live this must be the *run* peak (baseline or the session's own
 * high-water mark), never the book's all-time peak: otherwise an old high keeps
 * the account permanently "in drawdown" and the monitor de-risks on every tick.
 */
function drawdownPct(summary, session) {
  const equity = num(summary?.equity, 0) ?? 0
  const base = num(session?.baselineEquity, null)
  const sessionPeak = num(session?.peakEquity, null)
  const peak = base !== null
    ? Math.max(base, sessionPeak ?? 0)
    : Math.max(num(summary?.peakEquity, 0) ?? 0, 0)
  if (!(peak > 0)) return 0
  return Number((((peak - equity) / peak) * 100).toFixed(3))
}

/** Equity change over the last `span` curve points, in percent. */
function velocityPct(curve, span = 3) {
  if (!Array.isArray(curve) || curve.length < span + 1) return 0
  const last = curve[curve.length - 1]?.equity
  const past = curve[curve.length - 1 - span]?.equity
  if (!(past > 0)) return 0
  return Number((((last - past) / past) * 100).toFixed(3))
}

function profitPct(summary, session) {
  const base = num(session?.baselineEquity, null) ?? num(summary?.startEquity, 0) ?? 0
  const equity = num(summary?.equity, 0) ?? 0
  if (!(base > 0)) return 0
  return Number((((equity - base) / base) * 100).toFixed(3))
}

/**
 * @param {object} input
 * @param {Array} input.instruments evaluated instruments (each has key/net/regime/features)
 * @param {object} input.summary     paper summary (equity, peakEquity, openPositions, curve)
 * @param {object} input.session     run session (baselineEquity, peakEquity, status)
 * @param {object} input.config      full settings (risk section is used)
 * @param {object} input.extras      { fundingByKey, premiumByKey }
 */
export function assess({ instruments = [], summary = {}, session = null, config = {}, extras = {} } = {}) {
  const negative = { ...DEFAULT_NEGATIVE, ...(config.risk?.negative ?? {}) }
  const positive = { ...DEFAULT_POSITIVE, ...(config.risk?.positive ?? {}) }
  const open = (summary.openPositions ?? []).map(position => ({
    ...position,
    instrument: instruments.find(item => item.key === position.key) ?? null,
  }))
  const equity = num(summary.equity, 0) ?? 0
  const curve = Array.isArray(summary.curve) ? summary.curve : []
  const triggers = []

  // ---- negative -----------------------------------------------------------
  const dd = drawdownPct(summary, session)
  if (dd >= negative.drawdownPct) {
    triggers.push({ group: 'negative', id: 'drawdown', value: dd, threshold: negative.drawdownPct, action: negative.action })
  }
  const velocity = velocityPct(curve, 3)
  if (velocity <= -Math.abs(negative.velocityPct)) {
    triggers.push({ group: 'negative', id: 'velocity', value: velocity, threshold: -Math.abs(negative.velocityPct), action: negative.action })
  }
  for (const position of open) {
    const fundingApr = num(extras.fundingByKey?.[position.key], null)
    const paying = position.side === 'long' ? fundingApr > 0 : fundingApr < 0
    if (fundingApr !== null && paying && Math.abs(fundingApr) >= Math.abs(negative.fundingApr)) {
      triggers.push({ group: 'negative', id: 'funding', key: position.key, label: position.label, value: fundingApr, threshold: negative.fundingApr, action: negative.action })
    }
    const premiumBps = num(extras.premiumByKey?.[position.key], null)
    if (premiumBps !== null && Math.abs(premiumBps) >= Math.abs(negative.basisBps)) {
      triggers.push({ group: 'negative', id: 'basis', key: position.key, label: position.label, value: premiumBps, threshold: negative.basisBps, action: negative.action })
    }
    const tone = position.instrument?.regime?.tone
    const against = (position.side === 'long' && tone === 'bear') || (position.side === 'short' && tone === 'bull')
    if (against) {
      triggers.push({ group: 'negative', id: 'regimeFlip', key: position.key, label: position.label, value: position.instrument?.regime?.id ?? '—', threshold: position.side, action: negative.action })
    }
  }

  // ---- positive -----------------------------------------------------------
  const pnlPct = profitPct(summary, session)
  const peakProfit = num(session?.peakProfitPct, pnlPct) ?? pnlPct
  if (peakProfit >= positive.armPct) {
    const giveback = Number((peakProfit - pnlPct).toFixed(3))
    if (giveback >= positive.givebackPct) {
      triggers.push({ group: 'positive', id: 'giveback', value: giveback, threshold: positive.givebackPct, action: positive.action })
    }
  }
  for (const position of open) {
    const rsi = num(position.instrument?.features?.rsi, null)
    const winning = (position.unrealised ?? 0) > 0
    if (!winning || rsi === null) continue
    if ((position.side === 'long' && rsi >= 78) || (position.side === 'short' && rsi <= 22)) {
      triggers.push({ group: 'positive', id: 'exhaustion', key: position.key, label: position.label, value: rsi, threshold: position.side === 'long' ? 78 : 22, action: positive.action })
    }
  }

  const negatives = triggers.filter(item => item.group === 'negative')
  const positives = triggers.filter(item => item.group === 'positive')
  const group = negatives.length ? 'negative' : positives.length ? 'positive' : 'neutral'
  const action = group === 'negative' ? negative.action : group === 'positive' ? positive.action : 'off'
  const distinct = new Set(triggers.map(item => item.id))
  const level = distinct.size >= 3 ? 'high' : distinct.size >= 1 ? 'medium' : 'low'
  return {
    ts: Date.now(),
    group,
    level,
    action,
    equity: Number(equity.toFixed(2)),
    pnlPct: Number(pnlPct.toFixed(3)),
    drawdownPct: dd,
    velocityPct: velocity,
    peakProfitPct: Number(peakProfit.toFixed(3)),
    triggers,
    openCount: open.length,
    summary: group === 'negative'
      ? `负向风险 ${negatives.length} 项 → ${action === 'stop' ? '停止本轮' : action === 'derisk' ? '减半仓位' : '仅提示'}`
      : group === 'positive'
        ? `正向风险 ${positives.length} 项 → ${action === 'lock' ? '锁定一半利润' : action === 'stop' ? '落袋停止' : '仅提示'}`
        : '未触发风险规则',
  }
}

/**
 * What the engine should actually do with a risk assessment.
 *
 * Two deliberate limits keep the machine from stopping "for no reason":
 *  - `stop` only fires when at least two independent triggers agree (`level` is
 *    medium or high). One funding spike or one regime flip is a reason to cut
 *    risk, not a reason to end a 24-hour run.
 *  - `freeze` stops opening new positions but lets the open book play out by its
 *    own stops and targets — the middle ground between "keep going" and "stop".
 */
export function reaction(assessment) {
  if (!assessment || assessment.group === 'neutral') return { kind: 'none' }
  if (assessment.action === 'off') return { kind: 'none' }
  const multi = assessment.level === 'medium' || assessment.level === 'high'
  if (assessment.group === 'negative') {
    if (assessment.action === 'stop') {
      return multi
        ? { kind: 'stop', reason: 'risk-negative' }
        : { kind: 'freeze', reason: 'risk-negative-single' }
    }
    if (assessment.action === 'freeze') return { kind: 'freeze', reason: 'risk-negative' }
    if (assessment.action === 'derisk') return { kind: 'derisk', portion: 0.5, reason: 'risk-negative' }
    return { kind: 'notify', reason: 'risk-negative' }
  }
  if (assessment.action === 'stop') {
    return multi
      ? { kind: 'stop', reason: 'risk-positive' }
      : { kind: 'lock', portion: 0.5, reason: 'risk-positive-single' }
  }
  if (assessment.action === 'freeze') return { kind: 'lock', portion: 0.5, reason: 'risk-positive' }
  if (assessment.action === 'lock') return { kind: 'lock', portion: 0.5, reason: 'risk-positive' }
  return { kind: 'notify', reason: 'risk-positive' }
}

/**
 * Independent portfolio risk kernel.
 */
const kernelNum = (v, d = 0) => Number.isFinite(Number(v)) ? Number(v) : d
export const PORTFOLIO_DEFAULTS = {
  maxPortfolioNotionalPct: 150,
  maxHeatPct: 8,
  maxPositions: 12,
  maxPerMarket: 8,
  maxSameSide: 10,
}
function marketOf(position) {
  return position.market ?? (String(position.key).includes('USDT') ? 'crypto' : 'other')
}
export function portfolioRisk({ equity = 0, positions = [], config = {} } = {}) {
  const limits = { ...PORTFOLIO_DEFAULTS, ...(config.risk ?? {}) }
  const rows = (Array.isArray(positions) ? positions : []).filter(Boolean)
  const eq = Math.max(0, kernelNum(equity))
  const reasons = []
  if (!(eq > 0)) reasons.push('账户净值无效')
  if (Object.keys(PORTFOLIO_DEFAULTS).some(key => !Number.isFinite(limits[key]) || limits[key] < 0)) reasons.push('组合风险限额无效')
  let notional = 0
  let heat = 0
  let unrealized = 0
  const byMarket = {}
  const bySide = { long: 0, short: 0 }
  for (const position of rows) {
    const mark = position.price ?? position.mark ?? position.lastPrice ?? position.entry
    const { qty, stop, side: direction } = position
    if (![mark, qty, stop].every(n => Number.isFinite(n) && n > 0) || !['long', 'short'].includes(direction)) {
      reasons.push(`${position.key} 持仓风险数据无效`)
      continue
    }
    notional += mark * qty
    unrealized += kernelNum(position.unrealised)
    heat += Math.max(0, direction === 'long' ? mark - stop : stop - mark) * qty
    const market = marketOf(position)
    byMarket[market] = (byMarket[market] ?? 0) + 1
    const side = position.side === 'short' ? 'short' : 'long'
    bySide[side] += 1
  }
  const notionalPct = eq > 0 ? (notional / eq) * 100 : null
  const heatPct = eq > 0 ? (heat / eq) * 100 : null
  if (notionalPct != null && notionalPct > Number(limits.maxPortfolioNotionalPct)) reasons.push(`组合名义敞口 ${notionalPct.toFixed(0)}% > ${limits.maxPortfolioNotionalPct}%`)
  if (heatPct != null && heatPct > Number(limits.maxHeatPct)) reasons.push(`组合止损热 ${heatPct.toFixed(1)}% > ${limits.maxHeatPct}%`)
  if (rows.length >= Number(limits.maxPositions)) reasons.push(`持仓数 ${rows.length} ≥ ${limits.maxPositions}`)
  const crowded = Object.entries(byMarket).find(([, count]) => count > Number(limits.maxPerMarket))
  if (crowded) reasons.push(`${crowded[0]} 持仓 ${crowded[1]} > ${limits.maxPerMarket}`)
  const sideCrowded = Object.entries(bySide).find(([, count]) => count > Number(limits.maxSameSide))
  if (sideCrowded) reasons.push(`${sideCrowded[0]} 方向 ${sideCrowded[1]} > ${limits.maxSameSide}`)
  return {
    ok: reasons.length === 0, block: reasons.length > 0,
    scale: heatPct != null && heatPct > Number(limits.maxHeatPct) * 0.75 ? 0.5 : 1,
    equity: eq, notional: Number(notional.toFixed(2)), notionalPct: notionalPct == null ? null : Number(notionalPct.toFixed(1)),
    heat: Number(heat.toFixed(2)), heatPct: heatPct == null ? null : Number(heatPct.toFixed(1)),
    unrealized: Number(unrealized.toFixed(2)), positions: rows.length, byMarket, bySide, limits, reasons,
  }
}

/** Pearson correlation of overlapping completed hourly returns only. */
export function correlations(instruments) {
  const result = {}
  const rows = instruments.filter(row => row.dataQuality === 'live' && row.hourlyReturns?.length)
  for (const [i, left] of rows.entries()) {
    const leftReturns = new Map(left.hourlyReturns)
    for (const right of rows.slice(i + 1)) {
      const pairs = right.hourlyReturns.filter(([at]) => leftReturns.has(at))
      if (pairs.length < 24) continue
      const x = pairs.map(([at]) => leftReturns.get(at))
      const y = pairs.map(([, value]) => value)
      const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length
      const mx = mean(x), my = mean(y)
      let covariance = 0, vx = 0, vy = 0
      for (let j = 0; j < x.length; j++) {
        covariance += (x[j] - mx) * (y[j] - my)
        vx += (x[j] - mx) ** 2
        vy += (y[j] - my) ** 2
      }
      if (!(vx > 0 && vy > 0)) continue
      const r = Math.max(-1, Math.min(1, covariance / Math.sqrt(vx * vy)))
      ;(result[left.key] ??= {})[right.key] = r
      ;(result[right.key] ??= {})[left.key] = r
    }
  }
  return result
}

/** Remaining stop-loss dollars available to this candidate. */
export function entryRoom(equity, positions, candidate, limits = {}, matrix = {}) {
  const book = portfolioRisk({ equity, positions, config: { risk: limits } })
  const market = marketOf(candidate)
  const side = candidate.direction
  if (book.block || (book.byMarket[market] ?? 0) >= book.limits.maxPerMarket || book.bySide[side] >= book.limits.maxSameSide) return 0
  let sharedHeat = 0
  for (const held of positions) {
    const sameSide = held.side === side
    const r = matrix[candidate.key]?.[held.key]
    const sameFactor = (limits.factors?.[held.key] ?? marketOf(held)) === (limits.factors?.[candidate.key] ?? market)
    const overlap = sameFactor && sameSide ? 1 : Math.max(0, (r ?? 0) * (sameSide ? 1 : -1))
    const mark = held.price ?? held.mark ?? held.lastPrice ?? held.entry
    sharedHeat += overlap * Math.max(0, held.side === 'long' ? mark - held.stop : held.stop - mark) * held.qty
  }
  return Math.max(0, Math.min(equity * (limits.maxFactorHeatPct ?? 4) / 100 - sharedHeat,
    equity * book.limits.maxHeatPct / 100 - book.heat,
    (equity * book.limits.maxPortfolioNotionalPct / 100 - book.notional) * candidate.stopDistance / candidate.price))
}
