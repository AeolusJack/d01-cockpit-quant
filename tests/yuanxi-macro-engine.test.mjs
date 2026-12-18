/**
 * engine='macro' main-engine adapter tests (offline, temp D01_STATE_DIR).
 *
 * A temp macro state dir is populated with the REAL macro state layout:
 *   deploy.json / live/forecasts.jsonl / live/status.json / report.json / models/*.pt
 * Warmup rows, low-confidence rows, the wrong profile, the wrong slot, future
 * `ts` rows and expired rows are all present and must never become signals.
 *
 * D01_STATE_DIR is installed BEFORE importing provider/macro (paths.js caches
 * its root at import time); the temp tree is removed on exit.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-yuanxi-macro-engine-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* best effort */ } })

const provider = await import('../packages/d01-quant/quant/yuanxi/provider.js')
const macro = await import('../packages/d01-quant/quant/yuanxi/macro.js')
const { convictionFromSize } = await import('../packages/d01-quant/quant/yuanxi/protocol.js')
const { MTF_TIMEFRAMES } = await import('../packages/d01-quant/quant/yuanxi/mtf-collector.js')

const ROOT_INDEX = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
const SCRIPT_INDEX = readFileSync(new URL('../scripts/yuanshi-control.mjs', import.meta.url), 'utf8')
const RUNNER_SOURCE = readFileSync(new URL('../scripts/yuanshi-paper-runner.mjs', import.meta.url), 'utf8')

const H = 3600_000
const MIN = 60_000
const TF = '4h'
const SPAN = 4 * H
const SLOT = Date.UTC(2026, 11, 18, 8, 0, 0) // 2026-12-18T08:00:00Z (UTC 4h/8h/12h/24h boundary)
const ENTRY_MS = SLOT - 1 // live.py writes entryMs = boundary - 1ms (Binance close_time)
const NOW = SLOT + 5 * MIN // after ts and grace (180s), well inside the 4h slot
const GRACE_MS = 30_000
const TS1 = SLOT + 180_000 // 08:03:00Z
const TS2 = SLOT + 240_000 // 08:04:00Z
const BASE_VERSION = 'ys-macro-20261217-191405'
const FT_OLD = 'ys-macro-ft-20261217-191516'
const FT_NEW = 'ys-macro-ft-20261218-064452'
const THRESHOLD = 0.1928419
const DEPLOY = {
  active: true,
  version: FT_NEW,
  modelPath: 'models/ft-20261218-064452.pt',
  profiles: ['4h', '8h', '12h', '24h'],
  threshold: THRESHOLD,
  thresholdTier: '20',
  initialCapital: 100000,
  startedAt: '2026-12-17T19:14:51.218Z',
  updatedAt: '2026-12-18T06:44:50Z',
  source: 'manual',
  days: 7,
  lastFineTuneAt: '2026-12-18T06:44:50Z',
}
const DEFS = [
  { key: 'BTCUSDT', label: 'BTC', symbol: 'BTCUSDT', market: 'crypto', kind: 'perp' },
  { key: 'ETHUSDT', label: 'ETH', symbol: 'ETHUSDT', market: 'crypto', kind: 'perp' },
  { key: 'SOLUSDT', label: 'SOL', symbol: 'SOLUSDT', market: 'crypto', kind: 'perp' },
  { key: 'BNBUSDT', label: 'BNB', symbol: 'BNBUSDT', market: 'crypto', kind: 'perp' },
  { key: 'NVDAUSDT', label: 'NVDA', symbol: 'NVDAUSDT', market: 'us', kind: 'perp' },
  { key: '600519', label: '600519', zh: '贵州茅台', market: 'cn', kind: 'stock' },
  { key: 'SH000001', label: 'SH', market: 'cn', kind: 'index' },
]

