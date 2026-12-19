/**
 * task-55: D-01 fullmarket paper data path tests (offline, synthetic fixtures).
 *
 * Covers: OKX SWAP 1h direct loader (instId OUSDT→O-USDT-SWAP, pagination,
 * 429/50011 retry + token-bucket pacing, non-retryable errors), collector
 * authoritative snapshot reader (hand-written NPZ + JSONL; fresh→rows,
 * stale/future/corrupt→null; paper-only wiring), fullmarket paper OKX-first
 * wiring + quality clearing, US-daily fallback remains degraded (no faking),
 * forecast mapping (v2 binary prob = 1−probDown−probFlat/2, confidence=|prob−0.5|,
 * entryMs=slot−1, 4h lowConf vs 12h/24h highConf) and the lowConf status/trace
 * contract (macroStatusView + prepareYuanxi attaches status.forecasts).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-fm-paper-'))
const STATE_ROOT = join(ROOT, 'd01')
const STATE = join(STATE_ROOT, 'state')
const LIVE_DIR = join(ROOT, 'fullmarket-live-data')
const UNIVERSE = join(ROOT, 'universe.json')
mkdirSync(STATE, { recursive: true })
mkdirSync(join(LIVE_DIR, 'bars'), { recursive: true })
process.env.D01_STATE_DIR = STATE_ROOT
process.env.D01_FULLMARKET_LIVE_DIR = LIVE_DIR
process.env.D01_FULLMARKET_UNIVERSE = UNIVERSE
delete process.env.D01_OKX_RPS
delete process.env.D01_OKX_BURST
delete process.env.D01_OKX_RETRIES

const NOW = Date.UTC(2026, 11, 18, 12, 15, 0) // 12:15Z
const HOUR = 3600_000
const SLOT4 = Date.UTC(2026, 11, 18, 12, 0, 0)
const SLOT12 = Date.UTC(2026, 11, 18, 12, 0, 0)
const SLOT24 = Date.UTC(2026, 11, 18, 0, 0, 0)

// ---- tiny NPY/NPZ writer (stored ZIP, enough for the collector layout) ------
function npy(values, descr = '<f8') {
  const shape = `(${values.length},)`
  let header = `{'descr': '${descr}', 'fortran_order': False, 'shape': ${shape}, }`
  const pre = 10
  const pad = (64 - ((pre + header.length + 1) % 64)) % 64
  header = header + ' '.repeat(pad) + '\n'
  const body = Buffer.alloc(values.length * (descr.includes('8') ? 8 : 4))
  for (let i = 0; i < values.length; i += 1) {
    if (descr === '<f8') body.writeDoubleLE(Number(values[i]), i * 8)
    else if (descr === '<i8') body.writeBigInt64LE(BigInt(Math.round(Number(values[i]))), i * 8)
    else if (descr === '<f4') body.writeFloatLE(Number(values[i]), i * 4)
    else body.writeInt32LE(Math.round(Number(values[i])), i * 4)
  }
  const h = Buffer.from(header, 'latin1')
  const out = Buffer.alloc(pre + h.length)
  Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0]).copy(out, 0)
  out.writeUInt16LE(h.length, 8)
  h.copy(out, pre)
  return Buffer.concat([out, body])
}
function zipStore(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, data] of Object.entries(entries)) {
    const n = Buffer.from(name, 'utf8')
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(0, 8); lh.writeUInt32LE(0, 14)
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26); lh.writeUInt16LE(0, 28)
    locals.push(lh, n, data)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0, 8); ch.writeUInt16LE(0, 10); ch.writeUInt32LE(0, 16)
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42)
    centrals.push(ch, n)
    offset += 30 + n.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Object.keys(entries).length, 8); eocd.writeUInt16LE(Object.keys(entries).length, 10)
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}
function npzBars(tsList, closeList) {
  const n = tsList.length
  return zipStore({
    'ts_ms.npy': npy(tsList, '<i8'),
    'open.npy': npy(closeList.map(c => c - 0.1)),
    'high.npy': npy(closeList.map(c => c + 0.3)),
    'low.npy': npy(closeList.map(c => c - 0.4)),
    'close.npy': npy(closeList),
    'volBase.npy': npy(closeList.map(() => 1000)),
  })
}
const barTs = from => Array.from({ length: 80 }, (_, i) => from - (79 - i) * HOUR)
const barClose = base => Array.from({ length: 80 }, (_, i) => base + i * 0.1)

const R = await import('../packages/d01-quant/quant/bars-okx.js')
const bars = await import('../packages/d01-quant/quant/bars.js')
const { barEvidence, usableMark } = await import('../packages/d01-quant/quant/bar-evidence.js')
const { resetFullmarketCacheForTests } = await import('../packages/d01-quant/quant/yuanxi/market.js')
const { macroStatusView } = await import('../packages/d01-quant/quant/yuanxi/macro.js')
const { prepareYuanxi } = await import('../packages/d01-quant/quant/yuanxi/provider.js')

// ===========================================================================
// 1) OKX direct loader: parse, instId, pagination, retries, pacing
// ===========================================================================
function okxRows(n, newestTs, { start = 100, confirm = '0' } = {}) {
  // newest-first like OKX
  return Array.from({ length: n }, (_, k) => {
    const ts = newestTs - k * HOUR
    const c = start + (n - 1 - k) * 0.5
    return [String(ts), String(c - 0.1), String(c + 0.2), String(c - 0.3), String(c), '12', '34', '56', k === 0 ? confirm : '1']
  })
}

test('parseOkxCandles: maps rows, sets okx-swap source/instId/confirm, drops invalid rows', () => {
  const raw = { code: '0', data: [...okxRows(3, SLOT4), ['bad', '1', '2', '3', '4', '5', '6', '7', '1']] }
  const rows = R.parseOkxCandles(raw, { instId: 'BTC-USDT-SWAP' })
  assert.equal(rows.length, 3)
  assert.deepEqual(rows.map(r => r[0]), [SLOT4 - 2 * HOUR, SLOT4 - HOUR, SLOT4])
  assert.equal(rows[2][6].source, 'okx-swap')
  assert.equal(rows[2][6].instId, 'BTC-USDT-SWAP')
  assert.equal(rows[2][6].confirm, '0')
  assert.equal(rows[1][6].confirm, '1')
  assert.throws(() => R.parseOkxCandles({ code: '50011', msg: 'Too Many Requests', data: [] }), /Too Many Requests/)
})

test('okxSwapBars: SWAP instId mapping (incl. OUSDT→O-USDT-SWAP), 1h limit 300 = one candles page', async () => {
  R.resetOkxPacingForTests()
  process.env.D01_OKX_RPS = '1000'; process.env.D01_OKX_BURST = '50'
  const calls = []
  const fetchJson = async (url) => { calls.push(url); return { code: '0', data: okxRows(300, SLOT4, { start: 100 }) } }
  const rows = await R.okxSwapBars('OUSDT', '1h', 300, { fetchJson })
  assert.equal(calls.length, 1)
  assert.ok(calls[0].includes('instId=O-USDT-SWAP'))
  assert.ok(calls[0].includes('/market/candles?'))
  assert.ok(calls[0].includes('bar=1H'))
  assert.equal(rows.length, 300)
  assert.equal(rows.at(-1)[0], SLOT4)
  assert.equal(rows.at(-1)[6].source, 'okx-swap')
  assert.equal(R.okxStats().rateLimitHits, 0)
  // bad symbol rejected locally (no request)
  await assert.rejects(() => R.okxSwapBars('BTC-USD', '1h', 300, { fetchJson }), /not an OKX swap symbol/)
})

test('okxSwapBars: 429 / OKX 50011 are retried with backoff; then succeeds', async () => {
  R.resetOkxPacingForTests()
  process.env.D01_OKX_RPS = '1000'; process.env.D01_OKX_BURST = '50'; process.env.D01_OKX_RETRIES = '3'
  let attempts = 0
  const sleeps = []
  const fetchJson = async () => {
    attempts += 1
    if (attempts === 1) throw new Error('upstream 429 for https://www.okx.com/api/v5/market/candles — {"code":50011,"msg":"Too Many Requests"}')
    if (attempts === 2) return { code: '50011', msg: 'Too Many Requests', data: [] }
    return { code: '0', data: okxRows(300, SLOT4) }
  }
  const rows = await R.okxSwapBars('BTCUSDT', '1h', 300, { fetchJson, sleep: async ms => { sleeps.push(ms) } })
  assert.equal(attempts, 3)
  assert.equal(rows.length, 300)
  assert.equal(sleeps.length, 2)
  assert.ok(sleeps[0] >= 300 && sleeps[1] >= 600, `backoff grows (${sleeps})`)
  assert.equal(R.okxStats().retries, 2)
  assert.ok(R.okxStats().rateLimitHits >= 2)
  delete process.env.D01_OKX_RETRIES
})

test('okxSwapBars: non-retryable OKX code fails immediately; page 2 uses history-candles + after', async () => {
  R.resetOkxPacingForTests()
  process.env.D01_OKX_RPS = '1000'; process.env.D01_OKX_BURST = '50'
  let calls = 0
  await assert.rejects(() => R.okxSwapBars('BTCUSDT', '1h', 300, { fetchJson: async () => { calls += 1; return { code: '51000', msg: 'Parameter bar error', data: [] } } }), /51000|Parameter bar error/)
  assert.equal(calls, 1, 'non-retryable code is not retried')
  // 400 rows → candles page (300) + history-candles page (after=oldest ts)
  const urls = []
  const page1 = okxRows(300, SLOT4, { start: 200 })
  const page2 = okxRows(300, SLOT4 - 300 * HOUR, { start: 10 })
  const fetchJson = async url => { urls.push(url); return { code: '0', data: urls.length === 1 ? page1 : page2 } }
  const rows = await R.okxSwapBars('BTCUSDT', '1h', 400, { fetchJson })
  assert.equal(urls.length, 2)
  assert.ok(urls[0].includes('/market/candles?'))
  assert.ok(urls[1].includes('/market/history-candles?'))
  assert.ok(urls[1].includes(`after=${SLOT4 - 299 * HOUR}`))
  assert.equal(rows.length, 400)
  for (let i = 1; i < rows.length; i += 1) assert.ok(rows[i][0] > rows[i - 1][0], 'ascending & deduped')
})

test('okxSwapBars: token bucket paces bursts (rate 10/s, burst 1 → second request waits ~100ms)', async () => {
  R.resetOkxPacingForTests()
  process.env.D01_OKX_RPS = '10'; process.env.D01_OKX_BURST = '1'
  let fakeNow = 1_800_000_000_000
  const sleeps = []
  const fetchJson = async () => ({ code: '0', data: okxRows(300, SLOT4) })
  const rows = await R.okxSwapBars('ETHUSDT', '1h', 400, {
    fetchJson,
    now: () => fakeNow,
    sleep: async ms => { sleeps.push(ms); fakeNow += ms },
  })
  assert.equal(rows.length, 400)
  assert.equal(sleeps.length, 1)
  assert.ok(sleeps[0] >= 90 && sleeps[0] <= 160, `paced wait ~100ms, got ${sleeps[0]}`)
  delete process.env.D01_OKX_RPS; delete process.env.D01_OKX_BURST
})

// ===========================================================================
// 2) Collector authoritative snapshot reader (NPZ / JSONL; fresh-only)
// ===========================================================================
const tsA = barTs(SLOT4) // last = 12:00Z
writeFileSync(join(LIVE_DIR, 'bars', 'AAATESTUSDT.npz'), npzBars(tsA, barClose(1000)))
writeFileSync(join(LIVE_DIR, 'bars', 'BBBTESTUSDT.jsonl'), tsA.map((ts, i) => JSON.stringify({ ts, open: 50, high: 51, low: 49, close: 50 + i * 0.01, volume: 10 })).join('\n') + '\n')

test('snapshot reader: real NPZ layout (ts_ms/open/high/low/close/volBase) → fresh rows with okx-swap source + origin', () => {
  const snap = R.readFullmarketSnapshot('AAATESTUSDT', { limit: 300, now: SLOT4 + 10 * 60_000 })
  assert.ok(snap)
  assert.equal(snap.origin, 'fullmarket-live-data')
  assert.equal(snap.rows.length, 80)
  assert.equal(snap.rows.at(-1)[0], SLOT4)
  assert.ok(Math.abs(snap.rows.at(-1)[4] - (1000 + 79 * 0.1)) < 1e-9)
  assert.equal(snap.rows.at(-1)[6].source, 'okx-swap')
  assert.equal(snap.rows.at(-1)[6].origin, 'fullmarket-live-data')
  assert.equal(snap.rows.at(-1)[6].instId, 'AAATEST-USDT-SWAP')
  assert.equal(snap.rows.at(-1)[6].confirm, '0')
  assert.equal(snap.rows.at(-2)[6].confirm, '1')
  assert.ok(snap.ageMs >= 10 * 60_000)
  // JSONL variant
  const j = R.readFullmarketSnapshot('BBBTESTUSDT', { limit: 300, now: SLOT4 + 5 * 60_000 })
  assert.ok(j && j.rows.length === 80)
  assert.equal(j.rows.at(-1)[6].source, 'okx-swap')
})

test('snapshot reader: stale (>=2h), future, missing, corrupt → null (never a fake tape)', () => {
  assert.equal(R.readFullmarketSnapshot('AAATESTUSDT', { limit: 300, now: SLOT4 + 2 * HOUR + 1 }), null, '2h+ old snapshot is stale')
  assert.ok(R.readFullmarketSnapshot('AAATESTUSDT', { limit: 300, now: SLOT4 + 2 * HOUR - 60_000 }), 'just under 2h still fresh')
  assert.equal(R.readFullmarketSnapshot('AAATESTUSDT', { limit: 300, now: SLOT4 - 10 * 60_000 }), null, 'future last bar rejected')
  assert.equal(R.readFullmarketSnapshot('NOSUCHUSDT', { limit: 300, now: SLOT4 }), null)
  writeFileSync(join(LIVE_DIR, 'bars', 'CORRUPTUSDT.npz'), 'not a zip')
  assert.equal(R.readFullmarketSnapshot('CORRUPTUSDT', { limit: 300, now: SLOT4 }), null)
  // freshness helper
  assert.equal(R.snapshotFreshness([[SLOT4]], { now: SLOT4 + 30 * 60_000 }).fresh, true)
  assert.equal(R.snapshotFreshness([[SLOT4]], { now: SLOT4 + 3 * HOUR }).fresh, false)
  assert.equal(R.snapshotFreshness([], { now: SLOT4 }).fresh, false)
})

// ===========================================================================
// 3) bars.js integration: fullmarket paper → snapshot OKX 1h live quality
// ===========================================================================
test('perpBars (fullmarket paper): fresh collector snapshot → okx-swap live, stale/degraded cleared, usableMark true; US daily fallback stays degraded', async () => {
  writeFileSync(UNIVERSE, JSON.stringify({ schema: 'fullmarket.universe.v1', symbols: [
    { key: 'AAATESTUSDT', base: 'AAATEST', kind: 'crypto' },
    { key: 'BBBTESTUSDT', base: 'BBBTEST', kind: 'crypto' },
  ] }))
  resetFullmarketCacheForTests()
  // paper (venue not live): our temp state defaults to paper/okx
  // The snapshot reader in perpBars uses the real wall clock, so refresh the
  // synthetic snapshot to "now" for this integration check (the earlier fixture
  // was pinned to SLOT4 and became stale as soon as the wall clock moved on).
  const wallSlot = Math.floor(Date.now() / HOUR) * HOUR
  writeFileSync(join(LIVE_DIR, 'bars', 'AAATESTUSDT.npz'), npzBars(Array.from({ length: 80 }, (_, i) => wallSlot - 79 * HOUR + i * HOUR), barClose(1000)))
  const rows = await bars.perpBars('AAATESTUSDT', '1h', 300)
  assert.equal(rows.length, 80)
  assert.equal(rows.at(-1)[6].source, 'okx-swap')
  assert.equal(rows.at(-1)[6].origin, 'fullmarket-live-data')
  const def = { key: 'AAATESTUSDT', symbol: 'AAATESTUSDT', market: 'crypto', kind: 'perp' }
  assert.equal(bars.qualityOf(def), 'live')
  const wallNow = wallSlot + 10 * 60_000
  const ev = barEvidence(def, rows.at(-1), bars.qualityOf(def), wallNow)
  assert.equal(ev.source, 'okx-swap')
  assert.equal(ev.quality, 'live')
  assert.equal(ev.reason, null)
  assert.equal(usableMark({ dataQuality: ev.quality, price: rows.at(-1)[4], evidence: ev }, { live: false }, wallNow), true)
  // a daily Tencent fallback row (no verified contract source) is still degraded & unusable — never passed off as 1h live
  const usDaily = [SLOT4 - 10 * HOUR, 100, 101, 99, 100.5, 1000]
  const evDaily = barEvidence({ key: 'AAPLUSDT', market: 'us' }, usDaily, 'live', SLOT4 + 10 * 60_000)
  assert.equal(evDaily.quality, 'degraded')
  assert.equal(usableMark({ dataQuality: evDaily.quality, price: 100.5, evidence: evDaily }, { live: false }, SLOT4 + 10 * 60_000), false)
  // snapshot is paper-only: static wiring check (live goes direct OKX; snapshot read guarded by isPaperFullmarket)
  const src = readFileSync(new URL('../packages/d01-quant/quant/bars.js', import.meta.url), 'utf8')
  assert.ok(src.includes('const isPaperFullmarket = isFullmarket && venueInfo().live !== true'))
  assert.ok(src.includes("if (isPaperFullmarket && endTime == null && interval === '1h')"))
  assert.ok(src.includes('if (rowsFresh(rows)) clearQuality(symbol)'))
  // and source text confirms live never calls readFullmarketSnapshot outside that guard
  assert.ok(!/readFullmarketSnapshot\([^\n]*\)/.test(src.replace(/if \(isPaperFullmarket[\s\S]{0,220}readFullmarketSnapshot\([^\n]*\)/, '')), 'snapshot read only inside paper-fullmarket guard')
})

// ===========================================================================
// 4) Forecast mapping + lowConf status/trace contract (12h highConf, 4h lowConf)
// ===========================================================================
const VERSION = 'ys-macro-fullmarket-test-0001'
const THRESHOLD = 0.14326604
const defs = ['LOW4USDT', 'HI12USDT', 'LOW12USDT', 'HI24USDT'].map(key => ({ key, label: key.replace(/USDT$/, ''), market: 'crypto', kind: 'perp', symbol: key }))
function frow({ key, profile, slot, span, prob, probUp, probDown, probFlat, confidence, highConf, direction, ts }) {
  return {
    ts, version: VERSION, modelVersion: VERSION, modelFamily: 'market', featureSet: 'market', source: 'live', symbol: key, base: key.replace(/USDT$/, ''), venue: 'okx', kind: 'crypto',
    profile, entryMs: slot - 1, exitMs: slot + span - 1, validUntilMs: slot + span - 1, slotMs: slot,
    prob, probUp, probDown, probFlat, direction, confidence, highConf, traded: false, threshold: THRESHOLD, thresholdUsed: THRESHOLD, price: 10, netPred: 0,
  }
}
const TS = new Date(NOW - 5 * 60_000).toISOString()
const forecastRows = [
  // 4h: best confidence 0.1022 < 0.1433 → all lowConf (model itself has no 4h highConf)
  frow({ key: 'LOW4USDT', profile: '4h|1', slot: SLOT4, span: 4 * HOUR, prob: 0.60218525, probUp: 0.49238825, probDown: 0.28801775, probFlat: 0.219594, confidence: 0.10218525, highConf: false, direction: 'long', ts: TS }),
  // 12h: highConf short; prob = 1 − probDown − probFlat/2; confidence = |prob−0.5|
  frow({ key: 'HI12USDT', profile: '12h|1', slot: SLOT12, span: 12 * HOUR, prob: 0.33640382, probUp: 0.30243626, probDown: 0.62962866, probFlat: 0.06793512, confidence: 0.16359618, highConf: true, direction: 'short', ts: TS }),
  frow({ key: 'LOW12USDT', profile: '12h|1', slot: SLOT12, span: 12 * HOUR, prob: 0.53, probUp: 0.48, probDown: 0.42, probFlat: 0.10, confidence: 0.03, highConf: false, direction: 'long', ts: TS }),
  // 24h: highConf short, still valid at 12:15Z
  frow({ key: 'HI24USDT', profile: '24h|1', slot: SLOT24, span: 24 * HOUR, prob: 0.335, probUp: 0.31, probDown: 0.64, probFlat: 0.05, confidence: 0.165, highConf: true, direction: 'short', ts: new Date(SLOT24 + 5 * 60_000).toISOString() }),
]
mkdirSync(join(STATE, 'yuanxi', 'macro', 'live'), { recursive: true })
writeFileSync(join(STATE, 'yuanxi', 'macro', 'deploy.json'), JSON.stringify({
  active: true, version: VERSION, threshold: THRESHOLD, profiles: ['4h', '12h', '24h'], profileKeys: ['4h|1', '12h|1', '24h|1'],
  symbols: defs.map(d => d.key), universe: defs.map(d => d.key), symbolsCount: defs.length, startedAt: new Date(NOW - 6 * HOUR).toISOString(),
}))
writeFileSync(join(STATE, 'yuanxi', 'macro', 'live', 'forecasts.jsonl'), forecastRows.map(r => JSON.stringify(r)).join('\n') + '\n')
writeFileSync(join(STATE, 'yuanxi', 'macro', 'live', 'status.json'), JSON.stringify({ ok: true, running: true, state: 'running', ticks: 1, lastTickAt: new Date(NOW).toISOString(), highConf: 2, forecasts: 4 }))
writeFileSync(join(STATE, 'yuanxi', 'macro', 'live', 'run.json'), JSON.stringify({ pid: 999999, loopKind: 'fullmarket', modelVersion: VERSION, target: 'paper', startedAt: new Date(NOW - 6 * HOUR).toISOString() }))
const yxConfig = (timeframe) => ({ yuanxi: { enabled: true, engine: 'macro', mode: 'primary', timeframe, horizonBars: 1, graceSec: 30, delaySec: 5, stalePolicy: 'flat', autoFallback: false, control: { mode: 'model_primary', modelPrimaryFallback: 'flat', uncoveredPolicy: 'flat' } } })

test('forecast mapping: 4h is lowConf (model itself), 12h/24h highConf recognized; entryMs=slot−1; prob/conf/direction口径', () => {
  // consistency of the v2↔D-01 probability mapping on the fixture rows
  for (const r of forecastRows) {
    assert.ok(Math.abs(r.confidence - Math.abs(r.prob - 0.5)) < 1e-6, `${r.symbol}: confidence=|prob−0.5|`)
    assert.ok(Math.abs(r.prob - (1 - r.probDown - r.probFlat / 2)) < 2e-3, `${r.symbol}: prob = 1−probDown−probFlat/2`)
    assert.equal(r.direction, r.prob > 0.5 ? 'long' : 'short')
    assert.equal(r.entryMs, r.slotMs - 1)
  }
  // 4h status view: 0 valid signals; EVERY row is explained as low_confidence with its real confidence/probs
  const v4 = macroStatusView({ cfg: yxConfig('4h').yuanxi, defs, now: NOW })
  assert.equal(v4.forecasts.filter(f => f.valid).length, 0)
  const low = v4.forecasts.find(f => f.key === 'LOW4USDT')
  assert.equal(low.reason, 'low_confidence')
  assert.equal(low.valid, false)
  assert.equal(low.highConf, false)
  assert.equal(low.lowConfidence, true)
  assert.ok(Math.abs(low.confidence - 0.10218525) < 1e-6, 'lowConf confidence shown (not null)')
  assert.ok(Math.abs(low.probUp - 0.49238825) < 1e-6)
  assert.ok(Math.abs(low.probDown - 0.28801775) < 1e-6)
  assert.ok(Math.abs(low.probFlat - 0.219594) < 1e-6)
  assert.equal(low.lowConfDirection, 'long')
  // Low-confidence rows are NOT tradable but must carry the model's raw
  // direction/size/net/up/down for display (previously all “—”: size/net/up/down null).
  assert.equal(low.predDirection, 'long')
  assert.ok(low.size > 0, 'lowConf display-only signed size filled')
  assert.equal(low.net, 0, 'net = raw netPred (fixture 0); finite, not null')
  assert.ok(Math.abs(low.up - 0.49238825) < 1e-6, 'up = raw probUp (not marginal prob)')
  assert.ok(Math.abs(low.down - 0.28801775) < 1e-6, 'down = raw probDown')
  assert.equal(low.valid, false, 'display values do not make it tradable')
  // 12h: HI12 valid (highConf), LOW12 low_confidence; 24h: HI24 valid
  const v12 = macroStatusView({ cfg: yxConfig('12h').yuanxi, defs, now: NOW })
  assert.equal(v12.forecasts.filter(f => f.valid).length, 1)
  const hi = v12.forecasts.find(f => f.key === 'HI12USDT')
  assert.equal(hi.valid, true); assert.equal(hi.highConf, true); assert.equal(hi.direction, 'short')
  assert.ok(Math.abs(hi.confidence - 0.16359618) < 1e-6)
  assert.ok(Math.abs(hi.up - 0.30243626) < 1e-6, 'valid row up = raw probUp')
  assert.ok(Math.abs(hi.down - 0.62962866) < 1e-6, 'valid row down = raw probDown')
  assert.equal(hi.net, 0, 'valid row net = raw netPred')
  assert.equal(v12.forecasts.find(f => f.key === 'LOW12USDT').reason, 'low_confidence')
  assert.equal(v12.forecasts.find(f => f.key === 'LOW4USDT').reason, 'no_forecast')
  const v24 = macroStatusView({ cfg: yxConfig('24h').yuanxi, defs, now: NOW })
  assert.equal(v24.forecasts.filter(f => f.valid).length, 1)
  assert.equal(v24.forecasts.find(f => f.key === 'HI24USDT').valid, true)
})

test('prepareYuanxi: attaches status.forecasts so trace can show low_confidence; signals unchanged (4h none, 12h HI12, 24h HI24)', async () => {
  const r4 = await prepareYuanxi({ defs, config: yxConfig('4h'), now: NOW })
  assert.equal(r4.signals.size, 0)
  assert.equal(r4.covered.size, 4)
  assert.ok(Array.isArray(r4.status?.forecasts), 'status.forecasts attached for trace/explain')
  const low = r4.status.forecasts.find(f => f.key === 'LOW4USDT')
  assert.equal(low.reason, 'low_confidence')
  assert.ok(Math.abs(low.confidence - 0.10218525) < 1e-6)
  assert.equal(low.highConf, false)
  // 12h → exactly HI12USDT signal; lowConf rows still explained
  const r12 = await prepareYuanxi({ defs, config: yxConfig('12h'), now: NOW })
  assert.equal(r12.signals.size, 1)
  const sig = r12.signals.get('HI12USDT')
  assert.ok(sig)
  assert.equal(sig.direction, 'short')
  assert.equal(sig.forecast.highConf, true)
  assert.ok(Math.abs(sig.confidence - 0.16359618) < 1e-6)
  assert.ok(sig.size < 0 && sig.net < 0)
  assert.equal(r12.status.forecasts.find(f => f.key === 'LOW12USDT').reason, 'low_confidence')
  // 24h → HI24USDT signal (still valid at 12:15Z)
  const r24 = await prepareYuanxi({ defs, config: yxConfig('24h'), now: NOW })
  assert.equal(r24.signals.size, 1)
  assert.equal(r24.signals.get('HI24USDT')?.direction, 'short')
  // 4h signal rows for 12h profile are not eligible: no 4h highConf exists in the model now
  assert.equal(r4.signals.has('HI12USDT'), false)
})

test('cleanup temp dirs', () => {
  try { rmSync(ROOT, { recursive: true, force: true }) } catch {}
})
