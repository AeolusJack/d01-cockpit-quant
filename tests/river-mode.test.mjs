import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'd01-river-mode-'))
const { openMemoryDb } = await import('../packages/d01-quant/quant/memory/store.js')
const { river } = await import('../packages/d01-quant/quant/memory/query.js')

test('river separates paper and live and returns cumulative pnl curve', () => {
  const db = openMemoryDb(join(root, 'memory.db'))
  const now = Date.now()
  const insert = db.prepare('INSERT INTO memory_events(event_id,type,schema_version,occurred_at,environment,instrument,payload,created_at) VALUES (?,?,?,?,?,?,?,?)')
  insert.run('p1', 'decision', 2, now - 86400000, 'paper', 'BTCUSDT', '{"action":"long"}', now)
  insert.run('p2', 'execution.order', 2, now - 86400000, 'paper', 'BTCUSDT', '{"action":"close","pnl":2,"key":"BTCUSDT"}', now)
  insert.run('l1', 'decision', 2, now, 'live', 'ETHUSDT', '{"action":"short"}', now)
  insert.run('l2', 'execution.order', 2, now, 'live', 'ETHUSDT', '{"action":"close","pnl":-1,"key":"ETHUSDT"}', now)
  const paper = river(db, { from: now - 2 * 86400000, to: now + 1000, environment: 'paper' })
  const live = river(db, { from: now - 2 * 86400000, to: now + 1000, environment: 'live' })
  const all = river(db, { from: now - 2 * 86400000, to: now + 1000, environment: 'all' })
  assert.equal(paper.days.reduce((n, d) => n + d.decisions, 0), 1)
  assert.equal(live.days.reduce((n, d) => n + d.decisions, 0), 1)
  assert.equal(all.days.reduce((n, d) => n + d.decisions, 0), 2)
  assert.equal(all.curve.at(-1).cumulativePnl, 1)
  assert.equal(paper.curve.at(-1).cumulativePnl, 2)
  assert.equal(live.curve.at(-1).cumulativePnl, -1)
  db.close()
})

test('cleanup river test directory', () => {
  rmSync(root, { recursive: true, force: true })
})
