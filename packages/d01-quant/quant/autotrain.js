/**
 * 自动训练：用模拟盘持续跑，按盈利/回撤自动调风险预算，达标后标记并通知。
 *
 * 它不是“另一个策略”，而是运行台外面的教练：
 * - 只调整风险倍率和训练状态，不直接改用户止损/止盈；
 * - 每次只小步调（±5%~10%），避免一轮行情把参数打飞；
 * - 达到目标或超过最大回撤就停手并留下笔记/消息，等人决定是否继续。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { addNote } from './notes.js'
import { pushMessage } from './messages.js'
import { evolveFromJournal } from './world/strategy-evolve.js'
import { tradeNet, isPartialClose } from './trade-stats.js'
import { computeTradeAttribution } from './attribution.js'

const FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'autotrain.json')
const clamp = (v, min, max) => Math.max(min, Math.min(max, Number(v) || 0))
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)

const DEFAULTS = {
  enabled: false,
  status: 'idle',
  startedAt: null,
  startEquity: null,
  peakEquity: null,
  targetDays: 30,
  targetProfitPct: 8,
  minTrades: 30,
  maxDrawdownPct: 12,
  riskScale: 1,
  lastReviewAt: null,
  lastAdjustAt: null,
  lastNoteAt: null,
  lastDecision: null,
  history: [],
  journal: [],
  journalOffset: 0,
  openPositions: [],
  autoSession: false,
  updatedAt: null,
}

function load() {
  try { return { ...DEFAULTS, ...JSON.parse(readFileSync(FILE, 'utf8')) } } catch { return { ...DEFAULTS } }
}
function save(state) {
  mkdirSync(dirname(FILE), { recursive: true })
  state.history = (state.history ?? []).slice(-60)
  writeFileSync(FILE, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2))
  return state
}

function log(state, action, reason, extra = {}) {
  const entry = { at: new Date().toISOString(), action, reason, riskScale: state.riskScale ?? 1, status: state.status, ...extra }
  state.lastDecision = entry
  state.history = [...(state.history ?? []), entry].slice(-60)
  return entry
}

export function autotrainStatus() { return load() }

/** Remember whether the running paper session was started by training itself. */
export function checkpointAutotrain() {
  const state = load()
  if (state.enabled) save(state)
  return state
}

export function setAutoSession(flag) {
  const state = load()
  state.autoSession = Boolean(flag)
  save(state)
  return state
}

export function startAutotrain(options = {}, equity = null) {
  // 1.0.110: starting/restarting training must NOT wipe the journal/history.
  // The old code built state from DEFAULTS, so clicking "开始训练" erased every
  // prior shadow trade from autotrain.json and reset classic learning evidence
  // to zero. Keep old journal for learning; only the current-run cursor moves.
  const prev = load()
  const resume = prev.enabled === true && prev.status === 'running'
  const prevJournal = Array.isArray(prev.journal) ? prev.journal : []
  const state = {
    ...DEFAULTS,
    ...prev,
    enabled: true,
    status: 'running',
    startedAt: new Date().toISOString(),
    stopReason: null,
    stoppedAt: null,
    startEquity: Number.isFinite(Number(equity)) ? Number(equity) : null,
    peakEquity: Number.isFinite(Number(equity)) ? Number(equity) : null,
    targetDays: clamp(num(options.targetDays, 30), 1, 365),
    targetProfitPct: clamp(num(options.targetProfitPct, 8), 1, 200),
    minTrades: clamp(num(options.minTrades, 30), 1, 10000),
    maxDrawdownPct: clamp(num(options.maxDrawdownPct, 12), 1, 80),
    journal: prevJournal,
    journalOffset: resume ? Math.max(0, Number(prev.journalOffset) || 0) : prevJournal.length,
    history: Array.isArray(prev.history) ? prev.history.slice(-60) : [],
    openPositions: [],
    autoSession: false,
  }
  log(state, 'start', `目标 ${state.targetDays} 天 / 盈利 ${state.targetProfitPct}% / 至少 ${state.minTrades} 笔`, { startEquity: state.startEquity })
  save(state)
  pushMessage({ category: 'system', title: '自动训练已开始', body: `目标 ${state.targetDays} 天 / 盈利 ${state.targetProfitPct}% / 至少 ${state.minTrades} 笔；风险从 ×1.00 起步。`, dedupeKey: `autotrain:start:${state.startedAt}` })
  return state
}

