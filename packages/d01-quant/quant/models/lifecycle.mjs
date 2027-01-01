/**
 * Model lifecycle: soft-hide (移除/隐藏) + load/restore + external load + detail
 * (task-53).
 *
 * Hiding NEVER deletes checkpoints/reports/sidecars/lineage and never stops a
 * session or loop. It only records the version in
 * `<state>/yuanxi/model-registry/hidden.json`; the default catalog omits it
 * (`?includeHidden=1` / `?q=` shows it with `hidden:true`). The active model
 * and any model currently used as a retrain base cannot be hidden (explicit
 * `active_model` / `training_base` errors — nothing is stopped).
 *
 * Loading either un-hides a hidden version or imports an external/standalone
 * artifact through the same validation as `importModel` (sha256, fields,
 * feature contract; copy=true default, copy=false = read-only reference).
 */
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  isPidAlive,
  isSafeVersion,
  isoOf,
  readHiddenMap,
  readJsonSafe,
  statePaths,
  writeHiddenMap,
} from './util.mjs'
import { buildModelCatalog } from './catalog.mjs'
import { appendModelAudit, importModel } from './registry.mjs'
import { readDeployRaw } from './loops.mjs'

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra }
}

/** Read retrain job files (job.json) without importing training.mjs (avoids a cycle). */
export function readRetrainJobFiles(stateRoot) {
  const dir = statePaths(stateRoot).registryRetrain
  let names = []
  try {
    names = readdirSync(dir, { withFileTypes: true }).filter(item => item.isDirectory()).map(item => item.name).sort()
  } catch { names = [] }
  const out = []
  for (const name of names) {
    const job = readJsonSafe(join(dir, name, 'job.json'), null).value
    if (job && typeof job === 'object' && !Array.isArray(job)) out.push({ dir: join(dir, name), name, job })
  }
  return out
}

/** Running retrain jobs that use `version` as their base (hide must refuse). */
export function retrainJobsUsingBase(stateRoot, version, now = Date.now()) {
  return readRetrainJobFiles(stateRoot).filter(({ job }) => {
    if (job.baseVersion !== version) return false
    if (job.status !== 'running') return false
    const pid = Number(job.pid)
    const alive = Number.isInteger(pid) && pid > 0 && isPidAlive(pid)
    const startedAt = Date.parse(job.startedAt ?? '')
    const recent = Number.isFinite(startedAt) && now - startedAt < 30 * 60 * 1000
    return alive || (pid <= 0 && recent) || (job.stalePidOk === true && recent)
  }).map(item => item.job)
}

function audit(stateRoot, record) {
  try { appendModelAudit(stateRoot, { at: isoOf(), ...record }) } catch { /* audit must not hide results */ }
}

function execution(deps, event) {
  try { deps?.logEvent?.({ at: isoOf(), kind: 'yuanxi', ...event }) } catch { /* best effort */ }
}

/**
 * Soft-hide a model: write hidden.json only. Refuses the active model and any
 * model currently used as a retrain base.
 * body: {version, confirm:true, reason?}
 */
export function hideModel({ stateRoot, env = process.env, roots = {}, body = {}, now = Date.now(), deps = {} } = {}) {
  const at = isoOf(now)
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const version = String(input.version ?? '').trim()
  const reject = (code, error, extra = {}) => {
    audit(stateRoot, { action: 'hide', phase: 'rejected', version: version || null, code, error: String(error).slice(0, 300) })
    execution(deps, { action: 'model-hide', status: 'warn', note: `rejected ${code}: ${String(error).slice(0, 160)}` })
    return fail(code, error, extra)
  }
  if (input.confirm !== true) return reject('confirm_required', '隐藏模型需要 confirm:true（软移除：只从默认列表隐藏，不删除任何文件、不停 loop）', { requiresConfirm: true })
  if (!version) return reject('bad_version', '缺少 version')
  if (!isSafeVersion(version)) return reject('bad_version', `版本名不合法：${version}`)
  // A model used as the base of a running retrain is refused with the more
  // specific training_base reason even when it is also the active model.
  const using = retrainJobsUsingBase(stateRoot, version, now)
  if (using.length) {
    return reject('training_base', `模型 ${version} 正被继续训练任务用作基座（job ${using.map(j => j.id).slice(0, 3).join(', ')}）；请等训练完成/取消后再隐藏`, { jobs: using.map(j => j.id), hint: 'finish or cancel the retrain job first' })
  }
  const deploy = readDeployRaw(stateRoot)
  const activeVersion = deploy?.active === true && deploy?.version ? String(deploy.version) : null
  if (activeVersion === version) {
    return reject('active_model', `模型 ${version} 是当前 active 模型；隐藏不会停止 loop/session，请先「用于模拟盘/用于实盘」切到其它模型或回滚后再隐藏`, {
      hint: 'active model cannot be hidden; switch or roll back first (loop/session are never stopped by hide)',
      activeVersion, previousVersion: null,
    })
  }
  let catalog
  try {
    catalog = buildModelCatalog({ stateRoot, env, roots, includeHidden: true, config: deps.getConfig ? deps.getConfig() : {} })
  } catch (error) {
    return reject('hide_failed', `读取模型目录失败：${String(error?.message ?? error)}`)
  }
  const entry = (catalog.models ?? []).find(item => item.version === version)
  if (!entry) return reject('unknown_model', `模型 ${version} 不在目录中`, { available: (catalog.models ?? []).map(m => m.version) })
  const hidden = readHiddenMap(stateRoot)
  if (hidden[version]) {
    audit(stateRoot, { action: 'hide', phase: 'ok', version, already_hidden: true })
    return { ok: true, version, hidden: true, removed: true, already_hidden: true, hiddenAt: hidden[version].hiddenAt, filesKept: true, note: '模型此前已隐藏；文件与回滚不受影响' }
  }
  hidden[version] = { hiddenAt: at, hiddenReason: input.reason != null ? String(input.reason).slice(0, 200) : null, by: 'operator' }
  writeHiddenMap(stateRoot, hidden)
  audit(stateRoot, { action: 'hide', phase: 'ok', version, hiddenAt: at, filesKept: true })
  execution(deps, { action: 'model-hide', status: 'ok', note: `隐藏 ${version}（软移除；文件/lineage 保留，未停 loop/session）` })
  return {
    ok: true, version, hidden: true, removed: true, hiddenAt: at, hiddenReason: hidden[version].hiddenReason, filesKept: true,
    note: '已从默认目录隐藏（软移除）：ckpt/report/sidecar/lineage 全部保留、不影响回滚；用「加载」可恢复，?includeHidden=1 可查看',
  }
}

