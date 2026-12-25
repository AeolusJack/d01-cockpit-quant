/**
 * "Classic strategies × quant model" control modes — pure matrix + config.
 *
 * No network, temp D01_STATE_DIR only for the config save/clamp cases. Legacy
 * (no control mode) is covered by yuanxi-decision.test.mjs and must stay
 * untouched; this file only exercises the new arbitration paths.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-control-modes-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* best effort */ } })

const arbitration = await import('../packages/d01-quant/quant/yuanxi/arbitration.js')
const { resolveControlConfig, toStoredControlConfig, controlNeedsClassic, controlEntryThreshold, controlModelExecutes } = arbitration
const { composeEntryDecision, yuanxiInstrumentInfo, modelUpdatePolicy } = await import('../packages/d01-quant/quant/yuanxi/decision.js')
const config = await import('../packages/d01-quant/quant/config.js')
const provider = await import('../packages/d01-quant/quant/yuanxi/provider.js')

const ENTRY = 1_800_000_000_000
const DEF = { key: 'BTCUSDT', market: 'crypto', label: 'BTC' }
const OTHER = { key: 'ETHUSDT', market: 'crypto', label: 'ETH' }
const FEATURES = { price: 100, atr: 2 }
const SESSION = { netMult: 1, thresholdMult: 1, riskMult: 1 }
const TUNING = { targetMultiple: 2.1, stopMultiple: 1.35 }
const THRESHOLD = 0.24

const ctl = (mode, over = {}) => resolveControlConfig({ control: { mode, ...over } })

/** Macro-like model signal: long/short (conviction .6, size .45, confidence .25 -> modelNet ±.5), or flat. */
function modelSignal(direction = 'long', over = {}) {
  const sign = direction === 'long' ? 1 : direction === 'short' ? -1 : 0
  return {
    forecast: { schema: 'yuanshi.forecast.v1', direction, up: direction === 'short' ? 0.3 : 0.7, down: direction === 'short' ? 0.7 : 0.3, model_version: 'ys-test', prediction_id: 'pred_test' },
    direction,
    conviction: sign ? 0.6 : 0,
    net: sign ? sign * 0.6 : 0,
    size: sign ? sign * 0.45 : 0,
    modelNet: sign * 0.5,
    modelVersion: 'ys-test',
    predictionId: 'pred_test',
    entryMs: ENTRY,
    validUntilMs: ENTRY + 8 * 3600000,
    late: false,
    confidence: 0.25,
    ...over,
  }
}

const combinedWith = (net, extra = {}) => ({
  net,
  direction: net > 0 ? 'long' : net < 0 ? 'short' : 'flat',
  conviction: Math.abs(net),
  contributions: [{ id: 'trend', family: 'trend', direction: Math.sign(net) || 0, score: net, weight: 1, strength: Math.abs(net) }],
  weightedTotal: net,
  weightTotal: 1,
  affinity: {},
  ...extra,
})

const yxWith = ({ covered = ['BTCUSDT'], signals = [['BTCUSDT', modelSignal('long')]], stalePolicy = 'flatten' } = {}) => ({
  enabled: true,
  mode: 'primary',
  engine: 'macro',
  covered: new Set(covered),
  signals: new Map(signals),
  staleKeys: [],
  neverSeen: new Set(),
  status: { engine: 'macro', stalePolicy },
})

/** Compose one control-mode decision. `model=null` => covered but no valid signal (lowConf/stale). */
function decide({ mode, controlOver = {}, model = 'long', modelOver = {}, covered = true, classicNet = 0, def = DEF, yx = null, overlay = null, threshold = THRESHOLD } = {}) {
  const c = ctl(mode, controlOver)
  const y = yx ?? yxWith({
    covered: covered ? [def.key] : [],
    signals: covered && model != null ? [[def.key, modelSignal(model, modelOver)]] : [],
  })
  return composeEntryDecision({
    def,
    combined: combinedWith(classicNet),
    threshold,
    overlay,
    marketSession: SESSION,
    yx: y,
    features: FEATURES,
    planTuning: TUNING,
    control: c,
  })
}

const policyFor = (decision, yx, { hasPosition = false, neverSeen = false, stalePolicy = 'flatten', directionOverride = undefined } = {}) => {
  const info = yuanxiInstrumentInfo({
    yx, yxCovered: decision.yxCovered, yxSignal: decision.yxSignal, yxValid: decision.yxValid, yxPrimary: decision.yxPrimary, control: decision.control,
  })
  const rawDir = decision.direction
  const direction = directionOverride !== undefined ? directionOverride : (rawDir === 'long' || rawDir === 'short' ? rawDir : null)
  return modelUpdatePolicy({ info, signal: decision, direction, hasPosition, neverSeen, stalePolicy })
}
const yxFor = ({ covered = true, model = 'long', def = DEF } = {}) => yxWith({ covered: covered ? [def.key] : [], signals: covered && model != null ? [[def.key, modelSignal(model)]] : [] })

// ---------------------------------------------------------------------------
// Config: normalize / clamp / invalid / legacy
// ---------------------------------------------------------------------------
test('resolveControlConfig: absent/invalid => legacy (mode:null); flat controlMode & control object; clamps + enums; stored mode "" clears', () => {
  const legacy = resolveControlConfig({})
  assert.equal(legacy.mode, null)
  assert.deepEqual(legacy, { ...arbitration.CONTROL_DEFAULTS })
  assert.equal(resolveControlConfig({ mode: 'primary' }).mode, null, 'old mode=primary is not a control mode')
  assert.equal(resolveControlConfig({ control: { mode: 'bogus' } }).mode, null)
  assert.equal(resolveControlConfig({ controlMode: 'bogus' }).mode, null)
  assert.equal(resolveControlConfig({ controlMode: 'MODEL_ONLY' }).mode, 'model_only', 'case-insensitive flat alias')
  assert.equal(resolveControlConfig({ control: 'blend' }).mode, 'blend', 'string control alias')
  assert.equal(resolveControlConfig({ control: { mode: 'shadow_classic' } }).mode, 'shadow_classic')
  assert.equal(resolveControlConfig({ yuanxi: { controlMode: 'blend' } }).mode, 'blend', 'accepts full config')

  const clamped = resolveControlConfig({ control: {
    mode: 'blend', modelWeight: 9, classicWeight: -3, agreeBoost: 9, conflictSize: 0, classicVetoConviction: 5,
    modelVetoConfidence: -1, blendThreshold: 99, conflictAction: 'nonsense', modelPrimaryFallback: 'x', auxPolicy: 'x',
    uncoveredPolicy: 'x', modelLeadOnClassicFlat: '1',
  } })
  assert.equal(clamped.modelWeight, 1)
  assert.equal(clamped.classicWeight, 0)
  assert.equal(clamped.agreeBoost, 1.5)
  assert.equal(clamped.conflictSize, 0.05)
  assert.equal(clamped.classicVetoConviction, 1)
  assert.equal(clamped.modelVetoConfidence, 0)
  assert.equal(clamped.blendThreshold, 1)
  assert.equal(clamped.conflictAction, 'flat')
  assert.equal(clamped.modelPrimaryFallback, 'classic')
  assert.equal(clamped.auxPolicy, 'ignore')
  assert.equal(clamped.uncoveredPolicy, 'classic')
  assert.equal(clamped.modelLeadOnClassicFlat, true)

  const low = resolveControlConfig({ control: { mode: 'model_primary_classic_aux', agreeBoost: 0.2 } })
  assert.equal(low.agreeBoost, 1.0, 'agreeBoost floor 1.0')
  assert.equal(resolveControlConfig({ control: { mode: 'blend', modelWeight: 0.3, classicWeight: 0.7 } }).modelWeight, 0.3)
  // conflictAction 'veto' is accepted as an alias of 'flat'
  assert.equal(resolveControlConfig({ control: { mode: 'classic_primary_model_aux', conflictAction: 'veto' } }).conflictAction, 'flat')

  // storage: legacy mode is '' so deepMerge can clear a previous value; re-resolve -> null
  assert.equal(toStoredControlConfig({ control: { mode: 'blend' } }).mode, 'blend')
  assert.equal(toStoredControlConfig({ control: { mode: '' } }).mode, '')
  assert.equal(toStoredControlConfig({ control: { mode: null } }).mode, '')
  assert.equal(resolveControlConfig({ control: { mode: '' } }).mode, null)
})

