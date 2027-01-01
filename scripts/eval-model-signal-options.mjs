#!/usr/bin/env node
/**
 * Offline evaluation of the YUANXI macro model-leg signal options.
 *
 * Compares three families on the SAME warmup outcomes (same entry, holding
 * window and after-fee net return):
 *
 *   A raw highConf        : highConf===true && direction in {long, short};
 *                           direction = raw direction, strength = raw confidence.
 *   B calibrated          : cross-sectional relative rank within each
 *                           (entryMs, profile); top bucket = long, bottom =
 *                           short, middle = low confidence / not traded.
 *                           Mirrors macroStatusView()'s rank math
 *                           (pct=(n-1-i)/(n-1), conf=|pct-0.5|, high=conf>=0.30).
 *   C combined            : raw highConf remains the gate; direction stays raw;
 *                           strength = raw confidence * relative percentile
 *                           strength (0.5+|pct-0.5|). Also reports two
 *                           confluence-style sensitivities and rawConf-only
 *                           weighting as the control.
 *
 * Also audits the current r4 live forecasts (172 names x 4 profiles) for the
 * raw-highConf vs calibrated distribution. Forecasts have no matured outcomes
 * yet, so that part is descriptive only and is never scored.
 *
 * No production code is imported or modified. This file only reads the
 * live JSONL files and (optionally) writes a JSON snapshot via --out.
 *
 * Usage (bundled node; any Node >= 20 works):
 *   node scripts/eval-model-signal-options.mjs
 *   node scripts/eval-model-signal-options.mjs --resamples 5000 --seed 20261219
 *   node scripts/eval-model-signal-options.mjs --json --out tmp/model-signal-options.json
 *   node scripts/eval-model-signal-options.mjs --data-dir "C:/path/to/state/yuanxi/macro/live"
 *
 * NOTE on `net` in outcomes.jsonl: it is already direction-signed and
 * after-fee: long -> ret - 0.0016, short -> -ret - 0.0016. It is NOT raw
 * underlying return. Do not multiply by direction again.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const FEE_ROUND_TRIP = 0.0016
export const CALIBRATION = Object.freeze({
  highPct: 0.2,
  // macro.js CAL_THRESHOLD: top pct >= 0.8 or bottom pct <= 0.2
  confidenceThreshold: 0.30,
})
export const DEFAULT_BOOTSTRAP = Object.freeze({ resamples: 5000, seed: 20261219 })
export const PROFILE_HOURS = Object.freeze({ '4h|1': 4, '8h|1': 8, '12h|1': 12, '24h|1': 24 })
export const PROFILE_ORDER = Object.freeze(['4h|1', '8h|1', '12h|1', '24h|1'])
export const PERIODS_PER_YEAR = Object.freeze({ '4h|1': 365 * 6, '8h|1': 365 * 3, '12h|1': 365 * 2, '24h|1': 365 })

/** Variant registry. `weightMode` decides which metric is the variant's primary metric. */
export const VARIANT_DEFS = Object.freeze({
  A_rawHC: { label: 'A raw highConf', short: 'A', weightMode: 'equal', role: 'primary', note: 'highConf=true 且 raw 方向 long/short；等权' },
  A_rawHC_conf: { label: 'A raw highConf（raw confidence 加权）', short: 'A_conf', weightMode: 'confidence', role: 'control', note: '与 A 同一选样；权重=raw confidence，对照 C 的强度倾斜' },
  B_calibrated: { label: 'B 相对校准高置信（top/bottom 各 1）', short: 'B', weightMode: 'equal', role: 'primary', note: '每个 4 名横截面：raw prob 最高做多、最低做空，中间两名不参与' },
  C_combined: { label: 'C combined（raw confidence × 相对强度）', short: 'C', weightMode: 'confidence_x_relative', role: 'primary', note: 'raw highConf 为门槛，方向取 raw；强度=raw confidence×(0.5+|pct-0.5|)；选样与 A 相同' },
  C_confluence: { label: 'C 备选：合流交集（rawHC ∩ 相对高置信 ∩ 同向）', short: 'C_int', weightMode: 'equal', role: 'sensitivity', note: 'A 与 B 同时成立才交易' },
  C_agree: { label: 'C 备选：同向合流（rawHC ∩ 相对同向，不要求高分位）', short: 'C_agree', weightMode: 'equal', role: 'sensitivity', note: 'raw highConf 且相对方向与 raw 一致（rank 前 2 做多 / 后 2 做空）' },
  A_traded: { label: 'A 参考：traded=true 子集', short: 'A_traded', weightMode: 'equal', role: 'sensitivity', note: 'warmup 标记为实际成交的 raw highConf 子集（执行相关性检查）' },
  B_all: { label: 'B 备选：全体按相对方向', short: 'B_all', weightMode: 'equal', role: 'sensitivity', note: '全体 4 名都按相对方向（前 2 多 / 后 2 空），不做低置信过滤' },
})

export const PAIRWISE = Object.freeze([
  ['A_rawHC', 'B_calibrated'],
  ['A_rawHC', 'C_confluence'],
  ['A_rawHC', 'C_agree'],
  ['A_rawHC_conf', 'C_combined'],
  ['A_rawHC', 'A_traded'],
  ['C_agree', 'B_calibrated'],
])

// ---------------------------------------------------------------------------
// IO, grouping, calibration
// ---------------------------------------------------------------------------

export function parseJsonl(text, label = 'jsonl') {
  const rows = []
  const lines = String(text).split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    try {
      rows.push(JSON.parse(line))
    } catch (error) {
      throw new Error(`${label}:${i + 1} invalid JSON: ${error.message}`)
    }
  }
  return rows
}

export function loadJsonlFile(path) {
  return parseJsonl(readFileSync(path, 'utf8'), path)
}

export function groupKey(row) {
  return `${row.entryMs}|${row.profile}`
}

