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
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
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
    // Deploy / 7-day macro paper-trading loop state (live.py).
    deploy: join(macroDir, 'deploy.json'),
    evolution: join(macroDir, 'evolution.json'),
    liveDir: join(macroDir, 'live'),
    liveStatus: join(macroDir, 'live', 'status.json'),
    liveRun: join(macroDir, 'live', 'run.json'),
    liveStopFlag: join(macroDir, 'live', 'stop.flag'),
    liveLog: join(macroDir, 'live', 'log.jsonl'),
    liveLedger: join(macroDir, 'live', 'ledger.json'),
    liveStdout: join(macroDir, 'live', 'trainer-stdout.log'),
    liveStderr: join(macroDir, 'live', 'trainer-stderr.log'),
    liveStartLock: join(macroDir, 'live', 'start.lock'),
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
    // Installed desktop app: HARNESS_ROOT is the app runtime, so add the
    // harness venv (torch) and DSH runtime python explicitly; otherwise
    // findPython falls back to bare 'python' (not on PATH) and live.py dies
    // silently when started from the 元始训练室 button.
    join('C:\\deepseek-harness', '.venv', 'Scripts', 'python.exe'),
    join(homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe'),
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
  const deployR = readJsonTolerant(paths.deploy)
  if (deployR.error) errors.deploy = deployR.error
  const evolutionR = readJsonTolerant(paths.evolution)
  if (evolutionR.error) errors.evolution = evolutionR.error
  const liveStatusR = readJsonTolerant(paths.liveStatus)
  if (liveStatusR.error) errors.liveStatus = liveStatusR.error
  const liveRunR = readJsonTolerant(paths.liveRun)
  if (liveRunR.error) errors.liveRun = liveRunR.error
  const liveLedgerR = readJsonTolerant(paths.liveLedger)
  if (liveLedgerR.error) errors.liveLedger = liveLedgerR.error

  const progress = progressR.value && typeof progressR.value === 'object' ? progressR.value : null
  const report = reportR.value && typeof reportR.value === 'object' ? reportR.value : null
  const online = onlineR.value && typeof onlineR.value === 'object' ? onlineR.value : null
  const run = runR.value && typeof runR.value === 'object' ? runR.value : null
  const deploy = deployR.value && typeof deployR.value === 'object' ? deployR.value : null
  const evolution = evolutionR.value && typeof evolutionR.value === 'object' ? evolutionR.value : null
  const liveStatus = liveStatusR.value && typeof liveStatusR.value === 'object' ? liveStatusR.value : null
  const liveRun = liveRunR.value && typeof liveRunR.value === 'object' ? liveRunR.value : null
  const liveLedger = liveLedgerR.value && typeof liveLedgerR.value === 'object' ? liveLedgerR.value : null

  const pid = parsePid(run?.pid)
  const running = pid !== null && isPidAlive(pid)
  // Live loop: live/run.json is authoritative for the pid; live/status.json's pid
  // is a fallback so a status-only writer still reads as running while alive.
  const livePid = parsePid(liveRun?.pid) ?? parsePid(liveStatus?.pid) ?? null
  const liveRunning = livePid !== null && isPidAlive(livePid)
  const live = (liveStatus || liveRun || liveLedger)
    ? {
      ...(liveStatus ?? {}),
      running: liveRunning,
      pid: livePid,
      startedAt: liveStatus?.startedAt ?? liveRun?.startedAt ?? null,
      endsAt: liveStatus?.endsAt ?? liveRun?.endsAt ?? null,
      ...(liveLedger ? { ledger: liveLedger } : {}),
    }
    : null

  const limit = Math.min(2000, Math.max(1, Math.round(clampNumber(log, 1, 2000, 120))))
  const logRead = readLogTail(paths.log, limit)
  if (logRead.error) errors.log = logRead.error
  const liveLogRead = readLogTail(paths.liveLog, 30)
  if (liveLogRead.error) errors.liveLog = liveLogRead.error

  let mtime = null
  for (const file of [paths.progress, paths.report, paths.online, paths.run, paths.log,
    paths.deploy, paths.evolution, paths.liveStatus, paths.liveRun, paths.liveLedger, paths.liveLog]) {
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
    liveStopFlag: existsSync(paths.liveStopFlag),
    liveLogTail: liveLogRead.lines,
    liveLogLines: liveLogRead.total,
    deploy,
    live,
    evolution,
    liveRunning,
    errors,
  }
  return { ok: true, running, pid, macro, mtime, deploy, live, evolution, liveRunning, liveLogTail: liveLogRead.lines }
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

const USAGE = [
  'usage: node scripts/yuanshi-macro-train.mjs <command> [options]',
  '  start  [--max-hours 4] [--online] [--quick] [--epochs N] [--fresh] [--json]',
  '         [--device auto|cpu|cuda] [--profiles 3m,5m] [--symbols BTC,ETH] [--seq-len N]',
  '  status [--json] [--log 120]',
  '  stop   [--json]',
  '  deploy [--version V] [--days 7] [--threshold 0..0.5] [--no-start] [--json]',
  '         (manual deploy/rollback: --version ys-macro-*|ys-macro-ft-*|baseline; default keeps the current deploy version)',
  '  undeploy [--json]                                              (deploy.active=false; stops the live loop)',
  '  live-start [--days 7] [--json]                                 (requires deploy.active=true)',
  '  live-stop [--json]                                             (stops the loop; deploy.active unchanged)',
  '  live-status [--json] [--log 120]                               (status with deploy/live/evolution merged)',
  '  finetune [--json]                                              (one-shot gated fine-tune via live.py --finetune-once)',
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
    days: 7, threshold: null, noStart: false, version: null,
    log: 120, unknown: [],
  }
  const valueFlags = new Set(['--max-hours', '--epochs', '--state-dir', '--device', '--profiles', '--symbols', '--seq-len', '--log', '--seeds', '--patience', '--min-epochs', '--days', '--threshold', '--version'])
  const boolFlags = new Set(['--online', '--quick', '--fresh', '--json', '--help', '-h', '--no-early-stop', '--no-start'])
  for (let i = 0; i < list.length; i += 1) {
    const arg = list[i]
    if (arg === '--help' || arg === '-h') { out.help = true; continue }
    if (boolFlags.has(arg)) {
      if (arg === '--online') out.online = true
      else if (arg === '--quick') out.quick = true
      else if (arg === '--fresh') out.fresh = true
      else if (arg === '--no-early-stop') out.noEarlyStop = true
      else if (arg === '--no-start') out.noStart = true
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
      else if (arg === '--days') out.days = clampDays(next)
      else if (arg === '--threshold') { const n = Number(next); out.threshold = Number.isFinite(n) ? Math.round(Math.min(0.5, Math.max(0, n)) * 1e8) / 1e8 : null }
      else if (arg === '--version') out.version = String(next).trim() || null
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
      // On a slow machine the child's own run.json write can land after the first
      // merge (the fake trainer in CI takes ~0.5s on macOS). Merge a couple more
      // times briefly so python/trainer/command metadata is not lost to that race.
      await sleep(250)
      const after2 = readJsonTolerant(paths.run, 0).value
      if (parsePid(after2?.pid) === pid) writeRunJson(paths, { ...after2, ...runInfo, pid }, { merge: true })
      await sleep(300)
      const after3 = readJsonTolerant(paths.run, 0).value
      if (parsePid(after3?.pid) === pid) writeRunJson(paths, { ...after3, ...runInfo, pid }, { merge: true })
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
// Model deploy / 7-day live paper-trading loop / manual fine-tune
// ---------------------------------------------------------------------------

function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, JSON.stringify(value, null, 2))
  renameSync(tmp, file)
  return value
}

function clampDays(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 7
  return Math.min(30, Math.max(1, Math.round(n)))
}

/**
 * Resolve the macro live-loop script: YUANSHI_MACRO_LIVE override (explicit;
 * may be missing -> caller errors), else live.py beside the trainer / in the
 * sibling Project-YUANSHI tools dir / bundled desktop layout.
 */
export function resolveLiveScript({ env = process.env, repo = REPO_ROOT } = {}) {
  const override = String(env?.YUANSHI_MACRO_LIVE ?? '').trim()
  if (override) return resolve(override)
  const trainer = resolveTrainer({ env, repo })
  const candidates = []
  // Prefer the fullmarket live loop (FullMarketNet/FullMarketNetV3). The
  // generic tools/yuanshi_macro/live.py is the legacy macro CNN CLI with
  // `{run,status,smoke}` subcommands and rejects --loop/--ckpt/--data-dir.
  if (trainer) {
    // ONE model (FullMarketNetV3 ALL 434) → v3 live loop first; v2 live.py only
    // as a fallback for an explicitly selected legacy v2 checkpoint.
    candidates.push(join(dirname(trainer), 'fullmarket', 'live_v3.py'))
    candidates.push(join(dirname(trainer), 'fullmarket', 'live.py'))
    candidates.push(join(dirname(trainer), 'live.py'))
  }
  if (env?.YUANSHI_REPO) {
    candidates.push(join(env.YUANSHI_REPO, 'tools', 'yuanshi_macro', 'fullmarket', 'live_v3.py'))
    candidates.push(join(env.YUANSHI_REPO, 'tools', 'yuanshi_macro', 'fullmarket', 'live.py'))
    candidates.push(join(env.YUANSHI_REPO, 'tools', 'yuanshi_macro', 'live.py'))
  }
  candidates.push(
    join(repo, 'tools', 'yuanshi_macro', 'fullmarket', 'live_v3.py'),
    join(repo, 'tools', 'yuanshi_macro', 'fullmarket', 'live.py'),
    join(repo, 'tools', 'yuanshi_macro', 'live.py'),
    join(repo, '..', 'Project-YUANSHI', 'tools', 'yuanshi_macro', 'fullmarket', 'live_v3.py'),
    join(repo, '..', 'Project-YUANSHI', 'tools', 'yuanshi_macro', 'fullmarket', 'live.py'),
    join(repo, '..', 'Project-YUANSHI', 'tools', 'yuanshi_macro', 'live.py'),
    join(repo, '..', '..', 'Project-YUANSHI', 'tools', 'yuanshi_macro', 'fullmarket', 'live_v3.py'),
    join(repo, '..', '..', 'Project-YUANSHI', 'tools', 'yuanshi_macro', 'fullmarket', 'live.py'),
    join(repo, '..', '..', 'Project-YUANSHI', 'tools', 'yuanshi_macro', 'live.py'),
  )
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return resolve(candidate)
  }
  return null
}

