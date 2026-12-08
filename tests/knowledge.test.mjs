import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.D01_STATE_DIR = mkdtempSync(join(tmpdir(), 'd01-knowledge-'))
const { knowledgeCore } = await import('../packages/d01-quant/quant/knowledge.js')
const { memoryDb } = await import('../packages/d01-quant/quant/memory/store.js')

test('knowledge core exposes six empty-but-honest categories', () => {
  const view = knowledgeCore({ db: memoryDb() })
  assert.equal(view.ok, true)
  assert.equal(view.categories.length, 6)
  assert.deepEqual(view.categories.map(c => c.id), ['facts', 'cognitions', 'scenarios', 'procedures', 'errors', 'evolution'])
  assert.ok(view.categories.every(c => typeof c.count === 'number'))
  assert.match(view.caveat, /空分类/)
})

test('six physical snapshot tables preserve full rows and roll back as a unit', async () => {
  const { migrateKnowledge, rollbackKnowledge, knowledgeSnapshot } = await import('../packages/d01-quant/quant/memory/knowledge-snapshot.js')
  const { writeFileSync } = await import('node:fs')
  const db = memoryDb()
  const file = join(process.env.D01_STATE_DIR, 'state/world-scenarios.json')
  writeFileSync(file, JSON.stringify({ scenarios: [{ id: 's', trigger: 'original' }] }))
  const first = migrateKnowledge(db)
  writeFileSync(file, JSON.stringify({ scenarios: [{ id: 's', trigger: 'updated' }] }))
  const second = migrateKnowledge(db)
  assert.equal(Object.keys(second.counts).length, 6)
  assert.equal(knowledgeSnapshot('scenarios', db).items[0].record.trigger, 'updated')
  writeFileSync(file, 'invalid')
  assert.throws(() => migrateKnowledge(db))
  assert.equal(knowledgeSnapshot('facts', db).generation, second.generation)
  assert.throws(() => rollbackKnowledge(first.generation, db))
  rollbackKnowledge(second.generation, db)
  assert.equal(knowledgeSnapshot('scenarios', db).items[0].record.trigger, 'original')
})

test('private research preserves provenance, mixed tags, conflict and version history', async () => {
  const { importResearch, searchResearch } = await import('../packages/d01-quant/quant/memory/research-library.js')
  const db = memoryDb()
  const doc = { source: 'fixture', version: '1', markdown: '### Thesis [U/P]\nResearch sample' }
  assert.equal(importResearch(db, doc).inserted, 1)
  assert.equal(importResearch(db, doc).duplicate, true)
  assert.throws(() => importResearch(db, { ...doc, markdown: 'changed' }), /冲突/)
  importResearch(db, { ...doc, version: '2', markdown: '### Revision [R]\nResearch counterexample' })
  assert.deepEqual(searchResearch(db, 'Research').map(row => [row.version, row.tags]), [['2', 'R'], ['1', 'U/P']])
})
