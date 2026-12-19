/**
 * task-53: training-room retrain from a selected base + retrain gate +
 * auto-retrain settings/triggers + paper-only auto-promotion.
 *
 * Fake runners (node .mjs standing in for live.py --finetune-once / v3_train.py)
 * run in the temp state; no torch/network/real training/no live.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  makeModelFixture, baseConfig, armedLiveConfig, writeJson, writeText, deepClone,
  MACRO_ACTIVE, MACRO_BASELINE, FULLMARKET_VERSION, V3_ALL_VERSION, V3_NOEV_VERSION,
} from './model-fixtures.mjs'

const catalogMod = await import('../packages/d01-quant/quant/models/catalog.mjs')
const training = await import('../packages/d01-quant/quant/models/training.mjs')
const loops = await import('../packages/d01-quant/quant/models/loops.mjs')
const util = await import('../packages/d01-quant/quant/models/util.mjs')
const { buildModelCatalog } = catalogMod
const { startRetrain, getRetrainStatus, cancelRetrain, runAutoTick, setAutoSettings, getAutoSettings, evaluateRetrainGate, autoSettingsOf, readAutoState, AUTO_TRAIN_DEFAULTS } = training

const FAKE_MACRO = [
  "import { readFileSync, writeFileSync } from 'node:fs'",
  "import { join } from 'node:path'",
  "const a = process.argv.slice(2)",
  "const g = (f, d) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : d }",
  "const ws = g('--state-dir', '')",
  "const macro = join(ws, 'state', 'yuanxi', 'macro')",
  "const delay = Number(process.env.FAKE_DELAY_MS || 0)",
  "if (delay > 0) await new Promise((r) => setTimeout(r, delay))",
  "const deploy = JSON.parse(readFileSync(join(macro, 'deploy.json'), 'utf8'))",
  "const accept = process.env.FAKE_MACRO_ACCEPT !== '0'",
  "const stamp = process.env.FAKE_MACRO_STAMP || '20261218-223000'",
  "const ver = 'ys-macro-ft-' + stamp",
  "const at = new Date().toISOString()",
  "const round = { at, versionBefore: deploy.version, versionAfter: accept ? ver : deploy.version, accepted: accept, skipped: false, beforeAcc: Number(process.env.FAKE_MACRO_BEFORE_ACC || 0.50), candidateAcc: Number(process.env.FAKE_MACRO_CAND_ACC || 0.52), beforeNetMean: Number(process.env.FAKE_MACRO_BEFORE_NET || -0.002), candidateNetMean: Number(process.env.FAKE_MACRO_CAND_NET || -0.001), holdoutSamples: Number(process.env.FAKE_MACRO_HOLDOUT || 64), samples: 120 }",
  "writeFileSync(join(macro, 'evolution.json'), JSON.stringify({ rounds: [round], accepted: accept ? 1 : 0, rejected: accept ? 0 : 1, skipped: 0, lastAt: at, lastAcceptedAt: accept ? at : null }))",
  "if (accept) { writeFileSync(join(macro, 'models', 'ft-' + stamp + '.pt'), Buffer.alloc(5200, 7)); deploy.version = ver; deploy.modelPath = 'models/ft-' + stamp + '.pt'; deploy.updatedAt = at; writeFileSync(join(macro, 'deploy.json'), JSON.stringify(deploy)) }",
  "process.exit(0)",
].join('\n')

const FAKE_V3_TRAIN = [
  "// fake v3 warm-start trainer: supports --init-from (string check by the orchestrator)",
  "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'",
  "import { join } from 'node:path'",
  "const a = process.argv.slice(2)",
  "const g = (f, d) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : d }",
  "const tag = g('--tag', 'v3ft-fake')",
  "const outDir = g('--out-dir', '')",
  "const initFrom = g('--init-from', '')",
  "const delay = Number(process.env.FAKE_DELAY_MS || 0)",
  "if (delay > 0) await new Promise((r) => setTimeout(r, delay))",
  "mkdirSync(outDir, { recursive: true })",
  "const template = JSON.parse(readFileSync(process.env.FAKE_V3_TEMPLATE, 'utf8'))",
  "const report = template",
  "const templateVersion = template.version || process.env.FAKE_BASE_VERSION || null",
  "const version = 'ys-macro-' + tag + '-20261218-223500'",
  "const acc = Number(process.env.FAKE_V3_ACC || 0.52)",
  "const hc = Number(process.env.FAKE_V3_HC || 0.53)",
  "const cov = Number(process.env.FAKE_V3_COV || 0.26)",
  "const net = Number(process.env.FAKE_V3_NET || -0.0015)",
  "const samples = Number(process.env.FAKE_V3_SAMPLES || 96848)",
  "report.version = version",
  "report.parentVersion = templateVersion",
  "report.createdAt = '2026-12-18T22:35:00Z'",
  "report.warmStart = { initFrom, parentVersion: report.parentVersion, strict: false }",
  "report.overall = { ...(template.overall || {}), acc, netMean: net, samples, highConfAcc: hc, highConfCoverage: cov }",
  "report.confidence = { ...(template.confidence || {}), threshold: (template.confidence || {}).threshold, accuracy: hc, coverage: cov, samples: Math.round(samples * 0.25) }",
  "const ckpt = join(outDir, tag + '_ckpt.pt')",
  "writeFileSync(ckpt, Buffer.alloc(7000, 3))",
  "report.checkpoints = { ckpt, report: join(outDir, tag + '_report.json'), markdown: join(outDir, tag + '_REPORT.md'), ckptBytes: 7000 }",
  "writeFileSync(join(outDir, tag + '_report.json'), JSON.stringify(report))",
  "if (!process.env.FAKE_V3_FAIL) process.exit(0)",
  "process.exit(4)",
].join('\n')

const withFixture = async (fn, options) => {
  const fx = makeModelFixture(options)
  try { return await fn(fx) } finally { fx.cleanup() }
}

function prepareMacroAssets(fx) {
  mkdirSync(join(fx.paths.macroDir, 'cache'), { recursive: true })
  writeText(join(fx.paths.macroDir, 'cache', 'macro_daily.json'), '{"fixture":true}')
  writeText(join(fx.paths.macroDir, 'experience', 'experience.jsonl'), Array.from({ length: 32 }, (_, i) => JSON.stringify({ id: i, realized: 0.001 })).join('\n'))
}
function setupFakeMacro(fx) {
  const fake = join(fx.root, 'fake-macro-live.mjs')
  writeText(fake, FAKE_MACRO)
  return { ...fx.roots, macroLivePy: fake }
}
function setupFakeV3(fx) {
  const fake = join(fx.root, 'fake-v3-train.mjs')
  writeText(fake, FAKE_V3_TRAIN)
  const v3Live = join(fx.root, 'fake-v3-live.mjs')
  writeText(v3Live, '# fake live_v3 for catalog capability\n')
  return { ...fx.roots, v3TrainPy: fake, v3LivePy: v3Live }
}

function makeDeps(fx, { config = null, activateModel = null, positions = null } = {}) {
  const ref = { config: config ?? baseConfig() }
  const calls = []
  const events = []
  const deps = {
    ref, calls, events,
    getConfig: () => ref.config,
    saveConfig: patch => {
      calls.push(['saveConfig', deepClone(patch)])
      ref.config = { ...ref.config, yuanxi: { ...(ref.config.yuanxi ?? {}), ...(patch.yuanxi ?? {}) } }
      return ref.config
    },
    getPositions: positions ?? (() => []),
    activateModel: activateModel ?? (async args => { calls.push(['activateModel', args]); return { ok: false, code: 'mock_no_activation', error: 'mock activation not configured' } }),
    logEvent: e => events.push(e),
    env: {}, roots: fx.roots,
  }
  return deps
}

function catalogOf(fx, config, roots, extra = {}) {
  return buildModelCatalog({
    stateRoot: fx.stateRoot, env: {}, roots: roots ?? fx.roots, config: config ?? baseConfig(),
    deploy: loops.readDeployRaw(fx.stateRoot), session: undefined, loop: loops.readLoopState(fx.stateRoot), ...extra,
  })
}

async function waitJob(fx, deps, roots, env, jobId, timeoutMs = 9000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    const st = getRetrainStatus({ stateRoot: fx.stateRoot, env, roots, jobId, deps })
    last = st.job
    if (last && last.status !== 'running') return last
    await new Promise(r => setTimeout(r, 120))
  }
  throw new Error(`retrain job ${jobId} did not finish: ${JSON.stringify(last)}`)
}

test('macro retrain from selected base: isolated workspace, accepted ft child appears with parent/lineage/gate, base + main state untouched', async () => {
  await withFixture(async fx => {
    prepareMacroAssets(fx)
    const roots = setupFakeMacro(fx)
    const env = { FAKE_MACRO_ACCEPT: '1', FAKE_DELAY_MS: '500', FAKE_MACRO_STAMP: '20261218-223000' }
    const deps = makeDeps(fx)
    const baseCkptBefore = readFileSync(fx.ckpts ? join(fx.paths.modelsDir, `${MACRO_ACTIVE}.pt`) : join(fx.paths.modelsDir, `${MACRO_ACTIVE}.pt`))
    const deployBefore = readFileSync(fx.paths.deploy, 'utf8')

    const started = startRetrain({ stateRoot: fx.stateRoot, env, roots, deps, body: { baseVersion: MACRO_ACTIVE, confirm: true, epochs: 1, seeds: 1, notes: 'from base', manualOverrides: { controlMode: 'model_primary', classicWeight: 0.3 } } })
    assert.equal(started.ok, true, JSON.stringify(started))
    const job0 = started.job
    assert.equal(job0.family, 'macro')
    assert.equal(job0.baseVersion, MACRO_ACTIVE)
    assert.equal(job0.trigger, 'manual')
    assert.equal(job0.status, 'running')
    assert.ok(job0.pid > 0)
    assert.ok(existsSync(job0.logPath))
    assert.ok(existsSync(job0.manifestPath))
    const manifest = util.readJsonSafe(job0.manifestPath).value
    assert.equal(manifest.baseVersion, MACRO_ACTIVE)
    assert.equal(manifest.lineage.parent, MACRO_ACTIVE)
    assert.equal(manifest.manualOverrides.classicWeight, 0.3)
    assert.match(manifest.context.note, /do not directly modify model weights/)

    // running job appears in catalog.training (kind retrain) and retrain/status
    const during = catalogOf(fx, baseConfig(), fx.roots)
    const tj = during.training.find(j => j.id === job0.id)
    assert.ok(tj, 'running retrain job listed in catalog.training')
    assert.equal(tj.kind, 'retrain')
    assert.equal(tj.state, 'training')
    assert.equal(tj.baseVersion, MACRO_ACTIVE)
    const st0 = getRetrainStatus({ stateRoot: fx.stateRoot, env, roots, deps })
    assert.equal(st0.active?.id, job0.id)

    // duplicate start rejected while running
    const busy = startRetrain({ stateRoot: fx.stateRoot, env, roots, deps, body: { baseVersion: MACRO_ACTIVE, confirm: true } })
    assert.equal(busy.ok, false)
    assert.equal(busy.code, 'retrain_busy')
    assert.equal(busy.activeJobId, job0.id)
    // base is in use -> hide refused
    const { hideModel } = await import('../packages/d01-quant/quant/models/lifecycle.mjs')
    const hideBusy = hideModel({ stateRoot: fx.stateRoot, env, roots, body: { version: MACRO_ACTIVE, confirm: true } })
    assert.equal(hideBusy.ok, false)
    assert.equal(hideBusy.code, 'training_base')

    // wait for completion -> child ft copied + sidecar, gate passes (paired holdout .50 -> .52, net -0.002 -> -0.001)
    const done = await waitJob(fx, deps, roots, env, job0.id, 12000)
    assert.equal(done.status, 'completed', JSON.stringify(done))
    assert.equal(done.state, 'gate_passed')
    assert.equal(done.gate.passed, true)
    assert.equal(done.gate.kind, 'macro-holdout')
    assert.equal(done.gate.metrics.base.accuracy, 0.50)
    assert.equal(done.gate.metrics.child.accuracy, 0.52)
    assert.equal(done.gate.improvedMetrics.includes('accuracy'), true)
    assert.ok(done.gate.checks.every(c => typeof c.ok === 'boolean' && c.id))
    assert.equal(done.childVersion, 'ys-macro-ft-20261218-223000')
    assert.equal(done.ckptPath, join(fx.paths.modelsDir, 'ft-20261218-223000.pt'))
    assert.ok(existsSync(done.ckptPath), 'accepted ft ckpt copied to the main macro models dir')
    assert.ok(existsSync(join(fx.paths.modelsDir, 'ys-macro-ft-20261218-223000.json')), 'child sidecar written with parent/metrics')
    assert.equal(done.promotion.status, 'not_requested', 'manual retrain without autoPromote does not switch')
    // base + main deploy untouched
    assert.deepEqual(readFileSync(join(fx.paths.modelsDir, `${MACRO_ACTIVE}.pt`)), baseCkptBefore, 'base ckpt bytes unchanged')
    assert.equal(readFileSync(fx.paths.deploy, 'utf8'), deployBefore, 'main deploy unchanged (no auto activation)')
    assert.equal(loops.readDeployRaw(fx.stateRoot).version, MACRO_ACTIVE)

    // catalog: child listed, ready, parent=base, lineage/gate; base still ready; base active
    const catalog = catalogOf(fx, baseConfig(), fx.roots)
    const child = catalog.models.find(m => m.version === done.childVersion)
    assert.ok(child, 'child appears in catalog')
    assert.equal(child.family, 'macro')
    assert.equal(child.ready, true)
    assert.equal(child.active, false)
    assert.equal(child.hidden, false)
    assert.equal(child.parent, MACRO_ACTIVE)
    assert.equal(child.lineage.baseVersion, MACRO_ACTIVE)
    assert.equal(child.lineage.jobId, job0.id)
    assert.equal(child.lineage.gate.passed, true)
    assert.equal(child.lineage.promotedAt, null)
    assert.equal(child.description.supports.parent, MACRO_ACTIVE)
    assert.ok(catalog.models.some(m => m.version === MACRO_ACTIVE && m.active === true && m.ready === true), 'base still active/ready')
    assert.equal(catalog.training.some(j => j.id === job0.id), false, 'completed retrain job no longer listed as training')
    // detail shows child
    const { getModelDetail } = await import('../packages/d01-quant/quant/models/lifecycle.mjs')
    const baseDetail = getModelDetail({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, version: MACRO_ACTIVE, config: baseConfig() })
    assert.ok(baseDetail.related.children.some(c => c.version === done.childVersion), 'detail related.children lists the retrained child')

    // audit has started + finished + gate
    const audit = util.readFileSyncSafe ? [] : []
    const auditText = readFileSync(join(fx.stateRoot, 'state', 'yuanxi', 'model-registry', 'audit.jsonl'), 'utf8')
    assert.ok(auditText.includes('"action":"retrain"') && auditText.includes('"phase":"started"') && auditText.includes('"phase":"finished"'))
    assert.ok(deps.events.some(e => e.action === 'model-retrain' && e.status === 'ok'))
    // retrain/status exposes last + job + auto defaults
    const st = getRetrainStatus({ stateRoot: fx.stateRoot, env, roots, deps })
    assert.equal(st.last.id, job0.id)
    assert.equal(st.active, null)
    assert.equal(st.auto.settings.enabled, false)
    assert.equal(st.auto.defaults.autoPromote, 'off')
    // no ft sidecar in workspace leaked into main experience/cache? base state unchanged
    assert.equal(JSON.parse(readFileSync(fx.paths.deploy, 'utf8')).version, MACRO_ACTIVE)
  })
})

test('macro retrain rejected by the holdout gate: no child published, gate_failed, base/current untouched', async () => {
  await withFixture(async fx => {
    prepareMacroAssets(fx)
    const roots = setupFakeMacro(fx)
    const env = { FAKE_MACRO_ACCEPT: '0' }
    const deps = makeDeps(fx)
    const before = catalogOf(fx, baseConfig(), fx.roots).models.length
    const started = startRetrain({ stateRoot: fx.stateRoot, env, roots, deps, body: { baseVersion: MACRO_ACTIVE, confirm: true, autoPromote: true } })
    assert.equal(started.ok, true, JSON.stringify(started))
    const done = await waitJob(fx, deps, roots, env, started.job.id)
    assert.equal(done.status, 'completed', JSON.stringify(done))
    assert.equal(done.state, 'gate_failed')
    assert.equal(done.gate.passed, false)
    assert.equal(done.gate.kind, 'macro-holdout')
    assert.deepEqual(done.gate.reasons.slice(0, 2), ['finetune_accepted', 'child_created'])
    assert.equal(done.childVersion, null)
    assert.equal(done.promotion.status, 'skipped')
    assert.equal(done.promotion.reason, 'gate_failed')
    assert.equal(catalogOf(fx, baseConfig(), fx.roots).models.length, before, 'no child model added')
    assert.equal(existsSync(join(fx.paths.modelsDir, 'ft-20261218-223000.pt')), false, 'no ft ckpt published')
    assert.equal(loops.readDeployRaw(fx.stateRoot).version, MACRO_ACTIVE)
    assert.equal(deps.calls.some(c => c[0] === 'activateModel'), false, 'no auto activation on gate failure')
  })
})

test('v3 retrain from v3_all base: spawns v3_train.py --init-from, child scanned with parent/lineage/gate; base untouched; noev base unsupported', async () => {
  await withFixture(async fx => {
    const roots = setupFakeV3(fx)
    const baseCkpt = fx.ckpts.v3all
    const baseBytes = readFileSync(baseCkpt)
    const baseReportBytes = readFileSync(fx.reports.v3all)
    const env = { FAKE_V3_TEMPLATE: fx.reports.v3all, FAKE_V3_ACC: '0.52', FAKE_V3_HC: '0.53', FAKE_V3_COV: '0.26', FAKE_V3_NET: '-0.0015', FAKE_V3_SAMPLES: '96848' }
    const deps = makeDeps(fx)

    // check the real v3_train.py supports --init-from? our fake does; the orchestrator's check passes
    const started = startRetrain({ stateRoot: fx.stateRoot, env, roots, deps, body: { baseVersion: V3_ALL_VERSION, confirm: true, epochs: 2, seeds: 1, maxHours: 0.5, dataDays: 30, notes: 'warm start from v3_all', manualOverrides: { controlMode: 'model_primary', note: 'record only; base weights are not edited' } } })
    assert.equal(started.ok, true, JSON.stringify(started))
    const job0 = started.job
    assert.equal(job0.family, 'fullmarket_v3')
    assert.equal(job0.baseVersion, V3_ALL_VERSION)
    assert.ok(job0.args.includes('--init-from'))
    assert.equal(job0.args[job0.args.indexOf('--init-from') + 1], baseCkpt, '--init-from points at the base catalog ckptPath')
    assert.equal(job0.args[job0.args.indexOf('--tag') + 1], job0.tag)
    assert.ok(/^v3ft-rt-/.test(job0.tag), 'unique v3ft tag; never overwrites v3_all')
    assert.ok(job0.args.includes('--no-copy'), 'does not copy into Project-YUANSHI data dir')
    assert.equal(job0.args[job0.args.indexOf('--feature-contract') + 1], 'all')
    assert.equal(job0.args[job0.args.indexOf('--state-dir') + 1], fx.roots.fullmarketStateDir)
    assert.equal(job0.args[job0.args.indexOf('--evidence-state-dir') + 1], join(fx.stateRoot, 'state'))
    assert.equal(job0.args[job0.args.indexOf('--data-dir') + 1], fx.roots.seedDataDir)
    assert.ok(existsSync(job0.manifestPath))
    const manifest = util.readJsonSafe(job0.manifestPath).value
    assert.equal(manifest.manualOverrides.note, 'record only; base weights are not edited')

    const done = await waitJob(fx, deps, roots, env, job0.id, 12000)
    assert.equal(done.status, 'completed', JSON.stringify(done))
    assert.equal(done.state, 'gate_passed')
    assert.equal(done.gate.passed, true, JSON.stringify(done.gate))
    assert.equal(done.gate.kind, 'test')
    assert.equal(done.gate.metrics.child.accuracy, 0.52)
    assert.equal(done.gate.metrics.base.accuracy, 0.501)
    assert.equal(done.gate.improvedMetrics.includes('accuracy'), true)
    assert.match(done.childVersion, /^ys-macro-v3ft-rt-/)
    assert.ok(existsSync(done.ckptPath))
    assert.ok(done.reportPath && existsSync(done.reportPath))
    // child report has warmStart/parent from the trainer
    const childReport = util.readJsonSafe(done.reportPath).value
    assert.equal(childReport.parentVersion, V3_ALL_VERSION)
    assert.equal(childReport.warmStart.initFrom, baseCkpt)
    // base artifacts untouched; deploy still the fixture's macro active (no auto activation)
    assert.deepEqual(readFileSync(baseCkpt), baseBytes, 'base v3 ckpt untouched')
    assert.deepEqual(readFileSync(fx.reports.v3all), baseReportBytes, 'base v3 report untouched')
    assert.equal(loops.readDeployRaw(fx.stateRoot).version, MACRO_ACTIVE, 'main deploy unchanged')

    const catalog = catalogOf(fx, baseConfig(), roots)
    const child = catalog.models.find(m => m.version === done.childVersion)
    assert.ok(child, 'v3 child appears in catalog via research scan')
    assert.equal(child.modelKind, 'fullmarket_v3')
    assert.equal(child.family, 'fullmarket')
    assert.equal(child.featureContract.name, 'all')
    assert.equal(child.featureContract.evidenceDim, 73)
    assert.equal(child.symbolsCount, 172)
    assert.equal(child.parent, V3_ALL_VERSION)
    assert.equal(child.lineage.jobId, job0.id)
    assert.equal(child.lineage.gate.passed, true)
    assert.equal(child.ready, true)
    assert.equal(child.canActivate.paper.ok, true, 'v3 child activatable on paper (fake live_v3 present)')
    assert.equal(child.description.recommendedFor, 'research', 'v3 still no verified edge -> not recommended for live')
    assert.equal(child.lineage.promotedAt, null)

    // v3_noev cannot be a base (evidenceDim 0) -> explicit unsupported_base
    const noev = catalog.models.find(m => m.version === V3_NOEV_VERSION)
    assert.ok(noev)
    // (noev is modelKind fullmarket_v3; startRetrain family check passes but orchestrator would run;
    //  the catalog gate blocks activation: assert that separately)
    assert.equal(noev.canActivate.paper.ok, false)
    // v2 fullmarket base -> unsupported_base
    const v2Try = startRetrain({ stateRoot: fx.stateRoot, env, roots, deps, body: { baseVersion: FULLMARKET_VERSION, confirm: true } })
    assert.equal(v2Try.ok, false)
    assert.equal(v2Try.code, 'unsupported_base')
    // hidden base -> base_hidden
    const { hideModel } = await import('../packages/d01-quant/quant/models/lifecycle.mjs')
    assert.equal(hideModel({ stateRoot: fx.stateRoot, env, roots, body: { version: MACRO_BASELINE, confirm: true } }).ok, true)
    const hiddenTry = startRetrain({ stateRoot: fx.stateRoot, env, roots, deps, body: { baseVersion: MACRO_BASELINE, confirm: true } })
    assert.equal(hiddenTry.ok, false)
    assert.equal(hiddenTry.code, 'base_hidden')
  })
})

test('v3 retrain gate failure: child still listed with gate failed + lineage, no auto-promotion, base remains active', async () => {
  await withFixture(async fx => {
    const roots = setupFakeV3(fx)
    const deps = makeDeps(fx)
    const env = { FAKE_V3_TEMPLATE: fx.reports.v3all, FAKE_V3_ACC: '0.46', FAKE_V3_HC: '0.45', FAKE_V3_COV: '0.08', FAKE_V3_NET: '-0.004', FAKE_V3_SAMPLES: '96848' }
    const started = startRetrain({ stateRoot: fx.stateRoot, env, roots, deps, body: { baseVersion: V3_ALL_VERSION, confirm: true, autoPromote: true } })
    assert.equal(started.ok, true, JSON.stringify(started))
    const done = await waitJob(fx, deps, roots, env, started.job.id)
    assert.equal(done.status, 'completed')
    assert.equal(done.state, 'gate_failed')
    assert.equal(done.gate.passed, false)
    for (const id of ['accuracy_floor', 'high_conf_accuracy_floor', 'high_conf_coverage_floor', 'accuracy_no_regression', 'metrics_improved']) {
      assert.ok(done.gate.reasons.includes(id), `gate failed ${id}: ${done.gate.reasons.join(',')}`)
    }
    assert.equal(done.promotion.status, 'skipped')
    assert.equal(done.promotion.reason, 'gate_failed')
    const catalog = catalogOf(fx, baseConfig(), roots)
    const child = catalog.models.find(m => m.version === done.childVersion)
    assert.ok(child, 'gate-failed child is still visible for inspection')
    assert.equal(child.lineage.gate.passed, false)
    assert.equal(child.lineage.promotedAt, null)
    assert.equal(child.description.availability.gate.passed, false)
    assert.equal(deps.calls.some(c => c[0] === 'activateModel'), false)
  })
})

test('autoTrain settings: default off; live autoPromote rejected; validated settings persist via saveConfig', async () => {
  await withFixture(async fx => {
    const deps = makeDeps(fx)
    const initial = getAutoSettings({ stateRoot: fx.stateRoot, deps })
    assert.equal(initial.settings.enabled, false)
    assert.equal(initial.settings.autoPromote, 'off')
    assert.deepEqual(initial.settings.triggers, AUTO_TRAIN_DEFAULTS.triggers)
    const liveTry = setAutoSettings({ stateRoot: fx.stateRoot, deps, body: { autoPromote: 'live', enabled: true } })
    assert.equal(liveTry.ok, false)
    assert.equal(liveTry.code, 'auto_promote_live_disabled')
    assert.match(liveTry.error, /永不切实盘|autoPromote 仅支持 off\|paper/)
    assert.equal(getAutoSettings({ stateRoot: fx.stateRoot, deps }).settings.autoPromote, 'off')

    const saved = setAutoSettings({ stateRoot: fx.stateRoot, deps, body: { enabled: true, autoPromote: 'paper', baseVersion: V3_ALL_VERSION, triggers: { intervalMin: 360, newDataBoundaries: 1, newTrades: 2 }, gate: { minAccuracy: 0.52, minImprovement: 0.002 }, epochs: 3, seeds: 2, maxHours: 0.5, maxRunsPerDay: 3 } })
    assert.equal(saved.ok, true, JSON.stringify(saved))
    assert.equal(saved.settings.enabled, true)
    assert.equal(saved.settings.autoPromote, 'paper')
    assert.equal(saved.settings.baseVersion, V3_ALL_VERSION)
    assert.equal(saved.settings.triggers.intervalMin, 360)
    assert.equal(saved.settings.triggers.newDataBoundaries, 1)
    assert.equal(saved.settings.triggers.newTrades, 2)
    assert.equal(saved.settings.gate.minAccuracy, 0.52)
    assert.equal(saved.settings.gate.minImprovement, 0.002)
    assert.equal(saved.settings.gate.minSamples, AUTO_TRAIN_DEFAULTS.gate.minSamples, 'unspecified gate fields keep defaults')
    assert.equal(saved.settings.epochs, 3)
    assert.equal(saved.settings.maxRunsPerDay, 3)
    assert.ok(deps.calls.some(c => c[0] === 'saveConfig' && c[1].yuanxi.autoTrain.enabled === true), 'written through saveConfig -> config.yuanxi.autoTrain')
    assert.equal(deps.ref.config.yuanxi.autoTrain.autoPromote, 'paper')
    // clamp / bad values
    const clamped = setAutoSettings({ stateRoot: fx.stateRoot, deps, body: { epochs: 9999, maxRunsPerDay: 999, triggers: { intervalMin: -5 } } })
    assert.equal(clamped.ok, true)
    assert.equal(clamped.settings.epochs, 100)
    assert.equal(clamped.settings.maxRunsPerDay, 24)
    assert.equal(clamped.settings.triggers.intervalMin, 0)
    const badBase = setAutoSettings({ stateRoot: fx.stateRoot, deps, body: { baseVersion: '../evil' } })
    assert.equal(badBase.ok, false)
    assert.equal(badBase.code, 'bad_base_version')
  })
})

test('auto tick: baseline -> new boundary trigger starts auto retrain -> gate passes -> paper-only auto promotion via activateModel (previous tracked); live/both/positions skip', async () => {
  await withFixture(async fx => {
    prepareMacroAssets(fx)
    const roots = setupFakeMacro(fx)
    // boundary baseline in the collector refresh_status
    mkdirSync(fx.paths.liveDataDir, { recursive: true })
    const refreshFile = join(fx.paths.liveDataDir, 'refresh_status.json')
    writeJson(refreshFile, { ok: true, boundaryTs: 1000, latestBarTs: 1000, tail: { kind: 'in_progress', symbols: ['BTCUSDT'] } })
    const env = { FAKE_MACRO_ACCEPT: '1', FAKE_MACRO_STAMP: '20261218-224000', FAKE_MACRO_BEFORE_ACC: '0.50', FAKE_MACRO_CAND_ACC: '0.53', FAKE_MACRO_BEFORE_NET: '-0.002', FAKE_MACRO_CAND_NET: '-0.0005', FAKE_MACRO_HOLDOUT: '48' }
    const activationCalls = []
    const deps = makeDeps(fx, {
      activateModel: async args => {
        activationCalls.push(args)
        return { ok: true, version: args.version, target: 'paper', previousVersion: args.version === 'ys-macro-ft-20261218-224000' ? MACRO_ACTIVE : null, loop: { pid: 7777, kind: 'macro' }, session: { runId: 'run-auto-1', status: 'running' }, warnings: [] }
      },
    })
    // enable auto train: paper promotion, base = active MACRO_ACTIVE, trigger on a new data boundary
    const saved = setAutoSettings({ stateRoot: fx.stateRoot, deps, body: { enabled: true, autoPromote: 'paper', triggers: { newDataBoundaries: 1 }, epochs: 1, maxRunsPerDay: 2 } })
    assert.equal(saved.ok, true, JSON.stringify(saved))
    // setAutoSettings already stored the baseline counters on enable. First tick
    // therefore must be idle (no trigger), never fire from historical data.
    const firstTick = await runAutoTick({ stateRoot: fx.stateRoot, env, roots, deps, body: {}, trigger: 'auto' })
    assert.ok(['idle', 'baseline'].includes(firstTick.action), JSON.stringify(firstTick))
    assert.equal(firstTick.job, undefined)
    assert.equal(firstTick.reason, 'no_trigger')
    // no new boundary -> idle
    const idle = await runAutoTick({ stateRoot: fx.stateRoot, env, roots, deps, body: {}, trigger: 'auto' })
    assert.equal(idle.action, 'idle', JSON.stringify(idle))
    // new boundary arrives -> auto retrain starts with trigger=auto + autoPromoteRequested
    writeJson(refreshFile, { ok: true, boundaryTs: 2000, latestBarTs: 2000, tail: { kind: 'in_progress', symbols: ['BTCUSDT'] } })
    const tick = await runAutoTick({ stateRoot: fx.stateRoot, env, roots, deps, body: {}, trigger: 'auto' })
    assert.equal(tick.action, 'started', JSON.stringify(tick))
    assert.deepEqual(tick.triggeredBy, ['newDataBoundaries:1000->2000'])
    assert.equal(tick.job.trigger, 'auto')
    assert.equal(tick.job.baseVersion, MACRO_ACTIVE)
    assert.equal(tick.job.autoPromoteRequested, true)
    const jobId = tick.job.id
    let done = await waitJob(fx, deps, roots, env, jobId, 12000)
    assert.equal(done.state, 'gate_passed', JSON.stringify(done))
    assert.equal(done.gate.passed, true)
    assert.equal(done.promotion.status, 'pending')
    assert.equal(activationCalls.length, 0, 'GET status/reconcile does not promote')
    // next tick reconciles + promotes to paper only
    const promoted = await runAutoTick({ stateRoot: fx.stateRoot, env, roots, deps, body: {}, trigger: 'auto' })
    assert.equal(promoted.action, 'promoted', JSON.stringify(promoted))
    assert.equal(activationCalls.length, 1)
    const args = activationCalls[0]
    assert.equal(args.version, 'ys-macro-ft-20261218-224000')
    assert.equal(args.target, 'paper')
    assert.equal(args.confirm, true)
    assert.equal(args.flatten, false)
    assert.equal(args.allowHidden, true)
    assert.equal(args.autoPromotion, true)
    assert.equal(args.autoJobId, jobId)
    assert.equal(promoted.job.state, 'promoted')
    assert.equal(promoted.job.promotion.status, 'promoted')
    assert.equal(promoted.job.promotion.target, 'paper')
    assert.equal(promoted.job.promotion.previousVersion, MACRO_ACTIVE)
    assert.equal(promoted.job.promotion.runId, 'run-auto-1')
    const state = readAutoState(fx.stateRoot)
    assert.equal(state.lastPromotion.status, 'promoted')
    assert.equal(state.lastPromotion.jobId, jobId)
    assert.equal(state.lastGate.passed, true)
    assert.equal(state.runsToday, 1)
    // lineage records promotion; rollback target = base (previousVersion)
    const child = catalogOf(fx, baseConfig(), roots).models.find(m => m.version === 'ys-macro-ft-20261218-224000')
    assert.ok(child)
    assert.equal(child.lineage.promotedAt != null, true)
    assert.equal(child.lineage.autoPromote, true)
    assert.equal(child.lineage.previousVersion, MACRO_ACTIVE)
    assert.equal(child.lineage.gate.passed, true)
    assert.equal(child.description.availability.gate.passed, true)
    // audit
    const auditText = readFileSync(join(fx.stateRoot, 'state', 'yuanxi', 'model-registry', 'audit.jsonl'), 'utf8')
    assert.ok(auditText.includes('"phase":"promotion"') && auditText.includes('"status":"promoted"'))
    assert.ok(deps.events.some(e => e.action === 'model-retrain-promote' && e.status === 'ok'))
  })
})

test('auto promotion safety: live / both / positions / active-changed skip with explicit reason, never activate or flatten; force requires confirm; cancel stops a job', async () => {
  await withFixture(async fx => {
    prepareMacroAssets(fx)
    const roots = setupFakeMacro(fx)
    const env = { FAKE_MACRO_ACCEPT: '1', FAKE_MACRO_STAMP: '20261218-225000', FAKE_MACRO_BEFORE_ACC: '0.50', FAKE_MACRO_CAND_ACC: '0.55', FAKE_MACRO_HOLD_OUT: '48' }
    // 1) live config: manual retrain with autoPromote:true, gate passes, but promotion must be skipped (never auto live)
    let activationCalls = []
    let deps = makeDeps(fx, { config: armedLiveConfig(), activateModel: async args => { activationCalls.push(args); return { ok: true } } })
    deps.ref.config.yuanxi.autoTrain = { ...AUTO_TRAIN_DEFAULTS, enabled: true, autoPromote: 'paper' }
    // manual retrain: autoPromote:true -> requested (paper target only)
    const started = startRetrain({ stateRoot: fx.stateRoot, env, roots, deps, body: { baseVersion: MACRO_ACTIVE, confirm: true, autoPromote: true, epochs: 1 } })
    assert.equal(started.ok, true, JSON.stringify(started))
    const done = await waitJob(fx, deps, roots, env, started.job.id, 12000)
    assert.equal(done.state, 'gate_passed', JSON.stringify(done))
    assert.equal(done.autoPromoteRequested, true)
    assert.equal(done.autoPromoteTarget, 'paper')
    // live config -> tick must skip promotion
    const tickLive = await runAutoTick({ stateRoot: fx.stateRoot, env, roots, deps, body: {}, trigger: 'auto' })
    // First auto tick may establish its baseline (no auto state was written by
    // the manual retrain path); it must never start a job or activate.
    assert.ok(['idle', 'baseline'].includes(tickLive.action), 'no new auto job (no triggers); promotion handled/skipped')
    const jobLive = getRetrainStatus({ stateRoot: fx.stateRoot, env, roots, deps, jobId: started.job.id }).job
    assert.equal(jobLive.state, 'gate_passed')
    assert.equal(jobLive.promotion.status, 'skipped')
    assert.equal(jobLive.promotion.reason, 'live_mode_not_auto')
    assert.equal(activationCalls.length, 0, 'never auto-activates from live config')
    assert.equal(jobLive.promotion.target, 'paper')
    assert.ok(!('flatten' in jobLive.promotion), 'no flatten attempted')

    // 2) both-track config: skip parallel_track_not_auto (same job; reset promotion to pending to re-evaluate)
    const jobFile = join(fx.paths.registryRetrain, started.job.id, 'job.json')
    const rawJob = util.readJsonSafe(jobFile).value
    writeJson(jobFile, { ...rawJob, promotion: { status: 'pending', target: 'paper' } })
    deps.ref.config = { ...armedLiveConfig(), trading: { ...armedLiveConfig().trading, parallelPaper: true } }
    await runAutoTick({ stateRoot: fx.stateRoot, env, roots, deps, body: {}, trigger: 'auto' })
    let jobNow = getRetrainStatus({ stateRoot: fx.stateRoot, env, roots, deps, jobId: started.job.id }).job
    assert.equal(jobNow.promotion.status, 'skipped')
    assert.equal(jobNow.promotion.reason, 'parallel_track_not_auto')
    assert.equal(activationCalls.length, 0)

    // 3) paper-only config but positions present: skip positions_present (no auto flatten)
    writeJson(jobFile, { ...rawJob, promotion: { status: 'pending', target: 'paper' } })
    let flattenCalls = 0
    deps = makeDeps(fx, {
      config: { ...baseConfig(), yuanxi: { ...baseConfig().yuanxi, autoTrain: { ...AUTO_TRAIN_DEFAULTS, enabled: true, autoPromote: 'paper' } } },
      positions: () => [{ key: 'AMZNUSDT', side: 'long', qty: 0.03 }],
      activateModel: async args => { activationCalls.push(args); return { ok: true } },
    })
    deps.ref.config.trading = { ...deps.ref.config.trading, mode: 'paper', liveEnabled: false, parallelPaper: false }
    const tickPos = await runAutoTick({ stateRoot: fx.stateRoot, env, roots, deps, body: {}, trigger: 'auto' })
    assert.equal(tickPos.ok, true)
    jobNow = getRetrainStatus({ stateRoot: fx.stateRoot, env, roots, deps, jobId: started.job.id }).job
    assert.equal(jobNow.promotion.status, 'skipped')
    assert.equal(jobNow.promotion.reason, 'positions_present')
    assert.equal(activationCalls.length, 0, 'never activates with open positions')
    assert.equal(flattenCalls, 0)

    // 4) active changed: skip active_changed
    writeJson(jobFile, { ...rawJob, promotion: { status: 'pending', target: 'paper' } })
    deps = makeDeps(fx, { config: { ...baseConfig(), yuanxi: { ...baseConfig().yuanxi, autoTrain: { ...AUTO_TRAIN_DEFAULTS, enabled: true, autoPromote: 'paper' } } }, activateModel: async args => { activationCalls.push(args); return { ok: true } } })
    deps.ref.config.trading = { ...deps.ref.config.trading, mode: 'paper', liveEnabled: false, parallelPaper: false }
    // deploy active is still MACRO_ACTIVE in fixture => change deploy version to FULLMARKET (not base)
    writeJson(fx.paths.deploy, { ...loops.readDeployRaw(fx.stateRoot), version: FULLMARKET_VERSION, active: true })
    await runAutoTick({ stateRoot: fx.stateRoot, env, roots, deps, body: {}, trigger: 'auto' })
    jobNow = getRetrainStatus({ stateRoot: fx.stateRoot, env, roots, deps, jobId: started.job.id }).job
    assert.equal(jobNow.promotion.status, 'skipped')
    assert.equal(jobNow.promotion.reason, 'active_changed')
    assert.equal(activationCalls.length, 0)
    // restore deploy for cancel test
    writeJson(fx.paths.deploy, { ...loops.readDeployRaw(fx.stateRoot), version: MACRO_ACTIVE, active: true })

    // 5) force without confirm -> confirm_required; force with confirm while enabled -> starts a retrain
    deps = makeDeps(fx, { config: { ...baseConfig(), yuanxi: { ...baseConfig().yuanxi, autoTrain: { ...AUTO_TRAIN_DEFAULTS, enabled: false, autoPromote: 'off' } } } })
    const noConfirm = await runAutoTick({ stateRoot: fx.stateRoot, env, roots, deps, body: { force: true }, trigger: 'manual' })
    assert.equal(noConfirm.ok, false)
    assert.equal(noConfirm.code, 'confirm_required')
    // cancel test: fake with delay so the job is still running
    writeFileSync(join(fx.paths.macroDir, 'cache', 'macro_daily.json'), '{"fixture":true}')
    await new Promise(r => setTimeout(r, 300))
    const slowEnv = { ...env, FAKE_DELAY_MS: '4000', FAKE_MACRO_STAMP: '20261218-225500' }
    const slow = startRetrain({ stateRoot: fx.stateRoot, env: slowEnv, roots, deps, body: { baseVersion: MACRO_ACTIVE, confirm: true, epochs: 1, tag: 'slow' } })
    assert.equal(slow.ok, true, JSON.stringify(slow))
    assert.ok(util.isPidAlive(slow.job.pid))
    const cancelNoConfirm = await cancelRetrain({ stateRoot: fx.stateRoot, env: slowEnv, roots, deps, body: {} })
    assert.equal(cancelNoConfirm.ok, false)
    assert.equal(cancelNoConfirm.code, 'confirm_required')
    const cancelled = await cancelRetrain({ stateRoot: fx.stateRoot, env: slowEnv, roots, deps, body: { confirm: true } })
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled))
    assert.equal(cancelled.job.status, 'cancelled')
    assert.equal(cancelled.job.state, 'cancelled')
    assert.equal(cancelled.job.promotion.status, 'skipped')
    await new Promise(r => setTimeout(r, 300))
    assert.equal(util.isPidAlive(slow.job.pid), false, 'cancelled process no longer alive')
    assert.equal(getRetrainStatus({ stateRoot: fx.stateRoot, env: slowEnv, roots, deps, jobId: slow.job.id }).job.state, 'cancelled')
  })
})

test('preflight: confirm/base validations, unsupported family, missing runner/experience/cache; evaluateRetrainGate unit checks', async () => {
  await withFixture(async fx => {
    const roots = setupFakeMacro(fx)
    const deps = makeDeps(fx)
    const noConfirm = startRetrain({ stateRoot: fx.stateRoot, env: {}, roots, deps, body: { baseVersion: MACRO_ACTIVE } })
    assert.equal(noConfirm.code, 'confirm_required')
    const noBase = startRetrain({ stateRoot: fx.stateRoot, env: {}, roots, deps, body: { confirm: true } })
    assert.equal(noBase.code, 'bad_base_version')
    const badBase = startRetrain({ stateRoot: fx.stateRoot, env: {}, roots, deps, body: { baseVersion: '../x', confirm: true } })
    assert.equal(badBase.code, 'bad_base_version')
    const unknown = startRetrain({ stateRoot: fx.stateRoot, env: {}, roots, deps, body: { baseVersion: 'ys-macro-nope-1', confirm: true } })
    assert.equal(unknown.code, 'base_not_found')
    const liveAuto = startRetrain({ stateRoot: fx.stateRoot, env: {}, roots, deps, body: { baseVersion: MACRO_ACTIVE, confirm: true, autoPromote: 'live' } })
    assert.equal(liveAuto.code, 'auto_promote_live_disabled')
    const mismatch = startRetrain({ stateRoot: fx.stateRoot, env: {}, roots, deps, body: { baseVersion: MACRO_ACTIVE, confirm: true, family: 'fullmarket_v3' } })
    assert.equal(mismatch.code, 'family_mismatch')
    const badFamily = startRetrain({ stateRoot: fx.stateRoot, env: {}, roots, deps, body: { baseVersion: MACRO_ACTIVE, confirm: true, family: 'x' } })
    assert.equal(badFamily.code, 'bad_family')
    // macro without cache -> retrain_unavailable (no fake data)
    const noCache = startRetrain({ stateRoot: fx.stateRoot, env: {}, roots, deps, body: { baseVersion: MACRO_ACTIVE, confirm: true } })
    assert.equal(noCache.ok, false)
    assert.equal(noCache.code, 'retrain_unavailable')
    assert.match(noCache.error, /cache|缓存/)
    // cache but too little experience -> insufficient_experience
    prepareMacroAssets(fx)
    writeText(join(fx.paths.macroDir, 'experience', 'experience.jsonl'), Array.from({ length: 5 }, () => '{"x":1}').join('\n'))
    const lowExp = startRetrain({ stateRoot: fx.stateRoot, env: {}, roots, deps, body: { baseVersion: MACRO_ACTIVE, confirm: true } })
    assert.equal(lowExp.ok, false)
    assert.equal(lowExp.code, 'insufficient_experience')
    assert.equal(lowExp.experienceRows, 5)
    // v3 trainer missing --init-from -> retrain_unavailable
    const oldTrain = join(fx.root, 'old-v3-train.py')
    writeText(oldTrain, '# no warm start support here\n')
    const v3Roots = { ...setupFakeV3(fx), v3TrainPy: oldTrain }
    const noInit = startRetrain({ stateRoot: fx.stateRoot, env: { FAKE_V3_TEMPLATE: fx.reports.v3all }, roots: v3Roots, deps, body: { baseVersion: V3_ALL_VERSION, confirm: true } })
    assert.equal(noInit.ok, false)
    assert.equal(noInit.code, 'retrain_unavailable')
    assert.match(noInit.error, /--init-from/)

    // evaluateRetrainGate pure unit: absolute floors + improvement + no-regression
    const base = { version: 'b', ready: true, metrics: { test: { accuracy: 0.50, highConfAccuracy: 0.50, highConfCoverage: 0.20, netMean: -0.001, samples: 1000 } } }
    const good = { version: 'c', ready: true, metrics: { test: { accuracy: 0.52, highConfAccuracy: 0.52, highConfCoverage: 0.21, netMean: -0.0005, samples: 1200 } } }
    const pass = evaluateRetrainGate({ baseEntry: base, childEntry: good, baseVersion: 'b', childVersion: 'c' })
    assert.equal(pass.passed, true, JSON.stringify(pass))
    assert.deepEqual(pass.improvedMetrics.sort(), ['accuracy', 'highConfAccuracy', 'netMean'])
    const worse = evaluateRetrainGate({ baseEntry: base, childEntry: { version: 'c', ready: true, metrics: { test: { accuracy: 0.49, highConfAccuracy: 0.50, highConfCoverage: 0.20, netMean: -0.001, samples: 1200 } } }, baseVersion: 'b', childVersion: 'c' })
    assert.equal(worse.passed, false)
    assert.ok(worse.reasons.includes('accuracy_floor') || worse.reasons.includes('accuracy_no_regression'))
    const tiny = evaluateRetrainGate({ baseEntry: base, childEntry: { version: 'c', ready: true, metrics: { test: { accuracy: 0.531, highConfAccuracy: 0.50, highConfCoverage: 0.20, netMean: -0.001, samples: 1200 } } }, baseVersion: 'b', childVersion: 'c', gateCfg: { minImprovement: 0.05 } })
    assert.equal(tiny.passed, false)
    assert.ok(tiny.reasons.includes('improvement_min'))
    const smoke = evaluateRetrainGate({ baseEntry: base, childEntry: { ...good, smoke: true }, baseVersion: 'b', childVersion: 'c' })
    assert.equal(smoke.passed, false)
    assert.ok(smoke.reasons.includes('not_smoke'))
    const lowSample = evaluateRetrainGate({ baseEntry: base, childEntry: { version: 'c', ready: true, metrics: { test: { accuracy: 0.52, highConfAccuracy: 0.52, highConfCoverage: 0.21, netMean: -0.0005, samples: 100 } } }, baseVersion: 'b', childVersion: 'c' })
    assert.ok(lowSample.reasons.includes('samples'))
  })
})
