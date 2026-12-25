/**
 * Read-only model catalog for D-01 "模型与接入" (task-47).
 *
 * Aggregates three sources without ever mutating training / deploy state:
 *   1) old macro models: <state>/yuanxi/macro/models/*.json sidecars + *.pt ckpts
 *   2) isolated full-market research artifacts:
 *        <fullmarket-state>/research/*report*.json + *_ckpt.pt
 *        (v2 `fullmarket`, v3 with featureContract=all; smoke runs are listed
 *         but flagged and never activatable)
 *   3) models imported into the controlled store (state/yuanxi/model-registry)
 * plus:
 *   - training jobs: macro control plane run/progress + registered external jobs
 *   - current active / previous / deploy / session / loop / trading gate
 *   - per-target (paper|live) activatability and explicit unavailable reasons
 *
 * Training NEVER auto-activates or edits deploy; this module only reads.
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  isPidAlive,
  isSafeVersion,
  isoOf,
  listFiles,
  readHiddenMap,
  readJsonSafe,
  readLineageMap,
  sha256FileCached,
  sha256Text,
  statePaths,
} from './util.mjs'
import {
  controlModeOf,
  liveTradingReadiness,
} from './contracts.mjs'
import {
  fullmarketCapabilities,
  fullmarketRuntime,
  isV3Entry,
  v3Capabilities,
} from './fullmarket.mjs'
import { macroLiveScript, readDeployRaw, readLoopState } from './loops.mjs'
import { buildModelDescription } from './description.mjs'

const TF_ORDER = ['3m', '5m', '15m', '1h', '4h', '8h', '12h', '24h']
const LEGACY_MACRO_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT']
const FULLMARKET_EXPECTED_SYMBOLS = 172
const KNOWN_FEATURE_CONTRACTS = new Set(['market', 'all', 'full', 'base', 'full-no-cn', 'full_no_cn'])

export const CATALOG_LIMITATIONS = Object.freeze([
  '训练中的模型不会自动激活、不会改 deploy 或交易模式；只有你在模型列表里点「用于实盘 / 用于模拟盘」并确认后才会切换。',
  '全市场模型依赖 live.py + refresh.py + 种子数据 + checkpoint；缺任一项时 canActivate=false 并给出原因，接口不会假切。',
  'v3 全证据模型（featureContract=all）由 fullmarket/live_v3.py 支持（434 维 + evidence 实时/zero-mask，需契约与 live_v3 就绪）；1.0.66 起 v3_all 等可切（先用于模拟盘）。v3 当前无稳定 edge（65% 未达、无 run 净收益超过 alwaysDown），不建议重仓实盘。',
  'service-dev / 研究训练不在 D-01 作业系统里：训练中状态可用 POST /d01/api/yuanxi/models/register 手动登记，训练产物用 POST /d01/api/yuanxi/models/import 导入。',
  '实盘切换只检查 D-01 自己记录的持仓（state/paper.json 的 positions）；你在交易所手动开的仓位不在检查范围内。',
])

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

export function normalizeSymbols(raw) {
  const list = Array.isArray(raw) ? raw : []
  const out = []
  const seen = new Set()
  for (const item of list) {
    let key = typeof item === 'string' ? item : (item?.key ?? item?.symbol ?? '')
    key = String(key ?? '').trim().toUpperCase()
    if (!key) continue
    if (!key.endsWith('USDT')) key = `${key}USDT`
    // OKX includes short 1-char bases such as OUSDT; allow 1..32 base chars.
    if (!/^[A-Z0-9]{1,32}USDT$/.test(key)) continue
    if (seen.has(key)) continue
    seen.add(key)
    out.push(key)
  }
  return out
}

function profileKeyOf(value) {
  const text = String(value ?? '').trim()
  if (!text) return null
  if (text.includes('|')) {
    const [tf, h] = text.split('|')
    return TF_ORDER.includes(tf) ? `${tf}|${h || 1}` : null
  }
  return TF_ORDER.includes(text) ? `${text}|1` : null
}

export function profileKeysOf(raw) {
  const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.keys(raw) : [])
  const keys = list.map(profileKeyOf).filter(Boolean)
  const unique = [...new Set(keys)]
  return unique.length ? unique : ['4h|1', '8h|1', '12h|1', '24h|1']
}

export function profilesOf(raw) {
  return [...new Set(profileKeysOf(raw).map(key => key.split('|')[0]))]
}

export function normalizeThreshold(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0 || n > 0.5) return null
  return Math.round(n * 1e8) / 1e8
}

function uniqueStrings(list) {
  return [...new Set((list ?? []).map(item => String(item ?? '').trim()).filter(Boolean))]
}

function finiteOrNull(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** Read the collector universe.json (symbols is a list of objects) as keys. */
function universeKeysFromFile(file) {
  const parsed = readJsonSafe(file, null).value
  const raw = parsed?.symbols ?? parsed?.universe ?? null
  if (!Array.isArray(raw)) return []
  return normalizeSymbols(raw)
}

// ---------------------------------------------------------------------------
// Feature contract
// ---------------------------------------------------------------------------

const CONTRACT_HASH_CACHE = new Map()

function derivedContractHash(report) {
  const f = report?.features
  if (!f) return null
  const payload = {
    featureSet: report?.featureSet ?? null,
    contract: report?.featureContract ?? null,
    inputFeatureDim: f.inputFeatureDim ?? null,
    assetFeatures: f.assetFeatures ?? null,
    marketFeatures: f.marketFeatures ?? null,
    evidenceFeatures: f.evidenceFeatures ?? null,
  }
  const text = JSON.stringify(payload)
  const key = sha256Text(text)
  if (CONTRACT_HASH_CACHE.size > 200) CONTRACT_HASH_CACHE.clear()
  CONTRACT_HASH_CACHE.set(key, key.slice(0, 32))
  return CONTRACT_HASH_CACHE.get(key)
}

/**
 * Normalised feature contract. Macro sidecars use featureSet full/base/...;
 * fullmarket v2 reports have featureSet=market and no hash (we derive a stable
 * digest from the feature name lists); v3 reports carry featureContract=all +
 * contractHash + evidenceFeatureDim.
 */