export function stopAutotrain(reason = 'manual') {
  const state = load()
  state.enabled = false
  state.status = reason === 'passed' ? 'passed' : reason === 'failed' ? 'failed' : 'stopped'
  state.stopReason = reason
  state.stoppedAt = new Date().toISOString()
  // A stopped training run is flat: never let a cached position list survive
  // into the next run or the UI.
  state.openPositions = []
  log(state, 'stop', reason === 'passed' ? '人工确认达标' : reason === 'failed' ? '人工判定失败' : '人工停止训练')
  save(state)
  return state
}

/**
 * 1.0.119: the paper-shadow session can stop itself on goal (profit/loss/time/
 * maxTrades) inside runPaperShadowTick/markEquity, without going through
 * /autotrain/stop. The old code only stopped the session, leaving autotrain
 * enabled/running with a stale openPositions snapshot → UI showed
 * "训练中 · 模拟盘未运行" plus a phantom 训练持仓 list. Now the shadow tick
 * (and /autotrain/status reconciliation for legacy stuck states) closes the
 * autotrain run as well: enabled=false, status passed/failed/stopped, stopReason,
 * stoppedAt, and openPositions=[]; progress then reports the stopped status.
 */
export function autoStopAutotrain(reason = 'profit', { equity = null } = {}) {
  const state = load()
  const wasRunning = state.enabled === true || state.status === 'running'
  const status = reason === 'profit' ? 'passed' : reason === 'loss' ? 'failed' : reason === 'time' ? 'stopped' : 'stopped'
  state.enabled = false
  state.status = status
  state.stopReason = reason
  state.stoppedAt = new Date().toISOString()
  state.openPositions = []
  const prog = equity != null && Number.isFinite(Number(equity)) ? progressOf(state, Number(equity)) : null
  const title = reason === 'profit' ? '达到止盈目标，自动停止训练' : reason === 'loss' ? '达到止损目标，自动停止训练' : '训练模拟盘结束，自动停止训练'
  log(state, 'auto_stop', title, { stopReason: reason, equity: prog?.equity ?? null, pnl: prog?.pnl ?? null, pnlPct: prog?.profitPct ?? null })
  save(state)
  if (wasRunning) {
    try {
      pushMessage({
        category: 'system',
        title: reason === 'profit' ? '自动训练达标：已自动停止' : '自动训练已自动停止',
        body: `${title}${prog ? `；权益 ${prog.equity}U，盈亏 ${prog.pnl}U（${prog.profitPct}%）` : ''}；训练持仓已清空，live 主轨未动。`,
        dedupeKey: `autotrain:auto-stop:${state.startedAt}`,
      })
    } catch { /* message best effort */ }
  }
  return state
}

function note(state, text) {
  const result = addNote({ kind: 'review', text, tags: ['自动训练', '复盘'], actors: [], assets: [] })
  if (result.ok) state.lastNoteAt = new Date().toISOString()
  return result
}

/** 每次 tick 前调用：返回本 tick 的风险倍率；收盘后再调用 record 更新。 */
export function autotrainRisk(equity) {
  const state = load()
  if (!state.enabled) return { enabled: false, riskScale: 1, status: state.status }
  if (!Number.isFinite(Number(state.startEquity))) { state.startEquity = num(equity); state.peakEquity = num(equity); save(state) }
  return { enabled: true, riskScale: state.riskScale ?? 1, status: state.status, progress: progressOf(state, equity) }
}

