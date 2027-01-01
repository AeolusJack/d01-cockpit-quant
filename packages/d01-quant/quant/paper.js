/**
 * Paper account — a simulated book that trades whatever the combiner says,
 * one position per instrument, so the panel can show a live equity curve
 * before any real account is wired up.
 *
 * Sizing is risk-based: each ticket risks a fixed fraction of equity
 * (default 1%) measured against the strategy stop, and the notional is capped
 * at a leverage limit so a tight stop cannot create an absurd position.
 *
 * Persistence is a single JSON file, written atomically. It is intentionally
 * boring: no database, no migration, easy to inspect and easy to reset.
 */

import fs from 'node:fs'
import path from 'node:path'
import { stateDir } from './paths.js'
import { entryRoom } from './risk.js'
import { PERP_DEFAULTS, sizeEntry } from './portfolio.js'
import { profitLockTarget } from './profit-lock.js'
import { computeTradeAttribution } from './attribution.js'
import { fullCloseTrades, partialCloseTrades, summarizeTrades, summarizePartialTrades, tradeNet, tradeGross, tradeFees } from './trade-stats.js'

const STATE_DIR = stateDir()
const STATE_FILE = path.join(STATE_DIR, 'paper.json')
// Parallel paper-shadow ledger (task-54). The legacy/primary ledger stays
// `paper.json` (paper-only book, or the live mirror when running live). Only
// account='paper' reads/writes this second file; default calls are untouched.
const STATE_FILE_PAPER = path.join(STATE_DIR, 'paper-parallel.json')
function fileFor(account = '') {
  return account === 'paper' ? STATE_FILE_PAPER : STATE_FILE
}
export function ledgerFile(account = '') {
  return fileFor(account)
}

export const PAPER_DEFAULTS = {
  startEquity: 100000,
  riskPerTrade: 0.01,
  maxLeverage: 1.5,
  maxPositions: 6,
  threshold: 0.24,
  feeBps: 4,
  slippageBps: 2,
  fundingAware: true,
}

/** Load cost/funding settings once per tick so paper and checkpoints agree. */
function costOf(options = {}) {
  return {
    feeBps: Number(options.fees?.takerBps ?? PAPER_DEFAULTS.feeBps),
    slippageBps: Number(options.fees?.slippageBps ?? PAPER_DEFAULTS.slippageBps),
    fundingAware: options.fees?.fundingAware ?? PAPER_DEFAULTS.fundingAware,
  }
}

function ensureDir() {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true })
  } catch {
    // ignore — the write below will surface a real problem
  }
}

function blankState(startEquity = PAPER_DEFAULTS.startEquity) {
  const now = Date.now()
  return {
    version: 1,
    createdAt: now,
    updatedAt: now,
    startEquity,
    equity: startEquity,
    cash: startEquity,
    peakEquity: startEquity,
    positions: {},
    trades: [],
    curve: [{ ts: now, equity: startEquity }],
  }
}

export function loadState(account = '') {
  try {
    const raw = fs.readFileSync(fileFor(account), 'utf8')
    const parsed = JSON.parse(raw)
    // Self-heal a legacy non-finite equity (pre-1.0.72 reconcile close with a
    // missing feeBps produced pnl/equity NaN → JSON null). Derive from
    // startEquity + finite realised trade PnL and persist; never brick the loop.
    if (parsed && typeof parsed.positions === 'object' && parsed.positions && !Number.isFinite(parsed.equity)) {
      const startEq = Number(parsed.startEquity)
      if (Number.isFinite(startEq) && startEq > 0) {
        const realized = (Array.isArray(parsed.trades) ? parsed.trades : []).reduce((sum, trade) => {
          const pnl = Number(trade?.pnl)
          return sum + (Number.isFinite(pnl) ? pnl : 0)
        }, 0)
        parsed.equity = Number((startEq + realized).toFixed(4))
        if (!Number.isFinite(Number(parsed.cash))) parsed.cash = parsed.equity
        parsed.peakEquity = Math.max(parsed.equity, ...(Array.isArray(parsed.curve) ? parsed.curve : []).map(point => Number(point?.equity) || 0), Number(parsed.peakEquity) || 0)
        parsed.repairedAt = Date.now()
        parsed.repairReason = 'non-finite equity repaired from startEquity + finite trade pnl (1.0.72)'
        try { saveState(parsed, account) } catch { /* keep in-memory repair */ }
      }
    }
    if (!parsed || typeof parsed.positions !== 'object' || !parsed.positions || !Number.isFinite(parsed.equity)) throw new Error('账本格式异常')
    return {
      ...blankState(),
      ...parsed,
      positions: parsed.positions ?? {},
      trades: Array.isArray(parsed.trades) ? parsed.trades : [],
      curve: Array.isArray(parsed.curve) ? parsed.curve : [],
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return blankState()
  }
}

export function saveState(state, account = '') {
  ensureDir()
  const payload = { ...state, updatedAt: Date.now() }
  const file = fileFor(account)
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(payload))
  fs.renameSync(tmp, file)
  return payload
}

