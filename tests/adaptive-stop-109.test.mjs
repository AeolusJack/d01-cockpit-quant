import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.D01_STATE_DIR = mkdtempSync(join(tmpdir(), 'd01-109-'))
const session = await import('../packages/d01-quant/quant/session.js')
const engine = await import('../packages/d01-quant/quant/engine.js')
const paper = await import('../packages/d01-quant/quant/paper.js')
const adaptive = await import('../packages/d01-quant/quant/online-learner.js')

test('1.0.109 loss stop: real live equity is used and peak drawdown can trigger the configured loss %', () => {
  assert.equal(engine.stopEquityFor({ live: true, reconcileEquity: 4.37, paperEquity: 4.68 }), 4.37)
  assert.equal(engine.stopEquityFor({ live: false, reconcileEquity: 4.37, paperEquity: 4.68 }), 4.68)
  assert.equal(engine.stopEquityFor({ live: true, reconcileEquity: null, paperEquity: 4.68 }), 4.68)
  // baseline 100 → peak 105 → 93.5: baseline loss only -6.5% (<10%), but peak
  // drawdown is -10.95% (>=10%) → must stop. This is the mismatch that let the
  // real account run past its 12% loss limit while paper only showed -8%.
  session.start({ profitPct: 20, lossPct: 10, hours: 64, maxTrades: 1000, equity: 100 })
  assert.equal(session.markEquity(105).stopped, false)
  const hit = session.markEquity(93.5)
  assert.equal(hit.stopped, true)
  assert.equal(hit.session.stopReason, 'loss')
})

test('1.0.109 counterfactual grid: 25 stop×target replays on the recorded path', () => {
  const position = {
    side: 'long', entry: 100, qty: 10, stopDistance: 1, stop: 99, target1: 102, target2: 103,
    entryRates: { feeBps: 5, slippageBps: 2 },
    path: [
      { price: 100.2, low: 99.8, high: 100.4 },
      { price: 100, low: 99.5, high: 100.6 },
      { price: 103, low: 99, high: 103.5 },
    ],
  }
  const cf = paper.counterfactualGrid(position, { feeBps: 5, slipBps: 2, funding: 0, actualNet: 1 })
  assert.ok(cf)
  assert.equal(cf.cells.length, 25)
  assert.equal(cf.samples, 3)
  assert.equal(cf.actualNet, 1)
  // a 2R-stop / 3R-target survives the wick to 98.5 and takes 103 → positive
  const best = cf.best
  assert.equal(best.hit, 'target')
  assert.ok(best.net > 0)
  assert.ok(cf.cells.some(c => c.hit === 'stop'))
})

test('1.0.109 online learner: every win AND loss moves weights, bounded and deduped; counterfactual moves stop/target', () => {
  const dir = process.env.D01_STATE_DIR
  const baseCfg = {
    strategies: { weights: { trend: 1.6, capital: 1.6, breakout: 1.2, shock: 0.8 } },
    trendAlign: { stopAtrMult: 1.5, target1R: 2, target2R: 3 },
    risk: {}, fees: {}, balance: {}, sizing: {},
  }
  mkdirSync(join(dir, 'state'), { recursive: true })
  writeFileSync(join(dir, 'state', 'config.json'), JSON.stringify(baseCfg, null, 2))
  const cells = []
  for (const sm of [0.75, 1, 1.25, 1.5, 2]) for (const tr of [1, 1.5, 2, 2.5, 3]) cells.push({ stopMult: sm, targetR: tr, net: sm === 1.5 && tr === 2.5 ? 6 : (sm === 1.5 && tr === 2 ? 1 : -0.5) })
  const cf = { cells, best: { stopMult: 1.5, targetR: 2.5, net: 6 } }
  const mk = (i, pnl, trendAligned = 1) => ({
    id: `T${i}`, key: i % 2 ? 'AAVEUSDT' : 'AEONUSDT', side: 'long', reason: 'target', regime: 'trendUp', closedAt: 1000 + i,
    entry: 100, exit: 100 + pnl / 10, qty: 10, notional: 250, pnl,
    costs: { totalFees: 0, entryFee: 0, exitFee: 0, entrySlippage: 0, exitSlippage: 0, funding: 0, netPnL: pnl },
    attribution: { items: [
      { id: 'trend', alignedWithTrade: trendAligned, strength: 0.6, classic: true },
      { id: 'capital', alignedWithTrade: -trendAligned, strength: 0.4, classic: true },
    ] },
    counterfactual: cf,
  })
  const trades = []
  for (let i = 0; i < 10; i += 1) trades.push(mk(i, i < 5 ? 4 : -3))
  const first = adaptive.applyAdaptiveLearning({ trades, now: 2000 })
  assert.equal(first.processed, 10)
  assert.ok(first.weightsChanged.includes('trend'))
  const cfg1 = JSON.parse(readFileSync(join(dir, 'state', 'config.json'), 'utf8'))
  assert.notEqual(cfg1.strategies.weights.trend, 1.6)
  assert.notEqual(cfg1.strategies.weights.capital, 1.6)
  for (const v of Object.values(cfg1.strategies.weights)) assert.ok(v >= 0.65 && v <= 1.8)
  // 10 samples of the grid: current (1.5, 2.0) avg 1 → best (1.5, 2.5) avg 6 → move 25%
  assert.ok(cfg1.trendAlign.target1R > 2 && cfg1.trendAlign.target1R <= 2.5)
  assert.ok(cfg1.trendAlign.target2R > 3)
  const view = adaptive.adaptivePolicyView()
  assert.equal(view.steps, 10)
  assert.ok(view.history.length >= 1)
  assert.ok(view.counterfactual.grid.length === 25)
  assert.equal(view.counterfactual.best.targetR, 2.5)
  assert.ok(view.history.some(h => h.updates && h.updates.length > 0))
  // second call: no duplicate learning
  const second = adaptive.applyAdaptiveLearning({ trades, now: 3000 })
  assert.equal(second.processed, 0)
  assert.equal(adaptive.adaptivePolicyView().steps, 10)
})
