/**
 * Self-evolution meta-controller + natural-language trace view.
 *
 * Two learners:
 *  1) classic strategies: candidates from journal attribution → 12h independent
 *     forward validation → auto-promote (champion/challenger, small bounded
 *     steps; meta step-scale shrinks on thin samples / recent rejections).
 *  2) YUANSHI-ONE model: rolling warm-start GPU fine-tune → gate → auto-deploy
 *     (previous active kept for rollback).
 * This module ALSO learns "how to learn" for their COORDINATION weights:
 * classic vs model weights are bounded 0.35–0.65, smoothed, mean-reverting to
 * 0.5; step size adapts to sample confidence and recent rejection rate. It
 * writes state/self-evolve.json (read by engine ensemble each tick) and builds
 * a plain-language, recent-only + aggregated trace for the 自进化 page.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { evaluationWindow, evaluationPolicy } from '../packages/d01-quant/quant/world/candidate-evaluation.js'

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Number(v) : 0))
function readJson(file, fb = null) { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fb } }
function writeJson(file, v) { try { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify(v, null, 2)) } catch { /* ignore */ } return v }
const fmtPct = (v, d = 2) => (Number.isFinite(Number(v)) && v != null ? `${(Number(v) * 100).toFixed(d)}%` : '—')
const fmtTime = iso => { try { return new Date(iso).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) } catch { return String(iso ?? '—') } }
const shortId = id => String(id ?? '').replace(/^cand_/, '').slice(0, 8)

export function selfEvolvePaths(stateRoot = process.env.D01_STATE_DIR || join(homedir(), '.dsh', 'd01-quant')) {
  const s = join(stateRoot, 'state')
  return {
    stateRoot, self: join(s, 'self-evolve.json'), classicEvo: join(s, 'classic-evolve.json'), candidates: join(s, 'strategy-candidates.json'),
    autotrain: join(s, 'autotrain.json'), one: join(s, 'yuanxi', 'one'), oneActive: join(s, 'yuanxi', 'one', 'active.json'), oneStatus: join(s, 'yuanxi', 'one', 'status.json'), oneEvolution: join(s, 'yuanxi', 'one', 'evolution.jsonl'), collector: join(s, 'yuanxi', 'one', 'collector.json'),
  }
}

