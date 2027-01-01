// Apply venue cumulative base quantity and turnover. The checkpoint shares the
// book's atomic rename, so retrying after a crash cannot book a fill twice.
import { isLockHeld } from './runtime-lock.js'
import { check as reconcile } from './reconcile.js'
import { closeInstrument, saveState } from './paper.js'
import { pendingOrders, recordOrder, updateOrder, venueInfo } from './execution.js'
import { loadConfig } from './config.js'
import { activeCooldown, buildRejectContext, clearCooldown, noteRejection, rejectCooldownMs } from './reject-cooldown.js'
import * as binance from './venue.js'
import * as okx from './venue-okx.js'

const terminal = new Set(['filled', 'canceled', 'expired', 'rejected'])
const venues = { binance, okx }

function settle(book, order, report) {
  const state = structuredClone(book)
  const id = order.clientOrderId
  if (order.filledQty > 0 && !state.orderCheckpoints?.[id]) throw new Error('缺少账本成交检查点')
  const prev = state.orderCheckpoints?.[id] ?? { qty: 0, value: 0 }
  let status = String(report.status).toLowerCase()
  if (status === 'expired_in_match') status = 'expired'
  if (status === 'mmp_canceled') status = 'canceled'
  const qty = report.filledQty
  const value = qty > 0 ? qty * report.avgPrice : 0
  // Entry lot rounding (nearest / next-up) can legitimately submit up to 1.75×
  // the planned base qty (e.g. plan 2.49 DOT → 3 contracts). Older orders were
  // recorded with the pre-rounded qty, so allow fill qty up to 1.75× order.qty;
  // new orders update order.qty to the actual submitted baseQty on ack.
  const maxFillQty = Math.max(order.qty, order.qty * 1.75) + 1e-9
  // Partial-fill reports may re-quote avgPrice by tiny rounding while cumulative
  // qty is unchanged; exact value equality used to throw
  // "成交数量或金额待核对" forever. Allow a small drift (≤1% / 0.02U), reject
  // materially conflicting reports.
  const sameQtyDrift = qty === prev.qty && Math.abs(value - prev.value) > Math.max(0.02, Math.abs(prev.value) * 0.01)
  if (!Number.isFinite(qty) || qty < prev.qty || qty > maxFillQty
    || !Number.isFinite(value) || (qty > 0 && !(report.avgPrice > 0))
    || (status === 'filled' && !qty) || sameQtyDrift) throw new Error('成交数量或金额待核对')
  const delta = qty - prev.qty
  const observedFees = report.fills?.length && report.fills.every(row => row.currency === 'USDT' && Number.isFinite(row.fee))
  const totalFee = observedFees ? report.fills.reduce((sum, row) => sum + row.fee, 0) : null
  const deltaFee = observedFees ? totalFee - (prev.fee ?? 0) : (value - prev.value) * Number(order.fees.takerBps) / 10000
  const key = order.key
  let trade = null
  if (!delta && deltaFee) {
    const held = state.positions[key]
    if (order.reduceOnly || held?.clientOrderId !== id || held.qty !== qty) throw Error('历史手续费修订待核对')
    state.equity -= deltaFee
    held.entryFee += deltaFee
    held.entryRates.feeBps = totalFee * 10000 / value
    held.entryFeeKind = 'observed'
  }
  if (delta > 0) {
    const price = (value - prev.value) / delta
    if (!(price > 0)) throw new Error('成交均价待核对')
    const held = state.positions[key]
    if (order.reduceOnly) {
      if (!held || held.side !== order.position.side || delta > held.qty * (1 + 1e-10)) throw new Error('平仓成交超过账本余量')
      trade = closeInstrument(state, key, price, order.reason, { portion: Math.min(1, delta / held.qty), fees: { takerBps: deltaFee * 10000 / (value - prev.value), slippageBps: 0 } })
      trade.costs.entryFeeKind = held.entryFeeKind ?? 'unknown'
      trade.costs.exitFeeKind = observedFees ? 'observed' : 'inferred'
      trade.costs.feeKind = trade.costs.entryFeeKind === 'observed' && observedFees ? 'observed' : 'inferred'
      trade.clientOrderId = id
      trade.id = id + '-' + qty
    } else {
      if (held && held.clientOrderId !== id || !held && prev.qty) throw new Error('入场成交与持仓冲突')
      const cost = deltaFee
      state.equity -= cost
      state.positions[key] = { ...order.position, ...held, clientOrderId: id, accountFingerprint: order.accountFingerprint, qty, entry: report.avgPrice, lastPrice: price,
        stopDistance: Math.abs(report.avgPrice - order.position.stop), actualStopRisk: Math.abs(report.avgPrice - order.position.stop) * qty,
        entryFeeKind: observedFees ? 'observed' : 'inferred', entryRates: { feeBps: ((prev.fee ?? 0) + cost) * 10000 / value, slippageBps: 0 }, notional: value, margin: value / (order.position.leverage || 1), entryFee: (held?.entryFee ?? 0) + cost }
    }
  }
  if (!terminal.has(status)) status = qty > 0 ? 'partially_filled' : ['new', 'live'].includes(status) ? 'acked' : 'unknown'
  state.orderCheckpoints ??= {}
  state.orderCheckpoints[id] = { qty, value, fee: (prev.fee ?? 0) + deltaFee }
  saveState(state)
  Object.assign(book, state)
  const deviation = qty ? (value - qty * order.price) * (order.side === 'BUY' ? 1 : -1) : null
  updateOrder(id, { status, reconciledAt: Date.now(), feeKind: qty ? (observedFees ? 'observed' : 'inferred') : null, executionDeviationUsd: deviation, orderId: report.orderId ?? order.orderId, filledQty: qty, fills: report.fills ?? [], avgPrice: qty ? report.avgPrice : null,
    reservedNotional: terminal.has(status) || order.reduceOnly ? 0 : Math.max(0, order.qty - qty) * order.price })
  if (terminal.has(status)) {
    delete book.orderCheckpoints[id]
    saveState(book)
  }
  return trade
}