test('controlNeedsClassic / controlEntryThreshold / controlModelExecutes matrix', () => {
  const valid = { hasModelSignal: true }
  const stale = { hasModelSignal: false }
  for (const mode of ['classic_only', 'classic_primary_model_aux', 'blend', 'shadow_model']) {
    assert.equal(controlNeedsClassic(ctl(mode), valid), true, `${mode} needs classic`)
    assert.equal(controlModelExecutes(ctl(mode)), false, `${mode} is not model-executing`)
  }
  // model_primary_classic_aux needs classic (for the aux) AND is model-executing.
  assert.equal(controlNeedsClassic(ctl('model_primary_classic_aux'), valid), true)
  assert.equal(controlModelExecutes(ctl('model_primary_classic_aux')), true)
  for (const mode of ['model_only', 'shadow_classic']) {
    assert.equal(controlNeedsClassic(ctl(mode), valid), false, `${mode} no classic`)
    assert.equal(controlNeedsClassic(ctl(mode), stale), false, `${mode} stale still no classic`)
    assert.equal(controlModelExecutes(ctl(mode)), true)
  }
  assert.equal(controlNeedsClassic(ctl('model_primary'), valid), false, 'model_primary+fallback classic: valid model -> fast ok')
  assert.equal(controlNeedsClassic(ctl('model_primary'), stale), true, 'model_primary+fallback classic: stale -> needs classic')
  assert.equal(controlNeedsClassic(ctl('model_primary', { modelPrimaryFallback: 'flat' }), stale), false)
  assert.equal(controlModelExecutes(ctl('model_primary')), true)
  assert.equal(controlNeedsClassic(null), null, 'legacy has no control answer')
  assert.equal(controlEntryThreshold(null, 0.31), 0.31, 'legacy threshold untouched')
  assert.equal(controlEntryThreshold(ctl('blend', { blendThreshold: null }), 0.31), 0.24, 'blend default threshold 0.24')
  assert.equal(controlEntryThreshold(ctl('blend', { blendThreshold: 0.15 }), 0.31), 0.15)
  assert.equal(controlEntryThreshold(ctl('model_only'), 0.31), 0.24)
  assert.equal(controlEntryThreshold(ctl('model_primary'), 0.31), 0.24)
  assert.equal(controlEntryThreshold(ctl('classic_primary_model_aux'), 0.31), 0.31, 'classic-primary keeps classic threshold')
  assert.equal(controlEntryThreshold(ctl('classic_only'), 0.31), 0.31)
})

