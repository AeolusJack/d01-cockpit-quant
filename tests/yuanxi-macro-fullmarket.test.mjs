/**
 * engine='macro' full-market provider tests (offline, temp D01_STATE_DIR).
 *
 * Locks the D-01-side contract for "the model trades the whole OKX pool":
 *   - old 4-coin deploy (no `symbols`) is byte-for-byte compatible: covered is
 *     exactly BTC/ETH/SOL/BNB, same predictionIds, same sizes;
 *   - a full-market deploy with `symbols` / `universe` gets every listed symbol
 *     that is in the D-01 defs as covered (RKLB/ORCL/CRCL/HOOD/AMZN/AVGO/...),
 *     maps live rows by base ("RKLB", "RKLBUSDT", "ORCL-USDT-SWAP"), and still
 *     applies the unchanged highConf / threshold / version / slot / expiry rules
 *     per symbol (low_confidence / version_mismatch / expired / awaiting_live /
 *     no_forecast reasons);
 *   - only covered symbols use the model signal; non-covered symbols keep the
 *     classic D-01 combiner (`composeEntryDecision` + `modelUpdatePolicy`);
 *   - a 172-symbol pool (the collector's universe.json shape) produces 172
 *     covered targets / 172 signals with unique predictionIds, fast enough for
 *     the provider layer.
 *
 * No network, no model service, no real state/config; only a temp macro tree.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-yuanxi-macro-fullmarket-'))
const UNIVERSE_FILE = join(ROOT, 'fullmarket-universe.json')
process.env.D01_STATE_DIR = ROOT
process.env.D01_FULLMARKET_UNIVERSE = UNIVERSE_FILE
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* best effort */ } })

const provider = await import('../packages/d01-quant/quant/yuanxi/provider.js')
const macro = await import('../packages/d01-quant/quant/yuanxi/macro.js')
const market = await import('../packages/d01-quant/quant/yuanxi/market.js')
const engine = await import('../packages/d01-quant/quant/engine.js')
const { composeEntryDecision, modelUpdatePolicy, yuanxiInstrumentInfo } = await import('../packages/d01-quant/quant/yuanxi/decision.js')
const { convictionFromSize } = await import('../packages/d01-quant/quant/yuanxi/protocol.js')

const H = 3600_000
const MIN = 60_000
const TF = '4h'
const SPAN = 4 * H
const SLOT = Date.UTC(2026, 11, 18, 8, 0, 0) // 2026-12-18T08:00:00Z
const ENTRY_MS = SLOT - 1 // live.py: entryMs = boundary - 1ms
const NOW = SLOT + 5 * MIN
const GRACE_MS = 30_000
const TS1 = SLOT + 180_000
const TS2 = SLOT + 240_000
const FULL_VERSION = 'ys-macro-fullmarket-20261218-080000'
const OLD_VERSION = 'ys-macro-ft-20261217-191516'
const THRESHOLD = 0.20
const DEF_KEYS = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'RKLBUSDT', 'ORCLUSDT', 'HOODUSDT',
  'CRCLUSDT', 'AMZNUSDT', 'AVGOUSDT', 'NVDAUSDT', 'DOGEUSDT', '600519', 'SH000001',
]
const DEFS = DEF_KEYS.map(key => engine.defOf(key))
const ISO = ms => new Date(ms).toISOString()

