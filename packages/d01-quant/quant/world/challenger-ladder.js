/**
 * Challenger ladder (1.0.107): a single snapshot is never a final verdict.
 *
 * Both loops keep promising near-misses in a challenger pool, accumulate
 * independent-window evidence, and give the best challenger a *trial*
 * promotion protected by the existing rollback monitor. Hard safety failures
 * (directional collapse / missing baselines / catastrophic loss) never enter
 * the pool. This turns "reject forever" into "watch → accumulate → trial →
 * confirm or roll back".
 */

export const CLASSIC_POOL = Object.freeze({
  maxAttempts: 4,          // initial audit + up to 3 rolling re-audits
  maxAttemptsIncludingFirst: 4,
  reauditAfterHours: 4,     // next rolling 12×4h audit after 4h of fresh data
  firstReauditDelayMin: 2,  // migrated near-misses get a fast first rolling look
  maxMeanLoss: -180,       // catastrophic mean per window → never pooled
  maxPromoteAttempts: 4,
})

/** A failed classic audit is worth watching if it was close (not a blow-up). */
export function classicAuditPromising(audit = {}) {
  const rawW = audit.windows
  const windows = typeof rawW === 'number' ? rawW : Number(rawW?.n ?? rawW?.summary?.n ?? (Array.isArray(rawW?.grid) ? rawW.grid.length : 0))
  const passRate = Number(audit.passRate)
  const wins = Number(audit.wins)
  const mean = Number(audit.meanNetDiff)
  if (!(windows >= 8) || !Number.isFinite(passRate) || !Number.isFinite(wins)) return { promising: false, reason: 'incomplete-audit' }
  if (Number.isFinite(mean) && mean < CLASSIC_POOL.maxMeanLoss) return { promising: false, reason: `mean ${mean} < ${CLASSIC_POOL.maxMeanLoss}` }
  if (passRate >= 0.33 && wins >= 4) return { promising: true, reason: `passRate ${(passRate * 100).toFixed(1)}% / wins ${wins}/${windows}` }
  if (wins >= 6) return { promising: true, reason: `wins ${wins}/${windows} (≥6)` }
  return { promising: false, reason: `passRate ${(passRate * 100).toFixed(1)}% / wins ${wins}/${windows} too weak` }
}

/**
 * Accumulate independent 12×4h window audits of the same frozen artifact.
 * - promote: any single audit passes, OR after ≥2 audits the pooled mean is
 *   positive with more wins than losses and pooled gate pass rate ≥50%.
 * - trial: promotion comes from pooled evidence rather than a single passing
 *   audit; the caller promotes with a probation flag (rollback monitor active).
 * - exhausted: after maxAttempts or a catastrophic pooled mean → retire.
 */
export function classicCumulative(attempts = [], { maxAttempts = CLASSIC_POOL.maxAttempts } = {}) {
  const valid = attempts.filter(a => a && Number.isFinite(Number(a.windows)) && Number(a.windows) > 0 && Number.isFinite(Number(a.meanNetDiff)))
  let windows = 0, wins = 0, losses = 0, passCount = 0, totalNetDiff = 0
  for (const a of valid) {
    windows += Number(a.windows) || 0
    wins += Number(a.wins) || 0
    losses += Number(a.losses) || 0
    passCount += Number(a.passCount) || 0
    totalNetDiff += Number(a.totalNetDiff) || (Number(a.meanNetDiff) * Number(a.windows))
  }
  const meanNetDiff = windows > 0 ? totalNetDiff / windows : null
  const passRate = windows > 0 ? passCount / windows : null
  const anyPassed = valid.some(a => a.passed === true)
  const pooledPositive = valid.length >= 2 && meanNetDiff > 0 && wins > losses && passRate >= 0.5
  const promote = anyPassed || pooledPositive
  const exhausted = !promote && (valid.length >= maxAttempts || (valid.length >= 2 && meanNetDiff < -100 && passRate < 0.25))
  return {
    attempts: valid.length, windows, wins, losses, passCount,
    passRate: passRate == null ? null : Number(passRate.toFixed(4)),
    totalNetDiff: Number(totalNetDiff.toFixed(2)),
    meanNetDiff: meanNetDiff == null ? null : Number(meanNetDiff.toFixed(2)),
    anyPassed, pooledPositive, promote,
    trial: promote && !anyPassed,
    exhausted,
  }
}

export const ONE_POOL = Object.freeze({
  maxChallengers: 8,
  trialAfterRejects: 4,     // after a stall, a watched near-miss may go on trial
  minWatchedRounds: 2,      // must survive at least two rounds in the pool (accumulation)
  minOverallAcc: 0.49,
  minHighConfAcc: 0.47,
  minHighConfSamples: 50,
  minNetMean: -0.01,
  minDirectionShare: 0.08,  // both sides must be present (not 100% short/long)
  minPredLongShare: 0.05,
  maxPredLongShare: 0.95,
  maxBaselineGap: 0.07,
  maxActiveOverallDrop: 0.03,
  maxActiveHighConfDrop: 0.04,
})

function clampNum(v, lo, hi) { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : lo }

/**
 * Classify a failed ONE gate result:
 *  - hardBlocked: degenerate / missing evidence / catastrophic → never trial.
 *  - poolEligible: non-degenerate near-miss → keep in challenger pool, score,
 *    watch across rounds; may be trial-promoted after a stall.
 */