test('config save path clamps/scales and legacy clears; provider resolve exposes control; publicConfig shows it', () => {
  config.resetConfig()
  config.saveConfig({ yuanxi: { control: { mode: 'blend', modelWeight: 5, classicWeight: -2, agreeBoost: 9, conflictAction: 'bogus', blendThreshold: 9, modelLeadOnClassicFlat: '1' } } })
  let saved = config.loadConfig()
  assert.equal(saved.yuanxi.control.mode, 'blend')
  assert.equal(saved.yuanxi.control.modelWeight, 1)
  assert.equal(saved.yuanxi.control.classicWeight, 0)
  assert.equal(saved.yuanxi.control.agreeBoost, 1.5)
  assert.equal(saved.yuanxi.control.conflictAction, 'flat')
  assert.equal(saved.yuanxi.control.blendThreshold, 1)
  assert.equal(saved.yuanxi.control.modelLeadOnClassicFlat, true)
  assert.equal(config.publicConfig().yuanxi.control.mode, 'blend', 'publicConfig exposes control')
  const resolved = provider.resolveYuanxiConfig(saved)
  assert.equal(resolved.control.mode, 'blend')
  assert.equal(resolved.control.modelWeight, 1)

  // flat legacy alias + old mode=advisory: control mode is the arbitration switch; old mode stays for legacy paths
  const flat = provider.resolveYuanxiConfig({ yuanxi: { enabled: true, mode: 'advisory', controlMode: 'classic_primary_model_aux' } })
  assert.equal(flat.mode, 'advisory')
  assert.equal(flat.control.mode, 'classic_primary_model_aux')
  assert.equal(flat.autoFallback, false, 'control mode disables the legacy provider-level autoFallback handover')
  assert.equal(provider.resolveYuanxiConfig({ yuanxi: { enabled: true, mode: 'primary' } }).control.mode, null)
  assert.equal(provider.resolveYuanxiConfig({ yuanxi: { enabled: true, mode: 'primary' } }).autoFallback, true, 'legacy autoFallback default untouched')

  // clearing: store mode:'' -> resolve gives null; no control fields leak into behavior
  config.saveConfig({ yuanxi: { control: { mode: '' } } })
  saved = config.loadConfig()
  assert.equal(saved.yuanxi.control.mode, '')
  assert.equal(provider.resolveYuanxiConfig(saved).control.mode, null)

  // config.saveConfig direct call with nested object also clamps (not only the HTTP routes)
  config.saveConfig({ yuanxi: { control: { mode: 'model_primary_classic_aux', agreeBoost: 99, conflictSize: 99, classicVetoConviction: -5 } } })
  saved = config.loadConfig()
  assert.equal(saved.yuanxi.control.mode, 'model_primary_classic_aux')
  assert.equal(saved.yuanxi.control.agreeBoost, 1.5)
  assert.equal(saved.yuanxi.control.conflictSize, 1)
  assert.equal(saved.yuanxi.control.classicVetoConviction, 0)

  // Partial update on a flat-alias config must keep the mode (UI/API editing
  // one field, e.g. agreeBoost, must not silently turn control off).
  config.resetConfig()
  config.saveConfig({ yuanxi: { controlMode: 'blend' } })
  assert.equal(resolveControlConfig(config.loadConfig().yuanxi).mode, 'blend')
  config.saveConfig({ yuanxi: { control: { agreeBoost: 1.2 } } })
  saved = config.loadConfig()
  assert.equal(resolveControlConfig(saved.yuanxi).mode, 'blend', 'flat controlMode survives a partial control-object patch')
  assert.equal(saved.yuanxi.control.agreeBoost, 1.2)
  config.saveConfig({ yuanxi: { controlMode: 'model_primary_classic_aux' } })
  assert.equal(resolveControlConfig(config.loadConfig().yuanxi).mode, 'model_primary_classic_aux')

  // activation-dev rollback restore shape: controlMode:'' + nested control.mode
  // (our saveConfig folds flat mode to '', so a snapshot's flat is '' while the
  // previous mode lives in control.mode). Restoring must keep the nested mode.
  config.resetConfig()
  config.saveConfig({ yuanxi: { control: { mode: 'model_primary', uncoveredPolicy: 'flat', modelPrimaryFallback: 'flat' } } })
  const snap = config.loadConfig()
  assert.equal(snap.yuanxi.controlMode, '', 'flat alias folded to "" on save')
  assert.equal(resolveControlConfig(snap.yuanxi).mode, 'model_primary')
  config.saveConfig({ yuanxi: { controlMode: '', control: { ...snap.yuanxi.control } } })
  const restored = resolveControlConfig(config.loadConfig().yuanxi)
  assert.equal(restored.mode, 'model_primary', 'rollback restore with flat "" + nested mode keeps the previous mode')
  assert.equal(restored.uncoveredPolicy, 'flat')
  assert.equal(restored.modelPrimaryFallback, 'flat')
  // A bare controlMode:'' (UI legacy / legacy rollback) still clears control.
  config.saveConfig({ yuanxi: { controlMode: '' } })
  assert.equal(resolveControlConfig(config.loadConfig().yuanxi).mode, null, 'bare flat "" clears to legacy')
  // Legacy rollback restore: control:'' also clears.
  config.saveConfig({ yuanxi: { control: { mode: 'blend' } } })
  config.saveConfig({ yuanxi: { controlMode: '', control: '' } })
  assert.equal(resolveControlConfig(config.loadConfig().yuanxi).mode, null, 'restore with control:"" + controlMode:"" clears to legacy')
  config.resetConfig()
})

test('control mode + autoFallback=true with zero signals: covered stays (model_only -> flat/stalePolicy), not the legacy all-classic handover; legacy config still hands over', async () => {
  const defs = [
    { key: 'BTCUSDT', symbol: 'BTCUSDT', label: 'BTC', market: 'crypto', kind: 'perp' },
    { key: 'ETHUSDT', symbol: 'ETHUSDT', label: 'ETH', market: 'crypto', kind: 'perp' },
    { key: 'SOLUSDT', symbol: 'SOLUSDT', label: 'SOL', market: 'crypto', kind: 'perp' },
    { key: 'BNBUSDT', symbol: 'BNBUSDT', label: 'BNB', market: 'crypto', kind: 'perp' },
  ]
  const base = { enabled: true, engine: 'macro', mode: 'primary', autoFallback: true, fallbackEngine: 'rules', timeframe: '12h', horizonBars: 1 }
  const controlled = await provider.prepareYuanxi({ config: { yuanxi: { ...base, controlMode: 'model_only' } }, defs, now: Date.now() })
  assert.equal(controlled.enabled, true, 'control mode keeps the bridge in charge with zero signals')
  assert.equal(controlled.covered.size, 4, 'covered targets stay visible to arbitration')
  assert.equal(controlled.signals.size, 0)
  assert.equal(controlled.fallback.active, false)
  assert.equal(controlled.fallback.wouldFallback, true)
  // With a valid model signal the legacy autoFallback is also inactive.
  const legacy = await provider.prepareYuanxi({ config: { yuanxi: base }, defs, now: Date.now() })
  assert.equal(legacy.enabled, false, 'legacy no-control: autoFallback=true hands all covered back to classic/rules (old behaviour)')
  assert.equal(legacy.covered.size, 0)
  assert.equal(legacy.fallback.active, true)
})

// ---------------------------------------------------------------------------
// classic_only / shadow_model
// ---------------------------------------------------------------------------
test('classic_only: covered model is observation only; classic direction/plan/LLM adjust; 172 covered all classic; stale model does not block', () => {
  const yx = yxFor()
  const d = decide({ mode: 'classic_only', model: 'long', classicNet: -0.9, overlay: { adjust: { BTCUSDT: 0.05 } } })
  assert.equal(d.engine, 'classic')
  assert.equal(d.direction, 'short')
  assert.equal(d.yxCovered, true)
  assert.equal(d.yxValid, true, 'model info still observable')
  assert.equal(d.control.mode, 'classic_only')
  assert.equal(d.control.driver, 'classic')
  assert.equal(d.control.modelUsed, false)
  assert.equal(d.shaped.contributions.some(row => row.id === 'yuanshi'), false, 'model row is not in classic contributions')
  assert.equal(d.plan.direction, 'short')
  assert.ok(d.plan.stop > 100, 'classic ATR plan (short stop above entry)')
  assert.equal(d.plan.stop, Number((100 + 2 * 1.35).toFixed(6)), 'classic planFor geometry, not model forecast')
  assert.equal(d.llmAdjust, 0.05, 'LLM per-symbol adjust still applies to classic')
  assert.equal(decisionPolicy(d, yx), true)
  // Model stale / absent does not affect classic-only.
  const stale = decide({ mode: 'classic_only', model: null, classicNet: -0.9 })
  assert.equal(stale.engine, 'classic')
  assert.equal(stale.direction, 'short')
  assert.equal(stale.yxValid, false)
  const stalePolicy = policyFor(stale, yxFor({ model: null }), { hasPosition: true })
  assert.equal(stalePolicy.direction, 'short', 'classic direction still flows through modelUpdatePolicy')
  assert.equal(stalePolicy.closeOnly, false)

  // 172 covered symbols: every one is classic, no model row/driver.
  const keys = Array.from({ length: 172 }, (_, i) => `S${String(i).padStart(3, '0')}USDT`)
  const covered = new Set(keys)
  const signals = new Map(keys.map(key => [key, modelSignal('long')]))
  const yx172 = { enabled: true, mode: 'primary', engine: 'macro', covered, signals, staleKeys: [], neverSeen: new Set(), status: { engine: 'macro' } }
  let classic = 0
  for (const key of keys) {
    const d172 = decide({ mode: 'classic_only', yx: yx172, def: { key, market: 'crypto' }, classicNet: -0.5 })
    if (d172.engine === 'classic' && d172.direction === 'short' && d172.control.driver === 'classic') classic += 1
  }
  assert.equal(classic, 172, 'classic_only: all 172 covered -> classic')
})
function decisionPolicy(d, yx) {
  return policyFor(d, yx).direction === (d.direction === 'long' || d.direction === 'short' ? d.direction : null)
}

