/**
 * YUANSHI macro training room control plane tests (offline).
 *
 * Covers the pure status reader (missing/valid/dead pid/corrupt JSON/log tail),
 * the Node control script (start/stop/status, argv mapping, already-running,
 * missing trainer) and the CLI surface. A fake trainer written in JS is run by
 * Node itself (YUANSHI_MACRO_PYTHON=process.execPath) — no Python, no network,
 * no real training. D-01 host routes are covered via the same imported module
 * their handlers call (index.js cannot be imported without the host plugin ctx).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-yuanxi-macro-'))
const SCRIPT = fileURLToPath(new URL('../scripts/yuanshi-macro-train.mjs', import.meta.url))
const macro = await import('../scripts/yuanshi-macro-train.mjs')
const { macroPaths, readMacroStatus, isPidAlive, parseArgs, parsePid, startTraining, stopTraining, buildTrainerEnv, resolveStateRoot, findPython, resolveTrainer, resolveLiveScript, deployMacro, undeployMacro, startLiveMacro, stopLiveMacro, finetuneMacro } = macro

const trackedPids = []
process.on('exit', () => {
  for (const pid of trackedPids) { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } }
  try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* best effort */ }
})

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const stateRootOf = name => join(ROOT, name)
const writeJson = (file, value) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify(value, null, 2)) }
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const deadPid = () => spawnSync(process.execPath, ['-e', 'process.exit(0)']).pid

function fakeTrainer() {
  const file = join(ROOT, 'fake-trainer.cjs')
  writeFileSync(file, [
    "const fs = require('fs'), path = require('path');",
    'const argv = process.argv.slice(2);',
    "const val = (name, d = null) => { const i = argv.indexOf('--' + name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d };",
    'const stateRoot = path.resolve(val("state-dir", process.cwd()));',
    'const macro = path.join(stateRoot, "state", "yuanxi", "macro");',
    'const run = path.join(macro, "run");',
    'fs.mkdirSync(run, { recursive: true });',
    'const now = () => new Date().toISOString();',
    'const startedAt = now();',
    'fs.writeFileSync(path.join(run, "run.json"), JSON.stringify({ pid: process.pid, startedAt, args: argv }));',
    'fs.writeFileSync(path.join(run, "argv.json"), JSON.stringify(argv));',
    "const totalEpochs = Number(val('epochs', 1)) || 1;",
    'const writeProgress = (over = {}) => { const p = { ok: true, phase: "training", message: "fake trainer", pid: process.pid, startedAt, updatedAt: now(), elapsedSec: 0.1, maxHours: Number(val("max-hours", 4)), epoch: 1, totalEpochs, seed: 41, seedsDone: 1, trainLoss: 0.5, valAcc: 0.55, valNetMean: 0.001, valHighConfAcc: 0.6, valHighConfCoverage: 0.3, testAcc: 0.53, testNetMean: 0.0005, testHighConfAcc: 0.6, testHighConfCoverage: 0.3, bestEpoch: 1, bestValAcc: 0.55, curves: { trainLoss: [0.5], valAcc: [0.55], valNet: [0.001], valHighConfAcc: [0.6] }, data: { symbols: ["BTC"], bars: 120 }, ...over }; fs.writeFileSync(path.join(run, "progress.json"), JSON.stringify(p)); };',
    'writeProgress();',
    'fs.appendFileSync(path.join(run, "log.jsonl"), JSON.stringify({ ts: Date.now(), level: "info", msg: "fake trainer started", pid: process.pid }) + "\\n");',
    'const stop = path.join(run, "stop.flag");',
    'let stopped = false;',
    'const stopNow = () => { if (stopped) return; stopped = true; writeProgress({ phase: "stopped", message: "fake trainer stopped", updatedAt: now(), elapsedSec: 0.5 }); fs.appendFileSync(path.join(run, "log.jsonl"), JSON.stringify({ ts: Date.now(), level: "info", msg: "fake trainer stopped" }) + "\\n"); try { fs.unlinkSync(stop); } catch {} fs.writeFileSync(path.join(macro, "report.json"), JSON.stringify({ version: "fake-macro-1", testAcc: 0.53, testNetMean: 0.0005 })); clearInterval(timer); setTimeout(() => process.exit(0), 20); };',
    'const timer = setInterval(() => { if (!stopped && fs.existsSync(stop)) stopNow(); }, 70);',
    'setTimeout(() => { if (stopped) return; writeProgress({ phase: "done", message: "fake trainer done" }); try { if (fs.existsSync(stop)) fs.unlinkSync(stop); } catch {} clearInterval(timer); process.exit(0); }, Number(process.env.FAKE_TRAINER_LIFETIME_MS || 60000));',
  ].join('\n'))
  return file
}

function testEnv(trainer) {
  return {
    ...process.env,
    YUANSHI_MACRO_TRAINER: trainer,
    YUANSHI_MACRO_PYTHON: process.execPath,
    YUANSHI_MACRO_STOP_WAIT_MS: '4000',
    FAKE_TRAINER_LIFETIME_MS: '60000',
  }
}

// ---------------------------------------------------------------------------
// Paths / pure helpers
// ---------------------------------------------------------------------------

test('macroPaths: state root -> <root>/state/yuanxi/macro with run/ + report/online/models/cache', () => {
  const root = join(ROOT, 'paths-case')
  const p = macroPaths(root)
  assert.equal(p.stateRoot, root)
  assert.equal(p.stateDir, join(root, 'state'))
  assert.equal(p.macroDir, join(root, 'state', 'yuanxi', 'macro'))
  assert.equal(p.runDir, join(p.macroDir, 'run'))
  assert.equal(p.progress, join(p.macroDir, 'run', 'progress.json'))
  assert.equal(p.run, join(p.macroDir, 'run', 'run.json'))
  assert.equal(p.log, join(p.macroDir, 'run', 'log.jsonl'))
  assert.equal(p.stopFlag, join(p.macroDir, 'run', 'stop.flag'))
  assert.equal(p.stdout, join(p.macroDir, 'run', 'trainer-stdout.log'))
  assert.equal(p.stderr, join(p.macroDir, 'run', 'trainer-stderr.log'))
  assert.equal(p.report, join(p.macroDir, 'report.json'))
  assert.equal(p.online, join(p.macroDir, 'online.json'))
  assert.equal(p.modelsDir, join(p.macroDir, 'models'))
  assert.equal(p.cacheDir, join(p.macroDir, 'cache'))
  // state root resolution matches D-01: D01_STATE_DIR wins, else ~/.dsh/d01-quant
  assert.equal(resolveStateRoot({ D01_STATE_DIR: root }), root)
  assert.equal(resolveStateRoot({}), join(homedir(), '.dsh', 'd01-quant'))
  // default stateRoot parameter behaves like resolveStateRoot()
  assert.equal(macroPaths().macroDir, join(resolveStateRoot(process.env), 'state', 'yuanxi', 'macro'))
})

