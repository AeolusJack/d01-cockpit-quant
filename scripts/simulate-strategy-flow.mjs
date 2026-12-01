/**
 * Isolated 20-trade simulation: opens with strategy attribution, closes at
 * target, records each trade into autotrain, then prints the evolved weights,
 * ATR tuning and archived combination. It never writes the user's state.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
process.env.D01_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'd01-strategy-flow-'))

const paper = await import('../packages/d01-quant/quant/paper.js')
const { startAutotrain, recordAutotrain, autotrainStatus } = await import('../packages/d01-quant/quant/autotrain.js')
const { strategyProfile, matchStrategy } = await import('../packages/d01-quant/quant/world/strategy-evolve.js')

startAutotrain({ targetDays: 30, targetProfitPct: 100, minTrades: 20, maxDrawdownPct: 50 }, 10000)
const state = paper.resetState(10000)
for (let i = 0; i < 20; i += 1) {
  paper.step(state, [{
    key: 'BTCUSDT', label: 'BTC', price: 100, high: 100, low: 100,
    direction: 'long', conviction: 0.8, stopDistance: 5,
    stop: 95, target1: 104, target2: 106, atr: 2,
    regime: 'trendUp', strategyIds: ['trend', 'breakout'],
  }], { threshold: 0.24 })
  const trade = paper.closeInstrument(state, 'BTCUSDT', 104, 'target')
  recordAutotrain({ equity: state.equity, closed: [trade], trades: Array.from({ length: i + 1 }, (_, n) => n) })
}
const status = autotrainStatus()
const profile = strategyProfile()
const matched = matchStrategy('trendUp')
console.log(JSON.stringify({
  journal: (status.journal ?? []).length,
  pnl: Number((status.journal ?? []).reduce((sum, item) => sum + item.pnl, 0).toFixed(2)),
  riskScale: status.riskScale,
  weights: profile.weights,
  tuning: profile.tuning,
  library: (profile.library ?? []).length,
  matched: matched ? { id: matched.id, winRate: matched.winRate, sample: matched.sample } : null,
}, null, 2))
