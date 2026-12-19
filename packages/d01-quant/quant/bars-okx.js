/**
 * OKX SWAP 1h data path for the full-market paper pool (task-55).
 *
 * Two real OKX-SWAP sources, both `source:'okx-swap'`:
 *   1. The collector's authoritative snapshot `fullmarket-live-data/bars/<SYM>.npz`
 *      (written by the fullmarket 4h refresh; same tape the macro forecasts were
 *      trained/served on).  Used ONLY for paper, and only while the snapshot is
 *      fresh (< 2h, matching `usableMark`); it is a real 1h OHLCV series, never a
 *      daily proxy.  Never used for live execution prices.
 *   2. OKX public `candles` / `history-candles` over SWAP instIds, with a shared
 *      token bucket (8 req/s, burst 4) and 429/50011 backoff.  The old code fired
 *      172 requests at concurrency 6 (~20 req/s) → OKX throttled → most symbols
 *      silently fell back to Binance spot / Tencent daily.
 *
 * The snapshot reader is read-only.  It understands the collector `.npz` layout
 * (`ts_ms/open/high/low/close/volBase/volQuote/...`) plus `.jsonl` / `.json`
 * variants so tests and future collector changes do not depend on one format.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { json } from '../net.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')
const HARNESS_ROOT = resolve(REPO_ROOT, '..', '..')

const OKX_BASE = 'https://www.okx.com/api/v5/market'

// ---------------------------------------------------------------------------
// env helpers
// ---------------------------------------------------------------------------
function envNum(name, fallback, { min = -Infinity, max = Infinity } = {}) {
  const raw = String(process.env[name] ?? '').trim()
  if (!raw) return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

/** Where the collector writes its authoritative live bars (paper only). */
export function fullmarketLiveDir() {
  const explicit = String(process.env.D01_FULLMARKET_LIVE_DIR ?? '').trim()
  if (explicit) return isAbsolute(explicit) ? explicit : resolve(REPO_ROOT, explicit)
  const fmDir = String(process.env.D01_FULLMARKET_DIR ?? '').trim()
  if (fmDir) {
    const dir = isAbsolute(fmDir) ? fmDir : resolve(REPO_ROOT, fmDir)
    // D01_FULLMARKET_DIR may point at either the seed or the live out-dir; prefer live.
    if (existsSync(join(dir, 'refresh_status.json'))) return dir
    const sibling = resolve(dir, '..', 'fullmarket-live-data')
    if (existsSync(join(sibling, 'bars'))) return sibling
    return dir
  }
  // Installed app: HARNESS_ROOT resolves under resources/ (not C:\deepseek-harness),
  // so a dev-relative default misses the collector's live snapshot and silently
  // falls back to Binance/spot/Tencent daily (the 1.0.64/1.0.66 paper degraded
  // symptom). Pick the first existing real location, mirroring models/util.mjs.
  const candidates = [
    join(HARNESS_ROOT, 'fullmarket-live-data'),
    'C:\\deepseek-harness\\fullmarket-live-data',
    join(homedir(), 'deepseek-harness', 'fullmarket-live-data'),
  ]
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'bars')) || existsSync(join(candidate, 'refresh_status.json'))) return candidate
  }
  return join(HARNESS_ROOT, 'fullmarket-live-data')
}

// ---------------------------------------------------------------------------
// OKX pacing / retries (public endpoints: ~20 req / 2s per IP)
// ---------------------------------------------------------------------------
let bucket = null
const stats = { requests: 0, retries: 0, rateLimitHits: 0, lastError: null, sleptMs: 0 }

function bucketOf() {
  if (!bucket) {
    const rate = envNum('D01_OKX_RPS', 8, { min: 0.5, max: 40 })
    const burst = envNum('D01_OKX_BURST', 4, { min: 1, max: 20 })
    bucket = { rate, burst, tokens: burst, last: Date.now() }
  }
  return bucket
}

export function resetOkxPacingForTests() {
  bucket = null
  stats.requests = 0; stats.retries = 0; stats.rateLimitHits = 0; stats.lastError = null; stats.sleptMs = 0
}

export function okxStats() {
  return { ...stats, bucket: bucket ? { rate: bucket.rate, burst: bucket.burst, tokens: Number(bucket.tokens.toFixed(2)) } : null }
}

const defaultSleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))

