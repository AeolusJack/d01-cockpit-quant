/**
 * Turn closed training trades into small, bounded changes to strategy weights
 * and the stop/target envelope; archive combinations that actually made money.
 *
 * Rules:
 * - contribution attribution: never adjust a strategy on fewer than 2 real
 *   contribution observations (confidence=n/20, so 2 trades move it very
 *   little); legacy fallback still needs 20 strategyIds observations;
 * - one step per training tick, bounded to ±8%;
 * - stop/target only move after 20 closed trades;
 * - weights are bounded 0.65–1.8 (1.0.97 raised the old 1.58 cap because the
 *   champion's 1.6 weights made every "up" step clamp DOWN to 1.58);
 * - every accepted change is written to strategy-profiles.json with context.
 */
import { evaluateCandidate, evaluationWindow, evaluationPolicy } from './candidate-evaluation.js'
import { summarizeContributionAttribution, isClassicStrategy } from '../attribution.js'
import { perpBars } from '../bars.js'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { loadConfig, saveConfig } from '../config.js'
import { CLASSIC_POOL, classicAuditPromising, classicCumulative } from './challenger-ladder.js'

const FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'strategy-profiles.json')
const TRACE_FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'strategy-traces.json')
const CANDIDATE_FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'strategy-candidates.json')
const MIN_WEIGHT_SAMPLE = 20

/** Canonical hash of the tunable artifact (weights + tuning). Stored at
 * validation and again at promotion so a later consistency check can prove the
 * validated object is the deployed object. */
export function strategyArtifactHash(weights = {}, tuning = {}) {
  return createHash('sha256').update(JSON.stringify({ weights: weights ?? {}, tuning: tuning ?? {} })).digest('hex').slice(0, 24)
}
// Tuning may move once the journal has enough closed trades (was 50; with the
// current journal size ~45-60 this kept tuning identical to the parent, so the
// challenger behaved exactly like the baseline and could never differentiate).
// Keep the bound tight: tuning uses the same small-step formulas + clamps.
const MIN_PROMOTE_SAMPLE = 20

const clamp = (v, min, max) => Math.max(min, Math.min(max, Number(v) || 0))
const num = (v, d = 0) => Number.isFinite(Number(v)) ? Number(v) : d

function load() {
  try { return JSON.parse(readFileSync(FILE, 'utf8')) } catch { return { weights: {}, tuning: { stopMultiple: 1.35, targetMultiple: 2.1 }, library: [], updatedAt: null } }
}
function save(state) {
  mkdirSync(dirname(FILE), { recursive: true })
  state.library = (state.library ?? []).slice(-50)
  matchCache = { at: 0, library: [] }
  const tmp = `${FILE}.tmp`
  writeFileSync(tmp, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2))
  renameSync(tmp, FILE)
  return state
}

function statsOf(rows) {
  const n = rows.length
  const pnl = rows.reduce((sum, row) => sum + num(row.pnl), 0)
  const wins = rows.filter(row => num(row.pnl) > 0)
  const losses = rows.filter(row => num(row.pnl) < 0)
  const grossWin = wins.reduce((sum, row) => sum + num(row.pnl), 0)
  const grossLoss = Math.abs(losses.reduce((sum, row) => sum + num(row.pnl), 0))
  return { n, pnl: Number(pnl.toFixed(2)), winRate: n ? Math.round((wins.length / n) * 100) : null, profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : null }
}

