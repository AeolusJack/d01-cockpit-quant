import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { checkConsistency, checkRuntimeManifest, RUNTIME_REQUIRED } from '../scripts/consistency-check.mjs'
import { strategyArtifactHash } from '../packages/d01-quant/quant/world/strategy-evolve.js'
import { evaluationPolicy } from '../packages/d01-quant/quant/world/candidate-evaluation.js'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')
const tmp = prefix => mkdtempSync(join(tmpdir(), prefix))
const wj = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2))
const sha = b => createHash('sha256').update(b).digest('hex')

test('runtime manifest: required scripts must exist, be non-empty, and match sha256; tamper/missing fails; no manifest is explicitly skipped', () => {
  const root = tmp('one-manifest-'); const scripts = join(root, 'scripts'); mkdirSync(scripts, { recursive: true })
  const entries = RUNTIME_REQUIRED.map(name => { const b = Buffer.from(`// ${name}\nexport default 1\n`); writeFileSync(join(scripts, name), b); return { name, bytes: b.length, sha256: sha(b) } })
  writeFileSync(join(root, 'runtime-manifest.json'), JSON.stringify({ schema: 'd01.runtime-manifest.v1', builtAt: new Date().toISOString(), required: RUNTIME_REQUIRED, scripts: entries }))
  try {
    assert.equal(checkRuntimeManifest(root).ok, true)
    writeFileSync(join(scripts, 'rollback-monitor.mjs'), '// tampered\n')
    const bad = checkRuntimeManifest(root); assert.equal(bad.ok, false); assert.ok(bad.issues.some(i => i.code === 'runtime_hash_mismatch'))
    writeFileSync(join(scripts, 'rollback-monitor.mjs'), 'export default 1\n'); rmSync(join(scripts, 'self-evolve.mjs'))
    const miss = checkRuntimeManifest(root); assert.equal(miss.ok, false); assert.ok(miss.issues.some(i => i.code === 'runtime_missing_file'))
  } finally { rmSync(root, { recursive: true, force: true }) }
  const skip = checkRuntimeManifest(tmp('one-empty-')); assert.equal(skip.ok, true); assert.equal(skip.skipped, true)
})

