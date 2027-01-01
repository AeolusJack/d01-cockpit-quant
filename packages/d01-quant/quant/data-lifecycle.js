/**
 * Hot/cold data lifecycle for the local quantitative state.
 *
 * Hot data is the working set that the cockpit and scheduler still need:
 * recent events, current decisions, experiences and live evidence. Its size
 * is bounded (default 5 GB). Older raw events are extracted into compact
 * training features, compressed into the cold store, and only then removed
 * from the hot database. Cold history is append-only and may live on an
 * external disk via D01_COLD_DIR.
 */
import { createHash } from 'node:crypto'
import { createGzip, createGunzip, gunzipSync } from 'node:zlib'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { stateDir, coldDir } from './paths.js'
import { memoryDb, memoryPath } from './memory/store.js'
import { retentionStatus } from './retention.js'

export const DEFAULT_HOT_CAP_GB = 5
export const DEFAULT_RETENTION_DAYS = 90
export const DEFAULT_SNAPSHOT_RETENTION_DAYS = 14
const BYTES_PER_GB = 1024 * 1024 * 1024

function listFiles(dir) {
  if (!existsSync(dir)) return []
  const out = []
  const walk = current => {
    for (const name of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, name.name)
      if (name.isDirectory()) walk(full)
      else if (name.isFile()) out.push(full)
    }
  }
  walk(dir)
  return out
}

function bytesOf(dir, exclude = null) {
  const root = resolve(dir)
  return listFiles(dir).reduce((sum, file) => {
    if (exclude && resolve(file).startsWith(resolve(exclude) + '/')) return sum
    return sum + statSync(file).size
  }, 0)
}

export function storagePaths() {
  const hot = stateDir()
  const cold = resolve(coldDir())
  return { hot, cold, db: memoryPath(), coldInsideHot: cold.startsWith(resolve(hot) + '/') }
}

/** Bytes currently occupied by hot state (the cold store is excluded). */
export function hotBytes() {
  const paths = storagePaths()
  return bytesOf(paths.hot, paths.coldInsideHot ? paths.cold : null)
}

export function coldBytes() {
  const paths = storagePaths()
  return existsSync(paths.cold) ? bytesOf(paths.cold) : 0
}

function manifestPath() {
  return join(coldDir(), 'manifest.json')
}

const EMPTY_MANIFEST = { version: 1, updatedAt: null, totals: { events: 0, features: 0, training: 0 }, files: [] }

export function readManifest() {
  try {
    return { ...EMPTY_MANIFEST, ...JSON.parse(readFileSync(manifestPath(), 'utf8')) }
  } catch {
    return { ...EMPTY_MANIFEST }
  }
}

function writeManifest(manifest) {
  const dir = coldDir()
  mkdirSync(dir, { recursive: true })
  const file = manifestPath()
  const tmp = `${file}.tmp-${process.pid}`
  manifest.updatedAt = Date.now()
  writeFileSync(tmp, JSON.stringify(manifest, null, 2))
  renameSync(tmp, file)
}

function shaFile(file) {
  const hash = createHash('sha256')
  hash.update(readFileSync(file))
  return hash.digest('hex')
}

function ensureCold() {
  const dir = coldDir()
  mkdirSync(join(dir, 'events'), { recursive: true })
  mkdirSync(join(dir, 'features'), { recursive: true })
  mkdirSync(join(dir, 'training'), { recursive: true })
  return dir
}

function gzipText(text, file) {
  return new Promise((resolvePromise, reject) => {
    const stream = createWriteStream(file)
    stream.on('error', reject)
    stream.on('finish', resolvePromise)
    const zip = createGzip({ level: 6 })
    zip.pipe(stream)
    zip.end(text)
  })
}

function extractFeatures(row) {
  let payload
  try { payload = JSON.parse(row.payload ?? '{}') } catch { return [] }
  if (!Array.isArray(payload.instruments)) return []
  const ts = Number(payload.ts ?? row.occurred_at) || row.occurred_at
  return payload.instruments.map(inst => ({
    ts,
    key: inst.key,
    market: inst.market,
    kind: inst.kind,
    price: inst.price,
    pct24: inst.pct24,
    regime: inst.regime,
    net: inst.signal?.net,
    direction: inst.signal?.direction,
    rsi: inst.features?.rsi,
    adx: inst.features?.adx,
    atrPct: inst.features?.atrPct,
    ret6: inst.features?.ret6,
    ret24: inst.features?.ret24,
    contributions: (inst.signal?.contributions ?? []).map(c => [c.id, c.score]),
  })).filter(row => row.key && Number.isFinite(row.ts))
}