export function featureContractFor({ family, featureSet, featureContract, contractVersion, contractHash, features, report, sidecar, inputDim } = {}) {
  const set = String(featureSet ?? report?.featureSet ?? sidecar?.featureSet ?? '').trim() || null
  const declared = String(featureContract ?? report?.featureContract ?? '').trim() || null
  let name = declared || set || (family === 'macro' ? 'base' : 'market')
  let hash = contractHash ?? report?.contractHash ?? null
  let hashSource = hash ? 'report' : null
  if (!hash && report) {
    hash = derivedContractHash(report)
    hashSource = hash ? 'derived' : null
  }
  const f = features ?? report?.features ?? null
  const evidenceDim = finiteOrNull(f?.evidenceFeatureDim)
  const featureGroups = f?.featureGroups ?? report?.data?.featureGroups ?? null
  const dim = finiteOrNull(inputDim ?? f?.inputFeatureDim ?? report?.data?.inputFeatureDim ?? sidecar?.inputDim)
  const evidenceManifestHash = report
    ? (report.evidenceManifestHash ?? report?.data?.evidenceManifestHash ?? report?.contract?.evidenceManifestHash ?? report?.evidence?.manifestHash ?? null)
    : null
  const attention = report
    ? (report.crossAssetAttention === true || report?.attention?.implemented === true
      ? true
      : ((report.crossAssetAttention === false || report?.attention?.implemented === false) ? false : null))
    : null
  return {
    schemaVersion: 'd01.model.feature-contract.v1',
    name: KNOWN_FEATURE_CONTRACTS.has(name) ? name : String(name),
    declared: Boolean(declared),
    known: KNOWN_FEATURE_CONTRACTS.has(name),
    featureSet: set,
    hash,
    hashSource,
    version: contractVersion ?? report?.contractVersion ?? null,
    inputDim: dim,
    evidenceDim,
    evidenceManifestHash,
    evidenceAvailable: report?.evidence?.available ?? report?.data?.evidenceAvailable ?? null,
    attention,
    attentionType: report?.attention?.type ?? null,
    featureGroups,
    allEvidence: name === 'all' && (evidenceDim ?? 0) > 0,
  }
}

// ---------------------------------------------------------------------------
// Macro models
// ---------------------------------------------------------------------------

function metricSummaryFromMacro(raw) {
  if (!raw || typeof raw !== 'object') return { test: null, val: null, raw: null }
  const test = {
    accuracy: finiteOrNull(raw.overall_acc),
    netMean: finiteOrNull(raw.overall_net_mean),
    highConfAccuracy: finiteOrNull(raw.high_conf_acc),
    highConfCoverage: finiteOrNull(raw.high_conf_coverage),
    highConfNetMean: finiteOrNull(raw.high_conf_net_mean),
    tier10Accuracy: finiteOrNull(raw.tier10_acc),
    tier10Coverage: finiteOrNull(raw.tier10_coverage),
    tier20Accuracy: finiteOrNull(raw.tier20_acc),
    tier20Coverage: finiteOrNull(raw.tier20_coverage),
    samples: finiteOrNull(raw.samples ?? raw.overall_samples ?? raw.holdout_samples ?? raw.test_samples),
    evaluation: raw.evaluation ?? null,
  }
  return { test, val: null, raw }
}

function macroReportThreshold(report) {
  return normalizeThreshold(report?.confidence?.tiers?.['20']?.threshold ?? report?.confidence?.threshold ?? null)
}

/** Scan `state/yuanxi/macro/models`: sidecars + checkpoints, deploy-aware. */
export function scanMacroEntries({ stateRoot, deploy = null, report = null, previousVersion = null } = {}) {
  const paths = statePaths(stateRoot)
  const modelsDir = paths.modelsDir
  const ptPaths = listFiles(modelsDir, name => name.endsWith('.pt'))
  const files = ptPaths.map(file => basename(file))
  const sidecarPaths = listFiles(modelsDir, name => name.endsWith('.json'))
  const reportVersion = report?.version ? String(report.version) : null

  const resolveCkpt = version => {
    if (files.includes(`${version}.pt`)) return join(modelsDir, `${version}.pt`)
    if (version.startsWith('ys-macro-ft-')) {
      const ft = `ft-${version.slice('ys-macro-ft-'.length)}.pt`
      if (files.includes(ft)) return join(modelsDir, ft)
    }
    if (reportVersion === version && files.includes('model.pt')) return join(modelsDir, 'model.pt')
    if (deploy?.version === version && typeof deploy.modelPath === 'string' && deploy.modelPath.trim()) {
      const direct = join(paths.macroDir, deploy.modelPath.trim())
      if (existsSync(direct)) return direct
      const byName = join(modelsDir, basename(deploy.modelPath.trim()))
      if (existsSync(byName)) return byName
    }
    return null
  }

  const found = new Map()
  for (const file of sidecarPaths) {
    const parsed = readJsonSafe(file, null).value
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const base = basename(file, '.json')
    const version = String(parsed.version || base).trim()
    if (!version) continue
    found.set(version, { sidecar: parsed, sidecarPath: file, ckptPath: resolveCkpt(version) })
  }
  for (const full of ptPaths) {
    const name = basename(full)
    if (name === 'best.pt' || name === 'last.pt') continue
    let version = null
    if (name === 'model.pt') {
      if (reportVersion) version = reportVersion
    } else if (/^ys-macro-.+\.pt$/.test(name)) {
      version = name.replace(/\.pt$/, '')
    } else if (/^ft-.+\.pt$/.test(name)) {
      version = `ys-macro-${name.replace(/\.pt$/, '')}`
    }
    if (!version || found.has(version)) continue
    found.set(version, { sidecar: null, sidecarPath: null, ckptPath: full })
  }

  const entries = []
  for (const [version, item] of found) {
    const sidecar = item.sidecar ?? (reportVersion === version ? report : null)
    const ckptPath = item.ckptPath
    const ckptBytes = ckptPath ? statSize(ckptPath) : null
    const ckptReadable = Boolean(ckptPath && existsSync(ckptPath) && Number(ckptBytes) > 1024)
    const threshold = normalizeThreshold(
      sidecar?.threshold
      ?? (deploy?.version === version ? deploy?.threshold : null)
      ?? (reportVersion === version ? macroReportThreshold(report) : null),
    )
    const profileRaw = sidecar?.profiles ?? (deploy?.version === version ? deploy?.profiles : null) ?? (reportVersion === version ? report?.data?.profiles : null)
    const profileKeys = profileKeysOf(profileRaw)
    const symbolRaw = sidecar?.symbols
      ?? (deploy?.version === version ? (deploy?.symbols ?? deploy?.universe) : null)
      ?? (reportVersion === version ? report?.data?.symbols : null)
    let symbols = normalizeSymbols(symbolRaw)
    if (!symbols.length) symbols = [...LEGACY_MACRO_SYMBOLS]
    const featureSet = sidecar?.featureSet ?? sidecar?.feature_set ?? (reportVersion === version ? report?.featureSet : null) ?? null
    const contract = featureContractFor({ family: 'macro', featureSet, sidecar, report: reportVersion === version ? report : null, inputDim: sidecar?.inputDim ?? sidecar?.input_dim ?? null })
    const active = deploy?.active === true && String(deploy?.version ?? '') === version
    const previous = !active && previousVersion !== null && version === previousVersion
    const state = ckptReadable ? (active || previous ? 'ready' : 'archived') : 'failed'
    entries.push({
      id: `macro:${version}`,
      version,
      family: 'macro',
      familyLabel: 'macro',
      modelFamily: 'macro',
      modelKind: 'macro',
      label: sidecar?.label || (active ? `元始宏观模型 · ${version}` : version),
      model: 'macro',
      ckptPath: ckptPath ?? null,
      ckptExists: Boolean(ckptPath && existsSync(ckptPath)),
      ckptReadable,
      ckptBytes: ckptBytes ?? null,
      sidecarPath: item.sidecarPath ?? null,
      reportPath: reportVersion === version ? paths.report : null,
      source: {
        kind: item.sidecarPath || item.sidecar ? 'macro-sidecar' : 'macro-checkpoint',
        isolated: true,
        dir: modelsDir,
        path: item.sidecarPath ?? ckptPath,
        ckptPath: ckptPath ?? null,
        sha256: ckptPath ? sha256FileCached(ckptPath) : null,
      },
      state,
      ready: ckptReadable,
      error: ckptReadable ? null : `checkpoint 不存在或不可读：${ckptPath ?? '（未找到 .pt）'}`,
      active,
      previous,
      symbols,
      symbolsCount: symbols.length,
      threshold,
      thresholdTier: sidecar?.thresholdTier ?? sidecar?.threshold_tier ?? '20',
      profiles: profilesOf(profileKeys),
      profileKeys,
      featureSet,
      featureContract: contract,
      architecture: 'MacroCNN (legacy ys-macro)',
      paramCount: finiteOrNull(sidecar?.paramCount ?? sidecar?.param_count ?? (reportVersion === version ? report?.paramCount : null)),
      inputDim: finiteOrNull(sidecar?.inputDim ?? sidecar?.input_dim ?? contract.inputDim),
      universeHash: null,
      parent: sidecar?.parent ?? null,
      createdAt: sidecar?.createdAt ?? sidecar?.created_at ?? (reportVersion === version ? report?.createdAt : null) ?? null,
      metrics: metricSummaryFromMacro(sidecar?.metrics ?? (reportVersion === version ? report?.metrics : null)),
      smoke: false,
      evidenceInfo: null,
      training: null,
      attention: null,
      targets: null,
      limitations: [],
      notes: ['旧 macro 模型：D-01 engine=macro 读取 live/forecasts；覆盖标的由 deploy.symbols 或旧 4 币回退决定'],
      deployment: { state: active ? 'active' : previous ? 'previous' : 'standby' },
      imported: false,
    })
  }
  return entries
}