/** Compute & persist adaptive weights + meta rationale. Bounded, smoothed, shrink-to-balance. */
export function runSelfEvolution({ stateRoot, now = Date.now() } = {}) {
  const p = selfEvolvePaths(stateRoot)
  const prev = readJson(p.self, {}) || {}
  const at = new Date(now).toISOString()
  const autotrain = readJson(p.autotrain, {}) || {}
  const journal = (autotrain.journal || []).filter(x => x && x.pnl != null).slice(-40)
  const nClassic = journal.length
  const wins = journal.filter(x => Number(x.pnl) > 0).length
  const classicWinRate = nClassic ? wins / nClassic : null
  const classicEdge = classicWinRate == null ? 0 : clamp(classicWinRate - 0.5, -0.12, 0.12)
  const classicConfidence = nClassic ? Math.min(1, nClassic / 30) : 0
  const classicScore = classicEdge * classicConfidence
  const oneActive = readJson(p.oneActive, null)
  const m = oneActive?.metrics || {}
  const modelOverall = Number.isFinite(Number(m.overallAcc)) ? Number(m.overallAcc) : null
  const modelHc = Number.isFinite(Number(m.highConfAcc)) ? Number(m.highConfAcc) : null
  const modelEdge = modelOverall == null ? 0 : clamp((modelOverall - 0.5) * 0.6 + ((modelHc ?? 0.5) - 0.5) * 0.4, -0.08, 0.08)
  const modelConfidence = modelOverall == null ? 0.25 : 1
  const modelScore = modelEdge * modelConfidence
  const classicEvo = readJson(p.classicEvo, {}) || {}
  const history = Array.isArray(prev.history) ? prev.history : []
  // recent rejection rate of classic challengers (last 20 decided)
  const cands = Array.isArray(readJson(p.candidates, [])) ? readJson(p.candidates, []) : []
  const decided = cands.slice(0, 20).filter(c => ['champion', 'insufficient', 'eligible'].includes(c.status))
  const rejected = decided.filter(c => c.status === 'insufficient').length
  const rejectRate = decided.length ? rejected / decided.length : 0
  const prevW = prev.weights && Number.isFinite(Number(prev.weights.classicWeight)) ? prev.weights : { classicWeight: 0.60, modelWeight: 0.40 }
  // Raw target tilts toward the layer with the better recent edge, but is
  // shrunk 35% toward balanced 0.5 and clamped to 0.35–0.65.
  const rawTarget = 0.5 + 1.5 * (classicScore - modelScore)
  const target = 0.5 + (clamp(rawTarget, 0.35, 0.65) - 0.5) * 0.65
  const sampleBreadth = Math.min(1, (nClassic + (modelOverall != null ? 40 : 0)) / 60)
  const lr = Number(clamp(0.10 * (0.5 + 0.5 * sampleBreadth) * (1 - 0.4 * rejectRate), 0.03, 0.25).toFixed(3))
  let classicWeight = Number(clamp(prevW.classicWeight + lr * (target - prevW.classicWeight), 0.35, 0.65).toFixed(4))
  const oldClassic = Number(prevW.classicWeight)
  let changed = Math.abs(classicWeight - oldClassic) >= 0.002
  if (!changed) classicWeight = oldClassic
  let modelWeight = Number((1 - classicWeight).toFixed(4))
  // 1.0.107 trial canary: a challenger promoted on pooled evidence (not a
  // passing gate) gets capped influence in the classic/model ensemble. At most
  // 35% model weight and at least 65% classic; rollback monitor still watches
  // the trial model's live outcomes and restores previousActive on breach.
  let trialCap = false
  const trialActive = oneActive?.trial?.trial === true
  if (trialActive && modelWeight > 0.35) {
    classicWeight = 0.65; modelWeight = 0.35; trialCap = true
    // 1.0.108: pinning to the cap is NOT a weight change. Previously changed=true
    // fired every 5 min and wrote 80 identical 0.65/0.35 entries.
    changed = Math.abs(classicWeight - oldClassic) >= 0.002
  }
  const capChanged = trialCap !== Boolean(prev.meta?.trialCap)
  const rawMode = !classicWinRate && modelOverall == null ? 'warmup'
    : (Math.abs(classicScore - modelScore) < 0.01 ? 'balanced'
      : (classicScore > modelScore ? 'tilt-classic' : 'tilt-model'))
  // mode reflects the weights actually applied (trial cap => classic-heavy),
  // while targetMode preserves what the meta-controller wanted.
  const mode = trialCap ? 'trial-cap-classic-heavy' : rawMode
  const meta = {
    classic: { trades: nClassic, winRate: classicWinRate, edge: Number(classicEdge.toFixed(4)), confidence: Number(classicConfidence.toFixed(3)), score: Number(classicScore.toFixed(4)) },
    model: { overallAcc: modelOverall, highConfAcc: modelHc, edge: Number(modelEdge.toFixed(4)), confidence: modelConfidence, score: Number(modelScore.toFixed(4)), version: oneActive?.version ?? null },
    target: Number(target.toFixed(4)), targetMode: rawMode, learningRate: lr, recentRejectRate: Number(rejectRate.toFixed(3)), bounds: { min: 0.35, max: 0.65, meanRevert: 0.5 }, mode,
    reason: `经典近${nClassic}笔胜率${classicWinRate == null ? '—' : (classicWinRate * 100).toFixed(1) + '%'}（edge ${(classicEdge * 100).toFixed(1)}pp，信心${classicConfidence.toFixed(2)}）；ONE ${oneActive?.version ?? '—'} overall ${fmtPct(modelOverall)} / 高置信 ${fmtPct(modelHc)}（edge ${(modelEdge * 100).toFixed(1)}pp）→ 目标权重 classic ${target.toFixed(3)} / model ${(1 - target).toFixed(3)}；学习步幅 ${lr}（样本广度${sampleBreadth.toFixed(2)}，近${decided.length}个候选拒绝率${(rejectRate * 100).toFixed(0)}%），平滑后 classic ${classicWeight.toFixed(2)} / model ${modelWeight.toFixed(2)}（0.35–0.65 边界，向0.5均值回归）。`,
  }
  const metaTrial = trialCap ? { trialCap: true, modelWeightCap: 0.35, trialVersion: oneActive?.version ?? null } : null
  if (metaTrial) { meta.trialCap = metaTrial; meta.reason += `；试验性模型 ${oneActive?.version ?? '—'}：组合权重封顶 model≤35%/classic≥65%，回滚监控跟踪中` }
  const weights = { classicWeight, modelWeight, oldClassicWeight: oldClassic, min: 0.35, max: 0.65, trialCap, updatedAt: at }
  const entry = { at, weights, meta, source: trialCap ? 'trial-cap' : 'meta-controller' }
  // History only on a real numeric change or trial-cap state transition; drop consecutive duplicates.
  const compact = []
  for (const h of history) { const last = compact[compact.length - 1]; if (last && last.weights?.classicWeight === h.weights?.classicWeight && last.weights?.modelWeight === h.weights?.modelWeight) continue; compact.push(h) }
  const next = { at, weights, weightsUpdatedAt: (changed || capChanged) ? at : (prev.weightsUpdatedAt ?? at), meta, history: [...compact, ...((changed || capChanged || history.length === 0) ? [entry] : [])].slice(-80) }
  writeJson(p.self, next)
  return next
}

