/**
 * Training-room retrain orchestration + automatic retrain / gated promotion
 * (task-53).
 *
 * Two base families are supported (selected by the loaded model):
 *   - macro (legacy 4-coin / full): isolated workspace clone of the macro state
 *     (base ckpt as deploy target + experience + cache + report), then the
 *     existing gated fine-tune `live.py --finetune-once` runs there. The base
 *     and main state are never modified; an accepted `ft-*` candidate is copied
 *     into the main macro models dir with a sidecar (parent=base) and then goes
 *     through our retrain gate. (live.py's own holdout gate is the paired
 *     before/after evidence we evaluate.)
 *   - fullmarket_v3 (ALL evidence): `v3_train.py --init-from <base ckpt> ...`
 *     (task-52 warm-start) with a unique tag, `--no-copy`, output in the
 *     isolated research dir. The report/ckpt appear under
 *     `<fullmarket-state>/research/<tag>_*` and the new model is picked up by
 *     the catalog scan. v2 fullmarket cannot be used as a base (different
 *     architecture/feature contract).
 *
 * `autoTrain` (config.yuanxi.autoTrain, default disabled) is evaluated by
 * `runAutoTick` (background 5min timer when enabled + POST auto/tick). Triggers:
 * interval / new data boundaries / new trades / new notes / new experience /
 * manual weight changes. A new child is ONLY auto-promoted when:
 *   gate.passed && autoPromote === 'paper' && job.autoPromoteRequested
 *   && current active version still === baseVersion
 *   && config is paper-only (not live, not armed live, not parallelPaper/both)
 *   && there are no tracked positions (never auto-flattens)
 * Otherwise promotion is skipped with an explicit reason. **Live promotion is
 * never automatic** — `autoPromote:'live'` is rejected; live requires the human
 * "用于实盘" + confirm + flatten path.
 *
 * A failed retrain / gate / promotion never touches the current model or loop.
 */
import {
  closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { basename, dirname, join, resolve } from 'node:path'
import {
  isPidAlive, isSafeVersion, isoOf, readHiddenMap, readJsonSafe, readTextFile,
  sha256Text, sleep, statePaths, writeJsonAtomic,
} from './util.mjs'
import {
  controlModeOf, effectiveControlMode, liveTradingReadiness,
} from './contracts.mjs'
import { buildModelCatalog } from './catalog.mjs'
import { fullmarketRuntime } from './fullmarket.mjs'
import { macroLiveScript, readDeployRaw } from './loops.mjs'
import { appendModelAudit } from './registry.mjs'
import { activateModel } from './activation.mjs'
import { readRetrainJobFiles } from './lifecycle.mjs'

export const AUTO_TRAIN_DEFAULTS = Object.freeze({
  enabled: false,
  autoPromote: 'off', // 'off' | 'paper' — live is never automatic
  baseVersion: null, // null => current active version
  triggers: { intervalMin: 0, newDataBoundaries: 0, newTrades: 0, newNotes: 0, newExperience: 0, manualWeightChange: false },
  gate: {
    minAccuracy: 0.50, minHighConfAccuracy: 0.50, minHighConfCoverage: 0.10, minSamples: 500, minNetMean: -0.005,
    minImprovement: 0.0, requireNoRegression: true, maxAccuracyDrop: 0.01, maxHighConfDrop: 0.01, maxNetDrop: 0.0005,
    minMetricsImproved: 1, minHoldoutSamples: 16,
  },
  epochs: 2,
  seeds: 1,
  maxHours: 1,
  maxRunsPerDay: 2,
})

const AUTO_KEYS = ['enabled', 'autoPromote', 'baseVersion', 'triggers', 'gate', 'epochs', 'seeds', 'maxHours', 'maxRunsPerDay']
const VALID_FAMILIES = ['auto', 'macro', 'fullmarket_v3']
const MAX_LOG_TAIL = 1600

function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)) }
function clamp(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}
function intClamp(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.round(Math.max(min, Math.min(max, n)))
}
function nowStamp(now) {
  const iso = isoOf(now)
  return `${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}`
}
function atIso(now) { return isoOf(now) }
function retrainDir(stateRoot) { return statePaths(stateRoot).registryRetrain }
function jobDir(stateRoot, jobId) { return join(retrainDir(stateRoot), jobId) }
function jobFile(stateRoot, jobId) { return join(jobDir(stateRoot, jobId), 'job.json') }
function manifestFile(stateRoot, jobId) { return join(jobDir(stateRoot, jobId), 'manifest.json') }
function logFile(stateRoot, jobId) { return join(jobDir(stateRoot, jobId), 'trainer.log') }

function logTail(file, maxBytes = MAX_LOG_TAIL) {
  const text = readTextFile(file, { maxBytes }) ?? readTextFile(file, { maxBytes: 64 * 1024 })
  if (!text) return ''
  const lines = text.trim().split(/\r?\n/).filter(Boolean)
  return lines.slice(-8).join(' | ').slice(-MAX_LOG_TAIL)
}
function audit(stateRoot, record) { try { appendModelAudit(stateRoot, { at: isoOf(), ...record }) } catch { /* ignore */ } }
function event(deps, payload) { try { deps?.logEvent?.({ at: isoOf(), kind: 'yuanxi', ...payload }) } catch { /* ignore */ } }
function readStateRoot(stateRoot) { return stateRoot }

// ---------------------------------------------------------------------------
// autoTrain settings + state
// ---------------------------------------------------------------------------

export function normalizeAutoTrain(raw, { strict = false } = {}) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const t = input.triggers && typeof input.triggers === 'object' ? input.triggers : {}
  const g = input.gate && typeof input.gate === 'object' ? input.gate : {}
  const d = AUTO_TRAIN_DEFAULTS
  let autoPromote = String(input.autoPromote ?? d.autoPromote)
  if (autoPromote === 'live') {
    if (strict) return { error: 'auto_promote_live_disabled', message: 'autoPromote 不允许 live：自动升级永不切实盘；live 只能人工点「用于实盘」并 confirm+flatten。autoPromote 仅支持 off|paper' }
    autoPromote = 'off'
  }
  if (!['off', 'paper'].includes(autoPromote)) autoPromote = 'off'
  const baseRaw = input.baseVersion
  const baseVersion = baseRaw == null || baseRaw === '' ? null : String(baseRaw).trim()
  if (baseVersion && !isSafeVersion(baseVersion)) {
    if (strict) return { error: 'bad_base_version', message: `baseVersion 不合法：${baseVersion}` }
  }
  const settings = {
    enabled: input.enabled === true,
    autoPromote,
    baseVersion: baseVersion && isSafeVersion(baseVersion) ? baseVersion : null,
    triggers: {
      intervalMin: intClamp(t.intervalMin, 0, 10080, d.triggers.intervalMin),
      newDataBoundaries: intClamp(t.newDataBoundaries, 0, 1000, d.triggers.newDataBoundaries),
      newTrades: intClamp(t.newTrades, 0, 100000, d.triggers.newTrades),
      newNotes: intClamp(t.newNotes, 0, 100000, d.triggers.newNotes),
      newExperience: intClamp(t.newExperience, 0, 1000000, d.triggers.newExperience),
      manualWeightChange: t.manualWeightChange === true,
    },
    gate: {
      minAccuracy: clamp(g.minAccuracy, 0, 1, d.gate.minAccuracy),
      minHighConfAccuracy: clamp(g.minHighConfAccuracy, 0, 1, d.gate.minHighConfAccuracy),
      minHighConfCoverage: clamp(g.minHighConfCoverage, 0, 1, d.gate.minHighConfCoverage),
      minSamples: intClamp(g.minSamples, 0, 10000000, d.gate.minSamples),
      minNetMean: clamp(g.minNetMean, -0.1, 0.1, d.gate.minNetMean),
      minImprovement: clamp(g.minImprovement, 0, 1, d.gate.minImprovement),
      requireNoRegression: g.requireNoRegression !== false,
      maxAccuracyDrop: clamp(g.maxAccuracyDrop, 0, 1, d.gate.maxAccuracyDrop),
      maxHighConfDrop: clamp(g.maxHighConfDrop, 0, 1, d.gate.maxHighConfDrop),
      maxNetDrop: clamp(g.maxNetDrop, 0, 0.1, d.gate.maxNetDrop),
      minMetricsImproved: intClamp(g.minMetricsImproved, 0, 4, d.gate.minMetricsImproved),
      minHoldoutSamples: intClamp(g.minHoldoutSamples, 1, 100000, d.gate.minHoldoutSamples),
    },
    epochs: intClamp(input.epochs, 1, 100, d.epochs),
    seeds: intClamp(input.seeds, 1, 10, d.seeds),
    maxHours: clamp(input.maxHours, 0.05, 24, d.maxHours),
    maxRunsPerDay: intClamp(input.maxRunsPerDay, 0, 24, d.maxRunsPerDay),
  }
  return { settings }
}

export function autoSettingsOf(config) {
  const raw = config?.yuanxi?.autoTrain
  return normalizeAutoTrain(raw).settings
}

