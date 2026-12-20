/**
 * task-50: run-control data correctness.
 *  - manual close while running → session.trades +1 (no double count with tick)
 *  - stop/activation flatten after stop → not counted
 *  - progress/session view fresh: startedAt/asOf/serverNow/elapsedHours/trades/
 *    closedTrades/opens/positionsCount/inherited/runPositionsCount
 *  - /snapshot cache path re-projects current session/progress/stats (source +
 *    engine.runControlView test); no stale old session progress.
 *
 * Isolated D01_STATE_DIR; engine.closePaper uses only marks from a seeded
 * last-snapshot.json (no network/bars/loops).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-run-control-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* best effort */ } })

const STATE = join(ROOT, 'state')
const NOW = Date.now()
const START = NOW - 2 * 3600_000
const AMZN = 'AMZNUSDT'
const BTC = 'BTCUSDT'
const TICK = 'TICKUSDT'

const session = await import('../packages/d01-quant/quant/session.js')
const paper = await import('../packages/d01-quant/quant/paper.js')
const engine = await import('../packages/d01-quant/quant/engine.js')

function writeJson(name, value) {
  const file = join(STATE, name)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2))
}
function reset() {
  mkdirSync(STATE, { recursive: true })
  for (const name of ['session.json', 'paper.json', 'execution.json', 'orders.json', 'reject-cooldowns.json', 'last-snapshot.json']) {
    try { rmSync(join(STATE, name), { force: true }) } catch { /* best effort */ }
  }
}
function writeSession({ status = 'running', opens = 0, trades = 0, startedAt = START, maxTrades = 40 } = {}) {
  writeJson('session.json', {
    status, desired: status === 'running' ? 'running' : 'stopped', runId: 'run-control-test', startedAt,
    stoppedAt: status === 'running' ? null : NOW, stopReason: status === 'running' ? null : 'manual',
    goals: { profitPct: 3, lossPct: 2, hours: 24, maxTrades }, extreme: false,
    baselineEquity: 100000, peakEquity: 100000, troughEquity: 100000,
    trades, opens, review: null, history: [],
  })
}
function makePosition({ key = AMZN, label = 'AMZN', side = 'long', qty = 0.03, entry = 260.18, stop = 255.5, target1 = 267, openedAt = START + 60_000 } = {}) {
  return {
    key, label, side, qty, entry, lastPrice: entry, stop, target1, target2: 273, openedAt,
    leverage: 10, notional: Number((qty * entry).toFixed(2)), margin: Number((qty * entry / 10).toFixed(2)),
    riskBudget: 800, cappedBy: 'symbol', planExplain: ['est'], bias: 1, planSource: 'auto',
    regime: 'trendUp', conviction: 0.6, entryFee: 0.1, accruedFunding: 0, entryRates: { feeBps: 4, slippageBps: 0 },
  }
}
function writePaper({ positions = {}, equity = 100000, trades = [] } = {}) {
  writeJson('paper.json', {
    version: 1, createdAt: START, updatedAt: NOW, startEquity: 100000, equity, cash: equity,
    peakEquity: 100000, positions, trades, curve: [{ ts: START, equity: 100000 }, { ts: NOW, equity }],
  })
}
function seedSnapshot({ ts = NOW - 60_000 } = {}) {
  writeJson('last-snapshot.json', {
    ts,
    instruments: [
      { key: AMZN, label: 'AMZN', price: 260.18, dataQuality: 'live', evidence: { barStart: Math.max(ts, NOW - 60_000), source: 'okx-swap' } },
      { key: BTC, label: 'BTC', price: 60000, dataQuality: 'live', evidence: { barStart: Math.max(ts, NOW - 60_000), source: 'okx-swap' } },
      { key: TICK, label: 'TICK', price: 100, dataQuality: 'live', evidence: { barStart: Math.max(ts, NOW - 60_000), source: 'okx-swap' } },
    ],
    stats: { equity: 100000, openPositions: [] },
  })
}