export function canInitializeCapital(book, plan) {
  if (!(plan.equity > 0) || book.startEquity === plan.equity) return false
  if (Object.keys(book.positions).length || book.trades.length || Object.keys(book.orderCheckpoints ?? {}).length) return false
  return book.equity === book.startEquity && book.curve.every(point => point.equity === book.startEquity)
}

export function resetState(startEquity = PAPER_DEFAULTS.startEquity, account = '') {
  const state = blankState(Number(startEquity) > 0 ? Number(startEquity) : PAPER_DEFAULTS.startEquity)
  saveState(state, account)
  return state
}

/** Mark-to-market equity: cash is not debited, we track margin-style PnL. */
export function markedBook(state, marks = {}) {
  let equity = state.equity
  let grossUsed = 0
  const positions = Object.values(state.positions).map(position => {
    const mark = marks[position.key] ?? position.lastPrice ?? position.entry
    equity += (mark - position.entry) * position.qty * (position.side === 'short' ? -1 : 1) + (position.accruedFunding ?? 0)
    grossUsed += mark * position.qty
    return { ...position, mark }
  })
  return { equity, grossUsed, positions }
}

export function equityOf(state, marks) {
  return markedBook(state, marks).equity
}

/**
 * Close (part of) a position at `price` and book the realised PnL.
 * Costs: entry fee + slippage were charged when the position opened, the exit
 * fee + slippage are charged here, and accrued funding is settled with the trade.
 */
/**
 * 1.0.109 — counterfactual exit grid for one closed trade.
 *
 * Replays the recorded post-entry low/high path under alternative stop/target
 * multiples (same entry/qty/costs/funding). This answers "what would different
 * values have made at that time?" so the online learner can choose parameters
 * from evidence instead of waiting for a slow robustness ladder. It is a
 * single-trade path replay, not an out-of-sample guarantee; the learner uses
 * cumulative averages and moves parameters only gradually.
 */
export function counterfactualGrid(position, { feeBps = 0, slipBps = 0, funding = 0, actualNet = null } = {}) {
  const path = Array.isArray(position?.path) ? position.path : []
  if (path.length < 2) return null
  const entry = Number(position.entry), qty = Number(position.qty)
  const sign = position.side === 'short' ? -1 : 1
  let risk = Number(position.stopDistance)
  if (!(risk > 0)) risk = Math.abs(entry - Number(position.stop || entry))
  if (!(risk > 0) || !(entry > 0) || !(qty > 0)) return null
  const entryFeeBps = Number(position.entryRates?.feeBps ?? feeBps) || 0
  const entrySlipBps = Number(position.entryRates?.slippageBps ?? slipBps) || 0
  const stopMults = [0.75, 1, 1.25, 1.5, 2]
  const targetRs = [1, 1.5, 2, 2.5, 3]
  const cells = []
  for (const stopMult of stopMults) {
    for (const targetR of targetRs) {
      const stopPrice = entry - sign * risk * stopMult
      const targetPrice = entry + sign * risk * targetR
      let exit = null
      let hit = 'time'
      for (const bar of path) {
        const low = Number(bar.low ?? bar.price), high = Number(bar.high ?? bar.price)
        if (sign > 0 ? low <= stopPrice : high >= stopPrice) { exit = stopPrice; hit = 'stop'; break }
        if (sign > 0 ? high >= targetPrice : low <= targetPrice) { exit = targetPrice; hit = 'target'; break }
      }
      if (exit == null) exit = Number(path[path.length - 1].price)
      const entryCost = Math.abs(entry) * qty * (entryFeeBps + entrySlipBps) / 10000
      const exitCost = Math.abs(exit) * qty * (feeBps + slipBps) / 10000
      const net = (exit - entry) * qty * sign - entryCost - exitCost + funding
      cells.push({ stopMult, targetR, net: Number(net.toFixed(4)), hit })
    }
  }
  const best = cells.reduce((a, b) => (b.net > a.net ? b : a), cells[0])
  return {
    samples: path.length,
    risk: Number(risk.toFixed(6)),
    actualNet: Number.isFinite(Number(actualNet)) ? Number(Number(actualNet).toFixed(4)) : null,
    cells,
    best,
    basis: 'recorded post-entry path replay; simultaneous stop/target assumes stop first',
  }
}

