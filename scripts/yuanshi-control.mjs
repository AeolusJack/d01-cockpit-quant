#!/usr/bin/env node
/**
 * One-click control for the YUANSHI model service and the headless paper runner.
 *
 *   node scripts/yuanshi-control.mjs start
 *   node scripts/yuanshi-control.mjs status
 *   node scripts/yuanshi-control.mjs train-mtf --timeframe 15m --horizon 1
 *   node scripts/yuanshi-control.mjs start-paper --engine mtf --timeframe 15m --horizon 1 --profit 2 --loss 1 --hours 4
 *   node scripts/yuanshi-control.mjs stop
 *
 * The PowerShell / shell wrappers call this file. It never changes trading.mode
 * to live and the runner refuses live mode.
 */
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const workspace = resolve(repoRoot, '..')
const harness = resolve(workspace, '..')
const argv = process.argv.slice(2)
const command = argv[0] ?? 'status'
const rest = argv.slice(1)

function flag(name) { return rest.includes(`--${name}`) }
function opt(name, fallback = null) {
  const index = rest.indexOf(`--${name}`)
  if (index >= 0 && index + 1 < rest.length && !rest[index + 1].startsWith('--')) return rest[index + 1]
  return fallback
}
function positive(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}
function sleep(ms) { return new Promise(resolveSleep => setTimeout(resolveSleep, ms)) }
function short(error, limit = 240) { return String(error?.message ?? error ?? 'unknown error').slice(0, limit) }

const stateRoot = (process.env.D01_STATE_DIR ?? '').trim() || join(homedir(), '.dsh', 'd01-quant')
const runDir = join(stateRoot, 'state', 'yuanxi', 'run')
const serviceHome = process.env.YUANSHI_SERVICE_HOME || join(stateRoot, 'state', 'yuanxi', 'service')
const port = Math.max(1, Math.min(65535, Math.round(positive(opt('port', process.env.YUANXI_PORT || 8787), 8787))))
const baseUrl = `http://127.0.0.1:${port}`
const serviceLog = join(runDir, 'service.log')
const runnerLog = join(runDir, 'runner.log')
const servicePidFile = join(runDir, 'service.pid')
const runnerPidFile = join(runDir, 'runner.pid')
const runnerMetaFile = join(runDir, 'runner.json')

function ensureRunDir() { mkdirSync(runDir, { recursive: true }) }
function readPid(file) {
  try {
    const value = Number(readFileSync(file, 'utf8').trim())
    return Number.isInteger(value) && value > 0 ? value : null
  } catch { return null }
}
function alive(pid) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}
function writePid(file, pid) { ensureRunDir(); writeFileSync(file, `${pid}\n`) }
function removeFile(file) { try { rmSync(file, { force: true }) } catch { /* best effort */ } }
function tail(file, lines = 16) {
  try {
    const text = readFileSync(file, 'utf8').trimEnd().split(/\r?\n/)
    return text.slice(-lines).join('\n')
  } catch { return '' }
}
function logTail(file, lines = 20) {
  const text = tail(file, lines)
  return text ? `\n--- ${file} ---\n${text}` : ''
}

function findPython() {
  const candidates = [
    process.env.YUANSHI_PYTHON,
    join(harness, '.venv', 'Scripts', 'python.exe'),
    join(harness, '.venv', 'bin', 'python'),
    join(workspace, '.venv', 'Scripts', 'python.exe'),
    join(workspace, '.venv', 'bin', 'python'),
    join(repoRoot, '.venv', 'Scripts', 'python.exe'),
    join(repoRoot, '.venv', 'bin', 'python'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  for (const name of ['python3', 'python']) {
    const probe = spawnSync(name, ['-c', 'import torch, numpy; print("ok")'], { encoding: 'utf8', timeout: 8000, windowsHide: true })
    if (probe.status === 0 && String(probe.stdout).includes('ok')) return name
  }
  return null
}

function findYsRepo() {
  const candidates = [process.env.YUANSHI_REPO, join(workspace, 'Project-YUANSHI'), join(repoRoot, '..', 'Project-YUANSHI')].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'yuanxi_service', '__main__.py'))) return resolve(candidate)
  }
  return null
}

async function health() {
  try {
    const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1500) })
    if (!response.ok) return null
    const body = await response.json()
    return body?.ok ? body : null
  } catch { return null }
}

async function waitFor(fn, timeoutMs = 30000, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await fn()
    if (value) return value
    await sleep(intervalMs)
  }
  return null
}

async function rememberBaseUrl() {
  try {
    const { saveConfig } = await import('../packages/d01-quant/quant/config.js')
    saveConfig({ yuanxi: { baseUrl } })
  } catch { /* config write must not block service start */ }
}

