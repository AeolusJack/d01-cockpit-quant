/**
 * task-54: dual-track (live primary + parallel paper shadow) backend.
 *
 * Isolated D01_STATE_DIR; no network / no real venue. The paper shadow tick is
 * driven directly with evaluated-instrument fixtures (the same shape the engine
 * evaluates once); legacy single paper/live tests elsewhere stay untouched.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-dual-sessions-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* best effort */ } })

const STATE = join(ROOT, 'state')
const NOW = Date.now()
const writeJson = (name, value) => { const f = join(STATE, name); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, JSON.stringify(value, null, 2)) }
const readJson = (name, fallback = null) => { try { return JSON.parse(readFileSync(join(STATE, name), 'utf8')) } catch { return fallback } }

const session = await import('../packages/d01-quant/quant/session.js')
const paper = await import('../packages/d01-quant/quant/paper.js')
const engine = await import('../packages/d01-quant/quant/engine.js')
const dual = await import('../packages/d01-quant/quant/dual.js')
const { loadConfig, saveConfig, resetConfig } = await import('../packages/d01-quant/quant/config.js')

function reset() {
  mkdirSync(STATE, { recursive: true })
  for (const name of ['session.json', 'session-paper.json', 'paper.json', 'paper-parallel.json', 'execution.json', 'execution-paper.json', 'orders.json', 'reject-cooldowns.json', 'last-snapshot.json', 'config.json', 'world-events.json']) {
    try { rmSync(join(STATE, name), { force: true }) } catch { /* best effort */ }
  }
}
function writeConfig({ mode = 'live', liveEnabled = true, parallelPaper = true, extra = {} } = {}) {
  writeJson('config.json', {
    trading: { venue: 'okx', mode, liveEnabled, parallelPaper, okx: { simulated: false }, maxNotionalUsd: 500, ...(extra.trading ?? {}) },
    sizing: { riskPerTrade: 0.01, bias: {} },
    margin: { leverage: 10 },
    risk: { maxPortfolioNotionalPct: 150, maxHeatPct: 8, maxPositions: 12 },
    fees: { takerBps: 4, slippageBps: 0 },
    llm: { enabled: false },
    capital: { source: 'manual', venue: 'okx', manualUsd: 100000, useFraction: 1 },
    yuanxi: { enabled: true, engine: 'macro', mode: 'primary', control: { mode: 'model_only' } },
    exitPolicy: { onStop: 'close' },
    strategies: { tuning: { targetMultiple: 2.1, stopMultiple: 1.35 } },
    ...extra,
  })
  resetConfig?.()
  // resetConfig may delete config file; re-write after it (keep deterministic fixture).
  writeJson('config.json', {
    trading: { venue: 'okx', mode, liveEnabled, parallelPaper, okx: { simulated: false }, maxNotionalUsd: 500, ...(extra.trading ?? {}) },
    sizing: { riskPerTrade: 0.01, bias: {} },
    margin: { leverage: 10 },
    risk: { maxPortfolioNotionalPct: 150, maxHeatPct: 8, maxPositions: 12 },
    fees: { takerBps: 4, slippageBps: 0 },
    llm: { enabled: false },
    capital: { source: 'manual', venue: 'okx', manualUsd: 100000, useFraction: 1 },
    yuanxi: { enabled: true, engine: 'macro', mode: 'primary', control: { mode: 'model_only' } },
    exitPolicy: { onStop: 'close' },
    strategies: { tuning: { targetMultiple: 2.1, stopMultiple: 1.35 } },
    ...extra,
  })
}