async function takeToken({ now = Date.now, sleep = defaultSleep } = {}) {
  const b = bucketOf()
  for (let guard = 0; guard < 1000; guard += 1) {
    const t = now()
    const elapsed = Math.max(0, t - b.last) / 1000
    b.tokens = Math.min(b.burst, b.tokens + elapsed * b.rate)
    b.last = t
    if (b.tokens >= 1) { b.tokens -= 1; return }
    const wait = Math.max(10, Math.ceil(((1 - b.tokens) / b.rate) * 1000) + 5)
    stats.sleptMs += wait
    await sleep(wait)
  }
}

const RETRYABLE_CODE = new Set(['50011', '50013', '50026', '50004', '50005'])
const RETRYABLE_MSG = /upstream (429|500|502|503|504)|too many requests|rate limit|timed? ?out|timeout|network failed|fetch failed|ECONN|ETIMEDOUT|EAI_AGAIN|socket|50011|50013|50026/i

function isRetryable(error) {
  return RETRYABLE_MSG.test(String(error?.message ?? error))
}

function backoffMs(attempt) {
  return Math.min(4000, 300 * (2 ** attempt)) + Math.floor(Math.random() * 150)
}

/**
 * One OKX public request with token-bucket pacing + transient/429 retry.
 * `fetchJson/sleep/now` are injectable for offline tests.
 */
async function okxJson(url, { fetchJson = json, sleep = defaultSleep, now = Date.now, retries = envNum('D01_OKX_RETRIES', 3, { min: 0, max: 6 }) } = {}) {
  let lastError = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    await takeToken({ now, sleep })
    stats.requests += 1
    try {
      const raw = await fetchJson(url, { timeout: 12000, useProxy: true })
      const code = raw && raw.code != null ? String(raw.code) : '0'
      if (code !== '0') {
        const error = new Error(`okx klines: ${raw?.msg ?? code} (code ${code})`)
        error.okxCode = code
        if (RETRYABLE_CODE.has(code)) { stats.rateLimitHits += 1; throw error }
        throw Object.assign(error, { nonRetryable: true })
      }
      return raw
    } catch (error) {
      lastError = error
      if (error?.nonRetryable || !isRetryable(error) || attempt >= retries) break
      stats.retries += 1
      if (error?.okxCode || /429|too many requests/i.test(String(error?.message ?? ''))) stats.rateLimitHits += 1
      const wait = backoffMs(attempt)
      stats.sleptMs += wait
      await sleep(wait)
    }
  }
  stats.lastError = String(lastError?.message ?? lastError).slice(0, 240)
  throw lastError ?? new Error('okx request failed')
}

/** Map OKX candles payload → D-01 rows [[ts,o,h,l,c,vol,meta], …] ascending. */
export function parseOkxCandles(raw, { instId = '', source = 'okx-swap' } = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('okx klines: unexpected payload')
  if (raw.code != null && String(raw.code) !== '0') throw new Error(`okx klines: ${raw.msg ?? raw.code}`)
  const rows = (Array.isArray(raw.data) ? raw.data : []).map(row => {
    const n = row.map(Number)
    if (![0, 1, 2, 3, 4].every(i => Number.isFinite(n[i])) || !(n[4] > 0)) return null
    const confirm = row[8] == null ? null : String(row[8])
    return [n[0], n[1], n[2], n[3], n[4], Number.isFinite(n[5]) ? n[5] : 0, { source, instId, confirm }]
  }).filter(Boolean)
  rows.sort((a, b) => a[0] - b[0])
  return rows
}

/**
 * Direct OKX SWAP candles (1h default; supports 1d for the classic slow tape).
 * 1h limit <= 300 is one `candles` page; larger limits continue on history-candles.
 */
