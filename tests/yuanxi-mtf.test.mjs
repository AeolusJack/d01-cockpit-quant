/**
 * Multi-timeframe scheduling tests: closed-bar collection, entry-grid timing,
 * signal reuse inside the grace window, and status shaping. The Python training
 * side is covered by yuanxi_service/tests/test_mtf.py; this file uses a fake
 * Binance endpoint and fake model service.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-yuanxi-mtf-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const { resolveYuanxiConfig } = await import('../packages/d01-quant/quant/yuanxi/provider.js')
const provider = await import('../packages/d01-quant/quant/yuanxi/provider.js')
const { CONFIG_DEFAULTS } = await import('../packages/d01-quant/quant/config.js')
const mtf = await import('../packages/d01-quant/quant/yuanxi/mtf.js')
const {
  mtfLatestEntryMs, MTF_TIMEFRAMES, MTF_DEFAULT_CONTEXT, mtfContextsFor, normalizeMtfContexts,
  mapBinanceRows, collectMtfLiveBars, collectMtfHistory,
} = await import('../packages/d01-quant/quant/yuanxi/mtf-collector.js')

const TF = 15 * 60_000
const ENTRY = Date.UTC(2026, 0, 1, 8, 0, 0)
const NOW = ENTRY + 6000
const DEFS = [
  { key: 'BTCUSDT', label: 'BTC', symbol: 'BTCUSDT', market: 'crypto', kind: 'perp' },
  { key: 'ETHUSDT', label: 'ETH', symbol: 'ETHUSDT', market: 'crypto', kind: 'perp' },
  { key: 'NVDAUSDT', label: 'NVDA', symbol: 'NVDAUSDT', market: 'us', kind: 'perp' },
]

function config(overrides = {}) {
  return {
    yuanxi: {
      enabled: true,
      engine: 'mtf',
      mode: 'primary',
      timeframe: '15m',
      horizonBars: 1,
      delaySec: 5,
      graceSec: 30,
      venue: 'auto',
      stalePolicy: 'flatten',
      baseUrl: 'http://127.0.0.1:8787',
      ...overrides,
    },
  }
}

function makeKlines({ intervalMs = TF, count = 60, lastOpen = ENTRY - TF, base = 100 } = {}) {
  const rows = []
  let price = base
  for (let i = 0; i < count; i += 1) {
    const ts = lastOpen - (count - 1 - i) * intervalMs
    const open = price
    const close = open * (1 + 0.0005 * Math.sin(i / 3))
    const high = Math.max(open, close) * 1.002
    const low = Math.min(open, close) * 0.998
    const volume = 1000 + i
    const quote = volume * close
    const taker = quote * 0.55
    rows.push([ts, open, high, low, close, volume, ts + intervalMs - 1, quote, 100, quote / close, taker, 0])
    price = close
  }
  return rows
}

const BINANCE_MS = { '3m': 3 * 60_000, '5m': 5 * 60_000, '15m': 15 * 60_000, '1h': 60 * 60_000, '4h': 4 * 60 * 60_000, '8h': 8 * 60 * 60_000, '12h': 12 * 60 * 60_000, '1d': 24 * 60 * 60_000 }

function fakeHttp({ nowMs = NOW } = {}) {
  const calls = []
  return {
    calls,
    async json(url) {
      calls.push(url)
      const u = new URL(url)
      const symbol = u.searchParams.get('symbol')
      const base = symbol?.startsWith('ETH') ? 3000 : symbol?.startsWith('BTC') ? 60000 : 100
      const interval = u.searchParams.get('interval') ?? '15m'
      const tfMs = BINANCE_MS[interval]
      assert.ok(tfMs, `unexpected interval ${interval}`)
      const endTime = Number(u.searchParams.get('endTime') ?? nowMs)
      const limit = Math.min(1500, Math.max(1, Number(u.searchParams.get('limit') ?? 500)))
      const lastOpen = Math.floor(endTime / tfMs) * tfMs
      // For live base requests (endTime = ENTRY - 1) this ends at ENTRY - tf.
      // For history requests the collector filters bars closing after nowMs.
      return makeKlines({ intervalMs: tfMs, count: limit, lastOpen, base })
    },
  }
}

function fakeClient() {
  const calls = { forecast: 0, models: 0, train: 0, trainBodies: [], activate: [], forecastBodies: [] }
  return {
    calls,
    async mtfForecast(body) {
      calls.forecast += 1
      calls.forecastBodies.push(body)
      const forecasts = {}
      for (const [symbol, bars] of Object.entries(body.bars)) {
        const last = bars.at(-1)
        assert.equal(last[0] + TF, ENTRY)
        const long = symbol === 'BTC'
        forecasts[symbol] = {
          symbol,
          venue: 'binance',
          timeframe: body.timeframe,
          horizon_bars: body.horizon_bars,
          entry_ms: ENTRY,
          exit_ms: ENTRY + TF,
          made_at: NOW,
          direction: long ? 'long' : 'flat',
          net: long ? 0.0031 : 0,
          up: 0.01,
          down: 0.006,
          size: long ? 0.3 : 0,
          threshold: 0.0025,
          strength: long ? 0.5 : 0,
          model_version: 'ys-mtf-15m-1b-test',
          feature_digest: 'digest',
        }
      }
      return { ok: true, model_version: 'ys-mtf-15m-1b-test', timeframe: body.timeframe, horizon_bars: body.horizon_bars, entry_ms: ENTRY, made_at: NOW, forecasts, skipped: {} }
    },
    async mtfTrain(body) {
      calls.train += 1
      calls.trainBodies.push(body)
      return { ok: true, model: { version: 'ys-mtf-15m-1b-trained', status: 'active', gate: { passed: true }, metrics: { direction_accuracy: 0.55, val_net_mean: 0.001 } }, active: { '15m|1': 'ys-mtf-15m-1b-trained' }, active_version: 'ys-mtf-15m-1b-trained' }
    },
    async mtfModels() {
      calls.models += 1
      return {
        ok: true,
        active: { '15m|1': 'ys-mtf-15m-1b-new' },
        versions: [
          { version: 'ys-mtf-15m-1b-old', status: 'archived', timeframe: '15m', horizon_bars: 1, created_at: '2026-01-01T00:00:00Z', parent: null, gate: { passed: true }, metrics: { direction_accuracy: 0.55, val_net_mean: 0.001 } },
          { version: 'ys-mtf-15m-1b-new', status: 'active', timeframe: '15m', horizon_bars: 1, created_at: '2026-01-02T00:00:00Z', parent: 'ys-mtf-15m-1b-old', gate: { passed: true }, metrics: { direction_accuracy: 0.56, val_net_mean: 0.001 } },
          { version: 'ys-mtf-15m-1b-bad', status: 'rejected', timeframe: '15m', horizon_bars: 1, created_at: '2026-01-03T00:00:00Z', parent: 'ys-mtf-15m-1b-new', gate: { passed: false }, metrics: { direction_accuracy: 0.45, val_net_mean: -0.003 } },
          { version: 'ys-mtf-1h-1b', status: 'active', timeframe: '1h', horizon_bars: 1, created_at: '2026-01-04T00:00:00Z', gate: { passed: true } },
        ],
      }
    },
    async mtfActivate(version) {
      calls.activate.push(version)
      return { ok: true, active: { '15m|1': version }, model: { version, status: 'active', timeframe: '15m', horizon_bars: 1, gate: { passed: true } } }
    },
  }
}

test('timeframe constants and entry grid cover all requested intervals', () => {
  assert.deepEqual(Object.keys(MTF_TIMEFRAMES), ['3m', '5m', '15m', '1h', '4h', '8h', '12h', '24h'])
  for (const tf of Object.keys(MTF_TIMEFRAMES)) {
    assert.ok(MTF_TIMEFRAMES[tf] > 0)
  }
  assert.equal(mtfLatestEntryMs(ENTRY + 6000, '15m', 1), ENTRY)
  assert.equal(mtfLatestEntryMs(ENTRY + 6000, '15m', 4), Date.UTC(2026, 0, 1, 8, 0, 0))
  assert.equal(mtfLatestEntryMs(ENTRY + 30 * 60_000 + 1, '15m', 4), Date.UTC(2026, 0, 1, 8, 0, 0))
  assert.equal(mtfLatestEntryMs(ENTRY + 60 * 60_000 + 1, '15m', 4), Date.UTC(2026, 0, 1, 9, 0, 0))
})

test('Binance rows map to the eight-column bar contract and reject bad OHLC', () => {
  const rows = makeKlines({ count: 3, lastOpen: ENTRY - TF })
  const mapped = mapBinanceRows(rows)
  assert.equal(mapped.length, 3)
  assert.equal(mapped[0].length, 8)
  assert.equal(mapped.at(-1)[0], ENTRY - TF)
  const bad = rows.map(row => [...row])
  bad[1][2] = bad[1][3] - 1
  assert.throws(() => mapBinanceRows(bad), /OHLC/)
})

test('live collector returns closed bars ending at the entry boundary and drops forming bars', async () => {
  const http = {
    async json(url) {
      const u = new URL(url)
      const base = u.searchParams.get('symbol').startsWith('ETH') ? 3000 : 60000
      // Include one forming bar beyond the boundary: it must be dropped.
      const rows = makeKlines({ count: 60, lastOpen: ENTRY - TF, base })
      rows.push([ENTRY, 1, 1.001, 0.999, 1, 1, ENTRY + TF - 1, 1, 0, 1, 0.5, 0])
      return rows
    },
  }
  const result = await collectMtfLiveBars({ symbols: ['BTC', 'ETH'], timeframe: '15m', horizonBars: 1, entryMs: ENTRY, nowMs: NOW, http })
  assert.equal(result.entryMs, ENTRY)
  assert.equal(result.bars.BTC.at(-1)[0], ENTRY - TF)
  assert.equal(result.bars.ETH.at(-1)[0], ENTRY - TF)
  assert.ok(result.bars.BTC.length >= 48)
  assert.equal(result.bars.BTC.some(row => row[0] >= ENTRY), false)
})

test('prepareMtf refreshes after bar close + delay, maps signals, and reuses them until expiry', async () => {
  mtf.resetMtfRuntimeForTests()
  const cfg = resolveYuanxiConfig(config())
  assert.equal(cfg.engine, 'mtf')
  assert.equal(cfg.timeframe, '15m')
  const http = fakeHttp()
  const client = fakeClient()
  const first = await mtf.prepareMtf({ cfg, defs: DEFS, now: NOW, awaitRefresh: true, client, http })
  assert.equal(client.calls.forecast, 1)
  assert.deepEqual([...first.covered].sort(), ['BTCUSDT', 'ETHUSDT'])
  assert.equal(first.signals.get('BTCUSDT').direction, 'long')
  assert.ok(Math.abs(first.signals.get('BTCUSDT').conviction - 0.625) < 1e-9)
  assert.equal(first.signals.get('ETHUSDT').direction, 'flat')
  assert.equal(first.signals.get('ETHUSDT').conviction, 0)
  assert.equal(first.staleKeys.length, 0)
  assert.equal(first.signals.get('BTCUSDT').validUntilMs, ENTRY + TF + 30_000)

  const again = await mtf.prepareMtf({ cfg, defs: DEFS, now: NOW + 10_000, awaitRefresh: true, client, http })
  assert.equal(client.calls.forecast, 1, 'no extra service call inside the same entry span')
  assert.equal(again.signals.size, 2)

  // Still valid inside grace after the nominal exit, then expires.
  const graced = await mtf.prepareMtf({ cfg, defs: DEFS, now: ENTRY + TF + 20_000, awaitRefresh: false, client, http })
  assert.equal(graced.signals.has('BTCUSDT'), true)
  mtf.resetMtfRuntimeForTests()
  const freshClient = fakeClient()
  const expired = await mtf.prepareMtf({ cfg, defs: DEFS, now: ENTRY + TF + 40_000, awaitRefresh: false, client: freshClient, http })
  assert.equal(expired.signals.size, 0)
  assert.equal(expired.staleKeys.length, 2)
  assert.equal(expired.neverSeen.size, 2)
})

test('prepareMtf leaves signals empty before the first close+delay and on a collection failure', async () => {
  mtf.resetMtfRuntimeForTests()
  const cfg = resolveYuanxiConfig(config())
  const client = fakeClient()
  const tooEarly = await mtf.prepareMtf({ cfg, defs: DEFS, now: ENTRY + 1000, awaitRefresh: true, client, http: fakeHttp() })
  assert.equal(tooEarly.signals.size, 0)
  assert.equal(tooEarly.neverSeen.size, 2)
  assert.equal(client.calls.forecast, 0)

  const failing = { async json() { throw new Error('Binance 503') } }
  const failed = await mtf.prepareMtf({ cfg, defs: DEFS, now: NOW, awaitRefresh: true, client, http: failing })
  assert.equal(failed.signals.size, 0)
  assert.ok(failed.status.lastRefresh.errors._refresh || Object.keys(failed.status.lastRefresh.errors).length > 0)
})

test('mtfStatusView filters models to the configured profile and marks rollback candidates', async () => {
  mtf.resetMtfRuntimeForTests()
  const cfg = resolveYuanxiConfig(config())
  const http = fakeHttp()
  const client = fakeClient()
  await mtf.prepareMtf({ cfg, defs: DEFS, now: NOW, awaitRefresh: true, client, http })
  const snapshot = { ok: true, at: NOW, errors: [], health: { ok: true, device: 'cpu', version: '0.2.0', now_ms: NOW }, dataset: null }
  const view = await mtf.mtfStatusView({ cfg, defs: DEFS, now: NOW + 1000, snapshot, client, configView: { engine: 'mtf', timeframe: '15m', horizonBars: 1 } })
  assert.equal(view.engine, 'mtf')
  assert.equal(view.service.ok, true)
  assert.equal(view.service.activeVersion, 'ys-mtf-15m-1b-new')
  assert.equal(view.models.length, 3)
  const old = view.models.find(m => m.version === 'ys-mtf-15m-1b-old')
  assert.equal(old.status, 'archived')
  assert.equal(old.promotable, true)
  const bad = view.models.find(m => m.version === 'ys-mtf-15m-1b-bad')
  assert.equal(bad.status, 'rejected')
  assert.equal(bad.promotable, false)
  const btc = view.forecasts.find(row => row.key === 'BTCUSDT')
  assert.equal(btc.direction, 'long')
  assert.equal(btc.valid, true)
  assert.equal(btc.reason, null)
})

test('default context maps every base period to faster and slower intervals', () => {
  assert.deepEqual(mtfContextsFor('15m'), ['3m', '5m', '1h', '4h', '8h', '12h', '24h'])
  assert.deepEqual(mtfContextsFor('12h'), ['1h', '4h', '8h', '24h'])
  for (const tf of Object.keys(MTF_TIMEFRAMES)) {
    const list = MTF_DEFAULT_CONTEXT[tf]
    assert.ok(Array.isArray(list) && list.length > 0, `${tf} has no context`)
    assert.equal(list.includes(tf), false, `${tf} context should not duplicate the base timeframe`)
    for (const ctx of list) assert.ok(MTF_TIMEFRAMES[ctx], `${ctx} unknown`)
    if (tf !== '24h') assert.ok(list.some(ctx => MTF_TIMEFRAMES[ctx] > MTF_TIMEFRAMES[tf]), `${tf} needs slower context`)
    if (tf !== '3m') assert.ok(list.some(ctx => MTF_TIMEFRAMES[ctx] < MTF_TIMEFRAMES[tf]), `${tf} needs faster context`)
  }
  assert.deepEqual(normalizeMtfContexts(['3m', '3m', '15m'], '15m'), ['3m'])
  assert.throws(() => normalizeMtfContexts(['7m'], '15m'), /不支持的上下文周期/)
})

test('live collection attaches closed context bars ending at or before the entry', async () => {
  const http = fakeHttp()
  const result = await collectMtfLiveBars({ symbols: ['BTC'], timeframe: '15m', horizonBars: 1, entryMs: ENTRY, nowMs: NOW, contexts: ['3m', '1h', '24h'], http })
  assert.ok(result.contextBars['3m'].BTC.length >= 2)
  assert.equal(result.contextBars['3m'].BTC.at(-1)[0], ENTRY - 3 * 60_000)
  assert.equal(result.contextBars['1h'].BTC.at(-1)[0], ENTRY - 60 * 60_000)
  assert.ok(result.contextBars['24h'].BTC.at(-1)[0] + 24 * 60 * 60_000 <= ENTRY)
  for (const [tf, bySymbol] of Object.entries(result.contextBars)) {
    for (const row of bySymbol.BTC) assert.ok(row[0] + MTF_TIMEFRAMES[tf] <= ENTRY, `${tf} context leaked a forming bar`)
  }
  assert.deepEqual(result.errors, {})
})

test('history collection fetches warmup-scaled context bars for training', async () => {
  const http = fakeHttp()
  const result = await collectMtfHistory({ symbols: ['BTC'], timeframe: '15m', horizonBars: 1, count: 120, nowMs: NOW, contexts: ['3m', '1h'], http })
  assert.equal(result.bars.BTC.length, 120)
  assert.ok(result.contextBars['3m'].BTC.length >= 600)
  assert.ok(result.contextBars['1h'].BTC.length >= 60)
  assert.ok(result.contextCounts['3m'].BTC >= 600)
  assert.ok(result.contextCounts['1h'].BTC >= 60)
  for (const row of result.bars.BTC) assert.ok(row[0] + TF <= NOW)
})

test('prepareMtf sends the multi-interval context bars with the base request', async () => {
  mtf.resetMtfRuntimeForTests()
  const cfg = resolveYuanxiConfig(config())
  const http = fakeHttp()
  const client = fakeClient()
  await mtf.prepareMtf({ cfg, defs: DEFS, now: NOW, awaitRefresh: true, client, http })
  const body = client.calls.forecastBodies[0]
  assert.deepEqual(Object.keys(body.context_bars).sort(), [...MTF_DEFAULT_CONTEXT['15m']].sort())
  assert.ok(body.context_bars['3m'].BTC.length >= 2)
  assert.ok(body.context_bars['1h'].BTC.length >= 2)
  assert.equal(body.context_bars['3m'].BTC.some(row => row[0] + 3 * 60_000 > ENTRY), false)
})

test('trainMtf collects context history and sends contexts/context_bars to the service', async () => {
  mtf.resetMtfRuntimeForTests()
  const cfg = resolveYuanxiConfig(config())
  const http = fakeHttp()
  const client = fakeClient()
  const result = await mtf.trainMtf({ cfg, timeframe: '15m', horizonBars: 1, symbols: ['BTC'], historyBars: 120, client, http, now: NOW })
  assert.equal(client.calls.train, 1)
  const body = client.calls.trainBodies[0]
  assert.deepEqual(body.contexts, MTF_DEFAULT_CONTEXT['15m'])
  assert.deepEqual(Object.keys(body.context_bars).sort(), [...MTF_DEFAULT_CONTEXT['15m']].sort())
  assert.ok(body.context_bars['3m'].BTC.length >= 2)
  assert.deepEqual(result.contexts, MTF_DEFAULT_CONTEXT['15m'])
  assert.ok(result.contextCounts['3m'].BTC >= 2)
  assert.equal(result.model.status, 'active')
})

// ---------------------------------------------------------------------------
// Engine naming (yuanshi; legacy unified alias; rules) and auto-fallback
// ---------------------------------------------------------------------------

function serviceClient({ active = {}, versions = [], health = {}, fail = false, legacy = false } = {}) {
  const calls = { health: 0, models: 0, jobs: 0, dataset: 0 }
  return {
    calls,
    async health() {
      calls.health += 1
      if (fail) throw new Error('service unreachable')
      return {
        ok: true, service: 'yuanshi-service', version: '0.2.0', active_version: null,
        device: 'cpu', auto_train: true, auto_promote: false, now_ms: NOW, ...health,
      }
    },
    async models() {
      calls.models += 1
      return legacy ? { ok: true, active: active?.default ?? 'ys-test', versions } : { ok: true, active, versions }
    },
    async mtfModels() {
      calls.models += 1
      return { ok: true, active, versions }
    },
    async jobs() { calls.jobs += 1; return { ok: true, jobs: [] } },
    async datasetStats() { calls.dataset += 1; return { ok: true, stats: {} } },
  }
}

/** A fake MTF client that also exposes the /v1/unified/* methods the yuanshi engine calls. */
function unifiedFake(base) {
  return {
    ...base,
    unifiedForecast: (...args) => base.mtfForecast(...args),
    unifiedModels: (...args) => base.mtfModels(...args),
    unifiedTrain: (...args) => base.mtfTrain(...args),
    unifiedActivate: (...args) => base.mtfActivate(...args),
  }
}