/** @param {{journal?: any[], context?: object}} input */
export function evolveFromJournal({ journal = [], context = {} } = {}) {
  const rows = (Array.isArray(journal) ? journal : []).filter(row => row && row.pnl != null)
  if (rows.length < 5) return { ...load(), skipped: 'fewer than 5 closed trades' }

  const groups = new Map()
  for (const row of rows) {
    for (const id of (row.strategyIds ?? [])) {
      if (!groups.has(id)) groups.set(id, [])
      groups.get(id).push(row)
    }
  }
  const config = loadConfig()
  // Meta-learning "how to learn": shrink the step when the sample is thin or
  // recent challengers are being rejected; keep each change small & bounded so
  // continuous evolution never runs to an extreme. This is deterministic and
  // auditable (stepScale/meta are written into every candidate).
  const priorCandidates = loadCandidates()
  const decided = priorCandidates.slice(0, 30).filter(c => ['champion', 'insufficient', 'eligible'].includes(c.status))
  const rejected = decided.filter(c => c.status === 'insufficient').length
  const recentRejectRate = decided.length ? Number((rejected / decided.length).toFixed(3)) : 0
  const sampleConfidence = Number(Math.min(1, rows.length / 80).toFixed(3))
  const stepScale = Number(clamp((0.45 + 0.55 * sampleConfidence) * (1 - 0.35 * recentRejectRate), 0.35, 1).toFixed(3))
  const meta = {
    stepScale, sampleConfidence, recentRejectRate, recentDecided: decided.length,
    // 1.0.97: champion weights are 1.6; the old 1.58 cap made every "up" move
    // clamp DOWN to 1.58 (winners were penalised and up/down became identical).
    // Raise the ceiling to 1.8 while keeping the ±8% step and hard bounds.
    bounds: { weightMin: 0.65, weightMax: 1.8, stepMaxPct: 8, stopMultiple: [0.9, 2.2], targetMultiple: [1.2, 4] },
    reason: `学习步幅 ${stepScale}：样本信心 ${sampleConfidence}（${rows.length} 笔），近 ${decided.length} 个已验证候选中拒绝 ${rejected} 个；步幅=基准×(样本信心)×(1−0.35×拒绝率)，限制在 0.35–1.0，避免小样本/连续失败时过度调参。`,
  }
  const weights = { ...(config.strategies?.weights ?? {}) }
  const changes = []
  // 1.0.96: use real per-strategy contribution attribution when trades carry it.
  // Each contribution's direction is scored against realized net PnL:
  //   alignedReturn = direction × tradeSide × (netPnL / notional)
  // A strategy whose direction agrees with the outcome is "aligned". We compare
  // its average aligned return with the average across all contribution
  // observations and move its weight up/down by a small bounded step. Strategies
  // that only appear with direction=0 are not counted; a trade is never
  // attributed to all eight strategies just because strategyIds listed them.
  // Legacy rows without contributions keep the old aggregate fallback.
  const contribSummary = summarizeContributionAttribution(rows)
  const useContrib = contribSummary.rowsWithContrib >= 3 && contribSummary.totalObservations >= 6
  // 1.0.106 candidate-quality fix: 2 samples per strategy produced mostly noise
  // candidates (e.g. `event` n=3/aligned 0% still moved; `trend` aligned 36.7%
  // was raised because it lost less than average). Require n>=10; raise a
  // strategy only when its contribution direction agrees with outcomes
  // (alignedRate>=0.5) and relativeReturn>0; cut when it loses or disagrees;
  // change at most one strongest up + one strongest down per candidate.
  const MIN_CONTRIB_SAMPLE = 10
  // 1.0.115: small-journal bootstrap. With only 5–9 journal trades a fixed
  // n>=10 floor meant no strategy could ever qualify → no candidate → classic
  // evolution stalled after every capital reset/restart. Scale the floor down
  // for small journals (still >=5) while keeping 10 for normal journals; the
  // step is already shrunk by confidence=n/20 and the candidate must pass the
  // independent forward validation + robustness/trial gates before promotion.
  const minContribSample = Math.min(MIN_CONTRIB_SAMPLE, Math.max(5, Math.ceil(rows.length * 0.6)))
  let attributionMeta = { basis: 'legacy_strategyIds_fallback', rowsWithContributions: contribSummary.rowsWithContrib, totalContributions: contribSummary.totalObservations }
  if (useContrib) {
    attributionMeta = {
      basis: 'contribution_direction_vs_realized_pnl',
      rowsWithContributions: contribSummary.rowsWithContrib,
      totalContributions: contribSummary.totalObservations,
      overallAvgAlignedReturn: contribSummary.overallAvgAlignedReturn,
      minSamplePerStrategy: minContribSample,
      strategies: contribSummary.strategies,
      note: `真实贡献归因：每策略方向 × 成交方向 × 实现净收益/名义；样本<${minContribSample} 不动；仅 alignedRate≥50% 且 relativeReturn>0 才上调，亏损/方向错配则下调；每次最多 1 个上调 + 1 个下调（按 |relativeReturn|×√n×对齐率强度选最强）；样本越小步幅越小（confidence=n/20）。`,
    }
    const adjustments = []
    for (const [id, s] of Object.entries(contribSummary.strategies)) {
      if (!isClassicStrategy(id) || s.n < minContribSample) continue
      const rel = Number(s.relativeReturn) || 0
      const alignedRate = Number(s.alignedRate) || 0
      let dir = 0
      if (rel > 0 && alignedRate >= 0.5) dir = 1
      else if (rel < 0 || alignedRate < 0.45) dir = -1
      if (!dir) continue
      const confidence = Math.min(1, s.n / 20)
      const strength = Math.abs(rel) * Math.sqrt(s.n) * Math.max(0.25, alignedRate)
      adjustments.push({ id, s, rel, alignedRate, confidence, dir, strength })
    }
    const ups = adjustments.filter(a => a.dir > 0).sort((a, b) => b.strength - a.strength).slice(0, 1)
    const downs = adjustments.filter(a => a.dir < 0).sort((a, b) => b.strength - a.strength).slice(0, 1)
    for (const a of [...ups, ...downs]) {
      const raw = clamp(a.dir > 0 ? 0.06 : -0.06, -0.08, 0.08) * a.confidence * stepScale
      if (!raw) continue
      const before = num(weights[a.id], 1)
      const after = Number(clamp(before * (1 + raw), 0.65, 1.8).toFixed(3))
      if (after !== before) {
        weights[a.id] = after
        changes.push({ id: a.id, before, after, basis: 'contribution_direction_vs_realized_pnl', samples: a.s.n, aligned: a.s.aligned, alignedRate: a.s.alignedRate, avgAlignedReturn: a.s.avgAlignedReturn, relativeReturn: a.s.relativeReturn, selection: a.dir > 0 ? 'strongest-aligned-up' : 'strongest-disagreement-down' })
      }
    }
    meta.reason += ` 真实贡献归因 ${contribSummary.rowsWithContrib} 笔 / ${contribSummary.totalObservations} 条策略贡献：样本≥${minContribSample}、alignedRate≥50% 且相对收益为正才上调；亏损/错配下调；每轮最多 1 上调 + 1 下调（按证据强度选最强）。`
  } else {
    // Legacy fallback (trades before contributions existed): only strategies
    // explicitly listed in strategyIds, min 20 samples, aggregate PnL direction.
    for (const [id, group] of groups) {
      if (!isClassicStrategy(id) || group.length < MIN_WEIGHT_SAMPLE) continue
      const stats = statsOf(group)
      const avg = stats.pnl / stats.n
      const confidence = Math.min(1, group.length / 40)
      const raw = clamp(avg > 0 ? 0.05 : -0.05, -0.08, 0.08) * confidence * stepScale
      if (!raw) continue
      const before = num(weights[id], 1)
      const after = Number(clamp(before * (1 + raw), 0.65, 1.58).toFixed(3))
      if (after !== before) { weights[id] = after; changes.push({ id, before, after, ...stats, basis: 'legacy_strategyIds_fallback' }) }
    }
  }
  meta.attribution = attributionMeta

  const total = statsOf(rows)
  const tuning = { ...(config.strategies?.tuning ?? { stopMultiple: 1.35, targetMultiple: 2.1 }) }
  const tuningEdgeConfidence = Number((clamp(((Number(total.profitFactor ?? 1) - 1) / 1.5), 0, 1) * sampleConfidence).toFixed(3))
  const tuningFactor = Number((0.90 + 0.10 * tuningEdgeConfidence).toFixed(3))
  if (rows.length >= MIN_PROMOTE_SAMPLE) {
    // Edge-scaled risk envelope (v2): weak profit factor + thin coverage →
    // tighten stop/target modestly (cut losses sooner / bank profit sooner),
    // strengthening evidence → factor approaches 1.0 (keep parent envelope).
    // This rule never widens beyond the parent and stays inside hard bounds.
    tuning.stopMultiple = Number(clamp(num(tuning.stopMultiple, 1.35) * tuningFactor, 0.9, 2.2).toFixed(2))
    tuning.targetMultiple = Number(clamp(num(tuning.targetMultiple, 2.1) * tuningFactor, 1.2, 4).toFixed(2))
  }
  // Tuning changes were silently missing from `changes` (which only holds
  // strategy weights): a contribution-based candidate with 3 trades had
  // changes=[] even though stop/target moved 1.23/1.91 → 1.15/1.78. Record
  // them separately so audit/UI can see the real delta, and never create a
  // candidate with no weight AND no tuning change.
  const parentTuning = config.strategies?.tuning ?? {}
  const tuningChanges = []
  for (const k of ['stopMultiple', 'targetMultiple']) {
    const before = num(parentTuning[k], k === 'stopMultiple' ? 1.35 : 2.1)
    const after = num(tuning[k], before)
    if (after !== before) tuningChanges.push({ id: k, kind: 'tuning', before, after, basis: 'edge-scaled-risk-v2', tuningFactor })
  }
  if (changes.length === 0 && tuningChanges.length === 0) {
    return { ...load(), skipped: 'no-op (no weight or tuning change)' }
  }

  const digest = createHash('sha256').update(JSON.stringify([rows, config.strategies, config.fees, weights, tuning])).digest('hex')
  const id = 'cand_' + digest.slice(0, 24)
  const previous = priorCandidates.find(row => row.id === id)
  if (previous) return { ...load(), candidate: previous }
  const newest = priorCandidates[0]
  if (newest && newest.status === 'candidate' && JSON.stringify(newest.weights) === JSON.stringify(weights) && JSON.stringify(newest.tuning) === JSON.stringify(tuning)) {
    // Same proposed parameters as the newest waiting candidate — don't spam
    // duplicate candidates/validation calls with a new id just because journal grew.
    return { ...load(), candidate: newest, skipped: 'duplicate-params' }
  }
  // 1.0.106: at most one live candidate every 6h. With the longer 12h
  // validation window, otherwise a new candidate on every closed batch
  // flooded the queue (40 of 60 candidates ended "insufficient" without ever
  // getting a fair sample). Existing active candidate is returned so callers
  // stay idempotent.
  const CANDIDATE_MIN_GAP_MS = 3 * 3600000
  const recentActive = priorCandidates.find(c => ['candidate', 'eligible'].includes(c.status))
  if (recentActive && Date.now() - Date.parse(recentActive.createdAt ?? 0) < CANDIDATE_MIN_GAP_MS) {
    return { ...load(), candidate: recentActive, skipped: 'candidate-cooldown-3h' }
  }
  const candidate = {
    id,
    createdAt: new Date().toISOString(),
    status: 'candidate',
    sample: total.n,
    parent: config.strategies,
    fees: { takerBps: config.fees?.takerBps ?? 4, slippageBps: config.fees?.slippageBps ?? 2 },
    trainSample: rows.length,
    validationSample: 0,
    stats: total,
    validation: null,
    changes,
    weights: { ...weights },
    tuning: { ...tuning },
    meta,
    tuningRule: 'edge-scaled-risk-v2',
    tuningFactor,
    context: {
      regimes: Object.fromEntries([...new Set(rows.map(row => row.regime ?? 'unknown'))].map(regime => [regime, rows.filter(row => (row.regime ?? 'unknown') === regime).length])),
      calendar: context.calendar?.score ?? null,
      linkageCorr: context.linkage?.sameDayCorr ?? null,
      dollarRisk: context.dollarRisk ?? null,
    },
    tuningChanges,
    reason: `候选由最近 ${rows.length} 笔已平仓交易归因生成；${meta.reason} 拟对 ${changes.length} 个策略权重、${tuningChanges.length} 个 tuning 参数做小幅调整（权重单次≤±8%、范围0.65–1.8；tuning≤±10%、硬界；最多 1 上调+1 下调）；进入 5m六标的篮子6h独立前瞻窗口（≥8 笔），过门后审计；失败近失进入挑战者池滚动复核，不再一次否决。`,
  }
  saveCandidates([candidate, ...loadCandidates()])

  const state = load()
  state.stats = total
  state.candidate = candidate
  return save(state)
}