const BTC = 'BTCUSDT'
const ETH = 'ETHUSDT'
function markItem({ key = BTC, label = 'BTC', price = 60000, stop = 58000, target1 = 63000, target2 = 66000, quality = 'live', direction = 'long', conviction = 0.8, barStart = NOW - 60_000, covered = true, modelFamily = 'test' } = {}) {
  return {
    key, label, market: 'crypto', kind: 'perp', price, pct24: 1,
    regime: { id: 'trendUp' }, features: { atr: 1000, rsi: 60, adx: 28 },
    dataQuality: quality, evidence: { quality, barStart, source: 'okx-swap' },
    lastBar: { ts: barStart, open: price - 100, high: price + 500, low: price - 500, close: price, volume: 100 },
    extras: { fundingApr: null },
    signal: {
      direction, conviction, net: direction === 'long' ? conviction : -conviction, baseNet: 0, threshold: 0.24,
      engine: 'yuanxi', modelVersion: 'ys-test', modelSize: 0.45, modelNet: 0.5, contributions: [],
    },
    yuanxi: { covered, valid: covered, primary: true, direction, size: 0.45, conviction: 0.6, net: 0.5, modelVersion: 'ys-test', predictionId: 'p', entryMs: NOW - 1000, validUntilMs: NOW + 3600000, late: false, stalePolicy: 'flatten', reason: null },
    plan: { entry: price, stop, target1, target2, stopDistance: Math.abs(price - stop), direction },
    tradePlan: { planId: 'plan-test', decisionId: 'decision-test', runId: 'run-test', geometry: {} },
    fastPath: false,
  }
}
function writeLiveLedger({ equity = 100000, positions = {} } = {}) {
  const state = paper.loadState()
  paper.saveState({ ...state, equity, cash: equity, startEquity: equity, positions, trades: [], curve: [{ ts: NOW - 1000, equity }] })
}
function livePosition({ key = ETH, side = 'long', qty = 0.01, entry = 3000, stop = 2800, target1 = 3300 } = {}) {
  return { key, label: key.replace('USDT', ''), side, qty, entry, lastPrice: entry, stop, target1, target2: 3500, openedAt: NOW - 5000, leverage: 10, notional: qty * entry, margin: qty * entry / 10, entryFee: 0.1, accruedFunding: 0, entryRates: { feeBps: 4, slippageBps: 0 } }
}

test('dual flag: only mode=live + parallelPaper=true is both; paper-only/live-only stay single-track (legacy behavior unchanged)', () => {
  reset()
  writeConfig({ mode: 'paper', liveEnabled: false, parallelPaper: false })
  assert.equal(dual.dualEnabled(loadConfig()), false)
  assert.equal(dual.primaryTrackOf(loadConfig()), 'paper')
  let view = dual.buildDualView({ config: loadConfig(), now: NOW, marks: {} })
  assert.equal(view.dual.enabled, false)
  assert.equal(view.dual.primary, 'paper')
  assert.equal(view.sessions.paper.active, true)
  assert.equal(view.sessions.paper.primary, true)
  assert.equal(view.sessions.live.active, false)
  assert.equal(view.sessions.live.session, null)
  assert.equal(view.sessions.paper.loop.shared, true)

  writeConfig({ mode: 'live', liveEnabled: true, parallelPaper: false })
  assert.equal(dual.dualEnabled(loadConfig()), false)
  view = dual.buildDualView({ config: loadConfig(), now: NOW, marks: {} })
  assert.equal(view.dual.enabled, false)
  assert.equal(view.dual.primary, 'live')
  assert.equal(view.sessions.live.active, true)
  assert.equal(view.sessions.paper.active, false)

  writeConfig({ mode: 'live', liveEnabled: true, parallelPaper: true })
  assert.equal(dual.dualEnabled(loadConfig()), true)
  view = dual.buildDualView({ config: loadConfig(), now: NOW, marks: {} })
  assert.equal(view.dual.enabled, true)
  assert.equal(view.dual.paperShadow, true)
  assert.equal(view.dual.parallelPaper, true)
  assert.equal(view.sessions.live.primary, true)
  assert.equal(view.sessions.paper.active, true)
  assert.equal(view.sessions.paper.primary, false)
  assert.equal(view.sessions.paper.source, 'shadow')
  assert.equal(view.sessions.paper.ledger, 'paper-parallel')
  assert.equal(view.sessions.live.ledger, 'primary')
  assert.equal(view.sessions.paper.stats.equity, 100000)
  assert.equal(view.sessions.live.stats.equity, 100000)
  assert.equal(view.sessions.paper.session?.status, 'idle')
  assert.equal(view.sessions.live.session?.status, 'idle')
  assert.notEqual(view.sessions.paper.ledger, view.sessions.live.ledger, 'two independent ledger slots')
})

