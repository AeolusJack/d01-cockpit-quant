/**
 * Full-market catalog shared by the D-01 quant engine and the macro adapter.
 *
 * The full-market YUANSHI model covers ~172 OKX liquid USDT perpetual swaps:
 * crypto, US stocks, ETFs and commodities (XAU/XAG/CL/...). D-01's old universe
 * was a curated list of 22 instruments and `defOf` treated every `*USDT` symbol
 * as crypto, which is wrong for RKLB/ORCL/SOXL/XAU-style contracts.
 *
 * This module is the single read-only place that maps an OKX base to D-01's
 * `{ market, kind }` vocabulary:
 *   crypto     -> market 'crypto',    kind 'perp'        (old default preserved)
 *   stock      -> market 'us',        kind 'stock'
 *   etf        -> market 'us',        kind 'etf'
 *   commodity  -> market 'commodity', kind 'commodity'
 *
 * Source of truth is the collector's `universe.json` (schema
 * `fullmarket.universe.v1`: `{ symbols|universe: [{ key, base, kind, ... }] }`).
 * The file can live in several places (see `fullmarketUniverseCandidates`);
 * `D01_FULLMARKET_UNIVERSE` (file) or `D01_FULLMARKET_DIR` (directory) override
 * the lookup, which also makes it easy to test without touching real state.
 * When the file is absent/partial the small embedded sample below still
 * classifies the symbols the user explicitly called out (RKLB/ORCL/...).
 *
 * The collector writes the file asynchronously; this module never writes it and
 * never throws: a missing/corrupt file degrades to the embedded sample and the
 * engine keeps working. Parsed entries are cached by file mtime+size, so the
 * 20s/60s ticks only re-read when the collector actually updated the file.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stateDir } from '../paths.js'

const HERE = dirname(fileURLToPath(import.meta.url))
// packages/d01-quant/quant/yuanxi -> repo root
const REPO_ROOT = resolve(HERE, '..', '..', '..', '..')
const SIBLING_FULLMARKET = resolve(REPO_ROOT, '..', '..', 'fullmarket-data', 'universe.json')

// OKX equity perps use instCategory=3; ETFs are a name list (mirrors
// Project-YUANSHI tools/yuanshi_macro/fullmarket/universe.py::ETF_BASES).
export const ETF_BASES = Object.freeze(new Set([
  'SPY', 'QQQ', 'DIA', 'IWM', 'VTI', 'VOO', 'VEA', 'VWO', 'TLT', 'HYG', 'LQD',
  'GLD', 'SLV', 'USO', 'UNG', 'IBIT', 'BITO', 'GBTC', 'ETHA', 'ETHE',
  'SOXL', 'SOXS', 'SOXX', 'SMH', 'TQQQ', 'SQQQ', 'ARKK', 'ARKW', 'ARKG',
  'XLF', 'XLE', 'XLK', 'XLV', 'XLI', 'XLY', 'XLP', 'XLU', 'XLB', 'XLRE',
  'EEM', 'EFA', 'FXI', 'KWEB', 'MCHI', 'BOTZ', 'AIQ', 'BLOK', 'ITA', 'XBI',
  'KRE', 'KBE', 'JETS', 'XOP', 'OIH', 'VNQ', 'SCHD', 'JEPI', 'UVXY', 'VIXY',
]))

// OKX instCategory=4 commodity perps.
export const COMMODITY_BASES = Object.freeze(new Set([
  'XAU', 'XAG', 'XPT', 'XPD', 'CL', 'NG', 'BZ', 'H100', 'XCU',
]))

// Common OKX TradFi single names. The collector's universe.json is authoritative
// once present; this list only covers the "file not generated yet" window and
// names that are not in the curated D-01 UNIVERSE. Unknown *USDT stays crypto
// (the pre-fullmarket behaviour), so an unlisted alt-coin is never mislabelled.
export const STOCK_BASES = Object.freeze(new Set([
  'RKLB', 'ORCL', 'CRCL', 'HOOD', 'SNDK', 'SKHYNIX', 'ANTHROPIC',
  'NFLX', 'INTC', 'QCOM', 'TSM', 'ARM', 'BABA', 'JD', 'PDD', 'BIDU', 'NIO',
  'RIVN', 'LCID', 'GME', 'AMC', 'MARA', 'RIOT', 'CLSK', 'SMCI', 'DELL', 'IBM',
  'CSCO', 'TXN', 'ADI', 'MRVL', 'ASML', 'AMAT', 'LRCX', 'KLAC', 'PANW', 'CRWD',
  'NOW', 'SHOP', 'ABNB', 'DASH', 'SNAP', 'PINS', 'RDDT', 'RBLX', 'EA', 'TTWO',
  'DDOG', 'NET', 'ZS', 'MDB', 'TEAM', 'WDAY', 'ADBE', 'INTU', 'JPM',
  'WMT', 'COST', 'LLY', 'UNH', 'XOM', 'CVX', 'DIS', 'BA', 'NKE', 'PYPL', 'UBER',
  'CRM', 'SNOW', 'GS', 'MS', 'BAC', 'WFC', 'VZ', 'KO', 'PEP', 'MCD',
]))

const ZH = Object.freeze({
  RKLB: 'Rocket Lab', ORCL: '甲骨文', CRCL: 'Circle', HOOD: 'Robinhood',
  SNDK: '闪迪', SKHYNIX: 'SK海力士', ANTHROPIC: 'Anthropic',
  SOXL: '半导体3倍做多ETF', SOXS: '半导体3倍做空ETF', SOXX: '半导体ETF', SMH: '半导体ETF',
  XAU: '黄金', XAG: '白银', XPT: '铂金', XPD: '钯金', CL: '原油', NG: '天然气',
  BZ: '布伦特原油', H100: '铜', XCU: '铜',
})

/** Embedded sample: enough to classify/display the user-required names before universe.json exists. */
export const FULLMARKET_SAMPLE = Object.freeze([
  { key: 'RKLBUSDT', label: 'RKLB', zh: 'Rocket Lab', market: 'us', kind: 'stock', symbol: 'RKLBUSDT' },
  { key: 'ORCLUSDT', label: 'ORCL', zh: '甲骨文', market: 'us', kind: 'stock', symbol: 'ORCLUSDT' },
  { key: 'CRCLUSDT', label: 'CRCL', zh: 'Circle', market: 'us', kind: 'stock', symbol: 'CRCLUSDT' },
  { key: 'HOODUSDT', label: 'HOOD', zh: 'Robinhood', market: 'us', kind: 'stock', symbol: 'HOODUSDT' },
  { key: 'SNDKUSDT', label: 'SNDK', zh: '闪迪', market: 'us', kind: 'stock', symbol: 'SNDKUSDT' },
  { key: 'SKHYNIXUSDT', label: 'SKHYNIX', zh: 'SK海力士', market: 'us', kind: 'stock', symbol: 'SKHYNIXUSDT' },
  { key: 'ANTHROPICUSDT', label: 'ANTHROPIC', zh: 'Anthropic', market: 'us', kind: 'stock', symbol: 'ANTHROPICUSDT' },
  { key: 'SOXLUSDT', label: 'SOXL', zh: '半导体3倍做多ETF', market: 'us', kind: 'etf', symbol: 'SOXLUSDT' },
  { key: 'SOXSUSDT', label: 'SOXS', zh: '半导体3倍做空ETF', market: 'us', kind: 'etf', symbol: 'SOXSUSDT' },
  { key: 'SOXXUSDT', label: 'SOXX', zh: '半导体ETF', market: 'us', kind: 'etf', symbol: 'SOXXUSDT' },
  { key: 'SMHUSDT', label: 'SMH', zh: '半导体ETF', market: 'us', kind: 'etf', symbol: 'SMHUSDT' },
  { key: 'XAUUSDT', label: 'XAU', zh: '黄金', market: 'commodity', kind: 'commodity', symbol: 'XAUUSDT' },
  { key: 'XAGUSDT', label: 'XAG', zh: '白银', market: 'commodity', kind: 'commodity', symbol: 'XAGUSDT' },
  { key: 'CLUSDT', label: 'CL', zh: '原油', market: 'commodity', kind: 'commodity', symbol: 'CLUSDT' },
  { key: 'XPTUSDT', label: 'XPT', zh: '铂金', market: 'commodity', kind: 'commodity', symbol: 'XPTUSDT' },
  { key: 'XPDUSDT', label: 'XPD', zh: '钯金', market: 'commodity', kind: 'commodity', symbol: 'XPDUSDT' },
  { key: 'NGUSDT', label: 'NG', zh: '天然气', market: 'commodity', kind: 'commodity', symbol: 'NGUSDT' },
  { key: 'BZUSDT', label: 'BZ', zh: '布伦特原油', market: 'commodity', kind: 'commodity', symbol: 'BZUSDT' },
  { key: 'XCUUSDT', label: 'XCU', zh: '铜', market: 'commodity', kind: 'commodity', symbol: 'XCUUSDT' },
])

