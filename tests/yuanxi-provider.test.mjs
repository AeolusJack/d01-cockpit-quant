/**
 * YUANSHI provider orchestration with an in-memory collector and fake service.
 * Covers pre-window refresh, caching, late/abstain handling, venue selection,
 * evidence flow back to the service, and the read-only status view.
 */
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-yuanxi-provider-'))
process.env.D01_STATE_DIR = ROOT
delete process.env.D01_YUANXI_TOKEN
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const provider = await import('../packages/d01-quant/quant/yuanxi/provider.js')
const { HORIZON_MS, HOUR_MS, SLOT_MS } = await import('../packages/d01-quant/quant/yuanxi/protocol.js')

const ENTRY = Date.UTC(2026, 0, 1, 8, 0, 0)
const NOW = ENTRY - 30 * 60_000
const DEFS = [
  { key: 'BTCUSDT', label: 'BTC', symbol: 'BTCUSDT', market: 'crypto', kind: 'perp' },
  { key: 'ETHUSDT', label: 'ETH', symbol: 'ETHUSDT', market: 'crypto', kind: 'perp' },
  { key: 'SOLUSDT', label: 'SOL', symbol: 'SOLUSDT', market: 'crypto', kind: 'perp' },
  { key: 'NVDAUSDT', label: 'NVDA', symbol: 'NVDAUSDT', market: 'us', kind: 'perp' },
  { key: '600519', label: '600519', zh: '贵州茅台', market: 'cn', kind: 'stock' },
  { key: 'SH000001', label: 'SH', market: 'cn', kind: 'index' },
]

function baseConfig(overrides = {}) {
  return {
    yuanxi: {
      enabled: true,
      engine: 'ys',
      // These tests pin the legacy ys bridge mechanics (including empty-signal
      // states); disable the new auto-fallback so no-signal ticks stay as-is.
      autoFallback: false,
      mode: 'primary',
      baseUrl: 'http://127.0.0.1:8787',
      venue: 'auto',
      stalePolicy: 'flatten',
      prewindowMin: 58,
      settleDelayMin: 120,
      autoTrainEnabled: true,
      autoPromote: false,
      ...overrides,
    },
  }
}

function makeForecast({ entryMs = ENTRY, venue = 'binance', symbol, size, madeAt }) {
  const direction = size > 0 ? 'long' : size < 0 ? 'short' : 'flat'
  return {
    schema: 'yuanshi.forecast.v1',
    prediction_id: `pred_${venue}_${symbol}_${entryMs}`,
    model_version: 'ys-test',
    entry_ms: entryMs,
    anchor_ms: entryMs - 2 * HOUR_MS,
    exit_ms: entryMs + HORIZON_MS,
    made_at: madeAt ?? entryMs - 5 * 60_000,
    late: (madeAt ?? entryMs - 5 * 60_000) >= entryMs,
    venue,
    symbol,
    direction,
    net: size * 0.01,
    up: 0.02,
    down: 0.01,
    size,
    strength: 0.5,
    threshold: 0.003,
    features: 43,
    features_digest: 'digest',
    warnings: [],
  }
}

function makeEnv({ sizes = { BTC: 0.3, ETH: -0.2, SOL: 0 }, late = false, failSymbol = null, pending = [] } = {}) {
  const calls = { packet: [], forecast: [], outcome: [], outcomes: [], health: 0, models: 0, jobs: 0, dataset: 0 }
  const collector = {
    async collectObservationPacket({ venue, symbol, entryMs, nowMs }) {
      calls.packet.push({ venue, symbol, entryMs, nowMs })
      return { schema: 'yuanshi.observation.v1', entry_ms: entryMs, venue, symbol, series: {} }
    },
    async collectOutcome({ venue, symbol, entryMs, exitMs, nowMs }) {
      calls.outcome.push({ venue, symbol, entryMs, exitMs, nowMs })
      return {
        ok: true,
        entry_price: 100,
        exit_price: 102,
        high: 103,
        low: 99,
        funding_paid: 0.0001,
        label_ready_at: nowMs,
      }
    },
  }
  const client = {
    baseUrl: 'http://127.0.0.1:8787',
    async forecast(packet) {
      calls.forecast.push(packet)
      if (failSymbol && packet.symbol === failSymbol) throw new Error(`upstream failed for ${packet.symbol}`)
      const size = sizes[packet.symbol] ?? 0
      return {
        ok: true,
        forecast: makeForecast({
          entryMs: packet.entry_ms,
          venue: packet.venue,
          symbol: packet.symbol,
          size,
          madeAt: late ? packet.entry_ms : packet.entry_ms - 5 * 60_000,
        }),
      }
    },
    async predictions({ status } = {}) {
      assert.equal(status, 'open')
      return { ok: true, predictions: pending }
    },
    async outcomes(list) {
      calls.outcomes.push(list)
      return { ok: true, accepted: list.length, duplicates: 0, total: list.length, results: list.map(row => ({ prediction_id: row.prediction_id, status: 'accepted' })) }
    },
    async health() { calls.health += 1; return { ok: true, service: 'yuanshi-service', version: '0.2.0', active_version: 'ys-test', device: 'cpu', auto_train: true, auto_promote: false, now_ms: Date.now() } },
    async models() {
      calls.models += 1
      return {
        ok: true,
        active: 'ys-test',
        versions: [
          { version: 'ys-test', status: 'active', created_at: '2026-01-01T00:00:00Z', bootstrap: true, gate: { passed: true, bootstrap: true } },
          { version: 'ys-new', status: 'shadow', created_at: '2026-01-02T00:00:00Z', parent: 'ys-test', gate: { passed: true, improvement: 0.04 } },
          { version: 'ys-bad', status: 'rejected', created_at: '2026-01-03T00:00:00Z', parent: 'ys-test', gate: { passed: false, improvement: -0.01 } },
        ],
      }
    },
    async jobs() { calls.jobs += 1; return { ok: true, jobs: [{ id: 'job_1', status: 'completed', created_at: '2026-01-03T00:00:00Z', version: 'ys-new' }] } },
    async datasetStats() { calls.dataset += 1; return { ok: true, stats: { sample_count: 12, pending_count: 3 } } },
  }
  return { calls, client, collector }
}