test('shadow_model: classic executes; model only recorded in control audit (no model row, no model effect)', () => {
  const d = decide({ mode: 'shadow_model', model: 'long', classicNet: -0.9 })
  assert.equal(d.engine, 'classic')
  assert.equal(d.direction, 'short')
  assert.equal(d.control.mode, 'shadow_model')
  assert.equal(d.control.driver, 'classic')
  assert.equal(d.control.modelUsed, false)
  assert.equal(d.control.modelValid, true)
  assert.equal(d.control.modelDirection, 'long')
  assert.equal(d.shaped.contributions.some(row => row.id === 'yuanshi'), false)
  assert.equal(d.plan.stop, Number((100 + 2 * 1.35).toFixed(6)))
  // model stale -> classic unchanged
  const stale = decide({ mode: 'shadow_model', model: null, classicNet: -0.9 })
  assert.equal(stale.engine, 'classic')
  assert.equal(stale.direction, 'short')
})

// ---------------------------------------------------------------------------
// model_only
// ---------------------------------------------------------------------------
test('model_only: covered uses model direction/plan when valid; stale -> flat + stalePolicy; non-covered classic by default / flat by uncoveredPolicy', () => {
  const yx = yxFor()
  const d = decide({ mode: 'model_only', model: 'long', classicNet: -0.9 })
  assert.equal(d.engine, 'yuanxi')
  assert.equal(d.direction, 'long')
  assert.equal(d.net, 0.6)
  assert.equal(d.conviction, 0.6)
  assert.equal(d.control.driver, 'model')
  assert.equal(d.control.modelUsed, true)
  assert.equal(d.shaped.contributions[0].id, 'yuanshi')
  assert.equal(d.shaped.contributions[0].primary, true)
  assert.equal(d.plan.entry, 100)
  assert.equal(d.plan.stop, 80, 'model plan: risk=clamp(down=.30, max .20) -> stop = price*(1-.20)')
  assert.equal(d.plan.target2, 130, 'model plan: reward=clamp(up=.70, max .30) -> target2 = price*(1+.30)')
  assert.equal(d.llmAdjust, null, 'model-only ignores LLM per-symbol nudge')
  assert.equal(d.llmAdjustIgnored, null, 'no LLM adjust to ignore when raw adjust is 0')
  assert.deepEqual(policyFor(d, yx), { direction: 'long', closeOnly: false, closeReason: null })

  // Stale/low-confidence (no valid signal): flat, not classic; stalePolicy handles an existing position.
  const stale = decide({ mode: 'model_only', model: null, classicNet: -0.9 })
  assert.equal(stale.engine, 'yuanxi')
  assert.equal(stale.direction, 'flat')
  assert.equal(stale.plan, null)
  assert.equal(stale.control.driver, 'flat')
  assert.equal(stale.control.fallback, 'stale')
  const staleYx = yxFor({ model: null })
  assert.deepEqual(policyFor(stale, staleYx, { hasPosition: false }), { direction: null, closeOnly: false, closeReason: null })
  assert.deepEqual(policyFor(stale, staleYx, { hasPosition: true }), { direction: null, closeOnly: true, closeReason: 'model-unavailable' })
  assert.deepEqual(policyFor(stale, staleYx, { hasPosition: true, stalePolicy: 'hold' }), { direction: null, closeOnly: false, closeReason: null })

  // A valid flat target (generic model) closes an existing position like legacy primary.
  const flat = decide({ mode: 'model_only', model: 'flat' })
  assert.equal(flat.engine, 'yuanxi')
  assert.equal(flat.direction, 'flat')
  assert.equal(flat.plan, null)
  assert.deepEqual(policyFor(flat, yxFor({ model: 'flat' }), { hasPosition: true }), { direction: null, closeOnly: true, closeReason: 'model-flat' })

  // Non-covered: classic default; uncoveredPolicy=flat -> flat (classic engine, no stale close).
  const un = decide({ mode: 'model_only', covered: false, def: OTHER, classicNet: -0.9 })
  assert.equal(un.engine, 'classic')
  assert.equal(un.direction, 'short')
  assert.equal(un.yxCovered, false)
  const unFlat = decide({ mode: 'model_only', covered: false, def: OTHER, classicNet: -0.9, controlOver: { uncoveredPolicy: 'flat' } })
  assert.equal(unFlat.engine, 'classic')
  assert.equal(unFlat.direction, 'flat')
  assert.equal(unFlat.plan, null)
  assert.deepEqual(policyFor(unFlat, yxFor({ covered: false }), { hasPosition: true }), { direction: null, closeOnly: false, closeReason: null })
})

test('model_only: 172 covered symbols all use the model (no classic fallback/rows); stale ones flat + stalePolicy', () => {
  const keys = Array.from({ length: 172 }, (_, i) => `S${String(i).padStart(3, '0')}USDT`)
  const covered = new Set(keys)
  const signals = new Map(keys.map((key, i) => [key, modelSignal(i % 2 === 0 ? 'long' : 'short')]))
  const yx172 = { enabled: true, mode: 'primary', engine: 'macro', covered, signals, staleKeys: [], neverSeen: new Set(), status: { engine: 'macro' } }
  let models = 0
  for (const key of keys) {
    const d = decide({ mode: 'model_only', yx: yx172, def: { key, market: 'crypto' }, classicNet: 0.99 })
    if (d.engine === 'yuanxi' && d.control.driver === 'model' && d.control.classicUsed === false) models += 1
  }
  assert.equal(models, 172, 'model_only: all 172 covered -> model')
  // stale covered set: no signal for a key -> flat (never classic even with a strong classic score)
  const staleYx = { ...yx172, signals: new Map([...signals].filter(([key]) => key !== keys[0])) }
  const stale = decide({ mode: 'model_only', yx: staleYx, def: { key: keys[0], market: 'crypto' }, classicNet: 0.99 })
  assert.equal(stale.engine, 'yuanxi')
  assert.equal(stale.direction, 'flat')
  assert.equal(stale.control.fallback, 'stale')
})

