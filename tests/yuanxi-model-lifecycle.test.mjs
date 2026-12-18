/**
 * task-53: model lifecycle (soft-hide / load / search / description) + v3
 * activation (live_v3 loop selection) — isolated temp state only.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  makeModelFixture, baseConfig, armedLiveConfig, writeJson, writeText, deepClone,
  MACRO_ACTIVE, MACRO_BASELINE, FULLMARKET_VERSION, V3_ALL_VERSION, V3_NOEV_VERSION, V3_SMOKE_VERSION, FMSMOKE_VERSION,
} from './model-fixtures.mjs'

const catalogMod = await import('../packages/d01-quant/quant/models/catalog.mjs')
const lifecycle = await import('../packages/d01-quant/quant/models/lifecycle.mjs')
const loops = await import('../packages/d01-quant/quant/models/loops.mjs')
const util = await import('../packages/d01-quant/quant/models/util.mjs')
const { buildModelCatalog } = catalogMod
const { hideModel, loadModel, getModelDetail } = lifecycle
const { readDeployRaw, readLoopState, deployFullmarketModel, startModelLoop, stopModelLoop } = loops

const V3_LIVE_FAKE = [
  "import { existsSync, unlinkSync, writeFileSync } from 'node:fs'",
  "import { join } from 'node:path'",
  "const a = process.argv.slice(2)",
  "const g = (f, d) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : d }",
  "const sr = g('--state-dir', '')",
  "const ld = join(sr, 'state', 'yuanxi', 'macro', 'live')",
  "writeFileSync(join(ld, 'status.json'), JSON.stringify({ ok: true, running: true, pid: process.pid, state: 'running', loopKind: 'fullmarket_v3', evidenceMode: 'zero-mask' }))",
  "const st = join(ld, 'stop.flag')",
  "const t = setInterval(() => { if (existsSync(st)) { clearInterval(t); try { unlinkSync(st) } catch {} ; process.exit(0) } }, 80)",
  "setTimeout(() => { clearInterval(t); process.exit(0) }, 15000)",
  "setTimeout(() => {}, 15000)",
].join('\n')

const withFixture = async (fn, options) => {
  const fx = makeModelFixture(options)
  try { return await fn(fx) } finally { fx.cleanup() }
}

function catalogOf(fx, config = baseConfig(), extra = {}) {
  return buildModelCatalog({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, config, deploy: readDeployRaw(fx.stateRoot), session: undefined, loop: readLoopState(fx.stateRoot), ...extra })
}
const byVersion = (catalog, version) => catalog.models.find(m => m.version === version)

test('description: every model carries a bilingual description (summary/supports/availability/howToUse/limitations/recommendedFor)', async () => {
  await withFixture(async fx => {
    const c = catalogOf(fx)
    for (const model of c.models) {
      assert.ok(model.description && typeof model.description === 'object', `${model.version} has description`)
      assert.equal(typeof model.description.summary, 'string')
      assert.ok(model.description.summary.length > 20)
      assert.equal(typeof model.description.summaryEn, 'string')
      assert.ok(model.description.supports && typeof model.description.supports === 'object')
      assert.ok(model.description.availability?.paper && model.description.availability?.live)
      assert.ok(Array.isArray(model.description.howToUse) && model.description.howToUse.length >= 3)
      assert.ok(Array.isArray(model.description.howToUseEn) && model.description.howToUseEn.length >= 3)
      assert.ok(Array.isArray(model.description.limitations))
      assert.ok(Array.isArray(model.description.limitationsEn))
      assert.ok(['research', 'paper', 'live-candidate'].includes(model.description.recommendedFor))
      assert.equal(typeof model.description.recommendedForLabel, 'string')
      assert.equal(typeof model.description.recommendedForLabelEn, 'string')
      assert.equal(model.description.recommendedForLive, false, 'no current model is recommended for live (no verified edge)')
      assert.ok(Array.isArray(model.description.tags) && model.description.tags.length > 0)
    }
    // catalog alias entries share the same description objects
    assert.equal(c.catalog.length, c.models.length)
    assert.equal(c.catalog[0].description.summary, c.models[0].description.summary)

    const v2 = byVersion(c, FULLMARKET_VERSION)
    assert.match(v2.description.summary, /全市场统一模型 v2/)
    assert.match(v2.description.summary, /172 个标的/)
    assert.ok(v2.description.limitations.some(l => /65%/.test(l)))
    assert.ok(v2.description.limitations.some(l => /净收益为负|没有可验证/.test(l)))
    assert.equal(v2.description.recommendedFor, 'paper')
    assert.equal(v2.description.availability.paper.ok, true)
    assert.equal(v2.description.supports.symbolsCount, 172)
    assert.deepEqual(v2.description.supports.profiles, ['4h', '8h', '12h', '24h'])
    assert.equal(v2.description.supports.featureContract, 'market')
    assert.equal(v2.description.supports.threshold, 0.14326604)
    assert.equal(v2.description.supports.samples.test, 96848)
    assert.equal(v2.description.supports.assetClasses.crypto, 94)
    assert.equal(v2.description.supports.trainingWindow.from, '2025-01-04T08:00:00Z', 'training window from the data grid')
    assert.equal(v2.description.supports.trainingWindow.to, '2026-12-18T09:00:00Z')
    assert.ok(v2.description.howToUse.some(x => /liveEnabled/.test(x)))
    assert.ok(v2.description.howToUse.some(x => /flatten/.test(x)))

    const macro = byVersion(c, MACRO_ACTIVE)
    assert.match(macro.description.summary, /旧版元始宏观模型/)
    assert.equal(macro.description.supports.symbolsCount, 4)
    assert.equal(macro.description.recommendedFor, 'paper')
    assert.ok(macro.description.limitations.some(l => /只覆盖 4 个币/.test(l)))

    const v3 = byVersion(c, V3_ALL_VERSION)
    assert.match(v3.description.summary, /v3 全证据统一模型/)
    assert.equal(v3.description.supports.evidenceDim, 73)
    assert.equal(v3.description.supports.attention, true)
    assert.equal(v3.description.supports.featureContract, 'all')
    assert.equal(v3.description.recommendedFor, 'research', 'v3 has no verified edge yet; research/paper only')
    assert.ok(v3.description.limitations.some(l => /evidence 训练期覆盖稀疏/.test(l)))
    assert.ok(v3.description.limitations.some(l => /attention/.test(l)))
    assert.equal(v3.description.supports.evidenceManifestHash, 'eee54b1c00e548848a9d923308a896225587362d')
    assert.ok(v3.description.limitations.some(l => /evidence 训练期覆盖稀疏/.test(l)))

    const noev = byVersion(c, V3_NOEV_VERSION)
    assert.equal(noev.description.recommendedFor, 'research')
    assert.ok(noev.description.limitations.some(l => /evidence 维度为 0/.test(l)))
    const smoke = byVersion(c, FMSMOKE_VERSION)
    assert.equal(smoke.description.recommendedFor, 'research')
    assert.ok(smoke.description.limitations.some(l => /smoke/.test(l)))

    const detail = getModelDetail({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, version: FULLMARKET_VERSION, config: baseConfig() })
    assert.equal(detail.ok, true)
    assert.equal(detail.model.version, FULLMARKET_VERSION)
    assert.equal(detail.description.summary, v2.description.summary)
    assert.equal(detail.related.sourceClass, 'loaded')
    assert.ok(Array.isArray(detail.related.children))
    const missing = getModelDetail({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, version: 'ys-macro-nope-1', config: baseConfig() })
    assert.equal(missing.ok, false)
    assert.equal(missing.code, 'unknown_model')
  })
})

test('hide: soft-hide only (no files deleted), default catalog omits, includeHidden/q shows hidden; active model is refused', async () => {
  await withFixture(async fx => {
    const base = { stateRoot: fx.stateRoot, env: {}, roots: fx.roots }
    const ckpt = join(fx.paths.modelsDir, 'model.pt')
    const sidecar = join(fx.paths.modelsDir, `${MACRO_BASELINE}.json`)
    const deployBefore = readFileSync(fx.paths.deploy, 'utf8')

    const noConfirm = hideModel({ ...base, body: { version: MACRO_BASELINE } })
    assert.equal(noConfirm.ok, false)
    assert.equal(noConfirm.code, 'confirm_required')
    const bad = hideModel({ ...base, body: { version: '../x', confirm: true } })
    assert.equal(bad.code, 'bad_version')
    const unknown = hideModel({ ...base, body: { version: 'ys-macro-nope-1', confirm: true } })
    assert.equal(unknown.code, 'unknown_model')

    const hidden = hideModel({ ...base, body: { version: MACRO_BASELINE, confirm: true, reason: 'keep list clean' } })
    assert.equal(hidden.ok, true, JSON.stringify(hidden))
    assert.equal(hidden.hidden, true)
    assert.equal(hidden.removed, true)
    assert.equal(hidden.filesKept, true)
    assert.ok(existsSync(ckpt) && existsSync(sidecar), 'checkpoint/sidecar files are NOT deleted')
    assert.equal(existsSync(join(fx.paths.registryImports, MACRO_BASELINE)), false, 'hide does not touch imports either')
    assert.equal(deployBefore, readFileSync(fx.paths.deploy, 'utf8'), 'hide does not touch deploy')
    assert.ok(existsSync(fx.paths.registryHidden), 'hidden.json written')

    // default catalog omits it; counts/classes reflect hidden
    let c = catalogOf(fx)
    assert.equal(byVersion(c, MACRO_BASELINE), undefined, 'hidden model omitted from default catalog')
    assert.equal(c.models.some(m => m.version === MACRO_BASELINE), false)
    assert.equal(c.counts.hidden, 1)
    assert.equal(c.counts.visible, c.counts.total - 1)
    assert.deepEqual(c.sources.classes.hidden, [MACRO_BASELINE])
    assert.deepEqual(c.sources.classes.removed, [MACRO_BASELINE])
    assert.ok(!c.sources.classes.loaded.includes(MACRO_BASELINE))
    assert.ok(c.sources.classes.active.includes(MACRO_ACTIVE))

    // includeHidden shows it with hidden/removed/reason/time/sourceClass
    c = catalogOf(fx, baseConfig(), { includeHidden: true })
    const h = byVersion(c, MACRO_BASELINE)
    assert.ok(h, 'includeHidden=1 returns the hidden entry')
    assert.equal(h.hidden, true)
    assert.equal(h.removed, true)
    assert.equal(h.loaded, false)
    assert.equal(h.sourceClass, 'hidden')
    assert.equal(h.hiddenReason, 'keep list clean')
    assert.ok(h.hiddenAt)
    assert.equal(h.ready, true, 'still ready/activatable-by-rollback; hidden only affects listing')
    assert.ok(h.description.limitations.some(l => /已隐藏/.test(l)))
    // detail with includeHidden default true still finds it
    const d = getModelDetail({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, version: MACRO_BASELINE, config: baseConfig() })
    assert.equal(d.ok, true)
    assert.equal(d.related.hidden, true)

    // search q across version/label/description; hidden search needs includeHidden
    assert.deepEqual(catalogOf(fx, baseConfig(), { includeHidden: true, q: 'baseline' }).models.map(m => m.version), [MACRO_BASELINE])
    assert.equal(catalogOf(fx, baseConfig(), { q: 'baseline' }).models.length, 0)
    assert.ok(catalogOf(fx, baseConfig(), { q: '全市场 v3' }).models.length >= 1)
    assert.ok(catalogOf(fx, baseConfig(), { q: 'v3 evidence' }).models.some(m => m.version === V3_ALL_VERSION), 'q matches description/supports text')
    assert.ok(catalogOf(fx, baseConfig(), { family: 'fullmarket_v3' }).models.every(m => m.modelKind === 'fullmarket_v3'))
    assert.ok(catalogOf(fx, baseConfig(), { family: 'macro' }).models.every(m => m.family === 'macro'))
    assert.ok(catalogOf(fx, baseConfig(), { sourceClass: 'hidden' }).models.every(m => m.hidden === true), 'sourceClass=hidden implies hidden included')
    assert.equal(catalogOf(fx, baseConfig(), { q: 'no-such-token-xyz' }).models.length, 0)
    assert.equal(catalogOf(fx, baseConfig(), { includeHidden: true, q: 'no-such-token-xyz' }).query.matched, 0)

    // idempotent second hide
    const again = hideModel({ ...base, body: { version: MACRO_BASELINE, confirm: true } })
    assert.equal(again.ok, true)
    assert.equal(again.already_hidden, true)

    // active model cannot be hidden; loop/session/deploy untouched
    const activeHide = hideModel({ ...base, body: { version: MACRO_ACTIVE, confirm: true } })
    assert.equal(activeHide.ok, false)
    assert.equal(activeHide.code, 'active_model')
    assert.equal(activeHide.activeVersion, MACRO_ACTIVE)
    assert.match(activeHide.error, /隐藏不会停止 loop\/session/)
    assert.equal(catalogOf(fx, baseConfig(), { includeHidden: true }).models.find(m => m.version === MACRO_ACTIVE).hidden, false)
    assert.equal(deployBefore, readFileSync(fx.paths.deploy, 'utf8'))
  })
})

test('hide refuses a model used as a running retrain base (training_base), and does not stop the job', async () => {
  await withFixture(async fx => {
    const jobDir = join(fx.paths.registryRetrain ?? join(fx.stateRoot, 'state', 'yuanxi', 'model-registry', 'retrain'), 'rt-test-base')
    mkdirSync(jobDir, { recursive: true })
    writeJson(join(jobDir, 'job.json'), { id: 'rt-test-base', status: 'running', pid: process.pid, baseVersion: MACRO_BASELINE, childVersion: null, startedAt: new Date().toISOString(), family: 'macro' })
    const res = hideModel({ stateRoot: fx.stateRoot, env: {}, roots: fx.roots, body: { version: MACRO_BASELINE, confirm: true } })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'training_base')
    assert.deepEqual(res.jobs, ['rt-test-base'])
    assert.match(res.error, /等训练完成\/取消后再隐藏/)
    // job still running, base still visible
    assert.equal(util.readJsonSafe(join(jobDir, 'job.json')).value.status, 'running')
    assert.ok(byVersion(catalogOf(fx), MACRO_BASELINE), 'base remains visible (not hidden)')
  })
})

test('load: restores hidden model, is idempotent for visible, supports external copy + read-only reference, validates errors', async () => {
  await withFixture(async fx => {
    const base = { stateRoot: fx.stateRoot, env: {}, roots: fx.roots }
    // hidden -> load restores
    assert.equal(hideModel({ ...base, body: { version: MACRO_BASELINE, confirm: true } }).ok, true)
    assert.equal(byVersion(catalogOf(fx), MACRO_BASELINE), undefined)
    const restored = loadModel({ ...base, body: { version: MACRO_BASELINE } })
    assert.equal(restored.ok, true, JSON.stringify(restored))
    assert.equal(restored.loaded, true)
    assert.equal(restored.source, 'hidden')
    assert.equal(restored.hidden, false)
    assert.equal(restored.removed, false)
    assert.ok(byVersion(catalogOf(fx), MACRO_BASELINE), 'visible again after load')
    assert.equal(existsSync(join(fx.paths.registryHidden)), true)
    // already visible
    const again = loadModel({ ...base, body: { version: MACRO_BASELINE } })
    assert.equal(again.ok, true)
    assert.equal(again.already_loaded, true)
    // unknown version without path
    const unknown = loadModel({ ...base, body: { version: 'ys-macro-nope-1' } })
    assert.equal(unknown.ok, false)
    assert.equal(unknown.code, 'unknown_model')
    // missing both
    const empty = loadModel({ ...base, body: {} })
    assert.equal(empty.code, 'bad_version')

    // ---- external artifact (copy=true -> external) ----
    const extDir = join(fx.root, 'external-models')
    mkdirSync(extDir, { recursive: true })
    const extReport = join(extDir, 'ext_report.json')
    const extCkpt = join(extDir, 'ext_ckpt.pt')
    writeFileSync(extCkpt, Buffer.alloc(6000, 9))
    const raw = JSON.parse(readFileSync(fx.reports.fullmarket, 'utf8'))
    const extVersion = 'ys-macro-ext-20261218-220000'
    writeJson(extReport, { ...raw, version: extVersion, checkpoints: { ckpt: extCkpt, ckptBytes: 6000 } })

    const loaded = loadModel({ ...base, body: { reportPath: extReport, copy: true, version: extVersion, confirm: true } })
    assert.equal(loaded.ok, true, JSON.stringify(loaded))
    assert.equal(loaded.loaded, true)
    assert.equal(loaded.imported, true)
    assert.equal(loaded.origin, 'copy')
    assert.equal(loaded.copied, true)
    assert.equal(loaded.sourceClass, 'external')
    assert.equal(loaded.version, extVersion)
    assert.ok(loaded.ckptPath.startsWith(fx.paths.registryImports), 'copied into controlled imports dir')
    assert.ok(existsSync(loaded.ckptPath))
    let c = catalogOf(fx)
    let ext = byVersion(c, extVersion)
    assert.ok(ext, 'external model listed by default after load')
    assert.equal(ext.hidden, false)
    assert.equal(ext.external, true)
    assert.equal(ext.standalone, false)
    assert.equal(ext.sourceClass, 'external')
    assert.equal(ext.imported, true)
    assert.equal(ext.source.kind, 'registry-load')
    assert.ok(c.sources.classes.external.includes(extVersion))
    assert.ok(c.sources.classes.standalone.includes(extVersion) === false)
    assert.equal(ext.description.recommendedFor, 'paper')
    assert.ok(ext.ready)
    assert.equal(ext.canActivate.paper.ok, true)
    // q search finds the imported model; family filter works
    assert.ok(catalogOf(fx, baseConfig(), { q: 'ext-20261218' }).models.some(m => m.version === extVersion))
    assert.ok(catalogOf(fx, baseConfig(), { sourceClass: 'external' }).models.some(m => m.version === extVersion))

    // ---- read-only reference (copy=false -> standalone) ----
    const refVersion = 'ys-macro-ref-20261218-220100'
    const refReport = join(extDir, 'ref_report.json')
    const refCkpt = join(extDir, 'ref_ckpt.pt')
    writeFileSync(refCkpt, Buffer.alloc(6000, 4))
    writeJson(refReport, { ...raw, version: refVersion, checkpoints: { ckpt: refCkpt, ckptBytes: 6000 } })
    const ref = loadModel({ ...base, body: { reportPath: refReport, copy: false, confirm: true } })
    assert.equal(ref.ok, true, JSON.stringify(ref))
    assert.equal(ref.origin, 'reference')
    assert.equal(ref.copied, false)
    assert.equal(ref.sourceClass, 'standalone')
    assert.equal(ref.version, refVersion)
    ext = byVersion(catalogOf(fx), refVersion)
    assert.equal(ext.standalone, true)
    assert.equal(ext.external, true)
    assert.equal(ext.sourceClass, 'standalone')
    assert.equal(ext.source.origin, 'reference')
    assert.ok(catalogOf(fx, baseConfig(), { sourceClass: 'standalone' }).models.some(m => m.version === refVersion))

    // sha mismatch is rejected (same validation as import)
    const badVersion = 'ys-macro-badsha-20261218-220200'
    const badReport = join(extDir, 'bad_report.json')
    const badCkpt = join(extDir, 'bad_ckpt.pt')
    writeFileSync(badCkpt, Buffer.alloc(6000, 4))
    writeJson(badReport, { ...raw, version: badVersion, checkpoints: { ckpt: badCkpt, ckptBytes: 6000 } })
    const mismatch = loadModel({ ...base, body: { reportPath: badReport, sha256: '0'.repeat(64), confirm: true } })
    assert.equal(mismatch.ok, false)
    assert.equal(mismatch.code, 'sha256_mismatch')
    assert.equal(mismatch.loaded, false)
    assert.equal(byVersion(catalogOf(fx), badVersion), undefined)
    // bad feature contract rejected
    const badFc = join(extDir, 'badfc_report.json')
    writeJson(badFc, { ...raw, version: 'ys-macro-badfc-20261218-220300', featureContract: 'magic', checkpoints: { ckpt: refCkpt } })
    const badFcRes = loadModel({ ...base, body: { reportPath: badFc, confirm: true } })
    assert.equal(badFcRes.ok, false)
    assert.equal(badFcRes.code, 'bad_feature_contract')
  })
})

test('v3 capabilities: missing live_v3 blocks v3 only (with reason); once live_v3 exists v3_all/noattn/nochinese are paper+live eligible; noev/smoke stay blocked', async () => {
  await withFixture(async fx => {
    // no live_v3.py yet -> v3 blocked, v2 unaffected
    let c = catalogOf(fx, armedLiveConfig())
    assert.equal(c.capabilities.v3.ok, false)
    for (const v of [V3_ALL_VERSION]) {
      const m = byVersion(c, v)
      assert.ok(m, `${v} listed`)
      assert.equal(m.canActivate.paper.ok, false)
      assert.equal(m.canActivate.live.ok, false)
      assert.ok(m.canActivate.paper.reasons.some(r => /live_v3|v3 全证据模型的 live 推理循环/.test(r)), `${v} reason mentions live_v3`)
    }
    assert.equal(byVersion(c, V3_NOEV_VERSION).canActivate.paper.ok, false)
    assert.ok(byVersion(c, V3_NOEV_VERSION).canActivate.paper.reasons.some(r => /evidenceFeatureDim=0|证据特征维度为 0/.test(r)))
    assert.equal(byVersion(c, V3_SMOKE_VERSION).canActivate.paper.ok, false)
    assert.ok(byVersion(c, V3_SMOKE_VERSION).canActivate.paper.reasons.some(r => /试跑|smoke/.test(r)))
    assert.equal(byVersion(c, FMSMOKE_VERSION).canActivate.paper.ok, false)
    assert.equal(byVersion(c, FULLMARKET_VERSION).canActivate.paper.ok, true, 'v2 unaffected by v3 loop missing')

    // fake live_v3 arrives -> v3 paper+live eligible (armed config)
    const rootsV3 = { ...fx.roots, v3LivePy: join(fx.root, 'fake-v3-live.mjs') }
    writeText(rootsV3.v3LivePy, V3_LIVE_FAKE)
    c = catalogOf(fx, armedLiveConfig(), { roots: rootsV3 })
    assert.equal(c.capabilities.v3.ok, true, JSON.stringify(c.capabilities.v3))
    assert.deepEqual(c.capabilities.v3.reasons, [])
    for (const v of [V3_ALL_VERSION]) {
      const m = byVersion(c, v)
      assert.equal(m.canActivate.paper.ok, true, `${v} paper eligible`)
      assert.equal(m.canActivate.live.ok, true, `${v} live eligible when armed`)
      assert.equal(m.description.recommendedFor, 'research', 'eligible but still not recommended for live (no edge)')
      assert.equal(m.description.recommendedForLive, false)
    }
    assert.equal(byVersion(c, V3_NOEV_VERSION).canActivate.paper.ok, false)
    assert.equal(byVersion(c, V3_SMOKE_VERSION).canActivate.paper.ok, false)

    // v3 does NOT depend on the v2 live.py: remove it, keep live_v3 -> v3 still eligible, v2 blocked
    rmSync(fx.paths.livePy, { force: true })
    c = catalogOf(fx, armedLiveConfig(), { roots: rootsV3 })
    assert.equal(byVersion(c, V3_ALL_VERSION).canActivate.paper.ok, true, 'v3 uses live_v3.py, not the v2 live.py')
    assert.equal(byVersion(c, FULLMARKET_VERSION).canActivate.paper.ok, false, 'v2 still requires v2 live.py')
    // missing seed blocks v3 too
    writeText(fx.paths.livePy, '# fake')
    rmSync(fx.paths.seedDir, { recursive: true, force: true })
    c = catalogOf(fx, armedLiveConfig(), { roots: rootsV3 })
    assert.equal(byVersion(c, V3_ALL_VERSION).canActivate.paper.ok, false)
    assert.ok(byVersion(c, V3_ALL_VERSION).canActivate.paper.reasons.some(r => /种子数据不完整/.test(r)))
  })
})

test('v3 activation path: deploy is v3-shaped, loop starts via live_v3.py with --macro-state-dir/--evidence-state-dir, run.json/loop state are fullmarket_v3, rollback-friendly', async () => {
  await withFixture(async fx => {
    const rootsV3 = { ...fx.roots, v3LivePy: join(fx.root, 'fake-v3-live.mjs') }
    writeText(rootsV3.v3LivePy, V3_LIVE_FAKE)
    let fakePid = null
    try {
      const before = catalogOf(fx, baseConfig(), { roots: rootsV3 })
      const v3 = byVersion(before, V3_ALL_VERSION)
      assert.equal(v3.canActivate.paper.ok, true)
      const dep = deployFullmarketModel({ stateRoot: fx.stateRoot, entry: v3, target: 'paper', days: 3, env: {}, roots: rootsV3 })
      assert.equal(dep.ok, true, JSON.stringify(dep))
      const deploy = readDeployRaw(fx.stateRoot)
      assert.equal(deploy.active, true)
      assert.equal(deploy.version, V3_ALL_VERSION)
      assert.equal(deploy.modelKind, 'fullmarket_v3')
      assert.equal(deploy.loopKind, 'fullmarket_v3')
      assert.equal(deploy.liveLoop, 'fullmarket_v3')
      assert.equal(deploy.symbolsCount, 172)
      assert.equal(deploy.evidenceDim, 73)
      assert.equal(deploy.evidenceManifestHash, 'eee54b1c00e548848a9d923308a896225587362d')
      assert.equal(deploy.liveScript, rootsV3.v3LivePy)
      assert.equal(deploy.featureContract.name, 'all')
      assert.equal(deploy.target, 'paper')
      assert.equal(deploy.days, 3)

      const started = await startModelLoop(v3, { stateRoot: fx.stateRoot, env: {}, roots: rootsV3, target: 'paper', days: 3 })
      assert.equal(started.ok, true, JSON.stringify(started))
      fakePid = started.pid
      assert.equal(started.kind, 'fullmarket_v3')
      assert.equal(started.loopKind, 'fullmarket_v3')
      const run = util.readJsonSafe(join(fx.stateRoot, 'state', 'yuanxi', 'macro', 'live', 'run.json')).value
      assert.equal(run.loopKind, 'fullmarket_v3')
      assert.equal(run.modelKind, 'fullmarket_v3')
      assert.equal(run.modelVersion, V3_ALL_VERSION)
      assert.equal(run.liveScript, rootsV3.v3LivePy)
      assert.equal(run.args[run.args.indexOf('--macro-state-dir') + 1], fx.roots.fullmarketStateDir, 'live_v3 needs fullmarket-state (NOT ...\\cache)')
      assert.equal(run.args[run.args.indexOf('--evidence-state-dir') + 1], join(fx.stateRoot, 'state'), 'Evidence Fabric reads the D-01 state dir')
      assert.equal(run.args[run.args.indexOf('--data-dir') + 1], fx.roots.dataDir)
      assert.equal(run.args[run.args.indexOf('--ckpt') + 1], fx.ckpts.v3all)
      assert.ok(run.args.includes('--refresh-cmd'))
      assert.ok(!run.args.includes('--at'), 'no replay --at in live loop')
      assert.ok(!run.args.includes('--tag'), 'no training flags in live loop')
      assert.equal(run.command[1], rootsV3.v3LivePy, 'spawned the live_v3 script, not the v2 live.py')
      const loop = readLoopState(fx.stateRoot)
      assert.equal(loop.alive, true)
      assert.equal(loop.kind, 'fullmarket_v3')
      assert.equal(loop.modelKind, 'fullmarket_v3')
      assert.equal(loop.modelVersion, V3_ALL_VERSION)

      const after = catalogOf(fx, baseConfig(), { roots: rootsV3 })
      assert.equal(after.active, V3_ALL_VERSION)
      assert.equal(byVersion(after, V3_ALL_VERSION).active, true)
      assert.equal(byVersion(after, V3_ALL_VERSION).sourceClass, 'active')
      assert.equal(after.current.deploy.modelKind, 'fullmarket_v3')
      assert.equal(after.current.loop.kind, 'fullmarket_v3')
      // rollback target: previous version from lastActivation is not written here, but the old macro
      // entry is still ready/visible for manual rollback/activation.
      assert.equal(byVersion(after, MACRO_ACTIVE).ready, true)

      const stopped = await stopModelLoop({ stateRoot: fx.stateRoot, env: {}, waitMs: 4000 })
      assert.equal(stopped.ok, true)
      assert.equal(readLoopState(fx.stateRoot).alive, false)
      fakePid = null
    } finally {
      if (fakePid && util.isPidAlive(fakePid)) { try { process.kill(fakePid) } catch { /* ignore */ } }
      try { await stopModelLoop({ stateRoot: fx.stateRoot, env: {}, waitMs: 1200 }) } catch { /* ignore */ }
    }
  })
})

