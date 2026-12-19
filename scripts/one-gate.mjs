// Pure ONE candidate gate (no worker side effects; imported by one-evolve.mjs
// and unit-tested directly). Absolute accuracy alone is not enough: a highConf
// subset can be 100% short and still score >50% when the whole test window is
// down-heavy. Require same-row edge over alwaysDown (accuracy + net) and no
// regression vs the current active.
export const DEFAULT_ONE_GATE = {
  minSamples: 300, minOverallAcc: 0.50, minHighConfAcc: 0.50, minHighConfSamples: 50, minNetMean: -0.0015, maxBaselineGap: 0.01,
  minHighConfEdgeAcc: 0.001, minHighConfEdgeCILow: 0, minOverallEdgeCILow: 0, maxOverallNetGap: 0.0002,
  maxActiveOverallDrop: 0.01, maxActiveHighConfDrop: 0.01, maxActiveNetDrop: 0.0005,
  // Anti-directional-collapse: a highConf subset that is 100% short (or long)
  // cannot pass even if its accuracy beats alwaysDown; both sides must be
  // represented and overall predictions cannot collapse to one direction.
  minHighConfLongShare: 0.15, minHighConfShortShare: 0.15, minPredLongShare: 0.1, maxPredLongShare: 0.9,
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
  const am = active?.metrics || null
  const activeChecks = {}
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
  return { passed: reasons.length === 0, reasons, baselineBest: baselineBest > 0 ? baselineBest : null, baselineBestName: bestName, thresholds: g, candidate: { overallAcc: acc, highConfAcc: hc, highConfSamples: hcN, netMean: net, samples }, edge: { highConfDeltaAcc: hcEdge ? hcDeltaAcc : null, highConfCI: hcCI, overallDeltaAcc: overallEdge ? overallDeltaAcc : null, overallCI, overallDeltaNet, netGapVsAlwaysDown: netGap }, activeChecks, biasChecks }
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
  const base = {
    explore: false, initFrom: null,
    epochs: Number(config.epochs ?? 1), maxTrainBlocks: Number(config.maxTrainBlocks ?? 80), lr: Number(config.lr ?? 0.0002),
    reason: '常规 warm-start 当前 active',
  }
  const prev = active?.previousActive
  if (rejects >= 2 && (prev?.checkpoint || active?.checkpoint)) {
    // Vary the restart across consecutive rejects so exploration does not
    // collapse into one repeated candidate: cycle previousActive → active →
    // previousActive while increasing update size (epochs/blocks/lr).
    const stage = Math.max(0, rejects - 2)
    const cycle = stage % 3
    const usePrev = cycle !== 1 && prev?.checkpoint
    const initFrom = usePrev ? prev.checkpoint : active.checkpoint
    const baseBlocks = Number(config.maxTrainBlocks ?? 80)
    const baseLr = Number(config.lr ?? 0.0002)
    return {
      explore: true, initFrom, cycle,
      epochs: Math.min(4, 2 + Math.floor(stage / 2)),
      maxTrainBlocks: Math.min(400, Math.max(120, baseBlocks * 2 + stage * 40)),
      lr: Number(Math.min(0.0015, baseLr * (2 + 0.5 * stage)).toFixed(6)),
      reason: `连续 ${rejects} 轮被拒（探索变体 ${cycle}）：从 ${usePrev ? `previousActive ${prev?.version ?? 'prev'}` : `active ${active?.version ?? 'active'}`} 重启动，epochs/blocks/lr 逐轮加大并循环起点，打破 warm-start 锁定与重复候选`,
    }
  }
  return base
}
