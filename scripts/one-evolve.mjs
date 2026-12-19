#!/usr/bin/env node
/**
 * YUANSHI-ONE continuous evolution worker.
 *   node scripts/one-evolve.mjs --loop [--state-root ...] [--train-blocks 100]
 *   node scripts/one-evolve.mjs --once [--train]     (one collect / one bounded train+gate cycle)
 *
 * Default: enabled. Every ~30s structures market+global+sentiment/counterparty
 * data into one/stream/*.jsonl. Every trainEveryMin (or on train.request) runs
 * a bounded GPU warm-start fine-tune of ONE (v3 ALL, 434 inputs) on a rolling
 * chronological window, evaluates on the latest holdout, gates it, and — only
 * if the gate passes — promotes the candidate into one/active.json and
 * auto-deploys/restarts the macro live loop. The previous active is always kept
 * for rollback; a failed deploy rolls the previous deploy back. The worker
 * never places orders and never edits paper/live ledgers.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, appendFileSync, copyFileSync, mkdirSync, unlinkSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { onePaths, ensureOneInit, loadOneConfig, readJsonSafe, writeJsonAtomic, collectAndStore, pidAlive, readEvolution, ONE_VERSION } from './one-core.mjs'
import { startLiveMacro, stopLiveMacro } from './yuanshi-macro-train.mjs'
import { gateCandidate, explorationPlan } from './one-gate.mjs'

const argv = process.argv.slice(2)
const arg = (name, fallback = null) => { const i = argv.indexOf(`--${name}`); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback }
const flag = name => argv.includes(`--${name}`)

const stateRoot = arg('state-root', process.env.D01_STATE_DIR || 'C:\\Users\\peng\\.dsh\\d01-quant')
const liveDataDir = arg('data-dir', process.env.D01_FULLMARKET_LIVE_DIR || 'C:\\deepseek-harness\\fullmarket-live-data')
const macroStateDir = arg('macro-state-dir', process.env.D01_FULLMARKET_DIR || 'C:\\deepseek-harness\\fullmarket-state')
const fullmarketDir = arg('fullmarket-dir', existsSync('C:\\deepseek-harness\\repos\\Project-YUANSHI\\tools\\yuanshi_macro\\fullmarket\\v3_train.py')
  ? 'C:\\deepseek-harness\\repos\\Project-YUANSHI\\tools\\yuanshi_macro\\fullmarket'
  : (existsSync('C:\\deepseek-harness\\repos\\Project-YUANSHI\\tools\\yuanshi_macro\\fullmarket\\v3_train.py') ? 'C:\\deepseek-harness\\repos\\Project-YUANSHI\\tools\\yuanshi_macro\\fullmarket' : ''))
const evidenceStateDir = arg('evidence-state-dir', join(stateRoot, 'state'))
const pythonExe = arg('python', process.env.ONE_PYTHON || (existsSync('C:\\deepseek-harness\\.venv\\Scripts\\python.exe') ? 'C:\\deepseek-harness\\.venv\\Scripts\\python.exe' : 'python'))
const paths = onePaths(stateRoot)
const once = flag('once')
const wantTrain = flag('train')
const log = (...a) => console.log(new Date().toISOString(), ...a)

function appendEvolution(round) { try { ensureOneInit(paths); appendFileSync(paths.evolution, JSON.stringify(round) + '\n') } catch { /* best effort */ } }
function updateStatus(patch) { const cur = readJsonSafe(paths.status, {}) || {}; const next = { ...cur, ...patch, updatedAt: new Date().toISOString() }; writeJsonAtomic(paths.status, next); return next }
function aliveElsewhere() { const st = readJsonSafe(paths.status, null); return st && Number(st.pid) !== process.pid && pidAlive(st.pid) }

