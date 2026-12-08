// Local research references have no execution or promotion path.
import { createHash } from 'node:crypto'

export function importResearch(db, { source, version, markdown }) {
  if (!source?.trim() || !version?.trim() || !markdown?.trim()) throw new Error('需要来源、版本与正文')
  const digest = createHash('sha256').update(markdown).digest('hex')
  const sections = []
  let current
  let fence = null
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const boundary = /^\s*(`{3,}|~{3,})/.exec(line)
    const heading = !fence && /^#{1,3}\s+(.+)/.exec(line)
    if (heading) {
      current = { title: heading[1], lines: [] }
      sections.push(current)
    } else {
      if (!current) {
        current = { title: '文档说明', lines: [] }
        sections.push(current)
      }
      current.lines.push(line)
    }
    if (boundary) {
      if (!fence) fence = boundary[1]
      else if (boundary[1].startsWith(fence)) fence = null
    }
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS research_documents (
      id INTEGER PRIMARY KEY, source TEXT NOT NULL, version TEXT NOT NULL, digest TEXT NOT NULL,
      imported_at INTEGER NOT NULL, UNIQUE(source,version));
      CREATE TABLE IF NOT EXISTS research_sections (
      document INTEGER NOT NULL REFERENCES research_documents(id), ordinal INTEGER NOT NULL,
      title TEXT NOT NULL, tags TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(document,ordinal))`)
    const existing = db.prepare('SELECT id,digest FROM research_documents WHERE source=? AND version=?').get(source, version)
    if (existing && existing.digest !== digest) throw new Error('同版本内容冲突，请另建版本')
    let inserted = 0
    if (!existing) {
      const { lastInsertRowid } = db.prepare('INSERT INTO research_documents(source,version,digest,imported_at) VALUES(?,?,?,?)').run(source, version, digest, Date.now())
      const insert = db.prepare('INSERT INTO research_sections VALUES(?,?,?,?,?)')
      for (const section of sections) {
        const body = section.lines.join('\n').trim()
        if (!body) continue
        const markers = /\[([URPH](?:\/[URPH])*)(?:[，：][^\]]*)?\]/.exec(section.title)
        insert.run(lastInsertRowid, inserted++, section.title, markers?.[1] ?? 'unclassified', body)
      }
      if (!inserted) throw new Error('没有可索引的正文')
    }
    db.exec('COMMIT')
    return { inserted, duplicate: Boolean(existing), digest, scope: 'local-research' }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function searchResearch(db, query) {
  if (!query?.trim()) return []
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='research_sections'").get()) return []
  return db.prepare(`SELECT d.source,d.version,d.digest,s.ordinal,s.title,s.tags,s.body
    FROM research_sections s JOIN research_documents d ON d.id=s.document
    WHERE instr(s.title,?)>0 OR instr(s.body,?)>0 ORDER BY d.id DESC,s.ordinal LIMIT 20`).all(query, query)
}