test('parseArgs: start/status/stop options, defaults, clamping and unknown collection', () => {
  assert.deepEqual(parseArgs(['status']), { command: 'status', stateDir: null, json: false, help: false, maxHours: 4, quick: false, online: false, epochs: null, fresh: false, device: null, profiles: null, symbols: null, seqLen: null, seeds: null, patience: null, minEpochs: null, noEarlyStop: false, days: 7, threshold: null, noStart: false, log: 120, unknown: [] })
  const longRun = parseArgs(['start', '--seeds', '3', '--patience', '20', '--min-epochs', '20', '--no-early-stop'])
  assert.equal(longRun.seeds, 3)
  assert.equal(longRun.patience, 20)
  assert.equal(longRun.minEpochs, 20)
  assert.equal(longRun.noEarlyStop, true)
  const start = parseArgs(['start', '--max-hours', '2.5', '--online', '--quick', '--epochs', '3', '--fresh', '--state-dir', 'C:/tmp/x', '--json', '--device', 'cpu', '--profiles', '3m,5m', '--symbols', 'BTC,ETH', '--seq-len', '64'])
  assert.equal(start.command, 'start')
  assert.equal(start.maxHours, 2.5)
  assert.equal(start.online, true)
  assert.equal(start.quick, true)
  assert.equal(start.epochs, 3)
  assert.equal(start.fresh, true)
  assert.equal(start.stateDir, 'C:/tmp/x')
  assert.equal(start.json, true)
  assert.equal(start.device, 'cpu')
  assert.deepEqual(start.profiles, ['3m', '5m'])
  assert.deepEqual(start.symbols, ['BTC', 'ETH'])
  assert.equal(start.seqLen, 64)
  assert.deepEqual(start.unknown, [])
  // clamping / invalid values never throw
  assert.equal(parseArgs(['start', '--max-hours', '99']).maxHours, 24)
  assert.equal(parseArgs(['start', '--max-hours', '0']).maxHours, 1)
  assert.equal(parseArgs(['start', '--max-hours', 'oops']).maxHours, 4)
  assert.equal(parseArgs(['start', '--epochs', '0']).epochs, null)
  // deploy/live/finetune flags: --days clamped 1..30, --threshold 0..0.5, --no-start boolean
  const deployArgs = parseArgs(['deploy', '--days', '99', '--threshold', '0.9', '--no-start', '--json'])
  assert.equal(deployArgs.command, 'deploy')
  assert.equal(deployArgs.days, 30)
  assert.equal(deployArgs.threshold, 0.5)
  assert.equal(deployArgs.noStart, true)
  assert.equal(deployArgs.json, true)
  assert.equal(parseArgs(['deploy', '--days', '0']).days, 1)
  assert.equal(parseArgs(['deploy', '--threshold', '-1']).threshold, 0)
  assert.equal(parseArgs(['deploy', '--threshold', 'oops']).threshold, null)
  assert.equal(parseArgs(['live-start']).days, 7)
  assert.equal(parseArgs(['finetune']).command, 'finetune')
  assert.equal(parseArgs(['status', '--log', '5000']).log, 2000)
  assert.equal(parseArgs(['status', '--log', '0']).log, 1)
  // unknown flags / extra positionals are collected, not executed
  assert.deepEqual(parseArgs(['start', '--bogus', 'x']).unknown, ['--bogus', 'x'])
  assert.deepEqual(parseArgs(['start', '--max-hours']).unknown, ['--max-hours'])
  assert.equal(parseArgs(['--help']).help, true)
  assert.equal(parseArgs([]).command, null)
})

// ---------------------------------------------------------------------------
// readMacroStatus
// ---------------------------------------------------------------------------

test('readMacroStatus: missing files are not an error; valid state + live pid => running; dead pid => not running', async () => {
  const root = stateRootOf('status-case')
  const p = macroPaths(root)
  const empty = readMacroStatus(root)
  assert.equal(empty.ok, true)
  assert.equal(empty.running, false)
  assert.equal(empty.pid, null)
  assert.equal(empty.mtime, null)
  assert.equal(empty.macro.progress, null)
  assert.equal(empty.macro.report, null)
  assert.equal(empty.macro.online, null)
  assert.equal(empty.macro.run, null)
  assert.deepEqual(empty.macro.logTail, [])
  assert.equal(empty.macro.logLines, null)
  assert.equal(empty.macro.dir, p.macroDir)
  assert.deepEqual(empty.macro.errors, {})
  assert.equal(empty.macro.stopFlag, false)

  // live pid = current process; progress/report/online/run/log all present
  writeJson(p.run, { pid: process.pid, startedAt: '2026-12-18T02:00:00.000Z', args: ['--state-dir', root] })
  writeJson(p.progress, { ok: true, phase: 'training', message: 'epoch 2', pid: process.pid, epoch: 2, totalEpochs: 5, seed: 42, elapsedSec: 12.5, valAcc: 0.56, valNetMean: 0.0012, trainLoss: 0.41 })
  writeJson(p.report, { version: 'ys-macro-test', testAcc: 0.54, testNetMean: 0.0004 })
  writeJson(p.online, { version: 'ys-macro-online', updatedAt: '2026-12-18T02:05:00.000Z' })
  writeFileSync(p.log, ['{"i":0}', '{"i":1}', '{"i":2}'].join('\n') + '\n')
  const live = readMacroStatus(root)
  assert.equal(live.ok, true)
  assert.equal(live.running, true)
  assert.equal(live.pid, process.pid)
  assert.equal(live.macro.progress.phase, 'training')
  assert.equal(live.macro.progress.epoch, 2)
  assert.equal(live.macro.progress.valAcc, 0.56)
  assert.equal(live.macro.report.version, 'ys-macro-test')
  assert.equal(live.macro.online.version, 'ys-macro-online')
  assert.equal(live.macro.run.pid, process.pid)
  assert.deepEqual(live.macro.logTail, ['{"i":0}', '{"i":1}', '{"i":2}'])
  assert.equal(live.macro.logLines, 3)
  assert.equal(typeof live.mtime, 'number')

  // dead pid in run.json -> not running (progress.phase may still say training)
  const dead = deadPid()
  writeJson(p.run, { pid: dead, startedAt: '2026-12-18T02:00:00.000Z', args: [] })
  const gone = readMacroStatus(root)
  assert.equal(gone.pid, dead)
  assert.equal(gone.running, false)
  assert.equal(gone.macro.progress.phase, 'training', 'the reader reports files as-is; UI combines with running/phase')

  // no run.json at all: progress.pid alone must NOT make it "running"
  const root2 = stateRootOf('status-no-run')
  writeJson(macroPaths(root2).progress, { ok: true, phase: 'training', pid: process.pid })
  const noRun = readMacroStatus(root2)
  assert.equal(noRun.pid, null)
  assert.equal(noRun.running, false)
  assert.equal(noRun.macro.progress.pid, process.pid)

  // stop.flag is surfaced
  writeFileSync(p.stopFlag, 'stop')
  assert.equal(readMacroStatus(root).macro.stopFlag, true)
})