export function readAutoState(stateRoot) {
  const raw = readJsonSafe(statePaths(stateRoot).registryAutoState, null).value
  const base = { lastCheckAt: null, lastRunAt: null, lastJobId: null, runsToday: 0, day: null, lastGate: null, lastPromotion: null, seen: null }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  return { ...base, ...raw, seen: raw.seen && typeof raw.seen === 'object' ? raw.seen : null }
}
export function writeAutoState(stateRoot, state) { return writeJsonAtomic(statePaths(stateRoot).registryAutoState, state) }
function todayKey(now) { return isoOf(now).slice(0, 10) }

/** Data counters used by the auto-retrain triggers (read-only, tolerant). */
export function computeDataCounters({ stateRoot, config = {}, env = process.env, roots = {} } = {}) {
  const paths = statePaths(stateRoot)
  // closed trades: lines in state/archive/trades/*.jsonl
  let trades = 0
  try {
    const dir = join(paths.stateDir, 'archive', 'trades')
    for (const name of readdirSync(dir).filter(n => n.endsWith('.jsonl'))) {
      try { trades += readFileSync(join(dir, name), 'utf8').split(/\r?\n/).filter(line => line.trim()).length } catch { /* ignore */ }
    }
  } catch { /* no archive */ }
  // notes: count json/jsonl entries under the notes dirs (tolerant to layout)
  let notes = 0
  for (const dir of [join(paths.stateDir, 'archive', 'notes'), join(paths.stateDir, 'notes')]) {
    try {
      let count = 0
      for (const name of readdirSync(dir)) {
        if (name.startsWith('.') || name === 'index.json') continue
        const full = join(dir, name)
        try {
          const st = statSync(full)
          if (st.isDirectory()) {
            for (const inner of readdirSync(full)) { if (/\.(json|jsonl|md)$/i.test(inner)) count += 1 }
          } else if (/\.jsonl$/i.test(name)) {
            count += readFileSync(full, 'utf8').split(/\r?\n/).filter(line => line.trim()).length
          } else if (/\.(json|md)$/i.test(name)) count += 1
        } catch { /* ignore */ }
      }
      if (count > 0 || notes === 0) notes = count
    } catch { /* ignore */ }
  }
  // macro experience rows
  let experience = 0
  try {
    const file = join(paths.macroDir, 'experience', 'experience.jsonl')
    if (existsSync(file)) experience = readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line.trim()).length
  } catch { /* ignore */ }
  // fullmarket latest boundary (refresh_status) — a new boundary means new data
  let boundary = 0
  try {
    const rt = fullmarketRuntime(env, roots)
    const rs = readJsonSafe(join(rt.liveDataDir, 'refresh_status.json'), null).value
    boundary = Number(rs?.boundaryTs ?? rs?.latestBarTs ?? 0) || 0
  } catch { /* ignore */ }
  // manual weight/strategy/control intervention fingerprint
  const manualWeightHash = sha256Text(JSON.stringify({
    weights: config?.strategies?.weights ?? null,
    tuning: config?.strategies?.tuning ?? null,
    sizingBias: config?.sizing?.bias ?? null,
    sizingOverrides: config?.sizing?.overrides ?? null,
    control: config?.yuanxi?.control ?? null,
    controlMode: config?.yuanxi?.controlMode ?? null,
    transform: config?.strategy_runtime?.transform_mode ?? null,
  })).slice(0, 16)
  return { trades, notes, experience, boundary, manualWeightHash, at: isoOf() }
}

// ---------------------------------------------------------------------------
// gate
// ---------------------------------------------------------------------------

function metricOf(m) {
  return {
    accuracy: m?.accuracy ?? null,
    highConfAccuracy: m?.highConfAccuracy ?? null,
    highConfCoverage: m?.highConfCoverage ?? null,
    netMean: m?.netMean ?? null,
    samples: m?.samples ?? null,
  }
}

/**
 * Evaluate the retrain gate for a finished child.
 * - v3 child: child/base TEST metrics (fixed split) + absolute floors + no
 *   regression + at least N improved metrics.
 * - macro finetune child: paired rolling-holdout metrics reported by live.py
 *   (beforeAcc/candidateAcc/beforeNetMean/candidateNetMean, holdoutSamples) —
 *   absolute floors are NOT applied to the small holdout, only paired
 *   no-regression + improvement + minimum holdout samples + live.py accepted.
 */
export function evaluateRetrainGate({ baseEntry, childEntry, holdout = null, gateCfg = AUTO_TRAIN_DEFAULTS.gate, jobId = null, baseVersion = null, childVersion = null, now = Date.now() } = {}) {
  const cfg = { ...AUTO_TRAIN_DEFAULTS.gate, ...(gateCfg ?? {}) }
  const checks = []
  const add = (id, ok, actual, required, detail = '') => checks.push({ id, ok: Boolean(ok), actual: actual ?? null, required: required ?? null, detail })
  const kind = holdout ? 'macro-holdout' : 'test'
  let baseM; let childM; let samples
  if (holdout) {
    baseM = { accuracy: holdout.beforeAcc ?? null, highConfAccuracy: null, highConfCoverage: null, netMean: holdout.beforeNetMean ?? null, samples: holdout.holdoutSamples ?? null }
    childM = { accuracy: holdout.candidateAcc ?? null, highConfAccuracy: null, highConfCoverage: null, netMean: holdout.candidateNetMean ?? null, samples: holdout.holdoutSamples ?? null }
    samples = Number(holdout.holdoutSamples ?? 0)
  } else {
    baseM = metricOf(baseEntry?.metrics?.test)
    childM = metricOf(childEntry?.metrics?.test)
    samples = childM.samples
  }
  add('child_ready', childEntry?.ready === true, childEntry?.ready === true, true, childEntry ? `child ${childEntry.version}` : 'child entry not found')
  add('not_smoke', childEntry?.smoke !== true, childEntry?.smoke === true, false)
  add('new_version', Boolean(childEntry?.version && baseVersion && childEntry.version !== baseVersion), childEntry?.version ?? null, `!= ${baseVersion ?? '—'}`)
  add('base_metrics_available', baseM.accuracy != null || baseM.netMean != null, baseM.accuracy, 'not null', 'base metrics missing')
  add('child_metrics_available', childM.accuracy != null || childM.netMean != null, childM.accuracy, 'not null', 'child metrics missing')

  if (holdout) {
    add('finetune_accepted', holdout.accepted === true, holdout.accepted === true, true, 'live.py holdout gate accepted the candidate')
    add('holdout_samples', samples >= cfg.minHoldoutSamples, samples, `>= ${cfg.minHoldoutSamples}`)
  } else {
    add('samples', samples == null ? cfg.minSamples <= 0 : Number(samples) >= cfg.minSamples, samples, `>= ${cfg.minSamples}`)
    add('accuracy_floor', childM.accuracy != null && childM.accuracy >= cfg.minAccuracy, childM.accuracy, `>= ${cfg.minAccuracy}`)
    add('high_conf_accuracy_floor', childM.highConfAccuracy != null && childM.highConfAccuracy >= cfg.minHighConfAccuracy, childM.highConfAccuracy, `>= ${cfg.minHighConfAccuracy}`)
    add('high_conf_coverage_floor', childM.highConfCoverage != null && childM.highConfCoverage >= cfg.minHighConfCoverage, childM.highConfCoverage, `>= ${cfg.minHighConfCoverage}`)
    add('net_mean_floor', childM.netMean != null && childM.netMean >= cfg.minNetMean, childM.netMean, `>= ${cfg.minNetMean}`)
  }

  // relative improvements (the same metric names where available)
  const deltas = {}
  const improved = []
  for (const key of ['accuracy', 'highConfAccuracy', 'netMean']) {
    const b = baseM[key]
    const c = childM[key]
    if (b == null || c == null) { deltas[key] = null; continue }
    const delta = Number((c - b).toFixed(8))
    deltas[key] = delta
    if (delta > 1e-9) improved.push(key)
  }
  if (cfg.requireNoRegression) {
    add('accuracy_no_regression', baseM.accuracy == null || childM.accuracy == null || childM.accuracy >= baseM.accuracy - cfg.maxAccuracyDrop, childM.accuracy, `>= base ${baseM.accuracy} - ${cfg.maxAccuracyDrop}`)
    if (!holdout) add('high_conf_no_regression', baseM.highConfAccuracy == null || childM.highConfAccuracy == null || childM.highConfAccuracy >= baseM.highConfAccuracy - cfg.maxHighConfDrop, childM.highConfAccuracy, `>= base ${baseM.highConfAccuracy} - ${cfg.maxHighConfDrop}`)
    add('net_no_regression', baseM.netMean == null || childM.netMean == null || childM.netMean >= baseM.netMean - cfg.maxNetDrop, childM.netMean, `>= base ${baseM.netMean} - ${cfg.maxNetDrop}`)
  }
  const bestDelta = Math.max(0, ...Object.values(deltas).filter(v => typeof v === 'number'))
  if (cfg.minImprovement > 0) add('improvement_min', bestDelta >= cfg.minImprovement, bestDelta, `>= ${cfg.minImprovement}`)
  add('metrics_improved', improved.length >= cfg.minMetricsImproved, improved.length, `>= ${cfg.minMetricsImproved}`, improved.join(',') || 'none improved')
  const reasons = checks.filter(c => !c.ok).map(c => c.id)
  return {
    status: reasons.length === 0 ? 'passed' : 'failed',
    passed: reasons.length === 0,
    kind,
    checks,
    metrics: { child: childM, base: baseM },
    deltas,
    improvedMetrics: improved,
    thresholds: cfg,
    reasons,
    jobId, baseVersion: baseVersion ?? baseEntry?.version ?? null, childVersion: childVersion ?? childEntry?.version ?? null,
    evaluatedAt: isoOf(now),
    note: holdout
      ? 'Gate evaluated on the paired rolling-holdout metrics from macro live.py (before vs candidate); absolute test floors are not applied to the small holdout.'
      : 'Gate evaluated on child test-split metrics vs base test-split metrics: absolute floors + no regression + at least N improved metrics. Historical/fixed-split results do not guarantee future returns.',
  }
}

