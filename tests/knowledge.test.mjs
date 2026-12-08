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

test('private research imports are repeatable and preserve mixed labels and previous revisions', async () => {
  const { openLibrary, importResearch, activateRevision, searchResearch } = await import('../packages/d01-quant/quant/memory/research-library.js')
  const db = openLibrary(mkdtempSync(join(tmpdir(), 'd01-research-')))
  try {
    const doc = '### Example [R/P]\nfixture research'
    const first = importResearch(db, 'fixture', doc)
    assert.equal(importResearch(db,'fixture',doc).inserted,false)
    importResearch(db,'fixture',doc + ' revised')
    assert.equal(searchResearch(db,'revised').length,1)
    activateRevision(db,'fixture',first.revision)
    assert.equal(searchResearch(db,'revised').length,0)
    assert.equal(searchResearch(db,'research')[0].types,'R/P')
  } finally { db.close() }
})

test('local research conflicts retain both original versions and reject orphaned citations', async () => {
  const { openLibrary, importResearch, recordConflict, sectionHistory } = await import('../packages/d01-quant/quant/memory/research-library.js')
  const db = openLibrary(mkdtempSync(join(tmpdir(), 'd01-conflict-')))
  try {
    const a = { revision: importResearch(db,'source','## First').revision, line: 1 }
    const b = { revision: importResearch(db,'source','## Revised').revision, line: 1 }
    assert.equal(recordConflict(db,a,b,'fixture difference'),1)
    assert.equal(recordConflict(db,b,a,'same pair'),0)
    assert.equal(sectionHistory(db,a.revision,1).conflicts[0].note,'fixture difference')
    assert.throws(() => recordConflict(db,a,{...b,line:100},'orphan'))
  } finally { db.close() }
})
