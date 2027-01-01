/**
 * File-level integration for model activation (task-47), fully offline:
 *   real temp deploy.json / registry.json / audit.jsonl / run.json + REAL
 *   fake-lifecycle processes (node scripts standing in for live.py) driven by
 *   the real startModelLoop/stopModelLoop/deployFullmarketModel/deployMacro.
 *
 * Only the trading-side session/positions/config are in-memory mocks (as in
 * the unit tests). No network, no exchange keys, no orders, no real state.
 *
 * Scenarios:
 *   1) old macro loop running -> activate fullmarket v2 paper -> stop old loop,
 *      write deploy/config, start fullmarket loop + session, verify -> rollback
 *      -> old macro loop/session/deploy/config restored, fullmarket loop dead.
 *   2) fullmarket loop + deploy written, then session start fails -> automatic
 *      rollback stops the new fullmarket loop, restores old macro deploy/config,
 *      restarts the old macro loop and session; rolledBack=true.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { makeModelFixture, writeText, baseConfig, deepClone, mergeDeep, MACRO_ACTIVE, FULLMARKET_VERSION } from './model-fixtures.mjs'

const { buildModelCatalog } = await import('../packages/d01-quant/quant/models/catalog.mjs')
const { activateModel, rollbackModel } = await import('../packages/d01-quant/quant/models/activation.mjs')
const loops = await import('../packages/d01-quant/quant/models/loops.mjs')
const registry = await import('../packages/d01-quant/quant/models/registry.mjs')
const util = await import('../packages/d01-quant/quant/models/util.mjs')
const { deployMacro } = await import('../scripts/yuanshi-macro-train.mjs')

const fakeLiveScript = [
  "import { existsSync, unlinkSync, writeFileSync } from 'node:fs'",
  "import { join } from 'node:path'",
  "const argv = process.argv.slice(2)",
  "const get = (flag, fallback) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : fallback }",
  "const stateRoot = get('--state-dir', '')",
  "const liveDir = join(stateRoot, 'state', 'yuanxi', 'macro', 'live')",
  "writeFileSync(join(liveDir, 'status.json'), JSON.stringify({ ok: true, running: true, pid: process.pid, state: 'running', mode: 'loop', modelVersion: get('--ckpt', ''), dataDir: get('--data-dir', ''), refreshCmd: get('--refresh-cmd', ''), ticks: 0 }))",
  "const stop = join(liveDir, 'stop.flag')",
  "const timer = setInterval(() => { if (existsSync(stop)) { clearInterval(timer); try { unlinkSync(stop) } catch {} ; process.exit(0) } }, 80)",
  "setTimeout(() => { clearInterval(timer); process.exit(0) }, 30000)",
  "setTimeout(() => {}, 30000)",
].join('\n')

async function waitUntil(pred, timeoutMs = 6000) {
  return util.waitFor(pred, { timeoutMs, intervalMs: 80 })
}

function makeIntegration(fx, env, roots) {
  const state = {
    config: baseConfig(),
    session: { status: 'running', desired: 'running', runId: 'run-integration-old', goals: { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 }, startedAt: 1766000000000 },
    positions: [],
    events: [],
  }
  const deps = {
    getConfig: () => deepClone(state.config),
    saveConfig: patch => { state.config = mergeDeep(deepClone(state.config), deepClone(patch)); return state.config },
    getSession: () => deepClone(state.session),
    getPositions: () => deepClone(state.positions),
    stopSession: async ({ reason } = {}) => {
      const was = state.session.status === 'running'
      state.session = { ...state.session, status: 'stopped', desired: 'stopped', stopReason: reason ?? 'model-activation', stoppedAt: Date.now() }
      return { stopped: was, session: deepClone(state.session) }
    },
    startSession: async ({ goals, entry, restored } = {}) => {
      state.session = {
        status: 'running', desired: 'running', runId: `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        goals: deepClone(goals ?? { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 }),
        startedAt: Date.now(), restored: Boolean(restored), entry: entry?.version ?? null,
      }
      return { ok: true, session: deepClone(state.session) }
    },
    flattenPositions: async () => {
      const closed = state.positions.map(p => ({ key: p.key }))
      state.positions = []
      return { ok: true, closed }
    },
    readLoop: () => loops.readLoopState(fx.stateRoot),
    stopLoop: () => loops.stopModelLoop({ stateRoot: fx.stateRoot, env, waitMs: 5000 }),
    startLoop: (entry, opts) => loops.startModelLoop(entry, { stateRoot: fx.stateRoot, env, roots, target: opts?.target ?? 'paper', days: opts?.days ?? 7 }),
    deployMacro: opts => deployMacro({ stateRoot: fx.stateRoot, env, ...opts }),
    deployFullmarket: (entry, opts) => loops.deployFullmarketModel({ stateRoot: fx.stateRoot, entry, env, roots, target: opts?.target ?? 'paper', days: opts?.days ?? 7 }),
    readDeploy: () => loops.readDeployRaw(fx.stateRoot),
    writeDeploy: deploy => loops.writeDeployRaw(fx.stateRoot, deploy),
    restoreDeploy: prev => loops.restoreDeployRaw(fx.stateRoot, prev),
    appendAudit: record => registry.appendModelAudit(fx.stateRoot, record),
    saveLastActivation: value => registry.saveLastActivation(fx.stateRoot, value),
    readRegistry: () => registry.readRegistry(fx.stateRoot),
    logEvent: event => { state.events.push({ ...event }) },
    waitFor: (pred, opts) => util.waitFor(pred, { timeoutMs: opts?.timeoutMs ?? 7000, intervalMs: 100 }),
    verifyTimeoutMs: 9000,
    verifyIntervalMs: 120,
  }
  return { state, deps }
}

const macroEntry = (fx, config = baseConfig()) => buildModelCatalog({
  stateRoot: fx.stateRoot, env: {}, roots: fx.roots, config, deploy: loops.readDeployRaw(fx.stateRoot), session: undefined, loop: loops.readLoopState(fx.stateRoot),
}).models.find(m => m.version === MACRO_ACTIVE)

test('integration: old macro loop -> activate fullmarket v2 paper -> rollback restores old macro loop/session/deploy/config', async () => {
  const fx = makeModelFixture()
  const fakeFullmarketLive = join(fx.root, 'fake-fullmarket-live.mjs')
  const fakeMacroLive = join(fx.root, 'fake-macro-live.mjs')
  writeText(fakeFullmarketLive, fakeLiveScript)
  writeText(fakeMacroLive, fakeLiveScript)
  const roots = { ...fx.roots, livePy: fakeFullmarketLive }
  const env = { ...process.env, YUANSHI_MACRO_LIVE: fakeMacroLive, YUANSHI_MACRO_PYTHON: process.execPath, YUANSHI_MACRO_STOP_WAIT_MS: '5000' }
  const { state, deps } = makeIntegration(fx, env, roots)
  let oldPid = null
  let newPid = null
  let rollbackPid = null
  try {
    // Start the "old" macro 4-coin loop in the isolated state (fake macro live.py).
    const startedOld = await loops.startModelLoop(macroEntry(fx, state.config), { stateRoot: fx.stateRoot, env, roots, target: 'paper', days: 7 })
    assert.equal(startedOld.ok, true, JSON.stringify(startedOld))
    oldPid = startedOld.pid
    assert.equal(await waitUntil(() => loops.readLoopState(fx.stateRoot).alive === true), true, 'fake old macro loop is alive')
    let loopNow = loops.readLoopState(fx.stateRoot)
    assert.equal(loopNow.kind, 'macro')
    assert.equal(loopNow.pid, oldPid)

    const before = buildModelCatalog({ stateRoot: fx.stateRoot, env, roots, config: state.config, deploy: loops.readDeployRaw(fx.stateRoot), session: state.session, loop: loopNow })
    assert.equal(before.active, MACRO_ACTIVE)
    assert.equal(before.current.loop.pid, oldPid)
    assert.equal(before.current.loop.kind, 'macro')

    // ---- activate fullmarket v2 on paper ----
    const res = await activateModel({ stateRoot: fx.stateRoot, env, roots, deps, version: FULLMARKET_VERSION, target: 'paper', confirm: true, flatten: false })
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.version, FULLMARKET_VERSION)
    assert.equal(res.target, 'paper')
    newPid = res.loop.pid
    assert.notEqual(newPid, oldPid)
    assert.equal(await util.waitFor(() => util.isPidAlive(oldPid) === false, { timeoutMs: 5000 }), true, 'old macro loop process exited')

    // real deploy.json on disk
    const deploy = loops.readDeployRaw(fx.stateRoot)
    assert.equal(deploy.active, true)
    assert.equal(deploy.version, FULLMARKET_VERSION)
    assert.equal(deploy.symbolsCount, 172)
    assert.equal(deploy.symbols.length, 172)
    assert.equal(deploy.modelFamily, 'fullmarket')
    assert.equal(deploy.liveLoop, 'fullmarket')
    assert.equal(deploy.threshold, 0.14326604)

    // real run.json/status.json + live pid describe the new fullmarket loop
    loopNow = loops.readLoopState(fx.stateRoot)
    assert.equal(loopNow.alive, true)
    assert.equal(loopNow.pid, newPid)
    assert.equal(loopNow.kind, 'fullmarket')
    assert.equal(loopNow.modelVersion, FULLMARKET_VERSION)
    assert.ok(loopNow.pid !== oldPid)
    assert.equal(util.isPidAlive(newPid), true)
    const run = JSON.parse(readFileSync(join(fx.stateRoot, 'state', 'yuanxi', 'macro', 'live', 'run.json'), 'utf8'))
    assert.equal(run.loopKind, 'fullmarket')
    assert.equal(run.pid, newPid)

    // session/config are the activated target
    assert.equal(state.session.status, 'running')
    assert.equal(state.session.entry, FULLMARKET_VERSION)
    assert.equal(state.config.yuanxi.engine, 'macro')
    assert.equal(state.config.yuanxi.enabled, true)
    assert.equal(state.config.yuanxi.controlMode, 'model_primary')
    assert.equal(state.config.yuanxi.control.mode, 'model_primary')
    assert.equal(state.config.yuanxi.control.modelPrimaryFallback, 'flat', 'fullmarket under task-46 control never silently falls back to classic')
    assert.equal(state.config.yuanxi.control.uncoveredPolicy, 'flat', 'any genuinely uncovered symbol stays flat, not classic')
    assert.equal(state.config.yuanxi.autoFallback, false)
    assert.equal(state.config.yuanxi.fallbackEngine, 'flat')
    assert.equal(state.config.trading.mode, 'paper')
    assert.equal(state.config.trading.liveEnabled, false)
    assert.equal(state.config.universe.length, 172)

    // registry + audit on disk
    const reg = registry.readRegistry(fx.stateRoot)
    assert.equal(reg.lastActivation.version, FULLMARKET_VERSION)
    assert.equal(reg.lastActivation.previousVersion, MACRO_ACTIVE)
    const audit = registry.readModelAudit(fx.stateRoot)
    assert.deepEqual(audit.filter(a => a.action === 'activate').map(a => a.phase), ['begin', 'done'])
    assert.equal(audit.at(-1).rolledBack, undefined)
    assert.ok(existsSync(join(fx.stateRoot, 'state', 'yuanxi', 'model-registry', 'audit.jsonl')))

    const after = buildModelCatalog({ stateRoot: fx.stateRoot, env, roots, config: state.config, deploy: loops.readDeployRaw(fx.stateRoot), session: state.session, loop: loopNow })
    assert.equal(after.active, FULLMARKET_VERSION)
    assert.equal(after.previous, MACRO_ACTIVE)
    assert.equal(after.current.loop.kind, 'fullmarket')
    assert.equal(after.current.session.status, 'running')
    assert.equal(after.models.find(m => m.version === MACRO_ACTIVE).previous, true)
    assert.equal(after.models.find(m => m.version === MACRO_ACTIVE).state, 'ready')
    assert.equal(after.capabilities.fullmarket.ok, true)

    // ---- rollback to the previous version (old macro) ----
    const rb = await rollbackModel({ stateRoot: fx.stateRoot, env, roots, deps, confirm: true })
    assert.equal(rb.ok, true, JSON.stringify(rb))
    assert.equal(rb.version, MACRO_ACTIVE)
    assert.equal(rb.rollback, true)
    rollbackPid = rb.loop.pid
    assert.equal(await util.waitFor(() => util.isPidAlive(newPid) === false, { timeoutMs: 5000 }), true, 'fullmarket loop stopped on rollback')
    loopNow = loops.readLoopState(fx.stateRoot)
    assert.equal(loopNow.alive, true)
    assert.equal(loopNow.kind, 'macro')
    assert.equal(loopNow.pid, rollbackPid)
    assert.equal(util.isPidAlive(rollbackPid), true)

    const deployAfter = loops.readDeployRaw(fx.stateRoot)
    assert.equal(deployAfter.version, MACRO_ACTIVE)
    assert.equal(deployAfter.active, true)
    assert.equal(deployAfter.modelPath, `models/${MACRO_ACTIVE}.pt`)
    assert.equal(state.config.yuanxi.engine, 'macro')
    assert.equal(state.config.yuanxi.autoFallback, true, 'old 4-coin fallback policy restored')
    assert.equal(state.config.yuanxi.fallbackEngine, 'rules')
    assert.equal(state.config.yuanxi.control.mode, '', 'old legacy control object restored (empty mode)')
    assert.equal(state.config.yuanxi.controlMode, '')
    assert.deepEqual(state.config.universe, ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'])
    assert.equal(state.config.trading.mode, 'paper')
    assert.equal(state.session.status, 'running')
    assert.equal(state.session.entry, MACRO_ACTIVE)
    assert.equal(Boolean(state.session.restored), false, 'an explicit rollback is a normal activation, not a failure-restore')
    const reg2 = registry.readRegistry(fx.stateRoot)
    assert.equal(reg2.lastActivation.version, MACRO_ACTIVE)
    assert.equal(reg2.lastActivation.previousVersion, FULLMARKET_VERSION)

    // audit includes the rollback as an activation (begin/done) and the audit file is on disk
    const audit2 = registry.readModelAudit(fx.stateRoot)
    assert.ok(audit2.some(a => a.action === 'activate' && a.rollback === true && a.phase === 'done' && a.version === MACRO_ACTIVE))
    assert.equal(audit2.filter(a => a.phase === 'rollback').length, 0, 'successful activation has no failure-rollback record')
  } finally {
    for (const pid of [oldPid, newPid, rollbackPid, loops.readLoopState(fx.stateRoot).pid]) {
      if (pid && util.isPidAlive(pid)) {
        try { process.kill(pid) } catch { /* best effort */ }
      }
    }
    try { await loops.stopModelLoop({ stateRoot: fx.stateRoot, env, waitMs: 1500 }) } catch { /* ignore */ }
    fx.cleanup()
  }
})

