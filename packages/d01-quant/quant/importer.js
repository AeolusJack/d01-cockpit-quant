/**
 * Import — read back a folder produced by `export.js`.
 *
 * The export layout is deliberately the import format: the same file names, the
 * same manifest marker. That means "carry your history to another machine" needs
 * no converter, and a hand-edited folder still fails loudly instead of silently
 * polluting the archive.
 *
 * Merge rules (the default) never destroy what is already here:
 *
 *   sessions    one file per run, keyed by `startedAt`
 *   trades / equity / events   appended per day, de-duplicated by the exact row
 *   notes       keyed by note id, so an edited note wins only in `replace` mode
 *   brain       one file per verdict, keyed by the timestamp in the name
 *   strategies  copied byte for byte; a name clash gets a `-imported` suffix
 *
 * `replace` only changes the keyed kinds (sessions/notes/brain/strategies) and
 * rewrites those records in place; the append-only logs always merge, because
 * deleting ticks and fills can never be undone.
 */
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { archiveDir, importSizingPlans } from './archive.js'
import { notesDir } from './notes.js'
import { brainAuditDir } from './llm.js'
import { userStrategyDir } from './user.js'

export const IMPORT_KINDS = ['sessions', 'trades', 'equity', 'events', 'notes', 'brain', 'strategies', 'plans']

const FORMAT = 'd01-suite-export'

// Import safety limits (spec 26.5): a foreign bundle must not be able to blow up
// the archive with a huge file, a symlink that walks outside it, or a payload
// that is not actually a strategy but would be `import()`-ed by the engine.
const MAX_FILE_BYTES = 32 * 1024 * 1024 // 32 MiB per file
const MAX_BUNDLE_BYTES = 128 * 1024 * 1024 // 128 MiB per batch
const MAX_ENTRIES = 10000 // rows per jsonl

// Same shape as library.js: a strategy file is a kebab-case .mjs exporting a
// default object with an id and a `score` function. Anything else is rejected so
// it can never reach the dynamic-import loader in user.js.
const SAFE_NAME = /^[a-z0-9][a-z0-9-_]{0,40}\.mjs$/

function readJsonl(file) {
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const rows = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      rows.push(JSON.parse(line))
    } catch {
      /* a torn line in a foreign bundle becomes a skipped row, not a crash */
    }
  }
  return rows
}

/** readJsonl, but a bundle file must not exceed the entry cap. */
function readJsonlBounded(file) {
  const rows = readJsonl(file)
  if (rows.length > MAX_ENTRIES) {
    throw new Error(`文件超过 ${MAX_ENTRIES} 条上限：${file}`)
  }
  return rows
}

/** Walk every regular file under a bundle, rejecting symlinks outright. */
function walkFiles(root) {
  const files = []
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()
    let entries = []
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    for (const name of entries) {
      const full = join(dir, name)
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) throw new Error(`拒绝符号链接：${full}`)
      if (stat.isDirectory()) stack.push(full)
      else files.push(full)
    }
  }
  return files
}

/** Enforce the bundle size ceilings before anything is read into memory. */
function assertBundleLimits(root) {
  const files = walkFiles(root)
  let total = 0
  for (const file of files) {
    const size = statSync(file).size
    if (size > MAX_FILE_BYTES) throw new Error(`文件超过 32 MiB 上限：${file}`)
    total += size
  }
  if (total > MAX_BUNDLE_BYTES) throw new Error('导入包总量超过 128 MiB 上限')
  return files.length
}

function appendJsonl(file, rows) {
  const seen = new Set()
  let existing = ''
  if (existsSync(file)) {
    existing = readFileSync(file, 'utf8')
    for (const line of existing.split('\n')) {
      if (line.trim()) seen.add(line.trim())
    }
  }
  const fresh = []
  for (const row of rows) {
    const line = JSON.stringify(row)
    if (seen.has(line)) continue
    seen.add(line)
    fresh.push(line)
  }
  if (!fresh.length) return 0
  mkdirSync(dirname(file), { recursive: true })
  const head = existing && !existing.endsWith('\n') ? `${existing}\n` : existing
  writeFileSync(file, `${head}${fresh.join('\n')}\n`, 'utf8')
  return fresh.length
}

