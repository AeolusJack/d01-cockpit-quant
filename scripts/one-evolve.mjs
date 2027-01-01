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
import { onePaths, ensureOneInit, loadOneConfig, readJsonSafe, writeJsonAtomic, collectAndStore, pidAlive, readEvolution, ONE_VERSION, oneHoldoutDates, preservedNextTrainAt } from './one-core.mjs'
import { startLiveMacro, stopLiveMacro } from './yuanshi-macro-train.mjs'
import { gateCandidate, explorationPlan } from './one-gate.mjs'
import { ONE_POOL, oneChallengerAssessment, oneShouldTrial, onePickChallenger } from '../packages/d01-quant/quant/world/challenger-ladder.js'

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
  const hd = oneHoldoutDates(config)
  const args = [script, '--out-dir', outDir, '--tag', tag, '--init-from', plan?.initFrom || active.checkpoint, '--compare-from', active.checkpoint, '--data-dir', liveDataDir, '--state-dir', macroStateDir, '--evidence-state-dir', evidenceStateDir, '--epochs', String(plan?.epochs ?? config.epochs ?? 1), '--max-train-blocks', String(plan?.maxTrainBlocks ?? config.maxTrainBlocks ?? 100), '--val-groups', String(config.valGroups ?? 24), '--train-end', hd.trainEnd, '--val-start', hd.valStart, '--val-end', hd.valEnd, '--test-start', hd.testStart, '--max-hours', String(config.maxHours ?? 0.05), '--lr', String(plan?.lr ?? 0.0002), '--device', 'cuda', '--class-balance', String(plan?.classBalance ?? 'none'), '--class-weight-power', String(plan?.classWeightPower ?? 0.5), '--focal-gamma', String(plan?.focalGamma ?? 2.0), '--seed-base', String(plan?.seedBase ?? 41)]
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

function loadChallengers() {
  const v = readJsonSafe(join(paths.one, 'challengers.json'), null)
  return v && Array.isArray(v.items) ? { items: v.items, trials: Array.isArray(v.trials) ? v.trials : [], updatedAt: v.updatedAt || null } : { items: [], trials: [] }
}
function saveChallengers(pool) {
  const items = [...(pool.items || [])].sort((a, b) => Number(b.score || 0) - Number(a.score || 0)).slice(0, ONE_POOL.maxChallengers * 2)
  writeJsonAtomic(join(paths.one, 'challengers.json'), { schema: 'd01-one-challengers/v1', items, trials: (pool.trials || []).slice(-20), updatedAt: new Date().toISOString() })
  return { items, trials: pool.trials || [] }
}
function challengerSummary(pool) {
  const items = pool.items || []
  const best = onePickChallenger(items)
  return {
    count: items.filter(c => c.trialed !== true && c.hardBlocked !== true).length,
    total: items.length,
    trialAfterRejects: ONE_POOL.trialAfterRejects,
    minWatchedRounds: ONE_POOL.minWatchedRounds,
    best: best ? { version: best.version, round: best.round, score: best.score, watchedRounds: best.watchedRounds, metrics: best.metrics, reasons: (best.reasons || []).slice(0, 4) } : null,
    recent: items.slice(0, 5).map(c => ({ version: c.version, round: c.round, score: c.score, watchedRounds: c.watchedRounds, trialed: c.trialed === true, metrics: c.metrics })),
    trials: (pool.trials || []).slice(-5),
  }
}

/**
 * 1.0.107 accumulation: historical rejected rounds are evidence too. Group
 * rejected candidates by their metric signature; rounds that repeated the same
 * non-degenerate near-miss (e.g. 7 rounds of overall +5.3pp/edge while only
 * highConf was short-biased) seed the pool with watchedRounds = repeat count.
 * Only overall-positive-edge, non-collapsed, non-catastrophic candidates pass.
 */
