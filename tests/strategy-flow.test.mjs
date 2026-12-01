import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.D01_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'd01-flow-'))

const paper = await import('../packages/d01-quant/quant/paper.js')
const { recordAutotrain, startAutotrain } = await import('../packages/d01-quant/quant/autotrain.js')

test('paper attribution reaches the training journal', () => {
  let state = paper.resetState(10000)
  paper.step(state, [{
    key: 'BTCUSDT', label: 'BTC', price: 100, high: 100, low: 100,
    direction: 'long', conviction: 0.8, stopDistance: 5,
    stop: 95, target1: 110, target2: 120, atr: 2,
    regime: 'trendUp', strategyIds: ['trend', 'breakout'],
  }], { threshold: 0.24 })
  assert.deepEqual(state.positions.BTCUSDT.strategyIds, ['trend', 'breakout'])
  const trade = paper.closeInstrument(state, 'BTCUSDT', 110, 'target')
  assert.ok(trade.strategyIds.includes('trend'))
  startAutotrain({ targetDays: 1 }, 10000)
  const next = recordAutotrain({ equity: 10000 + trade.costs.netPnL, closed: [trade], trades: [1] })
  const entry = (next.journal ?? []).at(-1)
  assert.ok(entry)
  assert.ok(entry.strategyIds.includes('trend'))
  assert.equal(entry.pnl, trade.costs.netPnL)
})