export async function okxSwapBars(symbol, interval = '1h', limit = 300, { endTime = null, fetchJson = json, sleep = defaultSleep, now = Date.now } = {}) {
  const base = /^([A-Z0-9]+)USDT$/.exec(String(symbol ?? '').toUpperCase())?.[1]
  if (!base) throw new Error(`not an OKX swap symbol: ${symbol}`)
  const instId = `${base}-USDT-SWAP`
  const bar = String(interval).toUpperCase() === '1H' ? '1H' : String(interval).toUpperCase()
  const want = Math.max(1, Math.min(600, Math.round(Number(limit) || 300)))
  const out = []
  let after = endTime == null ? null : Number(endTime)
  let first = endTime == null
  let pages = 0
  while (out.length < want && pages < 6) {
    pages += 1
    const path = first ? 'candles' : 'history-candles'
    const url = `${OKX_BASE}/${path}?instId=${instId}&bar=${bar}&limit=300${after ? `&after=${after}` : ''}`
    const raw = await okxJson(url, { fetchJson, sleep, now })
    const rows = parseOkxCandles(raw, { instId })
    if (!rows.length) break
    out.unshift(...rows)
    first = false
    if (rows.length < 200) break
    after = rows[0][0]
  }
  return out.sort((a, b) => a[0] - b[0]).slice(-want)
}

// ---------------------------------------------------------------------------
// Collector authoritative snapshot reader (NPZ / JSONL / JSON) — paper only
// ---------------------------------------------------------------------------

function parseNpy(buf) {
  if (buf.length < 10 || buf[0] !== 0x93 || buf.toString('latin1', 1, 6) !== 'NUMPY') throw new Error('not an npy payload')
  const major = buf[6]
  const headerLen = major === 1 ? buf.readUInt16LE(8) : buf.readUInt32LE(8)
  const headerStart = major === 1 ? 10 : 12
  const header = buf.toString('latin1', headerStart, headerStart + headerLen)
  const descr = /'descr':\s*'([^']+)'/.exec(header)?.[1] ?? ''
  const fortran = /'fortran_order':\s*(True|False)/.exec(header)?.[1] === 'True'
  const shapeTxt = /'shape':\s*\(([^)]*)\)/.exec(header)?.[1] ?? ''
  const shape = shapeTxt.split(',').map(s => s.trim()).filter(Boolean).map(Number)
  const dataStart = headerStart + headerLen
  const endian = descr[0] === '>' ? 'BE' : 'LE'
  const kind = descr[1]
  const size = Number(descr.slice(2)) || 0
  // Decode numeric arrays; unicode metadata (`venue`,`source`) is not needed here.
  const readOne = (off) => {
    if (kind === 'f' && size === 8) return endian === 'BE' ? buf.readDoubleBE(off) : buf.readDoubleLE(off)
    if (kind === 'f' && size === 4) return endian === 'BE' ? buf.readFloatBE(off) : buf.readFloatLE(off)
    if (kind === 'i' && size === 8) return Number(endian === 'BE' ? buf.readBigInt64BE(off) : buf.readBigInt64LE(off))
    if (kind === 'i' && size === 4) return endian === 'BE' ? buf.readInt32BE(off) : buf.readInt32LE(off)
    if (kind === 'i' && size === 2) return endian === 'BE' ? buf.readInt16BE(off) : buf.readInt16LE(off)
    if (kind === 'i' && size === 1) return buf.readInt8(off)
    if (kind === 'u' && size === 8) return Number(endian === 'BE' ? buf.readBigUInt64BE(off) : buf.readBigUInt64LE(off))
    if (kind === 'u' && size === 4) return endian === 'BE' ? buf.readUInt32BE(off) : buf.readUInt32LE(off)
    if (kind === 'u' && size === 2) return endian === 'BE' ? buf.readUInt16BE(off) : buf.readUInt16LE(off)
    if (kind === 'u' && size === 1) return buf.readUInt8(off)
    if (kind === 'b' && size === 1) return buf.readUInt8(off)
    return null
  }
  if (kind === 'U' || kind === 'S') return { shape, scalar: true, value: null }
  if (!shape.length) return { shape, scalar: true, value: readOne(dataStart) }
  if (shape.length !== 1) {
    // Only 1-D vectors are used by the collector bars; return the first row for 2-D.
    const n = shape[shape.length - 1]
    const vals = []
    for (let i = 0; i < n; i += 1) vals.push(readOne(dataStart + i * size))
    return { shape, scalar: false, values: vals }
  }
  const n = shape[0]
  if (fortran) {
    const vals = []
    for (let i = 0; i < n; i += 1) vals.push(readOne(dataStart + i * size))
    return { shape, scalar: false, values: vals }
  }
  const vals = new Array(n)
  for (let i = 0; i < n; i += 1) vals[i] = readOne(dataStart + i * size)
  return { shape, scalar: false, values: vals }
}

