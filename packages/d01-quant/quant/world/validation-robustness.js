/**
 * Robustness / multiple-comparison toolkit for the classic-strategy validation
 * protocol (`forward-5m-basket-4h-v3`).
 *
 * Why this file exists
 * --------------------
 * The v3 gate (`candidate-evaluation.js`) judges one 4h forward window on a
 * six-symbol basket at a single cost assumption (2 bp slippage, stressed at
 * 4 bp). Pass/fail on one window with 9 trades is weak evidence: it says
 * nothing about whether the improvement repeats in neighbouring windows,
 * survives other slippage assumptions, or is concentrated in one regime or
 * symbol. This module supplies the pure pieces used by
 * `scripts/audit-classic-robustness.mjs` to ask those questions and to correct
 * for the fact that we asked many of them.
 *
 * Design constraints
 * ------------------
 *  - No I/O, no network, no clock. Every function is deterministic.
 *  - Statistical helpers operate on plain arrays so they are unit-testable
 *    without bars, state or a running engine.
 *  - Network / state / replay live only in the audit script. This module has
 *    no dependency on `runPaper`, `bars.js` or the candidate store.
 *
 * Reading the numbers
 * -------------------
 *  - A "window" is one 4h forward replay of the frozen six-symbol basket with a
 *    fresh 150-bar warmup and its own in-memory paper book. Adjacent windows
 *    share no forward bars; their warmups overlap by design.
 *  - `signPermutationPValue` is an exact sign-flip randomisation test for a
 *    paired mean difference. Under H0 the sign of each paired difference is
 *    exchangeable (symmetric distribution). It is one-sided ("greater") by
 *    default because the gate asks "is the challenger better", not "different".
 *  - `signTestPValue` ignores magnitudes and only counts wins/losses.
 *  - `bhAdjust` is Benjamini-Hochberg step-up FDR; `bonferroniAdjust` is
 *    family-wise error control. Both return adjusted values in input order.
 *  - These tests assume windows are independent. They are not strictly so
 *    (same symbols, overlapping warmups, shared market regime). Treat p-values
 *    as indicative, never as proof of a durable edge.
 */

export const ROBUSTNESS_DEFAULTS = Object.freeze({
  barMs: 5 * 60 * 1000,
  warmup: 150,
  forwardBars: 48,
  windows: 12,
  minTrades: 5,
  takerBps: 4,
  baseSlippageBps: 2,
  stressMultiple: 2,
  seed: 20261219,
})

/**
 * Slippage grid. `slippageBps` is the "normal" replay cost; the gate's stressed
 * leg is replayed at `stressSlippageBps` (= 2x normal, same 2x rule the v3 gate
 * applies to its 2 bp baseline). 0 bp has no stress leg of its own, so the
 * stressed comparison collapses to the normal one.
 */
export const SLIPPAGE_SCENARIOS = Object.freeze([
  Object.freeze({ id: 'slip0', label: '0 bp (0x, no slippage)', slippageBps: 0, stressSlippageBps: 0, multiple: 0 }),
  Object.freeze({ id: 'slip1', label: '1 bp (0.5x)', slippageBps: 1, stressSlippageBps: 2, multiple: 0.5 }),
  Object.freeze({ id: 'slip2', label: '2 bp (1x, original normal)', slippageBps: 2, stressSlippageBps: 4, multiple: 1 }),
  Object.freeze({ id: 'slip4', label: '4 bp (2x, original stress)', slippageBps: 4, stressSlippageBps: 8, multiple: 2 }),
  Object.freeze({ id: 'slip6', label: '6 bp (3x)', slippageBps: 6, stressSlippageBps: 12, multiple: 3 }),
])

/** Every distinct slippage value the replay must evaluate for the grid above. */
export function requiredSlippageLevels(scenarios = SLIPPAGE_SCENARIOS) {
  const levels = new Set()
  for (const scenario of scenarios ?? []) {
    for (const value of [scenario?.slippageBps, scenario?.stressSlippageBps]) {
      const n = Number(value)
      if (Number.isFinite(n) && n >= 0) levels.add(n)
    }
  }
  return [...levels].sort((a, b) => a - b)
}

