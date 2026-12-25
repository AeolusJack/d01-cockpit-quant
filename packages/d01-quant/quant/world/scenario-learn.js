/**
 * 1.0.121 automatic world-scenario settlement + historical comparison.
 *
 * Human labels (hit/miss/flat) remain supported, but the system now also
 * evaluates confirmed scenarios itself:
 *  - horizon window: 1-3m → 24h, 6-12m → 7d, 1y+ → 30d after creation;
 *  - compare the affected assets' price at creation (saved baseline, or the
 *    nearest decision price in memory around creation) with the current price;
 *  - bullish impact: +threshold → hit, -threshold → miss, inside → flat;
 *    bearish inverted; neutral → flat (no directional hypothesis);
 *  - outcomes are stamped by:'auto', method:'price_followthrough' with
 *    assetReturns/avgReturnPct/windowHours/thresholdPct for audit.
 * Settled outcomes feed scenarioCalibration + historical predictions for new
 * scenarios (which assets historically benefit / suffer under similar impact).
 */
import { listScenarios, recordScenarioOutcome } from './scenarios.js'
import { memoryDb } from '../memory/store.js'

export const SCENARIO_EVAL_HOURS = { '1-3m': 24, '6-12m': 168, '1y+': 720 }
export const SCENARIO_EVAL_THRESHOLD = { '1-3m': 0.5, '6-12m': 2.0, '1y+': 5.0 }
const HOUR = 3600000
const assetKey = asset => {
  const a = String(asset ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (!a) return null
  return a.endsWith('USDT') ? a : `${a}USDT`
}
function priceFromPayload(text) {
  try { const p = JSON.parse(text || '{}'); const n = Number(p?.price ?? p?.markPrice ?? p?.close); return Number.isFinite(n) && n > 0 ? n : null } catch { return null }
}
export function memoryPriceAt(db, key, ts, toleranceMs = 24 * HOUR) {
  try {
    const rows = db.prepare("SELECT occurred_at, payload FROM memory_events WHERE type='decision' AND instrument=? AND occurred_at BETWEEN ? AND ? ORDER BY ABS(occurred_at - ?) ASC LIMIT 8").all(key, ts - toleranceMs, ts + toleranceMs, ts)
    for (const row of rows) { const price = priceFromPayload(row.payload); if (price != null) return { price, at: Number(row.occurred_at) } }
  } catch { /* memory optional */ }
  return null
}
export function memoryLatestPrice(db, key) {
  try {
    const row = db.prepare("SELECT occurred_at, payload FROM memory_events WHERE type='decision' AND instrument=? ORDER BY occurred_at DESC LIMIT 1").get(key)
    if (row) { const price = priceFromPayload(row.payload); if (price != null) return { price, at: Number(row.occurred_at) } }
  } catch { /* best effort */ }
  return null
}

/**
 * @param {object} opts
 * @param {number} opts.now
 * @param {(key:string, ts:number)=>({price:number, at:number}|null)} [opts.priceAt]
 * @param {(key:string)=>({price:number}|null)} [opts.priceNow]
 * @param {Array<{key:string, price:number}>} [opts.instruments] current marks (lastGood snapshot)
 */
export function autoSettleScenarios({ now = Date.now(), priceAt = null, priceNow = null, instruments = null, force = false } = {}) {
  const db = memoryDb()
  const list = listScenarios()
  const marks = new Map((instruments ?? []).map(i => [String(i.key), Number(i.price)]))
  const getNow = key => {
    if (priceNow) { const v = priceNow(key); if (v && Number(v.price) > 0) return Number(v.price) }
    const m = marks.get(key); if (Number.isFinite(m) && m > 0) return m
    return memoryLatestPrice(db, key)?.price ?? null
  }
  const getAt = (item, key, ts) => {
    if (item.baseline?.prices?.[key] != null && Number(item.baseline.prices[key]) > 0) return { price: Number(item.baseline.prices[key]), at: Number(item.baseline.at ?? ts) }
    return (priceAt ? priceAt(key, ts) : memoryPriceAt(db, key, ts)) ?? null
  }
  const result = { evaluated: 0, hit: 0, miss: 0, flat: 0, skipped: 0, samples: [], now }
  for (const item of list) {
    if (!item?.confirmed || item.outcome) continue
    const horizon = String(item.horizon ?? '1-3m')
    const evalH = SCENARIO_EVAL_HOURS[horizon] ?? 24
    const created = Number(item.createdAt ?? Date.parse(item.updatedAt ?? '') ?? 0) || 0
    if (!created) { result.skipped += 1; continue }
    const ageH = (now - created) / HOUR
    if (!force && ageH < evalH) continue
    const threshold = SCENARIO_EVAL_THRESHOLD[horizon] ?? 0.5
    const assetReturns = {}
    let sum = 0; let n = 0
    for (const raw of item.assets ?? []) {
      const key = assetKey(raw)
      if (!key) continue
      const at = getAt(item, key, created)
      const nowPrice = getNow(key)
      if (!at || at.price <= 0 || !nowPrice || nowPrice <= 0) continue
      const ret = Number((((nowPrice / at.price) - 1) * 100).toFixed(3))
      assetReturns[key] = ret
      sum += ret; n += 1
    }
    if (!n) { result.skipped += 1; continue }
    const avgReturnPct = Number((sum / n).toFixed(3))
    let verdict = 'flat'
    const impact = String(item.impact ?? 'neutral')
    if (impact === 'bullish') verdict = avgReturnPct >= threshold ? 'hit' : avgReturnPct <= -threshold ? 'miss' : 'flat'
    else if (impact === 'bearish') verdict = avgReturnPct <= -threshold ? 'hit' : avgReturnPct >= threshold ? 'miss' : 'flat'
    // neutral impact = no directional hypothesis → flat/无效 (not scored)
    try {
      recordScenarioOutcome(item.id, verdict, {
        by: 'auto', method: 'price_followthrough', evaluatedAt: now, windowHours: evalH,
        thresholdPct: threshold, avgReturnPct, assetReturns, assetCount: n,
        baselineAt: created, note: `自动结算：${horizon} 窗口 ${evalH}h，均值 ${avgReturnPct}% vs 阈值 ±${threshold}%（${impact}）`,
      })
      result.evaluated += 1; result[verdict] += 1
      result.samples.push({ id: item.id, actor: item.actor, action: item.action, impact, horizon, result: verdict, avgReturnPct, n })
    } catch { result.skipped += 1 }
  }
  return result
}

/** System-wide event shock summary used by the world brain / UI. */
export function scenarioLearningSnapshot({ now = Date.now() } = {}) {
  const list = listScenarios()
  const settled = list.filter(i => i.outcome)
  const auto = settled.filter(i => i.outcome.by === 'auto')
  const counts = { hit: 0, miss: 0, flat: 0 }
  for (const i of settled) if (counts[i.outcome.result] != null) counts[i.outcome.result] += 1
  const ready = list.filter(i => i.confirmed && !i.outcome)
  const pending = ready.filter(i => {
    const h = SCENARIO_EVAL_HOURS[String(i.horizon ?? '1-3m')] ?? 24
    return (now - (Number(i.createdAt ?? Date.parse(i.updatedAt ?? '') ?? 0) || now)) / HOUR >= h
  }).length
  return { total: list.length, confirmed: list.filter(i => i.confirmed).length, settled: settled.length, autoSettled: auto.length, counts, pendingDue: pending }
}