/** Minimal ZIP (stored/deflated) reader sufficient for numpy `.npz`. */
export function readNpz(file) {
  const buf = readFileSync(file)
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error(`npz: no end-of-central-directory (${file})`)
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = {}
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('npz: bad central directory')
    const method = buf.readUInt16LE(p + 10)
    const csize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOff = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen).replace(/\\/g, '/')
    p += 46 + nameLen + extraLen + commentLen
    if (buf.readUInt32LE(localOff) !== 0x04034b50) continue
    const lName = buf.readUInt16LE(localOff + 26)
    const lExtra = buf.readUInt16LE(localOff + 28)
    const dataStart = localOff + 30 + lName + lExtra
    const comp = buf.subarray(dataStart, dataStart + csize)
    let raw
    try { raw = method === 0 ? comp : inflateRawSync(comp) } catch { continue }
    if (!name.endsWith('.npy')) continue
    try { out[name.replace(/\.npy$/, '')] = parseNpy(raw) } catch { /* skip bad member */ }
  }
  return out
}

const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null }

function rowsFromNpz(file) {
  const members = readNpz(file)
  const col = name => (members[name]?.values ?? null)
  const ts = col('ts_ms') ?? col('ts') ?? col('timestamps')
  if (!Array.isArray(ts) || !ts.length) throw new Error('npz: missing ts_ms')
  const open = col('open'); const high = col('high'); const low = col('low'); const close = col('close')
  if (![open, high, low, close].every(Array.isArray)) throw new Error('npz: missing OHLC arrays')
  const vol = col('volBase') ?? col('volume') ?? col('vol') ?? null
  const rows = []
  for (let i = 0; i < ts.length; i += 1) {
    const t = num(ts[i]); const o = num(open[i]); const h = num(high[i]); const l = num(low[i]); const c = num(close[i])
    if (t == null || !(c > 0) || o == null || h == null || l == null) continue
    rows.push([t, o, h, l, c, vol ? (num(vol[i]) ?? 0) : 0])
  }
  rows.sort((a, b) => a[0] - b[0])
  return rows
}

function rowsFromJsonPayload(payload) {
  const list = Array.isArray(payload) ? payload : (Array.isArray(payload?.rows) ? payload.rows : (Array.isArray(payload?.bars) ? payload.bars : []))
  const rows = []
  for (const row of list) {
    if (Array.isArray(row)) {
      const t = num(row[0]); if (t == null) continue
      const [o, h, l, c] = [1, 2, 3, 4].map(i => num(row[i]))
      if (o == null || h == null || l == null || !(c > 0)) continue
      rows.push([t, o, h, l, c, num(row[5]) ?? 0])
    } else if (row && typeof row === 'object') {
      const t = num(row.ts_ms ?? row.ts ?? row.openTime ?? row.timestamp)
      if (t == null) continue
      const o = num(row.open); const h = num(row.high); const l = num(row.low); const c = num(row.close)
      if (o == null || h == null || l == null || !(c > 0)) continue
      rows.push([t, o, h, l, c, num(row.volBase ?? row.volume ?? row.vol) ?? 0])
    }
  }
  rows.sort((a, b) => a[0] - b[0])
  return rows
}

const SNAPSHOT_CACHE = new Map()
const SNAPSHOT_MAX_ROWS = 800

function snapshotFileFor(symbol, dir) {
  const base = String(symbol ?? '').toUpperCase()
  for (const name of [`${base}.npz`, `${base}.jsonl`, `${base}.json`]) {
    const file = join(dir, 'bars', name)
    if (existsSync(file)) return { file, format: name.endsWith('.npz') ? 'npz' : name.endsWith('.jsonl') ? 'jsonl' : 'json' }
  }
  return null
}

function loadSnapshotFile(file, format) {
  let st
  try { st = statSync(file) } catch { return null }
  const hit = SNAPSHOT_CACHE.get(file)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.rows
  try {
    let rows
    if (format === 'npz') rows = rowsFromNpz(file)
    else if (format === 'jsonl') rows = rowsFromJsonPayload(readFileSync(file, 'utf8').split(/\r?\n/).filter(s => s.trim()).map(line => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean))
    else rows = rowsFromJsonPayload(JSON.parse(readFileSync(file, 'utf8')))
    if (!rows.length) return null
    SNAPSHOT_CACHE.set(file, { mtimeMs: st.mtimeMs, size: st.size, rows })
    if (SNAPSHOT_CACHE.size > 220) SNAPSHOT_CACHE.delete(SNAPSHOT_CACHE.keys().next().value)
    return rows
  } catch {
    return null
  }
}