// ---------------------------------------------------------------------------
// retrain job start / status / cancel
// ---------------------------------------------------------------------------

function retrainBusy(stateRoot, now, jobs = null) {
  const list = jobs ?? readRetrainJobFiles(stateRoot).map(item => item.job)
  for (const job of list) {
    if (job.status !== 'running') continue
    const pid = Number(job.pid)
    if (Number.isInteger(pid) && pid > 0 && isPidAlive(pid)) return job
    const startedAt = Date.parse(job.startedAt ?? '')
    if (Number.isFinite(startedAt) && now - startedAt < 60 * 1000) return job
  }
  return null
}

export function findRunningJob(stateRoot, now = Date.now()) {
  return retrainBusy(stateRoot, now)
}

function summarizeJob(job) {
  return clone(job)
}

/**
 * Start an isolated retrain job from a loaded/visible base model.
 * body: {baseVersion, confirm:true, family?:'auto'|'macro'|'fullmarket_v3',
 *        epochs?, seeds?, maxHours?, dataDir?, notes?, tag?, initFromBase?:true,
 *        autoPromote?:false, manualOverrides?:{}}
 */
export function startRetrain({ stateRoot, env = process.env, roots = {}, body = {}, now = Date.now(), deps = {}, trigger = 'manual' } = {}) {
  const at = atIso(now)
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const reject = (code, error, extra = {}) => {
    audit(stateRoot, { action: 'retrain', phase: 'rejected', code, error: String(error).slice(0, 300), baseVersion: input.baseVersion ?? null, trigger })
    return { ok: false, code, error, ...extra }
  }
  if (input.confirm !== true) return reject('confirm_required', '继续训练需要 confirm:true（只在隔离目录训练；不覆盖基座、不改 deploy/loop，除非显式 autoPromote="paper" 且 gate 通过）', { requiresConfirm: true })
  const baseVersion = String(input.baseVersion ?? '').trim()
  if (!baseVersion) return reject('bad_base_version', '缺少 baseVersion（要作为基座的模型版本）')
  if (!isSafeVersion(baseVersion)) return reject('bad_base_version', `baseVersion 不合法：${baseVersion}`)
  const familyIn = String(input.family ?? 'auto').trim()
  if (!VALID_FAMILIES.includes(familyIn)) return reject('bad_family', `family 必须是 ${VALID_FAMILIES.join(' / ')}`)
  if (input.autoPromote === 'live') return reject('auto_promote_live_disabled', 'autoPromote 不允许 live：自动升级永不切实盘；请用 gate 通过后人工点「用于实盘」')
  const config = deps.getConfig ? deps.getConfig() : {}
  const settings = autoSettingsOf(config)
  const catalog = buildModelCatalog({
    stateRoot, env, roots, config, includeHidden: true,
    deploy: readDeployRaw(stateRoot), session: undefined, loop: undefined,
  })
  const baseEntry = (catalog.models ?? []).find(item => item.version === baseVersion) ?? null
  if (!baseEntry) return reject('base_not_found', `基座模型 ${baseVersion} 不存在；可用：${(catalog.models ?? []).map(m => m.version).join(', ') || '无'}`, { available: (catalog.models ?? []).map(m => m.version) })
  if (baseEntry.hidden === true) return reject('base_hidden', `基座模型 ${baseVersion} 已隐藏；请先 POST /d01/api/yuanxi/models/load {version} 加载后再用于继续训练`, { hint: 'load the base first' })
  if (baseEntry.ready !== true) return reject('base_not_ready', `基座模型 ${baseVersion} 尚未就绪：${baseEntry.error ?? 'checkpoint 不可用'}`)
  if (!baseEntry.ckptPath || !existsSync(baseEntry.ckptPath)) return reject('base_not_ready', `基座 checkpoint 不可读：${baseEntry.ckptPath ?? '（空）'}`)
  const isV3 = baseEntry.modelKind === 'fullmarket_v3'
  const isMacro = baseEntry.family === 'macro'
  if (!isV3 && !isMacro) {
    return reject('unsupported_base', `全市场 v2 模型（${baseVersion}）不支持继续训练：v2 为 361 维 + 无 attention；v3 需要 434 维 ALL 契约 + evidence + attention。请选择 v3_all/v3_all_noattn/v3_all_nochinese 或 macro 模型作为基座`, { hint: 'use a v3 fullmarket model or a macro model as base' })
  }
  const derivedFamily = isV3 ? 'fullmarket_v3' : 'macro'
  if (familyIn !== 'auto' && familyIn !== derivedFamily) return reject('family_mismatch', `基座 ${baseVersion} 是 ${derivedFamily}，与请求 family=${familyIn} 不一致`, { baseFamily: derivedFamily })
  const busy = retrainBusy(stateRoot, now)
  if (busy) return reject('retrain_busy', `已有继续训练任务在运行（job ${busy.id}: ${busy.baseVersion} → ${busy.childVersion ?? 'pending'}）；请等待完成或取消后再启动`, { activeJobId: busy.id })
  const epochs = intClamp(input.epochs, 1, 100, isV3 ? 3 : 1)
  if (input.epochs !== undefined && input.epochs !== null && (!Number.isFinite(Number(input.epochs)) || Number(input.epochs) < 1 || Number(input.epochs) > 100)) return reject('bad_epochs', 'epochs 必须是 1..100 的整数')
  const seeds = intClamp(input.seeds, 1, 10, 1)
  if (input.seeds !== undefined && input.seeds !== null && (!Number.isFinite(Number(input.seeds)) || Number(input.seeds) < 1 || Number(input.seeds) > 10)) return reject('bad_seeds', 'seeds 必须是 1..10 的整数')
  const maxHours = clamp(input.maxHours, 0.05, 24, isV3 ? 1 : 0.5)
  const initFromBase = input.initFromBase !== false
  const autoPromoteRequested = input.autoPromote === true || (trigger === 'auto' && settings.autoPromote === 'paper')
  const runtime = fullmarketRuntime(env, roots)
  const jobId = `rt-${nowStamp(now)}-${Math.random().toString(36).slice(2, 6)}`
  const dir = jobDir(stateRoot, jobId)
  const logPath = logFile(stateRoot, jobId)
  mkdirSync(dir, { recursive: true })
  const manualOverrides = input.manualOverrides && typeof input.manualOverrides === 'object' && !Array.isArray(input.manualOverrides) ? clone(input.manualOverrides) : null
  const notes = input.notes != null ? String(input.notes).slice(0, 600) : null
  const dataDays = Number.isFinite(Number(input.dataDays)) ? Math.max(1, Math.round(Number(input.dataDays))) : null

  // common manifest (lineage / data / manual context; no secrets)
  const manifest = {
    schemaVersion: 1, jobId, trigger, family: derivedFamily, baseVersion, baseCkpt: baseEntry.ckptPath, baseCkptSha: baseEntry.source?.sha256 ?? null,
    initFromBase, mode: 'continue', epochs, seeds, maxHours, dataDays, dataDir: input.dataDir ?? null,
    notes, manualOverrides, autoPromoteRequested, autoPromoteTarget: autoPromoteRequested ? 'paper' : null,
    createdAt: at,
    context: {
      // Manual weight/strategy/control interventions are recorded and passed as
      // evaluation context only. They do NOT directly edit v3/macro network weights.
      controlMode: effectiveControlMode(config), autoFallback: config?.yuanxi?.autoFallback ?? null,
      tradingMode: config?.trading?.mode ?? 'paper', strategyWeights: config?.strategies?.weights ?? null,
      sizingBias: config?.sizing?.bias ?? null, universeCount: Array.isArray(config?.universe) ? config.universe.length : 0,
      note: 'manual weight/classic-strategy/control settings are recorded as training/evaluation context; they do not directly modify model weights',
    },
    lineage: { parent: baseVersion, root: baseEntry.lineage?.root ?? baseEntry.parent ?? baseVersion },
  }
  writeJsonAtomic(manifestFile(stateRoot, jobId), manifest)

  let job = {
    schemaVersion: 1, id: jobId, kind: 'retrain', family: derivedFamily, mode: 'continue', trigger,
    baseVersion, childVersion: null, status: 'running', state: 'training',
    startedAt: at, updatedAt: at, finishedAt: null, pid: null,
    epochs, seeds, maxHours, initFromBase, autoPromoteRequested, autoPromoteTarget: autoPromoteRequested ? 'paper' : null,
    outputDir: null, ckptPath: null, reportPath: null, sidecarPath: null, logPath, manifestPath: manifestFile(stateRoot, jobId),
    notes, manualOverrides, error: null, progress: { stage: isV3 ? 'v3-warm-start' : 'macro-finetune', epoch: null, epochs, percent: null },
    gate: null, promotion: autoPromoteRequested ? { status: 'pending', target: 'paper' } : { status: 'not_requested', target: 'paper' },
    lineage: null,
  }
  writeJsonAtomic(jobFile(stateRoot, jobId), job)

  // ---- runner: v3 warm-start -------------------------------------------------
  if (isV3) {
    const v3Train = roots.v3TrainPy || env?.D01_RETRAIN_V3_TRAIN_PY || join(runtime.projectRoot, 'tools', 'yuanshi_macro', 'fullmarket', 'v3_train.py')
    if (!existsSync(v3Train)) return failAfterJob(reject, stateRoot, jobId, 'retrain_unavailable', `v3 训练脚本缺失：${v3Train}`)
    let supportsInit = true
    try { supportsInit = readFileSync(v3Train, 'utf8').includes('--init-from') } catch { supportsInit = false }
    if (initFromBase && !supportsInit) {
      return failAfterJob(reject, stateRoot, jobId, 'retrain_unavailable', 'v3_train.py 尚未支持 --init-from（task-52 warm-start 未就绪）；不会伪造继续训练。可稍后重试或改用 macro 基座', { hint: 'wait for task-52 v3_train --init-from' })
    }
    if (!runtime.python) return failAfterJob(reject, stateRoot, jobId, 'retrain_unavailable', '找不到 Python 解释器（YUANSHI_MACRO_PYTHON / .venv）')
    const tag = `v3ft-${jobId}`
    const args = [
      '--tag', tag, '--feature-contract', 'all',
      '--data-dir', String(input.dataDir || runtime.seedDataDir), '--state-dir', runtime.stateDir,
      '--evidence-state-dir', join(String(stateRoot), 'state'),
      '--epochs', String(epochs), '--patience', '2', '--seeds', String(seeds),
      '--block-size', '24', '--batch-blocks', '8', '--max-train-blocks', '1200', '--val-groups', '120',
      '--lr', '0.001', '--max-hours', String(maxHours), '--device', runtime.device,
      '--out-dir', runtime.researchDir, '--no-copy',
    ]
    if (initFromBase) args.unshift('--init-from', baseEntry.ckptPath)
    const command = [runtime.python, v3Train, ...args]
    job = { ...job, outputDir: runtime.researchDir, tag, v3Train, args, command: command.map(String), progress: { stage: 'v3-warm-start', epoch: null, epochs, percent: null } }
    writeJsonAtomic(jobFile(stateRoot, jobId), job)
    let spawned
    try {
      spawned = spawnDetached({ python: runtime.python, script: v3Train, args, cwd: dirname(v3Train), logPath, env: { ...process.env, ...env, D01_STATE_DIR: String(stateRoot) } })
    } catch (error) { return failAfterJob(reject, stateRoot, jobId, 'spawn_failed', `无法启动 v3 继续训练：${String(error?.message ?? error)}`) }
    if (!spawned.pid) return failAfterJob(reject, stateRoot, jobId, 'spawn_failed', `v3 继续训练未获得 pid：${logTail(logPath)}`)
    job = { ...job, pid: spawned.pid }
    writeJsonAtomic(jobFile(stateRoot, jobId), job)
    audit(stateRoot, { action: 'retrain', phase: 'started', jobId, family: derivedFamily, baseVersion, childVersion: null, trigger, epochs, seeds })
    event(deps, { action: 'model-retrain', status: 'ok', note: `继续训练启动 ${jobId}：${baseVersion} → v3 warm-start（epochs ${epochs}，seeds ${seeds}；隔离产物；不会自动激活）` })
    return { ok: true, job: summarizeJob(job) }
  }

  // ---- runner: macro gated fine-tune in an isolated workspace ---------------
  const srcMacro = join(String(stateRoot), 'state', 'yuanxi', 'macro')
  const wsRoot = join(dir, 'macro-root')
  const wsMacro = join(wsRoot, 'state', 'yuanxi', 'macro')
  const wsModels = join(wsMacro, 'models')
  mkdirSync(join(wsMacro, 'live'), { recursive: true })
  mkdirSync(join(wsMacro, 'experience'), { recursive: true })
  mkdirSync(wsModels, { recursive: true })
  const srcCache = join(srcMacro, 'cache')
  if (!existsSync(srcCache)) return failAfterJob(reject, stateRoot, jobId, 'retrain_unavailable', `宏观继续训练需要历史缓存 ${srcCache}（请先完成一次宏观训练/上线以生成 cache）；不会伪造数据`, { hint: 'macro cache missing' })
  const expSrc = join(srcMacro, 'experience', 'experience.jsonl')
  let expRows = 0
  try { expRows = existsSync(expSrc) ? readFileSync(expSrc, 'utf8').split(/\r?\n/).filter(line => line.trim()).length : 0 } catch { expRows = 0 }
  if (expRows < 24) return failAfterJob(reject, stateRoot, jobId, 'insufficient_experience', `宏观继续训练需要至少 24 条经验样本（当前 ${expRows}）；经验来自已结算的 live 预测/交易，积累后再试；不会伪造样本`, { experienceRows: expRows, minExperience: 24 })
  const liveScript = macroLiveScript(env, roots)
  if (!liveScript || !existsSync(liveScript)) return failAfterJob(reject, stateRoot, jobId, 'retrain_unavailable', `宏观 live.py 缺失：${liveScript ?? '（未找到）'}；无法运行门控微调`)
  const baseCkptBasename = basename(baseEntry.ckptPath)
  const wsBaseRel = `models/${baseCkptBasename}`
  try {
    copyFileSync(baseEntry.ckptPath, join(wsMacro, 'models', baseCkptBasename))
    if (baseEntry.sidecarPath && existsSync(baseEntry.sidecarPath)) copyFileSync(baseEntry.sidecarPath, join(wsModels, `${baseVersion}.json`))
    if (existsSync(join(srcMacro, 'report.json'))) copyFileSync(join(srcMacro, 'report.json'), join(wsMacro, 'report.json'))
    cpSync(expSrc, join(wsMacro, 'experience', 'experience.jsonl'))
    cpSync(srcCache, join(wsMacro, 'cache'), { recursive: true })
  } catch (error) {
    return failAfterJob(reject, stateRoot, jobId, 'workspace_failed', `准备隔离 macro 工作区失败：${String(error?.message ?? error)}`)
  }
  const wsDeploy = {
    active: true, version: baseVersion, modelPath: wsBaseRel, threshold: baseEntry.threshold ?? 0.05, thresholdTier: '20',
    profiles: Array.isArray(baseEntry.profiles) && baseEntry.profiles.length ? baseEntry.profiles : ['4h', '8h', '12h', '24h'],
    symbols: Array.isArray(baseEntry.symbols) ? baseEntry.symbols : null,
    initialCapital: 100000, days: 7, startedAt: at, updatedAt: at, source: 'retrain-base', retrainJobId: jobId,
  }
  writeJsonAtomic(join(wsMacro, 'deploy.json'), wsDeploy)
  writeJsonAtomic(join(wsMacro, 'evolution.json'), { rounds: [], accepted: 0, rejected: 0, skipped: 0, lastAt: null, lastAcceptedAt: null })
  const args = ['--state-dir', wsRoot, '--finetune-once', '--device', String(env?.D01_MACRO_DEVICE || 'cuda'), '--ft-epochs', String(epochs)]
  const command = [runtime.python, liveScript, ...args]
  job = { ...job, workspace: wsRoot, outputDir: wsMacro, macroLiveScript: liveScript, args, command: command.map(String), baseCkpt: baseEntry.ckptPath, experienceRows: expRows, progress: { stage: 'macro-finetune', epoch: null, epochs, percent: null } }
  writeJsonAtomic(jobFile(stateRoot, jobId), job)
  let spawned
  try {
    spawned = spawnDetached({ python: runtime.python, script: liveScript, args, cwd: dirname(liveScript), logPath, env: { ...process.env, ...env, D01_STATE_DIR: wsRoot } })
  } catch (error) { return failAfterJob(reject, stateRoot, jobId, 'spawn_failed', `无法启动宏观继续训练：${String(error?.message ?? error)}`) }
  if (!spawned.pid) return failAfterJob(reject, stateRoot, jobId, 'spawn_failed', `宏观继续训练未获得 pid：${logTail(logPath)}`)
  job = { ...job, pid: spawned.pid }
  writeJsonAtomic(jobFile(stateRoot, jobId), job)
  audit(stateRoot, { action: 'retrain', phase: 'started', jobId, family: derivedFamily, baseVersion, childVersion: null, trigger, epochs, seeds, experienceRows: expRows })
  event(deps, { action: 'model-retrain', status: 'ok', note: `继续训练启动 ${jobId}：${baseVersion} → macro 隔离工作区微调（经验 ${expRows} 条；基座/主 state 不变；不会自动激活）` })
  return { ok: true, job: summarizeJob(job) }
}