// Bases in the embedded fullmarket sample (RKLB/ORCL/…/XAU/XAG/CL). A config
// pool containing one of these is unambiguously a full-market pool.
const SAMPLE_BASES = new Set(FULLMARKET_SAMPLE.map(def => def.key.replace(/USDT$/, '')))
// D-01's pre-fullmarket curated pool bases (DEFAULT_UNIVERSE + the curated
// equity names). They must NOT count as "config already uses the full market":
// the default 19-key pool contains SPY/QQQ etc., and an old 4-coin macro deploy
// must keep writing the old 4-coin pool.
const LEGACY_POOL_BASES = new Set([
  'BTC', 'ETH', 'NVDA', 'TSLA', 'SPCX', 'AAPL', 'META', 'MU', 'MSFT', 'GOOGL',
  'AMZN', 'AMD', 'AVGO', 'PLTR', 'COIN', 'MSTR', 'SPY', 'QQQ',
])

const CACHE = { file: null, mtimeMs: 0, size: 0, entries: null }

// The full-market model covers ~172 OKX USDT perps; the pool must be able to
// hold all of them without silent truncation. 300 leaves headroom for the
// collector's universe plus a few manual additions while keeping a hard bound
// on what a settings request can write into config.json.
export const MAX_UNIVERSE_KEYS = 300

