import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
process.env.D01_STATE_DIR = mkdtempSync(join(tmpdir(), 'd01-fills-'))
const { submitProposal, replayOrders } = await import('../packages/d01-quant/quant/order-settlement.js')
const { resetState, loadState } = await import('../packages/d01-quant/quant/paper.js')
const { pendingOrders, recentOrders } = await import('../packages/d01-quant/quant/execution.js')

test('lost ack, partial entry and partial exit replay from cumulative venue reports', async () => {
  const info = { live: true, venue: 'fake', simulated: true, accountFingerprint: 'fixture-a' }
  let report
  let submissions = 0
  const adapter = {
    marketOrder() { if (++submissions === 1) throw Error('lost ack'); return { orderId: 'exit' } },
    orderFills(key, id) {
      if (id === 'entry') return [{ id: 'e1', qty: 3, price: 10 }, ...(report.filledQty > 3 ? [{ id: 'e2', qty: 2, price: 15 }] : [])]
      return [{ id: 'x1', qty: 2, price: 14 }, ...(report.filledQty > 2 ? [{ id: 'x2', qty: 1, price: 17 }] : [])]
    },
    orderStatus(key, id, clientId) { assert.ok(id || clientId); return report },
  }
  let state = resetState(1000)
  const position = { key: 'TEST', side: 'long', leverage: 1, qty: 10 }
  const request = { canSend: () => true, position, qty: 10, price: 10, reason: 'entry', reduceOnly: false }
  await submitProposal(state, request, { takerBps: 0 }, info, adapter)
  assert.equal(pendingOrders()[0].status, 'unknown')
  report = { status: 'partially_filled', avgPrice: 10, filledQty: 3, orderId: 'entry' }
  await replayOrders(state, info, adapter)
  assert.equal(state.positions.TEST.qty, 3)
  assert.equal(pendingOrders()[0].reservedNotional, 70)
  state = loadState()
  await replayOrders(state, info, adapter)
  assert.equal(state.positions.TEST.qty, 3)
  report = { ...report, status: 'canceled', avgPrice: 12, filledQty: 5 }
  await replayOrders(state, info, adapter)
  assert.equal(state.positions.TEST.entry, 12)
  assert.equal(recentOrders()[0].reservedNotional, 0)
  report = { status: 'partially_filled', avgPrice: 14, filledQty: 2 }
  await submitProposal(state, { ...request, position: state.positions.TEST, qty: 5, reduceOnly: true }, { takerBps: 0 }, info, adapter)
  assert.equal(state.positions.TEST.qty, 3)
  state = loadState()
  await replayOrders(state, info, adapter)
  assert.equal(state.trades.length, 1)
  report = { status: 'expired', avgPrice: 15, filledQty: 3 }
  await replayOrders(state, info, adapter)
  assert.equal(state.positions.TEST.qty, 2)
  assert.equal(state.equity, 1009)
  assert.equal(pendingOrders().length, 0)
  assert.equal(submissions, 2)
})

test('terminal zero-fill reports release reservations without booking a position', async () => {
  const info = { live: true, venue: 'fake', simulated: true, accountFingerprint: 'fixture-a' }
  const state = resetState(1000)
  for (const status of ['rejected', 'canceled', 'expired']) {
    const adapter = {
      marketOrder: () => ({ orderId: status }),
      orderStatus: () => ({ status, filledQty: 0, avgPrice: null }),
    }
    await submitProposal(state, { canSend: () => true, position: { key: 'TEST', side: 'long' }, qty: 1, price: 20, reduceOnly: false }, {}, info, adapter)
    assert.equal(recentOrders()[0].status, status)
    assert.equal(recentOrders()[0].reservedNotional, 0)
    assert.deepEqual(state.positions, {})
  }
})

test('cumulative venue report settles via inferred fills when the fills list lags; fillsInferred is flagged (current OKX fallback contract)', async () => {
  const state = resetState(1000)
  const info = { live: true, venue: 'fake', simulated: true, accountFingerprint: 'fixture-a' }
  const fills = [{ id: 'a', qty: 1, price: 10, currency: 'USDT', fee: 0.03 }]
  const adapter = { marketOrder: () => ({ orderId: 'o' }), orderStatus: () => ({ status: 'filled', filledQty: 2, avgPrice: 999, orderId: 'o' }), orderFills: () => fills }
  await submitProposal(state, { canSend: () => true, position: { key: 'T', side: 'long' }, qty: 2, price: 9, reduceOnly: false }, {}, info, adapter)
  // OKX orderStatus (cumulative filledQty/avgPrice) is authoritative when the
  // fills-history lags; the order is settled with a single inferred cumulative
  // fill and flagged `fillsInferred` instead of staying unknown forever.
  assert.equal(pendingOrders().length, 0)
  assert.equal(recentOrders()[0].status, 'filled')
  assert.equal(recentOrders()[0].fillsInferred, true)
  assert.equal(state.positions.T.qty, 2)
  assert.equal(state.positions.T.entry, 999)
  assert.equal(state.equity, 1000 - 2 * 999 * 0.0004 - (1 - 0.0004) * 0) // entry cost only; verified below relative
  fills.push({ id: 'b', qty: 1, price: 12, currency: 'USDT', fee: 0.02 })
  await replayOrders(state, info, adapter)
  assert.equal(state.positions.T.qty, 2, 'terminal inferred fill is not re-booked when a late fill row arrives')
  assert.equal(state.positions.T.entry, 999)
  assert.equal(recentOrders()[0].executionDeviationUsd, 1980)
})