test('progressOf / sessionView: startedAt, asOf/serverNow, elapsedHours, closedTrades(=trades), opens, positionsCount, inherited/runPositions', () => {
  reset()
  writeSession({ starts: 0, opens: 0, trades: 0, startedAt: START })
  // Use the real session state machine for counters on a clean file.
  rmSync(join(STATE, 'session.json'), { force: true })
  const started = session.start({ profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40, equity: 100000 })
  assert.equal(started.ok, true)
  session.noteOpen(); session.noteOpen(); session.noteTrade()
  const s = session.getSession()
  const freshNow = s.startedAt + 3_600_000
  const p = session.progressOf(s, 100500, { positionsCount: 2, inheritedPositions: 1, now: freshNow })
  assert.equal(p.startedAt, s.startedAt)
  assert.equal(p.asOf, freshNow)
  assert.equal(p.serverNow, freshNow)
  assert.equal(p.elapsedHours, 1)
  assert.equal(p.trades, 1)
  assert.equal(p.closedTrades, 1, 'closedTrades === trades')
  assert.equal(p.opens, 2)
  assert.equal(p.positionsCount, 2)
  assert.equal(p.inherited, 1)
  assert.equal(p.runPositionsCount, 1)
  assert.equal(p.maxTrades, 40)
  assert.equal(p.changePct, 0.5)
  assert.equal(p.plannedHours, 24)
  // progressOf must not write/mutate the session counters
  assert.equal(session.getSession().trades, 1)
  const v = session.sessionView(s, { positionsCount: 2, inheritedPositions: 1, now: freshNow })
  assert.equal(v.closedTrades, 1)
  assert.equal(v.positionsCount, 2)
  assert.equal(v.inheritedPositions, 1)
  assert.equal(v.runPositionsCount, 1)
  assert.equal(v.asOf, freshNow)
  assert.equal(v.serverNow, freshNow)
  assert.equal(v.startedAt, s.startedAt)
  assert.deepEqual(v.goals, s.goals)
  // stopped session → progress null, session view still has counts
  session.stop('manual', 100500)
  assert.equal(session.progressOf(session.getSession(), 100500, { now: freshNow }), null)
  const stopped = session.sessionView(session.getSession(), { positionsCount: 2, inheritedPositions: 1, now: freshNow })
  assert.equal(stopped.status, 'stopped')
  assert.equal(stopped.closedTrades, 1)
  session.stop('manual', 100500)
})