function round(value, digits = 2) {
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return Number(n.toFixed(digits))
}

function finiteNumbers(values) {
  return (Array.isArray(values) ? values : []).map(Number).filter(Number.isFinite)
}

function sum(values) {
  let total = 0
  for (const value of values) total += value
  return total
}

function mean(values) {
  return values.length ? sum(values) / values.length : null
}

function median(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function sampleStdDev(values) {
  if (values.length < 2) return 0
  const avg = mean(values)
  return Math.sqrt(values.reduce((acc, value) => acc + (value - avg) ** 2, 0) / (values.length - 1))
}

/**
 * Build the contiguous, non-overlapping 4h window grid immediately BEFORE the
 * validation window (`anchor` = the first forward bar of the v3 window).
 *
 * Window i covers [first_i, first_i + forwardBars) forward bars and needs
 * `warmup` bars before `first_i`. Since the windows are adjacent, one fetched
 * series of `warmup + count * forwardBars` bars covers all of them:
 *
 *   dataFrom = anchor - count * forwardBars * barMs - warmup * barMs
 *   dataTo   = anchor (exclusive)
 *
 * The last window ends exactly where the validation window starts, so no
 * forward bar of the validation window is reused here (the validation window
 * is replayed separately by the audit script).
 */
export function buildWindowGrid({
  anchor,
  count = ROBUSTNESS_DEFAULTS.windows,
  warmup = ROBUSTNESS_DEFAULTS.warmup,
  forwardBars = ROBUSTNESS_DEFAULTS.forwardBars,
  barMs = ROBUSTNESS_DEFAULTS.barMs,
} = {}) {
  const anchorMs = Number(anchor)
  const n = Math.max(1, Math.floor(Number(count) || 0))
  const warmupBars = Math.max(0, Math.floor(Number(warmup) || 0))
  const forward = Math.max(1, Math.floor(Number(forwardBars) || 0))
  const step = Number(barMs)
  if (!Number.isFinite(anchorMs) || !Number.isFinite(step) || step <= 0) throw new Error('buildWindowGrid needs a finite anchor and barMs')
  if (anchorMs % step !== 0) throw new Error('buildWindowGrid anchor must be aligned to barMs')
  const span = forward * step
  const warmupSpan = warmupBars * step
  const windows = []
  for (let index = 0; index < n; index += 1) {
    const first = anchorMs - (n - index) * span
    const end = first + span
    windows.push({
      index,
      id: `w${String(index + 1).padStart(2, '0')}`,
      from: first - warmupSpan, // inclusive, start of warmup
      first, // inclusive, start of the forward (outcome) period
      end, // exclusive, end of the forward period
    })
  }
  const dataFrom = windows[0].from
  const dataTo = windows[windows.length - 1].end
  return {
    anchor: anchorMs,
    anchorIso: new Date(anchorMs).toISOString(),
    count: n,
    warmup: warmupBars,
    forwardBars: forward,
    barMs: step,
    dataFrom,
    dataFromIso: new Date(dataFrom).toISOString(),
    dataTo,
    dataToIso: new Date(dataTo).toISOString(),
    barsNeeded: warmupBars + n * forward,
    windows,
  }
}

/**
 * Structural check for one window's bars. Mirrors what `evaluateCandidate`
 * requires before it will replay: exactly `expectedBars` contiguous bars, and
 * one consistent venue per symbol. Pure: returns a report instead of throwing.
 */
export function validateWindowRows(rows, { from, expectedBars, barMs = ROBUSTNESS_DEFAULTS.barMs, allowedSources = ['binance-perp', 'okx-swap'] } = {}) {
  const list = Array.isArray(rows) ? rows : []
  const expected = Number(expectedBars)
  const sources = [...new Set(list.map(row => row?.[6]?.source).filter(Boolean))]
  const contiguous = list.every((row, i) => Number.isFinite(row?.[0]) && row[0] === Number(from) + i * Number(barMs))
  const lengthOk = list.length === expected
  const sourceOk = sources.length === 1 && sources.every(source => allowedSources.includes(source))
  return { ok: lengthOk && contiguous && sourceOk, length: list.length, expected, contiguous, sources, lengthOk, sourceOk }
}

/**
 * The v3 gate, as a pure Boolean expression. Inputs are basket aggregates:
 * `challenger`/`parent` = {net, trades, drawdownPct}; `stressed` =
 * {challengerNet, parentNet}. The stress leg is the parent/challenger replay at
 * 2x the normal slippage of this scenario.
 *
 * trades >= minTrades AND net > parent AND stressed net > parent stressed AND
 * drawdown <= parent drawdown. No absolute-profit requirement, same as v3.
 */
export function gateWindow({ challenger, parent, stressed, minTrades = ROBUSTNESS_DEFAULTS.minTrades } = {}) {
  const tradesOk = Number(challenger?.trades) >= Number(minTrades)
  const netBetter = Number(challenger?.net) > Number(parent?.net) + 1e-9
  const stressBetter = Number(stressed?.challengerNet) > Number(stressed?.parentNet) + 1e-9
  const drawdownOk = Number(challenger?.drawdownPct) <= Number(parent?.drawdownPct) + 1e-9
  return { tradesOk, netBetter, stressBetter, drawdownOk, passed: tradesOk && netBetter && stressBetter && drawdownOk }
}

function gateOf(record, minTrades) {
  if (record?.gate && typeof record.gate.passed === 'boolean') return record.gate
  return gateWindow({ challenger: record?.challenger, parent: record?.parent, stressed: record?.stressed, minTrades })
}

/**
 * Aggregate a list of window records (one slippage scenario, one stratum, …).
 * Each record must carry `challenger`, `parent` and `stressed` aggregates as
 * produced by the audit script (or the same shape). `gate` is recomputed from
 * the aggregates unless the record already has one, so a summary can never
 * disagree with the gate it reports.
 *
 * Returns rates as fractions in [0, 1]; the report formats them as percentages.
 */
export function summarizeWindows(records = [], { minTrades = ROBUSTNESS_DEFAULTS.minTrades } = {}) {
  const rows = (Array.isArray(records) ? records : []).filter(Boolean)
  const n = rows.length
  const diffs = rows.map(row => round(Number(row.challenger?.net) - Number(row.parent?.net), 2))
  const gates = rows.map(row => gateOf(row, minTrades))
  const wins = diffs.filter(diff => diff > 0).length
  const losses = diffs.filter(diff => diff < 0).length
  const ties = diffs.filter(diff => diff === 0).length
  const passCount = gates.filter(gate => gate.passed).length
  const stressWins = gates.filter(gate => gate.stressBetter).length
  const drawdownOkCount = gates.filter(gate => gate.drawdownOk).length
  const tradesOkCount = gates.filter(gate => gate.tradesOk).length
  const meanDiff = mean(diffs)
  const medianDiff = median(diffs)
  return {
    n,
    diffs,
    wins,
    losses,
    ties,
    winRate: n ? round(wins / n, 4) : null,
    passCount,
    passRate: n ? round(passCount / n, 4) : null,
    failCount: n - passCount,
    stressWinCount: stressWins,
    stressWinRate: n ? round(stressWins / n, 4) : null,
    drawdownOkCount,
    drawdownOkRate: n ? round(drawdownOkCount / n, 4) : null,
    tradesOkCount,
    tradesOkRate: n ? round(tradesOkCount / n, 4) : null,
    totalNetDiff: round(sum(diffs), 2),
    meanNetDiff: round(meanDiff, 2),
    medianNetDiff: round(medianDiff, 2),
    stdDevNetDiff: round(sampleStdDev(diffs), 2),
    minNetDiff: n ? round(Math.min(...diffs), 2) : null,
    maxNetDiff: n ? round(Math.max(...diffs), 2) : null,
    meanChallengerNet: n ? round(mean(rows.map(row => Number(row.challenger?.net))), 2) : null,
    meanParentNet: n ? round(mean(rows.map(row => Number(row.parent?.net))), 2) : null,
    totalChallengerNet: n ? round(sum(rows.map(row => Number(row.challenger?.net))), 2) : null,
    totalParentNet: n ? round(sum(rows.map(row => Number(row.parent?.net))), 2) : null,
    meanChallengerTrades: n ? round(mean(rows.map(row => Number(row.challenger?.trades))), 2) : null,
    meanParentTrades: n ? round(mean(rows.map(row => Number(row.parent?.trades))), 2) : null,
    meanChallengerDrawdownPct: n ? round(mean(rows.map(row => Number(row.challenger?.drawdownPct))), 2) : null,
    meanParentDrawdownPct: n ? round(mean(rows.map(row => Number(row.parent?.drawdownPct))), 2) : null,
  }
}

// ---- statistics -------------------------------------------------------------

/** Deterministic 32-bit PRNG (mulberry32) so bootstrap/Monte-Carlo p-values reproduce. */
function rngFromSeed(seed) {
  let state = (Number(seed) >>> 0) || 1
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function isExtreme(candidateSum, observed, alternative, tolerance = 1e-9) {
  if (alternative === 'less') return candidateSum <= observed + tolerance
  if (alternative === 'two-sided') return Math.abs(candidateSum) >= Math.abs(observed) - tolerance
  return candidateSum >= observed - tolerance
}

/**
 * Exact sign-flip randomisation test for a paired mean difference.
 *
 * H0: each paired difference is symmetric around zero (no challenger edge).
 * For n <= maxExact (default 18) all 2^n sign assignments are enumerated and
 * p = fraction of assignments whose sum is at least the observed sum
 * ("greater"). For larger n a deterministic Monte-Carlo estimate with the
 * +1 correction is returned instead.
 *
 * @param {number[]} diffs paired differences (challenger - parent)
 * @param {{alternative?: 'greater'|'less'|'two-sided', maxExact?: number, iterations?: number, seed?: number}} [options]
 */
export function signPermutationPValue(diffs, { alternative = 'greater', maxExact = 18, iterations = 20000, seed = ROBUSTNESS_DEFAULTS.seed } = {}) {
  const values = finiteNumbers(diffs)
  const n = values.length
  const observed = sum(values)
  if (n === 0) return { p: 1, n: 0, method: 'none', alternative, observed: 0 }
  if (n <= maxExact) {
    const total = 2 ** n
    let extreme = 0
    for (let mask = 0; mask < total; mask += 1) {
      let candidateSum = 0
      for (let i = 0; i < n; i += 1) candidateSum += (mask & (1 << i)) ? values[i] : -values[i]
      if (isExtreme(candidateSum, observed, alternative)) extreme += 1
    }
    return { p: extreme / total, n, method: 'exact', alternative, observed: round(observed, 6), extreme, total }
  }
  const random = rngFromSeed(seed)
  let extreme = 0
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let candidateSum = 0
    for (let i = 0; i < n; i += 1) candidateSum += random() < 0.5 ? -values[i] : values[i]
    if (isExtreme(candidateSum, observed, alternative)) extreme += 1
  }
  return { p: (extreme + 1) / (iterations + 1), n, method: 'monte-carlo', alternative, observed: round(observed, 6), extreme, iterations, seed }
}

/**
 * Exact binomial sign test (ties must already be removed by the caller).
 * `wins` = windows where challenger net > parent net; `losses` = the rest.
 * Default alternative "greater" tests H1: P(win) > 0.5.
 */
export function signTestPValue(wins, losses, { alternative = 'greater' } = {}) {
  const w = Math.max(0, Math.floor(Number(wins) || 0))
  const l = Math.max(0, Math.floor(Number(losses) || 0))
  const n = w + l
  if (!n) return { p: 1, n: 0, wins: w, losses: l, alternative, method: 'exact-binomial' }
  const denominator = 2 ** n
  const pmf = new Array(n + 1)
  let choose = 1
  for (let k = 0; k <= n; k += 1) {
    pmf[k] = choose / denominator
    choose = (choose * (n - k)) / (k + 1)
  }
  let p
  if (alternative === 'less') p = sum(pmf.slice(0, w + 1))
  else if (alternative === 'two-sided') {
    const threshold = pmf[w] + 1e-12
    p = sum(pmf.filter(prob => prob <= threshold))
  } else p = sum(pmf.slice(w))
  return { p: Math.min(1, p), n, wins: w, losses: l, alternative, method: 'exact-binomial' }
}

/**
 * Percentile bootstrap confidence interval for the mean of paired differences.
 * Resamples windows with replacement; deterministic given `seed`. With n = 12
 * windows the interval is necessarily wide — that is the point of reporting it.
 */
export function bootstrapMeanCI(diffs, { confidence = 0.95, iterations = 10000, seed = ROBUSTNESS_DEFAULTS.seed } = {}) {
  const values = finiteNumbers(diffs)
  const n = values.length
  if (!n) return { mean: null, lo: null, hi: null, confidence, iterations: 0, n: 0, method: 'percentile-paired-bootstrap' }
  const observedMean = mean(values)
  const random = rngFromSeed(seed)
  const means = new Array(iterations)
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let total = 0
    for (let i = 0; i < n; i += 1) total += values[Math.min(n - 1, Math.floor(random() * n))]
    means[iteration] = total / n
  }
  means.sort((a, b) => a - b)
  const quantile = probability => {
    const position = probability * (means.length - 1)
    const lower = Math.floor(position)
    const upper = Math.ceil(position)
    return means[lower] + (means[upper] - means[lower]) * (position - lower)
  }
  const tail = (1 - confidence) / 2
  return {
    mean: round(observedMean, 4),
    lo: round(quantile(tail), 4),
    hi: round(quantile(1 - tail), 4),
    confidence,
    iterations,
    n,
    seed,
    method: 'percentile-paired-bootstrap',
  }
}