/** live.py `run` argv (only documented flags of fullmarket/live.py). */
export function liveRunArgs(stateRoot, { days = 7, interval = 30, device = 'auto', ckpt = null, dataDir = null, refreshCmd = '', threshold = null, profiles = null, grace = 180 } = {}) {
  const out = ['--loop', '--state-dir', stateRoot]
  if (ckpt) out.push('--ckpt', String(ckpt))
  if (dataDir) out.push('--data-dir', String(dataDir))
  if (refreshCmd) out.push('--refresh-cmd', String(refreshCmd))
  if (threshold !== null && threshold !== undefined && Number.isFinite(Number(threshold))) out.push('--threshold', String(threshold))
  if (profiles) out.push('--profiles', String(profiles))
  out.push('--days', String(clampDays(days)), '--interval', String(interval), '--grace', String(grace), '--device', String(device || 'auto'))
  return out
}

function liveRuntime(paths) {
  const run = readJsonTolerant(paths.liveRun, 0).value
  const status = readJsonTolerant(paths.liveStatus, 0).value
  const pid = parsePid(run?.pid) ?? parsePid(status?.pid) ?? null
  return { run: run && typeof run === 'object' ? run : null, status: status && typeof status === 'object' ? status : null, pid, alive: pid !== null && isPidAlive(pid) }
}

