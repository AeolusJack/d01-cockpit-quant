/**
 * task-50: model decision trace ("决策链") + bounded recent ring.
 *
 * Isolated D01_STATE_DIR; real trace.js reads the state files / memory DB /
 * world events / notes / deploy+report just like production, but the snapshot
 * is a mock built from real-shaped item/signal/control audit fields.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-decision-trace-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* best effort */ } })

const STATE = join(ROOT, 'state')
const NOW = Date.now()
const START = NOW - 3_600_000
const SLOT = Math.floor(NOW / (4 * 3600_000)) * 4 * 3600_000
const writeJson = (name, value) => { mkdirSync(join(STATE, name, '..'), { recursive: true }); writeFileSync(join(STATE, name), JSON.stringify(value, null, 2)) }
const writeState = (name, value) => writeJson(name, value)
const readText = (file) => readFileSync(file, 'utf8')

const trace = await import('../packages/d01-quant/quant/yuanxi/trace.js')
const notes = await import('../packages/d01-quant/quant/notes.js')
const worldEvents = await import('../packages/d01-quant/quant/world/events.js')
const { memoryDb } = await import('../packages/d01-quant/quant/memory/store.js')

const SECRET = 'SECRET_TRACE_TOKEN_9f3a'
const SECRET_KEY = 'SECRET_API_KEY_7c1b'

function baseConfig(over = {}) {
  return {
    yuanxi: { enabled: true, engine: 'macro', mode: 'primary', stalePolicy: 'flatten', autoFallback: false, fallbackEngine: 'flat', baseUrl: 'http://127.0.0.1:8787', token: SECRET, ...over.yuanxi },
    sizing: { riskPerTrade: 0.01, bias: {} },
    margin: { leverage: 10 },
    llm: { enabled: false, apiKey: SECRET_KEY },
    trading: { apiKey: SECRET_KEY, apiSecret: SECRET_KEY },
    fees: { takerBps: 4, slippageBps: 0 },
    strategies: { tuning: { targetMultiple: 2.1, stopMultiple: 1.35 } },
    ...over,
  }
}

function resetState() {
  mkdirSync(STATE, { recursive: true })
  for (const name of ['session.json', 'paper.json', 'execution.json', 'orders.json', 'reject-cooldowns.json', 'last-snapshot.json', 'world-events.json']) {
    try { rmSync(join(STATE, name), { force: true }) } catch { /* best effort */ }
  }
  try { rmSync(join(STATE, 'yuanxi'), { recursive: true, force: true }) } catch { /* best effort */ }
  try { rmSync(notes.notesDir(), { recursive: true, force: true }) } catch { /* best effort */ }
  try {
    const db = memoryDb()
    db.exec('DELETE FROM memory_core; DELETE FROM memory_experiences;')
  } catch { /* db may not exist yet */ }
  trace.resetRingForTests?.()
  try { rmSync(trace.ringFile(), { force: true }) } catch { /* best effort */ }
}

function writeSession({ status = 'running', trades = 0, opens = 0, startedAt = START, maxTrades = 40 } = {}) {
  writeState('session.json', {
    status, desired: status === 'running' ? 'running' : 'stopped', runId: 'run-trace-test', startedAt,
    stoppedAt: status === 'running' ? null : NOW, stopReason: status === 'running' ? null : 'manual',
    goals: { profitPct: 3, lossPct: 2, hours: 24, maxTrades }, extreme: false,
    baselineEquity: 100000, peakEquity: 100000, troughEquity: 100000,
    trades, opens, review: null, history: [],
  })
}

function makePosition({ key = 'AMZNUSDT', label = 'AMZN', side = 'long', qty = 0.03, entry = 260.18, openedAt = START + 60_000 } = {}) {
  return {
    key, label, side, qty, entry, lastPrice: 261, stop: 255.5, target1: 267, target2: 273,
    openedAt, leverage: 10, notional: Number((qty * entry).toFixed(2)), margin: Number((qty * entry / 10).toFixed(2)),
    riskBudget: 800, cappedBy: 'symbol', planExplain: ['symbol risk budget 800 U', 'leverage 10x cap'], bias: 1.2,
    planSource: 'bias', regime: 'trendUp', conviction: 0.6, planId: 'plan_test', decisionId: 'decision_test',
    strategyIds: ['trend', 'yuanshi'], entryFee: 0.31, accruedFunding: 0, entryRates: { feeBps: 4, slippageBps: 0 },
  }
}

function writePaper({ positions = {}, equity = 100000, trades = [] } = {}) {
  writeState('paper.json', {
    version: 1, createdAt: START, updatedAt: NOW, startEquity: 100000, equity, cash: equity,
    peakEquity: 100000, positions, trades, curve: [{ ts: START, equity: 100000 }, { ts: NOW, equity }],
  })
}

function writeExecution(events = []) {
  writeState('execution.json', { events: events.map((event, i) => ({ id: `ev${i}`, ts: NOW - i * 1000, ...event })), updatedAt: NOW })
}
function writeOrders(orders = []) {
  writeState('orders.json', { orders: orders.map((order, i) => ({ updatedAt: NOW - i * 1000, createdAt: NOW - i * 1000 - 500, ...order })), updatedAt: NOW })
}
function writeCooldown(key, { error = '最小手数不足', ttlMs = 600_000, at = NOW - 60_000 } = {}) {
  writeState('reject-cooldowns.json', { version: 1, cooldowns: { [key]: { key, at, until: at + ttlMs, ttlMs, error, context: {} } } })
}

function forecast({ key = 'AMZNUSDT', label = 'AMZN', valid = true, direction = 'long', confidence = 0.25, threshold = 0.2, highConf = true, up = 0.7, down = 0.3, reason = null, entryMs = SLOT, modelVersion = 'ys-macro-test', predictionId = 'macro_12h_test_AMZN', size = 0.45, net = 0.6, conviction = 0.6 } = {}) {
  return {
    key, label, venue: 'binance', symbol: label, modelVersion, version: modelVersion, predictionId,
    entryMs, madeAt: entryMs + 1000, validUntilMs: entryMs + 4 * 3600_000, late: false,
    direction: valid ? direction : 'flat', size: valid ? size : null, net: valid ? net : null,
    up: valid ? up : null, down: valid ? down : null, conviction: valid ? conviction : null,
    confidence: valid ? confidence : confidence, prob: valid ? up : null, highConf: valid ? highConf : false,
    threshold, valid, upcoming: false, reason: valid ? reason : (reason ?? 'low_confidence'), source: 'macro_live',
  }
}

function makeYx({ key = 'AMZNUSDT', covered = true, valid = true, direction = 'long', size = 0.45, conviction = 0.6, net = 0.5, modelVersion = 'ys-macro-test', predictionId = 'macro_12h_test_AMZN', entryMs = SLOT, control = null } = {}) {
  return {
    covered, valid, primary: true, direction: valid ? direction : 'flat', size: valid ? size : null,
    conviction: valid ? conviction : null, net: valid ? net : null, up: valid ? 0.7 : null, down: valid ? 0.3 : null,
    modelVersion, predictionId: valid ? predictionId : null, entryMs, validUntilMs: entryMs + 4 * 3600_000,
    late: false, stalePolicy: 'flatten', reason: valid ? null : 'no_valid_forecast', ...(control ? { control } : {}),
  }
}

function controlAudit(mode, over = {}) {
  return {
    mode, driver: 'model', engine: 'yuanxi', modelValid: true, modelDirection: 'long', modelConviction: 0.6,
    modelSigned: 0.5, classicNet: 0, classicDirection: 'flat', classicConviction: 0,
    conflict: 'none', agree: null, score: null, weights: null, riskMultiplier: 1, effectiveSize: 0.45,
    entryThreshold: 0.24, fallback: null, modelLead: false, auxPolicy: 'ignore', conflictAction: 'flat',
    classicUsed: false, modelUsed: true, vetoed: false, ...over,
  }
}

