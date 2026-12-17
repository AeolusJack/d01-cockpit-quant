import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'd01-lifecycle-'))
process.env.D01_STATE_DIR = root
process.env.D01_COLD_DIR = join(root, 'cold')

const { openMemoryDb } = await import('../packages/d01-quant/quant/memory/store.js')
const { archiveBatch, exportTraining, storageStatus } = await import('../packages/d01-quant/quant/data-lifecycle.js')

test('archives old events, extracts market features and removes them from hot', async () => {
  const db = openMemoryDb(join(root, 'state', 'memory.db'))
  const insert = db.prepare('INSERT INTO memory_events(event_id,type,schema_version,occurred_at,payload,created_at) VALUES (?,?,?,?,?,?)')
  const old = Date.now() - 100 * 86400000
  const payload = {
    ts: old,
    instruments: [{ key: 'BTCUSDT', market: 'crypto', price: 100, pct24: 1.2, regime: 'trendUp', signal: { net: 0.5, direction: 'long', contributions: [{ id: 'trend', score: 0.4 }] }, features: { rsi: 60, adx: 25, atrPct: 1.2, ret6: 0.3, ret24: 1.1 } }],
  }
  for (let index = 0; index < 5; index += 1) insert.run(`ev-${index}`, 'market.snapshot', 2, old + index * 1000, JSON.stringify(payload), Date.now())
  insert.run('fresh', 'decision', 2, Date.now(), '{}', Date.now())
  const result = await archiveBatch(db, { limit: 2 })
  assert.equal(result.rows, 2)
  assert.equal(result.features, 2)
  assert.equal(db.prepare('SELECT count(*) AS n FROM memory_events').get().n, 4)
  const manifest = JSON.parse(readFileSync(join(root, 'cold', 'manifest.json'), 'utf8'))
  assert.equal(manifest.totals.events, 2)
  assert.equal(manifest.totals.features, 2)
  assert.ok(manifest.files.some(file => file.kind === 'market-features'))
  db.close()
})

test('exports cold features into a training dataset', async () => {
  const result = await exportTraining({ limit: 1 })
  assert.equal(result.ok, true)
  assert.equal(result.rows, 1)
  assert.ok(result.bytes > 0)
  assert.ok(existsSync(result.path))
})

test('hot storage status separates cold directory', () => {
  const status = storageStatus()
  assert.equal(status.ok, true)
  assert.ok(status.hotBytes > 0)
  assert.ok(status.coldDir.endsWith('/cold'))
  assert.ok(status.hotDir.endsWith('/state'))
  assert.equal(status.hotCapGb, 5)
})

test('cleanup test directory', () => {
  if (process.env.D01_COLD_DIR && process.env.D01_COLD_DIR.startsWith(root)) rmSync(root, { recursive: true, force: true })
})