test('integration: session start fails after fullmarket loop/deploy -> auto rollback stops new loop, restores old macro loop/deploy/config', async () => {
  const fx = makeModelFixture()
  const fakeFullmarketLive = join(fx.root, 'fake-fullmarket-live.mjs')
  const fakeMacroLive = join(fx.root, 'fake-macro-live.mjs')
  writeText(fakeFullmarketLive, fakeLiveScript)
  writeText(fakeMacroLive, fakeLiveScript)
  const roots = { ...fx.roots, livePy: fakeFullmarketLive }
  const env = { ...process.env, YUANSHI_MACRO_LIVE: fakeMacroLive, YUANSHI_MACRO_PYTHON: process.execPath, YUANSHI_MACRO_STOP_WAIT_MS: '5000' }
  const { state, deps } = makeIntegration(fx, env, roots)
  let oldPid = null
  let failedPid = null
  let restoredPid = null
  try {
    const startedOld = await loops.startModelLoop(macroEntry(fx, state.config), { stateRoot: fx.stateRoot, env, roots, target: 'paper', days: 7 })
    assert.equal(startedOld.ok, true, JSON.stringify(startedOld))
    oldPid = startedOld.pid
    assert.equal(await waitUntil(() => loops.readLoopState(fx.stateRoot).alive === true), true)
    const originalConfig = deepClone(state.config)
    const originalDeploy = structuredClone(loops.readDeployRaw(fx.stateRoot))

    // Fail the first (new-model) session start only; the rollback restart must succeed.
    const realStartSession = deps.startSession
    let sessionFailures = 0
    deps.startSession = async args => {
      if (args?.entry?.version === FULLMARKET_VERSION && args?.restored !== true && sessionFailures === 0) {
        sessionFailures += 1
        // Record the loop pid the activation had started so the test can assert it is stopped.
        failedPid = loops.readLoopState(fx.stateRoot).pid
        return { ok: false, error: 'mock session start failed after loop was started' }
      }
      return realStartSession(args)
    }

    const res = await activateModel({ stateRoot: fx.stateRoot, env, roots, deps, version: FULLMARKET_VERSION, target: 'paper', confirm: true })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'session_start_failed')
    assert.equal(res.rolledBack, true, JSON.stringify(res.rollback))
    assert.equal(res.rollback.ok, true)
    assert.ok(failedPid && failedPid !== oldPid, 'new fullmarket loop had been started before the failure')
    assert.equal(await util.waitFor(() => util.isPidAlive(failedPid) === false, { timeoutMs: 5000 }), true, 'new fullmarket loop stopped by rollback')
    assert.equal(await util.waitFor(() => util.isPidAlive(oldPid) === false, { timeoutMs: 5000 }), true)

    // deploy/config restored to the old macro state on disk
    const deploy = loops.readDeployRaw(fx.stateRoot)
    assert.equal(deploy.version, MACRO_ACTIVE)
    assert.equal(deploy.active, true)
    assert.equal(deploy.modelPath, originalDeploy.modelPath)
    assert.equal(state.config.yuanxi.engine, 'yuanshi')
    assert.equal(state.config.yuanxi.enabled, false)
    assert.deepEqual(state.config.universe, originalConfig.universe)
    assert.equal(state.config.trading.mode, 'paper')
    assert.equal(state.config.trading.liveEnabled, false)
    assert.ok(state.config.yuanxi.controlMode === '' || state.config.yuanxi.controlMode === null)
    assert.equal(state.config.yuanxi.control.mode, '', 'legacy control restored after failure rollback')
    assert.equal(state.config.yuanxi.autoFallback, true, 'legacy autoFallback restored after failure rollback')

    // old macro loop restarted + old session running again
    const loopNow = loops.readLoopState(fx.stateRoot)
    assert.equal(loopNow.alive, true)
    assert.equal(loopNow.kind, 'macro')
    restoredPid = loopNow.pid
    assert.notEqual(restoredPid, oldPid)
    assert.notEqual(restoredPid, failedPid)
    assert.equal(util.isPidAlive(restoredPid), true)
    assert.equal(state.session.status, 'running')
    assert.equal(state.session.entry, MACRO_ACTIVE)
    assert.equal(state.session.restored, true)

    // audit: begin -> failed -> rollback; lastActivation NOT written
    const audit = registry.readModelAudit(fx.stateRoot)
    const phases = audit.filter(a => a.action === 'activate').map(a => a.phase)
    assert.deepEqual(phases, ['begin', 'failed', 'rollback'])
    assert.equal(audit.at(-1).rolledBack, true)
    assert.equal(registry.readRegistry(fx.stateRoot).lastActivation, null, 'failed activation must not overwrite lastActivation')
    const events = state.events.map(e => `${e.action}:${e.status}`)
    assert.ok(events.includes('activate:error'))
    assert.ok(events.includes('rollback:ok'))

    // catalog after rollback describes the old macro state again
    const after = buildModelCatalog({ stateRoot: fx.stateRoot, env, roots, config: state.config, deploy: deploy, session: state.session, loop: loopNow })
    assert.equal(after.active, MACRO_ACTIVE)
    assert.equal(after.current.loop.kind, 'macro')
    assert.equal(after.current.loop.pid, restoredPid)
  } finally {
    for (const pid of [oldPid, failedPid, restoredPid, loops.readLoopState(fx.stateRoot).pid]) {
      if (pid && util.isPidAlive(pid)) { try { process.kill(pid) } catch { /* best effort */ } }
    }
    try { await loops.stopModelLoop({ stateRoot: fx.stateRoot, env, waitMs: 1500 }) } catch { /* ignore */ }
    fx.cleanup()
  }
})

