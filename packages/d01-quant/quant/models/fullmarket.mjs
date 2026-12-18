/**
 * Full-market (172 OKX perps) runtime contract for model activation.
 *
 * The full-market model is trained in an ISOLATED state root
 * (`C:\deepseek-harness\fullmarket-state`) and served by
 * `Project-YUANSHI/tools/yuanshi_macro/fullmarket/live.py --loop`.
 * That loop needs a per-boundary data refresh (task-48 `refresh.py`, which
 * seeds `fullmarket-data` into `fullmarket-live-data` on first run).
 *
 * Nothing here guesses: if live.py, refresh.py, the checkpoint or the seed
 * dataset is missing, `fullmarketCapabilities()` returns `ok:false` with
 * explicit reasons and activation refuses to switch. No fake live deployment.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { HARNESS_ROOT, PROJECT_YUANSHI_ROOT, readJsonSafe } from './util.mjs'

/** Candidate Python interpreters (mirrors scripts/yuanshi-macro-train.mjs). */
export function pythonCandidates(env = process.env) {
  return [
    env?.D01_FULLMARKET_PYTHON,
    env?.YUANSHI_MACRO_PYTHON,
    env?.YUANSHI_PYTHON,
    join(HARNESS_ROOT, '.venv', 'Scripts', 'python.exe'),
    join(HARNESS_ROOT, '.venv', 'bin', 'python'),
    join(homedir(), 'deepseek-harness', '.venv', 'Scripts', 'python.exe'),
    join(homedir(), 'deepseek-harness', '.venv', 'bin', 'python'),
  ].map(value => String(value ?? '').trim()).filter(Boolean)
}

export function findPython(env = process.env) {
  for (const candidate of pythonCandidates(env)) {
    if (candidate && existsSync(candidate)) return { python: candidate, found: true }
  }
  return { python: 'python', found: false }
}

