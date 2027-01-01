/**
 * Pure protocol tests: 8h slots / pre-window, forecast validation & timeliness,
 * size → conviction / risk-budget mapping, model plan geometry, and outcome
 * labels kept identical to Project-YUANSHI/perps/features.py::labels.
 *
 * No network, no clock reads, no filesystem writes.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  HOUR_MS,
  HORIZON_MS,
  SLOT_MS,
  PREWINDOW_MS,
  SETTLE_DELAY_MS,
  YUANXI_BASES,
  OBSERVATION_SCHEMA,
  FORECAST_SCHEMA,
  activeEntryMs,
  nextEntryMs,
  inPrewindow,
  isSlotBoundary,
  validateForecast,
  forecastToSignal,
  modelPlan,
  modelRiskBias,
  computeOutcome,
  outcomeFromBars,
} from '../packages/d01-quant/quant/yuanxi/protocol.js'

const H = HOUR_MS
const MIN = 60_000
const ENTRY = Date.UTC(2026, 5, 1, 8, 0, 0) // 2026-06-01 08:00 UTC (Monday)
const ANCHOR = ENTRY - 2 * H
const EXIT = ENTRY + 8 * H

function approx(actual, expected, epsilon = 1e-9, label = '') {
  assert.equal(typeof actual, 'number', `${label}: expected a number, got ${typeof actual}`)
  assert.ok(Number.isFinite(actual), `${label}: expected finite, got ${actual}`)
  assert.ok(Math.abs(actual - expected) <= epsilon, `${label}: ${actual} != ${expected} (±${epsilon})`)
}

// ---------------------------------------------------------------------------
// Constants & slot boundaries
// ---------------------------------------------------------------------------

test('constants match the YUANSHI contract', () => {
  assert.equal(HOUR_MS, 3_600_000)
  assert.equal(HORIZON_MS, 8 * HOUR_MS)
  assert.equal(SLOT_MS, 8 * HOUR_MS)
  assert.equal(PREWINDOW_MS, 58 * MIN)
  assert.equal(SETTLE_DELAY_MS, 2 * HOUR_MS)
  assert.deepEqual([...YUANXI_BASES], ['BTC', 'ETH', 'SOL', 'BNB'])
  assert.equal(OBSERVATION_SCHEMA, 'yuanshi.observation.v1')
  assert.equal(FORECAST_SCHEMA, 'yuanshi.forecast.v1')
})

test('nextEntryMs is strictly greater than now; activeEntryMs is the latest boundary <= now', () => {
  const at = (h, m = 0, s = 0, ms = 0) => Date.UTC(2026, 5, 1, h, m, s, ms)
  // 07:01 / 07:02 / 08:00 / 08:01 UTC
  assert.equal(nextEntryMs(at(7, 1)), at(8))
  assert.equal(nextEntryMs(at(7, 2)), at(8))
  assert.equal(nextEntryMs(at(8, 0)), at(16), 'exactly on a boundary must return the NEXT boundary')
  assert.equal(nextEntryMs(at(8, 1)), at(16))
  assert.equal(nextEntryMs(at(8) - 1), at(8), 'one ms before the boundary still targets it')
  assert.equal(nextEntryMs(at(23, 59, 59, 999)), Date.UTC(2026, 5, 2, 0))
  assert.equal(activeEntryMs(at(7, 1)), at(0))
  assert.equal(activeEntryMs(at(7, 2)), at(0))
  assert.equal(activeEntryMs(at(8, 0)), at(8), 'on a boundary the active slot is that boundary')
  assert.equal(activeEntryMs(at(8, 1)), at(8))
  assert.equal(activeEntryMs(at(8) - 1), at(0))
  assert.throws(() => nextEntryMs(NaN), /finite/)
  assert.throws(() => activeEntryMs(undefined), /finite/)
  assert.equal(isSlotBoundary(at(8)), true)
  assert.equal(isSlotBoundary(at(8) + 1), false)
  assert.equal(isSlotBoundary(at(7, 59, 59, 999)), false)
})

test('inPrewindow: [entry-58min, entry); 07:01 false, 07:02 true, 08:00 false', () => {
  const at = (h, m = 0, s = 0, ms = 0) => Date.UTC(2026, 5, 1, h, m, s, ms)
  assert.equal(inPrewindow(at(7, 1), at(8)), false)
  assert.equal(inPrewindow(at(7, 2), at(8)), true)
  assert.equal(inPrewindow(at(7, 59, 59, 999), at(8)), true)
  assert.equal(inPrewindow(at(8, 0), at(8)), false, 'entry instant is outside')
  assert.equal(inPrewindow(at(8, 1), at(8)), false)
  assert.equal(inPrewindow(at(6, 59, 59, 999), at(8)), false)
  // entryMs must be an 8h boundary
  assert.equal(inPrewindow(at(7, 30), at(8) + 1), false)
  // configurable window length (provider passes cfg.prewindowMs, 20..120 min)
  assert.equal(inPrewindow(at(7, 1), at(8), 60 * MIN), true)
  assert.equal(inPrewindow(at(7, 0), at(8), 60 * MIN), true)
  assert.equal(inPrewindow(at(6, 59, 59, 999), at(8), 60 * MIN), false)
  assert.equal(inPrewindow(at(7, 30), at(8), 20 * MIN), false)
  assert.equal(inPrewindow(at(7, 40), at(8), 20 * MIN), true)
  // not in the pre-window of the *current* slot
  assert.equal(inPrewindow(at(7, 30), at(0)), false)
  assert.equal(inPrewindow(NaN, at(8)), false)
})

// ---------------------------------------------------------------------------
// Forecast validation
// ---------------------------------------------------------------------------

function forecast(overrides = {}) {
  return {
    schema: 'yuanshi.forecast.v1',
    prediction_id: 'pred_0123456789abcdef',
    model_version: 'ys-perps-0.2.0',
    entry_ms: ENTRY,
    anchor_ms: ANCHOR,
    exit_ms: EXIT,
    made_at: ENTRY - 20 * MIN,
    late: false,
    venue: 'binance',
    symbol: 'BTC',
    direction: 'long',
    net: 0.0033498,
    up: 0.0051252,
    down: 0.0044649,
    threshold: 0.0022697,
    strength: 0.2419,
    size: 0.14514,
    ...overrides,
  }
}

function opts(overrides = {}) {
  return {
    nowMs: ENTRY + MIN,
    venue: 'binance',
    symbol: 'BTC',
    entryMs: ENTRY,
    allowLate: false,
    minAbsSize: 0,
    ...overrides,
  }
}

const expectedConviction = size => Math.min(1, 0.25 + 0.75 * Math.min(1, Math.abs(size) / 0.6))

test('validateForecast accepts a well-formed on-time long forecast and maps conviction/net', () => {
  const f = forecast()
  const v = validateForecast(f, opts())
  assert.equal(v.ok, true)
  assert.deepEqual(v.errors, [])
  assert.equal(v.reason, null)
  assert.equal(v.late, false)
  assert.equal(v.expired, false)
  assert.equal(v.active, true)
  assert.equal(v.tradable, true)
  assert.equal(v.direction, 'long')
  approx(v.conviction, expectedConviction(0.14514), 1e-12, 'conviction')
  approx(v.conviction, 0.431425, 1e-12, 'conviction value')
  approx(v.net, v.conviction, 1e-12, 'net = +conviction')
  assert.equal(v.size, 0.14514)
  assert.equal(v.modelSize, 0.14514)
  assert.equal(v.modelNet, 0.0033498)
  assert.equal(v.modelUp, 0.0051252)
  assert.equal(v.modelDown, 0.0044649)
  assert.equal(v.modelVersion, 'ys-perps-0.2.0')
  assert.equal(v.predictionId, 'pred_0123456789abcdef')
  assert.equal(v.entryMs, ENTRY)
  assert.equal(v.exitMs, EXIT)
  assert.equal(v.anchorMs, ANCHOR)
  assert.equal(v.venue, 'binance')
  assert.equal(v.symbol, 'BTC')
  assert.equal(v.threshold, 0.0022697)
  assert.equal(v.strength, 0.2419)
})

test('validateForecast: a flat forecast is a VALID signal, not an abstention', () => {
  const f = forecast({ direction: 'flat', size: 0, net: 0, up: 0.004, down: 0.003 })
  for (const nowMs of [ENTRY, ENTRY + 4 * H, EXIT - 1]) {
    const v = validateForecast(f, opts({ nowMs }))
    assert.equal(v.ok, true, `now=${nowMs}`)
    assert.equal(v.tradable, true, `now=${nowMs}`)
    assert.equal(v.reason, null)
    assert.equal(v.direction, 'flat')
    assert.equal(v.conviction, 0)
    assert.equal(v.net, 0)
    assert.equal(v.size, 0)
    assert.equal(v.modelSize, 0)
    assert.equal(v.modelNet, 0)
  }
  // forecastToSignal must preserve flat as tradeable with an explicit direction.
  const s = forecastToSignal(f, opts())
  assert.equal(s.ok, true)
  assert.equal(s.tradable, true)
  assert.equal(s.direction, 'flat')
  assert.equal(s.conviction, 0)
  assert.equal(s.net, 0)
  assert.equal(s.size, 0)
})

test('timing gates: before entry is not_active; at exit it is expired; auto path rejects late', () => {
  const before = validateForecast(forecast(), opts({ nowMs: ENTRY - 1 }))
  assert.equal(before.ok, true)
  assert.equal(before.tradable, false)
  assert.equal(before.reason, 'not_active')
  assert.equal(before.active, false)
  assert.equal(before.expired, false)
  assert.equal(before.late, false)
  assert.equal(before.direction, 'long')

  const atEntry = validateForecast(forecast(), opts({ nowMs: ENTRY }))
  assert.equal(atEntry.tradable, true)
  assert.equal(atEntry.active, true)

  const lastValid = validateForecast(forecast(), opts({ nowMs: EXIT - 1 }))
  assert.equal(lastValid.tradable, true)
  assert.equal(lastValid.expired, false)

  const expired = validateForecast(forecast(), opts({ nowMs: EXIT }))
  assert.equal(expired.ok, true)
  assert.equal(expired.expired, true)
  assert.equal(expired.active, false)
  assert.equal(expired.tradable, false)
  assert.equal(expired.reason, 'expired')
  assert.equal(expired.direction, 'long')

  // made_at >= entry_ms is late; auto path (allowLate=false) refuses it.
  for (const madeAt of [ENTRY, ENTRY + 1, ENTRY + 30 * MIN]) {
    const late = validateForecast(forecast({ made_at: madeAt }), opts({ nowMs: ENTRY + 60 * MIN }))
    assert.equal(late.ok, true, 'late is a timeliness flag, not a schema error')
    assert.equal(late.late, true)
    assert.equal(late.tradable, false)
    assert.equal(late.reason, 'late')
    assert.equal(late.direction, 'long')
  }
  // one ms before entry is on time
  const onTime = validateForecast(forecast({ made_at: ENTRY - 1 }), opts({ nowMs: ENTRY + MIN }))
  assert.equal(onTime.late, false)
  assert.equal(onTime.tradable, true)
  // manual/research path may explicitly allow late, but the flag stays true.
  const research = validateForecast(forecast({ made_at: ENTRY }), opts({ nowMs: ENTRY + 60 * MIN, allowLate: true }))
  assert.equal(research.ok, true)
  assert.equal(research.late, true)
  assert.equal(research.tradable, true)
  assert.equal(research.reason, null)
  const researchSignal = forecastToSignal(forecast({ made_at: ENTRY }), opts({ nowMs: ENTRY + 60 * MIN, allowLate: true }))
  assert.equal(researchSignal.tradable, true)
  assert.equal(researchSignal.late, true)
  // allowLate never bypasses expiry or schema errors
  const researchExpired = validateForecast(forecast({ made_at: ENTRY }), opts({ nowMs: EXIT, allowLate: true }))
  assert.equal(researchExpired.tradable, false)
  assert.equal(researchExpired.reason, 'expired')
  // late at entry-time before expiry is still rejected on the auto path even if the window is open
  const lateOpen = validateForecast(forecast({ made_at: ENTRY }), opts({ nowMs: ENTRY + 5 * MIN }))
  assert.equal(lateOpen.tradable, false)
  assert.equal(lateOpen.reason, 'late')
})

test('direction must agree with sign(size); zero is flat unless a non-flat direction claims it', () => {
  const cases = [
    [{ direction: 'long', size: -0.2 }, /conflicts with sign/],
    [{ direction: 'short', size: 0.2 }, /conflicts with sign/],
    [{ direction: 'long', size: 0 }, /conflicts with sign/],
    [{ direction: 'short', size: 0 }, /conflicts with sign/],
    [{ direction: 'flat', size: 0.2 }, /conflicts with size/],
    [{ direction: 'flat', size: 0.6 }, /conflicts with size/],
  ]
  for (const [override, pattern] of cases) {
    const v = validateForecast(forecast(override), opts())
    assert.equal(v.ok, false, JSON.stringify(override))
    assert.equal(v.tradable, false)
    assert.equal(v.direction, null)
    assert.equal(v.conviction, 0)
    assert.equal(v.net, 0)
    assert.equal(v.size, 0)
    assert.ok(v.errors.length > 0)
    assert.match(v.errors.join(' | '), pattern)
  }
  // short is symmetric: negative size → negative net, same conviction formula
  const short = validateForecast(forecast({ direction: 'short', size: -0.3 }), opts())
  assert.equal(short.ok, true)
  assert.equal(short.direction, 'short')
  approx(short.conviction, expectedConviction(0.3), 1e-12)
  approx(short.net, -short.conviction, 1e-12, 'short net is negative')
  // a full-size position caps conviction at 1
  const full = validateForecast(forecast({ direction: 'long', size: 0.6 }), opts())
  assert.equal(full.conviction, 1)
  assert.equal(full.net, 1)
  // any non-flat position clears D-01's default 0.24 entry bar
  for (const size of [0.0001, 0.01, 0.05, 0.2]) {
    const s = forecastToSignal(forecast({ direction: 'long', size }), opts({ entryMs: ENTRY }))
    assert.ok(s.conviction >= 0.24, `size ${size} conviction ${s.conviction}`)
  }
})

test('minAbsSize: tiny sizes are treated as flat (target = 0) and never flip the sign', () => {
  // declared long, size at/below threshold → valid, downgraded to flat
  for (const size of [0.001, 0.002, -0.001, -0.002]) {
    const f = forecast({ direction: size > 0 ? 'long' : 'short', size })
    const v = validateForecast(f, opts({ minAbsSize: 0.002 }))
    assert.equal(v.ok, true, `size ${size}`)
    assert.equal(v.tradable, true)
    assert.equal(v.direction, 'flat')
    assert.equal(v.conviction, 0)
    assert.equal(v.net, 0)
    assert.equal(v.size, 0)
    assert.equal(v.modelSize, size, 'raw model size is preserved for audit')
    assert.equal(v.modelUp, 0.0051252)
    const s = forecastToSignal(f, opts({ minAbsSize: 0.002 }))
    assert.equal(s.direction, 'flat')
    assert.equal(s.size, 0)
    assert.equal(s.tradable, true)
  }
  // just above the threshold keeps its direction
  const above = validateForecast(forecast({ direction: 'long', size: 0.0021 }), opts({ minAbsSize: 0.002 }))
  assert.equal(above.ok, true)
  assert.equal(above.direction, 'long')
  assert.equal(above.size, 0.0021)
  // declared flat with tiny size is fine
  const flatTiny = validateForecast(forecast({ direction: 'flat', size: 0.001 }), opts({ minAbsSize: 0.002 }))
  assert.equal(flatTiny.ok, true)
  assert.equal(flatTiny.direction, 'flat')
  // default minAbsSize: only exact zero is flat; 0.0001 long stays long
  const tinyLong = validateForecast(forecast({ direction: 'long', size: 0.0001 }), opts())
  assert.equal(tinyLong.ok, true)
  assert.equal(tinyLong.direction, 'long')
  assert.equal(tinyLong.size, 0.0001)
  // negative minAbsSize is rejected as an invalid option but still falls back to 0
  const badOpt = validateForecast(forecast(), opts({ minAbsSize: -1 }))
  assert.equal(badOpt.ok, false)
  assert.match(badOpt.errors.join(' | '), /minAbsSize/)
})

test('NaN / Infinity / out-of-range / malformed forecast fields are rejected with reasons', () => {
  const cases = [
    [forecast({ size: NaN }), /size must be a finite number/],
    [forecast({ size: Infinity }), /size must be a finite number/],
    [forecast({ size: 0.7 }), /size must be within/],
    [forecast({ size: -0.61 }), /size must be within/],
    [forecast({ net: NaN }), /net must be a finite number/],
    [forecast({ net: Infinity }), /net must be a finite number/],
    [forecast({ up: NaN }), /up must be a finite number/],
    [forecast({ down: Infinity }), /down must be a finite number/],
    [forecast({ up: 0 }), /up must be > 0/],
    [forecast({ up: -0.01 }), /up must be > 0/],
    [forecast({ up: 0.5000001 }), /up must be > 0 and <= 0.5/],
    [forecast({ down: 0 }), /down must be > 0/],
    [forecast({ down: 0.51 }), /down must be > 0 and <= 0.5/],
    [forecast({ direction: 'up' }), /direction must be long, short or flat/],
    [forecast({ schema: 'yuanshi.forecast.v0' }), /schema must be yuanshi\.forecast\.v1/],
    [forecast({ made_at: undefined }), /made_at must be a finite number/],
    [forecast({ made_at: NaN }), /made_at must be a finite number/],
    [forecast({ venue: 'bybit' }), /venue must be binance or okx/],
    [forecast({ symbol: 'DOGE' }), /symbol must be one of BTC\/ETH\/SOL\/BNB/],
    [forecast({ entry_ms: 'soon' }), /entry_ms must be a finite number/],
    [forecast({ exit_ms: EXIT + 1 }), /exit_ms must equal entry_ms \+ 8h/],
    [forecast({ anchor_ms: ANCHOR + 1 }), /anchor_ms must equal entry_ms - 2h/],
    [forecast({ entry_ms: ENTRY + 1 }), /8h UTC boundary/],
  ]
  for (const [f, pattern] of cases) {
    const v = validateForecast(f, opts())
    assert.equal(v.ok, false, JSON.stringify({ size: f.size, net: f.net, up: f.up, down: f.down, direction: f.direction, schema: f.schema }))
    assert.equal(v.tradable, false)
    assert.equal(v.direction, null)
    assert.equal(v.conviction, 0)
    assert.equal(v.net, 0)
    assert.equal(v.size, 0)
    assert.ok(v.errors.length > 0)
    assert.match(v.errors.join(' | '), pattern)
    assert.equal(v.reason, v.errors[0])
    const s = forecastToSignal(f, opts())
    assert.equal(s.tradable, false)
    assert.equal(s.direction, null)
    assert.equal(s.size, 0)
    assert.equal(s.conviction, 0)
    assert.equal(s.net, 0)
    assert.equal(s.ok, false)
  }
  // identity mismatches against the expected target
  assert.match(validateForecast(forecast(), opts({ venue: 'okx' })).errors.join(' | '), /venue .* does not match expected okx/)
  assert.match(validateForecast(forecast(), opts({ symbol: 'ETH' })).errors.join(' | '), /symbol .* does not match expected ETH/)
  assert.match(validateForecast(forecast({ entry_ms: ENTRY + 8 * H }), opts()).errors.join(' | '), /entry_ms .* does not match expected/)
  // non-objects / missing options
  for (const bad of [null, undefined, 'x', 42, []]) {
    const v = validateForecast(bad, opts())
    assert.equal(v.ok, false)
    assert.equal(v.tradable, false)
    assert.equal(v.direction, null)
    assert.equal(v.late, true)
  }
  assert.match(validateForecast(forecast(), { ...opts(), nowMs: undefined }).errors.join(' | '), /nowMs must be a finite number/)
  assert.match(validateForecast(forecast(), { ...opts(), nowMs: NaN }).errors.join(' | '), /nowMs must be a finite number/)
  // provider passes Number(forecast.entry_ms); an unparseable value becomes NaN
  const weird = validateForecast(forecast({ entry_ms: 'abc' }), { ...opts(), entryMs: Number('abc') })
  assert.equal(weird.ok, false)
  assert.match(weird.errors.join(' | '), /entry_ms/)
})

test('forecastToSignal keeps raw model values, exposes net = sign * conviction, and never throws', () => {
  const f = forecast({ direction: 'short', size: -0.3 })
  const s = forecastToSignal(f, opts())
  assert.equal(s.ok, true)
  assert.equal(s.tradable, true)
  assert.equal(s.direction, 'short')
  approx(s.conviction, expectedConviction(0.3), 1e-12)
  assert.ok(s.net < -0.24, 'short signal net is strongly negative')
  assert.equal(s.net, -s.conviction)
  assert.equal(s.size, -0.3)
  assert.equal(s.modelSize, -0.3)
  assert.equal(s.modelNet, 0.0033498)
  assert.equal(s.modelUp, 0.0051252)
  assert.equal(s.modelDown, 0.0044649)
  assert.equal(s.up, 0.0051252)
  assert.equal(s.down, 0.0044649)
  assert.equal(s.modelVersion, 'ys-perps-0.2.0')
  assert.equal(s.predictionId, 'pred_0123456789abcdef')
  // odd input shapes never throw
  for (const bad of [undefined, null, 0, 'x', {}, { schema: 'yuanshi.forecast.v1' }]) {
    const signal = forecastToSignal(bad, opts())
    assert.equal(signal.tradable, false)
    assert.equal(signal.direction, null)
    assert.equal(signal.conviction, 0)
    assert.equal(signal.net, 0)
    assert.equal(signal.size, 0)
  }
})

// ---------------------------------------------------------------------------
// risk-budget bias
// ---------------------------------------------------------------------------

test('modelRiskBias clamps |size|/0.6 to [0.05, 1]; flat maps to 0', () => {
  assert.equal(modelRiskBias(0), 0)
  assert.equal(modelRiskBias(-0), 0)
  assert.equal(modelRiskBias(NaN), 0)
  assert.equal(modelRiskBias(Infinity), 0)
  assert.equal(modelRiskBias(undefined), 0)
  assert.equal(modelRiskBias(0.6), 1)
  assert.equal(modelRiskBias(-0.6), 1)
  assert.equal(modelRiskBias(1.2), 1)
  approx(modelRiskBias(0.3), 0.5, 1e-12)
  approx(modelRiskBias(-0.3), 0.5, 1e-12)
  approx(modelRiskBias(0.14514), 0.2419, 1e-9)
  approx(modelRiskBias(0.01), 0.05, 1e-12)
  approx(modelRiskBias(0.0001), 0.05, 1e-12)
  assert.ok(modelRiskBias(0.6) >= 0.05 && modelRiskBias(0.6) <= 1)
})

// ---------------------------------------------------------------------------
// modelPlan geometry
// ---------------------------------------------------------------------------

test('modelPlan long: risk = clamp(down), reward = clamp(up), stop below entry, targets above', () => {
  const plan = modelPlan({ direction: 'long', up: 0.005, down: 0.004 }, 100000)
  assert.ok(plan)
  assert.equal(plan.direction, 'long')
  assert.equal(plan.entry, 100000)
  assert.equal(plan.stop, 99600)
  assert.equal(plan.target1, 100375)
  assert.equal(plan.target2, 100500)
  assert.equal(plan.stopDistance, 400)
  approx(plan.stopDistancePct, 0.004, 1e-12)
  approx(plan.riskReward, 1.25, 1e-12, 'target2 reward / risk')
  approx(plan.unitsPer10k, 0.1, 1e-12)
  approx(plan.unitsPerRisk, 25, 1e-12)
  assert.ok(plan.stop < plan.entry)
  assert.ok(plan.entry < plan.target1 && plan.target1 < plan.target2)
  approx(plan.risk, 0.004, 1e-12)
  approx(plan.reward, 0.005, 1e-12)
  // geometry: risks/rewards measured from entry
  approx(plan.entry - plan.stop, 100000 * 0.004, 1e-6)
  approx(plan.target1 - plan.entry, 100000 * 0.005 * 0.75, 1e-6)
  approx(plan.target2 - plan.entry, 100000 * 0.005, 1e-6)
})

test('modelPlan short is symmetric: stop above entry, targets below, same risk/reward math', () => {
  const plan = modelPlan({ direction: 'short', up: 0.004, down: 0.005 }, 2000)
  assert.ok(plan)
  assert.equal(plan.direction, 'short')
  assert.equal(plan.entry, 2000)
  assert.equal(plan.stop, 2008)
  assert.equal(plan.target1, 1992.5)
  assert.equal(plan.target2, 1990)
  assert.equal(plan.stopDistance, 8)
  approx(plan.stopDistancePct, 0.004, 1e-12)
  approx(plan.riskReward, 1.25, 1e-12)
  approx(plan.unitsPer10k, 5, 1e-12)
  approx(plan.unitsPerRisk, 1250, 1e-12)
  assert.ok(plan.stop > plan.entry)
  assert.ok(plan.entry > plan.target1 && plan.target1 > plan.target2)
  assert.ok(plan.target2 > 0)
  approx(plan.stop - plan.entry, 2000 * 0.004, 1e-6)
  approx(plan.entry - plan.target2, 2000 * 0.005, 1e-6)
})

test('modelPlan clamps risk/reward into the configured bands and honours option overrides', () => {
  // extreme adverse move → maxRisk 0.2; tiny favourable move → minReward 0.002
  const clamped = modelPlan({ direction: 'long', up: 0.001, down: 0.9 }, 100)
  assert.ok(clamped)
  assert.equal(clamped.entry, 100)
  assert.equal(clamped.stop, 80)
  assert.equal(clamped.target1, 100.15)
  assert.equal(clamped.target2, 100.2)
  approx(clamped.stopDistancePct, 0.2, 1e-12)
  approx(clamped.riskReward, 0.01, 1e-12)
  approx(clamped.risk, 0.2, 1e-12)
  approx(clamped.reward, 0.002, 1e-12)
  // short: adverse = up, favourable = down
  const shortClamped = modelPlan({ direction: 'short', up: 0.9, down: 0.001 }, 100)
  assert.ok(shortClamped)
  assert.equal(shortClamped.stop, 120)
  assert.equal(shortClamped.target1, 99.85)
  assert.equal(shortClamped.target2, 99.8)
  assert.ok(shortClamped.stop > shortClamped.entry && shortClamped.entry > shortClamped.target1 && shortClamped.target1 > shortClamped.target2)
  // custom bands
  const custom = modelPlan({ direction: 'long', up: 0.005, down: 0.004 }, 1000, { minRisk: 0.05, maxRisk: 0.1, minReward: 0.02, maxReward: 0.04 })
  assert.ok(custom)
  assert.equal(custom.stop, 950)
  assert.equal(custom.target1, 1015)
  assert.equal(custom.target2, 1020)
  approx(custom.stopDistancePct, 0.05, 1e-12)
  approx(custom.riskReward, 0.4, 1e-12)
  approx(custom.unitsPer10k, 10, 1e-12)
  approx(custom.unitsPerRisk, 200, 1e-12)
  // maxReward clamp
  const maxed = modelPlan({ direction: 'long', up: 0.9, down: 0.004 }, 1000, { minRisk: 0.05, maxRisk: 0.1, minReward: 0.02, maxReward: 0.03 })
  assert.ok(maxed)
  assert.equal(maxed.target2, 1030)
  assert.equal(maxed.target1, 1022.5)
})

test('modelPlan returns null (never illegal geometry) for flat/invalid input', () => {
  assert.equal(modelPlan({ direction: 'flat', up: 0.005, down: 0.004 }, 100), null)
  assert.equal(modelPlan({ direction: 'flat', up: 0.005, down: 0.004, size: 0.3 }, 100), null)
  assert.equal(modelPlan({ direction: 'long' }, 100), null)
  assert.equal(modelPlan({ direction: 'long', up: 0.005 }, 100), null)
  assert.equal(modelPlan({ direction: 'long', up: 0, down: 0.004 }, 100), null)
  assert.equal(modelPlan({ direction: 'long', up: -0.005, down: 0.004 }, 100), null)
  assert.equal(modelPlan({ direction: 'long', up: NaN, down: 0.004 }, 100), null)
  assert.equal(modelPlan({ direction: 'long', up: 0.005, down: Infinity }, 100), null)
  assert.equal(modelPlan({ direction: 'long', up: 0.005, down: 0.004 }, 0), null)
  assert.equal(modelPlan({ direction: 'long', up: 0.005, down: 0.004 }, -100), null)
  assert.equal(modelPlan({ direction: 'long', up: 0.005, down: 0.004 }, NaN), null)
  assert.equal(modelPlan({ direction: 'long', up: 0.005, down: 0.004 }, '100'), null)
  assert.equal(modelPlan(null, 100), null)
  assert.equal(modelPlan(undefined, 100), null)
  // flat signals produced by forecastToSignal must not produce a plan
  const flatSignal = forecastToSignal(forecast({ direction: 'flat', size: 0 }), opts())
  assert.equal(modelPlan(flatSignal, 100000), null)
  // a long signal can be passed straight to modelPlan and matches the raw forecast
  const longForecast = forecast({ direction: 'long', size: 0.3 })
  const longSignal = forecastToSignal(longForecast, opts())
  assert.deepEqual(modelPlan(longSignal, 100000), modelPlan(longForecast, 100000))
  // a long forecast downgraded to flat by minAbsSize must not produce a plan from the signal,
  // while the raw forecast still has a plan (decision code uses it only for entry geometry).
  const tinyForecast = forecast({ direction: 'long', size: 0.001 })
  const tinySignal = forecastToSignal(tinyForecast, opts({ minAbsSize: 0.002 }))
  assert.equal(tinySignal.direction, 'flat')
  assert.equal(modelPlan(tinySignal, 100000), null)
  assert.ok(modelPlan(tinyForecast, 100000))
})

// ---------------------------------------------------------------------------
// Outcome labels (YS perps.features.labels parity)
// ---------------------------------------------------------------------------

const E0 = Date.UTC(2026, 5, 1, 0, 0, 0) // entry at 00:00 UTC
const X0 = E0 + 8 * H // exit at 08:00 UTC

/** 9 hourly bars E0..X0 with a deterministic ramp; off-grid noise bars are added separately. */
function outcomeBars() {
  const bars = []
  for (let k = 0; k <= 8; k += 1) {
    const ts = E0 + k * H
    const open = 100 + k * 0.5
    bars.push([ts, open, open + 1, open - 1, open + 0.2, 1000 + k, 100000 + k, 500 + k])
  }
  return bars
}

