/**
 * Run session: start / stop, explicit goals, and the review written when a run ends.
 *
 * A session is the unit of "I turned the machine on". It carries
 * - the goals agreed at start (profit target, loss limit, planned hours),
 * - the baseline equity those goals are measured against,
 * - the stop reason, so a stop is never ambiguous,
 * - the review snapshot produced at stop time.
 *
 * The engine only trades while status === 'running'.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from './paths.js'

const STATE_DIR = stateDir()
const FILE = join(STATE_DIR, 'session.json')
// Parallel paper-shadow session (task-54). The legacy/primary slot keeps
// `session.json`; only the paper shadow uses this second file. Default calls
// (no account argument) are untouched.
const FILE_PAPER = join(STATE_DIR, 'session-paper.json')
function fileFor(account = '') {
  return account === 'paper' ? FILE_PAPER : FILE
}

export const DEFAULT_GOALS = { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 }

const BLANK = {
  status: 'idle',
  // What the user *wants* the machine to do. status is what the process is
  // actually doing; desired survives a crash, a reinstall or a restart, so the
  // runtime can put a run back the way the user left it instead of silently
  // coming back stopped.
  desired: 'stopped',
  // Epoch of the current run. Bumped on every start so a stale tick or a late
  // model result from an old run can never be mistaken for the live run.
  runId: null,
  startedAt: null,
  stoppedAt: null,
  stopReason: null,
  goals: { ...DEFAULT_GOALS },
  // Extreme mode: boundaries other than time do not end the run.
  extreme: false,
  baselineEquity: null,
  peakEquity: null,
  troughEquity: null,
  trades: 0,
  opens: 0,
  review: null,
  history: [],
}

function ensureDir() {
  if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true })
}

function read(account = '') {
  try {
    const parsed = JSON.parse(readFileSync(fileFor(account), 'utf8'))
    const merged = { ...BLANK, ...parsed, goals: { ...DEFAULT_GOALS, ...(parsed.goals ?? {}) } }
    // Files written before `desired` existed only carry status. Infer the
    // intent from it once, so an upgrade does not mistake a live run for a
    // deliberately stopped one.
    if (!('desired' in parsed)) merged.desired = merged.status === 'running' ? 'running' : 'stopped'
    return merged
  } catch {
    return { ...BLANK }
  }
}

function write(state, account = '') {
  ensureDir()
  const file = fileFor(account)
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(state))
  renameSync(tmp, file)
  return state
}

export function getSession(account = '') {
  return read(account)
}

export function start({ profitPct, lossPct, hours, maxTrades, equity, extreme }, account = '') {
  const state = read(account)
  if (state.status === 'running') return { ok: false, error: 'already running', session: state }
  const goals = {
    profitPct: numberOr(profitPct, DEFAULT_GOALS.profitPct),
    lossPct: numberOr(lossPct, DEFAULT_GOALS.lossPct),
    hours: numberOr(hours, DEFAULT_GOALS.hours),
    maxTrades: numberOr(maxTrades, DEFAULT_GOALS.maxTrades),
  }
  const next = {
    ...state,
    status: 'running',
    desired: 'running',
    runId: randomUUID(),
    startedAt: Date.now(),
    stoppedAt: null,
    stopReason: null,
    goals,
    extreme: Boolean(extreme),
    baselineEquity: equity ?? state.baselineEquity ?? null,
    peakEquity: equity ?? null,
    troughEquity: equity ?? null,
    trades: 0,
    opens: 0,
    review: null,
  }
  write(next, account)
  return { ok: true, session: next }
}

function numberOr(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/**
 * Called after every tick with the current equity.
 * Returns { stopped, reason } when a goal boundary is crossed.
 */
export function markEquity(equity, account = '') {
  const state = read(account)
  if (state.status !== 'running') return { stopped: false, session: state }
  const base = state.baselineEquity ?? equity
  const peak = Math.max(state.peakEquity ?? equity, equity)
  const trough = Math.min(state.troughEquity ?? equity, equity)
  const changePct = base ? ((equity - base) / base) * 100 : 0
  const elapsedHours = (Date.now() - (state.startedAt ?? Date.now())) / 3600000
  let reason = null
  // Extreme mode is a data-collection mode: a hit target or a blown budget is
  // information, not a reason to switch the machine off. Only time stops it.
  // Positions still exit on their own stops/targets — the run just keeps going.
  if (elapsedHours >= state.goals.hours) reason = 'time'
  else if (state.extreme) reason = null
  else if (changePct >= state.goals.profitPct) reason = 'profit'
  else if (changePct <= -state.goals.lossPct) reason = 'loss'
  else if (state.trades >= state.goals.maxTrades) reason = 'trades'
  const next = write({ ...state, peakEquity: peak, troughEquity: trough }, account)
  if (reason) return stop(reason, equity, account)
  return { stopped: false, session: next, changePct }
}