export function progressOf(state, equity) {
  const start = num(state.startEquity, equity)
  const peak = Math.max(num(state.peakEquity, equity), num(equity))
  const profitPct = start ? ((num(equity) - start) / start) * 100 : 0
  const drawdownPct = peak ? ((peak - num(equity)) / peak) * 100 : 0
  const days = state.startedAt ? (Date.now() - Date.parse(state.startedAt)) / 86400000 : 0
  // Progress (profit %, trades, realised PnL, bySource) is for the CURRENT
  // training run only. Journal entries before journalOffset stay in journal for
  // classic-strategy learning, but must not be counted after a capital reset —
  // otherwise changing training capital from 5.85U to e.g. 100/1000U made
  // profitPct explode (equity 100 vs old startEquity 5.85 = +1600%).
  const offset = Math.max(0, Math.min((state.journal ?? []).length, Math.round(num(state.journalOffset, 0))))
  const runJournal = (state.journal ?? []).slice(offset)
  return {
    days: Number(days.toFixed(1)),
    profitPct: Number(profitPct.toFixed(2)),
    drawdownPct: Number(drawdownPct.toFixed(2)),
    targetDays: state.targetDays,
    targetProfitPct: state.targetProfitPct,
    minTrades: state.minTrades,
    maxDrawdownPct: state.maxDrawdownPct,
    riskScale: Number(state.riskScale ?? 1),
    status: state.status,
    equity: Number(num(equity).toFixed(2)),
    startEquity: Number(num(start).toFixed(2)),
    pnl: Number((num(equity) - num(start)).toFixed(2)),
    realizedPnl: Number(runJournal.reduce((sum, trade) => sum + num(trade.pnl), 0).toFixed(2)),
    trades: runJournal.length,
    journalTotal: (state.journal ?? []).length,
    journalOffset: offset,
    bySource: (() => {
      const groups = {}
      for (const trade of runJournal) {
        const key = trade.source === 'live' ? 'live' : 'paper'
        const row = groups[key] ?? { trades: 0, realisedPnl: 0 }
        row.trades += 1
        row.realisedPnl = Number((row.realisedPnl + num(trade.pnl)).toFixed(2))
        groups[key] = row
      }
      return { live: { trades: 0, realisedPnl: 0, ...groups.live }, paper: { trades: 0, realisedPnl: 0, ...groups.paper } }
    })(),
  }
}

/**
 * Pure helper for a capital reset: reset progress baseline (start/peak/now),
 * keep journal for learning but mark old entries as pre-run (journalOffset).
 * Used when the user changes training capital before (re)starting training.
 */
export function applyCapitalReset(state, capital, { now = Date.now(), source = 'custom', liveEquity = null } = {}) {
  const cap = Number(capital)
  const next = { ...state }
  next.startEquity = Number.isFinite(cap) && cap > 0 ? cap : num(state.startEquity, 0)
  next.peakEquity = next.startEquity
  next.startedAt = new Date(now).toISOString()
  next.journalOffset = (state.journal ?? []).length
  next.openPositions = [] // old run's positions must not linger in 训练持仓 after restart
  next.riskScale = 1
  next.lastAdjustAt = null
  next.status = 'running'
  next.enabled = true
  next.capitalSource = source
  next.capitalUsd = next.startEquity
  next.liveEquityAtReset = liveEquity == null ? null : Number(liveEquity)
  const sourceLabel = source === 'custom' ? '自定义' : source === 'keep' ? '保持当前训练资金' : '实盘资金' + (liveEquity != null ? ' ' + Number(liveEquity).toFixed(2) + 'U' : '')
  log(next, 'capital_reset', `训练资金重设为 ${next.startEquity}U（${sourceLabel}）；盈亏/进度从新基准 0 起算，旧 journal 保留用于经典进化`, { capital: next.startEquity, journalOffset: next.journalOffset })
  return next
}

/** Persist a capital reset for autotrain (call after paper ledger was reset). */
export function resetAutotrainCapital(capital, { now = Date.now(), source = 'custom', liveEquity = null } = {}) {
  const state = applyCapitalReset(load(), capital, { now, source, liveEquity })
  save(state)
  pushMessage({ category: 'system', title: '训练资金已重设', body: `新训练基准 ${state.startEquity}U（${source === 'custom' ? '自定义' : '实盘资金'}）；盈利进度/回撤从 0 重新计算，旧学习样本保留。`, dedupeKey: `autotrain:capital:${now}` })
  return state
}

