/**
 * Quant engine — ties the data layer, the regime classifier, Chan structure and
 * the strategy combiner into one snapshot, and drives the (paper or live) book.
 *
 * One snapshot answers: what phase is each market in, what do the rules think
 * right now, why (per-rule contributions), what would the ticket look like,
 * how is the account doing, what risk is on, and what the LLM overlay said.
 */
import { identifyPlan } from './trade-plan.js'
import { barEvidence, usableMark, fundingEvidence } from './bar-evidence.js'
import * as bars from './bars.js'
import { featureSet } from './indicators.js'
import { describeRegime } from './regime.js'
import { analyze as chanAnalyze } from './chan.js'
import { catalog, combine } from './strategies.js'
import { reverseDirection } from './signal-transform.js'
import { evaluateHolding } from './holding-policy.js'
import { summarizeDecision } from './decision.js'
import * as paper from './paper.js'
import { PERP_DEFAULTS, describeBook } from './portfolio.js'
import { applySizingPolicy } from './sizing-policy.js'
import { evaluatePlaybook } from './playbook.js'
import { evaluateBalance } from './balance.js'
import { applyTrendAlign } from './trend-align.js'
import { loadEnsembleWeights, resolveEnsemble } from './ensemble.js'
import { buildDecisionContributions, contributorIds } from './attribution.js'
import { forceEntryPick } from './force-entry.js'
import { logDecision, logEvent, recentEvents, venueInfo, pendingOrders, resolveStaleOrders } from './execution.js'
import { userStrategies } from './user.js'
import { buildReview, getSession, markEquity, noteOpen, noteOpens, notePartial, noteTrade, noteTrades, progressOf, recordClosedTrades, resume as resumeSession, saveReview, sessionView, setPartial, setTrades, stop as stopSession, syncOpens, syncTrades } from './session.js'
import { getSession as getArchivedSession, listSizingPlans, recordEquity as archiveEquity, recordSizingPlan, recordSession } from './archive.js'
import { loadConfig, publicConfig, universeOf } from './config.js'
import { assess as assessRisk, reaction as riskReaction, correlations, portfolioRisk } from './risk.js'
import { brainDue, brainReady, consult as brainConsult } from './llm.js'
import { join } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { stateDir } from './paths.js'
import { kindOf as notifyKind, notify } from './notify.js'
import { submitProposal, replayOrders } from './order-settlement.js'
import { check as reconcileLive, closeRemotePositions } from './reconcile.js'
import { capturePaperShadowOrders, captureTick, captureTrainingTick, configFingerprint } from './memory/capture.js'
import { buildAssetPriority } from './asset-priority.js'
import { liveEquityGate } from './live-min.js'
import { gateFor, structuredCore } from './memory/core.js'
import { currentWorldProfile, currentWorldScore, strategicScale } from './world/index.js'
import { strategyProfileFromState } from './world/profile.js'
import { matchStrategy, saveTrace } from './world/strategy-evolve.js'
import { sessionInfo } from './world/session.js'
import { flowView } from './world/flow.js'
import { eventBias, listEvents } from './world/events.js'
import { autoStopAutotrain, autotrainRisk, recordAutotrain } from './autotrain.js'
import { memoryDb } from './memory/store.js'
import { cached, json } from '../net.js'
import { pushMessage } from './messages.js'
import { prepareYuanxi, resolveYuanxiConfig } from './yuanxi/provider.js'
import { modelRiskBias } from './yuanxi/protocol.js'
import { composeEntryDecision, yuanxiInstrumentInfo, modelUpdatePolicy } from './yuanxi/decision.js'
import { classifyBase, fullmarketDefs, FULLMARKET_SAMPLE } from './yuanxi/market.js'
import { envInt, mapSettledLimit } from './yuanxi/concurrency.js'
import { controlEntryThreshold, controlModelExecutes, controlNeedsClassic } from './yuanxi/arbitration.js'
import { recordDecisionTraces } from './yuanxi/trace.js'
import { buildDualView, dualEnabled } from './dual.js'
import { activeLossGuards } from './memory/failure-lessons.js'
import { applyAdaptiveLearning } from './online-learner.js'

/** 1.0.109: session stop/loss limits are measured on REAL live equity when live. */
export function stopEquityFor({ live = false, reconcileEquity = null, paperEquity = 0 } = {}) {
  if (live && Number.isFinite(Number(reconcileEquity)) && Number(reconcileEquity) > 0) return Number(reconcileEquity)
  return Number(paperEquity) || 0
}

// 1.0.108 risk-episode state: one partial de-risk per drawdown step / session
// cap instead of halving all positions every 15 minutes while drawdown persists.
const RISK_EPISODE_FILE = () => join(stateDir(), 'risk-episode.json')
function loadRiskEpisode() {
  try { return JSON.parse(readFileSync(RISK_EPISODE_FILE(), 'utf8')) || {} } catch { return {} }
}
function saveRiskEpisode(ep) {
  try { writeFileSync(RISK_EPISODE_FILE(), JSON.stringify(ep, null, 2)) } catch { /* best effort */ }
}
function riskEpisodeGate({ risk, negative, sessionStartedAt, now = Date.now() }) {
  const ep = loadRiskEpisode()
  if (Number(ep.sessionStartedAt) !== Number(sessionStartedAt)) { ep.sessionStartedAt = sessionStartedAt; ep.lastDrawdownPct = null; ep.deriskCount = 0; ep.lastActionAt = 0 }
  const dd = Number(risk?.drawdownPct) || 0
  const threshold = Math.max(0.1, Number(negative?.drawdownPct ?? 2.5))
  const stepPct = Math.max(1, Number(negative?.drawdownStepPct ?? 5))
  const maxDerisk = Math.max(1, Number(negative?.maxDeriskActions ?? 2))
  const deriskCooldownMs = Math.max(10, Number(negative?.deriskCooldownMinutes ?? 60)) * 60000
  const lastDd = ep.lastDrawdownPct == null ? null : Number(ep.lastDrawdownPct)
  // Episode re-arms only after drawdown recovers below half the trigger level;
  // rising to a NEW deeper step (e.g. 2.5% -> 7.5%) may act again, up to cap.
  const recovered = dd < threshold * 0.5
  if (recovered) ep.lastDrawdownPct = null
  const unseen = ep.lastDrawdownPct == null
  const newStep = !unseen && dd >= Number(ep.lastDrawdownPct) + stepPct
  const countOk = Number(ep.deriskCount || 0) < maxDerisk
  const cooldownOk = now - Number(ep.lastActionAt || 0) >= deriskCooldownMs
  return { ep, dd, threshold, stepPct, maxDerisk, unseen, newStep, recovered, countOk, cooldownOk, allow: (unseen || newStep) && countOk && cooldownOk, save: () => saveRiskEpisode(ep) }
}
let lastLiveGuardLogAt = 0

export function recoveryStatus() {
  const info = venueInfo()
  const all = pendingOrders()
  let archived = []
  // Auto-archive historical unconfirmed orders only when the exchange account
  // has been reconciled OK and has no position in that symbol. This stops a
  // stale order (fills-history missing) from blocking new entries forever.
  if (info.live && reconcileState?.ok === true) {
    try {
      archived = resolveStaleOrders({
        olderThanMs: 10 * 60_000,
        remoteKeys: new Set((reconcileState.remotePositions ?? []).map(p => p.key)),
      })
    } catch { /* best effort */ }
  }
  const pending = archived.length ? pendingOrders() : all
  // Paper-only runs must never be blocked by historical LIVE orders; only
  // orders belonging to the current live venue/account can block live entries.
  const relevant = info.live
    ? pending.filter(order => order.venue === info.venue && order.simulated === info.simulated && (!info.accountFingerprint || order.accountFingerprint === info.accountFingerprint))
    : []
  if (archived.length) {
    try {
      logEvent({ kind: 'risk', action: 'recovery', status: 'orphan-archived', venue: info.venue, note: `历史未确认订单 ${archived.length} 笔已自动归档并解除阻断（交易所无对应持仓；保留审计，不纳入盈亏）`, orders: archived })
      pushMessage({ category: 'risk', title: '历史未确认订单已自动归档', body: `已归档 ${archived.length} 笔超时未确认订单并解除新开仓阻断；未发现对应交易所持仓。原订单仍保留在订单账本中供审计。`, meta: { archived } })
    } catch { /* best effort */ }
  }
  return {
    checkedAt: Date.now(), stale: relevant.length, blocked: relevant.length > 0,
    orders: relevant.slice(0, 5).map(order => order.clientOrderId),
    archived,
    // In paper-only mode surface how many historical live orders remain for
    // audit but are NOT blocking the paper track.
    historyOnly: info.live ? 0 : pending.length,
  }
}

/** Instruments the engine can trade or report on. */
/** 战略闸门只缩放新开仓的单笔风险，不改已有仓位与止损止盈。 */
export function adjustRiskForWorld(riskPerTrade, worldScore) {
  const { scale } = strategicScale(worldScore)
  return Number((Number(riskPerTrade) * scale).toFixed(6))
}


export const UNIVERSE = [
  { key: 'BTCUSDT', label: 'BTC', zh: '比特币', market: 'crypto', kind: 'perp', symbol: 'BTCUSDT' },
  { key: 'ETHUSDT', label: 'ETH', zh: '以太坊', market: 'crypto', kind: 'perp', symbol: 'ETHUSDT' },
  { key: 'NVDAUSDT', label: 'NVDA', zh: '英伟达', market: 'us', kind: 'perp', symbol: 'NVDAUSDT' },
  { key: 'TSLAUSDT', label: 'TSLA', zh: '特斯拉', market: 'us', kind: 'perp', symbol: 'TSLAUSDT' },
  { key: 'SPCXUSDT', label: 'SPCX', zh: 'SpaceX', market: 'us', kind: 'perp', symbol: 'SPCXUSDT' },
  { key: 'AAPLUSDT', label: 'AAPL', zh: '苹果', market: 'us', kind: 'perp', symbol: 'AAPLUSDT' },
  { key: 'METAUSDT', label: 'META', zh: 'Meta', market: 'us', kind: 'perp', symbol: 'METAUSDT' },
  { key: 'MUUSDT', label: 'MU', zh: '美光', market: 'us', kind: 'perp', symbol: 'MUUSDT' },
  { key: 'MSFTUSDT', label: 'MSFT', zh: '微软', market: 'us', kind: 'perp', symbol: 'MSFTUSDT' },
  { key: 'GOOGLUSDT', label: 'GOOGL', zh: '谷歌', market: 'us', kind: 'perp', symbol: 'GOOGLUSDT' },
  { key: 'AMZNUSDT', label: 'AMZN', zh: '亚马逊', market: 'us', kind: 'perp', symbol: 'AMZNUSDT' },
  { key: 'AMDUSDT', label: 'AMD', zh: '超威半导体', market: 'us', kind: 'perp', symbol: 'AMDUSDT' },
  { key: 'AVGOUSDT', label: 'AVGO', zh: '博通', market: 'us', kind: 'perp', symbol: 'AVGOUSDT' },
  { key: 'PLTRUSDT', label: 'PLTR', zh: 'Palantir', market: 'us', kind: 'perp', symbol: 'PLTRUSDT' },
  { key: 'COINUSDT', label: 'COIN', zh: 'Coinbase', market: 'us', kind: 'perp', symbol: 'COINUSDT' },
  { key: 'MSTRUSDT', label: 'MSTR', zh: 'Strategy', market: 'us', kind: 'perp', symbol: 'MSTRUSDT' },
  { key: 'SPYUSDT', label: 'SPY', zh: '标普500ETF', market: 'us', kind: 'perp', symbol: 'SPYUSDT' },
  { key: 'QQQUSDT', label: 'QQQ', zh: '纳指100ETF', market: 'us', kind: 'perp', symbol: 'QQQUSDT' },
  { key: '600519', label: '600519', zh: '贵州茅台', market: 'cn', kind: 'stock', secid: '1.600519' },
  { key: '300750', label: '300750', zh: '宁德时代', market: 'cn', kind: 'stock', secid: '0.300750' },
  { key: '000001', label: '000001', zh: '平安银行', market: 'cn', kind: 'stock', secid: '0.000001' },
  { key: 'SH000001', label: 'SH', zh: '上证指数', market: 'cn', kind: 'index', secid: '1.000001' },
  // Full-market OKX USDT perps (stocks/ETFs/commodities) that the model covers.
  // The collector's fullmarket-data/universe.json adds the rest dynamically via
  // defOf/library; this embedded sample keeps the user-required names classed
  // correctly (market us/commodity, kind stock/etf/commodity) before it exists.
  ...FULLMARKET_SAMPLE.map(def => ({ ...def })),
]

/**
 * Resolve any pool symbol to an instrument definition, so the panel can add
 * contracts that are not in the curated list. USDT perps are derived by
 * stripping the quote; 6-digit codes and SH/SZ prefixed codes are A-shares.
 *
 * USDT perps are no longer "crypto by default": the full-market catalog maps
 * OKX stocks/ETFs/commodities (RKLB/ORCL/SOXL/XAU…) to market us/commodity and
 * kind stock/etf/commodity. Anything the catalog does not know keeps the old
 * crypto/perp default, so the legacy 4-coin / 20-symbol behaviour is unchanged.
 */
export function defOf(key) {
  const wanted = String(key ?? '').trim().toUpperCase()
  const known = UNIVERSE.find(def => def.key === wanted)
  if (known) return known
  // Base length 1 is allowed for the fullmarket `OUSDT` (base `O`) — otherwise
  // buildSnapshot drops OUSDT from `defs` before evaluation even if the
  // collector's universe/config includes it (172 -> 171 gap).
  const usdt = /^([A-Z0-9]{1,24})USDT$/.exec(wanted)
  if (usdt) {
    const base = usdt[1]
    const classified = classifyBase(base)
    if (classified) {
      return { key: wanted, label: base, zh: classified.zh ?? base, market: classified.market, kind: classified.kind, symbol: wanted }
    }
    return { key: wanted, label: base, zh: base, market: 'crypto', kind: 'perp', symbol: wanted }
  }
  const cnMatch = wanted.match(/^(SH|SZ)?(\d{6})$/)
  if (cnMatch) {
    const prefix = cnMatch[1] ?? (String(cnMatch[2]).startsWith('6') ? 'SH' : 'SZ')
    const code = cnMatch[2]
    return {
      key: wanted,
      label: code,
      zh: code,
      market: 'cn',
      kind: 'stock',
      secid: `${prefix === 'SH' ? '1' : '0'}.${code}`,
    }
  }
  return null
}

/**
 * Pool list shown by the panel: curated UNIVERSE first (labels/zh preserved),
 * then every additional instrument from the collector's fullmarket universe.json
 * (or the embedded sample when the file is absent). Read-only + cached by
 * mtime; a broken file just yields the curated list.
 */
export function libraryDefinitions() {
  const out = UNIVERSE.map(def => ({ ...def }))
  const seen = new Set(out.map(def => def.key))
  try {
    for (const def of fullmarketDefs()) {
      if (!def?.key || seen.has(def.key)) continue
      seen.add(def.key)
      out.push(def)
    }
  } catch { /* the fullmarket catalog must never break a snapshot */ }
  return out
}

const FAST_INTERVAL = '1h'
const SLOW_INTERVAL = '1d'
const FAST_LIMIT = 300
const SLOW_LIMIT = 150

/**
 * Brain state: the last verdict (applied on the next tick), when it was asked,
 * how many times in the last hour (the cost cap), and the last error.
 */
const llmState = { lastAt: 0, last: null, error: null, calls: [], asked: 0 }
/** A brain freeze is shorter than a risk freeze: it is a 20-minute "wait and see". */
const BRAIN_FREEZE_MS = 20 * 60 * 1000
let brainFrozenUntil = 0
// A reasoning model can take one to two minutes; that must never sit inside the
// tick, or a stop-loss would go unchecked for the whole call.
let brainBusy = false
// De-dupes the holding-policy deadline warning: one push per position+deadline.
const warnedHolds = new Map()

/**
 * The brain may lean on the trailing stop, never replace it: tighter when the
 * tape is crowded and fragile (protect the gain), looser when the trend is
 * smooth (do not get shaken out by noise). Multipliers stay inside ±30%.
 */
function scaleTrail(trail, bias) {
  if (!trail || !trail.enabled) return trail
  if (bias === 'tighten') {
    return { ...trail, beAtR: Number((trail.beAtR * 0.85).toFixed(2)), trailAtR: Number((trail.trailAtR * 0.85).toFixed(2)), trailR: Number((trail.trailR * 0.75).toFixed(2)) }
  }
  if (bias === 'loosen') {
    return { ...trail, beAtR: Number((trail.beAtR * 1.15).toFixed(2)), trailAtR: Number((trail.trailAtR * 1.15).toFixed(2)), trailR: Number((trail.trailR * 1.3).toFixed(2)) }
  }
  return trail
}

/** Risk actions cool down so a persistent drawdown cannot drain the book tick by tick. */
const RISK_COOLDOWN_MS = 20 * 60 * 1000
let riskActionAt = 0

/**
 * A freeze stops *opening* new positions while leaving the open book managed by
 * its own stops and targets. It is the answer to "one trigger should not end my
 * run": risk can still cut exposure without killing the session.
 */
const FREEZE_MS = 45 * 60 * 1000
let frozenUntil = 0