function failAfterJob(reject, stateRoot, jobId, code, error, extra = {}) {
  try {
    const job = readJsonSafe(jobFile(stateRoot, jobId), null).value
    if (job) writeJsonAtomic(jobFile(stateRoot, jobId), { ...job, status: 'failed', state: 'failed', finishedAt: isoOf(), error, gate: null, promotion: { status: 'skipped', target: 'paper', reason: 'retrain_unavailable' } })
  } catch { /* ignore */ }
  return reject(code, error, extra)
}

function spawnDetached({ python, script, args, cwd, logPath, env }) {
  mkdirSync(dirname(logPath), { recursive: true })
  const outFd = openSync(logPath, 'a')
  let errFd = null
  let child
  try {
    errFd = openSync(logPath, 'a')
    child = spawn(python, [script, ...args], {
      cwd, env, detached: true, windowsHide: true, stdio: ['ignore', outFd, errFd],
    })
  } finally {
    try { closeSync(outFd) } catch { /* ignore */ }
    try { if (errFd !== null) closeSync(errFd) } catch { /* ignore */ }
  }
  const pid = Number(child?.pid)
  child.on('error', () => { /* exit is observed via pid + files */ })
  try { child.unref() } catch { /* ignore */ }
  return { pid: Number.isInteger(pid) && pid > 0 ? pid : null }
}