function makeItem({ key = 'AMZNUSDT', label = 'AMZN', market = 'us', kind = 'perp', price = 260.18, signal = {}, control = undefined, yuanxi = undefined, plan = undefined, regime = 'trendUp', fastPath = false, dataQuality = 'live', labelZh, forecastReason = null } = {}) {
  const dir = signal.direction ?? 'flat'
  const classicRow = { id: 'trend', family: 'trend', direction: dir === 'long' ? 1 : dir === 'short' ? -1 : 0, score: signal.baseNet ?? 0.2, weight: 1, strength: 0.4, reason: 'trendRiding' }
  const modelRow = { id: 'yuanshi', family: 'model', direction: dir === 'long' ? 1 : dir === 'short' ? -1 : 0, score: 0.5, weight: 1, strength: 0.75, reason: 'model' }
  const contributions = signal.contributions ?? (fastPath ? [modelRow] : [modelRow, classicRow])
  return {
    key, label, zh: labelZh ?? label, market, kind, price, pct24: 1.2,
    session: { phase: 'open', riskMult: 1 }, regime: { id: regime, tone: 'bull', confidence: 0.7 },
    features: { rsi: 58, adx: 27, atrPct: 1.1, atr: 2.1, ema20: 259.5, ema50: 257, ret6: 0.6, ret24: 1.2, widthPctile: 40, atrPctile: 55 },
    extras: { fundingApr: 8.2, premiumBps: 1.1 }, dataQuality,
    evidence: { quality: dataQuality, barStart: NOW - 60_000, source: 'okx-swap' },
    lastBar: { ts: NOW - 60_000, open: 259.5, high: 261.2, low: 258.4, close: 260.18, volume: 1234 },
    signal: {
      net: signal.net ?? 0.6, baseNet: signal.baseNet ?? 0.2, direction: dir, conviction: signal.conviction ?? 0.6,
      threshold: signal.threshold ?? 0.24, llmAdjust: signal.llmAdjust ?? null, llmAdjustIgnored: signal.llmAdjustIgnored ?? null,
      vetoed: signal.vetoed === true, engine: signal.engine ?? 'yuanxi', modelVersion: signal.modelVersion ?? (dir !== 'flat' ? 'ys-macro-test' : null),
      modelSize: signal.modelSize ?? 0.45, modelNet: signal.modelNet ?? 0.5,
      contributions, weightedTotal: 0.3, weightTotal: 1, affinity: {}, ...(control ? { control } : {}), ...signal,
    },
    ...(yuanxi !== undefined ? { yuanxi } : { yuanxi: makeYx({ key, covered: true, valid: dir !== 'flat', direction: dir === 'flat' ? 'long' : dir }) }),
    ...(control ? { control } : {}),
    plan: plan !== undefined ? plan : (dir === 'flat' ? null : { entry: price, stop: dir === 'long' ? 255.5 : 264.9, target1: dir === 'long' ? 267 : 253, target2: dir === 'long' ? 273 : 247, stopDistance: 4.68, direction: dir }),
    reference: null, fastPath, tradePlan: { planId: 'plan_test', decisionId: 'decision_test', runId: 'run-trace-test', geometry: {} },
    spark: [], slow: null, latency: { totalMs: 12 }, updatedAt: NOW - 1000,
    ...(forecastReason ? { __forecastReason: forecastReason } : {}),
  }
}

function makeSnapshot({ items, controlMode = null, statusOver = {}, configOver = {}, snapshotOver = {} } = {}) {
  const cfg = baseConfig(configOver)
  if (controlMode) cfg.yuanxi.control = { mode: controlMode, ...(configOver.yuanxi?.control ?? {}) }
  const covered = items.filter(item => item.yuanxi?.covered === true).map(item => item.key)
  const signals = items.filter(item => item.yuanxi?.valid === true).map(item => ({ key: item.key, ...item.signal }))
  const forecasts = items.map(item => {
    const yx = item.yuanxi
    if (!yx) return null
    return forecast({
      key: item.key, label: item.label, valid: yx.valid === true, direction: yx.direction ?? 'long',
      confidence: yx.valid ? 0.25 : 0.12, threshold: 0.2, highConf: yx.valid === true, up: yx.valid ? 0.7 : null, down: yx.valid ? 0.3 : null,
      reason: yx.valid ? null : (item.__forecastReason ?? 'low_confidence'), entryMs: yx.entryMs ?? SLOT,
      modelVersion: yx.modelVersion ?? 'ys-macro-test', predictionId: yx.predictionId ?? 'macro_12h_test', size: yx.size ?? null, net: yx.net ?? null, conviction: yx.conviction ?? null,
    })
  }).filter(Boolean)
  return {
    ts: NOW - 1000, serverNow: NOW,
    config: cfg,
    instruments: items,
    stats: { equity: 100000, openPositions: Object.values(snapshotOver.positions ?? {}) },
    market: { world: 0.2, flow: { score: 0.11, breadth: 0.6, side: 'inflow', sniperRisk: '低' } },
    core: { worldScale: 1.15, worldBlock: false, sessionRisk: 1, sniperRisk: '低', portfolio: { ok: true, block: false, scale: 1, notional: 0, notionalPct: 0, heat: 0, heatPct: 0, limits: { maxHeatPct: 8, maxPortfolioNotionalPct: 150 }, reasons: [] } },
    risk: { group: 'neutral', level: 'low', action: 'off', summary: '未触发风险规则', triggers: [] },
    llm: { enabled: false }, frozen: false, frozenBy: null, recovery: { blocked: false },
    yuanxi: {
      enabled: true, mode: 'primary', engine: 'macro', covered, signals,
      ...(controlMode ? { control: { mode: controlMode } } : {}),
      status: {
        engine: 'macro', activeVersion: 'ys-macro-test', config: { stalePolicy: 'flatten' },
        macro: { slot: SLOT, profile: '12h|1', timeframe: '12h', threshold: 0.2, validSignals: forecasts.filter(f => f.valid).length },
        forecasts, models: [], ...statusOver,
      },
    },
    ...snapshotOver,
  }
}

function writeDeployV3() {
  writeState('yuanxi/macro/deploy.json', {
    active: true, version: 'ys-macro-v3-test', modelFamily: 'fullmarket', modelKind: 'fullmarket_v3', featureSet: 'all',
    featureContract: 'all', contractHash: 'abc123', threshold: 0.2, profiles: ['4h', '8h', '12h', '24h'], symbols: ['AMZNUSDT', 'BTCUSDT'],
  })
  writeState('yuanxi/macro/report.json', {
    ok: true, version: 'ys-macro-v3-test', model: 'fullmarket_v3', featureSet: 'all', featureContract: 'all', contractHash: 'abc123',
    features: { evidenceFeatureDim: 73, inputFeatureDim: 434, featureGroups: { asset: 50, market: 311, evidence: 73 } },
    data: { inputFeatureDim: 434, featureGroups: { asset: 50, market: 311, evidence: 73 } },
  })
}

