#!/usr/bin/env node
/**
 * Cross-process YUANSHI integration smoke.
 *
 * Starts the real Python model service on a free local port with an isolated
 * home, drives the public HTTP contract through the same JS client D-01 uses,
 * feeds synthetic 8h packets/outcomes through forecast → label → training,
 * and exercises promotion/rollback when the validation gate passes.
 *
 *   node scripts/yuanshi-e2e.mjs
 *   YUANSHI_PYTHON=/path/to/python YUANSHI_REPO=/path/to/Project-YUANSHI node scripts/yuanshi-e2e.mjs
 *
 * This is a developer smoke, not part of the default `npm test`: it needs
 * Python + torch in addition to Node. No network, exchange account or order is
 * involved; packets are synthetic and only `/tmp` state is written.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const cockpitRoot = resolve(here, '..')
const workspace = resolve(cockpitRoot, '..')
const harness = resolve(workspace, '..')

function pickPython() {
  const candidates = [
    process.env.YUANSHI_PYTHON,
    join(harness, '.venv', 'Scripts', 'python.exe'),
    join(harness, '.venv', 'bin', 'python'),
    join(workspace, '.venv', 'Scripts', 'python.exe'),
    join(workspace, '.venv', 'bin', 'python'),
    join(cockpitRoot, '.venv', 'Scripts', 'python.exe'),
    join(cockpitRoot, '.venv', 'bin', 'python'),
  ].filter(Boolean)
  return candidates.find(path => existsSync(path)) ?? null
}

const repo = process.env.YUANSHI_REPO || join(workspace, 'Project-YUANSHI')
const python = pickPython()
if (!python) {
  console.error('找不到 Python。请设置 YUANSHI_PYTHON 指向安装了 numpy 与 torch 的解释器。')
  process.exit(2)
}
if (!existsSync(join(repo, 'yuanxi_service', '__main__.py'))) {
  console.error(`找不到 ${repo}/yuanxi_service。请设置 YUANSHI_REPO。`)
  process.exit(2)
}

const { createYuanxiClient } = await import('../packages/d01-quant/quant/yuanxi/client.js')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const home = mkdtempSync(join(tmpdir(), 'yuanshi-e2e-'))
let child = null
let stderr = ''
let stdout = ''

async function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolvePort(port))
    })
  })
}

function helper(script, timeout = 120_000) {
  const result = spawnSync(python, ['-c', script], {
    cwd: repo,
    env: { ...process.env, PYTHONPATH: repo, PYTHONIOENCODING: 'utf-8' },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout,
  })
  if (result.status !== 0) throw new Error(`helper failed (${result.status}): ${String(result.stderr || result.stdout || '').slice(0, 1200)}`)
  try {
    return JSON.parse(result.stdout)
  } catch (error) {
    throw new Error(`helper output was not JSON (${String(result.stdout).length} chars): ${String(error?.message ?? error).slice(0, 300)}`)
  }
}

function buildPackets() {
  return helper([
    'import sys, json, time',
    'sys.path.insert(0, "yuanxi_service/tests")',
    'sys.path.insert(0, ".")',
    'import helpers',
    'step = helpers.STEP',
    'now = int(time.time() * 1000)',
    'floor = (now // step) * step',
    'pairs = [("binance", "BTC"), ("binance", "ETH"), ("binance", "SOL"), ("binance", "BNB"), ("okx", "BTC"), ("okx", "ETH"), ("okx", "SOL"), ("okx", "BNB")]',
    'out = []',
    'for k in range(4, 12):',
    '    entry = floor - k * step',
    '    for j, (venue, symbol) in enumerate(pairs):',
    '        out.append(helpers.make_packet(entry_ms=entry, venue=venue, symbol=symbol, seed=100 + k * 13 + j))',
    'print(json.dumps(out))',
  ].join('\n'))
}

async function waitHealth(client, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    try {
      const health = await client.health()
      if (health?.ok) return health
    } catch (error) { last = error }
    await sleep(400)
  }
  throw new Error(`service did not become healthy: ${last?.message ?? 'timeout'}`)
}

async function waitJob(client, id, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const payload = await client.job(id)
    const job = payload?.job ?? payload
    if (job && ['completed', 'failed'].includes(job.status)) return job
    await sleep(300)
  }
  throw new Error(`training job ${id} did not finish`)
}

function outcomeFor(forecast, index) {
  const entry = 100
  const drift = ((index % 9) - 4) * 0.15
  const exit = Number((entry * (1 + drift / 100)).toFixed(6))
  return {
    prediction_id: forecast.prediction_id,
    entry_ms: forecast.entry_ms,
    exit_ms: forecast.exit_ms,
    entry_price: entry,
    exit_price: exit,
    high: Math.max(entry, exit) * 1.004,
    low: Math.min(entry, exit) * 0.996,
    funding_paid: 0.0001,
    label_ready_at: forecast.exit_ms + 2 * 3600_000,
  }
}

async function main() {
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  console.log(`[e2e] starting service on ${baseUrl} (home=${home})`)
  child = spawn(python, [
    '-m', 'yuanxi_service', 'serve',
    '--host', '127.0.0.1', '--port', String(port),
    '--home', home,
    '--artifacts', join(repo, 'artifacts', 'perps'),
    '--no-auto-train',
  ], { cwd: repo, env: { ...process.env, PYTHONPATH: repo, PYTHONUNBUFFERED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', chunk => { stdout += String(chunk) })
  child.stderr.on('data', chunk => { stderr += String(chunk) })

  const client = createYuanxiClient({ baseUrl, timeoutMs: 20_000 })
  const health = await waitHealth(client)
  const activeBefore = health.active_version
  console.log(`[e2e] healthy: active=${activeBefore} version=${health.version}`)
  if (!activeBefore) throw new Error('service has no active model')

  const packets = buildPackets()
  console.log(`[e2e] generated ${packets.length} synthetic packets`)
  const forecasts = []
  for (const packet of packets) {
    const response = await client.forecast(packet)
    if (!response?.forecast?.prediction_id) throw new Error(`forecast missing for ${packet.venue}-${packet.symbol}`)
    forecasts.push(response.forecast)
  }
  console.log(`[e2e] forecasts sealed: ${forecasts.length}`)

  const outcomes = forecasts.map((forecast, index) => outcomeFor(forecast, index))
  const settled = await client.outcomes(outcomes)
  if (!settled?.ok) throw new Error(`outcome batch failed: ${JSON.stringify(settled)}`)
  console.log(`[e2e] outcomes accepted=${settled.accepted} duplicates=${settled.duplicates}`)

  const stats = await client.datasetStats()
  const labeled = Number(stats?.stats?.labeled_count ?? stats?.stats?.sample_count ?? stats?.labeled_count ?? stats?.sample_count ?? 0)
  console.log(`[e2e] labeled samples=${labeled}`)
  if (labeled < forecasts.length) throw new Error(`expected ${forecasts.length} labeled samples, got ${labeled}`)

  const started = await client.startTraining({
    min_samples: 32,
    min_train_samples: 16,
    min_val_samples: 8,
    min_new: 0,
    steps: 30,
    batch_size: 16,
    lr: 0.0005,
    min_improve: 0,
    val_fraction: 0.25,
    auto_promote: false,
  })
  const jobId = started?.job?.id
  if (!jobId) throw new Error(`training did not start: ${JSON.stringify(started)}`)
  console.log(`[e2e] training job=${jobId}`)
  const job = await waitJob(client, jobId)
  if (job.status !== 'completed') throw new Error(`training job ended ${job.status}: ${job.error ?? ''}`)
  const gate = job.gate ?? job.result?.gate ?? null
  const version = job.model_version ?? job.version ?? job.result?.version ?? job.result?.model_version ?? null
  const passed = gate?.passed === true
  console.log(`[e2e] job completed gate.passed=${passed} candidate=${version ?? '—'}`)

  const modelsAfterJob = await client.models()
  const activeAfterJob = modelsAfterJob.active
  if (activeAfterJob !== activeBefore) throw new Error('active model changed without promotion')

  if (passed && version) {
    const candidate = (modelsAfterJob.versions ?? []).find(row => row.version === version)
    if (candidate?.status !== 'shadow') throw new Error(`passed candidate is ${candidate?.status}, expected shadow`)
    const promoted = await client.promote(version, 'e2e promotion')
    if (!promoted?.ok) throw new Error('promotion failed')
    const afterPromote = await client.models()
    if (afterPromote.active !== version) throw new Error(`promotion did not switch active (got ${afterPromote.active})`)
    const rolledBack = await client.promote(activeBefore, 'e2e rollback')
    if (!rolledBack?.ok) throw new Error('rollback failed')
    const afterRollback = await client.models()
    if (afterRollback.active !== activeBefore) throw new Error(`rollback did not restore ${activeBefore} (got ${afterRollback.active})`)
    console.log(`[e2e] promote → ${version}, rollback → ${activeBefore}: OK`)
  } else {
    const candidate = version ? (modelsAfterJob.versions ?? []).find(row => row.version === version) : null
    if (candidate && candidate.status !== 'rejected') throw new Error(`gate rejected candidate should be rejected, got ${candidate.status}`)
    console.log('[e2e] gate rejected candidate; active unchanged and no promotion attempted: OK')
  }

  const open = await client.predictions({ status: 'open' })
  console.log(`[e2e] open predictions remaining=${open?.predictions?.length ?? 0}`)
  console.log('[e2e] PASS')
}

try {
  await main()
} catch (error) {
  console.error(`[e2e] FAIL: ${error?.message ?? error}`)
  if (stderr.trim()) console.error(`--- service stderr ---\n${stderr.slice(-2500)}`)
  process.exitCode = 1
} finally {
  if (child) {
    child.kill()
    await sleep(300)
    if (!child.killed) child.kill('SIGKILL')
  }
  try { rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) } catch {}
}