export function closePosition(state, key, position, price, reason, ts, costs, portion = 1) {
  const sign = position.side === 'long' ? 1 : -1
  const ratio = Math.min(1, Math.max(0, portion))
  if (!(ratio > 0)) return null
  // Accept either {feeBps} or {takerBps}; a missing cost key must never turn
  // pnl/equity into NaN (reconcile closes pass zero costs).
  const feeBps = Number.isFinite(Number(costs?.feeBps)) ? Number(costs.feeBps) : (Number.isFinite(Number(costs?.takerBps)) ? Number(costs.takerBps) : 0)
  const slipBps = Number.isFinite(Number(costs?.slippageBps)) ? Number(costs.slippageBps) : 0
  if (!Number.isFinite(Number(price)) || !Number.isFinite(Number(position.entry)) || !Number.isFinite(Number(position.qty))) return null
  const qty = position.qty * ratio
  const gross = (price - position.entry) * qty * sign
  const notional = Math.abs(price * qty)
  const exitCost = notional * (feeBps + slipBps) / 10000
  const funding = (position.accruedFunding ?? 0) * ratio
  const pnl = gross - exitCost + funding
  state.equity += pnl
  state.peakEquity = Math.max(state.peakEquity, state.equity)
  // Full round-trip cost breakdown. Additive audit data only — it does not
  // change the book maths above. Entry cost was charged at open (position.entryFee),
  // exit fee + slippage and funding settle here, so the complete round-trip net
  // PnL is gross - totalFees + funding (equivalently pnl - entryCost).
  const entryNotional = Math.abs(position.entry * qty)
  const entryFee = entryNotional * (position.entryRates?.feeBps ?? feeBps) / 10000
  const entrySlippage = entryNotional * (position.entryRates?.slippageBps ?? slipBps) / 10000
  const exitFee = notional * feeBps / 10000
  const exitSlippage = notional * slipBps / 10000
  const totalFees = entryFee + exitFee + entrySlippage + exitSlippage
  // Full round-trip net PnL (including the entry fee that was charged at open)
  // and return on entry notional. Compute BEFORE building `trade`: referencing
  // `trade.costs` inside the trade object initializer was a TDZ ReferenceError
  // (broken every close/replay); attribution now uses these local values.
  const fullNetPnl = Number((gross - totalFees + funding).toFixed(4))
  const tradePnlPct = Number(((pnl / (position.entry * qty || 1)) * 100).toFixed(3))
  const trade = {
    id: `${key}-${ts}`,
    key,
    label: position.label,
    side: position.side,
    entry: position.entry,
    exit: price,
    qty: Number(qty.toFixed(8)),
    pnl: Number(pnl.toFixed(4)),
    pnlPct: tradePnlPct,
    fee: Number(exitCost.toFixed(4)),
    funding: Number(funding.toFixed(4)),
    costs: {
      feeKind: 'inferred', slippageKind: 'inferred', fundingKind: position.fundingEstimated ? 'inferred' : 'unknown',
      entryFee: Number(entryFee.toFixed(4)),
      exitFee: Number(exitFee.toFixed(4)),
      entrySlippage: Number(entrySlippage.toFixed(4)),
      exitSlippage: Number(exitSlippage.toFixed(4)),
      funding: Number(funding.toFixed(4)),
      totalFees: Number(totalFees.toFixed(4)),
      totalCost: Number((totalFees - funding).toFixed(4)),
      netPnL: fullNetPnl,
    },
    reason,
    regime: position.regime,
    conviction: position.conviction,
    planId: position.planId ?? null, decisionId: position.decisionId ?? null,
    strategyIds: position.strategyIds ?? [],
    notional: Number(entryNotional.toFixed(4)),
    contributions: Array.isArray(position.contributions) ? position.contributions : [],
    ensemble: position.ensemble ?? null,
    attribution: computeTradeAttribution({
      contributions: position.contributions ?? [], side: position.side,
      pnl: fullNetPnl, notional: entryNotional, pnlPct: tradePnlPct,
    }),
    openedAt: position.openedAt,
    signalAt: position.signalAt ?? null,
    closedAt: ts,
    bars: position.bars ?? null,
    stop: position.stop ?? null,
    target1: position.target1 ?? null,
    target2: position.target2 ?? null,
    stopDistance: Number(position.stopDistance ?? Math.abs(Number(position.entry) - Number(position.stop || position.entry))) || null,
    counterfactual: ratio === 1 ? counterfactualGrid(position, { feeBps, slipBps, funding, actualNet: fullNetPnl }) : null,
  }
  state.trades.push(trade)
  if (state.trades.length > 800) state.trades = state.trades.slice(-800)
  if (ratio === 1) {
    delete state.positions[key]
  } else {
    position.qty = position.qty - qty
    position.margin = (position.margin ?? 0) * (1 - ratio)
    position.entryFee = (position.entryFee ?? 0) * (1 - ratio)
    position.notional = Number((position.qty * position.entry).toFixed(2))
    position.accruedFunding = Number(((position.accruedFunding ?? 0) - funding).toFixed(4))
  }
  return trade
}

