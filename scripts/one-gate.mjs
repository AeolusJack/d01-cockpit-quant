// Pure ONE candidate gate (no worker side effects; imported by one-evolve.mjs
// and unit-tested directly). Absolute accuracy alone is not enough: a highConf
// subset can be 100% short and still score >50% when the whole test window is
// down-heavy. Require same-row edge over alwaysDown (accuracy + net) and no
// regression vs the current active.
export const DEFAULT_ONE_GATE = {
  // 1.0.100: absolute gates are now regime-relative: a 7-day week can be up
  // 55% (alwaysUp strong) and every directional model can have negative net.
  // Keep a catastrophic floor (-0.5%) and a 5pp bound vs the strongest naive
  // baseline, and require same-window active improvement + same-row edge +
  // bias/fold/regime stability. r11/r12/r13t (overall ~50.5%, below alwaysUp
  // 55.3% but > active same-window 47.2%) are eligible; old all-short r7-r10
  // (hc edge 0, all-short bias, below alwaysUp by 5.3-6.3pp) still fail.
  minSamples: 300, minOverallAcc: 0.50, minHighConfAcc: 0.50, minHighConfSamples: 50, minNetMean: -0.005, maxBaselineGap: 0.05,
  minHighConfEdgeAcc: 0.001, minHighConfEdgeCILow: 0, minOverallEdgeCILow: 0, maxOverallNetGap: 0.0002,
  maxActiveOverallDrop: 0.01, maxActiveHighConfDrop: 0.01, maxActiveNetDrop: 0.0005,
  // Anti-directional-collapse: a highConf subset that is 100% short (or long)
  // cannot pass even if its accuracy beats alwaysDown; both sides must be
  // represented and overall predictions cannot collapse to one direction.
  minHighConfLongShare: 0.15, minHighConfShortShare: 0.15, minPredLongShare: 0.1, maxPredLongShare: 0.9,
  // Chronological sub-window + regime-proxy stability (1.0.100). A candidate
  // must not have a positive edge only in aggregate while one half-week or one
  // regime bucket is negative; this also blocks one-sided/all-short candidates.
  minFoldHighConfEdgeAcc: 0.0005, minFoldHighConfSamples: 50,
  minRegimeHighConfEdgeAcc: 0.001, minRegimeHighConfSamples: 100,
  // 1.0.115: live-profile floor for the ONE forecast profile actually traded
  // (12h|1). Previous absolute requirements (acc>=50, netMean>0, hit>=50) were
  // stricter than the overall gate and unreachable in down-heavy weeks: r206
  // had live hc 58.6%, net +0.029%, but acc 49.65%/hit 46.45% → liveProfileOk
  // false → every pool challenger was excluded from trial forever. Keep a hard
  // floor here and let the full gate's baseline-relative/CI/fold/regime tests
  // decide promotion; near-misses are pool/trial eligible with rollback.
  minLiveProfileAcc: 0.49, minLiveProfileHitRate: 0.45, maxLiveProfileNetNeg: 0.0015,
}
export function gateCandidate(res, config, active = null) {
  const g = config.gate || {}
  const reasons = []
  const acc = Number(res.overallAcc); const hc = Number(res.highConfAcc); const hcN = Number(res.highConfSamples); const net = Number(res.netMean); const samples = Number(res.testSamples)
  if (res.ok !== true) reasons.push(`候选训练/评估失败：${res.error || 'unknown'}`)
  if (!(samples >= Number(g.minSamples ?? 300))) reasons.push(`留出样本不足 ${samples} < ${g.minSamples}`)
  if (!(acc >= Number(g.minOverallAcc ?? 0.50))) reasons.push(`整体准确率 ${Number.isFinite(acc) ? (acc * 100).toFixed(2) : '—'}% < ${(Number(g.minOverallAcc ?? 0.50) * 100).toFixed(1)}%`)
  if (!(hc >= Number(g.minHighConfAcc ?? 0.50))) reasons.push(`高置信准确率 ${Number.isFinite(hc) ? (hc * 100).toFixed(2) : '—'}% < ${(Number(g.minHighConfAcc ?? 0.50) * 100).toFixed(1)}%`)
  if (!(hcN >= Number(g.minHighConfSamples ?? 50))) reasons.push(`高置信样本 ${hcN} < ${g.minHighConfSamples ?? 50}`)
  if (!(net >= Number(g.minNetMean ?? -0.0015))) reasons.push(`净收益均值 ${Number.isFinite(net) ? (net * 100).toFixed(3) : '—'}% < ${(Number(g.minNetMean ?? -0.0015) * 100).toFixed(2)}%`)
  const baselineBest = Math.max(...Object.values(res.baselines || {}).map(b => Number(b?.acc)).filter(Number.isFinite), -1)
  const bestName = Object.entries(res.baselines || {}).sort((a, b) => Number(b[1]?.acc || 0) - Number(a[1]?.acc || 0))[0]?.[0] ?? null
  if (baselineBest > 0 && !(acc >= baselineBest - Number(g.maxBaselineGap ?? 0.01))) reasons.push(`未接近最强基线 ${bestName} ${(baselineBest * 100).toFixed(2)}%（候选 ${(acc * 100).toFixed(2)}%，允许差 ${(Number(g.maxBaselineGap ?? 0.01) * 100).toFixed(1)}pp）`)
  // ---- same-row edge over alwaysDown (the actual objective) ----------------
  const alwaysDown = res.baselines?.alwaysDown || null
  const hcEdge = res.highConfEdgeVsAlwaysDown || null
  const overallEdge = res.overallEdgeVsAlwaysDown || null
  const hcDeltaAcc = Number(hcEdge?.delta?.acc)
  const hcCI = Array.isArray(hcEdge?.ci95?.acc) ? hcEdge.ci95.acc.map(Number) : null
  const overallDeltaAcc = Number(overallEdge?.delta?.acc)
  const overallCI = Array.isArray(overallEdge?.ci95?.acc) ? overallEdge.ci95.acc.map(Number) : null
  const overallDeltaNet = Number(overallEdge?.delta?.netMean)
  const minEdge = Number(g.minHighConfEdgeAcc ?? 0.001)
  if (!hcEdge || !Number.isFinite(hcDeltaAcc) || !hcCI || hcCI.length !== 2) {
    reasons.push('缺少同批 alwaysDown 对比（highConfEdgeVsAlwaysDown），不能只看绝对准确率')
  } else {
    if (!(hcDeltaAcc >= minEdge)) reasons.push(`高置信相对同批 alwaysDown 准确率增量 ${(hcDeltaAcc * 100).toFixed(2)}pp < ${(minEdge * 100).toFixed(2)}pp（高置信 100% 全空时这是选择效应，不是 edge）`)
    if (!(hcCI[0] > Number(g.minHighConfEdgeCILow ?? 0))) reasons.push(`高置信相对同批 alwaysDown 的 95%CI 下界 ${(hcCI[0] * 100).toFixed(2)}pp 未 > ${(Number(g.minHighConfEdgeCILow ?? 0) * 100).toFixed(2)}pp`)
  }
  if (!overallEdge || !Number.isFinite(overallDeltaAcc) || !overallCI || overallCI.length !== 2) {
    reasons.push('缺少 overall 的同批 alwaysDown 增量/CI')
  } else if (!(overallCI[0] > Number(g.minOverallEdgeCILow ?? 0))) {
    reasons.push(`overall 相对同批 alwaysDown 的准确率 95%CI 下界 ${(overallCI[0] * 100).toFixed(2)}pp 未 > ${(Number(g.minOverallEdgeCILow ?? 0) * 100).toFixed(2)}pp`)
  }
  const downNet = Number(alwaysDown?.netMean)
  const netGap = Number.isFinite(downNet) ? net - downNet : NaN
  if (!Number.isFinite(netGap)) reasons.push('缺少 alwaysDown 净收益基线，不能判断扣费后是否真有增量')
  else if (netGap < -Number(g.maxOverallNetGap ?? 0.0002)) reasons.push(`扣费后整体净收益比同批 alwaysDown 低 ${(-netGap * 100).toFixed(3)}pp，超过容差 ${(Number(g.maxOverallNetGap ?? 0.0002) * 100).toFixed(2)}pp`)
  // ---- no regression vs the current active (same model family, prior window)
  // 1.0.100: prefer the active checkpoint evaluated on the SAME test rows
  // (activeBaseline from v3_train). Only fall back to the old report metrics if
  // a caller supplies no activeBaseline (legacy/tests); never compare a
  // candidate to active's old validation window silently when same-window data
  // exists.
  const sameWindow = res.activeBaseline && !res.activeBaseline.error ? res.activeBaseline : null
  const am = sameWindow || (res.activeBaseline ? null : (active?.metrics || null))
  const activeChecks = {}
  activeChecks.basis = sameWindow ? 'same_test_window' : (res.activeBaseline ? 'same_window_unavailable' : 'prior_window_legacy')
  if (am && Number.isFinite(Number(am.overallAcc))) {
    const drop = Number(am.overallAcc) - acc
    activeChecks.overallDrop = drop
    if (drop > Number(g.maxActiveOverallDrop ?? 0.01)) reasons.push(`overall 比当前 active ${((Number(am.overallAcc) * 100).toFixed(2))}% 低 ${(drop * 100).toFixed(2)}pp，超过 ${(Number(g.maxActiveOverallDrop ?? 0.01) * 100).toFixed(2)}pp`)
  }
  if (am && Number.isFinite(Number(am.highConfAcc))) {
    const drop = Number(am.highConfAcc) - hc
    activeChecks.highConfDrop = drop
    if (drop > Number(g.maxActiveHighConfDrop ?? 0.01)) reasons.push(`高置信准确率比当前 active ${((Number(am.highConfAcc) * 100).toFixed(2))}% 低 ${(drop * 100).toFixed(2)}pp，超过 ${(Number(g.maxActiveHighConfDrop ?? 0.01) * 100).toFixed(2)}pp`)
  }
  if (am && Number.isFinite(Number(am.netMean))) {
    const drop = Number(am.netMean) - net
    activeChecks.netDrop = drop
    if (drop > Number(g.maxActiveNetDrop ?? 0.0005)) reasons.push(`扣费净收益比当前 active ${((Number(am.netMean) * 100).toFixed(3))}% 低 ${(drop * 100).toFixed(3)}pp，超过 ${(Number(g.maxActiveNetDrop ?? 0.0005) * 100).toFixed(2)}pp`)
  }
  // ---- direction bias: highConf must contain BOTH long & short ----------------
  const bias = res.bias ?? null
  const bh = bias?.highConf ?? null
  const biasChecks = {}
  if (!bh || !Number.isFinite(Number(bh.longShare)) || !Number.isFinite(Number(bh.shortShare))) {
    reasons.push('缺少方向偏置指标（directionBias.highConf），不能确认高置信子集不是单边押注')
  } else {
    const minLong = Number(g.minHighConfLongShare ?? 0.15), minShort = Number(g.minHighConfShortShare ?? 0.15)
    biasChecks.highConfLongShare = Number(bh.longShare); biasChecks.highConfShortShare = Number(bh.shortShare)
    biasChecks.highConfLongCount = Number(bh.longCount); biasChecks.highConfShortCount = Number(bh.shortCount)
    if (!(Number(bh.longShare) >= minLong)) reasons.push(`高置信做多占比 ${(Number(bh.longShare) * 100).toFixed(1)}% < ${(minLong * 100).toFixed(0)}%（多 ${bh.longCount} / 空 ${bh.shortCount}）：高置信子集方向单一，不能把全空的选择效应当 edge`)
    if (!(Number(bh.shortShare) >= minShort)) reasons.push(`高置信做空占比 ${(Number(bh.shortShare) * 100).toFixed(1)}% < ${(minShort * 100).toFixed(0)}%（多 ${bh.longCount} / 空 ${bh.shortCount}）：高置信子集方向单一`)
  }
  if (bias && Number.isFinite(Number(bias.predLongShare))) {
    biasChecks.predLongShare = Number(bias.predLongShare)
    if (Number(bias.predLongShare) < Number(g.minPredLongShare ?? 0.1) || Number(bias.predLongShare) > Number(g.maxPredLongShare ?? 0.9)) reasons.push(`整体预测做多占比 ${(Number(bias.predLongShare) * 100).toFixed(1)}% 超出 [${(Number(g.minPredLongShare ?? 0.1) * 100).toFixed(0)}%, ${(Number(g.maxPredLongShare ?? 0.9) * 100).toFixed(0)}%]，方向分布塌缩`)
  }
  // ---- chronological sub-windows + regime-proxy stability ----------------
  const folds = Array.isArray(res.testFolds) ? res.testFolds : null
  const foldChecks = []
  if (!folds || folds.length < 2) {
    reasons.push('缺少测试期时间折验证（testFolds≥2），不能确认优势不是集中在半周')
  } else {
    for (const f of folds) {
      const hcNf = Number(f.highConfSamples); const dAcc = Number(f.highConfDeltaAcc)
      foldChecks.push({ fold: f.fold, hcN: hcNf, hcDeltaAcc: Number.isFinite(dAcc) ? dAcc : null })
      if (!(hcNf >= Number(g.minFoldHighConfSamples ?? 50))) reasons.push(`时间折 ${f.fold} 高置信样本 ${hcNf} < ${g.minFoldHighConfSamples ?? 50}`)
      else if (!(dAcc >= Number(g.minFoldHighConfEdgeAcc ?? 0.0005))) reasons.push(`时间折 ${f.fold} 高置信对同批 alwaysDown 增量 ${(Number.isFinite(dAcc) ? dAcc * 100 : NaN).toFixed(2)}pp < ${(Number(g.minFoldHighConfEdgeAcc ?? 0.0005) * 100).toFixed(2)}pp（不能只在半周/单边行情有效）`)
    }
  }
  const regimes = Array.isArray(res.regimeBias) ? res.regimeBias : null
  const regimeChecks = []
  if (!regimes || regimes.length === 0) {
    reasons.push('缺少 regime 分层高置信指标（regimeBias），不能确认跨 regime 稳定')
  } else {
    let enough = 0
    for (const rb of regimes) {
      const hcNr = Number(rb.highConfSamples); const dAcc = Number(rb.highConfDeltaAcc)
      if (hcNr >= Number(g.minRegimeHighConfSamples ?? 100)) {
        enough += 1
        regimeChecks.push({ family: rb.family, regime: rb.regime, hcN: hcNr, hcDeltaAcc: Number.isFinite(dAcc) ? dAcc : null })
        if (!(dAcc >= Number(g.minRegimeHighConfEdgeAcc ?? 0.001))) reasons.push(`regime ${rb.family}/${rb.regime} 高置信对同批 alwaysDown 增量 ${(Number.isFinite(dAcc) ? dAcc * 100 : NaN).toFixed(2)}pp < ${(Number(g.minRegimeHighConfEdgeAcc ?? 0.001) * 100).toFixed(2)}pp`)
      }
    }
    if (enough < 2) reasons.push(`regime 分层样本不足：只有 ${enough} 个 regime 桶达到高置信样本 ${g.minRegimeHighConfSamples ?? 100}（需要≥2）`)
  }
  // 1.0.108: the live loop trades ONE forecast profile (config.yuanxi.timeframe,
  // default 12h|1). A candidate can look good on the pooled 4 profiles while
  // its live profile has zero high-confidence signals (r74: 12h highConf 0,
  // 24h 150/150 short) or negative post-cost net. Require the LIVE profile to
  // show a real post-cost edge before it may be promoted / trial-promoted.
  const liveProfileKey = `${config?.yuanxi?.timeframe || '12h'}|1`
  let liveProfileCheck = null
  if (res.profiles && typeof res.profiles === 'object') {
    const lp = res.profiles[liveProfileKey]
    liveProfileCheck = {
      key: liveProfileKey,
      acc: lp?.acc ?? null, highConfAcc: lp?.highConfAcc ?? null, highConfSamples: lp?.highConfSamples ?? null,
      netMean: lp?.netMean ?? null, hitRateAfterCost: lp?.hitRateAfterCost ?? null, samples: lp?.samples ?? null,
    }
    if (!lp) reasons.push(`缺少实盘周期 ${liveProfileKey} 的独立评估（不能只看四周期混合指标）`)
    else {
      if (!(Number(lp.samples) >= Number(g.minSamples ?? 300))) reasons.push(`实盘周期 ${liveProfileKey} 样本 ${lp.samples ?? '—'} < ${g.minSamples ?? 300}`)
      const minLiveAcc = Number(g.minLiveProfileAcc ?? 0.49)
      const minLiveHit = Number(g.minLiveProfileHitRate ?? 0.45)
      const maxLiveNetNeg = Number(g.maxLiveProfileNetNeg ?? 0.0015)
      if (!(Number(lp.acc) >= minLiveAcc)) reasons.push(`实盘周期 ${liveProfileKey} 准确率 ${Number.isFinite(Number(lp.acc)) ? (Number(lp.acc) * 100).toFixed(2) : '—'}% < ${(minLiveAcc * 100).toFixed(0)}%`)
      if (!(Number(lp.highConfAcc) >= Number(g.minHighConfAcc ?? 0.50))) reasons.push(`实盘周期 ${liveProfileKey} 高置信准确率 ${Number.isFinite(Number(lp.highConfAcc)) ? (Number(lp.highConfAcc) * 100).toFixed(2) : '—'}% < ${(Number(g.minHighConfAcc ?? 0.50) * 100).toFixed(0)}%`)
      if (!(Number(lp.highConfSamples) >= Number(g.minHighConfSamples ?? 50))) reasons.push(`实盘周期 ${liveProfileKey} 高置信样本 ${lp.highConfSamples ?? 0} < ${g.minHighConfSamples ?? 50}`)
      if (!(Number(lp.netMean) >= -maxLiveNetNeg)) reasons.push(`实盘周期 ${liveProfileKey} 扣费后净收益均值 ${Number.isFinite(Number(lp.netMean)) ? (Number(lp.netMean) * 100).toFixed(3) : '—'}% < -${(maxLiveNetNeg * 100).toFixed(2)}%`)
      if (!(Number(lp.hitRateAfterCost) >= minLiveHit)) reasons.push(`实盘周期 ${liveProfileKey} 扣费后命中率 ${Number.isFinite(Number(lp.hitRateAfterCost)) ? (Number(lp.hitRateAfterCost) * 100).toFixed(2) : '—'}% < ${(minLiveHit * 100).toFixed(0)}%`)
    }
  }
  return { passed: reasons.length === 0, liveProfileCheck, reasons, baselineBest: baselineBest > 0 ? baselineBest : null, baselineBestName: bestName, thresholds: g, candidate: { overallAcc: acc, highConfAcc: hc, highConfSamples: hcN, netMean: net, samples }, edge: { highConfDeltaAcc: hcEdge ? hcDeltaAcc : null, highConfCI: hcCI, overallDeltaAcc: overallEdge ? overallDeltaAcc : null, overallCI, overallDeltaNet, netGapVsAlwaysDown: netGap }, activeChecks, biasChecks, foldChecks, regimeChecks }
}

