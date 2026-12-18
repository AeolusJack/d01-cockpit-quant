/**
 * Macro-covered fast path + concurrency helpers (offline, temp state).
 *
 * The fast path lets a macro primary-covered symbol skip the 1d clock, classic
 * regime/chan/strategy scoring and classic contributions: it only fetches 1h
 * bars and composes the model signal with the existing primary-mode helpers.
 * These tests pin that it preserves everything that can move money:
 *   - direction / size / conviction / modelNet / modelVersion / predictionId;
 *   - model plan (entry, stop, target1, target2, stop distance, R:R);
 *   - price, lastBar high/low, ATR, evidence/dataQuality, hourlyReturns (risk
 *     correlations), yuanxi info;
 *   - covered stale -> no classic entry (flat + modelUpdatePolicy close-only);
 *   - veto -> flat, no plan; non-covered stays classic.
 *
 * `evaluate(..., { fastModel, loadBars })` uses a mock bars loader; no network
 * and no real state/loop are touched.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-fast-path-'))
process.env.D01_STATE_DIR = ROOT
process.env.D01_FULLMARKET_UNIVERSE = join(ROOT, 'no-such-universe.json')
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* best effort */ } })

const engine = await import('../packages/d01-quant/quant/engine.js')
const provider = await import('../packages/d01-quant/quant/yuanxi/provider.js')
const macro = await import('../packages/d01-quant/quant/yuanxi/macro.js')
const { modelUpdatePolicy } = await import('../packages/d01-quant/quant/yuanxi/decision.js')
const { convictionFromSize } = await import('../packages/d01-quant/quant/yuanxi/protocol.js')
const concurrency = await import('../packages/d01-quant/quant/yuanxi/concurrency.js')
const { resolveControlConfig } = await import('../packages/d01-quant/quant/yuanxi/arbitration.js')

const H = 3600_000
const DAY = 86400_000
const MIN = 60_000
const TF = '4h'
const SPAN = 4 * H
const SLOT = Date.UTC(2026, 11, 18, 8, 0, 0)
const ENTRY_MS = SLOT - 1
const NOW = SLOT + 5 * MIN
const TS = SLOT + 180_000
const VERSION = 'ys-macro-fullmarket-20261218-080000'
const THRESHOLD = 0.20
const ISO = ms => new Date(ms).toISOString()

const MACRO_DIR = join(ROOT, 'state', 'yuanxi', 'macro')
const writeJson = (file, value) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify(value, null, 2)) }
const writeText = (file, text) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text) }