test('readMacroStatus: corrupt/half-written JSON returns null + error for that file, other files still load; log tail limit', async () => {
  const root = stateRootOf('status-corrupt')
  const p = macroPaths(root)
  writeJson(p.run, { pid: deadPid(), startedAt: 'x', args: [] })
  writeJson(p.report, { version: 'ok-report' })
  writeFileSync(p.progress, '{"ok":true,"phase":"training","epoch":') // truncated mid-write
  writeFileSync(p.online, '')
  const r = readMacroStatus(root)
  assert.equal(r.ok, true)
  assert.equal(r.running, false)
  assert.equal(r.macro.progress, null, 'truncated JSON -> null, never throws')
  assert.equal(r.macro.online, null)
  assert.match(r.macro.errors.progress, /bad JSON in progress\.json/)
  assert.match(r.macro.errors.online, /bad JSON in online\.json/)
  assert.equal(r.macro.report.version, 'ok-report', 'other files still load')
  assert.equal(r.macro.run.pid, r.pid)

  // once the writer finishes, the next read succeeds without sticky errors
  writeJson(p.progress, { ok: true, phase: 'validating', epoch: 3 })
  writeJson(p.online, { version: 'online-ok' })
  const fixed = readMacroStatus(root)
  assert.equal(fixed.macro.progress.phase, 'validating')
  assert.equal(fixed.macro.online.version, 'online-ok')
  assert.deepEqual(fixed.macro.errors, {})

  // log tail: default 120, explicit limit, clamped; logLines = total non-empty lines
  const lines = []
  for (let i = 0; i < 250; i += 1) lines.push(JSON.stringify({ ts: i, level: 'info', msg: `line ${i}` }))
  writeFileSync(p.log, lines.join('\n') + '\n\n')
  const dflt = readMacroStatus(root)
  assert.equal(dflt.macro.logLines, 250)
  assert.equal(dflt.macro.logTail.length, 120)
  assert.match(dflt.macro.logTail[0], /"msg":"line 130"/)
  assert.match(dflt.macro.logTail.at(-1), /"msg":"line 249"/)
  const short = readMacroStatus(root, { log: 10 })
  assert.equal(short.macro.logTail.length, 10)
  assert.match(short.macro.logTail[0], /"msg":"line 240"/)
  const big = readMacroStatus(root, { log: 99999 })
  assert.equal(big.macro.logTail.length, 250)
})

// ---------------------------------------------------------------------------
// start / stop / status with a fake trainer
// ---------------------------------------------------------------------------

test('start/stop/status with a fake trainer: run.json, alive pid, already_running, stop.flag exit, args mapping', async () => {
  const trainer = fakeTrainer()
  const env = testEnv(trainer)
  const root = stateRootOf('e2e-case')
  const p = macroPaths(root)
  // stale stop flag from an old run must be cleared by start
  mkdirSync(p.runDir, { recursive: true })
  writeFileSync(p.stopFlag, 'old-stop')

  const started = await startTraining({ stateRoot: root, env, maxHours: 1, quick: true, epochs: 3, fresh: true })
  assert.equal(started.ok, true, started.error)
  assert.ok(Number.isInteger(started.pid) && started.pid > 0)
  trackedPids.push(started.pid)
  assert.equal(isPidAlive(started.pid), true)
  assert.equal(started.trainer, trainer)
  assert.equal(started.python, process.execPath)
  assert.deepEqual(started.args, ['--state-dir', root, '--max-hours', '1', '--epochs', '3', '--quick'])
  assert.equal(existsSync(p.stdout), true)
  assert.equal(existsSync(p.stderr), true)

  await sleep(220)
  // run.json is merged with our metadata + the fake trainer's own fields
  const run = readJson(p.run)
  assert.equal(run.pid, started.pid)
  assert.equal(run.python, process.execPath)
  assert.equal(run.trainer, trainer)
  assert.ok(Array.isArray(run.command))
  assert.equal(run.command[0], process.execPath)
  assert.equal(run.command[1], trainer)
  assert.ok(run.startedAt)
  assert.equal(readJson(join(p.runDir, 'argv.json')).includes('--quick'), true)
  assert.equal(existsSync(p.stopFlag), false, 'stale stop.flag is cleared before spawn')

  const live = readMacroStatus(root)
  assert.equal(live.running, true)
  assert.equal(live.pid, started.pid)
  assert.equal(live.macro.progress.phase, 'training')
  assert.equal(live.macro.progress.pid, started.pid)
  assert.equal(live.macro.progress.totalEpochs, 3)
  assert.equal(live.macro.logLines >= 1, true)

  // second start while alive -> already_running, same pid, no new process
  const again = await startTraining({ stateRoot: root, env, maxHours: 1, quick: true })
  assert.equal(again.ok, false)
  assert.equal(again.code, 'already_running')
  assert.equal(again.pid, started.pid)

  // stop: writes stop.flag; fake trainer notices, writes stopped progress, exits
  const stopped = await stopTraining({ stateRoot: root, env, waitMs: 4000 })
  assert.equal(stopped.ok, true)
  assert.equal(stopped.already_stopped, false)
  assert.equal(stopped.pid, started.pid)
  assert.equal(stopped.stopped, true, 'fake trainer exits after seeing stop.flag')
  assert.equal(stopped.forced, false)
  assert.equal(isPidAlive(started.pid), false)
  const after = readMacroStatus(root)
  assert.equal(after.running, false)
  assert.equal(after.macro.progress.phase, 'stopped')
  assert.equal(after.macro.stopFlag, false, 'fake trainer removed the flag')
  assert.equal(after.macro.report.version, 'fake-macro-1', 'trainer report.json is visible')
  assert.equal(after.macro.errors && Object.keys(after.macro.errors).length, 0)

  // stopping again is a harmless no-op
  const noop = await stopTraining({ stateRoot: root, env, waitMs: 500 })
  assert.equal(noop.ok, true)
  assert.equal(noop.already_stopped, true)
  assert.equal(noop.stopped, false)

  // restart with more options: verify the documented argv mapping (never unknown flags)
  const second = await startTraining({ stateRoot: root, env, maxHours: 2, online: true, device: 'cpu', profiles: ['3m', '5m'], symbols: ['BTC'], seqLen: 64 })
  assert.equal(second.ok, true, second.error)
  trackedPids.push(second.pid)
  await sleep(220)
  const argv = readJson(join(p.runDir, 'argv.json'))
  assert.deepEqual(argv, [
    '--state-dir', root, '--max-hours', '2', '--online',
    '--device', 'cpu', '--profiles', '3m,5m', '--symbols', 'BTC', '--seq-len', '64',
  ])
  assert.equal(argv.includes('--fresh'), false, 'fresh is handled by the Node script, never passed to the trainer')
  assert.equal(second.ok, true)
  await stopTraining({ stateRoot: root, env, waitMs: 4000 })
})

