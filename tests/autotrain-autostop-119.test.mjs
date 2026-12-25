/** 1.0.119: goal auto-stop must stop autotrain, clear phantom training positions, journal stop-flatten closes and fix session/review counts. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-119-'))
process.env.D01_STATE_DIR = ROOT
const autotrain = await import('../packages/d01-quant/quant/autotrain.js')
const session = await import('../packages/d01-quant/quant/session.js')
const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')

test('1.0.119 autoStopAutotrain(profit): enabled→false, status→passed, stopReason/stoppedAt set, phantom openPositions cleared, progress says passed', () => {
  autotrain.startAutotrain({ targetDays: 30, targetProfitPct: 8, minTrades: 30, maxDrawdownPct: 12 }, 500)
  autotrain.recordAutotrain({
    equity: 510, closed: [], trades: [], adjustRisk: false, source: 'paper',
    openPositions: [{ key: 'BTCUSDT', label: 'BTC', side: 'long', entry: 100, price: 101, qty: 1, notional: 100, stop: 95, takeProfit: 110, openedAt: 1 }],
  })
  assert.equal(autotrain.autotrainStatus().openPositions.length, 1)
  const st = autotrain.autoStopAutotrain('profit', { equity: 543.98 })
  assert.equal(st.enabled, false)
  assert.equal(st.status, 'passed')
  assert.equal(st.stopReason, 'profit')
  assert.ok(st.stoppedAt)
  assert.deepEqual(st.openPositions, [], 'training positions no longer listed after goal stop')
  assert.equal(st.history.at(-1).action, 'auto_stop')
  assert.match(st.history.at(-1).reason, /止盈/)
  const progress = autotrain.progressOf(st, 543.98)
  assert.equal(progress.status, 'passed')
  const again = autotrain.autoStopAutotrain('loss', { equity: 400 })
  assert.equal(again.status, 'failed')
  assert.equal(again.stopReason, 'loss')
  assert.deepEqual(again.openPositions, [])
})

test('1.0.119 session counters: stop-flatten closes are counted even after session already stopped; review.trades stays in sync; finalizeTrades repairs legacy 0/7', () => {
  mkdirSync(join(ROOT, 'state'), { recursive: true })
  writeFileSync(join(ROOT, 'state', 'session-paper.json'), JSON.stringify({ status: 'stopped', desired: 'stopped', stopReason: 'profit', startedAt: 1, stoppedAt: 2, trades: 0, opens: 7, positions: {}, review: { trades: 0, pnl: 39.1, pnlPct: 7.745, opens: 7 }, history: [] }))
  session.recordClosedTrades(3, 'paper')
  let s = session.getSession('paper')
  assert.equal(s.trades, 3)
  assert.equal(s.review.trades, 3)
  // noteTrades still must not mutate a stopped session
  session.noteTrades(1, 'paper')
  assert.equal(session.getSession('paper').trades, 3)
  session.finalizeTrades(7, 'paper')
  s = session.getSession('paper')
  assert.equal(s.trades, 7)
  assert.equal(s.review.trades, 7)
  assert.equal(s.opens, 7)
  session.finalizeTrades(5, 'paper')
  assert.equal(session.getSession('paper').trades, 7, 'finalize is monotonic, never lowers')
})

test('1.0.119 wiring: shadow auto-stop captures closes/reloads ledger, autoStops autotrain; status endpoint reconciles legacy stuck state; UI shows stopped reason', () => {
  const engine = read('packages/d01-quant/quant/engine.js')
  const idx = read('packages/d01-quant/index.js')
  const at = read('packages/d01-quant/quant/autotrain.js')
  const client = read('packages/d01-quant/client.js')
  assert.match(engine, /const closedOnStop = await closePaperShadow\(\['all'\], `session-stop:\$\{stopReason\}`/)
  assert.match(engine, /if \(closedOnStop\.length\) events\.push\(\.\.\.closedOnStop\)/)
  assert.match(engine, /current = paper\.loadState\('paper'\)/)
  assert.match(engine, /let current = result\.state/)
  assert.match(engine, /if \(shadow\.stopped\) \{\s*\n\s*try \{ autoStopAutotrain\(shadow\.stopReason \?\? 'goal'/)
  assert.match(engine, /if \(sess\.status === 'running'\) noteTrades\(closed\.length, 'paper'\)[\s\S]{0,500}else if \(\['profit', 'loss', 'time', 'trades'\]\.includes/)
  assert.match(engine, /stopReason, blockAll, entryThreshold/)
  assert.match(at, /export function autoStopAutotrain\(reason = 'profit'/)
  assert.match(at, /state\.openPositions = \[\]/)
  assert.match(idx, /state\.enabled === true && state\.status === 'running' && trainingSession && trainingSession\.status !== 'running' && state\.autoSession !== false/)
  assert.match(idx, /recordAutotrain\(\{ equity, closed: runClosed, trades: book\.trades \?\? \[\], openPositions: Object\.values\(book\.positions \?\? \{\}\)/)
  assert.match(idx, /finalizeTrades\(runClosed\.length, account\)/)
  assert.match(idx, /autoStopAutotrain\(trainingSession\.stopReason \|\| 'goal', \{ equity \}\)/)
  assert.match(client, /已达标 · 已止盈停止/)
  assert.match(client, /已达标停止（止盈）/)
  assert.doesNotMatch(client, /训练中 · 模拟盘未运行'\)\s*:\s*'● 训练模拟盘未运行/, 'old contradictory label removed')
})