/** Funding events exercising every boundary: before entry, at entry, inside, duplicate hour, at exit, after exit. */
function outcomeFunding() {
  return [
    [E0 - 2 * H, 0.01],                // aligned before entry → excluded
    [E0, 0.02],                        // aligned exactly at entry → excluded
    [E0 + H, 0.001],                   // included
    [E0 + 4 * H + 5 * MIN, 0.002],     // +5min → rounds to E0+4h, included
    [E0 + 4 * H, 0.0005],              // duplicate aligned hour → also included (np.add.at)
    [E0 + 6 * H + 5 * MIN, 0.003],     // rounds to E0+6h, included
    [E0 + 8 * H, 0.004],               // aligned exactly at exit → INCLUDED
    [E0 + 10 * H, 0.5],                // after exit → excluded even though no bar exists there
  ]
}

const EXPECTED_PAID =
  (0.001 * 100.5 + 0.002 * 102 + 0.0005 * 102 + 0.003 * 103 + 0.004 * 104) / 100

test('computeOutcome matches the YS label formula: entry/exit opens, [entry,exit) high/low, (entry,exit] funding', () => {
  const bars = outcomeBars()
  const funding = outcomeFunding()
  const nowMs = X0 + H + 123_456
  const r = computeOutcome({ bars, funding, entryMs: E0, exitMs: X0, nowMs })
  assert.equal(r.ok, true, r.error)
  assert.equal(r.entry_price, 100, 'entry price is the OPEN of the entry bar')
  assert.equal(r.exit_price, 104, 'exit price is the OPEN of the exit bar')
  assert.equal(r.high, 104.5, 'high over [entry, exit) excludes the exit bar high (105)')
  assert.equal(r.low, 99)
  approx(r.funding_paid, EXPECTED_PAID, 1e-15, 'funding_paid')
  approx(r.funding_paid, 0.010805, 1e-15, 'hand-computed funding_paid')
  approx(r.net, 104 / 100 - 1 - EXPECTED_PAID, 1e-15, 'net')
  approx(r.net, 0.04 - 0.010805, 1e-15, 'hand-computed net')
  approx(r.up, 104.5 / 100 - 1, 1e-15, 'up')
  approx(r.up, 0.045, 1e-15)
  approx(r.down, 1 - 99 / 100, 1e-15, 'down')
  approx(r.down, 0.01, 1e-15)
  assert.equal(r.label_ready_at, nowMs)
  assert.equal(typeof r.label_ready_at, 'number')
  assert.ok(Number.isInteger(r.label_ready_at))
  assert.equal(outcomeFromBars, computeOutcome, 'outcomeFromBars is an alias of computeOutcome')
  const alias = outcomeFromBars({ bars, funding, entryMs: E0, exitMs: X0, nowMs })
  assert.deepEqual(alias, r)
})