async function startService({ foreground = false } = {}) {
  ensureRunDir()
  const existing = await health()
  if (existing) {
    await rememberBaseUrl()
    if (!alive(readPid(servicePidFile))) {
      console.log(`模型服务已在 ${baseUrl} 运行（非本脚本托管；未写 PID）`)
    } else {
      console.log(`模型服务已在 ${baseUrl} 运行（pid ${readPid(servicePidFile)}）`)
    }
    return existing
  }
  const oldPid = readPid(servicePidFile)
  if (oldPid && alive(oldPid)) {
    // A managed process is alive but unhealthy: wait briefly before replacing it.
    const recovered = await waitFor(health, 8000)
    if (recovered) return recovered
    try { process.kill(oldPid) } catch { /* ignore */ }
    removeFile(servicePidFile)
  } else if (oldPid) {
    removeFile(servicePidFile)
  }
  const python = findPython()
  if (!python) throw new Error('找不到可用的 Python（需要 numpy 与 torch）。请设置 YUANSHI_PYTHON 指向虚拟环境解释器。')
  const ysRepo = findYsRepo()
  if (!ysRepo) throw new Error('找不到 Project-YUANSHI/yuanxi_service。请把两个仓库放在同一目录，或设置 YUANSHI_REPO。')
  mkdirSync(serviceHome, { recursive: true })
  const args = ['-m', 'yuanxi_service', 'serve', '--host', '127.0.0.1', '--port', String(port), '--home', serviceHome]
  if (flag('no-auto-train')) args.push('--no-auto-train')
  if (flag('auto-promote')) args.push('--auto-promote')
  if (foreground) {
    console.log(`启动模型服务（前台）：${python} ${args.join(' ')}`)
    const child = spawn(python, args, { cwd: ysRepo, stdio: 'inherit', env: process.env, windowsHide: false })
    return new Promise((resolveChild, rejectChild) => {
      child.on('error', rejectChild)
      child.on('exit', code => { if (code === 0) resolveChild(null); else rejectChild(new Error(`模型服务退出，代码 ${code}`)) })
    })
  }
  const fd = openSync(serviceLog, 'a')
  const child = spawn(python, args, {
    cwd: ysRepo,
    env: process.env,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd],
  })
  try { closeSync(fd) } catch { /* ignore */ }
  child.unref()
  writePid(servicePidFile, child.pid)
  const ready = await waitFor(health, 45000, 500)
  if (!ready) {
    try { process.kill(child.pid) } catch { /* ignore */ }
    removeFile(servicePidFile)
    throw new Error(`模型服务启动失败或健康检查超时：${serviceLog}${logTail(serviceLog)}`)
  }
  await rememberBaseUrl()
  console.log(`模型服务已启动：${baseUrl}（pid ${child.pid}，home ${serviceHome}）`)
  return ready
}

function stopPid(name, file) {
  const pid = readPid(file)
  if (!pid) return false
  if (alive(pid)) {
    try { process.kill(pid) } catch { /* ignore */ }
  }
  return { pid }
}

async function stopRunner() {
  const pid = readPid(runnerPidFile)
  const meta = (() => { try { return JSON.parse(readFileSync(runnerMetaFile, 'utf8')) } catch { return null } })()
  // Prefer stopping the session first so the runner exits without a forced kill.
  if (pid && alive(pid)) {
    try {
      const session = await import('../packages/d01-quant/quant/session.js')
      const current = session.getSession()
      if (current.status === 'running') {
        let equity = null
        try { equity = (await import('../packages/d01-quant/quant/paper.js')).loadState()?.equity ?? null } catch { /* ignore */ }
        session.stop('manual', equity)
        console.log(`已请求停止纸面会话 ${current.runId ?? ''}`)
      }
    } catch (error) {
      console.log(`停止会话失败（仍会结束 runner）：${short(error)}`)
    }
    const gone = await waitFor(() => !alive(pid), 7000, 250)
    if (!gone) {
      try { process.kill(pid) } catch { /* ignore */ }
      await sleep(300)
    }
    console.log(`纸面 runner 已停止（pid ${pid}${meta?.goals ? `，目标 ${JSON.stringify(meta.goals)}` : ''}）`)
    removeFile(runnerPidFile)
    removeFile(runnerMetaFile)
    return true
  }
  if (pid) { removeFile(runnerPidFile); removeFile(runnerMetaFile) }
  return false
}

