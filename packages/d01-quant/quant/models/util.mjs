/**
 * Shared helpers for the model registry / activation layer (task-47).
 *
 * Pure filesystem/path utilities only: no trading, no config or session imports.
 * Everything resolves from an explicit stateRoot (or the env passed in) so the
 * same code runs against a temp `D01_STATE_DIR` in tests and never touches the
 * default live state by accident.
 */
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
/** packages/d01-quant/quant/models -> repo root */
export const REPO_ROOT = resolve(HERE, '..', '..', '..', '..')
// The installed desktop app runs the packages from
// `<resources>/app/runtime/packages/...` (or the standalone runtime folder), so
// the dev-relative `../..` is NOT C:\deepseek-harness there. Resolve by what
// actually exists: env override -> dev sibling -> known harness checkout ->
// runtime folder that ships tools/yuanshi_macro.
const nativeHarness = resolve(REPO_ROOT, '..', '..')
const harnessCandidates = [
  process.env?.D01_HARNESS_ROOT,
  process.env?.YUANSHI_HARNESS_ROOT,
  nativeHarness,
  'C:\\deepseek-harness',
  join(homedir(), 'deepseek-harness'),
].map(value => String(value ?? '').trim()).filter(Boolean)
/** C:\deepseek-harness (where fullmarket-state / fullmarket-data live) */
export const HARNESS_ROOT = harnessCandidates.find(candidate =>
  existsSync(join(candidate, 'fullmarket-state')) || existsSync(join(candidate, 'fullmarket-data')) || existsSync(join(candidate, 'repos'))) || nativeHarness
const projectCandidates = [
  process.env?.D01_PROJECT_YUANSHI,
  process.env?.YUANSHI_REPO,
  process.env?.YUANSHI_PROJECT_ROOT,
  join(HARNESS_ROOT, 'repos', 'Project-YUANSHI'),
  resolve(REPO_ROOT, '..', 'Project-YUANSHI'),
  REPO_ROOT,
  'C:\\deepseek-harness\\repos\\Project-YUANSHI',
].map(value => String(value ?? '').trim()).filter(Boolean)
const hasYuanxiTools = candidate =>
  existsSync(join(candidate, 'tools', 'yuanshi_macro', 'live.py')) || existsSync(join(candidate, 'tools', 'yuanshi_macro', 'fullmarket', 'live.py'))
/** Repo checkout OR the bundled runtime folder that ships tools/yuanshi_macro. */
export const PROJECT_YUANSHI_ROOT = projectCandidates.find(hasYuanxiTools) || resolve(REPO_ROOT, '..', 'Project-YUANSHI')

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024 * 1024
export const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/

export function nowMs() {
  return Date.now()
}

export function isoOf(ms = Date.now()) {
  const n = Number(ms)
  return new Date(Number.isFinite(n) ? n : Date.now()).toISOString()
}

export function clampNumber(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)))
}

/** Version / job ids become directory names; reject traversal and odd characters. */
export function isSafeVersion(value) {
  const text = String(value ?? '').trim()
  return VERSION_RE.test(text) && text !== '.' && text !== '..'
}

export function safeVersion(value) {
  return String(value ?? '').trim()
}

/** Normalised D-01 state paths for a state root (stateRoot == D01_STATE_DIR). */
export function statePaths(stateRoot) {
  const root = resolve(String(stateRoot ?? ''))
  const stateDir = join(root, 'state')
  const yuanxiDir = join(stateDir, 'yuanxi')
  const macroDir = join(yuanxiDir, 'macro')
  const runDir = join(macroDir, 'run')
  const liveDir = join(macroDir, 'live')
  return {
    stateRoot: root,
    stateDir,
    yuanxiDir,
    macroDir,
    runDir,
    liveDir,
    modelsDir: join(macroDir, 'models'),
    deploy: join(macroDir, 'deploy.json'),
    report: join(macroDir, 'report.json'),
    evolution: join(macroDir, 'evolution.json'),
    progress: join(runDir, 'progress.json'),
    run: join(runDir, 'run.json'),
    liveStatus: join(liveDir, 'status.json'),
    liveRun: join(liveDir, 'run.json'),
    liveStopFlag: join(liveDir, 'stop.flag'),
    liveLog: join(liveDir, 'log.jsonl'),
    session: join(stateDir, 'session.json'),
    paper: join(stateDir, 'paper.json'),
    config: join(stateDir, 'config.json'),
    registryDir: join(yuanxiDir, 'model-registry'),
    registryFile: join(yuanxiDir, 'model-registry', 'registry.json'),
    registryImports: join(yuanxiDir, 'model-registry', 'imports'),
    registryTraining: join(yuanxiDir, 'model-registry', 'training'),
    registryHidden: join(yuanxiDir, 'model-registry', 'hidden.json'),
    registryLineage: join(yuanxiDir, 'model-registry', 'lineage.json'),
    registryRetrain: join(yuanxiDir, 'model-registry', 'retrain'),
    registryAutoState: join(yuanxiDir, 'model-registry', 'auto-train-state.json'),
    registryAudit: join(yuanxiDir, 'model-registry', 'audit.jsonl'),
    registryLastActivation: join(yuanxiDir, 'model-registry', 'last-activation.json'),
  }
}