export function readJob(stateRoot, jobId) {
  return readJsonSafe(jobFile(stateRoot, jobId), null).value
}
function writeJob(stateRoot, job) {
  writeJsonAtomic(jobFile(stateRoot, job.id), job)
  return job
}

/** List retrain jobs (newest first) from disk. */
export function listRetrainJobs(stateRoot, { limit = 20 } = {}) {
  return readRetrainJobFiles(stateRoot).map(item => item.job).sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? ''))).slice(0, Math.max(1, Math.min(100, limit)))
}

function copyIfExists(src, dest) {
  if (!src || !existsSync(src)) return false
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(src, dest)
  return true
}

/**
 * Finalize a running job whose process exited: read runner outputs, publish the
 * child (macro ft copy + sidecar), evaluate the gate, write lineage/job/audit.
 * Pure file/state work — NO activation/promotion here.
 */
export function reconcileJob({ stateRoot, env = process.env, roots = {}, job, now = Date.now(), deps = {} } = {}) {
  if (!job || job.status !== 'running') return job
  const pid = Number(job.pid)
  if (Number.isInteger(pid) && pid > 0 && isPidAlive(pid)) {
    const tail = logTail(job.logPath)
    return { ...job, updatedAt: atIso(now), logTail: tail }
  }
  const at = atIso(now)
  const finished = { ...job, finishedAt: at, updatedAt: at, logTail: logTail(job.logPath), pid: null }
  const config = deps.getConfig ? deps.getConfig() : {}
  const settings = autoSettingsOf(config)
  let gate = null
  let childVersion = null
  let childCkpt = null
  let sidecarPath = null
  let reportPath = null
  let failError = null

  if (job.family === 'fullmarket_v3') {
    // v3_train writes <out-dir>/<tag>_report.json + <tag>_ckpt.pt in the research dir.
    const researchDir = job.outputDir
    const tag = job.tag
    reportPath = join(researchDir, `${tag}_report.json`)
    const report = readJsonSafe(reportPath, null).value
    if (!report || report.ok === false) {
      failError = `v3 训练未产出有效报告（${reportPath}）${finished.logTail ? `：${finished.logTail}` : ''}`
    } else {
      childVersion = String(report.version ?? '').trim() || null
      childCkpt = report.checkpoints?.ckpt ?? (existsSync(join(researchDir, `${tag}_ckpt.pt`)) ? join(researchDir, `${tag}_ckpt.pt`) : null)
      if (!childVersion || !childCkpt || !existsSync(childCkpt)) failError = `v3 训练报告缺少 version/ckpt（${reportPath}）`
      else {
        const catalog = buildModelCatalog({ stateRoot, env, roots, config, includeHidden: true })
        const childEntry = (catalog.models ?? []).find(item => item.version === childVersion) ?? null
        const baseEntry = (catalog.models ?? []).find(item => item.version === job.baseVersion) ?? null
        if (!childEntry) failError = `新版本 ${childVersion} 未出现在目录（报告/ckpt 可能尚未可读）`
        else gate = evaluateRetrainGate({ baseEntry, childEntry, gateCfg: settings.gate, jobId: job.id, baseVersion: job.baseVersion, childVersion, now })
      }
    }
  } else {
    // macro: isolated workspace -> evolution/deploy/models
    const wsMacro = join(job.workspace, 'state', 'yuanxi', 'macro')
    const evo = readJsonSafe(join(wsMacro, 'evolution.json'), null).value
    const wsDeploy = readJsonSafe(join(wsMacro, 'deploy.json'), null).value
    const rounds = Array.isArray(evo?.rounds) ? evo.rounds : []
    const last = rounds.length ? rounds[rounds.length - 1] : null
    const accepted = last?.accepted === true && wsDeploy?.version && wsDeploy.version !== job.baseVersion
    if (accepted) {
      childVersion = String(wsDeploy.version)
      const wsRel = String(wsDeploy.modelPath ?? '')
      const wsCkpt = wsRel ? resolve(wsMacro, wsRel) : null
      const mainModels = statePaths(stateRoot).modelsDir
      const mainCkptName = wsCkpt ? basename(wsCkpt) : `${childVersion.replace(/^ys-macro-/, '')}.pt`
      const destCkpt = join(mainModels, mainCkptName)
      if (!wsCkpt || !existsSync(wsCkpt)) {
        failError = `macro 微调报告 accepted 但找不到候选 ckpt（${wsCkpt ?? '空'}）`
      } else {
        try {
          copyIfExists(wsCkpt, destCkpt)
          childCkpt = destCkpt
          const baseSidecar = readJsonSafe(join(statePaths(stateRoot).modelsDir, `${job.baseVersion}.json`), null).value
          const candidateAcc = last.candidateAcc ?? null
          const candidateNet = last.candidateNetMean ?? null
          const holdoutSamples = Number(last.holdoutSamples ?? last.samples ?? 0) || null
          const sidecar = {
            version: childVersion,
            label: `宏观继续训练 ${childVersion.replace(/^ys-macro-ft-/, 'ft-')}（基座 ${job.baseVersion}）`,
            threshold: wsDeploy.threshold ?? baseSidecar?.threshold ?? 0.05,
            thresholdTier: wsDeploy.thresholdTier ?? '20',
            featureSet: baseSidecar?.featureSet ?? 'base',
            paramCount: baseSidecar?.paramCount ?? null,
            inputDim: baseSidecar?.inputDim ?? null,
            profiles: wsDeploy.profiles ?? baseSidecar?.profiles ?? ['4h', '8h', '12h', '24h'],
            parent: job.baseVersion,
            createdAt: at,
            metrics: {
              overall_acc: candidateAcc, overall_net_mean: candidateNet,
              holdout_samples: holdoutSamples, holdout_before_acc: last.beforeAcc ?? null,
              holdout_before_net_mean: last.beforeNetMean ?? null,
              samples: holdoutSamples, evaluation: 'macro-finetune-holdout',
            },
            retrain: { jobId: job.id, baseVersion: job.baseVersion, mode: 'continue', source: 'live.py --finetune-once (isolated workspace)', holdout: { beforeAcc: last.beforeAcc ?? null, candidateAcc, beforeNetMean: last.beforeNetMean ?? null, candidateNetMean: candidateNet, holdoutSamples } },
          }
          sidecarPath = join(mainModels, `${childVersion}.json`)
          writeJsonAtomic(sidecarPath, sidecar)
          const catalog = buildModelCatalog({ stateRoot, env, roots, config, includeHidden: true })
          const childEntry = (catalog.models ?? []).find(item => item.version === childVersion) ?? null
          const baseEntry = (catalog.models ?? []).find(item => item.version === job.baseVersion) ?? null
          if (!childEntry) failError = `新版本 ${childVersion} 写入后未出现在目录`
          else {
            gate = evaluateRetrainGate({
              baseEntry, childEntry, gateCfg: settings.gate, jobId: job.id, baseVersion: job.baseVersion, childVersion, now,
              holdout: { accepted: true, beforeAcc: last.beforeAcc ?? null, candidateAcc, beforeNetMean: last.beforeNetMean ?? null, candidateNetMean: candidateNet, holdoutSamples, acceptedBy: 'live.py holdout gate' },
            })
          }
        } catch (error) {
          failError = `发布 macro 候选失败：${String(error?.message ?? error)}`
        }
      }
    } else {
      // runner finished without an accepted candidate (skipped or rejected by live.py's own holdout gate)
      const reasonText = last?.skipped ? String(last.reason ?? 'skipped by live.py') : (last?.accepted === false ? 'rejected by live.py holdout gate (candidate did not beat current on rolling holdout)' : 'runner exited without an accepted candidate')
      const baseEntry = buildModelCatalog({ stateRoot, env, roots, config, includeHidden: true }).models.find(item => item.version === job.baseVersion) ?? null
      const baseM = metricOf(baseEntry?.metrics?.test)
      gate = {
        status: 'failed', passed: false, kind: 'macro-holdout',
        checks: [
          { id: 'finetune_accepted', ok: false, actual: false, required: true, detail: reasonText },
          { id: 'child_created', ok: false, actual: null, required: 'new version', detail: 'no accepted candidate was produced' },
        ],
        metrics: { child: null, base: baseM }, deltas: {}, improvedMetrics: [], thresholds: settings.gate, reasons: ['finetune_accepted', 'child_created'],
        evaluatedAt: at, jobId: job.id, baseVersion: job.baseVersion, childVersion: null,
        note: 'macro live.py holdout gate did not accept a candidate (skipped/rejected); no child was published and nothing was promoted.',
        reasonText,
      }
    }
  }

  let next = {
    ...finished,
    childVersion,
    ckptPath: childCkpt,
    reportPath: reportPath ?? null,
    sidecarPath,
    gate,
    error: failError ?? null,
    progress: { ...(job.progress ?? {}), percent: 100, stage: failError ? 'failed' : 'gate' },
  }
  if (failError) {
    next = { ...next, status: 'failed', state: 'failed', promotion: { status: 'skipped', target: 'paper', reason: 'train_failed', at } }
  } else if (gate) {
    next = { ...next, status: 'completed', state: gate.passed ? 'gate_passed' : 'gate_failed' }
    if (gate.passed) {
      if (next.autoPromoteRequested === true) {
        // promotion is attempted by runAutoTick / manual tick, not by GET status
        next.promotion = { status: 'pending', target: 'paper', reason: 'awaiting_auto_tick' }
      } else {
        next.promotion = { status: 'not_requested', target: 'paper', at }
      }
      if (childVersion) {
        const lin = { parent: job.baseVersion, baseVersion: job.baseVersion, jobId: job.id, trigger: job.trigger ?? 'manual', family: job.family, mode: 'continue', createdAt: job.startedAt, finishedAt: at, gate: { passed: true, status: 'passed', improvedMetrics: gate.improvedMetrics, deltas: gate.deltas, kind: gate.kind, evaluatedAt: gate.evaluatedAt }, promotedAt: null }
        try { mergeLineageLocal(stateRoot, childVersion, lin) } catch { /* lineage best effort */ }
        next.lineage = lin
      }
    } else {
      next.promotion = { status: 'skipped', target: 'paper', reason: 'gate_failed', at }
      if (childVersion) {
        try { mergeLineageLocal(stateRoot, childVersion, { parent: job.baseVersion, baseVersion: job.baseVersion, jobId: job.id, trigger: job.trigger ?? 'manual', family: job.family, mode: 'continue', createdAt: job.startedAt, finishedAt: at, gate: { passed: false, status: 'failed', reasons: gate.reasons, kind: gate.kind, evaluatedAt: gate.evaluatedAt }, promotedAt: null }) } catch { /* ignore */ }
      }
    }
  } else {
    next = { ...next, status: 'failed', state: 'failed', error: '无法判定训练结果' }
  }
  writeJob(stateRoot, next)
  const tail = next.gate?.passed ? 'gate passed' : `gate ${next.gate?.status ?? 'n/a'}${next.error ? `; ${next.error}` : ''}`
  audit(stateRoot, { action: 'retrain', phase: 'finished', jobId: job.id, status: next.status, state: next.state, baseVersion: job.baseVersion, childVersion, gatePassed: next.gate?.passed === true, reasons: next.gate?.reasons ?? null })
  event(deps, { action: 'model-retrain', status: next.status === 'failed' ? 'warn' : 'ok', note: `继续训练结束 ${job.id}：${job.baseVersion} → ${childVersion ?? '（无新版本）'}；${tail}` })
  return next
}

