/**
 * Loads the user-editable rule file `quant/user-strategies.mjs`.
 *
 * The file is re-read only when its mtime changes, so editing it takes effect on
 * the next tick of the running engine. A broken file never breaks the engine —
 * the previous good list stays in use and the error is surfaced to the panel.
 */
import { stat } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const FILE = join(here, 'user-strategies.mjs')

let cache = { mtime: -1, list: [], error: null }

function normalize(entry) {
  if (!entry || typeof entry !== 'object') return null
  if (!entry.id || typeof entry.score !== 'function') return null
  return {
    id: String(entry.id),
    family: entry.family ?? 'custom',
    name: entry.name ?? String(entry.id),
    explain: entry.explain ?? '',
    affinity: entry.affinity ?? null,
    score: entry.score,
    custom: true,
  }
}

/** Cached user rules plus the last load error (if any). */
export async function userStrategies() {
  let info = null
  try {
    info = await stat(FILE)
  } catch {
    cache = { mtime: -1, list: [], error: null }
    return { list: [], error: null, file: FILE }
  }
  if (info.mtimeMs === cache.mtime) return { list: cache.list, error: cache.error, file: FILE }
  try {
    const module = await import(`${pathToFileURL(FILE).href}?v=${info.mtimeMs}`)
    const raw = module.default ?? module.strategies ?? []
    const list = (Array.isArray(raw) ? raw : []).map(normalize).filter(Boolean)
    cache = { mtime: info.mtimeMs, list, error: null }
  } catch (error) {
    cache = { mtime: info.mtimeMs, list: [], error: String(error?.message ?? error) }
  }
  return { list: cache.list, error: cache.error, file: FILE }
}

export function userStrategyInfo() {
  return { count: cache.list.length, error: cache.error, file: FILE, mtime: cache.mtime }
}