test('v2 loop args stay v2 (no --macro-state-dir / --evidence-state-dir; live.py) while v3 uses live_v3.py', async () => {
  await withFixture(async fx => {
    const rootsV2 = { ...fx.roots, livePy: join(fx.root, 'fake-v2-live.mjs') }
    writeText(rootsV2.livePy, V3_LIVE_FAKE)
    const c = catalogOf(fx, baseConfig(), { roots: rootsV2 })
    const v2 = byVersion(c, FULLMARKET_VERSION)
    let pid = null
    try {
      const started = await startModelLoop(v2, { stateRoot: fx.stateRoot, env: {}, roots: rootsV2, target: 'paper', days: 2 })
      assert.equal(started.ok, true, JSON.stringify(started))
      pid = started.pid
      assert.equal(started.kind, 'fullmarket')
      const run = util.readJsonSafe(join(fx.stateRoot, 'state', 'yuanxi', 'macro', 'live', 'run.json')).value
      assert.equal(run.loopKind, 'fullmarket')
      assert.equal(run.liveScript, rootsV2.livePy)
      assert.ok(!run.args.includes('--macro-state-dir'), 'v2 must NOT receive --macro-state-dir (collector-dev: cache\\cache breaks macro cache)')
      assert.ok(!run.args.includes('--evidence-state-dir'))
      assert.equal(readLoopState(fx.stateRoot).kind, 'fullmarket')
    } finally {
      if (pid && util.isPidAlive(pid)) { try { process.kill(pid) } catch { /* ignore */ } }
      try { await stopModelLoop({ stateRoot: fx.stateRoot, env: {}, waitMs: 1200 }) } catch { /* ignore */ }
    }
  })
})
