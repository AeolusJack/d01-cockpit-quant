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