const iso = ms => new Date(ms).toISOString()
// The adapter reads <D01_STATE_DIR>/state/yuanxi/macro (stateDir() is fixed at
// import time), so every scenario seeds this single temp macro dir.
const MACRO_DIR = join(ROOT, 'state', 'yuanxi', 'macro')
const macroDirOf = () => MACRO_DIR
const writeJson = (file, value) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify(value, null, 2)) }
const writeText = (file, text) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text) }
const writeForecasts = rows => writeText(join(MACRO_DIR, 'live', 'forecasts.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n')

function fc(overrides = {}) {
  return {
    ts: iso(TS1), version: FT_NEW, modelVersion: FT_NEW,
    symbol: 'BTCUSDT', profile: '4h|1',
    entryMs: ENTRY_MS, validUntilMs: ENTRY_MS + SPAN, exitMs: ENTRY_MS + SPAN,
    prob: 0.72, direction: 'long', confidence: 0.22, highConf: true, traded: false,
    price: 60000, source: 'live', thresholdUsed: THRESHOLD,
    ...overrides,
  }
}

const LIVE_ROWS = [
  // BTC: two eligible live rows; the NEWER ts (TS2 => confidence .245) must win.
  fc({ symbol: 'BTCUSDT', ts: iso(TS1), prob: 0.72, confidence: 0.22 }),
  fc({ symbol: 'BTCUSDT', ts: iso(TS2), prob: 0.70, confidence: 0.245 }),
  // ETH: short, eligible.
  fc({ symbol: 'ETHUSDT', ts: iso(TS1), prob: 0.27, confidence: 0.23, direction: 'short', price: 3000 }),
  // BNB: long, eligible.
  fc({ symbol: 'BNBUSDT', ts: iso(TS1), prob: 0.80, confidence: 0.30, price: 500 }),
  // SOL: live but NOT high-confidence -> no signal.
  fc({ symbol: 'SOLUSDT', ts: iso(TS1), prob: 0.443, confidence: 0.30, direction: 'short', highConf: false, price: 56.08 }),
  // warmup rows at the SAME slot/profile with highConf + high confidence: never eligible.
  fc({ symbol: 'SOLUSDT', ts: iso(TS1), prob: 0.90, confidence: 0.40, highConf: true, source: 'warmup' }),
  fc({ symbol: 'BTCUSDT', ts: iso(TS2), prob: 0.10, confidence: 0.40, highConf: true, source: 'warmup' }),
  // other profile (8h|1) at the same boundary: must not leak into the 4h view.
  fc({ symbol: 'SOLUSDT', profile: '8h|1', prob: 0.95, confidence: 0.45, highConf: true }),
  // other slot for the same profile.
  fc({ symbol: 'SOLUSDT', entryMs: SLOT - SPAN - 1, validUntilMs: SLOT - 1, ts: iso(SLOT - SPAN + 180_000), prob: 0.95, confidence: 0.45, highConf: true }),
]
const SOL_VALID = fc({ symbol: 'SOLUSDT', ts: iso(TS2), prob: 0.66, confidence: 0.20, highConf: true, price: 56.08 })
const BTC_FUTURE = fc({ symbol: 'BTCUSDT', ts: iso(NOW + MIN), prob: 0.95, confidence: 0.45, highConf: true })

/** Seed the temp macro state dir: deploy/live status/report/models/forecasts. */
function seedRoot(_name, { deploy = DEPLOY, rows = LIVE_ROWS, withModels = true } = {}) {
  const dir = MACRO_DIR
  // Every scenario starts from a clean models dir so named checkpoints created
  // by one test never leak into another test's version list.
  rmSync(join(dir, 'models'), { recursive: true, force: true })
  writeJson(join(dir, 'deploy.json'), deploy)
  writeJson(join(dir, 'live', 'status.json'), {
    ok: true, running: true, pid: 12580, state: 'running', startedAt: '2026-12-18T06:44:22Z',
    endsAt: '2026-12-25T06:44:22Z', days: 7, intervalSec: 30, lastTickAt: '2026-12-18T07:58:34Z',
    nextTickAt: '2026-12-18T08:03:00Z', ticks: 30, modelVersion: deploy.version, deployed: true,
    forecasts: 0, outcomes: 0, trades: 0, closedTrades: 0, openPositions: 0, equity: 100000,
    initialCapital: 100000, returnPct: 0, accuracy: null, highConfAccuracy: null, highConfCoverage: null,
    highConfSamples: 0, experienceSamples: 0, evolution: { rounds: 3, accepted: 2, rejected: 1 },
    lastFineTuneAt: '2026-12-18T06:44:50Z', lastError: null, note: 'macro paper account',
  })
  writeJson(join(dir, 'report.json'), {
    ok: true, version: BASE_VERSION, kind: 'macro', family: 'yuanshi-macro',
    data: { profiles: ['4h|1', '8h|1', '12h|1', '24h|1'], symbols: ['BTC', 'ETH', 'SOL', 'BNB'] },
    confidence: { threshold: THRESHOLD, tiers: { 10: { threshold: 0.12 }, 20: { threshold: THRESHOLD }, 30: { threshold: 0.06 } } },
    overall: { acc: 0.561, netMean: 0.0012, highConfAcc: 0.578, highConfCoverage: 0.177, samples: 656 },
  })
  if (withModels) {
    mkdirSync(join(dir, 'models'), { recursive: true })
    for (const file of ['model.pt', 'ft-20261217-191516.pt', 'ft-20261218-064452.pt', 'best.pt', 'last.pt']) {
      writeFileSync(join(dir, 'models', file), `fake-weights:${file}`)
    }
  }
  writeForecasts(rows)
  return ROOT
}

const config = (overrides = {}) => ({
  yuanxi: {
    enabled: true, engine: 'macro', mode: 'primary', timeframe: TF, horizonBars: 1,
    graceSec: 30, stalePolicy: 'flatten', autoFallback: false, fallbackEngine: 'rules',
    baseUrl: 'http://127.0.0.1:8787', prewindowMin: 58, settleDelayMin: 120,
    ...overrides,
  },
})

// ---------------------------------------------------------------------------
// Normalization / model versions
// ---------------------------------------------------------------------------

test('normalizeYuanxiEngine/resolve: macro is canonical; existing engines unchanged; macro profile/horizon config resolves', () => {
  assert.equal(provider.normalizeYuanxiEngine('macro'), 'macro')
  assert.equal(provider.normalizeYuanxiEngine('unified'), 'yuanshi')
  assert.equal(provider.normalizeYuanxiEngine('yuanshi'), 'yuanshi')
  assert.equal(provider.normalizeYuanxiEngine('mtf'), 'mtf')
  assert.equal(provider.normalizeYuanxiEngine('ys'), 'ys')
  assert.equal(provider.normalizeYuanxiEngine('rules'), 'rules')
  assert.equal(provider.normalizeYuanxiEngine('bogus'), 'yuanshi')
  const cfg = provider.resolveYuanxiConfig(config())
  assert.equal(cfg.engine, 'macro')
  assert.equal(cfg.timeframe, '4h')
  assert.equal(cfg.horizonBars, 1)
  assert.equal(cfg.autoFallback, false)
  assert.equal(cfg.stalePolicy, 'flatten')
  for (const tf of ['4h', '8h', '12h', '24h']) {
    assert.equal(provider.resolveYuanxiConfig(config({ timeframe: tf })).timeframe, tf)
    assert.equal(typeof MTF_TIMEFRAMES[tf], 'number')
  }
  // the macro entry in the config allowlist + route wiring is present
  assert.match(ROOT_INDEX, /body\.engine === 'macro' \|\| body\.engine === 'mtf'/, 'yuanxi/config accepts engine=macro (stored as macro)')
  assert.match(ROOT_INDEX, /endpoint\('yuanxi\/macro\/deploy'/)
  // control script accepts --engine macro, skips service/training, and the runner ticks at 20s
  assert.match(SCRIPT_INDEX, /engineRaw === 'macro' \? 'macro'/)
  assert.match(SCRIPT_INDEX, /if \(engine !== 'rules' && engine !== 'macro'\) await startService\(\)/)
  assert.match(SCRIPT_INDEX, /engine === 'macro'\) \{[\s\S]{0,700}engine: 'macro', timeframe, horizonBars/)
  assert.match(RUNNER_SOURCE, /if \(yx\.engine === 'macro'\) return 20/)
})

test('macroModelsForStatus lists baseline + fine-tunes, marks the deployed one active, excludes best/last aliases', () => {
  seedRoot('models')
  const paths = macro.macroPaths()
  const deploy = JSON.parse(readFileSync(paths.deploy, 'utf8'))
  const report = JSON.parse(readFileSync(paths.report, 'utf8'))
  const models = macro.macroModelsForStatus({ deploy, report, modelsDir: paths.modelsDir, now: NOW })
  assert.equal(models.length, 3, 'baseline + 2 fine-tunes (best.pt/last.pt are aliases, not listed)')
  const byVersion = Object.fromEntries(models.map(m => [m.version, m]))
  assert.deepEqual(Object.keys(byVersion).sort(), [BASE_VERSION, FT_NEW, FT_OLD].sort())
  assert.equal(models[0].version, FT_NEW, 'active model is first')
  for (const m of models) {
    assert.equal(m.kind, 'macro')
    assert.equal(m.source, 'macro')
    assert.deepEqual(m.profiles, ['4h', '8h', '12h', '24h'])
    assert.equal(m.gate.passed, true)
    assert.equal(m.gate.note, 'macro deploy/fine-tune gate')
    assert.ok(Date.parse(m.created_at) > 0, `${m.version} created_at ISO from mtime`)
    assert.match(m.modelPath, /^models\/.+\.pt$/)
    assert.equal(m.version.includes('best'), false)
    assert.equal(m.version.includes('last'), false)
  }
  const active = byVersion[FT_NEW]
  assert.equal(active.active, true)
  assert.equal(active.status, 'active')
  assert.equal(active.modelPath, 'models/ft-20261218-064452.pt')
  const base = byVersion[BASE_VERSION]
  assert.equal(base.active, false)
  assert.equal(base.status, 'archived')
  assert.equal(base.parent, null)
  assert.equal(base.modelPath, 'models/model.pt')
  assert.equal(base.metrics.overall_acc, 0.561)
  const old = byVersion[FT_OLD]
  assert.equal(old.status, 'archived')
  assert.equal(old.parent, BASE_VERSION)
  assert.equal(old.modelPath, 'models/ft-20261217-191516.pt')

  // deploy version whose modelPath file is absent still appears (active)
  const ghost = macro.macroModelsForStatus({ deploy: { ...deploy, version: 'ys-macro-ft-ghost', modelPath: 'models/ft-ghost.pt', active: true }, report, modelsDir: paths.modelsDir, now: NOW })
  assert.equal(ghost[0].version, 'ys-macro-ft-ghost')
  assert.equal(ghost[0].active, true)
  assert.equal(ghost[0].created_at, null)
  // inactive deploy: nothing is active
  const off = macro.macroModelsForStatus({ deploy: { ...deploy, active: false }, report, modelsDir: paths.modelsDir, now: NOW })
  assert.equal(off.every(m => m.active === false && m.status === 'archived'), true)
  // missing models dir + missing deploy/report -> empty, no throw
  assert.deepEqual(macro.macroModelsForStatus({ deploy: null, report: null, modelsDir: join(ROOT, 'nope'), now: NOW }), [])
})

// ---------------------------------------------------------------------------
// prepareYuanxi(engine=macro): live-only, high-confidence-only, slot mapping
// ---------------------------------------------------------------------------

test('prepareYuanxi engine=macro: only high-confidence LIVE rows at entryMs=slot-1 become signals; warmup/lowConf/other profile/other slot/future ts are ignored', async () => {
  const root = seedRoot('engine')
  macro.resetMacroRuntimeForTests()
  const cfg = provider.resolveYuanxiConfig(config())

  // BEFORE the SOL high-confidence row is appended: BTC(latest)+ETH+BNB signal, SOL stale
  const before = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: NOW })
  assert.equal(before.enabled, true)
  assert.equal(before.engine, 'macro')
  assert.equal(before.venue, 'binance')
  assert.deepEqual([...before.covered].sort(), ['BNBUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'], 'only BTC/ETH/SOL/BNB covered')
  assert.deepEqual([...before.signals.keys()].sort(), ['BNBUSDT', 'BTCUSDT', 'ETHUSDT'])
  assert.deepEqual(before.staleKeys, ['SOLUSDT'], 'low-confidence SOL is stale, not flat')
  assert.equal(before.signals.has('NVDAUSDT'), false)
  assert.equal(before.signals.has('600519'), false)
  assert.deepEqual([...before.neverSeen], [])
  // no signal for SOL even though warmup+other-profile rows for SOL are highConf
  assert.equal(before.signals.get('BTCUSDT').forecast.up, 0.70, 'latest live row wins (not the warmup/BTC row with up=0.10)')
  assert.equal(before.error, undefined)
  assert.deepEqual(before.fallback, { active: false, from: 'macro', to: 'rules', reason: null })
  assert.equal(before.status.engine, 'macro')
  assert.equal(before.status.activeVersion, FT_NEW)
  assert.equal(before.status.deployed, true)
  assert.equal(before.status.loopRunning, true)
  assert.equal(before.status.liveState, 'running')
  assert.equal(before.status.timeframe, '4h')
  assert.equal(before.status.horizonBars, 1)
  assert.equal(before.status.nextEntryMs, SLOT + SPAN)
  assert.equal(before.status.threshold, THRESHOLD)

  // append an eligible high-confidence live SOL row -> all 4 signal
  const rows = [...LIVE_ROWS, SOL_VALID, BTC_FUTURE]
  writeForecasts(rows)
  const all = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: NOW })
  assert.deepEqual([...all.signals.keys()].sort(), ['BNBUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'])
  assert.deepEqual(all.staleKeys, [])
  assert.equal(all.error, undefined)

  // ---- exact signal mapping (mtf-compatible) ----
  const btc = all.signals.get('BTCUSDT')
  const btcAbs = 0.3 + 0.6 * 0.245 // confidence of the newest BTC live row
  const btcConv = convictionFromSize(btcAbs)
  assert.equal(btc.direction, 'long')
  assert.ok(Math.abs(btc.size - btcAbs) < 1e-12)
  assert.ok(Math.abs(btc.conviction - btcConv) < 1e-12)
  assert.ok(Math.abs(btc.net - btcConv) < 1e-12)
  assert.ok(Math.abs(btc.modelNet - 2 * 0.245) < 1e-12)
  assert.equal(btc.modelVersion, FT_NEW)
  assert.equal(btc.predictionId, `macro_4h_${SLOT}_BTC`)
  assert.equal(btc.entryMs, SLOT, 'engine entry is the slot boundary, not the row close_time')
  assert.equal(btc.validUntilMs, SLOT + SPAN + GRACE_MS)
  assert.equal(btc.late, false)
  assert.equal(btc.forecast.entry_ms, SLOT)
  assert.equal(btc.forecast.exit_ms, SLOT + SPAN)
  assert.equal(btc.forecast.made_at, TS2)
  assert.equal(btc.forecast.model_version, FT_NEW)
  assert.equal(btc.forecast.direction, 'long')
  assert.equal(btc.forecast.size, btc.size)
  assert.equal(btc.forecast.net, btc.net)
  assert.equal(btc.forecast.up, 0.70, 'up = probability')
  assert.ok(Math.abs(btc.forecast.down - 0.30) < 1e-12, 'down = 1 - probability')
  assert.equal(btc.forecast.prediction_id, btc.predictionId)
  assert.equal(btc.forecast.timeframe, '4h')
  assert.equal(btc.forecast.horizon_bars, 1)
  assert.equal(btc.forecast.late, false)
  assert.equal(btc.forecast.source, 'macro_live')

  const eth = all.signals.get('ETHUSDT')
  const ethAbs = 0.3 + 0.6 * 0.23
  const ethConv = convictionFromSize(ethAbs)
  assert.equal(eth.direction, 'short')
  assert.ok(Math.abs(eth.size + ethAbs) < 1e-12, 'short size is negative')
  assert.ok(Math.abs(eth.net + ethConv) < 1e-12, 'short net is negative')
  assert.ok(Math.abs(eth.modelNet + 2 * 0.23) < 1e-12)
  assert.equal(eth.forecast.up, 0.27)
  assert.ok(Math.abs(eth.forecast.down - 0.73) < 1e-12)
  assert.equal(eth.predictionId, `macro_4h_${SLOT}_ETH`)
  // sizes stay within [0.30, 0.60] so conviction clears the 0.24 entry bar and risk bias stays sane
  for (const sig of all.signals.values()) {
    assert.ok(Math.abs(sig.size) >= 0.3 - 1e-12 && Math.abs(sig.size) <= 0.6 + 1e-12)
    assert.ok(sig.conviction >= 0.24 && sig.conviction <= 1)
  }
  const bnb = all.signals.get('BNBUSDT')
  assert.ok(Math.abs(bnb.size - (0.3 + 0.6 * 0.30)) < 1e-12)
  const sol = all.signals.get('SOLUSDT')
  assert.ok(Math.abs(sol.size - (0.3 + 0.6 * 0.20)) < 1e-12)
  assert.equal(sol.direction, 'long')
  // future-ts BTC_FUTURE row did not override the valid BTC signal (it is ignored until its ts)
  assert.equal(btc.forecast.up, 0.70)
})