/** Champion–Challenger archive: candidates never mutate live weights until promoted. */
function loadCandidates() {
  try { return JSON.parse(readFileSync(CANDIDATE_FILE, 'utf8')) } catch { return [] }
}
function saveCandidates(rows) {
  mkdirSync(dirname(CANDIDATE_FILE), { recursive: true })
  const tmp = `${CANDIDATE_FILE}.tmp`
  // 1.0.100: never evict champion/eligible rows when the candidate history grows
  // past the cap. Before this fix a burst of contribution candidates (24 in ~1h,
  // min sample lowered to 2) pushed the champion past index 60; it vanished
  // from strategy-candidates.json → consistency "no_champion" and the UI lost
  // the champion record even though config still had its tuning. Always pin
  // champion + eligible rows, then keep the newest candidates up to 60 (or
  // at least all pinned rows).
  const list = Array.isArray(rows) ? rows.filter(Boolean) : []
  // const pinned = list.filter(row => row.status === 'champion' || row.status === 'eligible')
  // 1.0.108: also pin rolled_back champion history (the 60 cap used to evict
  // the only rolled-back champion and the UI reported '历史回滚 0').
  const pinned = list.filter(row => row.status === 'champion' || row.status === 'eligible' || row.status === 'rolled_back')
  const rest = list.filter(row => !pinned.includes(row))
  const merged = [...pinned, ...rest].slice(0, Math.max(60, pinned.length))
  writeFileSync(tmp, JSON.stringify(merged, null, 2))
  renameSync(tmp, CANDIDATE_FILE)
}
export function listCandidates() { return loadCandidates() }