const MACRO_DIR = join(ROOT, 'state', 'yuanxi', 'macro')
const writeJson = (file, value) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify(value, null, 2)) }
const writeText = (file, text) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text) }
const writeForecasts = rows => writeText(join(MACRO_DIR, 'live', 'forecasts.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n')

function fc(overrides = {}) {
  return {
    ts: ISO(TS1), version: FULL_VERSION, modelVersion: FULL_VERSION,
    symbol: 'BTCUSDT', profile: '4h|1',
    entryMs: ENTRY_MS, validUntilMs: ENTRY_MS + SPAN, exitMs: ENTRY_MS + SPAN,
    prob: 0.72, direction: 'long', confidence: 0.25, highConf: true, traded: false,
    price: 60000, source: 'live', thresholdUsed: THRESHOLD,
    ...overrides,
  }
}

const config = (overrides = {}) => ({
  yuanxi: {
    enabled: true, engine: 'macro', mode: 'primary', timeframe: TF, horizonBars: 1,
    graceSec: 30, stalePolicy: 'flatten', autoFallback: false, fallbackEngine: 'rules',
    baseUrl: 'http://127.0.0.1:8787', prewindowMin: 58, settleDelayMin: 120,
    ...overrides,
  },
})

/** Seed the temp macro tree (deploy/live/report/models/forecasts) and drop the parse cache. */
function seed({ deploy, rows = [] }) {
  rmSync(join(MACRO_DIR, 'models'), { recursive: true, force: true })
  writeJson(join(MACRO_DIR, 'deploy.json'), deploy)
  writeJson(join(MACRO_DIR, 'live', 'status.json'), {
    ok: true, running: true, pid: 4242, state: 'running', modelVersion: deploy.version,
    ticks: 12, forecasts: rows.length, outcomes: 0, trades: 0, closedTrades: 0, openPositions: 0,
    equity: 100000, initialCapital: 100000, returnPct: 0, lastError: null,
  })
  writeJson(join(MACRO_DIR, 'report.json'), {
    ok: true, version: deploy.version, kind: 'macro', family: 'yuanshi-macro',
    data: { profiles: ['4h|1', '8h|1', '12h|1', '24h|1'], symbols: deploy.symbols ?? ['BTC', 'ETH', 'SOL', 'BNB'] },
    overall: { acc: 0.56, netMean: 0.001, highConfAcc: 0.59, highConfCoverage: 0.2, samples: 600 },
  })
  mkdirSync(join(MACRO_DIR, 'models'), { recursive: true })
  writeFileSync(join(MACRO_DIR, 'models', 'model.pt'), 'fake-weights')
  writeForecasts(rows)
  macro.resetMacroRuntimeForTests()
}

const FULL_DEPLOY = {
  active: true,
  version: FULL_VERSION,
  modelPath: 'models/model.pt',
  profiles: ['4h', '8h', '12h', '24h'],
  threshold: THRESHOLD,
  days: 7,
  // Mixed base / pool-key forms: all normalise to the same OKX base.
  symbols: ['BTCUSDT', 'ETH', 'SOLUSDT', 'BNBUSDT', 'RKLB', 'ORCLUSDT', 'HOODUSDT', 'CRCL', 'AMZNUSDT', 'AVGO'],
}

// Full-market live rows. Valid signals: BTC (long), RKLB (short), AMZN (long).
// Every other covered target gets a distinct non-signal reason.
const FULL_ROWS = [
  // BTC: two eligible rows; the newer ts (TS2, conf .25) wins over TS1 (.22).
  fc({ symbol: 'BTCUSDT', ts: ISO(TS1), confidence: 0.22, prob: 0.68 }),
  fc({ symbol: 'BTCUSDT', ts: ISO(TS2), confidence: 0.25, prob: 0.70 }),
  // ETH: highConf=false -> low_confidence.
  fc({ symbol: 'ETH', ts: ISO(TS1), highConf: false, confidence: 0.35, prob: 0.72, direction: 'long' }),
  // SOL: current-version row in the slot belongs to an older model -> version_mismatch.
  fc({ symbol: 'SOLUSDT', ts: ISO(TS1), version: OLD_VERSION, modelVersion: OLD_VERSION, confidence: 0.30, prob: 0.70 }),
  // BNB: valid only until SLOT+120s; at NOW (+180s) it is expired.
  fc({ symbol: 'BNBUSDT', ts: ISO(SLOT + 30_000), validUntilMs: SLOT + 120_000, confidence: 0.30, prob: 0.75 }),
  // RKLB: short, eligible, row carries the bare base.
  fc({ symbol: 'RKLB', ts: ISO(TS1), direction: 'short', prob: 0.28, confidence: 0.30, price: 55 }),
  // ORCL: instId row + highConf=false -> low_confidence (proves instId -> base mapping).
  fc({ symbol: 'ORCL-USDT-SWAP', ts: ISO(TS1), highConf: false, confidence: 0.40, prob: 0.60 }),
  // AMZN: long eligible.
  fc({ symbol: 'AMZNUSDT', ts: ISO(TS1), confidence: 0.22, prob: 0.66, price: 230 }),
  // AVGO: highConf true but confidence .19 < deploy.threshold .20 -> low_confidence.
  fc({ symbol: 'AVGOUSDT', ts: ISO(TS1), confidence: 0.19, prob: 0.70 }),
  // HOOD: current-version row exists but ts is in the future -> awaiting_live.
  fc({ symbol: 'HOODUSDT', ts: ISO(NOW + MIN), confidence: 0.30, prob: 0.72 }),
  // CRCL: no row at all -> no_forecast.
  // ---- the following rows must never become signals for covered or non-covered symbols ----
  // Non-covered NVDA/DOGE rows are ignored by the macro provider; those symbols stay classic.
  fc({ symbol: 'NVDAUSDT', ts: ISO(TS1), confidence: 0.50, prob: 0.90 }),
  fc({ symbol: 'DOGEUSDT', ts: ISO(TS1), confidence: 0.50, prob: 0.90 }),
  // warmup row at the same slot: never eligible.
  fc({ symbol: 'RKLBUSDT', source: 'warmup', ts: ISO(TS2), direction: 'long', prob: 0.92, confidence: 0.50 }),
  // other profile at the same boundary: must not leak into the 4h view.
  fc({ symbol: 'RKLBUSDT', profile: '8h|1', ts: ISO(TS1), direction: 'long', prob: 0.92, confidence: 0.50 }),
  // other slot for the same profile.
  fc({ symbol: 'RKLBUSDT', entryMs: SLOT - SPAN - 1, validUntilMs: SLOT - 1, ts: ISO(SLOT - SPAN + 180_000), direction: 'long', prob: 0.92, confidence: 0.50 }),
]

const sorted = values => [...values].map(String).sort()

test('full-market deploy.symbols: covered = deploy.symbols ∩ defs; live rows map by base; highConf/threshold/version/slot/expiry per symbol', async () => {
  seed({ deploy: FULL_DEPLOY, rows: FULL_ROWS })

  // macroTargets reads deploy.json itself and accepts { deploy } / the deploy object.
  const direct = macro.macroTargets(DEFS)
  // Ordering is liquidity-first when a universe (volume24hUsd) is available;
  // never require alphabetical order. Coverage/set must match exactly.
  const expectedKeys = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'RKLBUSDT', 'ORCLUSDT', 'HOODUSDT', 'CRCLUSDT', 'AMZNUSDT', 'AVGOUSDT']
  const expectedSymbols = ['BTC', 'ETH', 'SOL', 'BNB', 'RKLB', 'ORCL', 'HOOD', 'CRCL', 'AMZN', 'AVGO']
  assert.deepEqual(sorted(direct.map(t => t.key)), sorted(expectedKeys))
  assert.deepEqual(sorted(macro.macroTargets(DEFS, { deploy: FULL_DEPLOY }).map(t => t.symbol)), sorted(expectedSymbols))
  assert.deepEqual(sorted(macro.macroTargets(DEFS, FULL_DEPLOY).map(t => t.symbol)), sorted(expectedSymbols))
  for (const list of [direct, macro.macroTargets(DEFS, { deploy: FULL_DEPLOY }), macro.macroTargets(DEFS, FULL_DEPLOY)]) {
    const liqs = list.map(t => t.liquidityUsd).filter(Number.isFinite)
    assert.deepEqual(liqs, [...liqs].sort((a, b) => b - a), 'targets are sorted by 24h liquidity when metadata is available')
  }
  // deploy.symbols ∩ defs: NVDA/DOGE/600519/SH000001 are in the D-01 pool but not in the model's list.
  assert.equal(direct.some(t => ['NVDAUSDT', 'DOGEUSDT', '600519', 'SH000001'].includes(t.key)), false)
  // deploy.symbols defaults: base/key/instId forms all become the same OKX base.
  assert.deepEqual(macro.macroDeployBases({ symbols: ['RKLBUSDT', 'orcl', 'SOXL-USDT-SWAP', 'XAUUSDT', 'rklb'] }), ['RKLB', 'ORCL', 'SOXL', 'XAU'])

  const prep = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: NOW })
  assert.equal(prep.enabled, true)
  assert.equal(prep.engine, 'macro')
  assert.equal(prep.error, undefined)
  assert.deepEqual(sorted(prep.covered), sorted(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'RKLBUSDT', 'ORCLUSDT', 'HOODUSDT', 'CRCLUSDT', 'AMZNUSDT', 'AVGOUSDT']))
  assert.deepEqual(sorted(prep.signals.keys()), sorted(['BTCUSDT', 'RKLBUSDT', 'AMZNUSDT']), 'only high-confidence current-version live rows in this slot become signals')
  assert.deepEqual(sorted(prep.staleKeys), sorted(['ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'ORCLUSDT', 'HOODUSDT', 'CRCLUSDT', 'AVGOUSDT']))
  assert.equal(prep.staleKeys.includes('NVDAUSDT'), false, 'non-covered symbols are never in staleKeys (they stay classic)')
  assert.equal(prep.staleKeys.includes('DOGEUSDT'), false)
  assert.equal(prep.signals.has('NVDAUSDT'), false, 'a high-confidence row for a non-covered symbol must not produce a signal')
  assert.equal(prep.signals.has('DOGEUSDT'), false)
  assert.deepEqual([...prep.neverSeen], [])
  assert.deepEqual(prep.fallback, { active: false, from: 'macro', to: 'rules', reason: null })

  // ---- BTC: newest eligible row wins; exact old mapping (sizes/conviction/net/predictionId) ----
  const btc = prep.signals.get('BTCUSDT')
  const btcAbs = 0.3 + 0.6 * 0.25
  assert.equal(btc.direction, 'long')
  assert.ok(Math.abs(btc.size - btcAbs) < 1e-12)
  assert.ok(Math.abs(btc.conviction - convictionFromSize(btcAbs)) < 1e-12)
  assert.equal(btc.modelVersion, FULL_VERSION)
  assert.equal(btc.predictionId, `macro_4h_${SLOT}_BTC`)
  assert.equal(btc.forecast.up, 0.70, 'the TS1 row (.68) did not override the newer TS2 row (.70)')
  assert.ok(Math.abs(btc.forecast.down - 0.30) < 1e-12)
  assert.equal(btc.entryMs, SLOT)

  // ---- RKLB: short, row carried as bare "RKLB"; base mapping + unique predictionId ----
  const rklb = prep.signals.get('RKLBUSDT')
  const rklbAbs = 0.3 + 0.6 * 0.30
  assert.equal(rklb.direction, 'short')
  assert.ok(Math.abs(rklb.size + rklbAbs) < 1e-12, 'short size is negative')
  assert.ok(Math.abs(rklb.net + convictionFromSize(rklbAbs)) < 1e-12)
  assert.ok(Math.abs(rklb.modelNet + 2 * 0.30) < 1e-12)
  assert.equal(rklb.predictionId, `macro_4h_${SLOT}_RKLB`)
  assert.equal(rklb.forecast.symbol, 'RKLB')
  assert.equal(rklb.forecast.up, 0.28)
  assert.ok(Math.abs(rklb.forecast.down - 0.72) < 1e-12)
  assert.equal(rklb.forecast.model_version, FULL_VERSION)
  assert.equal(rklb.forecast.source, 'macro_live')
  assert.equal(rklb.modelVersion, FULL_VERSION)

  // ---- AMZN: long eligible ----
  const amzn = prep.signals.get('AMZNUSDT')
  const amznAbs = 0.3 + 0.6 * 0.22
  assert.equal(amzn.direction, 'long')
  assert.ok(Math.abs(amzn.size - amznAbs) < 1e-12)
  assert.equal(amzn.predictionId, `macro_4h_${SLOT}_AMZN`)

  // predictionIds are unique across the whole covered set.
  const ids = [...prep.signals.values()].map(sig => sig.predictionId)
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(ids.length, 3)

  // ---- status view: same targets, per-symbol reasons ----
  const view = macro.macroStatusView({ cfg: provider.resolveYuanxiConfig(config()), defs: DEFS, now: NOW, configView: { engine: 'macro' } })
  assert.equal(view.engine, 'macro')
  assert.equal(view.forecasts.length, 10)
  assert.equal(view.coverage.keys.length, 10)
  assert.equal(view.coverage.covered.length, 10)
  assert.equal(view.macro.validSignals, 3)
  assert.equal(view.lastError, null)
  assert.equal(view.fallback.active, false)
  const byKey = Object.fromEntries(view.forecasts.map(row => [row.key, row]))
  assert.equal(byKey.BTCUSDT.valid, true)
  assert.equal(byKey.RKLBUSDT.valid, true)
  assert.equal(byKey.RKLBUSDT.direction, 'short')
  assert.equal(byKey.RKLBUSDT.symbol, 'RKLB')
  assert.equal(byKey.AMZNUSDT.valid, true)
  assert.equal(byKey.ETHUSDT.reason, 'low_confidence')
  assert.equal(byKey.SOLUSDT.reason, 'version_mismatch')
  assert.equal(byKey.BNBUSDT.reason, 'expired')
  assert.equal(byKey.ORCLUSDT.reason, 'low_confidence')
  assert.equal(byKey.AVGOUSDT.reason, 'low_confidence')
  assert.equal(byKey.HOODUSDT.reason, 'awaiting_live')
  assert.equal(byKey.CRCLUSDT.reason, 'no_forecast')
  for (const key of ['ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'ORCLUSDT', 'AVGOUSDT', 'HOODUSDT', 'CRCLUSDT']) {
    assert.equal(byKey[key].valid, false, `${key} is not a tradable forecast`)
    assert.equal(byKey[key].direction, 'flat')
    assert.equal(byKey[key].predictionId, null)
  }
  assert.equal(view.forecasts.some(row => ['NVDAUSDT', 'DOGEUSDT', '600519', 'SH000001'].includes(row.key)), false, 'status forecasts cover only the model targets')

  // macroStatusView and prepareMacro agree on the covered set/keys.
  assert.deepEqual(sorted(view.coverage.keys), sorted(prep.covered))
})

test('legacy 4-coin deploy without symbols (or with empty/invalid symbols) keeps the old coverage/predictionIds/sizes', async () => {
  const legacyDeploy = { active: true, version: FULL_VERSION, modelPath: 'models/model.pt', profiles: ['4h', '8h', '12h', '24h'], threshold: THRESHOLD, days: 7 }
  const rows = [
    fc({ symbol: 'BTCUSDT', ts: ISO(TS1), confidence: 0.25, prob: 0.70 }),
    fc({ symbol: 'ETHUSDT', ts: ISO(TS1), direction: 'short', prob: 0.27, confidence: 0.23, price: 3000 }),
    fc({ symbol: 'SOLUSDT', ts: ISO(TS1), confidence: 0.20, prob: 0.66, price: 56 }),
    fc({ symbol: 'BNBUSDT', ts: ISO(TS1), confidence: 0.30, prob: 0.80, price: 500 }),
    // A fullmarket row must not leak into the old deploy's coverage.
    fc({ symbol: 'RKLBUSDT', ts: ISO(TS1), confidence: 0.50, prob: 0.90 }),
  ]
  seed({ deploy: legacyDeploy, rows })
  // No symbols/universe keys at all -> MTF_SYMBOLS fallback.
  assert.deepEqual(macro.macroTargets(DEFS).map(t => t.symbol), ['BTC', 'ETH', 'SOL', 'BNB'])
  assert.equal(macro.macroDeployBases(legacyDeploy), null)
  // Empty / unusable lists also fall back (old deploy with an empty symbols array).
  assert.equal(macro.macroDeployBases({ ...legacyDeploy, symbols: [] }), null)
  assert.equal(macro.macroDeployBases({ ...legacyDeploy, symbols: ['not a symbol!'] }), null)

  const prep = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: NOW })
  assert.equal(prep.enabled, true)
  assert.deepEqual(sorted(prep.covered), ['BNBUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'], 'old deploy covers exactly the 4 crypto majors')
  assert.deepEqual(sorted(prep.signals.keys()), ['BNBUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'])
  assert.equal(prep.signals.has('RKLBUSDT'), false, 'RKLB is covered only when the deploy lists it')
  assert.equal(prep.signals.get('BTCUSDT').predictionId, `macro_4h_${SLOT}_BTC`)
  assert.equal(prep.signals.get('ETHUSDT').predictionId, `macro_4h_${SLOT}_ETH`)
  assert.ok(Math.abs(prep.signals.get('BTCUSDT').size - (0.3 + 0.6 * 0.25)) < 1e-12)
  assert.ok(Math.abs(prep.signals.get('ETHUSDT').size + (0.3 + 0.6 * 0.23)) < 1e-12)
  assert.deepEqual(prep.staleKeys, [])
  // RKLB/ORCL/NVDA in the same pool stay classic.
  assert.equal(prep.covered.has('RKLBUSDT'), false)
  assert.equal(prep.covered.has('ORCLUSDT'), false)
  assert.equal(prep.covered.has('NVDAUSDT'), false)

  // Status view lists only the 4 legacy targets and the old coverage keys.
  const view = macro.macroStatusView({ cfg: provider.resolveYuanxiConfig(config()), defs: DEFS, now: NOW })
  assert.equal(view.forecasts.length, 4)
  assert.deepEqual(sorted(view.coverage.keys), ['BNBUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'])
  assert.equal(view.macro.validSignals, 4)

  // `deploy.universe` is accepted as the alias when `symbols` is absent.
  seed({
    deploy: { ...legacyDeploy, universe: ['RKLBUSDT', 'ORCLUSDT'] },
    rows: [
      fc({ symbol: 'RKLBUSDT', ts: ISO(TS1), direction: 'short', prob: 0.30, confidence: 0.30 }),
      fc({ symbol: 'ORCLUSDT', ts: ISO(TS1), confidence: 0.30, prob: 0.72 }),
    ],
  })
  const viaUniverse = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: NOW })
  assert.deepEqual(sorted(viaUniverse.covered), ['ORCLUSDT', 'RKLBUSDT'])
  assert.deepEqual(sorted(viaUniverse.signals.keys()), ['ORCLUSDT', 'RKLBUSDT'])
  assert.equal(viaUniverse.staleKeys.length, 0)
  assert.equal(viaUniverse.signals.get('RKLBUSDT').predictionId, `macro_4h_${SLOT}_RKLB`)
})

