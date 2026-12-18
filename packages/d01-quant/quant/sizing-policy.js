/**
 * Capital / liquidity / track-record policy inputs for sizeEntry's position dial.
 * Pure-ish: reads the fullmarket universe (for 24h USD liquidity) and aggregates
 * completed round trips per symbol (risk partials excluded — they are not wins/losses).
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function universeCandidates() {
  const env = process.env.D01_FULLMARKET_LIVE_DIR
  const out = []
  if (env) out.push(join(env, 'universe.json'))
  out.push('C:\\deepseek-harness\\fullmarket-live-data\\universe.json')
  out.push('C:\\deepseek-harness\\fullmarket-data\\universe.json')
  out.push(join(homedir(), 'fullmarket-live-data', 'universe.json'))
  out.push(join(homedir(), '.dsh', 'fullmarket-live-data', 'universe.json'))
  return out
}

/** key -> { liquidityUsd, volume24hUsd }: universe.json's 24h USD volume. */
export function loadLiquidityMap() {
  for (const file of universeCandidates()) {
    try {
      if (!existsSync(file)) continue
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      const rows = Array.isArray(raw?.universe) ? raw.universe : (Array.isArray(raw?.symbols) ? raw.symbols : [])
      const map = {}
      for (const row of rows) {
        const key = String(row?.key ?? row?.symbol ?? '').toUpperCase()
        const usd = Number(row?.volume24hUsd ?? row?.turnover24hUsd ?? row?.quoteVolume24h ?? NaN)
        if (key && Number.isFinite(usd) && usd > 0) map[key] = usd
      }
      if (Object.keys(map).length) return map
    } catch { /* try next */ }
  }
  return {}
}

/** Aggregate completed round trips per symbol; risk partial closes are excluded. */
export function performanceFromTrades(trades = []) {
  const map = {}
  for (const trade of Array.isArray(trades) ? trades : []) {
    const reason = String(trade?.reason ?? '')
    if (reason === 'risk-derisk' || reason === 'risk-lock') continue
    const key = String(trade?.key ?? '').toUpperCase()
    if (!key) continue
    const row = map[key] ?? { n: 0, wins: 0, pnl: 0 }
    row.n += 1
    if (Number(trade?.pnl) > 0) row.wins += 1
    row.pnl += Number(trade?.pnl) || 0
    map[key] = row
  }
  const out = {}
  for (const [key, row] of Object.entries(map)) out[key] = { ...row, winRate: row.n ? row.wins / row.n : null }
  return out
}

/** Attach policy mode + liquidity + track record to the sizing object the engine builds. */
export function applySizingPolicy(sizing, { config = {}, trades = [] } = {}) {
  const cfg = config?.sizing ?? {}
  sizing.positionMode = cfg.positionMode === 'manual' ? 'manual' : 'auto'
  sizing.singlePositionPct = Number(cfg.singlePositionPct) > 0 ? Number(cfg.singlePositionPct) : 0.15
  sizing.minPositionPct = Number.isFinite(Number(cfg.minPositionPct)) ? Number(cfg.minPositionPct) : 0.05
  sizing.maxPositionPct = Number.isFinite(Number(cfg.maxPositionPct)) ? Number(cfg.maxPositionPct) : 0.30
  sizing.maxVolumeParticipationPct = Number.isFinite(Number(cfg.maxVolumeParticipationPct)) ? Number(cfg.maxVolumeParticipationPct) : 0.0005
  // Risk/portfolio dials shared with the control center (all hot-reloaded each tick).
  sizing.maxPositions = Math.max(1, Math.min(20, Math.round(Number(config?.risk?.maxPositions ?? 6) || 6)))
  sizing.maxLeverage = Math.max(1, Math.min(5, Number(cfg.maxLeverage ?? 1.5) || 1.5))
  sizing.limits = { ...(sizing.limits ?? {}), maxPositions: sizing.maxPositions }
  sizing.profitLock = {
    enabled: cfg.profitLockEnabled !== false && cfg.profitLockEnabled !== 'off',
    triggerPct: Math.max(1, Math.min(300, Number(cfg.profitLockTriggerPct ?? 20) || 20)),
    ratioPct: Math.max(1, Math.min(100, Number(cfg.profitLockRatioPct ?? 50) || 50)),
  }
  sizing.liquidity = loadLiquidityMap()
  sizing.performance = performanceFromTrades(trades)
  return sizing
}
