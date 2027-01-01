/**
 * Strategy contribution attribution (1.0.96).
 *
 * Before this module a trade only carried `strategyIds` — and in the live
 * engine that list was almost always all eight classic strategies (because
 * `item.signal.contributions` contained every strategy, including direction=0).
 * `evolveFromJournal` grouped by that list, so every strategy got identical
 * statistics and only a common scaling could be learned.
 *
 * Now each entry stores the real per-strategy contribution:
 *   { id, family, direction: -1|0|1, strength, weight, score, reason }
 * for the nine classic strategies plus synthetic `trendAlign` / `yuanshi` legs
 * when they actually decided the trade. On close, each contribution is scored
 * against realized PnL:
 *   baseReturn = pnl / notional
 *   alignedReturn = contribution.direction × tradeSide × baseReturn
 * A contribution is "aligned" when its direction agrees with the realized
 * outcome (same side & profitable, or opposite side & losing): direction ×
 * tradeSide × sign(pnl) > 0. This is the basis for relative strategy
 * performance; only the nine classic ids are used to adjust classic weights.
 */
export const CLASSIC_STRATEGY_IDS = Object.freeze(['trend', 'breakout', 'reversion', 'shock', 'funding', 'event', 'capital', 'antiQuant', 'chan'])
const CLASSIC = new Set(CLASSIC_STRATEGY_IDS)

export function isClassicStrategy(id) { return CLASSIC.has(String(id)) }

function sideSignOf(direction) {
  const s = String(direction ?? '')
  if (s === 'long' || s === 'buy' || s === 'BUY' || s === 1 || s === '1') return 1
  if (s === 'short' || s === 'sell' || s === 'SELL' || s === -1 || s === '-1') return -1
  return 0
}
function dirCode(v) { const n = Number(v); return n > 0 ? 1 : n < 0 ? -1 : 0 }

/**
 * Build the auditable contribution list for a decision, using the real
 * classic contributions already computed and the real ensemble legs.
 * @param {{rawContributions?: any[], classicLeg?: object|null, modelLeg?: object|null, ensemble?: object|null, finalDirection?: string|null}} input
 */
export function buildDecisionContributions({ rawContributions = [], classicLeg = null, modelLeg = null, ensemble = null, finalDirection = null } = {}) {
  const byId = new Map()
  for (const row of Array.isArray(rawContributions) ? rawContributions : []) {
    const id = String(row?.id ?? '').trim()
    if (!id) continue
    // Keep the classic strategies + any already-attached model leg; synthetic
    // trendAlign/yuanshi are rebuilt below from the actual ensemble legs.
    if (!CLASSIC.has(id) && id !== 'yuanshi') continue
    if (id === 'yuanshi') continue
    byId.set(id, {
      id, family: row.family ?? null, direction: dirCode(row.direction), strength: Number(row.strength ?? 0) || 0,
      weight: Number(row.weight ?? 0) || 0, score: Number(row.score ?? 0) || 0,
      reason: row.reason ?? null, note: row.note ?? null, primary: row.primary === true,
    })
  }
  const classicDir = sideSignOf(classicLeg?.direction)
  if (classicLeg && classicDir && ![...byId.values()].some(c => c.direction !== 0)) {
    // Trend-aligned entries can occur when raw classic strategies were flat;
    // record the decision leg as its own contribution so attribution still
    // names the real source (not counted as one of the nine weights).
    const w = Number(ensemble?.weights?.classicWeight ?? 0.6) || 0.6
    byId.set('trendAlign', { id: 'trendAlign', family: 'classic', direction: classicDir, strength: Number(classicLeg.conviction ?? 0) || 0, weight: w, score: classicDir * (Number(classicLeg.conviction ?? 0) || 0) * w, reason: 'trend/classic align leg', primary: false })
  }
  const modelDir = sideSignOf(modelLeg?.direction) || dirCode(modelLeg?.direction === 'short' ? -1 : modelLeg?.direction === 'long' ? 1 : 0)
  if (modelLeg && modelDir) {
    const w = Number(ensemble?.weights?.modelWeight ?? 0.4) || 0.4
    const strength = Number(modelLeg.conviction ?? modelLeg.confidence ?? 0.5) || 0.5
    byId.set('yuanshi', { id: 'yuanshi', family: 'model', direction: modelDir, strength, weight: w, score: modelDir * strength * w, reason: `ONE model leg ${modelLeg.direction ?? ''}`.trim(), primary: true })
  }
  const final = sideSignOf(finalDirection)
  return [...byId.values()]
    .map(c => ({ ...c, alignedWithFinal: final ? (c.direction === final ? 1 : c.direction === 0 ? 0 : -1) : 0 }))
}