/** Merge lineage directly through util (avoids importing lifecycle/registry cycles). */
function mergeLineageLocal(stateRoot, version, record) {
  let map = {}
  try {
    const raw = readJsonSafe(statePaths(stateRoot).registryLineage, null).value
    map = raw?.models && typeof raw.models === 'object' ? { ...raw.models } : {}
  } catch { map = {} }
  map[version] = { ...(map[version] ?? {}), ...record, version, updatedAt: isoOf() }
  writeJsonAtomic(statePaths(stateRoot).registryLineage, { schemaVersion: 1, updatedAt: isoOf(), models: map })
  return map[version]
}
function readLineageRecord(stateRoot, version) {
  try {
    const raw = readJsonSafe(statePaths(stateRoot).registryLineage, null).value
    return raw?.models?.[version] ?? null
  } catch { return null }
}

/**
 * Attempt paper-only auto-promotion for a gated job. Never touches live, never
 * flattens, never switches a both-track/live config to paper.
 */
export async function maybePromoteJob({ stateRoot, env = process.env, roots = {}, job, settings = null, now = Date.now(), deps = {} } = {}) {
  if (!job || job.status !== 'completed') return { job, promoted: false, reason: 'not_completed' }
  if (!job.gate || job.gate.passed !== true) return { job, promoted: false, reason: 'gate_failed' }
  if (job.promotion && !['pending', 'not_requested'].includes(job.promotion.status)) return { job, promoted: job.promotion.status === 'promoted', reason: job.promotion.reason ?? null }
  if (job.autoPromoteRequested !== true) {
    const next = { ...job, promotion: { status: 'not_requested', target: 'paper', at: atIso(now) } }
    writeJob(stateRoot, next)
    return { job: next, promoted: false, reason: 'not_requested' }
  }
  const config = deps.getConfig ? deps.getConfig() : {}
  const cfg = settings ?? autoSettingsOf(config)
  const skip = (reason, detail) => {
    const next = { ...job, promotion: { status: 'skipped', target: 'paper', reason, detail: detail ?? null, at: atIso(now) } }
    writeJob(stateRoot, next)
    audit(stateRoot, { action: 'retrain', phase: 'promotion', jobId: job.id, status: 'skipped', reason, childVersion: job.childVersion, baseVersion: job.baseVersion })
    event(deps, { action: 'model-retrain-promote', status: 'warn', note: `自动升级跳过 ${job.id}：${reason}（${detail ?? ''}；未激活/未平仓/未改 live）` })
    return { job: next, promoted: false, reason }
  }
  // Safety: automatic promotion is paper-only and only from a paper-only config.
  // Auto jobs require the autoTrain opt-in; a manual retrain with explicit
  // autoPromote:true may paper-promote after the gate, under the same safety checks.
  if (job.trigger === 'auto' && cfg.autoPromote !== 'paper') return skip('not_opted_in', `autoPromote=${cfg.autoPromote}`)
  const deploy = readDeployRaw(stateRoot)
  const activeVersion = deploy?.active === true && deploy?.version ? String(deploy.version) : null
  if (activeVersion !== job.baseVersion) return skip('active_changed', `当前 active=${activeVersion ?? '—'}，不是基座 ${job.baseVersion}`)
  if (config?.trading?.parallelPaper === true) return skip('parallel_track_not_auto', '当前开启了双轨（parallelPaper）；自动升级只允许纯 paper')
  if (config?.trading?.mode === 'live' || config?.trading?.liveEnabled === true) return skip('live_mode_not_auto', '当前为实盘或 liveEnabled=true；自动升级永不切实盘')
  let liveReady = { armed: false, ok: true }
  try { liveReady = liveTradingReadiness(config, env) } catch { /* ignore */ }
  if (liveReady.armed === true) return skip('live_armed_not_auto', '当前实盘 armed；自动升级永不切实盘')
  let positions = []
  try { positions = (await deps.getPositions?.()) ?? [] } catch { positions = [] }
  if (Array.isArray(positions) && positions.length > 0) return skip('positions_present', `当前有 ${positions.length} 个持仓；自动升级不自动平仓`)
  if (typeof deps.activateModel !== 'function') return skip('activation_unavailable', '未提供 activation 依赖')
  const activationDeps = deps.activationDeps ?? deps
  audit(stateRoot, { action: 'retrain', phase: 'promotion', jobId: job.id, status: 'attempt', childVersion: job.childVersion, baseVersion: job.baseVersion, target: 'paper' })
  let result
  try {
    result = await deps.activateModel({
      stateRoot, env, roots, deps: activationDeps,
      version: job.childVersion, target: 'paper', confirm: true, flatten: false,
      controlMode: effectiveControlMode(config), allowHidden: true, autoPromotion: true, autoJobId: job.id,
    })
  } catch (error) {
    result = { ok: false, code: 'promotion_failed', error: String(error?.message ?? error) }
  }
  if (result?.ok === true) {
    const promotion = { status: 'promoted', target: 'paper', at: atIso(now), previousVersion: result.previousVersion ?? job.baseVersion, runId: result.session?.runId ?? null, loopPid: result.loop?.pid ?? null, gate: { passed: true, improvedMetrics: job.gate.improvedMetrics } }
    const next = { ...job, state: 'promoted', promotion }
    writeJob(stateRoot, next)
    mergeLineageLocal(stateRoot, job.childVersion, { promotedAt: atIso(now), autoPromote: true, promotion, previousVersion: job.baseVersion, jobId: job.id, trigger: job.trigger ?? 'manual', gate: { passed: true, status: 'passed', improvedMetrics: job.gate.improvedMetrics, kind: job.gate.kind, evaluatedAt: job.gate.evaluatedAt } })
    audit(stateRoot, { action: 'retrain', phase: 'promotion', jobId: job.id, status: 'promoted', childVersion: job.childVersion, baseVersion: job.baseVersion, target: 'paper', previousVersion: result.previousVersion ?? job.baseVersion, runId: result.session?.runId ?? null })
    event(deps, { action: 'model-retrain-promote', status: 'ok', note: `门控自动升级（仅 paper）${job.id}：${job.baseVersion} → ${job.childVersion}；previous=${result.previousVersion ?? '—'}；可用 /models/rollback 回滚` })
    return { job: next, promoted: true, reason: null, activation: result }
  }
  const errorText = String(result?.error ?? 'activation failed').slice(0, 300)
  const next = { ...job, state: 'gate_passed_manual', promotion: { status: 'failed', target: 'paper', at: atIso(now), error: errorText, code: result?.code ?? 'promotion_failed', rolledBack: result?.rolledBack ?? null } }
  writeJob(stateRoot, next)
  audit(stateRoot, { action: 'retrain', phase: 'promotion', jobId: job.id, status: 'failed', childVersion: job.childVersion, error: errorText })
  event(deps, { action: 'model-retrain-promote', status: 'error', note: `自动升级失败 ${job.id}：${errorText}；当前模型不受影响（gate 已通过，可人工从模型列表选择 ${job.childVersion}）` })
  return { job: next, promoted: false, reason: 'activation_failed', error: errorText, activation: result }
}