function accountCurrent(info, adapter) {
  if (adapter !== venues[info.venue]) return true
  const current = venueInfo()
  return isLockHeld() && current.live && current.accountFingerprint && current.accountFingerprint === info.accountFingerprint
}

async function refresh(state, order, adapter, info) {
  if (!accountCurrent(info, adapter)) throw new Error('账户已切换')
  const report = await adapter.orderStatus(order.key, order.orderId, order.clientOrderId)
  if (report.filledQty > 0) {
    let fills = []
    try { fills = await adapter.orderFills(order.key, report.orderId ?? order.orderId) } catch { fills = [] }
    const validFills = Array.isArray(fills) && fills.length && fills.every(row => row.id && row.qty > 0 && row.price > 0)
    const fillSum = validFills ? fills.reduce((sum, row) => sum + row.qty, 0) : 0
    const fillsConsistent = validFills && Math.abs(fillSum - report.filledQty) <= report.filledQty * 1e-9
    if (fillsConsistent) {
      fills.sort((a, b) => String(a.id).localeCompare(String(b.id)))
      const ids = new Set(fills.map(row => row.id))
      if (ids.size === fills.length && !order.fills?.some(row => !ids.has(row.id))) {
        if (!accountCurrent(info, adapter)) throw new Error('账户已切换')
        return settle(state, order, { ...report, filledQty: fillSum, fills, avgPrice: fills.reduce((sum, row) => sum + row.qty * row.price, 0) / fillSum })
      }
    }
    // OKX orderStatus is authoritative for cumulative filledQty/avgPx, but
    // fills-history sometimes lags/omits (老单/归档/接口不同步) → previously
    // "缺少逐笔成交" turned every such entry/exit into unknown forever, which
    // blocked recovery and made live close/reopen churn. Fall back to a single
    // inferred cumulative fill (fees inferred from order rates); keep audit
    // flag `fillsInferred` on the order. Reject only if cumulative qty/price is
    // missing/invalid.
    if (!(report.filledQty > 0) || !(report.avgPrice > 0)) throw new Error('缺少逐笔成交')
    if (!accountCurrent(info, adapter)) throw new Error('账户已切换')
    const inferred = [{ id: `inferred-${report.orderId ?? order.orderId}-${report.filledQty}`, qty: report.filledQty, price: report.avgPrice, fee: null, currency: 'USDT', at: Date.now() }]
    const trade = settle(state, order, { ...report, filledQty: report.filledQty, fills: inferred, avgPrice: report.avgPrice, fillsInferred: true })
    try { updateOrder(order.clientOrderId, { fillsInferred: true }) } catch { /* best effort */ }
    return trade
  }
  if (!accountCurrent(info, adapter)) throw new Error('账户已切换')
  return settle(state, order, report)
}