/** After a champion lands, older candidates frozen against the previous
 * weights/tuning are no longer promotable. Mark them `superseded` so the UI
 * "waiting" count doesn't include candidates that can never run again. */
export function supersedeStaleCandidates() {
  const rows = loadCandidates()
  const nowStrat = loadConfig().strategies ?? {}
  let n = 0
  for (const c of rows) {
    if (!c || !['candidate', 'challenger'].includes(c.status) || !c.parent) continue
    const pw = c.parent.weights ?? {}; const pt = c.parent.tuning ?? {}
    if (Object.keys(pw).length === 0) continue
    if (JSON.stringify(pw) !== JSON.stringify(nowStrat.weights ?? {}) || JSON.stringify(pt) !== JSON.stringify(nowStrat.tuning ?? {})) {
      c.status = 'superseded'; c.supersededAt = new Date().toISOString(); c.supersededReason = '冻结基线已被新的 champion 权重/tuning 替代；不再参与晋级，保留作历史 trace'
      n += 1
    }
  }
  if (n) saveCandidates(rows)
  return n
}

/**
 * One-time legacy migration (1.0.92): early candidates were generated while
 * tuning only moved after 50 trades, so their tuning stayed identical to the
 * parent and — because all 8 strategy weights were scaled together — the
 * challenger behaved exactly like the baseline in every forward window (net
 * equal to parent, 0 behavioural difference). Backfill the tuning that the
 * CURRENT small-step rule would have proposed at the freeze time, using only
 * the candidate's frozen `stats` (sample count/winRate/profitFactor known at
 * creation; no future data), then re-open it for independent validation.
 */
