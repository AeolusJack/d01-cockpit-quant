#!/usr/bin/env node
/**
 * Classic strategy robustness audit — multi-window / multi-slippage / strata /
 * multiple-comparison correction for the v3 validation protocol.
 *
 * What it does
 * ------------
 *  1. Reads the pinned champion and its frozen parent from the D-01 state dir.
 *  2. Fetches (or reuses) six-symbol 5m bars for:
 *       - the `--windows` (default 12) contiguous non-overlapping 4h windows
 *         immediately BEFORE the validation window (each with 150 warmup bars),
 *       - the frozen v3 validation window itself, for exact reproduction.
 *  3. Replays parent & challenger with `runPaper` under 5 slippage assumptions
 *     (0 / 1 / 2 / 4 / 6 bp normal; stressed leg at 2x normal) and aggregates
 *     trades / net / max drawdown across the basket, exactly like v3.
 *  4. Applies the unchanged v3 gate to every window x slippage cell, groups
 *     windows by entry regime / BTC forward trend and by symbol, runs exact
 *     sign-flip permutation tests + sign tests + percentile bootstrap CIs on
 *     paired net differences, and corrects the resulting p-values with
 *     Benjamini-Hochberg FDR and Bonferroni.
 *  5. Writes a machine-readable result JSON and prints a compact summary.
 *
 * What it does NOT do
 * -------------------
 *  - It never writes config / candidates / paper state and never promotes or
 *    demotes anything. `perpBars` may fill its own read cache under the state
 *    dir, as any quant call does.
 *  - The 12 grid windows end where the validation window starts. They are
 *    BEFORE the holdout, so they are a backtest robustness check, not fresh
 *    out-of-sample evidence. No complete 4h window after promotion exists at
 *    snapshot time.
 *  - Windows share symbols, macro regime and overlapping warmups, so they are
 *    not independent samples. p-values are indicative, not proof.
 *
 * Usage (PowerShell)
 * ------------------
 *   $env:HTTPS_PROXY='http://127.0.0.1:7890'; $env:HTTP_PROXY=$env:HTTPS_PROXY
 *   node scripts/audit-classic-robustness.mjs
 *   node scripts/audit-classic-robustness.mjs --candidate cand_b38290e68a579193d6c5d013 --windows 12
 *   node scripts/audit-classic-robustness.mjs --bars docs/reports/data/classic-robustness-2026-12-19.bars.json \
 *        --out docs/reports/classic-robustness-2026-12-19.json      # offline re-analysis (no network)
 *
 * Flags: --candidate <id> --windows <n> --anchor <iso> --bars <file>
 *        --refresh-bars --out <file>
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { perpBars } from '../packages/d01-quant/quant/bars.js'
import { runPaper } from '../packages/d01-quant/quant/paper-run.js'
import { stateDir } from '../packages/d01-quant/quant/paths.js'
import { evaluateCandidate, evaluationPolicy, evaluationWindow } from '../packages/d01-quant/quant/world/candidate-evaluation.js'
import {
  ROBUSTNESS_DEFAULTS,
  SLIPPAGE_SCENARIOS,
  adjustTests,
  bootstrapMeanCI,
  buildWindowGrid,
  gateWindow,
  modalRegime,
  requiredSlippageLevels,
  signPermutationPValue,
  signTestPValue,
  summarizeWindows,
  validateWindowRows,
  windowTrendLabel,
} from '../packages/d01-quant/quant/world/validation-robustness.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_CANDIDATE = 'cand_b38290e68a579193d6c5d013'
const DEFAULT_OUT = 'docs/reports/classic-robustness-2026-12-19.json'
const DEFAULT_BARS = 'docs/reports/data/classic-robustness-2026-12-19.bars.json'
const ANCHOR = '2026-12-19T07:55:00.000Z' // v3 validation window first forward bar; overridable via --anchor

function parseArgs(argv = process.argv.slice(2)) {
  const args = {
    candidate: DEFAULT_CANDIDATE,
    windows: ROBUSTNESS_DEFAULTS.windows,
    anchor: null,
    bars: DEFAULT_BARS,
    out: DEFAULT_OUT,
    refreshBars: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    const take = () => {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`)
      i += 1
      return value
    }
    if (flag === '--candidate') args.candidate = take()
    else if (flag === '--windows') args.windows = Number(take())
    else if (flag === '--anchor') args.anchor = take()
    else if (flag === '--bars') args.bars = take()
    else if (flag === '--out') args.out = take()
    else if (flag === '--refresh-bars') args.refreshBars = true
    else if (flag === '--help' || flag === '-h') {
      console.log('usage: node scripts/audit-classic-robustness.mjs [--candidate <id>] [--windows <n>] [--anchor <iso>] [--bars <file>] [--refresh-bars] [--out <file>]')
      process.exit(0)
    } else throw new Error(`unknown flag ${flag}`)
  }
  if (!Number.isFinite(args.windows) || args.windows < 1 || args.windows > 48) throw new Error('--windows must be 1..48')
  args.bars = isAbsolute(args.bars) ? args.bars : resolve(ROOT, args.bars)
  args.out = isAbsolute(args.out) ? args.out : resolve(ROOT, args.out)
  return args
}

const sha256 = buffer => createHash('sha256').update(buffer).digest('hex')
const round2 = value => Number(Number(value).toFixed(2))
const round4 = value => Number(Number(value).toFixed(4))
const sum = values => values.reduce((total, value) => total + value, 0)
const mean = values => (values.length ? sum(values) / values.length : null)
const iso = ts => new Date(ts).toISOString()
const stamp = ts => new Date(ts).toISOString().slice(5, 16).replace('T', ' ')
const pct = value => (value == null ? '—' : `${(Number(value) * 100).toFixed(1)}%`)
const fmtP = p => {
  const n = Number(p)
  if (!Number.isFinite(n)) return '—'
  if (n === 0) return '<1e-9'
  if (n < 1e-4) return n.toExponential(2)
  return n.toFixed(4)
}
const signed = value => `${Number(value) > 0 ? '+' : ''}${Number(value).toFixed(2)}`
const rel = path => path.startsWith(ROOT) ? path.slice(ROOT.length + 1).replaceAll('\\', '/') : path
const fileInfo = path => {
  if (!existsSync(path)) return null
  const stat = statSync(path)
  const buffer = readFileSync(path)
  return { bytes: stat.size, mtimeIso: stat.mtime.toISOString(), sha256: sha256(buffer) }
}

function printRows(title, headers, rows) {
  console.log(`\n== ${title} ==`)
  console.log(headers.join(' | '))
  for (const row of rows) console.log(row.join(' | '))
}

function groupBy(records, keyOf) {
  const groups = new Map()
  for (const record of records) {
    const key = keyOf(record)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(record)
  }
  return groups
}

function withFamily(tests, family) {
  const adjusted = adjustTests(tests.map(test => ({ id: test.id, p: test.p })))
  const rows = tests.map((test, index) => ({ ...test, q: adjusted[index].q, pBonferroni: adjusted[index].pBonferroni }))
  const sorted = [...rows].sort((a, b) => a.p - b.p || a.id.localeCompare(b.id))
  return {
    family,
    m: rows.length,
    method: 'one-sided exact sign-flip permutation on paired differences; BH (q) and Bonferroni (pBonferroni) within this family',
    nominal05: rows.filter(row => row.p < 0.05).length,
    bh05: rows.filter(row => row.q < 0.05).length,
    bonferroni05: rows.filter(row => row.pBonferroni < 0.05).length,
    min: sorted[0] ?? null,
    tests: rows,
  }
}

// ---------------------------------------------------------------------------
// 1. State snapshot (read-only)
// ---------------------------------------------------------------------------
const args = parseArgs()
const STATE = stateDir()
const candidatesPath = join(STATE, 'strategy-candidates.json')
const configPath = join(STATE, 'config.json')
const startedAt = new Date().toISOString()
const candidatesRaw = readFileSync(candidatesPath, 'utf8')
const candidatesHash = sha256(candidatesRaw)
const candidates = JSON.parse(candidatesRaw)
if (!Array.isArray(candidates)) throw new Error('strategy-candidates.json is not an array')
const candidate = candidates.find(row => row.id === args.candidate)
if (!candidate) throw new Error(`candidate ${args.candidate} not found in ${candidatesPath}`)
if (!candidate.parent?.weights) throw new Error(`candidate ${candidate.id} has no frozen parent weights`)
const configRaw = readFileSync(configPath, 'utf8')
const configHash = sha256(configRaw)
const config = JSON.parse(configRaw)
const liveStrategies = config.strategies ?? {}

const parentStrategies = {
  ...candidate.parent,
  disabled: Array.isArray(candidate.parent.disabled) ? candidate.parent.disabled : [],
  weights: candidate.parent.weights,
  tuning: candidate.parent.tuning ?? {},
}
const challengerStrategies = {
  ...candidate.parent,
  disabled: Array.isArray(candidate.parent.disabled) ? candidate.parent.disabled : [],
  weights: candidate.weights && Object.keys(candidate.weights).length ? candidate.weights : candidate.parent.weights,
  tuning: candidate.tuning ?? candidate.parent.tuning ?? {},
}
const takerBps = Number(candidate.fees?.takerBps ?? ROBUSTNESS_DEFAULTS.takerBps)
const stateDirInfo = { stateDir: STATE, candidatesPath, configPath, candidatesSha256: candidatesHash, configSha256: configHash }
const snapshot = {
  capturedAt: startedAt,
  candidateId: candidate.id,
  createdAt: candidate.createdAt,
  status: candidate.status,
  promotedAt: candidate.promotedAt ?? null,
  weights: candidate.weights,
  tuning: candidate.tuning,
  tuningMeta: candidate.meta ? { tuningRule: candidate.meta.tuningRule, tuningFactor: candidate.meta.tuningFactor, tuningBackfill: candidate.meta.tuningBackfill } : null,
  fees: candidate.fees,
  parent: parentStrategies,
  storedValidation: candidate.validation ? {
    independent: candidate.validation.independent,
    passed: candidate.validation.passed,
    policy: candidate.validation.policy,
    from: candidate.validation.from,
    to: candidate.validation.to,
    venueSource: candidate.validation.venueSource,
    datasetHash: candidate.validation.datasetHash,
    sample: candidate.validation.sample,
    baselineTrades: candidate.validation.baselineTrades,
    net: candidate.validation.net,
    parentNet: candidate.validation.parentNet,
    stressedNet: candidate.validation.stressedNet,
    baselineStressedNet: candidate.validation.baselineStressedNet,
    drawdownPct: candidate.validation.drawdownPct,
    baselineDrawdownPct: candidate.validation.baselineDrawdownPct,
    keys: candidate.validation.keys,
    perKey: candidate.validation.perKey,
  } : null,
  liveConfigCheckAtStart: {
    weightsEqual: JSON.stringify(liveStrategies.weights ?? {}) === JSON.stringify(candidate.weights ?? {}),
    tuningEqual: JSON.stringify(liveStrategies.tuning ?? {}) === JSON.stringify(candidate.tuning ?? {}),
    disabledEqual: JSON.stringify(liveStrategies.disabled ?? []) === JSON.stringify(parentStrategies.disabled ?? []),
    liveWeights: liveStrategies.weights ?? null,
    liveTuning: liveStrategies.tuning ?? null,
  },
  stateFiles: stateDirInfo,
  sourceFiles: {
    'paper.js': fileInfo(join(ROOT, 'packages/d01-quant/quant/paper.js')),
    'paper-run.js': fileInfo(join(ROOT, 'packages/d01-quant/quant/paper-run.js')),
    'strategies.js': fileInfo(join(ROOT, 'packages/d01-quant/quant/strategies.js')),
    'indicators.js': fileInfo(join(ROOT, 'packages/d01-quant/quant/indicators.js')),
    'regime.js': fileInfo(join(ROOT, 'packages/d01-quant/quant/regime.js')),
    'bars.js': fileInfo(join(ROOT, 'packages/d01-quant/quant/bars.js')),
    'candidate-evaluation.js': fileInfo(join(ROOT, 'packages/d01-quant/quant/world/candidate-evaluation.js')),
    'validation-robustness.js': fileInfo(join(ROOT, 'packages/d01-quant/quant/world/validation-robustness.js')),
    'audit-classic-robustness.mjs': fileInfo(fileURLToPath(import.meta.url)),
  },
}

// ---------------------------------------------------------------------------
// 2. Window grid + data (fetch once, reuse from --bars file when possible)
// ---------------------------------------------------------------------------
const keys = [...evaluationPolicy.keys]
const barMs = evaluationPolicy.barMs
const warmup = evaluationPolicy.warmup
// 1.0.106: grid/pre-validation robustness windows stay 4h (12×4h) even though
// the candidate's frozen validation window is now 12h. Keeping them separate
// preserves the historical robustness comparison and stats power.
const forwardBars = ROBUSTNESS_DEFAULTS.forwardBars
const validationBars = evaluationPolicy.warmup + evaluationPolicy.forwardBars
const validation = evaluationWindow(candidate) // { first, from, end } from the frozen createdAt
const anchor = args.anchor ? Date.parse(args.anchor) : validation.first
if (!Number.isFinite(anchor)) throw new Error('invalid --anchor')
if (anchor !== validation.first) console.warn(`[warn] --anchor ${iso(anchor)} differs from the candidate's validation window first bar ${iso(validation.first)}; reproduction still uses the frozen window`)
const selected = evaluationWindow(candidate)
const grid = buildWindowGrid({ anchor, count: args.windows, warmup, forwardBars, barMs })
const expectedBars = warmup + forwardBars
const selectionSpec = {
  id: 'v3',
  label: `v3 ${stamp(validation.first)}→${stamp(validation.end)}Z`,
  from: validation.from,
  first: validation.first,
  end: validation.end,
}

async function fetchAll(endTime, limit) {
  const settled = await Promise.allSettled(keys.map(async key => [key, await perpBars(key, evaluationPolicy.interval, limit, { endTime })]))
  const out = {}
  const errors = []
  for (const entry of settled) {
    if (entry.status === 'fulfilled') out[entry.value[0]] = entry.value[1]
    else errors.push(String(entry.reason?.message ?? entry.reason))
  }
  if (errors.length) throw new Error(`perpBars failed for ${errors.length} key(s): ${errors.join('; ')}`)
  return out
}

function normalizedBars(rows, from, needed) {
  const list = Array.isArray(rows) ? rows : []
  if (list.length === needed && list[0]?.[0] === from) return list
  return list.filter(row => row[0] >= from && row[0] < from + needed * barMs)
}

let barFile = null
let barsReused = false
if (!args.refreshBars && existsSync(args.bars)) {
  const cached = JSON.parse(readFileSync(args.bars, 'utf8'))
  const meta = cached?.meta ?? {}
  const compatible = meta.anchor === anchor && meta.windows === args.windows && meta.warmup === warmup
    && meta.forwardBars === forwardBars && meta.validationBars === validationBars && meta.candidateId === candidate.id && meta.barsNeeded === grid.barsNeeded
    && cached?.grid && cached?.selection && keys.every(key => Array.isArray(cached.grid[key]) && Array.isArray(cached.selection[key]))
  if (compatible) { barFile = cached; barsReused = true } else {
    console.warn(`[warn] cached bars at ${rel(args.bars)} do not match this grid/candidate; refetching`)
  }
}
let barsFetchedAt = null
if (!barFile) {
  console.error(`fetching ${keys.length} keys x ${grid.barsNeeded} 5m bars (grid) + ${validationBars} bars (validation window) via perpBars ...`)
  const fetchedAt = new Date().toISOString()
  const gridRaw = await fetchAll(grid.dataTo - 1, grid.barsNeeded)
  const selectionRaw = await fetchAll(validation.end - 1, validationBars)
  const gridBars = {}
  const selectionBars = {}
  for (const key of keys) {
    gridBars[key] = normalizedBars(gridRaw[key], grid.dataFrom, grid.barsNeeded)
    selectionBars[key] = normalizedBars(selectionRaw[key], validation.from, validationBars)
  }
  const venueByKey = Object.fromEntries(keys.map(key => [key, [...new Set(gridBars[key].map(row => row[6]?.source).filter(Boolean))]]))
  barFile = {
    meta: {
      savedAt: new Date().toISOString(), fetchedAt, candidateId: candidate.id,
      anchor, anchorIso: iso(anchor), windows: args.windows, warmup, forwardBars, validationBars, barsNeeded: grid.barsNeeded,
      dataFrom: grid.dataFrom, dataFromIso: grid.dataFromIso, dataTo: grid.dataTo, dataToIso: grid.dataToIso,
      validationFrom: validation.from, validationEnd: validation.end,
      keys, interval: evaluationPolicy.interval, venueByKey,
    },
    grid: gridBars,
    selection: selectionBars,
  }
  barsFetchedAt = fetchedAt
  mkdirSync(dirname(args.bars), { recursive: true })
  writeFileSync(args.bars, JSON.stringify(barFile))
  console.error(`bars saved to ${rel(args.bars)}`)
} else {
  barsFetchedAt = barFile.meta?.fetchedAt ?? barFile.meta?.savedAt ?? null
  console.error(`reusing bars from ${rel(args.bars)} (fetchedAt ${barsFetchedAt})`)
}
const gridBars = barFile.grid
const selectionBars = barFile.selection
const barsFileSha256 = sha256(readFileSync(args.bars))

const gridValidation = {}
for (const key of keys) {
  const report = validateWindowRows(gridBars[key], { from: grid.dataFrom, expectedBars: grid.barsNeeded, barMs })
  gridValidation[key] = report
  if (!report.ok) throw new Error(`grid bars for ${key} are not usable: ${JSON.stringify(report)}`)
}
const selectionValidation = {}
for (const key of keys) {
  const report = validateWindowRows(selectionBars[key], { from: validation.from, expectedBars: validationBars, barMs })
  selectionValidation[key] = report
  if (!report.ok) throw new Error(`validation-window bars for ${key} are not usable: ${JSON.stringify(report)}`)
}

// ---------------------------------------------------------------------------
// 3. Reproduction of the frozen v3 validation window
// ---------------------------------------------------------------------------
const reproductionComputed = evaluateCandidate(candidate, selectionBars)
const stored = candidate.validation ?? {}
const fields = ['net', 'parentNet', 'stressedNet', 'baselineStressedNet', 'drawdownPct', 'baselineDrawdownPct', 'sample', 'baselineTrades']
const comparison = {
  fields: Object.fromEntries(fields.map(field => [field, { stored: stored[field] ?? null, computed: reproductionComputed[field] ?? null, equal: Math.abs(Number(stored[field]) - Number(reproductionComputed[field])) < 0.005 }])),
  datasetHashEqual: stored.datasetHash === reproductionComputed.datasetHash,
  passed: { stored: stored.passed ?? null, computed: reproductionComputed.passed ?? null, equal: stored.passed === reproductionComputed.passed },
  allNumericsEqual: fields.every(field => Math.abs(Number(stored[field]) - Number(reproductionComputed[field])) < 0.005),
}
const reproduction = {
  note: 'evaluateCandidate(candidate, freshly fetched 6x198 bars) vs candidate.validation stored in strategy-candidates.json. datasetHash covers symbol names + raw rows; equality means the exact same bars were replayed.',
  stored: {
    passed: stored.passed ?? null, net: stored.net ?? null, parentNet: stored.parentNet ?? null,
    stressedNet: stored.stressedNet ?? null, baselineStressedNet: stored.baselineStressedNet ?? null,
    drawdownPct: stored.drawdownPct ?? null, baselineDrawdownPct: stored.baselineDrawdownPct ?? null,
    sample: stored.sample ?? null, baselineTrades: stored.baselineTrades ?? null,
    datasetHash: stored.datasetHash ?? null, venueSource: stored.venueSource ?? null, policy: stored.policy ?? null,
  },
  computed: {
    passed: reproductionComputed.passed, net: reproductionComputed.net, parentNet: reproductionComputed.parentNet,
    stressedNet: reproductionComputed.stressedNet, baselineStressedNet: reproductionComputed.baselineStressedNet,
    drawdownPct: reproductionComputed.drawdownPct, baselineDrawdownPct: reproductionComputed.baselineDrawdownPct,
    sample: reproductionComputed.sample, baselineTrades: reproductionComputed.baselineTrades,
    datasetHash: reproductionComputed.datasetHash, venueSource: reproductionComputed.venueSource,
    attributionCoverage: reproductionComputed.attribution?.coverage ?? null,
  },
  comparison,
}

// ---------------------------------------------------------------------------
// 4. Replays: parent vs challenger at every fee level, per window
// ---------------------------------------------------------------------------
const feeLevels = requiredSlippageLevels(SLIPPAGE_SCENARIOS)
const scenarios = SLIPPAGE_SCENARIOS

function replayOne(rows, key, strategies, slippageBps) {
  const run = runPaper(rows, {
    key, warmup, execution: 'next-open', fees: { takerBps, slippageBps }, strategies,
  })
  const regimeCounts = {}
  for (const trade of run.trades ?? []) {
    const regime = trade?.regime ?? 'unknown'
    regimeCounts[regime] = (regimeCounts[regime] ?? 0) + 1
  }
  return {
    net: Number(run.summary.pnl),
    trades: Number(run.summary.trades),
    drawdownPct: Number(run.summary.maxDrawdownPct),
    regimeCounts,
    reasons: run.reasons ?? {},
  }
}

/**
 * Replay one window (already-sliced 198-bar rows per key) for all 5 slippage
 * scenarios using the v3 aggregation rules: sum trade counts & pnl over keys,
 * drawdown = max of per-key max drawdown, rounds nets to 2 decimals, max 5
 * trades gate. Returns 5 records (one per scenario).
 */