function candidateText(c, now) {
  const st = c.status
  const created = c.createdAt ? Date.parse(c.createdAt) : NaN
  let win = null
  try { win = evaluationWindow(c) } catch { /* ignore */ }
  const remainH = win && Number.isFinite(win.end) ? Math.max(0, (win.end - now) / 3600000) : null
  const chText = (c.changes || []).slice(0, 3).map(x => `${x.id} ${Number(x.before).toFixed(2)}→${Number(x.after).toFixed(2)}`).join('、')
  const more = (c.changes || []).length > 3 ? ` 等 ${c.changes.length} 项` : ''
  const pt = c.parent?.tuning; const ct = c.tuning
  const tuneText = pt && ct && (Number(pt.stopMultiple) !== Number(ct.stopMultiple) || Number(pt.targetMultiple) !== Number(ct.targetMultiple))
    ? `；tuning stop ${Number(pt.stopMultiple).toFixed(2)}→${Number(ct.stopMultiple).toFixed(2)}、target ${Number(pt.targetMultiple).toFixed(2)}→${Number(ct.targetMultiple).toFixed(2)}${c.meta?.tuningFactor ? `（edge-scaled-risk-v2 ×${c.meta.tuningFactor}，弱edge收紧、不向外放宽）` : ''}` : ''
  const attrib = c.meta?.attribution
  const attribText = attrib?.basis === 'contribution_direction_vs_realized_pnl'
    ? `；真实贡献归因 ${attrib.rowsWithContributions} 笔 / ${attrib.totalContributions} 条策略贡献（方向×成交方向×净收益，相对全策略平均后差异化调权；样本<${attrib.minSamplePerStrategy ?? 10} 不调）` : ''
  const base = `样本 ${c.sample ?? c.trainSample ?? '—'} 笔；拟调整：${chText || '仅微调 stop/target 包络'}${more}${tuneText}${attribText}`
  const v = c.validation || null
  if (st === 'candidate') return { tone: 'wait', title: `经典候选 ${shortId(c.id)} · 观察中`, text: `${base}；冻结于 ${fmtTime(c.createdAt)}，正在走 ${evaluationPolicy.hours}h 独立前瞻窗口${remainH != null ? `（还剩约 ${remainH < 1 ? Math.max(1, Math.round(remainH * 60)) + ' 分钟' : remainH.toFixed(1) + ' 小时'}）` : ''}；${c.meta?.reason ? '学习步幅 ' + c.meta.stepScale + '（小样本/失败多时自动缩小）' : '小步调整'}；过门才自动晋级，失败保留旧权重。` }
  if (st === 'challenger') { const ch = c.challenger || {}; const att = ch.attempts || []; const last = att[att.length - 1] || {}; return { tone: 'wait', title: `经典候选 ${shortId(c.id)} · 挑战者池复核`, text: `${base}；失败未一次否决：已累计 ${att.length} 次独立审计，最近均值差 ${last.meanNetDiff ?? '—'}U/窗、胜 ${last.wins ?? '—'}/${Number(last.wins ?? 0) + Number(last.losses ?? 0)}、通过率 ${last.passRate != null ? (Number(last.passRate) * 100).toFixed(0) + '%' : '—'}；下次滚动审计 ${ch.nextAuditAt ? fmtTime(ch.nextAuditAt) : '—'}；通过或池累积证据转正→试验性上线，连续为负/耗尽→退休。` } }
  if (st === 'eligible') return { tone: 'good', title: `经典候选 ${shortId(c.id)} · 验证通过待晋级`, text: `${base}；6h 独立验证通过（交易 ${v?.sample ?? '—'} 笔，净 ${Number(v?.net ?? 0).toFixed(2)} vs 基线 ${Number(v?.parentNet ?? 0).toFixed(2)}；压力净 ${Number(v?.stressedNet ?? 0).toFixed(2)} vs 基线压力 ${Number(v?.baselineStressedNet ?? 0).toFixed(2)}；回撤 ${Number(v?.drawdownPct ?? 0).toFixed(2)}% ≤ 基线 ${Number(v?.baselineDrawdownPct ?? 0).toFixed(2)}%）→ 下一轮自动晋级。` }
  if (st === 'champion') return { tone: 'good', title: `经典候选 ${shortId(c.id)} · 已自动晋级`, text: `${base}；晋级于 ${fmtTime(c.promotedAt)}：${v?.passed ? `5m多标的篮子6h独立验证：交易 ${v.sample ?? '—'} 笔（基线 ${v.baselineTrades ?? '—'}）；净 ${Number(v.net ?? 0).toFixed(2)} vs 基线 ${Number(v.parentNet ?? 0).toFixed(2)}（改善 +${Number((Number(v.net ?? 0) - Number(v.parentNet ?? 0))).toFixed(2)}，两者均可能为负）；压力净 ${Number(v.stressedNet ?? 0).toFixed(2)} vs 基线压力 ${Number(v.baselineStressedNet ?? 0).toFixed(2)}；回撤 ${Number(v.drawdownPct ?? 0).toFixed(2)}% ≤ 基线 ${Number(v.baselineDrawdownPct ?? 0).toFixed(2)}%` : '验证通过'}；tuning 已写入 config 并留 trace（旧权重/tuning 可回滚）。` }
  if (st === 'insufficient') return { tone: 'bad', title: `经典候选 ${shortId(c.id)} · 验证未通过`, text: `${base}；6h独立验证未过：交易 ${v?.sample ?? '—'} 笔，净 ${Number(v?.net ?? 0).toFixed(2)} vs 基线 ${Number(v?.parentNet ?? 0).toFixed(2)}，压力净 ${Number(v?.stressedNet ?? 0).toFixed(2)} vs 基线压力 ${Number(v?.baselineStressedNet ?? 0).toFixed(2)}，回撤 ${Number(v?.drawdownPct ?? 0).toFixed(2)}%（需交易≥${evaluationPolicy.minTrades}、净超基线、压力净超基线压力、回撤≤基线）→ 保留旧权重/tuning，候选归档。` }
  if (st === 'superseded') return { tone: 'info', title: `经典候选 ${shortId(c.id)} · 基线过期归并`, text: `${base}；候选冻结后已有新 champion 权重/tuning 落地，旧基线不再参与晋级；保留为历史 trace，不重复验证。` }
  return { tone: 'wait', title: `经典候选 ${shortId(c.id)} · ${st || '存档'}`, text: base }
}