export function backfillLegacyTuning() {
  const rows = loadCandidates()
  const nowStrat = loadConfig().strategies ?? {}
  let changed = 0
  for (const c of rows) {
    if (!c || !c.parent || c.status === 'champion') continue
    if (c.meta?.tuningRule === 'edge-scaled-risk-v2') continue
    if (!c.parent.weights || Object.keys(c.parent.weights).length === 0) {
      c.parent = { ...c.parent, weights: { ...(nowStrat.weights ?? {}) }, tuning: { ...(c.parent.tuning ?? nowStrat.tuning ?? {}) }, disabled: c.parent.disabled ?? nowStrat.disabled ?? [] }
    }
    // A few legacy candidates were frozen before strategy attribution existed
    // and had weights={} (tuning-only candidates). Empty weights must mean
    // "inherit the frozen parent's weights", not "run with empty weights":
    // otherwise the validator would replay a different challenger than the one
    // promotion actually applies. Normalise before validation.
    if (!c.weights || Object.keys(c.weights).length === 0) c.weights = { ...(c.parent.weights ?? {}) }
    const par = c.parent.tuning ?? {}
    const stats = c.stats ?? {}
    if (!(Number(stats.n) > 0) || stats.winRate == null) continue
    const wr = Number(stats.winRate); const pf = Number(stats.profitFactor ?? 1)
    // edge-scaled risk envelope v2 (same formula as evolveFromJournal): weak
    // profit factor + thin coverage → tighten stop/target; stronger evidence →
    // factor → 1.0 (keep parent envelope). Never wider than parent.
    const sampleConfidence = Math.min(1, Number(stats.n) / 80)
    const edgeConfidence = Math.max(0, Math.min(1, (pf - 1) / 1.5)) * sampleConfidence
    const factor = Number((0.90 + 0.10 * edgeConfidence).toFixed(3))
    let stop = Number(par.stopMultiple ?? 1.35) * factor
    let target = Number(par.targetMultiple ?? 2.1) * factor
    stop = Number(Math.max(0.9, Math.min(2.2, stop)).toFixed(2))
    target = Number(Math.max(1.2, Math.min(4, target)).toFixed(2))
    if (Math.abs(stop - Number(par.stopMultiple ?? 1.35)) < 1e-9 && Math.abs(target - Number(par.targetMultiple ?? 2.1)) < 1e-9) continue
    c.tuning = { ...(c.tuning ?? {}), stopMultiple: stop, targetMultiple: target }
    c.meta = { ...(c.meta ?? {}), tuningRule: 'edge-scaled-risk-v2', tuningBackfill: true, tuningFactor: factor, tuningBackfillReason: `旧候选 tuning 未随样本更新；按冻结时样本 stats（n=${stats.n}，winRate=${wr}%，PF=${pf}）套用 edge-scaled-risk-v2 回填 stop ${par.stopMultiple ?? 1.35}→${stop}、target ${par.targetMultiple ?? 2.1}→${target}（弱edge→收紧止损/止盈，强edge→贴近父包络；不向外放宽、不使用未来数据）；回填后重新走独立前瞻验证。` }
    c.status = 'candidate'; c.validation = null; c.validationSample = 0
    changed += 1
  }
  if (changed) saveCandidates(rows)
  return changed
}
export async function verifyCandidate(id) {
  let candidate = loadCandidates().find(row => row.id === id)
  if (!candidate?.parent) throw Error('候选缺少冻结基线')
  // Legacy repair: some candidates were persisted with parent.weights={} even
  // though their proposed weights were derived from the 1.6 baseline. Without
  // a frozen parent baseline the validator/promoter can never match config.
  // Repair only when the parent weights are empty; real mismatches still fail.
  if (!candidate.parent.weights || Object.keys(candidate.parent.weights).length === 0) {
    const nowStrat = loadConfig().strategies ?? {}
    candidate.parent = { ...candidate.parent, weights: { ...(nowStrat.weights ?? {}) }, tuning: { ...(candidate.parent.tuning ?? nowStrat.tuning ?? {}) }, disabled: candidate.parent.disabled ?? nowStrat.disabled ?? [] }
    const rows = loadCandidates()
    const idx = rows.findIndex(row => row.id === id)
    if (idx >= 0) { rows[idx] = candidate; saveCandidates(rows) }
  }
  if (!candidate.weights || Object.keys(candidate.weights).length === 0) {
    candidate.weights = { ...(candidate.parent.weights ?? {}) }
    const rows = loadCandidates()
    const idx = rows.findIndex(row => row.id === id)
    if (idx >= 0) { rows[idx] = candidate; saveCandidates(rows) }
  }
  const { end } = evaluationWindow(candidate)
  if (Date.now() < end) throw Error('独立验证窗口尚未结束')
  // v3 validation basket: 6 liquid symbols, 5m bars, same frozen forward window.
  // (1h BTC-only over 4h had zero trades → every candidate was rejected.)
  const keys = Array.isArray(evaluationPolicy.keys) ? evaluationPolicy.keys : [evaluationPolicy.key]
  const candles = {}
  for (const key of keys) {
    candles[key] = await perpBars(key, evaluationPolicy.interval, evaluationPolicy.warmup + evaluationPolicy.forwardBars, { endTime: end - 1 })
  }
  const result = evaluateCandidate(candidate, candles)
  // Bind the validation result to the exact candidate artifact that was
  // replayed (weights+tuning), not just to an id. Promotion re-computes this
  // hash and refuses a validation that belongs to a different artifact.
  result.artifactHash = strategyArtifactHash(candidate.weights, candidate.tuning)
  const rows = loadCandidates()
  candidate = rows.find(row => row.id === id)
  if (!candidate || candidate.status === 'champion') throw Error('候选状态已变化')
  candidate.validation = result
  candidate.validationSample = result.sample
  // 1.0.115: "insufficient" must mean the forward window did not produce
  // enough trades. A window with >= minTrades that simply lost to the parent
  // was mislabelled insufficient (36/60 old rows actually had 8–23 trades and
  // failed performance), hiding the real reason from the operator.
  if (result.passed) {
    candidate.status = 'eligible'
    delete candidate.rejectedAt; delete candidate.rejectionReason
  } else if (Number(result.sample) < Number(evaluationPolicy.minTrades)) {
    candidate.status = 'insufficient'
    candidate.rejectionReason = `独立验证样本不足：${result.sample ?? 0} 笔 < ${evaluationPolicy.minTrades} 笔（不算失败，但本轮窗口无法判断）`
  } else {
    const why = []
    if (!(Number(result.net) > Number(result.parentNet))) why.push(`扣费净收益 ${result.net} ≤ 父代 ${result.parentNet}`)
    if (!(Number(result.stressedNet) > Number(result.baselineStressedNet))) why.push(`压力滑点净收益 ${result.stressedNet} ≤ 父代 ${result.baselineStressedNet}`)
    if (!(Number(result.drawdownPct) <= Number(result.baselineDrawdownPct) + 1e-9)) why.push(`回撤 ${result.drawdownPct}% > 父代 ${result.baselineDrawdownPct}%`)
    if (result.attribution?.coverage != null && Number(result.attribution.coverage) < 0.6) why.push(`归因覆盖 ${(Number(result.attribution.coverage) * 100).toFixed(0)}% < 60%`)
    candidate.status = 'rejected'
    candidate.rejectedAt = new Date().toISOString()
    candidate.rejectionReason = `独立前瞻验证未通过（${result.sample} 笔）：${why.join('；') || '未达门槛'}`
  }
  // A new validation of a different artifact invalidates any old robustness
  // verdict; the same artifact may keep its cached audit (anchored to the same
  // frozen forward window).
  if (candidate.robustness && candidate.robustness.artifactHash && candidate.robustness.artifactHash !== result.artifactHash) candidate.robustness = null
  saveCandidates(rows)
  return result
}

