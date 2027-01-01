/**
 * Regression: memory_lineage.meta must stay a small JSON object.
 *
 * Root cause found during data-retention audit: recordRunVersion did
 * `{ ...existing.meta, lastRunId }` where existing.meta is the JSON *string*
 * from SQLite. Spreading a string creates {0:'{',1:'"',...} and each repeat
 * persisted a multi-megabyte blob (5 rows = 76MB memory.db + 74MB WAL).
 * The fix parses meta first and repairs legacy char-indexed rows. These tests
 * use an isolated temp state and never touch the default state.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.D01_STATE_DIR = mkdtempSync(join(tmpdir(), 'd01-lineage-meta-'))
const { memoryDb } = await import('../packages/d01-quant/quant/memory/store.js')
const { recordRunVersion, parseLineageMeta, configHashOf } = await import('../packages/d01-quant/quant/memory/lineage.js')

test('same-config restart keeps lineage meta small and updates lastRunId', () => {
  const db = memoryDb()
  db.exec('DELETE FROM memory_lineage')
  const config = { engine: 'macro', universe: 20, nested: { risk: 0.02 }, flags: [1, 2, 3] }
  recordRunVersion(db, { runId: 'run-one', config, startedAt: 1000 })
  recordRunVersion(db, { runId: 'run-two', config, startedAt: 2000 })
  recordRunVersion(db, { runId: 'run-three', config, startedAt: 3000 })
  const rows = db.prepare("SELECT version_id, length(meta) AS n, meta FROM memory_lineage WHERE kind = 'run'").all()
  assert.equal(rows.length, 1)
  assert.ok(rows[0].n < 4096, `meta must stay small, got ${rows[0].n} bytes`)
  const meta = JSON.parse(rows[0].meta)
  assert.equal(meta.lastRunId, 'run-three')
  assert.equal(meta.lastStartedAt, 3000)
  assert.deepEqual(meta.config, config)
  assert.equal(meta[0], undefined, 'string must not be spread into character-indexed keys')
  assert.ok(Object.keys(meta).every(key => !/^\d+$/.test(key)))
})

test('legacy character-indexed meta is repaired on update', () => {
  const db = memoryDb()
  db.exec('DELETE FROM memory_lineage')
  const config = { engine: 'macro', universe: 4, note: 'x'.repeat(2500) }
  const versionId = `run:${configHashOf(config)}`
  const original = JSON.stringify({ config, runId: 'legacy-run', startedAt: 500 })
  const charMap = {}
  for (let i = 0; i < original.length; i++) charMap[String(i)] = original[i]
  db.prepare(`INSERT INTO memory_lineage
    (version_id, kind, ref, hash, config_hash, label, created_at, meta)
    VALUES (?, 'run', ?, ?, ?, 'legacy', 500, ?)`).run(versionId, 'legacy-run', 'legacy', 'legacy', JSON.stringify(charMap))
  const before = db.prepare('SELECT length(meta) AS n FROM memory_lineage WHERE version_id = ?').get(versionId).n
  assert.ok(before > 1000, 'fixture should resemble the damaged huge meta')
  recordRunVersion(db, { runId: 'run-after-fix', config, startedAt: 900 })
  const row = db.prepare('SELECT length(meta) AS n, meta FROM memory_lineage WHERE version_id = ?').get(versionId)
  assert.ok(row.n < 4096, `repaired meta must be small, got ${row.n}`)
  const meta = JSON.parse(row.meta)
  assert.equal(meta.lastRunId, 'run-after-fix')
  assert.equal(meta.lastStartedAt, 900)
  assert.deepEqual(meta.config, config)
  assert.deepEqual(parseLineageMeta(JSON.stringify(charMap)).config, config)
})

test('parseLineageMeta tolerates corrupt/empty values without throwing', () => {
  assert.deepEqual(parseLineageMeta('not json'), {})
  assert.deepEqual(parseLineageMeta(''), {})
  assert.deepEqual(parseLineageMeta(null), {})
  assert.deepEqual(parseLineageMeta('{"a":1}'), { a: 1 })
  assert.deepEqual(parseLineageMeta({ a: 1 }), { a: 1 })
})
