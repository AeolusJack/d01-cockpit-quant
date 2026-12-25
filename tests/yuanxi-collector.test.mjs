/**
 * Offline collector tests. Every HTTP response comes from a synthetic mock
 * router (Binance fapi / vision+spot, OKX, FRED CSV, Farside HTML); no test
 * touches the real network.
 *
 * Fixture clock: entry = 2026-06-01T08:00Z (Monday, 8h boundary),
 * anchor = 06:00Z, now = 07:30Z (inside the 58min pre-window; anchor bar
 * closed at 07:00Z). Outcome fixtures use entry 00:00Z → exit 08:00Z.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createYuanxiCollector,
  collectObservationPacket,
  collectOutcome,
  requiredSeriesKeys,
  SUPPORTED_BASES,
  DEFAULT_HTTP,
} from '../packages/d01-quant/quant/yuanxi/collector.js'
import { inPrewindow, nextEntryMs, HOUR_MS } from '../packages/d01-quant/quant/yuanxi/protocol.js'

const H = HOUR_MS
const MIN = 60_000
const DAY = 24 * H
const EIGHT_H = 8 * H

const ENTRY = Date.UTC(2026, 5, 1, 8, 0, 0) // Monday
const ANCHOR = ENTRY - 2 * H // 06:00Z
const NOW = ENTRY - 30 * MIN // 07:30Z: pre-window [07:02, 08:00), anchor bar closed since 07:00Z
const OUT_ENTRY = Date.UTC(2026, 5, 1, 0, 0, 0) // 00:00Z
const OUT_EXIT = OUT_ENTRY + 8 * H // 08:00Z
const OUT_NOW = OUT_EXIT + 2 * H + 12_345

const BASE = Object.freeze({ BTC: 100000, ETH: 3000, SOL: 150, BNB: 600, QQQ: 500, XAU: 2500 })

assert.equal(nextEntryMs(NOW), ENTRY)
assert.equal(inPrewindow(NOW, ENTRY), true)
assert.ok(NOW >= ANCHOR + H, 'fixture: anchor bar must be closed at NOW')

// ---------------------------------------------------------------------------
// Deterministic fixture generators (shared by the mock and the assertions)
// ---------------------------------------------------------------------------

/**
 * Hourly OHLCV ramp: `open = base + (i-(count-1))*0.5`, high=open+1, low=open-1,
 * close=open+0.2. The last bar (the anchor bar) opens exactly at `base`.
 * For an outcome (count=24, end=exit): entry open = base-4, exit open = base,
 * max high over [entry,exit) = base+0.5, min low = base-5.
 */
function barRows(symbol, endHour, count) {
  const base = BASE[symbol]
  assert.ok(base, `no base price for ${symbol}`)
  const rows = []
  for (let i = 0; i < count; i += 1) {
    const ts = endHour - (count - 1 - i) * H
    const open = base + (i - (count - 1)) * 0.5
    const high = open + 1
    const low = open - 1
    const close = open + 0.2
    const volume = 1000 + i
    const quote = volume * open
    rows.push({ ts, open, high, low, close, volume, quote, taker: quote * 0.5 })
  }
  return rows
}
const toBinanceRow = r => [r.ts, r.open, r.high, r.low, r.close, r.volume, r.quote, r.taker]
const toOkxRow = r => [r.ts, r.open, r.high, r.low, r.close, r.volume, r.quote, 0]
const toBinanceKline = r => [r.ts, r.open, r.high, r.low, r.close, r.volume, r.ts + H - 1, r.quote, 100, r.taker / r.open, r.taker, '0']

function premiumFor(ts) {
  return 0.0001 + ((Math.floor(ts / H) % 5) * 0.00002)
}

const EIGHT_H_MS = 8 * H
function rateFor(alignedMs) {
  return ((Math.floor(alignedMs / H) % 9) + 1) * 0.0001
}

/** Funding schedule: every 8h at 00/08/16 UTC, with a realistic +2ms timestamp skew. */
function fundingSchedule(fromMs, toMs) {
  const out = []
  const first = Math.floor(fromMs / EIGHT_H_MS) * EIGHT_H_MS
  for (let t = first; t <= toMs + EIGHT_H_MS; t += EIGHT_H_MS) {
    const ts = t + 2
    if (ts >= fromMs && ts <= toMs) out.push([ts, rateFor(t)])
  }
  return out
}