test('engine naming: config default is yuanshi; legacy unified normalizes; rules/mtf/ys kept; fallback defaults', () => {
  assert.equal(CONFIG_DEFAULTS.yuanxi.enabled, false)
  assert.equal(CONFIG_DEFAULTS.yuanxi.engine, 'yuanshi')
  assert.equal(CONFIG_DEFAULTS.yuanxi.autoFallback, true)
  assert.equal(CONFIG_DEFAULTS.yuanxi.fallbackEngine, 'rules')

  assert.equal(provider.normalizeYuanxiEngine('unified'), 'yuanshi')
  assert.equal(provider.normalizeYuanxiEngine('yuanshi'), 'yuanshi')
  assert.equal(provider.normalizeYuanxiEngine('mtf'), 'mtf')
  assert.equal(provider.normalizeYuanxiEngine('ys'), 'ys')
  assert.equal(provider.normalizeYuanxiEngine('rules'), 'rules')
  assert.equal(provider.normalizeYuanxiEngine(undefined), 'yuanshi')
  assert.equal(provider.normalizeYuanxiEngine('nonsense'), 'yuanshi')

  const resolve = over => resolveYuanxiConfig({ yuanxi: { enabled: true, ...over } })
  assert.equal(resolve({}).engine, 'yuanshi', 'missing engine -> new canonical default')
  assert.equal(resolve({ engine: 'unified' }).engine, 'yuanshi', 'legacy unified alias')
  assert.equal(resolve({ engine: 'yuanshi' }).engine, 'yuanshi')
  assert.equal(resolve({ engine: 'mtf' }).engine, 'mtf')
  assert.equal(resolve({ engine: 'ys' }).engine, 'ys')
  assert.equal(resolve({ engine: 'rules' }).engine, 'rules')
  assert.equal(resolve({ engine: 'bogus' }).engine, 'yuanshi')
  assert.equal(resolve({}).autoFallback, true)
  assert.equal(resolve({}).fallbackEngine, 'rules')
  assert.equal(resolve({ autoFallback: false }).autoFallback, false)
  assert.equal(resolve({ autoFallback: 'no' }).autoFallback, true)
  assert.equal(resolve({ fallbackEngine: 'flat' }).fallbackEngine, 'flat')
  assert.equal(resolve({ fallbackEngine: 'nonsense' }).fallbackEngine, 'rules')
})