/** Funding / crowding inputs for the derivatives strategies. */
async function derivatives() {
  return cached('q.deriv', 45000, async () => {
    const symbols = ['BTCUSDT', 'ETHUSDT']
    const [premiums, oiRows, settlements, ...ratioRows] = await Promise.all([
      json('https://fapi.binance.com/fapi/v1/premiumIndex', { useProxy: true, timeout: 12000 }).catch(() => []),
      Promise.all(symbols.map(symbol => json(`https://fapi.binance.com/fapi/v1/openInterest?symbol=${symbol}`,
        { useProxy: true, timeout: 12000 }).catch(() => null))),
      Promise.all(symbols.map(symbol => cached('settlement.' + symbol, 300000, () =>
        json(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${symbol}&limit=2`, { useProxy: true, timeout: 12000 })).catch(() => []))),
      ...symbols.map(symbol => json(
        `https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=${symbol}&period=1h&limit=1`,
        { useProxy: true, timeout: 12000 },
      ).catch(() => [])),
    ])
    const funding = new Map()
    const fundingRecords = new Map()
    for (const [i, symbol] of symbols.entries()) {
      const record = fundingEvidence(symbol, settlements[i])
      if (record) { funding.set(symbol, record.annualizedPct); fundingRecords.set(symbol, record) }
    }
    const premium = new Map()
    for (const row of Array.isArray(premiums) ? premiums : []) {
      const mark = Number(row?.markPrice)
      const index = Number(row?.indexPrice)
      if (row?.symbol && mark > 0 && index > 0) premium.set(row.symbol, Number((((mark - index) / index) * 10000).toFixed(2)))
    }
    const ratio = new Map()
    ;['BTCUSDT', 'ETHUSDT'].forEach((symbol, index) => {
      const rows = ratioRows[index]
      const row = Array.isArray(rows) && rows.length ? rows[rows.length - 1] : null
      const value = Number(row?.longAccount)
      if (Number.isFinite(value)) ratio.set(symbol, value)
    })
    const oi = new Map(oiRows.filter(row => row?.openInterest != null && Number.isFinite(Number(row.openInterest))).map(row => [row.symbol, Number(row.openInterest)]))
    return { funding, fundingRecords, ratio, premium, oi }
  })
}

async function barsFor(def) {
  if (def.market === 'cn') {
    const [fast, slow] = await Promise.all([
      bars.ashareBars(def.secid, FAST_LIMIT, 60),
      bars.ashareBars(def.secid, SLOW_LIMIT, 101),
    ])
    return { fast, slow }
  }
  const [fast, slow] = await Promise.all([
    bars.perpBars(def.symbol, FAST_INTERVAL, FAST_LIMIT),
    bars.perpBars(def.symbol, SLOW_INTERVAL, SLOW_LIMIT),
  ])
  return { fast, slow }
}

/**
 * Fast-path switch for macro-covered symbols.
 *   D01_MODEL_FAST_PATH=0|false|off -> never
 *   D01_MODEL_FAST_PATH=1|true|on   -> force (also for the legacy 4-coin pool; tests)
 *   unset|auto                      -> only when covered.size > 4 (full-market
 *                                      pool). The old 4-coin macro keeps the full
 *                                      classic evaluate byte-for-byte.
 */
export function modelFastPathMode() {
  const raw = String(process.env.D01_MODEL_FAST_PATH ?? 'auto').trim().toLowerCase()
  if (['0', 'false', 'off', 'no', 'disabled'].includes(raw)) return false
  if (['1', 'true', 'on', 'yes', 'force'].includes(raw)) return true
  return 'auto'
}

/**
 * `gateFor()` prefers a symbol's exact-regime cell (`core:<key>:<regime>`) and
 * falls back to `core:<key>:*`. The fast path derives its regime from 1h bars
 * only, so its regime id can differ from the classic (1h+1d) one. For any
 * symbol that has a regime-specific core cell (any quality — an exact `ok`
 * cell can mask a wildcard `caution`) we fall back to the full classic
 * evaluate, preserving the exact gate decision. Wildcard-only symbols are
 * safe either way. Returns null when the memory DB cannot be read (fast path
 * is then disabled for the tick, not assumed safe).
 */
function regimeSpecificGateKeys() {
  try {
    const rows = memoryDb()
      .prepare("SELECT DISTINCT instrument FROM memory_core WHERE regime IS NOT NULL AND regime != '*'")
      .all()
    return new Set(rows.map(row => String(row.instrument ?? '')).filter(Boolean))
  } catch {
    return null
  }
}

/**
 * Is this symbol eligible for the macro model-only fast path? Exported for
 * tests/observability; buildSnapshot passes the already-computed gate set.
 * Covered symbols are model-owned whether or not their live row is valid:
 * `composeEntryDecision` (primary mode) returns flat when there is no signal
 * and `modelUpdatePolicy` applies stalePolicy — the classic score can never
 * open a covered position on the fast path.
 */
export function modelFastPathEligible({ yuanxi, def, setting = modelFastPathMode(), gateKeys = null, control = null } = {}) {
  if (!yuanxi || yuanxi.enabled !== true) return false
  if (!(yuanxi.engine === 'macro' || yuanxi.status?.engine === 'macro')) return false
  if (!def || def.kind === 'index' || def.market === 'cn') return false
  if (typeof yuanxi.covered?.has !== 'function' || !yuanxi.covered.has(def.key)) return false
  if (typeof yuanxi.signals?.has !== 'function') return false
  const controlMode = control?.mode ?? null
  if (controlMode) {
    // "Classic × model" control: modes that need the classic evaluation must
    // never use the 1h-only fast path. model_primary with fallback=classic may
    // fast-path only the symbols that actually have a valid model signal; stale
    // covered symbols need the classic fallback. shadow/model_only never need
    // classic, so all covered symbols can use the fast path (even stale: the
    // model-only flat + stalePolicy semantics apply).
    if (setting === false) return false
    if (controlNeedsClassic(control, { hasModelSignal: yuanxi.signals.has(def.key) })) return false
  } else {
    // Legacy (no control mode): original behaviour, unchanged.
    if (yuanxi.mode !== 'primary') return false
    if (setting !== true && setting !== 'auto') return false
    // Legacy 4-coin coverage: default keeps the complete classic evaluate (and
    // its classic contributions/regime display) unless D01_MODEL_FAST_PATH=1.
    if (setting === 'auto' && (yuanxi.covered?.size ?? 0) <= 4) return false
  }
  if (gateKeys && typeof gateKeys.has === 'function' && gateKeys.has(def.key)) return false
  return true
}

function sparkline(candles, count = 48) {
  return candles.slice(-count).map(candle => Number(candle[4].toFixed(6)))
}

/**
 * Evaluate one instrument. Returns a compact, UI-ready record plus the fields
 * the paper account needs to size a ticket.
 */
export async function evaluate(def, deriv, extra = [], overlay = null, tuning = null, market = {}, options = {}) {
  const clock = () => (globalThis.performance?.now?.() ?? Date.now())
  const t0 = clock()
  // options.fastModel: macro-covered symbol in primary mode — the model signal
  // is the only signal, so only the 1h tape is needed (price/ATR/high/low and
  // hourlyReturns for correlations). options.loadBars is a test hook; production
  // always goes through bars.js (and its concurrency limiter/cache).
  const fastModel = options?.fastModel === true && def.market !== 'cn'
  // "Classic × model" control (only when a valid yuanxi.control.mode is set).
  // evaluate() receives it via market.control from buildSnapshot; tests may
  // pass it directly. null => legacy primary/advisory decision path.
  const control = market.control && market.control.mode ? market.control : null
  let fast
  let slow
  if (typeof options?.loadBars === 'function') {
    const loaded = await options.loadBars(def, { fastOnly: fastModel })
    fast = loaded?.fast ?? null
    slow = fastModel ? null : (loaded?.slow ?? null)
  } else if (fastModel) {
    fast = await bars.perpBars(def.symbol, FAST_INTERVAL, FAST_LIMIT)
    slow = null
  } else {
    ;({ fast, slow } = await barsFor(def))
  }
  const tBars = clock()
  if (!fast || fast.length < 40) throw new Error(`not enough bars for ${def.key}`)
  const features = featureSet(fast)
  const tFeatures = clock()
  const extras = (() => {
    if (def.market === 'cn') return undefined
    const apr = deriv.funding.get(def.symbol)
    const longRatio = deriv.ratio.get(def.symbol)
    const premiumBps = deriv.premium?.get(def.symbol)
    const openInterest = deriv.oi?.get(def.symbol)
    return { openInterest, fundingRecord: deriv.fundingRecords?.get(def.symbol) ?? null, fundingApr: apr ?? null, longRatio: longRatio ?? null, premiumBps: premiumBps ?? null, pricePct: features.ret24 ?? 0 }
  })()
  const regime = describeRegime(fast, slow, { breadth: null }, def.key)
  const tRegime = clock()
  const chan = def.market === 'cn' ? chanAnalyze(fast) : undefined
  const tChan = clock()
  const marketSession = sessionInfo(def.market)
  const threshold = (def.market === 'cn' ? 0.18 : 0.24) * (1 + (Number(overlay?.gateTweak) || 0)) * marketSession.thresholdMult
  // A profitable archived combination for this regime overrides the global
  // weights. Otherwise the trained global weights stay in force.
  // Covered fast path: no 1d clock, no classic strategy scoring. A stub
  // combined is enough — in primary mode composeEntryDecision ignores its net
  // and uses the model direction/size/plan; if there is no model signal (stale)
  // it yields flat and modelUpdatePolicy keeps the symbol close-only/hold.
  const matched = fastModel ? null : matchStrategy(regime.id)
  const combined = fastModel
    ? { net: 0, direction: 'flat', contributions: [], weightedTotal: 0, weightTotal: 0, affinity: 0 }
    : combine({ features, candles: fast, regime, extras, chan, market }, {
      threshold,
      extra,
      disabled: tuning?.disabled ?? [],
      weights: matched?.weights ?? tuning?.weights ?? {},
    })
  // LLM overlay + optional YUANSHI primary override live in a pure helper so
  // the compatibility rules can be tested without fetching live bars.
  const planTuning = matched?.tuning ?? tuning?.tuning ?? loadConfig().strategies?.tuning ?? {}
  const decision = composeEntryDecision({
    def,
    combined,
    threshold,
    overlay,
    marketSession,
    yx: market.yuanxi ?? null,
    features,
    planTuning,
    control,
  })
  const {
    net,
    direction,
    shaped,
    plan,
    reference,
    vetoed,
    yxCovered,
    yxSignal,
    yxValid,
    yxPrimary,
    thresholdUsed,
  } = decision
  const tCombine = clock()
  const evidence = barEvidence(def, fast.at(-1), bars.qualityOf(def), Date.now())
  const lastSlow = slow?.[slow.length - 1] ?? null
  return {
    hourlyReturns: def.market === 'cn' ? [] : fast.slice(-50, -1).flatMap((bar, i, window) =>
      i && bar[0] - window[i - 1][0] === 3600000 && window[i - 1][4] > 0 && bar[4] > 0
        ? [[bar[0], Math.log(bar[4] / window[i - 1][4])]] : []),
    tape: def.market === 'cn' ? null : bars.hourlyFlow(fast),
    trend126: slow?.length >= 128 && slow.at(-128)[4] > 0 ? slow.at(-2)[4] / slow.at(-128)[4] - 1 : null,
    key: def.key,
    label: def.label,
    session: marketSession,
    zh: def.zh,
    market: def.market,
    kind: def.kind,
    price: features.price,
    pct24: (() => {
      if (def.market === 'cn') {
        const prev = fast[fast.length - 2]
        return prev && prev[4] ? Number((((features.price / prev[4]) - 1) * 100).toFixed(2)) : null
      }
      const prev = fast[fast.length - 25] ?? fast[0]
      return prev && prev[4] ? Number((((features.price / prev[4]) - 1) * 100).toFixed(2)) : null
    })(),
    regime,
    features: {
      rsi: features.rsi,
      adx: features.adx,
      atrPct: features.atrPct,
      atr: features.atr,
      ema20: features.ema20,
      ema50: features.ema50,
      ret6: features.ret6,
      ret24: features.ret24,
      widthPctile: features.widthPctile,
      atrPctile: features.atrPctile,
    },
    extras: extras ?? null,
    signal: {
      net,
      baseNet: combined.net,
      direction,
      conviction: decision.conviction,
      threshold: Number(thresholdUsed.toFixed(4)),
      llmAdjust: decision.llmAdjust,
      llmAdjustIgnored: decision.llmAdjustIgnored,
      vetoed,
      engine: decision.engine,
      modelVersion: decision.modelVersion ?? null,
      modelSize: decision.modelSize ?? null,
      modelNet: decision.modelNet ?? null,
      ...(decision.control ? { control: decision.control } : {}),
      contributions: shaped.contributions ?? combined.contributions,
      weightedTotal: combined.weightedTotal,
      weightTotal: combined.weightTotal,
      affinity: combined.affinity,
    },
    yuanxi: yuanxiInstrumentInfo({ yx: market.yuanxi ?? null, yxCovered, yxSignal, yxValid, yxPrimary, control: decision.control ?? null }),
    ...(decision.control ? { control: decision.control } : {}),
    plan,
    reference,
    chan: chan ? {
      trend: chan.trend,
      points: chan.points.slice(-3).map(point => ({
        type: point.type, index: point.index, price: point.price, ts: point.ts, note: point.note ?? null,
      })),
      centers: chan.centers.slice(-2).map(center => ({
        zg: center.zg, zd: center.zd, startIndex: center.startIndex, endIndex: center.endIndex,
      })),
    } : null,
    spark: sparkline(fast),
    dataQuality: evidence.quality,
    evidence,
    lastBar: (() => {
      const bar = fast[fast.length - 1]
      return bar ? { ts: bar[0], open: bar[1], high: bar[2], low: bar[3], close: bar[4], volume: bar[5] } : null
    })(),
    // 1h volume ratio vs previous 20 bars + last-bar range/ATR: inputs for the
    // auxiliary 1h volume-spike/pullback playbook (proxy when volume is absent).
    volumeRatio: (() => {
      const prev = fast.slice(-21, -1)
      const avg = prev.length ? prev.reduce((sum, bar) => sum + (Number(bar[5]) || 0), 0) / prev.length : 0
      const lastVol = Number(fast[fast.length - 1]?.[5]) || 0
      return avg > 0 ? Number((lastVol / avg).toFixed(2)) : null
    })(),
    barRangeAtr: (() => {
      const bar = fast[fast.length - 1]
      const a = Number(features?.atr)
      return bar && a > 0 ? Number(((bar[2] - bar[3]) / a).toFixed(2)) : null
    })(),
    slow: lastSlow ? { close: lastSlow[4], ts: lastSlow[0] } : null,
    // true => macro-covered 1h-only model fast path (see modelFastPathEligible)
    fastPath: fastModel,
    latency: {
      totalMs: Number((tCombine - t0).toFixed(1)),
      stages: {
        bars: Number((tBars - t0).toFixed(1)),
        features: Number((tFeatures - tBars).toFixed(1)),
        regime: Number((tRegime - tFeatures).toFixed(1)),
        chan: Number((tChan - tRegime).toFixed(1)),
        combine: Number((tCombine - tChan).toFixed(1)),
      },
    },
    updatedAt: Date.now(),
  }
}

let lastSnapshot = null
let lastPaperShadowAt = 0
const coreLogged = new Map()
const opportunityLogged = new Set()
// /snapshot 以 tick=false 重建视图时不会重新跑核心闸门；保留最近一次结果，
// 否则页面每次轮询都会把 core 显示成 null。
let lastCoreSummary = null
let lastAssetPriority = null
let lastShadowDiag = null
let lastCoreBuildAt = 0
let reconcileState = { ok: true, checkedAt: 0 }

/** Clear a stale live-reconcile failure when the operator explicitly starts a new run. */
export function resetReconcile() {
  reconcileState = { ok: true, checkedAt: 0, accountFingerprint: null }
}
let lastError = null

/** Log label: the real venue once armed, otherwise the paper book. */
function venueLabel() {
  const info = venueInfo()
  return info.live ? info.venue : 'paper'
}

/**
 * Push one closed trade to the user's phone.
 *
 * Fire-and-forget on purpose: a broken webhook must never delay or block a tick,
 * and the engine's own log stays the source of truth. Dedupe lives in notify.js.
 */
function pushTradeNotice(event) {
  const kind = notifyKind(event?.reason)
  if (!kind) return
  const pnl = Number(event.pnl ?? 0)
  const side = event.side === 'long' ? '多' : '空'
  const head = {
    'stop-loss': '止损触发',
    'take-profit': '止盈达成',
    trail: '移动止损出场',
    'session-stop': '会话停止',
  }[kind] ?? '成交'
  const title = `D-01 ${head} · ${event.label ?? event.key}`
  const body = [
    `${side} ${Number(event.qty ?? 0).toFixed(4)} @ ${event.exit}`,
    `盈亏 ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} U`,
    `原因 ${event.reason}`,
  ].join('\n')
  void notify({ title, body, kind, key: `${event.key}:${event.reason}` }).catch(() => null)
}

async function closeSelected(state, key, price, reason, options) {
  const position = state.positions[key]
  if (!position || !Number.isFinite(price) || price <= 0) return null
  if (venueInfo().live) return submitProposal(state, { position: { ...position }, qty: position.qty * (options.portion ?? 1), price, reason, reduceOnly: true }, options.fees)
  if (position.clientOrderId || position.accountFingerprint) return null
  return paper.closeInstrument(state, key, price, reason, options)
}

export function recoverExecution() {
  return queued(() => replayOrders(paper.loadState()))
}

export function closePaper(keys, reason) {
  return queued(async () => {
    const state = paper.loadState()
    const venue = venueInfo()
    const marks = Object.fromEntries((lastGood()?.instruments ?? []).filter(item => usableMark(item, venue)).map(item => [item.key, item.price]))
    return closeEverything(state, marks, loadConfig(), reason, Date.now(), keys)
  })
}

async function closeEverything(state, marks, config, reason, ts, keys) {
  const closed = []
  for (const [key, pos] of Object.entries(state.positions)) {
    if (keys && !keys.includes('all') && !keys.includes(key)) continue
    const trade = await closeSelected(state, key, marks[key] ?? (venueInfo().live ? pos.lastPrice ?? pos.entry : null), reason, { fees: config.fees, ts })
    if (trade) closed.push(trade)
  }
  for (const trade of closed) {
    logEvent({
      kind: 'trade',
      action: 'close',
      key: trade.key,
      label: trade.label,
      side: trade.side,
      qty: trade.qty,
      price: trade.exit,
      pnl: trade.pnl,
      fee: trade.fee,
      funding: trade.funding,
      status: 'filled',
      venue: venueLabel(),
      reason,
      note: `${reason} · 费用 ${trade.fee} · 资金费 ${trade.funding}`,
    })
  }
  paper.saveState(state)
  // A manual / flatten close is a closed round trip for the current run. Only a
  // RUNNING session counts (noteTrades no-ops after stop, so stop/activation/
  // session-stop flatten never inflate a finished run). Tick automatic exits are
  // counted separately in the `events` loop of buildSnapshot — closeEverything
  // is never used for those, so there is no double count.
  if (closed.length) noteTrades(closed.length)
  return closed
}

/**
 * 1.0.109: after a stop/flatten, tracked closes may leave an exchange position
 * behind (lot rounding, an untracked fill, or an order that settled late).
 * Query the venue and reduceOnly the leftovers so "stop" really means flat.
 */
export async function flattenRemainingLive(reason = 'session-stop') {
  const info = venueInfo()
  if (!info.live) return { ok: true, paper: true, acted: [], remaining: 0 }
  try {
    await new Promise(resolve => setTimeout(resolve, 1500))
    const rows = info.venue === 'okx'
      ? await (await import('./venue-okx.js')).positions()
      : await (await import('./venue.js')).positions()
    const extras = (Array.isArray(rows) ? rows : []).map(row => {
      const side = row.side ?? (Number(row.posSide === 'short' ? -1 : Number(row.amt ?? 0)) < 0 ? 'short' : 'long')
      return { key: row.key ?? row.symbol, side, qty: Number(row.baseQty ?? Math.abs(Number(row.amt ?? row.qty ?? 0))) }
    }).filter(row => row.key && row.qty > 0)
    if (!extras.length) return { ok: true, acted: [], remaining: 0 }
    const acted = await closeRemotePositions({ extra: extras })
    const closedOk = acted.filter(a => a.action === 'close-remote').length
    logEvent({ kind: 'risk', action: 'flatten-remaining', status: closedOk === extras.length ? 'ok' : 'partial', reason, note: `停止后仍有 ${extras.length} 个交易所持仓，已直接 reduceOnly 平仓：${acted.map(a => `${a.key}:${a.action}`).join(' · ')}`, acted })
    try { pushMessage({ category: 'risk', title: closedOk === extras.length ? '停止后残留持仓已强制平掉' : '停止后仍有残留持仓，部分平仓失败', body: `${extras.map(x => `${x.key} ${x.side} ${x.qty}`).join(' · ')} → ${acted.map(a => `${a.key}:${a.action}${a.error ? ' ' + a.error : ''}`).join(' · ')}`, meta: { acted } }) } catch { /* best effort */ }
    return { ok: closedOk === extras.length, acted, remaining: extras.length - closedOk }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error).slice(0, 200) }
  }
}

// ---------------------------------------------------------------------------
// task-54 dual-track: live primary + parallel paper shadow.
//
// The live track keeps the legacy session.json/paper.json and the existing
// venue/order/reconcile/cooldown path. The paper shadow is executed from the
// SAME evaluated instruments (same active model / one loop / same forecasts)
// against its own ledger (paper-parallel.json), session (session-paper.json),
// audit log (execution-paper.json), sizing/portfolio/risk budget and counters.
// It never writes orders.json / reject-cooldowns.json / the live ledger and it
// never calls submitProposal/closeSelected (so it cannot place a real order).
// ---------------------------------------------------------------------------
const PAPER_SHADOW_LOG = () => join(stateDir(), 'execution-paper.json')
function paperLogEvent(event) {
  try {
    const file = PAPER_SHADOW_LOG()
    let log = { events: [] }
    try { log = JSON.parse(readFileSync(file, 'utf8')) } catch { log = { events: [] } }
    const entry = {
      id: `pp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      ts: Date.now(), account: 'paper', venue: 'paper-parallel', ...event,
    }
    log.events = [entry, ...(Array.isArray(log.events) ? log.events : [])].slice(0, 400)
    writeFileSync(file, JSON.stringify({ events: log.events, updatedAt: Date.now() }))
    return entry
  } catch { return null }
}
export function recentPaperShadowEvents(limit = 40) {
  try {
    const log = JSON.parse(readFileSync(PAPER_SHADOW_LOG(), 'utf8'))
    return { events: (log.events ?? []).slice(0, Math.max(1, limit)), total: (log.events ?? []).length }
  } catch { return { events: [], total: 0 } }
}

/** Close paper-shadow positions only (never the live ledger / venue). */
export async function closePaperShadow(keys = ['all'], reason = 'manual-close', { marks: marksArg = null } = {}) {
  const state = paper.loadState('paper')
  let marks = marksArg
  if (!marks) {
    const venue = venueInfo()
    marks = Object.fromEntries((lastGood()?.instruments ?? []).filter(item => usableMark(item, venue)).map(item => [item.key, item.price]))
  }
  const closed = []
  for (const [key, pos] of Object.entries(state.positions ?? {})) {
    if (keys && !keys.includes('all') && !keys.includes(key)) continue
    const price = Number(marks[key] ?? pos.lastPrice ?? pos.entry)
    if (!(price > 0)) continue
    const trade = paper.closeInstrument(state, key, price, reason, { fees: loadConfig().fees, ts: Date.now() })
    if (!trade) continue
    closed.push(trade)
    paperLogEvent({
      kind: 'trade', action: 'close', key, label: trade.label, side: trade.side, qty: trade.qty,
      price: trade.exit, pnl: trade.pnl, fee: trade.fee, funding: trade.funding, status: 'filled',
      reason, note: `paper shadow · ${reason}`,
    })
  }
  if (closed.length) {
    paper.saveState(state, 'paper')
    // 1.0.119: goal-stop flattens happen after the session status is already
    // 'stopped'; noteTrades() is a no-op then. Count them explicitly so
    // session.trades/review.trades match the ledger (was 0 while 7 closes).
    const sess = getSession('paper')
    if (sess.status === 'running') noteTrades(closed.length, 'paper')
    // Only GOAL auto-stops count the stop-flatten closes. Manual stop keeps the
    // established "flatten after stop is not counted in trades" semantics (see
    // yuanxi-dual-sessions test); autotrain's stop-flatten closes are journaled
    // separately anyway.
    else if (['profit', 'loss', 'time', 'trades'].includes(String(sess.stopReason ?? ''))) recordClosedTrades(closed.length, 'paper')
  }
  return closed
}

/** Stop the paper shadow session (optionally flatten per exitPolicy) — live untouched. */
export async function stopPaperShadow(reason = 'manual') {
  const marks = {}
  const venue = venueInfo()
  for (const item of lastGood()?.instruments ?? []) if (usableMark(item, venue)) marks[item.key] = item.price
  const before = paper.loadState('paper')
  const equity = paper.summarise(before, marks).equity
  const result = stopSession(reason, equity, 'paper')
  let closed = []
  if (result.stopped && loadConfig().exitPolicy?.onStop === 'close' && Object.keys(before.positions ?? {}).length) {
    closed = await closePaperShadow(['all'], reason, { marks })
  }
  if (result.stopped) {
    paperLogEvent({ kind: 'session', action: 'stop', status: result.reason ?? reason, note: `paper shadow stop · ${reason}` })
    try {
      const after = paper.loadState('paper')
      const summary = paper.summarise(after, marks)
      const review = buildReview({ session: getSession('paper'), summary, events: closed, instruments: [], trades: after.trades ?? [] })
      saveReview(review, 'paper')
    } catch { /* review is best effort */ }
  }
  return { ...result, closed }
}

/**
 * One tick of the parallel paper shadow. Exported for tests / diagnostics.
 * It is independent from the live track: same `instruments` (signals/plans),
 * but paper-only ledger/session/sizing/portfolio/counters/gates. Data quality,
 * frozen/world/model gates are shared (a global kill-switch stops both), while
 * live-only recovery/reconcile/reject-cooldown never blocks paper.
 */
export async function runPaperShadowTick({ instruments = [], config = loadConfig(), marks = {}, now = Date.now(), yuanxi = null, paperRunId = null, overlay = null } = {}) {
  if (!dualEnabled(config)) return { ran: false, skipped: 'not_dual' }
  const ps = getSession('paper')
  if (ps.status !== 'running') return { ran: false, skipped: 'paper_not_running' }
  if (paperRunId && ps.runId !== paperRunId) return { ran: false, skipped: 'paper_run_changed' }
  if (JSON.stringify(config) !== JSON.stringify(loadConfig())) return { ran: false, skipped: 'config_changed' }
  // Never invent a 100k default ledger for a half-configured both mode.
  if (!existsSync(paper.ledgerFile('paper'))) return { ran: false, skipped: 'no_shadow_ledger' }
  const state = paper.loadState('paper')
  const yxCfg = resolveYuanxiConfig(config)
  const control = yxCfg.control ?? null
  const controlMode = control?.mode ?? null
  const yxPrimaryActive = Boolean(yuanxi?.enabled && (controlMode ? controlModelExecutes(control) : yuanxi?.mode === 'primary'))
  const transformMode = config.strategy_runtime?.transform_mode ?? 'normal'
  const frozen = Date.now() < frozenUntil || Date.now() < brainFrozenUntil
  const venueNow = venueInfo()
  const updates = instruments
    .filter(item => item.kind !== 'index' && item.market !== 'cn')
    .map(item => {
      const raw = item.signal.direction
      const direction = entryDirection(raw, transformMode)
      const position = state.positions?.[item.key] ?? null
      const policy = modelUpdatePolicy({
        info: item.yuanxi,
        signal: item.signal,
        direction,
        hasPosition: Boolean(position),
        neverSeen: Boolean(yuanxi?.neverSeen?.has?.(item.key)),
        stalePolicy: yxCfg.stalePolicy,
        frozen,
      })
      return {
        key: item.key, label: item.label, market: item.market, price: item.price,
        high: item.lastBar?.high ?? item.price, low: item.lastBar?.low ?? item.price,
        open: item.lastBar?.open ?? item.price, barStart: item.lastBar?.ts ?? null,
        atr: item.features.atr, regime: item.regime.id, conviction: item.signal.conviction,
        strategyIds: item.signal.engine === 'yuanxi' ? ['yuanshi'] : (item.signal.contributions ?? []).map(row => row.id).filter(Boolean),
        planId: item.tradePlan.planId, decisionId: item.tradePlan.decisionId,
        signalDirection: direction ?? (raw === 'flat' ? null : raw),
        direction: policy.direction, closeOnly: policy.closeOnly, closeReason: policy.closeReason,
        signalAt: item.yuanxi?.entryMs ?? null, modelVersion: item.yuanxi?.modelVersion ?? null,
        modelSize: item.control?.effectiveSize ?? item.yuanxi?.size ?? null,
        dataQuality: usableMark(item, venueNow) ? 'live' : 'degraded',
        ...exitPlanFor(item.plan, item.price, raw, direction),
        fundingApr: item.extras?.fundingApr ?? null,
      }
    })
  const coreGate = gateFor(instruments, { config })
  // Shadow must use the same trend/hedge directions as the primary: override
  // modelUpdatePolicy's direction for stage-aligned (and hedge) rows; otherwise
  // the shadow could stay all-long when the primary has hedge shorts.
  // runPaperShadowTick has no buildSnapshot-local `trendAlign`; rebuild the
  // key→stage map from the already-evaluated instruments. (Undefined
  // `trendAlign` here threw every shadow tick since 1.0.84: paper-parallel
  // froze, dual.paper stayed 0 while autotrain showed live positions.)
  const trendAlignByKey = new Map(instruments.filter(item => item.trendAlign).map(item => [item.key, item.trendAlign]))
  for (const update of updates) {
    const t = trendAlignByKey.get(update.key)
    if (!t) continue
    if (t.action === 'align') {
      update.direction = t.direction
      update.signalDirection = t.direction
      update.conviction = t.conviction
      update.closeOnly = false
      update.closeReason = null
      update.stop = t.stop
      update.stopDistance = t.stopDistance
      update.target1 = t.target1
      update.target2 = t.target2
      update.modelVersion = t.hedge ? 'trend-hedge' : 'trend-align'
      update.planId = `${t.hedge ? 'hedge' : 'trend-align'}-${update.key}`
      update.decisionId = update.planId
    } else {
      update.direction = null
      update.signalDirection = null
      update.conviction = 0
      update.closeOnly = false
    }
  }
  // Shadow uses the SAME ensemble decision as the primary (classic×model
  // weighted coordination) instead of trendAlign-only; otherwise paper shadow
  // and live would diverge whenever the model leg changes the selected side.
  for (const update of updates) {
    const item = instruments.find(i => i.key === update.key)
    const e = item?.ensemble
    if (!e) continue
    if (!e.direction) {
      update.direction = null; update.signalDirection = null; update.conviction = 0
    } else {
      update.direction = e.direction; update.signalDirection = e.direction
      update.conviction = Math.max(0.25, Math.min(1, Number(e.conviction) || 0.25))
      update.closeOnly = false; update.closeReason = null
      const plan = item.tradePlan
      if (plan && Number(plan.stop) > 0 && Number(plan.stopDistance) > 0) {
        update.stop = plan.stop; update.stopDistance = plan.stopDistance
        update.target1 = plan.target1 ?? plan.target ?? undefined; update.target2 = plan.target2 ?? undefined
      }
    }
    update.modelVersion = 'ensemble'
    update.planId = `ensemble-${e.direction ?? 'flat'}-${update.key}`
    update.decisionId = update.planId
    update.contributions = Array.isArray(item.signal?.contributions) ? item.signal.contributions : []
    update.strategyIds = contributorIds(update.contributions, { includeModel: true })
    update.ensemble = e
  }
  // 1.0.114: transform mode is the FINAL entry transform (after ensemble), so
  // 正向/反向/影子 actually change what the shadow training book opens.
  applyExecutionTransform(updates, transformMode)
  const sizing = {
    limits: config.risk ?? {}, correlations: correlations(instruments),
    perp: { ...PERP_DEFAULTS, ...(config.sizing ?? {}), leverage: Number(config.margin?.leverage ?? 1) },
    riskPerTrade: Number(config.sizing?.riskPerTrade ?? paper.PAPER_DEFAULTS.riskPerTrade),
    overrides: config.sizing?.overrides ?? null,
    bias: { ...(config.sizing?.bias ?? {}), ...coreGate.bias },
  }
  applySizingPolicy(sizing, { config, trades: state.trades ?? [] })
  // Same long/short balance & hedge multipliers as the primary (previous shadow
  // path had no balance layer → it opened 7 same-side longs unchecked).
  sizing.balance = { ...(config.balance ?? {}) }
  sizing.exposureMultByKey = {}
  const shadowBlocks = new Set()
  const assetPriority = buildAssetPriority(instruments, { now: Date.now() })
  lastAssetPriority = { at: assetPriority.at, top: assetPriority.top, counts: assetPriority.counts, note: assetPriority.note }
  for (const [key, row] of Object.entries(assetPriority.byKey)) if (row.blockOpen) shadowBlocks.add(key)
  try { const lg = activeLossGuards(); for (const k of lg.symbols) shadowBlocks.add(k); for (const u of updates) if (u.direction && lg.sides.has(`${u.regime ?? 'unknown'}|${u.direction}`)) shadowBlocks.add(u.key) } catch { /* best effort */ }
  const shadowBalance = evaluateBalance({
    updates, openPositions: Object.values(state.positions ?? {}),
    prices: Object.fromEntries(updates.map(u => [u.key, u.price])), equity: Number(state.equity) || 0, config,
  })
  for (const update of updates) {
    const row = shadowBalance.perSymbol?.[update.key]
    if (!row) continue
    if (row.convictionDelta) update.conviction = Math.max(0, Math.min(1, Number(update.conviction) + row.convictionDelta))
    if (row.sizeMult && row.sizeMult !== 1) sizing.exposureMultByKey[update.key] = Number(Math.max(0.1, Math.min(1.5, row.sizeMult)).toFixed(3))
    if (row.block) shadowBlocks.add(update.key)
  }
  for (const update of updates) {
    const t = trendAlignByKey.get(update.key)
    if (!t?.hedge) continue
    // hedge leg smaller unless balance already applied a hedge size multiplier
    if (sizing.exposureMultByKey[update.key] == null) {
      const hm = Math.max(0.1, Math.min(1.5, Number(config.balance?.hedgeSizeMultPct ?? 100) / 100))
      if (hm !== 1) sizing.exposureMultByKey[update.key] = Number(hm.toFixed(3))
    }
  }
  const worldScore = currentWorldScore()
  const profile = strategyProfileFromState()
  // 1.0.126: training must keep learning in a weak macro tape. WorldScore < -0.6
  // hard-blocks NEW LIVE entries (by design), but inheriting that block here made
  // paper-shadow open 0 positions for the whole risk-off period. Training still
  // takes the weak-tape risk discount (×0.6) + portfolio/autotrain scales; only
  // an explicit human world override (profile.blockOpen) can stop training.
  const worldScale = Math.min(Number(profile?.riskScale ?? 1) || 1, strategicScale(worldScore).scale)
  const training = autotrainRisk(state.equity)
  const trainingScale = training.enabled ? Number(training.riskScale ?? 1) : 1
  const sessionRisk = sessionInfo('us').riskMult
  const sniperRisk = lastGood()?.market?.flow?.sniperRisk ?? null
  const sniperScale = sniperRisk === '高' ? 0.7 : 1
  const portfolio = portfolioRisk({ ...paper.markedBook(state, marks), config: { ...config, risk: { ...(config.risk ?? {}), maxPositions: sizing.maxPositions } } })
  sizing.riskPerTrade = Number((sizing.riskPerTrade * worldScale * trainingScale * sessionRisk * sniperScale * portfolio.scale).toFixed(6))
  for (const [key, value] of Object.entries(profile?.symbolBias ?? {})) sizing.bias[key] = Number(((sizing.bias[key] ?? 1) * value).toFixed(6))
  for (const [key, row] of Object.entries(assetPriority.byKey)) {
    if (row.allocation !== 1) sizing.bias[key] = Number(((sizing.bias[key] ?? 1) * row.allocation).toFixed(6))
  }
  if (yxPrimaryActive) {
    for (const item of instruments) {
      if (item.signal.engine !== 'yuanxi' || !item.yuanxi?.valid || item.yuanxi.direction === 'flat') continue
      const bias = modelRiskBias(item.yuanxi.size)
      if (bias > 0) sizing.bias[item.key] = Number(((sizing.bias[item.key] ?? 1) * bias).toFixed(6))
    }
  }
  for (const item of instruments) {
    const mult = Number(item.control?.riskMultiplier)
    if (!Number.isFinite(mult) || mult <= 0 || mult === 1) continue
    sizing.bias[item.key] = Number(((sizing.bias[item.key] ?? 1) * Math.max(0.05, Math.min(1.5, mult))).toFixed(6))
  }
  const worldBlock = Boolean(profile?.blockOpen)
  const fastTraining = Boolean(config.training?.fast)
  const classicEntryThreshold = Number(profile?.threshold ?? 0.24) - (fastTraining ? 0.02 : 0)
  const entryThreshold = controlMode
    ? controlEntryThreshold(control, classicEntryThreshold)
    : (yxPrimaryActive ? 0.24 : classicEntryThreshold)
  const beforeKeys = new Set(Object.keys(state.positions ?? {}))
  updates.sort((a, b) => (Number(shadowBalance.perSymbol?.[b.key]?.score ?? 0) + (assetPriority.byKey[b.key]?.score ?? 50) * 0.01) - (Number(shadowBalance.perSymbol?.[a.key]?.score ?? 0) + (assetPriority.byKey[a.key]?.score ?? 50) * 0.01))
  const blockAll = worldBlock || portfolio.block
  const result = paper.step(state, updates, {
    threshold: entryThreshold, fees: config.fees,
    trail: scaleTrail(config.exitPolicy?.trail ?? null, overlay?.trailBias),
    sizing, blockOpen: coreGate.blockOpen === true ? true : new Set([...(coreGate.blockOpen ?? []), ...shadowBlocks]), blockAll, proposals: null, allowFlip: config.exitPolicy?.allowFlip === true,
  })
  let current = result.state
  lastShadowDiag = {
    at: Date.now(), worldScore: Number.isFinite(Number(worldScore)) ? Number(Number(worldScore).toFixed(4)) : null,
    worldScale, worldBlock, manualWorldBlock: Boolean(profile?.blockOpen), worldScoreHardBlock: strategicScale(worldScore).block,
    threshold: entryThreshold, directional: updates.filter(u => ['long', 'short'].includes(u.direction)).length,
    eligible: updates.filter(u => ['long', 'short'].includes(u.direction) && u.conviction >= entryThreshold && u.dataQuality === 'live' && !shadowBlocks.has(u.key) && !(coreGate.blockOpen instanceof Set && coreGate.blockOpen.has(u.key))).length,
    opened: 0, positions: Object.keys(current.positions ?? {}).length,
  }
  paper.saveState(current, 'paper')
  const events = result.events ?? []
  const opened = Object.keys(current.positions ?? {}).filter(key => !beforeKeys.has(key))
  lastShadowDiag.opened = opened.length
  lastShadowDiag.positions = Object.keys(current.positions ?? {}).length
  for (const key of opened) {
    const pos = current.positions[key]
    noteOpen('paper')
    paperLogEvent({
      kind: 'trade', action: 'open', key, label: pos.label, side: pos.side, qty: Number(Number(pos.qty).toFixed(6)),
      price: pos.entry, stop: pos.stop, target: pos.target1, fee: pos.entryFee, status: 'filled',
      reason: pos.regime ? `regime:${pos.regime}` : null, note: 'paper shadow · 独立账本/会话',
    })
  }
  for (const event of events) {
    if (!event?.key) continue
    paperLogEvent({
      kind: 'trade', action: 'close', key: event.key, label: event.label, side: event.side,
      qty: Number((event.qty ?? 0).toFixed(6)), price: event.exit, pnl: event.pnl, fee: event.fee,
      funding: event.funding, status: 'filled', reason: event.reason, note: `paper shadow · ${event.reason ?? 'close'}`,
    })
  }
  if (events.length) noteTrades(events.length, 'paper')
  // Repair historical paper-shadow under-counts from its own ledger (monotonic, running only).
  let paperSession = getSession('paper')
  if (paperSession.status === 'running' && paperSession.startedAt) {
      const closedThisRun = (current.trades ?? []).filter(trade => Number(trade?.closedAt ?? 0) >= Number(paperSession.startedAt)).length
      const partialThisRun = (current.trades ?? []).filter(trade => Number(trade?.closedAt ?? 0) >= Number(paperSession.startedAt) && ['risk-derisk', 'risk-lock'].includes(String(trade?.reason ?? ''))).length
      const fullClosedThisRun = closedThisRun - partialThisRun
      if (fullClosedThisRun > (paperSession.trades ?? 0)) syncTrades(fullClosedThisRun, 'paper')
      else if (fullClosedThisRun < (paperSession.trades ?? 0)) setTrades(fullClosedThisRun, 'paper')
      if (partialThisRun !== (paperSession.partialCloses ?? 0)) paperSession = setPartial(partialThisRun, 'paper')
  }
  let summary = paper.summarise(current, marks)
  const markOutcome = markEquity(summary.equity, 'paper')
  let stopped = false
  let stopReason = null
  if (markOutcome.stopped) {
    stopped = true
    stopReason = markOutcome.reason ?? 'goal'
    if (config.exitPolicy?.onStop === 'close' && Object.keys(current.positions ?? {}).length) {
      // 1.0.119: capture the stop-flatten closes, reload the ledger and merge
      // them into this tick's events. Previously the stale pre-close `current`
      // was returned (openPositions still 7, trades without the 7 closes,
      // closed events empty), so autotrain never journaled the goal-stop exits.
      const closedOnStop = await closePaperShadow(['all'], `session-stop:${stopReason}`, { marks })
      if (closedOnStop.length) events.push(...closedOnStop)
      current = paper.loadState('paper')
      summary = paper.summarise(paper.loadState('paper'), marks)
    }
    paperLogEvent({ kind: 'session', action: 'stop', status: stopReason, note: `paper shadow · ${stopReason}` })
    try {
      const review = buildReview({ session: getSession('paper'), summary, events, instruments, trades: current.trades ?? [] })
      saveReview(review, 'paper')
    } catch { /* best effort */ }
  }
  // 1.0.109: online adaptive learning on EVERY full paper-shadow close. Weights
  // and stop/target multiples are adjusted from realized attribution and the
  // per-trade counterfactual path replay; shared config applies to live later.
  try {
    const closedFull = (events ?? []).filter(e => e && e.exit != null && !['risk-derisk', 'risk-lock'].includes(String(e.reason ?? '')))
    if (closedFull.length) {
      const lr = applyAdaptiveLearning({ trades: closedFull, source: 'paper-shadow-500U' })
      if (lr?.processed) logEvent({ kind: 'learning', action: 'adaptive', status: 'ok', note: `在线自适应 ${lr.processed} 笔 · 权重 ${lr.weightsChanged?.length ? lr.weightsChanged.join(', ') : '—'}${lr.tuning ? ` · 止损×${lr.tuning.stopAtrMult} 目标×${lr.tuning.target1R}R` : ''}${lr.best ? ` · 反事实最优 止损×${lr.best.stopMult}/目标×${lr.best.targetR}R（${lr.best.n} 笔均值 ${lr.best.avgNet}U）` : ''}` })
      // 1.0.114: a real adaptive weight/tuning change is a strategy trajectory.
      // Previously only classic promotions/rollbacks/manual saves created a
      // trace, so the 轨迹 page looked frozen for days while weights changed.
      if (lr?.changed) {
        try {
          saveTrace({
            reason: `在线自适应 ${lr.processed} 笔 · 权重 ${lr.weightsChanged?.length ? lr.weightsChanged.join(', ') : '调整'}${lr.tuning ? ` · 止损×${lr.tuning.stopAtrMult} 目标×${lr.tuning.target1R}R` : ''}`,
            source: 'adaptive', plans: [],
          })
        } catch { /* trace is best effort */ }
      }
    }
  } catch (error) { logEvent({ kind: 'learning', action: 'adaptive', status: 'error', note: String(error?.message ?? error).slice(0, 160) }) }
  return { ran: true, key: 'paper', opened, closed: events.length, events, positions: Object.values(current.positions ?? {}), trades: current.trades ?? [], positionCount: Object.keys(current.positions ?? {}).length, equity: summary.equity, stopped, stopReason, blockAll, entryThreshold }
}

/**
 * Tick serialisation.
 *
 * Every panel polls `/d01/api/snapshot?tick=1`, and the plugin also has its own
 * 60s loop — so two ticks used to run at the same time. Both read the same
 * paper book and the same session file, then both wrote them back: the loser's
 * writes vanished (the closed-trade counter kept snapping back to 0) and the
 * winner's exits were logged twice. Ticks now queue: a caller that arrives
 * while one is running waits for it instead of starting a second one.
 */
let tickChain = Promise.resolve()
let lastTickDoneAt = 0
let lastTickStartedAt = 0
const MIN_TICK_GAP_MS = 1500

function queued(work) {
  const run = () => work()
  const next = tickChain.then(run, run)
  tickChain = next.then(() => undefined, () => undefined)
  return next
}

/** Full snapshot for the panel; also ticks the book and applies risk reactions. */
/**
 * Map a strategy plan onto the direction that will actually be sent. A reverse
 * run must also mirror the exit geometry: a short needs its stop above entry
 * and its targets below, otherwise the position would stop out on entry.
 * Invalid/missing plans are returned with stopDistance=null so paper.step can
 * refuse the trade instead of opening with a nonsensical exit.
 */
export function exitPlanFor(plan, price, rawDirection, direction) {
  const entry = Number(price)
  const source = plan && Number.isFinite(Number(plan.entry)) ? plan : null
  const rawStop = Number(source?.stop)
  const distance = Number.isFinite(rawStop) && Number.isFinite(entry) ? Math.abs(Number(source.entry) - rawStop) : null
  if (!direction || !(distance > 0) || !Number.isFinite(entry)) return { stopDistance: null, stop: null, target1: null, target2: null }
  const flipped = rawDirection !== 'flat' && rawDirection !== direction
  if (!flipped) {
    return { stopDistance: distance, stop: rawStop, target1: source?.target1 ?? null, target2: source?.target2 ?? null }
  }
  const sign = direction === 'long' ? 1 : -1
  const mirror = value => {
    const n = Number(value)
    return Number.isFinite(n) ? entry + sign * Math.abs(n - Number(source.entry)) : null
  }
  return {
    stopDistance: distance,
    stop: entry - sign * distance,
    target1: mirror(source?.target1),
    target2: mirror(source?.target2),
  }
}

export function snapshot({ tick = false } = {}) {
  // Every snapshot — tick or not — queues behind the same serialisation point.
  // A manual stop (tick:false) and the panel's tick:true poll must never race:
  // otherwise an in-flight tick could still open a position after the run has
  // already been stopped. The 60s loop and every poll collapse into one tick per
  // gap; a non-tick read still waits for any tick in flight, then returns fresh.
  return queued(async () => {
    if (tick && lastSnapshot && Date.now() - lastTickDoneAt < MIN_TICK_GAP_MS && Date.now() - lastTickStartedAt < MIN_TICK_GAP_MS) {
      return lastSnapshot
    }
    lastTickStartedAt = Date.now()
    try {
      return await buildSnapshot({ tick })
    } finally {
      lastTickDoneAt = Date.now()
    }
  })
}

export function entryDirection(raw, mode) {
  if (!['long', 'short'].includes(raw)) return null
  if (mode === 'reverse') return reverseDirection(raw)
  return mode === 'normal' ? raw : null
}

/**
 * 1.0.114: transform mode is an EXECUTION-layer transform. It must be applied
 * AFTER trendAlign + classic×model ensemble; otherwise ensemble overwrote
 * `update.direction` and 正向/反向/影子 had no effect on entries at all.
 * `reverse` flips the final entry direction and mirrors stop/target geometry;
 * `shadow` blocks new entries but keeps existing-position management.
 */
export function applyExecutionTransform(updates, transformMode) {
  if (!['reverse', 'shadow'].includes(transformMode)) return updates
  for (const update of updates) {
    const original = ['long', 'short'].includes(update.direction) ? update.direction : null
    if (!original) continue
    if (transformMode === 'shadow') {
      update.direction = null
      update.signalDirection = null
      update.conviction = 0
      update.closeOnly = false
      update.closeReason = null
      update.modelVersion = 'shadow'
      update.planId = `shadow-${update.key}`
      update.decisionId = update.planId
      continue
    }
    const next = original === 'long' ? 'short' : 'long'
    const entry = Number(update.price)
    const sign = next === 'long' ? 1 : -1
    const fallback = entry > 0 ? Math.max(entry * 0.008, Number(update.atr || 0) * 1.2) : 0
    const stopD = (entry > 0 && Number.isFinite(Number(update.stop))) ? Math.abs(entry - Number(update.stop)) : fallback
    const t1D = (entry > 0 && Number.isFinite(Number(update.target1))) ? Math.abs(Number(update.target1) - entry) : stopD * 1.5
    const t2D = (entry > 0 && Number.isFinite(Number(update.target2))) ? Math.abs(Number(update.target2) - entry) : stopD * 2.2
    update.direction = next
    update.signalDirection = next
    update.modelVersion = `${update.modelVersion || 'ensemble'}+reverse`
    update.planId = `reverse-${next}-${update.key}`
    update.decisionId = update.planId
    if (entry > 0 && stopD > 0) {
      update.stop = entry - sign * stopD
      update.stopDistance = stopD
      update.target1 = entry + sign * t1D
      update.target2 = entry + sign * t2D
    }
  }
  return updates
}

async function buildSnapshot({ tick = false } = {}) {
  const startedAt = globalThis.performance?.now?.() ?? Date.now()
  const config = loadConfig()
  const initialRun = getSession().runId
  // Parallel paper shadow run epoch (task-54): captured before evaluation so a
  // paper session restart/stop during evaluation cannot get a late shadow step.
  const paperRunIdAtStart = getSession('paper').runId
  const dualCfg = dualEnabled(config)
  const validRun = () => {
    const session = getSession()
    return session.status === 'running' && session.runId === initialRun && JSON.stringify(config) === JSON.stringify(loadConfig())
  }
  const active = universeOf(config)
  const defs = active.map(defOf).filter(Boolean)
  const deriv = await derivatives().catch(() => ({ funding: new Map(), ratio: new Map(), premium: new Map() }))
  const user = await userStrategies().catch(() => ({ list: [], error: 'user strategies failed to load' }))

  // ---- the brain's last verdict, applied to this evaluation ---------------
  // A fresh answer lands at the end of a tick and takes effect on the next one,
  // so a slow model call can never block the trading loop.
  const overlay = Date.now() - llmState.lastAt < 2 * (config.llm?.intervalMin ?? 15) * 60000 ? llmState.last : null

  // 资金博弈与已确认事件是“世界 → 资金 → 事件 → 策略”的接口：
  // 每次 tick 只算一次全市场 flow，再按标的取事件 bias，避免 18 个标的重复读盘。
  const eventRows = listEvents()
  const flow = flowView(lastGood() ?? { instruments: [] })
  const eventByKey = new Map(defs.map(def => [def.key, eventBias(def.key, eventRows)]))
  const market = { flow, events: null, world: currentWorldScore() }
  // YUANSHI is an optional external brain. prepareYuanxi never throws and never
  // blocks on a service error: it either hands back validated signals or an
  // empty map, and the primary-mode policy below decides how to stay flat.
  let yuanxi = null
  try {
    yuanxi = await prepareYuanxi({
      defs,
      config,
      marketVenue: venueInfo().live ? venueInfo().venue : 'binance',
      now: Date.now(),
    })
  } catch (error) {
    setError(`YUANSHI bridge: ${String(error?.message ?? error).slice(0, 200)}`)
    yuanxi = { enabled: false, mode: config.yuanxi?.mode ?? 'primary', venue: null, covered: new Set(), signals: new Map(), staleKeys: [], neverSeen: new Set() }
  }
  // ---- per-symbol evaluation: bounded concurrency + macro fast path --------
  // A full-market pool is ~172 symbols × 2 bar series = 344 requests. Never
  // launch them all at once: D01_EVAL_CONCURRENCY (default 8) caps evaluate
  // tasks here, and bars.js has its own D01_BARS_CONCURRENCY cap for the
  // actual HTTP requests (so cache hits / disk reads do not consume a slot).
  const evalConcurrency = envInt('D01_EVAL_CONCURRENCY', 8, { min: 1, max: 32 })
  const fastSetting = modelFastPathMode()
  // "Classic × model" control: a valid control mode overrides the legacy
  // primary/advisory switch for arbitration. No control mode => exact old rules.
  const yxCfg = resolveYuanxiConfig(config)
  const control = yxCfg.control ?? null
  const controlMode = control?.mode ?? null
  const macroEngine = yuanxi?.enabled === true && (yuanxi?.engine === 'macro' || yuanxi?.status?.engine === 'macro')
  const macroPrimary = macroEngine && (controlMode ? true : yuanxi?.mode === 'primary')
  const wantsFast = macroPrimary && fastSetting !== false
    && (controlMode ? true : (fastSetting === true || (yuanxi?.covered?.size ?? 0) > 4))
  // A regime-specific core cell needs the full classic regime (1d clock) for
  // that symbol; an unreadable DB => disable fast path this tick.
  const gateKeys = wantsFast ? regimeSpecificGateKeys() : null
  // Open positions: `risk.assess` can fire a regimeFlip trigger from the exact
  // regime (and `gateFor` keys cells by regime). A held symbol therefore keeps
  // the full classic evaluate; only flat symbols use the 1h-only path. Reading
  // the book here is read-only (the same loadState runs later for the tick).
  let openPositionKeys = null
  if (wantsFast) {
    try { openPositionKeys = new Set(Object.keys(paper.loadState().positions ?? {})) } catch { openPositionKeys = null }
  }
  const protectedKeys = gateKeys && openPositionKeys ? new Set([...gateKeys, ...openPositionKeys]) : null
  const fastAllowed = wantsFast && protectedKeys !== null
  let fastCount = 0
  const settled = await mapSettledLimit(defs, evalConcurrency, def => {
    const fastModel = fastAllowed && modelFastPathEligible({ yuanxi, def, setting: fastSetting, gateKeys: protectedKeys, control })
    if (fastModel) fastCount += 1
    return evaluate(def, deriv, user.list, overlay, config.strategies, {
      ...market, events: eventByKey.get(def.key) ?? null, yuanxi, control,
    }, { fastModel })
  })
  const fastPathInfo = {
    setting: fastSetting === true ? 'on' : fastSetting === false ? 'off' : 'auto',
    // enabled = the fast path actually ran for at least one symbol this tick
    // (classic-needed control modes / all-stale fallback => false).
    enabled: fastAllowed && fastCount > 0,
    fast: fastCount,
    classic: defs.length - fastCount,
    evalConcurrency,
    ...(controlMode ? { controlMode } : {}),
  }
  const instruments = []
  const failures = []
  const configHash = configFingerprint(config)
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      const item = result.value
      const mode = config.strategy_runtime?.transform_mode ?? 'normal'
      const direction = entryDirection(item.signal.direction, mode)
      const geometry = { direction, entry: item.price, ...exitPlanFor(item.plan, item.price, item.signal.direction, direction) }
      item.tradePlan = identifyPlan({ ...item, runId: initialRun, configHash, purpose: mode, geometry })
      instruments.push(item)
    }
    else failures.push({ key: defs[index].key, error: String(result.reason?.message ?? result.reason) })
  })

  // Stage/trend direction alignment: trendUp → long, trendDown → short (with
  // classicNet confirmation); non-trend/uncertain → flat/观望. This is the
  // explicit fix for "上升趋势也显示做空 / 全是空或空仓": model_primary's 12h
  // macro batch stays bearish while short-term stage is trendUp. Mutates the
  // instrument signals/plans BEFORE updates/snapshot so the signal table and
  // entry execution agree. Existing positions are NOT auto-reversed.
  let trendAlign = applyTrendAlign({ instruments, now: Date.now(), config })

  const state = paper.loadState()
  const venue = venueInfo()
  const armed = venue.live
  // Live fills that were pending at the previous tick settle inside replayOrders
  // (they never appear in paper.step's `events`). Capture the book deltas so a
  // late close/open is still counted exactly once in session.trades/opens.
  const keysBeforeReplay = new Set(Object.keys(state.positions ?? {}))
  const tradesBeforeReplay = Array.isArray(state.trades) ? state.trades.length : 0
  if (tick && armed) await replayOrders(state)
  if (tick && armed) {
    const replayedClosed = Math.max(0, (Array.isArray(state.trades) ? state.trades.length : 0) - tradesBeforeReplay)
    const replayedOpened = Object.keys(state.positions ?? {}).filter(key => !keysBeforeReplay.has(key)).length
    if (replayedClosed) noteTrades(replayedClosed)
    if (replayedOpened) noteOpens(replayedOpened)
  }
  const recovery = recoveryStatus()
  let current = state
  // `paper.step` mutates the book in place and hands the same object back, so
  // comparing the result against `state` always says "nothing new" — every
  // entry went unlogged and 已开仓 stayed at 0. Snapshot the keys first.
  const beforeKeys = new Set(Object.keys(state.positions ?? {}))
  let events = []
  const sessionBefore = getSession()
  const priced = instruments.filter(item => usableMark(item, venue))
  const marks = Object.fromEntries(priced.map(item => [item.key, item.price]))
  let risk = null
  let coreSummary = null
  // Declared in the outer snapshot scope: the heavy entry block below is
  // conditional (tick && live && instruments), while the snapshot object is
  // assembled outside it. Without these outer bindings the snapshot build threw
  // "playbook is not defined" after paper.step — live orders/session updated but
  // lastSnapshot never refreshed (UI showed an old snapshot's signals!).
  let playbook = null
  let balance = null

  // The evaluate phase above can take seconds (network bars), so the run may
  // have been stopped while it ran. Re-read the session right before any
  // mutation: a tick that began while running must not open positions, apply
  // risk actions, fire the brain or write a review after the run is stopped.
  const live = tick && validRun()

  // Strategy transform (spec 21.1): `reverse` flips entry direction only; the
  // exits, holds and risk guards authored into the strategy still apply.
  const transformMode = config.strategy_runtime?.transform_mode ?? 'normal'

  if (tick && live && instruments.length && !(dualCfg && !venue.live)) {
    const frozen = Date.now() < frozenUntil || Date.now() < brainFrozenUntil
    // Control modes override the legacy primary/advisory switch: a mode lets
    // the model execute only when it is one of MODEL_EXECUTION_MODES.
    const yxPrimaryActive = Boolean(yuanxi?.enabled && (controlMode ? controlModelExecutes(control) : yuanxi?.mode === 'primary'))
    const updates = instruments
      .filter(item => item.kind !== 'index' && item.market !== 'cn')
      .map(item => {
        const raw = item.signal.direction
        // `flat` is not an entry, so it stays out of the book either way; a
        // reversed run only flips actual entries (long ↔ short).
        const direction = entryDirection(raw, transformMode)
        const position = state.positions?.[item.key] ?? null
        const policy = modelUpdatePolicy({
          info: item.yuanxi,
          signal: item.signal,
          direction,
          hasPosition: Boolean(position),
          neverSeen: Boolean(yuanxi?.neverSeen?.has?.(item.key)),
          stalePolicy: yxCfg.stalePolicy,
          frozen,
        })
        return {
          key: item.key,
          label: item.label,
          market: item.market,
          price: item.price,
          high: item.lastBar?.high ?? item.price,
          low: item.lastBar?.low ?? item.price,
          // The current 1h bar can start BEFORE the position was opened. Its
          // high/low then contain pre-entry prices; using them for stop/target
          // can close at a level touched before we even held the position.
          // paper.step guards with barStart < openedAt (canonical price only).
          open: item.lastBar?.open ?? item.price,
          barStart: item.lastBar?.ts ?? null,
          atr: item.features.atr,
          regime: item.regime.id,
          conviction: item.signal.conviction,
          strategyIds: item.signal.engine === 'yuanxi'
            ? ['yuanshi']
            : (item.signal.contributions ?? []).map(row => row.id).filter(Boolean),
          contributions: [],
          ensemble: null,
          // While frozen the engine keeps managing open positions but takes no new
          // entries: dropping `direction` is enough, paper.step only opens on it.
          planId: item.tradePlan.planId, decisionId: item.tradePlan.decisionId,
          signalDirection: direction ?? (raw === 'flat' ? null : raw),
          direction: policy.direction,
          closeOnly: policy.closeOnly,
          closeReason: policy.closeReason,
          signalAt: item.yuanxi?.entryMs ?? null,
          modelVersion: item.yuanxi?.modelVersion ?? null,
          // Control modes may boost/reduce the effective size; legacy has no item.control.
          modelSize: item.control?.effectiveSize ?? item.yuanxi?.size ?? null,
          dataQuality: usableMark(item, venue) ? 'live' : 'degraded',
          ...exitPlanFor(item.plan, item.price, raw, direction),
          fundingApr: item.extras?.fundingApr ?? null,
        }
      })
    // Apply the trend-aligned direction/plan to the execution updates. Without
    // this, model_primary's policy.direction (model short / stale flat) would
    // keep overriding the stage direction for entries.
    for (const update of updates) {
      const t = trendAlign?.byKey?.[update.key]
      if (!t) continue
      if (t.action === 'align') {
        update.direction = t.direction
        update.signalDirection = t.direction
        update.conviction = t.conviction
        update.closeOnly = false
        update.closeReason = null
        update.stop = t.stop
        update.stopDistance = t.stopDistance
        update.target1 = t.target1
        update.target2 = t.target2
        update.modelVersion = 'trend-align'
        update.planId = `trend-align-${update.key}`
        update.decisionId = `trend-align-${update.key}`
      } else {
        // 观望：no new entry; existing positions are still managed by their stops/targets.
        update.direction = null
        update.signalDirection = null
        update.conviction = 0
        update.closeOnly = false
        update.closeReason = null
      }
    }
    // ---- Classic (trend/classicNet) × YUANSHI-ONE model ensemble ------------
    // Do not flatten just because the two layers disagree. Use adaptive,
    // bounded weights (classic 0.60 / model 0.40 default; self-evolve meta
    // keeps each in 0.35–0.65 and mean-reverts to balance):
    //   one active leg → follow it (absent view can't veto);
    //   agree → weighted average + modest size boost;
    //   opposite → compare weighted net/avg; follow the weighted winner with
    //     reduced size; if near tie but one leg clearly strong → small probe on
    //     the strong leg; only both weak & tied → flat.
    // This replaces the old trendAlign-overrides-model / conflict→flat "摆烂".
    const ensembleMult = {}
    let ensembleWeightsRaw = null
    try { ensembleWeightsRaw = loadEnsembleWeights(process.env.D01_STATE_DIR ?? undefined) } catch { ensembleWeightsRaw = null }
    const ensembleCfg = {
      ...(config.ensemble ?? {}),
      enabled: config.ensemble?.enabled !== false,
      ...(ensembleWeightsRaw ? { classicWeight: ensembleWeightsRaw.classicWeight, modelWeight: ensembleWeightsRaw.modelWeight } : {}),
    }
    for (const update of updates) {
      const item = instruments.find(i => i.key === update.key)
      if (!item) continue
      const t = trendAlign?.byKey?.[update.key]
      const classicLeg = t?.action === 'align' && ['long', 'short'].includes(t.direction)
        ? { direction: t.direction, conviction: Number(t.conviction) || 0, classicNet: Number(t.classicNet) || 0 } : null
      const modelLeg = item.yuanxi?.valid === true && ['long', 'short'].includes(item.yuanxi.direction)
        ? { direction: item.yuanxi.direction, conviction: Number(item.control?.modelConviction ?? item.yuanxi.conviction ?? 0.5) || 0.5, confidence: Number(item.yuanxi.confidence ?? 0) || 0 } : null
      const ens = ensembleCfg.enabled
        ? resolveEnsemble({ classic: classicLeg, model: modelLeg, weights: ensembleCfg, config: ensembleCfg })
        : (classicLeg ? { direction: classicLeg.direction, conviction: classicLeg.conviction, sizeMult: 1, conflict: false, agree: false, reason: 'ensemble disabled → classic/trend only' } : { direction: null, conviction: 0, sizeMult: 1, conflict: false, agree: false, reason: 'ensemble disabled → classic/trend only' })
      item.ensemble = ens
      // Real per-strategy contributions for this decision (classic nine +
      // trendAlign / yuanshi legs when they actually decided). Persisted into
      // the position/trade/journal and used by contribution-based evolution.
      const builtContribs = buildDecisionContributions({
        rawContributions: item.signal?.contributions ?? [],
        classicLeg: classicLeg && t ? { ...classicLeg, direction: t.direction, conviction: t.conviction } : classicLeg,
        modelLeg,
        ensemble: ens,
        finalDirection: ens.direction,
      })
      update.contributions = builtContribs
      update.strategyIds = contributorIds(builtContribs, { includeModel: true })
      update.ensemble = {
        direction: ens.direction ?? null, conflict: Boolean(ens.conflict), agree: Boolean(ens.agree),
        weights: ens.weights ?? null, avgWeighted: ens.avgWeighted ?? null,
        classicDirection: classicLeg?.direction ?? null, classicConviction: classicLeg?.conviction ?? null,
        modelDirection: modelLeg?.direction ?? null, modelConviction: modelLeg?.conviction ?? null,
        sizeMult: ens.sizeMult ?? 1, reason: ens.reason ?? null,
      }
      if (!ens.direction) {
        update.direction = null
        update.signalDirection = null
        update.conviction = 0
        update.closeOnly = false
        update.closeReason = null
      } else {
        const dir = ens.direction
        const sign = dir === 'long' ? 1 : -1
        const useClassicPlan = classicLeg && classicLeg.direction === dir && t?.action === 'align' && Number(t.stop) > 0
        update.direction = dir
        update.signalDirection = dir
        update.conviction = Math.max(0.25, Math.min(1, Number(ens.conviction) || 0.25))
        update.closeOnly = false
        update.closeReason = null
        if (useClassicPlan) {
          update.stop = t.stop
          update.stopDistance = t.stopDistance
          update.target1 = t.target1
          update.target2 = t.target2
        } else {
          const price = Number(update.price) || Number(item.price) || 0
          const atr = Number(update.atr) || Number(item.features?.atr) || 0
          const dist = atr > 0 ? atr * 1.2 : price * 0.008
          if (price > 0 && dist > 0) {
            update.stop = price - sign * dist
            update.stopDistance = dist
            update.target1 = price + sign * dist * 1.5
            update.target2 = price + sign * dist * 2.2
          }
        }
        update.modelVersion = 'ensemble'
        update.planId = `ensemble-${dir}-${update.key}`
        update.decisionId = update.planId
        if (Number.isFinite(Number(ens.sizeMult)) && Number(ens.sizeMult) > 0) ensembleMult[update.key] = Math.max(0.1, Math.min(1.5, Number(ens.sizeMult)))
      }
      // Keep the instrument signal/trace consistent with the ensemble decision
      // (the 阶段与信号 table shows the coordinated result; trendAlign/classic
      // and raw yuanxi forecasts remain attached for explanation/audit).
      const prevSig = item.signal ?? {}
      item.signal = { ...prevSig, direction: ens.direction ?? 'flat', conviction: ens.direction ? update.conviction : 0, engine: 'ensemble', modelVersion: 'ensemble', originalDirection: prevSig.originalDirection ?? t?.rawDirection ?? 'flat', ensemble: ens, contributions: builtContribs, classicDirection: classicLeg?.direction ?? null, classicConviction: classicLeg?.conviction ?? 0, yuanxiDirection: modelLeg?.direction ?? null, yuanxiConviction: modelLeg?.conviction ?? 0 }
      try {
        if (ens.direction) {
          item.tradePlan = { ...(item.tradePlan ?? {}), planId: update.planId, decisionId: update.decisionId, direction: ens.direction, entry: update.price, stop: update.stop, target1: update.target1, target2: update.target2, stopDistance: update.stopDistance, purpose: 'ensemble' }
        }
      } catch { /* best effort */ }
    }
    // 1.0.114: apply the execution transform AFTER the primary ensemble loop too;
    // previously ensemble overwrote the transformed direction, so 反向/影子 were
    // no-ops for actual entries and the 盘面策略 page appeared not to react.
    applyExecutionTransform(updates, transformMode)
    // Time / pattern auxiliary playbook (advisory): US premarket/open high-vol
    // window (smaller size, higher bar, wider stop, chase guard), weekend range
    // reversion (crypto RSI extremes), 1h volume-spike + pullback-hold. It only
    // tilts new-entry conviction/size/stop and can block chasing; it never
    // overrides the model direction, exits, risk limits or manual/profit-lock.
    playbook = evaluatePlaybook({ now: Date.now(), instruments, config })
    const playbookBlocks = new Set()
    for (const update of updates) {
      const row = playbook.perSymbol?.[update.key]
      if (!row) continue
      let delta = 0
      let block = null
      if (row.reversion?.desired && update.direction) {
        if (update.direction === row.reversion.desired) delta += playbook.weekend.boost
        else if (row.reversion.extreme) block = 'weekend_reversion_chase'
      }
      if (row.retest?.direction && update.direction) {
        if (row.retest.status === 'hold') delta += update.direction === row.retest.direction ? playbook.volume.boost : -playbook.volume.boost
        else if (row.retest.status === 'failed' && update.direction === row.retest.direction) block = 'volume_retest_failed'
      }
      if (playbook.us.active && update.direction) {
        delta -= playbook.us.thresholdAdd
        if (update.stop != null && Number(update.stopDistance) > 0 && Number(update.price) > 0) {
          const sign = update.direction === 'long' ? 1 : -1
          const widened = Number(update.stopDistance) * playbook.us.stopWidenMult
          update.stop = Number((Number(update.price) - sign * widened).toFixed(6))
          update.stopDistance = widened
        }
        if (row.chase) block = 'us_volatile_chase_guard'
      }
      if (update.direction && delta) update.conviction = Math.max(0, Math.min(1, Number(update.conviction) + delta))
      row.applied = { block, convictionDelta: Number(delta.toFixed(3)), stopWidened: Boolean(playbook.us.active) }
      if (block) playbookBlocks.add(update.key)
    }
    playbook.blocks = [...playbookBlocks]
    // Long/short balance + hedge tilt + market allocation (crypto vs US/other).
    balance = evaluateBalance({
      updates, openPositions: Object.values(state.positions ?? {}),
      prices: Object.fromEntries(updates.map(update => [update.key, update.price])),
      equity: Number(state.equity) || 0, config,
    })
    const balanceBlocks = new Set()
    for (const update of updates) {
      const row = balance.perSymbol?.[update.key]
      if (!row) continue
      if (row.convictionDelta) update.conviction = Math.max(0, Math.min(1, Number(update.conviction) + row.convictionDelta))
      if (row.block) balanceBlocks.add(update.key)
      row.applied = { convictionDelta: row.convictionDelta, sizeMult: row.sizeMult, blocked: row.block }
    }
    // 1.0.122 asset priority: liquidity/maturity/volatility/major/history, combined
    // with the balance score so reliable names fill limited slots first.
    const assetPriority = buildAssetPriority(instruments, { now: Date.now() })
    lastAssetPriority = { at: assetPriority.at, top: assetPriority.top, counts: assetPriority.counts, note: assetPriority.note }
    const assetBlocks = new Set()
    for (const [key, row] of Object.entries(assetPriority.byKey)) if (row.blockOpen) assetBlocks.add(key)
    updates.sort((a, b) => Number(balance.perSymbol?.[b.key]?.score ?? 0) - Number(balance.perSymbol?.[a.key]?.score ?? 0) + ((assetPriority.byKey[b.key]?.score ?? 50) - (assetPriority.byKey[a.key]?.score ?? 50)) * 0.01)

    // Structured core: audited evidence can block new entries or halve risk.
    // It never closes a position and never changes exits — only entries/budget.
    const coreGate = gateFor(instruments, { config })
    coreSummary = { enabled: coreGate.enabled, gates: coreGate.gates, notes: coreGate.notes }
    lastCoreSummary = coreSummary
    // 10 分钟一次把新事件折进核心资产；失败只影响展示，不阻塞 tick。
    if (Date.now() - lastCoreBuildAt > 10 * 60 * 1000) {
      lastCoreBuildAt = Date.now()
      try { structuredCore(memoryDb(), { from: Date.now() - 30 * 86400000 }) } catch { /* keep previous core */ }
    }
    const sizing = {
      limits: config.risk ?? {}, correlations: correlations(instruments),
      perp: {
        ...PERP_DEFAULTS,
        ...(config.sizing ?? {}),
        leverage: Number(config.margin?.leverage ?? 1),
      },
      riskPerTrade: Number(config.sizing?.riskPerTrade ?? paper.PAPER_DEFAULTS.riskPerTrade),
      overrides: config.sizing?.overrides ?? null,
      bias: { ...(config.sizing?.bias ?? {}), ...coreGate.bias },
    }
    applySizingPolicy(sizing, { config, trades: state.trades ?? [] })
    sizing.balance = { ...(config.balance ?? {}) }
    sizing.manualNotionalUsd = Math.max(0, Number(config.sizing?.manualNotionalUsd ?? 0) || 0)
    sizing.exposureMultByKey = {}
    for (const update of updates) {
      let mult = 1
      if (playbook.us.active) mult *= playbook.us.sizeMult
      if (playbook.weekend.active && update.market === 'crypto') mult *= playbook.weekend.sizeMult
      const hedgeMult = Number(balance.perSymbol?.[update.key]?.sizeMult)
      if (Number.isFinite(hedgeMult) && hedgeMult > 0 && hedgeMult !== 1) mult *= hedgeMult
      if (mult !== 1) sizing.exposureMultByKey[update.key] = Number(mult.toFixed(3))
    }
    // 世界分只做“战略闸门”：风险偏好强时略增风险预算，偏弱时减半，
    // 极弱时阻止新开仓；它永远不改止损/止盈，也不平已有仓位。
    const worldScore = currentWorldScore()
    // 1.0.121: build fresh each tick so a newly arrived world event/outcome shock
    // changes this tick's risk budget, threshold, weights and symbol bias (both
    // classic and YuanShi model use this shared sizing/profile).
    const profile = strategyProfileFromState()
    const worldScale = profile?.riskScale ?? strategicScale(worldScore).scale
    const training = autotrainRisk(state.equity)
    const trainingScale = training.enabled ? Number(training.riskScale ?? 1) : 1
    const sessionRisk = sessionInfo('us').riskMult
    const sniperRisk = lastGood()?.market?.flow?.sniperRisk ?? null
    const sniperScale = sniperRisk === '高' ? 0.7 : 1
    // Account-level kernel: per-trade sizing is not enough when several
    // positions share a market/direction or the book's stop heat is too high.
    const portfolio = portfolioRisk({ ...paper.markedBook(state, marks), config: { ...config, risk: { ...(config.risk ?? {}), maxPositions: sizing.maxPositions } } })
    sizing.riskPerTrade = Number((sizing.riskPerTrade * worldScale * trainingScale * sessionRisk * sniperScale * portfolio.scale).toFixed(6))
    for (const [key, value] of Object.entries(profile?.symbolBias ?? {})) sizing.bias[key] = Number(((sizing.bias[key] ?? 1) * value).toFixed(6))
    for (const [key, row] of Object.entries(assetPriority.byKey)) {
      if (row.allocation !== 1) sizing.bias[key] = Number(((sizing.bias[key] ?? 1) * row.allocation).toFixed(6))
    }
    // YUANSHI relative size → risk-budget discount. Absolute notional is still
    // computed by the platform risk kernel from equity, stop distance, leverage,
    // concentration and correlation caps; the model cannot exceed those caps.
    if (yxPrimaryActive) {
      for (const item of instruments) {
        if (item.signal.engine !== 'yuanxi' || !item.yuanxi?.valid || item.yuanxi.direction === 'flat') continue
        const bias = modelRiskBias(item.yuanxi.size)
        if (bias > 0) sizing.bias[item.key] = Number(((sizing.bias[item.key] ?? 1) * bias).toFixed(6))
      }
    }
    // "Classic × model" control: agreeBoost / conflictSize / blend score /
    // model-lead sizing map to a risk-budget multiplier. For model-executing
    // modes this multiplies on top of modelRiskBias; for classic-executing modes
    // it multiplies the base bias (classic positions are otherwise flat-size).
    // The platform risk kernel / caps still apply afterwards; legacy items have
    // no item.control, so nothing changes for the old modes.
    for (const item of instruments) {
      const mult = Number(item.control?.riskMultiplier)
      if (!Number.isFinite(mult) || mult <= 0 || mult === 1) continue
      const clamped = Math.max(0.05, Math.min(1.5, mult))
      sizing.bias[item.key] = Number(((sizing.bias[item.key] ?? 1) * clamped).toFixed(6))
    }
    // Ensemble conflict/size multipliers (conflict→reduced but non-zero; agree→
    // mild boost; model-only→smaller). Applied as risk-budget bias on top of
    // caps; the platform risk kernel/circuit-breakers still apply afterwards.
    for (const [key, mult] of Object.entries(ensembleMult)) {
      if (!(Number.isFinite(Number(mult)) && Number(mult) !== 1)) continue
      sizing.bias[key] = Number(((sizing.bias[key] ?? 1) * Math.max(0.1, Math.min(1.5, Number(mult)))).toFixed(6))
    }
    const worldBlock = Boolean(profile?.blockOpen) || strategicScale(worldScore).block
    const fastTraining = Boolean(loadConfig().training?.fast)
    // Model conviction is mapped so any non-flat model position clears the
    // base 0.24 entry bar. Keep that bar stable in primary mode; the model's
    // own threshold/cost filter already decided whether the edge is tradable.
    const classicEntryThreshold = Number(profile?.threshold ?? 0.24) - (fastTraining ? 0.02 : 0)
    // Control modes use their own bar: model-executing 0.24, blend = blendThreshold,
    // classic-executing = the classic threshold (legacy path identical).
    const entryThreshold = controlMode
      ? controlEntryThreshold(control, classicEntryThreshold)
      : (yxPrimaryActive ? 0.24 : classicEntryThreshold)
    coreSummary = { ...coreSummary, world: worldScore, worldScale, worldBlock, sessionRisk, sniperRisk, sniperScale, portfolio, profile: profile ? { mode: profile.mode, direction: profile.direction, threshold: profile.threshold, weights: profile.weights, reliability: profile.reliability } : null }
    if (venue.live && (reconcileState.accountFingerprint !== venueInfo().accountFingerprint || recovery.blocked || Date.now() - (reconcileState.checkedAt ?? 0) > 60000)) {
      try {
        const next = await reconcileLive(current.positions ?? {})
        if (armed && next.ok === false) {
          const sig = JSON.stringify({
            missing: (next.missing ?? []).map(row => row.key).sort(),
            extra: (next.extra ?? []).map(row => `${row.key}:${row.side}:${row.qty}`).sort(),
            flipped: (next.flipped ?? []).map(row => `${row.key}:${row.side}`).sort(),
          })
          // NEVER auto-close "extra" remote positions while an order is still
          // unconfirmed/pending: that remote position may be the fill of the
          // order we're still settling. Earlier the reconcile loop closed the
          // DOT position at 09:45:42 (before settlement), so the live book kept
          // getting flattened and "live never opened". Wait for replay/ack.
          const canAutoRepair = armed && pendingOrders().length === 0 && (reconcileState.autoRepairSig !== sig || Date.now() - (reconcileState.autoRepairAt ?? 0) > 300000)
          if (canAutoRepair) {
            const acted = await closeRemotePositions(next)
            const ts = Date.now()
            // Missing/flipped local rows must also disappear from the strategy
            // ledger; otherwise the next open would still see a ghost position.
            for (const row of [...(next.missing ?? []), ...(next.flipped ?? [])]) {
              const position = state.positions?.[row.key]
      // closePosition expects feeBps/slippageBps. Passing takerBps left feeBps
      // undefined → pnl/equity NaN → JSON null → "账本格式异常" on the next load.
      // An exchange-side manual close (reconcile) must not brick the ledger.
      if (position) paper.closePosition(state, row.key, position, Number(position.lastPrice ?? position.entry), 'reconcile', ts, { feeBps: 0, takerBps: 0, slippageBps: 0 })
            }
            reconcileState = { ...next, autoRepairAt: ts, autoRepairSig: sig, autoRepairActed: acted }
            logEvent({ kind: 'risk', action: 'reconcile', status: 'auto-repaired', venue: venueInfo().venue, reason: '自动对账：平掉多余/反向仓，删除账面缺失仓', acted, missing: next.missing, extra: next.extra, flipped: next.flipped })
            pushMessage({ category: 'risk', title: '实盘对账已自动平单', body: `已处理多余 ${next.extra?.length ?? 0} · 反向 ${next.flipped?.length ?? 0} · 账面缺失 ${next.missing?.length ?? 0}，下一轮复核一致后自动恢复开仓。`, meta: { diff: next, acted }, action: { type: 'open-panel', view: 'desk' } })
          } else {
            reconcileState = next
          }
        } else {
          reconcileState = next
        }
      } catch (error) {
        reconcileState = { ok: null, error: String(error?.message ?? error).slice(0, 160), checkedAt: Date.now() }
      }
    }
    const proposals = armed ? [] : null
    const blockAll = !validRun() || worldBlock || portfolio.block || recovery.blocked || (armed && reconcileState.ok !== true)
    let blockOpenForStep = coreGate.blockOpen === true ? true : new Set([...(coreGate.blockOpen ?? []), ...playbookBlocks, ...balanceBlocks, ...assetBlocks])
    // 1.0.108: loss guards learned from full round trips (both tracks) block
    // known losing symbols and one-sided regime/side buckets for a few hours.
    try {
      const lg = activeLossGuards()
      if (blockOpenForStep !== true) {
        for (const k of lg.symbols) blockOpenForStep.add(k)
        for (const u of updates) if (u.direction && lg.sides.has(`${u.regime ?? 'unknown'}|${u.direction}`)) blockOpenForStep.add(u.key)
      }
    } catch { /* best effort */ }
    // 1.0.108: a sub-minimum live account cannot satisfy the venue lot /
    // notional / diversification constraints. Keep managing exits, but stop
    // opening new real-money positions; the 500U paper shadow keeps learning.
    const liveGate = liveEquityGate(current?.equity, config.risk?.minLiveEquityUsd)
    const minLiveEquityUsd = liveGate.minLiveEquityUsd
    // NOTE: summary is computed later in buildSnapshot (after exits); use the
    // current book equity here to avoid a TDZ ReferenceError at tick start.
    const liveEquityGuard = venueInfo().live && validRun() && liveGate.blocked
    if (liveEquityGuard) blockOpenForStep = true
    if (liveEquityGuard && Date.now() - lastLiveGuardLogAt > 3600000) {
      lastLiveGuardLogAt = Date.now()
      const note = `${liveGate.reason ?? `实盘权益 ${Number(current?.equity ?? 0).toFixed(2)}U`} → 暂停实盘新开仓（已有仓位按止损/目标退出）；模拟训练继续。`
      logEvent({ kind: 'risk', action: 'live-guard', status: 'blocked', reason: 'live-underfunded', note })
      try { pushMessage({ category: 'risk', title: '实盘资金低于最低可执行规模，已暂停实盘新开仓', body: note, dedupeKey: 'live-guard:underfunded' }) } catch { /* best effort */ }
    }
    // Forced-entry valve (timeout → force one; one-sided → small hedge leg).
    // Enrich updates with raw/model/classic metadata the valve uses to pick an
    // opposite hedge; note this runs only when blockAll is false (hard gates stay).
    let forceBlock = blockOpenForStep
    if (!blockAll) {
      const meta = new Map(instruments.map(item => [item.key, {
        rawSignalDirection: item.signal?.originalDirection ?? item.control?.originalModelDirection ?? item.control?.modelDirection ?? 'flat',
        modelDirection: item.control?.originalModelDirection ?? item.control?.modelDirection ?? 'flat',
        classicNet: Number(item.control?.classicNet) || 0,
        signalConviction: Number(item.signal?.conviction) || 0,
      }]))
      for (const u of updates) Object.assign(u, meta.get(u.key) ?? {})
      try {
        const forced = forceEntryPick({
          updates, positions: Object.values(state.positions ?? {}), now: Date.now(),
          sessionStartedAt: Number(getSession().startedAt) || 0, entryThreshold, config,
        })
        if (forced) {
          const u = updates.find(item => item.key === forced.key)
          if (u) {
            u.direction = forced.direction
            u.signalDirection = forced.direction
            u.conviction = forced.conviction
            u.closeOnly = false
            u.closeReason = null
            u.stop = forced.stop
            u.stopDistance = forced.stopDistance
            if (forced.target1) u.target1 = forced.target1
            if (forced.target2) u.target2 = forced.target2
            u.modelVersion = 'force-entry'
            u.planId = `force-${forced.kind}-${u.key}`
            u.decisionId = u.planId
            u.forced = forced.kind
            if (forced.hedge) {
              const hm = Math.max(0.1, Math.min(1.5, Number(config.forcedEntry?.hedgeSizePct ?? 30) / 100))
              const prev = Number(sizing.exposureMultByKey?.[u.key] ?? 1)
              sizing.exposureMultByKey = sizing.exposureMultByKey ?? {}
              sizing.exposureMultByKey[u.key] = Number(Math.min(prev, hm).toFixed(3))
            }
            if (forceBlock !== true) forceBlock.delete(u.key)
            logEvent({ kind: 'decision', action: 'force-entry', status: 'forced', key: u.key, label: u.label, side: u.direction, conviction: u.conviction, reason: forced.reason, note: `force=${forced.kind}${forced.hedge ? ' · hedge-size ' + Number(config.forcedEntry?.hedgeSizePct ?? 30) + '%' : ''} · 仍受硬闸门/交易所手数/保证金约束` })
          }
        }
      } catch { /* forced valve never blocks the tick */ }
    }
    const result = paper.step(state, updates, { threshold: entryThreshold, fees: config.fees, trail: scaleTrail(config.exitPolicy?.trail ?? null, overlay?.trailBias), sizing, blockOpen: forceBlock, blockAll, proposals, allowFlip: config.exitPolicy?.allowFlip === true })
    for (const gate of coreGate.gates) {
      const stamp = `${gate.key}:${gate.action}`
      if (Date.now() - (coreLogged.get(stamp) ?? 0) < 10 * 60 * 1000) continue
      coreLogged.set(stamp, Date.now())
      logEvent({
        kind: 'core',
        action: gate.action,
        key: gate.key,
        label: gate.label,
        status: 'applied',
        quality: gate.quality,
        note: `核心修正层：${gate.reason}`,
      })
      if (gate.action === 'block_open') {
        const blocked = instruments.find(item => item.key === gate.key)
        logDecision({
          key: gate.key,
          label: gate.label,
          action: 'blocked',
          direction: blocked?.signal?.direction ?? null,
          status: 'blocked',
          conviction: blocked?.signal?.conviction ?? null,
          threshold: blocked?.market === 'cn' ? 0.18 : 0.24,
          reason: `core: ${gate.reason}`,
        })
      }
    }
    for (const request of proposals ?? []) {
      if (!request.reduceOnly && !validRun()) continue
      const trade = await submitProposal(state, { ...request, canSend: validRun, runId: initialRun }, config.fees)
      if (trade) result.events.push(trade)
    }
    events = result.events
    current = result.state
    paper.saveState(current)
    // Training progress/positions ARE the paper shadow in dual mode. The primary
    // live call must never overwrite them with live positions/equity (if the
    // shadow tick is skipped/throws, Training used to show live DOT/COIN/GOOGL/
    // TAO as "训练持仓" while dual.paper showed 0). In dual, read the paper
    // shadow ledger for this call; only live closes are journaled here.
    try {
      const trainingBook = dualCfg ? paper.loadState('paper') : current
      recordAutotrain({
        equity: dualCfg ? trainingBook.equity : current.equity,
        closed: result.events ?? [], trades: dualCfg ? (trainingBook.trades ?? []) : (current.trades ?? []),
        openPositions: dualCfg ? Object.values(trainingBook.positions ?? {}) : Object.values(current.positions ?? {}),
        source: venueInfo().live ? 'live' : 'paper',
        adjustRisk: !dualCfg,
      })
    } catch { /* 训练状态写入失败不影响交易 */ }
    for (const trail of result.trails ?? []) {
      const trailAction = trail.mode === 'profit-lock' ? 'profit-lock' : trail.mode === 'breakeven' ? 'breakeven' : 'trail'
      const trailNote = trail.mode === 'profit-lock'
        ? `锁盈抬止损 ${trail.from} → ${trail.to}（保证金峰值 ${trail.peakPct}% × 锁盈比例 = 锁 ${trail.lockedPct}% 保证金；${trail.leverage}x）`
        : `止损 ${trail.from} → ${trail.to}（浮盈 ${trail.peakR}R）`
      logEvent({
        kind: 'trail',
        action: trailAction,
        key: trail.key,
        label: trail.label,
        side: trail.side,
        price: trail.to,
        status: 'moved',
        venue: venueLabel(),
        note: trailNote,
      })
    }
    const opened = Object.keys(current.positions).filter(key => !beforeKeys.has(key))
    // Un-executed opportunities are memory too. Record the candidate and why it
    // did not become a position, at most once per symbol per hour.
    const attempted = (updates ?? []).filter(update => update.signalDirection && Number(update.conviction) >= entryThreshold)
    for (const candidate of attempted) {
      if (current.positions[candidate.key] || opened.includes(candidate.key)) continue
      const stamp = `${candidate.key}:${new Date().toISOString().slice(0, 13)}`
      if (opportunityLogged.has(stamp)) continue
      opportunityLogged.add(stamp)
      if (opportunityLogged.size > 2048) opportunityLogged.delete(opportunityLogged.values().next().value)
      const reasons = [
        frozen && '风控冻结', transformMode === 'shadow' && '影子观察',
        !validRun() && '会话或配置已改变', worldBlock && '世界模型闸门',
        portfolio.block && portfolio.reasons.join('；'), recovery.blocked && '订单待回放',
        armed && reconcileState.ok !== true && '对账待确认', coreGate.blockOpen?.has(candidate.key) && '标的闸门',
        candidate.dataQuality !== 'live' && '行情降级',
        // 1.0.108: name the real skip cause instead of 233/233 placeholders.
        balance?.perSymbol?.[candidate.key]?.block && `均衡/市场配额(${balance.perSymbol[candidate.key].block})`,
        blockOpenForStep instanceof Set && blockOpenForStep.has(candidate.key) && !balance?.perSymbol?.[candidate.key]?.block && '开仓闸门（核心/playbook/亏损保护）',
        (() => { try { const lg = activeLossGuards(); return lg.symbols.has(candidate.key) && '亏损保护：暂停该标的'; } catch { return false } })(),
        liveEquityGuard && `实盘权益 ${Number(current?.equity ?? 0).toFixed(2)}U 低于最低可执行 ${minLiveEquityUsd}U（暂停实盘新开仓）`,
        forceBlock === true && '强制入场目标被闸门阻断',
        Object.keys(current.positions ?? {}).length >= Number(config.risk?.maxPositions ?? 6) && `持仓已达上限 ${config.risk?.maxPositions ?? 6}`,
      ].filter(Boolean)
      const reason = reasons.join('；') || '未成交，具体原因待核对（可能为阈值/仓位/手数/保证金约束）'
      logDecision({
        key: candidate.key,
        label: candidate.label,
        action: 'not_executed',
        status: 'blocked',
        direction: candidate.signalDirection,
        conviction: candidate.conviction,
        threshold: entryThreshold,
        price: candidate.price,
        stop: candidate.stop,
        target1: candidate.target1,
        strategyIds: candidate.strategyIds ?? [],
        reason,
        evidence: { quality: candidate.dataQuality ?? null, world: worldScore, portfolio: { ok: portfolio.ok, reasons: portfolio.reasons } },
      })
    }
    for (const key of opened) {
      const position = current.positions[key]
      const openedItem = instruments.find(item => item.key === key)
      // 开仓本身就是一条决策：把当时的信号、阈值、计划与证据一起落下，
      // 而不是只在成交后留下一个“结果”。
      if (openedItem) {
        logDecision({
          key,
          label: position.label,
          action: position.side === 'long' ? 'open-long' : 'open-short',
          direction: position.side,
          status: 'filled',
          conviction: openedItem.signal?.conviction ?? null,
          threshold: openedItem.market === 'cn' ? 0.18 : 0.24,
          price: position.entry,
          reason: `entry · net ${openedItem.signal?.net ?? '—'} · ${position.regime ?? 'unknown'}`,
        })
      }
      logEvent({
        kind: 'trade',
        action: 'open',
        key,
        label: position.label,
        side: position.side,
        qty: Number(position.qty.toFixed(6)),
        price: position.entry,
        stop: position.stop,
        target: position.target1,
        fee: position.entryFee,
        status: 'filled',
        venue: venueLabel(),
        reason: position.regime ? `regime:${position.regime}` : null,
        note: `成本 ${position.entryFee} U`,
        latencyMs: Math.round(Number(instruments.find(item => item.key === key)?.latency?.totalMs ?? 0)),
      })
      try {
        recordSizingPlan({
          ts,
          key,
          label: position.label,
          side: position.side,
          equity: Number(state.equity.toFixed(2)),
          price: position.entry,
          qty: position.qty,
          notional: position.notional,
          margin: position.margin,
          leverage: position.leverage,
          regime: position.regime ?? null,
          regimeFactor: position.regimeFactor ?? null,
          bias: position.bias ?? 1,
          source: position.planSource ?? 'auto',
          riskBudget: position.riskBudget ?? null,
          cappedBy: position.cappedBy ?? null,
          explain: position.planExplain ?? null,
          stop: position.stop ?? null,
          takeProfit: position.target1 ?? null,
        })
      } catch { /* history is best effort */ }
      noteOpen()
    }
    for (const event of events) {
      if (!event || !event.key) continue
      noteTrade()
      logEvent({
        kind: 'trade',
        action: 'close',
        key: event.key,
        label: event.label,
        side: event.side,
        qty: Number((event.qty ?? 0).toFixed(6)),
        entry: event.entry,
        exit: event.exit,
        costs: event.costs ?? null,
        price: event.exit,
        pnl: event.pnl,
        fee: event.fee,
        funding: event.funding,
        status: 'filled',
        venue: venueLabel(),
        reason: event.reason,
        note: `费用 ${event.fee} · 资金费 ${event.funding}`,
      })
      pushMessage({
        category: 'position',
        title: `${event.pnl >= 0 ? '盈利平仓' : '亏损平仓'} · ${event.label || event.key}`,
        body: `${event.side === 'long' ? '多' : '空'} ${Math.abs(event.qty ?? 0)} @ ${event.exit} · ${event.pnl >= 0 ? '+' : ''}${Number(event.pnl).toFixed(2)} U · ${event.reason || '平仓'}`,
        meta: { key: event.key, pnl: event.pnl, equity: state.equity, roundPnl: Number((state.equity - state.startEquity).toFixed(2)) },
        action: { type: 'open-panel', view: 'desk' },
      })
      void pushTradeNotice(event)
    }
    const seen = new Map()
    for (const entry of recentEvents(160).events) {
      if (!entry.key || entry.kind !== 'decision') continue
      if ((seen.get(entry.key) ?? 0) < entry.ts) seen.set(entry.key, entry.ts)
    }
    for (const item of instruments) {
      if (item.kind === 'index') continue
      if (item.market === 'cn') {
        if (item.signal.direction === 'flat') continue
        const lastAt = seen.get(item.key) ?? 0
        if (Date.now() - lastAt < 30 * 60 * 1000) continue
        logDecision({ key: item.key, label: item.label, action: 'pick', status: 'analysis-only', conviction: item.signal.conviction, reason: `A股仅分析选股 · net ${item.signal.net}` })
        continue
      }
      const gate = item.market === 'cn' ? 0.18 : 0.24
      if (item.signal.direction !== 'flat') continue
      if (item.signal.conviction < gate - 0.06) continue
      const lastAt = seen.get(item.key) ?? 0
      if (Date.now() - lastAt < 10 * 60 * 1000) continue
      logDecision({ key: item.key, label: item.label, action: 'watch', status: 'near-threshold', conviction: item.signal.conviction, threshold: gate, reason: `net ${item.signal.net}` })
    }
  }

  // ---- parallel paper shadow (task-54) -------------------------------------
  // Runs off the same evaluated `instruments` (same model/loop/forecasts) even
  // when the live primary session is stopped or the venue is not armed. Its
  // failures never touch the live tick; it has its own ledger/session/log/counters.
  if (tick && dualCfg) {
    try {
      const shadow = await runPaperShadowTick({
        instruments, config, marks, now: Date.now(), yuanxi, overlay,
        paperRunId: paperRunIdAtStart,
      })
      if (shadow?.ran) {
        lastPaperShadowAt = Date.now()
        // Auto-train's "训练持仓" IS the paper shadow: update it on EVERY shadow
        // tick (even without closes), with shadow equity/positions. Journal
        // shadow closes as source 'paper' so classic evolution learns from both
        // tracks; the primary live call earlier only records live closes.
        try {
          recordAutotrain({
            equity: shadow.equity, closed: shadow.events ?? [], trades: shadow.trades ?? [],
            openPositions: shadow.positions ?? [], source: 'paper', adjustRisk: true,
          })
        } catch { /* best effort */ }
        // 1.0.119: goal auto-stop must also end the autotrain run. Otherwise
        // autotrain stays enabled/running with a stale openPositions snapshot
        // while the paper session is already stopped ("训练中 · 模拟盘未运行").
        if (shadow.stopped) {
          try { autoStopAutotrain(shadow.stopReason ?? 'goal', { equity: shadow.equity }) } catch { /* best effort */ }
        }
      }
    } catch (error) {
      try { paperLogEvent({ kind: 'session', action: 'paper-shadow-error', status: 'error', note: String(error?.message ?? error).slice(0, 180) }) } catch { /* best effort */ }
    }
  }

  // ---- holding policy (spec 21.3): hard deadline + pre-deadline warning ------
  // A position that outlives its configured max hold is force-closed on the
  // next live tick. Shortly before the deadline the operator gets one
  // out-of-band warning (IM / webhook) so they can intervene; if nothing
  // intervenes, the forced close stands.
  if (live && validRun()) {
    const holdingPolicy = config.strategy_runtime?.holding_policy
    const hp = evaluateHolding(Object.values(current.positions ?? {}), holdingPolicy, Date.now())
    for (const item of hp.warn) {
      if (warnedHolds.get(item.key) === item.deadline) continue
      warnedHolds.set(item.key, item.deadline)
      const capMinutes = Math.round((Number(holdingPolicy?.max_hold_ms) ?? 0) / 60000)
      void notify({
        title: `D-01 持仓即将到期 · ${item.label}`,
        body: [
          `${item.key} 距强平时限还剩 ${Math.max(1, Math.round(item.remainingMs / 60000))} 分钟（持有上限 ${capMinutes} 分钟）。`,
          '如需继续持有，请在到期前人工干预；否则将按市价强制平仓。',
        ].join('\n'),
        kind: 'deadline-warning',
        key: `deadline:${item.key}`,
      }).catch(() => null)
    }
    for (const item of hp.close) {
      const price = marks[item.key]
      const trade = await closeSelected(current, item.key, price, 'deadline', { fees: config.fees })
      if (!trade) continue
      paper.saveState(current)
      warnedHolds.delete(item.key)
      logEvent({
        kind: 'trade',
        action: 'close',
        key: trade.key,
        label: trade.label,
        side: trade.side,
        qty: Number((trade.qty ?? 0).toFixed(6)),
        price: trade.exit,
        pnl: trade.pnl,
        fee: trade.fee,
        funding: trade.funding,
        status: 'filled',
        venue: venueLabel(),
        reason: 'deadline',
        note: `持仓到期强平 · 持有 ${Math.round(item.heldMs / 60000)} 分钟`,
      })
      void pushTradeNotice(trade)
    }
  }

  let summary = paper.summarise(current, marks)
  summary.book = describeBook(current, marks, {
    equity: summary.equity,
    perp: { ...PERP_DEFAULTS, ...(config.sizing ?? {}) },
    leverage: Number(config.margin?.leverage ?? 1),
  })

  // ---- risk monitor: negative pain and positive give-back -----------------
  const fundingByKey = {}
  const premiumByKey = {}
  for (const item of priced) {
    if (item.extras?.fundingApr !== undefined) fundingByKey[item.key] = item.extras.fundingApr
    if (item.extras?.premiumBps !== undefined) premiumByKey[item.key] = item.extras.premiumBps
  }
  risk = assessRisk({ instruments: priced, summary, session: sessionBefore, config, extras: { fundingByKey, premiumByKey } })
  if (live && validRun()) {
    const act = riskReaction(risk)
    // De-risking and locking only make sense once; repeat the same cut every tick
    // and the book is drained in a few minutes. Persist the cooldown in the book
    // (latest risk-derisk/risk-lock trade) so an app restart / crash does not
    // reset the window and halve the remaining positions again immediately.
    const lastRiskPartialAt = Math.max(0, ...(current.trades ?? [])
      .filter(trade => ['risk-derisk', 'risk-lock'].includes(String(trade?.reason ?? '')))
      .map(trade => Number(trade?.closedAt) || 0))
    const cooldownMs = Math.max(0, Math.min(180, Number(config.risk?.cooldownMinutes ?? 20))) * 60000
    const cooling = (act.kind === 'derisk' || act.kind === 'lock')
      && Date.now() - Math.max(riskActionAt, lastRiskPartialAt) < cooldownMs
    // 1.0.108 risk-episode gate: a persistent drawdown must NOT halve every
    // position every 15 minutes. Act at most once per session + once per new
    // deeper step (default 5pp), and only again after drawdown recovers below
    // half the trigger; total derisk actions are capped (default 2/session).
    const epGate = riskEpisodeGate({ risk, negative: config.risk?.negative, sessionStartedAt: sessionBefore?.startedAt ?? session?.startedAt ?? 0, now: Date.now() })
    const episodeOk = epGate.allow
    if (act.kind !== 'none' && !cooling && (act.kind !== 'derisk' && act.kind !== 'lock' && act.kind !== 'freeze' || episodeOk)) {
      logEvent({ kind: 'risk', action: act.kind, status: risk.group, note: risk.summary, reason: act.reason })
    }
    if ((act.kind === 'derisk' || act.kind === 'lock') && !cooling && episodeOk) {
      const targets = risk.triggers.filter(item => item.key)
      const keys = act.kind === 'lock'
        ? (summary.openPositions ?? []).filter(position => position.unrealised > 0).map(position => position.key)
        : targets.length ? targets.map(item => item.key) : (summary.openPositions ?? []).map(position => position.key)
      let touched = 0
      // Never shave a risk-reduced position into dust: skip a partial cut when
      // the remaining notional would fall below the policy floor (default 5%
      // of equity). Existing dust positions are therefore left alone; a full
      // stop/target/manual close still applies. This does not change the
      // trigger or freeze logic.
      const minResidualNotional = Math.max(0.1, Number(summary?.equity || 0) * Math.max(0.02, Math.min(0.30, Number(config.sizing?.minPositionPct ?? 0.05))))
      for (const key of keys) {
        const price = marks[key]
        const nowPos = current.positions?.[key]
        const nowNotional = Math.abs(Number(nowPos?.qty ?? 0) * (Number(price) || Number(nowPos?.entry) || 0))
        const cut = Math.max(0.01, Math.min(1, Number(act.portion ?? 0.5)))
        if (nowNotional > 0 && nowNotional * (1 - cut) < minResidualNotional) {
          logEvent({ kind: 'risk', action: act.kind, status: 'skipped', key, note: `部分减仓后名义 ${(nowNotional * (1 - cut)).toFixed(4)} U 将低于保留下限 ${minResidualNotional.toFixed(2)} U，跳过本次部分减仓（不改变止损/目标/冻结）`, reason: act.reason })
          continue
        }
        const trade = await closeSelected(current, key, price, act.kind === 'lock' ? 'risk-lock' : 'risk-derisk', {
          fees: config.fees,
          portion: act.portion ?? 0.5,
        })
        if (!trade) continue
        touched += 1
        paper.saveState(current)
        logEvent({ kind: 'trade', action: 'close', key, label: trade.label, side: trade.side, qty: trade.qty, price: trade.exit, pnl: trade.pnl, fee: trade.fee, funding: trade.funding, status: 'filled', venue: venueLabel(), reason: trade.reason, note: `风险处置 · 平 ${Math.round((act.portion ?? 0.5) * 100)}%` })
      }
      // Risk de-risk / profit-lock only close a portion of a position. They are
      // realized P&L but NOT a completed round trip: count them separately in
      // `partialCloses`, never in `trades` (which drives 已平仓 / maxTrades).
      // They never appear in paper.step's `events`, so count them here (once).
      if (touched) {
        notePartial(touched)
        riskActionAt = Date.now()
        epGate.ep.lastDrawdownPct = epGate.dd
        epGate.ep.deriskCount = Number(epGate.ep.deriskCount || 0) + 1
        epGate.ep.lastActionAt = Date.now()
        epGate.save()
      }
      summary = paper.summarise(current, marks)
    }
    if (act.kind === 'freeze' && episodeOk) {
      const freezeMs = Math.max(1, Math.min(240, Number(config.risk?.freezeMinutes ?? 45))) * 60000
      frozenUntil = Math.max(frozenUntil, Date.now() + freezeMs)
      epGate.ep.lastDrawdownPct = epGate.dd
      epGate.ep.deriskCount = Number(epGate.ep.deriskCount || 0) + 1
      epGate.ep.lastActionAt = Date.now()
      epGate.save()
      logEvent({
        kind: 'risk',
        action: 'freeze',
        status: risk.group,
        note: `${risk.summary} · 暂停开新仓 ${Math.round(freezeMs / 60000)} 分钟，持仓照常按止损/目标退出`,
        reason: act.reason,
      })
    }
    if (act.kind === 'stop') {
      // Extreme mode is for collecting data: a multi-signal risk read degrades to
      // a freeze instead of switching the machine off. Only time (or the hand)
      // ends that kind of run, which is what the mode promises.
      if (getSession().extreme) {
        const freezeMs = Math.max(1, Math.min(240, Number(config.risk?.freezeMinutes ?? 45))) * 60000
        frozenUntil = Math.max(frozenUntil, Date.now() + freezeMs)
        logEvent({
          kind: 'risk',
          action: 'freeze',
          status: risk.group,
          note: `极端模式：不因风险停机 · ${risk.summary} · 暂停开新仓 ${Math.round(freezeMs / 60000)} 分钟`,
          reason: act.reason,
        })
      } else {
        const stopped = stopSession(act.reason ?? 'risk', summary.equity)
        logEvent({ kind: 'session', action: 'stop', status: stopped.reason, note: `风险停止 · ${risk.summary} · 权益 ${Math.round(summary.equity)} U` })
      }
    }
  }

  let session = getSession()
  // Repair historical under-counting for the CURRENT running run from the book
  // itself: every closed trade with closedAt >= session.startedAt counts
  // (manual closes before task-50, risk partial closes, replay-settled closes).
  // Monotonic syncTrades never lowers/counters again (so it never double-counts
  // the live noteTrades/events counters), and a stopped run is never rewritten.
  // Runs before markEquity so a restored trade count can enforce maxTrades now.
  if (session.status === 'running' && session.startedAt) {
    const closedThisRun = (current?.trades ?? []).filter(trade => Number(trade?.closedAt ?? 0) >= Number(session.startedAt)).length
    const partialThisRun = (current?.trades ?? []).filter(trade => Number(trade?.closedAt ?? 0) >= Number(session.startedAt) && ['risk-derisk', 'risk-lock'].includes(String(trade?.reason ?? ''))).length
    const fullClosedThisRun = closedThisRun - partialThisRun
    if (fullClosedThisRun > (session.trades ?? 0)) session = syncTrades(fullClosedThisRun)
    else if (fullClosedThisRun < (session.trades ?? 0)) session = setTrades(fullClosedThisRun)
    if (partialThisRun !== (session.partialCloses ?? 0)) session = setPartial(partialThisRun)
  }
  const fresh = session.review && session.review.sessionStartedAt && session.review.sessionStartedAt === session.startedAt
  let review = fresh ? session.review : null
  // 1.0.108: while a run is live, produce an interim review every 30 min
  // (or after >=8 new full round trips) from ALL full closes of the run. This
  // feeds auto-distill, failure memory and loss guards instead of waiting for
  // the 64h session stop; partial risk cuts are excluded from win-rate.
  try {
    const revEveryMs = Math.max(60000, Number(config.training?.reviewEveryMin ?? 30) * 60000)
    if (session.status === 'running' && session.startedAt && (!session.review || Date.now() - Number(session.review.reviewedAt ?? 0) >= revEveryMs || ((session.trades ?? 0) - Number(session.review?.trades ?? 0) >= 8))) {
      const interim = buildReview({ session, summary, events, instruments, trades: current.trades ?? [] })
      saveReview(interim)
      review = interim
      session = getSession()
    }
  } catch { /* best effort */ }
  if (live && validRun()) {
    // 1.0.109: loss/profit limits must be measured on REAL exchange equity in
    // live mode. The old code only marked the paper mirror (4.68U), so the real
    // wallet at 4.37U (-14% vs baseline) did NOT trigger the configured 12%
    // stop-loss and the session kept running. `stopEquity` fixes that.
    const stopEquity = stopEquityFor({ live, reconcileEquity: reconcileState?.equity, paperEquity: summary.equity })
    const outcome = markEquity(stopEquity)
    session = outcome.session ?? getSession()
    if (outcome.stopped) {
      // Auto-stop (loss/profit/time/trades) always flattens: a stop-loss that
      // leaves the position open is not a stop. Manual stop honours onStop.
      let flattened = 0
      if (Object.keys(current.positions).length) {
        await closeEverything(current, marks, config, `session-stop:${outcome.reason}`, Date.now())
        summary = paper.summarise(current, marks)
        flattened += 1
      }
      const leftovers = await flattenRemainingLive(`session-stop:${outcome.reason}`)
      if (leftovers?.acted?.length) flattened += leftovers.acted.filter(a => a.action === 'close-remote').length
      review = buildReview({ session, summary, events, instruments, trades: current.trades ?? [] })
      saveReview(review)
      session = getSession()
      logEvent({ kind: 'session', action: 'stop', status: outcome.reason, note: `权益基准 ${stopEquity.toFixed(2)}U（实盘 ${outcome.reason === 'loss' || outcome.reason === 'profit' ? '真实权益' : '盯市'}）· 纸面 ${summary.equity.toFixed(2)}U · 平仓/强平 ${flattened} 项`, stopEquity, paperEquity: summary.equity, flat: true })
      void notify({
        title: `D-01 会话结束 · ${outcome.reason}`,
        body: [
          `停止基准 ${Number(stopEquity).toFixed(2)} U（纸面 ${Math.round(summary.equity ?? 0)} U）`,
          `${session.goals?.hours ?? '—'} 小时计划 · ${review?.trades ?? 0} 笔 · 胜率 ${review?.winRate ?? '—'}%`,
          review?.reasonText ?? '',
        ].join('\n'),
        kind: 'session-stop',
        key: `session:${session.startedAt}`,
      }).catch(() => null)
    }
  } else if (session.status === 'stopped' && !session.review) {
    review = buildReview({ session, summary, events, instruments, trades: current.trades ?? [] })
    saveReview(review)
    session = getSession()
  }

  // Entries opened after this run started, taken from the book itself. Used to
  // repair `opens` for runs that predate the counting fix (or that lost a tick):
  // safe to do only while nothing has closed yet, otherwise closes shift it.
  if (session.status === 'running' && (session.trades ?? 0) === 0 && session.startedAt) {
    const liveOpen = (summary.openPositions ?? []).filter(position => Number(position.openedAt ?? 0) >= session.startedAt).length
    if (liveOpen > (session.opens ?? 0)) session = syncOpens(liveOpen)
  }

  // Fresh progress/session projection (used by /snapshot and the run-control
  // header). `progressOf` returns null for idle/stopped sessions; the session
  // view still carries positionsCount so the UI can say "held, not running".
  // Inherited positions were opened before this run started; closedTrades
  // (= trades) counts this run's closed round trips incl. manual closes.
  const progressNow = Date.now()
  const openPositions = summary.openPositions ?? []
  const positionsCount = openPositions.length
  const inheritedPositions = session.startedAt
    ? openPositions.filter(position => Number(position.openedAt ?? 0) < session.startedAt).length
    : 0
  const progress = progressOf(session, summary.equity, { positionsCount, inheritedPositions, now: progressNow })
  // A stopped run can keep its positions (exitPolicy.onStop = 'keep'), so the
  // position count may include books this run never opened. Report that split
  // instead of letting "Opened 0 / Positions 2" look like a broken counter.
  const sessionOut = sessionView(session, { positionsCount, inheritedPositions, now: progressNow })

  // ---- the brain: only while a run is live, at most once per interval ------
  // This is the passive trigger: nothing is asked before a run starts or after
  // it stops, and the call is fired in the background so a slow model never
  // delays stop-loss checks. The verdict is applied by the next tick.
  if (live && validRun() && brainReady(config) && brainDue(llmState, config) && !brainBusy) {
    brainBusy = true
    llmState.lastAt = Date.now()
    llmState.asked += 1
    llmState.calls = llmState.calls.filter(stamp => Date.now() - stamp < 3600000).concat(llmState.lastAt)
    const context = { instruments, summary, session, progress, risk, last: llmState.last, config, reason: 'interval' }
    void brainConsult(context)
      .then(answer => {
        if (answer.ok) {
          llmState.last = answer
          llmState.error = null
          const bits = [`${answer.stance} ${Math.round(answer.conviction * 100)}%`]
          if (answer.gateTweak) bits.push(`门槛 ${answer.gateTweak > 0 ? '+' : ''}${Math.round(answer.gateTweak * 100)}%`)
          if (answer.trailBias !== 'keep') bits.push(answer.trailBias === 'tighten' ? '止损收紧' : '止损放宽')
    if (answer.riskPosture === 'freeze' && Date.now() >= brainFrozenUntil) {
      const brainFreezeMs = Math.max(1, Math.min(240, Number(config.risk?.brainFreezeMinutes ?? 20))) * 60000
      brainFrozenUntil = Date.now() + brainFreezeMs
      bits.push(`暂停开新仓 ${Math.round(brainFreezeMs / 60000)} 分钟`)
          }
          logEvent({ kind: 'llm', action: 'decide', status: 'ok', note: `${bits.join(' · ')}${answer.tape ? ` · ${answer.tape}` : ''}`, latencyMs: answer.latencyMs })
        } else {
          llmState.error = answer.error
          logEvent({ kind: 'llm', action: 'decide', status: 'error', note: String(answer.error).slice(0, 160) })
        }
      })
      .catch(error => {
        llmState.error = String(error?.message ?? error)
      })
      .finally(() => {
        brainBusy = false
      })
  }

  // Archive every tick: equity marks plus a rolling session snapshot, so the
  // history survives a crash and later strategy work has real raw material.
  // Equity marks only accumulate while a run is live; a stopped run would
  // otherwise write the same flat line forever.
  const openKeys = Object.keys(current.positions ?? {})
  const exposure = Object.values(current.positions ?? {}).reduce((sum, position) => {
    const price = position.lastPrice ?? position.entry ?? 0
    return sum + Math.abs((position.qty ?? 0) * price)
  }, 0)
  // 1.0.114: archive BOTH real tracks. Previously only the live primary was
  // archived and the stopped primary file was rewritten every tick, so 历史库
  // never saw the paper-shadow training runs and stale "running" rows never
  // changed. Record a track while it runs, or once if it stopped and the
  // archive still says running (finalization); never keep rewriting a stopped
  // session.
  let primaryNeedsFinal = false
  if (session.status !== 'running' && session.stoppedAt && session.startedAt) {
    try { primaryNeedsFinal = getArchivedSession(session.startedAt)?.status !== 'stopped' } catch { primaryNeedsFinal = false }
  }
  if (session.status === 'running') {
    archiveEquity({
      ts: Date.now(),
      equity: Number((summary.equity ?? 0).toFixed(2)),
      pnl: Number((summary.pnl ?? 0).toFixed(2)),
      pnlPct: summary.pnlPct ?? null,
      open: openKeys.length,
      exposure: Number(exposure.toFixed(2)),
      running: true,
    })
  }
  if (session.status === 'running' || primaryNeedsFinal) {
    recordSession({ session, review, summary, curve: summary.curve, instruments, events })
  }
  const shadowArchive = dualCfg ? getSession('paper') : null
  let shadowNeedsFinal = false
  if (shadowArchive && shadowArchive.status !== 'running' && shadowArchive.stoppedAt && shadowArchive.startedAt) {
    try { shadowNeedsFinal = getArchivedSession(shadowArchive.startedAt)?.status !== 'stopped' } catch { shadowNeedsFinal = false }
  }
  if (shadowArchive && (shadowArchive.status === 'running' || shadowNeedsFinal)) {
    try {
      const shadowState = paper.loadState('paper')
      const shadowSummary = paper.summarise(shadowState, marks)
      if (shadowArchive.status === 'running') {
        archiveEquity({
          ts: Date.now(),
          equity: Number((shadowSummary.equity ?? 0).toFixed(2)),
          pnl: Number((shadowSummary.pnl ?? 0).toFixed(2)),
          pnlPct: shadowSummary.pnlPct ?? null,
          open: Object.keys(shadowState.positions ?? {}).length,
          exposure: 0,
          running: true,
          track: 'paper-shadow',
        })
      }
      recordSession({
        session: shadowArchive,
        review: null,
        summary: { ...shadowSummary, trades: shadowArchive.trades ?? shadowSummary.trades ?? 0 },
        curve: shadowSummary.curve,
        instruments,
        events: recentPaperShadowEvents(120).events ?? [],
      })
    } catch { /* shadow archive must never break a tick */ }
  }
  const byMarket = {}
  for (const item of instruments) {
    const bucket = byMarket[item.market] ?? { count: 0, long: 0, short: 0, flat: 0, avgConviction: 0 }
    bucket.count += 1
    bucket[item.signal.direction] += 1
    bucket.avgConviction += item.signal.conviction
    byMarket[item.market] = bucket
  }
  for (const bucket of Object.values(byMarket)) {
    bucket.avgConviction = Number((bucket.avgConviction / Math.max(1, bucket.count)).toFixed(3))
  }
  const totalMs = Number(((globalThis.performance?.now?.() ?? Date.now()) - startedAt).toFixed(0))
  const sortedByLatency = [...instruments].sort((a, b) => (b.latency?.totalMs ?? 0) - (a.latency?.totalMs ?? 0))
  const slowest = sortedByLatency[0] ?? null
  const yuanxiView = yuanxi
    ? {
      enabled: Boolean(yuanxi.enabled),
      mode: yuanxi.mode ?? 'primary',
      engine: yuanxi.status?.engine ?? (yuanxi.status?.timeframe ? 'mtf' : 'ys'),
      timeframe: yuanxi.status?.timeframe ?? null,
      horizonBars: yuanxi.status?.horizonBars ?? null,
      venue: yuanxi.venue ?? null,
      covered: [...(yuanxi.covered ?? [])],
      staleKeys: Array.isArray(yuanxi.staleKeys) ? yuanxi.staleKeys : [],
      neverSeen: [...(yuanxi.neverSeen ?? [])],
      error: yuanxi.error ?? null,
      status: yuanxi.status ?? null,
      // Effective "classic × model" control config (absent for legacy, so the
      // old snapshot shape is unchanged without control mode).
      ...(controlMode ? { control } : {}),
      signals: [...(yuanxi.signals?.entries?.() ?? [])].map(([key, signal]) => ({
        key,
        direction: signal.direction,
        conviction: signal.conviction,
        net: signal.net,
        size: signal.size,
        modelVersion: signal.modelVersion,
        predictionId: signal.predictionId,
        entryMs: signal.entryMs,
        validUntilMs: signal.validUntilMs,
        late: Boolean(signal.late),
      })),
    }
    : null
  // Dual-track views: legacy `session`/`progress`/`stats` above stay PRIMARY
  // (live when both; paper when paper-only). `sessions.paper/live` are separate.
  const dualView = buildDualView({
    config, now: Date.now(), marks,
    loop: { running: Boolean(yuanxi?.status?.loopRunning), liveState: yuanxi?.status?.liveState ?? null },
  })
  lastSnapshot = {
    ts: Date.now(),
    instruments,
    failures,
    // Series served from the disk cache instead of a live upstream. The panel
    // shows this so "board is old" never looks like "board is empty".
    dataNotes: bars.staleSources(),
    byMarket,
    market: { flow, world: currentWorldScore() },
    stats: summary,
    events,
    catalog: catalog(),
    universeSize: defs.length,
    universe: (defs.length ? defs : UNIVERSE).map(def => ({ key: def.key, label: def.label, zh: def.zh, market: def.market, kind: def.kind, active: active.includes(def.key) })),
    // Curated universe + fullmarket-data/universe.json (stocks/ETFs/commodities).
    // The settings pool renders this list and saves the ticked set through
    // `config/save` (up to MAX_UNIVERSE_SIZE = 300).
    library: libraryDefinitions().map(def => ({ key: def.key, label: def.label, zh: def.zh, market: def.market, kind: def.kind })),
    timing: {
      totalMs,
      avgMs: instruments.length
        ? Number((instruments.reduce((sum, item) => sum + (item.latency?.totalMs ?? 0), 0) / instruments.length).toFixed(0))
        : null,
      slowest: slowest ? { key: slowest.key, label: slowest.label, ms: slowest.latency?.totalMs ?? null } : null,
      // 172-symbol observability: how many covered symbols used the 1h-only
      // model fast path vs the full classic evaluate, and the evaluate cap.
      fastPath: fastPathInfo,
    },
    user: { count: user.list.length, error: user.error ?? null, errors: user.errors ?? [], dir: user.dir ?? null },
    strategies: {
      disabled: config.strategies?.disabled ?? [],
      weights: config.strategies?.weights ?? {},
      custom: (user.list ?? []).map(rule => ({
        id: rule.id,
        name: rule.name,
        explain: rule.explain,
        family: rule.family,
        weight: rule.weight,
        enabled: rule.enabled !== false,
        file: rule.file ?? null,
      })),
      errors: user.errors ?? [],
      dir: user.dir ?? null,
    },
    yuanxi: yuanxiView,
    frozen: Date.now() < frozenUntil || Date.now() < brainFrozenUntil,
    frozenUntil: Math.max(Date.now() < frozenUntil ? frozenUntil : 0, Date.now() < brainFrozenUntil ? brainFrozenUntil : 0) || null,
    frozenBy: Date.now() < frozenUntil ? 'risk' : Date.now() < brainFrozenUntil ? 'brain' : null,
    venue: venueInfo(),
    recovery,
    reconcile: reconcileState,
    config: publicConfig(),
    risk,
    playbook,
    balance,
    trendAlign: trendAlign ? { ...trendAlign, byKey: undefined } : null,
    core: coreSummary ?? lastCoreSummary,
    assetPriority: lastAssetPriority,
    decision: summarizeDecision({
      instruments,
      summary,
      risk,
      brain: { enabled: Boolean(config.llm?.enabled), last: llmState.last },
      config,
    }),
    llm: {
      enabled: Boolean(config.llm?.enabled),
      ready: brainReady(config),
      intervalMin: config.llm?.intervalMin ?? 15,
      style: config.llm?.style ?? 'balanced',
      allowGate: config.llm?.allowGate !== false,
      allowFreeze: config.llm?.allowFreeze !== false,
      allowTrail: config.llm?.allowTrail !== false,
      maxCallsPerHour: config.llm?.maxCallsPerHour ?? 6,
      callsLastHour: llmState.calls.filter(stamp => Date.now() - stamp < 3600000).length,
      asked: llmState.asked,
      busy: brainBusy,
      nextAt: llmState.lastAt ? llmState.lastAt + Math.max(1, Number(config.llm?.intervalMin) || 15) * 60000 : null,
      last: llmState.last,
      error: llmState.error,
    },
    session: sessionOut,
    progress,
    serverNow: Date.now(),
    sessions: dualView.sessions,
    dual: dualView.dual,
    // 1.0.113: visibility for the training/shadow tick. The background loop used
    // to run only while the LIVE session was running, so with live stopped the
    // paper shadow never ticked (no candidates, no opens). The loop now ticks
    // for a running paper-shadow too; expose the last successful shadow tick.
    shadowTick: { lastAt: lastPaperShadowAt || null, diag: lastShadowDiag },
    review,
    debug: {
      sessionStatus: getSession().status,
      desired: getSession().desired,
      runId: getSession().runId,
      initialRun,
      configEqual: JSON.stringify(config) === JSON.stringify(loadConfig()),
      validRun: validRun(),
      reconcile: reconcileState,
    },
  }
  lastError = null
  try { captureTick(lastSnapshot) } catch { /* memory capture must never break a tick */ }
  // 1.0.114: live stopped ≠ training stopped. Capture shadow training decisions
  // too so 认知盲区/记忆随训练真实更新 (captureTick only covers the live primary).
  try {
if (dualCfg) {
const trainingSession = getSession('paper')
if (trainingSession.status === 'running') captureTrainingTick(lastSnapshot, trainingSession)
// 1.0.120: paper-shadow opens/closes → memory_events (time river orders/pnl).
// Runs even after the session stopped so goal-stop closes and legacy runs backfill.
capturePaperShadowOrders()
}
} catch { /* training capture must never break a tick */ }
  if (lastSnapshot.instruments?.length) {
    try { writeFileSync(join(stateDir(), 'last-snapshot.json'), JSON.stringify({ ...lastSnapshot, stale: false })) } catch { /* display cache must never break a tick */ }
  }
  // Recent decision-trace ring: append only on real ticks (non-tick polls are
  // read-only); dedupe/trim inside trace.js and never let trace I/O break a tick.
  if (tick) {
    try { recordDecisionTraces(lastSnapshot) } catch { /* trace ring is best effort */ }
  }
  return lastSnapshot
}

export function lastGood({ fromDisk = false } = {}) {
  if (lastSnapshot && !fromDisk) return lastSnapshot
  try {
    const cached = JSON.parse(readFileSync(join(stateDir(), 'last-snapshot.json'), 'utf8'))
    if (cached && Array.isArray(cached.instruments)) {
      lastSnapshot = { ...cached, stale: true }
      return lastSnapshot
    }
  } catch { /* first boot has no cached snapshot */ }
  return null
}

/**
 * Fresh run-control projection (session + progress + stats) computed from the
 * CURRENT session and paper book, never from a cached snapshot's old progress.
 * Used by /snapshot's cache path, /session and /close so run-control stays live
 * between ticks and after a manual close. Exported for tests/other routes.
 */
export function runControlView({ now = Date.now() } = {}) {
  const snapshot = lastGood()
  const venue = venueInfo()
  const marks = {}
  for (const item of snapshot?.instruments ?? []) {
    if (usableMark(item, venue, now)) marks[item.key] = item.price
  }
  const state = paper.loadState()
  const summary = paper.summarise(state, marks)
  const session = getSession()
  const open = summary.openPositions ?? []
  const positionsCount = open.length
  const inheritedPositions = session.startedAt
    ? open.filter(position => Number(position.openedAt ?? 0) < session.startedAt).length
    : 0
  const progress = progressOf(session, summary.equity, { positionsCount, inheritedPositions, now })
  const sessionOut = sessionView(session, { positionsCount, inheritedPositions, now })
  const config = loadConfig()
  const dualMarks = Object.fromEntries((snapshot?.instruments ?? []).filter(item => Number.isFinite(Number(item.price)) && Number(item.price) > 0).map(item => [item.key, Number(item.price)]))
  const status = snapshot?.yuanxi?.status ?? null
  const dualView = buildDualView({
    config, now, marks: dualMarks,
    loop: { running: Boolean(status?.loopRunning), liveState: status?.liveState ?? null },
  })
  return {
    session: sessionOut,
    progress,
    stats: summary,
    equity: summary.equity,
    positionsCount,
    inheritedPositions,
    sessions: dualView.sessions,
    dual: dualView.dual,
    primary: dualView.primary,
    asOf: now,
    serverNow: now,
    snapshotTs: snapshot?.ts ?? null,
  }
}

/**
 * Ask the brain right now, outside the interval. Used by the "ask once" button;
 * the answer is stored like an interval answer, so the next tick applies it.
 */
export async function askBrainNow(reason = 'manual') {
  const config = loadConfig()
  if (!brainReady(config)) return { ok: false, error: '盘面大脑没启动：设置 → 盘面大脑，先打开开关并填入 Key' }
  const snapshot = lastSnapshot
  if (!snapshot) return { ok: false, error: '还没有盘面快照，先刷新一次' }
  if (brainBusy) return { ok: false, error: '上一次判断还在跑（推理模型通常要 1–2 分钟），等它回来再问' }
  brainBusy = true
  let answer = null
  try {
    answer = await brainConsult({
      instruments: snapshot.instruments ?? [],
      summary: snapshot.stats ?? null,
      session: snapshot.session ?? null,
      progress: snapshot.progress ?? null,
      risk: snapshot.risk ?? null,
      last: llmState.last,
      config,
      reason,
    })
  } finally {
    brainBusy = false
  }
  llmState.lastAt = Date.now()
  llmState.asked += 1
  llmState.calls = llmState.calls.filter(stamp => Date.now() - stamp < 3600000).concat(llmState.lastAt)
  if (answer.ok) {
    llmState.last = answer
    llmState.error = null
    if (answer.riskPosture === 'freeze' && Date.now() >= brainFrozenUntil) {
      const brainFreezeMs = Math.max(1, Math.min(240, Number(loadConfig()?.risk?.brainFreezeMinutes ?? 20))) * 60000
      brainFrozenUntil = Date.now() + brainFreezeMs
    }
    logEvent({ kind: 'llm', action: 'decide', status: 'ok', note: `手动 · ${answer.stance} ${Math.round(answer.conviction * 100)}%${answer.tape ? ` · ${answer.tape}` : ''}`, latencyMs: answer.latencyMs })
  } else {
    llmState.error = answer.error
    logEvent({ kind: 'llm', action: 'decide', status: 'error', note: `手动 · ${String(answer.error).slice(0, 140)}` })
  }
  return answer
}

export function setError(error) {
  lastError = String(error?.message ?? error)
}

export function errorOf() {
  return lastError
}

/** Regime of a single instrument, for the routing layer. */
export async function regimeOf(key) {
  const def = defOf(key)
  if (!def) throw new Error(`unknown instrument ${key}`)
  const deriv = await derivatives().catch(() => ({ funding: new Map(), ratio: new Map(), premium: new Map() }))
  return evaluate(def, deriv)
}

export function catalogOf() {
  return catalog()
}

/**
 * A run must outlive the process that happened to host it.
 *
 * Refreshing the panel, reloading the plugin row or restarting the app all
 * rebuild the runtime, which used to come back with an empty tick pipeline and
 * a stopped session while the UI still said running. The intent now lives in
 * session.json (`desired`), so boot puts the machine back the way the user left
 * it, and only an explicit stop (or a hit goal) leaves it stopped.
 */
export function resumeIfNeeded(reason = 'runtime-restart') {
  const session = getSession()
  if (session.desired !== 'running' || session.status === 'running') {
    return { resumed: false, session }
  }
  const paperState = paper.loadState()
  const equity = paperState?.equity ?? session.baselineEquity ?? null
  const result = resumeSession(reason, equity)
  if (!result.ok) return { resumed: false, session: result.session }
  logEvent({
    kind: 'session',
    action: 'resume',
    status: reason,
    note: `运行状态已恢复 · 第 ${result.session.resumeCount ?? 1} 次重连 · 权益 ${equity == null ? '—' : Math.round(equity)} U`,
  })
  return { resumed: true, session: result.session }
}

const AUTO_RESUME_ENABLED = process.env.D01_AUTO_RESUME !== '0'
if (AUTO_RESUME_ENABLED) {
  const boot = setTimeout(() => {
    try {
      resumeIfNeeded('runtime-restart')
    } catch {
      // A failed recovery must never take the runtime down; the next tick retries.
    }
  }, 1500)
  if (typeof boot.unref === 'function') boot.unref()
}