async function stopAll({ keepService = false } = {}) {
  const hadRunner = await stopRunner()
  if (keepService) {
    if (!hadRunner) console.log('没有正在运行的纸面 runner')
    console.log('模型服务保留运行')
    return
  }
  const info = stopPid('service', servicePidFile)
  if (info) {
    const gone = await waitFor(() => !alive(info.pid), 5000, 250)
    removeFile(servicePidFile)
    if (gone) console.log(`模型服务已停止（pid ${info.pid}）`)
    else console.log(`模型服务进程 ${info.pid} 未在 5 秒内退出；请手动检查`)
  } else {
    const running = await health()
    if (running) console.log(`模型服务在 ${baseUrl} 运行，但不是本脚本启动（无 PID 文件），未停止它`)
    else if (!hadRunner) console.log('没有正在运行的模型服务或纸面 runner')
  }
}

async function makeClient() {
  const { createYuanxiClient } = await import('../packages/d01-quant/quant/yuanxi/client.js')
  const { loadConfig } = await import('../packages/d01-quant/quant/config.js')
  const config = loadConfig()
  const token = process.env.D01_YUANXI_TOKEN || config.yuanxi?.token || null
  return createYuanxiClient({ baseUrl, token, timeoutMs: 30000 })
}

function parseSymbols(value) {
  if (!value) return undefined
  return String(value).split(',').map(item => {
    let s = item.trim().toUpperCase()
    // Accept bases (RKLB/ORCL), pool keys (RKLBUSDT) and OKX instIds
    // (RKLB-USDT-SWAP); all normalise to the base.
    s = s.replace(/[\/_-]USDT(?:[\/_-]SWAP)?$/, '')
    if (s.endsWith('USDT') && s.length > 4) s = s.slice(0, -4)
    return s
  }).filter(Boolean)
}

async function trainMtfAction({ configure = !flag('no-configure'), quiet = false } = {}) {
  await startService()
  const normalized = await import('../packages/d01-quant/quant/yuanxi/mtf-collector.js')
  const { resolveYuanxiConfig } = await import('../packages/d01-quant/quant/yuanxi/provider.js')
  const { trainMtf } = await import('../packages/d01-quant/quant/yuanxi/mtf.js')
  const { loadConfig, saveConfig } = await import('../packages/d01-quant/quant/config.js')
  const config = loadConfig()
  const cfg = resolveYuanxiConfig(config)
  const timeframeOptRaw = opt('timeframe', cfg.timeframe)
  // `--timeframe auto` (the PS1 default) means "use the configured/default timeframe".
  const timeframe = timeframeOptRaw === 'auto' ? cfg.timeframe : timeframeOptRaw
  if (!normalized.MTF_TIMEFRAMES[timeframe]) throw new Error(`不支持的周期 ${timeframe}；可用：${Object.keys(normalized.MTF_TIMEFRAMES).join(' / ')}`)
  const horizonBars = Math.max(1, Math.min(24, Math.round(positive(opt('horizon', opt('horizon-bars', cfg.horizonBars)), 1))))
  const symbols = parseSymbols(opt('symbols')) ?? normalized.MTF_SYMBOLS
  const historyBars = positive(opt('bars', opt('history-bars', cfg.historyBars || normalized.MTF_DEFAULT_HISTORY[timeframe])), normalized.MTF_DEFAULT_HISTORY[timeframe])
  const client = await makeClient()
  if (!(await health())) throw new Error(`模型服务未在 ${baseUrl} 运行`)
  if (!quiet) console.log(`训练 YUANSHI-MTF：${timeframe} / 持有 ${horizonBars} 根 / 品种 ${symbols.join(',')} / 每品种 ${historyBars} 根…`)
  const result = await trainMtf({ cfg, timeframe, horizonBars, symbols, historyBars, client, now: Date.now() })
  const model = result.model
  if (!model) throw new Error('训练未返回模型信息')
  const passed = model.gate?.passed === true && model.status === 'active'
  if (passed && configure) {
    saveConfig({ yuanxi: { enabled: true, engine: 'mtf', timeframe, horizonBars, mode: 'primary', baseUrl } })
  }
  const summary = {
    timeframe,
    horizonBars,
    version: model.version,
    status: model.status,
    gate: model.gate,
    metrics: model.metrics,
    samples: model.sample_summary ?? null,
    counts: result.counts ?? null,
    contexts: result.contexts ?? [],
    contextCounts: result.contextCounts ?? null,
    dataErrors: result.dataErrors ?? {},
    configured: Boolean(passed && configure),
  }
  console.log(JSON.stringify(summary, null, 2))
  if (!passed) {
    console.error('验证门未通过：该版本保存为 rejected，不会用于交易。可调整周期/持有期、增加历史或提供更多数据后重试。')
    return 3
  }
  return 0
}

