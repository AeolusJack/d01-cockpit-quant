/**
 * Pure compatibility rules for YUANSHI primary mode:
 * - the model owns direction/size for covered symbols;
 * - the LLM cannot nudge/flip a model signal (veto still works);
 * - uncovered symbols and advisory mode keep the classic combiner;
 * - target=0 / stale / veto / never-seen update policies match the paper layer.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { composeEntryDecision, yuanxiInstrumentInfo, modelUpdatePolicy } = await import('../packages/d01-quant/quant/yuanxi/decision.js')

const ENTRY = 1_800_000_000_000
const forecast = {
  schema: 'yuanshi.forecast.v1',
  prediction_id: 'pred_test',
  model_version: 'ys-test',
  entry_ms: ENTRY,
  anchor_ms: ENTRY - 2 * 3600000,
  exit_ms: ENTRY + 8 * 3600000,
  made_at: ENTRY - 10 * 60000,
  late: false,
  venue: 'binance',
  symbol: 'BTC',
  direction: 'long',
  net: 0.005,
  up: 0.04,
  down: 0.02,
  size: 0.4,
  strength: 0.66,
  features: 43,
  features_digest: 'digest',
  warnings: [],
}

function signal(overrides = {}) {
  return {
    forecast,
    direction: 'long',
    conviction: 0.75,
    net: 0.75,
    size: 0.4,
    modelNet: 0.005,
    modelVersion: 'ys-test',
    predictionId: 'pred_test',
    entryMs: ENTRY,
    validUntilMs: ENTRY + 8 * 3600000,
    late: false,
    ...overrides,
  }
}

function yx({ mode = 'primary', covered = ['BTCUSDT'], signals = [['BTCUSDT', signal()]], stalePolicy = 'flatten' } = {}) {
  return { enabled: true, mode, covered: new Set(covered), signals: new Map(signals), status: { stalePolicy } }
}

const combined = {
  net: -0.9,
  direction: 'short',
  conviction: 0.9,
  contributions: [{ id: 'trend', score: -0.9 }],
  weightedTotal: -0.9,
  weightTotal: 1,
  affinity: {},
}
const def = { key: 'BTCUSDT', market: 'crypto' }
const features = { price: 100, atr: 2 }
const marketSession = { netMult: 1, thresholdMult: 1 }
const tuning = { targetMultiple: 2.1, stopMultiple: 1.35 }

test('primary mode overrides the classic direction and ignores LLM per-symbol nudge', () => {
  const decision = composeEntryDecision({
    def,
    combined,
    threshold: 0.24,
    overlay: { adjust: { BTCUSDT: -0.8 } },
    marketSession,
    yx: yx(),
    features,
    planTuning: tuning,
  })
  assert.equal(decision.primary, true)
  assert.equal(decision.engine, 'yuanxi')
  assert.equal(decision.direction, 'long')
  assert.equal(decision.net, 0.75)
  assert.equal(decision.conviction, 0.75)
  assert.equal(decision.llmAdjust, null)
  assert.equal(decision.llmAdjustIgnored, -0.8)
  // Model geometry: long stop from predicted downside, targets from predicted upside.
  assert.equal(decision.plan.entry, 100)
  assert.equal(decision.plan.stop, 98)
  assert.ok(decision.plan.target1 > 100)
  assert.equal(decision.shaped.baseNet, -0.9, 'classic view stays available for audit')
  assert.equal(decision.shaped.contributions[0].id, 'yuanshi')
  assert.equal(decision.shaped.contributions[0].primary, true)
})

test('LLM veto blocks a primary entry without creating an exit instruction', () => {
  const decision = composeEntryDecision({
    def,
    combined,
    threshold: 0.24,
    overlay: { veto: ['BTCUSDT'] },
    marketSession,
    yx: yx(),
    features,
    planTuning: tuning,
  })
  assert.equal(decision.primary, false)
  assert.equal(decision.engine, 'yuanxi')
  assert.equal(decision.direction, 'flat')
  assert.equal(decision.net, 0)
  assert.equal(decision.plan, null)
  assert.equal(decision.llmAdjustIgnored, null)
})

test('advisory mode leaves the classic combiner and LLM nudge untouched', () => {
  const decision = composeEntryDecision({
    def,
    combined,
    threshold: 0.24,
    overlay: { adjust: { BTCUSDT: 0.9 } },
    marketSession,
    yx: yx({ mode: 'advisory' }),
    features,
    planTuning: tuning,
  })
  assert.equal(decision.primary, false)
  assert.equal(decision.engine, 'classic')
  assert.equal(decision.direction, 'flat')
  assert.equal(decision.net, 0)
  assert.equal(decision.conviction, 0)
  assert.ok(decision.plan === null)
  assert.equal(decision.llmAdjust, 0.9)
})

test('an uncovered symbol keeps the classic path even in primary mode', () => {
  const decision = composeEntryDecision({
    def: { key: 'ETHUSDT', market: 'crypto' },
    combined: { ...combined, net: -0.8, direction: 'short' },
    threshold: 0.24,
    overlay: null,
    marketSession,
    yx: yx(),
    features,
    planTuning: tuning,
  })
  assert.equal(decision.yxCovered, false)
  assert.equal(decision.engine, 'classic')
  assert.equal(decision.direction, 'short')
  assert.ok(decision.plan?.stop > 100, 'short stop above entry')
})

test('a valid flat forecast is still a valid model signal', () => {
  const flat = signal({ direction: 'flat', conviction: 0, net: 0, size: 0, modelNet: 0 })
  const decision = composeEntryDecision({
    def,
    combined,
    threshold: 0.24,
    overlay: null,
    marketSession,
    yx: yx({ signals: [['BTCUSDT', flat]] }),
    features,
    planTuning: tuning,
  })
  assert.equal(decision.primary, true)
  assert.equal(decision.engine, 'yuanxi')
  assert.equal(decision.direction, 'flat')
  assert.equal(decision.plan, null)
  assert.equal(decision.conviction, 0)
})

test('instrument metadata marks coverage and invalidity without inventing a direction', () => {
  const info = yuanxiInstrumentInfo({ yx: yx(), yxCovered: true, yxSignal: null, yxValid: false, yxPrimary: true })
  assert.equal(info.covered, true)
  assert.equal(info.valid, false)
  assert.equal(info.direction, null)
  assert.equal(info.reason, 'no_valid_forecast')
  assert.equal(yuanxiInstrumentInfo({ yxCovered: false }), null)
})

test('model update policy: flat target closes, never reverses; veto keeps position', () => {
  const info = { valid: true, direction: 'flat' }
  const signal = { engine: 'yuanxi', vetoed: false }
  assert.deepEqual(
    modelUpdatePolicy({ info, signal, direction: null, hasPosition: true, neverSeen: false, stalePolicy: 'flatten' }),
    { direction: null, closeOnly: true, closeReason: 'model-flat' },
  )
  assert.equal(modelUpdatePolicy({ info, signal, direction: null, hasPosition: false }).closeOnly, false)
  assert.equal(modelUpdatePolicy({ info: { valid: true, direction: 'long' }, signal: { engine: 'yuanxi', vetoed: true }, direction: null, hasPosition: true }).closeOnly, false)
  assert.equal(modelUpdatePolicy({ info: { valid: true, direction: 'long' }, signal: { engine: 'yuanxi', vetoed: false }, direction: 'short', hasPosition: true }).direction, 'short')
  assert.equal(modelUpdatePolicy({ info: { valid: true, direction: 'long' }, signal: { engine: 'yuanxi', vetoed: false }, direction: 'long', hasPosition: true }).direction, 'long')
})

test('model update policy: stale flatten/hold/never-seen grace and frozen semantics', () => {
  const staleInfo = { valid: false, direction: null }
  const signal = { engine: 'yuanxi', vetoed: false }
  assert.equal(
    modelUpdatePolicy({ info: staleInfo, signal, direction: null, hasPosition: true, neverSeen: false, stalePolicy: 'flatten' }).closeOnly,
    true,
  )
  assert.equal(
    modelUpdatePolicy({ info: staleInfo, signal, direction: null, hasPosition: true, neverSeen: false, stalePolicy: 'hold' }).closeOnly,
    false,
  )
  assert.equal(
    modelUpdatePolicy({ info: staleInfo, signal, direction: null, hasPosition: true, neverSeen: true, stalePolicy: 'flatten' }).closeOnly,
    false,
    'onboarding before the first forecast must not liquidate an existing position',
  )
  // A frozen run blocks new entries, but a target=0 / stale flatten is still an exit.
  const frozen = modelUpdatePolicy({ info: { valid: true, direction: 'flat' }, signal, direction: null, hasPosition: true, frozen: true })
  assert.equal(frozen.direction, null)
  assert.equal(frozen.closeOnly, true)
  assert.equal(modelUpdatePolicy({ info: { valid: true, direction: 'long' }, signal, direction: 'long', hasPosition: false, frozen: true }).direction, null)
})
