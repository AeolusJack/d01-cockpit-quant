/**
 * Dual-track session/ledger helpers (task-54): live primary + parallel paper shadow.
 *
 * Design (deliberately conservative for real money):
 *  - `trading.mode === 'live' && trading.parallelPaper === true` = both tracks.
 *    The live track keeps the legacy files (`session.json`, `paper.json` as the
 *    live mirror) and the existing venue/order/reconcile/cooldown path.
 *  - The paper shadow uses separate files: `session-paper.json`,
 *    `paper-parallel.json` and its own audit log `execution-paper.json`. It never
 *    writes orders.json / reject-cooldowns.json / live let alone a venue.
 *  - paper-only (mode paper) and live-only (mode live, no parallelPaper) keep
 *    their old single-track behaviour byte-for-byte.
 *  - The same active model / one inference loop / same forecasts feed both; the
 *    engine executes the paper shadow from the same evaluated instruments.
 *
 * This module only builds read-only views + a safe one-time file migration; the
 * shadow tick itself lives in engine.js (runPaperShadowTick).
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from './config.js'
import * as paper from './paper.js'
import { getSession, progressOf, sessionView } from './session.js'
import { venueInfo } from './execution.js'
import { stateDir } from './paths.js'

export const PAPER_SESSION_FILE = 'session-paper.json'
export const PAPER_LEDGER_FILE = 'paper-parallel.json'
export const PAPER_EXECUTION_FILE = 'execution-paper.json'

export function dualEnabled(config = loadConfig()) {
  return config?.trading?.mode === 'live' && config?.trading?.parallelPaper === true
}

export function primaryTrackOf(config = loadConfig()) {
  return config?.trading?.mode === 'live' ? 'live' : 'paper'
}

/**
 * Keep the current paper run as the parallel paper shadow.
 * `overwrite:true` re-copies the current paper primary over an older shadow
 * (first enable from paper-only is authoritative); default false is idempotent
 * and never overwrites an existing shadow.
 */
export function migratePaperToShadow({ overwrite = false } = {}) {
  const dir = stateDir()
  mkdirSync(dir, { recursive: true })
  const out = { migratedSession: false, migratedLedger: false, shadowSession: false, shadowLedger: false }
  const sessionSrc = join(dir, 'session.json')
  const sessionDst = join(dir, PAPER_SESSION_FILE)
  const ledgerSrc = join(dir, 'paper.json')
  const ledgerDst = join(dir, PAPER_LEDGER_FILE)
  if ((overwrite || !existsSync(sessionDst)) && existsSync(sessionSrc)) {
    copyFileSync(sessionSrc, sessionDst)
    out.migratedSession = true
  }
  if ((overwrite || !existsSync(ledgerDst)) && existsSync(ledgerSrc)) {
    copyFileSync(ledgerSrc, ledgerDst)
    out.migratedLedger = true
  }
  out.shadowSession = existsSync(sessionDst)
  out.shadowLedger = existsSync(ledgerDst)
  return out
}

export function shadowFiles() {
  const dir = stateDir()
  return {
    session: join(dir, PAPER_SESSION_FILE),
    ledger: join(dir, PAPER_LEDGER_FILE),
    execution: join(dir, PAPER_EXECUTION_FILE),
    exists: existsSync(join(dir, PAPER_SESSION_FILE)) || existsSync(join(dir, PAPER_LEDGER_FILE)),
  }
}

function inactiveTrack(key, primary, sharedLoop, note) {
  return {
    key, active: false, running: false, primary: Boolean(primary), source: 'inactive', ledger: null,
    session: null, progress: null, stats: null,
    equity: null, pnl: null, opens: 0, trades: 0, closedTrades: 0, positionsCount: 0,
    startedAt: null, endsAt: null, goals: null, maxTrades: null,
    loop: sharedLoop, note,
  }
}

