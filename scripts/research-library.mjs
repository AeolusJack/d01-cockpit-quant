import { readFileSync } from 'node:fs'
import { sections, openLibrary, importResearch, activateRevision, searchResearch, recordConflict, sectionHistory } from '../packages/d01-quant/quant/memory/research-library.js'

const [action, source, arg, status, note, conflictNote] = process.argv.slice(2)
if (action === 'preview') console.log({ sections: sections(readFileSync(source, 'utf8')).length })
else {
  const db = openLibrary(process.env.D01_RESEARCH_DIR)
  try {
    if (action === 'import') console.log(importResearch(db, source, readFileSync(arg,'utf8')))
    else if (action === 'search') console.log(searchResearch(db, source))
    else if (action === 'activate') activateRevision(db, source, arg)
    else if (action === 'revisions') console.log(db.prepare('SELECT r.id,r.created,(a.revision=r.id) AS active FROM revisions r LEFT JOIN active a USING(source) WHERE r.source=? ORDER BY created DESC').all(source))
    else if (action === 'history') console.log(sectionHistory(db, source, Number(arg)))
    else if (action === 'conflict') console.log({ inserted: recordConflict(db, { revision: source, line: Number(arg) }, { revision: status, line: Number(note) }, conflictNote) })
    else if (action === 'review' && ['disputed','falsified','archived'].includes(status) && note) {
      db.prepare('INSERT INTO reviews VALUES(?,?,?,?,?)').run(source,Number(arg),status,note,Date.now())
    } else throw Error('preview FILE | import SOURCE FILE | search QUERY | activate SOURCE REVISION | review REVISION LINE STATUS NOTE | history REVISION LINE | revisions SOURCE | conflict REV LINE REV LINE NOTE')
  } finally { db.close() }
}
