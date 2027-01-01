/**
 * Classic (trend/classic net) + YUANSHI-ONE model ensemble arbitration.
 *
 * Old behaviour: model_primary conflicted with the trend-aligned classic leg →
 * conflictAction flat / modelPrimaryFallback flat → both layers opposing often
 * produced "no trade" (or trendAlign simply wiped the model). New behaviour:
 *
 *   - one active leg only → follow it (don't let an absent view veto it);
 *   - both agree → weighted average strength, modest size boost;
 *   - both opposite → compare the WEIGHTED net:
 *         net = (wc*classicStrength − wm*modelStrength) / (wc+wm)
 *         avg = |net|
 *     · avg ≥ minAvgScore → follow the weighted winner, size × conflictSizeMult
 *       (reduced but NOT flat) — "one weight higher, one lower, look at total/
 *       average weight";
 *     · avg below threshold but one leg is clearly strong (≥0.5) → follow that
 *       strong leg with a smaller probe size (still not a blank "摆烂");
 *     · only when both legs are weak AND weighted avg < threshold → flat.
 *   - weights are adaptive (classicWeight/modelWeight persisted by
 *     scripts/self-evolve.mjs), bounded 0.35–0.65 and mean-reverting to 0.5 so
 *     neither side can dominate forever; default classic 0.60 / model 0.40.
 *
 * This module is pure/deterministic (easy to unit test); engine.js reads the
 * adaptive weights from state/self-evolve.json for each tick.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const DEFAULT_WEIGHTS = Object.freeze({ classicWeight: 0.60, modelWeight: 0.40 })
export const ENSEMBLE_DEFAULTS = Object.freeze({
  enabled: true, classicWeight: 0.60, modelWeight: 0.40, minWeight: 0.35, maxWeight: 0.65,
  minAvgScore: 0.08, conflictSizeMult: 0.55, agreeBoost: 1.05, strongLegThreshold: 0.5, modelOnlySizeMult: 0.85,
})

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Number(v) : 0))

export function normalizeWeights(input = {}) {
  const minW = clamp(input.minWeight ?? ENSEMBLE_DEFAULTS.minWeight, 0.2, 0.5)
  const maxW = clamp(input.maxWeight ?? ENSEMBLE_DEFAULTS.maxWeight, Math.max(minW, 0.5), 0.8)
  let wc = Number(input.classicWeight ?? DEFAULT_WEIGHTS.classicWeight)
  let wm = Number(input.modelWeight ?? DEFAULT_WEIGHTS.modelWeight)
  if (!Number.isFinite(wc) && !Number.isFinite(wm)) { wc = DEFAULT_WEIGHTS.classicWeight; wm = DEFAULT_WEIGHTS.modelWeight }
  if (!Number.isFinite(wc)) wc = 1 - clamp(wm, minW, maxW)
  if (!Number.isFinite(wm)) wm = 1 - clamp(wc, minW, maxW)
  const total = wc + wm
  wc = total > 0 ? wc / total : DEFAULT_WEIGHTS.classicWeight
  wm = total > 0 ? wm / total : DEFAULT_WEIGHTS.modelWeight
  wc = clamp(wc, minW, maxW)
  wm = clamp(wm, minW, maxW)
  const t2 = wc + wm
  return { classicWeight: Number((wc / t2).toFixed(4)), modelWeight: Number((wm / t2).toFixed(4)) }
}

/** Read adaptive weights written by the self-evolution meta controller. */
export function loadEnsembleWeights(stateDir = process.env.D01_STATE_DIR || join(homedir(), '.dsh', 'd01-quant', 'state')) {
  try {
    const j = JSON.parse(readFileSync(join(stateDir, 'self-evolve.json'), 'utf8'))
    return { ...normalizeWeights({ ...DEFAULT_WEIGHTS, ...(j?.weights || {}) }), updatedAt: j?.weights?.updatedAt ?? j?.weightsUpdatedAt ?? null, source: 'self-evolve.json' }
  } catch { return { ...DEFAULT_WEIGHTS, updatedAt: null, source: 'default' } }
}

/**
 * @param {{classic?: {direction?: string|null, conviction?: number, classicNet?: number}|null,
 *          model?: {direction?: string|null, conviction?: number, confidence?: number}|null,
 *          weights?: object, config?: object}} input
 */