test('startTraining: missing trainer returns trainer_missing JSON and records {error} in run.json; no process spawned', async () => {
  const root = stateRootOf('missing-case')
  const missing = join(ROOT, 'nope', 'train.py')
  const env = { ...process.env, YUANSHI_MACRO_TRAINER: missing, YUANSHI_MACRO_PYTHON: process.execPath }
  const result = await startTraining({ stateRoot: root, env, maxHours: 1, quick: true })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'trainer_missing')
  assert.equal(result.pid, null)
  assert.match(result.error, /未找到元始宏观训练器/)
  const p = macroPaths(root)
  assert.equal(existsSync(p.run), true)
  const run = readJson(p.run)
  assert.match(run.error, /未找到元始宏观训练器/)
  assert.equal(run.pid, null)
  const status = readMacroStatus(root)
  assert.equal(status.running, false)
  assert.equal(status.pid, null)
  assert.equal(status.macro.run.error.includes('未找到'), true)
  // resolveTrainer honours the explicit override even when the file is missing
  assert.equal(resolveTrainer({ env }), missing)
  assert.equal(findPython({ YUANSHI_MACRO_PYTHON: process.execPath }), process.execPath)
})

test('buildTrainerEnv: inherits env, sets state root + unbuffered UTF-8, fills proxy only when missing', () => {
  const stateRoot = stateRootOf('env-case')
  const a = buildTrainerEnv({ stateRoot, env: { PATH: 'x' }, proxyAvailable: true })
  assert.equal(a.D01_STATE_DIR, stateRoot)
  assert.equal(a.PYTHONUNBUFFERED, '1')
  assert.equal(a.PYTHONIOENCODING, 'utf-8')
  assert.equal(a.PATH, 'x')
  assert.equal(a.HTTPS_PROXY, 'http://127.0.0.1:7890')
  assert.equal(a.HTTP_PROXY, 'http://127.0.0.1:7890')
  // existing proxy settings are never overwritten
  const b = buildTrainerEnv({ stateRoot, env: { HTTPS_PROXY: 'http://corp:8080', http_proxy: 'http://lower:1' }, proxyAvailable: true })
  assert.equal(b.HTTPS_PROXY, 'http://corp:8080')
  assert.equal(b.http_proxy, 'http://lower:1')
  assert.equal(b.HTTP_PROXY, undefined)
  // no local proxy -> leave the proxy vars alone
  const c = buildTrainerEnv({ stateRoot, env: {}, proxyAvailable: false })
  assert.equal(c.HTTPS_PROXY, undefined)
  assert.equal(c.HTTP_PROXY, undefined)
})

// ---------------------------------------------------------------------------
// CLI surface (same command the routes/UI scripts use)
// ---------------------------------------------------------------------------

test('CLI: status --json reads the fake trainer state; stop --json is idempotent; bad args return structured errors', async () => {
  const trainer = fakeTrainer()
  const env = testEnv(trainer)
  const root = stateRootOf('cli-case')
  const started = await startTraining({ stateRoot: root, env, maxHours: 1, quick: true })
  assert.equal(started.ok, true, started.error)
  trackedPids.push(started.pid)
  await sleep(220)

  const statusRun = spawnSync(process.execPath, [SCRIPT, 'status', '--json', '--state-dir', root], { encoding: 'utf8', env, timeout: 15000 })
  assert.equal(statusRun.status, 0, statusRun.stderr)
  const status = JSON.parse(statusRun.stdout.trim())
  assert.equal(status.ok, true)
  assert.equal(status.running, true)
  assert.equal(status.pid, started.pid)
  assert.equal(status.macro.progress.phase, 'training')
  assert.equal(status.macro.dir, macroPaths(root).macroDir)
  assert.ok(Array.isArray(status.macro.logTail))

  const stopRun = spawnSync(process.execPath, [SCRIPT, 'stop', '--json', '--state-dir', root], { encoding: 'utf8', env, timeout: 20000 })
  assert.equal(stopRun.status, 0, stopRun.stderr)
  const stopped = JSON.parse(stopRun.stdout.trim())
  assert.equal(stopped.ok, true)
  assert.equal(stopped.stopped, true)
  assert.equal(isPidAlive(started.pid), false)

  const idle = spawnSync(process.execPath, [SCRIPT, 'stop', '--json', '--state-dir', root], { encoding: 'utf8', env, timeout: 15000 })
  assert.equal(idle.status, 0)
  assert.equal(JSON.parse(idle.stdout.trim()).already_stopped, true)

  const human = spawnSync(process.execPath, [SCRIPT, 'status', '--state-dir', root], { encoding: 'utf8', env, timeout: 15000 })
  assert.equal(human.status, 0)
  assert.match(human.stdout, /\[macro\]/)
  assert.match(human.stdout, /phase=stopped/)

  const bad = spawnSync(process.execPath, [SCRIPT, 'start', '--bogus', '--json'], { encoding: 'utf8', env, timeout: 15000 })
  assert.equal(bad.status, 1)
  const badJson = JSON.parse(bad.stdout.trim())
  assert.equal(badJson.ok, false)
  assert.equal(badJson.code, 'bad_args')

  // The route handlers pass maxHours in 1..24 and epochs as an integer; the
  // same startTraining() options are exercised above. Missing state dirs just
  // read as an empty, non-running training room.
  const fresh = readMacroStatus(stateRootOf('cli-empty'))
  assert.equal(fresh.running, false)
  assert.equal(fresh.macro.progress, null)
})

