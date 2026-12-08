/**
 * Paper/live divergence check.
 *
 * The paper book is the strategy ledger; the exchange is the source of truth
 * for real exposure. A missing/extra/side-flipped live position means the two
 * have diverged, so new entries must stop until a human reconciles them.
 */
import { positions as okxPositions } from './venue-okx.js'
import { positions as binancePositions } from './venue.js'
import { venueInfo } from './execution.js'

export function diffPositions(local = {}, remote = []) {
  if (!Array.isArray(remote) || remote.some(row => !row || !(row.key ?? row.symbol))) return { ok: false, error: '无效的持仓响应', missing: [], extra: [], flipped: [], quantities: [] }
  const localRows = Object.entries(local).map(([key, position]) => ({ key, side: position.side, qty: position.qty }))
  const remoteRows = remote.map(row => ({
    qty: Object.hasOwn(row, 'baseQty') ? row.baseQty : Math.abs(row.amt),
    key: row.key ?? row.symbol,
    side: row.side ?? (Number(row.amt) > 0 ? 'long' : 'short'),
  })).filter(row => row.key)
  const remoteMap = new Map(remoteRows.map(row => [row.key, row]))
  const localMap = new Map(localRows.map(row => [row.key, row]))
  const missing = localRows.filter(row => !remoteMap.has(row.key))
  const extra = remoteRows.filter(row => !localMap.has(row.key))
  const flipped = localRows.filter(row => {
    const other = remoteMap.get(row.key)
    return other && other.side !== row.side
  })
  const quantities = localRows.filter(row => {
    const other = remoteMap.get(row.key)
    return other && (!Number.isFinite(row.qty) || row.qty <= 0 || !(other.qty > 0) || !Number.isFinite(other.qty) || Math.abs(row.qty - other.qty) > Math.max(1e-12, row.qty * 1e-8))
  })
  return { quantities, ok: remoteRows.length === remoteMap.size && !quantities.length && missing.length === 0 && extra.length === 0 && flipped.length === 0, missing, extra, flipped }
}

export async function check(local = {}) {
  const info = venueInfo()
  if (!info.live) return { ok: true, skipped: true, reason: 'paper', checkedAt: Date.now() }
  try {
    const remote = info.venue === 'okx' ? await okxPositions() : await binancePositions()
    const diff = diffPositions(local, remote)
    return { ...diff, venue: info.venue, checkedAt: Date.now() }
  } catch (error) {
    return { ok: null, error: String(error?.message ?? error).slice(0, 160), venue: info.venue, checkedAt: Date.now() }
  }
}