/**
 * Put a run back after the runtime that owned it went away (page reload kept
 * the UI, a plugin reinstall replaced the process, the app restarted).
 *
 * Only a run the user *asked* for comes back: `desired` is what start() wrote
 * and only stop() clears it. A run that ended because a goal was hit stays
 * ended, because that stop wrote desired:'stopped' as well.
 *
 * Positions, counters and the baseline survive: the paper book lives in its own
 * file, and the time goal keeps counting from the original start so a restart
 * cannot buy extra hours.
 */
export function resume(reason = 'runtime-restart', equity = null, account = '') {
  const state = read(account)
  if (state.status === 'running') return { ok: false, error: 'already running', session: state }
  if (state.desired !== 'running') return { ok: false, error: 'not-requested', session: state }
  const at = Date.now()
  const next = {
    ...state,
    status: 'running',
    runId: randomUUID(),
    startedAt: state.startedAt ?? at,
    stoppedAt: null,
    stopReason: null,
    review: null,
    resumedAt: at,
    resumeCount: (state.resumeCount ?? 0) + 1,
    history: [...(state.history ?? []), { kind: 'resume', at, reason, equity: equity ?? null }].slice(-20),
  }
  write(next, account)
  return { ok: true, reason, session: next }
}

export function stop(reason, equity, account = '') {
  const state = read(account)
  if (state.status !== 'running') return { stopped: false, session: state }
  const stoppedAt = Date.now()
  // One atomic write: the previous double-write left a window where the file
  // said 'stopped' before the history entry had landed, so a crash or a reader
  // in between saw a stop with no record of why. Building the whole next state
  // first keeps the stop and its history entry in the same rename.
  const next = {
    ...state,
    status: 'stopped',
    desired: 'stopped',
    stoppedAt,
    stopReason: reason ?? 'manual',
    review: null,
    history: [
      ...(state.history ?? []),
      {
        startedAt: state.startedAt,
        stoppedAt,
        reason: reason ?? 'manual',
        goals: state.goals,
        baselineEquity: state.baselineEquity,
        equity: equity ?? null,
        runId: state.runId ?? null,
      },
    ].slice(-20),
  }
  write(next, account)
  return { stopped: true, reason: next.stopReason, runId: next.runId, session: next }
}

export function noteTrade(account = '') {
  const state = read(account)
  if (state.status !== 'running') return state
  return write({ ...state, trades: (state.trades ?? 0) + 1 }, account)
}

/**
 * Count several closed trades at once (manual close / flatten helper). Only a
 * running session counts: a flatten after stop() or after the session was
 * already stopped must not inflate the finished run. Returns the session state
 * (unchanged when not running).
 */
export function noteTrades(count = 1, account = '') {
  const state = read(account)
  if (state.status !== 'running') return state
  const n = Math.max(0, Math.floor(Number(count) || 0))
  if (!n) return state
  return write({ ...state, trades: (state.trades ?? 0) + n }, account)
}

/**
 * Risk de-risk / profit-lock only close a *portion* of a position. They are
 * real realized P&L, but they are not a completed round trip: they must not
 * inflate `trades` (the "已平仓" counter and maxTrades cap). Count them in a
 * separate `partialCloses` counter so the UI can explain them.
 */
export function notePartial(count = 1, account = '') {
  const state = read(account)
  if (state.status !== 'running') return state
  const n = Math.max(0, Math.floor(Number(count) || 0))
  if (!n) return state
  return write({ ...state, partialCloses: (state.partialCloses ?? 0) + n }, account)
}

/** Exact correction for the running session's `partialCloses` from the book. */
export function setPartial(count, account = '') {
  const state = read(account)
  if (state.status !== 'running') return state
  const target = Math.max(0, Math.floor(Number(count) || 0))
  if ((state.partialCloses ?? 0) === target) return state
  return write({ ...state, partialCloses: target }, account)
}