// A live.py process can stay alive while its status.json is in error state
// (e.g. a checkpoint/model-profile mismatch on a due-profile subset). Treat
// that as stale for deploy/start: stop it and respawn, otherwise pressing
// “上线 / 启动 7 天模拟盘” would keep returning already_running with the old error.
function liveErrored(rt) {
  const st = rt?.status
  if (!st || typeof st !== 'object') return false
  return st.state === 'error' || st.ok === false || st.running === false
}

function liveSnapshot(paths, rt) {
  if (!rt.alive) return null
  return {
    running: true,
    pid: rt.pid,
    startedAt: rt.run?.startedAt ?? rt.status?.startedAt ?? null,
    endsAt: rt.run?.endsAt ?? rt.status?.endsAt ?? null,
    days: rt.status?.days ?? rt.run?.days ?? null,
  }
}

function writeLiveRun(paths, data, { merge = true } = {}) {
  let existing = null
  if (merge) {
    const read = readJsonTolerant(paths.liveRun, 0)
    if (read.value && typeof read.value === 'object') existing = read.value
  }
  const merged = { ...(existing ?? {}), ...data }
  if (merged.error === undefined || merged.error === null) delete merged.error
  writeJsonAtomic(paths.liveRun, merged)
  return merged
}

function reportThreshold(report) {
  const tiers = report?.confidence?.tiers
  let value = null
  if (tiers && typeof tiers === 'object' && !Array.isArray(tiers) && tiers['20'] && typeof tiers['20'] === 'object') {
    value = Number(tiers['20'].threshold)
  }
  if (!Number.isFinite(value)) value = Number(report?.confidence?.threshold ?? report?.threshold)
  return Number.isFinite(value) ? value : null
}

function reportProfiles(report) {
  const raw = report?.data?.profiles ?? report?.profiles
  const list = Array.isArray(raw)
    ? raw.map(item => (typeof item === 'string' ? item : String(item?.timeframe ?? item?.profile ?? item?.key ?? '')))
      .map(s => s.split('|')[0].trim())
      .filter(Boolean)
    : []
  const unique = [...new Set(list)]
  return unique.length ? unique : ['4h', '8h', '12h', '24h']
}

/**
 * Scan macro model checkpoints the same way the status view does:
 *   - models/model.pt           -> report.version (baseline)
 *   - models/ft-<stamp>.pt      -> ys-macro-ft-<stamp>
 *   - models/ys-macro-*.pt      -> named full checkpoint, version = basename minus .pt
 *   - best.pt / last.pt         -> aliases, never listed or deployable
 * Same version in several files: exact named file > deploy.modelPath > ft/model.pt.
 */
function scanMacroModelFiles(paths, { deploy = null, report = null } = {}) {
  const baselineVersion = report?.version ? String(report.version) : null
  let files = []
  try { files = readdirSync(paths.modelsDir).filter(name => name.endsWith('.pt')) } catch { files = [] }
  const statMs = name => { try { return statSync(join(paths.modelsDir, name)).mtimeMs } catch { return null } }
  const candidates = new Map()
  const put = (version, modelPath, priority, mtimeMs) => {
    if (!version || !modelPath) return
    const prev = candidates.get(version)
    if (!prev || priority > prev.priority) candidates.set(version, { modelPath, priority, mtimeMs })
  }
  if (baselineVersion && files.includes('model.pt')) put(baselineVersion, 'models/model.pt', 1, statMs('model.pt'))
  for (const name of files) {
    if (name === 'best.pt' || name === 'last.pt' || name === 'model.pt') continue
    if (/^ft-.+\.pt$/.test(name)) put(`ys-macro-${name.replace(/\.pt$/, '')}`, `models/${name}`, 1, statMs(name))
    else if (/^ys-macro-.+\.pt$/.test(name)) put(name.replace(/\.pt$/, ''), `models/${name}`, 3, statMs(name))
  }
  // deploy.modelPath is authoritative over derived names when that file exists,
  // but an exact named checkpoint still wins (per "精确命名文件/deploy.modelPath").
  if (deploy?.version && typeof deploy.modelPath === 'string' && deploy.modelPath.trim()) {
    const modelPath = deploy.modelPath.trim().replace(/\\/g, '/')
    const file = modelPath.split('/').pop()
    if (files.includes(file)) put(String(deploy.version), modelPath, 2, statMs(file))
  }
  return { candidates, versions: [...candidates.keys()].sort(), files, baselineVersion, baselineExists: files.includes('model.pt') }
}

