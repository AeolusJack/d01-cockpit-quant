/**
 * API wiring + module-boundary checks for model registry / activation (task-47).
 *
 * These are static/source assertions on the plugin route layer plus build
 * checks; the behaviour is covered by yuanxi-model-registry / -activation /
 * -loop / -integration tests, and the UI by yuanxi-ui.test.mjs.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = rel => readFileSync(join(root, rel), 'utf8')
const index = read('packages/d01-quant/index.js')
const activation = read('packages/d01-quant/quant/models/activation.mjs')
const catalog = read('packages/d01-quant/quant/models/catalog.mjs')
const fullmarket = read('packages/d01-quant/quant/models/fullmarket.mjs')
const loops = read('packages/d01-quant/quant/models/loops.mjs')
const registry = read('packages/d01-quant/quant/models/registry.mjs')
const cockpit = read('packages/cockpit/client.js')
const bundle = read('client.js')

function blockBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.ok(start >= 0, `missing start marker: ${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `missing end marker: ${endMarker}`)
  return source.slice(start, end)
}

test('index.js registers GET yuanxi/models + POST import/register/activate/rollback and keeps the read-only lock allowlist', () => {
  assert.ok(index.includes("from './quant/models/catalog.mjs'"))
  assert.ok(index.includes("from './quant/models/registry.mjs'"))
  assert.ok(index.includes("from './quant/models/activation.mjs'"))
  assert.ok(index.includes("from './quant/models/loops.mjs'"))
  assert.ok(index.includes("import { buildModelCatalog } from './quant/models/catalog.mjs'"))
  assert.ok(index.includes("import { activateModel, rollbackModel } from './quant/models/activation.mjs'"))
  assert.ok(index.includes("import { importModel, registerArtifact, appendModelAudit, readRegistry, saveLastActivation } from './quant/models/registry.mjs'"))
  // Read-only instances may still GET the catalog; writes still require the lock.
  const readOnly = blockBetween(index, 'const readOnlyViews = new Set([', '])')
  assert.ok(readOnly.includes("'yuanxi/models'"), 'yuanxi/models is in readOnlyViews')
  assert.ok(readOnly.includes("'yuanxi/models/detail'"), 'yuanxi/models/detail is read-only')
  assert.ok(readOnly.includes("'yuanxi/macro/status'"), 'existing macro status read-only view preserved')
  // Exact routes + methods.
  assert.match(index, /endpoint\('yuanxi\/models', async url => \{[\s\S]*?\.\.\.modelCatalogNow\(\{/)
  assert.match(index, /endpoint\('yuanxi\/models\/import', async \(_url, req\) => \{[\s\S]*?\}, 'POST'\)/)
  assert.match(index, /endpoint\('yuanxi\/models\/register', async \(_url, req\) => \{[\s\S]*?\}, 'POST'\)/)
  assert.match(index, /endpoint\('yuanxi\/models\/activate', async \(_url, req\) => \{[\s\S]*?\}, 'POST'\)/)
  assert.match(index, /endpoint\('yuanxi\/models\/rollback', async \(_url, req\) => \{[\s\S]*?\}, 'POST'\)/)
  // Existing macro deploy/live routes/imports are untouched.
  assert.ok(index.includes("endpoint('yuanxi/macro/deploy'"))
  assert.ok(index.includes("endpoint('yuanxi/macro/live/start'"))
  assert.ok(index.includes('deployMacro,'))
  assert.ok(index.includes('startLiveMacro,'))
  assert.ok(index.includes('stopLiveMacro,'))
  // task-53 routes
  for (const route of ['yuanxi/models/detail', 'yuanxi/models/hide', 'yuanxi/models/remove', 'yuanxi/models/load', 'yuanxi/models/restore', 'yuanxi/models/retrain', 'yuanxi/models/retrain/status', 'yuanxi/models/retrain/cancel', 'yuanxi/models/auto/tick']) {
    assert.ok(index.includes(`endpoint('${route}'`), `route ${route} registered`)
  }
  assert.ok(index.includes('path: `${BASE}/yuanxi/models/auto`'), 'GET+POST /yuanxi/models/auto shared raw route registered')
  assert.ok(index.includes("endpoint('yuanxi/models/hide', modelHideHandler, 'POST')"))
  assert.ok(index.includes("endpoint('yuanxi/models/load', modelLoadHandler, 'POST')"))
})

test('activate/rollback routes parse the body defensively and enforce confirm/flatten strictly', () => {
  const activateBlock = blockBetween(index, "endpoint('yuanxi/models/activate'", "endpoint('yuanxi/models/rollback'")
  assert.ok(activateBlock.includes('activateModel({'))
  assert.ok(activateBlock.includes('stateRoot: stateRoot()'), 'activation always gets the runtime state root explicitly')
  assert.ok(activateBlock.includes('deps: modelActivationDeps()'))
  assert.ok(activateBlock.includes('confirm: payload.confirm === true'), 'confirm must be boolean true')
  assert.ok(activateBlock.includes('flatten: payload.flatten === true'), 'flatten must be boolean true')
  assert.ok(activateBlock.includes('controlMode: payload.controlMode'))
  assert.ok(activateBlock.includes('version: payload.version'))
  assert.ok(activateBlock.includes('target: payload.target'))
  assert.doesNotMatch(activateBlock, /\.\.\.payload/, 'no raw client body spread into activateModel')
  const rollbackBlock = blockBetween(index, "endpoint('yuanxi/models/rollback'", 'return () => { for (const dispose of disposers) dispose() }')
  assert.ok(rollbackBlock.includes('rollbackModel({'))
  assert.ok(rollbackBlock.includes('confirm: payload.confirm === true'))
  assert.ok(rollbackBlock.includes('flatten: payload.flatten === true'))
  assert.doesNotMatch(rollbackBlock, /\.\.\.payload/, 'no raw client body spread into rollbackModel')
  // import/register routes pass the body to the controlled store (which validates everything itself).
  const importBlock = blockBetween(index, "endpoint('yuanxi/models/import'", "endpoint('yuanxi/models/register'")
  assert.ok(importBlock.includes('importModel({ stateRoot: stateRoot(), env: process.env, body: payload })'))
  assert.ok(importBlock.includes('logEvent({'), 'import writes an execution event')
  const registerBlock = blockBetween(index, "endpoint('yuanxi/models/register'", "endpoint('yuanxi/models/activate'")
  assert.ok(registerBlock.includes('registerArtifact({ stateRoot: stateRoot(), env: process.env, body: payload })'))
  assert.ok(registerBlock.includes('logEvent({'), 'register writes an execution event')
})

test('activation deps reuse existing D-01 primitives and never invent a second order/close path', () => {
  const depsBlock = blockBetween(index, 'const modelActivationDeps = () => ({', 'const modelTrainingDeps = () => ({')
  for (const needle of [
    'getConfig: () => loadConfig()',
    'saveConfig: patch => saveConfig(patch)',
    'getSession: () => getSession()',
    'stopSession(',
    'startSession(',
    'closePaper([\'all\'], reason',
    'recoverExecution()',
    'readLoop: () => readLoopState(stateRoot())',
    'stopLoop: () => stopModelLoop(',
    'startLoop: (entry, opts) => startModelLoop(',
    'deployMacro: opts => deployMacro(',
    'deployFullmarket: (entry, opts) => deployFullmarketModel(',
    'writeDeploy: deploy => writeDeployRaw(stateRoot(), deploy)',
    'restoreDeploy: previous => restoreDeployRaw(',
    'appendAudit: record => appendModelAudit(stateRoot(), record)',
    'saveLastActivation: value => saveLastActivation(stateRoot(), value)',
    'waitFor: (predicate, opts) => waitModelLoop(predicate, opts)',
  ]) {
    assert.ok(depsBlock.includes(needle), `modelActivationDeps should include ${needle}`)
  }
  // Session start mirrors POST /start essentials (capital plan, resize, venue apply, capture, event).
  assert.ok(depsBlock.includes('resetReconcile()'))
  assert.ok(depsBlock.includes('capitalPlan({ force: false })'))
  assert.ok(depsBlock.includes('canInitializeCapital(paper, plan)'))
  assert.ok(depsBlock.includes('resetPaperState(plan.equity)'))
  assert.ok(depsBlock.includes('startSession({'))
  assert.ok(depsBlock.includes('captureSession(\'start\''))
  // Flatten waits for live reduceOnly fills via pending-order replay and reports what remains.
  assert.ok(depsBlock.includes('D01_MODEL_ACTIVATION_FLATTEN_WAIT_MS'))
  assert.ok(depsBlock.includes('remaining.length === 0'))
  assert.ok(depsBlock.includes('recoverExecution()'))
})

test('models layer boundaries: catalog/activation/fullmarket are read-only at module level; writes only via registry/loops/audit', () => {
  // catalog: pure reads; never writes deploy/registry/state.
  assert.doesNotMatch(catalog, /writeJsonAtomic|appendJsonl|writeFileSync|mkdirSync|renameSync|unlinkSync|copyFileSync/)
  // activation: no direct fs writes; every write goes through injected deps (or audit via registry helper).
  assert.doesNotMatch(activation, /writeJsonAtomic|appendJsonl|writeFileSync|mkdirSync|renameSync|unlinkSync|copyFileSync/)
  assert.ok(activation.includes('state_root_required'), 'activate refuses a missing explicit stateRoot')
  assert.doesNotMatch(activation, /homedir\(/)
  // fullmarket: probe + pure deploy builder only; no default-state writes.
  assert.doesNotMatch(fullmarket, /writeJsonAtomic|appendJsonl|writeFileSync|mkdirSync|renameSync|unlinkSync|copyFileSync/)
  // loops is the only module that writes deploy/run.json (besides registry/audit + training registrations).
  assert.ok(loops.includes('writeJsonAtomic(paths.liveRun'))
  assert.ok(loops.includes('writeDeployRaw'))
  assert.ok(loops.includes("liveStopFlag"))
  assert.ok(registry.includes('appendJsonl'))
  // No model file imports the default D-01 state/config/session modules at load time
  // (stateRoot is always passed in; only the macro-train script is reused for its helpers).
  for (const [name, source] of [['catalog', catalog], ['activation', activation], ['fullmarket', fullmarket], ['loops', loops], ['registry', registry]]) {
    assert.doesNotMatch(source, /from '\.\.\/config\.js'|from '\.\.\/session\.js'|from '\.\.\/engine\.js'|from '\.\.\/paper\.js'/, `${name} must not import default-state modules`)
  }
})

test('activation enforces the safety rules in code (not only in the UI)', () => {
  // confirmation required for all targets
  assert.match(activation, /if \(!confirm\) \{[\s\S]*?return reject\('confirm_required'/)
  // live gate: liveEnabled + keys + simulated=false (via liveTradingReadiness)
  assert.ok(activation.includes('liveTradingReadiness(config, env)'))
  assert.ok(activation.includes("target === 'live' && positions.length > 0 && !flatten"))
  assert.ok(activation.includes("positions_require_flatten"))
  assert.ok(activation.includes("target === 'paper' && positions.length > 0 && currentArmedLive && !flatten"))
  assert.ok(activation.includes("live_positions_require_flatten"))
  assert.ok(activation.includes('flatten_incomplete'))
  assert.ok(activation.includes('flatten_failed'))
  // audit begin before any mutation; failure rollback + audit rollback
  assert.ok(activation.indexOf("phase: 'begin'") > 0)
  assert.ok(activation.indexOf("phase: 'begin'") < activation.indexOf('// (1) stop the running session'))
  assert.ok(activation.includes("phase: 'failed'"))
  assert.ok(activation.includes("phase: 'rollback'"))
  assert.ok(activation.includes('performRollback'))
  // no fake switch for fullmarket: independent dependency probe in addition to the catalog gate
  assert.ok(activation.includes('fullmarketCapabilities(fmRuntime)'))
  assert.ok(activation.includes("reject('fullmarket_unavailable'"))
  assert.ok(activation.includes('v3Capabilities(fmRuntime)'))
  // fullmarket never silently falls back to classic (legacy fields + task-46 control fields)
  assert.ok(activation.includes('autoFallback: isMacro ? (hasRestore ? (y.autoFallback !== undefined ? Boolean(y.autoFallback) : true) : true) : false'))
  assert.ok(activation.includes("fallbackEngine: isMacro ? (hasRestore ? (y.fallbackEngine === 'flat' ? 'flat' : 'rules') : 'rules') : 'flat'"))
  assert.ok(activation.includes("control.uncoveredPolicy = 'flat'"), 'fullmarket model-execution control modes set uncoveredPolicy=flat')
  assert.ok(activation.includes("control.modelPrimaryFallback = 'flat'"), 'fullmarket model_primary sets modelPrimaryFallback=flat')
  assert.ok(activation.includes("control.modelPrimaryFallback = 'classic'"), 'old 4-coin macro direct activation keeps classic fallback')
  // switching fullmarket -> old macro must strip stale fullmarket deploy fields
  assert.ok(activation.includes('sanitizeMacroDeploy'))
  assert.ok(activation.includes('FULLMARKET_DEPLOY_KEYS'))
  assert.ok(activation.includes("delete out[key]"))
  // rollback restores the pre-activation control object/mode (legacy or previous model)
  assert.ok(activation.includes("controlModeSource = 'restored-legacy'"))
  assert.ok(activation.includes("controlModeSource = 'restored'"))
  assert.ok(activation.includes('restoreConfigPatch'))
})

test('UI source: model access section, confirm dialog, live risk/flatten, rollback and bilingual keys exist', () => {
  const has = (needle, message) => assert.ok(cockpit.includes(needle), message ?? `cockpit client missing ${needle}`)
  has("'cockpit.yuanxi.access.title': '模型与接入'", 'zh title')
  has("'cockpit.yuanxi.access.title': 'Models & activation'", 'en title')
  has("'cockpit.yuanxi.access.useLive': '用于实盘'", 'zh live button')
  has("'cockpit.yuanxi.access.useLive': 'Use for live'", 'en live button')
  has("'cockpit.yuanxi.access.usePaper': '用于模拟盘'", 'zh paper button')
  has("'cockpit.yuanxi.access.usePaper': 'Use for paper'", 'en paper button')
  has("data-model-use': version", 'row button data attribute')
  has("data-model-target': 'live'", 'live button target attribute')
  has("data-model-target': 'paper'", 'paper button target attribute')
  has("data-model-confirm-submit", 'confirm submit data attribute')
  has("data-model-confirm-flatten", 'flatten checkbox data attribute')
  has("data-model-confirm-mode", 'control mode select data attribute')
  has("data-model-rollback", 'rollback button data attribute')
  has("data-model-risk", 'live risk block data attribute')
  has("data-model-current", 'current activation strip')
  has("data-model-training", 'training section')
  has("data-model-list", 'model list')
  has("'cockpit.yuanxi.access.confirm.liveRisk'", 'live risk copy')
  has("'cockpit.yuanxi.access.confirm.stepFlatten'", 'flatten step copy')
  has("'cockpit.yuanxi.access.confirm.stepStop'", 'stop-session/loop step copy')
  has("'cockpit.yuanxi.access.confirm.stepRollback'", 'failure rollback step copy')
  // The dialog must show what will happen: stopping the session/loop, flatten, universe,
  // control mode, deploy/config and the failure rollback.
  for (const key of ['stepStop', 'stepFlatten', 'stepKeep', 'stepDeploy', 'stepConfig', 'stepLoop', 'stepSession', 'stepRollback']) {
    assert.ok(cockpit.includes(`cockpit.yuanxi.access.confirm.${key}`), `confirm dialog step ${key}`)
  }
  // Endpoint wiring in the UI.
  assert.ok(cockpit.includes('`${QUANT_API}/yuanxi/models`'))
  assert.ok(cockpit.includes('`${QUANT_API}/yuanxi/models/${suffix}`'))
  assert.ok(cockpit.includes("const suffix = c.action === 'rollback' ? 'rollback' : 'activate'"))
  assert.ok(cockpit.includes('const body = { version: c.version, target: c.target, confirm: true, flatten: c.flatten === true }'))
  assert.ok(cockpit.includes("if (c.action !== 'rollback' || c.controlModeTouched === true) body.controlMode = c.controlMode"), 'rollback omits controlMode unless the operator changed it (server restores the previous mode)')
  // Legacy macro deploy/rollback buttons kept in the old model card.
  assert.ok(cockpit.includes("t('cockpit.yuanxi.macro.models.deployBtn')"), 'legacy deploy button preserved')
  // The generated bundle carries the new UI and is up to date.
  assert.ok(bundle.includes('模型与接入') && bundle.includes('data-model-access'))
  assert.ok(bundle.includes('data-model-confirm-submit'))
  const build = spawnSync(process.execPath, [join(root, 'scripts', 'bundle-client.mjs'), '--check'], { cwd: root, encoding: 'utf8' })
  assert.equal(build.status, 0, `bundle --check failed:\n${build.stdout}\n${build.stderr}`)
})

test('docs/MODEL-ACTIVATION.md exists and documents the contract, safety rules, supported models, limits and switch steps', () => {
  const file = join(root, 'docs', 'MODEL-ACTIVATION.md')
  assert.ok(existsSync(file), 'docs/MODEL-ACTIVATION.md missing')
  const doc = readFileSync(file, 'utf8')
  for (const needle of [
    'GET /d01/api/yuanxi/models', 'POST /d01/api/yuanxi/models/import', 'POST /d01/api/yuanxi/models/register',
    'POST /d01/api/yuanxi/models/activate', 'POST /d01/api/yuanxi/models/rollback',
    '用于实盘', '用于模拟盘', 'flatten', 'confirm', 'liveEnabled', 'simulated', 'controlMode',
    'fullmarket', 'v3', 'refresh.py', 'live_v3.py', 'rollback', 'audit', 'D01_STATE_DIR',
    'model_primary', '旧 4 币', '限制',
  ]) {
    assert.ok(doc.includes(needle), `doc should mention ${needle}`)
  }
})

test('all new model modules and the generated bundle parse cleanly', () => {
  const files = [
    'packages/d01-quant/quant/models/util.mjs', 'packages/d01-quant/quant/models/contracts.mjs',
    'packages/d01-quant/quant/models/fullmarket.mjs', 'packages/d01-quant/quant/models/loops.mjs',
    'packages/d01-quant/quant/models/catalog.mjs', 'packages/d01-quant/quant/models/registry.mjs',
    'packages/d01-quant/quant/models/activation.mjs', 'packages/d01-quant/index.js',
    'packages/cockpit/client.js', 'client.js', 'tests/model-fixtures.mjs',
  ]
  for (const rel of files) {
    const r = spawnSync(process.execPath, ['--check', join(root, rel)], { cwd: root, encoding: 'utf8' })
    assert.equal(r.status, 0, `node --check ${rel} failed:\n${r.stderr}`)
  }
})