/** Force-close a single instrument (manual close, de-risk, exit policy). */
export function closeInstrument(state, key, price, reason = 'manual', options = {}) {
  const costs = costOf(options)
  const position = state.positions[key]
  if (!position) return null
  return closePosition(state, key, position, price, reason, options.ts ?? Date.now(), costs, options.portion ?? 1)
}

/** Force-close everything at the given marks — used when a run stops with 'close'. */
export function closeAll(state, marks = {}, reason = 'session-stop', options = {}) {
  const costs = costOf(options)
  const closed = []
  for (const [key, position] of Object.entries({ ...state.positions })) {
    const price = Number(marks[key] ?? position.lastPrice ?? position.entry)
    const trade = closePosition(state, key, position, price, reason, options.ts ?? Date.now(), costs, 1)
    if (trade) closed.push(trade)
  }
  return closed
}

// A marketable limit is evaluated against the decision quote. A touch
// earlier in the bar cannot fill an order created at its close.
function canExecute(update, buy, entry) {
  if (update.suspended || (buy ? update.lockedLimitUp : update.lockedLimitDown)) return false
  if (!entry || update.limitPrice == null) return true
  return update.limitPrice > 0 && (buy ? update.price <= update.limitPrice : update.price >= update.limitPrice)
}

/**
 * One engine tick.
 * updates: [{ key, label, price, high, low, atr, regime, conviction, direction }]
 */