function auditWindow({ meta, rowsByKey }) {
  // Grid windows use the 4h robustness length; the frozen validation/selection
  // window uses the 12h evaluationPolicy length. Validate each against its own
  // expected bar count (1.0.106 decoupling).
  const windowBars = meta.isSelection ? validationBars : expectedBars
  for (const key of keys) {
    const report = validateWindowRows(rowsByKey[key], { from: meta.from, expectedBars: windowBars, barMs })
    if (!report.ok) throw new Error(`window ${meta.id} bars for ${key} are not usable: ${JSON.stringify(report)}`)
  }
  const cache = new Map()
  const get = (key, role, fee) => {
    const cacheKey = `${key}|${role}|${fee}`
    if (!cache.has(cacheKey)) {
      cache.set(cacheKey, replayOne(rowsByKey[key], key, role === 'challenger' ? challengerStrategies : parentStrategies, fee))
    }
    return cache.get(cacheKey)
  }
  const btcRows = rowsByKey.BTCUSDT
  const btcEntry = btcRows[warmup - 1][4]
  const btcExit = btcRows[btcRows.length - 1][4]
  const btcReturnPct = round2((btcExit / btcEntry - 1) * 100)
  const trendLabel = windowTrendLabel(btcReturnPct, { thresholdPct: 0.5 })
  const out = []
  for (const scenario of scenarios) {
    const perKey = {}
    let challengerNet = 0; let parentNet = 0
    let challengerTrades = 0; let parentTrades = 0
    let challengerDd = 0; let parentDd = 0
    let stressedChallengerNet = 0; let stressedParentNet = 0
    let stressedChallengerTrades = 0; let stressedParentTrades = 0
    const regimeCounts = {}
    for (const key of keys) {
      const c = get(key, 'challenger', scenario.slippageBps)
      const p = get(key, 'parent', scenario.slippageBps)
      const cs = get(key, 'challenger', scenario.stressSlippageBps)
      const ps = get(key, 'parent', scenario.stressSlippageBps)
      perKey[key] = {
        challengerNet: round2(c.net), parentNet: round2(p.net), diff: round2(c.net - p.net),
        challengerTrades: c.trades, parentTrades: p.trades,
        challengerDrawdownPct: c.drawdownPct, parentDrawdownPct: p.drawdownPct,
        stressChallengerNet: round2(cs.net), stressParentNet: round2(ps.net), stressDiff: round2(cs.net - ps.net),
        stressChallengerTrades: cs.trades, stressParentTrades: ps.trades,
      }
      challengerNet += c.net; parentNet += p.net
      challengerTrades += c.trades; parentTrades += p.trades
      challengerDd = Math.max(challengerDd, c.drawdownPct); parentDd = Math.max(parentDd, p.drawdownPct)
      stressedChallengerNet += cs.net; stressedParentNet += ps.net
      stressedChallengerTrades += cs.trades; stressedParentTrades += ps.trades
      for (const [regime, count] of Object.entries(c.regimeCounts)) regimeCounts[regime] = (regimeCounts[regime] ?? 0) + count
      for (const [regime, count] of Object.entries(p.regimeCounts)) regimeCounts[regime] = (regimeCounts[regime] ?? 0) + count
    }
    const regimeMode = modalRegime(regimeCounts, { fallback: 'unknown' })
    const record = {
      id: meta.id,
      label: meta.label,
      windowIndex: meta.windowIndex ?? null,
      isSelection: Boolean(meta.isSelection),
      from: meta.from, first: meta.first, end: meta.end,
      fromIso: iso(meta.from), firstIso: iso(meta.first), endIso: iso(meta.end),
      scenario: scenario.id,
      slippageBps: scenario.slippageBps,
      stressSlippageBps: scenario.stressSlippageBps,
      multiple: scenario.multiple,
      btcReturnPct,
      trendLabel,
      challenger: { net: round2(challengerNet), trades: challengerTrades, drawdownPct: challengerDd },
      parent: { net: round2(parentNet), trades: parentTrades, drawdownPct: parentDd },
      stressed: {
        challengerNet: round2(stressedChallengerNet), parentNet: round2(stressedParentNet),
        challengerTrades: stressedChallengerTrades, parentTrades: stressedParentTrades,
      },
      perKey,
      regimeCounts,
      regimeLabel: regimeMode.label,
      regimeTopShare: regimeMode.topShare,
    }
    record.gate = gateWindow({ challenger: record.challenger, parent: record.parent, stressed: record.stressed, minTrades: ROBUSTNESS_DEFAULTS.minTrades })
    out.push(record)
  }
  return out
}