function clampProbability(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 1
  return Math.max(0, Math.min(1, n))
}

/**
 * Benjamini-Hochberg step-up FDR adjustment. Returns q-values in input order:
 * q_(i) = min_{j >= i} m/j * p_(j), clamped to 1.
 */
export function bhAdjust(pValues = []) {
  const list = (Array.isArray(pValues) ? pValues : []).map(clampProbability)
  const m = list.length
  if (!m) return []
  const ordered = list.map((p, index) => ({ p, index })).sort((a, b) => a.p - b.p || a.index - b.index)
  const qValues = new Array(m)
  let running = 1
  for (let rank = m; rank >= 1; rank -= 1) {
    const entry = ordered[rank - 1]
    running = Math.min(running, (entry.p * m) / rank)
    qValues[entry.index] = Math.min(1, running)
  }
  return qValues
}

/** Bonferroni family-wise adjustment: min(1, p * m), in input order. */
export function bonferroniAdjust(pValues = []) {
  const list = (Array.isArray(pValues) ? pValues : []).map(clampProbability)
  const m = list.length
  return list.map(p => Math.min(1, p * m))
}

/**
 * Convenience wrapper: attach BH q-values and Bonferroni p-values to test rows.
 * Each test is `{id, label?, p, ...}`; returns new objects in input order with
 * `q` (BH) and `pBonferroni` added. Tests with a non-finite p are treated as 1.
 */