function tableRows(db, limit, cutoff, snapshotCutoff = cutoff, snapshotOnly = false) {
  if (snapshotOnly) {
    return db.prepare(`SELECT rowid, * FROM memory_events WHERE type = 'market.snapshot' AND occurred_at < ? ORDER BY occurred_at ASC, rowid ASC LIMIT ?`).all(snapshotCutoff, limit)
  }
  return db.prepare(`SELECT rowid, * FROM memory_events
    WHERE (type = 'market.snapshot' AND occurred_at < ?) OR (type <> 'market.snapshot' AND occurred_at < ?)
    ORDER BY occurred_at ASC, rowid ASC LIMIT ?`).all(snapshotCutoff, cutoff, limit)
}

/** Archive one batch; returns null when nothing is eligible. */
export async function archiveBatch(db, { limit = 300, cutoff = Date.now(), snapshotCutoff = cutoff, snapshotOnly = false, kind = 'events' } = {}) {
  const rows = tableRows(db, limit, cutoff, snapshotCutoff, snapshotOnly)
  if (!rows.length) return { rows: 0, bytes: 0, features: 0 }
  const dir = ensureCold()
  const first = rows[0].occurred_at
  const last = rows[rows.length - 1].occurred_at
  const day = new Date(first).toISOString().slice(0, 10)
  const tag = `${kind}-${day}-${first}-${rows.length}-${process.pid}`
  const eventFile = join(dir, 'events', `${tag}.jsonl.gz`)
  const featureFile = join(dir, 'features', `${tag}.features.jsonl.gz`)
  const raw = rows.map(row => JSON.stringify({
    event_id: row.event_id, type: row.type, schema_version: row.schema_version,
    occurred_at: row.occurred_at, observed_at: row.observed_at, run_id: row.run_id,
    trace_id: row.trace_id, environment: row.environment, instrument: row.instrument,
    regime: row.regime, strategy_id: row.strategy_id, model: row.model,
    status: row.status, availability: row.availability, source: row.source,
    payload: row.payload, payload_hash: row.payload_hash, legacy: row.legacy,
    created_at: row.created_at,
  })).join('\n') + '\n'
  await gzipText(raw, eventFile)
  const features = rows.filter(row => row.type === 'market.snapshot').flatMap(extractFeatures)
  let featureCount = 0
  if (features.length) {
    await gzipText(features.map(row => JSON.stringify(row)).join('\n') + '\n', featureFile)
    featureCount = features.length
  }

  const manifest = readManifest()
  const eventEntry = { id: tag, kind, tier: 'cold', path: relative(dir, eventFile), rows: rows.length, from: first, to: last, bytes: statSync(eventFile).size, sha256: shaFile(eventFile), createdAt: Date.now() }
  manifest.files.push(eventEntry)
  manifest.totals.events = (manifest.totals.events ?? 0) + rows.length
  if (featureCount) {
    manifest.files.push({ id: `${tag}-features`, kind: 'market-features', tier: 'cold', path: relative(dir, featureFile), rows: featureCount, from: first, to: last, bytes: statSync(featureFile).size, sha256: shaFile(featureFile), source: eventEntry.path, createdAt: Date.now() })
    manifest.totals.features = (manifest.totals.features ?? 0) + featureCount
  }
  writeManifest(manifest)

  const ids = rows.map(row => row.event_id)
  const remove = db.prepare(`DELETE FROM memory_events WHERE event_id = ?`)
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const id of ids) remove.run(id)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return { rows: rows.length, bytes: eventEntry.bytes + (featureCount ? manifest.files[manifest.files.length - 1].bytes : 0), features: featureCount, from: first, to: last, files: [eventEntry.path, featureCount ? relative(dir, featureFile) : null].filter(Boolean) }
}