test('migration: current paper run/ledger copied to shadow slots; legacy files untouched; idempotent; no overwrite of existing shadow', () => {
  reset()
  writeJson('session.json', { status: 'running', desired: 'running', runId: 'paper-legacy-run', startedAt: NOW - 3600_000, goals: { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 }, trades: 1, opens: 2, baselineEquity: 100000 })
  writeJson('paper.json', { version: 1, startEquity: 100000, equity: 100500, cash: 100500, peakEquity: 100500, positions: { BTCUSDT: { key: 'BTCUSDT', side: 'long', qty: 0.01, entry: 60000 } }, trades: [{ id: 'paper-old', key: 'BTCUSDT', closedAt: NOW - 1000, pnl: 5 }], curve: [] })
  const m = dual.migratePaperToShadow()
  assert.equal(m.migratedSession, true)
  assert.equal(m.migratedLedger, true)
  assert.equal(existsSync(join(STATE, 'session-paper.json')), true)
  assert.equal(existsSync(join(STATE, 'paper-parallel.json')), true)
  assert.equal(readJson('session-paper.json').runId, 'paper-legacy-run', 'paper history/runId preserved in shadow')
  assert.equal(readJson('paper-parallel.json').equity, 100500, 'paper ledger equity preserved')
  assert.equal(readJson('session.json').runId, 'paper-legacy-run', 'legacy source untouched by migration itself')
  assert.equal(readJson('paper.json').equity, 100500)
  // idempotent: a second call does not overwrite shadow with changed legacy
  writeJson('paper.json', { version: 1, startEquity: 100000, equity: 999, cash: 999, positions: {}, trades: [], curve: [] })
  const m2 = dual.migratePaperToShadow()
  assert.equal(m2.migratedSession, false)
  assert.equal(m2.migratedLedger, false)
  assert.equal(readJson('paper-parallel.json').equity, 100500, 'existing shadow ledger kept (not overwritten)')
  assert.equal(dual.shadowFiles().exists, true)
  // explicit overwrite (paper-only -> both re-enable): current paper primary is authoritative
  writeJson('paper.json', { version: 1, startEquity: 100000, equity: 777, cash: 777, positions: {}, trades: [], curve: [] })
  const m3 = dual.migratePaperToShadow({ overwrite: true })
  assert.equal(m3.migratedLedger, true)
  assert.equal(readJson('paper-parallel.json').equity, 777, 'overwrite:true re-copies current paper primary over stale shadow')
})

