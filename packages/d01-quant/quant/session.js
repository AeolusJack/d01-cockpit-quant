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
import { fullCloseTrades, partialCloseTrades, summarizeTrades, summarizePartialTrades, tradeNet } from './trade-stats.js'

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
  const drawdownPct = peak > 0 ? ((equity - peak) / peak) * 100 : 0
  const elapsedHours = (Date.now() - (state.startedAt ?? Date.now())) / 3600000
  let reason = null
  // Extreme mode is a data-collection mode: a hit target or a blown budget is
  // information, not a reason to switch the machine off. Only time stops it.
  // Positions still exit on their own stops/targets — the run just keeps going.
  if (elapsedHours >= state.goals.hours) reason = 'time'
  else if (state.extreme) reason = null
  else if (changePct >= state.goals.profitPct) reason = 'profit'
  // 1.0.109: trigger the configured loss limit on EITHER baseline loss or
  // peak-to-equity drawdown (real equity is passed in live mode). Previously a
  // baseline mismatch (paper 5.10 vs real 4.37) let a -14% real loss run past a
  // configured 12% stop without stopping the session.
  else if (changePct <= -state.goals.lossPct || drawdownPct <= -state.goals.lossPct) reason = 'loss'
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
 * 1.0.119: a goal stop (profit/loss/time) happens BEFORE the flatten closes the
 * positions, so the session is already `stopped` when closePaperShadow records
 * the trades; noteTrades() no-ops for stopped sessions and the review ended up
 * with trades:0 / opens:7 even though seven closes were in the ledger. Count
 * those stop-flatten closes explicitly (and keep review.trades in sync).
 */
export function recordClosedTrades(count = 1, account = '') {
  const state = read(account)
  const n = Math.max(0, Math.floor(Number(count) || 0))
  if (!n) return state
  const trades = (state.trades ?? 0) + n
  const next = { ...state, trades }
  if (state.review) next.review = { ...state.review, trades: Math.max(Number(state.review.trades) || 0, trades) }
  return write(next, account)
}