test('only covered symbols use the model signal; non-covered symbols still go through the classic combiner', async () => {
  seed({ deploy: FULL_DEPLOY, rows: FULL_ROWS })
  const yx = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: NOW })
  const combined = { net: 0.9, direction: 'long', contributions: [{ id: 'trend', family: 'trend', direction: 1, score: 0.9 }] }
  const decide = (key, extra = {}) => {
    const def = engine.defOf(key)
    return composeEntryDecision({
      def,
      combined,
      threshold: 0.24,
      overlay: null,
      marketSession: { netMult: 1 },
      yx,
      features: { price: 100, atr: 2 },
      planTuning: {},
      ...extra,
    })
  }
  const policy = (decision, { key, hasPosition = false, neverSeen = false } = {}) => modelUpdatePolicy({
    info: yuanxiInstrumentInfo({ yx, yxCovered: decision.yxCovered, yxSignal: decision.yxSignal, yxValid: decision.yxValid, yxPrimary: decision.yxPrimary }),
    signal: decision,
    direction: decision.direction,
    hasPosition,
    neverSeen,
    stalePolicy: 'flatten',
    frozen: false,
  })

  // ---- covered + valid model signal: the model owns direction/size even when classic disagrees ----
  const rklb = decide('RKLBUSDT', { overlay: { adjust: { RKLBUSDT: 0.5 } } })
  assert.equal(rklb.yxCovered, true)
  assert.equal(rklb.yxValid, true)
  assert.equal(rklb.yxPrimary, true)
  assert.equal(rklb.engine, 'yuanxi')
  assert.equal(rklb.direction, 'short', 'model short overrides the +0.9 classic long')
  assert.ok(rklb.net < 0)
  assert.equal(rklb.modelVersion, FULL_VERSION)
  assert.ok(rklb.llmAdjustIgnored, 'LLM per-symbol adjust is ignored for model-owned covered symbols')
  assert.deepEqual(policy(rklb, { key: 'RKLBUSDT' }), { direction: 'short', closeOnly: false, closeReason: null })

  const btc = decide('BTCUSDT')
  assert.equal(btc.engine, 'yuanxi')
  assert.equal(btc.direction, 'long')
  assert.ok(btc.net > 0)

  // ---- covered but no valid signal (stale/lowConf/expired/...): no classic entry, stalePolicy decides ----
  const eth = decide('ETHUSDT')
  assert.equal(eth.yxCovered, true)
  assert.equal(eth.yxValid, false)
  assert.equal(eth.yxPrimary, true)
  assert.equal(eth.engine, 'yuanxi', 'covered symbols stay model-owned even when the forecast is stale')
  assert.deepEqual(policy(eth, { key: 'ETHUSDT' }), { direction: null, closeOnly: false, closeReason: null }, 'no new entry from the classic score')
  assert.deepEqual(policy(eth, { key: 'ETHUSDT', hasPosition: true }), { direction: null, closeOnly: true, closeReason: 'model-unavailable' }, 'existing position flattened under stalePolicy=flatten')
  // neverSeen grace: do not flatten before the model has been seen for this symbol.
  assert.deepEqual(policy(eth, { key: 'ETHUSDT', hasPosition: true, neverSeen: true }), { direction: null, closeOnly: false, closeReason: null })

  // ---- non-covered: classic D-01 still decides (no model override, no model stale policy) ----
  for (const key of ['NVDAUSDT', 'DOGEUSDT']) {
    const classic = decide(key)
    assert.equal(classic.yxCovered, false, `${key} not covered`)
    assert.equal(classic.yxValid, false)
    assert.equal(classic.yxPrimary, false)
    assert.equal(classic.engine, 'classic', `${key} uses the classic combiner`)
    assert.equal(classic.direction, 'long')
    assert.equal(classic.net, 0.9)
    assert.equal(classic.modelVersion, null)
    assert.equal(yuanxiInstrumentInfo({ yx, yxCovered: classic.yxCovered, yxSignal: classic.yxSignal, yxValid: classic.yxValid, yxPrimary: classic.yxPrimary }), null)
    assert.deepEqual(policy(classic, { key }), { direction: 'long', closeOnly: false, closeReason: null }, `${key} classic entry is not blocked by the model bridge`)
  }
  // A covered valid model signal and a non-covered classic signal coexist on the same tick:
  // covered stale = no entry, covered valid = model direction, non-covered = classic.
  assert.equal(eth.engine, 'yuanxi')
  assert.equal(decide('NVDAUSDT').engine, 'classic')

  // autoFallback=true with some signals present: still no all-classic handover.
  const auto = await provider.prepareYuanxi({ config: config({ autoFallback: true }), defs: DEFS, now: NOW })
  assert.equal(auto.enabled, true)
  assert.deepEqual(auto.fallback, { active: false, from: 'macro', to: 'rules', reason: null })
  assert.equal(auto.signals.size, 3)
  assert.equal(auto.covered.size, 10)
})