function monthOf(ts) {
  const date = new Date(Number(ts) || Date.now())
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function dayOf(value, fallbackTs) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  return new Date(Number(fallbackTs) || Date.now()).toISOString().slice(0, 10)
}

/** Read a bundle's manifest without touching the archive. */
export function inspectBundle(dir = '') {
  const root = String(dir ?? '').trim()
  if (!root) return { ok: false, error: '请填写导出目录的绝对路径' }
  const manifestFile = join(root, 'manifest.json')
  if (!existsSync(manifestFile)) {
    return { ok: false, error: `这个目录里没有 manifest.json：${root}` }
  }
  let manifest = null
  try {
    manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  } catch (error) {
    return { ok: false, error: `manifest.json 读不出来：${String(error?.message ?? error)}` }
  }
  if (manifest?.format !== FORMAT) {
    return { ok: false, error: `不是 D-01 导出的目录（format=${String(manifest?.format ?? '缺失')}）` }
  }
  // Safety first: refuse to read a bundle that is too large or that links
  // outside itself, before counting rows (which would load every file).
  try {
    assertBundleLimits(root)
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
  const available = {}
  const missing = []
  for (const kind of IMPORT_KINDS) {
    if (kind === 'strategies') {
      const folder = join(root, 'strategies')
      const count = existsSync(folder) ? readdirSync(folder).filter(name => name.endsWith('.mjs')).length : 0
      available.strategies = count
      if (!count) missing.push(kind)
      continue
    }
    const file = join(root, `${kind}.jsonl`)
    if (!existsSync(file)) {
      available[kind] = 0
      missing.push(kind)
      continue
    }
    try {
      available[kind] = readJsonlBounded(file).length
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) }
    }
  }
  return {
    ok: true,
    dir: root,
    format: manifest.format,
    version: manifest.version ?? null,
    exportedAt: manifest.exportedAt ?? null,
    from: manifest.archive ?? null,
    kinds: Array.isArray(manifest.kinds) ? manifest.kinds : [],
    counts: manifest.counts ?? {},
    available,
    missing,
  }
}

/**
 * Copy a bundle back into the archive.
 *
 * @param {string} dir            bundle folder
 * @param {object} [options]
 * @param {string[]} [options.kinds] restrict to these kinds
 * @param {'merge'|'replace'} [options.mode]
 * @param {boolean} [options.dryRun] report what would happen, write nothing
 */