/**
 * Normalise a saved pool: comma string or array -> deduped, uppercased keys,
 * bounded by MAX_UNIVERSE_KEYS. Unlike `normalizeBase` this keeps the full
 * pool key (`RKLBUSDT`, `BTCUSDT`, `600519`). Used by the settings API and by
 * the paper-start control script.
 */
export function normalizeUniverseKeys(input) {
  const raw = Array.isArray(input) ? input : String(input ?? '').split(',')
  const list = raw
    .map(item => String(item ?? '').trim().toUpperCase())
    .filter(Boolean)
  return [...new Set(list)].slice(0, MAX_UNIVERSE_KEYS)
}

/** Test hook: forget the parsed universe.json cache. */
export function resetFullmarketCacheForTests() {
  CACHE.file = null
  CACHE.mtimeMs = 0
  CACHE.size = 0
  CACHE.entries = null
}

/**
 * Normalise any symbol/base/instId/object to an OKX base asset:
 *   'RKLBUSDT', 'rklb', 'RKLB-USDT-SWAP', 'RKLB/USDT', { key: 'RKLBUSDT' } -> 'RKLB'
 * Returns '' for anything that is not a safe base token.
 */
export function normalizeBase(value) {
  let raw = value
  if (raw && typeof raw === 'object') raw = raw.base ?? raw.key ?? raw.symbol ?? raw.instId ?? ''
  let s = String(raw ?? '').trim().toUpperCase()
  if (!s) return ''
  s = s.replace(/[\/_-]USDT(?:[\/_-]SWAP)?$/, '')
  if (s.endsWith('USDT') && s.length > 4) s = s.slice(0, -4)
  return /^[A-Z0-9]{1,24}$/.test(s) ? s : ''
}