function activeTrack({ key, primary, source, ledger, account, marks, now, sharedLoop }) {
  const state = paper.loadState(account)
  const summary = paper.summarise(state, marks)
  const session = getSession(account)
  const open = summary.openPositions ?? []
  const positionsCount = open.length
  const inheritedPositions = session.startedAt
    ? open.filter(position => Number(position.openedAt ?? 0) < Number(session.startedAt)).length
    : 0
  const progress = progressOf(session, summary.equity, { positionsCount, inheritedPositions, now })
  const view = sessionView(session, { positionsCount, inheritedPositions, now })
  const running = session.status === 'running'
  const baseline = Number(session.baselineEquity ?? summary.equity ?? 0)
  const runPnl = Number.isFinite(Number(summary.equity)) && Number.isFinite(baseline) ? Number((Number(summary.equity) - baseline).toFixed(4)) : null
  return {
    key, active: true, running, primary: Boolean(primary), source, ledger,
    session: view, progress, stats: summary,
    // 1.0.122: pnl = CURRENT RUN pnl (equity - this run's baseline), not lifetime.
    // Restarting training shows 本轮盈亏 from 0; lifetime stays in stats/lifetimePnl.
    equity: summary.equity, pnl: runPnl, lifetimePnl: summary.pnl ?? null, baselineEquity: baseline,
    opens: session.opens ?? 0, trades: session.trades ?? 0, closedTrades: session.trades ?? 0,
    positionsCount,
    inheritedPositions, runPositionsCount: Math.max(0, positionsCount - inheritedPositions),
    startedAt: session.startedAt ?? null,
    endsAt: running && session.startedAt && Number(session.goals?.hours) > 0
      ? Number(session.startedAt) + Number(session.goals.hours) * 3600_000
      : null,
    goals: session.goals ?? null, maxTrades: session.goals?.maxTrades ?? null,
    loop: sharedLoop, note: source === 'shadow' ? 'paper shadow（独立账本/会话；不触真实资金）' : '主轨（旧账本/会话）',
  }
}

/**
 * Read-only view for /snapshot, /session, /close and runControlView.
 * `marks` should be the current price map; `loop` carries the shared loop info.
 */
export function buildDualView({ config = loadConfig(), now = Date.now(), marks = {}, loop = null } = {}) {
  const mode = config?.trading?.mode === 'live' ? 'live' : 'paper'
  const parallelPaper = config?.trading?.parallelPaper === true
  const dual = mode === 'live' && parallelPaper
  let v = null
  try { v = venueInfo() } catch { v = null }
  const liveReady = Boolean(v && (v.live || (v.configured && v.liveEnabled && v.simulated === false)))
  const sharedLoop = {
    shared: true,
    running: Boolean(loop?.running),
    liveState: loop?.liveState ?? null,
    note: '两轨复用同一个 active 模型与同一个推理 loop / forecasts；不启动第二个 loop。',
  }
  const sessions = {}
  if (mode === 'live') {
    sessions.live = activeTrack({ key: 'live', primary: true, source: 'primary', ledger: 'primary', account: '', marks, now, sharedLoop })
    sessions.paper = dual
      ? activeTrack({ key: 'paper', primary: false, source: 'shadow', ledger: 'paper-parallel', account: 'paper', marks, now, sharedLoop })
      : inactiveTrack('paper', false, sharedLoop, '仅实盘（parallelPaper=false）；未启用 paper shadow')
  } else {
    sessions.paper = activeTrack({ key: 'paper', primary: true, source: 'primary', ledger: 'primary', account: '', marks, now, sharedLoop })
    sessions.live = inactiveTrack('live', false, sharedLoop, '仅模拟盘（未开启 live；不会自动开）')
  }
  if (dual && sessions.paper?.active === false) {
    sessions.paper = { ...sessions.paper, note: '双轨已配置但 paper shadow 无会话/账本' }
  }
  return {
    dual: {
      enabled: dual,
      mode,
      primary: mode,
      parallelPaper,
      liveReady,
      liveArmed: Boolean(v?.live),
      paperShadow: dual,
      sharedLoop: true,
      paperLedger: dual ? PAPER_LEDGER_FILE : (mode === 'paper' ? 'paper.json' : null),
      liveLedger: mode === 'live' ? 'paper.json' : null,
      files: { paperSession: PAPER_SESSION_FILE, paperLedger: PAPER_LEDGER_FILE, paperExecution: PAPER_EXECUTION_FILE },
      note: dual
        ? 'live 主轨 + parallel paper shadow；同一模型/loop/forecasts，独立账本/会话/风险；paper 不触真实资金。'
        : (mode === 'paper' ? '仅模拟盘；未开启 live（需显式 /start?target=both 或 activation）' : '仅实盘；parallelPaper 未启用'),
    },
    sessions,
    primary: mode,
  }
}