function statSize(file) {
  try { return statSync(file).size } catch { return null }
}

// ---------------------------------------------------------------------------
// Full-market models (isolated research artifacts)
// ---------------------------------------------------------------------------

function resolveFullmarketCkpt(report, reportFile, researchDir) {
  const declared = report?.checkpoints?.ckpt
  if (declared && existsSync(declared)) return String(declared)
  if (declared) {
    const beside = join(researchDir, basename(String(declared)))
    if (existsSync(beside)) return beside
  }
  const stem = basename(reportFile).replace(/_report\.json$/i, '').replace(/\.json$/i, '')
  const candidates = [
    join(researchDir, `${stem}_ckpt.pt`),
    join(researchDir, `${stem}.pt`),
  ]
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  return null
}

function fullmarketSymbols(report, runtime) {
  const byAsset = report?.byAsset?.assets
  let symbols = Array.isArray(byAsset) ? normalizeSymbols(byAsset) : []
  if (!symbols.length) symbols = normalizeSymbols(report?.symbols ?? report?.universe ?? [])
  if (!symbols.length) {
    for (const dir of [runtime.liveDataDir, runtime.seedDataDir]) {
      symbols = universeKeysFromFile(join(dir, 'universe.json'))
      if (symbols.length) break
    }
  }
  return symbols
}