// ---------------------------------------------------------------------------
// Model go-live / 7-day live loop / manual fine-tune (fake live.py in JS)
// ---------------------------------------------------------------------------

/** Fake `live.py` run by Node itself: run loop (stop.flag aware) or --finetune-once. */
function fakeLive() {
  const file = join(ROOT, 'fake-live.cjs')
  writeFileSync(file, [
    "const fs = require('fs'), path = require('path');",
    'const argv = process.argv.slice(2);',
    'const val = (name, d = null) => { const i = argv.indexOf("--" + name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d };',
    'const stateRoot = path.resolve(val("state-dir", process.cwd()));',
    'const macro = path.join(stateRoot, "state", "yuanxi", "macro");',
    'const live = path.join(macro, "live");',
    'fs.mkdirSync(live, { recursive: true });',
    'const now = () => new Date().toISOString();',
    'if (argv.includes("--finetune-once")) {',
    '  const evoFile = path.join(macro, "evolution.json");',
    '  let evo = { rounds: [], accepted: 0, rejected: 0 };',
    '  try { evo = JSON.parse(fs.readFileSync(evoFile, "utf8")); } catch {}',
    '  if (!Array.isArray(evo.rounds)) evo.rounds = [];',
    '  const round = { at: now(), versionBefore: "ys-macro-test", versionAfter: "ys-macro-ft-test", samples: 40, holdoutSamples: 10, beforeAcc: 0.55, candidateAcc: 0.57, beforeNetMean: 0.001, candidateNetMean: 0.0015, accepted: true, reason: "ok" };',
    '  evo.rounds.push(round); evo.accepted = (evo.accepted || 0) + 1; evo.lastAt = now(); evo.lastAcceptedAt = now(); evo.updatedAt = now();',
    '  fs.writeFileSync(evoFile, JSON.stringify(evo, null, 2));',
    '  const depFile = path.join(macro, "deploy.json");',
    '  try { const dep = JSON.parse(fs.readFileSync(depFile, "utf8")); dep.version = "ys-macro-ft-test"; dep.updatedAt = now(); fs.writeFileSync(depFile, JSON.stringify(dep, null, 2)); } catch {}',
    '  console.log("finetune ok round=" + evo.rounds.length);',
    '  process.exit(0);',
    '}',
    'const days = Number(val("days", 7)) || 7;',
    'const startedAt = now();',
    'const endsAt = new Date(Date.now() + days * 86400000).toISOString();',
    'fs.writeFileSync(path.join(live, "run.json"), JSON.stringify({ pid: process.pid, startedAt, endsAt, args: argv }));',
    'fs.writeFileSync(path.join(live, "argv.json"), JSON.stringify(argv));',
    'const writeStatus = (over = {}) => fs.writeFileSync(path.join(live, "status.json"), JSON.stringify({ ok: true, running: true, pid: process.pid, state: "running", startedAt, endsAt, days, intervalSec: 30, lastTickAt: startedAt, nextTickAt: endsAt, ticks: 1, modelVersion: "ys-macro-test", deployed: true, warmup: { forecasts: 0, outcomes: 0, trades: 0, done: true }, forecasts: 2, outcomes: 1, trades: 1, closedTrades: 0, openPositions: 0, equity: 100000, initialCapital: 100000, returnPct: 0, accuracy: 0.55, highConfAccuracy: 0.6, highConfCoverage: 0.2, highConfSamples: 10, experienceSamples: 0, evolution: { rounds: 0, accepted: 0, rejected: 0, lastAt: null, lastAcceptedAt: null }, lastFineTuneAt: null, lastError: null, note: "fake live", ...over }));',
    'writeStatus();',
    'fs.writeFileSync(path.join(live, "ledger.json"), JSON.stringify({ initialCapital: 100000, equity: 100000, cash: 100000, positions: [], trades: [], updatedAt: startedAt }));',
    'fs.appendFileSync(path.join(live, "log.jsonl"), JSON.stringify({ ts: Date.now(), level: "info", msg: "fake live started" }) + "\\n");',
    'const stop = path.join(live, "stop.flag");',
    'let stopped = false;',
    'const timer = setInterval(() => { if (stopped) return; if (fs.existsSync(stop)) { stopped = true; writeStatus({ running: false, state: "stopped", note: "fake live stopped" }); fs.appendFileSync(path.join(live, "log.jsonl"), JSON.stringify({ ts: Date.now(), level: "info", msg: "fake live stopped" }) + "\\n"); try { fs.unlinkSync(stop); } catch {} clearInterval(timer); setTimeout(() => process.exit(0), 20); } }, 70);',
    'setTimeout(() => { if (stopped) return; stopped = true; writeStatus({ running: false, state: "done" }); try { if (fs.existsSync(stop)) fs.unlinkSync(stop); } catch {} clearInterval(timer); process.exit(0); }, Number(process.env.FAKE_LIVE_LIFETIME_MS || 60000));',
  ].join('\n'))
  return file
}

function liveEnv(livePath) {
  return {
    ...process.env,
    YUANSHI_MACRO_LIVE: livePath,
    YUANSHI_MACRO_PYTHON: process.execPath,
    YUANSHI_MACRO_STOP_WAIT_MS: '4000',
    FAKE_LIVE_LIFETIME_MS: '60000',
  }
}

const reportFixture = () => ({
  version: 'ys-macro-test',
  confidence: { threshold: 0.09, tiers: { 10: { threshold: 0.05 }, 20: { threshold: 0.0712 }, 30: { threshold: 0.03 } } },
  data: { profiles: ['4h', '8h', '12h', '24h'], symbols: ['BTC', 'ETH'] },
})