function oiFixture(dropRatioTs = null) {
  const count = 100
  const rows = []
  for (let i = 0; i < count; i += 1) {
    const ts = ANCHOR - (count - 1 - i) * H
    rows.push({ ts, oi: 10000 + i * 10, ratio: Number((1 + i * 0.001).toFixed(6)), i })
  }
  return rows
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const pad2 = n => String(n).padStart(2, '0')
function utcDateStr(ms) {
  const d = new Date(ms)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}
function farsideDateStr(ms) {
  const d = new Date(ms)
  return `${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}
const ANCHOR_DAY = Date.UTC(2026, 5, 1) // UTC calendar date of anchor/entry day

/** Farside HTML + expected [available_ms, usd_million] rows (last 40 with available <= anchor). */
function buildFlowFixtures() {
  const out = {}
  for (const [symbol, slug, seed] of [['BTC', 'bitcoin', 1000], ['ETH', 'ethereum', 3000]]) {
    const rows = []
    let i = 0
    for (let d = ANCHOR_DAY - 70 * DAY; d <= ANCHOR_DAY + 2 * DAY; d += DAY) {
      const dow = new Date(d).getUTCDay()
      if (dow === 0 || dow === 6) continue
      i += 1
      // mix of negatives (parentheses) and comma-formatted positives
      const value = i % 4 === 0 ? -(100 + i) : seed + i * 1.5
      rows.push({ d, available: d + 72 * H, value })
    }
    const expected = rows.filter(r => r.available <= ANCHOR).slice(-40).map(r => [r.available, r.value])
    const cellValue = value => (value < 0
      ? `(${Math.abs(value).toFixed(1)})`
      : value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }))
    const trs = rows.slice().reverse().map(r => `<tr><td>${farsideDateStr(r.d)}</td><td>1.25</td><td>${cellValue(r.value)}</td></tr>`)
    // noise rows: a "-" value row, a non-dated Total row, and a future dated row already in `rows`
    trs.splice(5, 0, `<tr><td>${farsideDateStr(ANCHOR_DAY - 20 * DAY)}</td><td>-</td><td>-</td></tr>`)
    const html = [
      '<!DOCTYPE html><html><head><title>ETF flows</title></head><body>',
      '<table><thead><tr><th>Date</th><th>Flow</th><th>Total</th></tr></thead><tbody>',
      ...trs,
      `<tr><td>Total</td><td></td><td>${seed}</td></tr>`,
      '</tbody></table></body></html>',
    ].join('\n')
    out[symbol] = { slug, html, expected, rows }
  }
  return out
}

const FRED_DEFS = Object.freeze({
  VIXCLS: { delay: 3, base: 15 },
  DFII10: { delay: 3, base: 1.8 },
  DTWEXBGS: { delay: 10, base: 120 },
  DGS10: { delay: 3, base: 4.2 },
})

/** FRED CSV + expected [available_ms, value] rows (available = obsDate UTC 00:00 + delay days). */
function buildFredFixtures() {
  const out = {}
  for (const [code, def] of Object.entries(FRED_DEFS)) {
    const rows = []
    let i = 0
    for (let d = ANCHOR_DAY - 160 * DAY; d <= ANCHOR_DAY; d += DAY) {
      const dow = new Date(d).getUTCDay()
      if (dow === 0 || dow === 6) continue
      i += 1
      // every 7th row is a FRED holiday "." and must be skipped
      const value = i === 7 ? null : Number((def.base + i * 0.1).toFixed(2))
      rows.push({ d, available: d + def.delay * DAY, value })
    }
    const expected = rows
      .filter(r => r.value !== null && r.available <= ANCHOR)
      .map(r => [r.available, r.value])
      .slice(-120)
    const csv = [
      `observation_date,${code}`,
      ...rows.map(r => `${utcDateStr(r.d)},${r.value === null ? '.' : r.value.toFixed(2)}`),
    ].join('\n')
    out[code] = { csv, expected }
  }
  return out
}

const FLOW_FIXTURES = buildFlowFixtures()
const FRED_FIXTURES = buildFredFixtures()

// ---------------------------------------------------------------------------
// Mock HTTP router
// ---------------------------------------------------------------------------

function makeMock(overrides = {}) {
  const state = {
    includeFuture: true, // append rows beyond anchor/endTime to prove causal filtering
    failKlinesSymbols: null, // Set<string> e.g. new Set(['BTCUSDT'])
    failKlinesCode: 429,
    failVision: false,
    failSpotApi: false,
    failOi: false,
    omitBinanceAnchor: null, // symbol whose anchor bar is missing
    okxCrossGap: false, // drop one non-anchor OKX bar
    oiRows: 100, // < 72h history when set low
    oiDropRatioTs: null,
    failFredOnce: null, // Set<code> — first FRED attempt throws a transient network error
    failFarsideOnce: null, // Set<symbol>
    okxOnlyFundingRate: false,
    ...overrides,
  }
  const calls = []

  const json = async (url, opts = {}) => {
    calls.push({ kind: 'json', url, opts })
    return routeJson(url)
  }
  const text = async (url, opts = {}) => {
    calls.push({ kind: 'text', url, opts })
    return routeText(url)
  }

  function routeJson(url) {
    const u = new URL(url)
    const host = u.hostname
    const path = u.pathname
    const p = u.searchParams

    // ---- Binance fapi ------------------------------------------------
    if (host === 'fapi.binance.com') {
      if (path === '/fapi/v1/klines') {
        const symbol = p.get('symbol').replace(/USDT$/, '')
        if (state.failKlinesSymbols?.has(p.get('symbol'))) {
          throw new Error(`upstream ${state.failKlinesCode} for https://fapi.binance.com/fapi/v1/klines — test failure`)
        }
        const endHour = Math.floor(Number(p.get('endTime')) / H) * H
        const limit = Number(p.get('limit') ?? 500)
        let rows = barRows(symbol, endHour, limit)
        if (state.includeFuture) rows = rows.concat(barRows(symbol, endHour + 3 * H, 3))
        if (state.omitBinanceAnchor === symbol) rows = rows.filter(r => r.ts !== endHour)
        return rows.map(toBinanceKline)
      }
      if (path === '/fapi/v1/premiumIndexKlines') {
        const symbol = p.get('symbol').replace(/USDT$/, '')
        const endHour = Math.floor(Number(p.get('endTime')) / H) * H
        const limit = Number(p.get('limit') ?? 500)
        let rows = barRows(symbol, endHour, limit)
        if (state.includeFuture) rows = rows.concat(barRows(symbol, endHour + 3 * H, 3))
        return rows.map(r => [r.ts, 0, 0, 0, premiumFor(r.ts), 0, r.ts + H - 1, 0, 0, 0, 0, '0'])
      }
      if (path === '/fapi/v1/fundingRate') {
        // filter by the query bounds like the real endpoint (inclusive)
        let rows = fundingSchedule(Number(p.get('startTime')), Number(p.get('endTime')))
        if (state.includeFuture) rows = rows.concat([[Number(p.get('endTime')) + EIGHT_H, 0.00077]])
        return rows.map(([ts, rate]) => ({ symbol: p.get('symbol'), fundingTime: ts, fundingRate: String(rate) }))
      }
      if (path === '/futures/data/openInterestHist' || path === '/futures/data/globalLongShortAccountRatio') {
        if (state.failOi) throw new Error(`upstream 429 for https://fapi.binance.com${path} — test failure`)
        const symbol = p.get('symbol').replace(/USDT$/, '')
        const isOi = path === '/futures/data/openInterestHist'
        const base = symbol === 'ETH' ? 25000 : 10000
        // short history = the most recent N rows (anchor-N+1h .. anchor)
        let rows = oiFixture().slice(-state.oiRows).map(r => ({ ...r, oi: r.oi + base - 10000 }))
        if (!isOi && state.oiDropRatioTs !== null) rows = rows.filter(r => r.ts !== state.oiDropRatioTs)
        // future row with plausible positive values: it must be filtered by ts <= anchor
        if (state.includeFuture) rows = rows.concat([{ ts: ANCHOR + H, oi: 999999, ratio: 99 }])
        return rows.map(r => (isOi
          ? { symbol: `${symbol}USDT`, sumOpenInterest: String(r.oi), sumOpenInterestValue: '1', timestamp: r.ts }
          : { symbol: `${symbol}USDT`, longShortRatio: String(r.ratio), longAccount: '0.5', shortAccount: '0.5', timestamp: r.ts }))
      }
      throw new Error(`mock: unhandled fapi path ${path}`)
    }

    // ---- Binance spot mirror / api.binance.com -----------------------
    if (host === 'data-api.binance.vision' || host === 'api.binance.com') {
      if (path !== '/api/v3/klines') throw new Error(`mock: unhandled spot path ${path}`)
      if (host === 'data-api.binance.vision' && state.failVision) throw new Error('upstream 451 for https://data-api.binance.vision/api/v3/klines — geo restricted')
      if (host === 'api.binance.com' && state.failSpotApi) throw new Error('upstream 451 for https://api.binance.com/api/v3/klines — geo restricted')
      const symbol = p.get('symbol').replace(/USDT$/, '')
      const endHour = Math.floor(Number(p.get('endTime')) / H) * H
      const limit = Number(p.get('limit') ?? 500)
      let rows = barRows(symbol, endHour, limit)
      if (state.includeFuture) rows = rows.concat(barRows(symbol, endHour + 3 * H, 3))
      return rows.map(toBinanceKline)
    }

    // ---- OKX ---------------------------------------------------------
    if (host === 'www.okx.com') {
      if (path === '/api/v5/market/history-candles') {
        const symbol = p.get('instId').split('-')[0]
        const after = Number(p.get('after'))
        const endHour = Math.floor((after - 1) / H) * H
        let rows = barRows(symbol, endHour, 100)
        if (state.okxCrossGap) rows = rows.filter(r => r.ts !== endHour - 10 * H)
        // OKX returns newest first; only confirmed bars count.
        let data = rows.slice().reverse().map(r => [
          String(r.ts), String(r.open), String(r.high), String(r.low), String(r.close),
          String(r.volume), String(r.volume * 0.5), String(r.quote), '1',
        ])
        if (state.includeFuture) {
          // a confirmed future row (beyond `after`) and an unconfirmed garbage row
          data.unshift([String(endHour + H), '999999', '999999', '999999', '999999', '1', '1', '1', '1'])
          data.push([String(endHour - 30 * MIN), '-5', '-5', '-5', '-5', '-5', '-5', '-5', '0'])
        }
        return { code: '0', msg: '', data }
      }
      if (path === '/api/v5/public/funding-rate-history') {
        const after = Number(p.get('after'))
        const instId = p.get('instId')
        const endAligned = Math.floor((after - 1) / EIGHT_H_MS) * EIGHT_H_MS
        const data = []
        if (state.includeFuture) {
          data.push({ instId, fundingTime: String(endAligned + EIGHT_H_MS + 2), realizedRate: '0.0009', fundingRate: '0.0009' })
        }
        for (let k = 0; k < 80; k += 1) {
          const aligned = endAligned - k * EIGHT_H_MS
          const ts = aligned + 2
          if (ts >= after) continue
          const rate = String(rateFor(aligned))
          data.push(state.okxOnlyFundingRate
            ? { instId, fundingTime: String(ts), fundingRate: rate }
            : { instId, fundingTime: String(ts), realizedRate: rate, fundingRate: '0.999999' })
        }
        return { code: '0', msg: '', data }
      }
      throw new Error(`mock: unhandled OKX path ${path}`)
    }
    throw new Error(`mock: unhandled json host ${host} (${url})`)
  }

  function routeText(url) {
    const u = new URL(url)
    if (u.hostname === 'fred.stlouisfed.org') {
      const code = u.searchParams.get('id')
      if (state.failFredOnce?.has(code)) {
        state.failFredOnce.delete(code)
        throw new Error('network failed for https://fred.stlouisfed.org/graph/fredgraph.csv (direct: fetch failed | proxy: request timeout)')
      }
      const fixture = FRED_FIXTURES[code]
      if (!fixture) throw new Error(`mock: unhandled FRED code ${code}`)
      return fixture.csv
    }
    if (u.hostname === 'farside.co.uk') {
      const symbol = u.pathname.includes('bitcoin') ? 'BTC' : u.pathname.includes('ethereum') ? 'ETH' : null
      if (!symbol) throw new Error(`mock: unhandled Farside path ${u.pathname}`)
      if (state.failFarsideOnce?.has(symbol)) {
        state.failFarsideOnce.delete(symbol)
        throw new Error('network failed for https://farside.co.uk (proxy: Client network socket disconnected before secure TLS connection was established)')
      }
      return FLOW_FIXTURES[symbol].html
    }
    throw new Error(`mock: unhandled text host ${u.hostname} (${url})`)
  }

  return { http: { json, text }, state, calls }
}