test('engine=rules: prepare hands all symbols to classic D-01 without touching the model service; status is structured', async () => {
  provider.resetYuanxiRuntimeForTests()
  let touched = 0
  const forbidden = { async health() { touched += 1; throw new Error('rules must not call the service') }, async models() { touched += 1; throw new Error('rules must not call the service') } }
  const state = await provider.prepareYuanxi({ defs: DEFS, config: config({ engine: 'rules' }), marketVenue: 'binance', now: NOW, awaitRefresh: true, client: forbidden, collector: {} })
  assert.equal(touched, 0, 'rules engine never calls the model service or collector')
  assert.equal(state.enabled, false, 'classic D-01 engine takes over')
  assert.equal(state.engine, 'rules')
  assert.equal(state.venue, null)
  assert.equal(state.covered.size, 0)
  assert.equal(state.signals.size, 0)
  assert.deepEqual(state.staleKeys, [])
  assert.equal(state.neverSeen.size, 0)
  assert.deepEqual(state.fallback, { active: true, from: 'rules', to: 'rules', reason: 'rules_engine' })

  const svc = serviceClient({ health: { device: 'cpu', cuda_available: false, gpu_name: null, torch_version: '2.5.0+cpu', torch_cuda_version: null } })
  const status = await provider.yuanxiStatus({ config: config({ engine: 'rules' }), defs: DEFS, now: NOW, client: svc, forceService: true })
  assert.equal(status.ok, true)
  assert.equal(status.engine, 'rules')
  assert.equal(status.config.engine, 'rules')
  assert.equal(status.config.autoFallback, true)
  assert.equal(status.config.fallbackEngine, 'rules')
  assert.deepEqual(status.fallback, { active: true, from: 'rules', to: 'rules', reason: 'rules_engine' })
  assert.deepEqual(status.forecasts, [])
  assert.deepEqual(status.models, [])
  assert.deepEqual(status.jobs, [])
  assert.deepEqual(status.coverage, { venue: 'binance', keys: [], covered: [] })
  assert.equal(status.dataset, null)
  assert.equal(typeof status.prewindow.nextEntryMs, 'number')
  assert.equal(status.prewindow.open, false)
  // service info stays available (device/CUDA fields drive the no-GPU notice)
  assert.equal(status.service.ok, true)
  assert.equal(status.service.device, 'cpu')
  assert.equal(status.service.cudaAvailable, false)
  assert.equal(status.service.gpuName, null)
  assert.equal(status.service.torchVersion, '2.5.0+cpu')
  assert.equal(status.service.torchCudaVersion, null)
  assert.equal(status.service.activeVersion, null)

  // manual refresh is an explicit no-op for rules (no model call)
  const refreshed = await provider.manualYuanxiRefresh({ config: config({ engine: 'rules' }), defs: DEFS, now: NOW, client: forbidden, collector: {} })
  assert.equal(refreshed.ok, false)
  assert.equal(refreshed.code, 'rules_engine')
  assert.equal(touched, 0)
})

