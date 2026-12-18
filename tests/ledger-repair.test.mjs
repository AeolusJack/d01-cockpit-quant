import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { closePosition } from '../packages/d01-quant/quant/paper.js'

const pos = { key: 'EIGENUSDT', label: 'EIGEN', side: 'short', entry: 0.07511, qty: 8, accruedFunding: 0 }
const costs = { takerBps: 0, slippageBps: 0 } // old reconcile call shape

test('reconcile close with {takerBps:0} no longer produces NaN pnl/equity (ledger format error)', () => {
  const state = { equity: 5.98, peakEquity: 5.98, startEquity: 5.98, positions: { EIGENUSDT: pos }, trades: [], curve: [] }
  const trade = closePosition(state, 'EIGENUSDT', pos, 0.0738, 'reconcile', 1797603487201, costs)
  assert.ok(trade, 'trade returned')
  assert.ok(Number.isFinite(trade.pnl), `pnl finite, got ${trade.pnl}`)
  assert.ok(Number.isFinite(state.equity), `equity finite, got ${state.equity}`)
  assert.ok(Number.isFinite(state.peakEquity), 'peak finite')
  assert.ok(trade.pnl > 0, 'short closed lower is a profit')
  const state2 = { equity: 5.98, peakEquity: 5.98, startEquity: 5.98, positions: { EIGENUSDT: pos }, trades: [], curve: [] }
  const trade2 = closePosition(state2, 'EIGENUSDT', pos, 0.0738, 'reconcile', 1797603487201, { feeBps: 0, slippageBps: 0 })
  assert.ok(Number.isFinite(trade2.pnl) && Number.isFinite(state2.equity))
})

test('loadState self-heals legacy non-finite equity from startEquity + finite trade pnl; engine reconcile passes feeBps', () => {
  const src = readFileSync(new URL('../packages/d01-quant/quant/paper.js', import.meta.url), 'utf8')
  assert.match(src, /non-finite equity repaired from startEquity \+ finite trade pnl/)
  assert.match(src, /!Number\.isFinite\(parsed\.equity\)/)
  assert.match(src, /parsed\.equity = Number\(\(startEq \+ realized\)\.toFixed\(4\)\)/)
  const engine = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
  assert.match(engine, /'reconcile', ts, \{ feeBps: 0, takerBps: 0, slippageBps: 0 \}/)
})