function newCollector(mock, extra = {}) {
  return createYuanxiCollector({ http: mock.http, cacheTtlMs: 0, retryDelayMs: 0, ...extra })
}

function expectedKeys(venue, symbol) {
  const keys = [
    `${venue}-${symbol}-bars`, `${venue}-${symbol}-funding`,
    `binance-${symbol}-bars`, `binance-${symbol}-premium`, `binance-${symbol}-spot`,
    `okx-${symbol}-bars`,
  ]
  if (symbol === 'BTC' || symbol === 'ETH') keys.push(`${symbol}-oi`)
  keys.push('binance-BTC-bars', 'binance-QQQ-bars', 'binance-XAU-bars', 'BTC-flow', 'ETH-flow', 'VIXCLS', 'DFII10', 'DTWEXBGS', 'DGS10')
  return [...new Set(keys)]
}

function assertNoFuture(packet, anchor, now) {
  for (const [key, rows] of Object.entries(packet.series)) {
    assert.ok(Array.isArray(rows) && rows.length > 0, `${key} non-empty`)
    let previous = -Infinity
    for (const row of rows) {
      assert.ok(Number.isInteger(row[0]), `${key}: integer ts`)
      assert.ok(row[0] <= anchor, `${key}: ts ${row[0]} must be <= anchor ${anchor}`)
      assert.ok(row[0] > previous, `${key}: strictly increasing ts`)
      assert.ok(row[0] <= now, `${key}: no timestamp after now`)
      for (const value of row) assert.ok(Number.isFinite(value), `${key}: finite values only (ts=${row[0]})`)
      previous = row[0]
    }
  }
  // JSON round-trip: no NaN/undefined/Infinity can survive
  assert.deepEqual(JSON.parse(JSON.stringify(packet)), packet)
}

// ---------------------------------------------------------------------------
// Exports & argument validation
// ---------------------------------------------------------------------------

test('exports: SUPPORTED_BASES, DEFAULT_HTTP, requiredSeriesKeys; packet key sets per venue/target', () => {
  assert.deepEqual([...SUPPORTED_BASES], ['BTC', 'ETH', 'SOL', 'BNB'])
  assert.equal(typeof DEFAULT_HTTP.json, 'function')
  assert.equal(typeof DEFAULT_HTTP.text, 'function')
  assert.equal(typeof collectObservationPacket, 'function')
  assert.equal(typeof collectOutcome, 'function')

  // pure required-key helper (BTC/ETH carry OI, SOL/BNB do not)
  assert.deepEqual(requiredSeriesKeys('binance', 'BTC').sort(), expectedKeys('binance', 'BTC').sort())
  assert.deepEqual(requiredSeriesKeys('okx', 'ETH').sort(), expectedKeys('okx', 'ETH').sort())
  assert.deepEqual(requiredSeriesKeys('binance', 'SOL').sort(), expectedKeys('binance', 'SOL').sort())
  assert.deepEqual(requiredSeriesKeys('okx', 'BNB').sort(), expectedKeys('okx', 'BNB').sort())
  assert.throws(() => requiredSeriesKeys('bybit', 'BTC'), /unsupported venue/)
  assert.throws(() => requiredSeriesKeys('binance', 'XAU'), /unsupported symbol/)
})

test('argument validation happens before any HTTP request', async () => {
  const mock = makeMock()
  const c = newCollector(mock)
  const expectBad = async (opts, pattern, code) => {
    await assert.rejects(() => c.collectObservationPacket(opts), err => {
      assert.match(err.message, pattern)
      if (code) assert.equal(err.code, code)
      return true
    })
  }
  await expectBad({ venue: 'bybit', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW }, /unsupported venue/, 'BAD_INPUT')
  await expectBad({ venue: 'binance', symbol: 'XAU', entryMs: ENTRY, nowMs: NOW }, /unsupported symbol/, 'BAD_INPUT')
  await expectBad({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY + 1, nowMs: NOW }, /8h UTC boundary/, 'BAD_INPUT')
  await expectBad({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY, nowMs: NaN }, /nowMs must be a finite number/, 'BAD_INPUT')
  // anchor bar (ts=ANCHOR) is still forming until ANCHOR+1h; collection must refuse before that.
  await expectBad({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY, nowMs: ANCHOR + H - 1 }, /too_early/, 'TOO_EARLY')
  await expectBad({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY, nowMs: ANCHOR + H - 1 }, /anchor bar/, 'TOO_EARLY')
  assert.equal(mock.calls.length, 0, 'no HTTP call for invalid arguments')
})

// ---------------------------------------------------------------------------
// Full observation packets
// ---------------------------------------------------------------------------

