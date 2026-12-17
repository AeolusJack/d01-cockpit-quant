#!/usr/bin/env node
/**
 * YUANSHI macro training room — Node control plane (no external deps).
 *
 *   node scripts/yuanshi-macro-train.mjs start [--max-hours 4] [--online] [--quick]
 *                                                [--epochs N] [--fresh] [--state-dir DIR] [--json]
 *                                                [--device X] [--profiles a,b] [--symbols BTC,ETH] [--seq-len N]
 *   node scripts/yuanshi-macro-train.mjs status [--json] [--log 120] [--state-dir DIR]
 *   node scripts/yuanshi-macro-train.mjs stop [--json] [--state-dir DIR]
 *
 * The trainer itself lives in the sibling repository:
 *   <d01 repo>/../Project-YUANSHI/tools/yuanshi_macro/train.py
 * and is run by the harness venv Python (YUANSHI_MACRO_PYTHON / YUANSHI_PYTHON
 * override). Its state layout is:
 *   <stateRoot>/state/yuanxi/macro/{run/progress.json, run/log.jsonl, run/run.json,
 *                                  run/stop.flag, report.json, online.json, models/, cache/}
 * where <stateRoot> = D01_STATE_DIR or ~/.dsh/d01-quant (the same root D-01 uses;
 * note the `state/` segment comes from quant/paths.js stateDir()).
 *
 * The same module is imported by packages/d01-quant/index.js for the
 * /d01/api/yuanxi/macro/{status,start,stop} routes, so it must stay import-safe
 * (main() only runs when executed directly).
 *
 * Tests can point YUANSHI_MACRO_TRAINER at a fake script and YUANSHI_MACRO_PYTHON
 * at `process.execPath` to run a JS fake with no real training (or no Python).
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import net from 'node:net'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..')
const WORKSPACE = resolve(REPO_ROOT, '..')
const HARNESS_ROOT = resolve(WORKSPACE, '..')

export const MACRO_SUBDIR = ['yuanxi', 'macro']
export const DEFAULT_MAX_HOURS = 4
export const MACRO_PROXY_URL = 'http://127.0.0.1:7890'
const DEFAULT_STOP_WAIT_MS = 15_000
const PROXY_PROBE_MS = 350
const START_LOCK_STALE_MS = 30_000
const PID_FILE_FIELDS = ['pid', 'startedAt', 'args', 'command', 'python', 'trainer']

let starting = false

// ---------------------------------------------------------------------------
// Paths / environment
// ---------------------------------------------------------------------------

/** D-01 state root: D01_STATE_DIR or ~/.dsh/d01-quant. */
export function resolveStateRoot(env = process.env) {
  const raw = String(env?.D01_STATE_DIR ?? '').trim()
  return raw ? resolve(raw) : join(homedir(), '.dsh', 'd01-quant')
}

/**
 * All macro state paths for a D-01 state root.
 * `macroDir` = <stateRoot>/state/yuanxi/macro (== join(stateDir(), 'yuanxi', 'macro')).
 */
export function macroPaths(stateRoot = resolveStateRoot()) {
  const root = resolve(String(stateRoot))
  const stateDir = join(root, 'state')
  const macroDir = join(stateDir, ...MACRO_SUBDIR)
  const runDir = join(macroDir, 'run')
  return {
    stateRoot: root,
    stateDir,
    macroDir,
    runDir,
    progress: join(runDir, 'progress.json'),
    report: join(macroDir, 'report.json'),
    online: join(macroDir, 'online.json'),
    run: join(runDir, 'run.json'),
    log: join(runDir, 'log.jsonl'),
    stopFlag: join(runDir, 'stop.flag'),
    startLock: join(runDir, 'start.lock'),
    stdout: join(runDir, 'trainer-stdout.log'),
    stderr: join(runDir, 'trainer-stderr.log'),
    modelsDir: join(macroDir, 'models'),
    cacheDir: join(macroDir, 'cache'),
  }
}

/** Candidate Python interpreters (env -> harness venv -> home venv -> `python`). */
export function pythonCandidates(env = process.env) {
  const list = [
    env?.YUANSHI_MACRO_PYTHON,
    env?.YUANSHI_PYTHON,
    join(HARNESS_ROOT, '.venv', 'Scripts', 'python.exe'),
    join(HARNESS_ROOT, '.venv', 'bin', 'python'),
    join(homedir(), 'deepseek-harness', '.venv', 'Scripts', 'python.exe'),
    join(homedir(), 'deepseek-harness', '.venv', 'bin', 'python'),
  ].map(value => String(value ?? '').trim()).filter(Boolean)
  return [...new Set(list)]
}