console.error(`replaying ${args.windows} grid windows + 1 validation window x ${keys.length} keys x 2 roles x ${feeLevels.length} fee levels ...`)
const replayStartedAt = Date.now()
const gridRecords = []
const windowMetas = grid.windows.map(win => ({
  ...win,
  label: `${win.id.toUpperCase()} ${stamp(win.first)}→${stamp(win.end)}Z`,
  windowIndex: win.index,
  isSelection: false,
}))
for (const meta of windowMetas) {
  const rowsByKey = {}
  for (const key of keys) rowsByKey[key] = gridBars[key].filter(row => row[0] >= meta.from && row[0] < meta.end)
  gridRecords.push(...auditWindow({ meta, rowsByKey }))
  process.stderr.write(`  ${meta.id} done (${Math.round((Date.now() - replayStartedAt) / 1000)}s)\n`)
}
const selectionRowsByKey = {}
for (const key of keys) selectionRowsByKey[key] = selectionBars[key]
const selectionRecords = auditWindow({ meta: { ...selectionSpec, windowIndex: null, isSelection: true }, rowsByKey: selectionRowsByKey })
const replayMs = Date.now() - replayStartedAt

const scenarioRecords = Object.fromEntries(scenarios.map(scenario => [scenario.id, gridRecords.filter(record => record.scenario === scenario.id)]))
const selectionByScenario = Object.fromEntries(scenarios.map(scenario => [scenario.id, selectionRecords.find(record => record.scenario === scenario.id)]))
const primaryScenario = 'slip2'
const primaryRecords = scenarioRecords[primaryScenario]