function seedOneChallengersFromHistory(pool, active, round) {
  try {
    const ev = readFileSync(paths.evolution, 'utf8').trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
    const groups = new Map()
    for (const r of ev) {
      if (!r || r.accepted === true || !r.gate || !r.gate.edge || !r.checkpointPath || !existsSync(r.checkpointPath)) continue
      // Only recent evidence counts (last 20 rounds). Do NOT compare against
      // active.activatedAt: a rollback re-activates the old checkpoint with a
      // NEW activatedAt, which would wrongly exclude the very near-miss rounds
      // that happened just before the trial was rolled back.
      if (Number.isFinite(Number(round)) && Number(r.round) < Number(round) - 20) continue
      const edge = r.gate.edge
      const res = {
        ok: true, overallAcc: r.metrics?.overallAcc, highConfAcc: r.metrics?.highConfAcc, highConfSamples: r.metrics?.highConfSamples,
        netMean: r.metrics?.netMean, testSamples: r.metrics?.samples, baselines: r.baselines || {}, bias: r.bias || null,
        activeBaseline: r.gate.activeBaseline || null,
        highConfEdgeVsAlwaysDown: { delta: { acc: edge.highConfDeltaAcc }, ci95: { acc: edge.highConfCI } },
        overallEdgeVsAlwaysDown: { delta: { acc: edge.overallDeltaAcc, netMean: edge.overallDeltaNet }, ci95: { acc: edge.overallCI } },
      }
      const a = oneChallengerAssessment({ passed: false, reasons: r.gate.reasons || [] }, res, active)
      const ci = edge.overallCI
      if (!a.poolEligible || !(Array.isArray(ci) && Number(ci[0]) > 0)) continue
      const key = [res.overallAcc, res.highConfAcc, res.netMean].map(x => Number(x).toFixed(4)).join('|')
      const g = groups.get(key) || { count: 0, best: null, a }
      g.count += 1
      if (!g.best || Number(r.round) > Number(g.best.round)) g.best = r
      groups.set(key, g)
    }
    let best = null
    for (const g of groups.values()) {
      if (!g.best) continue
      const item = {
        version: g.best.candidateVersion, round: g.best.round, checkpoint: g.best.checkpointPath,
        metrics: g.a.metrics, score: g.a.score, reasons: g.a.reasons, softFlags: g.a.softFlags || [],
        addedAt: new Date().toISOString(), watchedRounds: Math.min(9, g.count), trialed: false,
        activeBaseline: g.best.gate.activeBaseline || null, source: 'history-seed', roundNote: `repeated ${g.count} rounds`,
      }
      if (!best || item.score > best.score || (item.score === best.score && item.watchedRounds > best.watchedRounds)) best = item
    }
    if (best && !pool.items.some(x => x.version === best.version)) pool.items.unshift(best)
    return pool
  } catch { return pool }
}