function writeMemory(key = 'AMZNUSDT', regime = 'trendUp', { samples = 12, winRate = 0.58, expectancy = 0.002, quality = 'ok', constraints = ['控制单笔风险'] } = {}) {
  const db = memoryDb()
  db.prepare(`INSERT OR REPLACE INTO memory_core (id, instrument, regime, quality, samples, win_rate, expectancy, constraints, experience_ids, audit_ids, version, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(`core:${key}:${regime}`, key, regime, quality, samples, winRate, expectancy, JSON.stringify(constraints), '[]', '[]', 1, NOW)
  db.prepare(`INSERT OR REPLACE INTO memory_experiences (id,title,hypothesis,scope,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`)
    .run('exp-test-1', '趋势回踩经验', 'hypothesis', 'trendUp', 'validated', NOW, NOW)
}

function writeNote(key = 'AMZNUSDT') {
  notes.addNote({ text: 'AMZN 财报后趋势延续，但注意仓位。', symbol: key, assets: [key], tags: ['test'] })
}

function traceFor(snapshot, opts = {}) {
  return trace.traceView({ snapshot, now: NOW, ...opts })
}
const stripSecrets = value => JSON.stringify(value)

test('setup: reset isolated state', () => {
  resetState()
  writeSession()
  writePaper()
  writeExecution([])
  writeOrders([])
  assert.equal(trace.ringFile().startsWith(STATE), true, 'ring lives under isolated state dir')
})

test('legacy model primary open: real inputs/model/arbitration(legacy)/risk/plan/execution + bounded attribution; no fabricated attention/probFlat; no secrets', () => {
  resetState()
  writeSession({ opens: 1, trades: 0 })
  const pos = makePosition({ openedAt: NOW - 1200 })
  writePaper({ positions: { AMZNUSDT: pos }, equity: 100100 })
  writeExecution([
    { kind: 'trade', action: 'open', key: 'AMZNUSDT', label: 'AMZN', status: 'filled', side: 'long', qty: 0.03, price: 260.18, stop: 255.5, target: 267, fee: 0.31, reason: 'regime:trendUp' },
    { kind: 'order', action: 'filled', key: 'AMZNUSDT', status: 'filled', clientOrderId: 'd01open1', side: 'BUY', qty: 0.03, price: 260.18 },
    { kind: 'decision', action: 'open-long', key: 'AMZNUSDT', status: 'filled', direction: 'long', conviction: 0.6, threshold: 0.24, reason: 'entry' },
  ])
  writeOrders([{
    clientOrderId: 'd01open1', key: 'AMZNUSDT', venue: 'okx', simulated: false, status: 'filled', side: 'BUY',
    qty: 0.03, filledQty: 0.03, avgPrice: 260.22, price: 260.18, reduceOnly: false, feeKind: 'observed',
    fees: { takerBps: 4, slippageBps: 0 }, fills: [{ qty: 0.03, price: 260.22, fee: 0.0312, currency: 'USDT', id: 'f1' }],
    error: null, reason: 'entry', executionDeviationUsd: 0.0012, history: [{ at: NOW - 1100, status: 'filled' }],
  }])
  writeDeployV3()
  writeMemory('AMZNUSDT', 'trendUp')
  writeNote('AMZNUSDT')
  worldEvents.saveEvent({ layer: 'industry', horizon: '1-3m', actor: 'AMZN', action: '财报超预期', assets: ['AMZNUSDT'], direction: 'bullish', probability: 0.7, confirmed: true, title: 'AMZN 财报超预期' })

  const control = undefined
  const item = makeItem({
    key: 'AMZNUSDT', label: 'AMZN',
    signal: {
      engine: 'yuanxi', direction: 'long', conviction: 0.6, net: 0.6, baseNet: 0.52, threshold: 0.24,
      modelVersion: 'ys-macro-test', modelSize: 0.45, modelNet: 0.5, contributions: [
        { id: 'yuanshi', family: 'model', direction: 1, score: 0.5, weight: 1, strength: 0.75, primary: true },
        { id: 'trend', family: 'trend', direction: 1, score: 0.52, weight: 1, strength: 0.4 },
      ],
    },
    yuanxi: makeYx({ key: 'AMZNUSDT', valid: true, direction: 'long', modelVersion: 'ys-macro-test' }),
  })
  const snapshot = makeSnapshot({ items: [item] })
  const res = traceFor(snapshot)

  assert.equal(res.ok, true)
  assert.equal(res.schema, 'd01.yuanxi.decision-trace.v1')
  assert.equal(res.control.mode, 'legacy')
  assert.equal(res.control.legacy, true)
  assert.equal(res.selected, 'AMZNUSDT')
  const tr = res.current
  assert.ok(tr, 'current trace')
  assert.equal(tr.key, 'AMZNUSDT')
  assert.equal(tr.action, 'open')
  assert.equal(tr.reasonCode, 'entry')
  assert.match(tr.reason, /做多 AMZN/)
  assert.equal(tr.outputs.open, true)
  assert.equal(tr.outputs.direction, 'long')
  assert.equal(tr.outputs.orderStatus, 'filled')

  // inputs
  assert.equal(tr.inputs.price, 260.18)
  assert.equal(tr.inputs.lastBar.close, 260.18)
  assert.equal(tr.inputs.barsQuality, 'live')
  assert.equal(tr.inputs.market.regime, 'trendUp')
  assert.equal(tr.inputs.market.regimeLabel, '趋势上行')
  assert.equal(tr.inputs.market.worldScore, 0.2)
  assert.equal(tr.inputs.market.worldBlock, false)
  assert.equal(tr.inputs.market.flow.breadth, 0.6)
  assert.equal(tr.inputs.worldEvents.confirmed, 1)
  assert.equal(tr.inputs.worldEvents.top[0].title, 'AMZN 财报超预期')
  assert.equal(tr.inputs.memory.available, true)
  assert.equal(tr.inputs.memory.quality, 'ok')
  assert.equal(tr.inputs.memory.samples, 12)
  assert.equal(tr.inputs.memory.winRate, 0.58)
  assert.deepEqual(tr.inputs.memory.constraints, ['控制单笔风险'])
  assert.equal(tr.inputs.notes.matched >= 1, true)
  assert.match(tr.inputs.notes.recent[0].text, /AMZN 财报/)
  assert.equal(tr.inputs.experiences.total, 1)
  assert.equal(tr.inputs.experiences.recent[0].title, '趋势回踩经验')
  assert.equal(tr.inputs.fastPath, false)
  assert.equal(tr.inputs.classic.direction, 'long')
  assert.equal(tr.inputs.classic.topContributions[0].id, 'trend', 'model row is not a classic contribution')
  assert.equal(tr.inputs.classic.topContributions.length, 1)

  // model — binary up/down only: probFlat MUST stay null; no fabricated attention
  assert.equal(tr.model.present, true)
  assert.equal(tr.model.valid, true)
  assert.equal(tr.model.covered, true)
  assert.equal(tr.model.version, 'ys-macro-test')
  assert.equal(tr.model.family, 'fullmarket_v3', 'v3 contract detected from deploy/report')
  assert.equal(tr.model.direction, 'long')
  assert.equal(tr.model.conviction, 0.6)
  assert.equal(tr.model.size, 0.45)
  assert.equal(tr.model.modelNet, 0.5)
  assert.equal(tr.model.confidence, 0.25)
  assert.equal(tr.model.threshold, 0.2)
  assert.equal(tr.model.highConf, true)
  assert.equal(tr.model.probUp, 0.7)
  assert.equal(tr.model.probDown, 0.3)
  assert.equal(tr.model.probFlat, null, 'binary model must not synthesise probFlat')
  assert.equal(tr.model.probSource, 'binary_up_down')
  assert.equal(tr.model.attention.available, false)
  assert.equal(tr.model.attention.weights, null)
  assert.equal(tr.model.attention.reason, 'not_exported_in_live_forecasts')
  assert.equal(tr.model.attribution, 'model_output_only')
  assert.equal(tr.attribution.kind, 'auditable_io_chain_not_llm_cot')
  assert.equal(tr.attribution.attentionAvailable, false)
  assert.equal(res.attribution.kind, 'auditable_io_chain_not_llm_cot')

  // feature contract + honest evidence coverage
  assert.equal(tr.inputs.featureContract.name, 'all')
  assert.equal(tr.inputs.featureContract.evidenceDim, 73)
  assert.equal(tr.inputs.featureContract.inputDim, 434)
  assert.equal(tr.inputs.featureContract.allEvidence, true)
  assert.deepEqual(tr.inputs.featureContract.groups.map(g => g.name), ['asset', 'market', 'evidence'])
  assert.equal(tr.inputs.evidence.available, false, 'D-01 does not persist per-sample evidence coverage')
  assert.equal(tr.inputs.evidence.coverage, null)
  assert.match(tr.inputs.evidence.coverageNote, /不伪造/)
  assert.equal(tr.inputs.evidence.evidenceDim, 73)
  assert.equal(res.model.featureContract.evidenceDim, 73)
  assert.equal(res.model.attention.available, false)
  assert.equal(res.model.attribution, 'model_output_only')

  // legacy arbitration: no invented conflict/boost numbers
  assert.equal(tr.arbitration.mode, 'legacy')
  assert.equal(tr.arbitration.legacy, true)
  assert.equal(tr.arbitration.engine, 'yuanxi')
  assert.equal(tr.arbitration.driver, 'model')
  assert.equal(tr.arbitration.agree, null)
  assert.equal(tr.arbitration.conflict, null)
  assert.equal(tr.arbitration.agreeBoost, null)
  assert.equal(tr.arbitration.riskMultiplier, 1)
  assert.equal(tr.arbitration.model.direction, 'long')
  assert.match(tr.arbitration.summary, /legacy/)

  // risk / plan / execution
  assert.equal(tr.risk.riskBudget, 800)
  assert.equal(tr.risk.riskBudgetSource, 'position')
  assert.equal(tr.risk.riskBudgetEstimate, null)
  assert.equal(tr.risk.cappedBy, 'symbol')
  assert.equal(tr.risk.atr, 2.1)
  assert.equal(tr.risk.leverage, 10)
  assert.equal(tr.risk.riskMultiplier, 1)
  assert.equal(tr.risk.effectiveBias, 1.2)
  assert.equal(tr.risk.portfolio.block, false)
  assert.equal(tr.risk.world.block, false)
  assert.deepEqual(tr.risk.blockReasons, [])
  assert.equal(tr.plan.present, true)
  assert.equal(tr.plan.source, 'position')
  assert.equal(tr.plan.entry, 260.18)
  assert.equal(tr.plan.stop, 255.5)
  assert.equal(tr.plan.target1, 267)
  assert.equal(tr.plan.planId, 'plan_test')
  assert.equal(tr.plan.planExplain[0], 'symbol risk budget 800 U')
  assert.equal(tr.plan.atr, 2.1)

  assert.equal(tr.execution.position.side, 'long')
  assert.equal(tr.execution.position.qty, 0.03)
  assert.equal(tr.execution.positionSource, 'this-run')
  assert.equal(tr.execution.order.clientOrderId, 'd01open1')
  assert.equal(tr.execution.order.status, 'filled')
  assert.equal(tr.execution.order.filledQty, 0.03)
  assert.equal(tr.execution.order.avgPrice, 260.22)
  assert.equal(tr.execution.order.fee, 0.0312)
  assert.equal(tr.execution.order.slippageBps, Number((((260.22 - 260.18) / 260.18) * 10000).toFixed(2)))
  assert.equal(tr.execution.events.length, 3)
  assert.equal(tr.execution.events[0].action, 'open')
  assert.equal(tr.execution.lastTrade.action, 'open')
  assert.equal(tr.execution.cooldown, null)
  assert.equal(tr.execution.session.status, 'running')
  assert.equal(tr.execution.session.closedTrades, 0)
  assert.equal(tr.execution.counts.opens, 1)
  assert.equal(tr.execution.counts.trades, 0)
  assert.equal(tr.execution.counts.positionsCount, 1)
  assert.equal(tr.updates.positionBefore, 'flat')
  assert.equal(tr.updates.positionAfter, 'long')
  assert.equal(tr.updates.opensDelta, 1)
  assert.equal(tr.updates.tradesDelta, null)

  // ring not written by a read query; response has limits/retention
  assert.equal(tr.schema, 'd01.yuanxi.decision-trace.v1')
  assert.equal(tr.slotMs, SLOT)
  assert.equal(tr.profile, '12h|1')
  assert.equal(res.limits.ringMax, 300)
  assert.equal(res.limits.maxLimit, 200)
  assert.equal(res.retention.ringPath, 'yuanxi/decision-traces.jsonl')
  assert.equal(res.retention.maxAgeHours, 24)
  assert.equal(trace.readRingEntries().length, 0, 'GET traceView must not append to ring')

  // no secrets anywhere in the response
  const text = stripSecrets(res)
  assert.equal(text.includes(SECRET), false, 'yuanxi token must not leak')
  assert.equal(text.includes(SECRET_KEY), false, 'API keys must not leak')
  assert.equal(text.includes('apiSecret'), false)
})

test('legacy qualified entry with no position / not_executed decision is reported honestly as blocked (never claimed open)', () => {
  resetState()
  writeSession({ opens: 0, trades: 0 })
  writePaper()
  writeExecution([])
  writeOrders([])
  const item = makeItem({ key: 'AMZNUSDT', label: 'AMZN', signal: { engine: 'yuanxi', direction: 'long', conviction: 0.6, net: 0.6, baseNet: 0.2, threshold: 0.24 }, yuanxi: makeYx({ key: 'AMZNUSDT' }) })
  const snapshot = makeSnapshot({ items: [item] })
  const tr = traceFor(snapshot).current
  assert.equal(tr.action, 'blocked')
  assert.equal(tr.reasonCode, 'not_opened')
  assert.equal(tr.outputs.open, false)
  assert.match(tr.reason, /信号达标.*账本无持仓/)

  // A recorded decision that says why it was not executed wins.
  writeExecution([{ kind: 'decision', action: 'not_executed', status: 'blocked', key: 'AMZNUSDT', reason: '风控冻结；组合风险：总敞口超限', direction: 'long', conviction: 0.6, threshold: 0.24 }])
  const blocked = traceFor(snapshot).current
  assert.equal(blocked.action, 'blocked')
  assert.equal(blocked.reasonCode, 'not_executed')
  assert.match(blocked.reason, /未成交：风控冻结/)
})

test('control modes matrix: model_primary_classic_aux agree/conflict, blend below threshold, classic_primary_model_aux conflict/agree, model_primary fallback classic, classic_only observation, model_only stale', () => {
  resetState()
  writeSession({ opens: 0, trades: 0 })
  const oldPos = openedAt => makePosition({ key: 'CPUAGREEUSDT', label: 'CPUAGREE', openedAt, qty: 0.03, entry: 100 })
  // agree (model_primary_classic_aux) — position held, risk multiplier applied
  const agree = makeItem({
    key: 'AGREEUSDT', label: 'AGREE', price: 100,
    signal: { engine: 'yuanxi', direction: 'long', conviction: 0.72, net: 0.72, threshold: 0.24, baseNet: 0.6, modelConviction: 0.6 },
    control: controlAudit('model_primary_classic_aux', { agree: 'agree', riskMultiplier: 1.2, effectiveSize: 0.54, classicNet: 0.6, classicDirection: 'long', classicConviction: 0.6, classicUsed: true, modelUsed: true }),
    yuanxi: makeYx({ key: 'AGREEUSDT', direction: 'long' }),
  })
  const conflict = makeItem({
    key: 'CONFLICTUSDT', label: 'CONFLICT', price: 100,
    signal: { engine: 'yuanxi', direction: 'flat', conviction: 0, net: 0, threshold: 0.24, baseNet: -0.6, contributions: [{ id: 'yuanshi', family: 'model', direction: 0, score: 0, weight: 1 }] },
    control: controlAudit('model_primary_classic_aux', { driver: 'flat', conflict: 'strong', conflictAction: 'flat', modelDirection: 'long', classicNet: -0.6, classicDirection: 'short', classicConviction: 0.6, classicUsed: true, effectiveSize: null }),
    yuanxi: makeYx({ key: 'CONFLICTUSDT', direction: 'long' }),
    plan: null,
  })
  const blend = makeItem({
    key: 'BLENDUSDT', label: 'BLEND', price: 100,
    signal: { engine: 'classic', direction: 'flat', conviction: 0, net: 0, threshold: 0.24, baseNet: -0.2, contributions: [{ id: 'trend', family: 'trend', direction: -1, score: -0.2, weight: 1 }] },
    control: controlAudit('blend', { driver: 'flat', engine: 'classic', conflict: 'below_threshold', score: 0.1, weights: { model: 0.5, classic: 0.5 }, modelDirection: 'long', modelSigned: 0.5, classicNet: -0.2, classicDirection: 'flat', classicConviction: 0.2, classicUsed: true, effectiveSize: null }),
    yuanxi: makeYx({ key: 'BLENDUSDT', direction: 'long' }),
    plan: null,
  })
  const cpuConflict = makeItem({
    key: 'CPUCFLICTUSDT', label: 'CPUCFLICT', price: 100,
    signal: { engine: 'classic', direction: 'flat', conviction: 0, net: 0, threshold: 0.24, baseNet: 0.6, contributions: [{ id: 'trend', family: 'trend', direction: 1, score: 0.6, weight: 1 }] },
    control: controlAudit('classic_primary_model_aux', { driver: 'flat', engine: 'classic', conflict: 'strong', conflictAction: 'flat', classicNet: 0.6, classicDirection: 'long', classicConviction: 0.6, classicUsed: true, effectiveSize: null }),
    yuanxi: makeYx({ key: 'CPUCFLICTUSDT', direction: 'long' }),
    plan: null,
  })
  const cpuAgree = makeItem({
    key: 'CPUAGREEUSDT', label: 'CPUAGREE', price: 100,
    signal: { engine: 'classic', direction: 'long', conviction: 0.72, net: 0.72, threshold: 0.24, baseNet: 0.6, contributions: [{ id: 'trend', family: 'trend', direction: 1, score: 0.6, weight: 1 }] },
    control: controlAudit('classic_primary_model_aux', { driver: 'classic', engine: 'classic', agree: 'agree', riskMultiplier: 1.2, effectiveSize: null, classicNet: 0.6, classicDirection: 'long', classicConviction: 0.72, classicUsed: true }),
    yuanxi: makeYx({ key: 'CPUAGREEUSDT', direction: 'long' }),
  })
  const fallback = makeItem({
    key: 'FALLBACKUSDT', label: 'FALLBACK', price: 100,
    signal: { engine: 'classic', direction: 'short', conviction: 0.5, net: -0.5, threshold: 0.24, baseNet: -0.5, contributions: [{ id: 'trend', family: 'trend', direction: -1, score: -0.5, weight: 1 }], modelVersion: null, modelSize: null, modelNet: null },
    control: controlAudit('model_primary', { driver: 'classic', engine: 'classic', fallback: 'classic', conflict: 'none', modelValid: false, modelDirection: 'flat', modelConviction: 0, modelSigned: 0, effectiveSize: null, classicNet: -0.5, classicDirection: 'short', classicConviction: 0.5, classicUsed: true, modelUsed: false }),
    yuanxi: makeYx({ key: 'FALLBACKUSDT', valid: false }),
    forecastReason: 'low_confidence',
  })
  const classicOnly = makeItem({
    key: 'CLASSICUSDT', label: 'CLASSIC', price: 100,
    signal: { engine: 'classic', direction: 'long', conviction: 0.5, net: 0.5, threshold: 0.24, baseNet: 0.5, modelVersion: null, modelSize: null, modelNet: null, contributions: [{ id: 'trend', family: 'trend', direction: 1, score: 0.5, weight: 1 }] },
    control: controlAudit('classic_only', { driver: 'classic', engine: 'classic', modelValid: true, modelDirection: 'long', classicNet: 0.5, classicDirection: 'long', classicConviction: 0.5, classicUsed: true, modelUsed: false, effectiveSize: null }),
    yuanxi: makeYx({ key: 'CLASSICUSDT', direction: 'long' }),
  })
  const stale = makeItem({
    key: 'STALEUSDT', label: 'STALE', price: 100,
    signal: { engine: 'yuanxi', direction: 'flat', conviction: 0, net: 0, threshold: 0.24, baseNet: 0, modelVersion: null, modelSize: null, modelNet: null, contributions: [] },
    control: controlAudit('model_only', { driver: 'flat', engine: 'yuanxi', fallback: 'stale', modelValid: false, modelDirection: 'flat', modelConviction: 0, modelSigned: 0, effectiveSize: null, classicUsed: false, modelUsed: false }),
    yuanxi: makeYx({ key: 'STALEUSDT', valid: false }),
    plan: null, forecastReason: 'low_confidence',
  })

  for (const item of [agree, conflict, blend, cpuConflict, cpuAgree, fallback, classicOnly, stale]) {
    item.__forecastReason = item.__forecastReason ?? 'low_confidence'
    if (item.key === 'FALLBACKUSDT') item.__forecastReason = 'low_confidence'
    if (item.key === 'STALEUSDT') item.__forecastReason = 'low_confidence'
  }
  // forecast(reason) for stale keys is read from __forecastReason via makeSnapshot
  const snapshot = makeSnapshot({
    items: [agree, conflict, blend, cpuConflict, cpuAgree, fallback, classicOnly, stale],
    controlMode: 'model_primary_classic_aux', // response-level mode; item.control carries per-item actual mode
    configOver: { yuanxi: { control: { mode: 'model_primary_classic_aux', agreeBoost: 1.2, conflictAction: 'flat', classicVetoConviction: 0.5, auxPolicy: 'ignore', blendThreshold: 0.24 } } },
  })
  // session has one held position (CPUAGREE); place it in paper state so trace sees it.
  writePaper({ positions: {
    CPUAGREEUSDT: oldPos(START + 60_000),
    FALLBACKUSDT: makePosition({ key: 'FALLBACKUSDT', label: 'FALLBACK', side: 'short', entry: 100, qty: 0.03, openedAt: START + 60_000 }),
  }, equity: 100000 })

  const get = key => traceFor(snapshot, { symbol: key }).current

  const a = get('AGREEUSDT')
  assert.equal(a.action, 'blocked') // no position for AGREEUSDT; qualified but no execution record -> not_opened (honest)
  assert.equal(a.reasonCode, 'not_opened')
  assert.equal(a.arbitration.mode, 'model_primary_classic_aux')
  assert.equal(a.arbitration.legacy, false)
  assert.equal(a.arbitration.driver, 'model')
  assert.equal(a.arbitration.agree, 'agree')
  assert.equal(a.arbitration.riskMultiplier, 1.2)
  assert.equal(a.arbitration.effectiveSize, 0.54)
  assert.equal(a.risk.riskMultiplier, 1.2)
  assert.equal(a.risk.effectiveBias, 1.2, 'config bias 1 * 1.2')
  assert.match(a.arbitration.summary, /同向一致，加成 ×1\.20/)
  assert.equal(a.model.direction, 'long')

  const c = get('CONFLICTUSDT')
  assert.equal(c.action, 'skip')
  assert.equal(c.reasonCode, 'conflict_flat')
  assert.match(c.reason, /强反向冲突/)
  assert.equal(c.outputs.open, false)
  assert.equal(c.arbitration.driver, 'flat')
  assert.equal(c.arbitration.conflict, 'strong')
  assert.equal(c.arbitration.conflictAction, 'flat')
  assert.equal(c.arbitration.engine, 'yuanxi')
  assert.match(c.arbitration.summary, /强反向冲突 → 空仓观望/)
  assert.equal(c.risk.blockReasons.length, 0)

  const b = get('BLENDUSDT')
  assert.equal(b.action, 'skip')
  assert.equal(b.reasonCode, 'blend_below_threshold')
  assert.match(b.reason, /blend 融合分 0\.1000.*< 阈值 0\.24/)
  assert.equal(b.arbitration.mode, 'blend')
  assert.equal(b.arbitration.conflict, 'below_threshold')
  assert.equal(b.arbitration.score, 0.1)
  assert.deepEqual(b.arbitration.weights, { model: 0.5, classic: 0.5 })
  assert.equal(b.arbitration.engine, 'classic')
  assert.equal(b.arbitration.driver, 'flat')

  const cc = get('CPUCFLICTUSDT')
  assert.equal(cc.action, 'skip')
  assert.equal(cc.reasonCode, 'conflict_flat')
  assert.equal(cc.arbitration.mode, 'classic_primary_model_aux')
  assert.equal(cc.arbitration.driver, 'flat')
  assert.equal(cc.arbitration.engine, 'classic')
  assert.equal(cc.arbitration.conflict, 'strong')
  assert.match(cc.reason, /强反向冲突/)

  const ca = get('CPUAGREEUSDT')
  assert.equal(ca.action, 'hold')
  assert.equal(ca.reasonCode, 'position_open')
  assert.equal(ca.outputs.direction, 'long')
  assert.equal(ca.arbitration.mode, 'classic_primary_model_aux')
  assert.equal(ca.arbitration.driver, 'classic')
  assert.equal(ca.arbitration.agree, 'agree')
  assert.equal(ca.arbitration.riskMultiplier, 1.2)
  assert.equal(ca.risk.riskMultiplier, 1.2)
  assert.equal(ca.risk.effectiveBias, 1.2, 'held position bias from position.bias (1.2)')
  assert.match(ca.arbitration.summary, /经典驱动/)
  assert.equal(ca.model.direction, 'long', 'model aux observed even when classic executes')

  const f = get('FALLBACKUSDT')
  assert.equal(f.action, 'hold')
  assert.equal(f.outputs.direction, 'short')
  assert.equal(f.arbitration.mode, 'model_primary')
  assert.equal(f.arbitration.driver, 'classic', 'fallback classic drives')
  assert.equal(f.arbitration.engine, 'classic')
  assert.equal(f.arbitration.fallback, 'classic')
  assert.match(f.arbitration.summary, /模型无效 → 回退经典/)
  assert.equal(f.model.stale, true)
  assert.equal(f.model.staleReason, 'low_confidence')
  assert.equal(f.inputs.classic.direction, 'short')
  assert.equal(f.risk.riskMultiplier, 1, 'fallback classic has no model riskMultiplier')
  assert.equal(f.risk.effectiveBias, 1.2, 'held position bias 1.2 (fallback classic; riskMultiplier 1)')

  const o = get('CLASSICUSDT')
  assert.equal(o.action, 'blocked')
  assert.equal(o.reasonCode, 'not_opened') // classic direction qualifies, no position/event -> honest blocked
  assert.equal(o.arbitration.mode, 'classic_only')
  assert.equal(o.arbitration.driver, 'classic')
  assert.equal(o.arbitration.engine, 'classic')
  assert.equal(o.model.present, true, 'model is still observable in classic_only')
  assert.equal(o.model.direction, 'long')
  assert.equal(o.model.valid, true)
  assert.ok(o.inputs.classic)
  assert.equal(o.inputs.classic.direction, 'long')
  assert.equal(o.inputs.classic.conviction, 0.5)

  const s = get('STALEUSDT')
  assert.equal(s.action, 'skip')
  assert.equal(s.reasonCode, 'low_confidence')
  assert.match(s.reason, /模型低置信/)
  assert.equal(s.arbitration.mode, 'model_only')
  assert.equal(s.arbitration.driver, 'flat')
  assert.equal(s.arbitration.fallback, 'stale')
  assert.equal(s.model.valid, false)
  assert.equal(s.model.stale, true)
  assert.equal(s.model.probUp, null)
  assert.equal(s.model.probFlat, null)
  assert.equal(s.model.attention.available, false)
})

test('forecast states → action/reasonCode: low_confidence, expired, version_mismatch, awaiting_live, no_forecast, deploy_inactive', () => {
  resetState()
  writeSession({ opens: 0, trades: 0 })
  writePaper()
  const cases = [
    ['LOWUSDT', 'low_confidence', 'skip', 'low_confidence'],
    ['EXPUSDT', 'expired', 'skip', 'model_expired'],
    ['VERUSDT', 'version_mismatch', 'skip', 'version_mismatch'],
    ['AWAITUSDT', 'awaiting_live', 'waiting', 'awaiting_live'],
    ['NOUSDT', 'no_forecast', 'waiting', 'no_forecast'],
    ['DEPUSDT', 'deploy_inactive', 'blocked', 'model_unavailable'],
  ]
  const items = cases.map(([key, reason]) => makeItem({
    key, label: key.replace('USDT', ''), price: 100,
    signal: { engine: 'yuanxi', direction: 'flat', conviction: 0, net: 0, threshold: 0.24, baseNet: 0, modelVersion: null, modelSize: null, modelNet: null, contributions: [], engine: 'yuanxi' },
    control: controlAudit('model_only', { driver: 'flat', engine: 'yuanxi', fallback: 'stale', modelValid: false, modelDirection: 'flat', modelConviction: 0, modelSigned: 0, effectiveSize: null, classicUsed: false, modelUsed: false }),
    yuanxi: makeYx({ key, valid: false }), plan: null, fastPath: true, forecastReason: reason,
  }))
  // The snapshot helper reads __forecastReason for invalid forecasts.
  const snapshot = makeSnapshot({ items, controlMode: 'model_only', configOver: { yuanxi: { control: { mode: 'model_only' } } } })
  for (const [key, reason, action, code] of cases) {
    const tr = traceFor(snapshot, { symbol: key }).current
    assert.equal(tr.action, action, `${key}/${reason} action`)
    assert.equal(tr.reasonCode, code, `${key}/${reason} reasonCode`)
    assert.equal(tr.model.valid, false)
    assert.equal(tr.model.stale, true)
    assert.equal(tr.model.staleReason, reason)
    assert.equal(tr.inputs.classic, null, 'fastPath/missing classic: not evaluated → null (no fake classic numbers)')
    assert.equal(tr.outputs.open, false)
    assert.equal(tr.model.attention.available, false)
    if (reason === 'low_confidence') assert.match(tr.reason, /confidence 0\.12 \/ threshold 0\.20/)
    if (reason === 'expired') assert.match(tr.reason, /过期/)
    if (reason === 'version_mismatch') assert.match(tr.reason, /版本/)
    if (reason === 'awaiting_live') assert.match(tr.reason, /等待 live 预测/)
    if (reason === 'no_forecast') assert.match(tr.reason, /no_forecast/)
    if (reason === 'deploy_inactive') assert.match(tr.reason, /模型不可用/)
  }
})

test('execution states: cooldown, rejected/pending order, manual close (trades=1), stopped session, frozen/world/portfolio/data blocks', () => {
  resetState()
  writeSession({ opens: 2, trades: 1, maxTrades: 40 })
  writePaper({ positions: {}, equity: 100100 })
  const baseItem = (key, price = 100) => makeItem({
    key, label: key.replace('USDT', ''), price,
    signal: { engine: 'classic', direction: 'flat', conviction: 0, net: 0, threshold: 0.24, baseNet: 0, modelVersion: null, modelSize: null, modelNet: null, contributions: [] },
    yuanxi: null, plan: null,
  })
  // --- cooldown ---
  writeCooldown('COOLUSDT', { error: '最小手数不足 (min lot)', ttlMs: 600_000, at: NOW - 60_000 })
  writeExecution([]); writeOrders([])
  let snap = makeSnapshot({ items: [baseItem('COOLUSDT')] })
  let tr = traceFor(snap, { symbol: 'COOLUSDT' }).current
  assert.equal(tr.action, 'cooldown')
  assert.equal(tr.reasonCode, 'cooldown')
  assert.match(tr.reason, /拒单冷却中（剩余 \d+s）：最小手数不足/)
  assert.equal(tr.execution.cooldown.active, true)
  assert.equal(tr.execution.cooldown.error, '最小手数不足 (min lot)')
  assert.equal(tr.execution.cooldown.remainingMs > 0, true)
  assert.equal(tr.outputs.orderStatus, 'none')

  // --- rejected order ---
  writeState('reject-cooldowns.json', { version: 1, cooldowns: {} })
  writeOrders([{ clientOrderId: 'd01rej', key: 'REJUSDT', venue: 'okx', simulated: false, status: 'rejected', side: 'BUY', qty: 0.01, filledQty: 0, avgPrice: null, price: 100, reduceOnly: false, error: '最小手数 0.03 > 0.01', reason: 'entry', fees: { takerBps: 4, slippageBps: 0 } }])
  snap = makeSnapshot({ items: [baseItem('REJUSDT')] })
  tr = traceFor(snap, { symbol: 'REJUSDT' }).current
  assert.equal(tr.action, 'rejected')
  assert.equal(tr.reasonCode, 'order_rejected')
  assert.match(tr.reason, /最小手数 0\.03/)
  assert.equal(tr.execution.order.status, 'rejected')
  assert.equal(tr.outputs.orderStatus, 'rejected')

  // --- pending order ---
  writeOrders([{ clientOrderId: 'd01pend', key: 'PENDUSDT', venue: 'okx', simulated: false, status: 'acked', side: 'BUY', qty: 0.03, filledQty: 0, avgPrice: null, price: 100, reduceOnly: false, error: null, reason: 'entry', fees: { takerBps: 4, slippageBps: 0 } }])
  snap = makeSnapshot({ items: [baseItem('PENDUSDT')] })
  tr = traceFor(snap, { symbol: 'PENDUSDT' }).current
  assert.equal(tr.action, 'waiting')
  assert.equal(tr.reasonCode, 'order_pending')
  assert.equal(tr.outputs.orderStatus, 'pending')
  assert.equal(tr.execution.order.status, 'acked')

  // --- manual close: position gone from paper, close trade event exists, session.trades=1 ---
  writeOrders([{ clientOrderId: 'd01close', key: 'AMZNUSDT', venue: 'okx', simulated: false, status: 'filled', side: 'SELL', qty: 0.03, filledQty: 0.03, avgPrice: 260.3, price: 260.3, reduceOnly: true, feeKind: 'observed', fees: { takerBps: 4, slippageBps: 0 }, fills: [{ qty: 0.03, price: 260.3, fee: 0.031, currency: 'USDT' }], error: null, reason: 'manual-close', executionDeviationUsd: 0 }])
  writeExecution([
    { kind: 'trade', action: 'close', key: 'AMZNUSDT', label: 'AMZN', status: 'filled', side: 'long', qty: 0.03, price: 260.3, exit: 260.3, pnl: 12.5, fee: 0.03, funding: 0, reason: 'manual-close' },
    { kind: 'order', action: 'filled', key: 'AMZNUSDT', status: 'filled', clientOrderId: 'd01close', side: 'SELL', qty: 0.03, price: 260.3 },
  ])
  snap = makeSnapshot({ items: [makeItem({ key: 'AMZNUSDT', label: 'AMZN', price: 260.3, signal: { engine: 'classic', direction: 'flat', conviction: 0, net: 0, threshold: 0.24, baseNet: 0, modelVersion: null, modelSize: null, modelNet: null, contributions: [] }, yuanxi: null, plan: null })] })
  tr = traceFor(snap, { symbol: 'AMZNUSDT' }).current
  assert.equal(tr.action, 'close')
  assert.equal(tr.reasonCode, 'manual_close')
  assert.match(tr.reason, /手动平仓.*AMZN.*0\.0300.*260\.30.*已实现 12\.50 U/)
  assert.equal(tr.outputs.direction, 'flat')
  assert.equal(tr.outputs.open, false)
  assert.equal(tr.outputs.orderStatus, 'filled')
  assert.equal(tr.execution.position, null)
  assert.equal(tr.execution.lastTrade.action, 'close')
  assert.equal(tr.execution.lastTrade.pnl, 12.5)
  assert.equal(tr.execution.order.reduceOnly, true)
  assert.equal(tr.execution.order.side, 'SELL')
  assert.equal(tr.execution.order.slippageBps, 0)
  assert.equal(tr.execution.counts.trades, 1)
  assert.equal(tr.execution.counts.closedTrades, 1)
  assert.equal(tr.execution.counts.opens, 2)
  assert.equal(tr.execution.counts.positionsCount, 0)
  assert.equal(tr.updates.tradesDelta, 1)
  assert.equal(tr.updates.positionBefore, 'long')
  assert.equal(tr.updates.positionAfter, 'flat')
  assert.equal(tr.updates.equityDelta, 12.5)

  // --- session stopped: waiting/session_not_running ---
  writeSession({ status: 'stopped', opens: 2, trades: 1 })
  writeExecution([]); writeOrders([])
  snap = makeSnapshot({ items: [baseItem('WAITUSDT')] })
  tr = traceFor(snap, { symbol: 'WAITUSDT' }).current
  assert.equal(tr.action, 'waiting')
  assert.equal(tr.reasonCode, 'session_not_running')
  assert.match(tr.reason, /会话未运行（stopped）/)
  assert.equal(tr.live, false)

  // --- frozen / world block / portfolio block / data degraded ---
  writeSession({ opens: 0, trades: 0 })
  snap = makeSnapshot({ items: [baseItem('FRZUSDT')], snapshotOver: { frozen: true, frozenBy: 'risk' } })
  tr = traceFor(snap, { symbol: 'FRZUSDT' }).current
  assert.equal(tr.action, 'blocked'); assert.equal(tr.reasonCode, 'risk_frozen'); assert.match(tr.reason, /冻结（risk）/)
  assert.equal(tr.risk.frozen, true); assert.equal(tr.risk.frozenBy, 'risk')

  snap = makeSnapshot({ items: [baseItem('WBLKUSDT')] })
  snap.core.worldBlock = true
  tr = traceFor(snap, { symbol: 'WBLKUSDT' }).current
  assert.equal(tr.action, 'blocked'); assert.equal(tr.reasonCode, 'world_block'); assert.equal(tr.risk.world.block, true)

  snap = makeSnapshot({ items: [baseItem('PBLKUSDT')] })
  snap.core.portfolio.block = true
  snap.core.portfolio.reasons = ['组合总敞口 160% > 上限 150%']
  tr = traceFor(snap, { symbol: 'PBLKUSDT' }).current
  assert.equal(tr.action, 'blocked'); assert.equal(tr.reasonCode, 'portfolio_block'); assert.match(tr.reason, /组合风险：组合总敞口 160% > 上限 150%/)
  assert.equal(tr.risk.portfolio.block, true)

  snap = makeSnapshot({ items: [baseItem('DEGUSDT')] })
  snap.instruments[0].dataQuality = 'degraded'
  tr = traceFor(snap, { symbol: 'DEGUSDT' }).current
  assert.equal(tr.action, 'blocked'); assert.equal(tr.reasonCode, 'data_degraded'); assert.match(tr.reason, /行情数据降级（degraded）/)
})

test('ring: dedupe by (slot,key,version,controlMode,action), action/slot changes append, cap 300/24h, recent filter/limit, current selection, invalid symbol, empty snapshot', () => {
  resetState()
  writeSession({ status: 'running', opens: 1, trades: 0 })
  writePaper()
  writeExecution([]); writeOrders([])
  const mkItem = key => makeItem({
    key, label: key.replace('USDT', ''), price: 100,
    signal: { engine: 'classic', direction: 'flat', conviction: 0, net: 0, threshold: 0.24, baseNet: 0, modelVersion: null, modelSize: null, modelNet: null, contributions: [] },
    yuanxi: null, plan: null,
  })
  const snapshot = makeSnapshot({ items: [mkItem('AAAUSDT'), mkItem('BBBUSDT'), mkItem('CCCUSDT')] })
  // first tick: 3 entries
  let r = trace.recordDecisionTraces(snapshot, { now: NOW })
  assert.equal(r.appended, 3)
  assert.equal(r.stored, 3)
  let rows = trace.readRingEntries()
  assert.equal(rows.length, 3)
  assert.equal(new Set(rows.map(x => x.id)).size, 3)
  // same slot/profile/key/version/controlMode/action again → dedupe, 0 appended
  r = trace.recordDecisionTraces(snapshot, { now: NOW + 1000 })
  assert.equal(r.appended, 0)
  assert.equal(trace.readRingEntries().length, 3)
  // action changes for all (session stops → waiting) same slot → new ids appended
  writeSession({ status: 'stopped', opens: 1, trades: 0 })
  r = trace.recordDecisionTraces(snapshot, { now: NOW + 2000 })
  assert.equal(r.appended, 3)
  assert.equal(trace.readRingEntries().length, 6)
  // same new action again → dedupe
  r = trace.recordDecisionTraces(snapshot, { now: NOW + 3000 })
  assert.equal(r.appended, 0)
  // API view: recent filtered, limit, symbols, limits, retention
  writeSession({ status: 'running', opens: 1, trades: 0 })
  const view = trace.traceView({ snapshot, now: NOW + 4000, symbol: 'BBBUSDT', limit: 2 })
  assert.equal(view.ok, true)
  assert.equal(view.selected, 'BBBUSDT')
  assert.equal(view.current.key, 'BBBUSDT')
  assert.equal(view.symbols.length, 3)
  assert.equal(view.recent.every(x => x.key === 'BBBUSDT'), true)
  assert.equal(view.recent.length, 2, 'limit applies to recent')
  assert.equal(view.recent[0].key, 'BBBUSDT')
  assert.equal(view.recent[0].action, 'waiting', 'newest ring first')
  assert.equal(view.limits.returned, 2)
  assert.equal(view.limits.symbols, 3)
  assert.equal(view.limits.current, 1)
  assert.equal(view.limits.ringMax, 300)
  assert.equal(view.retention.stored, 6)
  assert.equal(view.retention.ringPath, 'yuanxi/decision-traces.jsonl')
  assert.equal(view.retention.managedBy, 'trace-ring')
  // current selection prefers open position, else non-flat, else first
  writePaper({ positions: { CCCUSDT: makePosition({ key: 'CCCUSDT', label: 'CCC', side: 'long', entry: 100, openedAt: START + 60_000 }) }, equity: 100000 })
  const openView = trace.traceView({ snapshot, now: NOW + 5000 })
  assert.equal(openView.selected, 'CCCUSDT')
  assert.equal(openView.current.action, 'hold')
  assert.equal(openView.current.execution.position.side, 'long')
  // invalid symbol → ok true, current null, recent empty for it
  const bad = trace.traceView({ snapshot, now: NOW + 6000, symbol: 'NOPEUSDT' })
  assert.equal(bad.ok, true)
  assert.equal(bad.selected, 'NOPEUSDT')
  assert.equal(bad.current, null)
  assert.equal(bad.recent.length, 0)
  assert.match(bad.message, /没有 NOPEUSDT/)
  // limit clamps
  assert.equal(trace.traceView({ snapshot, now: NOW + 7000, limit: 9999 }).limits.limit, 200)
  assert.equal(trace.traceView({ snapshot, now: NOW + 7000, limit: 0 }).limits.limit, 50)

  // cap 300: append unique slots for one symbol (ring only keeps newest 300)
  resetState()
  writeSession({ status: 'running', opens: 0, trades: 0 })
  writePaper()
  const one = makeSnapshot({ items: [makeItem({
    key: 'AAAUSDT', label: 'AAA', price: 100,
    signal: { engine: 'yuanxi', direction: 'flat', conviction: 0, net: 0, threshold: 0.24, baseNet: 0, modelVersion: null, modelSize: null, modelNet: null, contributions: [] },
    control: controlAudit('model_only', { driver: 'flat', engine: 'yuanxi', fallback: 'stale', modelValid: false, modelDirection: 'flat', modelConviction: 0, modelSigned: 0, effectiveSize: null, classicUsed: false, modelUsed: false }),
    yuanxi: makeYx({ key: 'AAAUSDT', valid: false }), plan: null, fastPath: true, forecastReason: 'low_confidence',
  })] })
  for (let i = 0; i < 305; i++) {
    one.yuanxi.status.macro.slot = SLOT + i * 60_000
    one.yuanxi.status.forecasts[0].entryMs = SLOT + i * 60_000
    trace.recordDecisionTraces(one, { now: NOW + i * 1000 })
  }
  rows = trace.readRingEntries()
  assert.equal(rows.length, 300, 'ring hard cap 300')
  assert.equal(trace.readRing({ now: NOW + 305_000 }).length, 300)
  assert.equal(rows.slice(-1)[0].ts, NOW + 304_000, 'newest retained')
  assert.equal(rows[0].ts, NOW + 5_000, 'oldest beyond cap trimmed')
  // 24h age: readRing drops old rows without mutating the file
  assert.equal(trace.readRing({ now: NOW + 25 * 3600_000 }).length, 0)
  assert.equal(rows.length, 300)

  // empty snapshot: structured empty state
  const empty = trace.traceView({ snapshot: null, now: NOW })
  assert.equal(empty.ok, true)
  assert.equal(empty.empty, true)
  assert.equal(empty.current, null)
  assert.deepEqual(empty.symbols, [])
  assert.equal(empty.schema, 'd01.yuanxi.decision-trace.v1')
  assert.equal(empty.attribution.kind, 'auditable_io_chain_not_llm_cot')
  assert.equal(empty.model.attention.available, false)
})

test('trace ring is written only by recordDecisionTraces (tick hook) and index route exists read-only; no client changes implied', () => {
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  const engine = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
  assert.match(index, /endpoint\('yuanxi\/decision-trace', async url => \{[\s\S]{0,900}traceView\(\{/)
  assert.match(index, /symbol: url\.searchParams\.get\('symbol'\) \?\? url\.searchParams\.get\('key'\)/)
  assert.match(index, /limit: url\.searchParams\.get\('limit'\)/)
  assert.match(engine, /recordDecisionTraces\(lastSnapshot\)/)
  assert.match(engine, /if \(tick\) \{[\s\S]{0,120}recordDecisionTraces/)
  // trace reads must not write ring; only recordDecisionTraces does.
  const traceSrc = readFileSync(new URL('../packages/d01-quant/quant/yuanxi/trace.js', import.meta.url), 'utf8')
  assert.match(traceSrc, /export function traceView/)
  assert.equal((traceSrc.match(/writeRingEntries\(/g) ?? []).length, 2, 'one definition + one call in recordDecisionTraces')
})