/** Resolve a deployable modelPath for a version (named file > scan map > deploy.modelPath); null if unknown. */
function resolveMacroVersionModel(scan, version, { deploy = null } = {}) {
  const v = String(version ?? '').trim()
  if (!v || v === 'best' || v === 'last' || v === 'model') return null
  // exact named file models/<version>.pt (also handles arbitrary version names)
  if (scan.files.includes(`${v}.pt`)) return `models/${v}.pt`
  const hit = scan.candidates.get(v)
  if (hit) return hit.modelPath
  if (deploy?.version === v && typeof deploy.modelPath === 'string' && deploy.modelPath.trim()) {
    const modelPath = deploy.modelPath.trim().replace(/\\/g, '/')
    if (scan.files.includes(modelPath.split('/').pop())) return modelPath
  }
  return null
}

/**
 * Read the per-version metadata sidecar `models/<version>.json` (written by the
 * trainer beside each checkpoint). Tolerant: missing/bad JSON -> null.
 * Mirrors macro.js readModelSidecar; the two modules stay import-independent.
 */
function readMacroSidecar(paths, version) {
  try {
    const v = String(version ?? '')
    if (!v || /[\\/]/.test(v)) return null
    const file = join(paths.modelsDir, `${v}.json`)
    if (!existsSync(file)) return null
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
  } catch {
    return null
  }
}

/** A valid sidecar threshold: finite within 0..0.5; otherwise null. */
function sidecarThresholdOf(sidecar) {
  if (!sidecar) return null
  const n = Number(sidecar.threshold)
  return Number.isFinite(n) && n >= 0 && n <= 0.5 ? Math.round(n * 1e8) / 1e8 : null
}

/**
 * Deploy the trained model (write deploy.json) and, unless startLive=false,
 * start the 7-day macro paper-trading loop via live.py.
 *
 * Version selection (manual deploy / rollback):
 *   - `version` given: must resolve to a scanned checkpoint (named ys-macro-*.pt,
 *     ft-*.pt -> ys-macro-ft-*, baseline model.pt -> report.version). Unknown ->
 *     {ok:false, code:'unknown_version', versions:[...]} and deploy.json is NOT written.
 *   - no `version`: keep the currently deployed version when its model file still
 *     exists, else report.version (never silently reset an FT/named deploy to baseline).
 * Switching versions only rewrites deploy.json. A running live loop is NOT
 * restarted: it keeps its pid and picks up the new deploy version on its next
 * live boundary (old-version rows for the current slot are ignored by the adapter).
 * Existing deploy fields (threshold/thresholdTier/profiles/initialCapital/
 * startedAt/days + unknown fields) are preserved unless explicitly overridden.
 *
 * @param {{stateRoot?: string, env?: object, days?: number, threshold?: number,
 *          startLive?: boolean, initialCapital?: number, version?: string}} [options]
 * @returns {Promise<object>} `{ok:true, deploy, previousVersion, changed, live, liveScript}`
 *   (or already_running), `{ok:false, code:'no_report'|'unknown_version'|'live_script_missing'|'spawn_failed', ...}`
 */