// ---------------------------------------------------------------------------
// model_primary
// ---------------------------------------------------------------------------
test('model_primary: valid model wins; missing model -> fallback classic (default) or flat; classic only used on fallback; covered stale fallback classic is NOT stale-blocked', () => {
  const yx = yxFor()
  const d = decide({ mode: 'model_primary', model: 'short', classicNet: 0.9 })
  assert.equal(d.engine, 'yuanxi')
  assert.equal(d.direction, 'short')
  assert.equal(d.control.driver, 'model')
  assert.ok(d.plan.stop > 100, 'short model plan stop above entry')
  assert.ok(d.plan.stop !== Number((100 - 2 * 1.35).toFixed(6)), 'model geometry, not classic ATR long plan')

  const fallback = decide({ mode: 'model_primary', model: null, classicNet: 0.9 })
  assert.equal(fallback.engine, 'classic')
  assert.equal(fallback.direction, 'long')
  assert.equal(fallback.yxValid, false)
  assert.equal(fallback.control.driver, 'classic')
  assert.equal(fallback.control.fallback, 'classic')
  assert.equal(fallback.plan.stop, Number((100 - 2 * 1.35).toFixed(6)), 'classic fallback uses ATR plan')
  assert.deepEqual(policyFor(fallback, yxFor({ model: null }), { hasPosition: true }), { direction: 'long', closeOnly: false, closeReason: null }, 'classic fallback is not blocked/flattened by model-stale')

  const flat = decide({ mode: 'model_primary', model: null, classicNet: 0.9, controlOver: { modelPrimaryFallback: 'flat' } })
  assert.equal(flat.engine, 'yuanxi')
  assert.equal(flat.direction, 'flat')
  assert.equal(flat.plan, null)
  assert.equal(flat.control.fallback, 'flat')
  assert.deepEqual(policyFor(flat, yxFor({ model: null }), { hasPosition: true }), { direction: null, closeOnly: true, closeReason: 'model-unavailable' }, 'fallback=flat still honours stalePolicy')

  // fallback classic with classic flat -> classic engine, flat (no entry, no closeOnly)
  const bothFlat = decide({ mode: 'model_primary', model: null, classicNet: 0 })
  assert.equal(bothFlat.engine, 'classic')
  assert.equal(bothFlat.direction, 'flat')
  assert.deepEqual(policyFor(bothFlat, yxFor({ model: null }), { hasPosition: true }), { direction: null, closeOnly: false, closeReason: null })
})

// ---------------------------------------------------------------------------
// model_primary_classic_aux
// ---------------------------------------------------------------------------
test('model_primary_classic_aux: agree boost; strong opposite conflict flat/reduce/model/classic; weak opposite ignored; classic flat normal; stale fallback', () => {
  // Same direction: agreeBoost 1.2 -> conviction .72, risk ×1.2, effective size .54, model plan.
  const agree = decide({ mode: 'model_primary_classic_aux', model: 'long', classicNet: 0.6, controlOver: { agreeBoost: 1.2 } })
  assert.equal(agree.engine, 'yuanxi')
  assert.equal(agree.direction, 'long')
  assert.equal(agree.conviction, 0.72)
  assert.equal(agree.net, 0.72)
  assert.equal(agree.control.agree, 'agree')
  assert.equal(agree.control.riskMultiplier, 1.2)
  assert.equal(agree.control.effectiveSize, 0.54)
  assert.equal(agree.plan.stop, 80, 'still model geometry')
  assert.equal(agree.plan.target2, 130)

  // Opposite strong classic (-0.6 < -classicVetoConviction .5): default conflictAction=flat -> flat/no entry; existing position held.
  const flat = decide({ mode: 'model_primary_classic_aux', model: 'long', classicNet: -0.6 })
  assert.equal(flat.engine, 'yuanxi')
  assert.equal(flat.direction, 'flat')
  assert.equal(flat.net, 0)
  assert.equal(flat.plan, null)
  assert.equal(flat.control.conflict, 'strong')
  assert.equal(flat.control.driver, 'flat')
  assert.equal(flat.control.conflictAction, 'flat')
  const flatYx = yxFor()
  assert.deepEqual(policyFor(flat, flatYx, { hasPosition: true }), { direction: null, closeOnly: false, closeReason: null }, 'conflict flat does not flatten an existing position (model info still valid)')

  // reduce: model direction, conviction stays above 0.24 bar, size/risk * conflictSize.
  const reduce = decide({ mode: 'model_primary_classic_aux', model: 'long', classicNet: -0.6, controlOver: { conflictAction: 'reduce', conflictSize: 0.5 } })
  assert.equal(reduce.engine, 'yuanxi')
  assert.equal(reduce.direction, 'long')
  assert.equal(reduce.conviction, 0.425)
  assert.equal(reduce.net, 0.425)
  assert.equal(reduce.control.riskMultiplier, 0.5)
  assert.equal(reduce.control.effectiveSize, 0.225)
  assert.equal(reduce.plan.stop, 80, 'reduce keeps the model plan geometry; risk multiplier shrinks the position')

  // classic override: classic direction/plan/engine classic, strong conflict flagged.
  const classic = decide({ mode: 'model_primary_classic_aux', model: 'long', classicNet: -0.6, controlOver: { conflictAction: 'classic' } })
  assert.equal(classic.engine, 'classic')
  assert.equal(classic.direction, 'short')
  assert.equal(classic.net, -0.6)
  assert.equal(classic.control.driver, 'classic')
  assert.equal(classic.control.conflict, 'strong')
  assert.equal(classic.plan.stop, Number((100 + 2 * 1.35).toFixed(6)), 'classic override uses classic ATR plan')

  // model override: model unchanged, engine yuanxi.
  const modelWins = decide({ mode: 'model_primary_classic_aux', model: 'long', classicNet: -0.6, controlOver: { conflictAction: 'model' } })
  assert.equal(modelWins.engine, 'yuanxi')
  assert.equal(modelWins.direction, 'long')
  assert.equal(modelWins.conviction, 0.6)
  assert.equal(modelWins.control.conflict, 'strong')

  // Weak opposite (-0.3 < classicVetoConviction .5): ignored, model unchanged.
  const weak = decide({ mode: 'model_primary_classic_aux', model: 'long', classicNet: -0.3, controlOver: { agreeBoost: 1.2 } })
  assert.equal(weak.engine, 'yuanxi')
  assert.equal(weak.direction, 'long')
  assert.equal(weak.conviction, 0.6, 'no boost for a weak opposite classic signal')
  assert.equal(weak.control.conflict, 'weak')
  assert.equal(weak.control.riskMultiplier, 1)
  // classicVetoConviction can lower the bar so the same -0.3 becomes strong.
  const strongAt = decide({ mode: 'model_primary_classic_aux', model: 'long', classicNet: -0.3, controlOver: { classicVetoConviction: 0.25 } })
  assert.equal(strongAt.direction, 'flat')
  assert.equal(strongAt.control.conflict, 'strong')

  // Classic flat: model normal by default; auxPolicy=veto blocks new entries.
  const noClassic = decide({ mode: 'model_primary_classic_aux', model: 'long', classicNet: 0 })
  assert.equal(noClassic.engine, 'yuanxi')
  assert.equal(noClassic.direction, 'long')
  assert.equal(noClassic.conviction, 0.6)
  assert.equal(noClassic.control.classicUsed, false)
  const auxVeto = decide({ mode: 'model_primary_classic_aux', model: 'long', classicNet: 0, controlOver: { auxPolicy: 'veto' } })
  assert.equal(auxVeto.direction, 'flat')
  assert.equal(auxVeto.control.conflict, 'aux_unavailable')
  assert.deepEqual(policyFor(auxVeto, yxFor(), { hasPosition: true }), { direction: null, closeOnly: false, closeReason: null })

  // Missing model: fallback classic or flat.
  const fallback = decide({ mode: 'model_primary_classic_aux', model: null, classicNet: 0.9 })
  assert.equal(fallback.engine, 'classic')
  assert.equal(fallback.direction, 'long')
  assert.equal(fallback.control.fallback, 'classic')
  const fallbackFlat = decide({ mode: 'model_primary_classic_aux', model: null, classicNet: 0.9, controlOver: { modelPrimaryFallback: 'flat' } })
  assert.equal(fallbackFlat.engine, 'yuanxi')
  assert.equal(fallbackFlat.direction, 'flat')
  assert.equal(fallbackFlat.control.fallback, 'flat')

  // Valid flat model target: flat; engine yuanxi (model-flat closes an existing position).
  const modelFlat = decide({ mode: 'model_primary_classic_aux', model: 'flat', classicNet: 0.6 })
  assert.equal(modelFlat.direction, 'flat')
  assert.equal(modelFlat.engine, 'yuanxi')
  assert.deepEqual(policyFor(modelFlat, yxFor({ model: 'flat' }), { hasPosition: true }), { direction: null, closeOnly: true, closeReason: 'model-flat' })
})

