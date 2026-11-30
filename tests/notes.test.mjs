import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.D01_STATE_DIR = mkdtempSync(join(tmpdir(), 'd01-notes-'))
const { addNote, listNotes } = await import('../packages/d01-quant/quant/notes.js')

test('note links actor from @mention and filters by actor', () => {
  const saved = addNote({ text: '盯 @美联储 的点阵图，同时看 NVDA 的库存周期', symbol: 'NVDA', tags: '#偏空' })
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.note.actors, ['美联储'])
  const hit = listNotes({ actor: '美联储' })
  assert.equal(hit.total, 1)
  assert.equal(hit.notes[0].symbol, 'NVDA')
  assert.deepEqual(hit.notes[0].tags, ['偏空'])
})