test('computeOutcome: entry-boundary funding is excluded, exit funding included, duplicate aligned hours summed', () => {
  // Only an entry-aligned event → no funding in (entry, exit] → explicit error, never silent 0.
  const bars = outcomeBars()
  const onlyEntry = computeOutcome({ bars, funding: [[E0, 0.02], [E0 - 8 * H, 0.01], [X0 + H, 0.03]], entryMs: E0, exitMs: X0, nowMs: X0 + H })
  assert.equal(onlyEntry.ok, false)
  assert.equal(onlyEntry.code, 'MISSING_FUNDING')
  assert.match(onlyEntry.error, /no funding event aligns into/)
  // Only an exit-aligned event → included, priced at the exit bar open.
  const onlyExit = computeOutcome({ bars, funding: [[X0, 0.01]], entryMs: E0, exitMs: X0, nowMs: X0 + H })
  assert.equal(onlyExit.ok, true, onlyExit.error)
  approx(onlyExit.funding_paid, 0.01 * 104 / 100, 1e-15)
  approx(onlyExit.net, 0.04 - 0.01 * 104 / 100, 1e-15)
  // Duplicate aligned hours are summed (YS np.add.at).
  const dup = computeOutcome({ bars, funding: [[E0 + 2 * H, 0.01], [E0 + 2 * H, 0.02], [X0, 0.001]], entryMs: E0, exitMs: X0, nowMs: X0 + H })
  assert.equal(dup.ok, true, dup.error)
  approx(dup.funding_paid, 0.03 * 101 / 100 + 0.001 * 104 / 100, 1e-15)
})

