#!/usr/bin/env node
/**
 * Headless D-01 paper runner for the YUANSHI integration.
 *
 * It uses the same engine/paper/risk modules as the DSH plugin: the only
 * difference is that it starts and ticks the paper session from a terminal
 * instead of the cockpit loop. It refuses live trading; real orders still go
 * through the existing D-01 plugin flow.
 *
 *   node scripts/yuanshi-paper-runner.mjs --profit 2 --loss 1 --hours 4 --trades 40
 *   node scripts/yuanshi-paper-runner.mjs --tick-seconds 15 --once
 */
import { acquireLock, releaseLock, isLockHeld } from '../packages/d01-quant/quant/runtime-lock.js'
import { loadConfig } from '../packages/d01-quant/quant/config.js'
import { getSession, start as startSession, stop as stopSession } from '../packages/d01-quant/quant/session.js'
import { snapshot } from '../packages/d01-quant/quant/engine.js'
import { loadState } from '../packages/d01-quant/quant/paper.js'
import { resolveYuanxiConfig } from '../packages/d01-quant/quant/yuanxi/provider.js'

const argv = process.argv.slice(2)
function arg(name, fallback = null) {
  const index = argv.indexOf(`--${name}`)
  if (index >= 0 && index + 1 < argv.length && !argv[index + 1].startsWith('--')) return argv[index + 1]
  return fallback
}
function flag(name) { return argv.includes(`--${name}`) }
function positive(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}
function log(event, extra = {}) {
  const row = { at: new Date().toISOString(), event, ...extra }
  console.log(JSON.stringify(row))
}
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

function defaultTickSeconds(config) {
  const yx = resolveYuanxiConfig(config)
  // engine=macro reads the deployed live forecast file for a UTC 4h/8h/12h/24h
  // slot: 20s ticks keep the runner responsive around the boundary + grace
  // window without hammering the macro state files (mtime/size cached).
  if (yx.engine === 'macro') return 20
  if (yx.engine !== 'mtf') return 60
  if (yx.timeframe === '3m' || yx.timeframe === '5m') return 15
  if (yx.timeframe === '15m') return 20
  if (yx.timeframe === '1h') return 45
  return 60
}

const config = loadConfig()
const trading = config.trading ?? {}
if (trading.mode === 'live') {
  log('fatal', { error: 'paper runner 拒绝在 trading.mode=live 下运行；实盘请使用 D-01 面板原有流程' })
  process.exit(2)
}
if (!config.yuanxi?.enabled) {
  log('fatal', { error: 'yuanxi.enabled=false；先用 scripts/start-yuanshi-paper.ps1 或在配置中启用并选择 engine' })
  process.exit(2)
}

const lock = acquireLock()
if (!lock.acquired) {
  log('fatal', { error: `状态目录已被另一个 D-01 实例持有（pid ${lock.holder?.pid ?? 'unknown'}）；先停止 DSH 面板中的量化实例` })
  process.exit(3)
}

const tickSeconds = Math.max(5, Math.min(300, Math.round(positive(arg('tick-seconds'), defaultTickSeconds(config)))))
const once = flag('once')
const goals = {
  profitPct: positive(arg('profit'), 2),
  lossPct: positive(arg('loss'), 1),
  hours: positive(arg('hours'), 24),
  maxTrades: Math.round(positive(arg('trades'), 40)),
}
const paper = loadState()
const equity = Number(paper.equity) || Number(paper.startEquity) || 100000
let session = getSession()
if (session.status !== 'running') {
  const started = startSession({ ...goals, equity, extreme: false })
  if (!started.ok) {
    releaseLock()
    log('fatal', { error: started.error ?? 'session start failed' })
    process.exit(4)
  }
  session = started.session
  log('session-started', { runId: session.runId, goals: session.goals, equity })
} else {
  log('session-adopted', { runId: session.runId, goals: session.goals, equity })
}
log('runner-started', {
  pid: process.pid,
  tickSeconds,
  engine: resolveYuanxiConfig(config).engine,
  timeframe: resolveYuanxiConfig(config).timeframe,
  horizonBars: resolveYuanxiConfig(config).horizonBars,
  tradingMode: trading.mode ?? 'paper',
})

let stopping = false
async function finish(reason = 'manual') {
  if (stopping) return
  stopping = true
  try {
    const current = getSession()
    if (current.status === 'running') {
      const state = loadState()
      const result = stopSession(reason, Number(state.equity) || equity)
      log('session-stopped', { reason, runId: result?.session?.runId ?? current.runId })
    }
  } catch (error) {
    log('stop-error', { error: String(error?.message ?? error).slice(0, 200) })
  }
  try { releaseLock() } catch { /* best effort */ }
  process.exit(0)
}
process.on('SIGINT', () => { void finish('manual') })
process.on('SIGTERM', () => { void finish('manual') })

let ticks = 0
while (!stopping) {
  if (!isLockHeld()) {
    log('lock-lost', { error: 'runtime lock no longer held; exiting without further ticks' })
    break
  }
  const current = getSession()
  if (current.status !== 'running') {
    log('session-ended', { runId: current.runId, stopReason: current.stopReason ?? null })
    break
  }
  try {
    const startedAt = Date.now()
    const snap = await snapshot({ tick: true })
    ticks += 1
    const positions = Object.keys(snap?.stats?.openPositions ?? {}).length
    const failed = Array.isArray(snap?.failures) ? snap.failures.length : 0
    log('tick', {
      n: ticks,
      ms: Date.now() - startedAt,
      equity: Number(snap?.stats?.equity ?? NaN),
      openPositions: positions,
      running: snap?.session?.status === 'running',
      failures: failed,
      yuanxi: snap?.yuanxi ? { engine: snap.yuanxi.engine ?? 'ys', signals: snap.yuanxi.signals?.length ?? 0, error: snap.yuanxi.error ?? null } : null,
    })
  } catch (error) {
    log('tick-error', { error: String(error?.message ?? error).slice(0, 300) })
  }
  if (once) break
  const after = getSession()
  if (after.status !== 'running') {
    log('session-ended', { runId: after.runId, stopReason: after.stopReason ?? null })
    break
  }
  await sleep(tickSeconds * 1000)
}
if (once) {
  try { releaseLock() } catch { /* best effort */ }
  process.exit(0)
}
try { releaseLock() } catch { /* best effort */ }
process.exit(0)