test('Binance BTC packet: required keys, 72 causal bars ending at anchor, exact series content', async () => {
  const mock = makeMock()
  const c = newCollector(mock)
  const packet = await c.collectObservationPacket({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW })

  assert.equal(packet.schema, 'yuanshi.observation.v1')
  assert.equal(packet.entry_ms, ENTRY)
  assert.equal(packet.venue, 'binance')
  assert.equal(packet.symbol, 'BTC')
  assert.deepEqual(Object.keys(packet.series).sort(), expectedKeys('binance', 'BTC').sort())
  assert.deepEqual(Object.keys(packet).sort(), ['entry_ms', 'schema', 'series', 'symbol', 'venue'])
  assertNoFuture(packet, ANCHOR, NOW)

  const s = packet.series
  // target bars: 72 contiguous hourly bars ending at anchor, full 8 columns
  const bars = s['binance-BTC-bars']
  assert.equal(bars.length, 72)
  assert.equal(bars[0][0], ANCHOR - 71 * H)
  assert.equal(bars.at(-1)[0], ANCHOR)
  assert.equal(bars[0].length, 8)
  const lastBar = barRows('BTC', ANCHOR, 72).at(-1)
  assert.deepEqual(bars.at(-1), toBinanceRow(lastBar))
  // future mock rows (ANCHOR+H..) were dropped
  assert.ok(!bars.some(r => r[0] > ANCHOR))
  // Binance bars are the same tape as the reference bars for BTC
  assert.deepEqual(s['binance-BTC-bars'], bars)
  // QQQ / XAU reference bars (TradFi perps via fapi) end at anchor too
  for (const ref of ['QQQ', 'XAU']) {
    const rows = s[`binance-${ref}-bars`]
    assert.equal(rows.length, 72)
    assert.equal(rows.at(-1)[0], ANCHOR)
    assert.equal(rows.at(-1)[1], BASE[ref])
    assert.deepEqual(rows.at(-1), toBinanceRow(barRows(ref, ANCHOR, 72).at(-1)))
  }
  // spot: 72 rows, 8 columns, vision data, no future rows
  const spot = s['binance-BTC-spot']
  assert.equal(spot.length, 72)
  assert.equal(spot.at(-1)[0], ANCHOR)
  assert.equal(spot[0].length, 8)
  assert.deepEqual(spot.at(-1), toBinanceRow(lastBar))
  // premium: [ts, premium] 72 rows ending at anchor, signed values allowed
  const premium = s['binance-BTC-premium']
  assert.equal(premium.length, 72)
  assert.equal(premium[0].length, 2)
  assert.equal(premium.at(-1)[0], ANCHOR)
  assert.ok(Math.abs(premium.at(-1)[1] - premiumFor(ANCHOR)) < 1e-15)
  // cross-venue OKX bars: 72 valid rows, taker column = 0
  const okx = s['okx-BTC-bars']
  assert.equal(okx.length, 72)
  assert.equal(okx.at(-1)[0], ANCHOR)
  assert.equal(okx[0].length, 8)
  // OKX returns 100 candles; the collector keeps the last 72 (the ramp's last row has volume 1099).
  const okxLast = barRows('BTC', ANCHOR, 100).at(-1)
  assert.deepEqual(okx.at(-1), toOkxRow(okxLast))
  assert.equal(okx.at(-1)[7], 0)
  // funding: 5-day window, raw timestamps (not rounded), only ts <= anchor
  const expectedFunding = fundingSchedule(ANCHOR - 5 * DAY, ANCHOR)
  assert.equal(expectedFunding.length, 15)
  assert.deepEqual(s['binance-BTC-funding'], expectedFunding)
  assert.equal(s['binance-BTC-funding'].at(-1)[0], ANCHOR - 6 * H + 2, 'last funding is 6h before anchor (+2ms skew)')
  // OI: merged [ts, oi, ratio] on common timestamps, ts <= anchor
  const oi = oiFixture().map(r => [r.ts, r.oi + 0, r.ratio])
  assert.deepEqual(s['BTC-oi'], oi)
  assert.equal(s['BTC-oi'].at(-1)[0], ANCHOR)
  // ETF flows and macro: exact expected rows after causal availability filtering
  assert.deepEqual(s['BTC-flow'], FLOW_FIXTURES.BTC.expected)
  assert.deepEqual(s['ETH-flow'], FLOW_FIXTURES.ETH.expected)
  for (const code of ['VIXCLS', 'DFII10', 'DTWEXBGS', 'DGS10']) {
    assert.deepEqual(s[code], FRED_FIXTURES[code].expected, code)
    assert.ok(s[code].length >= 30, `${code} >= 30 rows`)
    assert.equal(s[code][0].length, 2)
  }
  assert.ok(s['BTC-flow'].length >= 5 && s['BTC-flow'].length <= 40)

  // no packet series carries a timestamp beyond the anchor
  for (const key of Object.keys(s)) {
    for (const row of s[key]) assert.ok(row[0] <= ANCHOR, `${key} has future row ${row[0]}`)
  }
  // no future requests: Binance endTime = anchor+1h-1; OKX after = anchor+1h; funding endTime = anchor
  for (const call of mock.calls) {
    const u = new URL(call.url)
    if (u.hostname === 'fapi.binance.com') {
      if (u.pathname === '/fapi/v1/klines' || u.pathname === '/fapi/v1/premiumIndexKlines') {
        assert.equal(Number(u.searchParams.get('endTime')), ANCHOR + H - 1, call.url)
        assert.equal(Number(u.searchParams.get('interval') === '1h' ? 72 : u.searchParams.get('limit')), 72)
      }
      if (u.pathname === '/fapi/v1/fundingRate') {
        assert.equal(Number(u.searchParams.get('endTime')), ANCHOR)
        assert.equal(Number(u.searchParams.get('startTime')), ANCHOR - 5 * DAY)
        assert.equal(u.searchParams.get('limit'), '1000')
      }
      if (u.pathname.startsWith('/futures/data/')) {
        assert.equal(u.searchParams.get('period'), '1h')
        assert.equal(u.searchParams.get('limit'), '100')
      }
    }
    if (u.hostname === 'www.okx.com') {
      assert.equal(Number(u.searchParams.get('after')), ANCHOR + H, call.url)
      assert.equal(u.searchParams.get('bar'), '1H')
    }
    if (u.hostname === 'fred.stlouisfed.org') {
      assert.equal(u.searchParams.get('coed'), '2026-06-01')
      assert.equal(u.searchParams.get('cosd'), '2025-12-23')
      assert.match(u.searchParams.get('id'), /^(VIXCLS|DFII10|DTWEXBGS|DGS10)$/)
    }
  }
})

test('venue=okx BTC: OKX bars/funding as target, Binance bars/premium/spot as references, no binance funding', async () => {
  const mock = makeMock()
  const c = newCollector(mock)
  const packet = await c.collectObservationPacket({ venue: 'okx', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW })
  assert.equal(packet.venue, 'okx')
  assert.deepEqual(Object.keys(packet.series).sort(), expectedKeys('okx', 'BTC').sort())
  assertNoFuture(packet, ANCHOR, NOW)
  const s = packet.series
  assert.equal(s['okx-BTC-bars'].length, 72)
  assert.equal(s['okx-BTC-bars'].at(-1)[0], ANCHOR)
  assert.equal(s['binance-BTC-bars'].length, 72)
  assert.equal(s['binance-BTC-bars'].at(-1)[0], ANCHOR)
  assert.equal(s['binance-BTC-spot'].length, 72)
  assert.equal(s['binance-BTC-premium'].length, 72)
  assert.ok(s['BTC-oi'].length >= 25)
  // raw funding timestamps: OKX returns +2ms skew; stored un-rounded, <= anchor
  assert.deepEqual(s['okx-BTC-funding'], fundingSchedule(ANCHOR - 5 * DAY, ANCHOR))
  assert.ok(!('binance-BTC-funding' in s), 'only the target venue funding is required')
  // OKX target path must have requested OKX candles; Binance target bars must still come from fapi
  const okxCalls = mock.calls.filter(x => x.url.startsWith('https://www.okx.com/api/v5/market/history-candles'))
  assert.ok(okxCalls.length >= 1)
  assert.equal(new URL(okxCalls[0].url).searchParams.get('instId'), 'BTC-USDT-SWAP')
  assert.equal(new URL(okxCalls[0].url).searchParams.get('after'), String(ANCHOR + H))
  const okxFundingCalls = mock.calls.filter(x => x.url.startsWith('https://www.okx.com/api/v5/public/funding-rate-history'))
  assert.equal(okxFundingCalls.length, 1)
  assert.equal(new URL(okxFundingCalls[0].url).searchParams.get('instId'), 'BTC-USDT-SWAP')
  const binanceKlineCalls = mock.calls.filter(x => x.url.startsWith('https://fapi.binance.com/fapi/v1/klines'))
  assert.ok(binanceKlineCalls.length >= 1, 'binance-BTC-bars fetched from fapi for venue=okx')
})

