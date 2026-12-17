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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-yuanxi-macro-'))
const SCRIPT = fileURLToPath(new URL('../scripts/yuanshi-macro-train.mjs', import.meta.url))
const macro = await import('../scripts/yuanshi-macro-train.mjs')
const { macroPaths, readMacroStatus, isPidAlive, parseArgs, parsePid, startTraining, stopTraining, buildTrainerEnv, resolveStateRoot, findPython, resolveTrainer } = macro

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
  assert.deepEqual(parseArgs(['status']), { command: 'status', stateDir: null, json: false, help: false, maxHours: 4, quick: false, online: false, epochs: null, fresh: false, device: null, profiles: null, symbols: null, seqLen: null, seeds: null, patience: null, minEpochs: null, noEarlyStop: false, log: 120, unknown: [] })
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
