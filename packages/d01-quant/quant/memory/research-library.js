// Private research material lives outside the trading DB and cloud archive.
// Only the local CLI can retrieve text. The host exposes aggregate counts.
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const sha = value => createHash('sha256').update(value).digest('hex')
export function sections(markdown) {
  const result = []
  let current, fence = false
  for (const [i, line] of markdown.split(/\r?\n/).entries()) {
    if (line.startsWith('```')) fence = !fence
    const heading = !fence && /^(#{1,4})\s+(.+)/.exec(line)
    if (heading || !current) {
      const title = heading?.[2] ?? 'Document'
      const tag = /\[([URPH](?:\/[URPH])*)(?:[^A-Za-z\]]*)\]/.exec(title)
      current = { title, line: i + 1, types: tag?.[1] ?? 'unclassified', lines: [] }
      result.push(current)
    }
    current.lines.push(line)
  }
  return result.map(({ lines, ...section }) => ({ ...section, text: lines.join('\n').trim() })).filter(row => row.text)
}

export function openLibrary(dir) {
  if (!dir) throw Error('请显式指定独立的本地研究目录')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'research.sqlite'))
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS revisions(id TEXT PRIMARY KEY, source TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS active(source TEXT PRIMARY KEY, revision TEXT REFERENCES revisions(id));
    CREATE TABLE IF NOT EXISTS sections(revision TEXT REFERENCES revisions(id), line INTEGER, title TEXT, types TEXT, body TEXT, PRIMARY KEY(revision,line));
    CREATE TABLE IF NOT EXISTS reviews(revision TEXT,line INTEGER,status TEXT,note TEXT,at INTEGER,FOREIGN KEY(revision,line) REFERENCES sections(revision,line));
    CREATE TABLE IF NOT EXISTS conflicts(
      revision TEXT, line INTEGER, other_revision TEXT, other_line INTEGER, note TEXT NOT NULL, recorded_at INTEGER NOT NULL,
      PRIMARY KEY(revision,line,other_revision,other_line),
      FOREIGN KEY(revision,line) REFERENCES sections(revision,line),
      FOREIGN KEY(other_revision,other_line) REFERENCES sections(revision,line));`)
  return db
}

export function importResearch(db, source, markdown) {
  if (!source || !markdown.trim()) throw Error('缺少来源或内容')
  const revision = sha(source + '\0' + markdown)
  db.exec('BEGIN IMMEDIATE')
  try {
    const inserted = db.prepare('INSERT OR IGNORE INTO revisions VALUES(?,?,?)').run(revision, source, Date.now()).changes
    const rows = sections(markdown)
    if (inserted) {
      const add = db.prepare('INSERT INTO sections VALUES(?,?,?,?,?)')
      for (const row of rows) add.run(revision, row.line, row.title, row.types, row.text)
    }
    db.prepare('INSERT OR REPLACE INTO active VALUES(?,?)').run(source, revision)
    db.exec('COMMIT')
    return { revision, sections: rows.length, inserted: Boolean(inserted), status: 'research_only' }
  } catch (error) { db.exec('ROLLBACK'); throw error }
}

export function activateRevision(db, source, id) {
  if (!db.prepare('SELECT 1 FROM revisions WHERE id=? AND source=?').get(id, source)) throw Error('未知来源或版本')
  db.prepare('UPDATE active SET revision=? WHERE source=?').run(id, source)
}

export function searchResearch(db, query) {
  return db.prepare(`SELECT a.source,s.revision,s.line,s.types,s.title,substr(s.body,1,800) AS excerpt,
    coalesce((SELECT status FROM reviews WHERE revision=s.revision AND line=s.line ORDER BY rowid DESC LIMIT 1),'unverified') AS status
    FROM active a JOIN sections s USING(revision) WHERE instr(lower(s.body),lower(?))>0 ORDER BY s.line LIMIT 20`).all(query)
}

export function researchCounts(dir = process.env.D01_RESEARCH_DIR) {
  if (!dir || !existsSync(join(dir,'research.sqlite'))) return null
  const db = new DatabaseSync(join(dir,'research.sqlite'), { readOnly: true })
  try { return db.prepare('SELECT types,count(*) AS n FROM sections JOIN active USING(revision) GROUP BY types ORDER BY types').all() }
  finally { db.close() }
}


/** Explicitly recorded disagreement stays attached to both immutable sections. */
export function recordConflict(db, a, b, note) {
  if (!note?.trim() || (a.revision === b.revision && a.line === b.line)) throw Error('需要两条不同的来源及冲突说明')
  const [left, right] = [a, b].sort((x, y) => x.revision.localeCompare(y.revision) || x.line - y.line)
  return db.prepare('INSERT OR IGNORE INTO conflicts VALUES(?,?,?,?,?,?)').run(
    left.revision, left.line, right.revision, right.line, note.trim(), Date.now()).changes
}

export function sectionHistory(db, revision, line) {
  return {
    reviews: db.prepare('SELECT status,note,at FROM reviews WHERE revision=? AND line=? ORDER BY rowid DESC').all(revision,line),
    conflicts: db.prepare('SELECT * FROM conflicts WHERE (revision=? AND line=?) OR (other_revision=? AND other_line=?) ORDER BY recorded_at DESC').all(revision,line,revision,line),
  }
}