export function adjustTests(tests = []) {
  const rows = (Array.isArray(tests) ? tests : []).filter(Boolean).map(test => ({ ...test }))
  const pValues = rows.map(test => test.p)
  const qValues = bhAdjust(pValues)
  const bonferroni = bonferroniAdjust(pValues)
  return rows.map((test, index) => ({ ...test, q: round(qValues[index], 8), pBonferroni: round(bonferroni[index], 8) }))
}

// ---- window labelling helpers ----------------------------------------------

/**
 * Coarse ex-post trend label for the window, from the anchor market's forward
 * return. This describes what the market did during the window; it is NOT a
 * causal pre-trade regime filter. Threshold is declared up front (0.5%).
 */
export function windowTrendLabel(returnPct, { thresholdPct = 0.5 } = {}) {
  const value = Number(returnPct)
  if (!Number.isFinite(value)) return 'unknown'
  if (value > thresholdPct) return 'trendUp'
  if (value < -thresholdPct) return 'trendDown'
  return 'range'
}

/**
 * Modal entry regime. Accepts either an array of replay trades (`trade.regime`)
 * or a pre-counted `{regime: count}` object. Ties are broken by the canonical
 * regime order so the label is deterministic. With no trades, returns
 * `fallback` (default "unknown") instead of pretending the window was "range".
 */