test('manual close while running: closePaper adds session.trades +1, opens unchanged, positionsCount/equity consistent; tick auto close is counted once (no double)', async () => {
  reset()
  writeSession({ opens: 2, trades: 0, startedAt: START })
  writePaper({
    positions: {
      [AMZN]: makePosition({ key: AMZN, openedAt: START + 60_000 }),
      [BTC]: makePosition({ key: BTC, label: 'BTC', side: 'short', qty: 0.001, entry: 60000, stop: 62000, target1: 58000, openedAt: START + 120_000 }),
    },
    equity: 100000,
  })
  seedSnapshot()
  engine.lastGood({ fromDisk: true })

  const closed = await engine.closePaper([AMZN], 'manual-close')
  assert.equal(closed.length, 1, 'one position closed')
  assert.equal(closed[0].key, AMZN)
  assert.equal(closed[0].reason, 'manual-close')
  const afterManual = session.getSession()
  assert.equal(afterManual.trades, 1, 'manual close counts as one closed round trip')
  assert.equal(afterManual.opens, 2, 'opens unchanged by a close')
  const bookAfter = paper.loadState()
  assert.equal(Object.keys(bookAfter.positions).length, 1)
  assert.equal(Boolean(bookAfter.positions[AMZN]), false)
  assert.equal(Boolean(bookAfter.positions[BTC]), true)

  const view = engine.runControlView({ now: NOW })
  assert.equal(view.session.closedTrades, 1)
  assert.equal(view.session.trades, 1)
  assert.equal(view.session.opens, 2)
  assert.equal(view.session.positionsCount, 1, 'whole current book')
  assert.equal(view.session.inheritedPositions, 0)
  assert.equal(view.session.runPositionsCount, 1)
  assert.equal(view.session.startedAt, START)
  assert.equal(view.session.asOf, NOW)
  assert.equal(view.progress.trades, 1)
  assert.equal(view.progress.closedTrades, 1)
  assert.equal(view.progress.opens, 2)
  assert.equal(view.progress.positionsCount, 1)
  assert.equal(view.progress.startedAt, START)
  assert.equal(view.progress.asOf, NOW)
  assert.equal(view.progress.serverNow, NOW)
  assert.equal(view.progress.elapsedHours, 2)
  assert.equal(view.progress.inherited, 0)
  assert.equal(view.progress.runPositionsCount, 1)

  // --- tick auto close simulation (paper.step events → engine's events loop calls noteTrade once) ---
  // Add a position whose stop is hit; paper.step emits one close event, engine calls noteTrade once.
  const st = paper.loadState()
  st.positions[TICK] = makePosition({ key: TICK, label: 'TICK', side: 'long', qty: 0.1, entry: 100, stop: 95, target1: 110, openedAt: START + 180_000 })
  paper.saveState(st)
  const stepped = paper.step(paper.loadState(), [{ key: TICK, price: 90, high: 101, low: 89, atr: 1, regime: 'trendDown', conviction: 0.6, direction: 'long', dataQuality: 'live' }], { threshold: 0.24, ts: NOW, fees: { takerBps: 4, slippageBps: 0 } })
  paper.saveState(stepped.state) // engine tick does this right after paper.step
  assert.equal(stepped.events.length, 1, 'stop hit emits one close event')
  assert.equal(stepped.events[0].key, TICK)
  session.noteTrade() // exactly what engine's `for (const event of events) noteTrade()` does
  const afterTick = session.getSession()
  assert.equal(afterTick.trades, 2, 'tick auto close counted once (manual 1 + auto 1)')
  assert.equal(afterTick.opens, 2, 'auto close does not change opens')
  // closePaper for the already-closed tick key must not add another trade
  const again = await engine.closePaper([TICK], 'manual-close')
  assert.equal(again.length, 0)
  assert.equal(session.getSession().trades, 2, 'tick auto close + later closePaper cannot double count')
  // closePaper for the remaining BTC position adds exactly one
  const btcClose = await engine.closePaper([BTC], 'manual-close')
  assert.equal(btcClose.length, 1)
  assert.equal(session.getSession().trades, 3)
  assert.equal(session.getSession().opens, 2)
  assert.equal(Object.keys(paper.loadState().positions).length, 0)
})

test('stop/activation flatten after session stop is NOT counted; no session does not crash', async () => {
  reset()
  writeSession({ opens: 1, trades: 0, startedAt: START })
  writePaper({ positions: { [AMZN]: makePosition({ key: AMZN }) }, equity: 100000 })
  seedSnapshot()
  engine.lastGood({ fromDisk: true })
  const stopped = session.stop('manual', 100000)
  assert.equal(stopped.stopped, true)
  const closed = await engine.closePaper([AMZN], 'session-stop')
  assert.equal(closed.length, 1, 'flatten still closes the position')
  assert.equal(session.getSession().trades, 0, 'flatten AFTER stop is not counted in this run')
  assert.equal(session.getSession().opens, 1)
  const view = engine.runControlView({ now: NOW })
  assert.equal(view.progress, null, 'stopped session has no live progress')
  assert.equal(view.session.status, 'stopped')
  assert.equal(view.session.closedTrades, 0)
  assert.equal(view.session.positionsCount, 0)
  assert.equal(view.session.runPositionsCount, 0)

  // activation-style: stop first, then flatten reason=model-activation
  writeSession({ opens: 1, trades: 0, startedAt: START })
  writePaper({ positions: { [AMZN]: makePosition({ key: AMZN }) }, equity: 100000 })
  session.stop('model-activation', 100000)
  const actClosed = await engine.closePaper(['all'], 'model-activation')
  assert.equal(actClosed.length, 1)
  assert.equal(session.getSession().trades, 0, 'activation flatten after stop is not counted')

  // No session file at all: close still works, counters untouched, no crash.
  reset()
  writePaper({ positions: { [AMZN]: makePosition({ key: AMZN }) }, equity: 100000 })
  seedSnapshot()
  engine.lastGood({ fromDisk: true })
  const noSession = await engine.closePaper([AMZN], 'manual-close')
  assert.equal(noSession.length, 1)
  assert.equal(session.getSession().status, 'idle')
  assert.equal(session.getSession().trades, 0)
  assert.equal(session.getSession().opens, 0)
  const noView = engine.runControlView({ now: NOW })
  assert.equal(noView.progress, null)
  assert.equal(noView.session.positionsCount, 0)
  assert.equal(noView.session.closedTrades, 0)
})