test('paper shadow tick: same signals -> paper opens its own ledger/session/counters; live ledger/orders/cooldowns/session untouched; live rejection/cooldown does NOT block paper; live frozen? global data gate shared', async () => {
  reset()
  writeConfig({ mode: 'live', liveEnabled: true, parallelPaper: true })
  // live primary: running session + its own ledger position (ETH), live trade history; must stay unchanged.
  session.start({ profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40, equity: 100000 })
  writeLiveLedger({ equity: 100000, positions: { [ETH]: livePosition({ key: ETH }) } })
  const liveLedgerBefore = JSON.stringify(paper.loadState())
  const liveSessionBefore = JSON.stringify(session.getSession())
  // Live-side rejection + cooldown on BTC (must NOT stop the paper shadow from trading BTC).
  writeJson('orders.json', { orders: [{ clientOrderId: 'live-rej', key: BTC, status: 'rejected', error: '最小手数不足', venue: 'okx' }] })
  writeJson('reject-cooldowns.json', { version: 1, cooldowns: { [BTC]: { key: BTC, at: NOW - 1000, until: NOW + 600000, ttlMs: 600000, error: '最小手数不足', context: {} } } })
  // paper shadow: its own session + smaller independent capital.
  paper.resetState(1000, 'paper')
  session.start({ profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40, equity: 1000 }, 'paper')
  const shadowRunId = session.getSession('paper').runId
  const item = markItem({ key: BTC, price: 60000 })
  const result = await engine.runPaperShadowTick({ instruments: [item], config: loadConfig(), marks: { [BTC]: 60000 }, now: NOW, yuanxi: null, paperRunId: shadowRunId })
  assert.equal(result.ran, true)
  assert.deepEqual(result.opened, [BTC])
  assert.equal(result.positionCount, 1)
  assert.equal(result.stopped, false)

  // paper ledger got the position; live ledger untouched (still only ETH).
  const shadowState = paper.loadState('paper')
  assert.ok(shadowState.positions[BTC], 'paper shadow opened BTC in its own ledger')
  assert.equal(shadowState.positions[BTC].side, 'long')
  assert.equal(shadowState.positions[BTC].riskBudget <= 20, true, 'paper risk budget sized from its own 1000 U equity, not live 100000 U')
  const liveState = paper.loadState()
  assert.equal(JSON.stringify(liveState), liveLedgerBefore, 'live ledger byte-identical after paper shadow tick')
  assert.equal(Boolean(liveState.positions[BTC]), false)
  assert.equal(Boolean(liveState.positions[ETH]), true)
  // live session unchanged; paper shadow session counters separate.
  assert.equal(JSON.stringify(session.getSession()), liveSessionBefore, 'live session untouched')
  assert.equal(session.getSession('paper').opens, 1, 'paper shadow opens +1')
  assert.equal(session.getSession('paper').trades, 0)
  assert.equal(session.getSession().opens, 0, 'live opens unchanged')
  assert.equal(session.getSession().trades, 0)
  // paper audit log only; no live orders/cooldown writes (orders.json still only the live rejected row).
  const paperLog = readJson('execution-paper.json')
  assert.equal(paperLog.events[0].action, 'open')
  assert.equal(paperLog.events[0].venue, 'paper-parallel')
  assert.equal(paperLog.events[0].account, 'paper')
  assert.equal(readJson('orders.json').orders.length, 1, 'paper shadow never writes orders.json')
  assert.equal(readJson('orders.json').orders[0].clientOrderId, 'live-rej')
  assert.equal(readJson('reject-cooldowns.json').cooldowns[BTC].error, '最小手数不足', 'live cooldown untouched')
  // paper open despite the live BTC rejection/cooldown → no cross-account block.
  assert.equal(shadowState.positions[BTC].qty > 0, true)

  // second tick same signal: position exists → hold, no duplicate open.
  const result2 = await engine.runPaperShadowTick({ instruments: [item], config: loadConfig(), marks: { [BTC]: 60000 }, now: NOW + 1000, yuanxi: null, paperRunId: shadowRunId })
  assert.equal(result2.ran, true)
  assert.deepEqual(result2.opened, [])
  assert.equal(session.getSession('paper').opens, 1, 'no duplicate open')
  assert.equal(JSON.stringify(paper.loadState()), JSON.stringify(liveState), 'live ledger still untouched after second tick')

  // shared global data gate: a degraded-data symbol does not open in paper; existing BTC still managed.
  const degraded = markItem({ key: 'SOLUSDT', label: 'SOL', price: 150, stop: 140, target1: 170, target2: 180, quality: 'degraded', barStart: NOW - 3600_000 })
  const r3 = await engine.runPaperShadowTick({ instruments: [degraded], config: loadConfig(), marks: { SOLUSDT: 150 }, now: NOW + 2000, yuanxi: null, paperRunId: shadowRunId })
  assert.equal(r3.ran, true)
  assert.deepEqual(r3.opened, [], 'degraded data is a shared gate: paper shadow does not open')
  assert.equal(Boolean(paper.loadState('paper').positions.SOLUSDT), false)
})

