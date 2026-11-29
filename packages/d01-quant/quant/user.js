/**
 * Loads the operator's own rules from `<archive dir>/strategies/*.mjs`.
 *
 * Why a directory of files instead of one big file: a strategy is a *pluggable
 * component*. One rule per file means you can add, edit, disable or delete a rule
 * without touching anything else, and an AI assistant can be asked to write a
 * single self-contained file. Each file is re-imported only when its mtime
 * changes, so a running engine picks up an edit on the next tick.
 *
 * A broken file never breaks the engine: the other files keep working and the
 * error is surfaced to the panel with the file name.
 *
 * File contract (see docs/STRATEGY-AUTHORING.md):
 *
 *   export default {
 *     id: 'my-pullback',            // unique, lowercase, no spaces
 *     name: { zh: '我的回踩', en: 'My pullback' },
 *     explain: { zh: '…', en: '…' },
 *     family: 'custom',
 *     weight: 0.8,                  // 0..1, trust multiplier on top of regime affinity
 *     affinity: { trendUp: 1 },     // optional per-regime override
 *     score(ctx) { return { direction: 1, strength: 0.5, reason: 'why' } },
 *   }
 */
import { mkdirSync, readdirSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

import { archiveDir } from './archive.js'

function strategiesDir() {
  const dir = join(archiveDir(), 'strategies')
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    /* read-only archive: loading still works, saving will report the error */
  }
  return dir
}

export function userStrategyDir() {
  return strategiesDir()
}

const cache = new Map() // file -> { mtime, list, error }

function normalize(entry, file) {
  if (!entry || typeof entry !== 'object') return null
  if (!entry.id || typeof entry.score !== 'function') return null
  const weight = Number(entry.weight)
  return {
    id: String(entry.id),
    family: entry.family ?? 'custom',
    name: entry.name ?? { zh: String(entry.id), en: String(entry.id) },
    explain: entry.explain ?? { zh: '', en: '' },
    affinity: entry.affinity ?? null,
    weight: Number.isFinite(weight) ? Math.min(1.5, Math.max(0, weight)) : 1,
    score: entry.score,
    custom: true,
    file: file.split(/[\\/]/).pop(),
    enabled: entry.enabled !== false,
  }
}

function listFiles() {
  const dir = strategiesDir()
  let names = []
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names
    .filter(name => name.endsWith('.mjs') && !name.startsWith('_'))
    .sort()
    .map(name => ({ name, path: join(dir, name) }))
}

/**
 * All plugin rules currently on disk, plus per-file load errors.
 * Entries whose `enabled` is false stay in the list so the panel can show them.
 */
export async function userStrategies() {
  const files = listFiles()
  const seen = new Set(files.map(file => file.name))
  for (const key of [...cache.keys()]) if (!seen.has(key)) cache.delete(key)
  const list = []
  const errors = []
  for (const file of files) {
    let info = null
    try {
      info = statSync(file.path)
    } catch {
      continue
    }
    let entry = cache.get(file.name)
    if (!entry || entry.mtime !== info.mtimeMs) {
      try {
        const module = await import(`${pathToFileURL(file.path).href}?v=${info.mtimeMs}`)
        const raw = module.default ?? module.strategy ?? module.strategies ?? []
        const shaped = (Array.isArray(raw) ? raw : [raw]).map(item => normalize(item, file.path)).filter(Boolean)
        entry = { mtime: info.mtimeMs, list: shaped, error: null }
      } catch (error) {
        entry = { mtime: info.mtimeMs, list: [], error: String(error?.message ?? error) }
      }
      cache.set(file.name, entry)
    }
    if (entry.error) errors.push({ file: file.name, error: entry.error })
    for (const item of entry.list) list.push(item)
  }
  return { list, errors, dir: strategiesDir(), files: files.length }
}

/** Cheap summary for the panel header. */
export function userStrategyInfo() {
  const files = listFiles()
  let count = 0
  const errors = []
  for (const file of files) {
    const entry = cache.get(file.name)
    if (!entry) continue
    count += entry.list.length
    if (entry.error) errors.push({ file: file.name, error: entry.error })
  }
  return { count, errors, dir: strategiesDir(), files: files.length }
}