// ---------------------------------------------------------------------------
// auto settings / status / tick / cancel
// ---------------------------------------------------------------------------

export function getAutoSettings({ stateRoot, deps = {} } = {}) {
  const config = deps.getConfig ? deps.getConfig() : readJsonSafe(join(statePaths(stateRoot).stateDir, 'config.json'), null).value ?? {}
  const settings = autoSettingsOf(config)
  return { settings, defaults: clone(AUTO_TRAIN_DEFAULTS), state: readAutoState(stateRoot) }
}

export function setAutoSettings({ stateRoot, body = {}, now = Date.now(), deps = {} } = {}) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const config = deps.getConfig ? deps.getConfig() : {}
  const current = autoSettingsOf(config)
  const patch = {}
  for (const key of AUTO_KEYS) if (key in input) patch[key] = input[key]
  const merged = {
    ...current,
    ...patch,
    triggers: { ...current.triggers, ...(input.triggers && typeof input.triggers === 'object' ? input.triggers : {}) },
    gate: { ...current.gate, ...(input.gate && typeof input.gate === 'object' ? input.gate : {}) },
  }
  const normalized = normalizeAutoTrain(merged, { strict: true })
  if (normalized.error) return { ok: false, code: normalized.error, error: normalized.message }
  if (typeof deps.saveConfig !== 'function') return { ok: false, code: 'config_unavailable', error: '当前环境未提供 saveConfig，无法保存自动再训练设置' }
  deps.saveConfig({ yuanxi: { autoTrain: normalized.settings } })
  // baseline counters on first enable/update so a trigger does not fire from historical data
  let state = readAutoState(stateRoot)
  if (!state.seen) {
    try {
      state = { ...state, seen: computeDataCounters({ stateRoot, config: { ...config, yuanxi: { ...(config.yuanxi ?? {}), autoTrain: normalized.settings } }, env: deps.env, roots: deps.roots }), baselineAt: atIso(now) }
      writeAutoState(stateRoot, state)
    } catch { /* baseline best effort */ }
  }
  audit(stateRoot, { action: 'auto-train', phase: 'settings', enabled: normalized.settings.enabled, autoPromote: normalized.settings.autoPromote })
  event(deps, { action: 'auto-train-settings', status: 'ok', note: `enabled=${normalized.settings.enabled} autoPromote=${normalized.settings.autoPromote} base=${normalized.settings.baseVersion ?? 'active'} triggers=${JSON.stringify(normalized.settings.triggers)}` })
  return { ok: true, settings: normalized.settings, state }
}

/** Which trigger (if any) fires for the given settings/state/counters. */
export function evaluateAutoTrigger({ settings, state, counters, now = Date.now() } = {}) {
  if (!settings?.enabled) return { triggered: false, reason: 'disabled' }
  const t = settings.triggers ?? {}
  const seen = state?.seen ?? null
  if (!seen) return { triggered: false, reason: 'baseline', baseline: counters }
  const triggeredBy = []
  const lastRun = Date.parse(state.lastRunAt ?? state.baselineAt ?? '') || now
  if (t.intervalMin > 0 && now - lastRun >= t.intervalMin * 60000) triggeredBy.push(`interval:${t.intervalMin}m`)
  if (t.newDataBoundaries > 0 && Number(counters.boundary ?? 0) > Number(seen.boundary ?? 0)) triggeredBy.push(`newDataBoundaries:${seen.boundary ?? 0}->${counters.boundary}`)
  if (t.newTrades > 0 && Number(counters.trades ?? 0) - Number(seen.trades ?? 0) >= t.newTrades) triggeredBy.push(`newTrades:${Number(counters.trades ?? 0) - Number(seen.trades ?? 0)}>=${t.newTrades}`)
  if (t.newNotes > 0 && Number(counters.notes ?? 0) - Number(seen.notes ?? 0) >= t.newNotes) triggeredBy.push(`newNotes:${Number(counters.notes ?? 0) - Number(seen.notes ?? 0)}>=${t.newNotes}`)
  if (t.newExperience > 0 && Number(counters.experience ?? 0) - Number(seen.experience ?? 0) >= t.newExperience) triggeredBy.push(`newExperience:${Number(counters.experience ?? 0) - Number(seen.experience ?? 0)}>=${t.newExperience}`)
  if (t.manualWeightChange === true && seen.manualWeightHash && counters.manualWeightHash && counters.manualWeightHash !== seen.manualWeightHash) triggeredBy.push('manualWeightChange')
  return { triggered: triggeredBy.length > 0, triggeredBy, reason: triggeredBy.length ? 'triggered' : 'no_trigger' }
}

/** Reconcile finished jobs (finalize + gate); does NOT promote. Returns refreshed jobs. */
export function reconcileAllJobs({ stateRoot, env = process.env, roots = {}, now = Date.now(), deps = {}, limit = 20 } = {}) {
  const jobs = readRetrainJobFiles(stateRoot).map(item => item.job)
  const out = []
  for (const job of jobs) {
    if (job.status === 'running') {
      const done = reconcileJob({ stateRoot, env, roots, job, now, deps })
      if (done.gate) { try { recordGateInAutoState(stateRoot, done) } catch { /* ignore */ } }
      out.push(done)
    } else out.push(job)
  }
  out.sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')))
  return out.slice(0, Math.max(1, Math.min(100, limit)))
}

/** GET /yuanxi/models/retrain/status */
export function getRetrainStatus({ stateRoot, env = process.env, roots = {}, jobId = null, now = Date.now(), deps = {} } = {}) {
  const jobs = reconcileAllJobs({ stateRoot, env, roots, now, deps })
  const active = jobs.find(job => job.status === 'running' && Number(job.pid) > 0 && isPidAlive(Number(job.pid))) ?? jobs.find(job => job.status === 'running') ?? null
  const auto = getAutoSettings({ stateRoot, deps })
  const last = jobId ? (jobs.find(job => job.id === jobId) ?? readJob(stateRoot, jobId)) : (jobs[0] ?? null)
  const filtered = jobId ? (last ? [last] : []) : jobs
  return { ok: true, active: active ? summarizeJob(active) : null, job: last ? summarizeJob(last) : null, jobs: filtered.map(summarizeJob), last: last ? summarizeJob(last) : null, auto: { settings: auto.settings, defaults: auto.defaults, state: auto.state }, generatedAt: atIso(now) }
}

/** POST /yuanxi/models/retrain/cancel */
export async function cancelRetrain({ stateRoot, body = {}, now = Date.now(), deps = {} } = {}) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const at = atIso(now)
  if (input.confirm !== true) return { ok: false, code: 'confirm_required', error: '取消继续训练需要 confirm:true', requiresConfirm: true }
  const jobs = readRetrainJobFiles(stateRoot).map(item => item.job)
  const targetId = input.jobId ?? input.id ?? null
  const candidates = jobs.filter(job => job.status === 'running' && (targetId ? job.id === targetId : true))
  if (!candidates.length) return { ok: false, code: 'no_running_job', error: '没有正在运行的继续训练任务可取消' }
  const job = candidates[0]
  const pid = Number(job.pid)
  let killed = false
  if (Number.isInteger(pid) && pid > 0 && isPidAlive(pid)) {
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 6000 })
      else process.kill(pid, 'SIGTERM')
      killed = true
    } catch { /* ignore */ }
    await sleep(200)
  }
  const next = { ...job, status: 'cancelled', state: 'cancelled', finishedAt: at, updatedAt: at, pid: null, error: input.reason ? String(input.reason).slice(0, 200) : 'cancelled by operator', promotion: { status: 'skipped', target: 'paper', reason: 'cancelled', at } }
  writeJob(stateRoot, next)
  audit(stateRoot, { action: 'retrain', phase: 'cancelled', jobId: job.id, baseVersion: job.baseVersion, childVersion: job.childVersion ?? null, killed })
  event(deps, { action: 'model-retrain-cancel', status: 'ok', note: `取消继续训练 ${job.id}（基座/当前模型/loop 不受影响；不发布候选）` })
  return { ok: true, job: summarizeJob(next), killed }
}