test('a stale run cannot dispatch after async preparation, or replay against another account', async () => {
  const state = resetState(1000)
  const info = { live: true, venue: 'fixture', simulated: true, accountFingerprint: 'a' }
  let allowed = true
  let reads = 0
  const adapter = {
    async marketOrder({ canSend }) {
      await Promise.resolve()
      allowed = false
      assert.equal(canSend(), false)
      throw Error('unconfirmed')
    },
    orderStatus() { reads++; return { status: 'rejected', filledQty: 0 } },
  }
  await submitProposal(state, { canSend: () => allowed, position: { key: 'A', side: 'long' }, price: 10, qty: 1 }, {}, info, adapter)
  await replayOrders(state, { ...info, accountFingerprint: 'b' }, adapter)
  assert.equal(reads, 0)
  assert.equal(pendingOrders().length, 1)
  await replayOrders(state, info, adapter)
  assert.equal(reads, 1)
  assert.equal(pendingOrders().length, 0)
})

test('transport refuses a revoked dispatch before any socket request', async () => {
  const { requestRaw } = await import('../packages/d01-quant/net.js')
  await assert.rejects(requestRaw('http://127.0.0.1:1', { beforeSend: () => false, retryTransport: false }), { code: 'D01_PRE_DISPATCH' })
})

test('recovery after book rename before order update uses the durable fill checkpoint', async () => {
  const { updateOrder, orderView } = await import('../packages/d01-quant/quant/execution.js')
  const info = { live: true, venue: 'fixture', simulated: true, accountFingerprint: 'test-crash' }
  const request = { canSend: () => true, position: { key: 'C', side: 'long', stop: 9 }, qty: 5, price: 10 }
  let status = 'partially_filled'
  let sends = 0
  const adapter = { marketOrder() { sends++; return { orderId: 'crash' } },
    orderStatus: () => ({ status, filledQty: 2, orderId: 'crash' }), orderFills: () => [{ id:'f', qty:2, price:11, fee:0.5, currency:'USDT' }] }
  await submitProposal(resetState(1000), request, {}, info, adapter)
  const [order] = pendingOrders()
  updateOrder(order.clientOrderId, { status:'sent', filledQty:0, fills:[] })
  const restored = loadState()
  await replayOrders(restored,info,adapter)
  assert.equal(restored.equity,999.5)
  assert.equal(restored.positions.C.qty,2)
  assert.equal(orderView(1).rows[0].reservedNotional,30)
  status = 'canceled'
  await replayOrders(restored,info,adapter)
  assert.equal(orderView(1).pending,0)
  assert.deepEqual(loadState().orderCheckpoints,{})
  assert.equal(sends,1)
})

test('an unchanged cumulative fill can replace an inferred entry fee before cancel', async () => {
  const state = resetState(1000)
  let report = { status:'partially_filled', filledQty:1, orderId:'fee-revision' }
  let fee = null
  const info = { live:true, venue:'fixture', simulated:true, accountFingerprint:'fee' }
  const adapter = { marketOrder: () => ({ orderId:report.orderId }), orderStatus: () => report,
    orderFills: () => [{id:'one', qty:1, price:10, currency:'USDT', fee}] }
  await submitProposal(state,{ canSend:()=>true, qty:2, price:10, position:{ key:'T', side:'long', stop:9 } },{takerBps:10},info,adapter)
  assert.equal(state.equity,999.99)
  fee=0.05
  report={ ...report,status:'canceled' }
  await replayOrders(state,info,adapter)
  assert.equal(state.equity,999.95)
  assert.equal(state.positions.T.entryFeeKind,'observed')
  assert.equal(pendingOrders().length,0)
})

test('OKX retrieves overlapping history boundaries by bill ID and rejects a stalled cursor', async () => {
  const { collectFillPages } = await import('../packages/d01-quant/quant/venue-okx.js')
  const first = Array.from({length:100},(_,i)=>({billId:String(101-i)}))
  const all = await collectFillPages(after=> after == null ? first : (assert.equal(after,'2'), [{billId:'1'}]))
  assert.equal(all.length,101)
  await assert.rejects(collectFillPages(()=>first),/游标/)
})
