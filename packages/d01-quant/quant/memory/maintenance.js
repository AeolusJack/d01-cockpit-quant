/**
 * 1.0.125 memory DB maintenance: compact oversized legacy payloads, prune old
 * high-frequency rows (snapshots/decisions), truncate WAL and optionally VACUUM.
 *
 * Context: memory.db reached 740MB + 562MB WAL after ~7 days:
 *  - market.snapshot: 811 rows × 345KB = 273MB (full 172-instrument payloads)
 *  - decision: 53.8k rows × 5.8KB = 305MB
 * New writes are slimmed (capture.js) and per-run sampled; this one-time pass
 * shrinks existing rows without touching execution orders/reviews/experiences.
 */
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from '../paths.js'
import { memoryDb, metaGet, metaSet, prune, sha } from './store.js'
import { slimDecisionPayload, slimSnapshotPayload } from './capture.js'

const bytesOf = file => { try { return existsSync(file) ? statSync(file).size : 0 } catch { return 0 } }
export function memoryDbBytes() {
  const dir = stateDir()
  return { db: bytesOf(join(dir, 'memory.db')), wal: bytesOf(join(dir, 'memory.db-wal')), shm: bytesOf(join(dir, 'memory.db-shm')) }
}

export function compactMemoryPayloads({ db = memoryDb(), force = false, now = Date.now() } = {}) {
  if (!force && metaGet(db, 'maintenance.payload_slim.v1')) return { skipped: true, changed: 0 }
  const rows = db.prepare("SELECT event_id, type, payload FROM memory_events WHERE type IN ('decision','market.snapshot')").all()
  const update = db.prepare('UPDATE memory_events SET payload = ?, payload_hash = ? WHERE event_id = ?')
  let changed = 0; let before = 0; let after = 0
  db.exec('BEGIN')
  try {
    for (const row of rows) {
      const raw = String(row.payload ?? '')
      before += raw.length
      let parsed = null
      try { parsed = JSON.parse(raw) } catch { parsed = null }
      const slim = parsed ? (row.type === 'market.snapshot' ? slimSnapshotPayload(parsed) : slimDecisionPayload(parsed)) : null
      const text = slim ? JSON.stringify(slim) : raw
      after += text.length
      if (text.length >= raw.length * 0.9) continue
      update.run(text, sha(text), row.event_id)
      changed += 1
    }
    metaSet(db, 'maintenance.payload_slim.v1', { at: now, changed, rows: rows.length })
    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw error
  }
  return { skipped: false, rows: rows.length, changed, payloadCharsBefore: before, payloadCharsAfter: after }
}

export function optimizeMemory({ db = memoryDb(), now = Date.now(), doPrune = true, compact = true, vacuum = true, keepTickDays = 5, keepDecisionDays = 7, forceCompact = false } = {}) {
  const before = memoryDbBytes()
  const pruned = doPrune ? prune(db, { keepTickDays, keepDecisionDays, keepDailyDays: 30 }) : null
  let compaction = null
  if (compact) compaction = compactMemoryPayloads({ db, now, force: forceCompact })
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* busy reader may delay */ }
  let vacuumed = false
  if (vacuum) {
    try { db.exec('VACUUM'); vacuumed = true; metaSet(db, 'maintenance.lastVacuumAt', now) } catch { /* busy → next run */ }
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* ignore */ }
  }
  metaSet(db, 'maintenance.lastAt', now)
  const after = memoryDbBytes()
  return {
    ok: true, at: now, pruned, compaction, vacuumed,
    beforeMB: Number(((before.db + before.wal) / 1048576).toFixed(1)),
    afterMB: Number(((after.db + after.wal) / 1048576).toFixed(1)),
    dbMB: Number((after.db / 1048576).toFixed(1)), walMB: Number((after.wal / 1048576).toFixed(1)),
  }
}

/** Called from the memory loop every ~15min; actually prunes/compacts at most 6-hourly and VACUUMs when large. */
export function memoryMaintenanceTick({ db = memoryDb(), now = Date.now() } = {}) {
  const last = Number(metaGet(db, 'maintenance.lastAt', 0)) || 0
  if (now - last < 6 * 3600000) return { ran: false, skipped: 'interval' }
  const size = memoryDbBytes()
  const bytes = size.db + size.wal
  const lastVac = Number(metaGet(db, 'maintenance.lastVacuumAt', 0)) || 0
  const vacuum = bytes > 250 * 1048576 && now - lastVac > 24 * 3600000
  const result = optimizeMemory({ db, now, vacuum, compact: true, forceCompact: false })
  return { ran: true, ...result }
}
