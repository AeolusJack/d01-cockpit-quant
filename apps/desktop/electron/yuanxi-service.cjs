'use strict'

/**
 * Auto-start / reuse the YUANSHI external model service for the desktop app.
 *
 * The desktop shell keeps its own host on a random loopback port; the model
 * service is a separate Python process on a fixed loopback port (default
 * 8787), because D-01's `yuanxi.baseUrl` points there. On boot we:
 *
 *   1. probe GET /health — if a YUANSHI service already answers, reuse it and
 *      never touch its process (it may belong to a dev terminal or another
 *      app instance);
 *   2. otherwise find a Python with torch + numpy, and spawn
 *      `python -m yuanxi_service serve ...` from the bundled `runtime/yuanxi`
 *      (falling back to the sibling Project-YUANSHI checkout in dev);
 *   3. pump its stdout/stderr into
 *      `<stateRoot>/state/yuanxi/run/app-service.log` and wait for /health in
 *      the background so the window opens immediately;
 *   4. on app quit, stop only the process tree we started.
 *
 * Any failure here is logged and swallowed: the window, cockpit, paper book and
 * market radar keep working; the YUANSHI panel simply shows "服务未连接".
 *
 * Environment:
 *   YUANSHI_AUTOSTART=0       disable auto-start entirely
 *   YUANXI_PORT=8787          loopback port (keep D-01 yuanxi.baseUrl in sync)
 *   YUANSHI_PYTHON=<path>     preferred interpreter file
 *   D01_STATE_DIR=<dir>       state root (default ~/.dsh/d01-quant)
 *   YUANSHI_START_TIMEOUT_MS  health wait after spawn (default 90000)
 *   YUANXI_SERVICE_DIR=<dir>  explicit YUANSHI checkout / bundled runtime dir
 *   YUANSHI_DEVICE=...        inherited only; unset lets the service pick CUDA
 *                             and fall back to CPU itself
 */

const { spawn, spawnSync } = require('node:child_process')
const {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
} = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const DEFAULT_PORT = 8787
const DEFAULT_START_TIMEOUT_MS = 90_000
const HEALTH_PROBE_TIMEOUT_MS = 900
const VALIDATE_TIMEOUT_MS = 30_000
const VALIDATE_SCRIPT = 'import torch, numpy'
const SERVICE_MODULE = 'yuanxi_service'
const SERVICE_NAME = 'yuanshi-service'

function nowIso() {
  return new Date().toISOString()
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** State root shared with D-01: `<root>/state/config.json` + `<root>/state/yuanxi/...`. */
function resolveStateRoot(env = process.env) {
  const raw = String(env.D01_STATE_DIR ?? '').trim()
  return raw ? path.resolve(raw) : path.join(os.homedir(), '.dsh', 'd01-quant')
}

/** `YUANXI_PORT` or 8787; invalid values are ignored with a note. */
function resolvePort(env = process.env) {
  const raw = String(env.YUANXI_PORT ?? '').trim()
  if (!raw) return { port: DEFAULT_PORT, note: null }
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { port: DEFAULT_PORT, note: `YUANXI_PORT=${raw} 无效，使用默认端口 ${DEFAULT_PORT}` }
  }
  return { port, note: null }
}

function autostartEnabled(env = process.env) {
  const raw = String(env.YUANSHI_AUTOSTART ?? '').trim().toLowerCase()
  return !['0', 'false', 'off', 'no'].includes(raw)
}

/**
 * GET /health with a short timeout. Resolves the parsed JSON body or null.
 * Never rejects: a refused connection just means "nothing is listening".
 */
function probeHealth(baseUrl, timeoutMs = HEALTH_PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    let req
    try {
      req = http.get(`${baseUrl}/health`, {
        timeout: timeoutMs,
        agent: false,
        headers: { accept: 'application/json', connection: 'close' },
      }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => { if (body.length < 131072) body += chunk })
        res.on('end', () => {
          if (res.statusCode !== 200) return finish(null)
          try {
            const payload = JSON.parse(body)
            finish(payload && typeof payload === 'object' ? payload : null)
          } catch {
            finish(null)
          }
        })
        res.on('error', () => finish(null))
      })
    } catch {
      return finish(null)
    }
    req.on('timeout', () => { req.destroy(); finish(null) })
    req.on('error', () => finish(null))
  })
}

/** Is this /health body an actual YUANSHI service rather than some other listener? */
function isYuanxiHealth(payload) {
  if (!payload || typeof payload !== 'object' || payload.ok !== true) return false
  const service = String(payload.service ?? '').toLowerCase()
  return service.includes('yuanshi') || service.includes('yuanxi')
    || payload.active_version !== undefined
    || payload.device !== undefined
    || payload.mtf_active !== undefined
    || payload.unified !== undefined
}

