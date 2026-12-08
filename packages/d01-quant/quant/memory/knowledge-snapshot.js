// Explicit, reversible snapshots. Existing writers continue to own the source
// records. Readers select a generation so a refresh cannot mix categories.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from '../paths.js'
import { memoryDb } from './store.js'

const categories = ['facts', 'cognitions', 'scenarios', 'procedures', 'errors', 'evolution']
const sqlSources = {
  facts: ["memory_events WHERE type IN ('decision','execution.order','market.snapshot')", 'event_id'],
  cognitions: ['memory_experiences', 'id'],
  errors: ['memory_audit', 'id'],
}

function jsonFile(dir, filename, fallback) {
  try { return JSON.parse(readFileSync(join(dir, filename), 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error }
}

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function migrateKnowledge(db = memoryDb()) {
  return transaction(db, () => {
    db.exec('CREATE TABLE IF NOT EXISTS knowledge_generations (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL)')
    const generation = Number(db.prepare('INSERT INTO knowledge_generations(created_at) VALUES (?)').run(Date.now()).lastInsertRowid)
    const counts = {}
    for (const category of categories) {
      const table = 'knowledge_' + category
      db.exec(`CREATE TABLE IF NOT EXISTS ${table} (generation INTEGER NOT NULL REFERENCES knowledge_generations(id) ON DELETE CASCADE,
        id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(generation,id))`)
      const insert = db.prepare(`INSERT INTO ${table} VALUES (?, ?, ?)`)
      let count = 0
      const add = (id, row) => { insert.run(generation, id, JSON.stringify(row)); count++ }
      if (sqlSources[category]) {
        const [source, key] = sqlSources[category]
        for (const row of db.prepare('SELECT * FROM ' + source).iterate()) add(row[key], row)
      } else if (category === 'scenarios') {
        for (const row of jsonFile(stateDir(), 'world-scenarios.json', { scenarios: [] }).scenarios) add(row.id, row)
      } else if (category === 'procedures') {
        const strategies = jsonFile(stateDir(), 'config.json', {}).strategies ?? {}
        const disabled = new Set(strategies.disabled ?? [])
        for (const id of new Set([...Object.keys(strategies.weights ?? {}), ...disabled])) {
          add(id, { weight: strategies.weights?.[id] ?? null, disabled: disabled.has(id) })
        }
      } else {
        const dir = process.env.D01_STATE_DIR || stateDir()
        for (const kind of ['traces', 'candidates']) {
          for (const row of jsonFile(dir, `strategy-${kind}.json`, [])) add(kind + '/' + row.id, row)
        }
      }
      counts[category] = count
    }
    return { generation, counts }
  })
}

function latest(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_generations'").get()) return null
  return db.prepare('SELECT id, created_at FROM knowledge_generations ORDER BY id DESC LIMIT 1').get() ?? null
}

export function knowledgeSnapshot(category, db = memoryDb(), { limit = 50, offset = 0, generation } = {}) {
  if (!categories.includes(category)) throw new Error('未知知识分类')
  const current = latest(db)
  const version = generation ?? current?.id
  if (!current || !db.prepare('SELECT 1 FROM knowledge_generations WHERE id=?').get(version)) return { generation: null, items: [] }
  const items = db.prepare(`SELECT id,payload FROM knowledge_${category} WHERE generation=? ORDER BY id LIMIT ? OFFSET ?`)
    .all(version, Math.max(1, Math.min(500, Number(limit) || 50)), Math.max(0, Number(offset) || 0))
  return { generation: version, items: items.map(row => ({ id: row.id, record: JSON.parse(row.payload) })) }
}

export function rollbackKnowledge(generation, db = memoryDb()) {
  return transaction(db, () => {
    if (latest(db)?.id !== generation) throw new Error('仅可回滚指定的最新快照')
    db.prepare('DELETE FROM knowledge_generations WHERE id=?').run(generation)
    return { generation: latest(db)?.id ?? null }
  })
}