test('all four bases on both venues produce the right key sets; only BTC/ETH include OI', async () => {
  for (const venue of ['binance', 'okx']) {
    for (const symbol of ['BTC', 'ETH', 'SOL', 'BNB']) {
      const mock = makeMock()
      const c = newCollector(mock)
      const packet = await c.collectObservationPacket({ venue, symbol, entryMs: ENTRY, nowMs: NOW })
      assert.equal(packet.venue, venue)
      assert.equal(packet.symbol, symbol)
      assert.deepEqual(Object.keys(packet.series).sort(), expectedKeys(venue, symbol).sort(), `${venue}/${symbol}`)
      assertNoFuture(packet, ANCHOR, NOW)
      const targetKey = `${venue}-${symbol}-bars`
      assert.equal(packet.series[targetKey].at(-1)[0], ANCHOR, `${targetKey} ends at anchor`)
      assert.equal(packet.series[`binance-${symbol}-bars`].at(-1)[0], ANCHOR)
      assert.equal(packet.series[`binance-${symbol}-premium`].at(-1)[0], ANCHOR)
      assert.equal(packet.series[`binance-${symbol}-spot`].at(-1)[0], ANCHOR)
      assert.equal(packet.series[`okx-${symbol}-bars`].at(-1)[0], ANCHOR)
      assert.equal(packet.series[`${venue}-${symbol}-funding`].at(-1)[0] <= ANCHOR, true)
      assert.equal('BTC-oi' in packet.series, symbol === 'BTC')
      assert.equal('ETH-oi' in packet.series, symbol === 'ETH')
      assert.equal(`${symbol}-oi` in packet.series, symbol === 'BTC' || symbol === 'ETH')
    }
  }
})

// ---------------------------------------------------------------------------
// Failure modes: rate limit, missing anchor, OI history, OKX gaps, spot rules
// ---------------------------------------------------------------------------

test('rate limit on one series fails the whole packet with the series name and is retried; failures are not cached', async () => {
  const mock = makeMock({ failKlinesSymbols: new Set(['BTCUSDT']), failKlinesCode: 429 })
  const c = newCollector(mock, { cacheTtlMs: 20 * MIN })
  let error = null
  try {
    await c.collectObservationPacket({ venue: 'okx', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW })
  } catch (caught) { error = caught }
  assert.ok(error, 'packet must fail when a required series is rate limited')
  assert.match(error.message, /binance-BTC-bars/)
  assert.match(error.message, /429/)
  const klineAttempts = mock.calls.filter(x => x.url.includes('/fapi/v1/klines') && x.url.includes('symbol=BTCUSDT'))
  assert.equal(klineAttempts.length, 3, '429 is transient: 1 initial + 2 retries')
  assert.equal(c.stats.retries, 2)
  assert.ok(c.cacheSize() > 0, 'successful series from the failed packet may be cached')

  // transient 4xx is NOT retried: 451 is a data error, not a rate limit
  const hard = makeMock({ failKlinesSymbols: new Set(['BTCUSDT']), failKlinesCode: 451 })
  const cHard = newCollector(hard)
  await assert.rejects(() => cHard.collectObservationPacket({ venue: 'okx', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW }), /451/)
  assert.equal(hard.calls.filter(x => x.url.includes('/fapi/v1/klines') && x.url.includes('symbol=BTCUSDT')).length, 1, '451 must not be retried')
  assert.equal(cHard.stats.retries, 0)

  // the failed 429 series was not cached: after the source recovers the same collector succeeds.
  mock.state.failKlinesSymbols = null
  const before = c.stats.requests
  const packet = await c.collectObservationPacket({ venue: 'okx', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW })
  assert.equal(packet.series['binance-BTC-bars'].length, 72)
  assert.ok(c.stats.requests > before, 'recovered fetch must hit the network again')
  assert.ok(c.stats.cacheHits > 0, 'other successful series were reused from cache')
})

test('transient network failures on FRED and Farside are retried and succeed', async () => {
  const mock = makeMock({ failFredOnce: new Set(['VIXCLS']), failFarsideOnce: new Set(['BTC']) })
  const c = newCollector(mock)
  const packet = await c.collectObservationPacket({ venue: 'binance', symbol: 'SOL', entryMs: ENTRY, nowMs: NOW })
  assert.deepEqual(packet.series['VIXCLS'], FRED_FIXTURES.VIXCLS.expected)
  assert.deepEqual(packet.series['BTC-flow'], FLOW_FIXTURES.BTC.expected)
  assert.ok(c.stats.retries >= 2, `expected >= 2 retries, got ${c.stats.retries}`)
  const vixCalls = mock.calls.filter(x => x.url.includes('fredgraph.csv') && x.url.includes('id=VIXCLS'))
  assert.equal(vixCalls.length, 2, 'VIXCLS: one failed attempt + one successful retry')
  const farsideBtcCalls = mock.calls.filter(x => x.url.includes('bitcoin-etf-flow-all-data'))
  assert.equal(farsideBtcCalls.length, 2)
  // Farside is requested through the proxy first (Cloudflare blocks direct on the reference network).
  assert.equal(farsideBtcCalls[0].opts.proxyOnly, true)
  assert.equal(farsideBtcCalls[0].opts.timeout >= 20_000, true, 'Farside timeout must be >= 20s')
  // FRED gets a generous timeout too (and does not force the proxy).
  assert.equal(vixCalls[0].opts.timeout >= 20_000, true)
  assert.equal(vixCalls[0].opts.proxyOnly, undefined)
})

test('missing anchor bar fails with the series name; no silent fill / no spot substitution for perp bars', async () => {
  // fapi BTC bars are missing the anchor bar
  const mock = makeMock({ omitBinanceAnchor: 'BTC' })
  const c = newCollector(mock)
  let error = null
  try {
    await c.collectObservationPacket({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW })
  } catch (caught) { error = caught }
  assert.ok(error)
  assert.match(error.message, /binance-BTC-bars/)
  assert.match(error.message, /anchor bar missing/)
  assert.equal(error.series, 'binance-BTC-bars')

  // fapi target bars unreachable (429) → must fail, NOT be replaced by the spot mirror
  const fail = makeMock({ failKlinesSymbols: new Set(['SOLUSDT']), failKlinesCode: 429 })
  const cFail = newCollector(fail)
  await assert.rejects(
    () => cFail.collectObservationPacket({ venue: 'binance', symbol: 'SOL', entryMs: ENTRY, nowMs: NOW }),
    err => {
      assert.match(err.message, /binance-SOL-bars/)
      assert.match(err.message, /429/)
      return true
    },
  )
  const solVision = fail.calls.filter(x => x.url.startsWith('https://data-api.binance.vision/api/v3/klines') && x.url.includes('symbol=SOLUSDT'))
  assert.equal(solVision.length, 1, 'spot mirror fetched once for the spot series; never reused as perp bars')
  assert.equal(fail.calls.filter(x => x.url.includes('api.binance.com/api/v3/klines')).length, 0, 'no spot fallback was attempted for the failed perp bars')

  // OKX target bars missing the anchor → error names okx-bars (not the binance reference)
  const okxMissing = makeMock({ okxFutureAndUnconfirmed: false })
  // drop the anchor OKX bar by using the cross-gap hook on a custom state: emulate by removing anchor from data
  const origJson = okxMissing.http.json
  okxMissing.http.json = async () => {
    const raw = await origJson('https://www.okx.com/api/v5/market/history-candles?instId=SOL-USDT-SWAP&bar=1H&limit=100&after=0', {})
    return { ...raw, data: raw.data.filter(row => Number(row[0]) !== ANCHOR) }
  }
  const cOkx = newCollector(okxMissing)
  await assert.rejects(
    () => cOkx.collectObservationPacket({ venue: 'okx', symbol: 'SOL', entryMs: ENTRY, nowMs: NOW }),
    err => {
      assert.match(err.message, /okx-SOL-bars/)
      assert.match(err.message, /anchor bar missing/)
      return true
    },
  )
})

