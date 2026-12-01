/**
 * US ↔ A-share linkage. Empirical when daily bars are reachable, otherwise a
 * small, clearly-labelled prior. No synthetic precision: every number carries
 * its sample size and source.
 */
import { loadDailyBars } from './sources.js'

const CACHE = { at: 0, value: null }
const mean = rows => rows.length ? rows.reduce((sum, v) => sum + v, 0) / rows.length : null
const pct = rows => rows.length ? Math.round((rows.filter(v => v > 0).length / rows.length) * 100) : null

function nextAfter(dates, date) {
  let lo = 0, hi = dates.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (dates[mid] <= date) lo = mid + 1; else hi = mid }
  return dates[lo] ?? null
}
function corr(a, b) {
  const n = Math.min(a.length, b.length)
  if (n < 10) return null
  const ma = mean(a.slice(0, n)), mb = mean(b.slice(0, n))
  let cov = 0, va = 0, vb = 0
  for (let i = 0; i < n; i++) { const da = a[i] - ma, db = b[i] - mb; cov += da * db; va += da * da; vb += db * db }
  return va && vb ? Number((cov / Math.sqrt(va * vb)).toFixed(2)) : null
}

function prior(reason) {
  // Documented, deliberately weak priors. They move risk at most ±10%.
  return {
    source: 'prior', confidence: 0.2, reason,
    sameDayCorr: 0.35, aUpToUsUp: 52, usDownToADown: 62, beta: 0.45,
    dollarRiskOff: null, samples: 0,
    text: '经验先验：美股大跌对 A 股的次日冲击通常大于 A 股大涨对美股的带动；美元走强时新兴市场与 A 股承压。样本尚未接入，仅作弱倾斜。',
  }
}

export async function linkageView(force = false) {
  if (!force && CACHE.value && Date.now() - CACHE.at < 3600_000) return CACHE.value
  try {
    const [us, cn] = await Promise.all([loadDailyBars('100.SPX', 220), loadDailyBars('1.000001', 220)])
    if (!us?.length || !cn?.length) throw new Error('daily bars unavailable')
    const usMap = new Map(us.map(row => [row.date, row.pct]))
    const cnMap = new Map(cn.map(row => [row.date, row.pct]))
    const usDates = [...usMap.keys()].sort()
    const cnDates = [...cnMap.keys()].sort()
    const both = [...usMap.keys()].filter(date => cnMap.has(date)).sort()
    const same = corr(both.map(date => cnMap.get(date)), both.map(date => usMap.get(date)))
    const aUp = []
    for (const date of cnDates) {
      if ((cnMap.get(date) ?? 0) < 0.8) continue
      const next = nextAfter(usDates, date)
      if (next && usMap.has(next)) aUp.push(usMap.get(next))
    }
    const usDown = []
    for (const date of usDates) {
      if ((usMap.get(date) ?? 0) > -0.8) continue
      const next = nextAfter(cnDates, date)
      if (next && cnMap.has(next)) usDown.push(cnMap.get(next))
    }
    const n = Math.min(both.length, 120)
    const beta = n > 10 ? Number((corr(both.map(d => cnMap.get(d)), both.map(d => usMap.get(d))) * (mean(both.map(d => Math.abs(cnMap.get(d)))) / (mean(both.map(d => Math.abs(usMap.get(d)))) || 1))).toFixed(2)) : null
    const value = {
      source: 'eastmoney-daily', confidence: Math.min(0.85, 0.35 + n / 200),
      sameDayCorr: same, aUpToUsUp: pct(aUp), usDownToADown: pct(usDown),
      aUpSamples: aUp.length, usDownSamples: usDown.length, beta,
      avgUsAfterAUp: mean(aUp) == null ? null : Number(mean(aUp).toFixed(2)),
      avgAAfterUsDown: mean(usDown) == null ? null : Number(mean(usDown).toFixed(2)),
      samples: n,
      text: `近 ${n} 个共同交易日：同日相关 ${same ?? '—'}；A 股单日涨超 0.8% 后，美股下一交易日上涨概率 ${pct(aUp) ?? '—'}%（${aUp.length} 次）；美股单日跌超 0.8% 后，A 股下一交易日下跌概率 ${pct(usDown) ?? '—'}%（${usDown.length} 次）。`,
    }
    CACHE.at = Date.now(); CACHE.value = value
    return value
  } catch (error) {
    const value = prior(String(error?.message ?? error))
    CACHE.at = Date.now(); CACHE.value = value
    return value
  }
}

export function linkageRisk(linkage, dollarPct = null) {
  if (!linkage) return 0
  let risk = 0
  if (linkage.sameDayCorr != null && linkage.sameDayCorr > 0.5) risk += 0.15
  if (dollarPct != null && dollarPct > 0.5) risk += 0.15
  if (dollarPct != null && dollarPct < -0.5) risk -= 0.1
  return Number(Math.max(-0.3, Math.min(0.3, risk)).toFixed(2))
}
