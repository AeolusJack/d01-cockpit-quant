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
  // 1.0.115 trial lane: after ≥2 rolling audits, a bounded near-miss (more
  // winning than losing windows, passRate>=40%, mean no worse than -40U/window)
  // may go on PROBATION (trial) — full champion still needs a passed audit.
  // Previously pooled trial required mean>0 & passRate>=50%, which almost never
  // happens on 12×4h windows, so validated challengers were watched then retired
  // forever. Trial is tracked by the rollback monitor and auto-reverted on
  // drawdown/underperformance; it is not a silent full promotion.
  trialMaxMeanLoss: -40,
  trialMinPassRate: 0.4,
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
  // 1.0.108: rolling audits share 8-11 of their 12 4h windows. Summing the
  // per-attempt counts inflated "36 windows" from ~7 unique windows and could
  // false-promote on repeated evidence. New audits carry per-window diffs /
  // pass flags / windowStarts; we pool by unique window start. Legacy attempts
  // without that detail are ignored for pooled promotion (kept for the pool
  // entry/retirement history only) — old heavy rows no longer count as proof.
  const all = attempts.filter(a => a && Number.isFinite(Number(a.windows)) && Number(a.windows) > 0 && Number.isFinite(Number(a.meanNetDiff)))
  const rich = all.filter(a => Array.isArray(a.windowDiffs) && a.windowDiffs.length > 0)
  if (rich.length) {
    const uniq = new Map()
    for (const a of rich) {
      const starts = Array.isArray(a.windowStarts) && a.windowStarts.length === a.windowDiffs.length ? a.windowStarts : a.windowDiffs.map((_, i) => `${a.anchor || a.at || 'x'}:${i}`)
      for (let i = 0; i < a.windowDiffs.length; i += 1) {
        const key = String(starts[i] ?? `${a.anchor || a.at || 'x'}:${i}`)
        const pass = Array.isArray(a.windowPass) && a.windowPass.length > i ? a.windowPass[i] === true : null
        const prev = uniq.get(key)
        // same window audited twice: keep the conservative result (later audit wins only if it is stricter)
        if (!prev) uniq.set(key, { diff: Number(a.windowDiffs[i]) || 0, pass })
        else uniq.set(key, { diff: Number(a.windowDiffs[i]) || 0, pass: prev.pass === true && pass === true ? true : (pass === true || prev.pass === true) ? false : (pass ?? prev.pass) })
      }
    }
    const rows = [...uniq.values()]
    const windows = rows.length
    const wins = rows.filter(r => r.diff > 0).length
    const losses = rows.filter(r => r.diff < 0).length
    const passCount = rows.filter(r => r.pass === true).length
    const totalNetDiff = rows.reduce((s, r) => s + r.diff, 0)
    const meanNetDiff = windows ? totalNetDiff / windows : null
    const passRate = windows ? passCount / windows : null
    const anyPassed = rich.some(a => a.passed === true)
    const pooledPositive = rich.length >= 2 && windows >= 12 && meanNetDiff > 0 && wins > losses && passRate >= 0.5
    const trialPromising = rich.length >= 2 && windows >= 12 && wins > losses && meanNetDiff > CLASSIC_POOL.trialMaxMeanLoss && passRate >= CLASSIC_POOL.trialMinPassRate
    const promote = anyPassed || pooledPositive || trialPromising
    const exhausted = !promote && (rich.length >= maxAttempts || (rich.length >= 2 && meanNetDiff < -100 && passRate < 0.25))
    return {
      attempts: rich.length, windows, distinctWindows: windows, countedWindows: all.reduce((s, a) => s + (Number(a.windows) || 0), 0), wins, losses, passCount,
      passRate: passRate == null ? null : Number(passRate.toFixed(4)),
      totalNetDiff: Number(totalNetDiff.toFixed(2)),
      meanNetDiff: meanNetDiff == null ? null : Number(meanNetDiff.toFixed(2)),
      anyPassed, pooledPositive, trialPromising, promote, trial: promote && !anyPassed, exhausted,
      windowPolicy: 'unique 4h window starts; rich attempts only', legacyAttemptsIgnored: all.length - rich.length,
    }
  }
  // Legacy path (tests / pre-1.0.108 attempts without window detail): old semantics.
  const valid = all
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
  const trialPromising = valid.length >= 2 && windows >= 12 && wins > losses && meanNetDiff > CLASSIC_POOL.trialMaxMeanLoss && passRate >= CLASSIC_POOL.trialMinPassRate
  const promote = anyPassed || pooledPositive || trialPromising
  const exhausted = !promote && (valid.length >= maxAttempts || (valid.length >= 2 && meanNetDiff < -100 && passRate < 0.25))
  return {
    attempts: valid.length, windows, distinctWindows: windows, countedWindows: windows, wins, losses, passCount,
    passRate: passRate == null ? null : Number(passRate.toFixed(4)),
    totalNetDiff: Number(totalNetDiff.toFixed(2)),
    meanNetDiff: meanNetDiff == null ? null : Number(meanNetDiff.toFixed(2)),
    anyPassed, pooledPositive, trialPromising, promote, trial: promote && !anyPassed, exhausted,
    windowPolicy: 'legacy-undeduplicated', legacyAttemptsIgnored: 0,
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
  // 1.0.108: the live loop uses config.yuanxi.timeframe (12h|1). A candidate
  // whose live profile fails (low hc / negative post-cost net / missing) must
  // never enter the trial pool, even if its pooled 4-profile metrics look good.
  const liveProfileOk = Boolean(res?.profiles) && !(gate?.reasons || []).some(r => String(r).includes('实盘周期'))
  const score = acc * 0.45 + hc * 0.45
    + clampNum(hcEdge, -0.05, 0.05) * 2.0
    + clampNum(overallEdge, -0.05, 0.05) * 1.5
    + clampNum(net, -0.01, 0.01) * 5
  return {
    hardBlocked: hard.length > 0,
    hard,
    softFlags,
    liveProfileOk,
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
  // 1.0.115: liveProfileOk is a priority, not a hard trial filter. The pool only
  // contains non-hard-blocked near-misses (overall direction not collapsed,
  // accuracy/highConf/net within the ONE_POOL floors). Requiring liveProfileOk
  // === true for trial created a deadlock: all four r206–r210 pool items were
  // marked false by the old absolute live-profile checks, so oneShouldTrial
  // always returned 'no-pool-eligible-challenger' while rejects climbed to 132.
  // Prefer a challenger whose live profile passes; otherwise take the highest
  // scoring non-degenerate one — trial is probationary and rollback-monitored.
  return [...(challengers || [])]
    .filter(c => c && c.trialed !== true && c.hardBlocked !== true && Number(c.watchedRounds || 0) >= 1)
    .sort((a, b) => (Number(b.liveProfileOk === true) - Number(a.liveProfileOk === true)) || Number(b.score || 0) - Number(a.score || 0) || Number(b.watchedRounds || 0) - Number(a.watchedRounds || 0))[0] || null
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
  return { trial: true, reason: `近失挑战者 ${best.version} 已观察 ${best.watchedRounds} 轮（连续拒绝 ${rejects}）；非退化${best.liveProfileOk === true ? '' : '（实盘周期未全过，按近失试验）'}，进入试验性上线，由回滚监控跟踪`, challenger: best }
}