// Cross-check: the replay path used for the grid must agree with evaluateCandidate on the validation window.
const selectionReplay = selectionByScenario[primaryScenario]
const replayCrossCheck = {
  netEqual: Math.abs(selectionReplay.challenger.net - reproductionComputed.net) < 0.005,
  parentNetEqual: Math.abs(selectionReplay.parent.net - reproductionComputed.parentNet) < 0.005,
  stressedNetEqual: Math.abs(selectionReplay.stressed.challengerNet - reproductionComputed.stressedNet) < 0.005,
  baselineStressedNetEqual: Math.abs(selectionReplay.stressed.parentNet - reproductionComputed.baselineStressedNet) < 0.005,
  drawdownEqual: Math.abs(selectionReplay.challenger.drawdownPct - reproductionComputed.drawdownPct) < 1e-9,
  baselineDrawdownEqual: Math.abs(selectionReplay.parent.drawdownPct - reproductionComputed.baselineDrawdownPct) < 1e-9,
  selectionRecord: {
    challenger: selectionReplay.challenger, parent: selectionReplay.parent, stressed: selectionReplay.stressed,
    gate: selectionReplay.gate, btcReturnPct: selectionReplay.btcReturnPct, trendLabel: selectionReplay.trendLabel,
    regimeLabel: selectionReplay.regimeLabel, regimeCounts: selectionReplay.regimeCounts,
  },
}