test('readMacroStatus merges deploy/live/evolution/ledger: live pid alive vs dead, status-only fallback, missing & corrupt files', () => {
  const root = stateRootOf('live-read')
  const p = macroPaths(root)
  // missing everything -> new fields are null/false, old shape intact
  const empty = readMacroStatus(root)
  assert.equal(empty.deploy, null)
  assert.equal(empty.live, null)
  assert.equal(empty.evolution, null)
  assert.equal(empty.liveRunning, false)
  assert.deepEqual(empty.liveLogTail, [])
  assert.equal(empty.macro.deploy, null)
  assert.equal(empty.macro.liveRunning, false)

  writeJson(p.deploy, { active: true, version: 'ys-macro-test', modelPath: 'models/model.pt', profiles: ['4h', '8h', '12h', '24h'], threshold: 0.0712, thresholdTier: '20', initialCapital: 100000, startedAt: '2026-12-18T03:00:00.000Z', updatedAt: '2026-12-18T03:00:00.000Z', source: 'manual', days: 7 })
  writeJson(p.evolution, { rounds: [{ at: '2026-12-18T03:10:00.000Z', accepted: true, versionAfter: 'ys-macro-ft-1' }], accepted: 1, rejected: 0, lastAt: '2026-12-18T03:10:00.000Z', lastAcceptedAt: '2026-12-18T03:10:00.000Z', updatedAt: '2026-12-18T03:10:00.000Z' })
  writeJson(p.liveRun, { pid: process.pid, startedAt: '2026-12-18T03:00:00.000Z', endsAt: '2026-12-25T03:00:00.000Z', args: ['--days', '7'] })
  writeJson(p.liveStatus, { ok: true, running: true, pid: process.pid, state: 'running', days: 7, ticks: 5, forecasts: 10, outcomes: 6, trades: 3, closedTrades: 1, openPositions: 1, equity: 100120.5, initialCapital: 100000, returnPct: 0.12, accuracy: 0.57, highConfAccuracy: 0.61, highConfCoverage: 0.21, highConfSamples: 12, experienceSamples: 24, evolution: { rounds: 1, accepted: 1, rejected: 0 }, lastFineTuneAt: '2026-12-18T03:10:00.000Z', lastError: null })
  writeJson(p.liveLedger, { initialCapital: 100000, equity: 100120.5, cash: 90000, positions: [{ symbol: 'BTC' }], trades: [{ side: 'long' }], updatedAt: '2026-12-18T03:05:00.000Z' })
  const liveLines = []
  for (let i = 0; i < 40; i += 1) liveLines.push(JSON.stringify({ ts: i, level: 'info', msg: `live ${i}` }))
  writeFileSync(p.liveLog, liveLines.join('\n') + '\n')

  const s = readMacroStatus(root)
  assert.equal(s.ok, true)
  assert.equal(s.deploy.version, 'ys-macro-test')
  assert.equal(s.deploy.active, true)
  assert.equal(s.deploy.threshold, 0.0712)
  assert.equal(s.evolution.accepted, 1)
  assert.equal(s.evolution.rounds.length, 1)
  assert.equal(s.liveRunning, true)
  assert.equal(s.live.running, true)
  assert.equal(s.live.pid, process.pid)
  assert.equal(s.live.state, 'running')
  assert.equal(s.live.ticks, 5)
  assert.equal(s.live.equity, 100120.5)
  assert.equal(s.live.returnPct, 0.12)
  assert.equal(s.live.accuracy, 0.57)
  assert.equal(s.live.highConfAccuracy, 0.61)
  assert.equal(s.live.highConfCoverage, 0.21)
  assert.equal(s.live.highConfSamples, 12)
  assert.equal(s.live.experienceSamples, 24)
  assert.equal(s.live.ledger.equity, 100120.5)
  assert.equal(s.live.ledger.positions.length, 1)
  assert.equal(s.live.logTail, undefined, 'live log is exposed as liveLogTail, not inside live')
  assert.equal(s.liveLogTail.length, 30)
  assert.match(s.liveLogTail.at(-1), /"msg":"live 39"/)
  assert.equal(s.macro.liveLogLines, 40)
  assert.deepEqual(s.macro.deploy, s.deploy)
  assert.deepEqual(s.macro.live, s.live)
  assert.deepEqual(s.macro.evolution, s.evolution)
  assert.equal(s.macro.liveRunning, true)
  assert.equal(s.macro.liveStopFlag, false)

  // dead live pid -> liveRunning false even though status.json still says running:true
  const dead = deadPid()
  writeJson(p.liveRun, { pid: dead, startedAt: 'x', endsAt: 'y', args: [] })
  writeJson(p.liveStatus, { ok: true, running: true, pid: dead, state: 'running', days: 7, ticks: 5 })
  const gone = readMacroStatus(root)
  assert.equal(gone.liveRunning, false)
  assert.equal(gone.live.running, false)
  assert.equal(gone.live.pid, dead)
  assert.equal(gone.live.state, 'running', 'file content is reported as-is; running is derived')
  assert.equal(gone.deploy.active, true, 'deploy state is independent of live running')

  // no live/run.json but live/status.json pid is alive -> fallback still reads as running
  unlinkSync(p.liveRun)
  writeJson(p.liveStatus, { ok: true, running: true, pid: process.pid, state: 'running', days: 7 })
  const statusOnly = readMacroStatus(root)
  assert.equal(statusOnly.liveRunning, true)
  assert.equal(statusOnly.live.pid, process.pid)
  assert.equal(statusOnly.live.startedAt, null, 'no run/status startedAt in this fixture')

  // corrupt deploy.json -> null + errors.deploy; live/evolution still readable
  writeFileSync(p.deploy, '{"active":true,"version":')
  const corrupt = readMacroStatus(root)
  assert.equal(corrupt.deploy, null)
  assert.match(corrupt.macro.errors.deploy, /bad JSON in deploy\.json/)
  assert.equal(corrupt.evolution.accepted, 1)
  assert.equal(corrupt.liveRunning, true)
})