export function step(state, updates, { threshold = PAPER_DEFAULTS.threshold, ts = Date.now(), fees = null, fundingAware = undefined, trail = null, sizing = null, blockOpen = null, blockAll = false, proposals = null, allowFlip = false } = {}) {
  const costs = costOf({ fees })
  const useFunding = fundingAware ?? costs.fundingAware
  // Trailing stop is opt-out: once a position is up `beAtR` risk units the stop
  // moves to break-even, and past `trailAtR` it follows price at `trailR` behind.
  // The trade-off is explicit: a tighter stop gets swept more often, but the run
  // keeps its gains instead of round-tripping a winner into a loser.
  const trailCfg = trail === false || trail?.enabled === false
    ? null
    : {
      beAtR: Number(trail?.beAtR ?? 1) || 1,
      trailAtR: Number(trail?.trailAtR ?? 1.6) || 1.6,
      trailR: Number(trail?.trailR ?? 0.8) || 0.8,
    }
  const events = []
  const trails = []
  const marks = Object.fromEntries(updates.filter(u => (!u.dataQuality || u.dataQuality === 'live') && Number.isFinite(u.price) && u.price > 0).map(u => [u.key, u.price]))
  const foreignBook = !proposals && Object.values(state.positions).some(p => p.clientOrderId || p.accountFingerprint)
  for (const update of updates) {
    if (update.dataQuality != null && update.dataQuality !== 'live') continue
    const position = state.positions[update.key]
    if (position) {
      if (!proposals && (position.clientOrderId || position.accountFingerprint)) continue
      // Funding settles every 8h on Binance; accruing it proportionally keeps the
      // simulated PnL honest for positions held across a settlement window.
      if (!proposals && useFunding && Number.isFinite(update.fundingApr)) {
        const hours = Math.max(0, (ts - (position.lastFundingAt ?? position.openedAt)) / 3600000)
        const directional = position.side === 'long' ? 1 : -1
        const payment = -directional * (update.fundingApr / 100) * (position.notional ?? 0) * (hours / 8760)
        position.accruedFunding = Number(((position.accruedFunding ?? 0) + payment).toFixed(4))
        position.fundingEstimated = true
      }
      position.lastFundingAt = ts
      const sign = position.side === 'long' ? 1 : -1
      // 1.0.109: record the observed post-entry path so every full close can be
      // counterfactually replayed under alternative stop/target values. This
      // is the evidence behind the online stop/target learner (not a guess).
      if (!proposals) {
        const earlyStart = Number(update.barStart)
        const earlyBefore = earlyStart > 0 && Number(position.openedAt) > 0 && earlyStart < Number(position.openedAt)
        const pathLow = earlyBefore ? Math.min(update.price, position.entry) : (Number.isFinite(Number(update.low)) ? Number(update.low) : update.price)
        const pathHigh = earlyBefore ? Math.max(update.price, position.entry) : (Number.isFinite(Number(update.high)) ? Number(update.high) : update.price)
        position.path = [...(Array.isArray(position.path) ? position.path : []).slice(-479), { t: ts, price: update.price, low: pathLow, high: pathHigh }]
      }
      const distance = Number(position.stopDistance) > 0 ? Number(position.stopDistance) : null
      if (trailCfg && distance) {
        const gainR = ((update.price - position.entry) * sign) / distance
        const peakR = Math.max(position.peakR ?? 0, gainR)
        position.peakR = Number(peakR.toFixed(3))
        const before = position.stop
        if (peakR >= trailCfg.trailAtR) {
          const target = update.price - sign * trailCfg.trailR * distance
          position.stop = sign > 0 ? Math.max(position.stop, target) : Math.min(position.stop, target)
          position.trail = 'trail'
        } else if (peakR >= trailCfg.beAtR) {
          position.stop = sign > 0 ? Math.max(position.stop, position.entry) : Math.min(position.stop, position.entry)
          position.trail = 'breakeven'
        }
        if (position.stop !== before) {
          position.trailMovedAt = ts
          trails.push({
            key: update.key,
            label: position.label,
            side: position.side,
            from: Number(before.toFixed(6)),
            to: Number(position.stop.toFixed(6)),
            peakR: position.peakR,
            mode: position.trail,
            price: update.price,
          })
        }
      }
      // Per-symbol auto profit lock: trigger on leveraged/margin return
      // (favourable price move × leverage); ratchet stop up to lock a ratio of
      // peak margin profit. Runs after trailing stop; only ever raises (long)
      // / lowers (short) the stop, never loosens it.
      const pl = sizing?.profitLock
      if (pl?.enabled) {
        const beforeLock = position.stop
        const lock = profitLockTarget({
          position, price: update.price, leverage: position.leverage ?? sizing?.perp?.leverage ?? 1,
          triggerPct: pl.triggerPct, ratioPct: pl.ratioPct,
        })
        position.profitLockPeakPct = lock.peakPct
        if (lock.triggered && lock.targetStop > 0) {
          position.stop = sign > 0 ? Math.max(position.stop, lock.targetStop) : Math.min(position.stop, lock.targetStop)
          if (position.stop !== beforeLock) {
            position.profitLock = 'locked'
            position.profitLockAt = ts
            position.profitLockedPct = lock.lockedPct
            if (!position.trail) position.trail = 'profit-lock'
            trails.push({
              key: update.key, label: position.label, side: position.side,
              from: Number(beforeLock.toFixed(6)), to: Number(position.stop.toFixed(6)),
              peakR: position.peakR ?? 0, mode: 'profit-lock', price: update.price,
              peakPct: lock.peakPct, lockedPct: lock.lockedPct, leverage: lock.leverage,
            })
          }
        }
      }
      let exit = null
      let reason = null
      // Only trust bar high/low if the bar started at/after the position was
      // opened (or if this is a backtest update without barStart). Otherwise a
      // 1h bar that began before entry could stop/target us on a price that
      // happened before we owned the position; use only the current mark in
      // that case (a move through stop/target at the mark still triggers).
      const barStart = Number(update.barStart)
      const openedAt = Number(position.openedAt)
      const barBeforeEntry = barStart > 0 && openedAt > 0 && barStart < openedAt
      const exitLow = barBeforeEntry ? Math.min(update.price, position.entry ?? update.price) : update.low
      const exitHigh = barBeforeEntry ? Math.max(update.price, position.entry ?? update.price) : update.high
      if (sign > 0 ? exitLow <= position.stop : exitHigh >= position.stop) {
        const open = barBeforeEntry ? position.stop : (Number.isFinite(update.open) && update.open > 0 ? update.open : position.stop)
        exit = sign > 0 ? Math.min(open, position.stop) : Math.max(open, position.stop)
        reason = position.trail ? `stop-${position.trail}` : 'stop'
      } else if (sign > 0 ? exitHigh >= position.target1 : exitLow <= position.target1) {
        exit = position.target1
        reason = 'target'
      } else if (update.closeOnly) {
        // A model-driven target of zero (or an expired model signal) is an
        // explicit exit, not a flip: close at the mark and stay flat until a
        // fresh forecast arrives. Kept after stop/target so the tighter price
        // still wins when both happen inside the same bar.
        exit = update.price
        reason = update.closeReason ?? 'model-flat'
      } else if (allowFlip && update.direction && update.direction !== position.side && update.conviction >= threshold) {
        exit = update.price
        reason = 'flip'
      }
      if (exit !== null && canExecute(update, position.side !== 'long', false)) {
        if (proposals) proposals.push({ position: { ...position }, qty: position.qty, price: exit, reduceOnly: true, reason })
        else events.push(closePosition(state, update.key, position, exit, reason, ts, costs))
        continue
      }
      position.unrealised = Number((((update.price - position.entry) * position.qty * sign) + (position.accruedFunding ?? 0)).toFixed(2))
      position.lastPrice = update.price
      continue
    }
    if (update.closeOnly) continue
    if (!canExecute(update, update.direction === 'long', true)) continue
    if (!Number.isFinite(state.equity) || state.equity <= 0 || !['long','short'].includes(update.direction) || !Number.isFinite(update.conviction) || update.conviction < threshold) continue
    if (foreignBook || blockAll || blockOpen === true || (blockOpen && blockOpen.has?.(update.key))) continue
    if (Object.keys(state.positions).length >= (sizing?.maxPositions ?? PAPER_DEFAULTS.maxPositions)) continue
    if (!(update.stopDistance > 0) || !Number.isFinite(update.price) || update.price <= 0) continue
    const entryPrice = Number(update.price)
    const stopPrice = Number(update.stop)
    const targetPrice = Number(update.target1)
    if (!(stopPrice > 0 && targetPrice > 0) || !Number.isFinite(stopPrice) || !Number.isFinite(targetPrice)) continue
    if (update.direction === 'long' ? !(stopPrice < entryPrice && targetPrice > entryPrice) : !(stopPrice > entryPrice && targetPrice < entryPrice)) continue
    // Risk first, then the per-symbol margin cap, then the gross cap; the tape's
    // regime scales the risk budget before any of that (see portfolio.js).
    const stopDistance = Math.abs(entryPrice - stopPrice)
    const override = sizing?.overrides?.[update.key] ?? null
    const perp = { ...PERP_DEFAULTS, ...(sizing?.perp ?? {}), ...(override?.perp ?? {}) }
    const { equity, grossUsed, positions } = markedBook(state, marks)
    // Intra-tick long/short balance + hedge + market quota: opens are sequential
    // so re-evaluate against the current book (including positions opened earlier
    // in this same tick). Opposite-side hedge signals are allowed to exceed a
    // market cap; same-side crowding is blocked.
    const balCfg = sizing?.balance
    if (balCfg?.enabled) {
      const openNow = Object.values(state.positions)
      const total = openNow.length
      if (total > 0) {
        const markOf = p => Number(marks[p.key] ?? p.lastPrice ?? p.entry) || 0
        const longCount = openNow.filter(p => p.side === 'long').length
        const shortCount = openNow.filter(p => p.side === 'short').length
        const net = openNow.reduce((s, p) => s + (p.side === 'long' ? 1 : -1) * Math.abs(Number(p.qty) || 0) * markOf(p), 0)
        const netPct = equity > 0 ? Math.abs(net) / equity * 100 : 0
        const dominant = net > 0 ? 'long' : net < 0 ? 'short' : null
        const sameDominant = dominant === update.direction
        const hedge = Boolean(dominant && update.direction !== dominant)
        const maxNet = Math.max(10, Math.min(300, Number(balCfg.maxNetExposurePct ?? 60)))
        const maxSideShare = Math.max(30, Math.min(100, Number(balCfg.maxSideSharePct ?? 70)))
        const minBal = Math.max(2, Math.min(20, Number(balCfg.minBalancePositions ?? 4)))
        const market = update.market === 'crypto' || update.market === 'us' ? update.market : 'other'
        const capPct = market === 'crypto' ? Number(balCfg.cryptoMaxSharePct ?? 70) : market === 'us' ? Number(balCfg.usMaxSharePct ?? 70) : Number(balCfg.otherMaxSharePct ?? 40)
        const maxForMarket = Math.max(1, Math.floor((sizing?.maxPositions ?? PAPER_DEFAULTS.maxPositions) * capPct / 100))
        const mktCount = openNow.filter(p => (p.market === 'crypto' || p.market === 'us' ? p.market : 'other') === market).length
        const sameCount = update.direction === 'long' ? longCount : shortCount
        // Book build-up grace: net cap and side-share only kick in once the
        // book has minBalancePositions; a single 30% manual position must not
        // be strangled by a 10% net dial.
        if (total >= minBal && sameDominant && netPct >= maxNet) continue
        if (total >= minBal && sameCount / total * 100 >= maxSideShare) continue
        if (!hedge && mktCount >= maxForMarket) continue
      }
    }
    const plan = sizeEntry({
      equity,
      price: update.price,
      stopDistance,
      perp,
      leverage: override?.leverage ?? perp.leverage ?? PAPER_DEFAULTS.maxLeverage,
      regime: update.regime ?? null,
      openCount: Object.keys(state.positions).length,
      grossUsed,
      riskRoom: sizing?.limits ? entryRoom(equity, positions, { ...update, stopDistance }, sizing.limits, sizing.correlations) : Infinity,
      riskPerTrade: override?.riskPerTrade ?? sizing?.riskPerTrade ?? PAPER_DEFAULTS.riskPerTrade,
      maxPositions: sizing?.maxPositions ?? PAPER_DEFAULTS.maxPositions,
      maxLeverage: sizing?.maxLeverage ?? PAPER_DEFAULTS.maxLeverage,
      // Manual / model nudges multiply the risk budget; 1 means untouched.
      bias: (override?.bias ?? 1) * (sizing?.bias?.[update.key] ?? 1),
      source: override ? 'override' : (sizing?.bias?.[update.key] ? 'bias' : 'auto'),
      positionMode: override?.positionMode ?? sizing?.positionMode ?? 'risk',
      singlePositionPct: override?.singlePositionPct ?? sizing?.singlePositionPct ?? 0,
      minPositionPct: sizing?.minPositionPct ?? 0.05,
      maxPositionPct: sizing?.maxPositionPct ?? 0.30,
      liquidityUsd: sizing?.liquidity?.[update.key] ?? update.liquidityUsd ?? null,
      maxVolumeParticipationPct: sizing?.maxVolumeParticipationPct ?? 0.0005,
      performance: sizing?.performance?.[update.key] ?? null,
      exposureMult: sizing?.exposureMultByKey?.[update.key] ?? sizing?.exposureMult ?? 1,
      manualNotionalUsd: override?.manualNotionalUsd ?? sizing?.manualNotionalUsd ?? 0,
      minSinglePositionPct: sizing?.minSinglePositionPct ?? 0.20,
      minSinglePositionUsd: sizing?.minSinglePositionUsd ?? 25,
      smallBookUsd: sizing?.smallBookUsd ?? 100,
    })
    const qty = plan.qty
    if (!(qty > 0)) continue
    const sign = update.direction === 'long' ? 1 : -1
    const notional = qty * update.price
    // Entry cost: taker fee + slippage, charged to equity immediately.
    const entryCost = notional * (costs.feeBps + costs.slippageBps) / 10000
    state.equity -= entryCost
    state.positions[update.key] = {
      key: update.key,
      label: update.label,
      market: update.market,
      side: update.direction,
      entry: update.price,
      qty,
      notional: Number(notional.toFixed(2)),
      margin: Number((plan.margin ?? 0).toFixed(2)),
      leverage: plan.leverage,
      regimeFactor: plan.regimeFactor,
      bias: plan.bias ?? 1,
      planSource: plan.source ?? 'auto',
      riskBudget: plan.riskBudget ?? null,
      cappedBy: plan.cappedBy ?? null,
      planExplain: plan.explain ?? null,
      planId: update.planId ?? null, decisionId: update.decisionId ?? null,
      strategyIds: Array.isArray(update.strategyIds) ? update.strategyIds : [],
      contributions: Array.isArray(update.contributions) ? update.contributions : [],
      ensemble: update.ensemble ?? null,
      stop: update.stop,
      target1: update.target1,
      target2: update.target2,
      stopDistance,
      openedAt: ts,
      signalAt: update.signalAt ?? null,
      lastFundingAt: ts,
      accruedFunding: 0,
      entryRates: { feeBps: costs.feeBps, slippageBps: costs.slippageBps },
      entryFee: Number(entryCost.toFixed(2)),
      regime: update.regime,
      conviction: update.conviction,
      lastPrice: update.price,
      unrealised: 0,
      peakR: 0,
    }
    if (proposals) proposals.push({ position: state.positions[update.key], qty, entryCost, price: update.price, reduceOnly: false, reason: 'entry' })
  }
  if (proposals) {
    for (const request of proposals) {
      if (request.reduceOnly) continue
      delete state.positions[request.position.key]
      state.equity += request.entryCost
    }
  }
  const markEquity = state.equity + Object.values(state.positions)
    .reduce((sum, position) => sum + (position.unrealised ?? 0), 0)
  state.curve.push({ ts, equity: Number(markEquity.toFixed(2)) })
  if (state.curve.length > 2880) state.curve = state.curve.slice(-2880)
  return { state, events, trails, equity: markEquity }
}