export function readJsonSafe(file, fallback = null) {
  try {
    if (!existsSync(file)) return { ok: false, missing: true, value: fallback, error: null }
    const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    if (!text.trim()) return { ok: false, empty: true, value: fallback, error: null }
    const value = JSON.parse(text)
    return { ok: true, value, error: null }
  } catch (error) {
    return { ok: false, value: fallback, error: String(error?.message ?? error).slice(0, 240) }
  }
}

export function readJsonLoose(file, fallback = null) {
  const r = readJsonSafe(file, fallback)
  return r.value === undefined ? fallback : r.value
}

export function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  writeFileSync(tmp, JSON.stringify(value, null, 2))
  renameSync(tmp, file)
  return value
}

export function readTextFile(file, { maxBytes = 64 * 1024 } = {}) {
  try {
    const stat = statSync(file)
    if (!stat.isFile()) return null
    const read = maxBytes > 0 && stat.size > maxBytes
      ? readFileSync(file, { encoding: 'utf8' }).slice(-maxBytes)
      : readFileSync(file, 'utf8')
    return read
  } catch {
    return null
  }
}

export function fileStat(file) {
  try {
    const stat = statSync(file)
    if (!stat.isFile()) return null
    return { size: stat.size, mtimeMs: stat.mtimeMs }
  } catch {
    return null
  }
}

export function sha256Text(text) {
  return createHash('sha256').update(String(text)).digest('hex')
}

export function sha256File(file) {
  const hash = createHash('sha256')
  hash.update(readFileSync(file))
  return hash.digest('hex')
}

// sha256 of a checkpoint only changes when size/mtime changes; the UI polls
// GET /yuanxi/models every few seconds, so reading a 6MB ckpt each poll would
// be wasteful. Cache by path + size + mtime.
const HASH_CACHE = new Map()
export function sha256FileCached(file) {
  const stat = fileStat(file)
  if (!stat) return null
  const key = `${resolve(String(file))}|${stat.size}|${stat.mtimeMs}`
  if (HASH_CACHE.has(key)) return HASH_CACHE.get(key)
  try {
    const value = sha256File(file)
    if (HASH_CACHE.size > 200) HASH_CACHE.clear()
    HASH_CACHE.set(key, value)
    return value
  } catch {
    return null
  }
}

export function appendJsonl(file, record) {
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, `${JSON.stringify(record)}\n`)
}

export function isPidAlive(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return false
  try {
    process.kill(n, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return error?.code === 'EPERM'
  }
}

export async function waitFor(predicate, { timeoutMs = 5000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0)
  for (;;) {
    let ok = false
    try { ok = Boolean(await predicate()) } catch { ok = false }
    if (ok) return true
    if (Date.now() >= deadline) return false
    await sleep(Math.max(10, Number(intervalMs) || 100))
  }
}

export function listJsonFiles(dir) {
  try {
    return readdirSync(dir).filter(name => name.endsWith('.json')).map(name => join(dir, name)).sort()
  } catch {
    return []
  }
}

/** Full paths of matching files in `dir` (sorted). */
export function listFiles(dir, predicate = () => true) {
  try {
    return readdirSync(dir).filter(predicate).sort().map(name => join(dir, name))
  } catch {
    return []
  }
}

/** Soft-hide store: { [version]: {version, hiddenAt, hiddenReason, by} }. Never deletes artifacts. */
export function readHiddenMap(stateRoot) {
  const raw = readJsonSafe(statePaths(stateRoot).registryHidden, null).value
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const models = raw.models && typeof raw.models === 'object' ? raw.models : raw
  const out = {}
  for (const [version, record] of Object.entries(models)) {
    if (!version || !record || typeof record !== 'object') continue
    out[version] = {
      version,
      hiddenAt: record.hiddenAt ?? record.at ?? null,
      hiddenReason: record.hiddenReason ?? record.reason ?? null,
      by: record.by ?? null,
    }
  }
  return out
}

export function writeHiddenMap(stateRoot, map) {
  const models = {}
  for (const [version, record] of Object.entries(map ?? {})) {
    if (!version || !record) continue
    models[version] = {
      version,
      hiddenAt: record.hiddenAt ?? record.at ?? isoOf(),
      hiddenReason: record.hiddenReason ?? record.reason ?? null,
      by: record.by ?? 'operator',
    }
  }
  const file = statePaths(stateRoot).registryHidden
  writeJsonAtomic(file, { schemaVersion: 1, updatedAt: isoOf(), models })
  return models
}

/** Retrain lineage: { [childVersion]: {parent, baseVersion, jobId, trigger, gate, promotedAt?, ...} }. */
export function readLineageMap(stateRoot) {
  const raw = readJsonSafe(statePaths(stateRoot).registryLineage, null).value
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const models = raw.models && typeof raw.models === 'object' ? raw.models : raw
  return { ...models }
}

export function mergeLineage(stateRoot, version, record) {
  if (!version || !record) return null
  const map = readLineageMap(stateRoot)
  map[version] = { ...(map[version] ?? {}), ...record, version, updatedAt: isoOf() }
  writeJsonAtomic(statePaths(stateRoot).registryLineage, { schemaVersion: 1, updatedAt: isoOf(), models: map })
  return map[version]
}