export async function replayOrders(state, info = venueInfo(), adapter = venues[info.venue]) {
  if (!info.live) return
  for (const order of pendingOrders()) {
    if (order.venue !== info.venue || order.simulated !== info.simulated || order.accountFingerprint !== info.accountFingerprint || !accountCurrent(info, adapter) || !order.position) continue
    try {
      if (order.status === 'intent') updateOrder(order.clientOrderId, { status: 'canceled', reservedNotional: 0 })
      else await refresh(state, order, adapter, info)
    } catch (error) {
      // OKX 明确返回 51603 表示这笔 clOrdId 在交易所不存在；这是安全清理，
      // 不是“未知”。否则会永久卡住 recovery 并暂停新开仓。
      updateOrder(order.clientOrderId, /51603|Order does not exist/i.test(String(error?.message ?? ''))
        ? { status: 'canceled', reservedNotional: 0, error: 'OKX 无此订单，已自动关闭' }
        : { status: 'unknown' })
    }
  }
}

export async function submitProposal(state, request, fees, info = venueInfo(), adapter = venues[info.venue]) {
  if (!info.live) return null
  const { position, qty, reduceOnly, reason, price } = request
  const canSend = () => accountCurrent(info, adapter) && (reduceOnly || request.canSend?.() === true)
  if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price <= 0 || !canSend()) return null
  if (reduceOnly && position.accountFingerprint !== info.accountFingerprint) return null
  const config = loadConfig()
  let available = null
  if (!reduceOnly && adapter === venues[info.venue]) {
    const result = await reconcile(state.positions, info, adapter)
    available = result.available
    const margin = qty * price / Math.max(1, position.leverage || 1)
    if (result.ok !== true || margin > result.available || !canSend()) return null
  }
  // Per-symbol rejection cooldown.  Checked only for opening orders; TTL and
  // condition changes (deposit / config / session / plan bucket) reopen the
  // gate automatically.  A rejected AVGO never blocks AMZN or any other key.
  const cooldownContext = !reduceOnly
    ? buildRejectContext({ request, info, config, available })
    : null
  if (cooldownContext && activeCooldown(position.key, cooldownContext).active) return null
  if (pendingOrders().some(row => !reduceOnly || row.key === position.key)) return null
  if (!reduceOnly && info.maxNotionalUsd > 0 && qty * price > info.maxNotionalUsd) return null
  const clientOrderId = 'd01' + crypto.randomUUID().replaceAll('-', '').slice(0, 29)
  const side = (position.side === 'long') !== reduceOnly ? 'BUY' : 'SELL'
  const order = recordOrder({ clientOrderId, key: position.key, planId: position.planId ?? null, decisionId: position.decisionId ?? null, accountFingerprint: info.accountFingerprint, runId: request.runId, position, price, qty, side, reduceOnly, reason,
    fees: { takerBps: fees?.takerBps ?? 4, slippageBps: 0 }, venue: info.venue, simulated: info.simulated,
    status: 'intent', reservedNotional: reduceOnly ? 0 : qty * price })
  updateOrder(clientOrderId, { status: 'sent' })
  try {
    const ack = await adapter.marketOrder({ key: order.key, symbol: order.key, side, qty, reduceOnly, clientOrderId, canSend })
    if (ack?.ok === false) {
      updateOrder(clientOrderId, { status: 'rejected', reservedNotional: 0, error: ack.error })
      if (cooldownContext) {
        noteRejection({
          key: order.key,
          error: ack.error,
          context: cooldownContext,
          ttlMs: rejectCooldownMs(config),
        })
      }
      return null
    }
    // Any successful opening/closing resets this symbol's cooldown.
    if (!reduceOnly) clearCooldown(order.key)
    const actualBase = Number(ack?.baseQty)
    const acked = updateOrder(clientOrderId, {
      status: 'acked', orderId: ack.orderId,
      ...(Number.isFinite(actualBase) && actualBase > 0 ? { qty: actualBase, reservedNotional: reduceOnly ? 0 : actualBase * price } : {}),
    })
    return await refresh(state, acked, adapter, info)
  } catch (error) {
    const missing = /51603|Order does not exist/i.test(String(error?.message ?? ''))
    updateOrder(clientOrderId, error.code === 'D01_PRE_DISPATCH'
      ? { status: 'canceled', reservedNotional: 0, error: '提交授权失效' }
      : missing
        ? { status: 'canceled', reservedNotional: 0, error: 'OKX 无此订单，已自动关闭' }
        : { status: 'unknown', error: String(error?.message ?? error) })
    // 1.0.109: a 51603 / "Order does not exist" cancel used to retry the same
    // signal every 30-90s for 20min (PIUSDT: 19 entries, 0 fills). Enter the
    // normal rejection cooldown so the engine does not storm the same symbol.
    if (missing && !reduceOnly) {
      try { noteRejection({ key: order.key, error: 'OKX 查询无此订单（51603）已取消；进入拒单冷却', context: cooldownContext, ttlMs: rejectCooldownMs(config) }) } catch { /* best effort */ }
    }
    return null
  }
}