function sharpe(curve) {
  if (curve.length < 12) return null
  const returns = []
  for (let index = 1; index < curve.length; index += 1) {
    const prev = curve[index - 1].equity
    const next = curve[index].equity
    if (prev > 0) returns.push(next / prev - 1)
  }
  if (returns.length < 8) return null
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length
  const sd = Math.sqrt(returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / returns.length)
  if (!(sd > 0)) return null
  // annualise on an hourly tick cadence
  return Number(((mean / sd) * Math.sqrt(24 * 365)).toFixed(2))
}

export function summarise(state, marks = {}) {
  const startEquity = Number(state.startEquity ?? PAPER_DEFAULTS.startEquity) || PAPER_DEFAULTS.startEquity
  const allTrades = Array.isArray(state.trades) ? state.trades : []
  const trades = fullCloseTrades(allTrades)
  const partialTrades = partialCloseTrades(allTrades)
  const stats = summarizeTrades(trades)
  const partialStats = summarizePartialTrades(allTrades)
  const openPositions = Object.values(state.positions ?? {}).map(position => ({
    ...position,
    lastPrice: marks[position.key] ?? position.lastPrice ?? position.entry,
    unrealised: Number((((marks[position.key] ?? position.lastPrice ?? position.entry) - position.entry) * position.qty
      * (position.side === 'long' ? 1 : -1) + (position.accruedFunding ?? 0)).toFixed(4)),
  }))
  const openPnl = openPositions.reduce((sum, position) => sum + position.unrealised, 0)
  const equity = state.equity + openPnl
  let peak = state.peakEquity
  let maxDrawdown = 0
  for (const point of state.curve) {
    peak = Math.max(peak, point.equity)
    if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - point.equity) / peak)
  }
  const byInstrument = {}
  for (const trade of trades) {
    const bucket = byInstrument[trade.key] ?? { trades: 0, pnl: 0, wins: 0 }
    bucket.trades += 1
    bucket.pnl = Number((bucket.pnl + tradeNet(trade)).toFixed(4))
    if (tradeNet(trade) > 0) bucket.wins += 1
    byInstrument[trade.key] = bucket
  }
  // Costs/turnover cover ALL closes (partial closes are real cash flows), while
  // win rate / profit factor / expectancy cover full round trips only.
  let totalFees = 0, totalSlippage = 0, totalFunding = 0, grossPnL = 0, turnover = 0
  for (const trade of allTrades) {
    grossPnL += tradeGross(trade)
    turnover += Math.abs(trade.entry * trade.qty) + Math.abs(trade.exit * trade.qty)
    if (trade.costs) {
      totalFees += Number(trade.costs.totalFees ?? 0)
      totalSlippage += Number(trade.costs.entrySlippage ?? 0) + Number(trade.costs.exitSlippage ?? 0)
      totalFunding += Number(trade.costs.funding ?? 0)
    } else {
      totalFees += Number(trade.fee ?? 0)
      totalFunding += Number(trade.funding ?? 0)
    }
  }
  return {
    equity: Number(equity.toFixed(4)),
    cash: Number(state.equity.toFixed(4)),
    startEquity,
    pnl: Number((equity - startEquity).toFixed(4)),
    pnlPct: Number((((equity / startEquity) - 1) * 100).toFixed(2)),
    openPnl: Number(openPnl.toFixed(4)),
    trades: stats.n,
    fullTrades: stats.n,
    wins: stats.wins,
    losses: stats.losses,
    breakeven: stats.breakeven,
    winRate: stats.winRate,
    avgWin: stats.avgWin,
    avgLoss: stats.avgLoss,
    profitFactor: stats.profitFactor,
    expectancy: stats.expectancy,
    partialCloses: partialTrades.length,
    partialPnl: partialStats.net,
    partialWins: partialStats.wins,
    partialLosses: partialStats.losses,
    statsBasis: 'full-round-trips-only; risk-derisk/risk-lock are reported separately as partialCloses',
    maxDrawdownPct: Number((maxDrawdown * 100).toFixed(2)),
    sharpe: sharpe(state.curve),
    openPositions,
    byInstrument,
    costs: allTrades.length ? {
      grossPnL: Number(grossPnL.toFixed(4)),
      totalFees: Number(totalFees.toFixed(4)),
      totalSlippage: Number(totalSlippage.toFixed(4)),
      totalFunding: Number(totalFunding.toFixed(4)),
      totalCost: Number((totalFees - totalFunding).toFixed(4)),
      netPnL: Number((grossPnL - totalFees + totalFunding).toFixed(4)),
      turnover: Number(turnover.toFixed(2)),
      costRatioPct: turnover > 0 ? Number(((totalFees / turnover) * 100).toFixed(2)) : null,
    } : null,
    curve: state.curve.slice(-240),
    recentTrades: trades.slice(-12).reverse(),
    recentPartialTrades: partialTrades.slice(-6).reverse(),
  }
}