test('paper shadow exits/trades/counters are independent; closePaperShadow & stopPaperShadow only touch paper shadow; live session/ledger untouched', async () => {
  reset()
  writeConfig({ mode: 'live', liveEnabled: true, parallelPaper: true })
  session.start({ profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40, equity: 100000 })
  writeLiveLedger({ equity: 100000, positions: { [ETH]: livePosition({ key: ETH }) } })
  paper.resetState(1000, 'paper')
  session.start({ profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40, equity: 1000 }, 'paper')
  const shadowRunId = session.getSession('paper').runId
  const item = markItem({ key: BTC, price: 60000 })
  await engine.runPaperShadowTick({ instruments: [item], config: loadConfig(), marks: { [BTC]: 60000 }, now: NOW, yuanxi: null, paperRunId: shadowRunId })
  assert.ok(paper.loadState('paper').positions[BTC])

  // manual close of paper shadow only: no live order/ledger/session change.
  const liveBefore = JSON.stringify(paper.loadState())
  const closed = await engine.closePaperShadow([BTC], 'manual-close', { marks: { [BTC]: 60500 } })
  assert.equal(closed.length, 1)
  assert.equal(closed[0].key, BTC)
  assert.equal(closed[0].reason, 'manual-close')
  assert.equal(Boolean(paper.loadState('paper').positions[BTC]), false)
  assert.equal(session.getSession('paper').trades, 1, 'paper shadow trades +1')
  assert.equal(session.getSession('paper').opens, 1)
  assert.equal(session.getSession('paper').status, 'running')
  assert.equal(JSON.stringify(paper.loadState()), liveBefore, 'live mirror ledger untouched by paper close')
  assert.equal(session.getSession().trades, 0, 'live session trades untouched')
  assert.equal(session.getSession().status, 'running')
  const paperLog = readJson('execution-paper.json')
  assert.equal(paperLog.events[0].action, 'close')
  assert.equal(paperLog.events[0].reason, 'manual-close')
  // no real/live orders were written by paper shadow
  assert.equal(existsSync(join(STATE, 'orders.json')), false, 'paper shadow generated no orders')

  // stopPaperShadow: exitPolicy.onStop='close' flattens only the paper shadow; live keeps running.
  const item2 = markItem({ key: 'SOLUSDT', label: 'SOL', price: 150, stop: 140, target1: 170, target2: 180 })
  await engine.runPaperShadowTick({ instruments: [item2], config: loadConfig(), marks: { SOLUSDT: 150 }, now: NOW + 3000, yuanxi: null, paperRunId: shadowRunId })
  assert.ok(paper.loadState('paper').positions.SOLUSDT)
  const liveBeforeStop = JSON.stringify(paper.loadState())
  const liveSessionBeforeStop = JSON.stringify(session.getSession())
  const stopped = await engine.stopPaperShadow('manual')
  assert.equal(stopped.stopped, true)
  assert.equal(session.getSession('paper').status, 'stopped')
  assert.equal(stopped.closed.length, 1, 'paper shadow exitPolicy.onStop=close flattened its remaining position')
  assert.equal(Boolean(paper.loadState('paper').positions.SOLUSDT), false)
  // Same口径 as the primary: a flatten AFTER stop() is not counted in trades
  // (the position is closed, review is built; session.trades stays at the
  // trades closed while the paper shadow was running).
  assert.equal(session.getSession('paper').trades, 1, 'stop-after flatten is not counted (same口径 as primary)')
  assert.equal(session.getSession('paper').review?.stopReason, 'manual')
  assert.equal(JSON.stringify(paper.loadState()), liveBeforeStop, 'live ledger untouched by paper shadow stop/flatten')
  assert.equal(JSON.stringify(session.getSession()), liveSessionBeforeStop, 'live session untouched by paper shadow stop')
  assert.equal(session.getSession().status, 'running')

  // stopping the live primary must NOT stop the paper shadow (paper keeps trading).
  // Restart paper shadow (it was stopped above) and stop the live primary session.
  session.start({ profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40, equity: paper.loadState('paper').equity }, 'paper')
  const paperRun2 = session.getSession('paper').runId
  session.stop('manual', 100000)
  assert.equal(session.getSession().status, 'stopped')
  assert.equal(session.getSession('paper').status, 'running')
  const item3 = markItem({ key: 'ETHUSDT', label: 'ETH', price: 3000, stop: 2800, target1: 3300, target2: 3500 })
  const r4 = await engine.runPaperShadowTick({ instruments: [item3], config: loadConfig(), marks: { ETHUSDT: 3000 }, now: NOW + 5000, yuanxi: null, paperRunId: paperRun2 })
  assert.equal(r4.ran, true, 'paper shadow still runs after live primary stopped')
  assert.ok(paper.loadState('paper').positions.ETHUSDT, 'paper shadow opened while live session stopped')
  assert.equal(session.getSession().status, 'stopped', 'live session remains stopped')
})