/** Persist a multi-window robustness audit verdict on a candidate. Failing the
 * audit rejects it (never silent champion); passing marks it eligible but still
 * requires promoteCandidate() + artifactHash/config checks. */
export function setCandidateRobustness(id, verdict) {
  const rows = loadCandidates()
  const candidate = rows.find(row => row.id === id)
  if (!candidate) throw new Error('candidate not found')
  candidate.robustness = { ...verdict, auditedAt: new Date().toISOString() }
  if (verdict.passed === true) {
    if (candidate.status !== 'champion') candidate.status = 'eligible'
  } else {
    candidate.status = 'rejected'
    candidate.rejectedAt = new Date().toISOString()
    candidate.rejectionReason = `多窗口稳健性审计未通过：${verdict.reasons?.join('；') || '未达门槛'}`
  }
  saveCandidates(rows)
  return candidate
}

function auditAttempt(verdict, now = Date.now()) {
  const w = verdict.windows
  const windows = typeof w === 'number' ? w : (w && typeof w === 'object' ? Number(w.n ?? w.summary?.n ?? (Array.isArray(w.grid) ? w.grid.length : 0)) : 0) || 12
  const meanNetDiff = Number(verdict.meanNetDiff)
  return {
    at: verdict.auditedAt || new Date(now).toISOString(),
    anchor: verdict.anchor ?? null,
    windowStarts: Array.isArray(verdict.windowStarts) ? verdict.windowStarts : null,
    windowDiffs: Array.isArray(verdict.windowDiffs) ? verdict.windowDiffs.map(Number) : null,
    windowPass: Array.isArray(verdict.windowPass) ? verdict.windowPass.map(x => x === true) : null,
    passed: verdict.passed === true,
    windows,
    meanNetDiff: Number.isFinite(meanNetDiff) ? meanNetDiff : null,
    totalNetDiff: verdict.totalNetDiff ?? (Number.isFinite(meanNetDiff) ? Number((meanNetDiff * windows).toFixed(2)) : null),
    wins: verdict.wins ?? null,
    losses: verdict.losses ?? null,
    passCount: verdict.passCount ?? null,
    passRate: verdict.passRate ?? null,
    permutationP: verdict.permutationP ?? null,
    bh05: verdict.bh05 ?? null,
    masterM: verdict.masterM ?? null,
    reasons: (verdict.reasons ?? []).slice(0, 6),
  }
}

/**
 * Record one classic robustness audit using the challenger ladder (1.0.107).
 * A passing audit → eligible. A failed audit is no longer an automatic death:
 * a non-catastrophic near-miss goes to the challenger pool and is re-audited
 * on fresh rolling 12×4h windows; accumulated evidence decides trial
 * promotion or retirement. `setCandidateRobustness` keeps its old strict
 * semantics for tests/legacy callers.
 */
