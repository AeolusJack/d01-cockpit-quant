/**
 * Consistency checks (1.0.96).
 *
 * The 1.0.92 incident: a candidate had weights={} in its validation replay but
 * was promoted against the 1.6 parent, so the object that was validated and the
 * object that went live were not the same artifact. This module makes that
 * failure mode explicit and machine-checkable:
 *   - classic champion: validation passed + current validation policy +
 *     validation.artifactHash === champion.artifactHash === hash(weights,tuning)
 *     === hash(config.strategies.{weights,tuning}); legacy missing hashes are
 *     backfilled ONLY when config already matches;
 *   - ONE: active.version === deploy.version, checkpoint exists, latest accepted
 *     evolution round matches active, previousActive checkpoint exists,
 *     lastGate passed;
 *   - self-evolve weights are bounded 0.35–0.65 and sum to 1;
 *   - runtime manifest: required scripts exist & sha256 matches (installed app);
 *   - optional rollback monitor state is coherent.
 * Writes state/consistency.json; never changes weights/models by itself (apart
 * from backfilling legacy artifact hashes on an otherwise consistent champion).
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { strategyArtifactHash } from '../packages/d01-quant/quant/world/strategy-evolve.js'
import { evaluationPolicy } from '../packages/d01-quant/quant/world/candidate-evaluation.js'

export const RUNTIME_REQUIRED = Object.freeze(['one-core.mjs', 'one-evolve.mjs', 'one-gate.mjs', 'yuanshi-one.mjs', 'self-evolve.mjs', 'rollback-monitor.mjs', 'rollback-rules.mjs', 'consistency-check.mjs', 'audit-classic-robustness.mjs'])
const readJson = (f, fb = null) => { try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return fb } }
const writeJson = (f, v) => { try { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(v, null, 2)) } catch { /* best effort */ } return v }
const sha = buf => createHash('sha256').update(buf).digest('hex')
const same = (a, b) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {})

export function checkRuntimeManifest(runtimeRoot) {
  const file = join(runtimeRoot, 'runtime-manifest.json')
  if (!existsSync(file)) return { ok: true, skipped: true, note: '未找到 runtime-manifest.json（开发仓库/旧构建），跳过运行时清单校验。' }
  const issues = []
  let manifest
  try { manifest = JSON.parse(readFileSync(file, 'utf8')) } catch (e) { return { ok: false, issues: [{ code: 'manifest_parse', message: `runtime-manifest.json 无法解析：${String(e?.message ?? e)}` }] } }
  const listed = new Map((manifest.scripts ?? []).map(s => [s.name, s]))
  for (const name of [...new Set([...(manifest.required ?? []), ...RUNTIME_REQUIRED])]) {
    const entry = listed.get(name)
    const path = join(runtimeRoot, 'scripts', name)
    if (!entry) { issues.push({ code: 'manifest_missing_entry', message: `清单缺少必需脚本 ${name}` }); continue }
    if (!existsSync(path)) { issues.push({ code: 'runtime_missing_file', message: `运行时缺少脚本 ${name}` }); continue }
    const stat = readFileSync(path)
    if (entry.sha256 && sha(stat) !== entry.sha256) issues.push({ code: 'runtime_hash_mismatch', message: `运行时脚本 ${name} 的 sha256 与清单不一致` })
    if (stat.length === 0) issues.push({ code: 'runtime_empty_file', message: `运行时脚本 ${name} 为空` })
  }
  return { ok: issues.length === 0, manifest: { builtAt: manifest.builtAt ?? null, required: manifest.required ?? [], scripts: (manifest.scripts ?? []).length }, issues }
}