async function trainUnifiedAction({ configure = !flag('no-configure'), quiet = false } = {}) {
  await startService()
  const normalized = await import('../packages/d01-quant/quant/yuanxi/mtf-collector.js')
  const { trainUnified } = await import('../packages/d01-quant/quant/yuanxi/unified.js')
  const { resolveYuanxiConfig } = await import('../packages/d01-quant/quant/yuanxi/provider.js')
  const { loadConfig, saveConfig } = await import('../packages/d01-quant/quant/config.js')
  const config = loadConfig()
  const cfg = resolveYuanxiConfig(config)
  const requestedRaw = opt('timeframes', opt('timeframe', ''))
  // start-yuanshi-paper passes `--timeframe auto` by default. When there is no
  // active model yet, that must mean "train all eight profiles", not a
  // timeframe literally named auto.
  const requested = requestedRaw && requestedRaw !== 'auto' ? requestedRaw : ''
  const timeframes = requested ? String(requested).split(',').map(item => item.trim()).filter(Boolean) : null
  const horizonBars = Math.max(1, Math.min(24, Math.round(positive(opt('horizon', opt('horizon-bars', 1)), 1))))
  const symbols = parseSymbols(opt('symbols')) ?? undefined
  const historyBars = positive(opt('bars', opt('history-bars', 0)), 0) || null
  const client = await makeClient()
  if (!(await health())) throw new Error(`模型服务未在 ${baseUrl} 运行`)
  if (!quiet) console.log(`训练 YUANSHI-Unified（单模型，多周期/多持有期作为输入因子）：${timeframes ? timeframes.join(',') : '3m,5m,15m,1h,4h,8h,12h,24h'} / 每品种历史 ${historyBars ?? '默认'} 根 / GPU 优先…`)
  const startedAt = Date.now()
  const result = await trainUnified({ cfg, timeframes, horizonBars, symbols, historyBars, client, now: Date.now() })
  const model = result.model
  if (!model) throw new Error('训练未返回统一模型信息')
  const passedProfiles = model.gate?.passed_profiles ?? []
  const passed = passedProfiles.length > 0 && (model.status === 'active' || model.status === 'shadow')
  let configured = false
  let selectedProfile = null
  if (passed && configure) {
    const preferred = opt('timeframe') ? `${opt('timeframe')}|${horizonBars}` : null
    // Default to the fastest profile that actually passed the gate (4h|1 on
    // the 2026-12-17 default data); an explicit --timeframe overrides it.
    const order = Object.keys(normalized.MTF_TIMEFRAMES)
    const fastest = [...passedProfiles].sort((a, b) => {
      const [ta, ha] = a.split('|')
      const [tb, hb] = b.split('|')
      return (order.indexOf(ta) - order.indexOf(tb)) || (Number(ha) - Number(hb))
    })[0]
    const chosen = (preferred && passedProfiles.includes(preferred) ? preferred : null) ?? fastest
    const [tf, h] = chosen.split('|')
    selectedProfile = chosen
    saveConfig({ yuanxi: { enabled: true, engine: 'yuanshi', timeframe: tf, horizonBars: Number(h) || 1, mode: 'primary', baseUrl } })
    configured = true
  }
  const profileRows = Object.entries(model.profiles ?? {}).map(([key, row]) => ({
    key,
    passed: row.gate?.passed === true,
    direction_accuracy: row.metrics?.direction_accuracy ?? null,
    val_net_mean: row.metrics?.val_net_mean ?? null,
    val_loss: row.metrics?.val_loss ?? null,
    val_samples: row.metrics?.val_samples ?? null,
    trades: row.metrics?.trades ?? null,
    reasons: row.gate?.reasons ?? [],
  }))
  const summary = {
    kind: 'unified',
    version: model.version,
    status: model.status,
    device: model.device ?? result.device ?? null,
    architecture: model.architecture ?? null,
    input_dim: model.input_dim ?? null,
    elapsed_ms: model.training?.duration_ms ?? null,
    wall_ms: Date.now() - startedAt,
    passed_profiles: passedProfiles,
    rejected_profiles: model.gate?.rejected_profiles ?? [],
    profiles: profileRows,
    cache: result.cache ?? null,
    uniqueCounts: result.uniqueCounts ?? null,
    dataErrors: result.dataErrors ?? {},
    configured,
    selected_profile: selectedProfile,
  }
  console.log(`[unified] ${model.version} status=${model.status} device=${summary.device} train=${((summary.elapsed_ms ?? 0) / 1000).toFixed(1)}s wall=${((summary.wall_ms ?? 0) / 1000).toFixed(1)}s passed=${passedProfiles.join(',') || '-'} cacheHits=${result.cache?.hits ?? 0} fetchedPages=${result.cache?.fetchedPages ?? 0}`)
  console.log(JSON.stringify(summary, null, 2))
  if (!passed) {
    console.error('没有任何 profile 通过验证门：该统一版本保存为 rejected，不会用于交易。')
    return 3
  }
  if (configured) console.log(`已配置：engine=yuanshi（统一模型家族 ys-unified-*），当前 profile=${selectedProfile}（启用 ${passedProfiles.join(', ')}）`)
  return 0
}