test('OKX cross-venue reference may miss hours; OKX as the target venue requires contiguous bars', async () => {
  // venue=binance: okx-SOL-bars is only a cross-venue reference; one missing hour is tolerated.
  const cross = makeMock({ okxCrossGap: true })
  const cCross = newCollector(cross)
  const packet = await cCross.collectObservationPacket({ venue: 'binance', symbol: 'SOL', entryMs: ENTRY, nowMs: NOW })
  const okx = packet.series['okx-SOL-bars']
  // The collector keeps the last 72 of the 99 valid rows, so the window widens by one hour
  // (anchor-72h..anchor) and the missing hour stays missing: 72 rows, no forward fill.
  assert.equal(okx.length, 72)
  assert.equal(okx[0][0], ANCHOR - 72 * H)
  assert.equal(okx.at(-1)[0], ANCHOR)
  assert.ok(!okx.some(r => r[0] === ANCHOR - 10 * H), 'the gap is preserved (not forward-filled)')
  assert.equal(packet.series['binance-SOL-bars'].length, 72)

  // venue=okx: the same gap is fatal because the target bars must be 48 contiguous ending at anchor.
  const target = makeMock({ okxCrossGap: true })
  const cTarget = newCollector(target)
  await assert.rejects(
    () => cTarget.collectObservationPacket({ venue: 'okx', symbol: 'SOL', entryMs: ENTRY, nowMs: NOW }),
    err => {
      assert.match(err.message, /okx-SOL-bars/)
      assert.match(err.message, /non-contiguous hourly bars/)
      return true
    },
  )
})

test('OKX unconfirmed and future rows, and Binance future rows, are dropped before validation', async () => {
  const mock = makeMock({ includeFuture: true })
  const c = newCollector(mock)
  // default mock includes a confirmed future OKX row (endHour+1h) and an unconfirmed garbage row,
  // plus 3 future Binance bars and a future funding event.
  const packet = await c.collectObservationPacket({ venue: 'okx', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW })
  assertNoFuture(packet, ANCHOR, NOW)
  for (const key of ['okx-BTC-bars', 'binance-BTC-bars', 'binance-BTC-premium', 'binance-BTC-spot', 'binance-QQQ-bars']) {
    assert.equal(packet.series[key].length, 72, key)
    assert.equal(packet.series[key].at(-1)[0], ANCHOR, key)
  }
  // the future rows really were in the HTTP payload
  const okxCalls = mock.calls.filter(x => x.url.includes('history-candles'))
  assert.ok(okxCalls.length > 0)
  const raw = await mock.http.json(okxCalls[0].url, {})
  assert.ok(raw.data.some(row => Number(row[0]) > ANCHOR), 'mock included a future OKX row')
  assert.ok(raw.data.some(row => row[8] === '0' && Number(row[0]) === ANCHOR - 30 * MIN), 'mock included an unconfirmed OKX row')
  // the unconfirmed row's bogus negative price did not become a bar
  assert.ok(packet.series['okx-BTC-bars'].every(r => r[1] > 0))
})

test('OI: history >= 72h required; merged on common timestamps; too-short history fails with series name', async () => {
  // ratio missing one hour → intersection drops that timestamp (no forward fill)
  const dropTs = ANCHOR - 30 * H
  const mock = makeMock({ oiDropRatioTs: dropTs })
  const c = newCollector(mock)
  const packet = await c.collectObservationPacket({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW })
  const rows = packet.series['BTC-oi']
  assert.equal(rows.length, 99)
  assert.ok(!rows.some(r => r[0] === dropTs), 'timestamp missing from ratio is excluded (intersection)')
  assert.deepEqual(rows, oiFixture().filter(r => r.ts !== dropTs).map(r => [r.ts, r.oi, r.ratio]))
  assert.equal(rows[0][0], ANCHOR - 99 * H)
  assert.equal(rows.at(-1)[0], ANCHOR)
  for (const row of rows) assert.ok(row[1] > 0 && row[2] > 0)

  // only 30h of history (anchor-29h..anchor): the lag-24 / prior-24 check cannot be met.
  const short = makeMock({ oiRows: 30 })
  const cShort = newCollector(short)
  await assert.rejects(
    () => cShort.collectObservationPacket({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW }),
    err => {
      assert.match(err.message, /BTC-oi/)
      assert.match(err.message, /OI history does not reach|too few merged OI rows/)
      return true
    },
  )
  // SOL/BNB never request OI at all
  const sol = makeMock()
  const cSol = newCollector(sol)
  await cSol.collectObservationPacket({ venue: 'binance', symbol: 'SOL', entryMs: ENTRY, nowMs: NOW })
  assert.equal(sol.calls.filter(x => x.url.includes('/futures/data/')).length, 0)
})

// ---------------------------------------------------------------------------
// Spot mirror fallback
// ---------------------------------------------------------------------------

test('spot falls back from data-api.binance.vision to api.binance.com only', async () => {
  const mock = makeMock({ failVision: true })
  const c = newCollector(mock)
  const packet = await c.collectObservationPacket({ venue: 'binance', symbol: 'SOL', entryMs: ENTRY, nowMs: NOW })
  const spot = packet.series['binance-SOL-spot']
  assert.equal(spot.length, 72)
  assert.equal(spot.at(-1)[0], ANCHOR)
  assert.deepEqual(spot.at(-1), toBinanceRow(barRows('SOL', ANCHOR, 72).at(-1)))
  const visionCalls = mock.calls.filter(x => x.url.startsWith('https://data-api.binance.vision/api/v3/klines') && x.url.includes('symbol=SOLUSDT'))
  const apiCalls = mock.calls.filter(x => x.url.startsWith('https://api.binance.com/api/v3/klines') && x.url.includes('symbol=SOLUSDT'))
  assert.equal(visionCalls.length, 1, 'vision attempted once (451 is not retried)')
  assert.equal(apiCalls.length, 1, 'market-data fallback attempted')
  assert.equal(apiCalls[0].url.includes('interval=1h'), true)

  // both mirrors fail → error names the spot series; perp bars were still fetched from fapi only
  const both = makeMock({ failVision: true, failSpotApi: true })
  const cBoth = newCollector(both)
  await assert.rejects(
    () => cBoth.collectObservationPacket({ venue: 'binance', symbol: 'SOL', entryMs: ENTRY, nowMs: NOW }),
    err => {
      assert.match(err.message, /binance-SOL-spot/)
      assert.match(err.message, /spot unavailable/)
      assert.match(err.message, /vision:.*451/)
      assert.match(err.message, /api\.binance\.com:.*451/)
      return true
    },
  )
  assert.equal(both.calls.filter(x => x.url.includes('/fapi/v1/klines') && x.url.includes('symbol=SOLUSDT')).length, 1, 'perp bars requested once from fapi')
  assert.equal(both.calls.filter(x => x.url.includes('api.binance.com/api/v3/klines') && x.url.includes('symbol=SOLUSDT')).length, 1)
})