/** Group rows by (entryMs, profile), preserving first-seen order inside each group. */
export function groupRows(rows) {
  const groups = new Map()
  for (const row of rows) {
    const key = groupKey(row)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  return groups
}

/** Turn a group Map into an ordered array. Pooled order: exitMs, profile, entryMs. */
export function orderedGroups(rows) {
  const groups = groupRows(rows)
  const out = []
  for (const [key, members] of groups) {
    const entryMs = Number(members[0].entryMs)
    const profile = String(members[0].profile)
    const exitMs = Math.max(...members.map(r => Number(r.exitMs)))
    out.push({ key, entryMs, exitMs, profile, rows: members })
  }
  out.sort((a, b) => a.exitMs - b.exitMs || a.profile.localeCompare(b.profile) || a.entryMs - b.entryMs)
  return out
}

/**
 * Attach cross-sectional relative calibration to cloned rows.
 * Mirrors macro.js macroStatusView():
 *   sorted by raw prob descending
 *   pct = (n-1-i)/(n-1)           (0 = lowest prob, 1 = highest)
 *   dir = pct > .5 ? long : pct < .5 ? short : flat
 *   conf = |pct - .5|
 *   high = conf >= 0.30            (top 20% / bottom 20% when n is large)
 *   strength = 0.5 + |pct - .5|    (0.5..1; used only by C combined)
 * At n=4 this yields rank1=long, rank4=short, ranks 2/3 low-confidence; each
 * extreme has pct 1 or 0, conf 0.5, strength 1.
 * Ties keep input order (stable sort), same as the production code.
 */
export function enrichWithRelative(rows) {
  const out = rows.map(row => ({ ...row, rel: null }))
  const groups = groupRows(out)
  for (const [key, members] of groups) {
    const eligible = members.filter(r => Number.isFinite(Number(r.prob)))
    const n = eligible.length
    if (!n) continue
    const sorted = [...eligible].sort((a, b) => Number(b.prob) - Number(a.prob))
    sorted.forEach((row, i) => {
      const pct = n > 1 ? (n - 1 - i) / (n - 1) : 0.5
      const direction = pct > 0.5 ? 'long' : pct < 0.5 ? 'short' : 'flat'
      const confidence = Math.abs(pct - 0.5)
      row.rel = {
        key,
        rank: i + 1,
        universe: n,
        rankPct: pct,
        direction,
        confidence,
        high: confidence >= CALIBRATION.confidenceThreshold - 1e-12,
        strength: 0.5 + Math.abs(pct - 0.5),
      }
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// PnL and variant selection
// ---------------------------------------------------------------------------

/**
 * After-fee return for a chosen direction, using the same round-trip cost as
 * outcomes.net. `row.ret` is the raw underlying return; direction is the
 * direction the variant would trade.
 */
export function netForDirection(row, direction) {
  const ret = Number(row.ret)
  if (!Number.isFinite(ret)) return null
  if (direction === 'long') return ret - FEE_ROUND_TRIP
  if (direction === 'short') return -ret - FEE_ROUND_TRIP
  return 0
}

export function isDirectionCorrect(row, direction) {
  const ret = Number(row.ret)
  if (!Number.isFinite(ret)) return false
  if (direction === 'long') return ret > 0
  if (direction === 'short') return ret < 0
  return false
}

/**
 * Return { direction, weight } for a variant on one enriched outcome row, or
 * null when that variant does not take the signal.
 */
export function variantSignal(key, row) {
  const rawDir = row.direction === 'long' || row.direction === 'short' ? row.direction : null
  const rawHigh = row.highConf === true && rawDir !== null
  const rel = row.rel && typeof row.rel === 'object' ? row.rel : null
  const relDir = rel && (rel.direction === 'long' || rel.direction === 'short') ? rel.direction : null
  const relHigh = Boolean(rel && rel.high === true && relDir)
  const agree = Boolean(rawDir && relDir && rawDir === relDir)
  const confidence = Number(row.confidence)
  const confWeight = Number.isFinite(confidence) && confidence > 0 ? confidence : 0
  const relStrength = rel && Number.isFinite(Number(rel.strength)) ? Number(rel.strength) : 0.5
  switch (key) {
    case 'A_rawHC': return rawHigh ? { direction: rawDir, weight: 1 } : null
    case 'A_rawHC_conf': return rawHigh ? { direction: rawDir, weight: confWeight } : null
    case 'B_calibrated': return relHigh ? { direction: relDir, weight: 1 } : null
    case 'B_all': return relDir ? { direction: relDir, weight: 1 } : null
    case 'C_combined': return rawHigh ? { direction: rawDir, weight: confWeight * relStrength } : null
    case 'C_confluence': return rawHigh && relHigh && agree ? { direction: rawDir, weight: 1 } : null
    case 'C_agree': return rawHigh && agree ? { direction: rawDir, weight: 1 } : null
    case 'A_traded': return rawHigh && row.traded === true ? { direction: rawDir, weight: 1 } : null
    case 'alwaysDown': return { direction: 'short', weight: 1 }
    case 'alwaysLong': return { direction: 'long', weight: 1 }
    default: throw new Error(`unknown variant: ${key}`)
  }
}

/** Materialize the trades a variant would take from enriched outcome rows. */
export function selectTrades(rows, key) {
  const out = []
  for (const row of rows) {
    const signal = variantSignal(key, row)
    if (!signal) continue
    out.push({
      row,
      direction: signal.direction,
      weight: signal.weight,
      pnl: netForDirection(row, signal.direction),
      alwaysDown: netForDirection(row, 'short'),
      correct: isDirectionCorrect(row, signal.direction),
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// Trade-level and slot-portfolio metrics
// ---------------------------------------------------------------------------

function mean(values) {
  if (!values.length) return 0
  let s = 0
  for (const v of values) s += v
  return s / values.length
}

function median(values) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function sampleStd(values) {
  if (values.length < 2) return 0
  const m = mean(values)
  let ss = 0
  for (const v of values) ss += (v - m) * (v - m)
  return Math.sqrt(ss / (values.length - 1))
}

function weightedMean(values, weights) {
  let num = 0
  let den = 0
  for (let i = 0; i < values.length; i++) {
    const w = weights[i]
    if (!Number.isFinite(w) || w <= 0) continue
    num += values[i] * w
    den += w
  }
  return den > 0 ? num / den : null
}

function weightedShare(flags, weights) {
  let num = 0
  let den = 0
  for (let i = 0; i < flags.length; i++) {
    const w = weights[i]
    if (!Number.isFinite(w) || w <= 0) continue
    if (flags[i]) num += w
    den += w
  }
  return den > 0 ? num / den : null
}

/**
 * Trade-level (signal-level) metrics. Each selected signal is one observation.
 * `fullDownMean` is the all-row alwaysDown mean over the complete evaluation
 * sample, used only for the descriptive delta column; matched alwaysDown uses
 * the same selected rows (and same weights for weighted variants).
 */
export function selectionMetrics(trades, totalRows, fullDownMean = 0) {
  const n = trades.length
  const empty = {
    n: 0, coverage: 0, long: 0, short: 0,
    accuracy: 0, meanNet: 0, medianNet: 0, sumNet: 0, winRate: 0, stdNet: 0, meanOverStd: 0,
    alwaysDownMatchedMean: 0, deltaMatched: 0, deltaVsFullDown: 0,
    weightSum: 0, effectiveN: 0,
    weighted: { accuracy: 0, meanNet: 0, winRate: 0, alwaysDownMatchedMean: 0, deltaMatched: 0, deltaVsFullDown: 0, effectiveN: 0 },
  }
  if (!n) return empty
  const pnls = trades.map(t => t.pnl)
  const weights = trades.map(t => t.weight)
  const flags = trades.map(t => t.correct)
  const wins = trades.map(t => t.pnl > 0)
  const downs = trades.map(t => t.alwaysDown)
  const sumW = weights.reduce((a, b) => a + b, 0)
  const sumW2 = weights.reduce((a, b) => a + b * b, 0)
  const eqMean = mean(pnls)
  const eqDown = mean(downs)
  const wMean = weightedMean(pnls, weights)
  const wDown = weightedMean(downs, weights)
  const wAcc = weightedShare(flags, weights)
  const wWin = weightedShare(wins, weights)
  return {
    n,
    coverage: totalRows > 0 ? n / totalRows : 0,
    long: trades.filter(t => t.direction === 'long').length,
    short: trades.filter(t => t.direction === 'short').length,
    accuracy: mean(flags.map(f => (f ? 1 : 0))),
    meanNet: eqMean,
    medianNet: median(pnls),
    sumNet: pnls.reduce((a, b) => a + b, 0),
    winRate: mean(wins.map(w => (w ? 1 : 0))),
    stdNet: sampleStd(pnls),
    meanOverStd: sampleStd(pnls) > 0 ? eqMean / sampleStd(pnls) : 0,
    alwaysDownMatchedMean: eqDown,
    deltaMatched: eqMean - eqDown,
    deltaVsFullDown: eqMean - fullDownMean,
    weightSum: sumW,
    effectiveN: sumW2 > 0 ? (sumW * sumW) / sumW2 : 0,
    weighted: {
      accuracy: wAcc ?? 0,
      meanNet: wMean ?? 0,
      winRate: wWin ?? 0,
      alwaysDownMatchedMean: wDown ?? 0,
      deltaMatched: wMean !== null && wDown !== null ? wMean - wDown : 0,
      deltaVsFullDown: wMean !== null ? wMean - fullDownMean : 0,
      effectiveN: sumW2 > 0 ? (sumW * sumW) / sumW2 : 0,
    },
  }
}

/** Pick the primary metric set for a variant's declared weightMode. */
export function primaryMetrics(m, weightMode) {
  if (weightMode === 'equal') {
    return {
      mode: 'equal', accuracy: m.accuracy, meanNet: m.meanNet, winRate: m.winRate,
      stdNet: m.stdNet, alwaysDownMatchedMean: m.alwaysDownMatchedMean,
      deltaMatched: m.deltaMatched, deltaVsFullDown: m.deltaVsFullDown,
    }
  }
  return {
    mode: 'weighted', accuracy: m.weighted.accuracy, meanNet: m.weighted.meanNet, winRate: m.weighted.winRate,
    stdNet: null, alwaysDownMatchedMean: m.weighted.alwaysDownMatchedMean,
    deltaMatched: m.weighted.deltaMatched, deltaVsFullDown: m.weighted.deltaVsFullDown,
  }
}

/** Equal-weight return for one slot/cross-section: 0 when the variant takes no signal. */
export function slotReturnForGroup(group, key) {
  const trades = selectTrades(group.rows, key)
  if (!trades.length) return { active: false, nSignals: 0, ret: 0 }
  const sumW = trades.reduce((a, t) => a + (Number.isFinite(t.weight) && t.weight > 0 ? t.weight : 0), 0)
  if (!(sumW > 0)) return { active: false, nSignals: 0, ret: 0 }
  return {
    active: true,
    nSignals: trades.length,
    ret: trades.reduce((a, t) => a + (Number.isFinite(t.weight) && t.weight > 0 ? t.weight * t.pnl : 0), 0) / sumW,
  }
}

/** Max drawdown of an additive cumulative return curve. Peak starts at 0. */
export function maxDrawdown(returns) {
  let equity = 0
  let peak = 0
  let dd = 0
  for (const r of returns) {
    equity += r
    if (equity > peak) peak = equity
    if (peak - equity > dd) dd = peak - equity
  }
  return dd
}

/** Annualized Sharpe of a slot-return series (risk-free 0, sample std, sqrt(periods/year)). */
export function annualizedSharpe(returns, periodsPerYear) {
  const sd = sampleStd(returns)
  if (!(sd > 0)) return 0
  return (mean(returns) / sd) * Math.sqrt(periodsPerYear)
}

/**
 * Slot-portfolio view: one unit of notional per (entryMs, profile) cross-section,
 * split equally among that variant's selected signals (strength weights for
 * weighted variants); a slot with no signal is cash (0). Within one profile
 * slots do not overlap. Across profiles they do, so the pooled cumulative curve
 * is a sum of sleeves, not a real account equity curve.
 */
export function slotMetrics(groups, key) {
  const series = groups.map(g => ({ group: g, ...slotReturnForGroup(g, key) }))
  const rets = series.map(s => s.ret)
  const perProfile = {}
  for (const profile of PROFILE_ORDER) {
    const sub = series.filter(s => s.group.profile === profile)
    const r = sub.map(s => s.ret)
    perProfile[profile] = {
      slots: sub.length,
      activeSlots: sub.filter(s => s.active).length,
      meanSlot: r.length ? mean(r) : 0,
      sumSlot: r.reduce((a, b) => a + b, 0),
      maxDrawdown: maxDrawdown(r),
      stdSlot: sampleStd(r),
      annualizedSharpe: annualizedSharpe(r, PERIODS_PER_YEAR[profile]),
    }
  }
  const total = rets.reduce((a, b) => a + b, 0)
  return {
    slots: series.length,
    activeSlots: series.filter(s => s.active).length,
    meanSlot: rets.length ? mean(rets) : 0,
    sumSlot: total,
    maxDrawdown: maxDrawdown(rets),
    stdSlot: sampleStd(rets),
    meanOverStd: sampleStd(rets) > 0 ? mean(rets) / sampleStd(rets) : 0,
    perProfile,
  }
}

// ---------------------------------------------------------------------------
// Cluster bootstrap (resample whole (entryMs, profile) cross-sections)
// ---------------------------------------------------------------------------

export function makeRng(seed = DEFAULT_BOOTSTRAP.seed) {
  let a = (Number(seed) >>> 0) || 1
  return function rng() {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Percentile bootstrap interval from an array of resampled statistic values. */
export function summarizeBootstrap(values, alpha = 0.05) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const q = p => {
    const idx = (sorted.length - 1) * p
    const lo = Math.floor(idx)
    const hi = Math.ceil(idx)
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
  }
  return {
    mean: mean(sorted),
    lo: q(alpha / 2),
    hi: q(1 - alpha / 2),
    n: sorted.length,
  }
}

/**
 * Paired cluster bootstrap over (entryMs, profile) groups for trade-level and
 * slot-level statistics. Every resample draws groups.length groups with
 * replacement and reuses the same draw for all variants (paired comparison).
 */
export function bootstrapSelection(groups, keys, { resamples = DEFAULT_BOOTSTRAP.resamples, seed = DEFAULT_BOOTSTRAP.seed, fullDownMean = 0 } = {}) {
  const rng = makeRng(seed)
  const acc = new Map()
  const add = (name, value) => {
    if (!Number.isFinite(value)) return
    if (!acc.has(name)) acc.set(name, [])
    acc.get(name).push(value)
  }
  const pairList = PAIRWISE.filter(([a, b]) => keys.includes(a) && keys.includes(b))
  for (let b = 0; b < resamples; b++) {
    const sample = new Array(groups.length)
    for (let i = 0; i < groups.length; i++) sample[i] = groups[Math.floor(rng() * groups.length)]
    const rows = sample.flatMap(g => g.rows)
    const per = {}
    for (const key of keys) {
      const trades = selectTrades(rows, key)
      const m = selectionMetrics(trades, rows.length, fullDownMean)
      const pm = primaryMetrics(m, VARIANT_DEFS[key].weightMode)
      per[key] = pm
      add(`${key}:mean`, pm.meanNet)
      add(`${key}:acc`, pm.accuracy)
      add(`${key}:delta`, pm.deltaMatched)
      add(`${key}:slotMean`, mean(sample.map(g => slotReturnForGroup(g, key).ret)))
    }
    for (const [a, b] of pairList) {
      add(`diff:${a}~${b}:mean`, per[a].meanNet - per[b].meanNet)
      add(`diff:${a}~${b}:acc`, per[a].accuracy - per[b].accuracy)
    }
  }
  const result = { perKey: {}, diffs: {}, resamples, seed }
  for (const [name, values] of acc) {
    const summary = summarizeBootstrap(values)
    if (name.startsWith('diff:')) result.diffs[name.slice(5)] = summary
    else {
      const idx = name.lastIndexOf(':')
      const key = name.slice(0, idx)
      const stat = name.slice(idx + 1)
      if (!result.perKey[key]) result.perKey[key] = {}
      result.perKey[key][stat] = summary
    }
  }
  return result
}

// ---------------------------------------------------------------------------
// Audits and current-forecast distribution
// ---------------------------------------------------------------------------

function countBy(rows, fn) {
  const out = {}
  for (const row of rows) {
    const key = String(fn(row))
    out[key] = (out[key] || 0) + 1
  }
  return out
}

function isoSlot(entryMs) {
  const ms = Number(entryMs) + 1 // rows carry slot-1 (last ms of previous boundary)
  return new Date(ms).toISOString()
}

function isoExit(exitMs) {
  return new Date(Number(exitMs) + 1).toISOString()
}

export function auditOutcomes(rows) {
  const groups = groupRows(rows)
  const sizes = [...groups.values()].map(g => g.length)
  const hc = rows.filter(r => r.highConf === true)
  const nonHc = rows.filter(r => r.highConf !== true)
  const minHcConf = hc.length ? Math.min(...hc.map(r => Number(r.confidence))) : null
  const maxNonHcConf = nonHc.length ? Math.max(...nonHc.map(r => Number(r.confidence))) : null
  const netMatches = rows.filter(r => Math.abs(Number(r.net) - Number(netForDirection(r, r.direction))) < 1e-9).length
  const correctMatches = rows.filter(r => Boolean(r.correct) === isDirectionCorrect(r, r.direction)).length
  const feeValues = rows.map(r => {
    const dir = r.direction
    if (dir === 'long') return Number(r.ret) - Number(r.net)
    if (dir === 'short') return -Number(r.ret) - Number(r.net)
    return null
  }).filter(v => v !== null)
  const feeUniq = [...new Set(feeValues.map(v => v.toFixed(8)))]
  return {
    rows: rows.length,
    versions: countBy(rows, r => r.version ?? r.modelVersion ?? ''),
    sources: countBy(rows, r => r.source ?? ''),
    profiles: countBy(rows, r => r.profile),
    symbols: countBy(rows, r => r.symbol),
    groups: groups.size,
    groupSizeMin: sizes.length ? Math.min(...sizes) : 0,
    groupSizeMax: sizes.length ? Math.max(...sizes) : 0,
    entryMin: isoSlot(Math.min(...rows.map(r => Number(r.entryMs)))),
    entryMax: isoSlot(Math.max(...rows.map(r => Number(r.entryMs)))),
    exitMax: isoExit(Math.max(...rows.map(r => Number(r.exitMs)))),
    highConfRows: hc.length,
    highConfLong: hc.filter(r => r.direction === 'long').length,
    highConfShort: hc.filter(r => r.direction === 'short').length,
    tradedRows: rows.filter(r => r.traded === true).length,
    highConfTraded: hc.filter(r => r.traded === true).length,
    highConfNotTraded: hc.filter(r => r.traded !== true).length,
    minHighConfConfidence: minHcConf,
    maxNonHighConfConfidence: maxNonHcConf,
    highConfSeparatesConfidence: minHcConf !== null && maxNonHcConf !== null ? minHcConf > maxNonHcConf : null,
    netMatchesRawDirection: netMatches,
    correctMatchesRetSign: correctMatches,
    feeValues: feeUniq,
    inferredSeparationMidpoint: minHcConf !== null && maxNonHcConf !== null ? (minHcConf + maxNonHcConf) / 2 : null,
  }
}

export function auditForecasts(forecasts, outcomes = [], forecastFilter = 'r4') {
  const live = forecasts.filter(r => r.source === 'live')
  const target = live.filter(r => String(r.version ?? '').includes(forecastFilter))
  const groups = groupRows(target)
  const targetOutcomeKeys = new Set(outcomes.map(r => `${r.entryMs}|${r.profile}|${r.symbol}`))
  const overlap = target.filter(r => targetOutcomeKeys.has(`${r.entryMs}|${r.profile}|${r.symbol}`))
  const hc = target.filter(r => r.highConf === true)
  const thresholdConsistency = target.filter(r => {
    const th = Number(r.thresholdUsed ?? r.threshold)
    return Number.isFinite(th) && r.highConf === (Number(r.confidence) >= th - 1e-9)
  }).length
  const liveGroups = [...groupRows(live).values()].map(g => ({
    entryMs: Number(g[0].entryMs), profile: String(g[0].profile), version: String(g[0].version ?? ''),
    n: g.length, highConf: g.filter(r => r.highConf === true).length,
  })).sort((a, b) => a.entryMs - b.entryMs || a.profile.localeCompare(b.profile))
  return {
    filter: forecastFilter,
    forecastsRows: forecasts.length,
    liveRows: live.length,
    targetRows: target.length,
    targetGroups: groups.size,
    targetVersions: countBy(target, r => r.version ?? ''),
    targetGroupSizes: [...new Set([...groups.values()].map(g => g.length))],
    targetProfiles: countBy(target, r => r.profile),
    targetSymbolsPerGroup: [...new Set([...groups.values()].map(g => new Set(g.map(r => r.symbol)).size))],
    targetEntrySlots: [...new Set(target.map(r => isoSlot(r.entryMs)))].sort(),
    generatedAt: [...new Set(target.map(r => r.ts))].sort(),
    thresholdUsed: [...new Set(target.map(r => r.thresholdUsed ?? r.threshold))].map(Number),
    highConfRows: hc.length,
    highConfLong: hc.filter(r => r.direction === 'long').length,
    highConfShort: hc.filter(r => r.direction === 'short').length,
    thresholdConsistency,
    outcomesOverlap: overlap.length,
    outcomesVersions: countBy(outcomes, r => r.version ?? r.modelVersion ?? ''),
    liveGroups,
  }
}

/**
 * Descriptive stats for one current forecast cross-section (r4).
 * Relies on rows already enriched via enrichWithRelative (so rel.high is the
 * macro calibration top/bottom bucket).
 */
export function forecastGroupStats(rows) {
  if (!rows.length) return null
  const n = rows.length
  const first = rows[0]
  const rawHC = rows.filter(r => r.highConf === true && (r.direction === 'long' || r.direction === 'short'))
  const top = rows.filter(r => r.rel && r.rel.high && r.rel.direction === 'long')
  const bottom = rows.filter(r => r.rel && r.rel.high && r.rel.direction === 'short')
  const middle = rows.filter(r => r.rel && !r.rel.high)
  const bucketOf = r => (r.rel && r.rel.high ? (r.rel.direction === 'long' ? 'top' : 'bottom') : 'middle')
  const matrix = { top: { long: 0, short: 0 }, middle: { long: 0, short: 0 }, bottom: { long: 0, short: 0 } }
  for (const r of rawHC) {
    const bucket = bucketOf(r)
    if (r.direction === 'long' || r.direction === 'short') matrix[bucket][r.direction] += 1
  }
  const overlap = rawHC.filter(r => r.rel && r.rel.high)
  const agree = overlap.filter(r => r.direction === r.rel.direction)
  const conflict = overlap.filter(r => r.direction !== r.rel.direction)
  const rawAll = { long: 0, short: 0, flat: 0 }
  for (const r of rows) {
    if (r.direction === 'long') rawAll.long += 1
    else if (r.direction === 'short') rawAll.short += 1
    else rawAll.flat += 1
  }
  const calHigh = top.length + bottom.length
  return {
    entryMs: Number(first.entryMs),
    profile: String(first.profile),
    version: String(first.version ?? ''),
    generatedAt: first.ts ?? null,
    n,
    rawAll,
    rawHighConf: { n: rawHC.length, long: rawHC.filter(r => r.direction === 'long').length, short: rawHC.filter(r => r.direction === 'short').length },
    calibration: {
      high: calHigh,
      topLong: top.length,
      bottomShort: bottom.length,
      middle: middle.length,
    },
    rawHCByBucket: matrix,
    overlap: {
      rawHC_in_calHigh: overlap.length,
      rawHC_in_calHigh_agree: agree.length,
      rawHC_in_calHigh_conflict: conflict.length,
      rawHC_in_middle: rawHC.filter(r => !(r.rel && r.rel.high)).length,
      calHigh_with_rawHC: overlap.length,
      calHigh_only: calHigh - overlap.length,
      rawHC_only: rawHC.length - overlap.length,
      union: rawHC.length + calHigh - overlap.length,
    },
    coverage: {
      rawHC: n ? rawHC.length / n : 0,
      calHigh: n ? calHigh / n : 0,
      both: n ? overlap.length / n : 0,
    },
  }
}

/** Sum counts across forecast cross-sections (no averaging of ratios). */
export function forecastSummary(groups) {
  const total = {
    crossSections: groups.length,
    rows: 0,
    rawHighConf: { n: 0, long: 0, short: 0 },
    rawAll: { long: 0, short: 0, flat: 0 },
    calibration: { high: 0, topLong: 0, bottomShort: 0, middle: 0 },
    rawHCByBucket: { top: { long: 0, short: 0 }, middle: { long: 0, short: 0 }, bottom: { long: 0, short: 0 } },
    overlap: {
      rawHC_in_calHigh: 0, rawHC_in_calHigh_agree: 0, rawHC_in_calHigh_conflict: 0,
      rawHC_in_middle: 0, calHigh_with_rawHC: 0, calHigh_only: 0, rawHC_only: 0, union: 0,
    },
  }
  for (const g of groups) {
    if (!g) continue
    total.rows += g.n
    for (const k of ['long', 'short']) {
      total.rawHighConf[k] += g.rawHighConf[k]
      total.rawAll[k] += g.rawAll[k]
      total.rawHCByBucket.top[k] += g.rawHCByBucket.top[k]
      total.rawHCByBucket.middle[k] += g.rawHCByBucket.middle[k]
      total.rawHCByBucket.bottom[k] += g.rawHCByBucket.bottom[k]
    }
    total.rawAll.flat += g.rawAll.flat
    total.rawHighConf.n += g.rawHighConf.n
    for (const k of ['high', 'topLong', 'bottomShort', 'middle']) total.calibration[k] += g.calibration[k]
    for (const k of Object.keys(total.overlap)) total.overlap[k] += g.overlap[k]
  }
  total.coverage = {
    rawHC: total.rows ? total.rawHighConf.n / total.rows : 0,
    calHigh: total.rows ? total.calibration.high / total.rows : 0,
    both: total.rows ? total.overlap.rawHC_in_calHigh / total.rows : 0,
  }
  return total
}

function forecastGroupsFor(forecasts, filter) {
  const target = forecasts.filter(r => r.source === 'live' && String(r.version ?? '').includes(filter))
  const enriched = enrichWithRelative(target)
  const groups = groupRows(enriched)
  return [...groups.values()].map(rows => forecastGroupStats(rows)).filter(Boolean)
    .sort((a, b) => a.entryMs - b.entryMs || String(a.profile).localeCompare(String(b.profile)))
}

// ---------------------------------------------------------------------------
// Full analysis
// ---------------------------------------------------------------------------

export function analyze(outcomes, forecasts, options = {}) {
  const { resamples = DEFAULT_BOOTSTRAP.resamples, seed = DEFAULT_BOOTSTRAP.seed, forecastFilter = 'r4' } = options
  const enriched = enrichWithRelative(outcomes)
  const groups = orderedGroups(enriched)
  const fullDownMean = mean(outcomes.map(r => netForDirection(r, 'short')))
  const totalRows = enriched.length

  const outcomeAudit = auditOutcomes(outcomes)
  const forecastAudit = auditForecasts(forecasts, outcomes, forecastFilter)

  const keys = Object.keys(VARIANT_DEFS)
  const variants = {}
  for (const key of keys) {
    const trades = selectTrades(enriched, key)
    const metrics = selectionMetrics(trades, totalRows, fullDownMean)
    const primary = primaryMetrics(metrics, VARIANT_DEFS[key].weightMode)
    variants[key] = {
      key,
      label: VARIANT_DEFS[key].label,
      short: VARIANT_DEFS[key].short,
      role: VARIANT_DEFS[key].role,
      weightMode: VARIANT_DEFS[key].weightMode,
      note: VARIANT_DEFS[key].note,
      trades: metrics,
      primary,
      slots: slotMetrics(groups, key),
    }
  }

  const baseline = {
    alwaysDown: {
      label: 'alwaysDown（全样本做空）', weightMode: 'equal',
      trades: selectionMetrics(enriched.map(row => ({ row, direction: 'short', weight: 1, pnl: netForDirection(row, 'short'), alwaysDown: netForDirection(row, 'short'), correct: isDirectionCorrect(row, 'short') })), totalRows, fullDownMean),
      slots: slotMetrics(groups, 'alwaysDown'),
      key: 'alwaysDown',
    },
    alwaysLong: {
      label: 'alwaysLong（全样本做多）', weightMode: 'equal',
      trades: selectionMetrics(enriched.map(row => ({ row, direction: 'long', weight: 1, pnl: netForDirection(row, 'long'), alwaysDown: netForDirection(row, 'short'), correct: isDirectionCorrect(row, 'long') })), totalRows, fullDownMean),
      slots: slotMetrics(groups, 'alwaysLong'),
      key: 'alwaysLong',
    },
  }
  // slotMetrics does not know these two pseudo-variants; attach them by making
  // variantSignal understand them only in this analysis path.
  // (Implemented below via explicit computation instead of variantSignal.)

  // The block above calls slotMetrics(groups, 'alwaysDown'|'alwaysLong') which
  // would throw in variantSignal; compute the baseline slot curves explicitly.
  for (const [key, dir] of [['alwaysDown', 'short'], ['alwaysLong', 'long']]) {
    const series = groups.map(g => {
      const rets = g.rows.map(row => netForDirection(row, dir))
      return { group: g, active: true, nSignals: rets.length, ret: mean(rets) }
    })
    const rets = series.map(s => s.ret)
    const perProfile = {}
    for (const profile of PROFILE_ORDER) {
      const r = series.filter(s => s.group.profile === profile).map(s => s.ret)
      perProfile[profile] = {
        slots: r.length, activeSlots: r.length,
        meanSlot: r.length ? mean(r) : 0, sumSlot: r.reduce((a, b) => a + b, 0),
        maxDrawdown: maxDrawdown(r), stdSlot: sampleStd(r),
        annualizedSharpe: annualizedSharpe(r, PERIODS_PER_YEAR[profile]),
      }
    }
    baseline[key].slots = {
      slots: series.length, activeSlots: series.length,
      meanSlot: mean(rets), sumSlot: rets.reduce((a, b) => a + b, 0),
      maxDrawdown: maxDrawdown(rets), stdSlot: sampleStd(rets),
      meanOverStd: sampleStd(rets) > 0 ? mean(rets) / sampleStd(rets) : 0,
      perProfile,
    }
    baseline[key].trades.alwaysDownMatchedMean = dir === 'short' ? baseline[key].trades.meanNet : mean(outcomes.map(r => netForDirection(r, 'short')))
    baseline[key].trades.deltaMatched = dir === 'short' ? baseline[key].trades.meanNet - baseline[key].trades.alwaysDownMatchedMean : 0
    baseline[key].trades.deltaVsFullDown = baseline[key].trades.meanNet - fullDownMean
  }

  const bootstrap = bootstrapSelection(groups, keys, { resamples, seed, fullDownMean })
  const profileBootstrap = {}
  const profileVariants = {}
  for (const profile of PROFILE_ORDER) {
    const subGroups = groups.filter(g => g.profile === profile)
    const subRows = subGroups.flatMap(g => g.rows)
    const subDown = mean(subRows.map(r => netForDirection(r, 'short')))
    profileVariants[profile] = {}
    for (const key of ['A_rawHC', 'A_rawHC_conf', 'B_calibrated', 'C_combined', 'C_confluence', 'C_agree', 'A_traded']) {
      const trades = selectTrades(subRows, key)
      const m = selectionMetrics(trades, subRows.length, subDown)
      profileVariants[profile][key] = { trades: m, primary: primaryMetrics(m, VARIANT_DEFS[key].weightMode) }
    }
    profileBootstrap[profile] = bootstrapSelection(subGroups, ['A_rawHC', 'B_calibrated', 'C_confluence', 'C_agree'], {
      resamples, seed: seed + 1, fullDownMean: subDown,
    })
  }

  const forecastGroups = forecastGroupsFor(forecasts, forecastFilter)
  const forecastTotals = forecastSummary(forecastGroups)

  return {
    generatedAt: new Date().toISOString(),
    options: { resamples, seed, forecastFilter },
    outcomes: outcomeAudit,
    forecasts: forecastAudit,
    baseline: {
      alwaysDown: baseline.alwaysDown,
      alwaysLong: baseline.alwaysLong,
    },
    variants,
    bootstrap,
    profiles: profileVariants,
    profileBootstrap,
    forecastGroups,
    forecastTotals,
  }
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

const pct = (x, digits = 3) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(digits)}%`
const pctPoint = (x, digits = 1) => `${(x * 100).toFixed(digits)}pp`
const num = (x, digits = 3) => (x === null || x === undefined ? '—' : Number(x).toFixed(digits))
const ci = (s, digits = 3, asPct = true) => {
  if (!s) return '—'
  const f = asPct ? (v => pct(v, digits)) : (v => num(v, digits))
  return `${f(s.lo)} ~ ${f(s.hi)}`
}

function printAudit(a) {
  const o = a.outcomes
  console.log('== 1. 数据审计 ==')
  console.log(`outcomes: ${o.rows} 行 | ${o.groups} 个 (entryMs,profile) 横截面 | 每截面 ${o.groupSizeMin}-${o.groupSizeMax} 名 | 版本 ${Object.keys(o.versions).join(', ')} | source ${Object.keys(o.sources).join(', ')}`)
  console.log(`  时间: 入场 ${o.entryMin} ~ ${o.entryMax}; 最晚平仓 ${o.exitMax}`)
  console.log(`  标的: ${Object.entries(o.symbols).map(([k, v]) => `${k}×${v}`).join(' / ')}`)
  console.log(`  profile: ${Object.entries(o.profiles).map(([k, v]) => `${k} ${v}行/${Math.floor(v / o.groupSizeMax)}组`).join(' | ')}`)
  console.log(`  highConf: ${o.highConfRows} 行 (long ${o.highConfLong} / short ${o.highConfShort}); traded ${o.tradedRows}; highConf∩traded ${o.highConfTraded}; highConf 未成交 ${o.highConfNotTraded}`)
  console.log(`  highConf 与 confidence 阈值可分离: ${o.highConfSeparatesConfidence}; highConf confidence 最小 ${num(o.minHighConfConfidence, 5)}, 非 highConf 最大 ${num(o.maxNonHighConfConfidence, 5)}`)
  console.log(`  net == 方向调整后扣费收益: ${o.netMatchesRawDirection}/${o.rows}; correct == ret 方向符号: ${o.correctMatchesRetSign}/${o.rows}; 单边费率 ${o.feeValues.join(', ')}`)
  const f = a.forecasts
  console.log(`forecasts: ${f.forecastsRows} 行; live ${f.liveRows} 行; 本次过滤(${f.filter}) ${f.targetRows} 行 / ${f.targetGroups} 个横截面 | 版本 ${Object.keys(f.targetVersions).join(', ')}`)
  console.log(`  r4 横截面: ${f.targetGroupSizes.join('/')} 名; 每截面标的数 ${f.targetSymbolsPerGroup.join('/')}; 阈值 ${f.thresholdUsed.map(v => num(v, 6)).join(', ')}; highConf==confidence>=阈值 ${f.thresholdConsistency}/${f.targetRows}`)
  console.log(`  r4 生成时间: ${f.generatedAt.join(' / ')}; 入场(UTC): ${f.targetEntrySlots.join(' / ')}`)
  console.log(`  r4 raw highConf: ${f.highConfLong} long / ${f.highConfShort} short (共 ${f.highConfRows}); 与 outcomes 重叠行数 ${f.outcomesOverlap}（outcomes 版本 ${Object.keys(f.outcomesVersions).join(', ')}）`)
  console.log(`  live 横截面清单: ${f.liveGroups.map(g => `${isoSlot(g.entryMs)} ${g.profile} v=${g.version} n=${g.n} hc=${g.highConf}`).join(' ; ')}`)
  console.log('')
}

function printMain(a) {
  const rows = ['A_rawHC', 'A_rawHC_conf', 'B_calibrated', 'C_combined', 'C_confluence', 'C_agree', 'A_traded', 'B_all']
  console.log('== 2. 信号级主结果（逐信号等权或按口径强度加权；同一批 656 行、同一入场/持有/0.0016 往返费） ==')
  console.log('口径 | n | 覆盖 | 多/空 | 权重 | 方向准确率 | mean net | 中位 | 简单累计 | 胜率 | 同组 alwaysDown | Δ vs 同组 alwaysDown')
  for (const key of rows) {
    const v = a.variants[key]
    const p = v.primary
    const m = v.trades
    console.log(`${v.short} | ${m.n} | ${(m.coverage * 100).toFixed(1)}% | ${m.long}/${m.short} | ${v.weightMode === 'equal' ? '等权' : (key === 'A_rawHC_conf' ? 'raw conf' : 'raw conf×相对强度')} | ${(p.accuracy * 100).toFixed(1)}% | ${pct(p.meanNet)} | ${pct(m.medianNet)} | ${pct(m.sumNet, 2)} | ${(p.winRate * 100).toFixed(1)}% | ${pct(p.alwaysDownMatchedMean)} | ${pctPoint(p.deltaMatched)}`)
  }
  for (const key of ['alwaysDown', 'alwaysLong']) {
    const b = a.baseline[key]
    const m = b.trades
    console.log(`${b.label} | ${m.n} | ${(m.coverage * 100).toFixed(1)}% | ${m.long}/${m.short} | 等权 | ${(m.accuracy * 100).toFixed(1)}% | ${pct(m.meanNet)} | ${pct(m.medianNet)} | ${pct(m.sumNet, 2)} | ${(m.winRate * 100).toFixed(1)}% | — | —`)
  }
  console.log('')
  console.log('注：A_rawHC_conf 与 C_combined 的选样/方向与 A_rawHC 相同（C_combined 覆盖率、准确率与 A 相同），只在权重上不同；A_rawHC_conf 是 C_combined 的对照（把相对强度项去掉）。')
  console.log('    C_confluence = rawHC ∩ 相对高置信 ∩ 同向；C_agree = rawHC ∩ 相对同向（不要求高分位）；B_all = 全体按相对方向。')
  console.log(`    全样本 alwaysDown mean = ${pct(a.baseline.alwaysDown.trades.meanNet, 4)}; 全样本 alwaysLong mean = ${pct(a.baseline.alwaysLong.trades.meanNet, 4)}。`)
  console.log('')
}

function printBootstrap(a) {
  const b = a.bootstrap
  console.log(`== 3. 聚类 bootstrap 95% CI（按 (entryMs,profile) 整组有放回重抽 ${b.resamples} 次，seed=${b.seed}，percentile） ==`)
  console.log('口径 | mean net 95%CI | 方向准确率 95%CI | Δ vs 同组 alwaysDown 95%CI | 逐槽 mean 95%CI')
  for (const key of ['A_rawHC', 'A_rawHC_conf', 'B_calibrated', 'C_combined', 'C_confluence', 'C_agree', 'A_traded']) {
    const s = b.perKey[key]
    if (!s) continue
    console.log(`${a.variants[key].short} | ${ci(s.mean)} | ${ci(s.acc, 1)} | ${ci(s.delta)} | ${ci(s.slotMean)}`)
  }
  console.log('--- 关键配对差值（同一重抽样本内的配对差；mean 为扣费后 mean net 差，acc 为准确率差） ---')
  for (const [name, s] of Object.entries(b.diffs)) {
    const [pair, stat] = name.split(':')
    const [x, y] = pair.split('~')
    const label = `${a.variants[x]?.short ?? x} − ${a.variants[y]?.short ?? y}`
    console.log(`${label} ${stat === 'mean' ? 'mean' : 'acc'} | 点估计 ${stat === 'mean' ? pctPoint(stat === 'mean' ? (a.variants[x].primary.meanNet - a.variants[y].primary.meanNet) : (a.variants[x].primary.accuracy - a.variants[y].primary.accuracy)) : pctPoint(a.variants[x].primary.accuracy - a.variants[y].primary.accuracy)} | 95%CI ${stat === 'mean' ? ci(s) : ci(s, 1)}`)
  }
  console.log('')
}

function printSlots(a) {
  console.log('== 4. 槽位组合视角（每个 (entryMs,profile) 截面 1 单位名义，槽内等权或按强度加权，空仓记 0；加法累计，非复利） ==')
  console.log('口径 | 有信号槽/总槽 | 槽均 net | 加法累计 | 最大回撤(加法) | 逐槽 mean/std | 年化 Sharpe(4h/8h/12h/24h，各 profile 独立)')
  const rows = ['A_rawHC', 'A_rawHC_conf', 'B_calibrated', 'C_combined', 'C_confluence', 'C_agree', 'A_traded', 'B_all']
  const show = (label, s) => {
    const sh = PROFILE_ORDER.map(p => `${s.perProfile[p].annualizedSharpe >= 0 ? '+' : ''}${s.perProfile[p].annualizedSharpe.toFixed(2)}`).join(' / ')
    console.log(`${label} | ${s.activeSlots}/${s.slots} | ${pct(s.meanSlot)} | ${pct(s.sumSlot, 2)} | ${pct(s.maxDrawdown, 2)} | ${pct(s.meanSlot)}/${pct(s.stdSlot, 2)} | ${sh}`)
  }
  for (const key of rows) show(a.variants[key].short, a.variants[key].slots)
  show('alwaysDown', a.baseline.alwaysDown.slots)
  show('alwaysLong', a.baseline.alwaysLong.slots)
  console.log('')
  console.log('分 profile 槽位明细（A / B / C_agree）：')
  for (const p of PROFILE_ORDER) {
    for (const [name, s] of [['A', a.variants.A_rawHC.slots], ['B', a.variants.B_calibrated.slots], ['C_agree', a.variants.C_agree.slots]]) {
      const x = s.perProfile[p]
      console.log(`  ${p} ${name}: 槽 ${x.slots}, 有信号 ${x.activeSlots}, 槽均 ${pct(x.meanSlot)}, 累计 ${pct(x.sumSlot, 2)}, MDD ${pct(x.maxDrawdown, 2)}, 年化 Sharpe ${x.annualizedSharpe >= 0 ? '+' : ''}${x.annualizedSharpe.toFixed(2)}`)
    }
  }
  console.log('')
}

function printProfiles(a) {
  console.log('== 5. 分 profile 结果 ==')
  console.log('profile | 行/组 | A n/准确率/mean/Δ | B n/准确率/mean/Δ | C_agree n/准确率/mean/Δ | C_confluence n/准确率/mean/Δ | A−B mean 差 [95%CI]')
  for (const p of PROFILE_ORDER) {
    const v = a.profiles[p]
    const cell = key => {
      const x = v[key]
      if (!x || !x.trades.n) return '—'
      return `${x.trades.n}/${(x.primary.accuracy * 100).toFixed(1)}%/${pct(x.primary.meanNet)}/${pctPoint(x.primary.deltaMatched)}`
    }
    const diff = a.profileBootstrap[p]?.diffs['A_rawHC~B_calibrated:mean']
    const pb = a.profileBootstrap[p]?.perKey
    const pointDiff = v.A_rawHC.primary.meanNet - v.B_calibrated.primary.meanNet
    console.log(`${p} | ${v.A_rawHC.trades.n + (0)}…` .replace(`${v.A_rawHC.trades.n + (0)}…`, '') + `${a.outcomes.profiles[p] ?? ''}行/${v.A_rawHC ? '' : ''}`.replace(/^.*\| /, `  `).replace(/^/, ''))
  }
  console.log('')
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function defaultDataDir() {
  return process.env.D01_MACRO_LIVE_DIR || join(homedir(), '.dsh', 'd01-quant', 'state', 'yuanxi', 'macro', 'live')
}

function parseArgs(argv) {
  const args = {
    dataDir: defaultDataDir(), outcomes: null, forecasts: null,
    resamples: DEFAULT_BOOTSTRAP.resamples, seed: DEFAULT_BOOTSTRAP.seed,
    forecastFilter: 'r4', json: false, out: null, help: false,
  }
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${a}`)
      return argv[++i]
    }
    if (a === '--data-dir') args.dataDir = next()
    else if (a === '--outcomes') args.outcomes = next()
    else if (a === '--forecasts') args.forecasts = next()
    else if (a === '--resamples') args.resamples = Number(next())
    else if (a === '--seed') args.seed = Number(next())
    else if (a === '--forecast-filter') args.forecastFilter = next()
    else if (a === '--json') args.json = true
    else if (a === '--out') args.out = next()
    else if (a === '--help' || a === '-h') args.help = true
    else throw new Error(`unknown argument: ${a}`)
  }
  if (!Number.isFinite(args.resamples) || args.resamples < 1) throw new Error('--resamples must be a positive integer')
  if (!Number.isFinite(args.seed)) throw new Error('--seed must be a number')
  return args
}

const HELP = `Usage: node scripts/eval-model-signal-options.mjs [options]

Options:
  --data-dir <dir>        directory containing outcomes.jsonl and forecasts.jsonl
                          (default: $D01_MACRO_LIVE_DIR or ~/.dsh/d01-quant/state/yuanxi/macro/live)
  --outcomes <path>       explicit outcomes.jsonl path
  --forecasts <path>      explicit forecasts.jsonl path
  --forecast-filter <s>   version substring for current forecasts (default: r4)
  --resamples <n>         cluster bootstrap resamples (default: ${DEFAULT_BOOTSTRAP.resamples})
  --seed <n>              bootstrap seed (default: ${DEFAULT_BOOTSTRAP.seed})
  --json                  print machine-readable JSON only
  --out <path>            write machine-readable JSON snapshot to a file
  -h, --help              show this help
`

function printReport(a) {
  printAudit(a)
  printMain(a)
  printBootstrap(a)
  printSlots(a)
  console.log('== 5. 分 profile 结果 ==')
  for (const p of PROFILE_ORDER) {
    const groups = a.outcomes.groups
    const rowsCount = a.outcomes.profiles[p]
    const groupCount = rowsCount ? rowsCount / a.outcomes.groupSizeMax : 0
    console.log(`-- ${p}（${rowsCount} 行 / ${groupCount} 组）--`)
    for (const key of ['A_rawHC', 'B_calibrated', 'C_confluence', 'C_agree']) {
      const x = a.profiles[p][key]
      if (!x || !x.trades.n) continue
      console.log(`   ${a.variants[key].short}: n=${x.trades.n}, 覆盖=${(x.trades.coverage * 100).toFixed(1)}%, 多/空=${x.trades.long}/${x.trades.short}, 准确率=${(x.primary.accuracy * 100).toFixed(1)}%, mean=${pct(x.primary.meanNet)}, 累计=${pct(x.trades.sumNet, 1)}, 同组alwaysDown=${pct(x.primary.alwaysDownMatchedMean)}, Δ=${pctPoint(x.primary.deltaMatched)}`)
    }
    const diff = a.profileBootstrap[p]?.diffs?.['A_rawHC~B_calibrated:mean']
    const point = a.profiles[p].A_rawHC.primary.meanNet - a.profiles[p].B_calibrated.primary.meanNet
    console.log(`   A−B mean 差: ${pctPoint(point)} [95%CI ${diff ? ci(diff) : '—'}]`)
  }
  console.log('')
  console.log('== 6. 当前 r4 forecasts：口径分布（未到期，不计分） ==')
  console.log('截面(UTC 槽) | profile | n | raw 全量 L/S | raw highConf L/S | 校准 top多/ bottom空/ 中间 | rawHC∩校准高 | rawHC∩top∩同向 | rawHC∩bottom∩同向 | 冲突 | rawHC 在中间 | calHigh 新增 | rawHC 覆盖 | calHigh 覆盖')
  for (const g of a.forecastGroups) {
    console.log(`${isoSlot(g.entryMs)} | ${g.profile} | ${g.n} | ${g.rawAll.long}/${g.rawAll.short} | ${g.rawHighConf.long}/${g.rawHighConf.short} | ${g.calibration.topLong}/${g.calibration.bottomShort}/${g.calibration.middle} | ${g.overlap.rawHC_in_calHigh} | ${g.rawHCByBucket.top.long + g.rawHCByBucket.bottom.short} | ${g.rawHCByBucket.bottom.short} | ${g.overlap.rawHC_in_calHigh_conflict} | ${g.overlap.rawHC_in_middle} | ${g.overlap.calHigh_only} | ${(g.coverage.rawHC * 100).toFixed(1)}% | ${(g.coverage.calHigh * 100).toFixed(1)}%`)
  }
  const t = a.forecastTotals
  console.log(`合计: ${t.crossSections} 个 r4 横截面, ${t.rows} 行; raw highConf ${t.rawHighConf.long} long / ${t.rawHighConf.short} short; 校准 top多 ${t.calibration.topLong} / bottom空 ${t.calibration.bottomShort} / 中间 ${t.calibration.middle}`)
  console.log(`  重叠: rawHC∩校准高 ${t.overlap.rawHC_in_calHigh} (同向 ${t.overlap.rawHC_in_calHigh_agree}, 冲突 ${t.overlap.rawHC_in_calHigh_conflict}); rawHC 在中间 ${t.overlap.rawHC_in_middle}; calHigh 新增 ${t.overlap.calHigh_only}; rawHC-only ${t.overlap.rawHC_only}; 并集 ${t.overlap.union}`)
  console.log(`  bucket×rawHC: top ${t.rawHCByBucket.top.long}L/${t.rawHCByBucket.top.short}S, middle ${t.rawHCByBucket.middle.long}L/${t.rawHCByBucket.middle.short}S, bottom ${t.rawHCByBucket.bottom.long}L/${t.rawHCByBucket.bottom.short}S`)
  console.log('')
  console.log('== 7. 口径说明 ==')
  console.log('A raw：highConf=true 且 raw direction∈{long,short}；方向=raw，强度=raw confidence（modelConviction 近似仅作参考，不参与本表收益）。')
  console.log('B calibrated：每个 (entryMs,profile) 内按 raw prob 降序；pct=(n-1-i)/(n-1)，top pct≥0.8 做多、bottom pct≤0.2 做空、中间不做。n=4 时即第 1 名做多、第 4 名做空（各 25%，共 50% 覆盖）；macro.js 生产逻辑仅在横截面≥50 名时启用，这里按同一 rank 公式下推到 4 名样本做代理评估。')
  console.log('C combined：raw highConf 为门槛，方向=raw；强度=raw confidence × (0.5+|pct-0.5|)（两端=1，中间=2/3）。该口径与 A 同一选样、同一方向，仅权重不同，因此覆盖率/方向准确率与 A 相同；对照 A_rawHC_conf（权重=raw confidence）判断相对强度项是否带来增量。')
  console.log('C_confluence / C_agree 为 C 的两种“合流”敏感性：前者同时要求相对高置信且同向；后者只要求相对同向。')
  console.log('收益：strategy net = 方向调整后的 ret - 0.0016 往返费，和 outcomes.net（raw 方向）逐行核对一致。alwaysDown = 同一行做空的净收益（-ret-0.0016）；同组 alwaysDown 用同一批选中的行，等权/同权重。')
  console.log('风险指标：逐槽组合 = 每截面 1 单位名义，槽内等权/强度加权，空仓=0；加法累计、峰值从 0 起算 MDD；年化 Sharpe = 槽均/槽标准差 × sqrt(每年槽数)，无风险利率=0。跨 profile 相加的曲线只是各 sleeve 的加总，不是真实账户净值；24h 仅 13 槽、12h 27 槽，年化 Sharpe 极不稳定，只作方向性参考。')
  console.log('bootstrap：按 (entryMs,profile) 整组有放回重抽；同一重抽内所有口径共用同一组样本，差值即配对差；percentile 95%CI。它只反映抽样波动，不消除 warmup/regime/模型版本差异。')
}

async function main() {
  const args = parseArgs(process.argv)
  if (args.help) {
    console.log(HELP)
    return
  }
  const outcomesPath = args.outcomes || join(args.dataDir, 'outcomes.jsonl')
  const forecastsPath = args.forecasts || join(args.dataDir, 'forecasts.jsonl')
  const outcomes = loadJsonlFile(outcomesPath)
  const forecasts = loadJsonlFile(forecastsPath)
  const result = analyze(outcomes, forecasts, {
    resamples: args.resamples, seed: args.seed, forecastFilter: args.forecastFilter,
  })
  if (args.out) {
    mkdirSync(dirname(resolve(args.out)), { recursive: true })
    writeFileSync(args.out, JSON.stringify(result, null, 2))
    if (!args.json) console.error(`[eval] JSON 写入 ${resolve(args.out)}`)
  }
  if (args.json) {
    console.log(JSON.stringify(result, null, 2))
    return
  }
  console.log(`# eval-model-signal-options  generated ${result.generatedAt}`)
  console.log(`# data: ${outcomesPath}`)
  console.log(`#       ${forecastsPath}`)
  printReport(result)
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  main().catch(error => {
    console.error(error?.stack || String(error))
    process.exitCode = 1
  })
}