export async function archiveOlderThan({ db = memoryDb(), retentionDays = DEFAULT_RETENTION_DAYS, snapshotRetentionDays = DEFAULT_SNAPSHOT_RETENTION_DAYS, batch = 300, maxBatches = 1000, cutoff = null, snapshotCutoff = null, snapshotOnly = false } = {}) {
  const limit = cutoff ?? Date.now() - retentionDays * 86400000
  const snapLimit = snapshotCutoff ?? Date.now() - snapshotRetentionDays * 86400000
  let rows = 0, features = 0, bytes = 0, batches = 0, from = null, to = null
  while (batches < maxBatches) {
    const result = await archiveBatch(db, { limit: batch, cutoff: limit, snapshotCutoff: snapLimit, snapshotOnly })
    if (!result.rows) break
    rows += result.rows; features += result.features; bytes += result.bytes; batches += 1
    from = from == null ? result.from : Math.min(from, result.from)
    to = to == null ? result.to : Math.max(to, result.to)
  }
  return { rows, features, bytes, batches, from, to }
}

/** Load archived raw events on demand. Cold files stay compressed until a view asks for a time/type window. */
export async function queryCold({ from = 0, to = Date.now(), type = '', q = '', limit = 200 } = {}) {
  const manifest = readManifest()
  const files = manifest.files
    .filter(file => file.kind === 'events' && file.path && file.to >= from && file.from <= to)
    .sort((a, b) => b.from - a.from)
  const max = Math.max(1, Math.min(Number(limit) || 200, 1000))
  const rows = []
  let scanned = 0
  let matched = 0
  for (const file of files) {
    const full = join(coldDir(), file.path)
    if (!existsSync(full)) continue
    let text = ''
    try { text = gunzipSync(readFileSync(full)).toString('utf8') } catch { continue }
    for (const line of text.split('\n')) {
      if (!line) continue
      scanned += 1
      let row
      try { row = JSON.parse(line) } catch { continue }
      if (row.occurred_at < from || row.occurred_at > to) continue
      if (type && row.type !== type) continue
      if (q && !JSON.stringify(row).toLowerCase().includes(String(q).toLowerCase())) continue
      matched += 1
      if (rows.length < max) rows.push(row)
    }
    if (rows.length >= max) break
  }
  return { ok: true, rows, scanned, matched, files: files.length, limit: max }
}

export function storageStatus() {
  const paths = storagePaths()
  const manifest = readManifest()
  const db = memoryDb()
  const now = Date.now()
  const total = db.prepare('SELECT count(*) AS n, round(sum(length(payload))/1024.0/1024.0,1) AS mb FROM memory_events').get()
  const eligibleSnapshots = db.prepare("SELECT count(*) AS n, round(sum(length(payload))/1024.0/1024.0,1) AS mb FROM memory_events WHERE type = 'market.snapshot' AND occurred_at < ?").get(now - DEFAULT_SNAPSHOT_RETENTION_DAYS * 86400000)
  const eligibleHistory = db.prepare("SELECT count(*) AS n, round(sum(length(payload))/1024.0/1024.0,1) AS mb FROM memory_events WHERE type <> 'market.snapshot' AND occurred_at < ?").get(now - DEFAULT_RETENTION_DAYS * 86400000)
  let retention = null
  try { retention = retentionStatus({ now }) } catch (error) { retention = { ok: false, error: String(error?.message ?? error).slice(0, 120) } }
  return {
    ok: true,
    hotDir: paths.hot,
    hotBytes: hotBytes(),
    hotCapGb: DEFAULT_HOT_CAP_GB,
    hotEvents: total.n,
    hotPayloadMb: total.mb ?? 0,
    eligibleEvents: (eligibleSnapshots.n ?? 0) + (eligibleHistory.n ?? 0),
    eligiblePayloadMb: Number(((eligibleSnapshots.mb ?? 0) + (eligibleHistory.mb ?? 0)).toFixed(1)),
    eligibleSnapshots: eligibleSnapshots.n ?? 0,
    eligibleHistory: eligibleHistory.n ?? 0,
    coldDir: paths.cold,
    coldBytes: coldBytes(),
    cold: manifest.totals,
    coldFiles: manifest.files.length,
    lastMaintenance: manifest.updatedAt,
    retentionDays: DEFAULT_RETENTION_DAYS,
    snapshotRetentionDays: DEFAULT_SNAPSHOT_RETENTION_DAYS,
    // task-49: compact hot/warm/cold/archive summary + lastRun/nextDue/policy (no raw log list)
    retention,
  }
}