// ---------------------------------------------------------------------------
// Cache & in-flight de-duplication
// ---------------------------------------------------------------------------

test('cache: repeated reference series are fetched once per anchor and reused by later targets', async () => {
  const mock = makeMock()
  const c = newCollector(mock, { cacheTtlMs: 20 * MIN })
  await c.collectObservationPacket({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW })
  const afterBtc = c.stats.requests
  assert.equal(afterBtc, 15, 'BTC packet: 14 series, OI needs 2 HTTP calls = 15 requests')
  assert.equal(c.stats.cacheHits, 0)

  await c.collectObservationPacket({ venue: 'binance', symbol: 'ETH', entryMs: ENTRY, nowMs: NOW })
  const afterEth = c.stats.requests
  // ETH adds: bars, funding, premium, spot, okx bars, OI x2 = 7 requests; everything shared is cached.
  assert.equal(afterEth - afterBtc, 7, 'ETH only fetches its own series; shared refs/macro/flows are cache hits')
  assert.ok(c.stats.cacheHits > 0)

  // second BTC packet: everything is cached → zero new HTTP requests
  const before = c.stats.requests
  const again = await c.collectObservationPacket({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW })
  assert.equal(c.stats.requests, before, 'entire BTC packet served from cache')
  assert.equal(again.series['binance-BTC-bars'].length, 72)

  // one fetch per URL family across the two packets
  const count = part => mock.calls.filter(x => x.url.includes(part)).length
  assert.equal(count('fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT'), 1, 'BTC fapi klines fetched once')
  assert.equal(count('fapi.binance.com/fapi/v1/premiumIndexKlines?symbol=BTCUSDT'), 1, 'BTC premium fetched once')
  assert.equal(count('fapi.binance.com/fapi/v1/klines?symbol=QQQUSDT'), 1, 'QQQ reference fetched once')
  assert.equal(count('fapi.binance.com/fapi/v1/klines?symbol=XAUUSDT'), 1, 'XAU reference fetched once')
  assert.equal(count('bitcoin-etf-flow-all-data'), 1, 'BTC flow fetched once')
  assert.equal(count('ethereum-etf-flow-all-data'), 1, 'ETH flow fetched once')
  assert.equal(count('fredgraph.csv?id=VIXCLS'), 1, 'VIXCLS fetched once')
  assert.equal(count('fredgraph.csv?id=DTWEXBGS'), 1, 'DTWEXBGS fetched once')

  // a new anchor must not reuse the old anchor's cache (keys include anchor/endTime)
  const otherEntry = ENTRY + 8 * H
  const otherAnchor = otherEntry - 2 * H
  const otherNow = otherEntry - 30 * MIN
  const n = mock.calls.length
  const other = await c.collectObservationPacket({ venue: 'okx', symbol: 'SOL', entryMs: otherEntry, nowMs: otherNow })
  assert.ok(mock.calls.length > n, 'new anchor refetches with a new anchor-scoped cache key')
  assert.equal(other.series['okx-SOL-bars'].at(-1)[0], otherAnchor)
  assert.ok(other.series['okx-SOL-bars'].every(r => r[0] <= otherAnchor))
})

test('cacheTtlMs=0 disables caching but still de-duplicates concurrent in-flight requests', async () => {
  const sequential = makeMock()
  const cSeq = newCollector(sequential, { cacheTtlMs: 0 })
  await cSeq.collectObservationPacket({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW })
  await cSeq.collectObservationPacket({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW })
  assert.equal(sequential.calls.length, 30, 'TTL=0: two sequential packets fetch 15 requests each')
  assert.equal(cSeq.stats.cacheHits, 0)

  const concurrent = makeMock()
  const cConc = newCollector(concurrent, { cacheTtlMs: 0 })
  const [a, b] = await Promise.all([
    cConc.collectObservationPacket({ venue: 'binance', symbol: 'BTC', entryMs: ENTRY, nowMs: NOW }),
    cConc.collectObservationPacket({ venue: 'binance', symbol: 'ETH', entryMs: ENTRY, nowMs: NOW }),
  ])
  assert.equal(a.symbol, 'BTC')
  assert.equal(b.symbol, 'ETH')
  assert.ok(cConc.stats.pendingHits > 0, 'shared in-flight series are joined, not fetched twice')
  assert.ok(concurrent.calls.length < 30, `concurrent shared fetches deduped: ${concurrent.calls.length} < 30`)
  assert.ok(concurrent.calls.length >= 22, `at least the unique series are fetched: ${concurrent.calls.length} >= 22`)
  assert.equal(concurrent.calls.filter(x => x.url.includes('fredgraph.csv?id=VIXCLS')).length, 1)
  assert.equal(concurrent.calls.filter(x => x.url.includes('bitcoin-etf-flow-all-data')).length, 1)
  assert.equal(concurrent.calls.filter(x => x.url.includes('symbol=QQQUSDT')).length, 1)
  assert.equal(cConc.stats.cacheHits, 0)
})

// ---------------------------------------------------------------------------
// Outcome collection
// ---------------------------------------------------------------------------

test('collectOutcome (binance BTC): YS label from exit-anchored bars + funding; label_ready_at = nowMs', async () => {
  const mock = makeMock()
  const c = newCollector(mock)
  const outcome = await c.collectOutcome({ venue: 'binance', symbol: 'BTC', entryMs: OUT_ENTRY, exitMs: OUT_EXIT, nowMs: OUT_NOW })

  // 24 bars ending at exit with base=100000: entry open=99996, exit open=100000, high=100000.5, low=99995.
  const entryPrice = BASE.BTC - 4
  const exitPrice = BASE.BTC
  const high = BASE.BTC + 0.5
  const low = BASE.BTC - 5
  // (entry, exit] contains exactly the exit funding event (entry-aligned one is excluded)
  const paid = rateFor(OUT_EXIT) * exitPrice / entryPrice
  const net = exitPrice / entryPrice - 1 - paid
  const up = high / entryPrice - 1
  const down = 1 - low / entryPrice

  assert.deepEqual(Object.keys(outcome).sort(), ['down', 'entry_price', 'exit_price', 'funding_paid', 'high', 'label_ready_at', 'low', 'net', 'up'])
  assert.equal(outcome.entry_price, entryPrice)
  assert.equal(outcome.exit_price, exitPrice)
  assert.equal(outcome.high, high)
  assert.equal(outcome.low, low)
  assert.ok(Math.abs(outcome.funding_paid - paid) < 1e-15, `${outcome.funding_paid} vs ${paid}`)
  assert.ok(Math.abs(outcome.net - net) < 1e-12)
  assert.ok(Math.abs(outcome.up - up) < 1e-15)
  assert.ok(Math.abs(outcome.down - down) < 1e-15)
  assert.equal(outcome.label_ready_at, OUT_NOW)
  assert.ok(outcome.label_ready_at >= OUT_EXIT + H)

  // requests: bars endTime = exit+1h-1, funding endTime = exit+60s (aligned back to the exit hour)
  const kline = mock.calls.filter(x => x.url.includes('/fapi/v1/klines')).map(x => new URL(x.url))
  assert.equal(kline.length, 1)
  assert.equal(Number(kline[0].searchParams.get('endTime')), OUT_EXIT + H - 1)
  assert.equal(kline[0].searchParams.get('limit'), '24')
  const funding = mock.calls.filter(x => x.url.includes('/fapi/v1/fundingRate')).map(x => new URL(x.url))
  assert.equal(funding.length, 1)
  assert.equal(Number(funding[0].searchParams.get('endTime')), OUT_EXIT + 60_000)
  assert.equal(Number(funding[0].searchParams.get('startTime')), OUT_EXIT - 5 * DAY)
  // no flow/macro/OI/reference fetches for outcome collection
  assert.ok(!mock.calls.some(x => x.url.includes('fredgraph') || x.url.includes('farside') || x.url.includes('/futures/data/') || x.url.includes('premiumIndex') || x.url.includes('/api/v3/klines')))
})