test('integration: rollback from a running fullmarket v2 loop to the old macro version stops the fullmarket loop and restarts the macro loop', async () => {
  // Start from fullmarket v2 deploy + running fake fullmarket loop, then roll
  // back to the macro version recorded in lastActivation through the real
  // deploy/loop path (deployMacro + fake macro live.py).
  const fx = makeModelFixture()
  const fakeFullmarketLive = join(fx.root, 'fake-fullmarket-live.mjs')
  const fakeMacroLive = join(fx.root, 'fake-macro-live.mjs')
  writeText(fakeFullmarketLive, fakeLiveScript)
  writeText(fakeMacroLive, fakeLiveScript)
  const roots = { ...fx.roots, livePy: fakeFullmarketLive }
  const env = { ...process.env, YUANSHI_MACRO_LIVE: fakeMacroLive, YUANSHI_MACRO_PYTHON: process.execPath, YUANSHI_MACRO_STOP_WAIT_MS: '5000' }
  // Write a fullmarket deploy + start only its fake loop via startModelLoop (no session).
  const { state, deps } = makeIntegration(fx, env, roots)
  state.session = { status: 'running', desired: 'running', runId: 'run-fm', goals: { profitPct: 3, lossPct: 2, hours: 168, maxTrades: 40 } }
  let fmPid = null
  try {
    const catalog = buildModelCatalog({ stateRoot: fx.stateRoot, env, roots, config: state.config, deploy: loops.readDeployRaw(fx.stateRoot), session: state.session, loop: loops.readLoopState(fx.stateRoot) })
    const fmEntry = catalog.models.find(m => m.version === FULLMARKET_VERSION)
    // record a lastActivation pointing back to the old macro version
    registry.saveLastActivation(fx.stateRoot, {
      version: FULLMARKET_VERSION, previousVersion: MACRO_ACTIVE, target: 'paper', previousTarget: 'paper', at: new Date().toISOString(),
      previous: { config: { universe: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'], yuanxi: { enabled: true, engine: 'macro', mode: 'primary', timeframe: '12h', horizonBars: 1, autoFallback: true, fallbackEngine: 'rules', stalePolicy: 'flatten' }, trading: { mode: 'paper', liveEnabled: false }, controlMode: null, hadControl: true, control: { mode: '' } } },
    })
    const dep = loops.deployFullmarketModel({ stateRoot: fx.stateRoot, entry: fmEntry, target: 'paper', days: 7, env, roots })
    assert.equal(dep.ok, true)
    const started = await loops.startModelLoop(fmEntry, { stateRoot: fx.stateRoot, env, roots, target: 'paper', days: 7 })
    assert.equal(started.ok, true, JSON.stringify(started))
    fmPid = started.pid
    assert.equal(await waitUntil(() => loops.readLoopState(fx.stateRoot).alive === true), true)

    // Rollback to the old macro version through the same real loop/deploy path.
    const rb = await rollbackModel({ stateRoot: fx.stateRoot, env, roots, deps, confirm: true })
    assert.equal(rb.ok, true, JSON.stringify(rb))
    assert.equal(rb.version, MACRO_ACTIVE)
    assert.equal(await util.waitFor(() => util.isPidAlive(fmPid) === false, { timeoutMs: 5000 }), true)
    const loopNow = loops.readLoopState(fx.stateRoot)
    assert.equal(loopNow.alive, true)
    assert.equal(loopNow.kind, 'macro')
    assert.equal(loops.readDeployRaw(fx.stateRoot).version, MACRO_ACTIVE)
    fmPid = loopNow.pid
  } finally {
    for (const pid of [fmPid, loops.readLoopState(fx.stateRoot).pid]) {
      if (pid && util.isPidAlive(pid)) { try { process.kill(pid) } catch { /* best effort */ } }
    }
    try { await loops.stopModelLoop({ stateRoot: fx.stateRoot, env, waitMs: 1500 }) } catch { /* ignore */ }
    fx.cleanup()
  }
})

test('integration: directly activating old macro over a fullmarket deploy writes a clean 4-coin macro deploy (no stale 172 symbols / fullmarket loop fields)', async () => {
  const fx = makeModelFixture()
  const fakeFullmarketLive = join(fx.root, 'fake-fullmarket-live.mjs')
  const fakeMacroLive = join(fx.root, 'fake-macro-live.mjs')
  writeText(fakeFullmarketLive, fakeLiveScript)
  writeText(fakeMacroLive, fakeLiveScript)
  const roots = { ...fx.roots, livePy: fakeFullmarketLive }
  const env = { ...process.env, YUANSHI_MACRO_LIVE: fakeMacroLive, YUANSHI_MACRO_PYTHON: process.execPath, YUANSHI_MACRO_STOP_WAIT_MS: '5000' }
  const { state, deps } = makeIntegration(fx, env, roots)
  let pid = null
  try {
    const first = await activateModel({ stateRoot: fx.stateRoot, env, roots, deps, version: FULLMARKET_VERSION, target: 'paper', confirm: true })
    assert.equal(first.ok, true, JSON.stringify(first))
    pid = first.loop.pid
    let deploy = loops.readDeployRaw(fx.stateRoot)
    assert.equal(deploy.version, FULLMARKET_VERSION)
    assert.equal(deploy.symbolsCount, 172)
    assert.equal(deploy.modelFamily, 'fullmarket')
    assert.equal(deploy.liveLoop, 'fullmarket')
    const oldPid = pid

    // real deployMacro preserves unknown fields of the old deploy; activation must
    // strip them so the macro provider does not think it covers 172 symbols.
    const second = await activateModel({ stateRoot: fx.stateRoot, env, roots, deps, version: MACRO_ACTIVE, target: 'paper', confirm: true })
    assert.equal(second.ok, true, JSON.stringify(second))
    pid = second.loop.pid
    assert.equal(await util.waitFor(() => util.isPidAlive(oldPid) === false, { timeoutMs: 5000 }), true, 'fullmarket loop stopped')
    deploy = loops.readDeployRaw(fx.stateRoot)
    assert.equal(deploy.active, true)
    assert.equal(deploy.version, MACRO_ACTIVE)
    assert.equal(deploy.modelFamily, 'macro')
    assert.equal(deploy.liveLoop, 'macro')
    assert.equal(deploy.modelPath, `models/${MACRO_ACTIVE}.pt`)
    for (const stale of ['symbols', 'universe', 'symbolsCount', 'modelKind', 'model', 'featureSet', 'featureContract', 'ckptPath', 'dataDir', 'refreshCmd', 'target', 'universeHash']) {
      assert.equal(deploy[stale], undefined, `stale ${stale} not left on macro deploy`)
    }
    const loopNow = loops.readLoopState(fx.stateRoot)
    assert.equal(loopNow.alive, true)
    assert.equal(loopNow.kind, 'macro')
    assert.equal(loopNow.modelVersion, MACRO_ACTIVE)
    assert.notEqual(loopNow.pid, oldPid)
    assert.equal(state.config.universe.length, 4)
    assert.equal(state.config.yuanxi.engine, 'macro')
    assert.equal(state.config.yuanxi.autoFallback, true, 'old 4-coin fallback defaults restored')
    assert.equal(state.config.yuanxi.fallbackEngine, 'rules')
    assert.equal(state.config.yuanxi.control.mode, 'model_primary')
    assert.equal(state.config.yuanxi.control.modelPrimaryFallback, 'classic')
    assert.equal(state.config.yuanxi.control.uncoveredPolicy, 'classic')
    // previous snapshot keeps the fullmarket deploy for a possible rollback
    const reg = registry.readRegistry(fx.stateRoot)
    assert.equal(reg.lastActivation.version, MACRO_ACTIVE)
    assert.equal(reg.lastActivation.previousVersion, FULLMARKET_VERSION)
    assert.equal(reg.lastActivation.previous.deploy.symbolsCount, 172)
    assert.equal(reg.lastActivation.previous.deploy.liveLoop, 'fullmarket')
  } finally {
    for (const p of [pid, loops.readLoopState(fx.stateRoot).pid]) {
      if (p && util.isPidAlive(p)) { try { process.kill(p) } catch { /* best effort */ } }
    }
    try { await loops.stopModelLoop({ stateRoot: fx.stateRoot, env, waitMs: 1500 }) } catch { /* ignore */ }
    fx.cleanup()
  }
})
