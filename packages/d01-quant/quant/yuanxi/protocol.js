/**
 * YUANSHI × D-01 platform protocol — pure functions, no I/O, no clock reads.
 *
 * Owns the time semantics of the fixed 8h decision slots, validation of a
 * `yuanshi.forecast.v1` response, the size → direction / conviction / risk
 * budget mapping, the stop/target geometry derived from `up`/`down`, and the
 * outcome label formula (kept byte-for-byte compatible with
 * `Project-YUANSHI/perps/features.py::labels`).
 *
 * Conventions:
 *  - all timestamps are UTC milliseconds; an "entry" is one of 00:00 / 08:00 /
 *    16:00 UTC; `anchor = entry - 2h`; `exit = entry + 8h`.
 *  - `up`/`down`/`net` on a forecast are decimal returns (0.0033 = 33bp).
 *  - `size` is YUANSHI's relative position in [-0.60, 0.60]; positive = long.
 *  - `conviction` is D-01's [0, 1] confidence; `net = sign(size) * conviction`.
 */

export const HOUR_MS = 3_600_000
export const HORIZON_MS = 8 * HOUR_MS
export const SLOT_MS = 8 * HOUR_MS
export const PREWINDOW_MS = 58 * 60_000
export const SETTLE_DELAY_MS = 2 * HOUR_MS
export const YUANXI_BASES = Object.freeze(['BTC', 'ETH', 'SOL', 'BNB'])
export const OBSERVATION_SCHEMA = 'yuanshi.observation.v1'
export const FORECAST_SCHEMA = 'yuanshi.forecast.v1'

/** YUANSHI's own relative-position cap (`ledger.sizes`: `minimum(0.60, 0.008/adverse)`). */
export const MAX_MODEL_SIZE = 0.6
/** Plausible band for predicted `up`/`down` (strictly positive, at most 50%). */
export const MAX_FORECAST_RANGE = 0.5
/** Anchor lookback before an entry: the last feature bar is `entry - 2h`. */
export const ANCHOR_LOOKBACK_MS = 2 * HOUR_MS

const DIRECTIONS = Object.freeze(['long', 'short', 'flat'])
const VENUES = Object.freeze(['binance', 'okx'])

/** Numeric coercion used only for *inputs* that are documented as numbers. */
function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function clampNumber(value, low, high) {
  return Math.min(high, Math.max(low, value))
}