export async function maintain({ hotCapGb = DEFAULT_HOT_CAP_GB, retentionDays = DEFAULT_RETENTION_DAYS, snapshotRetentionDays = DEFAULT_SNAPSHOT_RETENTION_DAYS, vacuum = true, force = false, batch = 300 } = {}) {
  const db = memoryDb()
  const before = hotBytes()
  const cap = hotCapGb * BYTES_PER_GB
  const cutoff = Date.now() - retentionDays * 86400000
  let result = await archiveOlderThan({ db, retentionDays, snapshotRetentionDays, batch, maxBatches: 100000 })
  // If the hot store is still over its cap, move the oldest remaining raw
  // snapshots first; decisions/experiences stay hot longer.
  if (hotBytes() > cap) {
    const extra = await archiveOlderThan({ db, cutoff: 0, snapshotCutoff: Date.now() - 2 * 86400000, snapshotOnly: true, batch, maxBatches: 100000 })
    result = { ...result, rows: result.rows + extra.rows, features: result.features + extra.features, bytes: result.bytes + extra.bytes, batches: result.batches + extra.batches }
  }
  let vacuumed = false
  if (vacuum && result.rows > 0) {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      db.exec('VACUUM')
      // VACUUM itself writes pages through the WAL; checkpoint again so the
      // hot size immediately reflects the smaller database.
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      vacuumed = true
    } catch { /* vacuum is best-effort; rows are already safe in cold */ }
  }
  return {
    ok: true,
    before,
    after: hotBytes(),
    archivedEvents: result.rows,
    archivedFeatures: result.features,
    archivedBytes: result.bytes,
    vacuumed,
    storage: storageStatus(),
  }
}

export function trainingInfo() {
  const manifest = readManifest()
  const files = manifest.files.filter(file => file.kind === 'market-features' || file.kind === 'training')
  return { ok: true, dir: join(coldDir(), 'training'), files: files.map(file => ({ path: file.path, rows: file.rows, bytes: file.bytes, from: file.from, to: file.to })), rows: files.reduce((sum, file) => sum + (file.rows ?? 0), 0) }
}

async function readGzLines(file, limit, write) {
  let count = 0
  const gunzip = createGunzip()
  const input = createReadStream(file)
  input.pipe(gunzip)
  let buffer = ''
  for await (const chunk of gunzip) {
    buffer += chunk.toString('utf8')
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line) {
        await write(line)
        count += 1
        if (limit && count >= limit) { input.destroy(); gunzip.destroy(); return count }
      }
    }
  }
  if (buffer.trim()) { await write(buffer.trim()); count += 1 }
  return count
}

export async function exportTraining({ limit = 100000 } = {}) {
  const manifest = readManifest()
  const files = manifest.files.filter(file => file.kind === 'market-features')
  if (!files.length) return { ok: false, error: '还没有冷特征数据；先整理历史数据' }
  const dir = ensureCold()
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13)
  const out = join(dir, 'training', `dataset-${stamp}.jsonl.gz`)
  const zip = createGzip({ level: 6 })
  const stream = createWriteStream(out)
  zip.pipe(stream)
  let rows = 0
  for (const file of files) {
    if (rows >= limit) break
    const full = join(dir, file.path)
    if (!existsSync(full)) continue
    rows += await readGzLines(full, limit - rows, async line => { zip.write(line + '\n') })
  }
  zip.end()
  await new Promise((resolvePromise, reject) => { stream.on('finish', resolvePromise); stream.on('error', reject) })
  const entry = { id: `training-${stamp}`, kind: 'training', tier: 'cold', path: relative(dir, out), rows, bytes: statSync(out).size, from: files[0]?.from ?? null, to: files[files.length - 1]?.to ?? null, sha256: shaFile(out), createdAt: Date.now() }
  manifest.files.push(entry); manifest.totals.training = (manifest.totals.training ?? 0) + rows; writeManifest(manifest)
  return { ok: true, path: out, rows, bytes: entry.bytes, files: files.length, limit }
}
