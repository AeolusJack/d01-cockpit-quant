/**
 * 1.0.121 event shock: recent, still-open world scenarios are not just a static
 * world dial — they are an immediate directional/risk shock for the assets they
 * mention. Both the classic engine and the YuanShi model consume the same
 * profile (riskScale / threshold / weights / symbolBias), so a fresh event
 * changes their decisions on the next tick. Model raw forecasts are never
 * rewritten (no fake model evidence); the model's risk budget + per-symbol bias
 * + event strategy weight change, and next training absorbs the event features.
 */
import { listScenarios } from './scenarios.js'

const HOUR = 3600000
const HALF_LIFE_H = 8
const MAX_AGE_H = 48

export function eventShockFor({ scenarios = null, now = Date.now(), halfLifeHours = HALF_LIFE_H, maxAgeHours = MAX_AGE_H } = {}) {
  const rows = Array.isArray(scenarios) ? scenarios : listScenarios()
  const keys = {}
  let activeScenarios = 0
  for (const item of rows) {
    if (!item || !item.confirmed || item.outcome) continue
    const sign = item.impact === 'bullish' ? 1 : item.impact === 'bearish' ? -1 : 0
    if (!sign) continue
    const created = Number(item.createdAt ?? Date.parse(item.updatedAt ?? '') ?? 0) || 0
    if (!created) continue
    const ageH = Math.max(0, (now - created) / HOUR)
    if (ageH > maxAgeHours) continue
    const recency = Math.pow(0.5, ageH / Math.max(1, halfLifeHours))
    const probability = Math.max(0, Math.min(1, Number(item.probability ?? 0.5)))
    const strength = Math.max(0, probability * 2 - 1) * recency
    if (strength <= 0.01) continue
    activeScenarios += 1
    for (const raw of item.assets ?? []) {
      const asset = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
      if (!asset) continue
      const key = asset.endsWith('USDT') ? asset : `${asset}USDT`
      const row = keys[key] ?? (keys[key] = { key, score: 0, strength: 0, reasons: [], longDrivers: [], shortDrivers: [] })
      const signed = sign * strength
      row.score += signed
      row.strength += strength
      row.reasons.push({ id: item.id, actor: item.actor, action: item.action, impact: item.impact, probability, ageH: Number(ageH.toFixed(2)), weight: Number(signed.toFixed(4)), horizon: item.horizon })
      if (sign > 0) row.longDrivers.push(item.id)
      else row.shortDrivers.push(item.id)
    }
  }
  let sum = 0; let n = 0
  const out = {}
  for (const row of Object.values(keys)) {
    const score = Math.max(-1, Math.min(1, row.score))
    row.score = Number(score.toFixed(4))
    row.strength = Number(Math.min(1, row.strength).toFixed(4))
    row.direction = score > 0.15 ? 'long' : score < -0.15 ? 'short' : 'flat'
    row.reasons = row.reasons.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)).slice(0, 4)
    out[row.key] = row
    sum += score; n += 1
  }
  return {
    at: now,
    halfLifeHours,
    maxAgeHours,
    activeScenarios,
    aggregate: n ? Number(Math.max(-1, Math.min(1, sum / n)).toFixed(4)) : 0,
    keys: out,
    activeKeys: Object.keys(out),
    note: '事件冲击=未结算、48h 内、概率>50% 的已确认世界剧本按影响标的聚合（8h 半衰）；影响风险预算/阈值/策略权重/标的 bias。不改写元始模型原始预测；模型与经典共用同一冲击后的风险画像。',
  }
}

/** Compact summary for snapshots/UI (avoid storing every driver). */
export function eventShockSummary(shock) {
  if (!shock) return null
  const keys = shock.keys ?? {}
  const longs = Object.values(keys).filter(k => k.direction === 'long').sort((a, b) => b.score - a.score).slice(0, 6)
  const shorts = Object.values(keys).filter(k => k.direction === 'short').sort((a, b) => a.score - b.score).slice(0, 6)
  return {
    at: shock.at, aggregate: shock.aggregate, activeScenarios: shock.activeScenarios,
    longKeys: longs.map(k => ({ key: k.key, score: k.score })), shortKeys: shorts.map(k => ({ key: k.key, score: k.score })),
    note: shock.note,
  }
}