export function findPython(env = process.env) {
  for (const candidate of pythonCandidates(env)) {
    if (existsSync(candidate)) return candidate
  }
  return 'python'
}

function defaultTrainerCandidates(env = process.env, repo = REPO_ROOT) {
  return [
    env?.YUANSHI_REPO ? join(env.YUANSHI_REPO, 'tools', 'yuanshi_macro', 'train.py') : null,
    // Installed desktop app: the trainer is bundled beside the runtime script.
    join(repo, 'tools', 'yuanshi_macro', 'train.py'),
    join(repo, '..', 'Project-YUANSHI', 'tools', 'yuanshi_macro', 'train.py'),
    join(repo, '..', '..', 'Project-YUANSHI', 'tools', 'yuanshi_macro', 'train.py'),
  ].map(value => value && resolve(value)).filter(Boolean)
}

/** Resolve the Python trainer. YUANSHI_MACRO_TRAINER is an explicit override (may be missing -> caller errors). */
export function resolveTrainer({ env = process.env, repo = REPO_ROOT } = {}) {
  const override = String(env?.YUANSHI_MACRO_TRAINER ?? '').trim()
  if (override) return resolve(override)
  for (const candidate of defaultTrainerCandidates(env, repo)) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function trainerCwd(trainer) {
  // Real layout: <project>/tools/yuanshi_macro/train.py -> run from the project root.
  if (trainer && basename(dirname(trainer)) === 'yuanshi_macro' && basename(dirname(dirname(trainer))) === 'tools') {
    return dirname(dirname(dirname(trainer)))
  }
  return trainer ? dirname(trainer) : REPO_ROOT
}

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

export function parsePid(value) {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : null
}

/**
 * A child that was spawned detached can briefly be a zombie on POSIX when its
 * parent has not reaped it yet; kill(pid, 0) still succeeds for zombies. Treat
 * them as exited so stopTraining() reports/cleans up the same way on Linux and
 * macOS as it does on Windows (where there are no zombies).
 */
function pidIsZombie(pid) {
  try {
    if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      const tail = stat.slice(stat.lastIndexOf(')'))
      if (/^\)\s+Z\b/.test(tail)) return true
    } else if (process.platform === 'darwin') {
      const result = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', timeout: 1200 })
      if (result.status === 0 && /^Z/.test(String(result.stdout).trim())) return true
    }
  } catch { /* fall through: kill(0) result is the best available signal */ }
  return false
}

/** process.kill(pid, 0); EPERM means the pid exists but belongs to another user -> alive. */
export function isPidAlive(pid) {
  const n = parsePid(pid)
  if (!n) return false
  try {
    process.kill(n, 0)
    return !pidIsZombie(n)
  } catch (error) {
    if (error?.code === 'EPERM') return !pidIsZombie(n)
    return false
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)))

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, Number(ms) || 1))
  } catch { /* best effort */ }
}

function errorText(error, limit = 300) {
  return String(error?.message ?? error ?? 'unknown error').slice(0, limit)
}

function clampNumber(value, low, high, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(high, Math.max(low, n))
}

function toInt(value, fallback) {
  const n = Number(value)
  return Number.isInteger(n) ? n : fallback
}

// ---------------------------------------------------------------------------
// Tolerant readers
// ---------------------------------------------------------------------------

/** Read JSON tolerating a half-written file: one retry ~25ms later; returns {value, error, missing}. */
function readJsonTolerant(file, retries = 1) {
  if (!existsSync(file)) return { value: null, error: null, missing: true }
  let lastError = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const text = readFileSync(file, 'utf8')
      if (!text.trim()) {
        lastError = 'empty file'
      } else {
        const value = JSON.parse(text)
        return { value: value && typeof value === 'object' ? value : null, error: null, missing: false }
      }
    } catch (error) {
      lastError = errorText(error, 180)
    }
    if (attempt < retries) sleepSync(25)
  }
  return { value: null, error: `bad JSON in ${basename(file)}: ${lastError}`, missing: false }
}