test('prepareYuanxi engine=macro: deploy inactive/missing, wrong horizon/profile, before ts, expiry and low confidence produce stale/empty with clear errors', async () => {
  // ---- deploy.active=false ----
  seedRoot('inactive', { deploy: { ...DEPLOY, active: false } })
  macro.resetMacroRuntimeForTests()
  const off = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: NOW })
  assert.equal(off.enabled, true, 'autoFallback=false keeps the bridge enabled (stalePolicy handles covered symbols)')
  assert.equal(off.engine, 'macro')
  assert.equal(off.signals.size, 0)
  assert.deepEqual([...off.covered].sort(), ['BNBUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'], 'covered stays the 4 targets')
  assert.deepEqual(off.staleKeys, ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'])
  assert.match(off.error, /已下线|deploy\.active=false/)
  assert.equal(off.status.deployed, false)
  assert.equal(off.status.activeVersion, FT_NEW, 'status keeps the deployed version id for display')
  assert.equal(off.status.loopRunning, true)
  assert.deepEqual(off.fallback, { active: false, from: 'macro', to: 'rules', reason: 'fallback_disabled', wouldFallback: true })

  // ---- deploy missing ----
  seedRoot('missing-deploy')
  unlinkSync(macro.macroPaths().deploy)
  macro.resetMacroRuntimeForTests()
  const missing = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: NOW })
  assert.equal(missing.signals.size, 0)
  assert.equal(missing.enabled, true)
  assert.deepEqual([...missing.covered].sort(), ['BNBUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'])
  assert.match(missing.error, /尚未部署/)
  assert.equal(missing.status.deployed, false)
  assert.equal(missing.status.activeVersion, null)

  // ---- horizonBars != 1: no signals, explicit error ----
  seedRoot('horizon')
  macro.resetMacroRuntimeForTests()
  const h2 = await provider.prepareYuanxi({ config: config({ horizonBars: 2 }), defs: DEFS, now: NOW })
  assert.equal(h2.signals.size, 0)
  assert.equal(h2.covered.size, 4)
  assert.match(h2.error, /horizonBars=1/)
  assert.equal(h2.status.errorCode, 'macro_horizon_unsupported')

  // ---- profile not in deploy.profiles (1h) ----
  macro.resetMacroRuntimeForTests()
  const p1h = await provider.prepareYuanxi({ config: config({ timeframe: '1h' }), defs: DEFS, now: NOW })
  assert.equal(p1h.signals.size, 0)
  assert.equal(p1h.covered.size, 4)
  assert.match(p1h.error, /不在部署 profiles/)

  // ---- seedRoot('engine') state root again: NOW before first ts (TS1 = SLOT+180s) ----
  seedRoot('engine')
  macro.resetMacroRuntimeForTests()
  const early = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: SLOT + 60_000 })
  assert.equal(early.signals.size, 0, 'rows are ignored until now >= ts (grace write time)')
  assert.deepEqual([...early.covered].sort(), ['BNBUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'])
  assert.equal(early.staleKeys.length, 4)
  assert.deepEqual(early.fallback, { active: false, from: 'macro', to: 'rules', reason: 'fallback_disabled', wouldFallback: true })

  // ---- threshold: raising deploy.threshold above SOL confidence drops SOL only ----
  seedRoot('threshold', { rows: [...LIVE_ROWS, SOL_VALID] })
  const paths = macro.macroPaths()
  writeJson(paths.deploy, { ...DEPLOY, threshold: 0.21 })
  macro.resetMacroRuntimeForTests()
  const thr = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: NOW })
  assert.deepEqual([...thr.signals.keys()].sort(), ['BNBUSDT', 'BTCUSDT', 'ETHUSDT'])
  assert.deepEqual(thr.staleKeys, ['SOLUSDT'])
  assert.equal(thr.status.threshold, 0.21)

  // ---- expiry: short validUntil row is dropped once now >= validUntil + grace ----
  seedRoot('expiry', {
    rows: [
      fc({ symbol: 'BTCUSDT', ts: iso(SLOT + 30_000), validUntilMs: SLOT + SPAN, confidence: 0.25 }),
      fc({ symbol: 'SOLUSDT', ts: iso(SLOT + 30_000), validUntilMs: SLOT + 120_000, confidence: 0.25, prob: 0.7 }),
    ],
  })
  macro.resetMacroRuntimeForTests()
  const expCfg = config({ graceSec: 0 })
  const at45 = await provider.prepareYuanxi({ config: expCfg, defs: DEFS, now: SLOT + 45_000 })
  assert.deepEqual([...at45.signals.keys()].sort(), ['BTCUSDT', 'SOLUSDT'])
  macro.resetMacroRuntimeForTests()
  const late = await provider.prepareYuanxi({ config: expCfg, defs: DEFS, now: SLOT + 180_000 })
  assert.deepEqual([...late.signals.keys()].sort(), ['BTCUSDT'], 'expired SOL row is dropped; BTC row still valid')
  // covered is still all 4 targets: only BTC has a valid signal; ETH/BNB have no rows here, SOL expired.
  assert.deepEqual(late.staleKeys, ['ETHUSDT', 'SOLUSDT', 'BNBUSDT'])

  // ---- autoFallback=true: no signals hands over to rules / stays enabled for flat ----
  macro.resetMacroRuntimeForTests()
  seedRoot('autofallback', { deploy: { ...DEPLOY, active: false }, rows: [] })
  const autoRules = await provider.prepareYuanxi({ config: config({ autoFallback: true }), defs: DEFS, now: NOW })
  assert.equal(autoRules.enabled, false)
  assert.equal(autoRules.covered.size, 0)
  assert.equal(autoRules.signals.size, 0)
  assert.deepEqual(autoRules.fallback, { active: true, from: 'macro', to: 'rules', reason: 'model_error' })
  macro.resetMacroRuntimeForTests()
  const autoFlat = await provider.prepareYuanxi({ config: config({ autoFallback: true, fallbackEngine: 'flat' }), defs: DEFS, now: NOW })
  assert.equal(autoFlat.enabled, true)
  assert.equal(autoFlat.covered.size, 4)
  assert.equal(autoFlat.signals.size, 0)
  assert.deepEqual(autoFlat.fallback, { active: true, from: 'macro', to: 'flat', reason: 'model_error' })
})