// ---------------------------------------------------------------------------
// 5. Statistics
// ---------------------------------------------------------------------------
function primaryStats(records) {
  const summary = summarizeWindows(records, { minTrades: ROBUSTNESS_DEFAULTS.minTrades })
  const diffs = summary.diffs
  return {
    summary,
    permutation: signPermutationPValue(diffs, { alternative: 'greater' }),
    permutationTwoSided: signPermutationPValue(diffs, { alternative: 'two-sided' }),
    signTest: signTestPValue(summary.wins, summary.losses, { alternative: 'greater' }),
    bootstrapCI: bootstrapMeanCI(diffs, { confidence: 0.95, iterations: 10000, seed: ROBUSTNESS_DEFAULTS.seed }),
  }
}

const primary = primaryStats(primaryRecords)

// 5a. Slippage family: one aggregate test per slippage assumption (n = windows).
const slippageTests = scenarios.map(scenario => {
  const records = scenarioRecords[scenario.id]
  const stats = primaryStats(records)
  return {
    id: `slippage:${scenario.id}`, family: 'slippage', label: scenario.label, scenarioId: scenario.id,
    slippageBps: scenario.slippageBps, stressSlippageBps: scenario.stressSlippageBps, multiple: scenario.multiple,
    n: stats.summary.n, statistic: 'mean paired window net diff (challenger - parent), USD',
    meanNetDiff: stats.summary.meanNetDiff, medianNetDiff: stats.summary.medianNetDiff,
    totalNetDiff: stats.summary.totalNetDiff, wins: stats.summary.wins, losses: stats.summary.losses, ties: stats.summary.ties,
    passCount: stats.summary.passCount, passRate: stats.summary.passRate,
    stressWinCount: stats.summary.stressWinCount, drawdownOkCount: stats.summary.drawdownOkCount, tradesOkCount: stats.summary.tradesOkCount,
    meanChallengerNet: stats.summary.meanChallengerNet, meanParentNet: stats.summary.meanParentNet,
    meanChallengerTrades: stats.summary.meanChallengerTrades, meanParentTrades: stats.summary.meanParentTrades,
    meanChallengerDrawdownPct: stats.summary.meanChallengerDrawdownPct, meanParentDrawdownPct: stats.summary.meanParentDrawdownPct,
    p: stats.permutation.p, observed: stats.permutation.observed, pMethod: stats.permutation.method,
    pSign: stats.signTest.p, pTwoSided: stats.permutationTwoSided.p, bootstrapCI: stats.bootstrapCI,
    diffs: stats.summary.diffs,
  }
})
const slippageFamily = withFamily(slippageTests, 'slippage')

// 5b. Regime strata at the baseline 2 bp scenario (window-level label = modal entry regime).
const regimeGroups = [...groupBy(primaryRecords, record => record.regimeLabel).entries()]
  .map(([label, records]) => {
    const stats = primaryStats(records)
    return {
      label, n: records.length, windowIds: records.map(record => record.id),
      summary: stats.summary,
      p: stats.permutation.p, observed: stats.permutation.observed, pMethod: stats.permutation.method,
      pSign: stats.signTest.p, pTwoSided: stats.permutationTwoSided.p, bootstrapCI: stats.bootstrapCI,
    }
  })
  .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
const regimeFamily = withFamily(regimeGroups.map(group => ({
  id: `regime:${group.label}`, family: 'regime', label: group.label, n: group.n, windowIds: group.windowIds,
  statistic: 'mean paired window net diff within modal entry-regime stratum, USD (2bp)',
  meanNetDiff: group.summary.meanNetDiff, wins: group.summary.wins, losses: group.summary.losses,
  passCount: group.summary.passCount, passRate: group.summary.passRate, stressWinCount: group.summary.stressWinCount,
  meanChallengerNet: group.summary.meanChallengerNet, meanParentNet: group.summary.meanParentNet,
  p: group.p, observed: group.observed, pMethod: group.pMethod, pSign: group.pSign, pTwoSided: group.pTwoSided,
  bootstrapCI: group.bootstrapCI, summary: group.summary,
})), 'regime')
// keep the rich group objects alongside the adjusted rows
for (const group of regimeGroups) {
  const row = regimeFamily.tests.find(test => test.id === `regime:${group.label}`)
  group.q = row.q; group.pBonferroni = row.pBonferroni
}

// 5c. Ex-post BTC forward-trend strata at 2 bp.
const trendGroups = [...groupBy(primaryRecords, record => record.trendLabel).entries()]
  .map(([label, records]) => {
    const stats = primaryStats(records)
    return {
      label, n: records.length, windowIds: records.map(record => record.id),
      btcReturnsPct: records.map(record => record.btcReturnPct),
      summary: stats.summary,
      p: stats.permutation.p, observed: stats.permutation.observed, pMethod: stats.permutation.method,
      pSign: stats.signTest.p, pTwoSided: stats.permutationTwoSided.p, bootstrapCI: stats.bootstrapCI,
    }
  })
  .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
const trendFamily = withFamily(trendGroups.map(group => ({
  id: `btc-trend:${group.label}`, family: 'btc-trend', label: group.label, n: group.n, windowIds: group.windowIds,
  statistic: 'mean paired window net diff within ex-post BTC 4h-return stratum, USD (2bp)',
  meanNetDiff: group.summary.meanNetDiff, wins: group.summary.wins, losses: group.summary.losses,
  passCount: group.summary.passCount, passRate: group.summary.passRate,
  meanChallengerNet: group.summary.meanChallengerNet, meanParentNet: group.summary.meanParentNet,
  p: group.p, observed: group.observed, pMethod: group.pMethod, pSign: group.pSign, pTwoSided: group.pTwoSided,
  bootstrapCI: group.bootstrapCI,
})), 'btc-trend')
for (const group of trendGroups) {
  const row = trendFamily.tests.find(test => test.id === `btc-trend:${group.label}`)
  group.q = row.q; group.pBonferroni = row.pBonferroni
}

// 5d. Symbol strata at 2 bp (paired by window; each symbol contributes its net diff in each of the 12 windows).
const symbolGroups = keys.map(key => {
  const diffs = primaryRecords.map(record => record.perKey[key].diff)
  const challengerNets = primaryRecords.map(record => record.perKey[key].challengerNet)
  const parentNets = primaryRecords.map(record => record.perKey[key].parentNet)
  const wins = diffs.filter(diff => diff > 0).length
  const losses = diffs.filter(diff => diff < 0).length
  const ties = diffs.filter(diff => diff === 0).length
  return {
    key, n: diffs.length, diffs, wins, losses, ties, winRate: round4(wins / diffs.length),
    meanNetDiff: round2(mean(diffs)), medianNetDiff: round2([...diffs].sort((a, b) => a - b)[Math.floor(diffs.length / 2)]),
    totalNetDiff: round2(sum(diffs)),
    meanChallengerNet: round2(mean(challengerNets)), meanParentNet: round2(mean(parentNets)),
    meanChallengerTrades: round2(mean(primaryRecords.map(record => record.perKey[key].challengerTrades))),
    meanParentTrades: round2(mean(primaryRecords.map(record => record.perKey[key].parentTrades))),
    p: signPermutationPValue(diffs, { alternative: 'greater' }).p,
    observed: round2(sum(diffs)),
    pSign: signTestPValue(wins, losses, { alternative: 'greater' }).p,
    pTwoSided: signPermutationPValue(diffs, { alternative: 'two-sided' }).p,
    bootstrapCI: bootstrapMeanCI(diffs, { confidence: 0.95, iterations: 10000, seed: ROBUSTNESS_DEFAULTS.seed }),
  }
})
const symbolFamily = withFamily(symbolGroups.map(group => ({
  id: `symbol:${group.key}`, family: 'symbol', label: group.key, n: group.n,
  statistic: 'mean per-window net diff for this symbol, USD (2bp; basket gate does not apply per symbol)',
  meanNetDiff: group.meanNetDiff, totalNetDiff: group.totalNetDiff, wins: group.wins, losses: group.losses, ties: group.ties,
  winRate: group.winRate, meanChallengerNet: group.meanChallengerNet, meanParentNet: group.meanParentNet,
  meanChallengerTrades: group.meanChallengerTrades, meanParentTrades: group.meanParentTrades,
  p: group.p, observed: group.observed, pMethod: 'exact', pSign: group.pSign, pTwoSided: group.pTwoSided, bootstrapCI: group.bootstrapCI,
})), 'symbol')
for (const group of symbolGroups) {
  const row = symbolFamily.tests.find(test => test.id === `symbol:${group.key}`)
  group.q = row.q; group.pBonferroni = row.pBonferroni
}