test('prepare fallback: no valid signal -> rules (hand control back), flat (keep bridge), or disabled', async () => {
  // --- mtf, signals 0 (before the first ready boundary), fallbackEngine=rules ---
  provider.resetYuanxiRuntimeForTests()
  mtf.resetMtfRuntimeForTests()
  const earlyHttp = fakeHttp()
  const folded = await provider.prepareYuanxi({ defs: DEFS, config: config({ engine: 'mtf' }), now: ENTRY + 1000, awaitRefresh: true, client: fakeClient(), http: earlyHttp })
  assert.equal(folded.enabled, false, 'rules fallback disables the model bridge')
  assert.equal(folded.engine, 'mtf')
  assert.equal(folded.venue, null)
  assert.equal(folded.covered.size, 0)
  assert.equal(folded.signals.size, 0)
  assert.deepEqual(folded.staleKeys, [])
  assert.equal(folded.neverSeen.size, 0)
  assert.deepEqual(folded.fallback, { active: true, from: 'mtf', to: 'rules', reason: 'no_valid_signal' })

  // --- flat: stay enabled with empty signals; stalePolicy governs the seat ---
  const flatHttp = fakeHttp()
  const flat = await provider.prepareYuanxi({ defs: DEFS, config: config({ engine: 'mtf', fallbackEngine: 'flat' }), now: ENTRY + 1000, awaitRefresh: true, client: fakeClient(), http: flatHttp })
  assert.equal(flat.enabled, true)
  assert.equal(flat.covered.size, 2)
  assert.equal(flat.signals.size, 0)
  assert.equal(flat.staleKeys.length, 2)
  assert.deepEqual(flat.fallback, { active: true, from: 'mtf', to: 'flat', reason: 'no_valid_signal' })

  // --- autoFallback=false: behaviour unchanged, explains what would happen ---
  const off = await provider.prepareYuanxi({ defs: DEFS, config: config({ engine: 'mtf', autoFallback: false }), now: ENTRY + 1000, awaitRefresh: true, client: fakeClient(), http: fakeHttp() })
  assert.equal(off.enabled, true)
  assert.equal(off.covered.size, 2)
  assert.equal(off.signals.size, 0)
  assert.deepEqual(off.fallback, { active: false, from: 'mtf', to: 'rules', reason: 'fallback_disabled', wouldFallback: true })

  // --- yuanshi with valid signals: normal bridge, fallback inactive ---
  mtf.resetMtfRuntimeForTests()
  const yuanshiClient = unifiedFake(fakeClient())
  const live = await provider.prepareYuanxi({ defs: DEFS, config: config({ engine: 'yuanshi' }), now: NOW, awaitRefresh: true, client: yuanshiClient, http: fakeHttp() })
  assert.equal(live.enabled, true)
  assert.equal(live.covered.size, 2)
  assert.equal(live.signals.size, 2)
  assert.equal(live.signals.get('BTCUSDT').direction, 'long')
  assert.equal(live.signals.get('ETHUSDT').direction, 'flat')
  assert.deepEqual(live.fallback, { active: false, from: 'yuanshi', to: 'rules', reason: null })

  // --- legacy unified alias behaves exactly like yuanshi ---
  mtf.resetMtfRuntimeForTests()
  const alias = await provider.prepareYuanxi({ defs: DEFS, config: config({ engine: 'unified' }), now: NOW, awaitRefresh: true, client: unifiedFake(fakeClient()), http: fakeHttp() })
  assert.equal(alias.enabled, true)
  assert.equal(alias.signals.size, 2)
  assert.deepEqual(alias.fallback, { active: false, from: 'yuanshi', to: 'rules', reason: null }, 'legacy unified is normalized to from=yuanshi')

  // --- explicit flat target + valid signals -> inactive with to=flat ---
  mtf.resetMtfRuntimeForTests()
  const liveFlat = await provider.prepareYuanxi({ defs: DEFS, config: config({ engine: 'yuanshi', fallbackEngine: 'flat' }), now: NOW, awaitRefresh: true, client: unifiedFake(fakeClient()), http: fakeHttp() })
  assert.deepEqual(liveFlat.fallback, { active: false, from: 'yuanshi', to: 'flat', reason: null })
})

