/**
 * 世界拨盘 → 运行台的可执行策略画像。
 *
 * 这里只做“可解释的倾斜”，不预测点位：
 * - 自动：世界分 / 政策 / 人物 / 笔记 → 方向、风险预算、入场阈值、策略权重；
 * - 人工：方向扰动、风险倍率、阈值偏移、单标的权重，随时覆盖自动值；
 * - 校准：剧本 Brier/命中率越低，自动影响越小；样本不足时只给弱影响。
 * 所有结果都有 rationale，运行台和全球页可以逐项解释“为什么这单更大/更小”。
 */
import { loadConfig, saveConfig } from '../config.js'
import { listScenarios, scenarioCalibration, scenarioDials } from './scenarios.js'
import { eventShockFor } from './event-shock.js'
import { listNotes } from '../notes.js'

const clamp = (value, min = -1, max = 1) => Math.max(min, Math.min(max, Number(value) || 0))
const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback)

export const DEFAULT_OVERRIDE = {
  enabled: false,
  direction: 0,
  riskScale: 1,
  thresholdDelta: 0,
  blockOpen: false,
  strategyWeights: {},
  symbolBias: {},
}

export function loadWorldOverride() {
  const raw = loadConfig()?.world_override ?? {}
  return {
    ...DEFAULT_OVERRIDE,
    ...raw,
    strategyWeights: { ...DEFAULT_OVERRIDE.strategyWeights, ...(raw.strategyWeights ?? {}) },
    symbolBias: { ...DEFAULT_OVERRIDE.symbolBias, ...(raw.symbolBias ?? {}) },
  }
}

export function saveWorldOverride(patch = {}) {
  const next = { ...loadWorldOverride(), ...patch }
  next.direction = clamp(next.direction)
  next.riskScale = Math.max(0.5, Math.min(1.5, num(next.riskScale, 1)))
  next.thresholdDelta = Math.max(-0.08, Math.min(0.08, num(next.thresholdDelta, 0)))
  next.strategyWeights = { ...next.strategyWeights, ...(patch.strategyWeights ?? {}) }
  next.symbolBias = { ...next.symbolBias, ...(patch.symbolBias ?? {}) }
  saveConfig({ world_override: next })
  return next
}

function noteDial() {
  try {
    const rows = listNotes({ limit: 60 }).notes ?? []
    const bull = rows.filter(note => (note.tags ?? []).some(tag => ['偏多', '看多', '做多', '多头'].includes(tag))).length
    const bear = rows.filter(note => (note.tags ?? []).some(tag => ['偏空', '看空', '做空', '空头'].includes(tag))).length
    const known = bull + bear
    return { value: known ? clamp((bull - bear) / known) : null, total: rows.length, bull, bear }
  } catch { return { value: null, total: 0, bull: 0, bear: 0 } }
}