test('computeOutcome aligns funding by round(ft/h)*h: +29min rounds to entry (excluded), +31min rounds to next hour (included)', () => {
  const bars = outcomeBars()
  // +29min → aligned to E0 (entry) → excluded; +31min → aligned to E0+1h → included at open 100.5
  const plus = computeOutcome({ bars, funding: [[E0 + 29 * MIN, 0.9], [E0 + 31 * MIN, 0.005]], entryMs: E0, exitMs: X0, nowMs: X0 + H })
  assert.equal(plus.ok, true, plus.error)
  approx(plus.funding_paid, 0.005 * 100.5 / 100, 1e-15, '+31min aligns to E0+1h')
  // 7h31m after entry → rounds to exit (E0+8h) → included at the exit open (104)
  const nearExit = computeOutcome({ bars, funding: [[E0 + 7 * H + 31 * MIN, 0.007]], entryMs: E0, exitMs: X0, nowMs: X0 + H })
  assert.equal(nearExit.ok, true, nearExit.error)
  approx(nearExit.funding_paid, 0.007 * 104 / 100, 1e-15)
  // 7h29m after entry → rounds down to E0+7h → included at open 103.5
  const beforeExit = computeOutcome({ bars, funding: [[E0 + 7 * H + 29 * MIN, 0.007]], entryMs: E0, exitMs: X0, nowMs: X0 + H })
  assert.equal(beforeExit.ok, true, beforeExit.error)
  approx(beforeExit.funding_paid, 0.007 * 103.5 / 100, 1e-15)
})