test('mtf/yuanshi status fallback reasons: healthy+active+valid, service_unavailable, no_active_model, no_valid_forecast', async () => {
  const versions = [{ version: 'ys-mtf-15m-1b-new', status: 'active', timeframe: '15m', horizon_bars: 1, gate: { passed: true } }]
  const health = { device: 'cpu', cuda_available: false, gpu_name: null, torch_version: '2.5.0+cpu', torch_cuda_version: null }
  const active = { '15m|1': 'ys-mtf-15m-1b-new' }

  // Prepare valid forecasts at NOW with engine=mtf.
  provider.resetYuanxiRuntimeForTests()
  mtf.resetMtfRuntimeForTests()
  await provider.prepareYuanxi({ defs: DEFS, config: config({ engine: 'mtf' }), now: NOW, awaitRefresh: true, client: fakeClient(), http: fakeHttp() })

  // a) healthy service + active model + valid forecasts -> no fallback
  const healthy = serviceClient({ active, versions, health })
  const okView = await provider.yuanxiStatus({ config: config({ engine: 'mtf' }), defs: DEFS, now: NOW + 1000, client: healthy, forceService: true })
  assert.equal(okView.engine, 'mtf')
  assert.equal(okView.service.ok, true)
  assert.equal(okView.service.activeVersion, 'ys-mtf-15m-1b-new')
  assert.ok(okView.forecasts.some(f => f.valid === true))
  assert.deepEqual(okView.fallback, { active: false, from: 'mtf', to: 'rules', reason: null })
  assert.equal(okView.service.device, 'cpu')
  assert.equal(okView.service.cudaAvailable, false, 'CPU-only is a notice, not a fallback reason')
  assert.equal(okView.service.gpuName, null)
  assert.equal(okView.service.torchVersion, '2.5.0+cpu')
  assert.equal(okView.service.torchCudaVersion, null)

  // b) service unreachable (health fails) -> service_unavailable
  const down = serviceClient({ active, versions, health, fail: true })
  const downView = await provider.yuanxiStatus({ config: config({ engine: 'mtf' }), defs: DEFS, now: NOW + 1000, client: down, forceService: true })
  assert.equal(downView.service.ok, false)
  assert.deepEqual(downView.fallback, { active: true, from: 'mtf', to: 'rules', reason: 'service_unavailable' })

  // c) service healthy but no active version for the requested profile -> no_active_model
  const noActive = serviceClient({ active: {}, versions: [], health })
  const noActiveView = await provider.yuanxiStatus({ config: config({ engine: 'mtf' }), defs: DEFS, now: NOW + 1000, client: noActive, forceService: true })
  assert.equal(noActiveView.service.activeVersion, null)
  assert.deepEqual(noActiveView.fallback, { active: true, from: 'mtf', to: 'rules', reason: 'no_active_model' })

  // d) healthy + active but every forecast is invalid/expired -> no_valid_forecast
  mtf.resetMtfRuntimeForTests()
  const noForecast = await provider.yuanxiStatus({ config: config({ engine: 'mtf' }), defs: DEFS, now: NOW + 1000, client: serviceClient({ active, versions, health }), forceService: true })
  assert.ok(noForecast.forecasts.every(f => f.valid === false))
  assert.deepEqual(noForecast.fallback, { active: true, from: 'mtf', to: 'rules', reason: 'no_valid_forecast' })

  // e) autoFallback=false -> reports what would happen, does not activate fallback
  const offView = await provider.yuanxiStatus({ config: config({ engine: 'mtf', autoFallback: false }), defs: DEFS, now: NOW + 1000, client: serviceClient({ active, versions, health }), forceService: true })
  assert.deepEqual(offView.fallback, { active: false, from: 'mtf', to: 'rules', reason: 'no_valid_forecast', wouldFallback: true })

  // f) fallbackEngine=flat is reflected in the status target
  const flatView = await provider.yuanxiStatus({ config: config({ engine: 'mtf', fallbackEngine: 'flat' }), defs: DEFS, now: NOW + 1000, client: serviceClient({ active, versions, health }), forceService: true })
  assert.deepEqual(flatView.fallback, { active: true, from: 'mtf', to: 'flat', reason: 'no_valid_forecast' })

  // g) yuanshi engine status: from=yuanshi; no forecasts -> no_valid_forecast
  const yuanshiSvc = serviceClient({ active, versions, health })
  yuanshiSvc.unifiedModels = (...args) => yuanshiSvc.mtfModels(...args) // unifiedClient maps mtfModels -> unifiedModels
  const yuanshiView = await provider.yuanxiStatus({ config: config({ engine: 'yuanshi' }), defs: DEFS, now: NOW + 1000, client: yuanshiSvc, forceService: true })
  assert.equal(yuanshiView.engine, 'yuanshi')
  assert.equal(yuanshiView.config.engine, 'yuanshi')
  assert.deepEqual(yuanshiView.fallback, { active: true, from: 'yuanshi', to: 'rules', reason: 'no_valid_forecast' })
})