export function modalRegime(tradesOrCounts, { fallback = 'unknown', order = ['trendUp', 'trendDown', 'range', 'squeeze', 'shock'] } = {}) {
  const counts = {}
  if (Array.isArray(tradesOrCounts)) {
    for (const trade of tradesOrCounts) {
      const key = trade?.regime ?? 'unknown'
      counts[key] = (counts[key] ?? 0) + 1
    }
  } else if (tradesOrCounts && typeof tradesOrCounts === 'object') {
    for (const [key, value] of Object.entries(tradesOrCounts)) {
      const n = Number(value)
      if (Number.isFinite(n) && n > 0) counts[key] = (counts[key] ?? 0) + n
    }
  }
  const entries = Object.entries(counts).sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1]
    const ai = order.indexOf(a[0]); const bi = order.indexOf(b[0])
    return (ai < 0 ? order.length : ai) - (bi < 0 ? order.length : bi) || a[0].localeCompare(b[0])
  })
  const total = sum(Object.values(counts))
  return {
    label: entries.length ? entries[0][0] : fallback,
    counts,
    total,
    topShare: entries.length ? round(entries[0][1] / total, 3) : 0,
  }
}

/**
 * Pre-promotion hard gate over a multi-window audit result (the shape written
 * by scripts/audit-classic-robustness.mjs). A single 4h/9-trade validation
 * window is NOT enough to call a candidate a stable edge; require:
 *   - at least minWindows pre-validation non-overlapping 4h windows;
 *   - mean paired net diff > 0 and v3 gate pass rate >= minPassRate;
 *   - one-sided exact sign-flip permutation p < alpha;
 *   - at least one BH q<alpha survivor in the master family (or the explicitly
 *     pre-registered primary family for small grids).
 * Failing any check → candidate may not become champion (stays rejected /
 * probation, never silent). This is the gate that the first champion did not
 * face; it is enforced for all future promotions.
 */