test('computeOutcome ignores bars outside [entry, exit] and is order-independent; never reads the future', () => {
  const clean = outcomeBars()
  const noisy = [
    // bars before entry and after exit, including absurd values and even malformed rows
    [E0 - 24 * H, 100, 99999, 0.0001, 100, 1, 1, 1],
    [E0 - H, 100, 5000, 50, 100, 1, 1, 1],
    [X0 + H, 104, 99999, 0.0001, 104, 1, 1, 1],
    [X0 + 2 * H, 104, 99999, 0.0001, 104, 1, 1, 1],
    ['garbage'],
    ...clean,
  ]
  // feeding a non-chronological mix must not change the label
  const shuffledBars = [...noisy].reverse()
  const funding = [...outcomeFunding()].reverse()
  const nowMs = X0 + H
  const r = computeOutcome({ bars: shuffledBars, funding, entryMs: E0, exitMs: X0, nowMs })
  const baseline = computeOutcome({ bars: clean, funding: outcomeFunding(), entryMs: E0, exitMs: X0, nowMs })
  assert.equal(r.ok, true, r.error)
  assert.deepEqual(r, baseline)
  // inputs are not mutated
  const barsCopy = JSON.parse(JSON.stringify(clean))
  const fundingCopy = JSON.parse(JSON.stringify(outcomeFunding()))
  computeOutcome({ bars: clean, funding: outcomeFunding(), entryMs: E0, exitMs: X0, nowMs })
  assert.deepEqual(clean, barsCopy)
  assert.deepEqual(outcomeFunding(), fundingCopy)
})