test('deployMacro writes deploy.json from report and starts fake live; re-deploy keeps pid; stopLive keeps deploy; startLive/undeploy lifecycle', async () => {
  const live = fakeLive()
  const env = liveEnv(live)
  const root = stateRootOf('deploy-flow')
  const p = macroPaths(root)

  // no report -> no_report, no deploy.json written
  const noReport = await deployMacro({ stateRoot: root, env })
  assert.equal(noReport.ok, false)
  assert.equal(noReport.code, 'no_report')
  assert.equal(existsSync(p.deploy), false)
  // not deployed -> startLiveMacro refuses
  const early = await startLiveMacro({ stateRoot: root, env })
  assert.equal(early.ok, false)
  assert.equal(early.code, 'not_deployed')

  writeJson(p.report, reportFixture())
  const dep = await deployMacro({ stateRoot: root, env, days: 7 })
  assert.equal(dep.ok, true, dep.error)
  assert.equal(dep.deploy.active, true)
  assert.equal(dep.deploy.version, 'ys-macro-test')
  assert.equal(dep.deploy.modelPath, 'models/model.pt')
  assert.deepEqual(dep.deploy.profiles, ['4h', '8h', '12h', '24h'])
  assert.equal(dep.deploy.threshold, 0.0712, 'threshold defaults to confidence.tiers["20"].threshold')
  assert.equal(dep.deploy.thresholdTier, '20')
  assert.equal(dep.deploy.initialCapital, 100000)
  assert.equal(dep.deploy.source, 'manual')
  assert.equal(dep.deploy.days, 7)
  assert.ok(Date.parse(dep.deploy.startedAt) > 0)
  assert.ok(dep.live && dep.live.pid > 0)
  assert.equal(dep.live.running, true)
  assert.equal(dep.live.days, 7)
  assert.equal(dep.liveScript, live)
  trackedPids.push(dep.live.pid)
  await sleep(250)
  assert.equal(isPidAlive(dep.live.pid), true)
  // deploy.json on disk
  const onDisk = readJson(p.deploy)
  assert.equal(onDisk.active, true)
  assert.equal(onDisk.version, 'ys-macro-test')
  // live argv (documented live.py flags only)
  const argv = readJson(join(p.liveDir, 'argv.json'))
  assert.deepEqual(argv, ['--state-dir', root, '--days', '7', '--interval', '30', '--warmup-days', '14', '--evolve-every', '24', '--min-experience', '24', '--device', 'cuda'])
  const liveRun = readJson(p.liveRun)
  assert.equal(liveRun.pid, dep.live.pid)
  assert.equal(liveRun.liveScript, live)
  assert.ok(Array.isArray(liveRun.command))
  // merged status
  const st = readMacroStatus(root)
  assert.equal(st.deploy.active, true)
  assert.equal(st.liveRunning, true)
  assert.equal(st.live.pid, dep.live.pid)
  assert.equal(st.live.state, 'running')
  assert.equal(st.live.ticks, 1)
  assert.equal(st.live.ledger.equity, 100000)
  assert.equal(st.liveLogTail.length >= 1, true)

  // re-deploy while live is running: updates deploy, same pid, no respawn
  const again = await deployMacro({ stateRoot: root, env, days: 3, threshold: 0.12 })
  assert.equal(again.ok, true)
  assert.equal(again.already_running, true)
  assert.equal(again.pid, dep.live.pid)
  assert.equal(again.deploy.threshold, 0.12)
  assert.equal(again.deploy.days, 3)
  await sleep(80)
  assert.equal(readJson(join(p.liveDir, 'argv.json'))[3], '7', 'no respawn: the running loop keeps its original --days 7 argv')
  assert.equal(readJson(p.liveRun).pid, dep.live.pid)

  // live-start while running -> already_running
  const runningStart = await startLiveMacro({ stateRoot: root, env, days: 2 })
  assert.equal(runningStart.ok, true)
  assert.equal(runningStart.already_running, true)
  assert.equal(runningStart.pid, dep.live.pid)

  // stopLive: stop.flag -> fake exits; deploy.active must remain true
  const stopped = await stopLiveMacro({ stateRoot: root, env, waitMs: 4000 })
  assert.equal(stopped.ok, true)
  assert.equal(stopped.already_stopped, false)
  assert.equal(stopped.stopped, true)
  assert.equal(stopped.forced, false)
  assert.equal(stopped.pid, dep.live.pid)
  assert.equal(isPidAlive(dep.live.pid), false)
  await sleep(120)
  const afterStop = readMacroStatus(root)
  assert.equal(afterStop.liveRunning, false)
  assert.equal(afterStop.live.state, 'stopped')
  assert.equal(afterStop.deploy.active, true, 'stopping the loop is not undeploying the model')
  assert.equal(afterStop.macro.liveStopFlag, false)
  const noopLiveStop = await stopLiveMacro({ stateRoot: root, env, waitMs: 300 })
  assert.equal(noopLiveStop.already_stopped, true)

  // live-start after stop: deploy still active -> new process with the requested days
  const restarted = await startLiveMacro({ stateRoot: root, env, days: 2 })
  assert.equal(restarted.ok, true, restarted.error)
  assert.equal(restarted.already_running, undefined)
  assert.ok(restarted.pid > 0 && restarted.pid !== dep.live.pid)
  trackedPids.push(restarted.pid)
  await sleep(250)
  assert.equal(readJson(join(p.liveDir, 'argv.json'))[3], '2')
  assert.equal(readMacroStatus(root).liveRunning, true)
  assert.equal(readMacroStatus(root).deploy.days, 3, 'deploy metadata unchanged by live-start')

  // undeploy: active=false and the loop is stopped (+kill path not needed: graceful)
  const undep = await undeployMacro({ stateRoot: root, env })
  assert.equal(undep.ok, true)
  assert.equal(undep.deploy.active, false)
  assert.equal(undep.stopped, true)
  assert.equal(undep.pid, restarted.pid)
  assert.equal(isPidAlive(restarted.pid), false)
  assert.equal(readJson(p.deploy).active, false)
  assert.equal(readMacroStatus(root).liveRunning, false)
  const afterUndeploy = await startLiveMacro({ stateRoot: root, env })
  assert.equal(afterUndeploy.ok, false)
  assert.equal(afterUndeploy.code, 'not_deployed')

  // deploy with startLive=false: writes deploy only; live is not started
  const root2 = stateRootOf('deploy-nostart')
  writeJson(macroPaths(root2).report, reportFixture())
  const noStart = await deployMacro({ stateRoot: root2, env, startLive: false, threshold: 0.1 })
  assert.equal(noStart.ok, true)
  assert.equal(noStart.deploy.active, true)
  assert.equal(noStart.deploy.threshold, 0.1)
  assert.equal(noStart.live, null)
  assert.equal(noStart.already_running, false)
  const st2 = readMacroStatus(root2)
  assert.equal(st2.deploy.active, true)
  assert.equal(st2.liveRunning, false)
})