/** `RKLB-USDT-SWAP` / `RKLBUSDT` -> `RKLB`. */
export function baseOf(value) {
  return normalizeBase(value)
}

/** D-01 classification for a fullmarket kind string; null when unknown. */
export function classifyKind(kind) {
  const k = String(kind ?? '').trim().toLowerCase()
  if (k === 'etf') return { market: 'us', kind: 'etf' }
  if (k === 'stock' || k === 'equity') return { market: 'us', kind: 'stock' }
  if (k === 'commodity') return { market: 'commodity', kind: 'commodity' }
  if (k === 'crypto' || k === 'perp') return { market: 'crypto', kind: 'perp' }
  return null
}

function classifyStatic(base) {
  if (COMMODITY_BASES.has(base)) return { market: 'commodity', kind: 'commodity' }
  if (ETF_BASES.has(base)) return { market: 'us', kind: 'etf' }
  if (STOCK_BASES.has(base)) return { market: 'us', kind: 'stock' }
  return null
}

/** Ordered candidate locations for the collector's universe.json. */
export function fullmarketUniverseCandidates() {
  const out = []
  const envFile = String(process.env.D01_FULLMARKET_UNIVERSE ?? '').trim()
  const envDir = String(process.env.D01_FULLMARKET_DIR ?? '').trim()
  if (envFile) out.push(envFile.toLowerCase().endsWith('.json') ? envFile : join(envFile, 'universe.json'))
  if (envDir) out.push(join(envDir, 'universe.json'))
  // An explicit override is authoritative: do not silently read a different
  // universe.json from stateDir/the sibling directory when the override is
  // missing or broken (callers/tests rely on knowing exactly which file was read).
  if (out.length) return [...new Set(out)]
  try {
    out.push(join(stateDir(), 'fullmarket', 'universe.json'))
    out.push(join(stateDir(), 'yuanxi', 'fullmarket', 'universe.json'))
  } catch { /* paths.js unavailable in some pure tests */ }
  out.push(SIBLING_FULLMARKET)
  // Installed desktop app resolves REPO_ROOT under resources/app/runtime, so the
  // dev sibling above is not C:\deepseek-harness. Without this fallback the
  // universe.json is missing → only the embedded sample classifies as fullmarket
  // (166/172 instruments, OKX-first/snapshot skipped, binance/spot/Tencent
  // degraded fallbacks). Read the real collector universe when present.
  for (const root of ['C:\\deepseek-harness', join(homedir(), 'deepseek-harness')]) {
    out.push(join(root, 'fullmarket-live-data', 'universe.json'))
    out.push(join(root, 'fullmarket-data', 'universe.json'))
  }
  return [...new Set(out)]
}

function rowsOfPayload(payload) {
  if (Array.isArray(payload)) return payload
  if (!payload || typeof payload !== 'object') return null
  for (const key of ['symbols', 'universe', 'assets', 'items', 'instruments', 'rows']) {
    if (Array.isArray(payload[key]) && payload[key].length) return payload[key]
  }
  return null
}

/** Parse one universe.json payload into base -> {market, kind, label, zh, key}. */
function parseUniverse(payload) {
  const rows = rowsOfPayload(payload)
  if (!rows || !rows.length) return null
  const map = new Map()
  for (const row of rows) {
    const item = typeof row === 'string' ? { key: row } : row
    if (!item || typeof item !== 'object') continue
    const base = normalizeBase(item.base ?? item.key ?? item.symbol ?? item.instId)
    if (!base) continue
    const cls = classifyKind(item.kind) ?? classifyStatic(base) ?? { market: 'crypto', kind: 'perp' }
    if (!map.has(base)) {
      map.set(base, {
        base,
        key: `${base}USDT`,
        label: String(item.label ?? base),
        zh: String(item.zh ?? item.name ?? ZH[base] ?? base),
        market: cls.market,
        kind: cls.kind,
      })
    }
  }
  return map.size ? map : null
}