export function buildStrategyProfile({ worldScore = null, dials = [], calibration = null, notes = null, override = null, eventShock = null } = {}) {
  const map = Object.fromEntries((dials ?? []).filter(item => item?.id).map(item => [item.id, item.value]))
  const note = notes ?? noteDial()
  const shock = eventShock ?? null
  const shockAgg = Math.max(-1, Math.min(1, Number(shock?.aggregate ?? 0) || 0))
  const known = [worldScore, map.risk, map.liquidity, map.policy, map.actors, note.value].filter(value => value != null)
  const autoScore = known.length ? clamp(known.reduce((sum, value) => sum + Number(value), 0) / known.length) : 0
  const sample = Number(calibration?.sample ?? 0)
  const accuracy = Number.isFinite(Number(calibration?.accuracy)) ? Number(calibration.accuracy) : null
  const reliability = sample >= 10 ? clamp(0.5 + 0.5 * (accuracy ?? 0.5), 0.25, 1) : 0.35
  const manual = override ?? loadWorldOverride()
  // 1.0.121: fresh event shock adds directly to the tactical tilt (not damped by
  // historical calibration reliability) so a new event changes both tracks now.
  const direction = clamp(autoScore * 0.6 * reliability + shockAgg * 0.35 + (manual.enabled ? clamp(manual.direction) * 0.8 : 0))
  const autoRisk = 1 + direction * 0.25
  const riskScale = Math.max(0.5, Math.min(1.5, autoRisk * (manual.enabled ? Math.max(0.5, Math.min(1.5, num(manual.riskScale, 1))) : 1)))
  const thresholdDelta = Math.max(-0.08, Math.min(0.08, -direction * 0.04 * reliability + (manual.enabled ? num(manual.thresholdDelta, 0) : 0)))
  const weights = {
    trend: Math.max(0.6, Math.min(1.4, 1 + direction * 0.10 + (manual.enabled ? num(manual.strategyWeights?.trend, 0) : 0))),
    reversion: Math.max(0.6, Math.min(1.4, 1 - direction * 0.08 + (manual.enabled ? num(manual.strategyWeights?.reversion, 0) : 0))),
    breakout: Math.max(0.6, Math.min(1.4, 1 + direction * 0.08 + (manual.enabled ? num(manual.strategyWeights?.breakout, 0) : 0))),
    event: Math.max(0.6, Math.min(1.4, 1 + Math.abs(direction) * 0.05 + (manual.enabled ? num(manual.strategyWeights?.event, 0) : 0))),
  }
  const symbolBias = {}
  for (const scenario of listScenarios()) {
    // Settled scenarios (hit/miss/flat) are history for calibration/Brain; only
    // still-open hypotheses tilt new entries' symbol bias.
    if (!scenario.confirmed || scenario.outcome) continue
    const sign = scenario.impact === 'bullish' ? 1 : scenario.impact === 'bearish' ? -1 : 0
    if (!sign) continue
    for (const asset of scenario.assets ?? []) {
      const raw = String(asset).toUpperCase().replace(/[^A-Z0-9]/g, '')
      if (!raw) continue
      const key = raw.endsWith('USDT') ? raw : `${raw}USDT`
      symbolBias[key] = Math.max(0.8, Math.min(1.2, (symbolBias[key] ?? 1) * (1 + sign * 0.12 * clamp(scenario.probability ?? 0.5, 0, 1) * reliability)))
    }
  }
  for (const [key, value] of Object.entries(manual.symbolBias ?? {})) {
    if (!manual.enabled) continue
    symbolBias[String(key).toUpperCase()] = Math.max(0.5, Math.min(1.5, num(value, 1)))
  }
  // Event shock per asset: both the classic engine and the YuanShi model get
  // this through sizing.bias + riskScale/threshold/weights in the next tick.
  for (const [key, row] of Object.entries(shock?.keys ?? {})) {
    const score = Math.max(-1, Math.min(1, Number(row?.score ?? 0) || 0))
    if (Math.abs(score) < 0.02) continue
    symbolBias[key] = Math.max(0.55, Math.min(1.6, (symbolBias[key] ?? 1) * (1 + score * 0.28)))
  }
  const mode = manual.enabled ? 'manual' : 'auto'
  const rationale = [
    `世界/拨盘合成 ${autoScore.toFixed(2)}；校准可靠度 ${reliability.toFixed(2)}（样本 ${sample}）`,
    `方向倾斜 ${direction.toFixed(2)}；风险预算 ×${riskScale.toFixed(2)}；入场阈值 ${(0.24 + thresholdDelta).toFixed(3)}`,
    `策略权重 趋势 ${weights.trend.toFixed(2)} / 回归 ${weights.reversion.toFixed(2)} / 突破 ${weights.breakout.toFixed(2)} / 事件 ${weights.event.toFixed(2)}`,
    shock ? `事件冲击 ${shockAgg.toFixed(2)}（${shock.activeScenarios ?? 0} 条未结算事件；${shock.activeKeys?.length ?? 0} 个标的）→ 风险 ×${(1 + shockAgg * 0.25).toFixed(2)} / 标的 bias 见 eventShock` : null,
    manual.enabled ? `人工扰动开启：方向 ${manual.direction}、风险 ×${manual.riskScale}、阈值 ${manual.thresholdDelta}` : '人工扰动关闭：完全按自动画像运行',
  ].filter(Boolean)
  return {
    mode,
    autoScore,
    direction,
    riskScale,
    thresholdDelta,
    threshold: Number((0.24 + thresholdDelta).toFixed(3)),
    blockOpen: Boolean(manual.enabled && manual.blockOpen) || (worldScore != null && worldScore < -0.6),
    weights,
    symbolBias,
    reliability,
    sample,
    accuracy,
    override: manual,
    rationale,
    eventShock: shock ? { at: shock.at, aggregate: shockAgg, activeScenarios: shock.activeScenarios ?? 0, keys: shock.keys ?? {} } : null,
    note,
    at: Date.now(),
  }
}

/** 引擎 tick 用：不依赖网络，只读已确认剧本/笔记/人工设置。 */
export function strategyProfileFromState() {
  const svc = scenarioDials(listScenarios())
  const notes = noteDial()
  const eventShock = eventShockFor()
  return buildStrategyProfile({
    worldScore: null,
    dials: [
      { id: 'policy', value: svc.policy },
      { id: 'actors', value: svc.actors },
      { id: 'notes', value: notes.value },
    ],
    calibration: scenarioCalibration(),
    eventShock,
    notes,
    override: loadWorldOverride(),
  })
}