// ---------------------------------------------------------------------------
// classic_primary_model_aux
// ---------------------------------------------------------------------------
test('classic_primary_model_aux: agree boost; strong opposite conflict flat/reduce/model/classic; weak/stale model ignored normally, auxPolicy=veto blocks; modelLead gate', () => {
  // Agree: classic long .6 + model long, agreeBoost 1.2 -> conviction .72, net .72, risk ×1.2, classic plan, engine classic.
  const agree = decide({ mode: 'classic_primary_model_aux', model: 'long', classicNet: 0.6, controlOver: { agreeBoost: 1.2 } })
  assert.equal(agree.engine, 'classic')
  assert.equal(agree.direction, 'long')
  assert.equal(agree.conviction, 0.72)
  assert.equal(agree.net, 0.72)
  assert.equal(agree.control.agree, 'agree')
  assert.equal(agree.control.riskMultiplier, 1.2)
  assert.equal(agree.control.driver, 'classic')
  assert.equal(agree.plan.stop, Number((100 - 2 * 1.35).toFixed(6)), 'classic ATR plan')
  assert.equal(agree.shaped.contributions[0].id, 'trend')
  assert.ok(agree.shaped.contributions.some(row => row.id === 'yuanshi'))

  // Strong opposite (-0.9) default conflictAction=flat -> flat, engine classic, no closeOnly for an existing position.
  const flat = decide({ mode: 'classic_primary_model_aux', model: 'long', classicNet: -0.9 })
  assert.equal(flat.engine, 'classic')
  assert.equal(flat.direction, 'flat')
  assert.equal(flat.plan, null)
  assert.equal(flat.control.conflict, 'strong')
  assert.deepEqual(policyFor(flat, yxFor(), { hasPosition: true }), { direction: null, closeOnly: false, closeReason: null }, 'aux veto must not force-close an existing position')

  // reduce: keeps classic direction, conviction >= 0.24, risk × .5, classic plan.
  const reduce = decide({ mode: 'classic_primary_model_aux', model: 'long', classicNet: -0.9, controlOver: { conflictAction: 'reduce', conflictSize: 0.5 } })
  assert.equal(reduce.engine, 'classic')
  assert.equal(reduce.direction, 'short')
  assert.equal(reduce.conviction, 0.45)
  assert.equal(reduce.net, -0.45)
  assert.equal(reduce.control.riskMultiplier, 0.5)
  assert.equal(reduce.plan.stop, Number((100 + 2 * 1.35).toFixed(6)))

  // model override: model direction/plan + engine yuanxi + lead risk mapping (|size|/0.6).
  const modelWins = decide({ mode: 'classic_primary_model_aux', model: 'long', classicNet: -0.9, controlOver: { conflictAction: 'model' } })
  assert.equal(modelWins.engine, 'yuanxi')
  assert.equal(modelWins.direction, 'long')
  assert.equal(modelWins.conviction, 0.6)
  assert.equal(modelWins.plan.stop, 80, 'model geometry when model overrides')
  assert.equal(modelWins.control.riskMultiplier, 0.75)
  assert.equal(modelWins.control.effectiveSize, 0.45)

  // classic override (default fallback for 'classic'/'unknown'): classic unchanged.
  const classicWins = decide({ mode: 'classic_primary_model_aux', model: 'long', classicNet: -0.9, controlOver: { conflictAction: 'classic' } })
  assert.equal(classicWins.engine, 'classic')
  assert.equal(classicWins.direction, 'short')
  assert.equal(classicWins.conviction, 0.9)
  assert.equal(classicWins.control.riskMultiplier, 1)

  // Weak model (confidence .25 < modelVetoConfidence .3): ignored; agrees also not boosted.
  const weakOpp = decide({ mode: 'classic_primary_model_aux', model: 'long', classicNet: -0.9, controlOver: { modelVetoConfidence: 0.3 } })
  assert.equal(weakOpp.engine, 'classic')
  assert.equal(weakOpp.direction, 'short')
  assert.equal(weakOpp.conviction, 0.9)
  assert.equal(weakOpp.control.agree, null)
  const weakAgree = decide({ mode: 'classic_primary_model_aux', model: 'short', classicNet: -0.9, controlOver: { modelVetoConfidence: 0.3, agreeBoost: 1.2 } })
  assert.equal(weakAgree.conviction, 0.9, 'weak aux does not boost')
  assert.equal(weakAgree.control.agree, null)

  // Model stale/lowConf: classic unchanged by default; auxPolicy=veto blocks new entries (engine classic -> no closeOnly).
  const stale = decide({ mode: 'classic_primary_model_aux', model: null, classicNet: 0.6 })
  assert.equal(stale.engine, 'classic')
  assert.equal(stale.direction, 'long')
  assert.equal(stale.conviction, 0.6)
  const staleVeto = decide({ mode: 'classic_primary_model_aux', model: null, classicNet: 0.6, controlOver: { auxPolicy: 'veto' } })
  assert.equal(staleVeto.engine, 'classic')
  assert.equal(staleVeto.direction, 'flat')
  assert.equal(staleVeto.control.conflict, 'aux_unavailable')
  assert.deepEqual(policyFor(staleVeto, yxFor({ model: null }), { hasPosition: true }), { direction: null, closeOnly: false, closeReason: null })

  // Classic flat: model does NOT lead by default; modelLeadOnClassicFlat=true lets it lead with model plan/risk.
  const classicFlat = decide({ mode: 'classic_primary_model_aux', model: 'long', classicNet: 0 })
  assert.equal(classicFlat.engine, 'classic')
  assert.equal(classicFlat.direction, 'flat')
  assert.equal(classicFlat.plan, null)
  assert.equal(classicFlat.control.modelLead, false)
  const lead = decide({ mode: 'classic_primary_model_aux', model: 'long', classicNet: 0, controlOver: { modelLeadOnClassicFlat: true } })
  assert.equal(lead.engine, 'yuanxi')
  assert.equal(lead.direction, 'long')
  assert.equal(lead.conviction, 0.6)
  assert.equal(lead.plan.stop, 80, 'model plan when the model leads')
  assert.equal(lead.control.modelLead, true)
  assert.equal(lead.control.riskMultiplier, 0.75)
  assert.equal(lead.control.effectiveSize, 0.45)
  // classic flat + model stale + modelLead => flat classic
  const leadStale = decide({ mode: 'classic_primary_model_aux', model: null, classicNet: 0, controlOver: { modelLeadOnClassicFlat: true } })
  assert.equal(leadStale.engine, 'classic')
  assert.equal(leadStale.direction, 'flat')
})

