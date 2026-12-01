/**
 * Turn closed training trades into small, bounded changes to strategy weights
 * and the stop/target envelope; archive combinations that actually made money.
 *
 * Rules:
 * - never change a parameter on fewer than 5 attributed trades;
 * - one step per training tick, bounded to ±8%;
 * - stop/target only move after 20 closed trades;
 * - every accepted change is written to strategy-profiles.json with context.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { loadConfig, saveConfig } from '../config.js'

const FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'strategy-profiles.json')
const clamp = (v, min, max) => Math.max(min, Math.min(max, Number(v) || 0))
const num = (v, d = 0) => Number.isFinite(Number(v)) ? Number(v) : d

function load() {
  try { return JSON.parse(readFileSync(FILE, 'utf8')) } catch { return { weights: {}, tuning: { stopMultiple: 1.35, targetMultiple: 2.1 }, library: [], updatedAt: null } }
}
function save(state) {
  mkdirSync(dirname(FILE), { recursive: true })
  state.library = (state.library ?? []).slice(-50)
  writeFileSync(FILE, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2))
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
  const weights = { ...(config.strategies?.weights ?? {}) }
  const changes = []
  for (const [id, group] of groups) {
    if (group.length < 5) continue
    const stats = statsOf(group)
    const avg = stats.pnl / stats.n
    // Scale the nudge by sample confidence and average PnL, capped at 8%.
    const confidence = Math.min(1, group.length / 20)
    const raw = clamp(avg > 0 ? 0.05 : -0.05, -0.08, 0.08) * confidence
    if (!raw) continue
    const before = num(weights[id], 1)
    const after = Number(clamp(before * (1 + raw), 0.6, 1.6).toFixed(3))
    if (after !== before) { weights[id] = after; changes.push({ id, before, after, ...stats }) }
  }

  const total = statsOf(rows)
  const tuning = { ...(config.strategies?.tuning ?? { stopMultiple: 1.35, targetMultiple: 2.1 }) }
  if (rows.length >= 20) {
    // Wider stops when losses dominate; wider targets when payoff is good.
    const lossRate = 1 - (total.winRate ?? 50) / 100
    const pf = total.profitFactor ?? 1
    tuning.stopMultiple = Number(clamp(num(tuning.stopMultiple, 1.35) + (lossRate - 0.45) * 0.15, 0.9, 2.2).toFixed(2))
    tuning.targetMultiple = Number(clamp(num(tuning.targetMultiple, 2.1) + ((total.winRate ?? 50) - 50) / 100 * 0.3 + (pf - 1) * 0.08, 1.2, 4).toFixed(2))
  }

  if (changes.length) saveConfig({ strategies: { weights, tuning } })
  const state = load()
  state.weights = weights
  state.tuning = tuning
  state.stats = total
  if (total.n >= 20 && total.pnl > 0) {
    const date = new Date().toISOString().slice(0, 10)
    const regimeCounts = {}
    for (const row of rows) regimeCounts[row.regime ?? 'unknown'] = (regimeCounts[row.regime ?? 'unknown'] ?? 0) + 1
    const id = `sp_${date}_${Object.keys(regimeCounts)[0] ?? 'mixed'}`
    if (!state.library.some(item => item.id === id)) {
      state.library.unshift({
        id, createdAt: new Date().toISOString(), name: `训练验证组合 ${date}`,
        weights: { ...weights }, tuning: { ...tuning }, stats: total,
        sample: total.n, winRate: total.winRate, profitFactor: total.profitFactor,
        conditions: { regimes: regimeCounts, calendar: context.calendar?.score ?? null, linkageCorr: context.linkage?.sameDayCorr ?? null, dollarRisk: context.dollarRisk ?? null },
        summary: `训练 ${total.n} 笔，净盈亏 ${total.pnl.toFixed(0)}，胜率 ${total.winRate ?? '—'}%，盈亏比 ${total.profitFactor ?? '—'}；止损 ${tuning.stopMultiple}×ATR，止盈 ${tuning.targetMultiple}×ATR。`,
      })
    }
  }
  return save(state)
}

export function strategyProfile() { return load() }