/** 收盘后调用：按本轮结果小步调整风险；达标/超回撤时停手并留痕。 */
export function recordAutotrain({ equity, closed = [], trades = [], openPositions = [], source = 'paper', adjustRisk = true } = {}) {
  const state = load()
  if (!state.enabled) return { ...state, progress: progressOf(state, equity) }
  state.openPositions = (Array.isArray(openPositions) ? openPositions : []).map(position => ({
    key: position.key ?? null,
    label: position.label ?? null,
    side: position.side ?? null,
    entry: num(position.entry),
    price: num(position.price ?? position.lastPrice ?? position.entry),
    qty: num(position.qty),
    notional: num(position.notional),
    // paper ledger's position.unrealised is often a stale 0 between marks;
    // compute from lastPrice so 训练持仓 shows real floating PnL, not +0.00.
    unrealised: num((num(position.lastPrice ?? position.price, num(position.entry)) - num(position.entry)) * num(position.qty) * (position.side === 'short' ? -1 : 1)),
    unrealisedPct: num(position.entry > 0 ? (((num(position.lastPrice ?? position.price, num(position.entry)) - num(position.entry)) / num(position.entry)) * (position.side === 'short' ? -100 : 100)) : 0),
    stop: num(position.stop),
    takeProfit: num(position.takeProfit ?? position.target1 ?? position.targets?.[0]),
    liquidation: num(position.liquidation),
    leverage: num(position.leverage),
    openedAt: position.openedAt ?? null,
    source: position.source ?? 'paper',
  }))
  // 1.0.115: journal rows were only appended for tick closes. Closes done by
  // /autotrain/stop or manual /close bypassed recordAutotrain, and when a
  // capital reset/restart left journal=0 the classic engine had no learning
  // samples at all (candidate generation stopped for days). Build rows through
  // one mapper, recover a lost journal from the paper ledger's real trades, and
  // let the stop/manual routes journal their closes too (see index.js).
  const toJournalRow = (trade, src = source) => ({
      at: trade.closedAt ?? new Date().toISOString(),
      key: trade.key ?? null,
      label: trade.label ?? null,
      side: trade.side ?? null,
      entry: num(trade.entry),
      exit: num(trade.exit),
      qty: num(trade.qty),
      pnl: num(tradeNet(trade)),
      pnlPct: num(trade.pnlPct),
      reason: trade.reason ?? null,
      regime: trade.regime ?? null,
      strategyIds: Array.isArray(trade.strategyIds) ? trade.strategyIds : [],
      notional: num(trade.notional ?? (Number(trade.entry) * Number(trade.qty))),
      contributions: Array.isArray(trade.contributions) ? trade.contributions : [],
      ensemble: trade.ensemble ?? null,
      attribution: trade.attribution ?? computeTradeAttribution({
        contributions: trade.contributions ?? [], side: trade.side,
        pnl: trade.costs?.netPnL ?? trade.netPnL ?? trade.pnl, notional: trade.notional ?? (Number(trade.entry) * Number(trade.qty)), pnlPct: trade.pnlPct,
      }),
      openedAt: trade.openedAt ?? null,
      source: trade.source ?? src,
  })
  const journalKey = row => `${row.at ?? ''}|${row.key ?? ''}|${row.pnl ?? ''}|${row.exit ?? ''}`
  let backfilledJournal = false
  if (adjustRisk && source === 'paper' && !(state.journal?.length) && Array.isArray(trades) && trades.length) {
    const rows = trades.filter(t => t && !isPartialClose(t)).slice(-200).map(t => toJournalRow(t, 'paper'))
    if (rows.length) {
      state.journal = rows
      const runStart = Date.parse(state.lastDecision?.at ?? state.startedAt ?? 0) || 0
      // Trades closed before this training run are learning history, not current
      // run progress: offset them so 本轮 trades/PnL stay at 0 after recovery.
      state.journalOffset = runStart ? rows.filter(r => (Date.parse(r.at ?? 0) || 0) < runStart).length : 0
      state.journalBackfilledAt = new Date().toISOString()
      backfilledJournal = true
    }
  }
  const seenJournal = new Set((state.journal ?? []).map(journalKey))
  for (const trade of (Array.isArray(closed) ? closed : [])) {
    // 1.0.108: dual live-track calls only mirror equity/open positions; never
    // append live cents to the paper training journal or learn from them.
    if (!adjustRisk) break
    if (isPartialClose(trade)) continue
    const row = toJournalRow(trade, source)
    const jk = journalKey(row)
    if (seenJournal.has(jk)) continue
    seenJournal.add(jk)
    const prevLen = state.journal?.length ?? 0
    state.journal = [...(state.journal ?? []), row].slice(-200)
    // 1.0.108: when the 200-row ring drops old rows, shift journalOffset by the
    // same amount. Without this, "current training run" silently dropped the
    // first 32 rows of the ring (wrong trades/realizedPnl/progress).
    const dropped = Math.max(0, prevLen + 1 - 200)
    if (dropped) state.journalOffset = Math.max(0, num(state.journalOffset, 0) - dropped)
  }
  state.peakEquity = Math.max(num(state.peakEquity, equity), num(equity))
  const progress = progressOf(state, equity)
  // result.events carries `pnl` (and costs.netPnL); older code only read
  // `netPnL`, which made every adjustment report "本轮净盈亏 0.00".
  const closedTrades = (Array.isArray(closed) ? closed : []).filter(event => event && !isPartialClose(event) && (event.exit != null || event.closedAt))
  const pnl = closedTrades.reduce((sum, trade) => sum + num(tradeNet(trade)), 0)
  if (closedTrades.length || backfilledJournal) { try { state.strategyEvolution = evolveFromJournal({ journal: state.journal }) } catch { /* profile is best effort */ } }
  if (!closedTrades.length && !['running', 'defensive'].includes(state.status)) { save(state); return { ...state, progress } }
  // 1.0.108: in dual mode the live-track call only mirrors journal/open
  // positions/peak for display. It must NEVER run drawdown risk-scaling,
  // target/status transitions or strategy evolution from live cents; only the
  // paper shadow call (adjustRisk=true) owns those decisions.
  if (!adjustRisk) { save(state); return { ...state, progress } }

  if (progress.drawdownPct >= state.maxDrawdownPct) {
    state.riskScale = clamp((state.riskScale ?? 1) * 0.7, 0.4, 1.5)
    state.status = 'defensive'
    log(state, 'cut_risk', `回撤 ${progress.drawdownPct}% ≥ ${state.maxDrawdownPct}%`, { pnl, drawdownPct: progress.drawdownPct })
    save(state)
    pushMessage({ category: 'system', title: '自动训练：回撤超限，已降风险', body: `当前回撤 ${progress.drawdownPct}%，风险倍率降到 ×${state.riskScale.toFixed(2)}；不会自动平仓。`, dedupeKey: `autotrain:dd:${new Date().toISOString().slice(0, 10)}` })
    note(state, `自动训练回撤保护：权益 ${equity}，回撤 ${progress.drawdownPct}%，风险倍率降至 ${state.riskScale.toFixed(2)}。`)
    return { ...state, progress: progressOf(state, equity) }
  }

  if (progress.days >= state.targetDays || (progress.profitPct >= state.targetProfitPct && trades.length >= state.minTrades)) {
    const passed = progress.profitPct >= state.targetProfitPct && trades.length >= state.minTrades
    state.enabled = false
    state.status = passed ? 'passed' : 'review'
    log(state, passed ? 'passed' : 'time_review', `天数 ${progress.days} / 盈利 ${progress.profitPct}% / 交易 ${trades.length}`, { pnl, trades: trades.length })
    save(state)
    pushMessage({ category: 'system', title: passed ? '自动训练达标：可进入稳定盈利观察' : '自动训练到期：需要人工复盘', body: `${state.lastDecision.reason}；风险倍率停在 ×${(state.riskScale ?? 1).toFixed(2)}。`, dedupeKey: `autotrain:end:${state.startedAt}` })
    note(state, `自动训练${passed ? '达标' : '到期'}：${state.lastDecision.reason}；回撤 ${progress.drawdownPct}%；风险倍率 ${state.riskScale.toFixed(2)}。`)
    return { ...state, progress: progressOf(state, equity) }
  }

  // 小步调参：盈利加一点，亏损减一点；每 6h 且该窗口至少 8 笔完整回合才调。
  // A single live/shadow trade (<0.01U in the old journal) must not move risk.
  if (closedTrades.length && adjustRisk) {
    const last = state.lastAdjustAt ? Date.parse(state.lastAdjustAt) : 0
    const windowTrades = (state.journal ?? []).filter(item => Date.parse(item.at ?? 0) > last)
    const windowPnl = windowTrades.reduce((sum, item) => sum + Number(item.pnl ?? 0), 0)
    if (Date.now() - last > 6 * 60 * 60 * 1000 && windowTrades.length >= 8) {
      const winning = windowPnl > 0
      state.riskScale = clamp((state.riskScale ?? 1) * (winning ? 1.05 : 0.92), 0.5, 1.3)
      state.lastAdjustAt = new Date().toISOString()
      log(state, winning ? 'raise_risk' : 'cut_risk', `本窗口 ${windowTrades.length} 笔净盈亏 ${windowPnl.toFixed(2)}（仅 paper shadow 训练账本）`, { pnl: Number(windowPnl.toFixed(4)), trades: windowTrades.length })
      save(state)
    }
  }
  save(state)
  return { ...state, progress: progressOf(state, equity) }
}