async function runTrainer({ round, active, config, plan = null }) {
  const tag = `one-r${round}`
  const outDir = join(paths.candidatesDir, `round-${String(round).padStart(3, '0')}`)
  mkdirSync(outDir, { recursive: true })
  const script = join(fullmarketDir, 'one_train.py')
  if (!existsSync(script)) throw new Error(`one_train.py not found: ${script}`)
  const args = [script, '--out-dir', outDir, '--tag', tag, '--init-from', plan?.initFrom || active.checkpoint, '--compare-from', active.checkpoint, '--data-dir', liveDataDir, '--state-dir', macroStateDir, '--evidence-state-dir', evidenceStateDir, '--epochs', String(plan?.epochs ?? config.epochs ?? 1), '--max-train-blocks', String(plan?.maxTrainBlocks ?? config.maxTrainBlocks ?? 100), '--val-groups', String(config.valGroups ?? 24), '--max-hours', String(config.maxHours ?? 0.05), '--lr', String(plan?.lr ?? 0.0002), '--device', 'cuda']
  const logs = { stdout: join(outDir, 'train.stdout.log'), stderr: join(outDir, 'train.stderr.log') }
  const outFd = []; let stdout = ''; let stderr = ''
  const timeoutMs = Math.max(240_000, Math.round((Number(config.maxHours) || 0.05) * 3600_000) + 300_000)
  const result = await new Promise((resolve) => {
    let done = false; let child
    try { child = spawn(pythonExe, args, { cwd: fullmarketDir, env: { ...process.env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { resolve({ ok: false, error: String(e?.message ?? e) }); return }
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); try { child.kill() } catch { /* ignore */ } try { writeFileSync(logs.stdout, stdout); writeFileSync(logs.stderr, stderr) } catch { /* ignore */ } resolve(r) }
    const timer = setTimeout(() => finish({ ok: false, error: `trainer timeout ${Math.round(timeoutMs / 60000)}min` }), timeoutMs)
    child.stdout.on('data', d => { stdout += String(d); if (stdout.length > 600_000) stdout = stdout.slice(-300_000) })
    child.stderr.on('data', d => { stderr += String(d); if (stderr.length > 200_000) stderr = stderr.slice(-100_000) })
    child.on('error', e => finish({ ok: false, error: `spawn: ${String(e?.message ?? e)}` }))
    child.on('close', code => {
      const line = stdout.split('\n').filter(l => l.startsWith('ONE_RESULT ')).pop()
      let parsed = null; try { parsed = line ? JSON.parse(line.slice('ONE_RESULT '.length)) : null } catch { /* ignore */ }
      finish({ ...(parsed || { ok: false, error: `no ONE_RESULT (exit ${code})`, stdoutTail: stdout.slice(-1200), stderrTail: stderr.slice(-1200) }), exitCode: code, logs, outDir })
    })
  })
  return { ...result, tag, outDir, logs }
}

async function deployOneCandidate({ candidate, res, config }) {
  if (config.autoDeploy === false) return { deployed: false, skipped: 'autoDeploy=false' }
  const prevDeploy = readJsonSafe(paths.deploy, null)
  const prevCkpt = prevDeploy?.ckptPath ?? prevDeploy?.modelPath ?? candidate.parentCheckpoint
  try {
    await stopLiveMacro({ stateRoot, env: process.env, waitMs: 4000 })
  } catch { /* best effort */ }
  const deploy = {
    ...(prevDeploy || {}), active: true, version: candidate.version, modelVersion: candidate.version,
    modelPath: candidate.checkpoint, ckptPath: candidate.checkpoint,
    modelFamily: 'fullmarket_v3', architecture: 'FullMarketNetV3 ALL (434=361+73) + cross-asset attention', paramCount: 765780,
    featureSet: 'all', featureContract: 'all', contractVersion: 'v3', profiles: ['4h', '8h', '12h', '24h'], profileKeys: ['4h|1', '8h|1', '12h|1', '24h|1'],
    threshold: candidate.threshold ?? prevDeploy?.threshold ?? 0.02777398,
    thresholds: candidate.thresholds || prevDeploy?.thresholds || {}, days: 7, dataDir: liveDataDir, stateRoot, source: 'one-continuous', continuous: true,
    updatedAt: new Date().toISOString(), lastDeployAt: new Date().toISOString(), lastDeployBy: 'one-continuous', parent: candidate.parentVersion,
  }
  writeJsonAtomic(paths.deploy, deploy)
  let live = null
  try { live = await startLiveMacro({ stateRoot, env: process.env, days: 7 }) } catch (e) { live = { ok: false, error: String(e?.message ?? e) } }
  if (live?.ok) return { deployed: true, pid: live.pid ?? null, alreadyRunning: Boolean(live.already_running) }
  // rollback deploy + old loop
  if (prevDeploy) writeJsonAtomic(paths.deploy, prevDeploy)
  try { await stopLiveMacro({ stateRoot, env: process.env, waitMs: 2000 }) } catch { /* ignore */ }
  if (prevDeploy) { try { await startLiveMacro({ stateRoot, env: process.env, days: 7 }) } catch { /* ignore */ } }
  return { deployed: false, error: live?.error || 'live start failed; previous deploy restored', rolledBackTo: prevDeploy?.version ?? null, prevCkpt }
}

async function trainCycle({ config }) {
  const st = readJsonSafe(paths.status, {}) || {}
  const active = readJsonSafe(paths.active, null)
  if (!active) throw new Error('no active ONE model')
  const round = Number(st.rounds || 0) + 1
  const startedAt = new Date().toISOString()
  let rejects = Number(st.consecutiveRejects ?? NaN)
  if (!Number.isFinite(rejects)) {
    // First run after upgrading from a status.json that predates the exploration
    // counter: count trailing rejected rounds from evolution.jsonl (r6-r10 = 5).
    const hist = readEvolution(paths, 12)
    rejects = 0
    for (let i = hist.length - 1; i >= 0 && hist[i] && hist[i].accepted !== true; i--) rejects += 1
  }
  const plan = explorationPlan({ consecutiveRejects: rejects, config, active })
  updateStatus({ training: 'training', lastError: null, trainingStartedAt: startedAt, lastRound: round, lastExploration: plan })
  log(`train round ${round} start (init=${plan.explore ? (plan.initFrom || active.checkpoint) : active.version}, blocks=${plan.maxTrainBlocks}, epochs=${plan.epochs}, lr=${plan.lr}, hours=${config.maxHours}, consecutiveRejects=${rejects})`)
  const res = await runTrainer({ round, active, config, plan })
  const gate = { ...gateCandidate(res, config, active), bias: res.bias || null, calibration: res.calibration || null, activeBaseline: res.activeBaseline || null }
  const candidateVersion = res.version || `one-r${round}`
  const roundRecord = { round, at: new Date().toISOString(), accepted: false, candidateVersion, versionBefore: active.version, versionAfter: active.version, activeVersion: active.version, parentVersion: active.version, metrics: { overallAcc: res.overallAcc, highConfAcc: res.highConfAcc, highConfSamples: res.highConfSamples, netMean: res.netMean, samples: res.testSamples }, baselines: res.baselines || {}, gate, elapsedSec: res.elapsedSec, split: res.split || null, exploration: plan, bias: res.bias || null, calibration: res.calibration || null, reportPath: res.reportPath || null, checkpointPath: res.checkpointPath || null, logs: res.logs || null, error: res.error || null }
  let promoted = false; let deployResult = null
  if (gate.passed && res.ok && existsSync(res.checkpointPath)) {
    const dest = join(paths.modelsDir, `${candidateVersion}.pt`)
    copyFileSync(res.checkpointPath, dest)
    const candidate = { ...active, version: candidateVersion, checkpoint: dest, parent: active.version, parentCheckpoint: active.checkpoint, initial: false, activatedAt: new Date().toISOString(), metrics: { overallAcc: res.overallAcc, netMean: res.netMean, highConfAcc: res.highConfAcc, highConfCoverage: res.highConfCoverage, highConfSamples: res.highConfSamples, samples: res.testSamples }, threshold: res.threshold ?? active.threshold, architecture: 'FullMarketNetV3 ALL (434=361+73) + cross-asset attention', profiles: ['4h', '8h', '12h', '24h'], round, gate }
    writeJsonAtomic(paths.active, candidate)
    // Store previous active's SAME-WINDOW metrics when available (from
    // --compare-from); rollback monitor compares against these, not against the
    // old fixed/previous holdout window. Existing r5→r4 previousActive keeps
    // its old metrics (no same-window baseline was recorded for r4 then).
    const prevMetrics = res.activeBaseline && !res.activeBaseline.error
      ? { overallAcc: res.activeBaseline.overallAcc, highConfAcc: res.activeBaseline.highConfAcc, highConfSamples: res.activeBaseline.highConfSamples, netMean: res.activeBaseline.netMean, samples: res.activeBaseline.samples, basis: 'same_test_window' }
      : (active.metrics || null)
    candidate.previousActive = { version: active.version, checkpoint: active.checkpoint, metrics: prevMetrics, threshold: active.threshold ?? null, architecture: active.architecture ?? null, profiles: active.profiles ?? null }
    writeJsonAtomic(paths.active, candidate)
    deployResult = await deployOneCandidate({ candidate, res, config })
    promoted = true
    roundRecord.accepted = true; roundRecord.versionAfter = candidateVersion; roundRecord.activeVersion = candidateVersion; roundRecord.promotedAt = candidate.activatedAt; roundRecord.deploy = deployResult
    log(`PROMOTED round ${round} ${candidateVersion} deploy=${JSON.stringify(deployResult)}`)
    if (deployResult?.deployed === false && config.autoDeploy !== false) roundRecord.note = 'candidate promoted in ONE registry; live deploy failed and previous loop/deploy restored'
  } else {
    log(`REJECTED round ${round}: ${gate.reasons.join('; ')}`)
  }
  appendEvolution(roundRecord)
  const now = Date.now()
  const statusPatch = { training: 'idle', lastTrainAt: new Date().toISOString(), nextTrainAt: new Date(now + Math.max(1, Number(config.trainEveryMin || 30)) * 60_000).toISOString(), lastRound: round, rounds: round, lastGate: gate, consecutiveRejects: gate.passed && res.ok ? 0 : rejects + 1, lastExploration: plan, lastResult: { version: candidateVersion, metrics: roundRecord.metrics, accepted: roundRecord.accepted, reportPath: res.reportPath || null, checkpointPath: res.checkpointPath || null, deploy: deployResult, error: res.error || null }, lastError: res.ok ? null : (res.error || 'train failed') }
  updateStatus(statusPatch)
  return { round, candidateVersion, accepted: roundRecord.accepted, gate, deploy: deployResult, metrics: roundRecord.metrics }
}

let stopping = false
async function main() {
  ensureOneInit(paths)
  const config = loadOneConfig(paths)
  if (once) {
    if (flag('collect-only')) { const { collector } = await collectAndStore({ paths, liveDataDir, macroStateDir }); console.log(JSON.stringify({ ok: true, collector }, null, 1)); return }
    if (wantTrain) { updateStatus({ pid: process.pid, state: 'running', startedAt: new Date().toISOString() }); const r = await trainCycle({ config }); console.log(JSON.stringify({ ok: true, result: r }, null, 1)); return }
    const { collector } = await collectAndStore({ paths, liveDataDir, macroStateDir }); console.log(JSON.stringify({ ok: true, collector }, null, 1)); return
  }
  if (aliveElsewhere()) { log('another ONE worker is alive; exit'); return }
  try { if (existsSync(paths.stop)) unlinkSync(paths.stop) } catch { /* ignore */ }
  writeJsonAtomic(paths.lock, { pid: process.pid, at: new Date().toISOString() })
  const startedAt = new Date().toISOString()
  updateStatus({ pid: process.pid, state: 'running', startedAt, training: 'idle', lastError: null, nextTrainAt: new Date(Date.now() + Math.max(10, Number(config.firstTrainDelaySec || 90)) * 1000).toISOString() })
  log(`ONE worker started pid=${process.pid} stateRoot=${stateRoot} collect=${config.collectMs}ms trainEvery=${config.trainEveryMin}min autoPromote=${config.autoPromote} autoDeploy=${config.autoDeploy}`)
  let nextCollectAt = 0
  let nextTrainAt = Date.now() + Math.max(10, Number(config.firstTrainDelaySec || 90)) * 1000
  const onStop = () => { stopping = true }
  process.on('SIGINT', onStop); process.on('SIGTERM', onStop)
  while (!stopping) {
    if (existsSync(paths.stop)) break
    const now = Date.now()
    try {
      if (now >= nextCollectAt) {
        nextCollectAt = now + Math.max(5, Math.min(300, Number(config.collectMs || 30000) / 1000)) * 1000
        try { const { collector } = await collectAndStore({ paths, liveDataDir, macroStateDir }); updateStatus({ collector: { lastCollectAt: collector.lastCollectAt, observations: collector.observations, factorCount: collector.factorCount, snapshotAgeMs: collector.snapshotAgeMs } }) } catch (e) { updateStatus({ lastError: `collect: ${String(e?.message ?? e).slice(0, 160)}` }) }
      }
      const trigger = existsSync(paths.trigger)
      if (trigger || now >= nextTrainAt) {
        if (trigger) { try { unlinkSync(paths.trigger) } catch { /* ignore */ } }
        if (config.enabled !== false) {
          try { await trainCycle({ config }) } catch (e) { updateStatus({ training: 'idle', lastError: `train: ${String(e?.message ?? e).slice(0, 200)}`, lastTrainAt: new Date().toISOString(), nextTrainAt: new Date(Date.now() + Math.max(1, Number(config.trainEveryMin || 30)) * 60_000).toISOString() }) }
        }
        nextTrainAt = Date.now() + Math.max(1, Number(config.trainEveryMin || 30)) * 60_000
      } else {
        const cur = readJsonSafe(paths.status, {}) || {}
        if (cur.state !== 'running' || cur.pid !== process.pid) updateStatus({ pid: process.pid, state: 'running', training: 'idle' })
        await new Promise(r => setTimeout(r, 2000))
      }
    } catch (e) { try { updateStatus({ lastError: String(e?.stack ?? e).slice(0, 300) }) } catch { /* ignore */ } await new Promise(r => setTimeout(r, 3000)) }
  }
  updateStatus({ state: 'stopped', training: 'idle', pid: null, stoppedAt: new Date().toISOString() })
  log('ONE worker stopped')
}
main().catch(err => { try { updateStatus({ state: 'error', training: 'idle', lastError: String(err?.stack ?? err).slice(0, 400), pid: null }) } catch { /* ignore */ } console.error(err); process.exitCode = 1 })