test('computeOutcome label allows the exit open to gap outside the [entry,exit) high/low (YS semantics)', () => {
  const bars = outcomeBars()
  // exit bar opens at 200 (gap up above the 104.5 prior high); its own high must NOT enter `up`.
  bars[8] = [X0, 200, 201, 199, 200.2, 1000, 1, 1]
  const r = computeOutcome({ bars, funding: [[X0, 0.001]], entryMs: E0, exitMs: X0, nowMs: X0 + H })
  assert.equal(r.ok, true, r.error)
  assert.equal(r.entry_price, 100)
  assert.equal(r.exit_price, 200)
  assert.equal(r.high, 104.5)
  assert.equal(r.low, 99)
  approx(r.up, 0.045, 1e-15, 'up uses only [entry,exit) highs')
  approx(r.down, 0.01, 1e-15)
  approx(r.funding_paid, 0.001 * 200 / 100, 1e-15, 'exit funding is priced at the exit open')
  approx(r.net, 1 - 0.002, 1e-15)
  assert.ok(r.high < r.exit_price, 'high < exit_price is legal for gap-up exits')
  // gap down: exit opens below the prior low → low > exit_price is legal
  const downBars = outcomeBars()
  downBars[8] = [X0, 50, 51, 49, 50.2, 1000, 1, 1]
  const d = computeOutcome({ bars: downBars, funding: [[X0, 0.001]], entryMs: E0, exitMs: X0, nowMs: X0 + H })
  assert.equal(d.ok, true, d.error)
  assert.equal(d.low, 99)
  assert.equal(d.exit_price, 50)
  assert.ok(d.low > d.exit_price, 'low > exit_price is legal for gap-down exits')
})