/**
 * Read/cache the collector's universe.json. Returns a Map base -> record, or
 * null when no readable file exists yet. Never throws.
 */
export function loadFullmarketUniverse() {
  for (const file of fullmarketUniverseCandidates()) {
    if (!existsSync(file)) continue
    let stat = null
    try { stat = statSync(file) } catch { continue }
    if (CACHE.entries && CACHE.file === file && CACHE.mtimeMs === stat.mtimeMs && CACHE.size === stat.size) return CACHE.entries
    try {
      const payload = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
      const entries = parseUniverse(payload)
      if (!entries) continue
      CACHE.file = file
      CACHE.mtimeMs = stat.mtimeMs
      CACHE.size = stat.size
      CACHE.entries = entries
      return entries
    } catch {
      // Corruption / half-written file: try the next candidate; keep the old cache out of the way.
      continue
    }
  }
  return null
}

/**
 * D-01 `{ market, kind, zh? }` for a fullmarket base. universe.json wins, then
 * the embedded stock/ETF/commodity lists. Returns null for anything unknown so
 * callers can keep the legacy "unknown *USDT is crypto" default.
 */
export function classifyBase(base) {
  const b = normalizeBase(base)
  if (!b) return null
  const dynamic = loadFullmarketUniverse()
  const hit = dynamic?.get(b)
  if (hit) return { market: hit.market, kind: hit.kind, zh: hit.zh }
  const stat = classifyStatic(b)
  if (stat) return { ...stat, zh: ZH[b] ?? b }
  return null
}

/** Is this base in the OKX fullmarket catalog (universe.json or embedded sample/lists)? */
export function isFullmarketBase(base) {
  const b = normalizeBase(base)
  if (!b) return false
  const dynamic = loadFullmarketUniverse()
  if (dynamic?.has(b)) return true
  return STOCK_BASES.has(b) || ETF_BASES.has(b) || COMMODITY_BASES.has(b)
}

/** `RKLBUSDT` / `RKLB-USDT-SWAP` -> true when the base belongs to the OKX fullmarket catalog. */
export function isFullmarketSymbol(symbol) {
  return isFullmarketBase(symbol)
}

function listOfSymbols(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') return value.split(/[,\s]+/).filter(Boolean)
  if (value && typeof value === 'object') {
    for (const key of ['symbols', 'universe', 'keys', 'assets']) {
      if (Array.isArray(value[key])) return value[key]
    }
    return Object.keys(value)
  }
  return null
}

/**
 * Bases the deployed macro model covers, read from `deploy.symbols` (or
 * `deploy.universe`) and normalised to OKX bases:
 *   ['RKLBUSDT', 'orcl', 'SOXL-USDT-SWAP', { key: 'XAUUSDT' }] -> ['RKLB','ORCL','SOXL','XAU']
 * Returns null when the deploy has no usable list (old 4-coin deploy) so
 * callers fall back to the legacy MTF bases. Tolerant of a comma string or an
 * object keyed by symbol; ignores entries that cannot be a base token.
 */
export function macroDeployBases(deploy) {
  if (!deploy || typeof deploy !== 'object') return null
  for (const value of [deploy.symbols, deploy.universe]) {
    const list = listOfSymbols(value)
    if (!list || !list.length) continue
    const out = []
    const seen = new Set()
    for (const item of list) {
      const base = normalizeBase(item)
      if (!base || seen.has(base)) continue
      seen.add(base)
      out.push(base)
    }
    if (out.length) return out
  }
  return null
}

/** Keys of the collector's universe.json when it exists; null when it does not. */
export function fullmarketUniverseKeys() {
  const dynamic = loadFullmarketUniverse()
  if (!dynamic || !dynamic.size) return null
  return [...dynamic.keys()].map(base => `${base}USDT`)
}