function roundTo(value, digits) {
  if (!Number.isFinite(value)) return null
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function clamp(value, low, high) {
  return clampNumber(value, low, high)
}

/** True when `ms` is an integer multiple of the 8h slot grid (UTC 00/08/16). */
export function isSlotBoundary(ms) {
  return typeof ms === 'number' && Number.isInteger(ms) && ms % SLOT_MS === 0
}

/** Most recent entry boundary `<= nowMs` (00:00 / 08:00 / 16:00 UTC). */
export function activeEntryMs(nowMs) {
  const now = Number(nowMs)
  if (!Number.isFinite(now)) throw new TypeError('nowMs must be a finite number')
  return Math.floor(now / SLOT_MS) * SLOT_MS
}

/**
 * Next entry boundary strictly greater than `nowMs`.
 * At exactly 08:00:00.000 UTC it returns 16:00:00.000 UTC, never "now".
 */
export function nextEntryMs(nowMs) {
  const now = Number(nowMs)
  if (!Number.isFinite(now)) throw new TypeError('nowMs must be a finite number')
  return Math.floor(now / SLOT_MS) * SLOT_MS + SLOT_MS
}

/**
 * True while `nowMs ∈ [entryMs - prewindowMs, entryMs)`.
 * `prewindowMs` defaults to 58 minutes; the provider passes its configurable
 * pre-window length as the third argument.
 */
export function inPrewindow(nowMs, entryMs, prewindowMs = PREWINDOW_MS) {
  const now = Number(nowMs)
  const pw = prewindowMs === undefined || prewindowMs === null ? PREWINDOW_MS : Number(prewindowMs)
  if (!Number.isFinite(now) || !Number.isFinite(pw) || pw < 0) return false
  if (!isSlotBoundary(entryMs)) return false
  return now >= entryMs - pw && now < entryMs
}

/**
 * Direction implied by a signed model size. `|size| <= minAbsSize` is flat
 * (the default `minAbsSize = 0` makes an exact zero flat).
 */
export function directionFromSize(size, minAbsSize = 0) {
  const s = finite(size)
  if (s === null) return null
  const floor = finite(minAbsSize)
  const threshold = floor !== null && floor > 0 ? floor : 0
  if (s > threshold) return 'long'
  if (s < -threshold) return 'short'
  return 'flat'
}

/**
 * Conviction mapping. Any non-flat position clears D-01's default 0.24 entry
 * bar (the engine pins the primary-mode threshold to 0.24); a full 0.60 model
 * position maps to 1.0. A flat position maps to 0.
 */
export function convictionFromSize(size) {
  const s = finite(size)
  if (s === null || s === 0) return 0
  return Math.min(1, 0.25 + 0.75 * Math.min(1, Math.abs(s) / MAX_MODEL_SIZE))
}

/**
 * Map model relative size to a D-01 risk-budget discount:
 * `clamp(|size| / 0.60, 0.05, 1)`; flat (size 0 / non-finite) maps to 0.
 * The actual notional is still computed by the platform risk kernel, so the
 * model can never exceed account risk limits.
 */
export function modelRiskBias(size) {
  const s = finite(size)
  if (s === null || s === 0) return 0
  return clampNumber(Math.abs(s) / MAX_MODEL_SIZE, 0.05, 1)
}

function emptyValidation(entryMs = null, nowMs = null) {
  return {
    ok: false,
    errors: [],
    reason: null,
    late: true,
    expired: false,
    active: false,
    tradable: false,
    direction: null,
    conviction: 0,
    net: 0,
    size: 0,
    modelSize: null,
    modelNet: null,
    modelUp: null,
    modelDown: null,
    up: null,
    down: null,
    modelVersion: null,
    predictionId: null,
    entryMs,
    exitMs: entryMs !== null ? entryMs + HORIZON_MS : null,
    anchorMs: entryMs !== null ? entryMs - ANCHOR_LOOKBACK_MS : null,
    venue: null,
    symbol: null,
    madeAt: null,
    nowMs,
    threshold: null,
    strength: null,
    minAbsSize: 0,
    allowLate: false,
  }
}

/**
 * Validate a forecast response and derive the tradeable mapping.
 *
 * @param {object} forecast raw `yuanshi.forecast.v1` object from the service
 * @param {object} [opts]
 * @param {number} opts.nowMs verification clock
 * @param {'binance'|'okx'} [opts.venue] expected venue (mismatch → invalid)
 * @param {string} [opts.symbol] expected base (BTC/ETH/SOL/BNB)
 * @param {number} [opts.entryMs] expected entry (8h boundary)
 * @param {boolean} [opts.allowLate=false] manual/research path only. Automatic
 *   trading must keep this false: `made_at >= entry_ms` is then rejected.
 * @param {number} [opts.minAbsSize=0] |size| at or below this is treated as flat
 * @returns {{
 *   ok: boolean, errors: string[], reason: string|null, late: boolean,
 *   expired: boolean, active: boolean, tradable: boolean,
 *   direction: 'long'|'short'|'flat'|null, conviction: number, net: number,
 *   size: number, modelSize: number|null, modelNet: number|null,
 *   modelUp: number|null, modelDown: number|null, up: number|null,
 *   down: number|null, modelVersion: string|null, predictionId: string|null,
 *   entryMs: number|null, exitMs: number|null, anchorMs: number|null,
 *   venue: string|null, symbol: string|null, madeAt: number|null,
 *   nowMs: number|null, threshold: number|null, strength: number|null,
 *   minAbsSize: number, allowLate: boolean
 * }}
 *
 * A valid flat forecast (`direction:'flat'`, zero/small `size`) is a *valid*
 * signal: `ok:true`, and `tradable:true` while `entry <= now < entry + 8h` and
 * the forecast was made before entry. Flat means "target position = 0" and the
 * platform flattens on it. `tradable:false` is reserved for late / not yet
 * active / expired / malformed forecasts. `ok` only reflects schema/value
 * validity; `tradable` additionally reflects timing and `allowLate`.
 */
export function validateForecast(forecast, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const errors = []
  const push = message => { errors.push(message) }

  const expectedVenue = typeof o.venue === 'string' ? o.venue : null
  const expectedSymbol = typeof o.symbol === 'string' ? o.symbol : null
  const expectedEntry = finite(o.entryMs)
  if (o.entryMs !== undefined && o.entryMs !== null && expectedEntry === null) push('entryMs option must be a finite number')
  const allowLate = o.allowLate === true
  let minAbsSize = finite(o.minAbsSize)
  if (minAbsSize === null || minAbsSize < 0) {
    if (o.minAbsSize !== undefined && o.minAbsSize !== null) push('minAbsSize must be a finite number >= 0')
    minAbsSize = 0
  }
  const nowMs = finite(o.nowMs)
  if (nowMs === null) push('nowMs must be a finite number')

  if (!forecast || typeof forecast !== 'object' || Array.isArray(forecast)) {
    push('forecast must be an object')
    const base = emptyValidation(expectedEntry, nowMs)
    base.errors = errors
    base.reason = errors[0]
    base.allowLate = allowLate
    base.minAbsSize = minAbsSize
    return base
  }
  const f = forecast

  if (f.schema !== FORECAST_SCHEMA) push(`schema must be ${FORECAST_SCHEMA}`)

  // ---- identity / timing -------------------------------------------------
  const madeAt = finite(f.made_at)
  if (madeAt === null) push('made_at must be a finite number')

  const forecastEntry = finite(f.entry_ms)
  if (forecastEntry === null) {
    push('entry_ms must be a finite number')
  } else if (!isSlotBoundary(forecastEntry)) {
    push('entry_ms must be an 8h UTC boundary (00/08/16)')
  }
  if (expectedEntry !== null && forecastEntry !== null && forecastEntry !== expectedEntry) {
    push(`entry_ms ${forecastEntry} does not match expected ${expectedEntry}`)
  }
  // Prefer the expected entry (when sound) for timing; fall back to the
  // forecast's own value so a structurally wrong response still gets a reason.
  const timingEntry = expectedEntry !== null
    ? (forecastEntry !== null && forecastEntry !== expectedEntry ? expectedEntry : forecastEntry)
    : forecastEntry
  const entryOkForTiming = timingEntry !== null && Number.isFinite(timingEntry)

  const venue = typeof f.venue === 'string' ? f.venue : null
  if (!VENUES.includes(venue)) push('venue must be binance or okx')
  if (expectedVenue !== null && venue !== expectedVenue) push(`venue ${String(f.venue)} does not match expected ${expectedVenue}`)

  const symbol = typeof f.symbol === 'string' ? f.symbol : null
  if (!YUANXI_BASES.includes(symbol)) push(`symbol must be one of ${YUANXI_BASES.join('/')}`)
  if (expectedSymbol !== null && symbol !== expectedSymbol) push(`symbol ${String(f.symbol)} does not match expected ${expectedSymbol}`)

  // Optional consistency checks for the other two timestamps.
  const exitRaw = finite(f.exit_ms)
  if (f.exit_ms !== undefined && f.exit_ms !== null) {
    if (exitRaw === null) push('exit_ms must be a finite number when present')
    else if (entryOkForTiming && exitRaw !== timingEntry + HORIZON_MS) push('exit_ms must equal entry_ms + 8h')
  }
  const anchorRaw = finite(f.anchor_ms)
  if (f.anchor_ms !== undefined && f.anchor_ms !== null) {
    if (anchorRaw === null) push('anchor_ms must be a finite number when present')
    else if (entryOkForTiming && anchorRaw !== timingEntry - ANCHOR_LOOKBACK_MS) push('anchor_ms must equal entry_ms - 2h')
  }

  const late = madeAt === null ? true : (entryOkForTiming ? madeAt >= timingEntry : true)
  const expired = entryOkForTiming && nowMs !== null ? nowMs >= timingEntry + HORIZON_MS : false
  const active = entryOkForTiming && nowMs !== null ? nowMs >= timingEntry && nowMs < timingEntry + HORIZON_MS : false

  // ---- model outputs -----------------------------------------------------
  const modelNet = finite(f.net)
  if (modelNet === null) push('net must be a finite number')

  const modelUp = finite(f.up)
  if (modelUp === null) push('up must be a finite number')
  else if (!(modelUp > 0 && modelUp <= MAX_FORECAST_RANGE)) push(`up must be > 0 and <= ${MAX_FORECAST_RANGE}`)

  const modelDown = finite(f.down)
  if (modelDown === null) push('down must be a finite number')
  else if (!(modelDown > 0 && modelDown <= MAX_FORECAST_RANGE)) push(`down must be > 0 and <= ${MAX_FORECAST_RANGE}`)

  const modelSize = finite(f.size)
  if (modelSize === null) push('size must be a finite number')
  else if (Math.abs(modelSize) > MAX_MODEL_SIZE + 1e-9) push(`size must be within [-${MAX_MODEL_SIZE}, ${MAX_MODEL_SIZE}]`)

  const declared = typeof f.direction === 'string' ? f.direction : null
  if (!DIRECTIONS.includes(declared)) push('direction must be long, short or flat')

  // direction must agree with sign(size). A declared long/short whose size
  // magnitude is at or below `minAbsSize` is downgraded to flat (a valid
  // "target = 0" signal); a declared flat with a material size, or a declared
  // long/short with the wrong sign (including size 0), is inconsistent.
  let effective = null
  if (modelSize !== null && DIRECTIONS.includes(declared)) {
    const bySize = directionFromSize(modelSize, minAbsSize)
    if (declared === 'flat') {
      if (bySize !== 'flat') push(`direction flat conflicts with size ${modelSize} (|size| > minAbsSize ${minAbsSize})`)
      else effective = 'flat'
    } else {
      const sameSign = (declared === 'long' && modelSize > 0) || (declared === 'short' && modelSize < 0)
      if (!sameSign) push(`direction ${declared} conflicts with sign(size ${modelSize})`)
      else effective = bySize === 'flat' ? 'flat' : declared
    }
  }

  const ok = errors.length === 0
  const usableDirection = ok ? effective : null
  const usableSize = usableDirection === null
    ? 0
    : usableDirection === 'flat'
      ? 0
      : (modelSize !== null && Math.sign(modelSize) === (usableDirection === 'long' ? 1 : -1) ? modelSize : 0)
  const conviction = usableDirection === 'long' || usableDirection === 'short'
    ? convictionFromSize(usableSize)
    : 0
  const net = usableDirection === 'long' ? conviction : usableDirection === 'short' ? -conviction : 0

  let reason = null
  if (!ok) reason = errors[0]
  else if (expired) reason = 'expired'
  else if (nowMs === null) reason = 'nowMs must be a finite number'
  else if (!active) reason = 'not_active' // now < entry_ms: not tradeable yet
  else if (late && !allowLate) reason = 'late'
  const tradable = ok && reason === null

  const result = {
    ok,
    errors,
    reason,
    late,
    expired,
    active,
    tradable,
    direction: usableDirection,
    conviction,
    net,
    size: usableSize,
    modelSize,
    modelNet,
    modelUp,
    modelDown,
    up: modelUp,
    down: modelDown,
    modelVersion: typeof f.model_version === 'string' ? f.model_version : null,
    predictionId: typeof f.prediction_id === 'string' ? f.prediction_id : null,
    entryMs: entryOkForTiming ? timingEntry : null,
    exitMs: entryOkForTiming ? timingEntry + HORIZON_MS : null,
    anchorMs: entryOkForTiming ? timingEntry - ANCHOR_LOOKBACK_MS : null,
    venue,
    symbol,
    madeAt,
    nowMs,
    threshold: finite(f.threshold),
    strength: finite(f.strength),
    minAbsSize,
    allowLate,
  }
  return result
}

/**
 * Turn a validated forecast into the signal shape consumed by the engine /
 * provider. Preserves the raw model values (`modelSize`, `modelNet`,
 * `modelUp`, `modelDown`) for audit, and exposes `net = sign * conviction` as
 * the signed trade strength. Also carries `up`/`down` so the mapped signal can
 * be passed to `modelPlan` directly.
 *
 * On any validation error all trade fields are neutral (`direction:null`,
 * `size:0`, `conviction:0`, `net:0`) and `tradable:false` — callers must look
 * at `tradable` / `ok`, never fall back to a default direction.
 */
export function forecastToSignal(forecast, opts = {}) {
  const checked = validateForecast(forecast, opts)
  return {
    ok: checked.ok,
    tradable: checked.tradable,
    reason: checked.reason,
    errors: checked.errors,
    late: checked.late,
    expired: checked.expired,
    active: checked.active,
    direction: checked.direction,
    conviction: checked.conviction,
    net: checked.net,
    size: checked.size,
    modelSize: checked.modelSize,
    modelNet: checked.modelNet,
    modelUp: checked.modelUp,
    modelDown: checked.modelDown,
    up: checked.up,
    down: checked.down,
    modelVersion: checked.modelVersion,
    predictionId: checked.predictionId,
    entryMs: checked.entryMs,
    exitMs: checked.exitMs,
    anchorMs: checked.anchorMs,
    venue: checked.venue,
    symbol: checked.symbol,
    madeAt: checked.madeAt,
    threshold: checked.threshold,
    strength: checked.strength,
    minAbsSize: checked.minAbsSize,
    allowLate: checked.allowLate,
  }
}

/**
 * Build stop / target geometry from the model's predicted adverse and
 * favourable moves (`down` / `up`), clamped to sane risk/reward bands.
 *
 *   long : risk = clamp(down, minRisk, maxRisk), reward = clamp(up, minReward, maxReward)
 *          stop = p*(1-risk), target1 = p*(1+0.75*reward), target2 = p*(1+reward)
 *   short: risk = clamp(up, minRisk, maxRisk), reward = clamp(down, minReward, maxReward)
 *          stop = p*(1+risk), target1 = p*(1-0.75*reward), target2 = p*(1-reward)
 *
 * Returns `null` for flat / malformed input or if rounding would break the
 * geometry (stop on the wrong side of entry, targets not strictly ordered).
 * Prices are rounded to 8 decimals (falling back to 7 then 6 only when needed
 * to keep geometry legal); `stopDistancePct` is a fraction (0.004 = 0.4%), and
 * `riskReward` is `|target2-entry| / stopDistance`.
 *
 * `unitsPer10k` = units for a $10,000 notional; `unitsPerRisk` = units for a
 * $10,000 loss budget at the stop (`10000 / stopDistance`). These mirror the
 * risk-budget semantics of `strategies.planFor` without its percentage units.
 *
 * @param {object} forecast raw forecast or a `forecastToSignal` result
 * @param {number} price current mark / entry price
 * @param {{minRisk?:number,maxRisk?:number,minReward?:number,maxReward?:number}} [opts]
 */
export function modelPlan(forecast, price, opts = {}) {
  if (!forecast || typeof forecast !== 'object') return null
  const direction = forecast.direction
  if (direction !== 'long' && direction !== 'short') return null
  const rawPrice = finite(price)
  if (rawPrice === null || rawPrice <= 0) return null
  const up = finite(forecast.up) ?? finite(forecast.modelUp)
  const down = finite(forecast.down) ?? finite(forecast.modelDown)
  if (up === null || down === null || !(up > 0) || !(down > 0)) return null

  const o = opts && typeof opts === 'object' ? opts : {}
  const positive = (value, fallback) => {
    const n = finite(value)
    return n !== null && n > 0 ? n : fallback
  }
  const minRisk = positive(o.minRisk, 0.002)
  const maxRisk = Math.max(minRisk, positive(o.maxRisk, 0.2))
  const minReward = positive(o.minReward, 0.002)
  const maxReward = Math.max(minReward, positive(o.maxReward, 0.3))

  const riskRaw = direction === 'long' ? down : up
  const rewardRaw = direction === 'long' ? up : down
  const risk = clampNumber(riskRaw, minRisk, maxRisk)
  const reward = clampNumber(rewardRaw, minReward, maxReward)
  if (!(risk > 0) || !(reward > 0)) return null

  const sign = direction === 'long' ? 1 : -1
  for (const digits of [8, 7, 6]) {
    const entry = roundTo(rawPrice, digits)
    const stop = roundTo(rawPrice * (1 - sign * risk), digits)
    const target1 = roundTo(rawPrice * (1 + sign * reward * 0.75), digits)
    const target2 = roundTo(rawPrice * (1 + sign * reward), digits)
    if (entry === null || stop === null || target1 === null || target2 === null) continue
    const legal = sign === 1
      ? stop < entry && entry < target1 && target1 < target2
      : stop > entry && entry > target1 && target1 > target2 && target2 > 0
    if (!legal) continue
    const stopDistance = roundTo(Math.abs(entry - stop), digits)
    if (stopDistance === null || !(stopDistance > 0)) continue
    return {
      direction,
      entry,
      stop,
      target1,
      target2,
      stopDistance,
      stopDistancePct: roundTo(stopDistance / entry, 8),
      riskReward: roundTo(Math.abs(target2 - entry) / stopDistance, 6),
      unitsPer10k: roundTo(10_000 / entry, 8),
      unitsPerRisk: roundTo(10_000 / stopDistance, 8),
      risk: roundTo(risk, 8),
      reward: roundTo(reward, 8),
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Outcome labels — identical to Project-YUANSHI/perps/features.py::labels
// ---------------------------------------------------------------------------
//
//   entry  = i + 2, exit = entry + 8  (entry / exit are bar OPEN timestamps)
//   move   = open[exit] / open[entry] - 1
//   stamp  = rint(fundingTime / HOUR) * HOUR
//   paid   = sum(rate * open[stamp] for stamp in (entry, exit]) / open[entry]
//   net    = move - paid
//   up     = max(high[entry .. exit-1]) / open[entry] - 1
//   down   = 1 - min(low[entry .. exit-1]) / open[entry]
//
// Funding events are aligned to the nearest UTC hour before the (entry, exit]
// test; an event aligned exactly at entry is excluded, one aligned at exit is
// included. Duplicate funding rows that align to the same hour are all summed,
// exactly like `np.add.at(amounts, match[valid], ...)`.

const OUTCOME_ERROR = (code, error) => ({ ok: false, code, error })

function validBar(row) {
  if (!Array.isArray(row) || row.length < 5) return null
  const ts = row[0]
  const open = row[1]
  const high = row[2]
  const low = row[3]
  const close = row[4]
  if (!Number.isInteger(ts)) return null
  for (const value of [open, high, low, close]) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  }
  if (high < Math.max(open, close, low)) return null
  if (low > Math.min(open, high, close)) return null
  return { ts, open, high, low, close }
}

/**
 * Compute the YUANSHI outcome label for one fixed 8h holding interval.
 *
 * Pure: no clock, no I/O, inputs are never mutated.
 *
 * @param {object} input
 * @param {Array<Array<number>>} input.bars hourly bars `[ts, open, high, low, close, ...]`
 *   in any order (sorted internally). Must contain every hourly bar with
 *   `ts ∈ [entryMs, exitMs]` (9 bars); the bar at `exitMs` is only used for its
 *   open. Bars after `exitMs` are ignored (never read), as are bars before
 *   `entryMs` except that they are ignored too.
 * @param {Array<Array<number>>} input.funding funding events `[fundingTime, rate]`
 *   in any order. At least one event must align into `(entryMs, exitMs]`.
 * @param {number} input.entryMs bar-open timestamp of the entry hour
 * @param {number} input.exitMs bar-open timestamp of the exit hour (must be entryMs + 8h)
 * @param {number} [input.nowMs] verification clock. If given it must be
 *   `>= exitMs + 1h` (exit bar closed) or `{ok:false, code:'NOT_MATURED'}` is
 *   returned; `label_ready_at` is then `nowMs` (floored to a whole ms). If
 *   omitted, readiness is `exitMs + 1h`.
 * @returns {{ok:true,net:number,up:number,down:number,entry_price:number,
 *   exit_price:number,high:number,low:number,funding_paid:number,
 *   label_ready_at:number}|{ok:false,code:string,error:string}}
 */
export function computeOutcome({ bars, funding, entryMs, exitMs, nowMs } = {}) {
  if (!Number.isInteger(entryMs) || !Number.isInteger(exitMs)) {
    return OUTCOME_ERROR('BAD_INPUT', 'entryMs and exitMs must be integer millisecond timestamps')
  }
  if (entryMs % HOUR_MS !== 0 || exitMs % HOUR_MS !== 0) {
    return OUTCOME_ERROR('BAD_INPUT', 'entryMs and exitMs must be hour-aligned bar-open timestamps')
  }
  if (exitMs - entryMs !== HORIZON_MS) {
    return OUTCOME_ERROR('BAD_INPUT', `exitMs must equal entryMs + 8h (got ${(exitMs - entryMs) / HOUR_MS}h)`)
  }

  // Maturity: the exit bar opens at exitMs and closes at exitMs + 1h. The
  // open is only a *confirmed* bar open once that hour has closed.
  let readyAt = exitMs + HOUR_MS
  if (nowMs !== undefined && nowMs !== null) {
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
      return OUTCOME_ERROR('BAD_INPUT', 'nowMs must be a finite number when provided')
    }
    if (nowMs < exitMs + HOUR_MS) {
      return OUTCOME_ERROR('NOT_MATURED', `not_matured: exit bar closes at ${new Date(exitMs + HOUR_MS).toISOString()}`)
    }
    readyAt = Math.max(exitMs + HOUR_MS, Math.floor(nowMs))
  }

  if (!Array.isArray(bars) || bars.length === 0) return OUTCOME_ERROR('MISSING_BARS', 'bars must be a non-empty array')
  if (!Array.isArray(funding)) return OUTCOME_ERROR('MISSING_FUNDING', 'funding must be an array of [fundingTime, rate]')

  // Parse and index bars by timestamp. We only ever read ts in [entryMs, exitMs].
  const byTs = new Map()
  for (const row of bars) {
    if (!Array.isArray(row) || row.length < 5) continue
    const ts = row[0]
    if (!Number.isInteger(ts)) continue
    if (ts < entryMs || ts > exitMs) continue
    const parsed = validBar(row)
    if (!parsed) {
      return OUTCOME_ERROR('BAD_BAR', `bad OHLC bar at ts=${ts} (finite positive OHLC, high >= max(o,c,l), low <= min(o,h,c) required)`)
    }
    if (byTs.has(ts)) return OUTCOME_ERROR('BAD_BAR', `duplicate bar at ts=${ts}`)
    byTs.set(ts, parsed)
  }
  // Every hourly bar from entry through exit (inclusive) must be present:
  // high/low cover [entry, exit), and the exit bar supplies its open.
  for (let ts = entryMs; ts <= exitMs; ts += HOUR_MS) {
    if (!byTs.has(ts)) {
      return OUTCOME_ERROR('MISSING_BAR', `missing bar for ts=${ts} (${new Date(ts).toISOString()})`)
    }
  }
  const entryBar = byTs.get(entryMs)
  const exitBar = byTs.get(exitMs)
  const entryPrice = entryBar.open
  const exitPrice = exitBar.open
  let high = -Infinity
  let low = Infinity
  for (let ts = entryMs; ts < exitMs; ts += HOUR_MS) {
    const bar = byTs.get(ts)
    if (bar.high > high) high = bar.high
    if (bar.low < low) low = bar.low
  }
  if (!(high > 0) || !(low > 0) || !Number.isFinite(entryPrice) || !Number.isFinite(exitPrice)) {
    return OUTCOME_ERROR('BAD_BAR', 'non-finite entry/exit/high/low')
  }

  // Funding: align each raw fundingTime to the nearest hour, keep aligned
  // timestamps in (entryMs, exitMs], and mark the position at that hour's open.
  let fundingPaid = 0
  let applied = 0
  for (const event of funding) {
    if (!Array.isArray(event) || event.length < 2) {
      return OUTCOME_ERROR('BAD_FUNDING', 'each funding row must be [fundingTime, rate]')
    }
    const ft = event[0]
    const rate = event[1]
    if (!Number.isInteger(ft) || typeof rate !== 'number' || !Number.isFinite(rate)) {
      return OUTCOME_ERROR('BAD_FUNDING', `bad funding row [${String(ft)}, ${String(rate)}]`)
    }
    const aligned = Math.round(ft / HOUR_MS) * HOUR_MS
    if (!(aligned > entryMs && aligned <= exitMs)) continue
    const anchorBar = byTs.get(aligned)
    if (!anchorBar) {
      return OUTCOME_ERROR('FUNDING_ALIGN', `funding at ${new Date(ft).toISOString()} aligns to ${new Date(aligned).toISOString()} with no bar open`)
    }
    fundingPaid += rate * anchorBar.open / entryPrice
    applied += 1
  }
  if (applied === 0) {
    return OUTCOME_ERROR('MISSING_FUNDING', 'no funding event aligns into (entry_ms, exit_ms]; refusing to label funding as zero')
  }

  const move = exitPrice / entryPrice - 1
  const net = move - fundingPaid
  const up = high / entryPrice - 1
  const down = 1 - low / entryPrice
  if (![net, up, down, fundingPaid].every(Number.isFinite)) {
    return OUTCOME_ERROR('BAD_LABEL', 'label produced a non-finite value')
  }
  return {
    ok: true,
    net,
    up,
    down,
    entry_price: entryPrice,
    exit_price: exitPrice,
    high,
    low,
    funding_paid: fundingPaid,
    label_ready_at: readyAt,
  }
}

/** Alias requested by some callers: same pure function as `computeOutcome`. */
export const outcomeFromBars = computeOutcome

export default {
  HOUR_MS,
  HORIZON_MS,
  SLOT_MS,
  PREWINDOW_MS,
  SETTLE_DELAY_MS,
  YUANXI_BASES,
  OBSERVATION_SCHEMA,
  FORECAST_SCHEMA,
  nextEntryMs,
  activeEntryMs,
  inPrewindow,
  isSlotBoundary,
  validateForecast,
  forecastToSignal,
  modelPlan,
  modelRiskBias,
  computeOutcome,
  outcomeFromBars,
}