async function startPaper() {
  const normalized = await import('../packages/d01-quant/quant/yuanxi/mtf-collector.js')
  const { resolveYuanxiConfig } = await import('../packages/d01-quant/quant/yuanxi/provider.js')
  const { loadConfig, saveConfig } = await import('../packages/d01-quant/quant/config.js')
  const config = loadConfig()
  const cfg = resolveYuanxiConfig(config)
  const engineRaw = opt('engine', 'yuanshi')
  // Canonical engine ids: yuanshi | macro | mtf | ys | rules. Legacy 'unified'
  // is an alias of 'yuanshi' (the unified model family keeps `ys-unified-*`
  // versions). 'macro' trades the deployed YS-Macro live model (ys-macro-*).
  const engine = engineRaw === 'unified' || engineRaw === 'yuanshi' ? 'yuanshi'
    : engineRaw === 'mtf' ? 'mtf'
      : engineRaw === 'ys' ? 'ys'
        : engineRaw === 'rules' ? 'rules'
          : engineRaw === 'macro' ? 'macro'
            : null
  if (!engine) throw new Error(`不支持的 engine ${engineRaw}；可用：yuanshi（旧别名 unified）/ macro / mtf / ys / rules`)
  const timeframeOpt = opt('timeframe', 'auto')
  // Automatic fastest-active-profile selection applies to the model families
  // that have an active map: yuanshi (unified) and mtf. ys/rules have no auto.
  const autoProfile = (engine === 'yuanshi' || engine === 'mtf') && timeframeOpt === 'auto'
  // engine=rules never needs a timeframe (classic strategies, no model call).
  // rules needs no timeframe; 'auto' on ys (a fixed 1h/8h model) just falls back to the configured one.
  let timeframe = engine === 'rules' ? null : (autoProfile || timeframeOpt === 'auto' ? cfg.timeframe : timeframeOpt)
  if (engine !== 'rules' && !normalized.MTF_TIMEFRAMES[timeframe]) throw new Error(`不支持的周期 ${timeframe}`)
  let horizonBars = Math.max(1, Math.min(24, Math.round(positive(opt('horizon', opt('horizon-bars', cfg.horizonBars)), 1))))
  const goals = {
    profitPct: positive(opt('profit'), 2),
    lossPct: positive(opt('loss'), 1),
    hours: positive(opt('hours'), 24),
    maxTrades: Math.round(positive(opt('trades'), 40)),
  }
  // Full-market (engine=macro): --symbols accepts any OKX base/key/instId
  // (RKLB/ORCL/SOXL/XAU...). Without --symbols the pool comes from the macro
  // deploy's `symbols` when present, else an existing fullmarket config pool /
  // collector universe.json; only an old 4-coin deploy with no fullmarket
  // signal keeps the legacy BTC/ETH/SOL/BNB pool. Other engines keep the old
  // 4-coin default when --symbols is omitted.
  const explicitSymbols = parseSymbols(opt('symbols'))
  const { fullmarketUniverseKeys, resolveStartPaperUniverse } = await import('../packages/d01-quant/quant/yuanxi/market.js')
  let macroDeploy = null
  if (engine === 'macro') {
    try { macroDeploy = JSON.parse(readFileSync(join(stateRoot, 'state', 'yuanxi', 'macro', 'deploy.json'), 'utf8').replace(/^\uFEFF/, '')) } catch { macroDeploy = null }
  }
  const resolvedUniverse = resolveStartPaperUniverse({
    engine,
    explicitBases: explicitSymbols,
    deploy: macroDeploy,
    configUniverse: config.universe,
    fullmarketKeys: fullmarketUniverseKeys(),
    legacyBases: normalized.MTF_SYMBOLS,
  })
  const tradeUniverse = resolvedUniverse.universe
  const universeSource = resolvedUniverse.source
  if (config.trading?.mode === 'live') {
    throw new Error('当前 config.trading.mode=live；一键纸面脚本不会接管实盘。请先把模式改回 paper，或使用 D-01 面板。')
  }
  // engine=rules is the classic D-01 strategy path and engine=macro trades the
  // already-running macro live loop: neither needs the YUANSHI model service,
  // training or an active yS/MTF model. The runner starts as usual.
  if (engine !== 'rules' && engine !== 'macro') await startService()
  await stopRunner()
  if (engine === 'yuanshi') {
    const unifiedModule = await import('../packages/d01-quant/quant/yuanxi/unified.js')
    // yuanshiClient === unifiedClient (the `${engine}Client` family selector).
    const selectEngineClient = unifiedModule[`${engine}Client`] ?? unifiedModule.unifiedClient
    const rawClient = await makeClient()
    const u = selectEngineClient(rawClient)
    const order = Object.keys(normalized.MTF_TIMEFRAMES)
    const fastestActive = map => {
      const keys = Object.keys(map ?? {}).filter(k => map[k])
      keys.sort((a, b) => {
        const [ta, ha] = a.split('|')
        const [tb, hb] = b.split('|')
        return (order.indexOf(ta) - order.indexOf(tb)) || (Number(ha) - Number(hb))
      })
      return keys[0] ?? null
    }
    let key = autoProfile ? null : `${timeframe}|${horizonBars}`
    let models = await u.mtfModels()
    let active = key ? (models?.active?.[key] ?? null) : null
    if (autoProfile) {
      const picked = fastestActive(models?.active)
      if (picked) {
        key = picked
        ;[timeframe, horizonBars] = picked.split('|').map((v, i) => i === 1 ? Number(v) : v)
        active = models.active[picked]
      }
    }
    if (!active || flag('force-train')) {
      const rc = await trainUnifiedAction({ configure: true, quiet: false })
      if (rc !== 0) {
        models = await u.mtfModels()
        const again = models?.active ?? {}
        if (autoProfile) key = fastestActive(again)
        if (!key || !again[key]) throw new Error('没有可用的 Unified active 模型，训练未通过验证门；纸面 runner 不启动')
        ;[timeframe, horizonBars] = key.split('|').map((v, i) => i === 1 ? Number(v) : v)
        console.log(`新训练未通过，继续使用已有 active 模型 ${again[key]}`)
      }
      if (flag('force-train') || !active) {
        models = await u.mtfModels()
        const again = models?.active ?? {}
        if (autoProfile) key = fastestActive(again)
        if (!key || !again[key]) throw new Error('没有可用的 Unified active 模型，训练未通过验证门；纸面 runner 不启动')
        ;[timeframe, horizonBars] = key.split('|').map((v, i) => i === 1 ? Number(v) : v)
        active = again[key]
      }
    } else {
      console.log(`使用已有 Unified 模型：${key} → ${active}`)
    }
    saveConfig({ universe: tradeUniverse, yuanxi: { enabled: true, engine: 'yuanshi', timeframe, horizonBars, mode: opt('mode', 'primary') === 'advisory' ? 'advisory' : 'primary', baseUrl } })
    const cfgNow = resolveYuanxiConfig(loadConfig())
    console.log(`配置：engine=yuanshi（统一模型家族 ys-unified-*）timeframe=${timeframe} horizonBars=${horizonBars} enabled=true mode=${cfgNow.mode}（单模型，多周期为输入因子）`)
  } else if (engine === 'mtf') {
    const client = await makeClient()
    const order = Object.keys(normalized.MTF_TIMEFRAMES)
    const fastestActive = map => {
      const keys = Object.keys(map ?? {}).filter(k => map[k])
      keys.sort((a, b) => {
        const [ta, ha] = a.split('|')
        const [tb, hb] = b.split('|')
        return (order.indexOf(ta) - order.indexOf(tb)) || (Number(ha) - Number(hb))
      })
      return keys[0] ?? null
    }
    let key = autoProfile ? null : `${timeframe}|${horizonBars}`
    let models = await client.mtfModels()
    let active = key ? (models?.active?.[key] ?? null) : null
    if (autoProfile) {
      const picked = fastestActive(models?.active)
      if (picked) {
        key = picked
        ;[timeframe, horizonBars] = picked.split('|').map((v, i) => i === 1 ? Number(v) : v)
        active = models.active[picked]
      }
    }
    if (!active || flag('force-train')) {
      const rc = await trainMtfAction({ configure: true, quiet: false })
      if (rc !== 0) {
        const again = await client.mtfModels()
        if (autoProfile) {
          const picked = fastestActive(again?.active)
          if (picked) {
            key = picked
            ;[timeframe, horizonBars] = picked.split('|').map((v, i) => i === 1 ? Number(v) : v)
            active = again.active[picked]
          }
        } else if (again?.active?.[key]) {
          active = again.active[key]
        }
        if (!active) throw new Error('没有可用的 MTF active 模型，训练未通过验证门；纸面 runner 不启动')
        console.log(`新训练未通过，继续使用已有 active 模型 ${active}`)
      } else if (!active && autoProfile) {
        // Training passed and produced an active model; adopt the fastest profile it enabled.
        models = await client.mtfModels()
        const picked = fastestActive(models?.active)
        if (!picked) throw new Error('训练完成但没有可用的 MTF active 模型；纸面 runner 不启动')
        key = picked
        ;[timeframe, horizonBars] = picked.split('|').map((v, i) => i === 1 ? Number(v) : v)
        active = models.active[picked]
      }
    } else {
      console.log(`使用已有 MTF 模型：${key} → ${active}`)
    }
    saveConfig({ universe: tradeUniverse, yuanxi: { enabled: true, engine: 'mtf', timeframe, horizonBars, mode: opt('mode', 'primary') === 'advisory' ? 'advisory' : 'primary', baseUrl } })
    const cfgNow = resolveYuanxiConfig(loadConfig())
    console.log(`配置：engine=mtf timeframe=${timeframe} horizonBars=${horizonBars} enabled=true mode=${cfgNow.mode}`)
  } else if (engine === 'rules') {
    saveConfig({ universe: tradeUniverse, yuanxi: { enabled: true, engine: 'rules', mode: opt('mode', 'primary') === 'advisory' ? 'advisory' : 'primary', baseUrl } })
    console.log('配置：engine=rules（经典 D-01 规则策略；不调用模型、不训练、不要求 active 模型）。runner 照常启动。')
  } else if (engine === 'macro') {
    // Main engine = deployed YUANSHI-Macro model. No training, no manual
    // refresh, no local model service: the 7-day macro live loop (separate
    // process) writes live/forecasts.jsonl at UTC 4h/8h/12h/24h boundaries and
    // D-01 reads source='live', high-confidence rows via the macro adapter.
    saveConfig({ universe: tradeUniverse, yuanxi: { enabled: true, engine: 'macro', timeframe, horizonBars, mode: opt('mode', 'primary') === 'advisory' ? 'advisory' : 'primary', baseUrl } })
    const cfgNow = resolveYuanxiConfig(loadConfig())
    console.log(`配置：engine=macro（元始宏观 live 预测；timeframe=${timeframe} horizonBars=${horizonBars} mode=${cfgNow.mode}；量化池 ${tradeUniverse.length} 个品种，来源 ${universeSource}）。不训练/不手工刷新：使用已部署的 ys-macro-* 模型与正在运行的 macro live loop；live 只在 UTC 4h/8h/12h/24h 边界写预测。runner 照常启动。`)
  } else {
    saveConfig({ universe: tradeUniverse, yuanxi: { enabled: true, engine: 'ys', mode: opt('mode', 'primary') === 'advisory' ? 'advisory' : 'primary', baseUrl } })
    console.log('配置：engine=ys（1h bar → 8h 持有，43 因子）。runner 会在下一个预窗口产生信号；未到窗口时保持空仓/现有仓位由止损管理。')
  }
  ensureRunDir()
  const fd = openSync(runnerLog, 'a')
  const runner = spawn(process.execPath, [join(repoRoot, 'scripts', 'yuanshi-paper-runner.mjs'),
    '--profit', String(goals.profitPct), '--loss', String(goals.lossPct), '--hours', String(goals.hours), '--trades', String(goals.maxTrades),
    ...(positive(opt('tick-seconds'), 0) ? ['--tick-seconds', String(positive(opt('tick-seconds'), 0))] : []),
  ], {
    cwd: repoRoot,
    env: process.env,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd],
  })
  try { closeSync(fd) } catch { /* ignore */ }
  runner.unref()
  writePid(runnerPidFile, runner.pid)
  writeFileSync(runnerMetaFile, JSON.stringify({
    pid: runner.pid,
    startedAt: new Date().toISOString(),
    engine,
    universe: tradeUniverse,
    universeSource,
    timeframe: engine === 'mtf' || engine === 'macro' ? timeframe : null,
    horizonBars: engine === 'mtf' || engine === 'macro' ? horizonBars : 8,
    goals,
    paperOnly: true,
  }, null, 2))
  await sleep(2500)
  if (!alive(runner.pid)) {
    removeFile(runnerPidFile)
    removeFile(runnerMetaFile)
    throw new Error(`纸面 runner 启动后立即退出：${runnerLog}${logTail(runnerLog)}`)
  }
  console.log(`纸面 runner 已启动（pid ${runner.pid}）：目标 +${goals.profitPct}% / -${goals.lossPct}% / ${goals.hours}h / 最多 ${goals.maxTrades} 笔`)
  console.log(`日志：${runnerLog}`)
  console.log(`停止：.\\scripts\\stop-yuanshi-paper.ps1（或 node scripts/yuanshi-control.mjs stop-paper）`)
  console.log(JSON.stringify({ ok: true, engine, timeframe: engine === 'ys' ? null : timeframe, horizonBars, goals, universe: tradeUniverse, universeSource, service: baseUrl, runnerPid: runner.pid, log: runnerLog }, null, 2))
}