test('172-symbol full-market pool (collector universe.json shape): all covered, unique predictionIds, provider stays fast', async () => {
  const STATIC = ['BTC', 'ETH', 'SOL', 'BNB', 'RKLB', 'ORCL', 'CRCL', 'HOOD', 'SOXL', 'SOXS', 'SNDK', 'SKHYNIX', 'ANTHROPIC', 'XAU', 'XAG', 'CL']
  const KIND = { BTC: 'crypto', ETH: 'crypto', SOL: 'crypto', BNB: 'crypto', SOXL: 'etf', SOXS: 'etf', XAU: 'commodity', XAG: 'commodity', CL: 'commodity' }
  const bases = [...STATIC, ...Array.from({ length: 172 - STATIC.length }, (_, i) => `SYM${String(i).padStart(3, '0')}`)]
  assert.equal(bases.length, 172)
  const symbols = bases.map(base => ({ key: `${base}USDT`, base, kind: KIND[base] ?? 'stock', venue: 'okx', instId: `${base}-USDT-SWAP` }))
  writeJson(UNIVERSE_FILE, { schema: 'fullmarket.universe.v1', count: { symbols: 172 }, symbols, universe: symbols })
  market.resetFullmarketCacheForTests()

  const keys = bases.map(base => `${base}USDT`)
  const defs = keys.map(key => engine.defOf(key))
  assert.equal(defs.filter(Boolean).length, 172)
  assert.equal(engine.defOf('SYM000USDT').market, 'us')
  assert.equal(engine.defOf('SYM000USDT').kind, 'stock')
  assert.equal(engine.defOf('SOXLUSDT').kind, 'etf')
  assert.equal(engine.defOf('XAUUSDT').market, 'commodity')
  assert.equal(engine.defOf('BTCUSDT').market, 'crypto')
  // Panel pool list (snapshot.library source) carries all 172 dynamic symbols,
  // deduped with the curated UNIVERSE.
  const library = engine.libraryDefinitions()
  const libraryKeys = new Set(library.map(def => def.key))
  assert.equal(libraryKeys.size, library.length, 'library keys are unique')
  for (const key of keys) assert.ok(libraryKeys.has(key), `${key} visible in the panel pool list`)
  assert.equal(engine.libraryDefinitions().length, library.length)

  const rows = bases.map((base, i) => fc({
    symbol: `${base}USDT`, ts: ISO(TS1), confidence: 0.30,
    direction: i % 2 === 0 ? 'long' : 'short', prob: i % 2 === 0 ? 0.65 : 0.35,
  }))
  // A row for a symbol outside deploy.symbols, plus a warmup row: both ignored.
  rows.push(fc({ symbol: 'GHOSTUSDT', ts: ISO(TS1), confidence: 0.5, prob: 0.9 }))
  rows.push(fc({ symbol: 'RKLBUSDT', source: 'warmup', ts: ISO(TS2), confidence: 0.5, prob: 0.9, direction: 'long' }))
  const deploy = { ...FULL_DEPLOY, version: FULL_VERSION, symbols: [...bases, 'GHOST'] } // GHOST not in D-01 defs -> dropped
  seed({ deploy, rows })

  const startedAt = globalThis.performance?.now?.() ?? Date.now()
  const prep = await provider.prepareYuanxi({ config: config(), defs, now: NOW })
  const view = macro.macroStatusView({ cfg: provider.resolveYuanxiConfig(config()), defs, now: NOW })
  const elapsedMs = (globalThis.performance?.now?.() ?? Date.now()) - startedAt

  assert.equal(prep.covered.size, 172)
  assert.equal(prep.signals.size, 172)
  assert.deepEqual(prep.staleKeys, [])
  assert.equal(prep.covered.has('GHOSTUSDT'), false)
  assert.equal(prep.signals.has('GHOSTUSDT'), false)
  const ids = [...prep.signals.values()].map(sig => sig.predictionId)
  assert.equal(new Set(ids).size, 172, 'every covered symbol gets a unique predictionId')
  assert.equal(ids.includes(`macro_4h_${SLOT}_RKLB`), true)
  assert.equal(ids.includes(`macro_4h_${SLOT}_ORCL`), true)
  assert.equal(ids.includes(`macro_4h_${SLOT}_SYM000`), true)
  assert.equal(prep.signals.get('RKLBUSDT').direction, 'long') // index 4 -> even
  assert.equal(prep.signals.get('ORCLUSDT').direction, 'short') // index 5 -> odd
  assert.equal(prep.signals.get('SYM000USDT').direction, 'long') // index 16 -> even
  assert.equal(view.forecasts.length, 172)
  assert.equal(view.coverage.keys.length, 172)
  assert.equal(view.coverage.covered.length, 172)
  // Calibrated view: effective = top20 long + bottom20 short (70), not all 172
  // raw-valid rows. Raw coverage is tracked separately by `covered`.
  assert.equal(view.macro.validSignals, 70)
  assert.equal(view.lastError, null)
  assert.equal(view.forecasts.every(row => row.covered === true && row.predictionId), true, 'all 172 raw forecasts are covered')
  const effective = view.forecasts.filter(row => row.valid === true)
  assert.equal(effective.length, 70, 'effective/calibrated rows = highConf top+bottom')
  assert.equal(effective.filter(row => row.direction === 'long').length, 35, 'calibrated longs are valid too')
  assert.equal(effective.filter(row => row.direction === 'short').length, 35, 'calibrated shorts are valid')
  assert.equal(view.forecasts.filter(row => row.highConf === true).length, 70)
  // Provider-level only (no bars/network/classic evaluate): 344 reads of 172 rows
  // must stay well inside the 20s tick budget; generous bound to avoid flakes.
  assert.ok(elapsedMs < 2000, `172-target prepare+status took ${elapsedMs.toFixed(1)}ms (expected < 2000ms)`)
})

