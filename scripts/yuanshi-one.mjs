/** YUANSHI-ONE control library: status / start / stop / train-now / config / rollback. */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { onePaths, ensureOneInit, loadOneConfig, readJsonSafe, writeJsonAtomic, oneStatusView, pidAlive, readEvolution, DEFAULT_ONE_CONFIG } from './one-core.mjs'
import { startLiveMacro, stopLiveMacro } from './yuanshi-macro-train.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const WORKER = join(HERE, 'one-evolve.mjs')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const resolveStateRoot = stateRoot => stateRoot || process.env.D01_STATE_DIR || 'C:\\Users\\peng\\.dsh\\d01-quant'

function spawnWorker(stateRoot) {
  mkdirSync(onePaths(stateRoot).one, { recursive: true })
  const args = [WORKER, '--loop', '--state-root', stateRoot]
  const child = spawn(process.execPath, args, { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', D01_STATE_DIR: stateRoot }, detached: true, stdio: 'ignore', windowsHide: true })
  try { child.unref() } catch { /* ignore */ }
  return child
}

export async function startOneEvolve({ stateRoot, enabled = true } = {}) {
  const root = resolveStateRoot(stateRoot)
  const paths = onePaths(root)
  ensureOneInit(paths)
  const config = loadOneConfig(paths)
  if (enabled === true && config.enabled === false) writeJsonAtomic(paths.config, { ...config, enabled: true })
  const st = readJsonSafe(paths.status, {}) || {}
  if (pidAlive(st.pid) && st.pid !== process.pid) return { ok: true, already_running: true, pid: st.pid, state: st.state ?? 'running' }
  try { if (existsSync(paths.stop)) unlinkSync(paths.stop) } catch { /* ignore */ }
  const child = spawnWorker(root)
  return { ok: true, pid: child.pid ?? null, started: true, already_running: false, note: '持续进化已启动；下一轮训练沿用已排定的每日窗口（重启不会重置为立即训练）' }
}

export async function stopOneEvolve({ stateRoot } = {}) {
  const root = resolveStateRoot(stateRoot)
  const paths = onePaths(root)
  ensureOneInit(paths)
  const st = readJsonSafe(paths.status, {}) || {}
  // 1.0.125: pause must be persistent. Without flipping config.enabled=false,
  // /yuanxi/one/status (autoStart) respawns the worker within seconds, so the
  // pause button appeared to do nothing. Mark paused first, then stop worker.
  try {
    const config = loadOneConfig(paths)
    if (config.enabled !== false) writeJsonAtomic(paths.config, { ...config, enabled: false, pausedAt: new Date().toISOString() })
  } catch { /* ignore */ }
  try { writeFileSync(paths.stop, `${new Date().toISOString()}\n`) } catch { /* ignore */ }
  const deadline = Date.now() + 3500
  while (Date.now() < deadline && pidAlive(st.pid)) await sleep(120)
  let forced = false
  if (pidAlive(st.pid)) {
    forced = true
    try { spawnSync('taskkill', ['/PID', String(st.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 }) } catch { /* ignore */ }
  }
  updateState(paths, { state: 'disabled', training: 'idle', pid: null, stoppedAt: new Date().toISOString(), stopReason: 'paused-by-user' })
  return { ok: true, stopped: pidAlive(st.pid) === false, forced, pid: st.pid ?? null, paused: true, note: '持续进化已暂停（不会自动重启）；原定训练时间保留，下次点击启动不会立即重训' }
}
function updateState(paths, patch) { const cur = readJsonSafe(paths.status, {}) || {}; return writeJsonAtomic(paths.status, { ...cur, ...patch, updatedAt: new Date().toISOString() }) }

export async function requestOneTrain({ stateRoot } = {}) {
  const root = resolveStateRoot(stateRoot)
  const paths = onePaths(root)
  ensureOneInit(paths)
  writeFileSync(paths.trigger, `${new Date().toISOString()}\n`)
  const st = readJsonSafe(paths.status, {}) || {}
  if (!pidAlive(st.pid)) await startOneEvolve({ stateRoot: root })
  return { ok: true, requested: true, pid: st.pid ?? null, note: '已提交一轮持续训练请求（候选在隔离目录训练；过门才自动落地）' }
}

export async function configureOne({ stateRoot, patch = {} } = {}) {
  const root = resolveStateRoot(stateRoot)
  const paths = onePaths(root)
  ensureOneInit(paths)
  const cur = loadOneConfig(paths)
  const next = { ...cur }
  for (const k of ['enabled', 'autoPromote', 'autoDeploy']) if (typeof patch[k] === 'boolean') next[k] = patch[k]
  for (const k of ['collectMs', 'trainEveryMin', 'firstTrainDelaySec', 'maxTrainBlocks', 'valGroups', 'epochs', 'maxHours', 'lr']) if (Number.isFinite(Number(patch[k])) && (Number(patch[k]) > 0 || (k === 'maxTrainBlocks' && Number(patch[k]) === 0))) next[k] = Number(patch[k])
  if (patch.holdout && typeof patch.holdout === 'object') {
    const h = { ...(cur.holdout || {}) }
    for (const k of ['trainEndDaysAgo', 'valStartDaysAgo', 'valEndDaysAgo', 'testStartDaysAgo']) if (Number.isFinite(Number(patch.holdout[k])) && Number(patch.holdout[k]) >= 0) h[k] = Number(patch.holdout[k])
    // trainEnd > valStart > valEnd > testStart >= 1 keeps train/val/test disjoint and non-empty.
    if (h.trainEndDaysAgo > h.valStartDaysAgo && h.valStartDaysAgo > h.valEndDaysAgo && h.valEndDaysAgo > h.testStartDaysAgo && h.testStartDaysAgo >= 1) next.holdout = h
  }
  if (patch.gate && typeof patch.gate === 'object') next.gate = { ...cur.gate, ...patch.gate }
  writeJsonAtomic(paths.config, next)
  if (next.enabled === false) await stopOneEvolve({ stateRoot: root })
  else {
    const st = readJsonSafe(paths.status, {}) || {}
    if (!pidAlive(st.pid)) await startOneEvolve({ stateRoot: root })
  }
  return { ok: true, config: next, note: next.enabled === false ? '持续进化已暂停（不会自动重启）' : '配置已保存' }
}

export async function rollbackOneActive({ stateRoot } = {}) {
  const root = resolveStateRoot(stateRoot)
  const paths = onePaths(root)
  ensureOneInit(paths)
  const active = readJsonSafe(paths.active, null)
  const prev = active?.previousActive
  if (!prev?.checkpoint || !existsSync(prev.checkpoint)) return { ok: false, error: '没有可回滚的旧 active（或旧 checkpoint 不存在）' }
  const prevDeploy = readJsonSafe(paths.deploy, null)
  const deploy = {
    ...(prevDeploy || {}), active: true, version: prev.version, modelVersion: prev.version,
    modelPath: prev.checkpoint, ckptPath: prev.checkpoint, modelFamily: 'fullmarket_v3', featureSet: 'all', featureContract: 'all',
    architecture: prev.architecture || 'FullMarketNetV3 ALL (434=361+73) + cross-asset attention', profiles: prev.profiles || ['4h', '8h', '12h', '24h'], profileKeys: ['4h|1', '8h|1', '12h|1', '24h|1'],
    threshold: prev.threshold ?? prevDeploy?.threshold ?? 0.02777398, updatedAt: new Date().toISOString(), source: 'one-rollback', lastDeployBy: 'one-rollback',
  }
  try { await stopLiveMacro({ stateRoot: root, env: process.env, waitMs: 3000 }) } catch { /* ignore */ }
  writeJsonAtomic(paths.deploy, deploy)
  writeJsonAtomic(paths.active, { ...prev, activatedAt: new Date().toISOString(), rollbackFrom: active.version })
  let live = null; try { live = await startLiveMacro({ stateRoot: root, env: process.env, days: 7 }) } catch (e) { live = { ok: false, error: String(e?.message ?? e) } }
  return { ok: Boolean(live?.ok), rolledBackTo: prev.version, live, note: live?.ok ? '已回滚到旧模型并重启 7 天 loop' : `已回滚 active/deploy，但 loop 启动失败：${live?.error ?? ''}` }
}

export function getOneStatus({ stateRoot, autoStart = true } = {}) {
  const root = resolveStateRoot(stateRoot)
  const paths = onePaths(root)
  ensureOneInit(paths)
  const view = oneStatusView(root)
  if (autoStart && view.enabled !== false && view.running !== true) {
    const st = readJsonSafe(paths.status, {}) || {}
    if (!pidAlive(st.pid)) { try { spawnWorker(root); view.autoStarting = true } catch { /* ignore */ } }
  }
  return view
}

export { readEvolution, copyFileSync }