/** Scan `<fullmarket-state>/research/*report*.json` + ckpt. Read-only. */
export function scanFullmarketEntries({ runtime, deploy = null, previousVersion = null } = {}) {
  const researchDir = runtime.researchDir
  const files = listFiles(researchDir, name => /\.json$/i.test(name) && /report/i.test(name) && !/^refresh_/i.test(name))
  const entries = []
  for (const file of files) {
    const report = readJsonSafe(file, null).value
    if (!report || typeof report !== 'object' || Array.isArray(report)) continue
    const version = String(report.version ?? '').trim()
    if (!version || !isSafeVersion(version)) continue
    if (report.ok === false) {
      // A failed / aborted run still shows as failed, never ready.
      entries.push({
        id: `fullmarket:${version}`,
        version, family: 'fullmarket', familyLabel: 'fullmarket', modelFamily: 'fullmarket', modelKind: String(report.model ?? 'fullmarket'),
        label: `全市场模型（训练未完成）· ${version}`,
        model: report.model ?? 'fullmarket', ckptPath: null, ckptExists: false, ckptReadable: false, ckptBytes: null,
        sidecarPath: null, reportPath: file,
        source: { kind: 'fullmarket-research', isolated: true, dir: researchDir, path: file, ckptPath: null, sha256: null },
        state: 'failed', ready: false, error: '训练报告 ok=false', active: false, previous: false,
        symbols: [], symbolsCount: 0, threshold: normalizeThreshold(report?.confidence?.threshold), thresholdTier: '20',
        profiles: ['4h', '8h', '12h', '24h'], profileKeys: ['4h|1', '8h|1', '12h|1', '24h|1'],
        featureSet: report.featureSet ?? null, featureContract: featureContractFor({ family: 'fullmarket', report }), architecture: report.architecture ?? null, paramCount: null, inputDim: null,
        universeHash: report.universeHash ?? null, parent: null, createdAt: report.createdAt ?? null,
        metrics: { test: null, val: null, raw: null }, smoke: true, targets: null, limitations: [], notes: [],
        deployment: { state: 'standby' }, imported: false,
      })
      continue
    }
    const ckptPath = resolveFullmarketCkpt(report, file, researchDir)
    const stat = ckptPath ? statSize(ckptPath) : null
    const ckptReadable = Boolean(ckptPath && Number(stat) > 1024)
    const symbols = fullmarketSymbols(report, runtime)
    const nAssets = finiteOrNull(report?.data?.nAssets) ?? symbols.length
    const isV3 = String(report.model ?? '') === 'fullmarket_v3' || String(report.featureContract ?? '').toLowerCase() === 'all'
    const smoke = /smoke/i.test(version) || /smoke/i.test(basename(file)) || (nAssets > 0 && nAssets < FULLMARKET_EXPECTED_SYMBOLS)
    const threshold = normalizeThreshold(report?.confidence?.threshold ?? report?.confidence?.tiers?.['20']?.threshold ?? report?.threshold)
    const profileRaw = Array.isArray(report?.data?.profiles) ? report.data.profiles : (report?.profiles && !Array.isArray(report.profiles) ? Object.keys(report.profiles) : report?.profiles)
    const profileKeys = profileKeysOf(profileRaw)
    const contract = featureContractFor({ family: 'fullmarket', report })
    const active = deploy?.active === true && String(deploy?.version ?? '') === version
    const previous = !active && previousVersion !== null && version === previousVersion
    const overall = report.overall ?? {}
    const conf = report.confidence ?? {}
    const val = report.val ?? {}
    const testSummary = {
      accuracy: finiteOrNull(overall.acc),
      netMean: finiteOrNull(overall.netMean),
      hitRateAfterCost: finiteOrNull(overall.hitRateAfterCost),
      samples: finiteOrNull(overall.samples),
      highConfAccuracy: finiteOrNull(conf.accuracy ?? overall.highConfAcc),
      highConfCoverage: finiteOrNull(conf.coverage ?? overall.highConfCoverage),
      highConfSamples: finiteOrNull(conf.samples),
      threeClassAcc: finiteOrNull(overall?.threeClass?.acc3),
    }
    const valSummary = {
      accuracy: finiteOrNull(val.acc),
      netMean: finiteOrNull(val.netMean),
      hitRateAfterCost: finiteOrNull(val.hitRateAfterCost),
      samples: finiteOrNull(val.samples),
      highConfAccuracy: finiteOrNull(conf.valAccuracy),
      highConfCoverage: finiteOrNull(conf.valCoverage),
    }
    const families = report.byKind && typeof report.byKind === 'object'
      ? Object.fromEntries(Object.entries(report.byKind).map(([kind, m]) => [kind, { accuracy: finiteOrNull(m?.acc), netMean: finiteOrNull(m?.netMean), samples: finiteOrNull(m?.samples), assets: finiteOrNull(m?.assets) }]))
      : null
    entries.push({
      id: `fullmarket:${version}`,
      version,
      family: 'fullmarket',
      familyLabel: isV3 ? 'fullmarket_v3' : 'fullmarket',
      modelFamily: 'fullmarket',
      modelKind: isV3 ? 'fullmarket_v3' : 'fullmarket',
      label: isV3 ? `全市场 v3 统一模型 · ${version}` : `全市场统一模型 · ${version}`,
      model: report.model ?? (isV3 ? 'fullmarket_v3' : 'fullmarket'),
      ckptPath: ckptPath ?? null,
      ckptExists: Boolean(ckptPath && existsSync(ckptPath)),
      ckptReadable,
      ckptBytes: stat ?? null,
      sidecarPath: null,
      reportPath: file,
      source: {
        kind: 'fullmarket-research',
        isolated: true,
        dir: researchDir,
        path: file,
        reportPath: file,
        ckptPath: ckptPath ?? null,
        sha256: ckptPath ? sha256FileCached(ckptPath) : null,
        origin: 'isolated-research',
      },
      state: ckptReadable ? 'ready' : 'failed',
      ready: ckptReadable,
      error: ckptReadable ? null : `checkpoint 不存在或不可读：${ckptPath ?? '（未找到 *_ckpt.pt）'}`,
      active,
      previous,
      symbols,
      symbolsCount: symbols.length,
      nAssets,
      threshold,
      thresholdTier: '20',
      profiles: profilesOf(profileKeys),
      profileKeys,
      featureSet: report.featureSet ?? null,
      featureContract: contract,
      architecture: report.architecture ?? null,
      paramCount: finiteOrNull(report.paramCount ?? report.params),
      inputDim: finiteOrNull(contract.inputDim),
      universeHash: report.universeHash ?? null,
      parent: null,
      createdAt: report.createdAt ?? null,
      metrics: { test: testSummary, val: valSummary, byKind: families, fourCryptoSubset: report.fourCryptoSubset ?? null, raw: null },
      evidenceInfo: {
        dim: finiteOrNull(contract.evidenceDim ?? report?.evidence?.dim),
        available: report?.evidence?.available ?? report?.data?.evidenceAvailable ?? null,
        manifestHash: contract.evidenceManifestHash ?? null,
        coverage: report?.evidence?.coverage ?? report?.data?.evidenceCoverage ?? null,
      },
      training: {
        dataDir: report?.data?.dataDir ?? null,
        nAssets,
        nBars1h: finiteOrNull(report?.data?.nBars1h),
        gridRange: report?.data?.gridRange ?? null,
        splits: report?.data?.splits ?? null,
      },
      attention: {
        enabled: contract.attention === true,
        type: contract.attentionType ?? null,
        note: report?.attentionNote ?? report?.attention?.not ?? null,
      },
      targets: report.targets ?? null,
      smoke,
      limitations: Array.isArray(report.limitations) ? report.limitations.slice(0, 8).map(String) : [],
  notes: [isV3 ? 'v3 全证据模型：featureContract=all；由 live_v3.py 提供 434 维推理（evidence 缺失=zero+mask，如实标注）；可切 paper，先 paper' : '全市场 v2 统一模型：172 OKX 标的；live 由 fullmarket/live.py 提供'],
      deployment: { state: active ? 'active' : previous ? 'previous' : 'standby' },
      imported: false,
    })
  }
  return entries
}

// ---------------------------------------------------------------------------
// Registry-imported models
// ---------------------------------------------------------------------------

function entryFromRegistryRecord(record, { stateRoot, registryDir, deploy, previousVersion, runtime, reportScan }) {
  const version = String(record.version ?? '').trim()
  const family = record.family === 'fullmarket' ? 'fullmarket' : 'macro'
  const ckptPath = record.ckptPath ?? null
  const stat = ckptPath ? statSize(ckptPath) : null
  const ckptReadable = Boolean(ckptPath && existsSync(ckptPath) && Number(stat) > 1024)
  const sha256 = ckptPath ? sha256FileCached(ckptPath) : null
  const shaMatches = !record.sha256 || (sha256 !== null && sha256 === record.sha256)
  const ready = ckptReadable && shaMatches
  const isV3 = record.modelKind === 'fullmarket_v3' || String(record.featureContract?.name ?? '').toLowerCase() === 'all'
  const symbols = normalizeSymbols(record.symbols)
  const profileKeys = profileKeysOf(record.profileKeys ?? record.profiles)
  const contract = record.featureContract ?? featureContractFor({ family, featureSet: record.featureSet, inputDim: record.inputDim })
  // If the same version also exists in a scan, retain its report path for reference.
  const scanned = reportScan?.find(item => item.version === version) ?? null
  const active = deploy?.active === true && String(deploy?.version ?? '') === version
  const previous = !active && previousVersion !== null && version === previousVersion
  const smoke = /smoke/i.test(version)
  return {
    id: `${family}:${version}`,
    version,
    family,
    familyLabel: family === 'fullmarket' ? (isV3 ? 'fullmarket_v3' : 'fullmarket') : 'macro',
    modelFamily: family,
    modelKind: record.modelKind ?? (family === 'fullmarket' ? (isV3 ? 'fullmarket_v3' : 'fullmarket') : 'macro'),
    label: record.label || (family === 'fullmarket' ? `全市场统一模型（已导入）· ${version}` : `元初宏观模型（已导入）· ${version}`),
    model: record.model ?? record.modelKind ?? family,
    ckptPath,
    ckptExists: Boolean(ckptPath && existsSync(ckptPath)),
    ckptReadable,
    ckptBytes: stat ?? null,
    sidecarPath: record.sidecarPath ?? null,
    reportPath: record.reportPath ?? scanned?.reportPath ?? null,
    source: {
      kind: record.sourceKind === 'register' ? 'registry-register' : (record.sourceKind === 'load' ? 'registry-load' : 'registry-import'),
      isolated: true,
      imported: true,
      origin: record.origin ?? 'reference',
      dir: registryDir,
      path: record.reportPath ?? ckptPath,
      ckptPath,
      reportPath: record.reportPath ?? null,
      sha256: sha256 ?? record.sha256 ?? null,
      expectedSha256: record.sha256 ?? null,
      shaMatches,
      originalCkptPath: record.originalCkptPath ?? null,
      originalReportPath: record.originalReportPath ?? null,
      importedAt: record.importedAt ?? null,
      sourceKindLabel: record.sourceKind ?? null,
      reportFile: scanned?.reportPath ?? null,
    },
    state: ready ? 'ready' : 'failed',
    ready,
    error: !ckptReadable
      ? `checkpoint 不存在或不可读：${ckptPath ?? '（空）'}`
      : (!shaMatches ? '导入后 checkpoint 的 sha256 与登记值不一致（文件被替换/损坏），拒绝接入' : null),
    active,
    previous,
    symbols,
    symbolsCount: symbols.length,
    nAssets: record.nAssets ?? null,
    threshold: normalizeThreshold(record.threshold),
    thresholdTier: record.thresholdTier ?? '20',
    profiles: profilesOf(profileKeys),
    profileKeys,
    featureSet: record.featureSet ?? contract?.featureSet ?? null,
    featureContract: contract,
    architecture: record.architecture ?? null,
    paramCount: finiteOrNull(record.paramCount),
    inputDim: finiteOrNull(record.inputDim ?? contract?.inputDim),
    universeHash: record.universeHash ?? null,
    parent: record.parent ?? null,
    createdAt: record.createdAt ?? scanned?.createdAt ?? null,
    metrics: record.metrics ?? scanned?.metrics ?? { test: null, val: null, raw: null },
    evidenceInfo: record.evidenceInfo ?? scanned?.evidenceInfo ?? null,
    training: record.training ?? record.trainingInfo ?? scanned?.training ?? null,
    attention: record.attention ?? record.attentionInfo ?? scanned?.attention ?? null,
    targets: scanned?.targets ?? null,
    smoke: record.smoke ?? smoke,
    limitations: scanned?.limitations ?? (Array.isArray(record.limitations) ? record.limitations : []),
    notes: ['已导入受控目录状态/yuanxi/model-registry；原始产物仍保留在隔离目录；模型不会因导入而自动激活'],
    deployment: { state: active ? 'active' : previous ? 'previous' : 'standby' },
    imported: true,
    registryRecord: { importedAt: record.importedAt ?? null, origin: record.origin ?? 'reference', sha256: record.sha256 ?? null },
  }
}