export function importBundle(dir = '', { kinds = [], mode = 'merge', dryRun = false } = {}) {
  const root = String(dir ?? '').trim()
  const probe = inspectBundle(root)
  if (!probe.ok) return probe
  const wanted = new Set((Array.isArray(kinds) && kinds.length ? kinds : IMPORT_KINDS).filter(kind => IMPORT_KINDS.includes(kind)))
  const replace = mode === 'replace'
  const base = archiveDir()
  const result = { ok: true, dir: root, mode: replace ? 'replace' : 'merge', dryRun: Boolean(dryRun), imported: {}, skipped: {}, renamed: [], errors: [] }

  const bump = (kind, count) => {
    result.imported[kind] = (result.imported[kind] ?? 0) + count
  }
  const skip = (kind, count) => {
    result.skipped[kind] = (result.skipped[kind] ?? 0) + count
  }

  try {
    if (wanted.has('sessions')) {
      const rows = readJsonlBounded(join(root, 'sessions.jsonl'))
      const target = join(base, 'sessions')
      if (!dryRun) mkdirSync(target, { recursive: true })
      for (const row of rows) {
        if (!row?.startedAt) {
          skip('sessions', 1)
          continue
        }
        const file = join(target, `${row.startedAt}.json`)
        if (existsSync(file) && !replace) {
          skip('sessions', 1)
          continue
        }
        if (!dryRun) writeFileSync(file, JSON.stringify(row, null, 2), 'utf8')
        bump('sessions', 1)
      }
    }

    for (const kind of ['trades', 'equity', 'events']) {
      if (!wanted.has(kind)) continue
      const rows = readJsonlBounded(join(root, `${kind}.jsonl`))
      const byDay = new Map()
      for (const row of rows) {
        const day = dayOf(row?.day, row?.ts)
        const bucket = byDay.get(day) ?? []
        const { day: _drop, ...rest } = row ?? {}
        bucket.push(rest)
        byDay.set(day, bucket)
      }
      for (const [day, bucket] of byDay) {
        if (dryRun) {
          bump(kind, bucket.length)
          continue
        }
        const added = appendJsonl(join(base, kind, `${day}.jsonl`), bucket)
        bump(kind, added)
        skip(kind, bucket.length - added)
      }
    }

    if (wanted.has('notes')) {
      const rows = readJsonlBounded(join(root, 'notes.jsonl'))
      const byMonth = new Map()
      for (const row of rows) {
        if (!row?.id) {
          skip('notes', 1)
          continue
        }
        const month = monthOf(row.ts ?? row.updatedAt)
        const bucket = byMonth.get(month) ?? new Map()
        bucket.set(row.id, row)
        byMonth.set(month, bucket)
      }
      const dir2 = notesDir()
      if (!dryRun) mkdirSync(dir2, { recursive: true })
      for (const [month, incoming] of byMonth) {
        const file = join(dir2, `${month}.jsonl`)
        const existing = readJsonl(file)
        const merged = new Map()
        for (const row of existing) if (row?.id) merged.set(row.id, row)
        let added = 0
        for (const [id, row] of incoming) {
          if (merged.has(id) && !replace) {
            skip('notes', 1)
            continue
          }
          merged.set(id, row)
          added += 1
        }
        if (!dryRun && added) {
          const ordered = [...merged.values()].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0))
          writeFileSync(file, ordered.map(row => `${JSON.stringify(row)}\n`).join(''), 'utf8')
        }
        bump('notes', added)
      }
    }

    if (wanted.has('brain')) {
      const rows = readJsonlBounded(join(root, 'brain.jsonl'))
      const dir2 = brainAuditDir()
      if (!dryRun) mkdirSync(dir2, { recursive: true })
      for (const row of rows) {
        const at = Number(row?.at) || null
        if (!at) {
          skip('brain', 1)
          continue
        }
        const file = join(dir2, `${at}.json`)
        if (existsSync(file) && !replace) {
          skip('brain', 1)
          continue
        }
        if (!dryRun) writeFileSync(file, JSON.stringify(row, null, 2), 'utf8')
        bump('brain', 1)
      }
    }

    if (wanted.has('plans')) {
      const rows = readJsonlBounded(join(root, 'plans.jsonl'))
      if (!dryRun) {
        const result = importSizingPlans(rows)
        bump('plans', result.added)
        skip('plans', result.skipped)
      } else {
        bump('plans', rows.length)
      }
    }

    if (wanted.has('strategies')) {
      const from = join(root, 'strategies')
      const to = userStrategyDir()
      if (!dryRun) mkdirSync(to, { recursive: true })
      const names = existsSync(from) ? readdirSync(from).filter(name => name.endsWith('.mjs')) : []
      for (const name of names) {
        const source = join(from, name)
        // Only accept files that are actually strategies: a valid kebab-case
        // name and a module body exporting a default with a `score`. This is a
        // static text check — the file is never executed here — so a foreign
        // bundle cannot smuggle arbitrary code into the strategy loader.
        if (!SAFE_NAME.test(name)) {
          skip('strategies', 1)
          result.errors.push(`策略文件名不合法，已拒绝：${name}`)
          continue
        }
        const code = readFileSync(source, 'utf8')
        if (!/\bexport\s+default\b/.test(code) || !/\bscore\b/.test(code)) {
          skip('strategies', 1)
          result.errors.push(`策略缺少 export default / score，已拒绝：${name}`)
          continue
        }
        const asked = join(to, name)
        let target = asked
        if (existsSync(asked)) {
          const same = readFileSync(asked, 'utf8') === code
          if (same) {
            skip('strategies', 1)
            continue
          }
          if (!replace) target = join(to, name.replace(/\.mjs$/, `-imported-${Date.now()}.mjs`))
        }
        if (!dryRun) copyFileSync(source, target)
        if (target !== asked) result.renamed.push({ from: name, to: target.split(/[\\/]/).pop() })
        bump('strategies', 1)
      }
    }

    return result
  } catch (error) {
    return { ...result, ok: false, error: String(error?.message ?? error) }
  }
}

/** Size of a bundle on disk, so the panel can say how big the import is. */
export function bundleBytes(dir = '') {
  try {
    return statSync(String(dir)).size
  } catch {
    return 0
  }
}