test('prepareYuanxi engine=macro: timeframe 8h reads the 8h|1 live rows; 4h rows never leak into it', async () => {
  const rows = [
    fc({ symbol: 'BTCUSDT', profile: '8h|1', ts: iso(TS1), prob: 0.65, confidence: 0.30, highConf: true, price: 60000 }),
    fc({ symbol: 'ETHUSDT', profile: '8h|1', ts: iso(TS1), prob: 0.35, confidence: 0.28, direction: 'short', highConf: true, price: 3000 }),
    fc({ symbol: 'SOLUSDT', profile: '4h|1', ts: iso(TS1), prob: 0.9, confidence: 0.4, highConf: true }),
    fc({ symbol: 'BNBUSDT', profile: '8h|1', ts: iso(TS1), prob: 0.75, confidence: 0.20, highConf: true, price: 500 }),
  ]
  seedRoot('eight-hour', { rows })
  macro.resetMacroRuntimeForTests()
  const res = await provider.prepareYuanxi({ config: config({ timeframe: '8h' }), defs: DEFS, now: NOW })
  // SLOT (08:00Z) is also an 8h boundary => same entry; span = 8h
  assert.deepEqual([...res.signals.keys()].sort(), ['BNBUSDT', 'BTCUSDT', 'ETHUSDT'])
  assert.equal(res.signals.has('SOLUSDT'), false, 'a 4h|1 row is not eligible for the 8h profile')
  const btc = res.signals.get('BTCUSDT')
  assert.equal(btc.entryMs, SLOT)
  assert.equal(btc.forecast.exit_ms, SLOT + 8 * H)
  assert.equal(btc.validUntilMs, SLOT + 8 * H + GRACE_MS)
  assert.equal(btc.forecast.timeframe, '8h')
  assert.equal(btc.predictionId, `macro_8h_${SLOT}_BTC`)
  assert.equal(res.status.timeframe, '8h')
  assert.equal(res.status.nextEntryMs, SLOT + 8 * H)
})