test('buildDualView / runControlView: two tracks with independent equity/sessions/counters; legacy top-level session/progress = primary live; paper-only/live-only compatible', async () => {
  reset()
  writeConfig({ mode: 'live', liveEnabled: true, parallelPaper: true })
  // live primary: open ETH position + 1 trade; paper shadow: distinct equity/open/trades.
  session.start({ profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40, equity: 100000 })
  writeLiveLedger({ equity: 100500, positions: { [ETH]: livePosition({ key: ETH }) } })
  paper.resetState(1000, 'paper')
  session.start({ profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40, equity: 1000 }, 'paper')
  const sid = session.getSession('paper').runId
  await engine.runPaperShadowTick({ instruments: [markItem({ key: BTC, price: 60000 })], config: loadConfig(), marks: { [BTC]: 60000 }, now: NOW, yuanxi: null, paperRunId: sid })
  // a fresh snapshot (marks) so runControlView can value both books.
  writeJson('last-snapshot.json', {
    ts: NOW - 1000,
    instruments: [
      { key: BTC, label: 'BTC', price: 60000, dataQuality: 'live', evidence: { barStart: NOW - 60_000, source: 'okx-swap' } },
      { key: ETH, label: 'ETH', price: 3000, dataQuality: 'live', evidence: { barStart: NOW - 60_000, source: 'okx-swap' } },
    ],
    stats: { equity: 100000, openPositions: [] },
  })
  engine.lastGood({ fromDisk: true })
  const view = engine.runControlView({ now: NOW + 1000 })
  assert.equal(view.dual.enabled, true)
  assert.equal(view.dual.primary, 'live')
  assert.equal(view.dual.parallelPaper, true)
  assert.equal(view.dual.paperShadow, true)
  assert.equal(view.primary, 'live')
  // top-level legacy fields = live primary
  assert.equal(view.session.runId, session.getSession().runId)
  assert.equal(view.progress.positionsCount, 1)
  assert.equal(view.sessions.live.primary, true)
  assert.equal(view.sessions.live.running, true)
  assert.equal(view.sessions.live.positionsCount, 1)
  assert.equal(view.sessions.live.session.runId, session.getSession().runId)
  // paper shadow separate
  assert.equal(view.sessions.paper.primary, false)
  assert.equal(view.sessions.paper.source, 'shadow')
  assert.equal(view.sessions.paper.running, true)
  assert.equal(view.sessions.paper.opens, 1)
  assert.equal(view.sessions.paper.trades, 0)
  assert.equal(view.sessions.paper.positionsCount, 1)
  assert.equal(view.sessions.paper.session.runId, session.getSession('paper').runId)
  assert.notEqual(view.sessions.paper.equity, view.sessions.live.equity, 'independent equity ledgers')
  assert.equal(view.sessions.paper.ledger, 'paper-parallel')
  assert.equal(view.sessions.live.ledger, 'primary')
  assert.equal(view.sessions.paper.loop.shared, true)
  assert.equal(view.sessions.live.loop.shared, true)
  assert.equal(view.sessions.paper.progress.startedAt, session.getSession('paper').startedAt)
  assert.equal(view.sessions.live.progress.startedAt, session.getSession().startedAt)
  // /snapshot cache route + /session + /close expose sessions/dual (source assertions)
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  assert.match(index, /sessions: fresh\.sessions,\s+dual: fresh\.dual/)
  assert.match(index, /endpoint\('session', async \(\) => \{[\s\S]{0,400}dual: fresh\.dual/)
})

test('API source: /start?target=both requires confirm + live readiness + rejects live positions; /stop,/close target=paper only touch paper shadow; tick runs shadow and attaches sessions/dual', () => {
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  const engineSrc = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
  // /start target both explicit + confirm + readiness + no silent flatten
  assert.match(index, /if \(target === 'both'\) return await startBothTrack\(url\)/)
  assert.match(index, /confirm_required[\s\S]{0,220}confirm=1/)
  assert.match(index, /liveTradingReadiness\(probe, process\.env\)/)
  assert.match(index, /live_positions_require_flatten[\s\S]{0,260}不会静默平仓/)
  assert.match(index, /migratePaperToShadow\(\{ overwrite: true \}\)/)
  assert.match(index, /saveConfig\(\{ trading: \{ mode: 'live', liveEnabled: true, parallelPaper: true \} \}\)/)
  // /start target=live must not silently switch paper->live
  assert.match(index, /target === 'live' && targetConfig\.trading\?\.mode !== 'live'[\s\S]{0,160}live_mode_required/)
  // /stop target paper -> stopPaperShadow only; /close target paper -> closePaperShadow only
  assert.match(index, /target === 'paper' && dual[\s\S]{0,220}stopPaperShadow\(reason\)/)
  assert.ok(index.includes("const paperTrades = await closePaperShadow(key ? [key] : ['all'], 'manual-close')"), 'close target=paper calls closePaperShadow only')
  assert.ok(index.includes("if (target === 'paper') {"), 'close target=paper branch')
  assert.match(index, /target === 'both'[\s\S]{0,200}closePaperShadow[\s\S]{0,200}closePaper\(/)
  // engine tick: shadow runs when dual; primary live block skipped if dual & venue not armed; snapshot/runControl attach sessions/dual
  assert.match(engineSrc, /if \(tick && dualCfg\) \{[\s\S]{0,500}runPaperShadowTick\(/)
  assert.match(engineSrc, /tick && live && instruments\.length && !\(dualCfg && !venue\.live\)/)
  assert.match(engineSrc, /sessions: dualView\.sessions,\s+dual: dualView\.dual/)
  assert.match(engineSrc, /export async function runPaperShadowTick/)
  assert.match(engineSrc, /export async function closePaperShadow/)
  assert.match(engineSrc, /export async function stopPaperShadow/)
  // paper shadow never calls live order/venue paths
  const shadowBlockStart = engineSrc.indexOf('export async function runPaperShadowTick')
  const nextExport = engineSrc.indexOf('\nexport ', shadowBlockStart + 20)
  const shadowBody = engineSrc.slice(shadowBlockStart, nextExport > shadowBlockStart ? nextExport : shadowBlockStart + 9000)
  assert.equal(/submitProposal|closeSelected|closeEverything\(/.test(shadowBody), false, 'paper shadow must not call live order/close paths')
  assert.equal(/orders\.json|reject-cooldowns/.test(shadowBody), false, 'paper shadow must not write live order/cooldown files')
})
