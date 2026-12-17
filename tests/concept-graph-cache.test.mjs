import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'd01-concept-graph-'))
process.env.D01_STATE_DIR = root
process.env.D01_COLD_DIR = join(root, 'cold')
const { openMemoryDb } = await import('../packages/d01-quant/quant/memory/store.js')
const { conceptGraph } = await import('../packages/d01-quant/quant/memory/query.js')

test('concept graph is cached by event checkpoint and can force a full rebuild', () => {
  const db = openMemoryDb(join(root, 'state', 'memory.db'))
  const now = Date.now()
  const insert = db.prepare('INSERT INTO memory_events(event_id,type,schema_version,occurred_at,instrument,regime,strategy_id,payload,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
  insert.run('e1', 'decision', 2, now - 1000, 'BTCUSDT', 'trendUp', 'trend', '{"action":"long"}', now)
  const first = conceptGraph(db, { from: 0, to: now })
  assert.equal(first.cached, false)
  const second = conceptGraph(db, { from: 0, to: now })
  assert.equal(second.cached, true)
  insert.run('e2', 'decision', 2, now, 'BTCUSDT', 'trendUp', 'trend', '{"action":"short"}', now)
  const third = conceptGraph(db, { from: 0, to: now })
  assert.equal(third.cached, false)
  const forced = conceptGraph(db, { from: 0, to: now, force: true })
  assert.equal(forced.cached, false)
  db.close()
})

test('cleanup test directory', () => {
  rmSync(root, { recursive: true, force: true })
})