/** Strategy ids that genuinely took a side (not the full strategy list). */
export function contributorIds(contributions = [], { includeModel = true } = {}) {
  const ids = new Set()
  for (const c of Array.isArray(contributions) ? contributions : []) {
    if (!c || !c.direction) continue
    if (c.id === 'yuanshi') { if (includeModel) ids.add('yuanshi'); continue }
    if (c.id === 'trendAlign') continue
    if (CLASSIC.has(c.id)) ids.add(c.id)
  }
  return [...ids]
}

/**
 * Score each contribution against realized PnL. `pnl` is net of costs as
 * recorded on the trade; `notional` is entry notional so the return is
 * comparable across position sizes. If notional is missing, pnl (U) is used.
 */
export function computeTradeAttribution({ contributions = [], side = null, pnl = 0, notional = 0, pnlPct = null } = {}) {
  const ss = sideSignOf(side)
  const net = Number(pnl) || 0
  const notionalN = Number(notional) > 0 ? Number(notional) : 0
  const baseReturn = notionalN > 0 ? net / notionalN : (Number.isFinite(Number(pnlPct)) ? Number(pnlPct) / 100 : net)
  const items = []
  for (const c of Array.isArray(contributions) ? contributions : []) {
    const dir = dirCode(c?.direction)
    if (!dir || !ss) continue
    const alignedReturn = dir * ss * baseReturn
    const aligned = net === 0 ? 0 : (dir * ss * Math.sign(net) > 0 ? 1 : -1)
    items.push({
      id: c.id, family: c.family ?? null, direction: dir, strength: Number(c.strength ?? 0) || 0,
      weight: Number(c.weight ?? 0) || 0, score: Number(c.score ?? 0) || 0,
      alignedWithTrade: dir * ss, alignedReturn: Number(alignedReturn.toFixed(8)), aligned,
      classic: CLASSIC.has(String(c.id)),
    })
  }
  return {
    basis: 'contribution_direction_vs_realized_pnl',
    side: ss > 0 ? 'long' : ss < 0 ? 'short' : null,
    pnl: Number(net.toFixed(6)), notional: Number(notionalN.toFixed(4)), baseReturn: Number(baseReturn.toFixed(8)),
    items,
    contributors: items.map(x => x.id),
    alignedContributors: items.filter(x => x.aligned > 0).map(x => x.id),
  }
}

/** Summarise contribution-aligned performance per strategy for a set of journal rows. */
export function summarizeContributionAttribution(journal = []) {
  const by = new Map()
  let rowsWithContrib = 0
  let totalObservations = 0
  let allSum = 0
  for (const row of Array.isArray(journal) ? journal : []) {
    const items = Array.isArray(row?.attribution?.items) && row.attribution.items.length
      ? row.attribution.items
      : (Array.isArray(row?.contributions) ? computeTradeAttribution({ contributions: row.contributions, side: row.side, pnl: row.pnl, notional: row.notional ?? (Number(row.entry) * Number(row.qty)), pnlPct: row.pnlPct }).items : [])
    if (items.length) rowsWithContrib += 1
    for (const it of items) {
      if (!it?.classic || !CLASSIC.has(String(it.id))) continue
      if (!Number.isFinite(Number(it.alignedReturn))) continue
      const s = by.get(it.id) ?? { id: it.id, n: 0, aligned: 0, alignedReturnSum: 0, observed: 0 }
      s.n += 1; s.observed += 1
      s.alignedReturnSum += Number(it.alignedReturn)
      if (Number(it.aligned) > 0) s.aligned += 1
      if (Number(it.aligned) !== 0) totalObservations += 1
      allSum += Number(it.alignedReturn)
      by.set(it.id, s)
    }
  }
  const overallAvg = totalObservations > 0 ? allSum / totalObservations : 0
  const strategies = {}
  for (const [id, s] of by) {
    const avg = s.n ? s.alignedReturnSum / s.n : 0
    strategies[id] = {
      n: s.n, aligned: s.aligned, alignedRate: s.n ? Number((s.aligned / s.n).toFixed(4)) : null,
      avgAlignedReturn: Number(avg.toFixed(8)), relativeReturn: Number((avg - overallAvg).toFixed(8)),
    }
  }
  return { basis: 'contribution_direction_vs_realized_pnl', rowsWithContrib, totalObservations, overallAvgAlignedReturn: Number(overallAvg.toFixed(8)), strategies }
}

export default { CLASSIC_STRATEGY_IDS, buildDecisionContributions, contributorIds, computeTradeAttribution, summarizeContributionAttribution, isClassicStrategy }