// ---------------------------------------------------------------------------
// blend
// ---------------------------------------------------------------------------
test('blend: weights normalised; score = wm*modelSigned + wc*classicNet; threshold -> flat; model/classic geometry & engine by winning side; fallbacks', () => {
  // .5/.5, model long (signed .5), classic long .6 -> score .55
  const d = decide({ mode: 'blend', model: 'long', classicNet: 0.6 })
  assert.equal(d.engine, 'yuanxi', 'model direction wins -> model plan/engine')
  assert.equal(d.direction, 'long')
  assert.equal(d.conviction, 0.55)
  assert.equal(d.net, 0.55)
  assert.equal(d.control.score, 0.55)
  assert.deepEqual(d.control.weights, { model: 0.5, classic: 0.5 })
  assert.equal(d.control.riskMultiplier, Number((0.55 / 0.6).toFixed(4)))
  assert.equal(d.control.effectiveSize, 0.55)
  assert.equal(d.plan.stop, 80, 'model geometry when model is on the winning side')

  // Weights classic-only: wm=0, wc=1 -> classic long .6, engine classic, classic plan.
  const classicOnlyW = decide({ mode: 'blend', model: 'long', classicNet: 0.6, controlOver: { modelWeight: 0, classicWeight: 1 } })
  assert.equal(classicOnlyW.engine, 'classic')
  assert.equal(classicOnlyW.direction, 'long')
  assert.equal(classicOnlyW.conviction, 0.6)
  assert.equal(classicOnlyW.plan.stop, Number((100 - 2 * 1.35).toFixed(6)))
  assert.equal(classicOnlyW.control.score, 0.6)

  // Weights model-only: wm=1, wc=0 -> score = modelSigned .5 (not conviction .6).
  const modelOnlyW = decide({ mode: 'blend', model: 'long', classicNet: 0.6, controlOver: { modelWeight: 1, classicWeight: 0 } })
  assert.equal(modelOnlyW.engine, 'yuanxi')
  assert.equal(modelOnlyW.direction, 'long')
  assert.equal(modelOnlyW.conviction, 0.5)
  assert.equal(modelOnlyW.control.score, 0.5)
  assert.equal(modelOnlyW.control.classicUsed, true, 'classic was still evaluated for the other weight')

  // Conflict: model long .5 + classic short -.9, .5/.5 -> score -.2, below .24 -> flat; existing position held.
  const conflictFlat = decide({ mode: 'blend', model: 'long', classicNet: -0.9 })
  assert.equal(conflictFlat.engine, 'classic')
  assert.equal(conflictFlat.direction, 'flat')
  assert.equal(conflictFlat.net, 0)
  assert.equal(conflictFlat.plan, null)
  assert.equal(conflictFlat.control.score, -0.2)
  assert.equal(conflictFlat.control.conflict, 'below_threshold')
  assert.deepEqual(policyFor(conflictFlat, yxFor(), { hasPosition: true }), { direction: null, closeOnly: false, closeReason: null }, 'blend flat holds an existing position')

  // Lower threshold: same score -.2 >= .15 -> short (classic side wins), engine classic, classic plan.
  const conflictShort = decide({ mode: 'blend', model: 'long', classicNet: -0.9, controlOver: { blendThreshold: 0.15 } })
  assert.equal(conflictShort.engine, 'classic')
  assert.equal(conflictShort.direction, 'short')
  assert.equal(conflictShort.conviction, 0.2)
  assert.equal(conflictShort.net, -0.2)
  assert.equal(conflictShort.plan.stop, Number((100 + 2 * 1.35).toFixed(6)), 'classic geometry when classic side wins')
  assert.equal(conflictShort.control.riskMultiplier, Number((0.2 / 0.6).toFixed(4)))

  // Model weight dominates a conflict -> model side wins, engine yuanxi, model plan.
  const modelSide = decide({ mode: 'blend', model: 'long', classicNet: -0.6, controlOver: { modelWeight: 0.8, classicWeight: 0.2 } })
  assert.equal(modelSide.control.score, Number((0.8 * 0.5 + 0.2 * -0.6).toFixed(4)))
  assert.equal(modelSide.direction, 'long')
  assert.equal(modelSide.engine, 'yuanxi')
  assert.equal(modelSide.plan.stop, 80)

  // Classic flat + model long: score = wm*.5; .24 threshold => .5*.5=.25 passes; .3*.5=.15 fails.
  const lead = decide({ mode: 'blend', model: 'long', classicNet: 0 })
  assert.equal(lead.engine, 'yuanxi')
  assert.equal(lead.direction, 'long')
  assert.equal(lead.conviction, 0.25)
  assert.equal(lead.control.conflict, 'none')
  const noLead = decide({ mode: 'blend', model: 'long', classicNet: 0, controlOver: { modelWeight: 0.3, classicWeight: 0.7 } })
  assert.equal(noLead.direction, 'flat')
  assert.equal(noLead.control.conflict, 'below_threshold')

  // Model valid flat + classic long: classic side carries it -> classic engine/plan.
  const modelFlat = decide({ mode: 'blend', model: 'flat', classicNet: 0.6 })
  assert.equal(modelFlat.direction, 'long')
  assert.equal(modelFlat.engine, 'classic')
  assert.equal(modelFlat.conviction, 0.3)
  assert.equal(modelFlat.plan.stop, Number((100 - 2 * 1.35).toFixed(6)))

  // Model missing: fallback classic (default) / flat (engine yuanxi -> stalePolicy closes).
  const fbClassic = decide({ mode: 'blend', model: null, classicNet: -0.9 })
  assert.equal(fbClassic.engine, 'classic')
  assert.equal(fbClassic.direction, 'short')
  assert.equal(fbClassic.control.fallback, 'classic')
  const fbFlat = decide({ mode: 'blend', model: null, classicNet: -0.9, controlOver: { modelPrimaryFallback: 'flat' } })
  assert.equal(fbFlat.engine, 'yuanxi')
  assert.equal(fbFlat.direction, 'flat')
  assert.deepEqual(policyFor(fbFlat, yxFor({ model: null }), { hasPosition: true }), { direction: null, closeOnly: true, closeReason: 'model-unavailable' })

  // Both flat (model valid flat + classic flat) -> flat, engine classic (no closeOnly).
  const bothFlat = decide({ mode: 'blend', model: 'flat', classicNet: 0 })
  assert.equal(bothFlat.engine, 'classic')
  assert.equal(bothFlat.direction, 'flat')
  assert.equal(bothFlat.plan, null)
})