test('manual close counts toward maxTrades: trades>=maxTrades stops the run on the next markEquity (trades reason)', async () => {
  reset()
  writeSession({ opens: 1, trades: 0, startedAt: START, maxTrades: 1 })
  writePaper({ positions: { [AMZN]: makePosition({ key: AMZN }) }, equity: 100000 })
  seedSnapshot()
  engine.lastGood({ fromDisk: true })
  const closed = await engine.closePaper([AMZN], 'manual-close')
  assert.equal(closed.length, 1)
  assert.equal(session.getSession().trades, 1)
  const outcome = session.markEquity(100000)
  assert.equal(outcome.stopped, true)
  assert.equal(outcome.reason, 'trades')
  assert.equal(session.getSession().status, 'stopped')
})

test('syncTrades repairs historical under-count from the book (manual close before this fix): closedAt>=startedAt, monotonic, running only; engine syncs before markEquity', () => {
  reset()
  writeSession({ opens: 2, trades: 0, startedAt: START })
  writePaper({
    positions: {},
    trades: [
      { id: 'old', key: 'OLDUSDT', closedAt: START - 1000, reason: 'take-profit' }, // before this run: must not count
      { id: 'manual', key: AMZN, closedAt: START + 3_600_000, reason: 'manual-close', pnl: 0 },
      { id: 'auto', key: BTC, closedAt: START + 3_700_000, reason: 'stop-loss', pnl: -12 },
    ],
    equity: 100100,
  })
  const s = session.getSession()
  const closedThisRun = paper.loadState().trades.filter(t => Number(t.closedAt) >= Number(s.startedAt)).length
  assert.equal(closedThisRun, 2, 'only trades closed during this run count (manual + auto; not the pre-run trade)')
  const synced = session.syncTrades(closedThisRun)
  assert.equal(synced.trades, 2, 'historical manual + auto closes are restored for the running run')
  assert.equal(synced.opens, 2, 'opens unchanged')
  // monotonic: a lower count never lowers the counter
  assert.equal(session.syncTrades(1).trades, 2)
  assert.equal(session.getSession().trades, 2)
  // stopped run is never rewritten
  session.stop('manual', 100100)
  assert.equal(session.syncTrades(9).trades, 2)

  const engineSrc = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
  assert.match(engineSrc, /syncTrades\b/)
  assert.match(engineSrc, /const closedThisRun = \(current\?\.trades \?\? \[\]\)\.filter\(trade => Number\(trade\?\.closedAt \?\? 0\) >= Number\(session\.startedAt\)\)\.length/)
  assert.match(engineSrc, /if \(fullClosedThisRun > \(session\.trades \?\? 0\)\) session = syncTrades\(fullClosedThisRun\)/)
  assert.match(engineSrc, /else if \(fullClosedThisRun < \(session\.trades \?\? 0\)\) session = setTrades\(fullClosedThisRun\)/)
  // sync happens before markEquity so a restored trade count can enforce maxTrades in the same tick
  const syncAt = engineSrc.indexOf('session = syncTrades(fullClosedThisRun)')
  // 1.0.109: live markEquity uses real exchange equity (stopEquity) instead of
  // the paper mirror; sync still happens before marking.
  const markAt = engineSrc.indexOf('const outcome = markEquity(stopEquity)', syncAt)
  assert.ok(syncAt > 0 && markAt > syncAt, 'syncTrades runs before markEquity')
})

