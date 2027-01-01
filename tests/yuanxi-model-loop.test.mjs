/**
 * Real loop / deploy file management for activation (task-47), offline:
 *   - deployFullmarketModel writes the fullmarket deploy contract (172 symbols)
 *   - restoreDeployRaw restores verbatim or takes the model offline
 *   - startFullmarketLoop spawns `python live.py --loop ... --refresh-cmd ...`
 *     with a FAKE JS script standing in for Python/live.py (no network, no torch);
 *     it writes status/run and stops on live/stop.flag
 *   - a loop that exits immediately is reported as a failure (never "started ok")
 *   - startModelLoop/stopModelLoop still drive the old macro live.py path
 *
 * The fake scripts are temp files; the real default state, the running loop
 * (pid 40192), OKX and the real Project-YUANSHI live scripts are never touched.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { makeModelFixture, writeJson, writeText, baseConfig, MACRO_ACTIVE, FULLMARKET_VERSION } from './model-fixtures.mjs'

const { buildModelCatalog } = await import('../packages/d01-quant/quant/models/catalog.mjs')
const loops = await import('../packages/d01-quant/quant/models/loops.mjs')
const { fullmarketCapabilities, fullmarketRuntime, readRefreshStatus } = await import('../packages/d01-quant/quant/models/fullmarket.mjs')
const { readJsonSafe, isPidAlive } = await import('../packages/d01-quant/quant/models/util.mjs')

const { deployFullmarketModel, readDeployRaw, restoreDeployRaw, startFullmarketLoop, startModelLoop, stopModelLoop, readLoopState } = loops

const withFixture = async (fn, options) => {
  const fx = makeModelFixture(options)
  try { return await fn(fx) } finally { fx.cleanup() }
}

const fakeLiveScript = [
  "import { existsSync, unlinkSync, writeFileSync } from 'node:fs'",
  "import { join } from 'node:path'",
  "const argv = process.argv.slice(2)",
  "const get = (flag, fallback) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : fallback }",
  "const stateRoot = get('--state-dir', '')",
  "const liveDir = join(stateRoot, 'state', 'yuanxi', 'macro', 'live')",
  "const statusFile = join(liveDir, process.env.FAKE_STATUS_NAME || 'status.json')",
  "writeFileSync(statusFile, JSON.stringify({ ok: true, running: true, pid: process.pid, state: 'running', mode: 'loop', modelVersion: get('--ckpt', ''), dataDir: get('--data-dir', ''), refreshCmd: get('--refresh-cmd', ''), ticks: 0 }))",
  "const stop = join(liveDir, 'stop.flag')",
  "const timer = setInterval(() => { if (existsSync(stop)) { clearInterval(timer); try { unlinkSync(stop) } catch {} ; process.exit(0) } }, 100)",
  "setTimeout(() => { clearInterval(timer); process.exit(0) }, 20000)",
  "timer.unref?.()",
  "setTimeout(() => {}, 20000)",
].join('\n')

test('deployFullmarketModel writes the fullmarket deploy contract and restoreDeployRaw restores it verbatim / takes it offline', async () => {
  await withFixture(async fx => {
    const catalog = buildModelCatalog({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, config: baseConfig(), deploy: readDeployRaw(fx.stateRoot), session: undefined, loop: readLoopState(fx.stateRoot) })
    const entry = catalog.models.find(m => m.version === FULLMARKET_VERSION)
    assert.ok(entry)

    const previous = readDeployRaw(fx.stateRoot)
    assert.equal(previous.version, MACRO_ACTIVE)
    assert.equal(previous.active, true)

    const r = deployFullmarketModel({ stateRoot: fx.stateRoot, entry, target: 'paper', days: 7, env: {}, roots: fx.roots })
    assert.equal(r.ok, true, JSON.stringify(r))
    const deploy = readDeployRaw(fx.stateRoot)
    assert.equal(deploy.active, true)
    assert.equal(deploy.version, FULLMARKET_VERSION)
    assert.equal(deploy.modelFamily, 'fullmarket')
    assert.equal(deploy.modelKind, 'fullmarket')
    assert.equal(deploy.liveLoop, 'fullmarket')
    assert.equal(deploy.featureSet, 'market')
    assert.equal(deploy.featureContract.name, 'market')
    assert.equal(deploy.threshold, 0.14326604)
    assert.equal(deploy.symbolsCount, 172)
    assert.equal(deploy.symbols.length, 172)
    assert.equal(deploy.universe.length, 172)
    assert.ok(deploy.symbols.includes('OUSDT'))
    assert.equal(deploy.ckptPath, fx.ckpts.fullmarket)
    assert.equal(deploy.modelPath, fx.ckpts.fullmarket)
    assert.equal(deploy.target, 'paper')
    assert.equal(deploy.days, 7)
    assert.equal(deploy.liveLoop, 'fullmarket')
    assert.match(deploy.refreshCmd, /refresh\.py --once --out-dir/)
    assert.match(deploy.refreshCmd, /--seed-dir/)
    assert.ok(deploy.dataDir.endsWith('fullmarket-live-data'))

    // deploy is now visible to the catalog as active, with the 172-symbol universe
    const after = buildModelCatalog({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, config: baseConfig(), deploy: readDeployRaw(fx.stateRoot), session: undefined, loop: readLoopState(fx.stateRoot) })
    assert.equal(after.active, FULLMARKET_VERSION)
    assert.equal(after.models.find(m => m.version === FULLMARKET_VERSION).active, true)
    assert.equal(after.current.deploy.symbolsCount, 172)
    assert.equal(after.current.deploy.liveLoop, 'fullmarket')

    // restore verbatim
    restoreDeployRaw(fx.stateRoot, previous)
    assert.deepEqual(readDeployRaw(fx.stateRoot), previous)

    // no previous deploy -> offline
    restoreDeployRaw(fx.stateRoot, null)
    const offline = readDeployRaw(fx.stateRoot)
    assert.equal(offline.active, false)
    assert.equal(offline.source, 'model-activation-rollback')
    const c2 = buildModelCatalog({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, config: baseConfig(), deploy: readDeployRaw(fx.stateRoot), session: undefined, loop: readLoopState(fx.stateRoot) })
    assert.equal(c2.active, null)
  })
})

test('deployFullmarketModel refuses when fullmarket dependencies are missing (no deploy written)', async () => {
  await withFixture(async fx => {
    const catalog = buildModelCatalog({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, config: baseConfig(), deploy: readDeployRaw(fx.stateRoot), session: undefined, loop: readLoopState(fx.stateRoot) })
    const entry = catalog.models.find(m => m.version === FULLMARKET_VERSION)
    const before = readFileSync(fx.paths.deploy, 'utf8')
    rmSync(fx.paths.refreshPy, { force: true })
    const r = deployFullmarketModel({ stateRoot: fx.stateRoot, entry, target: 'paper', env: {}, roots: fx.roots })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'fullmarket_unavailable')
    assert.ok(r.reasons.some(x => /refresh\.py|刷新脚本/.test(x)))
    assert.equal(before, readFileSync(fx.paths.deploy, 'utf8'), 'refused deploy must not write deploy.json')
  })
})

test('startFullmarketLoop spawns live.py --loop with data-dir/refresh-cmd, records run.json, stays alive, and stops on stop.flag', async () => {
  await withFixture(async fx => {
    // Fake "python" = node, fake live.py = a tiny .mjs process that writes status and waits for stop.flag.
    const fakeLive = join(fx.root, 'fake-fullmarket-live.mjs')
    writeText(fakeLive, fakeLiveScript)
    const roots = { ...fx.roots, livePy: fakeLive }
    // This fake only knows --state-dir/--ckpt/--data-dir/--refresh-cmd; deployFullmarketModel is not required for starting.
    const entry = {
      version: FULLMARKET_VERSION, family: 'fullmarket', modelKind: 'fullmarket', ckptPath: fx.ckpts.fullmarket,
      threshold: 0.14326604, symbols: ['BTCUSDT', 'ETHUSDT'], profiles: ['4h', '8h', '12h', '24h'],
    }
    const started = await startFullmarketLoop({ stateRoot: fx.stateRoot, entry, target: 'paper', days: 3, env: {}, roots, waitMs: 1200 })
    assert.equal(started.ok, true, JSON.stringify(started))
    assert.ok(Number.isInteger(started.pid) && started.pid > 0)
    assert.equal(isPidAlive(started.pid), true)

    // run.json contract
    const run = readJsonSafe(join(fx.stateRoot, 'state', 'yuanxi', 'macro', 'live', 'run.json')).value
    assert.equal(run.pid, started.pid)
    assert.equal(run.loopKind, 'fullmarket')
    assert.equal(run.modelVersion, FULLMARKET_VERSION)
    assert.equal(run.days, 3)
    assert.equal(run.refreshCmd, started.refreshCmd)
    assert.equal(run.dataDir, started.dataDir)
    assert.equal(run.target, 'paper')
    assert.ok(run.args.includes('--loop'))
    assert.ok(run.args.includes('--data-dir'))
    assert.ok(run.args.includes(run.dataDir))
    assert.ok(run.args.includes('--refresh-cmd'))
    assert.ok(run.args.includes('--ckpt'))
    assert.ok(run.args.includes(fx.ckpts.fullmarket))
    assert.ok(run.args.includes('--threshold'))
    // CRITICAL (collector-dev实测): never pass --macro-state-dir. live.py's default
    // is `fullmarket-state` and dataset reads `fullmarket-state\cache\*.json`;
    // passing `fullmarket-state\cache` makes it look for `cache\cache` and drops
    // the macro cache (highConf=0). Our args list simply omits the flag.
    assert.ok(!run.args.includes('--macro-state-dir'), 'do not pass --macro-state-dir: live.py default fullmarket-state is required')
    assert.equal(run.args.filter(a => a === '--data-dir').length, 1, 'exactly one --data-dir (live data dir)')
    assert.equal(run.args[run.args.indexOf('--data-dir') + 1], run.dataDir, '--data-dir points at fullmarket-live-data (refresh out-dir)')
    assert.ok(!run.args.includes('--at'), 'live loop uses wall clock; --at is replay only')

    // loop state is read from run.json pid
    const loop = readLoopState(fx.stateRoot)
    assert.equal(loop.alive, true)
    assert.equal(loop.pid, started.pid)
    assert.equal(loop.kind, 'fullmarket')
    assert.equal(loop.modelVersion, FULLMARKET_VERSION)

    // waiting alive -> stop via stop.flag; fake exits promptly (no forced kill needed)
    const stopped = await stopModelLoop({ stateRoot: fx.stateRoot, env: {}, waitMs: 4000 })
    assert.equal(stopped.ok, true)
    assert.equal(stopped.stopped, true, JSON.stringify(stopped))
    const after = readLoopState(fx.stateRoot)
    assert.equal(after.alive, false)
    assert.equal(isPidAlive(started.pid), false)
    assert.equal(existsSync(join(fx.stateRoot, 'state', 'yuanxi', 'macro', 'live', 'stop.flag')), false, 'stop.flag cleaned after graceful stop')
    assert.equal(after.kind, 'fullmarket')
  })
})

test('startFullmarketLoop reports a loop that exits at startup as a failure with stderr tail (never ok on a dead pid)', async () => {
  await withFixture(async fx => {
    const fakeLive = join(fx.root, 'fake-exit-live.mjs')
    writeText(fakeLive, "process.stderr.write('fake-live: model ckpt incompatible (expected FullMarketNet v2)\\n'); process.exit(7)\n")
    const roots = { ...fx.roots, livePy: fakeLive }
    const entry = { version: FULLMARKET_VERSION, family: 'fullmarket', ckptPath: fx.ckpts.fullmarket, threshold: 0.14, symbols: ['BTCUSDT'], profiles: ['4h'] }
    const r = await startFullmarketLoop({ stateRoot: fx.stateRoot, entry, target: 'paper', days: 7, env: {}, roots, waitMs: 1000 })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'fullmarket_loop_exited')
    assert.match(r.error, /exit code=7|启动后退出/)
    assert.match(r.logTail, /ckpt incompatible|fake-live/)
    const loop = readLoopState(fx.stateRoot)
    assert.equal(loop.alive, false)
    const run = readJsonSafe(join(fx.stateRoot, 'state', 'yuanxi', 'macro', 'live', 'run.json')).value
    assert.equal(run.pid, null, 'run.json does not keep a dead pid that looks alive')
    assert.match(run.error, /启动后退出/)
  })
})

test('startFullmarketLoop refuses before spawning when dependencies are missing', async () => {
  await withFixture(async fx => {
    rmSync(fx.paths.refreshPy, { force: true })
    const entry = { version: FULLMARKET_VERSION, family: 'fullmarket', ckptPath: fx.ckpts.fullmarket, threshold: 0.14, symbols: ['BTCUSDT'], profiles: ['4h'] }
    const r = await startFullmarketLoop({ stateRoot: fx.stateRoot, entry, target: 'paper', days: 7, env: {}, roots: fx.roots, waitMs: 500 })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'fullmarket_unavailable')
    assert.ok(r.reasons.some(x => /refresh\.py|刷新脚本/.test(x)))
    assert.equal(readLoopState(fx.stateRoot).alive, false)
  })
})

test('old macro loop still starts/stops through startModelLoop/stopModelLoop with fake macro live.py', async () => {
  await withFixture(async fx => {
    const fakeMacroLive = join(fx.root, 'fake-macro-live.mjs')
    writeText(fakeMacroLive, fakeLiveScript)
    // Fake "python" = node; fake macro live.py = a tiny .mjs process waiting for stop.flag.
    const env = { ...process.env, YUANSHI_MACRO_LIVE: fakeMacroLive, YUANSHI_MACRO_PYTHON: process.execPath, YUANSHI_MACRO_STOP_WAIT_MS: '4000' }
    const deploy = readDeployRaw(fx.stateRoot)
    assert.equal(deploy.active, true)
    assert.equal(deploy.version, MACRO_ACTIVE)
    const entry = { version: MACRO_ACTIVE, family: 'macro', ckptPath: join(fx.paths.modelsDir, `${MACRO_ACTIVE}.pt`), threshold: 0.20618413, symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'], profiles: ['4h', '8h', '12h', '24h'] }
    const started = await startModelLoop(entry, { stateRoot: fx.stateRoot, env, roots: fx.roots, target: 'paper', days: 1 })
    assert.equal(started.ok, true, JSON.stringify(started))
    assert.equal(started.kind, 'macro')
    assert.equal(isPidAlive(started.pid), true)
    let loop = readLoopState(fx.stateRoot)
    assert.equal(loop.alive, true)
    assert.equal(loop.kind, 'macro')
    assert.equal(loop.pid, started.pid)

    const stopped = await stopModelLoop({ stateRoot: fx.stateRoot, env, waitMs: 4000 })
    assert.equal(stopped.ok, true)
    assert.equal(stopped.stopped, true, JSON.stringify(stopped))
    loop = readLoopState(fx.stateRoot)
    assert.equal(loop.alive, false)
    assert.equal(isPidAlive(started.pid), false)
  })
})

test('fullmarket runtime resolves paths from env overrides (lead can point at isolated live data)', async () => {
  const fixtureRoot = 'C:/tmp/d01-fullmarket-env-test'
  const env = {
    D01_FULLMARKET_STATE_DIR: `${fixtureRoot}/state`,
    D01_FULLMARKET_SEED_DIR: `${fixtureRoot}/seed`,
    D01_FULLMARKET_DATA_DIR: `${fixtureRoot}/live`,
    D01_FULLMARKET_LIVE_PY: `${fixtureRoot}/live.py`,
    D01_FULLMARKET_REFRESH_PY: `${fixtureRoot}/refresh.py`,
    D01_FULLMARKET_V3_LIVE_PY: `${fixtureRoot}/live_v3.py`,
    D01_FULLMARKET_PYTHON: `${fixtureRoot}/python.exe`,
    D01_FULLMARKET_INTERVAL_SEC: '45',
    D01_FULLMARKET_GRACE_SEC: '240',
    D01_FULLMARKET_DEVICE: 'cpu',
  }
  const rt = fullmarketRuntime(env, {})
  assert.equal(rt.stateDir.replace(/\\/g, '/'), `${fixtureRoot}/state`)
  assert.equal(rt.researchDir.replace(/\\/g, '/'), `${fixtureRoot}/state/research`)
  assert.equal(rt.seedDataDir.replace(/\\/g, '/'), `${fixtureRoot}/seed`)
  assert.equal(rt.liveDataDir.replace(/\\/g, '/'), `${fixtureRoot}/live`)
  assert.equal(rt.livePy.replace(/\\/g, '/'), `${fixtureRoot}/live.py`)
  assert.equal(rt.refreshPy.replace(/\\/g, '/'), `${fixtureRoot}/refresh.py`)
  assert.equal(rt.v3LivePy.replace(/\\/g, '/'), `${fixtureRoot}/live_v3.py`)
  assert.equal(rt.intervalSec, 45)
  assert.equal(rt.graceSec, 240)
  assert.equal(rt.device, 'cpu')
  assert.ok(rt.refreshArgs.includes('--once'))
  assert.ok(rt.refreshArgs.includes('--out-dir'))
  assert.ok(rt.refreshArgs.includes('--seed-dir'))
  assert.ok(!rt.refreshArgs.includes('--at'), 'live refresh must use wall clock, not a replay --at')
  assert.match(rt.refreshCmd, /live\.py|refresh\.py/)
  // missing files -> reasons, never ok
  const caps = fullmarketCapabilities(rt)
  assert.equal(caps.ok, false)
  assert.ok(caps.reasons.length >= 2)
  assert.ok(caps.reasons.some(r => /live 推理脚本缺失/.test(r)))
  assert.ok(caps.reasons.some(r => /刷新脚本缺失/.test(r)))
  assert.equal(rt.seed.ok, false)
})

test('refresh_status.json (task-48) is surfaced read-only for monitoring and does not change the activation gate', async () => {
  await withFixture(async fx => {
    // Create the live dataset dir + the collector's status shape (latestClosed
    // B-1h; tail ts=B in-progress; one partial error) — no refresh is executed.
    writeJson(join(fx.paths.liveDataDir, 'refresh_status.json'), {
      ok: true, latestClosedTs: 1797588000000, latestBarTs: 1797591600000, boundaryTs: 1797591600000,
      elapsedSec: 31.2, errors: { OUSDT: 'http 429' }, fatal: null,
      tail: { ts: 1797591600000, kind: 'in_progress', symbols: ['BTCUSDT', 'OUSDT'] },
    })
    const rt = fullmarketRuntime({}, fx.roots)
    const caps = fullmarketCapabilities(rt)
    assert.equal(caps.ok, true, 'refresh status is monitoring only, not an activation gate')
    assert.ok(caps.refresh, 'refresh summary surfaced')
    assert.equal(caps.refresh.ok, true)
    assert.equal(caps.refresh.latestClosedTs, 1797588000000)
    assert.equal(caps.refresh.latestBarTs, 1797591600000)
    assert.equal(caps.refresh.tailKind, 'in_progress')
    assert.equal(caps.refresh.tailSymbols, 2)
    assert.equal(caps.refresh.errors, 1)
    assert.equal(caps.refresh.fatal, null)
    assert.match(caps.refreshCmd, /refresh\.py --once --out-dir/)
    assert.match(caps.refreshCmd, /--seed-dir/)
    assert.ok(!caps.refreshCmd.includes('--at'), 'live refresh uses wall clock; --at is replay only')
    assert.ok(!caps.refreshCmd.includes('--data-dir'), 'refresh.py: --data-dir is an out alias; use --out-dir + --seed-dir')

    // Catalog carries the same summary under capabilities.fullmarket.refresh.
    const catalog = buildModelCatalog({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, config: baseConfig(), deploy: readDeployRaw(fx.stateRoot), session: undefined, loop: readLoopState(fx.stateRoot) })
    assert.equal(catalog.capabilities.fullmarket.refresh.ok, true)
    assert.equal(catalog.capabilities.fullmarket.refresh.tailKind, 'in_progress')

    // A fatal failed refresh is visible (ok:false, fatal/errors) but still only monitoring.
    writeJson(join(fx.paths.liveDataDir, 'refresh_status.json'), { ok: false, fatal: 'all symbols failed', errors: ['x', 'y'], elapsedSec: 5 })
    const afterFail = fullmarketCapabilities(fullmarketRuntime({}, fx.roots))
    assert.equal(afterFail.ok, true)
    assert.equal(afterFail.refresh.ok, false)
    assert.equal(afterFail.refresh.fatal, 'all symbols failed')
    assert.equal(afterFail.refresh.errors, 2)
    assert.equal(readRefreshStatus(join(fx.root, 'nope')), null)
  })
})