async function trainCycle({ config }) {
  const st = readJsonSafe(paths.status, {}) || {}
  const active = readJsonSafe(paths.active, null)
  if (!active) throw new Error('no active ONE model')
  const round = Number(st.rounds || 0) + 1
  const startedAt = new Date().toISOString()
  let rejects = Number(st.consecutiveRejects ?? NaN)
  if (!Number.isFinite(rejects)) {
    const hist = readEvolution(paths, 12)
    rejects = 0
    for (let i = hist.length - 1; i >= 0 && hist[i] && hist[i].accepted !== true; i--) rejects += 1
  }
  const plan = explorationPlan({ consecutiveRejects: rejects, config, active })
  updateStatus({ training: 'training', lastError: null, trainingStartedAt: startedAt, lastRound: round, lastExploration: plan })
  log(`train round ${round} start (init=${plan.explore ? (plan.initFrom || active.checkpoint) : active.version}, blocks=${plan.maxTrainBlocks === 0 ? 'ALL' : plan.maxTrainBlocks}, epochs=${plan.epochs}, lr=${plan.lr}, classBalance=${plan.classBalance || 'none'}, seedBase=${plan.seedBase || 41}, consecutiveRejects=${rejects})`)
  const res = await runTrainer({ round, active, config, plan })
  const gate = { ...gateCandidate(res, config, active), bias: res.bias || null, calibration: res.calibration || null, activeBaseline: res.activeBaseline || null }
  const assessment = oneChallengerAssessment(gate, res, active)
  const candidateVersion = res.version || `one-r${round}`
  const roundRecord = { round, at: new Date().toISOString(), accepted: false, promotion: null, gatePassed: gate.passed === true, trial: null, candidateVersion, versionBefore: active.version, versionAfter: active.version, activeVersion: active.version, parentVersion: active.version, metrics: { overallAcc: res.overallAcc, highConfAcc: res.highConfAcc, highConfSamples: res.highConfSamples, netMean: res.netMean, samples: res.testSamples }, baselines: res.baselines || {}, gate, elapsedSec: res.elapsedSec, split: res.split || null, exploration: plan, bias: res.bias || null, calibration: res.calibration || null, reportPath: res.reportPath || null, checkpointPath: res.checkpointPath || null, logs: res.logs || null, error: res.error || null, challenger: { assessment: assessment.hardBlocked ? 'hard-blocked' : (assessment.poolEligible ? 'pool-eligible' : 'gate-passed-or-noop'), hard: assessment.hard, score: assessment.score } }
  // ---- challenger pool: accumulate non-degenerate near-misses --------------
  let pool = loadChallengers()
  if (!pool.items.some(x => x.trialed !== true && !x.retiredAt)) pool = seedOneChallengersFromHistory(pool, active, round)
  for (const item of pool.items) {
    if (item && item.trialed !== true && !item.retiredAt) item.watchedRounds = Math.min(9, Number(item.watchedRounds || 0) + 1)
  }
  pool.items = pool.items.filter(item => item && !item.retiredAt && (round - Number(item.round || 0)) <= 12)
  let addedChallenger = null
  if (!gate.passed && res.ok === true && assessment.poolEligible && res.checkpointPath && existsSync(res.checkpointPath)) {
    const dir = join(paths.modelsDir, 'challengers')
    mkdirSync(dir, { recursive: true })
    const dest = join(dir, `${candidateVersion}.pt`)
    try { copyFileSync(res.checkpointPath, dest) } catch { /* best effort */ }
    const existing = pool.items.find(x => x.version === candidateVersion)
    if (existing) {
      Object.assign(existing, { metrics: assessment.metrics, score: assessment.score, reasons: assessment.reasons, round, watchedRounds: Math.max(1, existing.watchedRounds || 1), liveProfileOk: assessment.liveProfileOk === true, activeBaseline: res.activeBaseline || existing.activeBaseline || null })
      addedChallenger = existing
    } else {
      addedChallenger = { version: candidateVersion, round, checkpoint: dest, metrics: assessment.metrics, score: assessment.score, reasons: assessment.reasons, liveProfileOk: assessment.liveProfileOk === true, hardBlocked: false, addedAt: new Date().toISOString(), watchedRounds: 1, trialed: false, activeBaseline: res.activeBaseline || null, source: 'soft-near-miss' }
      pool.items.unshift(addedChallenger)
    }
  }
  let promoted = false; let deployResult = null; let trialPromoted = false; let trialInfo = null; let promotedVersion = candidateVersion
  // 1.0.108: a trial must be observable before another trial can replace it.
  // Previously the next trial overwrote active every ~2h while rollback needs
  // 4h (or 30 outcomes), so no trial was ever evaluated and active quality
  // ratcheted down r61 -> r68 -> r69 -> r74. Never overwrite an active trial.
  const activeTrialLocked = active.trial?.trial === true
  if (gate.passed && res.ok && existsSync(res.checkpointPath)) {
    const dest = join(paths.modelsDir, `${candidateVersion}.pt`)
    copyFileSync(res.checkpointPath, dest)
    const candidate = { ...active, version: candidateVersion, checkpoint: dest, parent: active.version, parentCheckpoint: active.checkpoint, initial: false, activatedAt: new Date().toISOString(), metrics: { overallAcc: res.overallAcc, netMean: res.netMean, highConfAcc: res.highConfAcc, highConfSamples: res.highConfSamples, highConfCoverage: res.highConfCoverage ?? null, samples: res.testSamples } }
    delete candidate.trial; delete candidate.trialEligible; delete candidate.probation; delete candidate.rollbackFrom
    writeJsonAtomic(paths.active, candidate)
    const prevMetrics = res.activeBaseline && !res.activeBaseline.error
      ? { overallAcc: res.activeBaseline.overallAcc, highConfAcc: res.activeBaseline.highConfAcc, highConfSamples: res.activeBaseline.highConfSamples, netMean: res.activeBaseline.netMean, samples: res.activeBaseline.samples, basis: 'same_test_window' }
      : (active.metrics || null)
    // previousActive should be the last GOOD model (not another trial). If the
    // current active is a trial, use its stored baseline (the safe model).
    const gateBaseline = active.trial?.baseline || (active.trial?.trial ? (active.previousActive || active) : active)
    candidate.previousActive = { version: gateBaseline.version, checkpoint: gateBaseline.checkpoint, metrics: gateBaseline.metrics || active.metrics || null, threshold: gateBaseline.threshold ?? active.threshold ?? null, architecture: gateBaseline.architecture ?? active.architecture ?? null, profiles: gateBaseline.profiles ?? active.profiles ?? null }
    writeJsonAtomic(paths.active, candidate)
    deployResult = await deployOneCandidate({ candidate, res, config })
    promoted = true
    roundRecord.accepted = true; roundRecord.promotion = 'gate'; roundRecord.versionAfter = candidateVersion; roundRecord.activeVersion = candidateVersion; roundRecord.promotedAt = candidate.activatedAt; roundRecord.deploy = deployResult
    pool.items = pool.items.filter(item => item.version !== candidateVersion)
    log(`PROMOTED round ${round} ${candidateVersion} deploy=${JSON.stringify(deployResult)}`)
    if (deployResult?.deployed === false && config.autoDeploy !== false) roundRecord.note = 'candidate promoted in ONE registry; live deploy failed and previous loop/deploy restored'
  } else {
    // After a stall, the best non-degenerate challenger that has been watched
    // for ≥2 rounds (or 6 rejects) gets a *trial* promotion. It is a real
    // active model, protected by the same rollback monitor; if it fails, the
    // monitor restores previousActive automatically. Hard-blocked candidates
    // (e.g. all-short highConf) never enter the pool.
    const trialPlan = activeTrialLocked
      ? { trial: false, reason: `trial pending: active ${active.version} is still being observed — no replacement before the trial is evaluated` }
      : oneShouldTrial({ consecutiveRejects: (rejects || 0) + 1, challengers: pool.items.map(x => ({ ...x, liveProfileOk: x.liveProfileOk === true })) })
    trialInfo = { trial: trialPlan.trial, reason: trialPlan.reason, version: trialPlan.challenger?.version || null, watchedRounds: trialPlan.challenger?.watchedRounds ?? null, score: trialPlan.challenger?.score ?? null }
    if (trialPlan.trial && trialPlan.challenger?.checkpoint && existsSync(trialPlan.challenger.checkpoint)) {
      const best = trialPlan.challenger
      const prevActive = active
      // Baseline is the last non-trial (good) model, never the previous trial.
      const trialBaseline = active.trial?.baseline || (active.trial?.trial ? (active.previousActive || active) : active)
      const candidate = {
        ...active, version: best.version, checkpoint: best.checkpoint,
        parent: active.version, parentCheckpoint: active.checkpoint, initial: false,
        activatedAt: new Date().toISOString(), metrics: best.metrics,
        trial: { trial: true, since: new Date().toISOString(), round, reason: trialPlan.reason, watchedRounds: best.watchedRounds, sourceScore: best.score, baseVersion: trialBaseline.version, sourceRound: best.round, baseline: { version: trialBaseline.version, checkpoint: trialBaseline.checkpoint, metrics: trialBaseline.metrics || null, threshold: trialBaseline.threshold ?? null, architecture: trialBaseline.architecture ?? null, profiles: trialBaseline.profiles ?? null } },
        trialEligible: true,
      }
      delete candidate.rollbackFrom
      const prevMetrics = best.activeBaseline && !best.activeBaseline.error
        ? { overallAcc: best.activeBaseline.overallAcc, highConfAcc: best.activeBaseline.highConfAcc, highConfSamples: best.activeBaseline.highConfSamples, netMean: best.activeBaseline.netMean, samples: best.activeBaseline.samples, basis: 'same_test_window' }
        : (active.metrics || null)
      candidate.previousActive = { version: trialBaseline.version, checkpoint: trialBaseline.checkpoint, metrics: prevMetrics, threshold: trialBaseline.threshold ?? null, architecture: trialBaseline.architecture ?? null, profiles: trialBaseline.profiles ?? null }
      writeJsonAtomic(paths.active, candidate)
      deployResult = await deployOneCandidate({ candidate, res: {}, config })
      best.trialed = true; best.trialedAt = new Date().toISOString(); best.trialRound = round; best.trialVersion = best.version
      pool.trials.push({ at: new Date().toISOString(), round, version: best.version, score: best.score, watchedRounds: best.watchedRounds, reason: trialPlan.reason, deploy: deployResult, baseVersion: active.version })
      if (deployResult?.deployed === false && config.autoDeploy !== false) {
        writeJsonAtomic(paths.active, prevActive)
        best.trialFailed = true; best.trialFailedAt = new Date().toISOString()
        log(`TRIAL DEPLOY FAILED round ${round} ${best.version}: ${deployResult?.error || 'live start failed'}`)
      } else {
        promoted = true; trialPromoted = true; promotedVersion = best.version
        roundRecord.accepted = true; roundRecord.promotion = 'trial'; roundRecord.versionAfter = best.version; roundRecord.activeVersion = best.version; roundRecord.promotedAt = candidate.activatedAt
        roundRecord.trial = candidate.trial; roundRecord.trialDeploy = deployResult; roundRecord.promotedFromChallenger = best.version
        log(`TRIAL PROMOTED round ${round} ${best.version} (watched ${best.watchedRounds} rounds, score ${best.score}) deploy=${JSON.stringify(deployResult)}`)
      }
    }
    if (!promoted) log(`REJECTED round ${round}: ${gate.reasons.join('; ')}${addedChallenger ? ` → pool (${assessment.score})` : (assessment.hardBlocked ? ` [hard-blocked: ${assessment.hard.join(',')}]` : '')}`)
  }
  pool = saveChallengers(pool)
  appendEvolution(roundRecord)
  const now = Date.now()
  const chSummary = challengerSummary(pool)
  const statusPatch = {
    training: 'idle', lastTrainAt: new Date().toISOString(), nextTrainAt: new Date(now + Math.max(1, Number(config.trainEveryMin || 30)) * 60_000).toISOString(),
    lastRound: round, rounds: round, lastGate: gate, consecutiveRejects: promoted ? 0 : rejects + 1, lastExploration: plan,
    challengers: chSummary, trialLocked: activeTrialLocked, lastTrial: trialPromoted ? { ...trialInfo, version: promotedVersion } : (st.lastTrial || null), lastTrialAttempt: trialInfo, lastTrialPromoted: trialPromoted ? { version: promotedVersion, trial: trialInfo } : (st.lastTrialPromoted || null),
    lastResult: { version: promoted ? promotedVersion : candidateVersion, metrics: promoted && trialPromoted ? (pool.items.find(x => x.version === promotedVersion)?.metrics || roundRecord.metrics) : roundRecord.metrics, accepted: roundRecord.accepted, reportPath: res.reportPath || null, checkpointPath: res.checkpointPath || null, deploy: deployResult, error: res.error || null, trial: trialPromoted },
    lastError: res.ok ? null : (res.error || 'train failed'),
  }
  updateStatus(statusPatch)
  return { round, candidateVersion, accepted: roundRecord.accepted, trial: trialPromoted, versionAfter: roundRecord.versionAfter, gate, deploy: deployResult, metrics: roundRecord.metrics, challengers: chSummary }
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
  // 1.0.125: preserve the scheduled daily training window across restarts.
  // Before, every worker start set nextTrainAt = now + firstTrainDelaySec (90s),
  // so any pause/crash/restart silently turned the intended 1-day cadence into
  // an immediate retrain. Only a truly first/missed schedule uses firstTrainDelay.
  const priorStatus = readJsonSafe(paths.status, {}) || {}
  const scheduled = preservedNextTrainAt({ priorNextAt: priorStatus.nextTrainAt, priorLastTrainAt: priorStatus.lastTrainAt, trainEveryMin: config.trainEveryMin, firstTrainDelaySec: config.firstTrainDelaySec, now: Date.now() })
  const scheduledNext = scheduled.nextAt
  updateStatus({ pid: process.pid, state: 'running', startedAt, training: 'idle', lastError: null, nextTrainAt: new Date(scheduledNext).toISOString(), trainEveryMin: Number(config.trainEveryMin ?? 30), schedulePreserved: scheduled.preserved, scheduleSource: scheduled.source })
  log(`ONE worker started pid=${process.pid} stateRoot=${stateRoot} collect=${config.collectMs}ms trainEvery=${config.trainEveryMin}min autoPromote=${config.autoPromote} autoDeploy=${config.autoDeploy}`)
  let nextCollectAt = 0
  let nextTrainAt = scheduledNext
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
        const latest = readJsonSafe(paths.status, {}) || {}
        const nextFromStatus = Date.parse(latest.nextTrainAt || '') || 0
        nextTrainAt = nextFromStatus > Date.now() ? nextFromStatus : Date.now() + Math.max(1, Number(latest.trainEveryMin ?? config.trainEveryMin ?? 30)) * 60_000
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