// ---------------------------------------------------------------------------
// Training jobs
// ---------------------------------------------------------------------------

function pctOf(epoch, total) {
  const e = Number(epoch)
  const t = Number(total)
  if (!Number.isFinite(e) || !Number.isFinite(t) || t <= 0) return null
  return Math.max(0, Math.min(100, Math.round((e / t) * 1000) / 10))
}

function etaOf(progress) {
  const elapsed = Number(progress?.elapsedSec)
  const epoch = Number(progress?.epoch)
  const total = Number(progress?.totalEpochs)
  if (Number.isFinite(elapsed) && Number.isFinite(epoch) && epoch > 2 && Number.isFinite(total) && total > epoch) {
    return Math.round((elapsed / epoch) * (total - epoch))
  }
  const maxHours = Number(progress?.maxHours)
  if (Number.isFinite(elapsed) && Number.isFinite(maxHours) && maxHours > 0) return Math.max(0, Math.round(maxHours * 3600 - elapsed))
  return null
}

/** Macro training job from run/progress + run/run.json pid (read-only). */
export function macroTrainingJobs(stateRoot, now = Date.now()) {
  const paths = statePaths(stateRoot)
  const progress = readJsonSafe(paths.progress, null).value
  const run = readJsonSafe(paths.run, null).value
  if (!progress && !run) return []
  const pid = Number(run?.pid)
  const running = Number.isInteger(pid) && pid > 0 && isPidAlive(pid)
  const phase = String(progress?.phase ?? '').toLowerCase()
  const failed = phase === 'error' || phase === 'failed' || Boolean(progress?.error)
  const inFlightPhase = ['training', 'starting', 'queued', 'running', 'prepare', 'fetching', 'fetch', 'data', 'train'].includes(phase)
  if (!running && !failed && !inFlightPhase) return []
  const stale = !running && inFlightPhase
  const state = running ? 'training' : 'failed'
  return [{
    id: 'macro:training',
    kind: 'macro',
    family: 'macro',
    jobKind: 'macro-training',
    label: '元始宏观训练',
    version: progress?.version ?? run?.version ?? null,
    state,
    status: running ? 'training' : (stale ? 'stale' : 'failed'),
    running,
    pid: Number.isInteger(pid) ? pid : null,
    progress: {
      epoch: finiteOrNull(progress?.epoch),
      totalEpochs: finiteOrNull(progress?.totalEpochs ?? progress?.epochs),
      percent: pctOf(progress?.epoch, progress?.totalEpochs ?? progress?.epochs),
      loss: finiteOrNull(progress?.trainLoss ?? progress?.loss),
      valAcc: finiteOrNull(progress?.valAcc),
      valHighConfAcc: finiteOrNull(progress?.valHighConfAcc),
      valHighConfCoverage: finiteOrNull(progress?.valHighConfCoverage),
      testAcc: finiteOrNull(progress?.testAcc),
      elapsedSec: finiteOrNull(progress?.elapsedSec),
      etaSec: etaOf(progress),
      maxHours: finiteOrNull(progress?.maxHours),
      phase: phase || null,
      message: progress?.message ?? null,
    },
    startedAt: progress?.startedAt ?? run?.startedAt ?? null,
    updatedAt: progress?.updatedAt ?? null,
    error: stale ? '训练进程已退出（run.json 的 pid 不再存活），本轮不能切换' : (failed ? (progress?.error ?? progress?.message ?? '训练失败') : null),
    switchable: false,
    canActivate: false,
    note: running
      ? '训练中：不会自动激活、不会改 deploy；完成后新版本出现在模型列表，需手动确认「用于实盘/用于模拟盘」'
      : '本轮训练未在运行；产物是否可用以模型列表里的 ready/failed 为准',
    source: 'D-01 macro training control plane (run/progress.json)',
  }]
}

/** Externally registered training jobs from <registry>/training/*.json. */
export function externalTrainingJobs(stateRoot) {
  const paths = statePaths(stateRoot)
  const jobs = []
  for (const file of listFiles(paths.registryTraining, name => name.endsWith('.json'))) {
    const job = readJsonSafe(file, null).value
    if (!job || typeof job !== 'object' || Array.isArray(job)) continue
    const status = String(job.status ?? job.state ?? 'training').toLowerCase()
    if (['archived', 'removed', 'deleted', 'done', 'completed', 'ready'].includes(status)) continue
    const state = ['failed', 'error'].includes(status) ? 'failed' : ['stopped', 'cancelled', 'canceled'].includes(status) ? 'stopped' : 'training'
    jobs.push({
      id: String(job.id ?? basename(file, '.json')),
      kind: 'external',
      family: job.family ?? null,
      jobKind: 'external-training',
      label: job.label ?? `外部训练 · ${job.version ?? job.id ?? ''}`,
      version: job.version ?? null,
      state,
      status,
      running: state === 'training',
      pid: finiteOrNull(job.pid),
      progress: job.progress && typeof job.progress === 'object' ? job.progress : {},
      startedAt: job.startedAt ?? job.createdAt ?? null,
      updatedAt: job.updatedAt ?? null,
      error: job.error ?? null,
      note: job.note ?? '外部/隔离训练：不会自动激活；训练产物请用「导入」登记为模型后再确认接入',
      switchable: false,
      canActivate: false,
      source: job.source ?? 'POST yuanxi/models/register',
    })
  }
  return jobs
}