// 5e. Window-level tests at 2 bp: within one window, are the six per-symbol paired diffs positive?
const windowLevelTests = primaryRecords.map(record => {
  const diffs = keys.map(key => record.perKey[key].diff)
  const perm = signPermutationPValue(diffs, { alternative: 'greater' })
  const wins = diffs.filter(diff => diff > 0).length
  const losses = diffs.filter(diff => diff < 0).length
  return {
    id: `window:${primaryScenario}:${record.id}`, family: 'window', scenarioId: primaryScenario,
    windowId: record.id, label: `${record.label} @ 2bp`, n: keys.length,
    statistic: 'mean per-symbol paired net diff within one window, USD (2bp)',
    wins, losses, perSymbolDiffs: diffs, windowNetDiff: round2(record.challenger.net - record.parent.net),
    gatePassed: record.gate.passed, gate: record.gate,
    p: perm.p, observed: perm.observed, pMethod: perm.method,
  }
})
const windowFamily = withFamily(windowLevelTests, 'window-2bp')

// 5f. Full grid: 12 windows x 5 slippage assumptions = 60 within-window tests (n = 6 symbols each).
const gridTests = []
for (const scenario of scenarios) {
  for (const record of scenarioRecords[scenario.id]) {
    const diffs = keys.map(key => record.perKey[key].diff)
    const perm = signPermutationPValue(diffs, { alternative: 'greater' })
    const wins = diffs.filter(diff => diff > 0).length
    const losses = diffs.filter(diff => diff < 0).length
    gridTests.push({
      id: `grid:${scenario.id}:${record.id}`, family: 'grid', scenarioId: scenario.id, slippageBps: scenario.slippageBps,
      windowId: record.id, label: `${scenario.id} ${record.id}`, n: keys.length,
      statistic: 'mean per-symbol paired net diff within one window x slippage cell, USD',
      wins, losses, perSymbolDiffs: diffs,
      windowNetDiff: round2(record.challenger.net - record.parent.net),
      meanNetDiff: round2(mean(diffs)),
      gatePassed: record.gate.passed, gate: record.gate,
      p: perm.p, observed: perm.observed, pMethod: perm.method,
    })
  }
}
const gridFamily = withFamily(gridTests, 'grid-60')

// 5g. Master family: every aggregate test that appears in the report
// (5 slippage + regime strata + 6 symbol strata + 60 window x slippage cells).
// The window-2bp family is a subset of the 60 grid cells and is not double-counted.
const masterTests = [
  ...gridFamily.tests.map(test => ({ ...test })),
  ...slippageFamily.tests.map(test => ({ ...test })),
  ...regimeFamily.tests.map(test => ({ ...test })),
  ...symbolFamily.tests.map(test => ({ ...test })),
]
const masterFamily = withFamily(masterTests, 'master-all-reported')
const categoryCounts = {}
for (const test of masterFamily.tests) {
  const category = test.family
  categoryCounts[category] ??= { m: 0, nominal05: 0, bh05: 0, bonferroni05: 0 }
  categoryCounts[category].m += 1
  if (test.p < 0.05) categoryCounts[category].nominal05 += 1
  if (test.q < 0.05) categoryCounts[category].bh05 += 1
  if (test.pBonferroni < 0.05) categoryCounts[category].bonferroni05 += 1
}

// 5h. Selection-window reference (in-sample for promotion; excluded from every family above).
const selectionScenarios = scenarios.map(scenario => {
  const record = selectionByScenario[scenario.id]
  return {
    scenario: scenario.id, slippageBps: scenario.slippageBps, stressSlippageBps: scenario.stressSlippageBps,
    challenger: record.challenger, parent: record.parent, stressed: record.stressed,
    diff: round2(record.challenger.net - record.parent.net), gate: record.gate,
    stressDiff: round2(record.stressed.challengerNet - record.stressed.parentNet),
  }
})

// ---------------------------------------------------------------------------
// 6. State drift check (state is live; the snapshot at start is what we audited)
// ---------------------------------------------------------------------------
let driftAtEnd = { checkedAt: new Date().toISOString(), candidatesChanged: null, configChanged: null }
try {
  const rawEnd = readFileSync(candidatesPath, 'utf8')
  const configEndRaw = readFileSync(configPath, 'utf8')
  const rowsEnd = JSON.parse(rawEnd)
  const liveEnd = rowsEnd.find(row => row.id === candidate.id)
  driftAtEnd = {
    checkedAt: new Date().toISOString(),
    candidatesChanged: sha256(rawEnd) !== candidatesHash,
    configChanged: sha256(configEndRaw) !== configHash,
    candidateStatusAtEnd: liveEnd?.status ?? null,
    promotedAtAtEnd: liveEnd?.promotedAt ?? null,
    configWeightsAtEnd: JSON.parse(configEndRaw).strategies?.weights ?? null,
    configTuningAtEnd: JSON.parse(configEndRaw).strategies?.tuning ?? null,
  }
} catch (error) {
  driftAtEnd.error = String(error?.message ?? error)
}

const finishedAt = new Date().toISOString()
const limitations = [
  '12 个网格窗口全部位于 v3 验证窗口之前（最后一个窗口在 07:55Z 结束，验证窗口 07:55–11:55Z）。它们是回溯稳健性检验，不是新的样本外证据；候选的 tuning 来自冻结前的 journal 统计（n=11），因此这段历史对候选生成并非严格未见。',
  '晋级发生在 12:17:55Z，验证窗口 11:55Z 才收盘；到本审计快照（约 13:00Z）为止，晋级之后尚无完整的 4h 窗口收盘。任何“晋级后是否有效”的判断只能等未来数据。',
  '12 个窗口共享同一批标的、宏观环境与部分 warmup；相邻窗口的收益可能相关。置换检验/符号检验/ bootstrap 假设窗口可交换，实际 p 值偏乐观；BH 假设检验间独立或 PRDS，同样只是近似。',
  '每个窗口只有 5–23 笔成交；单窗口的胜负噪声很大。12 个窗口合计仍只是 48 小时、6 个高相关标的的样本。',
  'regime 分层按窗口内挑战者+父代成交的入场 regime 众数标注（runPaper 的 trade.regime），不是独立的因果 regime 过滤；12 个窗口里只有 trendUp / trendDown 两类有样本，range/squeeze/shock 无样本。BTC 趋势分层用窗口前向 4h 涨跌幅（±0.5% 阈值）做事后标签。',
  '滑点网格只改 slippageBps；手续费 4bp 固定。资金费在 runPaper 中未计入（fundingSettled=false），与 v3 一致。',
  '多重比较的 master family 把同一批窗口的 60 个“窗口×滑点”检验也计入；这些检验高度相关，BH/Bonferroni 结果仅作保守性参照。per-symbol n=6 的窗口内检验尤其不应被当作独立证据。',
  '逐标的门控不适用：原门控是 6 标的篮子合计 trades>=5；单个标的每窗口只有约 1–4 笔。symbol 分层只报净差与胜率。',
]