export function recordClassicAudit(id, verdict, { now = Date.now(), nextAuditAt = null, initial = false } = {}) {
  const rows = loadCandidates()
  const candidate = rows.find(row => row.id === id)
  if (!candidate) throw new Error('candidate not found')
  candidate.robustness = { ...verdict, auditedAt: new Date().toISOString() }
  const prev = candidate.challenger?.attempts ?? []
  const attempts = [...prev, auditAttempt(verdict, now)].slice(-CLASSIC_POOL.maxAttempts)
  const cumulative = classicCumulative(attempts)
  const promise = classicAuditPromising(verdict)
  const at = new Date(now).toISOString()
  if (verdict.passed === true) {
    candidate.status = 'eligible'
    candidate.challenger = { ...(candidate.challenger || {}), attempts, cumulative, passedAt: at }
    delete candidate.rejectedAt; delete candidate.rejectionReason
    saveCandidates(rows)
    return { candidate, action: 'pass', cumulative, trial: false, promising: true }
  }
  if (cumulative.promote) {
    candidate.status = 'eligible'
    candidate.challenger = { ...(candidate.challenger || {}), attempts, cumulative, promote: true, promoteAt: at }
    saveCandidates(rows)
    return { candidate, action: 'promote', cumulative, trial: cumulative.trial, promising: promise.promising }
  }
  const shouldRetire = cumulative.exhausted || (initial && !promise.promising) || (!promise.promising && attempts.length >= 2)
  if (shouldRetire) {
    candidate.status = 'rejected'
    candidate.rejectedAt = at
    candidate.rejectionReason = `挑战者池复核未通过（${attempts.length} 次审计）：${(verdict.reasons || []).join('；') || promise.reason}`
    candidate.challenger = { ...(candidate.challenger || {}), attempts, cumulative, retiredAt: at, retireReason: cumulative.exhausted ? 'max-attempts/cumulative-negative' : promise.reason }
    saveCandidates(rows)
    return { candidate, action: 'reject', cumulative, trial: false, promising: promise.promising }
  }
  candidate.status = 'challenger'
  candidate.challenger = {
    ...(candidate.challenger || {}), attempts, cumulative,
    enteredAt: candidate.challenger?.enteredAt || at,
    nextAuditAt: new Date(nextAuditAt ?? (now + CLASSIC_POOL.reauditAfterHours * 3600000)).toISOString(),
    lastAuditAt: at, promiseReason: promise.reason,
  }
  delete candidate.rejectedAt; delete candidate.rejectionReason
  saveCandidates(rows)
  return { candidate, action: 'watch', cumulative, trial: false, promising: true }
}

/**
 * Migrate legacy `rejected` near-misses into the challenger pool once, so the
 * candidates rejected under the old one-shot rule get a rolling second look
 * instead of staying dead forever. Hard blow-ups are left rejected.
 */
export function seedClassicChallengers({ now = Date.now() } = {}) {
  const rows = loadCandidates()
  const nowStrat = loadConfig().strategies ?? {}
  let seeded = 0
  for (const c of rows) {
    if (!c || c.status !== 'rejected' || !c.robustness || c.challenger) continue
    const promise = classicAuditPromising(c.robustness)
    if (!promise.promising) continue
    const pw = c.parent?.weights ?? {}; const pt = c.parent?.tuning ?? {}
    if (Object.keys(pw).length && (JSON.stringify(pw) !== JSON.stringify(nowStrat.weights ?? {}) || JSON.stringify(pt) !== JSON.stringify(nowStrat.tuning ?? {}))) continue
    const attempts = [auditAttempt(c.robustness, now)]
    c.status = 'challenger'
    c.challenger = {
      attempts, cumulative: classicCumulative(attempts), enteredAt: new Date(now).toISOString(),
      migratedAt: new Date(now).toISOString(), promiseReason: promise.reason,
      nextAuditAt: new Date(now + CLASSIC_POOL.firstReauditDelayMin * 60_000).toISOString(),
      legacyRejected: true,
    }
    delete c.rejectedAt; delete c.rejectionReason
    seeded += 1
  }
  if (seeded) saveCandidates(rows)
  return seeded
}