function quoteArg(value) {
  const text = String(value ?? '')
  return /[\s"&|<>^()]/.test(text) ? `"${text.replace(/"/g, '\\"')}"` : text
}

/**
 * Resolve all full-market paths from the environment. Tests and the lead can
 * override every input (D01_FULLMARKET_STATE_DIR / _DATA_DIR / _SEED_DIR /
 * _LIVE_PY / _REFRESH_PY / _REFRESH_CMD / _V3_LIVE_PY / _PYTHON) or pass
 * `roots` explicitly.
 */
export function fullmarketRuntime(env = process.env, roots = {}) {
  const projectRoot = roots.projectRoot || env?.D01_PROJECT_YUANSHI || env?.YUANSHI_PROJECT_ROOT || PROJECT_YUANSHI_ROOT
  const stateDir = roots.fullmarketStateDir || env?.D01_FULLMARKET_STATE_DIR || env?.YUANSHI_FULLMARKET_STATE_DIR || join(HARNESS_ROOT, 'fullmarket-state')
  const researchDir = join(resolve(stateDir), 'research')
  // Seed dataset: read-only, shipped/refreshed by the collector; never write it.
  const seedDataDir = roots.seedDataDir || env?.D01_FULLMARKET_SEED_DIR || join(HARNESS_ROOT, 'fullmarket-data')
  // Live dataset: refreshed in place by refresh.py; live.py reads this one.
  const liveDataDir = roots.dataDir || env?.D01_FULLMARKET_DATA_DIR || env?.D01_FULLMARKET_LIVE_DATA_DIR || join(HARNESS_ROOT, 'fullmarket-live-data')
  const livePy = roots.livePy || env?.D01_FULLMARKET_LIVE_PY || join(projectRoot, 'tools', 'yuanshi_macro', 'fullmarket', 'live.py')
  const refreshPy = roots.refreshPy || env?.D01_FULLMARKET_REFRESH_PY || join(projectRoot, 'tools', 'yuanshi_macro', 'fullmarket', 'refresh.py')
  const v3LivePy = roots.v3LivePy || env?.D01_FULLMARKET_V3_LIVE_PY || join(projectRoot, 'tools', 'yuanshi_macro', 'fullmarket', 'live_v3.py')
  const py = roots.python ? { python: String(roots.python), found: existsSync(String(roots.python)) } : findPython(env)
  const device = String(roots.device || env?.D01_FULLMARKET_DEVICE || 'auto')
  const intervalSec = Math.max(5, Math.round(Number(roots.intervalSec ?? env?.D01_FULLMARKET_INTERVAL_SEC ?? 30) || 30))
  const graceSec = Math.max(0, Math.round(Number(roots.graceSec ?? env?.D01_FULLMARKET_GRACE_SEC ?? 180) || 180))
  const runtime = {
    projectRoot: resolve(projectRoot),
    stateDir: resolve(stateDir),
    researchDir,
    seedDataDir: resolve(seedDataDir),
    liveDataDir: resolve(liveDataDir),
    livePy: resolve(livePy),
    refreshPy: resolve(refreshPy),
    v3LivePy: resolve(v3LivePy),
    python: py.python,
    pythonFound: py.found,
    device,
    intervalSec,
    graceSec,
    refreshCmdOverride: String(roots.refreshCmd ?? env?.D01_FULLMARKET_REFRESH_CMD ?? '').trim() || null,
    liveDataOverride: Boolean(roots.dataDir || env?.D01_FULLMARKET_DATA_DIR || env?.D01_FULLMARKET_LIVE_DATA_DIR),
  }
  runtime.refreshArgs = refreshArgs(runtime)
  runtime.refreshCmd = refreshCommand(runtime)
  runtime.livePyExists = existsSync(runtime.livePy)
  runtime.refreshPyExists = existsSync(runtime.refreshPy)
  runtime.v3LivePyExists = existsSync(runtime.v3LivePy)
  runtime.seed = seedDataStatus(runtime.seedDataDir)
  runtime.liveData = seedDataStatus(runtime.liveDataDir)
  return runtime
}

/** The collector's dataset is usable when bars + universe + macro context exist. */
export function seedDataStatus(dir) {
  const checks = {
    bars: existsSync(join(dir, 'bars')),
    universe: existsSync(join(dir, 'universe.json')),
    marketContext: existsSync(join(dir, 'market_context.npz')),
  }
  const missing = Object.entries(checks).filter(([, ok]) => !ok).map(([key]) => key)
  return { dir, ok: missing.length === 0, checks, missing }
}

/**
 * Read-only summary of the collector's `<out>/refresh_status.json` (task-48).
 * Surfaced in the catalog so the operator can see the last boundary refresh
 * (latestClosedTs vs latestBarTs + tail kind, error count, elapsed) next to
 * the loop state. A stale/failed refresh does NOT block activation (the first
 * activation may happen before any boundary refresh; live.py itself reports
 * `slot not in grid` when data is stale) — it is monitoring, not a fake gate.
 */
export function readRefreshStatus(dir) {
  const raw = readJsonSafe(join(dir, 'refresh_status.json'), null).value
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const errors = raw.errors && typeof raw.errors === 'object'
    ? (Array.isArray(raw.errors) ? raw.errors.length : Object.keys(raw.errors).length)
    : 0
  return {
    ok: raw.ok === true,
    latestClosedTs: raw.latestClosedTs ?? null,
    latestBarTs: raw.latestBarTs ?? null,
    boundaryTs: raw.boundaryTs ?? null,
    elapsedSec: Number.isFinite(Number(raw.elapsedSec)) ? Number(raw.elapsedSec) : null,
    errors,
    fatal: raw.fatal ?? null,
    tailKind: raw.tail?.kind ?? null,
    tailSymbols: Array.isArray(raw.tail?.symbols) ? raw.tail.symbols.length : null,
    at: raw.at ?? raw.generatedAt ?? null,
  }
}

/**
 * refresh.py flags (task-48 contract): `--once` refreshes the wall-clock latest
 * closed hour into `--out-dir` (live dataset), seeding from `--seed-dir` on the
 * first run. `--data-dir` is an alias of `--out-dir`; never pass both.
 */
export function refreshArgs(runtime) {
  const outDir = runtime.liveDataDir
  const seedDir = runtime.seedDataDir
  if (resolve(outDir) === resolve(seedDir)) {
    // Same directory: refresh.py requires --in-place for that; never do it by default.
    return ['--once', '--out-dir', outDir, '--in-place', '--json']
  }
  return ['--once', '--out-dir', outDir, '--seed-dir', seedDir, '--json']
}

/** Shell command string handed to live.py `--refresh-cmd` (run via shell=True). */
export function refreshCommand(runtime) {
  if (runtime.refreshCmdOverride) return runtime.refreshCmdOverride
  const parts = [runtime.python, runtime.refreshPy, ...refreshArgs(runtime)].map(quoteArg)
  return parts.join(' ')
}

/**
 * Is the full-market live loop actually available right now?
 * Any missing piece -> explicit reasons and ok:false (activation then refuses).
 */
export function fullmarketCapabilities(runtime) {
  const reasons = []
  if (!runtime.livePyExists) reasons.push(`全市场 live 推理脚本缺失：${runtime.livePy}`)
  if (!runtime.refreshCmdOverride && !runtime.refreshPyExists) {
    reasons.push(`全市场 live 数据刷新脚本缺失（task-48 尚未产出）：${runtime.refreshPy}；没有每 4h 刷新就不能真实切入，本次不切换`)
  }
  if (!runtime.seed.ok) {
    reasons.push(`全市场种子数据不完整（${runtime.seedDataDir} 缺少 ${runtime.seed.missing.join(' / ')}）；refresh.py 首次运行需要它`)
  }
  return {
    ok: reasons.length === 0,
    reasons,
    livePy: runtime.livePy,
    livePyExists: runtime.livePyExists,
    refreshPy: runtime.refreshPy,
    refreshPyExists: runtime.refreshPyExists,
    refreshCmd: runtime.refreshCmd,
    liveDataDir: runtime.liveDataDir,
    seedDataDir: runtime.seedDataDir,
    seedReady: runtime.seed.ok,
    seedMissing: runtime.seed.missing,
    python: runtime.python,
    pythonFound: runtime.pythonFound,
    device: runtime.device,
    intervalSec: runtime.intervalSec,
    graceSec: runtime.graceSec,
    liveDataDirExists: runtime.liveData.ok,
    // Monitoring only (see readRefreshStatus): last boundary refresh summary.
    refresh: readRefreshStatus(runtime.liveDataDir) ?? readRefreshStatus(runtime.seedDataDir),
  }
}

/** True when an entry is a v3 all-evidence model (fullmarket_v3 or contract all). */
export function isV3Entry(entry) {
  return entry?.modelKind === 'fullmarket_v3' || entry?.familyLabel === 'fullmarket_v3' || entry?.featureContract?.name === 'all'
}

/**
 * v3 (ALL evidence/cross-asset) full-market models need the v3 serving loop
 * (`fullmarket/live_v3.py`, task-52). It does NOT need the v2 `live.py`; its
 * other dependencies are the same refresh.py + seed dataset as v2.
 * Per-model contract checks (evidenceDim>0, evidenceManifestHash, smoke) are
 * enforced in catalog/activation from the report metadata.
 */
export function v3Capabilities(runtime) {
  const reasons = []
  if (!runtime.v3LivePyExists) {
    reasons.push(`v3 全证据模型的 live 推理循环未就绪：缺少 ${runtime.v3LivePy}（v3 需要 live_v3.py；不会回退到仅支持 v2 的 live.py 假切）`)
  }
  if (!runtime.refreshCmdOverride && !runtime.refreshPyExists) {
    reasons.push(`全市场 live 数据刷新脚本缺失（task-48）：${runtime.refreshPy}`)
  }
  if (!runtime.seed.ok) {
    reasons.push(`全市场种子数据不完整（${runtime.seedDataDir} 缺少 ${runtime.seed.missing.join(' / ')}）`)
  }
  return {
    ok: reasons.length === 0,
    reasons,
    v3LivePy: runtime.v3LivePy,
    v3LivePyExists: runtime.v3LivePyExists,
    refreshPy: runtime.refreshPy,
    refreshPyExists: runtime.refreshPyExists,
    refreshCmd: runtime.refreshCmd,
    liveDataDir: runtime.liveDataDir,
    seedReady: runtime.seed.ok,
  }
}

/**
 * Build the D-01 macro-contract deploy record for a full-market model.
 * live.py's first tick rewrites deploy.json with its own build_deploy (same
 * version/symbols/threshold); this pre-write lets the provider see the covered
 * universe immediately and records the activation provenance.
 */
export function buildFullmarketDeploy({ entry, runtime, target = 'paper', days = 7, now = Date.now() } = {}) {
  const iso = new Date(now).toISOString()
  const v3 = isV3Entry(entry)
  const contract = entry.featureContract ?? null
  const evidenceManifestHash = contract?.evidenceManifestHash ?? entry.evidenceInfo?.manifestHash ?? null
  return {
    active: true,
    version: entry.version,
    modelVersion: entry.version,
    modelPath: entry.ckptPath,
    ckptPath: entry.ckptPath,
    modelFamily: 'fullmarket',
    modelKind: v3 ? 'fullmarket_v3' : (entry.modelKind ?? 'fullmarket'),
    family: 'ys-macro',
    featureSet: v3 ? 'market+evidence' : (entry.featureSet ?? entry.featureContract?.featureSet ?? 'market'),
    featureContract: entry.featureContract ?? null,
    contractHash: entry.featureContract?.hash ?? entry.contractHash ?? null,
    evidenceManifestHash: v3 ? evidenceManifestHash : undefined,
    evidenceDim: v3 ? (contract?.evidenceDim ?? null) : undefined,
    evidenceMode: v3 ? 'zero-mask' : undefined,
    architecture: entry.architecture ?? null,
    paramCount: entry.paramCount ?? null,
    threshold: entry.threshold,
    thresholdTier: '20',
    profiles: Array.isArray(entry.profiles) && entry.profiles.length ? [...entry.profiles] : ['4h', '8h', '12h', '24h'],
    profileKeys: Array.isArray(entry.profileKeys) ? [...entry.profileKeys] : undefined,
    symbols: [...entry.symbols],
    universe: [...entry.symbols],
    symbolsCount: entry.symbols.length,
    universeHash: entry.universeHash ?? null,
    initialCapital: Number.isFinite(Number(entry.initialCapital)) ? Number(entry.initialCapital) : 100000,
    startedAt: iso,
    updatedAt: iso,
    source: 'model-activation',
    days,
    target,
    liveLoop: v3 ? 'fullmarket_v3' : 'fullmarket',
    loopKind: v3 ? 'fullmarket_v3' : 'fullmarket',
    liveScript: v3 ? runtime.v3LivePy : runtime.livePy,
    dataDir: runtime.liveDataDir,
    refreshCmd: runtime.refreshCmd,
    lastDeployAt: iso,
    lastDeployBy: 'model-activation',
    note: 'YUANSHI-All full-market unified model; deploy.symbols covers all trained OKX perps. D-01 engine=macro consumes live/forecasts.',
  }
}