function readLogTail(file, limit) {
  if (!existsSync(file)) return { lines: [], total: null, error: null }
  try {
    const text = readFileSync(file, 'utf8')
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    return { lines: lines.slice(-limit), total: lines.length, error: null }
  } catch (error) {
    return { lines: [], total: null, error: `cannot read ${basename(file)}: ${errorText(error, 160)}` }
  }
}

/**
 * Read the macro training state. Never throws on missing/corrupt files.
 *
 * @param {string} [stateRoot] D-01 state root (not the `state/` dir)
 * @param {{log?: number}} [options] tail size for run/log.jsonl (default 120, clamped 1..2000)
 * @returns {{ok:true, running:boolean, pid:number|null,
 *   macro:{progress:object|null, report:object|null, online:object|null, run:object|null,
 *          logTail:string[], logLines:number|null, dir:string, stateDir:string,
 *          stopFlag:boolean, errors:Record<string,string>},
 *   mtime:number|null}}
 *
 * `running` is true only when run/run.json carries a live pid (pid from run.json;
 * a progress.pid without run.json is not treated as running). The UI should use
 * macro.progress.phase (done/stopped/error/...) alongside `running`.
 */
export function readMacroStatus(stateRoot = resolveStateRoot(), { log = 120 } = {}) {
  const paths = macroPaths(stateRoot)
  const errors = {}
  const progressR = readJsonTolerant(paths.progress)
  if (progressR.error) errors.progress = progressR.error
  const reportR = readJsonTolerant(paths.report)
  if (reportR.error) errors.report = reportR.error
  const onlineR = readJsonTolerant(paths.online)
  if (onlineR.error) errors.online = onlineR.error
  const runR = readJsonTolerant(paths.run)
  if (runR.error) errors.run = runR.error

  const progress = progressR.value && typeof progressR.value === 'object' ? progressR.value : null
  const report = reportR.value && typeof reportR.value === 'object' ? reportR.value : null
  const online = onlineR.value && typeof onlineR.value === 'object' ? onlineR.value : null
  const run = runR.value && typeof runR.value === 'object' ? runR.value : null

  const pid = parsePid(run?.pid)
  const running = pid !== null && isPidAlive(pid)

  const limit = Math.min(2000, Math.max(1, Math.round(clampNumber(log, 1, 2000, 120))))
  const logRead = readLogTail(paths.log, limit)
  if (logRead.error) errors.log = logRead.error

  let mtime = null
  for (const file of [paths.progress, paths.report, paths.online, paths.run, paths.log]) {
    try {
      const m = statSync(file).mtimeMs
      if (mtime === null || m > mtime) mtime = m
    } catch { /* missing */ }
  }

  const macro = {
    progress,
    report,
    online,
    run,
    logTail: logRead.lines,
    logLines: logRead.total,
    dir: paths.macroDir,
    stateDir: paths.stateDir,
    stopFlag: existsSync(paths.stopFlag),
    errors,
  }
  return { ok: true, running, pid, macro, mtime }
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

const USAGE = [
  'usage: node scripts/yuanshi-macro-train.mjs <start|status|stop> [options]',
  '  start  [--max-hours 4] [--online] [--quick] [--epochs N] [--fresh] [--json]',
  '         [--device auto|cpu|cuda] [--profiles 3m,5m] [--symbols BTC,ETH] [--seq-len N]',
  '  status [--json] [--log 120]',
  '  stop   [--json]',
  '  common: [--state-dir DIR]   (default: $D01_STATE_DIR or ~/.dsh/d01-quant)',
].join('\n')

/**
 * Pure argv parser (no env, no I/O). Unknown options are collected in `unknown`.
 * Value flags accept `--flag value`; boolean flags are presence-only.
 */
export function parseArgs(argv = []) {
  const list = Array.isArray(argv) ? argv.map(String) : []
  const out = {
    command: null, stateDir: null, json: false, help: false,
    maxHours: DEFAULT_MAX_HOURS, quick: false, online: false, epochs: null, fresh: false,
    device: null, profiles: null, symbols: null, seqLen: null,
    seeds: null, patience: null, minEpochs: null, noEarlyStop: false,
    log: 120, unknown: [],
  }
  const valueFlags = new Set(['--max-hours', '--epochs', '--state-dir', '--device', '--profiles', '--symbols', '--seq-len', '--log', '--seeds', '--patience', '--min-epochs'])
  const boolFlags = new Set(['--online', '--quick', '--fresh', '--json', '--help', '-h', '--no-early-stop'])
  for (let i = 0; i < list.length; i += 1) {
    const arg = list[i]
    if (arg === '--help' || arg === '-h') { out.help = true; continue }
    if (boolFlags.has(arg)) {
      if (arg === '--online') out.online = true
      else if (arg === '--quick') out.quick = true
      else if (arg === '--fresh') out.fresh = true
      else if (arg === '--no-early-stop') out.noEarlyStop = true
      else if (arg === '--json') out.json = true
      continue
    }
    if (valueFlags.has(arg)) {
      const next = i + 1 < list.length ? list[i + 1] : undefined
      if (next === undefined || next.startsWith('--')) { out.unknown.push(arg); continue }
      i += 1
      if (arg === '--max-hours') out.maxHours = clampNumber(next, 1, 24, DEFAULT_MAX_HOURS)
      else if (arg === '--epochs') { const n = Math.round(Number(next)); out.epochs = Number.isFinite(n) && n >= 1 ? Math.min(10000, n) : null }
      else if (arg === '--state-dir') out.stateDir = String(next)
      else if (arg === '--device') out.device = String(next)
      else if (arg === '--profiles') out.profiles = String(next).split(',').map(s => s.trim()).filter(Boolean)
      else if (arg === '--symbols') out.symbols = String(next).split(',').map(s => s.trim()).filter(Boolean)
      else if (arg === '--seq-len') { const n = Math.round(Number(next)); out.seqLen = Number.isFinite(n) && n >= 1 ? n : null }
      else if (arg === '--seeds') { const n = Math.round(Number(next)); out.seeds = Number.isFinite(n) && n >= 1 ? Math.min(8, n) : null }
      else if (arg === '--patience') { const n = Math.round(Number(next)); out.patience = Number.isFinite(n) && n >= 1 ? Math.min(1000, n) : null }
      else if (arg === '--min-epochs') { const n = Math.round(Number(next)); out.minEpochs = Number.isFinite(n) && n >= 1 ? Math.min(10000, n) : null }
      else if (arg === '--log') out.log = clampNumber(next, 1, 2000, 120)
      continue
    }
    if (arg.startsWith('-')) { out.unknown.push(arg); continue }
    if (out.command === null) out.command = arg
    else out.unknown.push(arg)
  }
  return out
}

// ---------------------------------------------------------------------------
// run.json
// ---------------------------------------------------------------------------

function writeRunJson(paths, data, { merge = true } = {}) {
  mkdirSync(paths.runDir, { recursive: true })
  let existing = null
  if (merge) {
    const read = readJsonTolerant(paths.run, 0)
    if (read.value && typeof read.value === 'object') existing = read.value
  }
  const merged = { ...(existing ?? {}), ...data }
  if (merged.error === undefined) delete merged.error
  else if (merged.error === null) delete merged.error
  const tmp = `${paths.run}.tmp-${process.pid}`
  writeFileSync(tmp, JSON.stringify(merged, null, 2))
  renameSync(tmp, paths.run)
  return merged
}

function runInfoFromArgs({ pid, startedAt, args, python, trainer, stateRoot, paths }) {
  return {
    pid: pid ?? null,
    startedAt,
    args,
    command: [python, trainer, ...args],
    python,
    trainer,
    stateRoot,
    macroDir: paths.macroDir,
    stdout: paths.stdout,
    stderr: paths.stderr,
  }
}

// ---------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------

function canConnect(host, port, timeoutMs = PROXY_PROBE_MS) {
  return new Promise(resolve => {
    let settled = false
    const socket = net.connect({ host, port })
    const finish = value => {
      if (settled) return
      settled = true
      try { socket.destroy() } catch { /* ignore */ }
      resolve(value)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

/** Local proxy 127.0.0.1:7890 reachable? Used only to fill missing HTTPS_PROXY/HTTP_PROXY. */
export async function localProxyAvailable() {
  return canConnect('127.0.0.1', 7890, PROXY_PROBE_MS)
}

/** Build the trainer env: inherit + state root + unbuffered UTF-8 + proxy defaults (never override existing). */
export function buildTrainerEnv({ stateRoot, env = process.env, proxyAvailable = false } = {}) {
  const next = {
    ...env,
    D01_STATE_DIR: resolve(String(stateRoot)),
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
  }
  if (proxyAvailable) {
    if (!next.HTTPS_PROXY && !next.https_proxy) next.HTTPS_PROXY = MACRO_PROXY_URL
    if (!next.HTTP_PROXY && !next.http_proxy) next.HTTP_PROXY = MACRO_PROXY_URL
  }
  return next
}

/**
 * Spawn the macro trainer detached. Returns a JSON-serialisable result; never throws
 * for expected conditions (already running, missing trainer, spawn failure).
 *
 * @param {object} [options]
 * @param {string} [options.stateRoot] D-01 state root (default env / ~/.dsh/d01-quant)
 * @param {number} [options.maxHours=4] 1..24
 * @param {boolean} [options.quick=false]
 * @param {boolean} [options.online=false]
 * @param {number|null} [options.epochs=null]
 * @param {boolean} [options.fresh=false] clears run/stop.flag only (models are kept)
 * @param {string} [options.device]
 * @param {string[]|string} [options.profiles]
 * @param {string[]|string} [options.symbols]
 * @param {number} [options.seqLen]
 * @param {object} [options.env] env used to locate python/trainer and inherited by the child
 * @param {string} [options.python] python override
 * @param {string} [options.trainer] trainer override (missing -> trainer_missing)
 */
export async function startTraining(options = {}) {
  const env = options.env ?? process.env
  const stateRoot = resolve(String(options.stateRoot ?? resolveStateRoot(env)))
  const paths = macroPaths(stateRoot)
  const maxHours = clampNumber(options.maxHours ?? DEFAULT_MAX_HOURS, 1, 24, DEFAULT_MAX_HOURS)
  const quick = options.quick === true
  const online = options.online === true
  const fresh = options.fresh === true
  let epochs = null
  if (options.epochs !== undefined && options.epochs !== null) {
    const n = Math.round(Number(options.epochs))
    if (Number.isFinite(n)) epochs = Math.min(10000, Math.max(1, n))
  }
  const device = options.device ? String(options.device) : null
  const seeds = options.seeds != null && Number.isFinite(Number(options.seeds)) ? Math.min(8, Math.max(1, Math.round(Number(options.seeds)))) : null
  const patience = options.patience != null && Number.isFinite(Number(options.patience)) ? Math.min(1000, Math.max(1, Math.round(Number(options.patience)))) : null
  const minEpochs = options.minEpochs != null && Number.isFinite(Number(options.minEpochs)) ? Math.min(10000, Math.max(1, Math.round(Number(options.minEpochs)))) : null
  const noEarlyStop = options.noEarlyStop === true
  const toList = value => Array.isArray(value) ? value.map(String).map(s => s.trim()).filter(Boolean)
    : typeof value === 'string' && value.trim() ? value.split(',').map(s => s.trim()).filter(Boolean) : []
  const profiles = toList(options.profiles)
  const symbols = toList(options.symbols)
  const seqLen = options.seqLen === undefined || options.seqLen === null || !Number.isFinite(Number(options.seqLen))
    ? null : Math.max(1, Math.round(Number(options.seqLen)))

  if (starting) return { ok: false, code: 'starting', pid: null, error: '训练正在启动，请稍后重试', stateRoot, macroDir: paths.macroDir }
  starting = true
  let lockFd = null
  try {
    mkdirSync(paths.runDir, { recursive: true })

    // 1) already running? (run/run.json pid must be alive)
    const existingRun = readJsonTolerant(paths.run, 0).value
    const existingPid = parsePid(existingRun?.pid)
    if (existingPid && isPidAlive(existingPid)) {
      return {
        ok: false, code: 'already_running', pid: existingPid, startedAt: existingRun?.startedAt ?? null,
        stateRoot, macroDir: paths.macroDir,
        error: `元始宏观训练已在运行（pid ${existingPid}）；如需重启请先 stop`,
      }
    }

    // 2) best-effort cross-process start lock (stale after 30s)
    try {
      lockFd = openSync(paths.startLock, 'wx')
    } catch (error) {
      if (error?.code === 'EEXIST') {
        let stale = true
        try { stale = Date.now() - statSync(paths.startLock).mtimeMs > START_LOCK_STALE_MS } catch { stale = true }
        if (!stale) return { ok: false, code: 'starting', pid: null, error: '另一训练启动流程正在进行，请稍后重试', stateRoot, macroDir: paths.macroDir }
        try { unlinkSync(paths.startLock) } catch { /* ignore */ }
        try { lockFd = openSync(paths.startLock, 'wx') } catch { lockFd = null }
      }
    }

    // 3) a new start always clears a stale stop flag (fresh only means this; models are kept).
    try { if (existsSync(paths.stopFlag)) unlinkSync(paths.stopFlag) } catch { /* ignore */ }

    // 4) locate trainer + python
    const trainer = options.trainer ? resolve(String(options.trainer)) : resolveTrainer({ env })
    if (!trainer || !existsSync(trainer)) {
      const expected = trainer ?? defaultTrainerCandidates(env).join(' | ')
      const startedAt = new Date().toISOString()
      const result = {
        ok: false, code: 'trainer_missing', pid: null, stateRoot, macroDir: paths.macroDir, trainer: trainer ?? null,
        error: `未找到元始宏观训练器（${expected}）；service-dev 的 tools/yuanshi_macro/train.py 可能尚未就绪，可用 YUANSHI_MACRO_TRAINER 指向 trainer`,
      }
      try { writeRunJson(paths, { pid: null, startedAt, args: [], command: null, python: null, trainer: trainer ?? null, error: result.error }, { merge: false }) } catch { /* ignore */ }
      return result
    }
    const python = options.python ? String(options.python) : findPython(env)

    // 5) trainer argv: only documented flags (--state-dir/--max-hours/--epochs/--quick/--online/--device/--profiles/--seq-len/--symbols)
    const args = ['--state-dir', stateRoot, '--max-hours', String(maxHours)]
    if (epochs !== null) args.push('--epochs', String(epochs))
    if (quick) args.push('--quick')
    if (online) args.push('--online')
    if (device) args.push('--device', device)
    if (profiles.length) args.push('--profiles', profiles.join(','))
    if (symbols.length) args.push('--symbols', symbols.join(','))
    if (seqLen !== null) args.push('--seq-len', String(seqLen))
    if (seeds !== null) args.push('--seeds', String(seeds))
    if (patience !== null) args.push('--patience', String(patience))
    if (minEpochs !== null) args.push('--min-epochs', String(minEpochs))
    if (noEarlyStop) args.push('--no-early-stop')
    // A bundled trainer lives under <resources>/app/runtime; there is no repo
    // data/ directory to write the snapshot into (and Program Files may be
    // read-only). The state cache/report under the user's state root is enough.
    if (String(trainer).replace(/\\/g, '/').includes('/runtime/tools/yuanshi_macro/')) args.push('--no-snapshot')

    // 6) spawn detached; stdout/stderr -> run/trainer-stdout.log / trainer-stderr.log
    const proxyAvailable = await localProxyAvailable()
    const trainerEnv = buildTrainerEnv({ stateRoot, env, proxyAvailable })
    const startedAt = new Date().toISOString()
    let outFd = null
    let errFd = null
    let child = null
    try {
      outFd = openSync(paths.stdout, 'a')
      errFd = openSync(paths.stderr, 'a')
      child = spawn(python, [trainer, ...args], {
        cwd: trainerCwd(trainer),
        env: trainerEnv,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', outFd, errFd],
      })
    } catch (error) {
      const message = `无法启动元始宏观训练器：${errorText(error)}`
      try { writeRunJson(paths, { pid: null, startedAt, args, command: [python, trainer, ...args], python, trainer, error: message }, { merge: false }) } catch { /* ignore */ }
      return { ok: false, code: 'spawn_failed', pid: null, stateRoot, macroDir: paths.macroDir, error: message }
    } finally {
      try { if (outFd !== null) closeSync(outFd) } catch { /* ignore */ }
      try { if (errFd !== null) closeSync(errFd) } catch { /* ignore */ }
    }

    const pid = parsePid(child?.pid)
    const runInfo = runInfoFromArgs({ pid, startedAt, args, python, trainer, stateRoot, paths })
    if (!pid) {
      const message = `训练器进程未获得 pid（python=${python}）；请检查 YUANSHI_MACRO_PYTHON 与 trainer 路径`
      try { writeRunJson(paths, { ...runInfo, pid: null, error: message }, { merge: false }) } catch { /* ignore */ }
      return { ok: false, code: 'spawn_failed', pid: null, stateRoot, macroDir: paths.macroDir, error: message, python, trainer, args }
    }

    child.on('error', error => {
      // Late spawn error: only mark run.json if it still points at this pid.
      try {
        const current = readJsonTolerant(paths.run, 0).value
        if (parsePid(current?.pid) === pid) writeRunJson(paths, { ...current, pid: null, error: `trainer process error: ${errorText(error)}` })
      } catch { /* ignore */ }
    })
    try { child.unref() } catch { /* ignore */ }
    try {
      writeRunJson(paths, runInfo, { merge: true })
      // The trainer may write its own {pid,startedAt,args} run.json right after launch;
      // wait a beat and merge our command/python/trainer/log metadata into it.
      await sleep(120)
      const after = readJsonTolerant(paths.run, 0).value
      if (parsePid(after?.pid) === pid) writeRunJson(paths, { ...after, ...runInfo, pid }, { merge: true })
    } catch { /* run.json is informational; the process is already running */ }

    return {
      ok: true,
      pid,
      startedAt,
      stateRoot,
      macroDir: paths.macroDir,
      args,
      command: runInfo.command,
      python,
      trainer,
      stdout: paths.stdout,
      stderr: paths.stderr,
      progress: paths.progress,
      report: paths.report,
      online: paths.online,
      log: paths.log,
    }
  } finally {
    try { if (lockFd !== null) closeSync(lockFd) } catch { /* ignore */ }
    try { if (existsSync(paths.startLock)) unlinkSync(paths.startLock) } catch { /* ignore */ }
    starting = false
  }
}

// ---------------------------------------------------------------------------
// stop
// ---------------------------------------------------------------------------

/**
 * Graceful stop: write run/stop.flag, wait up to `waitMs` (default 15s) for the
 * pid to exit, then force-kill (taskkill /PID /T /F on Windows; SIGTERM/SIGKILL
 * elsewhere). Does not throw for expected states.
 *
 * @param {{stateRoot?: string, waitMs?: number, env?: object}} [options]
 */
export async function stopTraining(options = {}) {
  const env = options.env ?? process.env
  const stateRoot = resolve(String(options.stateRoot ?? resolveStateRoot(env)))
  const paths = macroPaths(stateRoot)
  const envWait = Number(env?.YUANSHI_MACRO_STOP_WAIT_MS)
  const waitMs = Number.isFinite(Number(options.waitMs))
    ? Math.max(0, Number(options.waitMs))
    : (Number.isFinite(envWait) && envWait >= 0 ? envWait : DEFAULT_STOP_WAIT_MS)
  const run = readJsonTolerant(paths.run, 0).value
  const pid = parsePid(run?.pid)
  if (!pid || !isPidAlive(pid)) {
    try { if (existsSync(paths.stopFlag)) unlinkSync(paths.stopFlag) } catch { /* ignore */ }
    return { ok: true, already_stopped: true, stopped: false, forced: false, pid: pid ?? null, stateRoot, macroDir: paths.macroDir }
  }
  mkdirSync(paths.runDir, { recursive: true })
  const started = Date.now()
  writeFileSync(paths.stopFlag, `${new Date().toISOString()}\n`)
  while (Date.now() - started < waitMs && isPidAlive(pid)) await sleep(100)
  let forced = false
  if (isPidAlive(pid)) {
    forced = true
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 6000 })
      } else {
        try { process.kill(pid, 'SIGTERM') } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    const killDeadline = Date.now() + 3000
    while (Date.now() < killDeadline && isPidAlive(pid)) await sleep(100)
    if (isPidAlive(pid) && process.platform !== 'win32') {
      try { process.kill(pid, 'SIGKILL') } catch { /* ignore */ }
      await sleep(150)
    }
  }
  const stillAlive = isPidAlive(pid)
  if (!stillAlive) {
    try { if (existsSync(paths.stopFlag)) unlinkSync(paths.stopFlag) } catch { /* ignore */ }
  }
  return {
    ok: true,
    already_stopped: false,
    stopped: !stillAlive,
    forced,
    pid,
    stateRoot,
    macroDir: paths.macroDir,
    waitedMs: Math.max(0, Date.now() - started),
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function humanStatus(result) {
  const m = result.macro ?? {}
  const p = m.progress ?? {}
  const phase = p.phase ?? (result.running ? 'running' : m.run ? 'unknown' : 'idle')
  const lines = [
    `[macro] ${result.running ? 'RUNNING' : 'not running'} pid=${result.pid ?? '—'} phase=${phase}${p.epoch != null ? ` epoch=${p.epoch}/${p.totalEpochs ?? '?'}` : ''}${p.elapsedSec != null ? ` elapsed=${Number(p.elapsedSec).toFixed(1)}s` : ''}`,
    `        valAcc=${p.valAcc ?? '—'} valNetMean=${p.valNetMean ?? '—'} bestValAcc=${p.bestValAcc ?? '—'} trainLoss=${p.trainLoss ?? '—'} seed=${p.seed ?? '—'} seedsDone=${p.seedsDone ?? '—'}`,
    `        dir=${m.dir ?? '—'}${m.errors && Object.keys(m.errors).length ? ` warnings=${JSON.stringify(m.errors)}` : ''}`,
  ]
  if (p.message) lines.push(`        message=${p.message}`)
  if (m.report) lines.push(`        report=${JSON.stringify({ version: m.report.version ?? null, testAcc: m.report.testAcc ?? m.report.test_acc ?? null, testNetMean: m.report.testNetMean ?? m.report.test_net_mean ?? null })}`)
  return lines.join('\n')
}

/**
 * CLI entry. Returns an exit code.
 * @param {string[]} argv defaults to process.argv.slice(2)
 */
export async function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv)
  if (parsed.help || !parsed.command) {
    console.log(USAGE)
    return parsed.help ? 0 : 1
  }
  if (parsed.unknown.length) {
    const out = { ok: false, code: 'bad_args', error: `未知或缺少参数：${parsed.unknown.join(' ')}`, usage: USAGE }
    console.log(JSON.stringify(out))
    return 1
  }
  const stateRoot = parsed.stateDir ? resolve(parsed.stateDir) : resolveStateRoot(process.env)
  if (parsed.command === 'start') {
    const result = await startTraining({
      stateRoot,
      maxHours: parsed.maxHours,
      quick: parsed.quick,
      online: parsed.online,
      epochs: parsed.epochs,
      fresh: parsed.fresh,
      device: parsed.device,
      profiles: parsed.profiles,
    symbols: parsed.symbols,
    seqLen: parsed.seqLen,
    seeds: parsed.seeds,
    patience: parsed.patience,
    minEpochs: parsed.minEpochs,
    noEarlyStop: parsed.noEarlyStop,
  })
    if (parsed.json) {
      console.log(JSON.stringify(result))
    } else if (result.ok) {
      console.log(`[macro] started pid=${result.pid} maxHours=${parsed.maxHours}${parsed.quick ? ' quick' : ''}${parsed.online ? ' online' : ''}${parsed.epochs ? ` epochs=${parsed.epochs}` : ''}${parsed.fresh ? ' fresh(stop.flag cleared)' : ''}`)
      console.log(`        stdout=${result.stdout}`)
      console.log(`        stderr=${result.stderr}`)
      console.log(JSON.stringify(result))
    } else {
      console.log(`[macro] start failed: ${result.code ?? 'error'}${result.pid ? ` pid=${result.pid}` : ''} — ${result.error ?? ''}`)
      console.log(JSON.stringify(result))
    }
    return result.ok ? 0 : 1
  }
  if (parsed.command === 'status') {
    const result = readMacroStatus(stateRoot, { log: parsed.log })
    if (parsed.json) console.log(JSON.stringify(result))
    else {
      console.log(humanStatus(result))
      if (result.macro.logTail?.length) {
        console.log('        log tail:')
        for (const line of result.macro.logTail.slice(-5)) console.log(`          ${line}`)
      }
    }
    return 0
  }
  if (parsed.command === 'stop') {
    const result = await stopTraining({ stateRoot })
    if (parsed.json) console.log(JSON.stringify(result))
    else {
      console.log(result.already_stopped
        ? `[macro] already stopped${result.pid ? ` (stale pid ${result.pid})` : ''}`
        : `[macro] ${result.stopped ? 'stopped' : 'STOP REQUESTED (process still alive)'} pid=${result.pid}${result.forced ? ' (forced)' : ' (graceful)'} waited=${result.waitedMs ?? 0}ms`)
      console.log(JSON.stringify(result))
    }
    return result.ok ? 0 : 1
  }
  console.log(JSON.stringify({ ok: false, code: 'bad_command', error: `未知命令 ${parsed.command}`, usage: USAGE }))
  return 1
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (isMain) {
  main().then(code => { process.exitCode = Number.isInteger(code) ? code : 0 }).catch(error => {
    console.log(JSON.stringify({ ok: false, error: errorText(error, 500) }))
    process.exitCode = 1
  })
}

export { PID_FILE_FIELDS }