function fc(overrides = {}) {
  return {
    ts: ISO(TS), version: VERSION, modelVersion: VERSION,
    symbol: 'BTCUSDT', profile: '4h|1', entryMs: ENTRY_MS, validUntilMs: ENTRY_MS + SPAN, exitMs: ENTRY_MS + SPAN,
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

function seed(deploy, rows) {
  rmSync(join(MACRO_DIR, 'models'), { recursive: true, force: true })
  writeJson(join(MACRO_DIR, 'deploy.json'), deploy)
  writeJson(join(MACRO_DIR, 'live', 'status.json'), { ok: true, running: true, pid: 1, state: 'running', modelVersion: deploy.version })
  writeJson(join(MACRO_DIR, 'report.json'), { ok: true, version: deploy.version, kind: 'macro' })
  mkdirSync(join(MACRO_DIR, 'models'), { recursive: true })
  writeFileSync(join(MACRO_DIR, 'models', 'model.pt'), 'fake')
  writeText(join(MACRO_DIR, 'live', 'forecasts.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  macro.resetMacroRuntimeForTests()
}

const DEPLOY_4 = { active: true, version: VERSION, modelPath: 'models/model.pt', profiles: ['4h', '8h', '12h', '24h'], threshold: THRESHOLD }
const DEPLOY_FULL = { ...DEPLOY_4, symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'RKLB'] }

const ROWS_4 = [
  fc({ symbol: 'BTCUSDT', prob: 0.72, direction: 'long', confidence: 0.25 }),
  fc({ symbol: 'ETHUSDT', prob: 0.30, direction: 'short', confidence: 0.23, price: 3000 }),
  fc({ symbol: 'SOLUSDT', prob: 0.68, direction: 'long', confidence: 0.22, price: 56 }),
  fc({ symbol: 'BNBUSDT', prob: 0.78, direction: 'long', confidence: 0.30, price: 500 }),
]
const ROWS_FULL = [
  // BTC/SOL/BNB valid; RKLB valid short; ETH is covered here but its only row
  // is low-confidence -> stale (no valid ETH row from ROWS_4 is included).
  ROWS_4[0], ROWS_4[2], ROWS_4[3],
  fc({ symbol: 'RKLBUSDT', prob: 0.28, direction: 'short', confidence: 0.30, price: 55 }),
  fc({ symbol: 'ETHUSDT', prob: 0.30, direction: 'short', confidence: 0.23, highConf: false, price: 3000 }),
]

const DEF_KEYS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'RKLBUSDT', 'NVDAUSDT']
const DEFS = DEF_KEYS.map(key => engine.defOf(key))
const deriv = () => ({ funding: new Map(), fundingRecords: new Map(), ratio: new Map(), premium: new Map(), oi: new Map() })

// Mock bar tape: 300 hourly bars + 150 daily bars ending at the current hour/day.
// The last hourly bar starts within the last hour so barEvidence/usableMark see
// a fresh, verified `okx-swap` bar. Values drift gently upward (features finite).
const NOW_MS = Date.now()
const HOUR_START = Math.floor(NOW_MS / H) * H
const DAY_START = Math.floor(NOW_MS / DAY) * DAY
const FAST_BARS = Array.from({ length: 300 }, (_, i) => {
  const k = 299 - i
  const close = 100 + k * 0.12
  return [HOUR_START - k * H, close - 0.1, close + 0.35, close - 0.35, close, 1000 + k, { source: 'okx-swap' }]
})
const SLOW_BARS = Array.from({ length: 150 }, (_, i) => {
  const k = 149 - i
  const close = 80 + k * 0.5
  return [DAY_START - k * DAY, close - 0.2, close + 0.8, close - 0.8, close, 10000 + k]
})
async function loadBars(_def, { fastOnly } = {}) {
  return fastOnly ? { fast: FAST_BARS } : { fast: FAST_BARS, slow: SLOW_BARS }
}
const run = (def, yx, { fastModel = false, overlay = null } = {}) => engine.evaluate(
  def, deriv(), [], overlay, null, { yuanxi: yx }, { fastModel, loadBars },
)

test('concurrency helpers: limiter caps in-flight work; mapSettledLimit preserves order/allSettled shape; transient retry never retries 429/4xx', async () => {
  // createLimiter: at most 3 concurrent, FIFO, rejects propagate.
  const limit = concurrency.createLimiter(3)
  let active = 0
  let peak = 0
  const started = []
  const tasks = Array.from({ length: 12 }, (_, i) => limit(async () => {
    active += 1
    peak = Math.max(peak, active)
    started.push(i)
    await new Promise(resolve => setTimeout(resolve, 4))
    active -= 1
    if (i === 5) throw new Error(`boom-${i}`)
    return i * 2
  }).then(value => ({ ok: true, value }), error => ({ ok: false, error: error.message })))
  const settled = await Promise.all(tasks)
  assert.ok(peak <= 3, `limiter let ${peak} run concurrently (max 3)`)
  assert.equal(active, 0)
  assert.equal(started.length, 12)
  assert.deepEqual(settled.find(row => row.ok === false), { ok: false, error: 'boom-5' })

  // mapSettledLimit: bounded, ordered, one failure does not reject the batch.
  let running = 0
  let maxRunning = 0
  const seen = []
  const out = await concurrency.mapSettledLimit([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 4, async (item, index) => {
    running += 1
    maxRunning = Math.max(maxRunning, running)
    seen.push(item)
    await new Promise(resolve => setTimeout(resolve, item === 3 ? 25 : 3 + (item % 3)))
    running -= 1
    if (item === 3) throw new Error('item-3 failed')
    return item * 10 + index
  })
  assert.ok(maxRunning <= 4, `mapSettledLimit ran ${maxRunning} concurrently (max 4)`)
  assert.equal(out.length, 10)
  assert.deepEqual(out.map(row => row.status), ['fulfilled', 'fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled', 'fulfilled', 'fulfilled', 'fulfilled'])
  assert.equal(out[0].value, 0)
  assert.equal(out[2].value, 22)
  assert.match(String(out[3].reason?.message), /item-3 failed/)
  assert.equal(out[9].value, 90 + 9)
  // empty input never calls the worker
  let calls = 0
  assert.deepEqual(await concurrency.mapSettledLimit([], 4, async () => { calls += 1 }), [])
  assert.equal(calls, 0)

  // transient retry: retries 5xx/timeouts once, never 429/451/4xx.
  let attempts = 0
  const recovered = await concurrency.retryTransient(async () => {
    attempts += 1
    if (attempts === 1) throw new Error('upstream 503 for https://fapi.binance.com/fapi/v1/klines')
    return 'ok'
  }, { retries: 1, delayMs: 1 })
  assert.equal(recovered, 'ok')
  assert.equal(attempts, 2)
  for (const error of ['upstream 429 for https://www.okx.com/api/v5/market/candles — rate limit', 'upstream 451 for https://fapi.binance.com/fapi/v1/klines', 'upstream 400 for x', 'binance klines failed: bad symbol', 'tencent us RKLB.OQ empty']) {
    let n = 0
    await assert.rejects(() => concurrency.retryTransient(async () => { n += 1; throw new Error(error) }, { retries: 2, delayMs: 1 }))
    assert.equal(n, 1, `must not retry: ${error}`)
  }
  // timeout is transient
  let n2 = 0
  const timeout = await concurrency.retryTransient(async () => {
    n2 += 1
    if (n2 === 1) throw new Error('request timeout')
    return 7
  }, { retries: 1, delayMs: 1 })
  assert.equal(timeout, 7)
  assert.equal(n2, 2)

  // envInt: blank/non-numeric -> fallback, numeric clamped to [min,max].
  const saved = process.env.D01_TEST_ENVINT
  try {
    delete process.env.D01_TEST_ENVINT
    assert.equal(concurrency.envInt('D01_TEST_ENVINT', 8, { min: 1, max: 32 }), 8)
    process.env.D01_TEST_ENVINT = 'not-a-number'
    assert.equal(concurrency.envInt('D01_TEST_ENVINT', 8, { min: 1, max: 32 }), 8)
    process.env.D01_TEST_ENVINT = '0'
    assert.equal(concurrency.envInt('D01_TEST_ENVINT', 8, { min: 1, max: 32 }), 1)
    process.env.D01_TEST_ENVINT = '999'
    assert.equal(concurrency.envInt('D01_TEST_ENVINT', 8, { min: 1, max: 32 }), 32)
    process.env.D01_TEST_ENVINT = '7'
    assert.equal(concurrency.envInt('D01_TEST_ENVINT', 8, { min: 1, max: 32 }), 7)
  } finally {
    if (saved === undefined) delete process.env.D01_TEST_ENVINT
    else process.env.D01_TEST_ENVINT = saved
  }
})

test('bars/engine wiring: every outbound bars fetch is limited; 1d TTL is separate from 1h; eval concurrency is capped; test hook never used by production path', () => {
  const barsSource = readFileSync(new URL('../packages/d01-quant/quant/bars.js', import.meta.url), 'utf8')
  const barsOkxSource = readFileSync(new URL('../packages/d01-quant/quant/bars-okx.js', import.meta.url), 'utf8')
  const engineSource = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
  assert.match(barsSource, /import \{ createLimiter, envInt, retryTransient \} from '\.\/yuanxi\/concurrency\.js'/)
  assert.match(barsSource, /barLimit = createLimiter\(envInt\('D01_BARS_CONCURRENCY', 6, \{ min: 1, max: 32 \}\)\)/)
  assert.match(barsSource, /function ttlFor\(interval\) \{[\s\S]{0,220}envInt\('D01_BARS_1D_TTL_SEC', 300, \{ min: 60, max: 3600 \}\) \* 1000[\s\S]{0,80}: 60_000/)
  assert.match(barsSource, /retryTransient\(\(\) => limit\(\)\(fn\), \{ retries, delayMs: 350 \}\)/)
  // Network calls must go through limited()/ttlFor() — no raw un-limited json() in the hot loaders.
  // task-55: OKX SWAP candles moved to bars-okx.js with their own token bucket
  // (D01_OKX_RPS=8/s burst 4) + 429/50011 retries instead of the old un-paced
  // concurrency-6 burst; bars.js still wires every other outbound fetch via limited().
  assert.ok(barsOkxSource.includes('await takeToken({ now, sleep })'), 'OKX candles request is token-bucket paced')
  assert.ok(barsOkxSource.includes('useProxy: true'), 'OKX candles request prefers the proxy when known')
  assert.ok(barsOkxSource.includes("first ? 'candles' : 'history-candles'"), 'OKX candles + history-candles pagination kept')
  assert.ok(barsOkxSource.includes("RETRYABLE_CODE = new Set(['50011'"), 'OKX rate-limit codes retried')
  assert.ok(barsSource.includes('okxSwapBars(symbol, interval, limit, { endTime })'), 'perpBars uses the paced OKX swap loader')
  assert.ok(barsSource.includes('await limited(() => json(url, { timeout: 15000, useProxy }))'), 'Binance page request is limited')
  assert.ok(barsSource.includes('await limited(() => json(`${TENCENT_US}?param='), 'Tencent request is limited')
  assert.ok(barsSource.includes('const ttl = ttlFor(interval)'), 'perpBars uses the interval-specific TTL')
  // Fullmarket-only names go OKX-first even in paper mode; legacy curated bases keep FAPI-first.
  assert.ok(barsSource.includes('const LEGACY_PAPER_BASES = new Set(['), 'legacy paper bases list present')
  assert.ok(barsSource.includes("const okxLive = venueInfo().venue === 'okx' && venueInfo().live"), 'live OKX path preserved')
  assert.ok(barsSource.includes('const isPaperFullmarket = isFullmarket && venueInfo().live !== true'), 'paper fullmarket detection wired')
  assert.ok(barsSource.includes('const okxFirst = okxLive || isPaperFullmarket'), 'OKX-first includes paper fullmarket')
  assert.ok(barsSource.includes('if (/USDT$/.test(symbol) && okxFirst) {'), 'OKX-first condition wired')
  assert.ok(barsSource.includes('readFullmarketSnapshot(symbol, { limit, now: Date.now() })'), 'paper fullmarket reads fresh collector snapshot first')
  assert.ok(barsSource.includes("if (isPaperFullmarket && endTime == null && interval === '1h') {"), 'collector snapshot is paper-only and 1h-only')
  assert.ok(barsSource.includes('if (rowsFresh(rows)) clearQuality(symbol)'), 'fresh OKX/FAPI tape clears stale/degraded markers')
  assert.ok(!/cached\([^)]*, 60000, \(\) => withLastGood\(okxStoreKey/.test(barsSource), 'OKX cache must not stay hard-coded at 60s')
  assert.ok(!barsSource.includes('cached(okxCachedKey, 60000'), 'OKX cache must not stay hard-coded at 60s')
  assert.ok(barsSource.includes('return cached(key, ttl, () => withLastGood(key, async () => {'), 'perp cache uses ttlFor(interval) (1h 60s / 1d 300s)')

  assert.match(engineSource, /import \{ envInt, mapSettledLimit \} from '\.\/yuanxi\/concurrency\.js'/)
  assert.match(engineSource, /const evalConcurrency = envInt\('D01_EVAL_CONCURRENCY', 8, \{ min: 1, max: 32 \}\)/)
  assert.match(engineSource, /const settled = await mapSettledLimit\(defs, evalConcurrency, def => \{/)
  assert.ok(!engineSource.includes('Promise.allSettled(defs.map(def => evaluate('), 'buildSnapshot must not fire all evaluates at once')
  assert.match(engineSource, /fastPath: fastPathInfo,/, 'timing exposes fast-path observability')
  assert.match(engineSource, /export function modelFastPathMode\(\)/)
  assert.match(engineSource, /export function modelFastPathEligible\(/)
  // Production evaluate calls never pass loadBars (only tests do).
  assert.ok(!/evaluate\([^\n]*loadBars/.test(engineSource.replace(/\/\*[\s\S]*?\*\//g, '')), 'loadBars is a test-only option')
})

test('modelFastPathMode / eligibility: auto only for >4 covered macro primary symbols; env off/on; non-covered/index/cn/regime-gated excluded', () => {
  const saved = process.env.D01_MODEL_FAST_PATH
  try {
    delete process.env.D01_MODEL_FAST_PATH
    assert.equal(engine.modelFastPathMode(), 'auto')
    for (const [value, expected] of [['0', false], ['off', false], ['false', false], ['1', true], ['on', true], ['yes', true], ['auto', 'auto'], ['bogus', 'auto']]) {
      process.env.D01_MODEL_FAST_PATH = value
      assert.equal(engine.modelFastPathMode(), expected, `D01_MODEL_FAST_PATH=${value}`)
    }
  } finally {
    if (saved === undefined) delete process.env.D01_MODEL_FAST_PATH
    else process.env.D01_MODEL_FAST_PATH = saved
  }

  const rklb = engine.defOf('RKLBUSDT')
  const nvda = engine.defOf('NVDAUSDT')
  const btc = engine.defOf('BTCUSDT')
  const index = engine.defOf('SH000001')
  const cn = engine.defOf('600519')
  const yx4 = { enabled: true, mode: 'primary', engine: 'macro', covered: new Set(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT']), signals: new Map(), staleKeys: [] }
  const covered172 = new Set(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'RKLBUSDT', ...Array.from({ length: 167 }, (_, i) => `SYM${i}USDT`)])
  const yxFull = { enabled: true, mode: 'primary', engine: 'macro', covered: covered172, signals: new Map(), staleKeys: [] }

  // Legacy 4-coin: default 'auto' does NOT take the fast path (full classic remains).
  assert.equal(engine.modelFastPathEligible({ yuanxi: yx4, def: btc, setting: 'auto' }), false)
  // ...unless explicitly forced on.
  assert.equal(engine.modelFastPathEligible({ yuanxi: yx4, def: btc, setting: true }), true)
  assert.equal(engine.modelFastPathEligible({ yuanxi: yx4, def: btc, setting: false }), false)

  // Full-market (>4 covered): auto is on for covered symbols only.
  assert.equal(engine.modelFastPathEligible({ yuanxi: yxFull, def: rklb, setting: 'auto' }), true)
  assert.equal(engine.modelFastPathEligible({ yuanxi: yxFull, def: btc, setting: 'auto' }), true)
  assert.equal(engine.modelFastPathEligible({ yuanxi: yxFull, def: nvda, setting: 'auto' }), false, 'non-covered stays classic')
  assert.equal(engine.modelFastPathEligible({ yuanxi: yxFull, def: index, setting: true }), false)
  assert.equal(engine.modelFastPathEligible({ yuanxi: yxFull, def: cn, setting: true }), false)
  assert.equal(engine.modelFastPathEligible({ yuanxi: yxFull, def: rklb, setting: false }), false)
  // Any regime-specific core cell (exact-regime gate/cell can mask a wildcard) -> that symbol falls back to classic.
  assert.equal(engine.modelFastPathEligible({ yuanxi: yxFull, def: rklb, setting: 'auto', gateKeys: new Set(['RKLBUSDT']) }), false)
  assert.equal(engine.modelFastPathEligible({ yuanxi: yxFull, def: btc, setting: 'auto', gateKeys: new Set(['RKLBUSDT']) }), true)

  // Only macro primary mode with an enabled bridge is eligible.
  assert.equal(engine.modelFastPathEligible({ yuanxi: { ...yxFull, mode: 'advisory' }, def: rklb, setting: true }), false)
  assert.equal(engine.modelFastPathEligible({ yuanxi: { ...yxFull, mode: 'advisory' }, def: rklb, setting: 'auto' }), false)
  assert.equal(engine.modelFastPathEligible({ yuanxi: { ...yxFull, enabled: false }, def: rklb, setting: true }), false)
  assert.equal(engine.modelFastPathEligible({ yuanxi: { ...yxFull, engine: 'mtf', status: { engine: 'mtf' } }, def: rklb, setting: true }), false)
  assert.equal(engine.modelFastPathEligible({ yuanxi: yxFull, def: undefined, setting: true }), false)
})

test('4-coin macro: fast path (forced on) matches classic on direction/size/plan/stop/ATR/evidence for a covered valid signal; veto -> flat; non-covered classic', async () => {
  seed(DEPLOY_4, ROWS_4)
  const yx = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: NOW })
  assert.equal(yx.covered.size, 4)
  assert.equal(yx.signals.size, 4)
  const btc = engine.defOf('BTCUSDT')
  const classic = await run(btc, yx, { fastModel: false })
  const fast = await run(btc, yx, { fastModel: true })

  assert.equal(classic.fastPath, false)
  assert.equal(fast.fastPath, true)
  assert.equal(classic.signal.engine, 'yuanxi')
  assert.equal(fast.signal.engine, 'yuanxi')
  // model decision: identical in every money-moving field
  assert.equal(fast.signal.direction, 'long')
  assert.equal(fast.signal.direction, classic.signal.direction)
  for (const field of ['net', 'conviction', 'modelNet', 'modelSize', 'modelVersion']) {
    assert.deepEqual(fast.signal[field], classic.signal[field], `signal.${field}`)
  }
  assert.equal(fast.signal.engine, 'yuanxi')
  assert.equal(fast.signal.modelVersion, fast.signal.modelVersion)
  assert.deepEqual(fast.plan, classic.plan, 'model plan: entry/stop/target1/target2/stopDistance/risk/reward')
  assert.equal(fast.plan.direction, 'long')
  assert.ok(fast.plan.stop < fast.plan.entry && fast.plan.entry < fast.plan.target1 && fast.plan.target1 < fast.plan.target2, 'same stop/target geometry as classic model plan')
  assert.deepEqual(fast.reference, classic.reference)
  assert.deepEqual(fast.yuanxi, classic.yuanxi, 'yuanxi instrument info (valid/direction/size/modelVersion/predictionId/stalePolicy)')
  // price/ATR/high-low/evidence/correlation input come from the same 1h tape
  assert.equal(fast.price, classic.price)
  assert.equal(fast.features.atr, classic.features.atr)
  assert.equal(fast.features.atrPct, classic.features.atrPct)
  assert.deepEqual(fast.lastBar, classic.lastBar)
  assert.equal(fast.dataQuality, classic.dataQuality)
  assert.equal(fast.dataQuality, 'live')
  assert.equal(fast.evidence.source, 'okx-swap')
  assert.equal(fast.evidence.quality, 'live')
  assert.deepEqual(fast.hourlyReturns, classic.hourlyReturns)
  assert.equal(fast.pct24, classic.pct24)
  assert.ok(Array.isArray(fast.spark) && fast.spark.length === 48)
  assert.equal(fast.fastPath, true)
  // Expected model sizing (BTC conf .25 -> 0.45 abs; long -> +conviction)
  const abs = 0.3 + 0.6 * 0.25
  assert.ok(Math.abs(fast.signal.modelSize - abs) < 1e-12)
  assert.ok(Math.abs(fast.yuanxi.size - abs) < 1e-12)
  assert.ok(Math.abs(fast.yuanxi.size - classic.yuanxi.size) < 1e-12)
  assert.ok(Math.abs(fast.signal.net - convictionFromSize(abs)) < 1e-12)
  assert.equal(fast.yuanxi.predictionId, `macro_4h_${SLOT}_BTC`)
  assert.equal(fast.yuanxi.predictionId, classic.yuanxi.predictionId)
  assert.equal(fast.yuanxi.entryMs, classic.yuanxi.entryMs)
  assert.equal(fast.yuanxi.validUntilMs, classic.yuanxi.validUntilMs)
  assert.equal(fast.yuanxi.late, classic.yuanxi.late)
  // Fast path is model-only: the stub combined contributes nothing except the model
  // row; the classic path still carries the classic rows behind the model row.
  assert.equal(fast.signal.contributions[0].id, 'yuanshi')
  assert.equal(fast.signal.contributions.length, 1)
  assert.equal(classic.signal.contributions[0].id, 'yuanshi')
  assert.ok(classic.signal.contributions.length >= 1)
  assert.equal(fast.signal.baseNet, 0)
  assert.equal(fast.slow, null)
  assert.equal(classic.slow != null, true)
  // No model signal => fast never invokes classic combine; ATR still computed from 1h.
  assert.equal(fast.plan.stopDistance, classic.plan.stopDistance)

  // The fast path asks the loader for the 1h tape only; the classic path loads
  // both clocks (and in production the 1d request is the one that is saved).
  const fastCalls = []
  await engine.evaluate(btc, deriv(), [], null, null, { yuanxi: yx }, {
    fastModel: true,
    loadBars: async (_def, opts = {}) => { fastCalls.push(opts.fastOnly === true); return { fast: FAST_BARS, slow: SLOW_BARS } },
  })
  assert.deepEqual(fastCalls, [true], 'fast path requests 1h bars only (slow ignored)')
  const classicCalls = []
  await engine.evaluate(btc, deriv(), [], null, null, { yuanxi: yx }, {
    fastModel: false,
    loadBars: async (_def, opts = {}) => { classicCalls.push(opts.fastOnly === true); return { fast: FAST_BARS, slow: SLOW_BARS } },
  })
  assert.deepEqual(classicCalls, [false], 'classic path keeps the fast+slow bar pair')

  // Veto: both paths yield flat, no plan, and modelUpdatePolicy blocks the entry.
  const veto = { veto: ['BTCUSDT'] }
  const fastVeto = await run(btc, yx, { fastModel: true, overlay: veto })
  const classicVeto = await run(btc, yx, { fastModel: false, overlay: veto })
  assert.equal(fastVeto.signal.vetoed, true)
  assert.equal(classicVeto.signal.vetoed, true)
  assert.equal(fastVeto.signal.direction, 'flat')
  assert.equal(classicVeto.signal.direction, 'flat')
  assert.equal(fastVeto.plan, null)
  assert.equal(classicVeto.plan, null)
  for (const item of [fastVeto, classicVeto]) {
    const policy = modelUpdatePolicy({ info: item.yuanxi, signal: item.signal, direction: null, hasPosition: false, stalePolicy: 'flatten' })
    assert.deepEqual(policy, { direction: null, closeOnly: false, closeReason: null })
  }

  // 4-coin auto mode: BTC is NOT fast (covered.size = 4) -> full classic evaluate.
  assert.equal(engine.modelFastPathEligible({ yuanxi: yx, def: btc, setting: 'auto' }), false)

  // Non-covered NVDA: always classic, no model override, even with a valid BTC signal.
  const nvda = engine.defOf('NVDAUSDT')
  assert.equal(engine.modelFastPathEligible({ yuanxi: yx, def: nvda, setting: true }), false)
  const nvdaItem = await run(nvda, yx, { fastModel: false })
  assert.equal(nvdaItem.signal.engine, 'classic')
  assert.equal(nvdaItem.yuanxi, null)
  assert.equal(nvdaItem.fastPath, false)
})

test('full-market covered stale: fast path stays model-owned -> flat + modelUpdatePolicy close-only (never a classic entry); valid RKLB short matches classic; non-covered classic', async () => {
  seed(DEPLOY_FULL, ROWS_FULL)
  const yx = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: NOW })
  assert.equal(yx.covered.size, 5)
  assert.deepEqual([...yx.signals.keys()].sort(), ['BNBUSDT', 'BTCUSDT', 'RKLBUSDT', 'SOLUSDT'])
  assert.equal(yx.signals.has('ETHUSDT'), false)

  const eth = engine.defOf('ETHUSDT')
  assert.equal(engine.modelFastPathEligible({ yuanxi: yx, def: eth, setting: 'auto' }), true, 'covered stale is still a covered fast-path symbol')
  const fastEth = await run(eth, yx, { fastModel: true })
  const classicEth = await run(eth, yx, { fastModel: false })
  assert.equal(fastEth.fastPath, true)
  assert.equal(fastEth.signal.engine, 'yuanxi')
  assert.equal(fastEth.yuanxi.covered, true)
  assert.equal(fastEth.yuanxi.valid, false)
  assert.equal(fastEth.signal.direction, 'flat', 'fast path yields flat for a stale covered symbol')
  assert.equal(fastEth.plan, null)
  // Classic path still labels it model-owned (primary without a valid signal);
  // whatever the classic score says, modelUpdatePolicy blocks a new entry.
  assert.equal(classicEth.signal.engine, 'yuanxi')
  assert.equal(classicEth.yuanxi.valid, false)
  const policyFast = modelUpdatePolicy({ info: fastEth.yuanxi, signal: fastEth.signal, direction: null, hasPosition: false, stalePolicy: 'flatten' })
  const policyClassic = modelUpdatePolicy({ info: classicEth.yuanxi, signal: classicEth.signal, direction: classicEth.signal.direction === 'long' || classicEth.signal.direction === 'short' ? classicEth.signal.direction : null, hasPosition: false, stalePolicy: 'flatten' })
  assert.deepEqual(policyFast, { direction: null, closeOnly: false, closeReason: null })
  assert.deepEqual(policyClassic, { direction: null, closeOnly: false, closeReason: null })
  // Existing position: stale covered -> close-only under stalePolicy=flatten, both paths.
  const closeFast = modelUpdatePolicy({ info: fastEth.yuanxi, signal: fastEth.signal, direction: null, hasPosition: true, neverSeen: false, stalePolicy: 'flatten' })
  const closeClassic = modelUpdatePolicy({ info: classicEth.yuanxi, signal: classicEth.signal, direction: classicEth.signal.direction === 'long' || classicEth.signal.direction === 'short' ? classicEth.signal.direction : null, hasPosition: true, neverSeen: false, stalePolicy: 'flatten' })
  assert.deepEqual(closeFast, { direction: null, closeOnly: true, closeReason: 'model-unavailable' })
  assert.deepEqual(closeFast, closeClassic)
  // ...and hold policy keeps it (no classic entry, no close) in both.
  const holdFast = modelUpdatePolicy({ info: fastEth.yuanxi, signal: fastEth.signal, direction: null, hasPosition: true, stalePolicy: 'hold' })
  assert.deepEqual(holdFast, { direction: null, closeOnly: false, closeReason: null })
  // No classic score can leak into the fast stale signal's direction.
  assert.notEqual(fastEth.signal.direction, 'long')
  // ATR/price still present so open positions can be marked/trailed.
  assert.ok(Number.isFinite(fastEth.features.atr) && fastEth.features.atr > 0)
  assert.ok(Number.isFinite(fastEth.price) && fastEth.price > 0)
  assert.equal(fastEth.dataQuality, 'live')
  assert.ok(fastEth.lastBar.high >= fastEth.lastBar.low)

  // Valid RKLB short (fast) vs classic: identical model direction/size/plan.
  const rklb = engine.defOf('RKLBUSDT')
  const fastRklb = await run(rklb, yx, { fastModel: true })
  const classicRklb = await run(rklb, yx, { fastModel: false })
  assert.equal(fastRklb.signal.engine, 'yuanxi')
  assert.equal(fastRklb.signal.direction, 'short')
  assert.equal(classicRklb.signal.direction, 'short')
  assert.equal(fastRklb.signal.modelSize, classicRklb.signal.modelSize)
  assert.equal(fastRklb.yuanxi.size, classicRklb.yuanxi.size)
  assert.equal(fastRklb.signal.modelNet, classicRklb.signal.modelNet)
  assert.deepEqual(fastRklb.plan, classicRklb.plan)
  assert.equal(fastRklb.yuanxi.predictionId, `macro_4h_${SLOT}_RKLB`)
  assert.equal(fastRklb.features.atr, classicRklb.features.atr)

  // Non-covered NVDA is never eligible and stays classic.
  assert.equal(engine.modelFastPathEligible({ yuanxi: yx, def: engine.defOf('NVDAUSDT'), setting: 'auto' }), false)
  const nvda = await run(engine.defOf('NVDAUSDT'), yx, { fastModel: false })
  assert.equal(nvda.signal.engine, 'classic')
  assert.equal(nvda.yuanxi, null)
})

// ---------------------------------------------------------------------------
// "Classic × model" control modes: fastPath eligibility + engine evaluate
// ---------------------------------------------------------------------------
const controlOf = (mode, over = {}) => resolveControlConfig({ control: { mode, ...over } })

test('control modes: fastPath eligibility — classic-needed modes never fast; model_only/shadow_classic fast even stale; model_primary fallback=classic fast only for valid model; old modes unchanged', () => {
  const rklb = engine.defOf('RKLBUSDT')
  const btc = engine.defOf('BTCUSDT')
  const eth = engine.defOf('ETHUSDT')
  const nvda = engine.defOf('NVDAUSDT')
  const yx = {
    enabled: true, mode: 'primary', engine: 'macro',
    covered: new Set(['BTCUSDT', 'ETHUSDT', 'RKLBUSDT']), // size 3 (<4) to prove control modes ignore the legacy >4 auto rule
    signals: new Map([['BTCUSDT', { direction: 'long' }], ['RKLBUSDT', { direction: 'short' }]]),
    staleKeys: ['ETHUSDT'], neverSeen: new Set(),
  }
  const elig = (def, control, setting = 'auto') => engine.modelFastPathEligible({ yuanxi: yx, def, setting, control })

  // Modes that need classic evaluation: never fast (even with a valid model / forced setting).
  for (const mode of ['classic_only', 'model_primary_classic_aux', 'classic_primary_model_aux', 'blend', 'shadow_model']) {
    const control = controlOf(mode)
    assert.equal(elig(rklb, control), false, `${mode} valid model not fast`)
    assert.equal(elig(rklb, control, true), false, `${mode} cannot be forced fast`)
    assert.equal(elig(eth, control, true), false, `${mode} stale not fast`)
  }
  // model_only / shadow_classic: covered fast regardless of signal validity; non-covered/index excluded.
  for (const mode of ['model_only', 'shadow_classic']) {
    const control = controlOf(mode)
    assert.equal(elig(rklb, control), true, `${mode} valid covered fast (control overrides legacy <=4 auto rule)`)
    assert.equal(elig(eth, control), true, `${mode} stale covered fast (flat/stalePolicy, no classic needed)`)
    assert.equal(elig(nvda, control), false, `${mode} non-covered never fast`)
    assert.equal(elig(rklb, control, false), false, `${mode} D01_MODEL_FAST_PATH=0 disables`)
    assert.equal(elig(engine.defOf('SH000001'), control), false, `${mode} index excluded`)
  }
  // model_primary: fallback=classic -> fast only for symbols with a valid model signal; fallback=flat -> stale also fast.
  const mpClassic = controlOf('model_primary')
  assert.equal(elig(rklb, mpClassic), true)
  assert.equal(elig(btc, mpClassic), true)
  assert.equal(elig(eth, mpClassic), false, 'stale covered needs classic fallback')
  const mpFlat = controlOf('model_primary', { modelPrimaryFallback: 'flat' })
  assert.equal(elig(eth, mpFlat), true, 'fallback=flat needs no classic for stale')
  // Legacy (no control): unchanged auto rule for <=4 covered; advisory stays off.
  assert.equal(elig(rklb, null), false)
  assert.equal(elig(rklb, null, true), true)
  assert.equal(engine.modelFastPathEligible({ yuanxi: { ...yx, mode: 'advisory' }, def: rklb, setting: 'auto', control: null }), false)
})

test('control modes through evaluate(): classic_only engine=classic; model_only/shadow_classic engine=yuanxi; stale covered stays model-owned; fallback classic; blend score; control audit attached only in control modes', async () => {
  seed(DEPLOY_FULL, ROWS_FULL)
  const yx = await provider.prepareYuanxi({ config: config(), defs: DEFS, now: NOW })
  assert.equal(yx.covered.size, 5)
  assert.equal(yx.signals.has('ETHUSDT'), false, 'ETH is covered but stale')
  const rklb = engine.defOf('RKLBUSDT')
  const eth = engine.defOf('ETHUSDT')
  const runC = (def, mode, over = {}, { fastModel = false, overlay = null } = {}) => engine.evaluate(
    def, deriv(), [], overlay, null, { yuanxi: yx, control: controlOf(mode, over) }, { fastModel, loadBars },
  )

  // Legacy evaluate (no control): no `control` field added; unchanged.
  const legacy = await run(rklb, yx, { fastModel: false })
  assert.equal('control' in legacy, false)
  assert.equal('control' in legacy.signal, false)
  assert.equal(legacy.yuanxi.control, undefined)
  assert.equal(legacy.signal.engine, 'yuanxi')
  assert.equal(legacy.signal.direction, 'short')

  // classic_only: covered RKLB ignores the short model, classic mock tape decides; classic ATR plan.
  const classicOnly = await runC(rklb, 'classic_only', {}, { fastModel: false })
  assert.equal(classicOnly.signal.engine, 'classic')
  assert.equal(classicOnly.control.mode, 'classic_only')
  assert.ok(['classic', 'flat'].includes(classicOnly.control.driver), 'driver is classic (or flat when the classic tape has no entry)')
  assert.equal(classicOnly.signal.control.mode, 'classic_only')
  assert.equal(classicOnly.yuanxi.control.mode, 'classic_only')
  assert.equal(classicOnly.signal.contributions.some(row => row.id === 'yuanshi'), false)
  assert.equal(classicOnly.signal.direction, classicOnly.control.classicDirection)
  if (classicOnly.signal.direction === 'flat') {
    assert.equal(classicOnly.plan, null, 'classic tape has no entry -> flat/no plan')
    assert.equal(classicOnly.control.classicNet >= -0.24 && classicOnly.control.classicNet <= 0.24, true)
  } else {
    assert.ok(classicOnly.plan, 'classic plan exists')
    const sign = classicOnly.signal.direction === 'long' ? 1 : -1
    assert.ok(Math.abs(classicOnly.plan.stop - (classicOnly.price - sign * classicOnly.features.atr * 1.35)) < 1e-6, 'classic ATR plan geometry, not model forecast geometry')
  }
  // model stale (ETH) still classic in classic_only.
  const classicStale = await runC(eth, 'classic_only', {}, { fastModel: false })
  assert.equal(classicStale.signal.engine, 'classic')
  assert.equal(classicStale.signal.direction, classicStale.control.classicDirection)
  assert.equal(classicStale.fastPath, false)

  // model_only: RKLB short model wins (fast path, 1h only); model plan, model engine.
  const modelOnly = await runC(rklb, 'model_only', {}, { fastModel: true })
  assert.equal(modelOnly.fastPath, true)
  assert.equal(modelOnly.signal.engine, 'yuanxi')
  assert.equal(modelOnly.signal.direction, 'short')
  assert.equal(modelOnly.control.mode, 'model_only')
  assert.equal(modelOnly.control.driver, 'model')
  assert.equal(modelOnly.control.classicUsed, false)
  assert.equal(modelOnly.plan.direction, 'short')
  assert.equal(modelOnly.plan.stop, Number((modelOnly.price * 1.2).toFixed(8)), 'model plan: short risk=clamp(up=.70, max .20) -> stop = price*1.20')
  assert.equal(modelOnly.signal.modelSize, -0.48, 'RKLB conf .30 -> size .48 (short)')
  assert.equal(modelOnly.yuanxi.size, -0.48)
  assert.equal(modelOnly.signal.contributions[0].id, 'yuanshi')
  // model_only stale ETH: fast model-owned flat, stalePolicy closes an existing position.
  const modelStale = await runC(eth, 'model_only', {}, { fastModel: true })
  assert.equal(modelStale.fastPath, true)
  assert.equal(modelStale.signal.engine, 'yuanxi')
  assert.equal(modelStale.signal.direction, 'flat')
  assert.equal(modelStale.plan, null)
  assert.equal(modelStale.yuanxi.valid, false)
  assert.equal(modelStale.control.fallback, 'stale')
  assert.deepEqual(modelUpdatePolicy({ info: modelStale.yuanxi, signal: modelStale.signal, direction: null, hasPosition: true, neverSeen: false, stalePolicy: 'flatten' }), { direction: null, closeOnly: true, closeReason: 'model-unavailable' })

  // shadow_classic: same model execution as model_only (fast path allowed); classic is only observed.
  const shadowClassic = await runC(rklb, 'shadow_classic', {}, { fastModel: true })
  assert.equal(shadowClassic.signal.engine, 'yuanxi')
  assert.equal(shadowClassic.signal.direction, 'short')
  assert.equal(shadowClassic.control.mode, 'shadow_classic')
  assert.equal(shadowClassic.control.classicUsed, false)
  assert.equal(shadowClassic.fastPath, true)

  // shadow_model: classic mock tape executes (fast path not allowed; full classic eval with mock slow).
  const shadowModel = await runC(rklb, 'shadow_model', {}, { fastModel: false })
  assert.equal(shadowModel.signal.engine, 'classic')
  assert.equal(shadowModel.control.mode, 'shadow_model')
  assert.equal(shadowModel.signal.contributions.some(row => row.id === 'yuanshi'), false)
  assert.equal(shadowModel.signal.direction, shadowModel.control.classicDirection)

  // model_primary: valid RKLB model wins; stale ETH falls back to classic (engine classic, classic direction/plan).
  const mpValid = await runC(rklb, 'model_primary', {}, { fastModel: true })
  assert.equal(mpValid.signal.engine, 'yuanxi')
  assert.equal(mpValid.signal.direction, 'short')
  const mpStale = await runC(eth, 'model_primary', {}, { fastModel: false })
  assert.equal(mpStale.signal.engine, 'classic')
  assert.equal(mpStale.control.fallback, 'classic')
  assert.equal(mpStale.signal.direction, mpStale.control.classicDirection)
  assert.equal(mpStale.fastPath, false)
  const mpStaleFlat = await runC(eth, 'model_primary', { modelPrimaryFallback: 'flat' }, { fastModel: true })
  assert.equal(mpStaleFlat.signal.engine, 'yuanxi')
  assert.equal(mpStaleFlat.signal.direction, 'flat')
  assert.equal(mpStaleFlat.control.fallback, 'flat')
  assert.equal(mpStaleFlat.fastPath, true)

  // blend: score = .5*modelSigned + .5*classicNet; classic is evaluated (no fast path); audit score/weights exposed.
  const blend = await runC(rklb, 'blend', {}, { fastModel: false })
  const modelSigned = blend.control.modelSigned
  const classicNet = blend.control.classicNet
  assert.equal(blend.fastPath, false)
  assert.equal(blend.control.mode, 'blend')
  assert.ok(Math.abs(blend.control.score - Number((0.5 * modelSigned + 0.5 * classicNet).toFixed(4))) < 1e-9, 'blend score = wm*modelSigned + wc*classicNet')
  assert.deepEqual(blend.control.weights, { model: 0.5, classic: 0.5 })
  assert.equal(blend.control.classicUsed, true)
  assert.equal(blend.signal.contributions[0].id, 'yuanshi')
  assert.equal(blend.signal.contributions.some(row => row.id === 'trend'), true, 'blend carries both sides')

  // model_primary_classic_aux needs classic -> full evaluate (fastPath false); audit says classic was used.
  const aux = await runC(rklb, 'model_primary_classic_aux', {}, { fastModel: false })
  assert.equal(aux.fastPath, false)
  assert.equal(aux.control.mode, 'model_primary_classic_aux')
  assert.equal(typeof aux.control.classicDirection, 'string', 'classic was evaluated for the aux decision')
  assert.equal(aux.signal.engine, 'yuanxi', 'model executes unless conflictAction=classic/flat')
  assert.ok(['none', 'weak', 'strong', 'aux_unavailable'].includes(aux.control.conflict))
  // classic_primary_model_aux: classic engine unless model overrides/leads.
  const cpu = await runC(rklb, 'classic_primary_model_aux', {}, { fastModel: false })
  assert.equal(cpu.fastPath, false)
  assert.equal(cpu.control.mode, 'classic_primary_model_aux')
  assert.ok(['classic', 'yuanxi'].includes(cpu.signal.engine))
  assert.ok(['none', 'weak', 'strong', 'aux_unavailable'].includes(cpu.control.conflict))
  // Veto in a control mode: flat, no plan, control.vetoed.
  const vetoed = await runC(rklb, 'model_only', {}, { fastModel: true, overlay: { veto: ['RKLBUSDT'] } })
  assert.equal(vetoed.signal.direction, 'flat')
  assert.equal(vetoed.plan, null)
  assert.equal(vetoed.control.vetoed, true)
  assert.equal(vetoed.control.conflict, 'veto')
})