export async function deployMacro(options = {}) {
  const env = options.env ?? process.env
  const stateRoot = resolve(String(options.stateRoot ?? resolveStateRoot(env)))
  const paths = macroPaths(stateRoot)
  const reportRaw = readJsonTolerant(paths.report, 0).value
  const report = reportRaw && typeof reportRaw === 'object' ? reportRaw : null
  const existingRaw = readJsonTolerant(paths.deploy, 0).value
  const existing = existingRaw && typeof existingRaw === 'object' ? existingRaw : null
  const scan = scanMacroModelFiles(paths, { deploy: existing, report })
  const requestedVersion = options.version !== undefined && options.version !== null && String(options.version).trim()
    ? String(options.version).trim() : null
  const prevVersion = existing?.version ? String(existing.version) : null
  let version = null
  let modelPath = null
  if (requestedVersion) {
    modelPath = resolveMacroVersionModel(scan, requestedVersion, { deploy: existing })
    if (!modelPath) {
      return {
        ok: false, code: 'unknown_version',
        error: `未找到模型版本 ${requestedVersion} 对应的 checkpoint（models/*.pt）；可用版本：${scan.versions.join(', ') || '无'}`,
        versions: scan.versions, stateRoot, macroDir: paths.macroDir,
      }
    }
    version = requestedVersion
  } else {
    // Keep the current deployment when its model file exists; otherwise fall back to report.version.
    if (existing?.version) {
      const existingPath = resolveMacroVersionModel(scan, String(existing.version), { deploy: existing })
      if (existingPath) { version = String(existing.version); modelPath = existingPath }
    }
    if (!version && report?.version) {
      version = String(report.version)
      modelPath = resolveMacroVersionModel(scan, version, { deploy: existing }) ?? 'models/model.pt'
    }
    if (!version) {
      return {
        ok: false, code: 'no_report',
        error: '尚无训练报告 report.json（或缺少 version），且没有可用的已部署模型版本；请先完成一次宏观训练或显式指定 version',
        versions: scan.versions, stateRoot, macroDir: paths.macroDir,
      }
    }
  }

  const days = options.days !== undefined && options.days !== null && options.days !== ''
    ? clampDays(options.days)
    : (existing && Number.isFinite(Number(existing.days)) ? clampDays(existing.days) : 7)
  // Threshold priority (per-version metadata; full models and FT models use
  // different high-confidence bars):
  //   explicit threshold (route body.threshold / CLI --threshold)
  //   > sidecar threshold of the selected version (models/<version>.json)
  //   > report tier-20 threshold when the selected version IS report.version
  //   > current deploy.threshold
  //   > 0.05
  // With no explicit version ("keep the current deployment") an existing
  // deploy.threshold is never changed silently: explicit > current > sidecar/report.
  let explicitThreshold = null
  if (options.threshold !== undefined && options.threshold !== null && options.threshold !== '') {
    const n = Number(options.threshold)
    if (Number.isFinite(n)) explicitThreshold = Math.round(Math.min(0.5, Math.max(0, n)) * 1e8) / 1e8
  }
  const sidecar = readMacroSidecar(paths, version)
  const sidecarThreshold = sidecarThresholdOf(sidecar)
  const reportTierThreshold = version === report?.version ? reportThreshold(report) : null
  const existingThreshold = existing && Number.isFinite(Number(existing.threshold)) ? Number(existing.threshold) : null
  let threshold = explicitThreshold
  if (threshold === null) {
    if (requestedVersion) {
      if (sidecarThreshold !== null) threshold = sidecarThreshold
      else if (reportTierThreshold !== null) threshold = reportTierThreshold
      else if (existingThreshold !== null) threshold = existingThreshold
      else threshold = 0.05
    } else {
      if (existingThreshold !== null) threshold = existingThreshold
      else if (sidecarThreshold !== null) threshold = sidecarThreshold
      else if (reportTierThreshold !== null) threshold = reportTierThreshold
      else threshold = 0.05
    }
  }
  const profiles = existing && Array.isArray(existing.profiles) && existing.profiles.length
    ? existing.profiles.map(String)
    : reportProfiles(report)
  const initialCapital = existing && Number.isFinite(Number(existing.initialCapital))
    ? Number(existing.initialCapital)
    : (Number.isFinite(Number(options.initialCapital)) ? Number(options.initialCapital) : 100000)
  const now = new Date().toISOString()
  // Preserve every existing field (threshold/profiles/startedAt/days/lastFineTuneAt/...).
  const deploy = {
    ...(existing ?? {}),
    active: true,
    version,
    modelPath,
    profiles,
    threshold,
    // The deployed threshold always denotes the tier-20 high-confidence bar
    // (explicit override / sidecar / report tier 20 / current); keep it '20'.
    thresholdTier: '20',
    initialCapital,
    startedAt: existing?.startedAt ?? now,
    updatedAt: now,
    source: 'manual',
    days,
    lastDeployAt: now,
    lastDeployBy: 'manual',
  }
  const changed = Boolean(prevVersion !== version || (existing?.modelPath ?? null) !== modelPath || existing?.active !== true)
  const base = { deploy, previousVersion: prevVersion, changed, threshold: deploy.threshold }
  writeJsonAtomic(paths.deploy, deploy)
  const liveScript = resolveLiveScript({ env })
  const rt = liveRuntime(paths)
  if (rt.alive && !liveErrored(rt)) {
    // Manual deploy/rollback never restarts a running loop: same pid, same args.
    return { ok: true, ...base, already_running: true, pid: rt.pid, live: liveSnapshot(paths, rt), liveScript: liveScript ?? null }
  }
  if (rt.alive && liveErrored(rt)) {
    // stale error loop: stop and respawn with the deployed checkpoint
    try { await stopLiveMacro({ stateRoot, env, waitMs: 1500 }) } catch { /* best effort */ }
  }
  if (options.startLive === false) {
    return { ok: true, ...base, already_running: false, pid: null, live: null, liveScript: liveScript ?? null }
  }
  const live = await startLiveMacro({ stateRoot, env, days })
  if (!live.ok) {
    return {
      ok: false, code: live.code ?? 'live_start_failed',
      error: live.error ?? '模型已写入 deploy.json（active=true），但模拟盘启动失败；可稍后 live-start 重试或 undeploy',
      ...base, live: null, liveScript: live.liveScript ?? liveScript ?? null,
    }
  }
  if (live.already_running) {
    return { ok: true, ...base, already_running: true, pid: live.pid, live: liveSnapshot(paths, liveRuntime(paths)), liveScript: live.liveScript ?? liveScript ?? null }
  }
  return {
    ok: true, ...base,
    live: { running: true, pid: live.pid, startedAt: live.startedAt, endsAt: live.endsAt, days: live.days, liveDir: live.liveDir },
    liveScript: live.liveScript ?? liveScript ?? null,
  }
}

/**
 * Take the model offline: deploy.active=false, and stop the live loop if it is
 * running (stop.flag -> wait -> kill). Safe when nothing is deployed/running.
 */
export async function undeployMacro(options = {}) {
  const env = options.env ?? process.env
  const stateRoot = resolve(String(options.stateRoot ?? resolveStateRoot(env)))
  const paths = macroPaths(stateRoot)
  const existing = readJsonTolerant(paths.deploy, 0).value
  const now = new Date().toISOString()
  const deploy = {
    ...(existing && typeof existing === 'object' ? existing : {}),
    active: false,
    updatedAt: now,
  }
  writeJsonAtomic(paths.deploy, deploy)
  const stop = await stopLiveMacro({ stateRoot, env, waitMs: options.waitMs })
  return {
    ok: true,
    deploy,
    stopped: stop.stopped === true || stop.already_stopped === true,
    already_stopped: stop.already_stopped === true,
    forced: stop.forced === true,
    pid: stop.pid ?? null,
    live: stop,
    stateRoot,
    macroDir: paths.macroDir,
  }
}