/**
 * Load a model:
 *   - {version} for a hidden model -> un-hide (no files touched)
 *   - {version} for an already visible model -> already_loaded
 *   - {reportPath?|sidecarPath?|ckptPath?|path?, version?, family?, label?, copy?, overwrite?, sha256?}
 *       -> external/standalone import through the validated importModel path
 *         (copy default true; copy:false = read-only reference = standalone)
 */
export function loadModel({ stateRoot, env = process.env, roots = {}, body = {}, now = Date.now(), deps = {} } = {}) {
  const at = isoOf(now)
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const version = input.version !== undefined && input.version !== null ? String(input.version).trim() : ''
  const hasPath = ['path', 'reportPath', 'sidecarPath', 'ckptPath', 'ckpt', 'report', 'sidecar', 'sourcePath'].some(key => typeof input[key] === 'string' && input[key].trim())
  const reject = (code, error, extra = {}) => {
    audit(stateRoot, { action: 'load', phase: 'rejected', version: version || null, code, error: String(error).slice(0, 300) })
    execution(deps, { action: 'model-load', status: 'warn', note: `rejected ${code}: ${String(error).slice(0, 160)}` })
    return fail(code, error, extra)
  }

  if (!hasPath) {
    if (!version) return reject('bad_version', '加载需要 version（恢复隐藏模型）或 reportPath/sidecarPath/ckptPath/path（加载外部/独立模型）')
    if (!isSafeVersion(version)) return reject('bad_version', `版本名不合法：${version}`)
    const hidden = readHiddenMap(stateRoot)
    if (hidden[version]) {
      // Confirm the artifact still exists so the caller knows whether the restored
      // row will actually appear; still un-hide even if the file vanished.
      let catalog = null
      try { catalog = buildModelCatalog({ stateRoot, env, roots, includeHidden: true, config: deps.getConfig ? deps.getConfig() : {} }) } catch { catalog = null }
      const entry = (catalog?.models ?? []).find(item => item.version === version) ?? null
      delete hidden[version]
      writeHiddenMap(stateRoot, hidden)
      audit(stateRoot, { action: 'load', phase: 'ok', version, source: 'hidden', artifactFound: Boolean(entry) })
      execution(deps, { action: 'model-load', status: 'ok', note: `恢复隐藏模型 ${version}${entry ? '' : '（未找到对应文件）'}` })
      return {
        ok: true, loaded: true, version, hidden: false, removed: false, source: 'hidden', loadedAt: at,
        artifactFound: Boolean(entry), sourceClass: entry?.sourceClass ?? null,
        ...(entry ? {} : { warnings: ['隐藏记录已清除，但当前未找到该版本的文件（可能已删除或路径变化）；请用 import/load 重新提供路径'] }),
      }
    }
    let catalog = null
    try { catalog = buildModelCatalog({ stateRoot, env, roots, includeHidden: true, config: deps.getConfig ? deps.getConfig() : {} }) } catch { catalog = null }
    const entry = (catalog?.models ?? []).find(item => item.version === version)
    if (entry) {
      audit(stateRoot, { action: 'load', phase: 'ok', version, source: 'already-visible' })
      return { ok: true, loaded: true, already_loaded: true, version, hidden: false, removed: false, source: 'already-visible', sourceClass: entry.sourceClass ?? null }
    }
    return reject('unknown_model', `模型 ${version} 不存在：不在扫描/导入列表，也不在隐藏列表。外部/独立训练模型请传 reportPath/sidecarPath/ckptPath/path（可带 version/family）`, { hint: 'pass reportPath/sidecarPath/ckptPath/path for external artifacts' })
  }

  // External / standalone artifact -> validated import (same checks as /import).
  const importBody = { ...input, sourceKind: 'load' }
  delete importBody.confirm
  let result
  try {
    result = importModel({ stateRoot, env, roots, body: importBody, now })
  } catch (error) {
    return reject('load_failed', `加载外部模型失败：${String(error?.message ?? error)}`)
  }
  if (!result || result.ok !== true) {
    audit(stateRoot, { action: 'load', phase: 'rejected', version: result?.version ?? version ?? null, code: result?.code ?? 'load_failed', error: String(result?.error ?? '').slice(0, 300) })
    execution(deps, { action: 'model-load', status: 'warn', note: `rejected ${result?.code ?? 'load_failed'}: ${String(result?.error ?? '').slice(0, 140)}` })
    return { ...(result ?? { ok: false, code: 'load_failed', error: '加载失败' }), loaded: false }
  }
  // Loading an external artifact with a previously hidden version also un-hides it.
  const hidden = readHiddenMap(stateRoot)
  if (hidden[result.version]) {
    delete hidden[result.version]
    writeHiddenMap(stateRoot, hidden)
  }
  const sourceClass = result.origin === 'reference' ? 'standalone' : 'external'
  audit(stateRoot, { action: 'load', phase: 'ok', version: result.version, source: 'external', origin: result.origin, copied: result.copied, sha256: result.sha256 })
  execution(deps, { action: 'model-load', status: 'ok', note: `加载外部模型 ${result.version}（${result.copied ? 'copy 受控目录' : '只读引用 standalone'}；sha ${String(result.sha256 ?? '').slice(0, 12)}…）` })
  return {
    ok: true, loaded: true, imported: true, version: result.version, origin: result.origin, copied: result.copied,
    sha256: result.sha256, already_registered: result.already_registered === true,
    sourceClass, family: result.family, modelKind: result.modelKind, label: result.label,
    ckptPath: result.ckptPath, reportPath: result.reportPath ?? null, sidecarPath: result.sidecarPath ?? null,
    warnings: result.warnings ?? [], model: result.model, loadedAt: at, hidden: false, removed: false,
    note: result.copied ? '已复制进受控目录 imports/<version>/（external）' : '只读引用原文件（standalone）；文件被替换时 sha256 校验会拒绝接入',
  }
}