test('single-character base OUSDT (172nd fullmarket symbol): defOf/macroTargets/prepareYuanxi cover it (no 171 classic leak)', async () => {
  // The real collector universe.json contains OUSDT (base "O"). Both the def
  // regex (engine.defOf) and macro target regex must accept base length 1.
  const oDef = engine.defOf('OUSDT')
  assert.ok(oDef, 'engine.defOf(OUSDT) must not drop the 172nd symbol')
  assert.equal(oDef.key, 'OUSDT')
  assert.equal(oDef.symbol, 'OUSDT')
  assert.equal(oDef.label, 'O')
  assert.equal(oDef.market, 'crypto')

  const oDeploy = { ...FULL_DEPLOY, symbols: [...FULL_DEPLOY.symbols, 'OUSDT'] }
  const defs = [...DEFS, oDef]
  assert.deepEqual(macro.macroDeployBases({ symbols: ['OUSDT'] }), ['O'])
  const targets = macro.macroTargets(defs, { deploy: oDeploy })
  const oTarget = targets.find(t => t.key === 'OUSDT')
  assert.ok(oTarget, 'OUSDT is a covered macro target')
  assert.equal(oTarget.symbol, 'O', 'forecast rows map via normalizeBase -> O')
  assert.equal(targets.length, 11)
  assert.equal(targets.filter(t => t.key === 'OUSDT').length, 1, 'one base -> one target')

  // Integration: covered + live signal for OUSDT under a control mode; it is not
  // in staleKeys/non-covered and would not fall through to classic.
  seed({ deploy: oDeploy, rows: [...FULL_ROWS, fc({ symbol: 'OUSDT', ts: ISO(TS1), confidence: 0.30, prob: 0.72, direction: 'long' })] })
  const prep = await provider.prepareYuanxi({ config: config({ controlMode: 'model_only' }), defs, now: NOW })
  assert.equal(prep.enabled, true)
  assert.equal(prep.covered.has('OUSDT'), true)
  assert.equal(prep.covered.size, 11, '10 prior targets + OUSDT')
  const sig = prep.signals.get('OUSDT')
  assert.ok(sig, 'OUSDT gets a valid model signal')
  assert.equal(sig.direction, 'long')
  assert.equal(sig.predictionId, `macro_4h_${SLOT}_O`)
  assert.equal(prep.staleKeys.includes('OUSDT'), false)
  // 172-target shape: 171 prior + OUSDT all covered when deploy lists all 172.
  const keys172 = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'OUSDT', ...Array.from({ length: 167 }, (_, i) => `SYM${String(i).padStart(3, '0')}USDT`)]
  const defs172 = keys172.map(key => engine.defOf(key))
  assert.equal(defs172.filter(Boolean).length, 172, 'all 172 keys resolve to defs (incl. OUSDT)')
  const t172 = macro.macroTargets(defs172, { deploy: { symbols: keys172 } })
  assert.equal(t172.length, 172, 'macroTargets covers all 172 (incl. OUSDT)')
  assert.ok(t172.some(t => t.key === 'OUSDT' && t.symbol === 'O'))
})