/** Natural-language, recent-only + aggregated view for the 自进化 page. */
export function selfEvolutionView({ stateRoot, now = Date.now() } = {}) {
  const p = selfEvolvePaths(stateRoot)
  const self = readJson(p.self, {}) || {}
  const evo = readJson(p.classicEvo, {}) || {}
  const cands = Array.isArray(readJson(p.candidates, [])) ? readJson(p.candidates, []) : []
  const autotrain = readJson(p.autotrain, {}) || {}
  const journal = (autotrain.journal || []).filter(x => x && x.pnl != null)
  const oneActive = readJson(p.oneActive, null)
  const oneStatus = readJson(p.oneStatus, {}) || {}
  const collector = readJson(p.collector, {}) || {}
  const rollback = readJson(join(p.stateRoot, 'state', 'rollback-monitor.json'), null)
  const consistency = readJson(join(p.stateRoot, 'state', 'consistency.json'), null)
  let rounds = []
  try { rounds = readFileSync(p.oneEvolution, 'utf8').trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean) } catch { /* no rounds yet */ }
  const weights = self.weights || { classicWeight: 0.60, modelWeight: 0.40 }
  const candsOrdered = [...cands].sort((a, b) => { if ((a.status === 'champion') !== (b.status === 'champion')) return a.status === 'champion' ? -1 : 1; return String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')) })
  const classicRecent = candsOrdered.slice(0, 8).map(c => ({ id: c.id, at: c.promotedAt ?? c.createdAt, status: c.status, ...candidateText(c, now) }))
  const clsCounts = { total: cands.length, waiting: 0, challengers: 0, eligible: 0, promoted: 0, rejected: 0, insufficient: 0, robustnessRejected: 0, rolledBack: 0, superseded: 0, other: 0 }
  for (const c of cands) {
    if (c.status === 'candidate') clsCounts.waiting += 1
    else if (c.status === 'challenger') clsCounts.challengers += 1
    else if (c.status === 'eligible') clsCounts.eligible += 1
    else if (c.status === 'champion') clsCounts.promoted += 1
    else if (c.status === 'rejected') { clsCounts.robustnessRejected += 1; clsCounts.rejected += 1 }
    else if (c.status === 'insufficient') { clsCounts.insufficient += 1; clsCounts.rejected += 1 }
    else if (c.status === 'superseded') clsCounts.superseded += 1
    else if (c.status === 'rolled_back') clsCounts.rolledBack += 1
    else clsCounts.other += 1
  }
  // 1.0.105 transparency: Settings shows the ACTIVE weights; candidates may
  // propose different weights but only take effect after 12h forward validation
  // + 12-window robustness audit. Expose both sides plus the last rejection.
  const stateCfg = readJson(join(p.stateRoot, 'state', 'config.json'), {}) || {}
  const activeWeights = stateCfg.strategies?.weights ?? null
  const activeTuning = stateCfg.strategies?.tuning ?? null
  const pendingCandidates = cands.filter(c => c.status === 'candidate').sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
  const latestPending = pendingCandidates[0] ? {
    id: pendingCandidates[0].id, createdAt: pendingCandidates[0].createdAt ?? null, sample: pendingCandidates[0].sample ?? null,
    changes: pendingCandidates[0].changes ?? [], tuningChanges: pendingCandidates[0].tuningChanges ?? [],
    tuning: pendingCandidates[0].tuning ?? null, parentTuning: pendingCandidates[0].parent?.tuning ?? null,
    status: pendingCandidates[0].status,
  } : null
  const lastRejectedCandidate = cands.filter(c => c.status === 'rejected' && c.robustness).sort((a, b) => String(b.robustness?.auditedAt ?? b.createdAt ?? '').localeCompare(String(a.robustness?.auditedAt ?? a.createdAt ?? '')))[0]
  const lastRejected = lastRejectedCandidate ? {
    id: lastRejectedCandidate.id, at: lastRejectedCandidate.robustness?.auditedAt ?? lastRejectedCandidate.createdAt ?? null,
    reasons: (lastRejectedCandidate.robustness?.reasons ?? []).slice(0, 4),
    meanNetDiff: lastRejectedCandidate.robustness?.meanNetDiff ?? null,
    wins: lastRejectedCandidate.robustness?.wins ?? null, losses: lastRejectedCandidate.robustness?.losses ?? null,
    passRate: lastRejectedCandidate.robustness?.passRate ?? null, permutationP: lastRejectedCandidate.robustness?.permutationP ?? null,
    bh05: lastRejectedCandidate.robustness?.bh05 ?? null, masterM: lastRejectedCandidate.robustness?.masterM ?? null,
    changes: lastRejectedCandidate.changes ?? [],
  } : null
  const modelRecent = rounds.slice(-8).reverse().map(r => {
    const m = r.metrics || {}
    const gate = r.gate || {}
    const reasons = Array.isArray(gate.reasons) ? gate.reasons : []
    // 1.0.108: distinguish a real gate pass from a trial promotion. Old rows
    // with accepted=true + gate.passed=false (r64/r61/r68/r69/r74/r79...) are trials.
    const isTrial = r.accepted === true && (r.promotion === 'trial' || r.trial != null || gate.passed === false)
    const isGate = r.accepted === true && !isTrial
    const tone = isGate ? 'good' : isTrial ? 'info' : 'bad'
    let text = `候选 ${r.candidateVersion ?? '—'}（parent ${r.versionBefore ?? '—'}）：overall ${fmtPct(m.overallAcc)} / 高置信 ${fmtPct(m.highConfAcc)} / 净收益均值 ${m.netMean != null ? (Number(m.netMean) * 100).toFixed(3) + '%' : '—'} / 留出 ${m.samples ?? '—'}；`
    if (isGate) {
      text += `门控通过（${gate.baselineBestName ?? '基线'} ${fmtPct(gate.baselineBest)}，候选更高/接近≤1pp）→ 自动落地为 active${r.deploy?.deployed ? `，重启 v3 loop${r.deploy.pid ? ' pid ' + r.deploy.pid : ''}` : (r.deploy ? '（落地失败，已恢复旧 deploy）' : '')}；旧版本 ${r.versionBefore ?? '—'} 保留可回滚。`
    } else if (isTrial) {
      const actual = oneActive && oneActive.version === r.versionAfter ? oneActive.metrics : null
      text += `门控未通过${reasons.length ? '（' + reasons.slice(0, 3).join('；') + '…）' : ''} → 仍作试验上线为 active ${r.versionAfter ?? '—'}（未过门控；组合权重封顶 35%，4h 观察窗内不被覆盖，到期无确认证据自动回滚）${actual ? `；实际 active 指标 overall ${fmtPct(actual.overallAcc)} / 高置信 ${fmtPct(actual.highConfAcc)}（候选自身指标不是当前模型指标）` : ''}。`
    } else {
      text += `门控未通过${reasons.length ? '：' + reasons.join('；') : ''} → 不落地，旧 active ${r.activeVersion ?? r.versionBefore ?? '—'} 继续。`
    }
    return { round: r.round, at: r.at, accepted: Boolean(r.accepted), gatePassed: r.accepted === true && gate.passed === true, trial: isTrial, promotion: r.promotion ?? (isTrial ? 'trial' : isGate ? 'gate' : null), tone, title: `ONE 模型 R${r.round} · ${isGate ? '门控通过并落地' : isTrial ? '试验上线（未过门控）' : '已拒绝'}`, text, deploy: r.deploy || null, trialDeploy: r.trialDeploy || null, candidateMetrics: m, actualMetrics: oneActive && oneActive.version === r.versionAfter ? (oneActive.metrics || null) : null }
  })
  const modelCounts = { total: rounds.length, accepted: rounds.filter(r => r.accepted).length, gateAccepted: rounds.filter(r => r.accepted === true && r.gate?.passed === true && r.promotion !== 'trial' && r.trial == null).length, trialPromoted: rounds.filter(r => r.accepted === true && (r.promotion === 'trial' || r.trial != null || r.gate?.passed === false)).length, rejected: rounds.filter(r => !r.accepted).length, lastAt: rounds.length ? rounds[rounds.length - 1].at : null }
  // Show only real weight changes (or the latest trial-cap state), not duplicates.
  const rawWHistory = (Array.isArray(self.history) ? self.history : []).slice(-80)
  const dedupW = []
  for (let i = rawWHistory.length - 1; i >= 0; i -= 1) {
    const h = rawWHistory[i]; const last = dedupW[dedupW.length - 1]
    if (last && last.weights?.classicWeight === h.weights?.classicWeight && last.weights?.modelWeight === h.weights?.modelWeight && (last.meta?.trialCap?.trialVersion === h.meta?.trialCap?.trialVersion)) continue
    dedupW.push(h); if (dedupW.length >= 8) break
  }
  const wHistory = dedupW.map(h => ({ at: h.at, classicWeight: h.weights?.classicWeight, modelWeight: h.weights?.modelWeight, reason: h.meta?.reason ?? '', mode: h.meta?.mode ?? null, trialCap: Boolean(h.meta?.trialCap) }))
  // Unified recent timeline: classic candidates (recent 4) + model rounds (recent 4) + weight changes (recent 3), newest first; older aggregated.
  const events = []
  for (const c of candsOrdered.slice(0, 4)) { const t = candidateText(c, now); events.push({ at: c.promotedAt ?? c.createdAt, kind: 'classic', title: t.title, text: t.text, tone: t.tone }) }
  for (const r of rounds.slice(-4)) { const t = modelRecent.find(x => x.round === r.round); if (t) events.push({ at: r.at, kind: 'model', title: t.title, text: t.text, tone: t.tone }) }
  for (const h of wHistory.slice(0, 3)) events.push({ at: h.at, kind: 'weights', title: '协调权重自学习', text: h.reason, tone: 'info' })
  const rbHistory = Array.isArray(rollback?.history) ? rollback.history.slice(-12).sort((a, b) => Date.parse(b.at ?? 0) - Date.parse(a.at ?? 0)).slice(0, 6) : []
  for (const h of rbHistory) events.push({ at: h.at, kind: 'rollback', title: `自动回滚监控 · ${h.kind === 'classic' ? '经典 champion' : 'ONE 模型'} · ${h.action === 'rollback' ? '已回滚' : h.action === 'rollback_failed' ? '回滚失败' : h.action === 'holding' ? '跟踪正常' : h.action === 'collecting' ? '采集中' : h.action}`, text: h.reason ?? '', tone: h.action === 'rollback_failed' ? 'bad' : h.action === 'rollback' ? 'bad' : h.action === 'holding' ? 'good' : 'info' })
  if (consistency && consistency.ok === false) events.push({ at: consistency.at, kind: 'consistency', title: '一致性检查异常', text: (consistency.issues || []).filter(x => x.severity !== 'warn').map(x => x.message).slice(0, 3).join('；'), tone: 'bad' })
  events.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))
  const recent = events.slice(0, 12)
  const olderCount = Math.max(0, (cands.length + rounds.length + (Array.isArray(self.history) ? self.history.length : 0) + (Array.isArray(rollback?.history) ? rollback.history.length : 0)) - recent.length)
  const meta = self.meta || {}
  const rbClassicText = rollback?.classic?.status ?? '未启动'
  const rbOneText = rollback?.one?.status ?? '未启动'
  const consText = consistency ? (consistency.ok ? '通过' : `异常 ${(consistency.issues || []).filter(x => x.severity !== 'warn').length} 项`) : '未运行'
  // 1.0.100: expose the latest ONE gate's bias/calibration/fold/regime checks so
  // the self-evolution page can show why the model did/didn't change.
  const oneLg = oneStatus.lastGate || null
  const oneChallengers = oneStatus.challengers || null
  const oneBias = oneLg ? {
    passed: Boolean(oneLg.passed), reasons: (oneLg.reasons || []).slice(0, 4),
    bias: oneLg.biasChecks || null, calibration: oneLg.calibration || null,
    folds: oneLg.foldChecks || [], regimes: oneLg.regimeChecks || [], active: oneLg.activeChecks || null,
    consecutiveRejects: oneStatus.consecutiveRejects ?? null,
    challengers: oneChallengers, lastTrial: oneStatus.lastTrial || null,
    exploration: oneStatus.lastExploration ? { cycle: oneStatus.lastExploration.cycle ?? null, initFrom: oneStatus.lastExploration.initFrom ?? null, epochs: oneStatus.lastExploration.epochs ?? null, blocks: oneStatus.lastExploration.maxTrainBlocks ?? null, lr: oneStatus.lastExploration.lr ?? null, classBalance: oneStatus.lastExploration.classBalance ?? null, seedBase: oneStatus.lastExploration.seedBase ?? null, reason: oneStatus.lastExploration.reason ?? '' } : null,
  } : null
  const summary = `截至 ${fmtTime(new Date(now).toISOString())}：经典策略候选累计 ${clsCounts.total} 个（等待 ${evaluationPolicy.hours}h 独立窗口 ${clsCounts.waiting} · 挑战者池 ${clsCounts.challengers} · 已验证 ${clsCounts.eligible + clsCounts.promoted + clsCounts.rejected} · 已自动晋级 ${clsCounts.promoted} · 拒绝 ${clsCounts.rejected} · 基线过期归并 ${clsCounts.superseded}）；ONE 自动进化 ${modelCounts.total} 轮（通过并落地 ${modelCounts.accepted} · 拒绝 ${modelCounts.rejected}），当前 active ${oneActive?.version ?? '—'}，${oneStatus?.nextTrainAt ? '下轮训练 ' + fmtTime(oneStatus.nextTrainAt) : '等待训练调度'}；协调权重 classic ${Number(weights.classicWeight).toFixed(2)} / model ${Number(weights.modelWeight).toFixed(2)}（0.35–0.65 边界，${meta.mode === 'balanced' ? '双方优势接近→保持均衡' : (meta.mode === 'tilt-classic' ? '略偏经典' : (meta.mode === 'tilt-model' ? '略偏模型' : '预热/样本少→保守'))}）；回滚监控：经典 ${rbClassicText} / ONE ${rbOneText}；一致性检查：${consText}。以下只展示最近 ${recent.length} 条明细，更早的约 ${olderCount} 条已归并。`
  return {
    ok: true, at: new Date(now).toISOString(), summary, weights, weightsHistory: wHistory, meta,
    coordination: {
      mode: 'weighted-ensemble-adaptive', defaultWeights: { classicWeight: 0.60, modelWeight: 0.40 }, bounds: { min: 0.35, max: 0.65 },
      oneLeg: '只有一边有有效观点 → 跟有观点的一边（缺席方不否决）；元始模型独有信号仓位略缩（×0.85）',
      agree: '同向 → 按权重加权平均强度，仓位略放大（×1.05，≤1.15）',
      opposite: `相反 → 计算加权净分 = (经典权重×经典强度 − 模型权重×模型强度)/(总权重)；平均加权≥${0.08} 跟加权胜方并缩仓（×0.55），不直接观望；若加权接近但一方明显强（强度≥0.50）→ 跟强侧小仓试探（×0.33）；仅双方都弱/打平才观望`,
      adaptive: '权重自学习：经典胜率/ONE准确率各算 edge；目标权重=0.5+1.5×(经典edge−模型edge)，向0.5收缩35%，0.35–0.65 硬边界；步幅=0.10×样本广度×(1−0.4×近期拒绝率)，0.03–0.25；平滑后写入 self-evolve.json，引擎每 tick 读取。',
      note: '权重学习是“如何学习”的元控制：样本少/近期失败多时自动缩小步幅并回归均衡，避免单边极端或过拟合；旧 active 与经典旧权重均可回滚。',
    },
    classic: { counts: clsCounts, recent: classicRecent, note: evo.note ?? '', at: evo.at ?? null, errors: (evo.errors || []).slice(-3), windowHours: evaluationPolicy.hours, minTrades: evaluationPolicy.minTrades, waiting: evo.waiting ?? clsCounts.waiting, metaStepScale: cands[0]?.meta?.stepScale ?? null, activeWeights, activeTuning, latestPending, lastRejected, rolledBackCount: clsCounts.rolledBack, journalTrades: journal.length, autotrain: { status: autotrain.status ?? null, riskScale: autotrain.riskScale ?? null, lastAt: autotrain.lastDecision?.at ?? null, lastAction: autotrain.lastDecision?.action ?? null, lastReason: autotrain.lastDecision?.reason ?? null } },
    model: { counts: modelCounts, recent: modelRecent, active: oneActive ? { version: oneActive.version, parent: oneActive.parent ?? null, initial: Boolean(oneActive.initial), metrics: oneActive.metrics || {}, trial: oneActive.trial || null, previous: oneActive.previousActive ? { version: oneActive.previousActive.version, metrics: oneActive.previousActive.metrics || null } : null } : null, status: { state: oneStatus.state ?? null, training: oneStatus.training ?? null, rounds: oneStatus.rounds ?? 0, lastTrainAt: oneStatus.lastTrainAt ?? null, nextTrainAt: oneStatus.nextTrainAt ?? null, lastGate: oneStatus.lastGate ?? null, lastError: oneStatus.lastError ?? null }, challengers: oneChallengers, lastTrial: oneStatus.lastTrial || null, lastTrialPromoted: oneStatus.lastTrialPromoted || null, exploration: oneStatus.lastExploration ? { cycle: oneStatus.lastExploration.cycle ?? null, classBalance: oneStatus.lastExploration.classBalance ?? null, seedBase: oneStatus.lastExploration.seedBase ?? null, epochs: oneStatus.lastExploration.epochs ?? null, explore: oneStatus.lastExploration.explore === true } : null, observations: collector.observations ?? 0, factorCount: collector.factorCount ?? null, lastCollectAt: collector.lastCollectAt ?? null },
    recent, olderCount, timelineCount: cands.length + rounds.length + (Array.isArray(self.history) ? self.history.length : 0),
    rollback: rollback ? { at: rollback.at ?? null, classic: rollback.classic ?? null, one: rollback.one ?? null, history: rbHistory } : null,
    consistency: consistency ? { ok: consistency.ok, at: consistency.at ?? null, issues: (consistency.issues ?? []).slice(0, 6), checksCount: (consistency.checks ?? []).length, backfilled: consistency.backfilled ?? [], runtime: consistency.runtime ?? null } : null,
    oneBias,
    note: '所有解释由数字自动生成；仅展示最近明细，早期大量条目归并入汇总；不保证盈利。经典旧权重与 ONE previousActive 均保留回滚。',
  }
}

export default { runSelfEvolution, selfEvolutionView, selfEvolvePaths }