/**
 * Exact correction for the running session's `trades` counter from the book
 * (e.g. legacy over-count where risk partial closes were counted as trades).
 * Only while running; stopped runs are never rewritten.
 */
export function setTrades(count, account = '') {
  const state = read(account)
  if (state.status !== 'running') return state
  const target = Math.max(0, Math.floor(Number(count) || 0))
  if ((state.trades ?? 0) === target) return state
  return write({ ...state, trades: target }, account)
}

/**
 * Count an entry. The trade cap only counts closed round trips, so the panel
 * shows entries separately — otherwise a run that just opened positions looks
 * frozen at "0 / 40".
 */
export function noteOpen(account = '') {
  const state = read(account)
  if (state.status !== 'running') return state
  return write({ ...state, opens: (state.opens ?? 0) + 1 }, account)
}

/** Count several entries at once (e.g. pending live entries filled on replay). */
export function noteOpens(count = 1, account = '') {
  const state = read(account)
  if (state.status !== 'running') return state
  const n = Math.max(0, Math.floor(Number(count) || 0))
  if (!n) return state
  return write({ ...state, opens: (state.opens ?? 0) + n }, account)
}

/**
 * Lift `opens` up to a value the book can prove. Only ever raises it: entries
 * the engine failed to count (v1.3.0–v1.6.2 never counted any, because
 * paper.step mutated the book in place) can be recovered from `openedAt`,
 * but a counter that is already higher is left alone.
 */
export function syncOpens(count, account = '') {
  const state = read(account)
  if (state.status !== 'running') return state
  const target = Math.max(0, Number(count) || 0)
  if ((state.opens ?? 0) >= target) return state
  return write({ ...state, opens: target }, account)
}

/**
 * Lift `trades` up to the closed round trips the book can prove for this run.
 * Only ever raises (monotonic), only while running. Used to repair historical
 * under-counting (e.g. manual closes before task-50, when closePaper never
 * called noteTrade; risk partial closes too): every trade with
 * closedAt >= session.startedAt counts. A stopped run is never rewritten, and
 * a counter that is already equal/higher is left alone (no double count with
 * the live noteTrades/events counters).
 */
export function syncTrades(count, account = '') {
  const state = read(account)
  if (state.status !== 'running') return state
  const target = Math.max(0, Math.floor(Number(count) || 0))
  if ((state.trades ?? 0) >= target) return state
  return write({ ...state, trades: target }, account)
}

/**
 * Decorated session view for /snapshot & /session (does not mutate/write the
 * session file). `positionsCount` is the whole current book; inherited positions
 * were opened before this run started; closedTrades === trades (this run,
 * including manual closes); opens counts entries this run.
 */
export function sessionView(session, { positionsCount = null, inheritedPositions = 0, now = Date.now() } = {}) {
  if (!session) return null
  const total = positionsCount == null || !Number.isFinite(Number(positionsCount)) ? null : Math.max(0, Math.floor(Number(positionsCount)))
  const inherited = total == null ? null : Math.min(total, Math.max(0, Math.floor(Number(inheritedPositions) || 0)))
  return {
    ...session,
    closedTrades: session.trades ?? 0,
    partialCloses: Math.max(0, Math.floor(Number(session.partialCloses) || 0)),
    positionsCount: total,
    inheritedPositions: inherited,
    runPositionsCount: total == null || inherited == null ? null : Math.max(0, total - inherited),
    asOf: now,
    serverNow: now,
  }
}

/** Progress towards the goals, for the panel header. */
export function progressOf(session, equity, { positionsCount = null, inheritedPositions = 0, now = Date.now() } = {}) {
  if (!session || session.status !== 'running') return null
  const base = session.baselineEquity ?? equity
  const changePct = base ? ((equity - base) / base) * 100 : 0
  const elapsedHours = (now - (session.startedAt ?? now)) / 3600000
  const total = positionsCount == null || !Number.isFinite(Number(positionsCount)) ? null : Math.max(0, Math.floor(Number(positionsCount)))
  const inherited = total == null ? null : Math.min(total, Math.max(0, Math.floor(Number(inheritedPositions) || 0)))
  const closed = session.trades ?? 0
  return {
    changePct: Number(changePct.toFixed(3)),
    profitTargetPct: session.goals.profitPct,
    lossLimitPct: session.goals.lossPct,
    progressToProfit: Number(Math.max(0, Math.min(1, changePct / session.goals.profitPct)).toFixed(3)),
    progressToLoss: Number(Math.max(0, Math.min(1, -changePct / session.goals.lossPct)).toFixed(3)),
    elapsedHours: Number(elapsedHours.toFixed(2)),
    // Freshness: callers must pass `now` (server ms) so a cached snapshot can be
    // re-projected with the current clock/session instead of showing stale progress.
    startedAt: session.startedAt ?? null,
    asOf: now,
    serverNow: now,
    plannedHours: session.goals.hours,
    trades: closed,
    closedTrades: closed,
    partialCloses: Math.max(0, Math.floor(Number(session.partialCloses) || 0)),
    opens: session.opens ?? 0,
    positionsCount: total,
    inherited: inherited ?? 0,
    runPositionsCount: total == null || inherited == null ? null : Math.max(0, total - inherited),
    maxTrades: session.goals.maxTrades,
    extreme: Boolean(session.extreme),
  }
}

