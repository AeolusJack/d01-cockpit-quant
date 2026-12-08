// Apply venue cumulative base quantity and turnover. The checkpoint shares the
// book's atomic rename, so retrying after a crash cannot book a fill twice.
import { closeInstrument, saveState } from './paper.js'
import { pendingOrders, recordOrder, updateOrder, venueInfo } from './execution.js'
import * as binance from './venue.js'
import * as okx from './venue-okx.js'

const terminal = new Set(['filled', 'canceled', 'expired', 'rejected'])
const venues = { binance, okx }

export function settle(state, order, report) {
  const id = order.clientOrderId
  const prev = state.orderCheckpoints?.[id] ?? { qty: 0, value: 0 }
  let status = String(report.status).toLowerCase()
  if (status === 'expired_in_match') status = 'expired'
  if (status === 'mmp_canceled') status = 'canceled'
  const qty = report.filledQty
  const value = qty > 0 ? qty * report.avgPrice : 0
  if (!Number.isFinite(qty) || qty < prev.qty || qty > order.qty * (1 + 1e-10)
    || !Number.isFinite(value) || (qty > 0 && !(report.avgPrice > 0))
    || (status === 'filled' && !qty) || (qty === prev.qty && value !== prev.value)) throw new Error('成交数量或金额待核对')
  const delta = qty - prev.qty
  const key = order.key
  let trade = null
  if (delta > 0) {
    const price = (value - prev.value) / delta
    if (!(price > 0)) throw new Error('成交均价待核对')
    const held = state.positions[key]
    if (order.reduceOnly) {
      if (!held || held.side !== order.position.side || delta > held.qty * (1 + 1e-10)) throw new Error('平仓成交超过账本余量')
      trade = closeInstrument(state, key, price, order.reason, { portion: Math.min(1, delta / held.qty), fees: order.fees })
      trade.clientOrderId = id
    } else {
      if (held && held.clientOrderId !== id || !held && prev.qty) throw new Error('入场成交与持仓冲突')
      const cost = delta * price * Number(order.fees.takerBps) / 10000
      state.equity -= cost
      state.positions[key] = { ...order.position, ...held, clientOrderId: id, qty, entry: report.avgPrice, lastPrice: price,
        entryRates: { feeBps: Number(order.fees.takerBps), slippageBps: 0 }, notional: value, margin: value / (order.position.leverage || 1), entryFee: (held?.entryFee ?? 0) + cost }
    }
  }
  if (!terminal.has(status)) status = qty > 0 ? 'partially_filled' : ['new', 'live'].includes(status) ? 'acked' : 'unknown'
  state.orderCheckpoints ??= {}
  state.orderCheckpoints[id] = { qty, value }
  saveState(state)
  updateOrder(id, { status, orderId: report.orderId ?? order.orderId, filledQty: qty, avgPrice: qty ? report.avgPrice : null,
    reservedNotional: terminal.has(status) || order.reduceOnly ? 0 : Math.max(0, order.qty - qty) * order.price })
  if (terminal.has(status)) delete state.orderCheckpoints[id]
  return trade
}

async function refresh(state, order, adapter) {
  const report = await adapter.orderStatus(order.key, order.orderId, order.clientOrderId)
  return settle(state, order, report)
}

export async function replayOrders(state, info = venueInfo(), adapter = venues[info.venue]) {
  if (!info.live) return
  for (const order of pendingOrders()) {
    if (order.venue !== info.venue || order.simulated !== info.simulated || !order.position) continue
    try {
      if (order.status === 'intent') updateOrder(order.clientOrderId, { status: 'canceled', reservedNotional: 0 })
      else await refresh(state, order, adapter)
    } catch { updateOrder(order.clientOrderId, { status: 'unknown' }) }
  }
}

export async function submitProposal(state, request, fees, info = venueInfo(), adapter = venues[info.venue]) {
  if (!info.live) return null
  const { position, qty, reduceOnly, reason, price } = request
  if (pendingOrders().some(row => !reduceOnly || row.key === position.key)) return null
  if (!reduceOnly && info.maxNotionalUsd > 0 && qty * price > info.maxNotionalUsd) return null
  const clientOrderId = 'd01' + crypto.randomUUID().replaceAll('-', '').slice(0, 29)
  const side = (position.side === 'long') !== reduceOnly ? 'BUY' : 'SELL'
  const order = recordOrder({ clientOrderId, key: position.key, position, price, qty, side, reduceOnly, reason,
    fees: { takerBps: fees?.takerBps ?? 4, slippageBps: 0 }, venue: info.venue, simulated: info.simulated,
    status: 'intent', reservedNotional: reduceOnly ? 0 : qty * price })
  updateOrder(clientOrderId, { status: 'sent' })
  try {
    const ack = await adapter.marketOrder({ key: order.key, symbol: order.key, side, qty, reduceOnly, clientOrderId })
    if (ack?.ok === false) {
      updateOrder(clientOrderId, { status: 'rejected', reservedNotional: 0, error: ack.error })
      return null
    }
    const acked = updateOrder(clientOrderId, { status: 'acked', orderId: ack.orderId })
    return await refresh(state, acked, adapter)
  } catch {
    updateOrder(clientOrderId, { status: 'unknown' })
    return null
  }
}