beforeEach(() => {
  provider.resetYuanxiRuntimeForTests()
})

test('pre-window refresh maps size to long/short/flat and caches for the next tick', async () => {
  const { calls, client, collector } = makeEnv()
  const state = await provider.prepareYuanxi({ defs: DEFS, config: baseConfig(), marketVenue: 'binance', now: NOW, awaitRefresh: true, client, collector })
  assert.equal(state.enabled, true)
  assert.equal(state.venue, 'binance')
  assert.deepEqual([...state.covered].sort(), ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'])
  assert.equal(calls.forecast.length, 3)
  assert.equal(calls.packet.length, 3)
  // Before the entry boundary the forecast is only "upcoming": it must not be
  // traded yet, and it must not count as a previously seen signal.
  assert.equal(state.signals.size, 0)
  assert.deepEqual([...state.neverSeen].sort(), ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'])

  // Next tick inside the same pre-window: cached forecasts, no new collection.
  await provider.prepareYuanxi({ defs: DEFS, config: baseConfig(), marketVenue: 'binance', now: NOW + 60_000, awaitRefresh: true, client, collector })
  assert.equal(calls.forecast.length, 3)

  // At/after the entry boundary the sealed forecasts become tradable signals.
  const live = await provider.prepareYuanxi({ defs: DEFS, config: baseConfig(), marketVenue: 'binance', now: ENTRY + 60_000, awaitRefresh: true, client, collector })
  assert.equal(calls.forecast.length, 3, 'no second refresh outside the next pre-window')
  assert.equal(live.signals.size, 3)
  assert.equal(live.neverSeen.size, 0)
  assert.equal(live.signals.get('BTCUSDT').direction, 'long')
  assert.ok(Math.abs(live.signals.get('BTCUSDT').conviction - 0.625) < 1e-9)
  assert.equal(live.signals.get('ETHUSDT').direction, 'short')
  assert.equal(live.signals.get('SOLUSDT').direction, 'flat')
  assert.equal(live.signals.get('SOLUSDT').conviction, 0)
  assert.equal(live.signals.has('NVDAUSDT'), false)
  assert.equal(live.staleKeys.length, 0)
})

test('late forecasts are recorded but never become tradable signals', async () => {
  const { calls, client, collector } = makeEnv({ late: true })
  const state = await provider.prepareYuanxi({ defs: DEFS, config: baseConfig(), marketVenue: 'binance', now: NOW, awaitRefresh: true, client, collector })
  assert.equal(calls.forecast.length, 3)
  assert.equal(state.status.lastRefresh.late, 3)
  assert.equal(state.status.lastRefresh.ok, true)
  const live = await provider.prepareYuanxi({ defs: DEFS, config: baseConfig(), marketVenue: 'binance', now: ENTRY + 60_000, awaitRefresh: true, client, collector })
  assert.equal(live.signals.size, 0)
  assert.equal(live.neverSeen.size, 0, 'a late forecast for the active slot still counts as seen')
  assert.deepEqual(live.staleKeys.sort(), ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'])
})

test('a failing target does not block the others and is retried after a throttle', async () => {
  const { calls, client, collector } = makeEnv({ failSymbol: 'ETH' })
  const pre = await provider.prepareYuanxi({ defs: DEFS, config: baseConfig(), marketVenue: 'binance', now: NOW, awaitRefresh: true, client, collector })
  assert.ok(pre.status.lastRefresh.errors.ETHUSDT)
  assert.equal(pre.status.lastRefresh.ok, false)
  assert.equal(calls.forecast.length, 3)
  const live = await provider.prepareYuanxi({ defs: DEFS, config: baseConfig(), marketVenue: 'binance', now: ENTRY + 60_000, awaitRefresh: true, client, collector })
  assert.equal(live.signals.has('BTCUSDT'), true)
  assert.equal(live.signals.has('ETHUSDT'), false)
  assert.equal(live.signals.has('SOLUSDT'), true)
  assert.deepEqual([...live.neverSeen], ['ETHUSDT'])
})

test('venue auto follows the execution venue (okx live) and passes it to collector/service', async () => {
  const { calls, client, collector } = makeEnv()
  const pre = await provider.prepareYuanxi({ defs: DEFS, config: baseConfig(), marketVenue: 'okx', now: NOW, awaitRefresh: true, client, collector })
  assert.equal(pre.venue, 'okx')
  assert.equal(calls.packet[0].venue, 'okx')
  const live = await provider.prepareYuanxi({ defs: DEFS, config: baseConfig(), marketVenue: 'okx', now: ENTRY + 60_000, awaitRefresh: true, client, collector })
  assert.equal(live.signals.get('BTCUSDT').forecast.venue, 'okx')
})

test('due predictions are settled from public bars/funding and posted once', async () => {
  const due = [{ prediction_id: 'pred_due', entry_ms: ENTRY - HORIZON_MS, exit_ms: ENTRY, venue: 'binance', symbol: 'BTC', model_version: 'ys-test' }]
  const { calls, client, collector } = makeEnv({ pending: due })
  const settleNow = ENTRY + 2 * HOUR_MS + 60_000
  const result = await provider.settleYuanxiOutcomes({ config: baseConfig(), now: settleNow, client, collector, force: true })
  assert.equal(result.due, 1)
  assert.equal(result.settled, 1)
  assert.equal(result.failed, 0)
  assert.equal(calls.outcomes.length, 1)
  const body = calls.outcomes[0][0]
  assert.equal(body.prediction_id, 'pred_due')
  assert.equal(body.entry_ms, ENTRY - HORIZON_MS)
  assert.equal(body.exit_ms, ENTRY)
  assert.equal(body.entry_price, 100)
  assert.equal(body.exit_price, 102)
  assert.equal(body.high, 103)
  assert.equal(body.low, 99)
  assert.equal(body.funding_paid, 0.0001)
  assert.ok(body.label_ready_at >= ENTRY + HOUR_MS)

  // The same due prediction is not posted twice by the platform.
  const second = await provider.settleYuanxiOutcomes({ config: baseConfig(), now: settleNow + 60_000, client, collector, force: true })
  assert.equal(second.settled, 0)
  assert.equal(calls.outcomes.length, 1)
})

test('status surfaces config, forecasts, normalized models and service health', async () => {
  const { calls, client, collector } = makeEnv()
  await provider.prepareYuanxi({ defs: DEFS, config: baseConfig(), marketVenue: 'binance', now: NOW, awaitRefresh: true, client, collector })
  const status = await provider.yuanxiStatus({ config: baseConfig(), defs: DEFS, marketVenue: 'binance', now: ENTRY + 60_000, client, collector, forceService: true })
  assert.equal(status.ok, true)
  assert.equal(status.config.enabled, true)
  assert.equal(status.config.hasToken, false)
  assert.equal('token' in status.config, false)
  assert.equal(status.service.ok, true)
  assert.equal(status.service.activeVersion, 'ys-test')
  assert.equal(status.forecasts.length, 3)
  assert.ok(status.forecasts.every(f => f.valid === true))
  const btc = status.forecasts.find(f => f.key === 'BTCUSDT')
  assert.equal(btc.direction, 'long')
  assert.equal(btc.size, 0.3)
  assert.ok(Math.abs(btc.net - 0.003) < 1e-12)
  assert.equal(btc.validUntilMs, ENTRY + HORIZON_MS)
  const shadow = status.models.find(m => m.version === 'ys-new')
  assert.equal(shadow.status, 'shadow')
  assert.equal(shadow.gatePassed, true)
  assert.equal(shadow.promotable, true)
  const rejected = status.models.find(m => m.version === 'ys-bad')
  assert.equal(rejected.gatePassed, false)
  assert.equal(rejected.promotable, false)
  assert.equal(status.jobs[0].id, 'job_1')
  assert.ok(calls.health >= 1 && calls.models >= 1)
})

test('manual refresh refuses outside the pre-window unless allowLate is explicit', async () => {
  const { calls, client, collector } = makeEnv()
  const afterEntry = ENTRY + 3 * HOUR_MS
  const refused = await provider.manualYuanxiRefresh({ config: baseConfig(), defs: DEFS, marketVenue: 'binance', now: afterEntry, client, collector })
  assert.equal(refused.ok, false)
  assert.equal(refused.code, 'not_in_prewindow')
  assert.equal(calls.forecast.length, 0)

  const late = await provider.manualYuanxiRefresh({ config: baseConfig(), defs: DEFS, marketVenue: 'binance', now: afterEntry, allowLate: true, client, collector })
  assert.equal(late.ok, true)
  assert.equal(late.late, true)
  assert.equal(calls.packet[0].entryMs, ENTRY)
  assert.equal(calls.forecast.length, 3)
})