// ---------------------------------------------------------------------------
// Status view + model versions
// ---------------------------------------------------------------------------

test('yuanxiStatus/macroStatusView: engine=macro status with coverage/forecasts/models/macroModels, deploy/live fields, fallback and GPU notice fields; no model-service calls', async () => {
  seedRoot('status')
  const paths = macro.macroPaths()
  // add the eligible SOL row so all 4 forecasts are valid
  writeForecasts([...LIVE_ROWS, SOL_VALID, BTC_FUTURE])
  macro.resetMacroRuntimeForTests()
  provider.resetYuanxiRuntimeForTests()
  const defs = DEFS
  const health = { device: 'cuda', cuda_available: true, gpu_name: 'NVIDIA RTX 4090', torch_version: '2.5.0+cu121', torch_cuda_version: '12.1', version: '0.2.0' }
  let healthCalls = 0
  const client = { async health() { healthCalls += 1; return { ok: true, ...health } } }
  const status = await provider.yuanxiStatus({ config: config(), defs, now: NOW, client })
  assert.equal(status.ok, true)
  assert.equal(status.engine, 'macro')
  assert.equal(status.at, NOW)
  assert.equal(healthCalls, 1, 'one optional health probe for GPU/device info; no models/jobs/dataset calls')
  assert.equal(status.deployed, true)
  assert.equal(status.loopRunning, true)
  assert.equal(status.activeVersion, FT_NEW)
  assert.deepEqual(status.coverage.keys, ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'])
  assert.deepEqual(status.coverage.covered.map(c => c.symbol), ['BTC', 'ETH', 'SOL', 'BNB'])
  assert.equal(status.coverage.venue, 'binance')
  assert.equal(status.forecasts.length, 4)
  for (const row of status.forecasts) {
    assert.equal(row.valid, true, `${row.key} valid`)
    assert.equal(row.reason, null)
    assert.equal(row.upcoming, false)
    assert.equal(row.late, false)
    assert.equal(row.venue, 'binance')
    assert.equal(row.entryMs, SLOT)
    assert.equal(row.validUntilMs, SLOT + SPAN + GRACE_MS)
    assert.equal(row.modelVersion, FT_NEW)
    assert.equal(row.version, FT_NEW)
    assert.equal(row.predictionId, `macro_4h_${SLOT}_${row.symbol}`)
  }
  const btcRow = status.forecasts.find(r => r.key === 'BTCUSDT')
  assert.equal(btcRow.direction, 'long')
  assert.equal(btcRow.up, 0.70)
  assert.ok(Math.abs(btcRow.down - 0.30) < 1e-12)
  assert.equal(btcRow.madeAt, TS2)
  assert.ok(Math.abs(btcRow.size - (0.3 + 0.6 * 0.245)) < 1e-12)
  assert.ok(Math.abs(btcRow.net - btcRow.conviction) < 1e-12)
  const ethRow = status.forecasts.find(r => r.key === 'ETHUSDT')
  assert.equal(ethRow.direction, 'short')
  assert.ok(ethRow.size < 0 && ethRow.net < 0)

  // model versions: models === macroModels === active FT + baseline + older FT
  assert.equal(Array.isArray(status.models), true)
  assert.deepEqual(status.macroModels, status.models)
  assert.equal(status.models.length, 3)
  assert.equal(status.models[0].version, FT_NEW)
  assert.equal(status.models[0].active, true)
  assert.equal(status.models[0].status, 'active')
  assert.equal(status.models[0].kind, 'macro')
  const versions = status.models.map(m => m.version).sort()
  assert.deepEqual(versions, [BASE_VERSION, FT_NEW, FT_OLD].sort())
  assert.equal(status.models.find(m => m.version === FT_OLD).status, 'archived')
  assert.equal(status.models.find(m => m.version === BASE_VERSION).status, 'archived')

  // service is macro-driven, with GPU/CUDA notice fields from the optional health probe
  assert.equal(status.service.ok, true)
  assert.equal(status.service.activeVersion, FT_NEW)
  assert.equal(status.service.deployed, true)
  assert.equal(status.service.loopRunning, true)
  assert.equal(status.service.liveState, 'running')
  assert.equal(status.service.liveTicks, 30)
  assert.equal(status.service.liveEquity, 100000)
  assert.equal(status.service.device, 'cuda')
  assert.equal(status.service.cudaAvailable, true)
  assert.equal(status.service.gpuName, 'NVIDIA RTX 4090')
  assert.equal(status.service.torchVersion, '2.5.0+cu121')
  assert.equal(status.service.torchCudaVersion, '12.1')
  assert.equal(status.service.threshold, THRESHOLD)
  assert.deepEqual(status.service.profiles, ['4h', '8h', '12h', '24h'])
  // macro summary + prewindow
  assert.equal(status.macro.timeframe, '4h')
  assert.equal(status.macro.profile, '4h|1')
  assert.equal(status.macro.live.state, 'running')
  assert.equal(status.macro.live.pid, 12580)
  assert.equal(status.macro.validSignals, 4)
  assert.equal(status.prewindow.entryMs, SLOT)
  assert.equal(status.prewindow.nextEntryMs, SLOT + SPAN)
  assert.equal(status.prewindow.profile, '4h|1')
  assert.equal(status.prewindow.inFlight, false)
  assert.deepEqual(status.fallback, { active: false, from: 'macro', to: 'rules', reason: null })
  assert.equal(status.lastError, null)
  assert.equal(status.config.engine, 'macro')

  // ---- non-signal reasons: SOL has a live low-confidence row, BTC has no live row at all ----
  writeForecasts(LIVE_ROWS.filter(r => r.symbol !== 'BTCUSDT'))
  macro.resetMacroRuntimeForTests()
  const partial = await provider.yuanxiStatus({ config: config(), defs, now: NOW })
  const solRow = partial.forecasts.find(r => r.key === 'SOLUSDT')
  assert.equal(solRow.valid, false)
  assert.equal(solRow.direction, 'flat')
  assert.equal(solRow.reason, 'low_confidence', 'SOL has a live row at this slot/profile but highConf is false')
  assert.equal(solRow.entryMs, SLOT)
  assert.equal(solRow.predictionId, null)
  const btcGone = partial.forecasts.find(r => r.key === 'BTCUSDT')
  assert.equal(btcGone.valid, false)
  assert.equal(btcGone.direction, 'flat')
  assert.equal(btcGone.reason, 'no_forecast', 'no live row for BTC at this slot/profile (warmup never counts)')
  assert.equal(partial.macro.validSignals, 2, 'ETH + BNB remain valid; BTC/SOL have no valid live signal in this file')
  // (no client on this call -> no health probe; device fields are null but status is still ok)
  assert.equal(partial.service.ok, true)
  assert.equal(partial.service.device, null)
  assert.equal(partial.service.activeVersion, FT_NEW)

  writeJson(paths.deploy, { ...DEPLOY, active: false })
  macro.resetMacroRuntimeForTests()
  const off = await provider.yuanxiStatus({ config: config(), defs, now: NOW })
  assert.equal(off.deployed, false)
  assert.equal(off.loopRunning, true)
  assert.equal(off.service.ok, true, 'deploy.json exists (inactive) -> service record still readable')
  assert.equal(off.forecasts.every(f => f.valid === false && f.reason === 'deploy_inactive'), true)
  assert.equal(off.models.every(m => m.active === false && m.status === 'archived'), true)
  assert.equal(off.fallback.active, false)
  assert.equal(off.fallback.from, 'macro')
  assert.equal(off.fallback.reason, 'model_inactive')
  assert.equal(off.fallback.wouldFallback, true)

  // ---- no deploy at all: service.ok=false, no models, reason no_active_model ----
  seedRoot('status-empty')
  unlinkSync(macro.macroPaths().deploy)
  unlinkSync(macro.macroPaths().report)
  rmSync(macro.macroPaths().modelsDir, { recursive: true, force: true })
  macro.resetMacroRuntimeForTests()
  const none = await provider.yuanxiStatus({ config: config(), defs, now: NOW })
  assert.equal(none.engine, 'macro')
  assert.equal(none.service.ok, false)
  assert.equal(none.activeVersion, null)
  assert.deepEqual(none.models, [])
  assert.deepEqual(none.macroModels, [])
  assert.equal(none.forecasts.every(f => f.valid === false && f.reason === 'deploy_inactive'), true)
  assert.equal(none.fallback.reason, 'no_active_model')
  assert.equal(none.fallback.active, false)
  assert.match(none.lastError, /尚未部署/)
})

// ---------------------------------------------------------------------------
// refresh / train / promote / reject are closed for macro
// ---------------------------------------------------------------------------

test('macro engine closes manual refresh/train/promote/reject paths without touching services or files', async () => {
  seedRoot('closed-paths')
  macro.resetMacroRuntimeForTests()
  const cfg = config()
  let calls = 0
  const client = { async forecast() { calls += 1; throw new Error('must not call service') }, async health() { calls += 1; throw new Error('must not call service') }, async mtfModels() { calls += 1; throw new Error('must not call service') } }

  const refresh = await provider.manualYuanxiRefresh({ config: cfg, defs: DEFS, now: NOW, client })
  assert.equal(refresh.ok, false)
  assert.equal(refresh.code, 'macro_live')
  assert.match(refresh.error, /live/)
  assert.equal(calls, 0)

  await assert.rejects(
    () => provider.startYuanxiTraining({ config: cfg, client, now: NOW }),
    err => /engine=macro 不支持|元始训练室/.test(String(err?.message ?? err)),
  )
  assert.equal(calls, 0)

  await assert.rejects(
    () => provider.promoteYuanxiVersion({ config: cfg, version: FT_NEW, client }),
    err => /YUANSHI-Macro|deploy/.test(String(err?.message ?? err)),
  )
  await assert.rejects(
    () => provider.rejectYuanxiVersion({ config: cfg, version: FT_NEW, client }),
    err => /YUANSHI-Macro|deploy/.test(String(err?.message ?? err)),
  )
  assert.equal(calls, 0, 'none of the closed macro paths may call the model service')
})

// ---------------------------------------------------------------------------
// Manual deploy / rollback: named checkpoints + non-signal reasons
// ---------------------------------------------------------------------------

test('macroModelsForStatus lists named ys-macro-*.pt full checkpoints; exact named file wins over ft/deploy path; a named checkpoint can be active', () => {
  seedRoot('named-models')
  const paths = macro.macroPaths()
  const deploy = JSON.parse(readFileSync(paths.deploy, 'utf8'))
  const report = JSON.parse(readFileSync(paths.report, 'utf8'))
  const namedA = 'ys-macro-20261218-072500'
  const namedB = 'ys-macro-20261218-073000'
  writeFileSync(join(paths.modelsDir, `${namedA}.pt`), 'named-full-A')
  writeFileSync(join(paths.modelsDir, `${namedB}.pt`), 'named-full-B')

  const models = macro.macroModelsForStatus({ deploy, report, modelsDir: paths.modelsDir, now: NOW })
  // baseline + 2 ft + 2 named full checkpoints; best/last excluded, no duplicates
  assert.equal(models.length, 5)
  assert.deepEqual(models.map(m => m.version).sort(), [BASE_VERSION, FT_NEW, FT_OLD, namedA, namedB].sort())
  const by = Object.fromEntries(models.map(m => [m.version, m]))
  const named = by[namedA]
  assert.equal(named.modelPath, `models/${namedA}.pt`)
  assert.equal(named.kind, 'macro')
  assert.equal(named.source, 'macro')
  assert.equal(named.status, 'archived')
  assert.equal(named.active, false)
  assert.equal(named.parent, null, 'a named full retrain is not an FT child of the baseline')
  assert.equal(named.created_at !== null && Number.isFinite(Date.parse(named.created_at)), true)
  assert.equal(named.metrics, null)
  assert.deepEqual(named.profiles, ['4h', '8h', '12h', '24h'])
  assert.equal(named.gate.passed, true)
  // order: active first -> baseline -> newer ft/named
  assert.equal(models[0].version, FT_NEW)
  assert.equal(models[1].version, BASE_VERSION)
  assert.ok(models.findIndex(m => m.version === namedA) > 1)
  assert.ok(models.findIndex(m => m.version === namedB) > 1)
  assert.equal(by[FT_OLD].parent, BASE_VERSION)

  // deploy a named checkpoint -> it is active, the FT becomes archived
  const deployNamed = { ...deploy, version: namedA, modelPath: `models/${namedA}.pt`, active: true }
  const m2 = macro.macroModelsForStatus({ deploy: deployNamed, report, modelsDir: paths.modelsDir, now: NOW })
  assert.equal(m2[0].version, namedA)
  assert.equal(m2[0].active, true)
  assert.equal(m2[0].status, 'active')
  assert.equal(m2.find(m => m.version === FT_NEW).status, 'archived')
  assert.equal(m2.length, 5)

  // same version in a named file + ft file + deploy.modelPath: exact named file wins, still one entry
  writeFileSync(join(paths.modelsDir, `${FT_NEW}.pt`), 'named-copy-of-ft')
  const m3 = macro.macroModelsForStatus({ deploy, report, modelsDir: paths.modelsDir, now: NOW })
  assert.equal(m3.length, 5, 'duplicate version is deduped')
  const ftNew = m3.find(m => m.version === FT_NEW)
  assert.equal(ftNew.modelPath, `models/${FT_NEW}.pt`, 'exact named checkpoint > deploy.modelPath > derived ft-*.pt mapping')
  assert.equal(ftNew.active, true)
  assert.equal(ftNew.parent, BASE_VERSION)
  assert.equal(m3.filter(m => m.version === FT_NEW).length, 1)
})

test('macroStatusView non-signal reasons: version_mismatch / low_confidence / awaiting_live / expired / unsupported / no_forecast (never red errors)', () => {
  const view = (cfgOverrides = {}, now = NOW) => macro.macroStatusView({
    cfg: provider.resolveYuanxiConfig(config(cfgOverrides)), defs: DEFS, now, configView: { engine: 'macro' },
  })
  const byKey = st => Object.fromEntries(st.forecasts.map(f => [f.key, f]))

  // ---- version_mismatch: deploy rolled back to FT_OLD while this slot's live rows are all FT_NEW ----
  seedRoot('reasons-mismatch')
  writeJson(macro.macroPaths().deploy, { ...DEPLOY, version: FT_OLD, modelPath: 'models/ft-20261217-191516.pt' })
  macro.resetMacroRuntimeForTests()
  const r1 = view()
  assert.equal(r1.macro.validSignals, 0)
  assert.equal(r1.forecasts.length, 4)
  assert.equal(r1.forecasts.every(f => f.valid === false && f.direction === 'flat' && f.reason === 'version_mismatch'), true)
  assert.equal(r1.forecasts.every(f => f.predictionId === null && f.madeAt === null), true)
  assert.equal(r1.lastError, null, 'version mismatch is a waiting state, not an error')
  assert.equal(r1.fallback.reason, 'no_valid_forecast')
  // prepareMacro: covered stays 4, stale 4, no error, enabled (autoFallback=false -> stalePolicy)
  const prep = macro.prepareMacro({ cfg: provider.resolveYuanxiConfig(config()), defs: DEFS, now: NOW })
  assert.equal(prep.signals.size, 0)
  assert.equal(prep.covered.size, 4)
  assert.equal(prep.staleKeys.length, 4)
  assert.equal(prep.error, undefined)
  assert.equal(prep.status.activeVersion, FT_OLD)

  // ---- low_confidence: current-version rows exist but highConf=false or confidence < threshold; BNB has no row ----
  seedRoot('reasons-low', {
    rows: [
      fc({ symbol: 'BTCUSDT', prob: 0.60, confidence: 0.30, highConf: false }),
      fc({ symbol: 'ETHUSDT', prob: 0.30, confidence: 0.15, direction: 'short', highConf: true }),
      fc({ symbol: 'SOLUSDT', prob: 0.70, confidence: 0.19, highConf: true }),
    ],
  })
  macro.resetMacroRuntimeForTests()
  const r2 = view()
  const s2 = byKey(r2)
  // threshold is 0.1928419: SOL .19 is high-conf but below the bar; ETH .15 below; BTC flagged low by live.py
  assert.equal(s2.BTCUSDT.reason, 'low_confidence')
  assert.equal(s2.ETHUSDT.reason, 'low_confidence')
  assert.equal(s2.SOLUSDT.reason, 'low_confidence')
  assert.equal(s2.BNBUSDT.reason, 'no_forecast')
  assert.equal(r2.macro.validSignals, 0)
  assert.equal(r2.lastError, null)
  assert.equal(r2.forecasts.every(f => f.valid === false && f.direction === 'flat'), true)

  // ---- awaiting_live: current-version row exists but now < ts; BNB is valid; SOL has no row ----
  seedRoot('reasons-await', {
    rows: [
      fc({ symbol: 'BTCUSDT', ts: iso(NOW + 60_000), prob: 0.70, confidence: 0.30, highConf: true }),
      fc({ symbol: 'ETHUSDT', ts: iso(NOW + 60_000), prob: 0.30, confidence: 0.15, direction: 'short', highConf: true }),
      fc({ symbol: 'BNBUSDT', ts: iso(TS1), prob: 0.75, confidence: 0.30, highConf: true }),
    ],
  })
  macro.resetMacroRuntimeForTests()
  const r3 = view()
  const s3 = byKey(r3)
  assert.equal(s3.BTCUSDT.reason, 'awaiting_live')
  assert.equal(s3.ETHUSDT.reason, 'awaiting_live', 'not yet made: awaiting_live even if low confidence')
  assert.equal(s3.BNBUSDT.valid, true)
  assert.equal(s3.BNBUSDT.reason, null)
  assert.equal(s3.SOLUSDT.reason, 'no_forecast')
  assert.equal(r3.macro.validSignals, 1)
  assert.equal(r3.lastError, null)

  // ---- expired: short validUntil row + grace 0 at SLOT+180s; BTC stays valid ----
  seedRoot('reasons-expire', {
    rows: [
      fc({ symbol: 'BTCUSDT', ts: iso(SLOT + 30_000), validUntilMs: SLOT + SPAN, prob: 0.70, confidence: 0.25, highConf: true }),
      fc({ symbol: 'SOLUSDT', ts: iso(SLOT + 30_000), validUntilMs: SLOT + 120_000, prob: 0.70, confidence: 0.25, highConf: true }),
    ],
  })
  macro.resetMacroRuntimeForTests()
  const expCfg = provider.resolveYuanxiConfig(config({ graceSec: 0 }))
  const r4 = macro.macroStatusView({ cfg: expCfg, defs: DEFS, now: SLOT + 180_000, configView: { engine: 'macro' } })
  const s4 = byKey(r4)
  assert.equal(s4.BTCUSDT.valid, true)
  assert.equal(s4.SOLUSDT.reason, 'expired')
  assert.equal(s4.ETHUSDT.reason, 'no_forecast')
  assert.equal(s4.BNBUSDT.reason, 'no_forecast')
  assert.equal(r4.lastError, null)

  // ---- unsupported: horizonBars!=1 / timeframe not in deploy.profiles ----
  seedRoot('reasons-unsupported')
  macro.resetMacroRuntimeForTests()
  const r5 = view({ horizonBars: 2 })
  assert.equal(r5.forecasts.length, 4)
  assert.equal(r5.forecasts.every(f => f.valid === false && f.reason === 'unsupported'), true)
  assert.match(r5.lastError, /horizonBars=1/)
  const r6 = view({ timeframe: '1h' })
  assert.equal(r6.forecasts.every(f => f.valid === false && f.reason === 'unsupported'), true)
  assert.match(r6.lastError, /不在部署 profiles/)
})

// ---------------------------------------------------------------------------
// Per-version metadata sidecars: models/<version>.json
// ---------------------------------------------------------------------------

test('models sidecars: label/threshold/featureSet/paramCount/inputDim/metrics/parent override defaults; no sidecar + bad JSON fall back to old behaviour', async () => {
  seedRoot('sidecar-models')
  const paths = macro.macroPaths()
  const deploy = JSON.parse(readFileSync(paths.deploy, 'utf8'))
  const report = JSON.parse(readFileSync(paths.report, 'utf8'))
  const FULL = 'ys-macro-20261218-081120'
  const NO_SIDECAR = 'ys-macro-20261218-090000'
  const BAD_SIDECAR = 'ys-macro-20261218-091500'
  const OLD_FT_NO_SIDECAR = 'ys-macro-ft-20261218-070000'
  for (const file of [`${FULL}.pt`, `${NO_SIDECAR}.pt`, `${BAD_SIDECAR}.pt`, 'ft-20261218-070000.pt']) {
    writeFileSync(join(paths.modelsDir, file), `fake-weights:${file}`)
  }
  // full v2 sidecar (same shape the trainer/lead writes in the real state)
  writeJson(join(paths.modelsDir, `${FULL}.json`), {
    version: FULL, label: '全量模型 v2', threshold: 0.33975419, thresholdTier: '20', featureSet: 'full',
    paramCount: 440354, inputDim: 341, profiles: ['4h', '8h', '12h', '24h'], parent: null,
    metrics: {
      overall_acc: 0.523927, overall_net_mean: -0.00127472, high_conf_acc: 0.531039,
      high_conf_coverage: 0.268482, high_conf_net_mean: 0.001234, tier10_acc: 0.535714, tier10_coverage: 0.143234,
    },
  })
  // FT sidecars: threshold + label + explicit parent chain (FT_NEW -> FT_OLD -> baseline)
  writeJson(join(paths.modelsDir, `${FT_NEW}.json`), { version: FT_NEW, label: '宏观微调 ft-064452', threshold: 0.1928419, thresholdTier: '20', featureSet: 'base', paramCount: 137122, inputDim: 116, parent: FT_OLD, metrics: null })
  writeJson(join(paths.modelsDir, `${FT_OLD}.json`), { version: FT_OLD, label: '宏观微调 ft-191516', threshold: 0.1928419, featureSet: 'base', paramCount: 137122, inputDim: 116, parent: BASE_VERSION, metrics: null })
  // bad JSON sidecar -> must be ignored, entry keeps defaults, no throw
  writeFileSync(join(paths.modelsDir, `${BAD_SIDECAR}.json`), '{"version": "broken",')
  // no sidecar at all for NO_SIDECAR / OLD_FT_NO_SIDECAR / baseline

  const models = macro.macroModelsForStatus({ deploy, report, modelsDir: paths.modelsDir, now: NOW })
  const by = Object.fromEntries(models.map(m => [m.version, m]))
  // ---- full named checkpoint: metadata merged over defaults ----
  const full = by[FULL]
  assert.ok(full, 'named full checkpoint listed')
  assert.equal(full.label, '全量模型 v2')
  assert.equal(full.threshold, 0.33975419)
  assert.equal(full.featureSet, 'full')
  assert.equal(full.paramCount, 440354)
  assert.equal(full.inputDim, 341)
  assert.equal(full.parent, null)
  assert.equal(full.metrics.overall_acc, 0.523927)
  assert.equal(full.metrics.overall_net_mean, -0.00127472)
  assert.equal(full.metrics.high_conf_acc, 0.531039)
  assert.equal(full.metrics.high_conf_coverage, 0.268482)
  assert.equal(full.metrics.high_conf_net_mean, 0.001234)
  assert.equal(full.metrics.tier10_acc, 0.535714)
  assert.equal(full.metrics.tier10_coverage, 0.143234)
  assert.equal(full.modelPath, `models/${FULL}.pt`)
  assert.equal(full.status, 'archived')
  assert.equal(full.active, false)
  assert.equal(full.kind, 'macro')
  // ---- fine-tune: sidecar label/threshold/features/parent override defaults ----
  const ftNew = by[FT_NEW]
  assert.equal(ftNew.label, '宏观微调 ft-064452')
  assert.equal(ftNew.threshold, 0.1928419)
  assert.equal(ftNew.featureSet, 'base')
  assert.equal(ftNew.paramCount, 137122)
  assert.equal(ftNew.inputDim, 116)
  assert.equal(ftNew.parent, FT_OLD, 'sidecar.parent overrides the default baseline parent')
  assert.equal(ftNew.status, 'active')
  assert.equal(by[FT_OLD].label, '宏观微调 ft-191516')
  assert.equal(by[FT_OLD].parent, BASE_VERSION)
  assert.equal(by[FT_OLD].threshold, 0.1928419)
  // ---- baseline without a sidecar: old behaviour (report metrics, parent null, default label) ----
  const base = by[BASE_VERSION]
  assert.equal(base.label, 'baseline')
  assert.equal(base.parent, null)
  assert.equal(base.metrics.overall_acc, 0.561, 'report.overall metrics preserved when no sidecar')
  assert.equal('threshold' in base, false, 'no sidecar -> no threshold field on the entry')
  assert.equal('featureSet' in base, false)
  assert.equal('paramCount' in base, false)
  // ---- missing sidecars: default labels by kind, old shape ----
  assert.equal(by[NO_SIDECAR].label, '宏观模型')
  assert.equal(by[NO_SIDECAR].parent, null)
  assert.equal('threshold' in by[NO_SIDECAR], false)
  assert.equal(by[NO_SIDECAR].metrics, null)
  assert.equal(by[OLD_FT_NO_SIDECAR].label, '微调模型')
  assert.equal(by[OLD_FT_NO_SIDECAR].parent, BASE_VERSION)
  // ---- bad JSON sidecar: tolerated, defaults only ----
  const broken = by[BAD_SIDECAR]
  assert.equal(broken.label, '宏观模型')
  assert.equal('threshold' in broken, false)
  assert.equal(broken.metrics, null)
  assert.equal(broken.parent, null)

  // ---- yuanxiStatus: the active named full checkpoint carries the merged metadata ----
  writeJson(paths.deploy, { ...deploy, active: true, version: FULL, modelPath: `models/${FULL}.pt`, threshold: 0.33975419 })
  macro.resetMacroRuntimeForTests()
  const status = await provider.yuanxiStatus({ config: config(), defs: DEFS, now: NOW })
  assert.equal(status.engine, 'macro')
  assert.equal(status.activeVersion, FULL)
  assert.equal(status.models[0].version, FULL)
  assert.equal(status.models[0].active, true)
  assert.equal(status.models[0].status, 'active')
  assert.equal(status.models[0].label, '全量模型 v2')
  assert.equal(status.models[0].threshold, 0.33975419)
  assert.equal(status.models[0].featureSet, 'full')
  assert.equal(status.models[0].paramCount, 440354)
  assert.equal(status.models[0].inputDim, 341)
  assert.equal(status.models[0].metrics.high_conf_acc, 0.531039)
  assert.deepEqual(status.macroModels, status.models)
  // the active FT is now archived but keeps its sidecar threshold/label
  const archivedFt = status.models.find(m => m.version === FT_NEW)
  assert.equal(archivedFt.status, 'archived')
  assert.equal(archivedFt.active, false)
  assert.equal(archivedFt.threshold, 0.1928419)
  assert.equal(archivedFt.label, '宏观微调 ft-064452')
})