/**
 * Start the 7-day macro paper-trading loop (live.py run). Requires
 * deploy.json.active===true. Does not change deploy.active.
 */
export async function startLiveMacro(options = {}) {
  const env = options.env ?? process.env
  const stateRoot = resolve(String(options.stateRoot ?? resolveStateRoot(env)))
  const paths = macroPaths(stateRoot)
  const deploy = readJsonTolerant(paths.deploy, 0).value
  if (!deploy || typeof deploy !== 'object' || deploy.active !== true) {
    return { ok: false, code: 'not_deployed', error: '模型尚未上线（deploy.json.active !== true）；请先上线模型', stateRoot, macroDir: paths.macroDir }
  }
  const days = clampDays(options.days ?? deploy.days ?? 7)
  const rt = liveRuntime(paths)
  if (rt.alive) {
    if (!liveErrored(rt)) {
      return { ok: true, already_running: true, pid: rt.pid, live: liveSnapshot(paths, rt), liveScript: resolveLiveScript({ env }) ?? null, stateRoot, macroDir: paths.macroDir }
    }
    // alive but in error state: stop stale loop, then respawn below
    try { await stopLiveMacro({ stateRoot, env, waitMs: 1500 }) } catch { /* best effort */ }
  }
  const liveScript = options.liveScript ? resolve(String(options.liveScript)) : resolveLiveScript({ env })
  if (!liveScript || !existsSync(liveScript)) {
    return {
      ok: false, code: 'live_script_missing', pid: null, liveScript: liveScript ?? null, stateRoot, macroDir: paths.macroDir,
      error: `未找到宏观模拟盘脚本 live.py（${liveScript ?? 'tools/yuanshi_macro/live.py'}）；service-dev 的 trainer 可能尚未就绪，可用 YUANSHI_MACRO_LIVE 指向它`,
    }
  }
  const python = options.python ? String(options.python) : findPython(env)
  const device = options.device ? String(options.device) : String(deploy.device || 'auto')
  // Build the REAL live.py argv from deploy.json. Previously only generic
  // --days/--interval/--warmup-days flags were passed (no --loop/--ckpt/
  // --data-dir/--refresh-cmd, and flags live.py does not even accept), so
  // starting from 元始训练室 spawned a no-op/error loop with bare `python`.
  const ckpt = options.ckpt ?? deploy.ckptPath ?? deploy.modelPath ?? null
  const dataDir = options.dataDir ?? deploy.dataDir ?? env?.D01_FULLMARKET_LIVE_DIR ?? join('C:\\deepseek-harness', 'fullmarket-live-data')
  const threshold = options.threshold ?? deploy.threshold ?? null
  const grace = Number(options.grace ?? deploy.graceSec ?? 180) || 180
  const refreshScript = join(dirname(liveScript), 'refresh.py')
  const seedDir = join(dirname(String(dataDir)), 'fullmarket-data')
  const autoRefreshCmd = (existsSync(refreshScript) && existsSync(seedDir))
    ? `"${python}" "${refreshScript}" --once --out-dir "${dataDir}" --seed-dir "${seedDir}" --json`
    : ''
  const refreshCmd = String(options.refreshCmd ?? deploy.refreshCmd ?? '').trim() || autoRefreshCmd
  const args = liveRunArgs(stateRoot, { days, device, ckpt, dataDir, refreshCmd, threshold, grace })
  if (basename(liveScript).startsWith('live_v3')) {
    const macroStateDir = options.macroStateDir ?? env?.D01_FULLMARKET_DIR ?? join('C:\\deepseek-harness', 'fullmarket-state')
    args.push('--macro-state-dir', String(macroStateDir), '--evidence-state-dir', join(stateRoot, 'state'))
  }
  try { mkdirSync(paths.liveDir, { recursive: true }) } catch { /* ignore */ }
  try { if (existsSync(paths.liveStopFlag)) unlinkSync(paths.liveStopFlag) } catch { /* ignore */ }
  const proxyAvailable = await localProxyAvailable()
  const liveEnv = buildTrainerEnv({ stateRoot, env, proxyAvailable })
  const startedAt = new Date().toISOString()
  const endsAt = new Date(Date.now() + days * 86400000).toISOString()
  let outFd = null
  let errFd = null
  let child = null
  try {
    outFd = openSync(paths.liveStdout, 'a')
    errFd = openSync(paths.liveStderr, 'a')
    child = spawn(python, [liveScript, ...args], {
      cwd: trainerCwd(liveScript),
      env: liveEnv,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', outFd, errFd],
    })
  } catch (error) {
    const message = `无法启动宏观模拟盘：${errorText(error)}`
    try { writeLiveRun(paths, { pid: null, startedAt, endsAt, days, args, error: message }, { merge: false }) } catch { /* ignore */ }
    return { ok: false, code: 'spawn_failed', pid: null, error: message, liveScript, stateRoot, macroDir: paths.macroDir }
  } finally {
    try { if (outFd !== null) closeSync(outFd) } catch { /* ignore */ }
    try { if (errFd !== null) closeSync(errFd) } catch { /* ignore */ }
  }
  const pid = parsePid(child?.pid)
  const runInfo = {
    pid: pid ?? null, startedAt, endsAt, days, args,
    command: [python, liveScript, ...args], python, liveScript, stateRoot,
    macroDir: paths.macroDir, liveDir: paths.liveDir, stdout: paths.liveStdout, stderr: paths.liveStderr, log: paths.liveLog,
  }
  if (!pid) {
    const message = `模拟盘进程未获得 pid（python=${python}）；请检查 YUANSHI_MACRO_PYTHON 与 live.py 路径`
    try { writeLiveRun(paths, { ...runInfo, pid: null, error: message }, { merge: false }) } catch { /* ignore */ }
    return { ok: false, code: 'spawn_failed', pid: null, error: message, liveScript, stateRoot, macroDir: paths.macroDir }
  }
  child.on('error', error => {
    try {
      const current = readJsonTolerant(paths.liveRun, 0).value
      if (parsePid(current?.pid) === pid) writeLiveRun(paths, { ...current, pid: null, error: `live process error: ${errorText(error)}` })
    } catch { /* ignore */ }
  })
  try { child.unref() } catch { /* ignore */ }
  try {
    writeLiveRun(paths, runInfo, { merge: true })
    // live.py may write its own {pid,startedAt,endsAt,args} run.json right after launch.
    await sleep(120)
    const after = readJsonTolerant(paths.liveRun, 0).value
    if (parsePid(after?.pid) === pid) writeLiveRun(paths, { ...after, ...runInfo, pid }, { merge: true })
  } catch { /* informational */ }
  return {
    ok: true, pid, startedAt, endsAt, days, stateRoot, macroDir: paths.macroDir, liveDir: paths.liveDir,
    liveScript, python, args, command: runInfo.command,
    stdout: paths.liveStdout, stderr: paths.liveStderr, log: paths.liveLog,
  }
}