test('finetuneMacro runs fake live.py --finetune-once and returns the last evolution round; missing script is explicit', async () => {
  const live = fakeLive()
  const env = liveEnv(live)
  const root = stateRootOf('finetune-case')
  const p = macroPaths(root)
  writeJson(p.report, reportFixture())
  writeJson(p.deploy, { active: true, version: 'ys-macro-test', threshold: 0.0712, profiles: ['4h', '8h', '12h', '24h'], days: 7 })

  const res = await finetuneMacro({ stateRoot: root, env, timeoutMs: 15000 })
  assert.equal(res.ok, true, res.error)
  assert.equal(res.accepted, true)
  assert.equal(res.exitCode, 0)
  assert.equal(res.round.versionAfter, 'ys-macro-ft-test')
  assert.equal(res.round.accepted, true)
  assert.equal(res.round.samples, 40)
  assert.equal(res.round.holdoutSamples, 10)
  assert.equal(res.evolution.rounds.length, 1)
  assert.equal(res.evolution.accepted, 1)
  assert.equal(res.evolution.rejected, 0)
  assert.equal(res.outputTail.some(line => line.includes('finetune ok round=1')), true)
  assert.equal(typeof res.elapsedMs, 'number')
  assert.equal(res.liveScript, live)
  // deploy.json is updated by the trainer's fine-tune (fake rewrites version)
  assert.equal(readJson(p.deploy).version, 'ys-macro-ft-test')
  const st = readMacroStatus(root)
  assert.equal(st.evolution.rounds.length, 1)
  assert.equal(st.evolution.accepted, 1)
  assert.equal(st.deploy.version, 'ys-macro-ft-test')

  // a second fine-tune appends a round; the last round is returned
  const res2 = await finetuneMacro({ stateRoot: root, env, timeoutMs: 15000 })
  assert.equal(res2.ok, true)
  assert.equal(res2.evolution.rounds.length, 2)
  assert.equal(res2.accepted, true)
  assert.equal(res2.round.versionAfter, 'ys-macro-ft-test')
  assert.equal(readMacroStatus(root).evolution.rounds.length, 2)

  // missing live.py -> explicit error, nothing written
  const root2 = stateRootOf('finetune-missing')
  const missing = await finetuneMacro({ stateRoot: root2, env: { ...process.env, YUANSHI_MACRO_LIVE: join(ROOT, 'no-live.py'), YUANSHI_MACRO_PYTHON: process.execPath }, timeoutMs: 5000 })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'live_script_missing')
  assert.match(missing.error, /live\.py/)
  assert.equal(existsSync(macroPaths(root2).evolution), false)
  // resolveLiveScript: explicit override wins; otherwise default candidates are searched
  assert.equal(resolveLiveScript({ env: { YUANSHI_MACRO_LIVE: join(ROOT, 'x-live.py') } }), join(ROOT, 'x-live.py'))
  const autoLive = resolveLiveScript({ env: {} })
  assert.equal(autoLive === null || autoLive.endsWith('live.py'), true, 'auto-discovery returns live.py or null (never throws)')
})

test('CLI: deploy/live-status/live-stop/undeploy round-trip with JSON output', async () => {
  const live = fakeLive()
  const env = { ...liveEnv(live), FAKE_LIVE_LIFETIME_MS: '60000' }
  const root = stateRootOf('live-cli')
  const p = macroPaths(root)
  writeJson(p.report, reportFixture())
  const run = args => spawnSync(process.execPath, [SCRIPT, ...args, '--state-dir', root], { encoding: 'utf8', env, timeout: 20000 })

  const dep = run(['deploy', '--no-start', '--days', '3', '--threshold', '0.11', '--json'])
  assert.equal(dep.status, 0, dep.stderr)
  const depJson = JSON.parse(dep.stdout.trim())
  assert.equal(depJson.ok, true)
  assert.equal(depJson.deploy.active, true)
  assert.equal(depJson.deploy.days, 3)
  assert.equal(depJson.deploy.threshold, 0.11)
  assert.equal(depJson.live, null)
  assert.equal(readMacroStatus(root).liveRunning, false)

  const start = run(['live-start', '--days', '7', '--json'])
  assert.equal(start.status, 0, start.stderr)
  const startJson = JSON.parse(start.stdout.trim())
  assert.equal(startJson.ok, true)
  assert.ok(startJson.pid > 0)
  trackedPids.push(startJson.pid)
  await sleep(260)

  const status = run(['live-status', '--json'])
  assert.equal(status.status, 0, status.stderr)
  const statusJson = JSON.parse(status.stdout.trim())
  assert.equal(statusJson.liveRunning, true)
  assert.equal(statusJson.live.pid, startJson.pid)
  assert.equal(statusJson.live.state, 'running')
  assert.equal(statusJson.deploy.version, 'ys-macro-test')
  assert.equal(statusJson.evolution, null)

  const stop = run(['live-stop', '--json'])
  assert.equal(stop.status, 0, stop.stderr)
  const stopJson = JSON.parse(stop.stdout.trim())
  assert.equal(stopJson.ok, true)
  assert.equal(stopJson.stopped, true)
  assert.equal(stopJson.pid, startJson.pid)
  await sleep(100)
  assert.equal(readMacroStatus(root).liveRunning, false)

  const undep = run(['undeploy', '--json'])
  assert.equal(undep.status, 0, undep.stderr)
  const undepJson = JSON.parse(undep.stdout.trim())
  assert.equal(undepJson.ok, true)
  assert.equal(undepJson.deploy.active, false)
  assert.equal(undepJson.already_stopped, true)
  assert.equal(readJson(p.deploy).active, false)

  const fin = run(['finetune', '--json'])
  assert.equal(fin.status, 0, fin.stderr)
  const finJson = JSON.parse(fin.stdout.trim())
  assert.equal(finJson.ok, true)
  assert.equal(finJson.accepted, true)
  assert.equal(finJson.round.versionAfter, 'ys-macro-ft-test')
})