/** Detail view for one model (+ related lineage/retrain jobs). */
export function getModelDetail({ stateRoot, env = process.env, roots = {}, version, includeHidden = true, config = {}, now = Date.now() } = {}) {
  const v = String(version ?? '').trim()
  if (!v) return fail('bad_version', '缺少 version')
  if (!isSafeVersion(v)) return fail('bad_version', `版本名不合法：${v}`)
  const catalog = buildModelCatalog({ stateRoot, env, roots, includeHidden: includeHidden !== false, config, now })
  const model = (catalog.models ?? []).find(item => item.version === v) ?? null
  if (!model) return fail('unknown_model', `模型 ${v} 不在目录中（若已隐藏请传 includeHidden=1 或先 load）`, { available: (catalog.models ?? []).map(m => m.version) })
  const children = (catalog.models ?? []).filter(item => item.version !== v && (item.parent === v || item.lineage?.baseVersion === v)).map(item => ({
    version: item.version, label: item.label, family: item.family, modelKind: item.modelKind, state: item.state,
    ready: item.ready, hidden: item.hidden, gate: item.gate ?? null, createdAt: item.createdAt ?? null,
    autoPromoted: item.autoPromoted === true, lineage: item.lineage ?? null,
  }))
  const retrainJobs = readRetrainJobFiles(stateRoot)
    .filter(({ job }) => job.baseVersion === v || job.childVersion === v)
    .map(({ job }) => ({ id: job.id, status: job.status, state: job.state ?? null, baseVersion: job.baseVersion, childVersion: job.childVersion, trigger: job.trigger ?? 'manual', startedAt: job.startedAt ?? null, finishedAt: job.finishedAt ?? null, gate: job.gate ?? null, promotion: job.promotion ?? null }))
  return {
    ok: true,
    version: v,
    model,
    description: model.description,
    related: {
      parent: model.parent ?? null,
      children,
      active: model.active === true,
      previous: model.previous === true,
      hidden: model.hidden === true,
      sourceClass: model.sourceClass ?? null,
      external: model.external === true,
      standalone: model.standalone === true,
      lineage: model.lineage ?? null,
    },
    retrainJobs,
    generatedAt: isoOf(now),
  }
}

export { resolve as resolvePath }
