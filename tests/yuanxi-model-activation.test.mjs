/**
 * One-click model activation (task-47) — pure orchestration tests with injected
 * session / loop / venue / config mocks and a throw-away state fixture.
 *
 * NEVER touches the real state, real loop, OKX, or places any order.
 *
 * Pinned safety behaviour:
 *   - confirm:true required for every activate/rollback
 *   - target=live needs liveEnabled + venue keys + simulated=false; never flips live on itself
 *   - target=live with tracked positions requires flatten:true; otherwise rejected with zero mutations
 *   - live→paper with live positions also requires flatten:true (no orphaned exchange positions)
 *   - paper positions may be kept or flattened
 *   - ordered flow: audit begin -> stop session -> stop loop -> flatten -> deploy -> config -> start loop -> start session -> verify
 *   - any failure rolls back deploy/config/loop/session and reports rolledBack
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  baseConfig, armedLiveConfig, deepClone, mergeDeep, makeModelFixture, writeJson,
  MACRO_ACTIVE, MACRO_BASELINE, FULLMARKET_VERSION, V3_ALL_VERSION, V3_SMOKE_VERSION, FMSMOKE_VERSION,
} from './model-fixtures.mjs'

const { buildModelCatalog } = await import('../packages/d01-quant/quant/models/catalog.mjs')
const { activateModel, rollbackModel } = await import('../packages/d01-quant/quant/models/activation.mjs')
const { readDeployRaw } = await import('../packages/d01-quant/quant/models/loops.mjs')
const { controlModeOf } = await import('../packages/d01-quant/quant/models/contracts.mjs')

const withFixture = async (fn, options) => {
  const fx = makeModelFixture(options)
  try { return await fn(fx) } finally { fx.cleanup() }
}

function makeHarness(fx, overrides = {}) {
  const state = {
    config: overrides.config ?? baseConfig(),
    session: overrides.session ?? { status: 'running', desired: 'running', runId: 'run-old', goals: { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 }, startedAt: 1766000000000 },
    positions: deepClone(overrides.positions ?? []),
    loop: overrides.loop ?? { alive: true, pid: 40192, kind: 'macro', modelVersion: MACRO_ACTIVE, target: null, startedAt: '2026-12-18T09:02:13Z', endsAt: '2026-12-25T09:02:13Z' },
    deploy: overrides.deploy ?? readDeployRaw(fx.stateRoot),
    lastActivation: null,
    registryModels: {},
    failOn: { ...(overrides.failOn ?? {}) },
    flattenLeaves: new Set(overrides.flattenLeaves ?? []),
    nextPid: 50000,
    timeline: [],
    calls: [],
    events: [],
    audit: [],
    loopStarts: [],
    sessions: [],
    configPatches: [],
    flattenCalls: [],
    fail(name) {
      const n = this.failOn[name]
      if (n && n > 0) { this.failOn[name] = n - 1; return true }
      return false
    },
  }
  const deps = {
    buildCatalog: () => buildModelCatalog({
      stateRoot: fx.stateRoot, env: {}, roots: fx.roots, config: state.config,
      deploy: state.deploy, session: state.session, loop: state.loop,
      registry: { models: state.registryModels ?? {}, lastActivation: state.lastActivation ?? null },
    }),
    getConfig: () => deepClone(state.config),
    saveConfig: patch => {
      state.calls.push('saveConfig'); state.timeline.push('saveConfig')
      state.configPatches.push(deepClone(patch))
      state.config = mergeDeep(deepClone(state.config), deepClone(patch))
      return state.config
    },
    getSession: () => deepClone(state.session),
    getPositions: () => deepClone(state.positions),
    stopSession: async ({ reason } = {}) => {
      state.calls.push('stopSession'); state.timeline.push('stopSession')
      const was = state.session.status === 'running'
      state.session = { ...state.session, status: 'stopped', desired: 'stopped', stopReason: reason ?? 'model-activation', stoppedAt: 1766000000001 }
      return { stopped: was, reason: state.session.stopReason, session: deepClone(state.session) }
    },
    startSession: async ({ goals, target, entry, restored } = {}) => {
      state.calls.push('startSession'); state.timeline.push(restored ? 'startSession:restore' : 'startSession')
      state.sessions.push({ goals: deepClone(goals), target, entry: entry?.version ?? null, restored: Boolean(restored) })
      if (state.fail('startSession')) return { ok: false, error: 'mock session start failed' }
      state.session = {
        status: 'running', desired: 'running', runId: `run-${state.sessions.length}`,
        goals: deepClone(goals ?? { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 }),
        startedAt: 1766000000000, restored: Boolean(restored),
      }
      return { ok: true, session: deepClone(state.session) }
    },
    flattenPositions: async ({ reason, venueLive, keys } = {}) => {
      state.calls.push('flattenPositions'); state.timeline.push('flattenPositions')
      state.flattenCalls.push({ reason, venueLive, keys })
      if (state.fail('flatten')) return { ok: false, error: 'mock flatten failed', closed: [] }
      const closed = state.positions.filter(p => !state.flattenLeaves.has(p.key)).map(p => ({ key: p.key, qty: p.qty, price: 100, pnl: 1 }))
      state.positions = state.positions.filter(p => state.flattenLeaves.has(p.key))
      return { ok: true, closed }
    },
    readLoop: () => deepClone(state.loop),
    stopLoop: async () => {
      state.calls.push('stopLoop'); state.timeline.push('stopLoop')
      if (state.fail('stopLoop')) return { ok: false, error: 'mock stop loop failed' }
      const was = state.loop.alive
      state.loop = { ...state.loop, alive: false }
      return { ok: true, stopped: was, already_stopped: !was, pid: state.loop.pid, forced: false }
    },
    startLoop: async (entry, { target } = {}) => {
      state.calls.push('startLoop'); state.timeline.push('startLoop')
      state.loopStarts.push({ version: entry?.version ?? null, family: entry?.family ?? null, target })
      if (state.fail('startLoop')) return { ok: false, code: 'loop_start_failed', error: 'mock loop start failed' }
      state.nextPid += 1
      state.loop = {
        alive: true, pid: state.nextPid, kind: entry.family === 'macro' ? 'macro' : 'fullmarket',
        modelVersion: entry.version, target, startedAt: '2026-12-18T11:00:00Z', endsAt: '2026-12-25T11:00:00Z',
      }
      return { ok: true, pid: state.nextPid, kind: state.loop.kind, startedAt: state.loop.startedAt, endsAt: state.loop.endsAt }
    },
    deployMacro: async ({ version } = {}) => {
      state.calls.push('deployMacro'); state.timeline.push('deployMacro')
      if (state.fail('deployMacro')) return { ok: false, error: 'mock deploy macro failed' }
      const prev = state.deploy?.version ?? null
      state.deploy = {
        ...(state.deploy ?? {}), // real deployMacro preserves unknown keys (incl. stale fullmarket fields)
        active: true, version, modelPath: `models/${version}.pt`, profiles: ['4h', '8h', '12h', '24h'],
        threshold: 0.1928419, startedAt: '2026-12-18T11:00:00Z', updatedAt: '2026-12-18T11:00:00Z',
      }
      return { ok: true, deploy: deepClone(state.deploy), previousVersion: prev }
    },
    deployFullmarket: async (entry, { target, days } = {}) => {
      state.calls.push('deployFullmarket'); state.timeline.push('deployFullmarket')
      if (state.fail('deployFullmarket')) return { ok: false, error: 'mock deploy fullmarket failed' }
      state.deploy = {
        active: true, version: entry.version, modelFamily: 'fullmarket', modelKind: entry.modelKind, liveLoop: 'fullmarket',
        modelPath: entry.ckptPath, ckptPath: entry.ckptPath, symbols: [...entry.symbols], universe: [...entry.symbols],
        symbolsCount: entry.symbols.length, threshold: entry.threshold, profiles: [...entry.profiles],
        featureSet: entry.featureSet, target, days,
      }
      return { ok: true, deploy: deepClone(state.deploy) }
    },
    readDeploy: () => deepClone(state.deploy),
    writeDeploy: deploy => {
      state.calls.push('writeDeploy'); state.timeline.push('writeDeploy')
      state.deploy = deepClone(deploy)
      return state.deploy
    },
    restoreDeploy: prev => {
      state.calls.push('restoreDeploy'); state.timeline.push('restoreDeploy')
      state.deploy = prev ? deepClone(prev) : { active: false, updatedAt: '2026-12-18T11:00:00Z' }
      return true
    },
    appendAudit: record => {
      state.audit.push(deepClone(record)); state.calls.push('audit')
      state.timeline.push(`audit:${record.phase}`)
    },
    saveLastActivation: value => { state.lastActivation = deepClone(value); state.calls.push('saveLastActivation'); state.timeline.push('saveLastActivation') },
    readRegistry: () => ({ models: state.registryModels ?? {}, lastActivation: state.lastActivation ? deepClone(state.lastActivation) : null }),
    logEvent: event => { state.events.push(deepClone(event)); state.timeline.push(`event:${event.action}:${event.status}`) },
    now: () => 1766000000000 + state.timeline.length,
    waitFor: async predicate => { for (let i = 0; i < 4; i += 1) { if (await predicate()) return true } return false },
    verifyTimeoutMs: 5,
    verifyIntervalMs: 1,
  }
  return { state, deps }
}

const pos = (key = 'AMZNUSDT') => ({ key, side: 'long', qty: 0.03, label: key })

function commonArgs(fx, h, extra = {}) {
  return { stateRoot: fx.stateRoot, env: {}, roots: fx.roots, deps: h.deps, ...extra }
}

function idx(timeline, entry) {
  const i = timeline.indexOf(entry)
  assert.ok(i >= 0, `timeline should contain ${entry}: ${timeline.join(' > ')}`)
  return i
}

// ---------------------------------------------------------------------------
// paper: the default "switch to a trained model and run it on paper" flow
// ---------------------------------------------------------------------------

test('paper activation: old 4-coin macro -> fullmarket v2 (ordered, verified, previous recorded)', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx)
    const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'paper', confirm: true, flatten: false }))

    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.version, FULLMARKET_VERSION)
    assert.equal(res.target, 'paper')
    assert.equal(res.engine, 'macro')
    assert.equal(res.controlMode, 'model_primary')
    assert.equal(res.controlModeSource, 'default')
    assert.equal(res.previousVersion, MACRO_ACTIVE)
    assert.equal(res.previousTarget, 'paper')
    assert.equal(res.universeCount, 172)
    assert.equal(res.universe.length, 172)
    assert.ok(res.universe.includes('OUSDT'))
    assert.equal(res.days, 7)
    assert.deepEqual(res.goals, { profitPct: 3, lossPct: 2, hours: 168, maxTrades: 40 }, 'paper default = current startGoals + 7-day horizon')
    assert.equal(res.trading.mode, 'paper')
    assert.equal(res.trading.liveEnabled, false)
    assert.equal(res.autoFallback, false)
    assert.equal(res.fallbackEngine, 'flat')
    assert.equal(res.stalePolicy, 'flatten')
    assert.equal(res.loop.kind, 'fullmarket')
    assert.equal(res.loop.alive, true)
    assert.equal(res.session.status, 'running')
    assert.equal(res.verification.ok, true)
    assert.equal(res.rollbackAvailable, true)
    assert.deepEqual(res.rollbackTarget, { version: MACRO_ACTIVE, target: 'paper' })
    assert.deepEqual(res.flattened, [])

    // ordered side effects: stop session -> stop old loop -> deploy -> config -> start loop -> start session -> verify
    const t = h.state.timeline
    assert.ok(t.indexOf('audit:begin') < idx(t, 'stopSession'), 'audit begin is written before any mutation')
    assert.ok(t.indexOf('event:activate-begin:pending') < idx(t, 'stopSession'), 'execution begin is written before any mutation')
    assert.ok(idx(t, 'stopSession') < idx(t, 'stopLoop'))
    assert.ok(idx(t, 'stopLoop') < idx(t, 'deployFullmarket'))
    assert.ok(idx(t, 'deployFullmarket') < idx(t, 'saveConfig'))
    assert.ok(idx(t, 'saveConfig') < idx(t, 'startLoop'))
    assert.ok(idx(t, 'startLoop') < idx(t, 'startSession'))
    assert.ok(t.indexOf('audit:done') > idx(t, 'startSession'))
    assert.ok(t.indexOf('event:activate:ok') > idx(t, 'startSession'))
    assert.equal(h.state.calls.filter(c => c === 'flattenPositions').length, 0, 'no flatten when there are no positions')

    // config: engine/controlMode/universe/mode/liveEnabled/fallback
    const cfg = h.state.config
    assert.equal(cfg.yuanxi.enabled, true)
    assert.equal(cfg.yuanxi.engine, 'macro')
    assert.equal(cfg.yuanxi.mode, 'primary')
    assert.equal(cfg.yuanxi.timeframe, '12h', 'current timeframe is deployed by the fullmarket model -> kept')
    assert.equal(cfg.yuanxi.horizonBars, 1)
    assert.equal(cfg.yuanxi.autoFallback, false)
    assert.equal(cfg.yuanxi.fallbackEngine, 'flat')
    assert.equal(cfg.yuanxi.stalePolicy, 'flatten')
    assert.equal(controlModeOf(cfg), 'model_primary')
    assert.equal(cfg.yuanxi.control.mode, 'model_primary')
    // task-46 controlActive bypasses legacy autoFallback: full-market safety must
    // be expressed in the control object too (no silent classic fallback/uncovered classic).
    assert.equal(cfg.yuanxi.control.modelPrimaryFallback, 'flat')
    assert.equal(cfg.yuanxi.control.uncoveredPolicy, 'flat')
    assert.equal(cfg.universe.length, 172)
    assert.equal(cfg.trading.mode, 'paper')
    assert.equal(cfg.trading.liveEnabled, false)

    // deploy + loop + session
    assert.equal(h.state.deploy.active, true)
    assert.equal(h.state.deploy.version, FULLMARKET_VERSION)
    assert.equal(h.state.deploy.symbolsCount, 172)
    assert.equal(h.state.deploy.modelFamily, 'fullmarket')
    assert.equal(h.state.loop.kind, 'fullmarket')
    assert.equal(h.state.loop.modelVersion, FULLMARKET_VERSION)
    assert.equal(h.state.loop.pid, res.loop.pid)
    assert.equal(h.state.session.status, 'running')
    assert.equal(h.state.session.runId, res.session.runId)
    assert.deepEqual(h.state.session.goals, res.goals)
    assert.deepEqual(h.state.loopStarts.map(s => s.version), [FULLMARKET_VERSION])
    assert.deepEqual(h.state.sessions.map(s => [s.entry, s.restored]), [[FULLMARKET_VERSION, false]])

    // lastActivation + audit
    assert.ok(h.state.lastActivation)
    assert.equal(h.state.lastActivation.version, FULLMARKET_VERSION)
    assert.equal(h.state.lastActivation.previousVersion, MACRO_ACTIVE)
    assert.equal(h.state.lastActivation.previous.config.trading.mode, 'paper')
    assert.equal(h.state.lastActivation.previous.deploy.version, MACRO_ACTIVE)
    assert.equal(h.state.lastActivation.previous.loop.alive, true)
    assert.equal(h.state.lastActivation.previous.session.status, 'running')
    assert.equal(JSON.stringify(h.state.lastActivation).includes('apiKey'), false, 'lastActivation never stores secrets')
    assert.deepEqual(h.state.audit.map(a => a.phase), ['begin', 'done'])
    assert.deepEqual(h.state.events.map(e => `${e.action}:${e.status}`), ['activate-begin:pending', 'activate:ok'])
    assert.equal(res.audit.file, join(fx.stateRoot, 'state', 'yuanxi', 'model-registry', 'audit.jsonl'))
  })
})

test('paper activation accepts controlMode + goals + days; writes both flat and task-46 control config', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx)
    const goals = { profitPct: 5, lossPct: 4, hours: 48, maxTrades: 12 }
    const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'paper', confirm: true, controlMode: 'blend', goals, days: 3 }))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.controlMode, 'blend')
    assert.equal(res.controlModeSource, 'request')
    assert.equal(res.days, 3)
    assert.deepEqual(res.goals, goals)
    assert.equal(controlModeOf(h.state.config), 'blend', 'effective control mode (flat or nested) is blend')
    assert.equal(h.state.config.yuanxi.control.mode, 'blend')
    assert.equal(h.state.lastActivation.controlMode, 'blend')
    assert.equal(h.state.session.goals.hours, 48)
    assert.equal(h.state.deploy.days, 3)

    // invalid control mode is rejected before any change
    const h2 = makeHarness(fx)
    const bad = await activateModel(commonArgs(fx, h2, { version: FULLMARKET_VERSION, target: 'paper', confirm: true, controlMode: 'yolo' }))
    assert.equal(bad.ok, false)
    assert.equal(bad.code, 'bad_control_mode')
    assert.match(bad.error, /classic_only/)
    assert.deepEqual(h2.state.calls, ['audit'], 'rejected with audit only, no config/deploy/loop mutation')
  })
})

test('paper -> paper with existing paper positions: kept by default, flattened only when flatten:true', async () => {
  await withFixture(async fx => {
    // keep
    const h = makeHarness(fx, { positions: [pos('BTCUSDT'), pos('ETHUSDT')] })
    const keep = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'paper', confirm: true }))
    assert.equal(keep.ok, true, JSON.stringify(keep))
    assert.equal(h.state.flattenCalls.length, 0)
    assert.equal(h.state.positions.length, 2)
    assert.deepEqual(keep.keptPositions, ['BTCUSDT', 'ETHUSDT'])
    assert.ok(keep.warnings.some(w => /保留现有 2 个持仓/.test(w)))

    // flatten
    const h2 = makeHarness(fx, { positions: [pos('BTCUSDT'), pos('ETHUSDT')] })
    const flat = await activateModel(commonArgs(fx, h2, { version: FULLMARKET_VERSION, target: 'paper', confirm: true, flatten: true }))
    assert.equal(flat.ok, true, JSON.stringify(flat))
    assert.equal(h2.state.flattenCalls.length, 1)
    assert.equal(h2.state.flattenCalls[0].venueLive, false, 'paper venue closes in the paper book')
    assert.equal(h2.state.positions.length, 0)
    assert.deepEqual(flat.flattened, ['BTCUSDT', 'ETHUSDT'])
    assert.equal(h2.state.timeline.indexOf('flattenPositions') > h2.state.timeline.indexOf('stopLoop'), true)
    assert.equal(h2.state.timeline.indexOf('flattenPositions') < h2.state.timeline.indexOf('deployFullmarket'), true)
  })
})

// ---------------------------------------------------------------------------
// live gate
// ---------------------------------------------------------------------------

test('target=live is refused unless liveEnabled + keys + simulated=false; zero mutations on refusal', async () => {
  await withFixture(async fx => {
    const cases = [
      { name: 'live disabled', cfg: baseConfig(), re: /liveEnabled|未启用/ },
      { name: 'keys missing', cfg: baseConfig({ trading: { liveEnabled: true, mode: 'live', okx: { apiKey: null, apiSecret: null, passphrase: null, simulated: false } } }), re: /API key|密钥|apiKey/ },
      { name: 'simulated env', cfg: armedLiveConfig({ trading: { okx: { simulated: true } } }), re: /simulated/ },
      { name: 'only key, missing secret+passphrase', cfg: armedLiveConfig({ trading: { okx: { apiSecret: '', passphrase: '' } } }), re: /apiSecret|passphrase/ },
    ]
    for (const c of cases) {
      const h = makeHarness(fx, { config: c.cfg })
      const beforeCfg = JSON.stringify(h.state.config)
      const beforeDeploy = JSON.stringify(h.state.deploy)
      const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'live', confirm: true, flatten: true }))
      assert.equal(res.ok, false, c.name)
      assert.equal(res.code, 'live_not_ready', `${c.name}: ${JSON.stringify(res)}`)
      assert.ok(res.reasons.some(r => c.re.test(r)), `${c.name}: reasons ${JSON.stringify(res.reasons)}`)
      assert.deepEqual(h.state.calls, ['audit'], `${c.name}: only the rejection audit is written, no mutation`)
      assert.equal(JSON.stringify(h.state.config), beforeCfg, `${c.name}: config unchanged`)
      assert.equal(JSON.stringify(h.state.deploy), beforeDeploy, `${c.name}: deploy unchanged`)
      assert.equal(h.state.audit.at(-1).phase, 'rejected')
      assert.equal(h.state.events.at(-1).status, 'warn')
      assert.equal(res.rolledBack, undefined, 'preflight rejection does not claim a rollback')
    }
  })
})

test('paper activation does NOT require live keys; it sets liveEnabled=false', async () => {
  await withFixture(async fx => {
    // armed live config -> switching to paper must explicitly disarm liveEnabled
    const h = makeHarness(fx, { config: armedLiveConfig() })
    const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'paper', confirm: true, flatten: false }))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.target, 'paper')
    assert.equal(h.state.config.trading.mode, 'paper')
    assert.equal(h.state.config.trading.liveEnabled, false)
    assert.equal(res.trading.liveEnabled, false)
  })
})

test('live activation succeeds only with a fully armed config; sets mode=live/liveEnabled=true and uses venue goals', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx, { config: armedLiveConfig(), positions: [] })
    const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'live', confirm: true, flatten: false }))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.target, 'live')
    assert.equal(res.trading.mode, 'live')
    assert.equal(res.trading.liveEnabled, true)
    assert.equal(h.state.config.trading.mode, 'live')
    assert.equal(h.state.config.trading.liveEnabled, true)
    assert.equal(h.state.deploy.version, FULLMARKET_VERSION)
    assert.equal(h.state.loop.kind, 'fullmarket')
    assert.equal(h.state.session.status, 'running')
    assert.deepEqual(res.goals, { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 }, 'live keeps the configured startGoals horizon')
    // no positions -> flatten not required and never called
    assert.equal(h.state.flattenCalls.length, 0)
    assert.equal(res.previousTarget, 'live')
  })
})

test('live with positions without flatten:true is refused with zero mutations; confirm is required too', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx, { config: armedLiveConfig(), positions: [pos('AMZNUSDT')] })
    const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'live', confirm: true }))
    assert.equal(res.ok, false)
    assert.equal(res.code, 'positions_require_flatten')
    assert.equal(res.requiresFlatten, true)
    assert.deepEqual(res.positions, ['AMZNUSDT'])
    assert.match(res.error, /flatten:true/)
    assert.deepEqual(h.state.calls, ['audit'], 'no session stop / no flatten / no deploy before refusing')
    assert.equal(h.state.positions.length, 1)
    assert.equal(h.state.session.status, 'running')
    assert.equal(h.state.loop.alive, true)
    assert.equal(h.state.deploy.version, MACRO_ACTIVE)

    // flatten:false explicitly is the same refusal
    const h2 = makeHarness(fx, { config: armedLiveConfig(), positions: [pos('AMZNUSDT')] })
    const res2 = await activateModel(commonArgs(fx, h2, { version: FULLMARKET_VERSION, target: 'live', confirm: true, flatten: false }))
    assert.equal(res2.code, 'positions_require_flatten')
    assert.deepEqual(h2.state.calls, ['audit'])

    // confirm not true -> rejected before anything else
    const h3 = makeHarness(fx, { config: armedLiveConfig(), positions: [pos('AMZNUSDT')] })
    const noConfirm = await activateModel(commonArgs(fx, h3, { version: FULLMARKET_VERSION, target: 'live', confirm: false, flatten: true }))
    assert.equal(noConfirm.ok, false)
    assert.equal(noConfirm.code, 'confirm_required')
    assert.deepEqual(h3.state.calls, ['audit'])
    // truthy-but-not-true confirm is not accepted
    const truthy = await activateModel(commonArgs(fx, h3, { version: FULLMARKET_VERSION, target: 'live', confirm: 'yes', flatten: true }))
    assert.equal(truthy.code, 'confirm_required')
  })
})

test('live with positions + confirm + flatten:true: stop session -> stop loop -> flatten -> deploy/config/loop/session', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx, { config: armedLiveConfig(), positions: [pos('AMZNUSDT')] })
    const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'live', confirm: true, flatten: true }))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(h.state.positions.length, 0)
    assert.equal(h.state.flattenCalls.length, 1)
    assert.equal(h.state.flattenCalls[0].venueLive, true, 'live venue flatten goes through the live reduceOnly close path')
    assert.deepEqual(h.state.flattenCalls[0].keys, ['AMZNUSDT'])
    assert.deepEqual(res.flattened, ['AMZNUSDT'])
    assert.equal(res.trading.mode, 'live')
    assert.equal(h.state.config.trading.liveEnabled, true)
    const t = h.state.timeline
    assert.ok(idx(t, 'stopSession') < idx(t, 'stopLoop'))
    assert.ok(idx(t, 'stopLoop') < idx(t, 'flattenPositions'))
    assert.ok(idx(t, 'flattenPositions') < idx(t, 'deployFullmarket'))
    assert.ok(idx(t, 'deployFullmarket') < idx(t, 'startLoop'))
    assert.ok(idx(t, 'startLoop') < idx(t, 'startSession'))
    assert.deepEqual(h.state.audit.map(a => a.phase), ['begin', 'done'])
    assert.equal(h.state.lastActivation.previous.positions[0], 'AMZNUSDT')
    assert.equal(h.state.lastActivation.previous.target, 'live')
    assert.equal(h.state.lastActivation.previous.session.status, 'running')
  })
})

test('paper target from armed-live session with live positions requires flatten (no orphaned exchange position); with flatten it closes live positions', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx, { config: armedLiveConfig(), positions: [pos('AMZNUSDT')] })
    const refused = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'paper', confirm: true, flatten: false }))
    assert.equal(refused.ok, false)
    assert.equal(refused.code, 'live_positions_require_flatten')
    assert.match(refused.error, /交易所|orphan|真实仓位|平掉/)
    assert.deepEqual(h.state.calls, ['audit'])
    assert.equal(h.state.positions.length, 1)

    const h2 = makeHarness(fx, { config: armedLiveConfig(), positions: [pos('AMZNUSDT')] })
    const ok = await activateModel(commonArgs(fx, h2, { version: FULLMARKET_VERSION, target: 'paper', confirm: true, flatten: true }))
    assert.equal(ok.ok, true, JSON.stringify(ok))
    assert.equal(ok.target, 'paper')
    assert.equal(h2.state.flattenCalls[0].venueLive, true, 'flatten runs before config switches venue to paper')
    assert.equal(h2.state.positions.length, 0)
    assert.equal(h2.state.config.trading.mode, 'paper')
    assert.equal(h2.state.config.trading.liveEnabled, false)
    const t = h2.state.timeline
    assert.ok(idx(t, 'flattenPositions') < idx(t, 'deployFullmarket'), 'live close orders are sent while venue is still live')
    assert.ok(idx(t, 'saveConfig') > idx(t, 'flattenPositions'), 'trading.mode flips only after flatten')
  })
})

// ---------------------------------------------------------------------------
// failure rollback
// ---------------------------------------------------------------------------

for (const failCase of [
  { name: 'deploy fails', failOn: { deployFullmarket: 1 }, code: 'deploy_failed' },
  { name: 'loop start fails', failOn: { startLoop: 1 }, code: 'loop_start_failed' },
  { name: 'session start fails', failOn: { startSession: 1 }, code: 'session_start_failed' },
]) {
  test(`rollback: ${failCase.name} -> deploy/config restored, previous loop+session restarted, rolledBack=true`, async () => {
    await withFixture(async fx => {
      const h = makeHarness(fx, { config: armedLiveConfig(), positions: [pos('AMZNUSDT')], failOn: failCase.failOn })
      const originalCfg = deepClone(h.state.config)
      const originalDeploy = deepClone(h.state.deploy)
      const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'live', confirm: true, flatten: true }))
      assert.equal(res.ok, false)
      assert.equal(res.code, failCase.code)
      assert.equal(res.rolledBack, true, JSON.stringify(res.rollback))
      assert.equal(res.rollback.ok, true)
      assert.deepEqual(res.rollback.errors, [])

      // previous deploy/config restored
      assert.equal(h.state.deploy.active, true)
      assert.equal(h.state.deploy.version, MACRO_ACTIVE)
      assert.equal(h.state.deploy.modelPath, originalDeploy.modelPath)
      assert.equal(h.state.config.trading.mode, 'live', 'previous target was live')
      assert.equal(h.state.config.trading.liveEnabled, true)
      assert.equal(h.state.config.yuanxi.engine, 'yuanshi', 'previous engine restored')
      assert.equal(h.state.config.yuanxi.enabled, false)
      assert.deepEqual(h.state.config.universe, originalCfg.universe)
      assert.equal(h.state.config.yuanxi.control.mode, '', 'previous legacy control mode restored (not left as model_primary)')
      assert.ok(h.state.config.yuanxi.controlMode === '' || h.state.config.yuanxi.controlMode === null, 'flat controlMode is cleared back to unset')

      // previous loop + session running again (old 4-coin macro)
      assert.equal(h.state.loop.alive, true)
      assert.equal(h.state.loop.kind, 'macro')
      assert.equal(h.state.loop.modelVersion, MACRO_ACTIVE)
      assert.equal(h.state.session.status, 'running')

      // the previous loop/session were restarted through the same dependencies
      const lastLoopStart = h.state.loopStarts.at(-1)
      assert.equal(lastLoopStart.version, MACRO_ACTIVE)
      assert.equal(lastLoopStart.family, 'macro')
      const lastSession = h.state.sessions.at(-1)
      assert.equal(lastSession.restored, true)
      assert.equal(lastSession.entry, MACRO_ACTIVE)
      assert.equal(h.state.timeline.includes('restoreDeploy'), true)
      assert.ok(h.state.timeline.includes('startSession:restore'))

      // audit/execution records the failure + rollback
      assert.deepEqual(h.state.audit.map(a => a.phase), ['begin', 'failed', 'rollback'])
      assert.equal(h.state.audit.at(-1).rolledBack, true)
      assert.ok(h.state.events.some(e => e.action === 'activate' && e.status === 'error'))
      assert.ok(h.state.events.some(e => e.action === 'rollback' && e.status === 'ok'))
      // failed activation does not overwrite lastActivation
      assert.equal(h.state.lastActivation, null)
    })
  })
}

test('rollback after flatten failure restores loop/session/config; already-closed positions stay closed', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx, { config: armedLiveConfig(), positions: [pos('AMZNUSDT')], failOn: { flatten: 1 } })
    const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'live', confirm: true, flatten: true }))
    assert.equal(res.ok, false)
    assert.equal(res.code, 'flatten_failed')
    assert.equal(res.rolledBack, true, JSON.stringify(res.rollback))
    assert.equal(h.state.deploy.version, MACRO_ACTIVE)
    assert.equal(h.state.loop.modelVersion, MACRO_ACTIVE)
    assert.equal(h.state.loop.alive, true)
    assert.equal(h.state.session.status, 'running')
    assert.equal(h.state.config.yuanxi.engine, 'yuanshi')
    assert.equal(h.state.config.trading.mode, 'live')
    assert.equal(h.state.positions.length, 1, 'flatten failed -> position untouched')
    assert.equal(h.state.loopStarts.at(-1).version, MACRO_ACTIVE, 'old loop restarted')
    // deploy was never touched (failure before deploy)
    assert.equal(h.state.calls.includes('deployFullmarket'), false)
  })
})

test('flatten incomplete (positions remain after flatten) -> refuses to switch and rolls back', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx, { config: armedLiveConfig(), positions: [pos('AMZNUSDT'), pos('BTCUSDT')], flattenLeaves: ['BTCUSDT'] })
    const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'live', confirm: true, flatten: true }))
    assert.equal(res.ok, false)
    assert.equal(res.code, 'flatten_incomplete')
    assert.match(res.error, /BTCUSDT/)
    assert.equal(res.rolledBack, true, JSON.stringify(res.rollback))
    assert.equal(h.state.calls.includes('deployFullmarket'), false, 'incomplete flatten aborts before deploy/config')
    assert.equal(h.state.deploy.version, MACRO_ACTIVE)
    assert.equal(h.state.config.trading.mode, 'live')
    assert.equal(h.state.loop.alive, true)
    assert.equal(h.state.session.status, 'running')
    assert.equal(h.state.positions.length, 1)
  })
})

test('rollback incomplete: if the old loop cannot be restarted, rolledBack=false with explicit errors', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx, { config: armedLiveConfig(), positions: [], failOn: { startLoop: 2 } })
    const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'live', confirm: true, flatten: true }))
    assert.equal(res.ok, false)
    assert.equal(res.code, 'loop_start_failed')
    assert.equal(res.rolledBack, false)
    assert.equal(res.rollback.ok, false)
    assert.ok(res.rollback.errors.some(e => /恢复旧 loop 失败|上一 loop 未恢复运行/.test(e)), JSON.stringify(res.rollback.errors))
    assert.equal(res.rollback.verified.loopAlive, false)
    // deploy/config/session were still restored as far as possible
    assert.equal(h.state.deploy.version, MACRO_ACTIVE)
    assert.equal(h.state.config.yuanxi.engine, 'yuanshi')
    assert.equal(h.state.session.status, 'running')
    assert.equal(res.rollback.restored.loop, false)
    assert.equal(res.rollback.restored.session, true)
    assert.equal(h.state.audit.at(-1).rolledBack, false)
  })
})

test('rollback when previous session was NOT running: only restores loop/config, leaves session stopped', async () => {
  await withFixture(async fx => {
    const stopped = { status: 'stopped', desired: 'stopped', runId: 'run-old', goals: { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 } }
    const h = makeHarness(fx, { config: baseConfig(), session: stopped, positions: [], failOn: { startLoop: 1 }, loop: { alive: false, pid: null, kind: null, modelVersion: null } })
    const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'paper', confirm: true }))
    assert.equal(res.ok, false)
    assert.equal(res.rolledBack, true, JSON.stringify(res.rollback))
    assert.equal(h.state.session.status, 'stopped', 'was not running before -> stays stopped')
    assert.equal(h.state.session.runId, 'run-old')
    assert.equal(h.state.loop.alive, false, 'no previous loop -> none restarted')
    assert.equal(h.state.loopStarts.length, 1, 'only the attempted new loop was started (it failed)')
    assert.equal(h.state.sessions.length, 0, 'session was already stopped and the new session never started')
  })
})

test('flatten true with no positions is harmless; stop-session skipped when the session was already stopped', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx, { session: { status: 'idle', desired: 'stopped', runId: null }, positions: [] })
    const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'paper', confirm: true, flatten: true }))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(h.state.calls.includes('stopSession'), false)
    assert.equal(h.state.calls.includes('flattenPositions'), false)
    assert.equal(res.steps.find(s => s.step === 'stop-session').skipped, true)
    assert.equal(res.steps.find(s => s.step === 'flatten').skipped, true)
  })
})

// ---------------------------------------------------------------------------
// model selection + preflight rejections
// ---------------------------------------------------------------------------

test('old 4-coin macro activation still works: deployMacro, universe=4 coins, existing fallback config kept', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx, { config: baseConfig({ yuanxi: { enabled: true, engine: 'macro', autoFallback: true, fallbackEngine: 'rules', stalePolicy: 'hold' } }) })
    const res = await activateModel(commonArgs(fx, h, { version: MACRO_BASELINE, target: 'paper', confirm: true }))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.version, MACRO_BASELINE)
    assert.deepEqual(res.universe, ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'])
    assert.equal(h.state.deploy.version, MACRO_BASELINE)
    assert.equal(h.state.deploy.modelPath, 'models/ys-macro-20261217-191405.pt')
    assert.equal(h.state.config.universe.length, 4)
    assert.equal(h.state.loop.kind, 'macro')
    assert.equal(h.state.config.yuanxi.autoFallback, true, 'old macro keeps its fallback policy')
    assert.equal(h.state.config.yuanxi.fallbackEngine, 'rules')
    assert.equal(h.state.config.yuanxi.stalePolicy, 'hold')
    assert.equal(controlModeOf(h.state.config), 'model_primary', 'old macro activation uses the documented default control mode')
    assert.deepEqual(h.state.calls.filter(c => c === 'deployMacro').length, 1)
    assert.equal(res.previousVersion, MACRO_ACTIVE)
  })
})

test('directly activating old macro over a fullmarket deploy strips stale fullmarket fields (no 172-cover on a 4-coin model)', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx)
    const first = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'paper', confirm: true }))
    assert.equal(first.ok, true, JSON.stringify(first))
    assert.equal(h.state.deploy.version, FULLMARKET_VERSION)
    assert.equal(h.state.deploy.symbolsCount, 172)
    assert.equal(h.state.deploy.modelFamily, 'fullmarket')
    assert.equal(h.state.deploy.liveLoop, 'fullmarket')

    // Real deployMacro preserves unknown keys of the old deploy; activation must
    // clean them so macroTargets falls back to the 4-coin legacy list.
    const second = await activateModel(commonArgs(fx, h, { version: MACRO_ACTIVE, target: 'paper', confirm: true }))
    assert.equal(second.ok, true, JSON.stringify(second))
    const deploy = h.state.deploy
    assert.equal(deploy.version, MACRO_ACTIVE)
    assert.equal(deploy.active, true)
    assert.equal(deploy.modelFamily, 'macro')
    assert.equal(deploy.liveLoop, 'macro')
    for (const stale of ['symbols', 'universe', 'symbolsCount', 'modelKind', 'model', 'featureSet', 'featureContract', 'ckptPath', 'dataDir', 'refreshCmd', 'target', 'universeHash', 'architecture', 'paramCount']) {
      assert.equal(deploy[stale], undefined, `stale fullmarket field ${stale} removed from macro deploy`)
    }
    assert.deepEqual(deploy.profiles, ['4h', '8h', '12h', '24h'])
    assert.equal(deploy.modelPath, `models/${MACRO_ACTIVE}.pt`)
    assert.equal(h.state.config.universe.length, 4)
    assert.equal(h.state.loop.kind, 'macro')
    assert.equal(h.state.loop.modelVersion, MACRO_ACTIVE)
    // switching directly to the old 4-coin macro restores its legacy fallback
    // semantics instead of inheriting fullmarket's flat/no-classic settings
    assert.equal(h.state.config.yuanxi.autoFallback, true, 'old 4-coin autoFallback restored')
    assert.equal(h.state.config.yuanxi.fallbackEngine, 'rules')
    assert.equal(h.state.config.yuanxi.control.mode, 'model_primary')
    assert.equal(h.state.config.yuanxi.control.modelPrimaryFallback, 'classic', 'old 4-coin model_primary falls back to classic')
    assert.equal(h.state.config.yuanxi.control.uncoveredPolicy, 'classic')
    const deployStep = second.steps.find(s => s.step === 'deploy')
    assert.equal(deployStep.staleFieldsStripped, true, 'step records that stale fields were stripped')
    // rollback snapshot keeps the fullmarket deploy verbatim
    assert.equal(h.state.lastActivation.previousVersion, FULLMARKET_VERSION)
    assert.equal(h.state.lastActivation.previous.deploy.symbolsCount, 172)
    assert.equal(h.state.lastActivation.previous.deploy.liveLoop, 'fullmarket')
  })
})

test('v3 (ALL evidence) / v3 smoke / fmsmoke are refused with explicit reasons and zero mutations', async () => {
  await withFixture(async fx => {
    for (const [version, pattern] of [
      [V3_ALL_VERSION, /live_v3|v3 全证据模型/],
      [V3_SMOKE_VERSION, /试跑|smoke|evidenceFeatureDim=0/],
      [FMSMOKE_VERSION, /试跑|smoke|172/],
    ]) {
      const h = makeHarness(fx)
      const res = await activateModel(commonArgs(fx, h, { version, target: 'paper', confirm: true }))
      assert.equal(res.ok, false, version)
      assert.equal(res.code, 'fullmarket_unavailable', `${version}: ${JSON.stringify(res)}`)
      assert.ok(res.reasons.some(r => pattern.test(r)), `${version}: ${JSON.stringify(res.reasons)}`)
      assert.deepEqual(h.state.calls, ['audit'], `${version}: only rejection audit`)
      assert.equal(h.state.deploy.version, MACRO_ACTIVE)
    }
  })
})

test('fullmarket activation refuses with explicit reasons when refresh.py or live.py is missing (never fake-switch)', async () => {
  await withFixture(async fx => {
    rmSync(fx.paths.refreshPy, { force: true })
    const h = makeHarness(fx)
    const res = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'paper', confirm: true }))
    assert.equal(res.ok, false)
    assert.equal(res.code, 'fullmarket_unavailable')
    assert.ok(res.reasons.some(r => /刷新脚本缺失|refresh\.py/.test(r)), JSON.stringify(res.reasons))
    assert.deepEqual(h.state.calls, ['audit'])
    assert.equal(h.state.deploy.version, MACRO_ACTIVE)
    assert.equal(h.state.loop.alive, true)
    assert.equal(h.state.session.status, 'running')
    assert.equal(h.state.audit.at(-1).phase, 'rejected')
  })
})

test('preflight: unknown model, bad target, missing stateRoot, confirm required, and no previous version for rollback', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx)
    const unknown = await activateModel(commonArgs(fx, h, { version: 'ys-macro-nope-1', target: 'paper', confirm: true }))
    assert.equal(unknown.ok, false)
    assert.equal(unknown.code, 'unknown_model')
    assert.ok(unknown.available.includes(FULLMARKET_VERSION))
    assert.deepEqual(h.state.calls, ['audit'])

    const badTarget = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'demo', confirm: true }))
    assert.equal(badTarget.code, 'bad_target')
    const badVersion = await activateModel(commonArgs(fx, h, { version: '../../x', target: 'paper', confirm: true }))
    assert.equal(badVersion.code, 'bad_version')
    const noConfirm = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'paper', confirm: false }))
    assert.equal(noConfirm.code, 'confirm_required')
    assert.equal(noConfirm.requiresConfirm, true)
    const noRoot = await activateModel({ version: FULLMARKET_VERSION, target: 'paper', confirm: true })
    assert.equal(noRoot.code, 'state_root_required')
    assert.deepEqual(h.state.calls, ['audit', 'audit', 'audit', 'audit'], 'each preflight rejection is audited, nothing mutated')

    // rollback without a previous successful activation
    const h2 = makeHarness(fx)
    const rb = await rollbackModel(commonArgs(fx, h2, { confirm: true }))
    assert.equal(rb.ok, false)
    assert.equal(rb.code, 'no_previous_version')
    assert.deepEqual(h2.state.calls, [], 'no audit/mutation for a no-op rollback')
    const rbNoConfirm = await rollbackModel(commonArgs(fx, h2, { confirm: false }))
    assert.equal(rbNoConfirm.ok, false)
    assert.equal(rbNoConfirm.code, 'no_previous_version')
  })
})

test('rollbackModel re-activates the previous version (fullmarket -> old macro), restoring its fallback config and swapping previous', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx, { config: baseConfig() })
    const first = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'paper', confirm: true }))
    assert.equal(first.ok, true, JSON.stringify(first))
    assert.equal(h.state.config.yuanxi.autoFallback, false)
    assert.equal(h.state.config.yuanxi.fallbackEngine, 'flat')
    assert.equal(h.state.config.yuanxi.engine, 'macro')

    const rb = await rollbackModel(commonArgs(fx, h, { confirm: true }))
    assert.equal(rb.ok, true, JSON.stringify(rb))
    assert.equal(rb.rollback, true)
    assert.equal(rb.rollbackOf, FULLMARKET_VERSION)
    assert.equal(rb.fromVersion, FULLMARKET_VERSION)
    assert.equal(rb.version, MACRO_ACTIVE)
    assert.equal(rb.target, 'paper')
    assert.equal(h.state.deploy.version, MACRO_ACTIVE)
    assert.equal(h.state.deploy.modelPath, `models/${MACRO_ACTIVE}.pt`)
    assert.equal(h.state.loop.kind, 'macro')
    assert.equal(h.state.loop.modelVersion, MACRO_ACTIVE)
    assert.equal(h.state.session.status, 'running')
    assert.deepEqual(h.state.config.universe, ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'])
    // old macro safety config restored from the snapshot captured before the last activation
    assert.equal(h.state.config.yuanxi.autoFallback, true)
    assert.equal(h.state.config.yuanxi.fallbackEngine, 'rules')
    assert.equal(h.state.config.yuanxi.timeframe, '12h')
    // rollback returns to the old legacy control object (mode ''), not model_primary/flat
    assert.equal(rb.controlMode, null)
    assert.equal(rb.controlModeSource, 'restored-legacy')
    assert.equal(controlModeOf(h.state.config), null, 'legacy restore clears both flat and nested control mode')
    assert.equal(h.state.config.yuanxi.control.mode, '')
    assert.equal(h.state.lastActivation.controlMode, null)
    // previous now points back to fullmarket so a second rollback rolls forward
    assert.equal(h.state.lastActivation.version, MACRO_ACTIVE)
    assert.equal(h.state.lastActivation.previousVersion, FULLMARKET_VERSION)
    assert.deepEqual(h.state.loopStarts.map(s => s.version), [FULLMARKET_VERSION, MACRO_ACTIVE])
    assert.equal(h.state.calls.filter(c => c === 'deployMacro').length, 1)
  })
})

test('rollbackModel requires confirm and can explicitly target a version/target; target live is still gated', async () => {
  await withFixture(async fx => {
    const h = makeHarness(fx, { config: baseConfig() })
    const first = await activateModel(commonArgs(fx, h, { version: FULLMARKET_VERSION, target: 'paper', confirm: true }))
    assert.equal(first.ok, true)

    const noConfirm = await rollbackModel(commonArgs(fx, h, { confirm: false }))
    assert.equal(noConfirm.ok, false)
    assert.equal(noConfirm.code, 'confirm_required')
    assert.equal(h.state.deploy.version, FULLMARKET_VERSION)

    // explicit rollback to live without armed live config -> refused by the live gate
    const toLive = await rollbackModel(commonArgs(fx, h, { confirm: true, target: 'live', flatten: true }))
    assert.equal(toLive.ok, false)
    assert.equal(toLive.code, 'live_not_ready')
    assert.equal(h.state.deploy.version, FULLMARKET_VERSION, 'refused rollback leaves the current model in place')
  })
})
