/**
 * Paper/live divergence check.
 *
 * The paper book is the strategy ledger; the exchange is the source of truth
 * for real exposure. A missing/extra/side-flipped live position means the two
 * have diverged, so new entries must stop until a human reconciles them.
 */
import * as okx from './venue-okx.js'
import * as binance from './venue.js'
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

export async function check(local = {}, info = venueInfo(), adapter = info.venue === 'okx' ? okx : binance) {
  if (!info.live) return { ok: true, skipped: true, reason: 'paper', checkedAt: Date.now() }
  try {
    if (!info.accountFingerprint || Object.values(local).some(p => p.accountFingerprint !== info.accountFingerprint)) throw new Error('账本账户身份待核对')
    const [remote, orders, wallet] = await Promise.all([adapter.positions(), adapter.openOrders(), adapter.balance()])
    if (!Array.isArray(orders) || orders.length) throw new Error('交易所挂单未清')
    if (!Number.isFinite(wallet?.available) || wallet.available <= 0) throw new Error('可用保证金不足或未知')
    const diff = diffPositions(local, remote)
    return {
      ...diff,
      available: wallet.available,
      equity: Number.isFinite(wallet.balance) ? wallet.balance : wallet.available,
      remotePositions: remote.map(row => ({ key: row.key ?? row.symbol, side: row.side, qty: row.baseQty ?? Math.abs(row.amt ?? 0), entry: row.entryPrice ?? 0, price: row.markPrice ?? 0, unrealised: row.unrealised ?? 0 })),
      accountFingerprint: info.accountFingerprint,
      venue: info.venue,
      checkedAt: Date.now(),
    }
  } catch (error) {
    return { ok: null, error: String(error?.message ?? error).slice(0, 160), venue: info.venue, checkedAt: Date.now() }
  }
}


/**
 * Close exchange-side extras / flipped positions during an automatic reconcile.
 * Missing local rows are closed only in the ledger by the caller; no exchange
 * order is sent for them. Returns the symbols that were acted on.
 */
export async function closeRemotePositions(diff = {}, info = venueInfo(), adapter = info.venue === 'okx' ? okx : binance) {
  const rows = [...(diff.extra ?? []), ...(diff.flipped ?? [])]
  const acted = []
  for (const row of rows) {
    if (!row?.key || !(Number(row.qty) > 0)) continue
    const side = row.side === 'long' ? 'SELL' : 'BUY'
    try {
      await adapter.marketOrder({ key: row.key, symbol: row.key, side, qty: row.qty, reduceOnly: true, canSend: () => true })
      acted.push({ key: row.key, side: row.side, qty: row.qty, action: 'close-remote' })
    } catch (error) {
      acted.push({ key: row.key, side: row.side, qty: row.qty, action: 'close-failed', error: String(error?.message ?? error).slice(0, 120) })
    }
  }
  return acted
}