/**
 * Stop the live loop only (deploy.active is NOT changed): write live/stop.flag,
 * wait up to `waitMs`/15s, then kill. Safe when nothing is running.
 */
export async function stopLiveMacro(options = {}) {
  const env = options.env ?? process.env
  const stateRoot = resolve(String(options.stateRoot ?? resolveStateRoot(env)))
  const paths = macroPaths(stateRoot)
  const envWait = Number(env?.YUANSHI_MACRO_STOP_WAIT_MS)
  const waitMs = Number.isFinite(Number(options.waitMs))
    ? Math.max(0, Number(options.waitMs))
    : (Number.isFinite(envWait) && envWait >= 0 ? envWait : DEFAULT_STOP_WAIT_MS)
  const rt = liveRuntime(paths)
  const pid = rt.pid
  if (!pid || !rt.alive) {
    try { if (existsSync(paths.liveStopFlag)) unlinkSync(paths.liveStopFlag) } catch { /* ignore */ }
    return { ok: true, already_stopped: true, stopped: false, forced: false, pid: pid ?? null, stateRoot, macroDir: paths.macroDir, liveDir: paths.liveDir }
  }
  mkdirSync(paths.liveDir, { recursive: true })
  const started = Date.now()
  writeFileSync(paths.liveStopFlag, `${new Date().toISOString()}\n`)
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
    try { if (existsSync(paths.liveStopFlag)) unlinkSync(paths.liveStopFlag) } catch { /* ignore */ }
  }
  return {
    ok: true, already_stopped: false, stopped: !stillAlive, forced, pid, stateRoot,
    macroDir: paths.macroDir, liveDir: paths.liveDir, waitedMs: Math.max(0, Date.now() - started),
  }
}

/**
 * One-shot gated fine-tune: `python live.py --state-dir <root> --finetune-once
 * --device cuda`. Reads evolution.json's last round. Blocks up to timeoutMs
 * (default 180s; route awaits it, UI shows busy).
 */