export function checkConsistency({ stateRoot = process.env.D01_STATE_DIR || join(homedir(), '.dsh', 'd01-quant'), runtimeRoot = null } = {}) {
  const state = join(stateRoot, 'state')
  const cfg = readJson(join(state, 'config.json'), {}) || {}
  const candidates = Array.isArray(readJson(join(state, 'strategy-candidates.json'), [])) ? readJson(join(state, 'strategy-candidates.json'), []) : []
  const one = readJson(join(state, 'yuanxi', 'one', 'active.json'), null)
  // ONE deploy lives with the macro live loop (state/yuanxi/macro/deploy.json),
  // not in yuanxi/one/ — checking the wrong path made every ONE consistency
  // report say deploy.version=—. Keep reading the real deploy file.
  const deploy = readJson(join(state, 'yuanxi', 'macro', 'deploy.json'), null)
  const oneStatus = readJson(join(state, 'yuanxi', 'one', 'status.json'), {}) || {}
  let rounds = []
  try { rounds = readFileSync(join(state, 'yuanxi', 'one', 'evolution.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean) } catch { rounds = [] }
  const self = readJson(join(state, 'self-evolve.json'), null)
  const issues = []
  const checks = []
  let backfilled = []
  const add = (scope, code, message, severity = 'error') => issues.push({ scope, code, message, severity })
  const ok = (scope, code, detail) => checks.push({ scope, code, ok: true, detail })

  // ---- classic champion artifact identity ----
  const champion = candidates.find(c => c && c.status === 'champion') ?? null
  let classic = { championId: null, ok: true }
  if (champion) {
    const weights = champion.weights ?? {}; const tuning = champion.tuning ?? {}
    const hash = strategyArtifactHash(weights, tuning)
    const cfgHash = strategyArtifactHash(cfg.strategies?.weights ?? {}, cfg.strategies?.tuning ?? {})
    const configMatches = same(weights, cfg.strategies?.weights) && same(tuning, cfg.strategies?.tuning)
    const validationPassed = champion.validation?.passed === true
    const policyCurrent = champion.validation?.policy === evaluationPolicy.version
    const valHash = champion.validation?.artifactHash ?? null
    if (!configMatches) add('classic', 'champion_config_mismatch', `champion ${champion.id} 的 weights/tuning 与当前 config.strategies 不一致（champion ${hash}，config ${cfgHash}）→ 可能“验证对象≠落地对象”，需人工/回滚核查。`)
    else ok('classic', 'champion_config_match', `champion weights/tuning 与 config 一致（hash ${hash.slice(0, 10)}）`)
    if (!validationPassed) add('classic', 'champion_validation_not_passed', `champion ${champion.id} 的 validation.passed 不是 true。`)
    else ok('classic', 'champion_validation_passed', 'champion validation.passed=true')
    if (!policyCurrent) add('classic', 'champion_policy_old', `champion 的 validation.policy=${champion.validation?.policy ?? '—'}，当前验证协议=${evaluationPolicy.version}；旧协议证据仅作历史，不能当作当前协议通过。`, 'warn')
    else ok('classic', 'champion_policy_current', `验证协议 ${evaluationPolicy.version}`)
    if (valHash && valHash !== hash) add('classic', 'validation_artifact_mismatch', `champion ${champion.id} 的 validation.artifactHash=${valHash} 与当前 artifact ${hash} 不一致。`)
    else if (valHash) ok('classic', 'validation_artifact_match', `validation.artifactHash 与 champion artifact 一致（${hash.slice(0, 10)}）`)
    if (champion.artifactHash && champion.artifactHash !== hash) add('classic', 'champion_artifact_mismatch', `champion.artifactHash=${champion.artifactHash} 与当前 weights/tuning hash ${hash} 不一致。`)
    // Legacy backfill: only when config already matches; record the backfill.
    if (configMatches && (!valHash || !champion.artifactHash)) {
      const all = readJson(join(state, 'strategy-candidates.json'), []) || []
      const cur = all.find(c => c.id === champion.id)
      if (cur) {
        cur.artifactHash = cur.artifactHash ?? hash
        cur.validation = cur.validation ?? {}
        cur.validation.artifactHash = cur.validation.artifactHash ?? hash
        if (champion.validation?.policy === evaluationPolicy.version) { cur.validation.artifactHash = hash; writeJson(join(state, 'strategy-candidates.json'), all); backfilled.push(`champion ${champion.id} artifactHash→${hash.slice(0, 10)}`); ok('classic', 'champion_hash_backfilled', `旧 champion 缺少 artifactHash；已验证 config 与权重/tuning 一致后回填 ${hash.slice(0, 10)}`) }
      }
    }
    classic = { championId: champion.id, promotedAt: champion.promotedAt ?? null, artifactHash: hash, configMatches, validationPassed, policyCurrent, validationArtifactHash: valHash, ok: !issues.some(i => i.scope === 'classic' && i.severity === 'error') }
  } else {
    classic = { championId: null, ok: true, note: '当前没有 champion（未晋级或已回滚）。' }
  }

  // ---- ONE active/deploy/evolution identity ----
  let oneView = { activeVersion: one?.version ?? null, ok: true }
  if (one?.version) {
    const checkpoint = one.checkpoint ?? deploy?.modelPath ?? deploy?.ckptPath ?? null
    const deployVersion = deploy?.version ?? deploy?.modelVersion ?? null
    if (deployVersion !== one.version) add('one', 'one_deploy_version_mismatch', `deploy.version=${deployVersion ?? '—'} ≠ active.version=${one.version}。`)
    else ok('one', 'one_deploy_version_match', `active.version = deploy.version = ${one.version}`)
    if (!checkpoint || !existsSync(checkpoint)) add('one', 'one_checkpoint_missing', `active checkpoint 不存在：${checkpoint ?? '—'}`)
    else ok('one', 'one_checkpoint_exists', checkpoint)
    const lastAccepted = [...rounds].reverse().find(r => r?.accepted === true)
    if (lastAccepted && lastAccepted.versionAfter && lastAccepted.versionAfter !== one.version) add('one', 'one_evolution_active_mismatch', `最近 accepted 轮 versionAfter=${lastAccepted.versionAfter} ≠ active.version=${one.version}。`)
    else if (lastAccepted) ok('one', 'one_evolution_matches_active', `最近 accepted 轮 R${lastAccepted.round} → ${one.version}`)
    if (oneStatus.lastGate && oneStatus.lastGate.passed === false) {
      // A rejected latest round is NORMAL after the 1.0.97 strict gate: the
      // candidate is rejected and active intentionally stays on the previous
      // version. Only flag it if the rejected candidate is actually active.
      const latestRound = [...rounds].sort((a, b) => Number(b?.round ?? 0) - Number(a?.round ?? 0))[0] ?? null
      const failedCandidate = latestRound?.candidateVersion ?? null
      if (failedCandidate && failedCandidate === one.version) add('one', 'one_last_gate_failed', `status.lastGate.passed=false，但被拒候选 ${failedCandidate} 仍是 active。`)
      else if (latestRound?.accepted === true) add('one', 'one_last_gate_inconsistent', `status.lastGate.passed=false，但最近一轮 R${latestRound.round} 记录 accepted=true。`)
      else ok('one', 'one_last_gate_rejected_kept_active', `最近一轮 R${latestRound?.round ?? '?'}（候选 ${failedCandidate ?? '—'}）未过门控，已拒绝；active 保持 ${one.version}，未部署被拒候选。`)
    }
    const prev = one.previousActive
    if (prev?.checkpoint && !existsSync(prev.checkpoint)) add('one', 'one_previous_checkpoint_missing', `previousActive checkpoint 不存在：${prev.checkpoint}`, 'warn')
    else if (prev?.version) ok('one', 'one_previous_available', `previousActive ${prev.version} 可用于回滚`)
    oneView = { activeVersion: one.version, parent: one.parent ?? null, activatedAt: one.activatedAt ?? null, deployVersion, checkpointExists: Boolean(checkpoint && existsSync(checkpoint)), previousActive: prev?.version ?? null, lastAcceptedRound: lastAccepted?.round ?? null, metrics: one.metrics ?? null, ok: !issues.some(i => i.scope === 'one' && i.severity === 'error') }
  } else oneView = { activeVersion: null, ok: true, note: '当前没有 active ONE 模型。' }

  // ---- coordination weights ----
  let weights = null
  if (self?.weights) {
    const wc = Number(self.weights.classicWeight), wm = Number(self.weights.modelWeight)
    const sum = wc + wm
    const bounded = Number.isFinite(wc) && Number.isFinite(wm) && wc >= 0.35 - 1e-9 && wc <= 0.65 + 1e-9 && wm >= 0.35 - 1e-9 && wm <= 0.65 + 1e-9 && Math.abs(sum - 1) < 1e-6
    if (!bounded) add('weights', 'weights_out_of_bounds', `协调权重 classic=${wc}/model=${wm}（和 ${sum.toFixed(4)}）超出 0.35–0.65 或和≠1。`)
    else ok('weights', 'weights_bounded', `classic ${wc.toFixed(2)} / model ${wm.toFixed(2)}，和 1.000，边界 0.35–0.65`)
    weights = { classicWeight: wc, modelWeight: wm, bounded }
  }

  // ---- runtime manifest ----
  const runtime = runtimeRoot ? checkRuntimeManifest(runtimeRoot) : { ok: true, skipped: true, note: '未指定 runtimeRoot；跳过运行清单校验。' }
  for (const it of runtime.issues ?? []) add('runtime', it.code, it.message)
  if (!runtime.skipped) {
    if (runtime.ok) ok('runtime', 'manifest_ok', `运行时清单 ${runtime.manifest?.scripts ?? 0} 个脚本 sha256 全部匹配`)
  }

  const okAll = !issues.some(i => i.severity === 'error')
  return { at: new Date().toISOString(), ok: okAll, issues, checks, backfilled, classic, one: oneView, weights, runtime }
}

export function consistencyStatus(stateRoot) {
  const st = readJson(join(stateRoot, 'state', 'consistency.json'), null)
  return st ?? { ok: null, status: 'not_run', issues: [], note: '一致性检查尚未运行；将在下一个 5 分钟调度后写入。' }
}

export function runConsistencyCheck({ stateRoot = process.env.D01_STATE_DIR || join(homedir(), '.dsh', 'd01-quant'), runtimeRoot = null, persist = true } = {}) {
  const out = checkConsistency({ stateRoot, runtimeRoot })
  if (persist) try { mkdirSync(join(stateRoot, 'state'), { recursive: true }); writeFileSync(join(stateRoot, 'state', 'consistency.json'), JSON.stringify(out, null, 2)) } catch { /* best effort */ }
  return out
}

export default { checkConsistency, runConsistencyCheck, consistencyStatus, checkRuntimeManifest, RUNTIME_REQUIRED }
