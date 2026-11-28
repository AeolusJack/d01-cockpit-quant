/**
 * Defaults fitted to the operator's own history.
 *
 * A fixed "3% target / 2% stop / 24h / 40 trades" is somebody else's habit. If
 * the last ten runs mostly ended in two hours or never got past 12 trades, the
 * start form should say so instead of repeating a number nobody uses.
 *
 * We only *suggest*: the numbers are medians of archived runs, and applying them
 * is one explicit click. Nothing here changes a live run.
 */

import { listSessions } from './archive.js'

const MIN_RUNS = 3

function median(values) {
  const list = values.filter(value => Number.isFinite(value)).sort((a, b) => a - b)
  if (!list.length) return null
  const mid = Math.floor(list.length / 2)
  return list.length % 2 ? list[mid] : Number(((list[mid - 1] + list[mid]) / 2).toFixed(2))
}

function round(value, step) {
  if (!Number.isFinite(value)) return null
  return Number((Math.round(value / step) * step).toFixed(2))
}

function clamp(value, low, high) {
  if (!Number.isFinite(value)) return null
  return Number(Math.min(high, Math.max(low, value)).toFixed(2))
}

/** Read archived runs and return suggested start-form numbers + the sample size. */
export function historyDefaults({ limit = 30 } = {}) {
  const all = listSessions(limit).filter(row => row && row.goals)
  // 极端模式与手工试跑会把目标写成 20%/400 笔/100%，用它们推「平常默认值」等于自欺。
  const sane = row =>
    Number(row.goals.profitPct) <= 12 &&
    Number(row.goals.maxTrades) <= 200 &&
    Number(row.goals.hours) <= 48
  const rows = all.filter(sane)
  const plannedProfit = median(rows.map(row => Number(row.goals.profitPct)))
  const plannedLoss = median(rows.map(row => Number(row.goals.lossPct)))
  const plannedHours = median(rows.map(row => Number(row.goals.hours)))
  const plannedTrades = median(rows.map(row => Number(row.goals.maxTrades)))
  // 实际结束用时与真实平仓笔数：比「计划」更能说明这位操作者的耐心。
  const actualHours = median(rows.map(row => (Number(row.stoppedAt) - Number(row.startedAt)) / 3600000))
  const actualTrades = median(rows.map(row => Number(row.trades)))
  const enough = rows.length >= MIN_RUNS
  return {
    runs: rows.length,
    totalRuns: all.length,
    skipped: all.length - rows.length,
    enough,
    // 样本不足就明确给 null，不要用一个「看起来很像默认值」的数字冒充实测。
    suggested: enough
      ? {
          profitPct: clamp(plannedProfit, 1, 12),
          lossPct: clamp(plannedLoss, 0.5, 8),
          hours: clamp(plannedHours ?? actualHours, 4, 48),
          maxTrades: clamp(plannedTrades ?? actualTrades, 4, 200),
        }
      : { profitPct: null, lossPct: null, hours: null, maxTrades: null },
    observed: {
      plannedProfit,
      plannedLoss,
      plannedHours,
      plannedTrades,
      actualHours: actualHours == null ? null : Number(actualHours.toFixed(2)),
      actualTrades,
      stopReasons: all.reduce((acc, row) => {
        const key = String(row.stopReason ?? 'unknown')
        acc[key] = (acc[key] ?? 0) + 1
        return acc
      }, {}),
    },
  }
}