async function printStatus() {
  const h = await health()
  const servicePid = readPid(servicePidFile)
  const runnerPid = readPid(runnerPidFile)
  let meta = null
  try { meta = JSON.parse(readFileSync(runnerMetaFile, 'utf8')) } catch { /* none */ }
  const { getSession } = await import('../packages/d01-quant/quant/session.js')
  const { loadConfig } = await import('../packages/d01-quant/quant/config.js')
  const { loadState } = await import('../packages/d01-quant/quant/paper.js')
  const config = loadConfig()
  const session = getSession()
  const paper = loadState()
  const yx = config.yuanxi ?? {}
  const result = {
    service: { ok: Boolean(h), url: baseUrl, pid: alive(servicePid) ? servicePid : null, activeVersion: h?.active_version ?? null, autoTrain: h?.auto_train ?? null, autoPromote: h?.auto_promote ?? null },
    runner: { alive: Boolean(runnerPid && alive(runnerPid)), pid: runnerPid && alive(runnerPid) ? runnerPid : null, meta },
    config: { enabled: yx.enabled === true, engine: yx.engine === 'unified' ? 'yuanshi' : (yx.engine ?? 'yuanshi'), timeframe: yx.timeframe ?? null, horizonBars: yx.horizonBars ?? null, mode: yx.mode ?? 'primary', tradingMode: config.trading?.mode ?? 'paper' },
    session: { status: session.status, runId: session.runId ?? null, stopReason: session.stopReason ?? null, goals: session.goals ?? null },
    paper: { equity: paper.equity ?? null, openPositions: Object.keys(paper.positions ?? {}).length, trades: paper.trades?.length ?? 0 },
    paths: { stateRoot, serviceHome, runnerLog, serviceLog },
  }
  if (flag('json')) { console.log(JSON.stringify(result, null, 2)); return }
  console.log(`服务      ${result.service.ok ? '运行' : '未运行'}  ${baseUrl}  pid=${result.service.pid ?? '—'}  active=${result.service.activeVersion ?? '—'}`)
  console.log(`Runner    ${result.runner.alive ? '运行' : '未运行'}  pid=${result.runner.pid ?? '—'}${meta ? `  目标=${JSON.stringify(meta.goals)}` : ''}`)
  console.log(`配置      enabled=${result.config.enabled} engine=${result.config.engine} timeframe=${result.config.timeframe ?? '—'} horizon=${result.config.horizonBars ?? '—'} mode=${result.config.mode} trading=${result.config.tradingMode}`)
  console.log(`会话      ${session.status}${session.stopReason ? ` (${session.stopReason})` : ''}  goals=${JSON.stringify(session.goals ?? null)}`)
  console.log(`纸面      权益=${paper.equity ?? '—'} 持仓=${result.paper.openPositions} 已平仓=${result.paper.trades}`)
  console.log(`日志      ${runnerLog}`)
  if (h) console.log(`服务日志  ${serviceLog}`)
}

async function main() {
  switch (command) {
    case 'start':
    case 'start-service':
      await startService({ foreground: flag('foreground') })
      return 0
    case 'stop':
    case 'stop-all':
      await stopAll({ keepService: flag('keep-service') })
      return 0
    case 'status':
      await printStatus()
      return 0
    case 'train-mtf':
      return await trainMtfAction()
    case 'train-unified':
      return await trainUnifiedAction()
    case 'start-paper':
      await startPaper()
      return 0
    case 'stop-paper':
      await stopAll({ keepService: flag('keep-service') })
      return 0
    case 'help':
    case '--help':
      console.log('usage: node scripts/yuanshi-control.mjs <start|stop|status|start-paper|stop-paper|train-unified|train-mtf> [options]')
      return 0
    default:
      throw new Error(`未知命令 ${command}`)
  }
}

try {
  const code = await main()
  process.exitCode = Number.isInteger(code) ? code : 0
} catch (error) {
  console.error(`[yuanshi-control] ${short(error, 600)}`)
  process.exitCode = 1
}