test('runControlView re-projects current session/progress/stats even when last snapshot is old; /snapshot cache route uses it (no stale old progress)', () => {
  reset()
  writeSession({ opens: 2, trades: 1, startedAt: START })
  writePaper({ positions: { [BTC]: makePosition({ key: BTC, label: 'BTC', side: 'short', qty: 0.001, entry: 60000, stop: 62000, target1: 58000, openedAt: START + 120_000 }) }, equity: 100750 })
  // Snapshot itself is 10 minutes old (and its cached progress/session are from an older run).
  seedSnapshot({ ts: NOW - 600_000 })
  engine.lastGood({ fromDisk: true })
  const view = engine.runControlView({ now: NOW })
  assert.equal(view.snapshotTs, NOW - 600_000, 'snapshot ts is still the tick time')
  assert.equal(view.progress.startedAt, START, 'current session startedAt, not a cached old one')
  assert.equal(view.progress.asOf, NOW, 'asOf is server now')
  assert.equal(view.progress.serverNow, NOW)
  assert.equal(view.progress.elapsedHours, 2, 'elapsed computed from startedAt to server now, not snapshot age')
  assert.equal(view.progress.trades, 1)
  assert.equal(view.progress.closedTrades, 1)
  assert.equal(view.progress.opens, 2)
  assert.equal(view.progress.positionsCount, 1)
  assert.equal(view.session.closedTrades, 1)
  assert.equal(view.session.positionsCount, 1)
  assert.equal(view.session.asOf, NOW)
  assert.equal(view.session.startedAt, START)
  assert.equal(view.asOf, NOW)
  assert.equal(view.equity, 100750)

  // Source guarantees for the HTTP routes (index.js): /snapshot cache path
  // overrides session/progress/stats with the fresh projection; /close and
  // /session return fresh progress too.
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  const engineSrc = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
  assert.match(index, /const fresh = freshSessionView\(now\)[\s\S]{0,1100}session: fresh\.session[\s\S]{0,120}progress: fresh\.progress/)
  assert.match(index, /if \(cached\) \{[\s\S]{0,700}stats: \{ \.\.\.\(cached\.stats \?\? \{\}\), \.\.\.fresh\.stats \}/)
  assert.match(index, /endpoint\('close', async \(url\) => \{[\s\S]{0,4000}freshSessionView\(\)/)
  assert.match(index, /freshSessionView\(\)\n\s+return \{ ok: true, target: target \|\| \(modeLive \? 'live' : 'paper'\), primary:/)
  assert.match(index, /endpoint\('session', async \(\) => \{[\s\S]{0,300}freshSessionView\(\)[\s\S]{0,200}progress: fresh\.progress/)
  // Manual close counting in engine: closeEverything counts closed trades;
  // tick auto-close is counted only in the events loop; stop-flatten no-ops.
  assert.match(engineSrc, /if \(closed\.length\) noteTrades\(closed\.length\)/)
  assert.match(engineSrc, /for \(const event of events\) \{[\s\S]{0,120}noteTrade\(\)/)
  assert.match(engineSrc, /replayedClosed[\s\S]{0,160}noteTrades\(replayedClosed\)/)
  // Risk de-risk / risk-lock closes only a portion of a position: they are
  // realized P&L but NOT completed round trips, so they increment partialCloses,
  // never `trades` (which drives 已平仓 / maxTrades).
  assert.match(engineSrc, /if \(touched\) \{[\s\S]{0,160}notePartial\(touched\)/)
  assert.match(engineSrc, /setTrades\(fullClosedThisRun, 'paper'\)/)
  assert.match(engineSrc, /setTrades\(fullClosedThisRun\)/)
  assert.match(engineSrc, /export function runControlView/)
  // session.noteTrades only counts while running
  assert.match(readFileSync(new URL('../packages/d01-quant/quant/session.js', import.meta.url), 'utf8'), /export function noteTrades\(count = 1, account = ''\) \{[\s\S]{0,240}if \(state\.status !== 'running'\) return state/)
})