const result = {
  schema: 'd01-classic-robustness-audit/v1',
  generatedAt: finishedAt,
  startedAt,
  script: 'scripts/audit-classic-robustness.mjs',
  command: ['node', 'scripts/audit-classic-robustness.mjs', ...process.argv.slice(2)].join(' '),
  protocol: {
    name: evaluationPolicy.version,
    keys, interval: evaluationPolicy.interval, warmup,
    forwardBars, gridHours: Number((forwardBars * barMs / 3600000).toFixed(2)), minTrades: ROBUSTNESS_DEFAULTS.minTrades,
    validationForwardBars: evaluationPolicy.forwardBars, validationHours: evaluationPolicy.hours, validationMinTrades: evaluationPolicy.minTrades,
    takerBps, stressRule: 'stressed leg = same replay at 2x the scenario normal slippage',
    validationWindow: { from: validation.from, first: validation.first, end: validation.end, fromIso: iso(validation.from), firstIso: iso(validation.first), endIso: iso(validation.end) },
    slippageScenarios: scenarios,
    feeLevelsReplayed: feeLevels,
    gate: 'trades >= 5 AND challenger net > parent net AND stressed challenger net > stressed parent net AND challenger maxDrawdownPct <= parent maxDrawdownPct',
  },
  snapshot,
  data: {
    anchor, anchorIso: iso(anchor),
    windows: args.windows, warmup, forwardBars, validationBars, barsNeeded: grid.barsNeeded,
    dataFrom: grid.dataFrom, dataFromIso: grid.dataFromIso, dataTo: grid.dataTo, dataToIso: grid.dataToIso,
    barsFile: rel(args.bars), barsFileSha256, barsReusedFromFile: barsReused, barsFetchedAt,
    gridValidation, selectionValidation,
    venueByKey: Object.fromEntries(keys.map(key => [key, [...new Set([...gridValidation[key].sources, ...selectionValidation[key].sources])]])),
    fetchNote: 'bars via packages/d01-quant/quant/bars.js perpBars(key, "5m", N, { endTime }); six keys fetched separately; each key is one consistent venue (binance-perp here).',
  },
  reproduction,
  replayCrossCheck,
  selection: {
    window: { ...selectionSpec, fromIso: iso(selectionSpec.from), firstIso: iso(selectionSpec.first), endIso: iso(selectionSpec.end) },
    note: 'v3 validation window = in-sample selection window for the promotion decision; shown for reference only, excluded from all tests/families below.',
    records: selectionRecords,
    scenarios: selectionScenarios,
  },
  windows: {
    grid: windowMetas.map(meta => ({ ...meta, fromIso: iso(meta.from), firstIso: iso(meta.first), endIso: iso(meta.end) })),
    recordsByScenario: scenarioRecords,
    labels: 'regimeLabel = modal entry regime across challenger+parent replay trades in the window at that scenario; trendLabel = ex-post BTC 4h forward return (+0.5%/-0.5% thresholds).',
  },
  analysis: {
    primary: {
      scenario: primaryScenario, slippageBps: 2, stressSlippageBps: 4,
      description: 'pre-specified primary: 12 pre-validation windows, original cost assumption (2bp normal / 4bp stressed), unchanged v3 gate',
      ...primary,
    },
    slippage: { family: slippageFamily },
    strata: {
      regime: {
        by: 'window modal entry regime across challenger+parent replay trades at 2bp',
        groups: regimeGroups,
        family: regimeFamily,
      },
      btcTrend: {
        by: 'ex-post BTCUSDT forward 4h return over the window (close at last forward bar vs close before first forward bar; ±0.5% threshold)',
        groups: trendGroups,
        family: trendFamily,
      },
      symbol: {
        by: 'per-symbol paired net diff per window at 2bp (basket-level gate does not apply at symbol level)',
        groups: symbolGroups,
        family: symbolFamily,
      },
    },
    multipleComparisons: {
      windowLevel2bp: windowFamily,
      grid60: gridFamily,
      master: { ...masterFamily, categoryCounts, includes: ['5 slippage-level aggregate tests', 'regime-stratum aggregate tests', '6 symbol-stratum aggregate tests', '60 window x slippage cell tests (each over 6 symbols); window-2bp family is a subset of these cells'], note: 'p is one-sided exact sign-flip permutation; q = Benjamini-Hochberg within this family; pBonferroni = min(1, p*m).' },
    },
  },
  replayMs,
  driftAtEnd,
  limitations,
}

mkdirSync(dirname(args.out), { recursive: true })
writeFileSync(args.out, JSON.stringify(result, null, 1))
console.error(`\nresult saved to ${rel(args.out)} (${statSync(args.out).size} bytes); replay ${Math.round(replayMs / 1000)}s`)

// ---------------------------------------------------------------------------
// 7. Human-readable console summary
// ---------------------------------------------------------------------------
const c = reproduction.computed; const s = reproduction.stored
console.log('\n================ classic robustness audit ================')
console.log(`candidate ${candidate.id} | status ${candidate.status} | createdAt ${candidate.createdAt} | promotedAt ${candidate.promotedAt ?? '—'}`)
console.log(`parent   weights ${JSON.stringify(parentStrategies.weights)} tuning ${JSON.stringify(parentStrategies.tuning)}`)
console.log(`challenger weights ${JSON.stringify(challengerStrategies.weights)} tuning ${JSON.stringify(challengerStrategies.tuning)}`)
console.log(`grid: ${args.windows} windows x 4h ${grid.dataFromIso} -> ${grid.dataToIso} (anchor ${iso(anchor)}); selection window ${iso(validation.first)} -> ${iso(validation.end)}`)
console.log(`bars: ${rel(args.bars)} sha256 ${barsFileSha256.slice(0, 16)}… (${barsReused ? 'reused' : 'fresh fetch'})`)
console.log(`reproduction: stored net ${s.net} / parent ${s.parentNet} / stressed ${s.stressedNet} vs ${s.baselineStressedNet}; computed net ${c.net} / parent ${c.parentNet} / stressed ${c.stressedNet} vs ${c.baselineStressedNet}; datasetHash equal=${comparison.datasetHashEqual}; all numerics equal=${comparison.allNumericsEqual}; passed stored/computed=${s.passed}/${c.passed}`)
console.log(`replay cache cross-check: ${JSON.stringify(replayCrossCheck, (k, v) => ['selectionRecord'].includes(k) ? undefined : v)}`)

