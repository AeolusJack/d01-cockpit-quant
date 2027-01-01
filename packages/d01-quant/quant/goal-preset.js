/**
 * Goal → risk/position dials solver.
 *
 * The user thinks in outcomes: "use about 50% of equity as margin, no position
 * count limit, each position's margin between 0.20 and 0.30 U". The existing
 * dials are mechanical percentages and caps (singlePositionPct, maxGrossPct,
 * risk.maxPositions, maxHeatPct, balance quotas...). Asking a user to derive
 * twenty interdependent numbers by hand is unreasonable; this module solves
 * them deterministically and returns the exact patches for config.sizing,
 * config.risk and config.balance.
 *
 * Definitions (all from the user's point of view):
 *   capital utilization = used margin / account equity. On OKX, margin used by
 *     open positions = equity − available; for the target we size as
 *     positions × (per-position notional / leverage).
 *   per-position margin  = notional / leverage. The existing manual dial
 *     (singlePositionPct = notional / equity) is capped at 50%; goal mode
 *     widens that cap to 300% equity notional for small books so a ~1U-margin
 *     position can clear OKX minimum contracts (e.g. 0.01 SPY ≈ 7.3U notional).
 *     At 10x, 300% equity notional = 30% equity margin; total gross is still
 *     capped at 5× equity (50% equity margin at 10x). Goal mode never exceeds
 *     these limits and warns whenever a requested target needs them.
 *   unlimited count      = the kernel's hard ceiling of 20 positions; it is
 *     shown as "不限（最多20笔）" rather than pretending to be unbounded.
 *
 * Hard limits are never exceeded: single position ≤50% equity notional, total
 * gross notional ≤5× equity (maxGrossPct/maxLeverage clamps), maxPositions ≤20,
 * maxHeatPct ≤25, maxPortfolioNotionalPct ≤500, balance quotas ≤100/300.
 * If the requested goal is impossible under those limits, the solver returns
 * feasible:false with a concrete maximum and does NOT produce patches; the
 * endpoint refuses to apply. It never changes leverage, stops/targets, circuit
 * breakers, forced-entry or existing positions.
 */
export const GOAL_DEFAULTS = Object.freeze({
  maxPositionsHard: 20, singleNotionalPctMax: 3.0, grossNotionalMultMax: 5,
  maxHeatPctMax: 25, maxPortfolioNotionalPctMax: 500, balanceQuotaMax: 100, maxNetExposurePctMax: 300,
})

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Number(v) : lo))
const r = (v, d = 2) => Number(Number(v).toFixed(d))
const pct = v => `${(Number(v) * 100).toFixed(2)}%`

export function normalizeGoalInput(goals = {}, { equity = 0, leverage = 10 } = {}) {
  const eq = Number(equity) > 0 ? Number(equity) : 0
  const L = clamp(leverage, 1, 20)
  const singleCapMargin = eq > 0 ? r(eq * GOAL_DEFAULTS.singleNotionalPctMax / L, 4) : 0
  const util = clamp(goals.utilizationPct, 2, 100)
  const rawLimit = goals.positionLimit
  const limited = rawLimit !== null && rawLimit !== undefined && rawLimit !== '' && rawLimit !== 'unlimited' && Number.isFinite(Number(rawLimit))
  const positionLimit = limited ? Math.round(clamp(rawLimit, 1, GOAL_DEFAULTS.maxPositionsHard)) : GOAL_DEFAULTS.maxPositionsHard
  let perMin = Number(goals.perPositionMin)
  let perMax = Number(goals.perPositionMax)
  if (!Number.isFinite(perMin) || perMin <= 0) perMin = Math.max(0.01, r(singleCapMargin * 0.65, 2))
  if (!Number.isFinite(perMax) || perMax <= 0) perMax = Math.max(perMin, r(singleCapMargin, 2))
  perMin = Math.max(0.01, r(perMin, 4)); perMax = Math.max(perMin, r(perMax, 4))
  return { equity: eq, leverage: L, limited, positionLimit, unlimited: !limited, utilizationPct: r(util, 2), perPositionMin: perMin, perPositionMax: perMax, singleCapMargin }
}