export function resolveEnsemble({ classic = null, model = null, weights = {}, config = {} } = {}) {
  const cfg = { ...ENSEMBLE_DEFAULTS, ...config }
  const w = normalizeWeights({ ...cfg, ...weights })
  const wc = w.classicWeight
  const wm = w.modelWeight
  const classicDir = classic && ['long', 'short'].includes(classic.direction) ? classic.direction : null
  const classicStrength = classicDir ? clamp(classic.conviction ?? Math.abs(Number(classic.classicNet) || 0), 0, 1) : 0
  const modelDir = model && ['long', 'short'].includes(model.direction) ? model.direction : null
  const modelStrength = modelDir ? clamp(model.conviction ?? 0.5, 0, 1) : 0
  const base = { weights: w, classicDir, classicStrength, modelDir, modelStrength, minAvgScore: cfg.minAvgScore, conflictSizeMult: cfg.conflictSizeMult }
  if (!classicDir && !modelDir) return { ...base, direction: null, conviction: 0, sizeMult: 1, conflict: false, agree: false, avgWeighted: 0, netWeighted: 0, reason: '经典与模型都无有效方向 → 观望' }
  if (classicDir && !modelDir) {
    return { ...base, direction: classicDir, conviction: clamp(classicStrength, 0.25, 1), sizeMult: 1, conflict: false, agree: false, avgWeighted: classicStrength, netWeighted: classicStrength, reason: `仅经典/趋势层有方向 ${classicDir}（强度 ${classicStrength.toFixed(2)}）；模型无有效高置信观点 → 经典侧执行，不被缺席模型拖死` }
  }
  if (!classicDir && modelDir) {
    return { ...base, direction: modelDir, conviction: clamp(modelStrength, 0.25, 1), sizeMult: clamp(cfg.modelOnlySizeMult ?? 0.85, 0.3, 1), conflict: false, agree: false, avgWeighted: modelStrength, netWeighted: modelStrength, reason: `仅元始模型有有效方向 ${modelDir}（强度 ${modelStrength.toFixed(2)}）；经典/趋势层无观点 → 模型侧小一号执行（×${Number(cfg.modelOnlySizeMult ?? 0.85).toFixed(2)}）` }
  }
  const signC = classicDir === 'long' ? 1 : -1
  const signM = modelDir === 'long' ? 1 : -1
  if (signC === signM) {
    const avg = (wc * classicStrength + wm * modelStrength) / (wc + wm)
    return { ...base, direction: classicDir, conviction: clamp(avg, 0.25, 1), sizeMult: clamp(cfg.agreeBoost ?? 1.05, 1, 1.15), conflict: false, agree: true, avgWeighted: avg, netWeighted: avg, reason: `经典与模型同向 ${classicDir}：加权平均强度 ${(avg).toFixed(3)}（经典 ${classicStrength.toFixed(2)}×${wc} + 模型 ${modelStrength.toFixed(2)}×${wm}）→ 同向合并、仓位略升` }
  }
  // Opposite directions: weighted net; do NOT default to flat.
  const net = (wc * classicStrength - wm * modelStrength) / (wc + wm) // signed: + = classic wins, - = model wins
  const avg = Math.abs(net)
  const winner = net >= 0 ? classicDir : modelDir
  const winnerStrength = net >= 0 ? classicStrength : modelStrength
  const loserStrength = net >= 0 ? modelStrength : classicStrength
  const legText = `经典${classicDir} ${classicStrength.toFixed(2)}×${wc}=${(wc * classicStrength).toFixed(3)} vs 模型${modelDir} ${modelStrength.toFixed(2)}×${wm}=${(wm * modelStrength).toFixed(3)}`
  if (avg >= Number(cfg.minAvgScore)) {
    return { ...base, direction: winner, conviction: clamp(0.25 + 0.5 * avg, 0.25, 1), sizeMult: clamp(cfg.conflictSizeMult, 0.1, 1), conflict: true, agree: false, avgWeighted: avg, netWeighted: net, winner, reason: `经典与模型相反：${legText}；加权净 ${net >= 0 ? '+' : ''}${net.toFixed(3)} / 平均 ${avg.toFixed(3)} ≥ 阈值 ${cfg.minAvgScore} → 跟加权胜方 ${winner}，仓位×${Number(cfg.conflictSizeMult).toFixed(2)}（按加权胜方缩仓执行）` }
  }
  if (Math.max(classicStrength, modelStrength) >= Number(cfg.strongLegThreshold ?? 0.5)) {
    const strongDir = classicStrength >= modelStrength ? classicDir : modelDir
    return { ...base, direction: strongDir, conviction: clamp(Math.max(0.25, Math.max(classicStrength, modelStrength) * 0.6), 0.25, 1), sizeMult: clamp(Number(cfg.conflictSizeMult) * 0.6, 0.1, 1), conflict: true, agree: false, avgWeighted: avg, netWeighted: net, winner: strongDir, reason: `经典与模型相反且加权接近（${legText}；平均 ${avg.toFixed(3)} < ${cfg.minAvgScore}），但 ${strongDir} 侧明显更强（${Math.max(classicStrength, modelStrength).toFixed(2)}≥${cfg.strongLegThreshold ?? 0.5}）→ 跟强侧 ${strongDir} 小仓试探（×${(Number(cfg.conflictSizeMult) * 0.6).toFixed(2)}），不直接观望` }
  }
  return { ...base, direction: null, conviction: 0, sizeMult: 1, conflict: true, agree: false, avgWeighted: avg, netWeighted: net, reason: `经典与模型相反且双方都弱/加权打平（${legText}；平均 ${avg.toFixed(3)} < ${cfg.minAvgScore}，最强仅 ${Math.max(classicStrength, modelStrength).toFixed(2)}）→ 真正无优势，观望` }
}

export default { resolveEnsemble, normalizeWeights, loadEnsembleWeights, DEFAULT_WEIGHTS, ENSEMBLE_DEFAULTS }