test('computeOutcome maturity: nowMs >= exit+1h; omitted nowMs reports exit+1h readiness', () => {
  const bars = outcomeBars()
  const funding = [[X0, 0.001]]
  const notMatured = computeOutcome({ bars, funding, entryMs: E0, exitMs: X0, nowMs: X0 + H - 1 })
  assert.equal(notMatured.ok, false)
  assert.equal(notMatured.code, 'NOT_MATURED')
  assert.match(notMatured.error, /not_matured/)
  const atClose = computeOutcome({ bars, funding, entryMs: E0, exitMs: X0, nowMs: X0 + H })
  assert.equal(atClose.ok, true)
  assert.equal(atClose.label_ready_at, X0 + H)
  const later = computeOutcome({ bars, funding, entryMs: E0, exitMs: X0, nowMs: X0 + 3 * H + 7 })
  assert.equal(later.ok, true)
  assert.equal(later.label_ready_at, X0 + 3 * H + 7)
  const omitted = computeOutcome({ bars, funding, entryMs: E0, exitMs: X0 })
  assert.equal(omitted.ok, true)
  assert.equal(omitted.label_ready_at, X0 + H, 'without a clock the earliest readiness is exit+1h')
  const badClock = computeOutcome({ bars, funding, entryMs: E0, exitMs: X0, nowMs: NaN })
  assert.equal(badClock.ok, false)
  assert.equal(badClock.code, 'BAD_INPUT')
})