printRows('PRIMARY (2bp normal / 4bp stressed, 12 pre-validation windows)', ['metric', 'value'], [
  ['challenger net / parent net / diff (mean per window)', `${primary.summary.meanChallengerNet} / ${primary.summary.meanParentNet} / ${signed(primary.summary.meanNetDiff)}`],
  ['total diff over 12 windows', signed(primary.summary.totalNetDiff)],
  ['median diff / min / max', `${signed(primary.summary.medianNetDiff)} / ${signed(primary.summary.minNetDiff)} / ${signed(primary.summary.maxNetDiff)}`],
  ['net wins / losses / ties', `${primary.summary.wins} / ${primary.summary.losses} / ${primary.summary.ties}`],
  ['gate pass', `${primary.summary.passCount}/${primary.summary.n} (${pct(primary.summary.passRate)})`],
  ['stress better / dd ok / trades ok', `${primary.summary.stressWinCount}/${primary.summary.n} / ${primary.summary.drawdownOkCount}/${primary.summary.n} / ${primary.summary.tradesOkCount}/${primary.summary.n}`],
  ['trades challenger / parent mean', `${primary.summary.meanChallengerTrades} / ${primary.summary.meanParentTrades}`],
  ['drawdown challenger / parent mean', `${primary.summary.meanChallengerDrawdownPct}% / ${primary.summary.meanParentDrawdownPct}%`],
  ['sign-flip permutation p (one-sided greater)', `${fmtP(primary.permutation.p)} (${primary.permutation.method}, n=${primary.permutation.n}, observed sum ${primary.permutation.observed})`],
  ['sign test p (one-sided greater)', `${fmtP(primary.signTest.p)} (${primary.signTest.wins}W/${primary.signTest.losses}L)`],
  ['two-sided permutation p', fmtP(primary.permutationTwoSided.p)],
  ['bootstrap 95% CI of mean diff (USD/window)', `[${signed(primary.bootstrapCI.lo)}, ${signed(primary.bootstrapCI.hi)}]`],
])

printRows('SLIPPAGE GRID (one aggregate test per assumption, n=12 windows)', ['scenario', 'mean diff', 'wins', 'gate pass', 'p (sign-flip)', 'BH q', 'Bonferroni p'], slippageFamily.tests.map(t => [
  `${t.slippageBps}/${t.stressSlippageBps}bp`, signed(t.meanNetDiff), `${t.wins}/${t.n}`, `${t.passCount}/${t.n}`,
  fmtP(t.p), fmtP(t.q), fmtP(t.pBonferroni),
]))

printRows('REGIME STRATA @2bp (window modal entry regime)', ['regime', 'windows', 'mean diff', 'wins', 'gate pass', 'p', 'BH q'], regimeFamily.tests.map(t => [
  t.label, String(t.n), signed(t.meanNetDiff), `${t.wins}/${t.n}`, `${t.passCount}/${t.n}`, fmtP(t.p), fmtP(t.q),
]))

printRows('BTC FORWARD-TREND STRATA @2bp (ex-post)', ['trend', 'windows', 'mean diff', 'wins', 'gate pass', 'p', 'BH q'], trendFamily.tests.map(t => [
  t.label, String(t.n), signed(t.meanNetDiff), `${t.wins}/${t.n}`, `${t.passCount}/${t.n}`, fmtP(t.p), fmtP(t.q),
]))

printRows('SYMBOL STRATA @2bp (paired by window; basket gate not applicable)', ['symbol', 'mean diff', 'wins', 'mean challenger/parent', 'p', 'BH q'], symbolFamily.tests.map(t => [
  t.label, signed(t.meanNetDiff), `${t.wins}/${t.n}`, `${t.meanChallengerNet}/${t.meanParentNet}`, fmtP(t.p), fmtP(t.q),
]))

printRows('WINDOW-LEVEL @2bp (within-window over 6 symbols)', ['window', 'challenger', 'parent', 'diff', 'gate', 'wins', 'p'], windowFamily.tests.map(t => {
  const record = primaryRecords.find(item => item.id === t.windowId)
  return [t.windowId, `${record.challenger.net}`, `${record.parent.net}`, signed(t.windowNetDiff), record.gate.passed ? 'PASS' : 'fail', `${t.wins}/6`, fmtP(t.p)]
}))

console.log('\n== MULTIPLE COMPARISONS ==')
console.log(`slippage family (m=${slippageFamily.m}): nominal p<.05 ${slippageFamily.nominal05}; BH q<.05 ${slippageFamily.bh05}; Bonferroni p<.05 ${slippageFamily.bonferroni05}`)
console.log(`regime family (m=${regimeFamily.m}): nominal p<.05 ${regimeFamily.nominal05}; BH q<.05 ${regimeFamily.bh05}; Bonferroni p<.05 ${regimeFamily.bonferroni05}`)
console.log(`trend family (m=${trendFamily.m}): nominal p<.05 ${trendFamily.nominal05}; BH q<.05 ${trendFamily.bh05}; Bonferroni p<.05 ${trendFamily.bonferroni05}`)
console.log(`symbol family (m=${symbolFamily.m}): nominal p<.05 ${symbolFamily.nominal05}; BH q<.05 ${symbolFamily.bh05}; Bonferroni p<.05 ${symbolFamily.bonferroni05}`)
console.log(`window-level 2bp (m=${windowFamily.m}): nominal p<.05 ${windowFamily.nominal05}; BH q<.05 ${windowFamily.bh05}; Bonferroni p<.05 ${windowFamily.bonferroni05}`)
console.log(`grid 60 cells (m=${gridFamily.m}): nominal p<.05 ${gridFamily.nominal05} (expected ~3 under global null); BH q<.05 ${gridFamily.bh05}; Bonferroni p<.05 ${gridFamily.bonferroni05}`)
console.log(`master family (m=${masterFamily.m}): nominal p<.05 ${masterFamily.nominal05}; BH q<.05 ${masterFamily.bh05}; Bonferroni p<.05 ${masterFamily.bonferroni05}`)
for (const [category, counts] of Object.entries(categoryCounts)) {
  console.log(`  ${category}: m=${counts.m} nominal<.05 ${counts.nominal05} | BH q<.05 ${counts.bh05} | Bonferroni<.05 ${counts.bonferroni05}`)
}
if (masterFamily.min) console.log(`  smallest nominal p: ${masterFamily.min.id} p=${fmtP(masterFamily.min.p)} q=${fmtP(masterFamily.min.q)} pBonferroni=${fmtP(masterFamily.min.pBonferroni)}`)
console.log(`  survivors (q<.05): ${masterFamily.tests.filter(t => t.q < 0.05).map(t => t.id).join(', ') || 'none'}`)
console.log(`  nominal hits (p<.05): ${masterFamily.tests.filter(t => t.p < 0.05).map(t => `${t.id}(p=${fmtP(t.p)})`).join(', ') || 'none'}`)

printRows('VALIDATION WINDOW REFERENCE (in-sample for promotion; not counted in tests)', ['scenario', 'challenger net', 'parent net', 'diff', 'stress diff', 'gate'], selectionScenarios.map(item => [
  `${item.slippageBps}/${item.stressSlippageBps}bp`, String(item.challenger.net), String(item.parent.net), signed(item.diff), signed(item.stressDiff), item.gate.passed ? 'PASS' : 'fail',
]))

console.log(`\nstate drift during run: candidatesChanged=${driftAtEnd.candidatesChanged} configChanged=${driftAtEnd.configChanged} candidateStatusAtEnd=${driftAtEnd.candidateStatusAtEnd}`)
console.log(`limits: ${limitations.length} recorded in result JSON; key one — all grid windows precede the validation window and none are post-promotion.`)