/**
 * @param {{equity:number, leverage?:number, usedMargin?:number, openPositions?:number,
 *   sizing?:object, risk?:object, balance?:object,
 *   goals?:{utilizationPct?:number, positionLimit?:number|string|null, perPositionMin?:number, perPositionMax?:number}}} input
 */
export function solveGoalPreset(input = {}) {
  const { sizing = {}, risk = {}, balance = {}, usedMargin = 0, openPositions = 0 } = input
  const g = normalizeGoalInput(input.goals ?? {}, input)
  const { equity: eq, leverage: L, limited, positionLimit, utilizationPct: requestedUtilPct } = g
  if (!(eq > 0)) return { feasible: false, error: '账户权益无效，无法计算目标仓位', warnings: ['账户权益无效，无法计算目标仓位'], goals: g }
  const currentUsed = Math.max(0, Number(usedMargin) || 0)
  const currentUtilPct = r((currentUsed / eq) * 100, 1)
  const warnings = []

  // Hard limits of the sizing kernel.
  const singleCapMargin = g.singleCapMargin // 50% equity notional / leverage
  const minFloorNotional = Math.max(eq * 0.05, Math.min(Number(sizing.minNotional ?? 25), 0.25)) // minSinglePositionPct 5%
  const minFloorMargin = r(minFloorNotional / L, 4)
  const maxUtilByCapsPct = r(Math.min(GOAL_DEFAULTS.grossNotionalMultMax, positionLimit * GOAL_DEFAULTS.singleNotionalPctMax) / L * 100, 1)
  // Keep full precision for the arithmetic (rounding 2.905 → 2.90 would turn
  // 10 × 0.2905 into 10 × 0.29 and silently miss the 50% target by 0.1pp).
  const targetMarginRaw = eq * requestedUtilPct / 100
  const targetMargin = r(targetMarginRaw, 2)

  if (requestedUtilPct > maxUtilByCapsPct + 0.05) {
    const why = limited
      ? `仓位上限 ${positionLimit} 笔时，目标模式每笔最多占权益 300%（名义，约 30% 权益保证金 @10x），当前 ${L}x 杠杆下最高只能做到约 ${maxUtilByCapsPct}% 的保证金占用。`
      : `当前 ${L}x 杠杆下，系统总敞口上限为 5×权益（每笔最多 50% 权益名义），最高只能做到约 ${maxUtilByCapsPct}% 的保证金占用。`
    warnings.push(`目标 ${requestedUtilPct}% 超出上限：${why}请降低目标，或手动调整杠杆/仓位上限。`)
    return { feasible: false, error: warnings[0], warnings, goals: g, inputs: { equity: eq, leverage: L, usedMargin: r(currentUsed), openPositions, currentUtilizationPct: currentUtilPct }, limits: { maxUtilizationPct: maxUtilByCapsPct, singleCapMargin: r(singleCapMargin, 4), positionLimit } }
  }

  // Per-position margin range, bounded by kernel limits.
  const effMaxMargin = Math.min(g.perPositionMax, singleCapMargin)
  const effMinMargin = Math.max(g.perPositionMin, minFloorMargin)
  // Small tolerance: the UI caps its default at 2 decimals (e.g. 0.29), which
  // can be a fraction of a cent above a moving equity's exact 50%-equity cap
  // (0.2899). Only warn when the user's max is meaningfully above the cap.
  if (g.perPositionMax > singleCapMargin + 0.011) warnings.push(`单笔保证金上限 ${g.perPositionMax}U 超过系统单笔上限（300% 权益名义 ÷ ${L}x ≈ ${r(singleCapMargin, 2)}U），已按 ${r(singleCapMargin, 2)}U 计算。`)
  if (g.perPositionMin < minFloorMargin - 1e-9) warnings.push(`单笔保证金下限 ${g.perPositionMin}U 低于系统最小仓位（约 ${r(minFloorMargin, 3)}U），已按该下限计算。`)
  if (effMinMargin > effMaxMargin + 1e-9) {
    warnings.push(`单笔保证金范围 ${g.perPositionMin}–${g.perPositionMax}U 与系统上限（单笔最多 ${r(singleCapMargin, 2)}U）不兼容，请调整范围。`)
    return { feasible: false, error: warnings[warnings.length - 1], warnings, goals: g, inputs: { equity: eq, leverage: L, usedMargin: r(currentUsed), openPositions, currentUtilizationPct: currentUtilPct } }
  }

  // Pick the fewest positions whose equal margin lands inside the user's range.
  const nMin = Math.max(1, Math.ceil(targetMarginRaw / effMaxMargin - 1e-9))
  const nMaxByRange = Math.floor(targetMarginRaw / effMinMargin + 1e-9)
  const nMax = Math.min(positionLimit, nMaxByRange)
  if (nMin > nMax) {
    let reason
    if (nMin > positionLimit) {
      reason = `按 ${requestedUtilPct}% 目标与单笔上限 ${r(effMaxMargin, 2)}U，至少需要 ${nMin} 笔；但仓位上限是 ${positionLimit} 笔。`
    } else {
      reason = `目标占用 ${targetMargin}U 无法拆进 ${g.perPositionMin}–${g.perPositionMax}U 的单笔范围（至少需 ${nMin} 笔，按最低单笔最多 ${Math.max(0, nMaxByRange)} 笔），请放宽范围或调整目标。`
    }
    const achievable = r(Math.min(positionLimit * effMaxMargin, targetMargin) / eq * 100, 1)
    warnings.push(`${reason} 当前条件下最高约 ${achievable}% 资金占用。`)
    return { feasible: false, error: warnings[warnings.length - 1], warnings, goals: g, limits: { maxUtilizationPct: achievable, singleCapMargin: r(singleCapMargin, 4), positionLimit }, inputs: { equity: eq, leverage: L, usedMargin: r(currentUsed), openPositions, currentUtilizationPct: currentUtilPct } }
  }

  const positions = nMin
  const perMargin = targetMarginRaw / positions
  const perNotional = perMargin * L
  const pctEquity = perNotional / eq
  const grossMult = (positions * perNotional) / eq
  const maxPositionsSetting = limited ? positionLimit : GOAL_DEFAULTS.maxPositionsHard
  const grossPct = Math.min(500, Math.max(20, Math.ceil(grossMult * 100 - 1e-9)))
  const maxGrossMult = Math.min(GOAL_DEFAULTS.grossNotionalMultMax, Math.max(0.1, r(grossMult + 0.02, 2)))
  const singlePositionPct = clamp(r(pctEquity, 4), 0.02, GOAL_DEFAULTS.singleNotionalPctMax)

  const baseSizing = {
    ...sizing,
    positionMode: 'manual', singlePositionPct,
    minPositionPct: 0.05, maxPositionPct: 0.5,
    maxSymbolPct: 1, // max margin/equity cap per symbol (clamped ≤1); per-position notional cap is already ≤50% equity
    maxGrossPct: maxGrossMult, maxLeverage: maxGrossMult,
    minSinglePositionPct: 0.05,
  }
  const baseRisk = {
    ...risk,
    maxPositions: maxPositionsSetting,
    maxSameSide: 30, maxPerMarket: 30,
    maxHeatPct: GOAL_DEFAULTS.maxHeatPctMax,
    maxFactorHeatPct: 20,
    maxPortfolioNotionalPct: Math.min(GOAL_DEFAULTS.maxPortfolioNotionalPctMax, Math.max(grossPct, 20)),
  }
  const baseBalance = {
    ...balance,
    enabled: balance.enabled !== false,
    maxSideSharePct: 100, maxNetExposurePct: GOAL_DEFAULTS.maxNetExposurePctMax,
    minBalancePositions: 2,
    cryptoMaxSharePct: 100, usMaxSharePct: 100, otherMaxSharePct: 100,
  }

  const changed = []
  const add = (label, from, to) => { if (String(from) !== String(to)) changed.push({ label, from, to }) }
  if (sizing.positionMode !== 'manual') add('仓位模式', sizing.positionMode ?? '—', 'manual（按目标单笔）')
  add('单笔占权益', pct(Number(sizing.singlePositionPct ?? 0)), pct(singlePositionPct))
  add('单笔保证金', '—', `≈${r(perMargin, 2)}U（名义≈${r(perNotional, 2)}U）`)
  add('最大仓位数', risk.maxPositions ?? '—', maxPositionsSetting)
  add('单侧/单市场持仓上限', `${risk.maxSameSide ?? '—'}/${risk.maxPerMarket ?? '—'}`, '30/30')
  add('组合名义敞口上限', `${risk.maxPortfolioNotionalPct ?? '—'}%`, `${baseRisk.maxPortfolioNotionalPct}%`)
  add('组合止损热上限', `${risk.maxHeatPct ?? '—'}%`, `${baseRisk.maxHeatPct}%`)
  add('总敞口上限（权益倍数）', `${sizing.maxGrossPct ?? '—'}×`, `${maxGrossMult}×`)
  add('多空侧集中度上限', `${balance.maxSideSharePct ?? '—'}%`, '100%')
  add('多空净敞口上限', `${balance.maxNetExposurePct ?? '—'}%`, `${baseBalance.maxNetExposurePct}%`)
  add('市场配额（加密/美股/其它）', `${balance.cryptoMaxSharePct ?? '—'}/${balance.usMaxSharePct ?? '—'}/${balance.otherMaxSharePct ?? '—'}%`, '100/100/100%')

  const summary = [
    `目标资金占用 ${requestedUtilPct.toFixed(1)}%（约 ${r(targetMargin, 2)}U 保证金 / 权益 ${r(eq, 2)}U）；当前约 ${currentUtilPct.toFixed(1)}%（已用 ${r(currentUsed, 2)}U / ${openPositions} 笔）。`,
    `执行方式：约 ${positions} 笔 × 单笔保证金 ${r(perMargin, 2)}U（名义 ${r(perNotional, 2)}U，占权益 ${(pctEquity * 100).toFixed(1)}%，${L}x 杠杆）；总名义约 ${r(positions * perNotional, 2)}U（${r(grossMult, 2)}× 权益）。`,
    `将自动调整：单笔占权益 ${(singlePositionPct * 100).toFixed(1)}%、总敞口上限 ${maxGrossMult}×权益、仓位上限 ${limited ? positionLimit + ' 笔' : '20 笔（“不限”按系统上限）'}、组合止损热 ${baseRisk.maxHeatPct}%、组合名义上限 ${baseRisk.maxPortfolioNotionalPct}%，并放宽多空/市场配额以允许单边持仓。`,
    '不改：杠杆、止损/止盈、强平与回撤熔断、强制开仓/对冲、已有持仓；新开仓按新拨盘生效，已有持仓不重开/不加仓。',
  ]
  if (currentUtilPct > requestedUtilPct) warnings.push(`当前资金占用 ${currentUtilPct}% 已高于目标 ${requestedUtilPct}%；新拨盘不会自动减仓，先不再新增。`)
  if (limited && maxPositionsSetting > positions) warnings.push(`按目标只需 ${positions} 笔；仓位上限设为 ${positionLimit} 笔，多出的仓位数不会自动使用。`)
  warnings.push('资金占用越高，同等行情波动对权益的影响越大；目标为计划值，实际成交受信号、流动性与最小手数影响，不保证达到。')

  return {
    feasible: true, warnings, goals: g,
    inputs: { equity: r(eq, 2), leverage: L, usedMargin: r(currentUsed), openPositions, currentUtilizationPct: currentUtilPct },
    result: {
      targetUtilizationPct: requestedUtilPct, targetMarginUsd: r(targetMargin, 2), expectedMarginUsd: r(targetMargin, 2), expectedUtilizationPct: r(requestedUtilPct, 1),
      positions, perPositionMarginUsd: r(perMargin, 3), perPositionNotionalUsd: r(perNotional, 2), perPositionPctEquity: r(pctEquity * 100, 1),
      grossNotionalUsd: r(positions * perNotional, 2), grossExposureMult: r(grossMult, 2), singlePositionPct, maxPositionsSetting,
    },
    limits: { maxUtilizationPct: maxUtilByCapsPct, singleCapMargin: r(singleCapMargin, 4), positionLimit },
    patch: { sizing: baseSizing, risk: baseRisk, balance: baseBalance },
    changed, summary, notes: warnings,
  }
}

export default { solveGoalPreset, normalizeGoalInput, GOAL_DEFAULTS }
