import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.D01_STATE_DIR = mkdtempSync(join(tmpdir(), 'd01-autotrain-'))
const { startAutotrain, recordAutotrain, autotrainStatus, setAutoSession, stopAutotrain } = await import('../packages/d01-quant/quant/autotrain.js?journal')

const now = new Date().toISOString()
startAutotrain({ targetDays: 2, targetProfitPct: 5, minTrades: 10, maxDrawdownPct: 8 }, 1000)
const trade = {
  key: 'BTCUSDT', label: '比特币', side: 'long', entry: 60000, exit: 61000, qty: 0.1,
  pnl: 100, pnlPct: 1.6, reason: 'target', openedAt: now, closedAt: now,
  costs: { netPnL: 99.5 },
}
const next = recordAutotrain({
  equity: 1099.5,
  closed: [trade],
  trades: [trade],
  openPositions: [{ key: 'ETHUSDT', side: 'short', entry: 3000, qty: 2, openedAt: now }],
})
assert.equal(next.journal.length, 1)
assert.equal(next.journal[0].key, 'BTCUSDT')
assert.equal(next.journal[0].pnl, 99.5)
assert.equal(next.journal[0].exit, 61000)
assert.equal(next.openPositions[0].key, 'ETHUSDT')
assert.equal(next.openPositions[0].entry, 3000)
assert.equal(autotrainStatus().journal.length, 1)
assert.equal(autotrainStatus().openPositions.length, 1)
setAutoSession(true)
assert.equal(autotrainStatus().autoSession, true)
setAutoSession(false)
assert.equal(autotrainStatus().autoSession, false)
stopAutotrain('test')
assert.equal(autotrainStatus().status, 'stopped')
console.log('autotrain journal ok')