test('legacy ys status: exposes device/CUDA fields and a fallback decision; config view carries fallback settings', async () => {
  provider.resetYuanxiRuntimeForTests()
  const legacy = {
    async health() {
      return {
        ok: true, service: 'yuanshi-service', version: '0.2.0', active_version: 'ys-test', device: 'cuda',
        cuda_available: true, gpu_name: 'NVIDIA RTX 4090', torch_version: '2.5.0+cu121', torch_cuda_version: '12.1',
        auto_train: true, auto_promote: false, now_ms: NOW,
      }
    },
    async models() { return { ok: true, active: 'ys-test', versions: [{ version: 'ys-test', status: 'active', gate: { passed: true } }] } },
    async jobs() { return { ok: true, jobs: [] } },
    async datasetStats() { return { ok: true, stats: {} } },
  }
  const status = await provider.yuanxiStatus({ config: config({ engine: 'ys' }), defs: DEFS, now: NOW, client: legacy, forceService: true })
  assert.equal(status.ok, true)
  assert.equal(status.engine, 'ys')
  assert.equal(status.config.engine, 'ys')
  assert.equal(status.config.autoFallback, true)
  assert.equal(status.config.fallbackEngine, 'rules')
  assert.equal(status.service.ok, true)
  assert.equal(status.service.activeVersion, 'ys-test')
  assert.equal(status.service.device, 'cuda')
  assert.equal(status.service.cudaAvailable, true)
  assert.equal(status.service.gpuName, 'NVIDIA RTX 4090')
  assert.equal(status.service.torchVersion, '2.5.0+cu121')
  assert.equal(status.service.torchCudaVersion, '12.1')
  assert.ok(status.forecasts.every(f => f.valid === false), 'no sealed ys forecasts in this fixture')
  assert.deepEqual(status.fallback, { active: true, from: 'ys', to: 'rules', reason: 'no_valid_forecast' })

  // legacy 'unified' config is normalized everywhere in the status view
  provider.resetYuanxiRuntimeForTests()
  const alias = await provider.yuanxiStatus({ config: config({ engine: 'unified' }), defs: DEFS, now: NOW, client: serviceClient({ active: { '15m|1': 'ys-mtf-15m-1b-new' }, versions: [{ version: 'ys-mtf-15m-1b-new', status: 'active', timeframe: '15m', horizon_bars: 1, gate: { passed: true } }] }), forceService: true })
  assert.equal(alias.engine, 'yuanshi')
  assert.equal(alias.config.engine, 'yuanshi')
  assert.equal(alias.fallback.from, 'yuanshi')
})