/**
 * Rule-based review, written from the paper book after a stop.
 * It answers: what happened, which regimes paid, and what to change next run.
 */
export function buildReview({ session, summary, events, instruments }) {
  const base = session?.baselineEquity ?? summary?.equity ?? 0
  const equity = summary?.equity ?? base
  const pnl = Number((equity - base).toFixed(2))
  const pnlPct = base ? Number(((pnl / base) * 100).toFixed(3)) : 0
  const since = session?.startedAt ?? 0
  const trades = (summary?.recentTrades ?? []).filter(trade => (trade.closedAt ?? 0) >= since)
  const wins = trades.filter(trade => (trade.pnl ?? 0) > 0)
  const losses = trades.filter(trade => (trade.pnl ?? 0) <= 0)
  const grossWin = wins.reduce((sum, trade) => sum + trade.pnl, 0)
  const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + trade.pnl, 0))
  const profitFactor = grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : null
  const byRegime = {}
  for (const trade of trades) {
    const key = trade.regime ?? 'unknown'
    const bucket = byRegime[key] ?? { n: 0, pnl: 0, wins: 0 }
    bucket.n += 1
    bucket.pnl += trade.pnl ?? 0
    if ((trade.pnl ?? 0) > 0) bucket.wins += 1
    byRegime[key] = bucket
  }
  const best = [...trades].sort((a, b) => (b.pnl ?? 0) - (a.pnl ?? 0))[0] ?? null
  const worst = [...trades].sort((a, b) => (a.pnl ?? 0) - (b.pnl ?? 0))[0] ?? null
  const reasonText = {
    profit: '达到止盈目标',
    loss: '触达亏损上限',
    time: '计划周期结束',
    trades: '达到平仓笔数上限',
    manual: '手动停止',
    'risk-negative': '风险监控停止（多个负向信号同时触发）',
    'risk-positive': '风险监控落袋停止',
    'risk-negative-single': '风险监控停止',
    'risk-positive-single': '风险监控落袋停止',
  }[session?.stopReason ?? 'manual'] ?? '停止'

  // Which rules actually did the work this run: count how often each rule held a
  // non-zero view and how much weight it carried, so the review can say
  // "这一轮真正在用的是趋势回归 + 区间突破" instead of listing all seven.
  const ruleWeight = new Map()
  const ruleHits = new Map()
  for (const item of instruments ?? []) {
    for (const contribution of item.signal?.contributions ?? []) {
      if (!contribution.direction) continue
      ruleHits.set(contribution.id, (ruleHits.get(contribution.id) ?? 0) + 1)
      ruleWeight.set(contribution.id, (ruleWeight.get(contribution.id) ?? 0) + (contribution.weight ?? 0))
    }
  }
  const strategies = [...ruleHits.entries()]
    .map(([id, hits]) => ({ id, hits, weight: Number(((ruleWeight.get(id) ?? 0) / hits).toFixed(3)) }))
    .sort((a, b) => b.hits - a.hits)

  const openCount = summary?.openPositions?.length ?? 0
  const findings = []
  if (strategies.length) {
    const top = strategies.slice(0, 3).map(rule => rule.id).join(' · ')
    findings.push(`这一轮真正在投票的是：${top}（按命中次数排序，全部 ${strategies.length} 条规则参与过）。`)
  }
  findings.push(`${reasonText}：本轮从 ${Math.round(base).toLocaleString('en-US')} 到 ${Math.round(equity).toLocaleString('en-US')}，${pnl >= 0 ? '盈利' : '亏损'} ${Math.abs(pnl).toFixed(0)} U（${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}%）。`)
  if (trades.length === 0) {
    findings.push(openCount > 0
      ? `本轮没有已平仓的成交，上面的盈亏来自 ${openCount} 个仍在持有的仓位（浮动盈亏）；下轮可以把周期放长，或把门槛下调一档让信号更容易触发。`
      : '本轮没有成交：门槛偏严或市场处于观望期，下轮可以下调目标收益、放宽周期，或只做主升阶段。')
  } else {
    findings.push(`成交 ${trades.length} 笔，胜率 ${Math.round((wins.length / trades.length) * 100)}%，盈亏比 ${profitFactor ?? '—'}。`)
    const regimeRows = Object.entries(byRegime).sort((a, b) => b[1].pnl - a[1].pnl)
    if (regimeRows.length) {
      const strong = regimeRows[0]
      const weak = regimeRows[regimeRows.length - 1]
      findings.push(`贡献最大的是「${strong[0]}」阶段（${strong[1].n} 笔，${strong[1].pnl >= 0 ? '+' : ''}${strong[1].pnl.toFixed(0)} U）；最拖后腿的是「${weak[0]}」阶段（${weak[1].n} 笔，${weak[1].pnl >= 0 ? '+' : ''}${weak[1].pnl.toFixed(0)} U）。`)
      if (weak[1].pnl < 0 && weak[0] !== strong[0]) findings.push(`下一轮可以在「${weak[0]}」阶段把仓位减半或直接停手——这类行情里规则的胜率明显偏低。`)
    }
    if (best) findings.push(`最好一笔：${best.label ?? best.key} ${best.side === 'long' ? '多' : '空'}，${(best.pnl ?? 0) >= 0 ? '+' : ''}${(best.pnl ?? 0).toFixed(0)} U（${best.reason ?? '—'}）。`)
    if (worst && (worst.pnl ?? 0) < 0) findings.push(`最差一笔：${worst.label ?? worst.key} ${worst.side === 'long' ? '多' : '空'}，${(worst.pnl ?? 0).toFixed(0)} U（${worst.reason ?? '—'}）——如果止损经常被扫，可以适度放宽到 1.6 倍 ATR。`)
  }
  if (openCount > 0) findings.push(`停止时仍有 ${openCount} 个持仓未平，它们不再受引擎管理，请在面板里按计划处理。`)
  const decisions = (events ?? []).filter(event => event.kind === 'decision').length
  if (decisions > 0) findings.push(`本轮共记录 ${decisions} 次观察决策，可以作为下一轮调门槛的依据。`)
  const nextIdeas = []
  if (pnlPct >= (session?.goals?.profitPct ?? 3)) nextIdeas.push('目标达成：下一轮把止盈目标上调 0.5–1%，或把单笔风险从 1% 降到 0.8% 以保住战果。')
  else if (pnlPct <= -(session?.goals?.lossPct ?? 2)) nextIdeas.push('触达亏损上限：先复盘阶段判断是否滞后，再把单笔风险降到 0.5% 试跑一轮。')
  else nextIdeas.push('未到边界就停止：说明周期设得比行情短，下一轮把周期放宽到 48 小时更合适。')
  nextIdeas.push('把结论写进「我的规则」文件，下一轮让引擎带着你自己的判断开跑。')

  return {
    at: Date.now(),
    sessionStartedAt: session?.startedAt ?? null,
    stopReason: session?.stopReason ?? 'manual',
    reasonText,
    startedAt: session?.startedAt ?? null,
    endedAt: Date.now(),
    hours: session?.startedAt ? Number(((Date.now() - session.startedAt) / 3600000).toFixed(2)) : 0,
    goals: session?.goals ?? { ...DEFAULT_GOALS },
    baselineEquity: base,
    equity,
    pnl,
    pnlPct,
    trades: trades.length,
    winRate: trades.length ? Math.round((wins.length / trades.length) * 100) : null,
    profitFactor,
    byRegime: Object.entries(byRegime).map(([regime, bucket]) => ({
      regime,
      n: bucket.n,
      pnl: Number(bucket.pnl.toFixed(2)),
      winRate: bucket.n ? Math.round((bucket.wins / bucket.n) * 100) : null,
    })),
    findings,
    nextIdeas,
    strategies,
    instrumentsWatched: instruments?.length ?? 0,
  }
}

export function saveReview(review, account = '') {
  const state = read(account)
  return write({ ...state, review }, account)
}