test('collectOutcome (okx ETH): OKX bars + OKX funding produce the same YS label', async () => {
  const mock = makeMock()
  const c = newCollector(mock)
  const outcome = await c.collectOutcome({ venue: 'okx', symbol: 'ETH', entryMs: OUT_ENTRY, exitMs: OUT_EXIT, nowMs: OUT_NOW })
  const entryPrice = BASE.ETH - 4
  const exitPrice = BASE.ETH
  const high = BASE.ETH + 0.5
  const low = BASE.ETH - 5
  const paid = rateFor(OUT_EXIT) * exitPrice / entryPrice
  assert.equal(outcome.entry_price, entryPrice)
  assert.equal(outcome.exit_price, exitPrice)
  assert.equal(outcome.high, high)
  assert.equal(outcome.low, low)
  assert.ok(Math.abs(outcome.funding_paid - paid) < 1e-15)
  assert.ok(Math.abs(outcome.net - (exitPrice / entryPrice - 1 - paid)) < 1e-12)
  assert.equal(outcome.label_ready_at, OUT_NOW)
  assert.deepEqual(Object.keys(outcome).sort(), ['down', 'entry_price', 'exit_price', 'funding_paid', 'high', 'label_ready_at', 'low', 'net', 'up'])

  // OKX bars are fetched with after=exit+1h; funding with after=exit+60s+1
  const okxBarCalls = mock.calls.filter(x => x.url.includes('/api/v5/market/history-candles')).map(x => new URL(x.url))
  assert.equal(okxBarCalls.length, 1)
  assert.equal(okxBarCalls[0].searchParams.get('after'), String(OUT_EXIT + H))
  const okxFundCalls = mock.calls.filter(x => x.url.includes('/api/v5/public/funding-rate-history')).map(x => new URL(x.url))
  assert.equal(okxFundCalls.length, 1)
  assert.equal(okxFundCalls[0].searchParams.get('after'), String(OUT_EXIT + 60_000 + 1))
  // outcome uses target-venue data only (no binance funding / premium / spot / fapi klines)
  assert.ok(!mock.calls.some(x => x.url.includes('fapi.binance.com') || x.url.includes('/api/v3/klines')))
})

test('collectOutcome: refuses to settle before exit+1h; validates entry/exit; missing exit bar fails', async () => {
  const mock = makeMock()
  const c = newCollector(mock)
  let error = null
  try {
    await c.collectOutcome({ venue: 'binance', symbol: 'BTC', entryMs: OUT_ENTRY, exitMs: OUT_EXIT, nowMs: OUT_EXIT + H - 1 })
  } catch (caught) { error = caught }
  assert.ok(error)
  assert.equal(error.code, 'NOT_MATURED')
  assert.match(error.message, /not_matured/)
  assert.equal(mock.calls.length, 0, 'no HTTP request before maturity')

  await assert.rejects(
    () => c.collectOutcome({ venue: 'binance', symbol: 'BTC', entryMs: OUT_ENTRY + 1, exitMs: OUT_EXIT + 1, nowMs: OUT_NOW }),
    err => err.code === 'BAD_INPUT' && /8h UTC boundary/.test(err.message),
  )
  await assert.rejects(
    () => c.collectOutcome({ venue: 'binance', symbol: 'BTC', entryMs: OUT_ENTRY, exitMs: OUT_EXIT + 1, nowMs: OUT_NOW }),
    err => err.code === 'BAD_INPUT' && /exitMs must equal entryMs \+ 8h/.test(err.message),
  )
  await assert.rejects(
    () => c.collectOutcome({ venue: 'binance', symbol: 'XAU', entryMs: OUT_ENTRY, exitMs: OUT_EXIT, nowMs: OUT_NOW }),
    err => err.code === 'BAD_INPUT' && /unsupported symbol/.test(err.message),
  )
  await assert.rejects(
    () => c.collectOutcome({ venue: 'binance', symbol: 'BTC', entryMs: OUT_ENTRY, exitMs: OUT_EXIT, nowMs: NaN }),
    err => err.code === 'BAD_INPUT' && /nowMs/.test(err.message),
  )
  assert.equal(mock.calls.length, 0, 'argument errors make no HTTP request')

  // exit bar missing (not yet published): the collector must fail instead of settling with the wrong open.
  const missing = makeMock({ omitBinanceAnchor: 'BTC' })
  const cMissing = newCollector(missing)
  await assert.rejects(
    () => cMissing.collectOutcome({ venue: 'binance', symbol: 'BTC', entryMs: OUT_ENTRY, exitMs: OUT_EXIT, nowMs: OUT_NOW }),
    err => {
      assert.match(err.message, /outcome binance-BTC-bars/)
      assert.match(err.message, /anchor bar missing/)
      return true
    },
  )
})

// ---------------------------------------------------------------------------
// Top-level convenience API with injected HTTP
// ---------------------------------------------------------------------------

test('top-level collectObservationPacket/collectOutcome accept an injected http client', async () => {
  const mock = makeMock()
  const packet = await collectObservationPacket({ venue: 'binance', symbol: 'BNB', entryMs: ENTRY, nowMs: NOW, http: mock.http })
  assert.equal(packet.schema, 'yuanshi.observation.v1')
  assert.equal(packet.symbol, 'BNB')
  assert.deepEqual(Object.keys(packet.series).sort(), expectedKeys('binance', 'BNB').sort())
  assertNoFuture(packet, ANCHOR, NOW)

  const outcome = await collectOutcome({ venue: 'binance', symbol: 'BNB', entryMs: OUT_ENTRY, exitMs: OUT_EXIT, nowMs: OUT_NOW, http: mock.http })
  assert.equal(outcome.entry_price, BASE.BNB - 4)
  assert.equal(outcome.exit_price, BASE.BNB)
  assert.equal(outcome.label_ready_at, OUT_NOW)
})

test('collector instance exposes stats/clearCache and isolates per-call http overrides', async () => {
  const mock = makeMock()
  const c = newCollector(mock)
  assert.equal(typeof c.clearCache, 'function')
  assert.equal(typeof c.cacheSize, 'function')
  assert.equal(c.cacheTtlMs, 0)
  const packet = await c.collectObservationPacket({ venue: 'binance', symbol: 'SOL', entryMs: ENTRY, nowMs: NOW })
  assert.ok(packet.series['binance-SOL-bars'])
  assert.ok(c.stats.requests > 0)
  assert.ok(c.cacheSize() === 0)

  // per-call http override on a cached instance uses an isolated TTL=0 collector
  const other = makeMock()
  const viaOverride = await c.collectObservationPacket({ venue: 'binance', symbol: 'SOL', entryMs: ENTRY, nowMs: NOW, http: other.http })
  assert.equal(viaOverride.series['binance-SOL-bars'].length, 72)
  assert.ok(other.calls.length > 0)
  assert.equal(mock.calls.length, other.calls.length, 'the instance cache did not swallow the override call')
})