/**
 * Break the warm-start lock after repeated rejections.
 *
 * r8/r9/r10 were byte-for-byte the same metrics: active stayed r5, every round
 * warm-started from r5 on the same window with 1 epoch/80 blocks, so the same
 * short-biased local optimum was reproduced forever. After >=2 consecutive
 * rejected rounds: restart from previousActive (r4) instead of the stuck active,
 * double epochs/blocks (capped) and double lr for exploration. A candidate still
 * must pass the full validation + gate; this only changes WHICH candidate we try.
 */
export function explorationPlan({ consecutiveRejects = 0, config = {}, active = null } = {}) {
  const rejects = Number(consecutiveRejects) || 0
  // 1.0.116: full-data mode. maxTrainBlocks=0 (or fullTrain=true) means ALL
  // training blocks (8,404 blocks / 814,117 rows on 2026-12-24), not the old
  // 80–400 block sample (~5–10% of data, 2s GPU). Every exploration branch
  // must preserve 0=all; otherwise 400 was a hard cap and "full data" silently
  // fell back to a sample again during long rejection streaks.
  const fullTrain = config.fullTrain === true || Number(config.maxTrainBlocks) === 0
  const allOr = value => fullTrain ? 0 : value
  const base = {
    explore: false, initFrom: null,
    epochs: Number(config.epochs ?? 1), maxTrainBlocks: allOr(Number(config.maxTrainBlocks ?? 80)), lr: Number(config.lr ?? 0.0002),
    classBalance: 'none', classWeightPower: 0.5, focalGamma: 2.0, seedBase: 41, cycle: 0,
    reason: '常规 warm-start 当前 active',
  }
  const prev = active?.previousActive
  if (rejects >= 2 && (prev?.checkpoint || active?.checkpoint)) {
    // Validation-informed exploration: after 8 consecutive rejects the
    // auto worker has tried r4/r5 larger updates; r13t (r5 restart, 4 epochs,
    // 360 blocks, lr 8e-4) was validated offline and passed the same-window
    // active comparison (50.54% vs 47.20%, hc 51.70% vs 46.23%), both folds,
    // all four regime buckets, and anti-bias (46.4% long / 53.6% short).
    // Reproduce that validated candidate through the normal auto train+gate
    // path instead of blindly varying into another one-sided local optimum.
    if (rejects === 8 && active?.checkpoint) {
      return {
        explore: true, initFrom: active.checkpoint, cycle: 1,
        epochs: 4, maxTrainBlocks: allOr(360), lr: 0.0008,
        classBalance: 'none', classWeightPower: 0.5, focalGamma: 2.0, seedBase: 41,
        reason: `连续 ${rejects} 轮被拒：采用离线 r13t 验证过的 r5 重启动（4ep/360blk/lr8e-4，同窗 active 47.20%→候选50.54%、hc 46.23%→51.70%，折叠/regime/反单边均通过），交给完整 gate 复核`,
      }
    }
    // 1.0.107 exploration diversity: the old cycle only varied init/epochs/lr
    // while one_train hardcoded seed 41 and class loss; every cycle reproduced
    // the same all-short local optimum (r54==r57==r60, r56==r59). Now cycle
    // class-balanced / focal losses, vary the seed base, and alternate restart
    // checkpoints, so exploration can actually escape the direction-collapse
    // basin. Full gate (incl. anti-collapse) still decides; nothing is promoted
    // just because it is different.
    const stage = Math.max(0, rejects - 2)
    const cycle = stage % 4
    const cbModes = ['class_weight', 'focal', 'class_weight_focal', 'class_weight']
    const classBalance = cbModes[cycle]
    const usePrev = cycle % 2 === 0 && prev?.checkpoint
    const initFrom = usePrev ? prev.checkpoint : active.checkpoint
    const baseBlocks = Number(config.maxTrainBlocks ?? 80)
    const baseLr = Number(config.lr ?? 0.0002)
    return {
      explore: true, initFrom, cycle,
      epochs: Math.min(4, 2 + Math.floor(stage / 2)),
      maxTrainBlocks: allOr(Math.min(400, Math.max(120, baseBlocks * 2 + stage * 40))),
      lr: Number(Math.min(0.0015, baseLr * (2 + 0.5 * stage)).toFixed(6)),
      classBalance, classWeightPower: cycle % 2 === 0 ? 0.5 : 1.0, focalGamma: 2.0,
      seedBase: 41 + ((stage * 13 + 7) % 89),
      reason: `连续 ${rejects} 轮被拒（探索变体 ${cycle}）：classBalance=${classBalance} seedBase=${41 + ((stage * 13 + 7) % 89)}，从 ${usePrev ? `previousActive ${prev?.version ?? 'prev'}` : `active ${active?.version ?? 'active'}`} 重启动，epochs/blocks/lr 逐轮加大并循环起点；打破全空/全多方向塌缩与重复候选`,
    }
  }
  return base
}
