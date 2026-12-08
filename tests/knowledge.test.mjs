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