export function oneChallengerAssessment(gate = {}, res = {}, active = null) {
  const reasons = Array.isArray(gate.reasons) ? gate.reasons : []
  const hard = []
  const softFlags = []
  const bias = res?.bias?.highConf || null
  const predLongShare = Number(res?.bias?.predLongShare ?? bias?.predLongShare)
  const acc = Number(res?.overallAcc), hc = Number(res?.highConfAcc), hcN = Number(res?.highConfSamples)
  const net = Number(res?.netMean), samples = Number(res?.testSamples)
  if (res?.ok !== true) hard.push('train-failed')
  if (!(samples >= 300)) hard.push('samples<300')
  if (!(hcN >= ONE_POOL.minHighConfSamples)) hard.push('highConfSamples<50')
  if (!bias || !Number.isFinite(Number(bias.longShare)) || !Number.isFinite(Number(bias.shortShare))) hard.push('missing-direction-bias')
  if (bias) {
    // 1.0.107: a highConf-only collapse (e.g. 52.69% overall with +6.8pp edge
    // over alwaysDown, but top-20% confidence happens to be all short) is not
    // treated as catastrophic here: it may enter the pool and be trial-promoted
    // with capped ensemble influence + rollback monitoring. A collapse of the
    // OVERALL predictions (all long/all short) remains hard-blocked.
    if (Number(bias.longShare) < ONE_POOL.minDirectionShare || Number(bias.shortShare) < ONE_POOL.minDirectionShare) softFlags.push('highConf-direction-collapse')
    if (!(predLongShare >= ONE_POOL.minPredLongShare) || predLongShare > ONE_POOL.maxPredLongShare) hard.push('overall-direction-collapse')
  }
  if (!(acc >= ONE_POOL.minOverallAcc)) hard.push('overallAcc<0.49')
  if (!(hc >= ONE_POOL.minHighConfAcc)) hard.push('highConfAcc<0.47')
  if (!(net >= ONE_POOL.minNetMean)) hard.push('netMean<-1%')
  if (!res?.highConfEdgeVsAlwaysDown || !res?.overallEdgeVsAlwaysDown) hard.push('missing-baseline-edge')
  const baselineBest = Math.max(...Object.values(res?.baselines || {}).map(b => Number(b?.acc)).filter(Number.isFinite), -1)
  if (baselineBest > 0 && acc < baselineBest - ONE_POOL.maxBaselineGap) hard.push('baseline-gap')
  const am = res?.activeBaseline
  if (am && Number.isFinite(Number(am.overallAcc)) && (Number(am.overallAcc) - acc) > ONE_POOL.maxActiveOverallDrop) hard.push('active-overall-drop')
  if (am && Number.isFinite(Number(am.highConfAcc)) && (Number(am.highConfAcc) - hc) > ONE_POOL.maxActiveHighConfDrop) hard.push('active-highConf-drop')
  const hcEdge = Number(res?.highConfEdgeVsAlwaysDown?.delta?.acc)
  const overallEdge = Number(res?.overallEdgeVsAlwaysDown?.delta?.acc)
  const score = acc * 0.45 + hc * 0.45
    + clampNum(hcEdge, -0.05, 0.05) * 2.0
    + clampNum(overallEdge, -0.05, 0.05) * 1.5
    + clampNum(net, -0.01, 0.01) * 5
  return {
    hardBlocked: hard.length > 0,
    hard,
    softFlags,
    poolEligible: hard.length === 0 && reasons.length > 0,
    gatePassed: gate.passed === true,
    reasons: reasons.slice(0, 8),
    score: Number(score.toFixed(5)),
    metrics: { overallAcc: acc, highConfAcc: hc, highConfSamples: hcN, netMean: net, samples },
    direction: bias ? { longShare: bias.longShare, shortShare: bias.shortShare, predLongShare } : null,
  }
}

/** Best still-untried challenger by score; watchedRounds is accumulated evidence. */
export function onePickChallenger(challengers = []) {
  return [...(challengers || [])]
    .filter(c => c && c.trialed !== true && c.hardBlocked !== true && Number(c.watchedRounds || 0) >= 1)
    .sort((a, b) => Number(b.score || 0) - Number(a.score || 0) || Number(b.watchedRounds || 0) - Number(a.watchedRounds || 0))[0] || null
}

/** After a stall, trial the best challenger once it has been watched ≥2 rounds (or rejects≥6). */
export function oneShouldTrial({ consecutiveRejects = 0, challengers = [] } = {}) {
  const rejects = Number(consecutiveRejects) || 0
  const best = onePickChallenger(challengers)
  if (!best) return { trial: false, reason: 'no-pool-eligible-challenger', challenger: null }
  // 1.0.107b: never trial on a single sighting — even during a long rejection
  // streak. Accumulation is the point: the same near-miss family must have been
  // watched ≥2 rounds (or seeded from repeated historical rounds).
  if (Number(best.watchedRounds || 0) < ONE_POOL.minWatchedRounds) {
    return { trial: false, reason: `watched ${best.watchedRounds} < ${ONE_POOL.minWatchedRounds} rounds`, challenger: null }
  }
  // History-seeded candidates already carry repeated prior-round evidence
  // (watchedRounds = repeat count); they don't need a fresh 4-reject streak.
  if (rejects < ONE_POOL.trialAfterRejects && best.source !== 'history-seed') {
    return { trial: false, reason: `watching (rejects ${rejects}, watched ${best.watchedRounds} rounds)`, challenger: best }
  }
  return { trial: true, reason: `近失挑战者 ${best.version} 已观察 ${best.watchedRounds} 轮（连续拒绝 ${rejects}）；非退化，进入试验性上线，由回滚监控跟踪`, challenger: best }
}