/** Is the collector snapshot fresh enough to be a live-quality 1h tape? */
export function snapshotFreshness(rows, { now = Date.now(), maxAgeMs = null } = {}) {
  if (!Array.isArray(rows) || !rows.length) return { fresh: false, reason: 'empty', lastTs: null, ageMs: null }
  const lastTs = rows[rows.length - 1][0]
  const ageMs = now - lastTs
  const limitMs = maxAgeMs ?? envNum('D01_FULLMARKET_SNAPSHOT_MAX_AGE_SEC', 7200, { min: 600, max: 86_400 }) * 1000
  if (!Number.isFinite(lastTs)) return { fresh: false, reason: 'bad-ts', lastTs: null, ageMs: null }
  if (lastTs > now + 5 * 60_000) return { fresh: false, reason: 'future', lastTs, ageMs }
  if (ageMs >= limitMs) return { fresh: false, reason: 'stale', lastTs, ageMs, maxAgeMs: limitMs }
  return { fresh: true, reason: null, lastTs, ageMs, maxAgeMs: limitMs }
}

/**
 * Read the collector's authoritative fullmarket 1h bars for `symbol`.
 * Returns `{rows, origin:'fullmarket-live-data', lastTs, ageMs}` or null when
 * the snapshot is missing, unreadable, too short, or stale (>= 2h).
 * Reads are cached by file mtime/size.  PAPER ONLY — callers must not use this
 * for live execution prices.
 */
export function readFullmarketSnapshot(symbol, { limit = 300, now = Date.now(), dir = null, maxAgeMs = null } = {}) {
  const root = dir || fullmarketLiveDir()
  if (!root || !existsSync(root)) return null
  const found = snapshotFileFor(symbol, root)
  if (!found) return null
  const rows = loadSnapshotFile(found.file, found.format)
  if (!rows || rows.length < Math.min(60, limit)) return null
  const f = snapshotFreshness(rows, { now, maxAgeMs })
  if (!f.fresh) return null
  const tail = rows.slice(-Math.max(1, Math.min(SNAPSHOT_MAX_ROWS, limit)))
  const instId = `${String(symbol).toUpperCase().replace(/USDT$/, '')}-USDT-SWAP`
  return {
    rows: tail.map(r => [r[0], r[1], r[2], r[3], r[4], r[5], { source: 'okx-swap', origin: 'fullmarket-live-data', instId, confirm: r[0] === f.lastTs ? '0' : '1' }]),
    origin: 'fullmarket-live-data',
    file: found.file,
    lastTs: f.lastTs,
    ageMs: f.ageMs,
    count: tail.length,
  }
}

/** Read-only snapshot health summary (for probes / docs / diagnostics). */
export function fullmarketSnapshotInfo({ now = Date.now(), dir = null } = {}) {
  const root = dir || fullmarketLiveDir()
  if (!root || !existsSync(root)) return { dir: root, exists: false, fresh: false }
  let files = 0
  try { files = readdirSync(join(root, 'bars')).filter(n => /\.(npz|jsonl|json)$/.test(n)).length } catch { files = 0 }
  let lastTs = null
  try {
    const probe = snapshotFileFor('BTCUSDT', root) ?? snapshotFileFor('ETHUSDT', root)
    if (probe) { const rows = loadSnapshotFile(probe.file, probe.format); if (rows?.length) lastTs = rows[rows.length - 1][0] }
  } catch { /* best-effort */ }
  const f = snapshotFreshness(lastTs == null ? [] : [[lastTs]], { now })
  let refresh = null
  try { refresh = JSON.parse(readFileSync(join(root, 'refresh_status.json'), 'utf8')) } catch {}
  return {
    dir: root,
    exists: true,
    files,
    lastTs,
    ageMs: lastTs == null ? null : now - lastTs,
    fresh: f.fresh,
    reason: f.reason,
    refreshBoundary: refresh?.boundaryIso ?? null,
    refreshLatestClosed: refresh?.latestClosedIso ?? null,
    refreshTail: refresh?.tail?.kind ?? null,
  }
}