/**
 * Running retrain jobs (task-53) shown in catalog.training. Completed jobs are
 * reported by GET /yuanxi/models/retrain/status and appear as new models; only
 * running (alive pid) or failed jobs are listed here.
 */
export function retrainTrainingJobs(paths, now = Date.now()) {
  const jobs = []
  let names = []
  try {
    names = readdirSync(paths.registryRetrain, { withFileTypes: true }).filter(item => item.isDirectory()).map(item => item.name).sort()
  } catch { names = [] }
  for (const name of names) {
    const job = readJsonSafe(join(paths.registryRetrain, name, 'job.json'), null).value
    if (!job || typeof job !== 'object' || Array.isArray(job)) continue
    const pid = Number(job.pid)
    const running = job.status === 'running' && Number.isInteger(pid) && pid > 0 && isPidAlive(pid)
    const state = running ? 'training' : String(job.state ?? (job.status === 'failed' ? 'failed' : 'completed'))
    if (state !== 'training' && state !== 'failed') continue
    jobs.push({
      id: String(job.id ?? name),
      kind: 'retrain',
      jobKind: 'retrain',
      family: job.family ?? null,
      label: `继续训练 · ${job.baseVersion ?? '—'} → ${job.childVersion ?? '—'}`,
      version: job.childVersion ?? null,
      baseVersion: job.baseVersion ?? null,
      childVersion: job.childVersion ?? null,
      state,
      status: state === 'training' ? 'training' : 'failed',
      running,
      pid: Number.isInteger(pid) ? pid : null,
      progress: job.progress && typeof job.progress === 'object' ? job.progress : {},
      startedAt: job.startedAt ?? null,
      updatedAt: job.updatedAt ?? null,
      error: job.error ?? null,
      trigger: job.trigger ?? 'manual',
      switchable: false,
      canActivate: false,
      note: running
        ? `训练中（隔离产物，不覆盖基座 ${job.baseVersion ?? '—'}；不会自动激活；完成后经 gate 判定，autoPromote 默认 off）`
        : '继续训练任务失败；基座与当前模型不受影响',
      source: 'POST yuanxi/models/retrain',
    })
  }
  return jobs
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

function resolvePreviousVersion(registry, deploy) {
  const last = registry?.lastActivation && typeof registry.lastActivation === 'object' ? registry.lastActivation : null
  const fromLast = last?.previousVersion ? String(last.previousVersion) : null
  const fromDeploy = deploy?.previousVersion ? String(deploy.previousVersion) : null
  return fromLast ?? fromDeploy ?? null
}

function finalizeEntry(entry, ctx) {
  const { runtime, fcaps, v3caps, liveReady, config, macroLiveExists } = ctx
  const reasonsPaper = []
  if (!entry.ready) reasonsPaper.push(entry.error || '模型尚未就绪')
  if (!isSafeVersion(entry.version)) reasonsPaper.push('版本名不合法（只允许字母数字 . _ -）')
  if (entry.threshold === null || entry.threshold === undefined) reasonsPaper.push('缺少有效的置信度阈值 threshold（需在 0..0.5）')
  if (!Array.isArray(entry.symbols) || entry.symbols.length === 0) reasonsPaper.push('模型没有可用的 symbols 覆盖列表')
  if (entry.symbols.length > 300) reasonsPaper.push(`symbols 数量 ${entry.symbols.length} 超过 config 上限 300`)

  if (entry.family === 'macro') {
    if (!macroLiveExists) reasonsPaper.push(`宏观 live 推理脚本缺失：${ctx.macroLivePy}；无法启动 loop`)
  } else {
    const isV3 = entry.modelKind === 'fullmarket_v3' || entry.featureContract?.name === 'all' || (entry.featureContract?.evidenceDim ?? 0) > 0
    if (entry.smoke) {
      reasonsPaper.push(`试跑模型（smoke）不用于接入：symbols=${entry.symbolsCount}${entry.symbolsCount < FULLMARKET_EXPECTED_SYMBOLS ? `，全市场需要 ${FULLMARKET_EXPECTED_SYMBOLS} 个标的` : ''}`)
    }
    if (isV3) {
      if (entry.modelKind !== 'fullmarket_v3') reasonsPaper.push('v3 模型缺少 model=fullmarket_v3 标记（live_v3.py 需要）')
      if (entry.featureContract?.name !== 'all') reasonsPaper.push('v3 模型应声明 featureContract=all')
      const evDim = entry.featureContract?.evidenceDim ?? 0
      if (evDim <= 0) {
        reasonsPaper.push('ALL 契约的证据特征维度为 0（evidenceFeatureDim=0），未满足全证据模型接入条件')
      } else {
        if (entry.inputDim != null && Number(entry.inputDim) < 434) reasonsPaper.push(`ALL 契约输入维度 ${entry.inputDim} 不足 434（361+73）`)
        if (!entry.featureContract?.hash) reasonsPaper.push('缺少 contractHash（ALL 契约校验失败）')
        if (!entry.featureContract?.evidenceManifestHash) reasonsPaper.push('缺少 evidenceManifestHash（evidence 契约校验失败）')
      }
      reasonsPaper.push(...v3caps.reasons)
    } else {
      if (entry.symbolsCount < FULLMARKET_EXPECTED_SYMBOLS) reasonsPaper.push(`全市场模型需要 ${FULLMARKET_EXPECTED_SYMBOLS} 个 symbols（当前 ${entry.symbolsCount}）`)
      reasonsPaper.push(...fcaps.reasons)
    }
  }
  const paperReasons = uniqueStrings(reasonsPaper)
  const liveReasons = uniqueStrings([...paperReasons, ...liveReady.reasons])
  entry.canActivate = {
    paper: { ok: paperReasons.length === 0, reasons: paperReasons },
    live: { ok: liveReasons.length === 0, reasons: liveReasons },
  }
  entry.unavailableReasons = { paper: paperReasons, live: liveReasons }
  // A single list for convenience (paper reasons first, live-only extra appended).
  entry.reasons = liveReasons
  return entry
}

function publicConfigSummary(config) {
  return {
    trading: {
      mode: config?.trading?.mode === 'live' ? 'live' : 'paper',
      liveEnabled: config?.trading?.liveEnabled === true,
      parallelPaper: config?.trading?.parallelPaper === true,
      venue: config?.trading?.venue === 'binance' ? 'binance' : 'okx',
    },
    yuanxi: {
      enabled: config?.yuanxi?.enabled === true,
      engine: config?.yuanxi?.engine ?? null,
      mode: config?.yuanxi?.mode ?? null,
      timeframe: config?.yuanxi?.timeframe ?? null,
      horizonBars: config?.yuanxi?.horizonBars ?? null,
      autoFallback: config?.yuanxi?.autoFallback ?? null,
      fallbackEngine: config?.yuanxi?.fallbackEngine ?? null,
      controlMode: controlModeOf(config),
      // null/'' stored mode = legacy primary/advisory + autoFallback arbitration.
      effectiveControlMode: controlModeOf(config) ?? 'legacy',
    },
    universeCount: Array.isArray(config?.universe) ? config.universe.length : 0,
  }
}

/**
 * Build the complete read-only catalog.
 * All inputs are injectable; when `deploy` / `session` / `loop` are omitted we
 * read them from `stateRoot` without touching config/session modules.
 */
export function buildModelCatalog({
  stateRoot,
  env = process.env,
  roots = {},
  config = {},
  deploy,
  session,
  loop,
  registry,
  now = Date.now(),
  includeHidden = false,
  q = '',
  family = null,
  sourceClass = null,
  hiddenOnly = false,
} = {}) {
  const paths = statePaths(stateRoot)
  const runtime = fullmarketRuntime(env, roots)
  const fcaps = fullmarketCapabilities(runtime)
  const v3caps = v3Capabilities(runtime)
  const macroLivePy = macroLiveScript(env, roots)
  const macroLiveExists = existsSync(macroLivePy)
  const liveReady = liveTradingReadiness(config, env)

  const deployRaw = deploy !== undefined ? deploy : readDeployRaw(stateRoot)
  const sessionRaw = session !== undefined
    ? session
    : (readJsonSafe(paths.session, null).value ?? { status: 'idle', desired: 'stopped', runId: null, goals: null, startedAt: null, stopReason: null })
  const loopRaw = loop !== undefined ? loop : readLoopState(stateRoot)
  const registryRaw = registry !== undefined
    ? registry
    : (readJsonSafe(paths.registryFile, null).value ?? { schemaVersion: 1, models: {}, lastActivation: null })
  const previousVersion = resolvePreviousVersion(registryRaw, deployRaw)
  const activeVersion = deployRaw?.active === true && deployRaw?.version ? String(deployRaw.version) : null

  const macroReport = readJsonSafe(paths.report, null).value
  const macroEntries = scanMacroEntries({ stateRoot, deploy: deployRaw, report: macroReport, previousVersion })
  const fullmarketEntries = scanFullmarketEntries({ runtime, deploy: deployRaw, previousVersion })

  const byVersion = new Map()
  for (const entry of macroEntries) byVersion.set(entry.version, entry)
  for (const entry of fullmarketEntries) {
    // v3 / fullmarket scan wins over a same-version macro entry only if it is
    // actually a fullmarket report; versions are globally unique in practice.
    if (!byVersion.has(entry.version) || entry.family === 'fullmarket') byVersion.set(entry.version, entry)
  }
  // Controlled-store imports override scan entries for the same version so the
  // sha256 / copied origin / archive state is authoritative.
  const registryModels = registryRaw?.models && typeof registryRaw.models === 'object' ? registryRaw.models : {}
  for (const record of Object.values(registryModels)) {
    if (!record || typeof record !== 'object' || !record.version) continue
    const entry = entryFromRegistryRecord(record, {
      stateRoot,
      registryDir: paths.registryImports,
      deploy: deployRaw,
      previousVersion,
      runtime,
      reportScan: fullmarketEntries,
    })
    byVersion.set(entry.version, entry)
  }

  const hiddenMap = readHiddenMap(stateRoot)
  const lineageMap = readLineageMap(stateRoot)
  const ctx = { runtime, fcaps, v3caps, liveReady, config, macroLiveExists, macroLivePy }
  const allModels = [...byVersion.values()].map(entry => {
    finalizeEntry(entry, ctx)
    // task-53 lifecycle: soft-hide (does not delete artifacts) + retrain lineage.
    const hid = hiddenMap[entry.version] ?? null
    entry.hidden = Boolean(hid)
    entry.removed = entry.hidden
    entry.hiddenAt = hid?.hiddenAt ?? null
    entry.hiddenReason = hid?.hiddenReason ?? null
    entry.loaded = !entry.hidden
    const lin = lineageMap[entry.version] ?? null
    if (lin) {
      entry.lineage = { ...lin }
      entry.parent = entry.parent ?? lin.baseVersion ?? lin.parent ?? null
      entry.gate = lin.gate ?? entry.gate ?? null
      entry.autoPromoted = Boolean(lin.promotedAt)
    }
    entry.external = entry.imported === true
    entry.standalone = entry.imported === true && entry.source?.origin === 'reference'
    entry.sourceClass = entry.hidden ? 'hidden' : entry.active ? 'active' : entry.standalone ? 'standalone' : entry.external ? 'external' : 'loaded'
    entry.description = buildModelDescription(entry)
    return entry
  })
  const rank = entry => (entry.hidden ? 5 : entry.active ? 0 : entry.previous ? 1 : entry.state === 'ready' ? 2 : entry.state === 'archived' ? 3 : 4)
  allModels.sort((a, b) => rank(a) - rank(b) || String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')) || a.version.localeCompare(b.version))

  // ---- search / filters (task-53) ------------------------------------------
  const tokens = String(q ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  const familyFilter = family ? String(family).trim().toLowerCase() : null
  const classFilter = sourceClass ? String(sourceClass).trim().toLowerCase() : null
  const wantHidden = includeHidden === true || hiddenOnly === true || classFilter === 'hidden'
  const haystackOf = entry => [
    entry.version, entry.label, entry.family, entry.familyLabel, entry.modelKind, entry.featureSet,
    entry.featureContract?.name, entry.parent, entry.architecture, entry.source?.kind, entry.source?.dir,
    entry.source?.reportPath, entry.description?.summary, entry.description?.summaryEn,
    (entry.description?.tags ?? []).join(' '),
  ].filter(Boolean).join(' ').toLowerCase()
  const matchesFamily = entry => {
    if (!familyFilter) return true
    if (familyFilter === 'fullmarket') return entry.family === 'fullmarket'
    if (familyFilter === 'fullmarket_v3' || familyFilter === 'v3') return entry.modelKind === 'fullmarket_v3'
    return entry.family === familyFilter
  }
  const models = allModels.filter(entry => {
    if (!wantHidden && entry.hidden) return false
    if (hiddenOnly && !entry.hidden) return false
    if (!matchesFamily(entry)) return false
    if (classFilter && entry.sourceClass !== classFilter) return false
    if (tokens.length) {
      const hay = haystackOf(entry)
      if (!tokens.every(token => hay.includes(token))) return false
    }
    return true
  })
  const counts = {
    total: allModels.length,
    visible: allModels.filter(entry => !entry.hidden).length,
    hidden: allModels.filter(entry => entry.hidden).length,
    training: 0,
    active: allModels.filter(entry => entry.active).length,
    external: allModels.filter(entry => entry.external).length,
    standalone: allModels.filter(entry => entry.standalone).length,
    loaded: allModels.filter(entry => !entry.hidden).length,
  }

  const training = [...macroTrainingJobs(stateRoot, now), ...externalTrainingJobs(stateRoot), ...retrainTrainingJobs(paths, now)]
  counts.training = training.length
  training.sort((a, b) => (a.state === 'training' ? 0 : 1) - (b.state === 'training' ? 0 : 1))

  const activeEntry = allModels.find(entry => entry.active) ?? null
  const previousEntry = previousVersion ? allModels.find(entry => entry.version === previousVersion) ?? null : null
  // Tracked positions from the paper book (D-01 records both paper and live
  // positions there). Used only for the confirmation UI / summary; activation
  // re-reads positions through its injected deps before flattening.
  const paperBook = readJsonSafe(paths.paper, null).value
  const trackedPositions = paperBook?.positions && typeof paperBook.positions === 'object' && !Array.isArray(paperBook.positions)
    ? Object.keys(paperBook.positions)
    : []
  const current = {
    version: activeVersion ?? (activeEntry?.version ?? null),
    active: activeVersion ?? null,
    previous: previousVersion && previousVersion !== activeVersion ? previousVersion : null,
    activeModel: activeEntry ? {
      version: activeEntry.version, family: activeEntry.family, label: activeEntry.label,
      featureSet: activeEntry.featureSet, featureContract: activeEntry.featureContract, threshold: activeEntry.threshold,
      profiles: activeEntry.profiles, symbolsCount: activeEntry.symbolsCount, state: activeEntry.state,
      source: activeEntry.source?.kind ?? null, imported: Boolean(activeEntry.imported),
    } : null,
    previousModel: previousEntry ? { version: previousEntry.version, family: previousEntry.family, label: previousEntry.label, state: previousEntry.state } : null,
    deploy: deployRaw ? {
      exists: true,
      active: deployRaw.active === true,
      version: deployRaw.version ?? null,
      modelFamily: deployRaw.modelFamily ?? null,
      modelKind: deployRaw.modelKind ?? null,
      featureSet: deployRaw.featureSet ?? null,
      threshold: normalizeThreshold(deployRaw.threshold),
      profiles: profilesOf(deployRaw.profiles),
      symbolsCount: normalizeSymbols(deployRaw.symbols ?? deployRaw.universe ?? []).length,
      updatedAt: deployRaw.updatedAt ?? deployRaw.lastDeployAt ?? null,
      liveLoop: deployRaw.liveLoop ?? null,
    } : { exists: false, active: false, version: null },
    positions: { count: trackedPositions.length, keys: trackedPositions },
    session: {
      status: String(sessionRaw?.status ?? 'idle'),
      desired: String(sessionRaw?.desired ?? (sessionRaw?.status === 'running' ? 'running' : 'stopped')),
      runId: sessionRaw?.runId ?? null,
      goals: sessionRaw?.goals ?? null,
      startedAt: sessionRaw?.startedAt ?? null,
      stoppedAt: sessionRaw?.stoppedAt ?? null,
      stopReason: sessionRaw?.stopReason ?? null,
      trades: finiteOrNull(sessionRaw?.trades),
      opens: finiteOrNull(sessionRaw?.opens),
    },
    loop: {
      alive: loopRaw?.alive === true,
      pid: loopRaw?.pid ?? null,
      kind: loopRaw?.kind ?? null,
      modelVersion: loopRaw?.modelVersion ?? null,
      target: loopRaw?.target ?? null,
      startedAt: loopRaw?.startedAt ?? null,
      endsAt: loopRaw?.endsAt ?? null,
      ticks: finiteOrNull(loopRaw?.ticks) ?? 0,
      lastTickAt: loopRaw?.lastTickAt ?? null,
      nextTickAt: loopRaw?.nextTickAt ?? null,
      lastError: loopRaw?.lastError ?? null,
    },
    trading: {
      mode: config?.trading?.mode === 'live' ? 'live' : 'paper',
      liveEnabled: config?.trading?.liveEnabled === true,
      parallelPaper: config?.trading?.parallelPaper === true,
      venue: liveReady.venue,
      liveReady: liveReady.ok,
      armed: liveReady.armed,
      keysReady: liveReady.keysReady,
      simulated: liveReady.simulated,
      reasons: liveReady.reasons,
    },
    engine: config?.yuanxi?.engine ?? null,
    controlMode: controlModeOf(config),
    controlModeExplicit: controlModeOf(config),
    effectiveControlMode: controlModeOf(config) ?? 'legacy',
    universeCount: Array.isArray(config?.universe) ? config.universe.length : 0,
    config: publicConfigSummary(config),
  }

  return {
    ok: true,
    catalogVersion: 1,
    generatedAt: isoOf(now),
    active: activeVersion,
    previous: previousVersion && previousVersion !== activeVersion ? previousVersion : null,
    current,
    models,
    catalog: models,
    counts,
    query: {
      q: String(q ?? ''), includeHidden: wantHidden, hiddenOnly: hiddenOnly === true,
      family: familyFilter, sourceClass: classFilter,
      matched: models.length, total: allModels.length,
    },
    training,
    registry: {
      dir: paths.registryDir,
      importsDir: paths.registryImports,
      trainingDir: paths.registryTraining,
      retrainDir: paths.registryRetrain,
      hiddenFile: paths.registryHidden,
      lineageFile: paths.registryLineage,
      importedCount: Object.keys(registryModels).length,
      hiddenCount: counts.hidden,
      lineageCount: Object.keys(lineageMap).length,
      lastActivation: registryRaw?.lastActivation ?? null,
    },
    sources: {
      macro: { modelsDir: paths.modelsDir, deploy: paths.deploy, report: paths.report },
      fullmarket: {
        stateDir: runtime.stateDir, researchDir: runtime.researchDir, seedDataDir: runtime.seedDataDir,
        liveDataDir: runtime.liveDataDir, livePy: runtime.livePy, refreshPy: runtime.refreshPy,
      },
      registry: paths.registryDir,
      classes: {
        active: allModels.filter(entry => entry.active).map(entry => entry.version),
        loaded: allModels.filter(entry => !entry.hidden).map(entry => entry.version),
        hidden: allModels.filter(entry => entry.hidden).map(entry => entry.version),
        removed: allModels.filter(entry => entry.hidden).map(entry => entry.version),
        external: allModels.filter(entry => entry.external).map(entry => entry.version),
        standalone: allModels.filter(entry => entry.standalone).map(entry => entry.version),
      },
    },
    capabilities: {
      macro: { ok: macroLiveExists, livePy: macroLivePy, livePyExists: macroLiveExists },
      fullmarket: fcaps,
      v3: v3caps,
      targets: {
        paper: { ok: true, reasons: [], note: '模拟盘不需要交易所密钥' },
        live: { ok: liveReady.ok, reasons: liveReady.reasons, liveEnabled: liveReady.liveEnabled, keysReady: liveReady.keysReady, simulated: liveReady.simulated, venue: liveReady.venue },
      },
    },
    limitations: [...CATALOG_LIMITATIONS],
  }
}