test('champion/ONE/weights consistency: matching artifact passes; legacy missing artifactHash is backfilled only when config matches; mismatch/violations are detected', () => {
  const root = tmp('one-consistency-'); const state = join(root, 'state'); mkdirSync(state, { recursive: true })
  mkdirSync(join(state, 'yuanxi', 'one'), { recursive: true })
  mkdirSync(join(state, 'yuanxi', 'macro'), { recursive: true })
  const parent = { weights: { trend: 1.6, breakout: 1.6, reversion: 1.6, shock: 1.6, funding: 1.6, event: 1.6, capital: 1.6, antiQuant: 1.6, chan: 1.6 }, tuning: { stopMultiple: 1.35, targetMultiple: 2.1 } }
  const weights = { ...parent.weights, trend: 1.58, capital: 1.55 }; const tuning = { stopMultiple: 1.23, targetMultiple: 1.91 }
  const hash = strategyArtifactHash(weights, tuning)
  const candidate = { id: 'cand_champ', status: 'champion', promotedAt: new Date().toISOString(), parent, weights, tuning, validation: { passed: true, policy: evaluationPolicy.version, net: -1189.68, parentNet: -1258.42 } }
  wj(join(state, 'config.json'), { strategies: { ...parent, weights, tuning }, risk: {}, sizing: {}, margin: { leverage: 10 } })
  wj(join(state, 'strategy-candidates.json'), [candidate])
  const ckpt = join(root, 'one-r4.pt'); writeFileSync(ckpt, 'ckpt'); const prevCkpt = join(root, 'one-r3.pt'); writeFileSync(prevCkpt, 'prev')
  wj(join(state, 'yuanxi', 'one', 'active.json'), { version: 'one-r4', parent: 'one-r3', checkpoint: ckpt, activatedAt: new Date().toISOString(), previousActive: { version: 'one-r3', checkpoint: prevCkpt, metrics: { overallAcc: 0.5274 } }, metrics: { overallAcc: 0.5273 } })
  wj(join(state, 'yuanxi', 'macro', 'deploy.json'), { version: 'one-r4', modelPath: ckpt, active: true })
  wj(join(state, 'yuanxi', 'one', 'status.json'), { lastGate: { passed: true } })
  writeFileSync(join(state, 'yuanxi', 'one', 'evolution.jsonl'), JSON.stringify({ round: 4, accepted: true, versionAfter: 'one-r4', versionBefore: 'one-r3', gate: { passed: true } }) + '\n')
  wj(join(state, 'self-evolve.json'), { weights: { classicWeight: 0.48, modelWeight: 0.52 } })
  try {
    const legacy = checkConsistency({ stateRoot: root })
    assert.equal(legacy.ok, true, JSON.stringify(legacy.issues))
    assert.ok(legacy.backfilled.some(x => x.includes('artifactHash')))
    const after = JSON.parse(readFileSync(join(state, 'strategy-candidates.json'), 'utf8'))[0]
    assert.equal(after.artifactHash, hash); assert.equal(after.validation.artifactHash, hash)
    assert.equal(legacy.one.ok, true); assert.equal(legacy.weights.bounded, true)
    assert.ok(legacy.checks.some(c => c.code === 'champion_config_match'))
    assert.ok(legacy.checks.some(c => c.code === 'one_deploy_version_match'))
    // A rejected newest round with active kept on the previous version is
    // NORMAL under the strict gate (r6/r7); consistency must not call it drift.
    wj(join(state, 'yuanxi', 'one', 'status.json'), { lastGate: { passed: false } })
    writeFileSync(join(state, 'yuanxi', 'one', 'evolution.jsonl'), JSON.stringify({ round: 4, accepted: true, versionAfter: 'one-r4', versionBefore: 'one-r3', gate: { passed: true } }) + '\n' + JSON.stringify({ round: 5, accepted: false, candidateVersion: 'one-r5', versionAfter: 'one-r4', versionBefore: 'one-r4', gate: { passed: false } }) + '\n')
    const rejectedKept = checkConsistency({ stateRoot: root })
    assert.equal(rejectedKept.ok, true, JSON.stringify(rejectedKept.issues))
    assert.ok(rejectedKept.checks.some(c => c.code === 'one_last_gate_rejected_kept_active'), 'rejected round + unchanged active must be reported as normal')
    // But if the rejected candidate somehow became active, that must fail.
    const activeRej = JSON.parse(readFileSync(join(state, 'yuanxi', 'one', 'active.json'), 'utf8'))
    wj(join(state, 'yuanxi', 'one', 'active.json'), { ...activeRej, version: 'one-r5' })
    wj(join(state, 'yuanxi', 'macro', 'deploy.json'), { version: 'one-r5', modelPath: ckpt, active: true })
    const rejActive = checkConsistency({ stateRoot: root })
    assert.ok(rejActive.issues.some(i => i.code === 'one_last_gate_failed'), 'rejected candidate active must be flagged')
    wj(join(state, 'yuanxi', 'one', 'active.json'), activeRej)
    wj(join(state, 'yuanxi', 'macro', 'deploy.json'), { version: 'one-r4', modelPath: ckpt, active: true })
    wj(join(state, 'yuanxi', 'one', 'status.json'), { lastGate: { passed: true } })
    writeFileSync(join(state, 'yuanxi', 'one', 'evolution.jsonl'), JSON.stringify({ round: 4, accepted: true, versionAfter: 'one-r4', versionBefore: 'one-r3', gate: { passed: true } }) + '\n')
    // config drift = "validated object != deployed object"
    wj(join(state, 'config.json'), { strategies: { ...parent, weights: { ...weights, trend: 1.7 }, tuning }, risk: {}, sizing: {}, margin: { leverage: 10 } })
    const drift = checkConsistency({ stateRoot: root })
    assert.equal(drift.ok, false); assert.ok(drift.issues.some(i => i.code === 'champion_config_mismatch'))
    // restore config; validation artifact mismatch must be flagged even if config matches
    wj(join(state, 'config.json'), { strategies: { ...parent, weights, tuning }, risk: {}, sizing: {}, margin: { leverage: 10 } })
    const cands = JSON.parse(readFileSync(join(state, 'strategy-candidates.json'), 'utf8')); cands[0].validation.artifactHash = 'deadbeef'; wj(join(state, 'strategy-candidates.json'), cands)
    const tamper = checkConsistency({ stateRoot: root }); assert.equal(tamper.ok, false); assert.ok(tamper.issues.some(i => i.code === 'validation_artifact_mismatch'))
    // ONE deploy/evolution/checkpoint mismatches
    cands[0].validation.artifactHash = hash; wj(join(state, 'strategy-candidates.json'), cands)
    wj(join(state, 'yuanxi', 'macro', 'deploy.json'), { version: 'one-r3', modelPath: ckpt, active: true })
    writeFileSync(join(state, 'yuanxi', 'one', 'evolution.jsonl'), JSON.stringify({ round: 4, accepted: true, versionAfter: 'one-r5', gate: { passed: true } }) + '\n')
    wj(join(state, 'yuanxi', 'one', 'active.json'), { version: 'one-r4', checkpoint: join(root, 'missing.pt'), previousActive: { version: 'one-r3', checkpoint: prevCkpt }, metrics: {} })
    const oneBad = checkConsistency({ stateRoot: root })
    assert.ok(oneBad.issues.some(i => i.code === 'one_deploy_version_mismatch'))
    assert.ok(oneBad.issues.some(i => i.code === 'one_checkpoint_missing'))
    assert.ok(oneBad.issues.some(i => i.code === 'one_evolution_active_mismatch'))
    wj(join(state, 'self-evolve.json'), { weights: { classicWeight: 0.8, modelWeight: 0.2 } })
    assert.ok(checkConsistency({ stateRoot: root }).issues.some(i => i.code === 'weights_out_of_bounds'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('engineering wiring: build runtime manifest + new scripts; installer process detection/cleanup/verification; consistency+rollback endpoints/scheduler; self-evo error/retry/loading and consistency UI', () => {
  const build = read('../apps/desktop/build.mjs')
  assert.match(build, /'rollback-monitor\.mjs', 'rollback-rules\.mjs', 'consistency-check\.mjs'/)
  assert.match(build, /runtime-manifest\.json/)
  assert.match(build, /runtime script missing after copy/)
  assert.match(build, /throw new Error\(`runtime script copy\/manifest failed/)
  const mi = read('../apps/desktop/scripts/make-installer.mjs')
  assert.match(mi, /d01Pids\(\)/)
  assert.match(mi, /--keep-app/)
  assert.match(mi, /taskkill\.exe/)
  assert.match(mi, /D-01-Cockpit-Setup-\$\{version\}\.exe/)
  assert.match(mi, /清理旧构建产物/)
  assert.match(mi, /安装器构建校验失败/)
  assert.match(mi, /size < 50 \* 1024 \* 1024/)
  assert.match(mi, /latest\.yml 不是 \$\{version\}/)
  const checker = read('../scripts/check-runtime-manifest.mjs')
  assert.match(checker, /checkRuntimeManifest\(runtime\)/)
  assert.match(checker, /process\.exit\(result\.ok \? 0 : 1\)/)
  const index = read('../packages/d01-quant/index.js')
  assert.match(index, /endpoint\('evolution\/consistency'/)
  assert.match(index, /endpoint\('evolution\/consistency\/tick'/)
  assert.match(index, /runConsistencyCheck\(\{ stateRoot: stateRoot\(\), runtimeRoot: join\(import\.meta\.dirname, '\.\.', '\.\.'\) \}\)/)
  const se = read('../scripts/self-evolve.mjs')
  assert.match(se, /readJson\(join\(p\.stateRoot, 'state', 'consistency\.json'\), null\)/)
  assert.match(se, /一致性检查：\$\{consText\}/)
  const client = read('../packages/d01-quant/client.js')
  assert.match(client, /'data-selfevo-state': err \? 'error' : 'loading'/)
  assert.match(client, /'data-selfevo-retry': 'true'/)
  assert.match(client, /'data-consistency': 'true'/)
  assert.match(client, /kind === 'rollback' \? '回滚监控' : kind === 'consistency' \? '一致性'/)
  assert.match(client, /一致性检查 /)
  const cc = read('../scripts/consistency-check.mjs')
  assert.match(cc, /champion_config_mismatch/)
  assert.match(cc, /validation_artifact_mismatch/)
  assert.match(cc, /champion_hash_backfilled/)
  assert.match(cc, /one_deploy_version_mismatch/)
  assert.match(cc, /weights_out_of_bounds/)
  assert.match(cc, /runtime_hash_mismatch/)
  const selftest = read('../packages/d01-quant/quant/world/strategy-evolve.js')
  assert.match(selftest, /export function strategyArtifactHash/)
  assert.match(selftest, /验证对象与落地对象不一致（artifactHash 不同）/)
  assert.match(selftest, /result\.artifactHash = strategyArtifactHash/)
})