function ancestry(startDir, depth = 8) {
  const out = []
  let dir = path.resolve(startDir)
  for (let i = 0; i < depth; i += 1) {
    out.push(dir)
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return out
}

/**
 * Where the Python service code lives for this run. The packaged app uses the
 * copied `runtime/yuanxi`; a dev checkout falls back to sibling
 * `Project-YUANSHI`. `YUANXI_SERVICE_DIR` wins when set.
 */
function resolveServiceDir({ appRoot, env = process.env } = {}) {
  const candidates = []
  const explicit = String(env.YUANXI_SERVICE_DIR ?? '').trim()
  if (explicit) candidates.push(path.resolve(explicit))
  if (appRoot) {
    candidates.push(path.join(path.resolve(appRoot), 'runtime', 'yuanxi'))
    for (const dir of ancestry(appRoot, 8)) {
      candidates.push(path.join(dir, 'Project-YUANSHI'))
      candidates.push(path.join(dir, 'repos', 'Project-YUANSHI'))
    }
  }
  // Our own checkout is the ultimate fallback when launched from a build dir.
  candidates.push(path.resolve(__dirname, '..', '..', '..', '..', 'Project-YUANSHI'))
  const seen = new Set()
  for (const dir of candidates) {
    if (seen.has(dir)) continue
    seen.add(dir)
    if (existsSync(path.join(dir, 'yuanxi_service', '__main__.py'))) return dir
  }
  return null
}

/** Interpreters to try, in priority order. Only existing files are validated. */
function discoverPythonCandidates({ appRoot, env = process.env } = {}) {
  const candidates = []
  const seen = new Set()
  const add = (command, args = [], label = null, explicit = false, mustExist = true) => {
    if (!command) return
    const key = `${command}\u0000${args.join(' ')}`
    if (seen.has(key)) return
    seen.add(key)
    candidates.push({ command, args, label: label ?? [command, ...args].join(' '), explicit, mustExist })
  }
  const addVenv = (root, label) => {
    if (!root) return
    if (process.platform === 'win32') add(path.join(root, 'Scripts', 'python.exe'), [], label)
    else add(path.join(root, 'bin', 'python'), [], label)
  }

  const prefer = String(env.YUANSHI_PYTHON ?? '').trim()
  if (prefer) add(path.resolve(prefer), [], 'YUANSHI_PYTHON', true)
  if (String(env.VIRTUAL_ENV ?? '').trim()) addVenv(String(env.VIRTUAL_ENV).trim(), 'VIRTUAL_ENV')

  const roots = new Set()
  if (appRoot) {
    for (const dir of ancestry(appRoot, 8)) {
      roots.add(dir)
      roots.add(path.join(dir, 'Project-YUANSHI'))
      roots.add(path.join(dir, 'repos', 'Project-YUANSHI'))
      roots.add(path.join(dir, 'repos', 'd01-cockpit-quant'))
    }
  }
  for (const root of roots) addVenv(path.join(root, '.venv'), `.venv under ${root}`)

  // Installed-app fallback: the MSI/NSIS app lives under
  // %LOCALAPPDATA%\Programs and is no longer a child of the repo checkout, so
  // the ancestor-derived candidates above cannot find this machine's venv.
  // Try the well-known harness venv and a user-profile checkout explicitly.
  // User-set YUANSHI_PYTHON and ancestor .venvs still win (order above).
  addVenv('C:\\deepseek-harness\\.venv', 'harness venv fallback C:\\deepseek-harness\\.venv')
  addVenv(path.join(os.homedir(), 'deepseek-harness', '.venv'), 'user-profile harness venv fallback')

  // A Python runtime placed next to the executable (manual / future bundle).
  const exeDir = path.dirname(process.execPath)
  addVenv(path.join(exeDir, 'runtime', 'python'), 'runtime/python next to exe')
  addVenv(path.join(exeDir, 'python'), 'python next to exe')

  if (process.platform === 'win32') {
    add('py', ['-3'], 'py -3 (PATH)', false, false)
    add('python', [], 'python (PATH)', false, false)
  } else {
    add('python3', [], 'python3 (PATH)', false, false)
    add('python', [], 'python (PATH)', false, false)
  }
  return candidates
}

/**
 * Validate `import torch, numpy` with spawnSync (synchronous by design: the
 * candidate list is short and this runs after the window is already on screen).
 */
function validatePython(candidate, env, timeoutMs = VALIDATE_TIMEOUT_MS) {
  if (candidate.mustExist && !existsSync(candidate.command)) {
    return { ok: false, reason: 'not found' }
  }
  let result
  try {
    result = spawnSync(candidate.command, [...candidate.args, '-c', VALIDATE_SCRIPT], {
      env,
      timeout: timeoutMs,
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    return { ok: false, reason: String(error?.message ?? error) }
  }
  if (result.error) return { ok: false, reason: String(result.error.message ?? result.error) }
  if (result.status !== 0) {
    const detail = String(result.stderr ?? '').trim().split(/\r?\n/).filter(Boolean).pop() ?? ''
    return { ok: false, reason: `exit ${result.status}${detail ? `: ${detail.slice(0, 200)}` : ''}` }
  }
  return { ok: true, reason: null }
}

function tailFile(file, maxChars = 2400) {
  try {
    const size = statSync(file).size
    if (!size) return ''
    const buffer = readFileSync(file)
    return buffer.subarray(Math.max(0, buffer.length - maxChars)).toString('utf8').trim()
  } catch {
    return ''
  }
}

/** Resolve true if the child exits within timeoutMs, false on timeout. */
function waitForExit(target, timeoutMs) {
  return new Promise((resolve) => {
    if (!target || target.exitCode !== null || target.signalCode !== null) return resolve(true)
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    target.once('exit', () => finish(true))
  })
}

function summarizeHealth(payload) {
  if (!payload) return null
  return {
    ok: payload.ok === true,
    service: payload.service ?? null,
    version: payload.version ?? null,
    device: payload.device ?? null,
    active_version: payload.active_version ?? null,
    auto_train: payload.auto_train ?? null,
    training_busy: payload.training_busy ?? null,
    mtf_active: payload.mtf_active ?? null,
    unified: payload.unified ?? null,
    home: payload.home ?? null,
  }
}

function createYuanxiSupervisor(options = {}) {
  const env = options.env ?? process.env
  const log = typeof options.log === 'function' ? options.log : console.log.bind(console)
  const appRoot = options.appRoot ?? path.resolve(__dirname, '..')
  const stateRoot = options.stateRoot ? path.resolve(options.stateRoot) : resolveStateRoot(env)
  const runDir = path.join(stateRoot, 'state', 'yuanxi', 'run')
  const logPath = options.logPath ?? path.join(runDir, 'app-service.log')
  const startTimeoutMs = Number(env.YUANSHI_START_TIMEOUT_MS) > 0
    ? Number(env.YUANSHI_START_TIMEOUT_MS)
    : DEFAULT_START_TIMEOUT_MS

  const status = {
    status: 'idle',
    owned: false,
    url: null,
    port: null,
    pid: null,
    python: null,
    serviceDir: null,
    home: null,
    logPath,
    health: null,
    reason: null,
    startedAt: null,
    readyAt: null,
  }
  let child = null
  let startPromise = null
  let stopping = false
  let spawnedAt = null
  let spawnError = null
  let exitInfo = null

  function ensureRunDir() {
    try { mkdirSync(runDir, { recursive: true }); return true } catch { return false }
  }

  /** Append a desktop-side line to the service log (and echo to console). */
  function note(message) {
    const text = String(message)
    ensureRunDir()
    try { appendFileSync(logPath, `[${nowIso()}] [d01-desktop] ${text}\n`, 'utf8') } catch { /* log is best effort */ }
    try { log(`[d01-desktop] ${text}`) } catch { /* ignore */ }
  }

  function snapshot() {
    return { ...status, health: status.health ? { ...status.health } : null }
  }

  function onChildExit(code, signal) {
    const wasOwned = child && status.owned
    const previous = status.status
    exitInfo = { code, signal, at: nowIso() }
    if (!stopping && previous !== 'stopped') {
      note(`YUANSHI service process exited (pid=${status.pid ?? '?'}, code=${code ?? 'null'}, signal=${signal ?? 'null'})`)
      if (previous === 'starting') {
        status.status = 'failed'
        status.reason = `服务进程在就绪前退出（code=${code ?? 'null'}）`
      } else if (previous === 'started') {
        status.status = 'exited'
        status.reason = `服务进程已退出（code=${code ?? 'null'}）`
      }
      if (status.owned) status.owned = false
    }
    if (wasOwned && child) child = null
  }

  /** Kill the process tree we started. Windows venv python.exe is a launcher. */
  function killTreeSync(pid) {
    if (!pid) return
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 10_000,
          stdio: 'ignore',
        })
      } else {
        try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
      }
    } catch { /* best effort */ }
  }

  async function stop() {
    stopping = true
    const target = child
    const pid = status.pid
    child = null
    if (target && status.owned) {
      note(`stopping owned YUANSHI service pid=${pid}`)
      try {
        if (process.platform === 'win32') {
          // venv's python.exe spawns the base interpreter as a child; a plain
          // child.kill() would leave the real server running on 8787.
          spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
            windowsHide: true,
            timeout: 10_000,
            stdio: 'ignore',
          })
          await waitForExit(target, 1200)
          try { target.kill() } catch { /* already gone */ }
        } else {
          try { target.kill('SIGTERM') } catch { /* already gone */ }
          if (!(await waitForExit(target, 2500))) {
            try { target.kill('SIGKILL') } catch { /* already gone */ }
            await waitForExit(target, 1000)
          }
        }
      } catch (error) {
        note(`stopping YUANSHI service failed: ${String(error?.message ?? error)}`)
      }
      if (status.status !== 'failed' && status.status !== 'exited') status.status = 'stopped'
      status.owned = false
      status.health = null
    }
    return snapshot()
  }

  /** Synchronous last-resort cleanup for process 'exit' (app quit/crash path). */
  function killSync() {
    if (child && status.owned) killTreeSync(status.pid)
    child = null
  }

  async function startInternal() {
    const { port, note: portNote } = resolvePort(env)
    const baseUrl = `http://127.0.0.1:${port}`
    Object.assign(status, {
      url: baseUrl,
      port,
      owned: false,
      pid: null,
      python: null,
      serviceDir: null,
      home: null,
      health: null,
      reason: null,
      startedAt: nowIso(),
      readyAt: null,
    })
    status.status = 'starting'
    if (portNote) note(portNote)

    if (!autostartEnabled(env)) {
      status.status = 'disabled'
      status.reason = 'YUANSHI_AUTOSTART=0'
      note('YUANSHI_AUTOSTART=0，跳过自动启动；可手动运行 yuanxi_service 或在界面填写 baseUrl')
      return snapshot()
    }

    // 1. Reuse an already healthy service; never own or stop it.
    const existing = await probeHealth(baseUrl)
    if (isYuanxiHealth(existing)) {
      status.status = 'reused'
      status.owned = false
      status.health = summarizeHealth(existing)
      status.readyAt = nowIso()
      note(`reusing existing YUANSHI service at ${baseUrl} (pid unknown; not owned) `
        + `device=${existing.device ?? '?'} active=${existing.active_version ?? '?'} version=${existing.version ?? '?'}`)
      return snapshot()
    }

    // 2. Locate runtime code + a Python that can import torch/numpy.
    const serviceDir = resolveServiceDir({ appRoot, env })
    if (!serviceDir) {
      status.status = 'unavailable'
      status.reason = '找不到 yuanxi_service 运行时代码（runtime/yuanxi 或 Project-YUANSHI）'
      note(`auto-start skipped: ${status.reason}`)
      return snapshot()
    }
    status.serviceDir = serviceDir
    status.home = path.join(stateRoot, 'state', 'yuanxi', 'service')
    const artifactsDir = path.join(serviceDir, 'artifacts', 'perps')

    if (port !== DEFAULT_PORT && !status.reason) {
      note(`YUANXI_PORT=${port} 与默认 8787 不同：请确认 D-01 配置的 yuanxi.baseUrl 也是 ${baseUrl}（界面：元始 → 服务地址）`)
    }

    const candidates = discoverPythonCandidates({ appRoot, env })
    note(`looking for Python (torch + numpy) for YUANSHI; serviceDir=${serviceDir}; stateRoot=${stateRoot}`)
    let chosen = null
    for (const candidate of candidates) {
      if (candidate.mustExist && !existsSync(candidate.command)) continue
      const result = validatePython(candidate, { ...env, ELECTRON_RUN_AS_NODE: undefined }, VALIDATE_TIMEOUT_MS)
      if (result.ok) {
        chosen = candidate
        break
      }
      if (candidate.explicit || candidate.mustExist) {
        note(`python candidate rejected: ${candidate.label} (${result.reason ?? 'unknown'})`)
      }
    }
    if (!chosen) {
      status.status = 'unavailable'
      status.reason = '未找到可用的 Python（需要 import torch, numpy）；设置 YUANSHI_PYTHON 指向装有 torch 的 python.exe'
      note(`auto-start skipped: ${status.reason}`)
      return snapshot()
    }
    status.python = chosen.command
    note(`using Python: ${chosen.command}${chosen.args.length ? ` ${chosen.args.join(' ')}` : ''}`)

    // 3. Spawn `python -m yuanxi_service serve ...` from the runtime directory.
    ensureRunDir()
    try {
      appendFileSync(logPath, `\n===== ${nowIso()} D-01 desktop starting YUANSHI service =====\n`, 'utf8')
    } catch { /* ignore */ }
    const home = status.home
    try { mkdirSync(home, { recursive: true }) } catch { /* service will report */ }
    const args = [
      ...chosen.args,
      '-m', SERVICE_MODULE, 'serve',
      '--host', '127.0.0.1',
      '--port', String(port),
      '--home', home,
    ]
    if (existsSync(artifactsDir)) args.push('--artifacts', artifactsDir)
    // Automatic YS challenger training is disabled for the desktop demo; MTF and
    // Unified training stay manual (buttons / scripts / API). `--no-auto-promote`
    // keeps the registry from changing behind the operator's back.
    args.push('--no-auto-train', '--no-auto-promote')

    const childEnv = {
      ...env,
      PYTHONPATH: [serviceDir, env.PYTHONPATH].filter(Boolean).join(path.delimiter),
      PYTHONUNBUFFERED: '1',
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      D01_STATE_DIR: stateRoot,
    }
    let fd = -1
    try {
      fd = openSync(logPath, 'a')
      spawnedAt = Date.now()
      spawnError = null
      exitInfo = null
      child = spawn(chosen.command, args, {
        cwd: serviceDir,
        env: childEnv,
        windowsHide: true,
        detached: false,
        stdio: ['ignore', fd, fd],
      })
    } catch (error) {
      spawnError = error
      status.status = 'failed'
      status.reason = `无法启动 Python：${String(error?.message ?? error)}`
      note(status.reason)
      return snapshot()
    } finally {
      if (fd >= 0) { try { closeSync(fd) } catch { /* ignore */ } }
    }
    const spawned = child
    status.owned = true
    status.pid = spawned.pid ?? null
    note(`spawned pid=${status.pid ?? '?'}: ${chosen.command} ${args.join(' ')}`)
    spawned.on('error', (error) => {
      spawnError = error
      note(`spawn error: ${String(error?.message ?? error)}`)
    })
    spawned.on('exit', onChildExit)

    // 4. Wait for /health in the background; the window is already interactive.
    const deadline = Date.now() + startTimeoutMs
    while (Date.now() < deadline) {
      if (stopping) {
        status.status = 'stopped'
        status.owned = false
        return snapshot()
      }
      if (spawnError || exitInfo) break
      const payload = await probeHealth(baseUrl, HEALTH_PROBE_TIMEOUT_MS)
      if (isYuanxiHealth(payload)) {
        status.status = 'started'
        status.health = summarizeHealth(payload)
        status.readyAt = nowIso()
        status.reason = null
        const elapsed = spawnedAt ? Date.now() - spawnedAt : 0
        note(`YUANSHI service healthy at ${baseUrl} after ${elapsed} ms (device=${payload.device ?? '?'}, active=${payload.active_version ?? '?'}, version=${payload.version ?? '?'})`)
        return snapshot()
      }
      await delay(400)
    }
    if (stopping) {
      status.status = 'stopped'
      status.owned = false
      return snapshot()
    }
    status.status = 'failed'
    if (spawnError) {
      status.reason = `无法启动 Python：${String(spawnError.message ?? spawnError)}`
    } else if (exitInfo) {
      status.reason = `YUANSHI 服务启动后退出（code=${exitInfo.code ?? 'null'}）；查看 ${logPath}`
    } else {
      status.reason = `等待 YUANSHI /health 超时（${Math.round(startTimeoutMs / 1000)}s）；查看 ${logPath}`
    }
    note(`auto-start failed: ${status.reason}`)
    const tail = tailFile(logPath)
    if (tail) note(`---- app-service.log tail ----\n${tail}`)
    return snapshot()
  }

  function start() {
    if (startPromise) return startPromise
    startPromise = startInternal().catch((error) => {
      status.status = 'failed'
      status.reason = `自动启动异常：${String(error?.message ?? error)}`
      note(`auto-start threw: ${String(error?.stack ?? error)}`)
      return snapshot()
    })
    return startPromise
  }

  return {
    start,
    stop,
    killSync,
    note,
    getStatus: snapshot,
    get logPath() { return logPath },
    get runDir() { return runDir },
    get stateRoot() { return stateRoot },
  }
}

module.exports = {
  DEFAULT_PORT,
  SERVICE_NAME,
  probeHealth,
  isYuanxiHealth,
  resolveStateRoot,
  resolvePort,
  autostartEnabled,
  resolveServiceDir,
  discoverPythonCandidates,
  createYuanxiSupervisor,
}
