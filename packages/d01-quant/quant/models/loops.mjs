/**
 * Inference-loop + deploy-file orchestration for model activation (task-47).
 *
 * Two loop families share the same `state/yuanxi/macro` namespace and the same
 * `live/run.json` pid contract:
 *   - macro (old 4-coin / ys-macro-*): started via scripts/yuanshi-macro-train.mjs
 *     startLiveMacro (live.py run); deploy written by deployMacro.
 *   - fullmarket (172 OKX perps): started here as
 *     `python tools/yuanshi_macro/fullmarket/live.py --loop ... --refresh-cmd ...`
 *     and its deploy written by deployFullmarketModel.
 *
 * `stopLiveMacro` (stop.flag -> wait -> kill) works for both because both write
 * `live/run.json` with a pid. Nothing here runs at import time; tests inject
 * their own loop functions into the activation orchestrator.
 */
import { closeSync, existsSync, mkdirSync, openSync, unlinkSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { startLiveMacro, stopLiveMacro } from '../../../../scripts/yuanshi-macro-train.mjs'
import {
  PROJECT_YUANSHI_ROOT,
  isPidAlive,
  isoOf,
  readJsonSafe,
  readTextFile,
  sleep,
  statePaths,
  writeJsonAtomic,
} from './util.mjs'
import {
  buildFullmarketDeploy,
  fullmarketCapabilities,
  fullmarketRuntime,
  isV3Entry,
  v3Capabilities,
} from './fullmarket.mjs'

/** Where the legacy macro live.py lives (env override, then sibling repo). */
export function macroLiveScript(env = process.env, roots = {}) {
  const override = roots.macroLivePy || env?.YUANSHI_MACRO_LIVE
  return override ? String(override) : join(PROJECT_YUANSHI_ROOT, 'tools', 'yuanshi_macro', 'live.py')
}

export function deployPath(stateRoot) {
  return statePaths(stateRoot).deploy
}

export function readDeployRaw(stateRoot) {
  const r = readJsonSafe(deployPath(stateRoot), null)
  return r.value && typeof r.value === 'object' && !Array.isArray(r.value) ? r.value : null
}

export function writeDeployRaw(stateRoot, deploy) {
  writeJsonAtomic(deployPath(stateRoot), deploy)
  return deploy
}

/** Restore a previous deploy verbatim, or take the model offline when there was none. */
export function restoreDeployRaw(stateRoot, previousDeploy) {
  if (previousDeploy && typeof previousDeploy === 'object') {
    writeDeployRaw(stateRoot, previousDeploy)
    return previousDeploy
  }
  const offline = {
    active: false,
    updatedAt: isoOf(),
    source: 'model-activation-rollback',
    note: '回滚时没有上一份 deploy.json，已把部署置为 active=false',
  }
  writeDeployRaw(stateRoot, offline)
  return offline
}

/** Read-only view of whichever inference loop is running for this state root. */
export function readLoopState(stateRoot) {
  const paths = statePaths(stateRoot)
  const run = readJsonSafe(paths.liveRun, null).value
  const status = readJsonSafe(paths.liveStatus, null).value
  const runPid = Number(run?.pid)
  const statusPid = Number(status?.pid)
  const pid = Number.isInteger(runPid) && runPid > 0 ? runPid : (Number.isInteger(statusPid) && statusPid > 0 ? statusPid : null)
  const alive = pid !== null && isPidAlive(pid)
  const rawKind = String(run?.loopKind || run?.kind || run?.modelFamily || '').toLowerCase()
  const kind = rawKind.includes('fullmarket_v3') || String(run?.modelKind ?? '').toLowerCase() === 'fullmarket_v3'
    ? 'fullmarket_v3'
    : (rawKind.includes('fullmarket') || rawKind === 'market'
      ? 'fullmarket'
      : (rawKind ? 'macro' : (alive ? 'macro' : null)))
  return {
    alive,
    pid,
    kind,
    loopKind: run?.loopKind ?? null,
    modelKind: run?.modelKind ?? null,
    modelVersion: run?.modelVersion ?? run?.version ?? status?.modelVersion ?? null,
    target: run?.target ?? null,
    startedAt: run?.startedAt ?? status?.startedAt ?? null,
    endsAt: run?.endsAt ?? status?.endsAt ?? null,
    days: run?.days ?? status?.days ?? null,
    lastTickAt: status?.lastTickAt ?? null,
    nextTickAt: status?.nextTickAt ?? null,
    ticks: Number(status?.ticks ?? 0),
    lastError: status?.lastError ?? run?.error ?? null,
    stopFlag: existsSync(paths.liveStopFlag),
    run: run ?? null,
    status: status ?? null,
  }
}

/** Write the full-market deploy record (deploy.active=true, version/symbols/threshold). */
export function deployFullmarketModel({ stateRoot, entry, target = 'paper', days = 7, env = process.env, roots = {}, now = Date.now() } = {}) {
  const runtime = fullmarketRuntime(env, roots)
  const v3 = isV3Entry(entry)
  const caps = v3 ? v3Capabilities(runtime) : fullmarketCapabilities(runtime)
  if (!caps.ok) {
    return { ok: false, code: v3 ? 'v3_unavailable' : 'fullmarket_unavailable', error: `${v3 ? 'v3 全证据模型' : '全市场模型'}当前不可接入：${caps.reasons.join('；')}`, reasons: caps.reasons, capabilities: caps }
  }
  const deploy = buildFullmarketDeploy({ entry, runtime, target, days, now })
  writeDeployRaw(stateRoot, deploy)
  return { ok: true, deploy, runtime: { liveDataDir: runtime.liveDataDir, refreshCmd: runtime.refreshCmd } }
}

function logTail(file, maxBytes = 2000) {
  const text = readTextFile(file, { maxBytes })
  if (!text) return ''
  return text.trim().split(/\r?\n/).slice(-8).join(' | ').slice(-1200)
}

function removeQuietly(file) {
  try { if (existsSync(file)) unlinkSync(file) } catch { /* ignore */ }
}

/**
 * Start the full-market live loop:
 *   python live.py --loop --state-dir <root> --ckpt <ckpt> --data-dir <live-data>
 *          --refresh-cmd "<python refresh.py --once --out-dir ... --seed-dir ... --json>"
 *          --days N --interval 30 --grace 180 --device auto [--threshold T]
 *
 * It refuses unless live.py + refresh.py + seed data + ckpt are all present.
 * A process that exits within the startup window is reported as a failure with
 * the stderr tail (never "started ok" on a dead pid).
 */
export async function startFullmarketLoop({ stateRoot, entry, target = 'paper', days = 7, env = process.env, roots = {}, waitMs = 1600 } = {}) {
  const runtime = fullmarketRuntime(env, roots)
  const v3 = isV3Entry(entry)
  const caps = v3 ? v3Capabilities(runtime) : fullmarketCapabilities(runtime)
  if (!caps.ok) {
    return { ok: false, code: v3 ? 'v3_unavailable' : 'fullmarket_unavailable', error: `${v3 ? 'v3 全证据模型' : '全市场模型'}当前不可接入：${caps.reasons.join('；')}`, reasons: caps.reasons, capabilities: caps }
  }
  if (!entry || !entry.version || !entry.ckptPath || !existsSync(entry.ckptPath)) {
    return { ok: false, code: 'ckpt_missing', error: `模型 checkpoint 不可读：${entry?.ckptPath ?? '（空）'}` }
  }
  const paths = statePaths(stateRoot)
  mkdirSync(paths.liveDir, { recursive: true })
  removeQuietly(paths.liveStopFlag)
  const stdout = join(paths.liveDir, 'fullmarket-stdout.log')
  const stderr = join(paths.liveDir, 'fullmarket-stderr.log')
  const liveScript = v3 ? runtime.v3LivePy : runtime.livePy
  const args = [
    '--loop',
    '--state-dir', stateRoot,
  ]
  // task-52: live_v3.py requires the fullmarket state dir (NOT ...\cache) and the
  // D-01 state dir for Evidence Fabric; never pass --macro-state-dir to v2 live.py
  // (its default fullmarket-state is required; ...\cache would look for cache\cache
  // and drop the macro cache -> highConf=0, collector-dev实测).
  if (v3) args.push('--macro-state-dir', runtime.stateDir, '--evidence-state-dir', join(String(stateRoot), 'state'))
  args.push(
    '--ckpt', String(entry.ckptPath),
    '--data-dir', runtime.liveDataDir,
    '--refresh-cmd', runtime.refreshCmd,
    '--days', String(days),
    '--interval', String(runtime.intervalSec),
    '--grace', String(runtime.graceSec),
    '--device', runtime.device,
  )
  if (Number.isFinite(Number(entry.threshold))) args.push('--threshold', String(Number(entry.threshold)))
  const startedAt = isoOf()
  const endsAt = isoOf(Date.now() + Number(days || 0) * 86400000)
  const runInfo = {
    pid: null,
    loopKind: v3 ? 'fullmarket_v3' : 'fullmarket',
    modelKind: v3 ? 'fullmarket_v3' : 'fullmarket',
    modelFamily: v3 ? 'market' : 'fullmarket',
    modelVersion: entry.version,
    version: entry.version,
    target,
    startedAt,
    endsAt,
    days,
    args,
    command: [runtime.python, liveScript, ...args],
    python: runtime.python,
    liveScript,
    stateRoot,
    macroDir: paths.macroDir,
    liveDir: paths.liveDir,
    stdout,
    stderr,
    refreshCmd: runtime.refreshCmd,
    dataDir: runtime.liveDataDir,
    ...(v3 ? { evidenceStateDir: join(String(stateRoot), 'state'), macroStateDir: runtime.stateDir, featureContract: entry.featureContract?.name ?? 'all', evidenceDim: entry.featureContract?.evidenceDim ?? null, evidenceManifestHash: entry.featureContract?.evidenceManifestHash ?? null } : {}),
  }
  let outFd = null
  let errFd = null
  let child = null
  try {
    outFd = openSync(stdout, 'a')
    errFd = openSync(stderr, 'a')
    child = spawn(runtime.python, [liveScript, ...args], {
      cwd: dirname(liveScript),
      env: { ...process.env, ...env, D01_STATE_DIR: String(stateRoot) },
      detached: true,
      windowsHide: true,
      stdio: ['ignore', outFd, errFd],
    })
  } catch (error) {
    writeJsonAtomic(paths.liveRun, { ...runInfo, error: String(error?.message ?? error) })
    return { ok: false, code: 'spawn_failed', error: `无法启动全市场 live loop：${String(error?.message ?? error)}`, logTail: logTail(stderr) }
  } finally {
    try { if (outFd !== null) closeSync(outFd) } catch { /* ignore */ }
    try { if (errFd !== null) closeSync(errFd) } catch { /* ignore */ }
  }
  const pid = Number(child?.pid)
  if (!Number.isInteger(pid) || pid <= 0) {
    writeJsonAtomic(paths.liveRun, { ...runInfo, error: 'spawn returned no pid' })
    return { ok: false, code: 'spawn_failed', error: '全市场 live loop 未获得 pid；请检查 Python 解释器与 live.py 路径', logTail: logTail(stderr) }
  }
  let exited = null
  child.once('exit', (code, signal) => { exited = { code, signal } })
  child.once('error', error => { exited = { code: null, signal: null, error: String(error?.message ?? error) } })
  try { child.unref() } catch { /* ignore */ }
  writeJsonAtomic(paths.liveRun, { ...runInfo, pid })
  // Give Python a moment to fail fast (missing torch / bad ckpt / bad args).
  const deadline = Date.now() + Math.max(200, Number(waitMs) || 1600)
  while (Date.now() < deadline) {
    await sleep(90)
    if (exited) break
  }
  if (exited || !isPidAlive(pid)) {
    const tail = logTail(stderr) || logTail(stdout)
    const detail = exited?.error ? exited.error : `exit code=${exited?.code ?? 'unknown'}`
    const message = `全市场 live loop 启动后退出（${detail}）${tail ? `：${tail}` : ''}`
    writeJsonAtomic(paths.liveRun, { ...runInfo, pid: null, error: message })
    return { ok: false, code: 'fullmarket_loop_exited', error: message, pid, logTail: tail }
  }
  return { ok: true, pid, kind: v3 ? 'fullmarket_v3' : 'fullmarket', loopKind: v3 ? 'fullmarket_v3' : 'fullmarket', startedAt, endsAt, days, args, refreshCmd: runtime.refreshCmd, dataDir: runtime.liveDataDir, stdout, stderr }
}

/** Start the loop matching the model family (macro live.py or fullmarket live.py). */
export async function startModelLoop(entry, { stateRoot, target = 'paper', days = 7, env = process.env, roots = {}, waitMs } = {}) {
  if (entry?.family === 'fullmarket') {
    return startFullmarketLoop({ stateRoot, entry, target, days, env, roots, waitMs })
  }
  const result = await startLiveMacro({ stateRoot, env, days })
  if (result?.ok) {
    // startLiveMacro merges its run.json into the existing one; a previous
    // fullmarket loop leaves loopKind='fullmarket' behind. Re-stamp the run
    // record so readLoopState() reports the macro loop it actually started.
    try {
      const paths = statePaths(stateRoot)
      const run = readJsonSafe(paths.liveRun, null).value ?? {}
      writeJsonAtomic(paths.liveRun, {
        ...run,
        pid: result.pid ?? run.pid ?? null,
        loopKind: 'macro',
        modelFamily: 'macro',
        modelVersion: entry?.version ?? run.modelVersion ?? null,
        target: target ?? run.target ?? null,
      })
    } catch { /* best effort: pid/status still describe the running loop */ }
  }
  return { ...result, kind: 'macro' }
}

/** Stop whichever loop is running (stop.flag -> wait -> kill); safe when idle. */
export async function stopModelLoop({ stateRoot, env = process.env, waitMs } = {}) {
  try {
    return await stopLiveMacro({ stateRoot, env, waitMs })
  } catch (error) {
    return { ok: false, code: 'stop_loop_failed', error: String(error?.message ?? error) }
  }
}