// ---------------------------------------------------------------------------
// shadow_classic + veto + common safety
// ---------------------------------------------------------------------------
test('shadow_classic: model executes (model-only semantics), classic is observation only; stale -> flat/stalePolicy; no classic fallback', () => {
  const d = decide({ mode: 'shadow_classic', model: 'long', classicNet: -0.9 })
  assert.equal(d.engine, 'yuanxi')
  assert.equal(d.direction, 'long')
  assert.equal(d.control.mode, 'shadow_classic')
  assert.equal(d.control.driver, 'model')
  assert.equal(d.plan.stop, 80)
  assert.equal(d.control.classicUsed, false, 'classic only observed, no classic plan/fallback')
  assert.equal(d.shaped.contributions[0].id, 'yuanshi')
  const stale = decide({ mode: 'shadow_classic', model: null, classicNet: -0.9 })
  assert.equal(stale.engine, 'yuanxi')
  assert.equal(stale.direction, 'flat')
  assert.equal(stale.plan, null)
  assert.equal(stale.control.fallback, 'stale')
  assert.deepEqual(policyFor(stale, yxFor({ model: null }), { hasPosition: true }), { direction: null, closeOnly: true, closeReason: 'model-unavailable' })
})

test('global LLM veto applies in every control mode (flat/no plan); model-driven engine stays yuanxi, classic-driven stays classic', () => {
  for (const mode of ['classic_only', 'model_only', 'model_primary', 'model_primary_classic_aux', 'classic_primary_model_aux', 'blend', 'shadow_model', 'shadow_classic']) {
    const d = decide({ mode, model: 'long', classicNet: 0.6, overlay: { veto: ['BTCUSDT'] } })
    assert.equal(d.direction, 'flat', `${mode} veto flat`)
    assert.equal(d.plan, null, `${mode} veto no plan`)
    assert.equal(d.net, 0)
    assert.equal(d.control.conflict, 'veto')
    assert.equal(d.control.vetoed, true)
  }
  const m = decide({ mode: 'model_only', model: 'long', classicNet: 0.6, overlay: { veto: ['BTCUSDT'] } })
  assert.equal(m.engine, 'yuanxi')
  const c = decide({ mode: 'classic_primary_model_aux', model: 'long', classicNet: 0.6, overlay: { veto: ['BTCUSDT'] } })
  assert.equal(c.engine, 'classic')
})

test('instrument info: control audit is attached only when control is active (legacy shape stays identical)', () => {
  const yx = yxFor()
  const d = decide({ mode: 'model_only', model: 'long', classicNet: 0 })
  const legacyInfo = yuanxiInstrumentInfo({ yx, yxCovered: true, yxSignal: d.yxSignal, yxValid: true, yxPrimary: true })
  assert.equal('control' in legacyInfo, false, 'no control field when not passed')
  assert.equal('control' in yuanxiInstrumentInfo({ yx, yxCovered: true, yxSignal: d.yxSignal, yxValid: true, yxPrimary: true, control: d.control }), true)
  assert.equal(d.yxPrimary, true)
  assert.equal(d.control.mode, 'model_only')
})

test('legacy default: no control / mode null / empty / invalid / default-resolved control produce byte-identical decisions (primary covered + advisory non-covered)', () => {
  const yxPrimary = yxFor()
  const yxAdvisory = { ...yxFor(), mode: 'advisory' }
  const run = (control, yx = yxPrimary) => composeEntryDecision({
    def: DEF,
    combined: combinedWith(-0.9),
    threshold: THRESHOLD,
    overlay: { adjust: { BTCUSDT: 0.02 } },
    marketSession: SESSION,
    yx,
    features: FEATURES,
    planTuning: TUNING,
    ...(control !== undefined ? { control } : {}),
  })
  const reference = run(undefined)
  assert.equal(reference.engine, 'yuanxi')
  assert.equal(reference.direction, 'long')
  assert.equal('control' in reference, false)
  for (const control of [null, resolveControlConfig({}), { mode: null }, { mode: '' }, { mode: 'bogus' }, { mode: 'primary' }]) {
    assert.deepEqual(run(control), reference, `control=${JSON.stringify(control)} must behave exactly like legacy`)
  }
  const advisoryRef = run(undefined, yxAdvisory)
  assert.equal(advisoryRef.engine, 'classic')
  assert.equal(advisoryRef.direction, 'short')
  for (const control of [null, resolveControlConfig({}), { mode: '' }, { mode: 'bogus' }]) {
    assert.deepEqual(run(control, yxAdvisory), advisoryRef, `advisory + control=${JSON.stringify(control)} must behave exactly like legacy`)
  }
})