export function promoteCandidate(id, { trial = false, reason = null } = {}) {
  const rows = loadCandidates()
  const candidate = rows.find(row => row.id === id)
  if (!candidate) throw new Error('candidate not found')
  if (candidate.validation?.independent !== true || !candidate.validation?.passed) throw new Error('候选缺少独立验证')
  // 1.0.97 hard gate: single-window v3 validation is only an eligibility
  // filter. A candidate cannot become champion without a passed multi-window /
  // multi-slippage / multiple-comparison robustness audit for the same artifact.
  const hashNow = strategyArtifactHash(candidate.weights, candidate.tuning)
  const cumulativeTrial = candidate.challenger?.cumulative?.promote === true
  if (candidate.robustness?.passed !== true && !(trial && cumulativeTrial)) throw new Error('候选缺少多窗口稳健性审计通过标记；单窗口 9 笔改善不能直接晋级 champion')
  if (candidate.robustness.artifactHash && candidate.robustness.artifactHash !== hashNow) throw new Error('稳健性审计对象与落地对象不一致（artifactHash 不同）')
  // Compare only the tunable surface (weights + tuning): config.strategies also
  // carries fields like `disabled`/metadata that are not part of the frozen
  // baseline; a full JSON compare made every promotion fail with
  // "当前策略已偏离冻结基线" even when weights/tuning were unchanged.
  const nowStrat = loadConfig().strategies ?? {}
  const parentStrat = candidate.parent ?? {}
  if (JSON.stringify(nowStrat.weights ?? {}) !== JSON.stringify(parentStrat.weights ?? {}) || JSON.stringify(nowStrat.tuning ?? {}) !== JSON.stringify(parentStrat.tuning ?? {})) throw Error('当前策略已偏离冻结基线')
  const hash = hashNow
  if (candidate.validation?.artifactHash && candidate.validation.artifactHash !== hash) throw Error('验证对象与落地对象不一致（artifactHash 不同）')
  if (candidate.artifactHash && candidate.artifactHash !== hash) throw Error('候选 artifactHash 与当前权重/tuning 不一致')
  candidate.validation.artifactHash = candidate.validation.artifactHash ?? hash
  candidate.artifactHash = hash
  saveConfig({ strategies: { weights: candidate.weights, tuning: candidate.tuning } })
  candidate.status = 'champion'
  candidate.promotedAt = new Date().toISOString()
  if (trial && candidate.robustness?.passed !== true) {
    candidate.probation = {
      trial: true, since: candidate.promotedAt,
      reason: reason || `挑战者池 ${candidate.challenger?.attempts?.length ?? 0} 次独立窗口审计累积证据转正（非单次通过），由回滚监控跟踪`,
      cumulative: candidate.challenger?.cumulative ?? null,
    }
  } else {
    delete candidate.probation
  }
  saveCandidates(rows)
  saveTrace({ reason: reason || (trial ? `挑战者池累积证据试验性晋级候选 ${id}（artifact ${hash.slice(0, 10)}）` : `自动晋级候选 ${id}（artifact ${hash.slice(0, 10)}）`), source: 'promotion', plans: [] })
  return candidate
}

/** A trace is both a parameter snapshot and the plans that were live when it
 * was taken. It is deliberately append-only; rolling back writes a new trace. */
export function saveTrace({ reason = '手动保存', source = 'manual', context = {}, plans = [] } = {}) {
  const config = loadConfig()
  const profile = load()
  let traces = []
  try { traces = JSON.parse(readFileSync(TRACE_FILE, 'utf8')) } catch { traces = [] }
  const trace = {
    id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    at: new Date().toISOString(),
    reason,
    source,
    weights: { ...(config.strategies?.weights ?? {}) },
    tuning: { ...(config.strategies?.tuning ?? { stopMultiple: 1.35, targetMultiple: 2.1 }) },
    library: (profile.library ?? []).length,
    worldScore: context.worldScore ?? null,
    calendarScore: context.calendar?.score ?? null,
    linkageCorr: context.linkage?.sameDayCorr ?? null,
    pnl: context.pnl ?? null,
    equity: context.equity ?? null,
    session: context.session ?? null,
    flow: context.flow ?? null,
    news: Array.isArray(context.news) ? context.news.slice(0, 6) : [],
    plans: (Array.isArray(plans) ? plans : []).slice(0, 20),
  }
  traces.unshift(trace)
  traces = traces.slice(0, 40)
  mkdirSync(dirname(TRACE_FILE), { recursive: true })
  const tmp = `${TRACE_FILE}.tmp`
  writeFileSync(tmp, JSON.stringify(traces, null, 2))
  renameSync(tmp, TRACE_FILE)
  return trace
}

export function listTraces() {
  try { return JSON.parse(readFileSync(TRACE_FILE, 'utf8')) } catch { return [] }
}

export function rollbackTrace(id) {
  const traces = listTraces()
  const trace = traces.find(item => item.id === id)
  if (!trace) throw new Error('strategy trace not found')
  saveConfig({ strategies: { weights: trace.weights ?? {}, tuning: trace.tuning ?? {} } })
  saveTrace({ reason: `回退到 ${new Date(trace.at).toLocaleString('zh-CN', { hour12: false })}`, source: 'rollback', plans: trace.plans, context: {} })
  return trace
}

export function strategyProfile() { return load() }

/** The most profitable archived combination for the current regime, if any.
 * Matching is deliberately conservative: the archive only exists after a
 * combination made money over at least 20 closed trades. */
let matchCache = { at: 0, library: [] }
export function matchStrategy(regime) {
  if (Date.now() - matchCache.at > 5000) matchCache = { at: Date.now(), library: load().library ?? [] }
  const library = matchCache.library
  const candidates = library.filter(item => item.approved === true && Number(item.conditions?.regimes?.[regime] ?? 0) > 0)
  if (!candidates.length) return null
  const score = item => (Number(item.winRate ?? 0) / 100) * Math.max(1, Number(item.profitFactor ?? 1)) * Math.min(1, Number(item.sample ?? 0) / 30)
  return candidates.sort((a, b) => score(b) - score(a))[0]
}