/**
 * Auto-retrain tick: reconcile completed jobs (+ paper-only auto promotion),
 * then evaluate triggers / explicit force and start a new retrain job.
 * POST body: {force?:true, confirm?:true} (force requires confirm:true).
 */
export async function runAutoTick({ stateRoot, env = process.env, roots = {}, body = {}, now = Date.now(), deps = {}, trigger = 'auto' } = {}) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const force = input.force === true || trigger === 'manual'
  if ((force || input.force === true) && input.confirm !== true) return { ok: false, code: 'confirm_required', error: 'force/手动触发自动再训练需要 confirm:true', requiresConfirm: true }
  const config0 = deps.getConfig ? deps.getConfig() : {}
  let settings = autoSettingsOf(config0)
  let state = readAutoState(stateRoot)
  const at = atIso(now)
  const day = todayKey(now)
  if (state.day !== day) state = { ...state, day, runsToday: 0 }

  // 1) reconcile finished jobs and attempt paper-only promotion for those waiting
  const jobs = reconcileAllJobs({ stateRoot, env, roots, now, deps })
  let promotedJob = null
  let promotion = null
  for (const job of jobs) {
    if (job.status !== 'completed' || !job.gate?.passed) continue
    if (job.autoPromoteRequested !== true) continue
    if (job.promotion && !['pending', 'not_requested'].includes(job.promotion.status)) continue
    const res = await maybePromoteJob({ stateRoot, env, roots, job, settings: autoSettingsOf(deps.getConfig ? deps.getConfig() : config0), now, deps })
    if (res.promoted) { promotedJob = res.job; promotion = res.job.promotion }
    else if (res.job?.promotion?.status === 'skipped') promotion = res.job.promotion
    else if (res.job?.promotion?.status === 'failed') promotion = res.job.promotion
    if (promotion) state = { ...state, lastPromotion: { ...promotion, jobId: res.job?.id ?? job.id, childVersion: res.job?.childVersion ?? job.childVersion } }
  }
  if (promotedJob) {
    state = { ...state, lastCheckAt: at }
    writeAutoState(stateRoot, state)
    return { ok: true, action: 'promoted', job: summarizeJob(promotedJob), promotion, settings, state }
  }

  const config = deps.getConfig ? deps.getConfig() : config0
  settings = autoSettingsOf(config)
  const counters = computeDataCounters({ stateRoot, config, env, roots })

  // 2) explicit force (manual "立即运行"): runs regardless of enabled/triggers, but not if busy
  if (force) {
    const busy = findRunningJob(stateRoot, now)
    if (busy) return { ok: true, action: 'busy', job: summarizeJob(busy), settings, state, counters, message: `已有训练任务 ${busy.id} 在运行` }
    const baseVersion = settings.baseVersion || (readDeployRaw(stateRoot)?.active === true ? String(readDeployRaw(stateRoot).version) : null)
    if (!baseVersion) return { ok: true, action: 'no_base', settings, state, counters, message: '没有 active/指定基座模型' }
    const started = startRetrain({ stateRoot, env, roots, now, deps, trigger: 'manual', body: { baseVersion, confirm: true, family: 'auto', epochs: settings.epochs, seeds: settings.seeds, maxHours: settings.maxHours, autoPromote: settings.autoPromote === 'paper' } })
    if (started.ok !== true) {
      audit(stateRoot, { action: 'auto-train', phase: 'tick', action2: 'start_failed', code: started.code, error: String(started.error ?? '').slice(0, 200), baseVersion })
      return { ok: true, action: 'start_failed', code: started.code, error: started.error, job: null, settings, state, counters }
    }
    state = { ...state, lastCheckAt: at, lastRunAt: at, lastJobId: started.job.id, runsToday: Number(state.runsToday ?? 0) + 1, day, seen: counters, lastStart: { jobId: started.job.id, baseVersion, at, trigger: 'manual' } }
    writeAutoState(stateRoot, state)
    return { ok: true, action: 'started', job: started.job, settings, state, counters, triggeredBy: ['manual'] }
  }

  // 3) automatic evaluation: disabled / baseline / running / daily cap / triggers
  if (!settings.enabled) {
    state = { ...state, lastCheckAt: at }
    writeAutoState(stateRoot, state)
    return { ok: true, action: 'disabled', settings, state, counters }
  }
  const active = findRunningJob(stateRoot, now)
  if (active) {
    state = { ...state, lastCheckAt: at }
    writeAutoState(stateRoot, state)
    return { ok: true, action: 'busy', job: summarizeJob(active), settings, state, counters }
  }
  if (!state.seen) {
    state = { ...state, lastCheckAt: at, seen: counters, baselineAt: at, day, runsToday: Number(state.runsToday ?? 0) }
    writeAutoState(stateRoot, state)
    return { ok: true, action: 'baseline', settings, state, counters, message: '已建立触发基线；后续按 triggers 累计触发（或点「立即运行」）' }
  }
  if (Number(state.runsToday ?? 0) >= Number(settings.maxRunsPerDay ?? 0)) {
    state = { ...state, lastCheckAt: at }
    writeAutoState(stateRoot, state)
    return { ok: true, action: 'daily_cap', settings, state, counters }
  }
  const trig = evaluateAutoTrigger({ settings, state, counters, now })
  if (!trig.triggered) {
    state = { ...state, lastCheckAt: at }
    writeAutoState(stateRoot, state)
    return { ok: true, action: 'idle', reason: trig.reason, settings, state, counters }
  }
  const baseVersion = settings.baseVersion || (readDeployRaw(stateRoot)?.active === true ? String(readDeployRaw(stateRoot).version) : null)
  if (!baseVersion) {
    state = { ...state, lastCheckAt: at }
    writeAutoState(stateRoot, state)
    return { ok: true, action: 'no_base', triggeredBy: trig.triggeredBy, settings, state, counters }
  }
  // pre-check base family: v2 fullmarket cannot continue -> skip (not a failure loop)
  const preCatalog = buildModelCatalog({ stateRoot, env, roots, config, includeHidden: true, deploy: readDeployRaw(stateRoot) })
  const preBase = preCatalog.models.find(m => m.version === baseVersion) ?? null
  const preReason = !preBase ? 'base_not_found' : preBase.hidden ? 'base_hidden' : !preBase.ready ? 'base_not_ready' : (!(preBase.family === 'macro' || preBase.modelKind === 'fullmarket_v3')) ? 'unsupported_base' : null
  if (preReason) {
    state = { ...state, lastCheckAt: at, lastAutoSkip: { at, baseVersion, reason: preReason, triggeredBy: trig.triggeredBy } }
    writeAutoState(stateRoot, state)
    audit(stateRoot, { action: 'auto-train', phase: 'tick', action2: 'skip', baseVersion, reason: preReason, triggeredBy: trig.triggeredBy })
    return { ok: true, action: 'unsupported_base', reason: preReason, baseVersion, triggeredBy: trig.triggeredBy, settings, state, counters, message: preReason === 'unsupported_base' ? '当前/指定基座是 fullmarket v2，不支持继续训练；请在 auto 设置里指定 v3 或 macro 基座' : preReason }
  }
  const started = startRetrain({ stateRoot, env, roots, now, deps, trigger: 'auto', body: { baseVersion, confirm: true, family: 'auto', epochs: settings.epochs, seeds: settings.seeds, maxHours: settings.maxHours, autoPromote: settings.autoPromote === 'paper' } })
  if (started.ok !== true) {
    state = { ...state, lastCheckAt: at, lastAutoSkip: { at, baseVersion, reason: started.code, error: started.error, triggeredBy: trig.triggeredBy } }
    writeAutoState(stateRoot, state)
    audit(stateRoot, { action: 'auto-train', phase: 'tick', action2: 'start_failed', code: started.code, error: String(started.error ?? '').slice(0, 200), baseVersion })
    return { ok: true, action: 'start_failed', code: started.code, error: started.error, triggeredBy: trig.triggeredBy, settings, state, counters }
  }
  state = { ...state, lastCheckAt: at, lastRunAt: at, lastJobId: started.job.id, runsToday: Number(state.runsToday ?? 0) + 1, day, seen: counters, lastStart: { jobId: started.job.id, baseVersion, at, trigger: 'auto', triggeredBy: trig.triggeredBy } }
  writeAutoState(stateRoot, state)
  return { ok: true, action: 'started', job: started.job, triggeredBy: trig.triggeredBy, settings, state, counters }
}

/** Refresh lastGate/lastPromotion in auto state after a job finalizes (best effort, used by status/tick). */
export function recordGateInAutoState(stateRoot, job) {
  if (!job || !job.gate) return
  try {
    const state = readAutoState(stateRoot)
    const lastGate = { jobId: job.id, childVersion: job.childVersion ?? null, baseVersion: job.baseVersion ?? null, passed: job.gate.passed === true, status: job.gate.status ?? null, reasons: job.gate.reasons ?? [], improvedMetrics: job.gate.improvedMetrics ?? [], kind: job.gate.kind ?? null, metrics: job.gate.metrics ?? null, evaluatedAt: job.gate.evaluatedAt ?? null }
    const next = { ...state, lastGate }
    writeAutoState(stateRoot, next)
  } catch { /* ignore */ }
}

export { readLineageRecord }