/** Legacy repair: raise a stopped session's trades/review count to the ledger count. */
export function finalizeTrades(count, account = '') {
  const state = read(account)
  const target = Math.max(0, Math.floor(Number(count) || 0))
  if ((state.trades ?? 0) >= target) return state
  const next = { ...state, trades: target }
  if (state.review) next.review = { ...state.review, trades: Math.max(Number(state.review.trades) || 0, target) }
  return write(next, account)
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
export function buildReview({ session, summary, events = [], instruments = [], trades: ledgerTrades = null } = {}) {
  const now = Date.now()
  const base = session?.baselineEquity ?? summary?.equity ?? 0
  const equity = summary?.equity ?? base
  const pnl = Number((equity - base).toFixed(4))
  const pnlPct = base ? Number(((pnl / base) * 100).toFixed(3)) : 0
  const since = session?.startedAt ?? 0
  // Full round trips only. Partial risk cuts are reported separately; mixing
  // them in made the win rate look like ~7% and taught the wrong lessons.
  const sourceTrades = Array.isArray(ledgerTrades) ? ledgerTrades : (Array.isArray(summary?.recentTrades) ? summary.recentTrades : [])
  const allSince = sourceTrades.filter(t => (t.closedAt ?? t.at ?? now) >= since)
  const trades = fullCloseTrades(allSince)
  const partialSince = partialCloseTrades(allSince)
  const stats = summarizeTrades(trades)
  const partialStats = summarizePartialTrades(allSince)
  const wins = trades.filter(t => tradeNet(t) > 0)
  const losses = trades.filter(t => tradeNet(t) < 0)
  const breakeven = trades.filter(t => tradeNet(t) === 0)
  const profitFactor = stats.profitFactor
  const pnlValues = t => tradeNet(t)
  const byRegime = {}
  const bySide = {}
  const bySymbol = {}
  const byStrategy = {}
  const addBucket = (map, key, trade) => {
    if (key == null || key === '') return
    const b = map[key] ?? { n: 0, pnl: 0, wins: 0 }
    b.n += 1; b.pnl += pnlValues(trade); if (pnlValues(trade) > 0) b.wins += 1; map[key] = b
  }
  for (const trade of trades) {
    addBucket(byRegime, trade.regime ?? 'unknown', trade)
    addBucket(bySide, trade.side ?? 'unknown', trade)
    addBucket(bySymbol, trade.key ?? 'unknown', trade)
    addBucket(byStrategy, (trade.strategyIds ?? [])[0] ?? 'unknown', trade)
  }
  const asRows = map => Object.entries(map).map(([k, b]) => ({ key: k, n: b.n, pnl: Number(b.pnl.toFixed(4)), wins: b.wins, winRate: b.n ? Number((b.wins / b.n * 100).toFixed(1)) : null, avg: b.n ? Number((b.pnl / b.n).toFixed(4)) : null })).sort((a, b) => a.pnl - b.pnl)
  const best = [...trades].sort((a, b) => pnlValues(b) - pnlValues(a))[0] ?? null
  const worst = [...trades].sort((a, b) => pnlValues(a) - pnlValues(b))[0] ?? null
  const stopMap = {
    profit: '达到止盈目标', loss: '触达亏损上限', time: '计划周期结束', trades: '达到平仓笔数上限', manual: '手动停止',
    running: '运行中周期复盘', 'risk-negative': '风险监控停止（多个负向信号同时触发）', 'risk-positive': '风险监控落袋停止',
    'risk-negative-single': '风险监控停止', 'risk-positive-single': '风险监控落袋停止',
  }
  const stopReason = session?.stopReason ?? (session?.status === 'running' ? 'running' : 'manual')
  const reasonText = stopMap[stopReason] ?? '停止'

  const ruleWeight = new Map()
  const ruleHits = new Map()
  for (const item of instruments ?? []) {
    for (const contribution of item.signal?.contributions ?? []) {
      if (!contribution.direction) continue
      ruleHits.set(contribution.id, (ruleHits.get(contribution.id) ?? 0) + 1)
      ruleWeight.set(contribution.id, (ruleWeight.get(contribution.id) ?? 0) + (contribution.weight ?? 0))
    }
  }
  const strategies = [...ruleHits.entries()].map(([id, hits]) => ({ id, hits, weight: Number(((ruleWeight.get(id) ?? 0) / hits).toFixed(3)) })).sort((a, b) => b.hits - a.hits)

  const openCount = summary?.openPositions?.length ?? 0
  const findings = []
  if (strategies.length) findings.push(`这一轮真正在投票的是：${strategies.slice(0, 3).map(r => r.id).join(' · ')}（按命中次数排序，全部 ${strategies.length} 条规则参与过）。`)
  findings.push(`${reasonText}：本轮从 ${Number(base).toFixed(2)} 到 ${Number(equity).toFixed(2)}，${pnl >= 0 ? '盈利' : '亏损'} ${Math.abs(pnl).toFixed(2)} U（${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}%）。`)
  findings.push(`完整回合 ${trades.length} 笔（胜 ${stats.wins} / 负 ${stats.losses} / 平 ${stats.breakeven}），胜率 ${stats.winRate ?? '—'}%，盈亏比 ${profitFactor ?? '—'}，期望 ${stats.expectancy ?? '—'} U/笔；另有 ${partialSince.length} 次部分减仓（${partialStats.net} U，单独统计，不计入胜负）。`)
  if (stats.fees > 0) findings.push(`完整回合费用/滑点合计 ${stats.fees.toFixed(2)} U，净盈亏 ${stats.net.toFixed(2)} U；成本占毛利比需持续跟踪。`)
  if (trades.length === 0) findings.push(openCount > 0 ? `本轮还没有完整回合，浮动盈亏来自 ${openCount} 个持仓；不把部分减仓当交易样本。` : '本轮尚未产生完整回合。')
  const symRows = asRows(bySymbol)
  const weakSym = symRows.filter(r => r.n >= 3 && r.pnl < 0).slice(0, 3)
  if (weakSym.length) findings.push(`亏损集中的标的：${weakSym.map(r => `${r.key} ${r.n} 笔 ${r.winRate}% 胜 / ${r.pnl}U`).join('；')} → 已进入失败经验/亏损保护候选。`)
  const regRows = asRows(byRegime)
  if (regRows.length > 1) findings.push(`regime 最好「${regRows.at(-1).key}」${regRows.at(-1).pnl}U；最差「${regRows[0].key}」${regRows[0].pnl}U（${regRows[0].n} 笔，胜率 ${regRows[0].winRate}%）。`)
  if (best && pnlValues(best) !== 0) findings.push(`最好一笔：${best.label ?? best.key} ${best.side === 'long' ? '多' : '空'} +${pnlValues(best).toFixed(2)}U（${best.reason ?? '—'}）。`)
  if (worst && pnlValues(worst) < 0) findings.push(`最差一笔：${worst.label ?? worst.key} ${worst.side === 'long' ? '多' : '空'} ${pnlValues(worst).toFixed(2)}U（${worst.reason ?? '—'}）。`)
  const bySideRows = asRows(bySide)
  for (const row of bySideRows.filter(r => r.n >= 5 && r.pnl < 0).slice(0, 2)) findings.push(`${row.key === 'long' ? '做多' : '做空'}方向：${row.n} 笔，胜率 ${row.winRate}%，净 ${row.pnl}U → 失败经验已记录，方向/仓位需收敛。`)
  if (openCount > 0) findings.push(`当前仍有 ${openCount} 个持仓；部分减仓/移动止损是管理动作，不改变完整回合的统计口径。`)

  const nextIdeas = []
  if (pnlPct >= (session?.goals?.profitPct ?? 3)) nextIdeas.push('目标达成：不要放大倍数；把已证明有效的模式写入正经验，并把亏损模式继续拉黑一段时间。')
  else if (pnlPct <= -(session?.goals?.lossPct ?? 2)) nextIdeas.push('触达亏损上限：优先暂停亏损标的/方向，检查 flip 与重复减仓，不要靠加仓回本。')
  else nextIdeas.push('未到边界：继续积累完整回合；每 30 分钟复盘一次，按失败经验自动缩圈（标的/方向/成本）。')
  nextIdeas.push('正经验须过正反镜像并可复现才晋级；失败经验进入失败记忆与亏损保护，不删除。')

  return {
    at: now, reviewedAt: now, periodic: session?.status === 'running', reviewKey: `${session?.runId ?? ''}:${now}`,
    sessionStartedAt: session?.startedAt ?? null, stopReason, reasonText,
    startedAt: session?.startedAt ?? null, endedAt: now,
    hours: session?.startedAt ? Number(((now - session.startedAt) / 3600000).toFixed(2)) : 0,
    goals: session?.goals ?? { ...DEFAULT_GOALS },
    baselineEquity: base, equity, pnl, pnlPct,
    trades: stats.n, wins: stats.wins, losses: stats.losses, breakeven: stats.breakeven, partialCloses: partialSince.length, partialPnl: partialStats.net,
    winRate: stats.winRate == null ? null : Number(stats.winRate.toFixed(1)),
    profitFactor, expectancy: stats.expectancy, fees: stats.fees, net: stats.net,
    byRegime: asRows(byRegime).map(r => ({ regime: r.key, n: r.n, pnl: Number(r.pnl.toFixed(2)), winRate: r.winRate, wins: r.wins, avg: r.avg })),
    bySide: asRows(bySide), bySymbol: asRows(bySymbol), byStrategy: asRows(byStrategy),
    findings, nextIdeas, strategies, instrumentsWatched: instruments?.length ?? 0,
    statsBasis: 'full-round-trips-only; partial risk cuts reported separately',
  }
}

export function saveReview(review, account = '') {
  const state = read(account)
  return write({ ...state, review }, account)
}
