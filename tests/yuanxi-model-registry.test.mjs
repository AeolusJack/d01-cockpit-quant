/**
 * Model registry + catalog (task-47) — offline, temp state only.
 *
 * Covers:
 *   - catalog aggregation: macro sidecars, isolated fullmarket v2/v3/smoke
 *     reports, training jobs, active/previous/deploy/session/loop, reasons
 *   - target readiness: paper vs live gate (liveEnabled/keys/simulated=false)
 *   - fullmarket loop dependency probes (live.py + refresh.py + seed data):
 *     any missing piece -> canActivate=false with explicit reasons, never fake
 *   - import validation: sha256, version mismatch, feature contract, copy vs
 *     reference, already_registered/overwrite, tamper detection
 *   - register: external training jobs shown under training, never auto-active
 *   - import/register never touch deploy or activate a model
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  baseConfig, armedLiveConfig, makeModelFixture, writeJson, writeText, fullmarketSymbols,
  MACRO_ACTIVE, MACRO_BASELINE, MACRO_FT, MACRO_FT_OLD, FULLMARKET_VERSION, FMSMOKE_VERSION,
  V3_SMOKE_VERSION, V3_ALL_VERSION, V3_NOEV_VERSION,
} from './model-fixtures.mjs'

const catalogMod = await import('../packages/d01-quant/quant/models/catalog.mjs')
const registryMod = await import('../packages/d01-quant/quant/models/registry.mjs')
const loops = await import('../packages/d01-quant/quant/models/loops.mjs')
const { readJsonSafe } = await import('../packages/d01-quant/quant/models/util.mjs')

const { buildModelCatalog } = catalogMod
const { importModel, registerArtifact, readRegistry, readModelAudit } = registryMod
const { readDeployRaw, readLoopState } = loops

const withFixture = async (fn, options) => {
  const fx = makeModelFixture(options)
  try { return await fn(fx) } finally { fx.cleanup() }
}

const readSession = fx => readJsonSafe(fx.paths.session, null).value ?? undefined

function catalogOf(fx, config = baseConfig(), extra = {}) {
  return buildModelCatalog({
    stateRoot: fx.stateRoot,
    env: {},
    roots: fx.roots,
    config,
    deploy: readDeployRaw(fx.stateRoot),
    session: readSession(fx),
    loop: readLoopState(fx.stateRoot),
    ...extra,
  })
}

const byVersion = (catalog, version) => catalog.models.find(m => m.version === version)

test('catalog aggregates macro sidecars, fullmarket research reports, training, active/deploy/session/loop', async () => {
  await withFixture(async fx => {
    // A running macro training job (pid = this test process -> alive) + a running session.
    writeJson(join(fx.paths.macroDir, 'run', 'run.json'), { pid: process.pid, startedAt: '2026-12-18T10:30:00Z', version: 'ys-macro-20261218-110000' })
    writeJson(join(fx.paths.macroDir, 'run', 'progress.json'), {
      phase: 'training', pid: process.pid, version: 'ys-macro-20261218-110000', epoch: 12, totalEpochs: 80,
      trainLoss: 0.4321, valAcc: 0.531, valHighConfAcc: 0.55, valHighConfCoverage: 0.21, elapsedSec: 600, maxHours: 4, startedAt: '2026-12-18T10:30:00Z', updatedAt: '2026-12-18T10:40:00Z',
    })
    writeJson(fx.paths.session, { status: 'running', desired: 'running', runId: 'run-live-1', goals: { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 }, startedAt: 1766000000000 })
    const deployBefore = readFileSync(fx.paths.deploy, 'utf8')

    const catalog = catalogOf(fx, baseConfig({ yuanxi: { enabled: true, engine: 'macro' } }))

    // macro: active + 2 baselines + ft versions, all resolved from their real checkpoints
    for (const version of [MACRO_ACTIVE, MACRO_BASELINE, MACRO_FT, MACRO_FT_OLD]) {
      const m = byVersion(catalog, version)
      assert.ok(m, `macro model ${version} listed`)
      assert.equal(m.family, 'macro')
      assert.equal(m.ready, true)
      assert.equal(m.ckptReadable, true)
      assert.equal(m.symbolsCount, 4)
      assert.ok(m.ckptPath && existsSync(m.ckptPath), 'sidecar/checkpoint resolved to a real file')
    }
    const activeMacro = byVersion(catalog, MACRO_ACTIVE)
    assert.equal(activeMacro.active, true)
    assert.equal(activeMacro.state, 'ready')
    assert.equal(activeMacro.label, '全量模型 v2 · 含中国术数')
    assert.equal(activeMacro.threshold, 0.20618413)
    assert.equal(activeMacro.featureContract.name, 'full')
    assert.equal(activeMacro.metrics.test.accuracy, 0.519307)
    assert.equal(activeMacro.metrics.test.highConfCoverage, 0.287954)
    assert.equal(byVersion(catalog, MACRO_BASELINE).state, 'archived')
    assert.equal(byVersion(catalog, MACRO_FT_OLD).threshold, 0.1928419, 'ft threshold falls back to sibling sidecar threshold')

    // fullmarket research: v2 172, v3 all/noev/smoke, fmsmoke 43
    const v2 = byVersion(catalog, FULLMARKET_VERSION)
    assert.equal(v2.family, 'fullmarket')
    assert.equal(v2.modelKind, 'fullmarket')
    assert.equal(v2.ready, true)
    assert.equal(v2.symbolsCount, 172)
    assert.ok(v2.symbols.includes('OUSDT'), 'short 1-char base OUSDT survives normalisation')
    assert.equal(v2.featureContract.name, 'market')
    assert.equal(v2.featureContract.featureSet, 'market')
    assert.match(v2.featureContract.hash, /^[0-9a-f]{32}$/)
    assert.equal(v2.featureContract.hashSource, 'derived')
    assert.equal(v2.featureContract.inputDim, 361)
    assert.equal(v2.metrics.test.accuracy, 0.505028)
    assert.equal(v2.metrics.test.highConfAccuracy, 0.512081)
    assert.equal(v2.metrics.test.highConfCoverage, 0.255978)
    assert.equal(v2.metrics.val.accuracy, 0.502926)
    assert.equal(v2.threshold, 0.14326604)
    assert.deepEqual(v2.profiles, ['4h', '8h', '12h', '24h'])
    assert.equal(v2.smoke, false)
    assert.equal(v2.active, false)
    assert.equal(v2.canActivate.paper.ok, true, 'live.py + refresh.py + seed data are all present in the fixture')

    const v3all = byVersion(catalog, V3_ALL_VERSION)
    assert.equal(v3all.modelKind, 'fullmarket_v3')
    assert.equal(v3all.featureContract.name, 'all')
    assert.equal(v3all.featureContract.hash, 'def456')
    assert.equal(v3all.featureContract.evidenceDim, 73)
    assert.equal(v3all.featureContract.allEvidence, true)
    assert.equal(v3all.smoke, false)
    assert.equal(v3all.canActivate.paper.ok, false, 'v3 needs a v3-capable live loop; never fake-switch')
    assert.ok(v3all.canActivate.paper.reasons.some(r => /live_v3|v3 全证据模型/.test(r)), `v3 reason mentions missing v3 loop: ${v3all.canActivate.paper.reasons.join(' | ')}`)

    const v3noev = byVersion(catalog, V3_NOEV_VERSION)
    assert.equal(v3noev.featureContract.name, 'all')
    assert.equal(v3noev.featureContract.evidenceDim, 0)
    assert.equal(v3noev.canActivate.paper.ok, false)
    assert.ok(v3noev.canActivate.paper.reasons.some(r => /evidenceFeatureDim=0|证据特征维度为 0/.test(r)))

    const v3smoke = byVersion(catalog, V3_SMOKE_VERSION)
    assert.equal(v3smoke.smoke, true)
    assert.equal(v3smoke.canActivate.paper.ok, false)
    assert.ok(v3smoke.canActivate.paper.reasons.some(r => /试跑|smoke/.test(r)))

    const fmsmoke = byVersion(catalog, FMSMOKE_VERSION)
    assert.equal(fmsmoke.smoke, true)
    assert.equal(fmsmoke.symbolsCount, 43)
    assert.equal(fmsmoke.canActivate.paper.ok, false)
    assert.ok(fmsmoke.canActivate.paper.reasons.some(r => /172|试跑/.test(r)))

    // training: running macro job is listed with progress/ETA, never auto-activated
    assert.equal(catalog.training.length, 1)
    const job = catalog.training[0]
    assert.equal(job.id, 'macro:training')
    assert.equal(job.state, 'training')
    assert.equal(job.running, true)
    assert.equal(job.switchable, false)
    assert.equal(job.canActivate, false)
    assert.equal(job.progress.epoch, 12)
    assert.equal(job.progress.totalEpochs, 80)
    assert.equal(job.progress.percent, 15)
    assert.equal(job.progress.loss, 0.4321)
    assert.ok(job.progress.etaSec > 0)
    assert.match(job.note, /不会自动激活/)

    // current snapshot
    assert.equal(catalog.active, MACRO_ACTIVE)
    assert.equal(catalog.previous, null)
    assert.equal(catalog.current.version, MACRO_ACTIVE)
    assert.equal(catalog.current.activeModel.version, MACRO_ACTIVE)
    assert.equal(catalog.current.session.status, 'running')
    assert.equal(catalog.current.session.runId, 'run-live-1')
    assert.equal(catalog.current.deploy.active, true)
    assert.equal(catalog.current.deploy.version, MACRO_ACTIVE)
    assert.equal(catalog.current.engine, 'macro')
    assert.equal(catalog.current.controlMode, null, 'task-46 legacy control mode is reported as unset')
    assert.equal(catalog.current.effectiveControlMode, 'legacy', 'no control mode stored -> legacy primary/advisory arbitration is in effect')
    assert.equal(catalog.current.trading.mode, 'paper')
    assert.equal(catalog.current.trading.liveEnabled, false)

    assert.equal(deployBefore, readFileSync(fx.paths.deploy, 'utf8'), 'catalog read must not change deploy.json')
    assert.equal(readRegistry(fx.stateRoot).models && Object.keys(readRegistry(fx.stateRoot).models).length, 0, 'catalog read must not write registry')
  })
})

test('target readiness: paper is independent of keys; live requires liveEnabled + keys + simulated=false', async () => {
  await withFixture(async fx => {
    // default codex: paper mode, live disabled, simulated true, no keys
    let c = catalogOf(fx, baseConfig())
    let active = byVersion(c, MACRO_ACTIVE)
    let v2 = byVersion(c, FULLMARKET_VERSION)
    assert.equal(active.canActivate.paper.ok, true)
    assert.equal(active.canActivate.live.ok, false)
    assert.ok(active.canActivate.live.reasons.some(r => /liveEnabled/.test(r)))
    assert.ok(active.canActivate.live.reasons.some(r => /API key|密钥/.test(r)))
    assert.ok(active.canActivate.live.reasons.some(r => /simulated/.test(r)))
    assert.equal(v2.canActivate.paper.ok, true)
    assert.equal(v2.canActivate.live.ok, false)

    // keys + liveEnabled but simulated env -> still refused
    c = catalogOf(fx, armedLiveConfig({ trading: { okx: { simulated: true } } }))
    active = byVersion(c, MACRO_ACTIVE)
    assert.equal(active.canActivate.paper.ok, true)
    assert.equal(active.canActivate.live.ok, false)
    assert.ok(active.canActivate.live.reasons.some(r => /simulated/.test(r)))
    assert.equal(c.current.trading.armed, false)

    // fully armed: live allowed for macro + fullmarket v2, still NOT for v3/smoke
    c = catalogOf(fx, armedLiveConfig())
    active = byVersion(c, MACRO_ACTIVE)
    v2 = byVersion(c, FULLMARKET_VERSION)
    assert.equal(active.canActivate.live.ok, true)
    assert.equal(v2.canActivate.live.ok, true)
    assert.equal(c.current.trading.armed, true)
    assert.equal(c.current.trading.liveReady, true)
    assert.equal(byVersion(c, V3_ALL_VERSION).canActivate.live.ok, false)
    assert.equal(byVersion(c, FMSMOKE_VERSION).canActivate.live.ok, false)

    // paper mode + liveEnabled true + keys + simulated false: live is allowed
    // (activation sets mode=live itself), but it is not "armed" until mode flips.
    c = catalogOf(fx, baseConfig({ trading: { liveEnabled: true, okx: { apiKey: 'k', apiSecret: 's', passphrase: 'p', simulated: false } } }))
    assert.equal(c.current.trading.armed, false)
    assert.equal(c.current.trading.liveReady, true)
    assert.equal(byVersion(c, MACRO_ACTIVE).canActivate.live.ok, true)
  })
})

test('fullmarket readiness is probed at runtime: missing refresh.py / live.py / seed data -> explicit reasons, no fake switch', async () => {
  // missing refresh.py (task-48 not delivered) -> blocked even though ckpt/report exist
  await withFixture(async fx => {
    rmSync(fx.paths.refreshPy, { force: true })
    const c = catalogOf(fx)
    assert.equal(c.capabilities.fullmarket.ok, false)
    assert.ok(c.capabilities.fullmarket.reasons.some(r => /刷新脚本缺失|refresh\.py/.test(r)))
    const v2 = byVersion(c, FULLMARKET_VERSION)
    assert.equal(v2.ready, true, 'checkpoint itself is still ready/visible')
    assert.equal(v2.canActivate.paper.ok, false)
    assert.equal(v2.canActivate.live.ok, false)
    assert.ok(v2.canActivate.paper.reasons.some(r => /刷新脚本缺失|refresh\.py/.test(r)))
    // macro is independent of fullmarket refresh
    assert.equal(byVersion(c, MACRO_ACTIVE).canActivate.paper.ok, true)
  }, { withRefresh: false })

  // missing live.py -> blocked
  await withFixture(async fx => {
    rmSync(fx.paths.livePy, { force: true })
    const c = catalogOf(fx)
    assert.equal(c.capabilities.fullmarket.ok, false)
    assert.ok(c.capabilities.fullmarket.reasons.some(r => /live 推理脚本缺失|live\.py/.test(r)))
    assert.equal(byVersion(c, FULLMARKET_VERSION).canActivate.paper.ok, false)
  }, { withLive: false })

  // missing seed dataset -> blocked (refresh.py has nothing to seed from)
  await withFixture(async fx => {
    rmSync(fx.paths.seedDir, { recursive: true, force: true })
    const c = catalogOf(fx)
    assert.equal(c.capabilities.fullmarket.ok, false)
    assert.ok(c.capabilities.fullmarket.reasons.some(r => /种子数据不完整/.test(r)))
    assert.equal(byVersion(c, FULLMARKET_VERSION).canActivate.paper.ok, false)
  }, { withSeed: false })
})

test('macro models are blocked with a reason when the legacy macro live.py is missing', async () => {
  await withFixture(async fx => {
    rmSync(fx.paths.macroLivePy, { force: true })
    const c = catalogOf(fx)
    assert.equal(c.capabilities.macro.ok, false)
    const m = byVersion(c, MACRO_ACTIVE)
    assert.equal(m.ready, true)
    assert.equal(m.canActivate.paper.ok, false)
    assert.ok(m.canActivate.paper.reasons.some(r => /宏观 live 推理脚本缺失|live\.py/.test(r)))
  }, { withMacroLive: false })
})

test('import by scanned version copies ckpt+report into the controlled store, records sha256, never activates', async () => {
  await withFixture(async fx => {
    const deployBefore = readFileSync(fx.paths.deploy, 'utf8')
    const result = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { version: FULLMARKET_VERSION } })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.already_registered, false)
    assert.equal(result.copied, true)
    assert.equal(result.origin, 'copy')
    assert.match(result.sha256, /^[0-9a-f]{64}$/)
    assert.equal(result.family, 'fullmarket')
    assert.ok(result.ckptPath.startsWith(fx.paths.registryImports), 'copied into imports/<version>/')
    assert.ok(existsSync(result.ckptPath))
    assert.ok(result.reportPath && existsSync(result.reportPath))
    assert.equal(result.model.symbolsCount, 172)
    assert.equal(result.model.featureContract.name, 'market')

    // stored registry + audit
    const reg = readRegistry(fx.stateRoot)
    assert.ok(reg.models[FULLMARKET_VERSION])
    assert.equal(reg.models[FULLMARKET_VERSION].sha256, result.sha256)
    const audit = readModelAudit(fx.stateRoot)
    assert.ok(audit.some(a => a.action === 'import' && a.phase === 'ok' && a.version === FULLMARKET_VERSION))

    // no activation, no deploy change
    assert.equal(deployBefore, readFileSync(fx.paths.deploy, 'utf8'))
    const c = catalogOf(fx)
    const m = byVersion(c, FULLMARKET_VERSION)
    assert.equal(m.active, false)
    assert.equal(m.imported, true)
    assert.equal(m.source.kind, 'registry-import')
    assert.equal(m.source.origin, 'copy')
    assert.equal(m.source.sha256, result.sha256)
    assert.equal(m.source.shaMatches, true)
    assert.equal(m.canActivate.paper.ok, true)
    assert.equal(c.active, MACRO_ACTIVE, 'importing does not change the active model')

    // same import again -> idempotent already_registered
    const again = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { version: FULLMARKET_VERSION } })
    assert.equal(again.ok, true)
    assert.equal(again.already_registered, true)
    assert.equal(again.sha256, result.sha256)
    assert.equal(Object.keys(readRegistry(fx.stateRoot).models).length, 1)
  })
})

test('import rejects bad sha256, version mismatch, unknown version, and missing/bad fields', async () => {
  await withFixture(async fx => {
    // expected sha mismatch
    const bad = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { version: FULLMARKET_VERSION, sha256: '0'.repeat(64) } })
    assert.equal(bad.ok, false)
    assert.equal(bad.code, 'sha256_mismatch')
    assert.match(bad.actual, /^[0-9a-f]{64}$/)
    assert.equal(Object.keys(readRegistry(fx.stateRoot).models).length, 0, 'rejected import writes nothing')

    // version mismatch between request and report
    const mismatch = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { version: 'ys-macro-other-1', reportPath: fx.reports.fullmarket } })
    assert.equal(mismatch.ok, false)
    assert.equal(mismatch.code, 'version_mismatch')
    assert.equal(mismatch.expected, FULLMARKET_VERSION)

    // unknown version
    const unknown = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { version: 'ys-macro-nope-000000' } })
    assert.equal(unknown.ok, false)
    assert.equal(unknown.code, 'not_found')

    // nothing supplied
    const none = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: {} })
    assert.equal(none.ok, false)
    assert.equal(none.code, 'artifact_required')

    // bad feature contract in a report
    const badReport = join(fx.paths.researchDir, 'bad_report.json')
    const raw = JSON.parse(readFileSync(fx.reports.fullmarket, 'utf8'))
    writeJson(badReport, { ...raw, version: 'ys-macro-bad-20261218-120000', featureContract: 'magic', checkpoints: { ckpt: fx.ckpts.fullmarket } })
    const badContract = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { reportPath: badReport } })
    assert.equal(badContract.ok, false)
    assert.equal(badContract.code, 'bad_feature_contract')

    // all -> missing evidence dimension
    const badAll = JSON.parse(readFileSync(fx.reports.fullmarket, 'utf8'))
    delete badAll.features.evidenceFeatureDim
    delete badAll.features.evidenceFeatures
    const badAllPath = join(fx.paths.researchDir, 'bad_all_report.json')
    writeJson(badAllPath, { ...badAll, version: 'ys-macro-badall-20261218-120000', featureContract: 'all', contractHash: 'x', checkpoints: { ckpt: fx.ckpts.fullmarket } })
    const badAllResult = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { reportPath: badAllPath } })
    assert.equal(badAllResult.ok, false)
    assert.equal(badAllResult.code, 'bad_feature_contract')
    assert.match(badAllResult.error, /evidenceFeatureDim|evidenceFeatures/)

    // missing ckpt file
    const missingCkptReport = JSON.parse(readFileSync(fx.reports.fullmarket, 'utf8'))
    missingCkptReport.version = 'ys-macro-missingckpt-1'
    missingCkptReport.checkpoints = { ckpt: join(fx.root, 'nope.pt') }
    const missingCkptPath = join(fx.root, 'missingckpt_report.json')
    writeJson(missingCkptPath, missingCkptReport)
    const missing = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { reportPath: missingCkptPath } })
    assert.equal(missing.ok, false)
    assert.equal(missing.code, 'ckpt_missing')

    // bad version name (path traversal attempt)
    const badVersion = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { version: '../../etc/passwd', ckptPath: fx.ckpts.fullmarket } })
    assert.equal(badVersion.ok, false)
    assert.equal(badVersion.code, 'bad_version')

    assert.equal(Object.keys(readRegistry(fx.stateRoot).models).length, 0)
    assert.ok(readModelAudit(fx.stateRoot).some(a => a.phase === 'rejected'), 'rejections are audited')
  })
})

test('import supports reference mode, overwrite, macro sidecars, and detects a tampered copied checkpoint', async () => {
  await withFixture(async fx => {
    // copy=false -> reference-only record
    const ref = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { version: FULLMARKET_VERSION, copy: false } })
    assert.equal(ref.ok, true)
    assert.equal(ref.copied, false)
    assert.equal(ref.origin, 'reference')
    assert.equal(ref.ckptPath, fx.ckpts.fullmarket)
    assert.equal(ref.reportPath, fx.reports.fullmarket)

    // overwrite with a copy
    const over = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { version: FULLMARKET_VERSION, copy: true, overwrite: true } })
    assert.equal(over.ok, true, JSON.stringify(over))
    assert.equal(over.origin, 'copy')
    assert.ok(over.ckptPath.startsWith(fx.paths.registryImports))
    assert.equal(over.sha256, ref.sha256, 'same bytes -> same sha256')
    assert.equal(readRegistry(fx.stateRoot).models[FULLMARKET_VERSION].origin, 'copy')

    // conflicting import without overwrite -> rejected
    const conflict = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { version: FULLMARKET_VERSION, copy: false } })
    assert.equal(conflict.ok, false)
    assert.equal(conflict.code, 'already_registered')

    // macro sidecar import
    const macro = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { version: MACRO_BASELINE } })
    assert.equal(macro.ok, true, JSON.stringify(macro))
    assert.equal(macro.family, 'macro')
    assert.equal(macro.model.symbolsCount, 4)
    assert.equal(macro.model.featureContract.name, 'base')
    assert.equal(macro.model.metrics.test.accuracy, 0.517162)
    assert.ok(macro.ckptPath.endsWith('model.pt') && existsSync(macro.ckptPath), 'baseline model.pt resolved by report.version')

    // tamper with the copied checkpoint -> catalog marks it failed, activation would be blocked
    writeFileSync(over.ckptPath, Buffer.alloc(6000, 3))
    const c = catalogOf(fx)
    const tampered = byVersion(c, FULLMARKET_VERSION)
    assert.equal(tampered.ready, false)
    assert.equal(tampered.state, 'failed')
    assert.match(tampered.error, /sha256|不一致/)
    assert.equal(tampered.canActivate.paper.ok, false)
    assert.equal(byVersion(c, MACRO_BASELINE).imported, true)
    assert.equal(byVersion(c, MACRO_BASELINE).canActivate.paper.ok, true)
  })
})

test('register: external training jobs appear under training and never auto-activate; ready requires an artifact; remove works', async () => {
  await withFixture(async fx => {
    const deployBefore = readFileSync(fx.paths.deploy, 'utf8')
    const before = catalogOf(fx)

    const reg = registerArtifact({
      stateRoot: fx.stateRoot,
      body: { id: 'fm-v3-train', label: '全市场 v3 训练（外部）', family: 'fullmarket', status: 'training', version: 'ys-macro-v3-20261218-120000', progress: { epoch: 4, totalEpochs: 30, loss: 0.43, valAcc: 0.512 }, source: 'external trainer' },
    })
    assert.equal(reg.ok, true, JSON.stringify(reg))
    assert.equal(reg.registered, 'training')
    const after = catalogOf(fx)
    assert.equal(after.training.length, 1)
    const job = after.training[0]
    assert.equal(job.id, 'fm-v3-train')
    assert.equal(job.kind, 'external')
    assert.equal(job.state, 'training')
    assert.equal(job.progress.epoch, 4)
    assert.equal(job.progress.percent, 13.3)
    assert.equal(job.switchable, false)
    assert.equal(job.canActivate, false)
    assert.equal(after.models.length, before.models.length, 'a training registration never creates a model entry')
    assert.equal(after.active, before.active)
    assert.equal(deployBefore, readFileSync(fx.paths.deploy, 'utf8'))

    // update to failed
    const failed = registerArtifact({ stateRoot: fx.stateRoot, body: { id: 'fm-v3-train', status: 'failed', error: 'CUDA OOM at epoch 5', progress: { epoch: 5, totalEpochs: 30 } } })
    assert.equal(failed.ok, true)
    const afterFail = catalogOf(fx)
    assert.equal(afterFail.training[0].state, 'failed')
    assert.equal(afterFail.training[0].error, 'CUDA OOM at epoch 5')

    // remove
    const removed = registerArtifact({ stateRoot: fx.stateRoot, body: { id: 'fm-v3-train', remove: true } })
    assert.equal(removed.ok, true)
    assert.equal(removed.removed, true)
    assert.equal(catalogOf(fx).training.length, 0)

    // ready without an artifact is rejected: must go through import validation first
    const noArtifact = registerArtifact({ stateRoot: fx.stateRoot, body: { id: 'fm-ready', status: 'ready', version: 'ys-macro-v3-ready-1' } })
    assert.equal(noArtifact.ok, false)
    assert.equal(noArtifact.code, 'artifact_required')
    assert.equal(catalogOf(fx).training.length, 0)

    // bad status
    const badStatus = registerArtifact({ stateRoot: fx.stateRoot, body: { id: 'x1', status: 'exploded' } })
    assert.equal(badStatus.ok, false)
    assert.equal(badStatus.code, 'bad_status')

    // register an already-trained external artifact by version -> validated import
    const artifact = registerArtifact({ stateRoot: fx.stateRoot, body: { id: 'from-external', status: 'ready', version: FULLMARKET_VERSION } })
    assert.equal(artifact.ok, true, JSON.stringify(artifact))
    assert.equal(artifact.registered, 'artifact')
    assert.equal(artifact.copied, true)
    const imported = byVersion(catalogOf(fx), FULLMARKET_VERSION)
    assert.equal(imported.imported, true)
    assert.equal(imported.source.kind, 'registry-register')
    assert.equal(catalogOf(fx).active, MACRO_ACTIVE, 'registering an artifact does not activate it')
  })
})

test('macro training: dead pid with in-flight phase is reported failed/stale; a finished run is not listed as training', async () => {
  await withFixture(async fx => {
    writeJson(join(fx.paths.macroDir, 'run', 'run.json'), { pid: 999999, version: 'ys-macro-20261218-110000' })
    writeJson(join(fx.paths.macroDir, 'run', 'progress.json'), { phase: 'training', epoch: 3, totalEpochs: 20, trainLoss: 0.5 })
    let c = catalogOf(fx)
    assert.equal(c.training.length, 1)
    assert.equal(c.training[0].state, 'failed')
    assert.equal(c.training[0].status, 'stale')
    assert.match(c.training[0].error, /pid|进程/)

    writeJson(join(fx.paths.macroDir, 'run', 'progress.json'), { phase: 'done', epoch: 20, totalEpochs: 20 })
    c = catalogOf(fx)
    assert.equal(c.training.length, 0, 'completed runs are in the model list, not the training list')
  })
})

test('previous is derived from lastActivation and a previous macro version is marked ready (not archived)', async () => {
  await withFixture(async fx => {
    // simulate: fullmarket v2 was activated from macro active, then registry remembers it
    writeJson(fx.paths.deploy, { active: true, version: FULLMARKET_VERSION, modelFamily: 'fullmarket', symbols: fullmarketSymbols(172), threshold: 0.14326604, profiles: ['4h', '8h', '12h', '24h'], ckptPath: fx.ckpts.fullmarket, updatedAt: '2026-12-18T11:00:00Z' })
    const registry = { models: {}, lastActivation: { version: FULLMARKET_VERSION, previousVersion: MACRO_ACTIVE, target: 'paper', previousTarget: 'paper', at: '2026-12-18T11:00:00Z' } }
    const c = catalogOf(fx, baseConfig(), { registry })
    assert.equal(c.active, FULLMARKET_VERSION)
    assert.equal(c.previous, MACRO_ACTIVE)
    assert.equal(byVersion(c, FULLMARKET_VERSION).active, true)
    assert.equal(byVersion(c, FULLMARKET_VERSION).state, 'ready')
    const prev = byVersion(c, MACRO_ACTIVE)
    assert.equal(prev.active, false)
    assert.equal(prev.previous, true)
    assert.equal(prev.state, 'ready', 'rollback target stays activatable')
    assert.equal(c.current.previousModel.version, MACRO_ACTIVE)
    assert.equal(c.current.previous, MACRO_ACTIVE)
  })
})

test('model versions never collide: fullmarket v2 is not shadowed by same-named macro files and registry import wins over scan', async () => {
  await withFixture(async fx => {
    // Import by version then verify only one entry with that version exists, from the registry.
    const r = importModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { version: FULLMARKET_VERSION } })
    assert.equal(r.ok, true, JSON.stringify(r))
    const c = catalogOf(fx)
    const matches = c.models.filter(m => m.version === FULLMARKET_VERSION)
    assert.equal(matches.length, 1)
    assert.equal(matches[0].imported, true)
    assert.equal(matches[0].source.kind, 'registry-import')
    assert.equal(c.models.filter(m => m.family === 'fullmarket').length, 5)
  })
})