test('computeOutcome rejects missing/invalid bars and funding explicitly', () => {
  const bars = outcomeBars()
  const funding = outcomeFunding()
  const run = (over = {}) => computeOutcome({ bars, funding, entryMs: E0, exitMs: X0, nowMs: X0 + H, ...over })
  // missing an interior hourly bar
  const interior = run({ bars: bars.filter(b => b[0] !== E0 + 3 * H) })
  assert.equal(interior.ok, false)
  assert.equal(interior.code, 'MISSING_BAR')
  assert.match(interior.error, /missing bar/)
  // missing the exit bar (needed for exit open)
  const noExit = run({ bars: bars.filter(b => b[0] !== X0) })
  assert.equal(noExit.ok, false)
  assert.equal(noExit.code, 'MISSING_BAR')
  // missing the entry bar
  const noEntry = run({ bars: bars.filter(b => b[0] !== E0) })
  assert.equal(noEntry.ok, false)
  assert.equal(noEntry.code, 'MISSING_BAR')
  // empty bars
  assert.equal(run({ bars: [] }).code, 'MISSING_BARS')
  assert.equal(run({ bars: undefined }).code, 'MISSING_BARS')
  // non-finite / negative price
  const nanBar = bars.map(b => [...b])
  nanBar[2][1] = NaN
  assert.equal(run({ bars: nanBar }).code, 'BAD_BAR')
  const negBar = bars.map(b => [...b])
  negBar[2][3] = -1
  assert.equal(run({ bars: negBar }).code, 'BAD_BAR')
  // OHLC inconsistency: high below close
  const badHigh = bars.map(b => [...b])
  badHigh[1][2] = badHigh[1][4] - 0.1
  assert.equal(run({ bars: badHigh }).code, 'BAD_BAR')
  // OHLC inconsistency: low above open
  const badLow = bars.map(b => [...b])
  badLow[1][3] = badLow[1][1] + 0.1
  assert.equal(run({ bars: badLow }).code, 'BAD_BAR')
  // duplicate timestamp
  const dupBar = run({ bars: [...bars, bars[2]] })
  assert.equal(dupBar.ok, false)
  assert.equal(dupBar.code, 'BAD_BAR')
  assert.match(dupBar.error, /duplicate bar/)
  // malformed funding rows
  assert.equal(run({ funding: undefined }).code, 'MISSING_FUNDING')
  assert.equal(run({ funding: [[X0, 'x']] }).code, 'BAD_FUNDING')
  assert.equal(run({ funding: [[X0 + 0.5, 0.001]] }).code, 'BAD_FUNDING')
  assert.equal(run({ funding: [[X0]] }).code, 'BAD_FUNDING')
  // bad interval / timestamps
  assert.equal(run({ exitMs: X0 - H }).code, 'BAD_INPUT')
  assert.equal(run({ exitMs: X0 + 1 }).code, 'BAD_INPUT')
  assert.equal(run({ entryMs: E0 + 1 }).code, 'BAD_INPUT')
  assert.equal(run({ entryMs: String(E0) }).code, 'BAD_INPUT')
})