export async function finetuneMacro(options = {}) {
  const env = options.env ?? process.env
  const stateRoot = resolve(String(options.stateRoot ?? resolveStateRoot(env)))
  const paths = macroPaths(stateRoot)
  const liveScript = options.liveScript ? resolve(String(options.liveScript)) : resolveLiveScript({ env })
  if (!liveScript || !existsSync(liveScript)) {
    return {
      ok: false, code: 'live_script_missing', error: `未找到 live.py（${liveScript ?? 'tools/yuanshi_macro/live.py'}）；无法手动微调，可用 YUANSHI_MACRO_LIVE 指向它`,
      liveScript: liveScript ?? null, stateRoot, macroDir: paths.macroDir,
    }
  }
  const timeoutMs = Math.min(300000, Math.max(1000, Math.round(Number(options.timeoutMs ?? 180000) || 180000)))
  const python = options.python ? String(options.python) : findPython(env)
  const device = options.device ? String(options.device) : 'cuda'
  const args = ['--state-dir', stateRoot, '--finetune-once', '--device', device]
  const proxyAvailable = await localProxyAvailable()
  const childEnv = buildTrainerEnv({ stateRoot, env, proxyAvailable })
  const started = Date.now()
  const result = spawnSync(python, [liveScript, ...args], {
    cwd: trainerCwd(liveScript),
    env: childEnv,
    timeout: timeoutMs,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
  const exitCode = Number.isInteger(result.status) ? result.status : null
  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim()
  const outputTail = combined ? combined.split(/\r?\n/).map(line => line.trimEnd()).filter(Boolean).slice(-40) : []
  const timedOut = Boolean(result.error && (result.error.code === 'ETIMEDOUT' || result.signal === 'SIGTERM'))
  const base = { liveScript, stateRoot, macroDir: paths.macroDir, exitCode, outputTail, elapsedMs: Math.max(0, Date.now() - started) }
  if (result.error && exitCode === null) {
    return { ok: false, code: timedOut ? 'finetune_timeout' : 'finetune_failed', error: timedOut ? `微调超时（${timeoutMs}ms）` : `微调进程失败：${errorText(result.error)}`, timedOut, ...base }
  }
  if (exitCode !== 0) {
    return { ok: false, code: 'finetune_failed', error: `微调失败（exit ${exitCode}）`, ...base }
  }
  const evolution = readJsonTolerant(paths.evolution, 0).value
  const rounds = Array.isArray(evolution?.rounds) ? evolution.rounds : []
  const round = rounds.length ? rounds[rounds.length - 1] : null
  if (!evolution || !round) {
    return { ok: false, code: 'no_evolution', error: '微调命令已完成但未找到 evolution.json / rounds（可能没有可微调样本或尚未满足门控）', evolution: evolution ?? null, round: null, accepted: false, ...base }
  }
  return { ok: true, accepted: round?.accepted === true, round, evolution, ...base }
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
  if (parsed.command === 'deploy') {
    // --days is only forwarded when explicitly given so `deploy --version X`
    // keeps the existing deploy's days; threshold is likewise preserved when omitted.
    const result = await deployMacro({
      stateRoot, env: process.env,
      days: argv.includes('--days') ? parsed.days : undefined,
      threshold: parsed.threshold,
      startLive: parsed.noStart !== true,
      version: parsed.version,
    })
    if (parsed.json) console.log(JSON.stringify(result))
    else {
      console.log(result.ok
        ? `[macro] deployed ${result.deploy.version} model=${result.deploy.modelPath} changed=${Boolean(result.changed)} previous=${result.previousVersion ?? '—'} threshold=${result.deploy.threshold} profiles=${result.deploy.profiles.join(',')} days=${result.deploy.days} active=${result.deploy.active} live=${result.already_running ? `already_running pid=${result.pid}` : (result.live?.pid ? `pid=${result.live.pid} endsAt=${result.live.endsAt ?? '—'}` : 'not started')}`
        : `[macro] deploy failed: ${result.code ?? 'error'} — ${result.error ?? ''}`)
      console.log(JSON.stringify(result))
    }
    return result.ok === false ? 1 : 0
  }
  if (parsed.command === 'undeploy') {
    const result = await undeployMacro({ stateRoot, env: process.env })
    if (parsed.json) console.log(JSON.stringify(result))
    else {
      console.log(`[macro] undeployed active=${result.deploy.active} live_stopped=${result.stopped}${result.pid ? ` pid=${result.pid}` : ''}${result.forced ? ' (forced)' : ''}`)
      console.log(JSON.stringify(result))
    }
    return result.ok === false ? 1 : 0
  }
  if (parsed.command === 'live-start') {
    const result = await startLiveMacro({ stateRoot, env: process.env, days: parsed.days })
    if (parsed.json) console.log(JSON.stringify(result))
    else {
      console.log(result.ok
        ? `[macro] live ${result.already_running ? `already running pid=${result.pid}` : `started pid=${result.pid} days=${result.days} endsAt=${result.endsAt}`}`
        : `[macro] live start failed: ${result.code ?? 'error'} — ${result.error ?? ''}`)
      console.log(JSON.stringify(result))
    }
    return result.ok === false ? 1 : 0
  }
  if (parsed.command === 'live-stop') {
    const result = await stopLiveMacro({ stateRoot, env: process.env })
    if (parsed.json) console.log(JSON.stringify(result))
    else {
      console.log(result.already_stopped
        ? `[macro] live already stopped${result.pid ? ` (stale pid ${result.pid})` : ''}`
        : `[macro] live ${result.stopped ? 'stopped' : 'STOP REQUESTED (process still alive)'} pid=${result.pid}${result.forced ? ' (forced)' : ' (graceful)'} waited=${result.waitedMs ?? 0}ms`)
      console.log(JSON.stringify(result))
    }
    return result.ok === false ? 1 : 0
  }
  if (parsed.command === 'live-status') {
    const result = readMacroStatus(stateRoot, { log: parsed.log })
    if (parsed.json) console.log(JSON.stringify(result))
    else {
      console.log(humanStatus(result))
      const d = result.deploy ?? {}
      const l = result.live ?? {}
      console.log(`[macro] live ${result.liveRunning ? 'RUNNING' : 'not running'} pid=${l.pid ?? '—'} state=${l.state ?? '—'}${l.ticks != null ? ` ticks=${l.ticks}` : ''}${l.equity != null ? ` equity=${l.equity}` : ''}${l.returnPct != null ? ` returnPct=${Number(l.returnPct).toFixed(2)}` : ''}${l.modelVersion ? ` model=${l.modelVersion}` : ''}`)
      console.log(`        deploy=${d.active === true ? `active version=${d.version ?? '—'} threshold=${d.threshold ?? '—'} profiles=${(d.profiles ?? []).join(',')} days=${d.days ?? '—'}` : 'not deployed'} evolution=${result.evolution ? `rounds=${(result.evolution.rounds ?? []).length} accepted=${result.evolution.accepted ?? 0} rejected=${result.evolution.rejected ?? 0}` : '—'}`)
    }
    return 0
  }
  if (parsed.command === 'finetune') {
    const result = await finetuneMacro({ stateRoot, env: process.env })
    if (parsed.json) console.log(JSON.stringify(result))
    else {
      console.log(result.ok
        ? `[macro] finetune done accepted=${result.accepted} round=${result.round?.versionAfter ?? '—'} exit=${result.exitCode} elapsed=${result.elapsedMs}ms`
        : `[macro] finetune failed: ${result.code ?? 'error'} — ${result.error ?? ''}`)
      console.log(JSON.stringify(result))
    }
    return result.ok === false ? 1 : 0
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