export function robustnessGate(result, { minWindows = 8, minPassRate = 0.5, alpha = 0.05 } = {}) {
  const p = result?.analysis?.primary ?? null
  const s = p?.summary ?? null
  const master = result?.analysis?.multipleComparisons?.master ?? null
  const reasons = []
  if (!s) return { passed: false, reasons: ['缺少多窗口审计主分析'], windows: null, meanNetDiff: null, passCount: null, passRate: null, permutationP: null, bh05: null, totalNetDiff: null, bootstrapCI: null, alpha, minPassRate, minWindows }
  if (!(Number(s.n) >= minWindows)) reasons.push(`验证前窗口 ${s.n} < ${minWindows}，样本不足`)
  if (!(Number(s.meanNetDiff) > 0)) reasons.push(`验证前窗口 challenger 均值差 ${s.meanNetDiff}U/窗口 不 > 0`)
  if (!(Number(s.passRate) >= minPassRate)) reasons.push(`v3 门控通过率 ${(Number(s.passRate) * 100).toFixed(1)}% < ${(minPassRate * 100).toFixed(0)}%（${s.passCount}/${s.n}）`)
  if (!(Number(p.permutation?.p) < alpha)) reasons.push(`单侧精确置换 p=${p.permutation?.p} 未 < ${alpha}`)
  if (!(Number(master?.bh05 ?? 0) > 0)) reasons.push(`多重比较 BH 校正后幸存 ${master?.bh05 ?? 0} 个（master m=${master?.m ?? '?'}）`)
  return {
    passed: reasons.length === 0,
    reasons,
    windows: s.n,
    meanNetDiff: s.meanNetDiff,
    totalNetDiff: s.totalNetDiff,
    wins: s.wins,
    losses: s.losses,
    passCount: s.passCount,
    passRate: s.passRate,
    permutationP: p.permutation?.p ?? null,
    bootstrapCI: p.bootstrapCI ?? null,
    bh05: master?.bh05 ?? null,
    masterM: master?.m ?? null,
    alpha,
    minPassRate,
    minWindows,
  }
}