/**
 * Decide which pool `start-paper` should write for the given engine.
 *
 * - explicit `--symbols` always wins (any OKX base: RKLB/ORCL/SOXL/XAU/...);
 * - non-macro engines keep the legacy 4 MTF bases when no list is given
 *   (their model coverage is still BTC/ETH/SOL/BNB);
 * - macro with a deploy that lists `symbols` uses that list (the deployed
 *   full-market model's coverage);
 * - macro with an old 4-coin deploy but a fullmarket pool already in config
 *   (or a collector universe.json) keeps/uses the full-market pool instead of
 *   overwriting it with 4 coins;
 * - old 4-coin deploy with no fullmarket signal at all keeps the old 4-coin
 *   behaviour byte-for-byte.
 *
 * Pure: deploy / config / fullmarket keys are passed in, so the control script
 * and tests use the same decision.
 */
export function resolveStartPaperUniverse({
  engine = 'yuanshi',
  explicitBases = null,
  deploy = null,
  configUniverse = [],
  fullmarketKeys = null,
  legacyBases = ['BTC', 'ETH', 'SOL', 'BNB'],
} = {}) {
  const legacy = normalizeUniverseKeys((Array.isArray(legacyBases) ? legacyBases : []).map(base => `${normalizeBase(base)}USDT`))
  const explicit = normalizeUniverseKeys((Array.isArray(explicitBases) ? explicitBases : []).map(base => `${normalizeBase(base)}USDT`))
  if (explicit.length) return { universe: explicit, source: 'explicit' }
  if (engine !== 'macro') return { universe: legacy, source: 'legacy-mtf' }
  const fromDeploy = macroDeployBases(deploy)
  if (fromDeploy?.length) {
    return { universe: normalizeUniverseKeys(fromDeploy.map(base => `${base}USDT`)), source: 'macro-deploy' }
  }
  const current = normalizeUniverseKeys(configUniverse)
  const looksFullmarket = key => {
    const base = normalizeBase(key)
    if (!base) return false
    if (SAMPLE_BASES.has(base)) return true
    if (LEGACY_POOL_BASES.has(base)) return false
    return isFullmarketBase(base)
  }
  if (current.some(looksFullmarket)) {
    return { universe: current, source: 'config-fullmarket' }
  }
  if (Array.isArray(fullmarketKeys) && fullmarketKeys.length) {
    return { universe: normalizeUniverseKeys(fullmarketKeys), source: 'fullmarket' }
  }
  return { universe: legacy, source: 'legacy-mtf' }
}

/**
 * D-01 instrument definitions for the fullmarket pool, for the UI pool list /
 * library. Uses universe.json when present, merged with the embedded sample
 * (so the required names are never missing from a partial file). Ordered:
 * universe.json order first, then sample-only entries.
 */
export function fullmarketDefs() {
  const out = []
  const seen = new Set()
  const push = (base, cls, label, zh) => {
    if (!base || seen.has(base)) return
    seen.add(base)
    out.push({
      key: `${base}USDT`,
      label: label ?? base,
      zh: zh ?? ZH[base] ?? base,
      market: cls.market,
      kind: cls.kind,
      symbol: `${base}USDT`,
    })
  }
  const dynamic = loadFullmarketUniverse()
  if (dynamic) {
    for (const entry of dynamic.values()) {
      push(entry.base, { market: entry.market, kind: entry.kind }, entry.label, entry.zh)
    }
  }
  for (const def of FULLMARKET_SAMPLE) push(normalizeBase(def.key), { market: def.market, kind: def.kind }, def.label, def.zh)
  return out
}

export default {
  ETF_BASES,
  COMMODITY_BASES,
  STOCK_BASES,
  FULLMARKET_SAMPLE,
  MAX_UNIVERSE_KEYS,
  normalizeUniverseKeys,
  normalizeBase,
  baseOf,
  classifyKind,
  classifyBase,
  isFullmarketBase,
  isFullmarketSymbol,
  macroDeployBases,
  fullmarketUniverseKeys,
  resolveStartPaperUniverse,
  fullmarketUniverseCandidates,
  loadFullmarketUniverse,
  fullmarketDefs,
  resetFullmarketCacheForTests,
}
