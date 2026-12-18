/**
 * Controlled model store + audit trail (task-47).
 *
 *   <state>/yuanxi/model-registry/registry.json      imported/registered models + lastActivation
 *   <state>/yuanxi/model-registry/imports/<ver>/    copied ckpt + report/sidecar (copy mode)
 *   <state>/yuanxi/model-registry/training/<id>.json externally registered training jobs
 *   <state>/yuanxi/model-registry/audit.jsonl       every import/register/activate/rollback (begin/failed/rollback/done)
 *
 * Import validates fields, checkpoint readability, feature contract and sha256
 * (expected sha256 optional; always recorded). Copying is the default so a
 * later training run overwriting the isolated artifact cannot silently change
 * what was registered; `copy:false` stores a read-only reference instead and
 * the catalog re-checks the recorded sha256 on every read.
 *
 * Importing/registering NEVER activates a model and never touches deploy.
 */
import * as fsModule from 'node:fs'
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import {
  MAX_IMPORT_BYTES,
  appendJsonl,
  isSafeVersion,
  isoOf,
  readJsonSafe,
  sha256File,
  statePaths,
  writeJsonAtomic,
} from './util.mjs'
import {
  featureContractFor,
  normalizeSymbols,
  normalizeThreshold,
  profileKeysOf,
  profilesOf,
  scanFullmarketEntries,
  scanMacroEntries,
} from './catalog.mjs'
import { readDeployRaw } from './loops.mjs'
import { fullmarketRuntime } from './fullmarket.mjs'

const MACRO_FEATURE_SETS = new Set(['full', 'base', 'full-no-cn', 'full_no_cn'])
const FULLMARKET_MODELS = new Set(['fullmarket', 'fullmarket_v3'])

export function readRegistry(stateRoot) {
  const paths = statePaths(stateRoot)
  const parsed = readJsonSafe(paths.registryFile, null).value
  const registry = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  return {
    schemaVersion: 1,
    updatedAt: registry.updatedAt ?? null,
    models: registry.models && typeof registry.models === 'object' && !Array.isArray(registry.models) ? registry.models : {},
    lastActivation: registry.lastActivation && typeof registry.lastActivation === 'object' ? registry.lastActivation : null,
  }
}

export function writeRegistry(stateRoot, registry) {
  const paths = statePaths(stateRoot)
  const next = {
    schemaVersion: 1,
    updatedAt: isoOf(),
    models: registry?.models && typeof registry.models === 'object' ? registry.models : {},
    lastActivation: registry?.lastActivation ?? null,
  }
  writeJsonAtomic(paths.registryFile, next)
  return next
}

export function appendModelAudit(stateRoot, record) {
  const paths = statePaths(stateRoot)
  const entry = { ts: isoOf(record?.at ?? Date.now()), ...record }
  appendJsonl(paths.registryAudit, entry)
  return entry
}

export function readModelAudit(stateRoot, limit = 100) {
  const paths = statePaths(stateRoot)
  const text = (() => { try { return readFileSync(paths.registryAudit, 'utf8') } catch { return '' } })()
  const rows = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const row = JSON.parse(trimmed)
      if (row && typeof row === 'object') rows.push(row)
    } catch { /* skip torn line */ }
  }
  return rows.slice(-Math.max(1, Math.min(1000, Number(limit) || 100)))
}

/** Store the last successful activation (previous snapshot kept for rollback). */
export function saveLastActivation(stateRoot, lastActivation) {
  const registry = readRegistry(stateRoot)
  registry.lastActivation = lastActivation
  writeRegistry(stateRoot, registry)
  return lastActivation
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

function normalizePathInput(value) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw) return null
  return resolve(raw)
}

function readMetaFile(path) {
  const r = readJsonSafe(path, null)
  if (r.error) return { ok: false, code: 'bad_json', error: `${path} 不是合法 JSON：${r.error}` }
  if (!r.value || typeof r.value !== 'object' || Array.isArray(r.value)) return { ok: false, code: 'bad_json', error: `${path} 不是 JSON 对象` }
  return { ok: true, value: r.value }
}

/** Decide whether a JSON file is a fullmarket report or a macro sidecar. */
export function classifyMeta(value) {
  if (!value || typeof value !== 'object') return null
  if (value.checkpoints || value.overall || value.data?.nAssets || value.byAsset || value.featureContract || value.model) return 'report'
  if (value.paramCount !== undefined || value.inputDim !== undefined || value.featureSet !== undefined) return 'sidecar'
  return null
}

function resolveCkptForReport(report, reportPath) {
  const declared = report?.checkpoints?.ckpt
  if (declared && existsSync(declared)) return resolve(String(declared))
  if (declared) {
    const beside = join(dirname(reportPath), basename(String(declared)))
    if (existsSync(beside)) return beside
  }
  const stem = basename(reportPath).replace(/_report\.json$/i, '').replace(/\.json$/i, '')
  for (const candidate of [join(dirname(reportPath), `${stem}_ckpt.pt`), join(dirname(reportPath), `${stem}.pt`)]) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function resolveCkptForSidecar(version, sidecarPath, stateRoot) {
  const dir = dirname(sidecarPath)
  const candidates = [join(dir, `${version}.pt`)]
  if (version.startsWith('ys-macro-ft-')) candidates.push(join(dir, `ft-${version.slice('ys-macro-ft-'.length)}.pt`))
  candidates.push(join(dir, 'model.pt'))
  const deploy = readDeployRaw(stateRoot)
  if (deploy?.version === version && typeof deploy.modelPath === 'string') {
    candidates.unshift(join(statePaths(stateRoot).macroDir, deploy.modelPath))
    candidates.unshift(join(dir, basename(deploy.modelPath)))
  }
  for (const candidate of candidates) if (existsSync(candidate)) return resolve(candidate)
  return null
}

function finiteOrNull(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function fullmarketMetrics(report) {
  const overall = report?.overall ?? {}
  const conf = report?.confidence ?? {}
  const val = report?.val ?? {}
  return {
    test: {
      accuracy: finiteOrNull(overall.acc),
      netMean: finiteOrNull(overall.netMean),
      hitRateAfterCost: finiteOrNull(overall.hitRateAfterCost),
      samples: finiteOrNull(overall.samples),
      highConfAccuracy: finiteOrNull(conf.accuracy ?? overall.highConfAcc),
      highConfCoverage: finiteOrNull(conf.coverage ?? overall.highConfCoverage),
      highConfSamples: finiteOrNull(conf.samples),
      threeClassAcc: finiteOrNull(overall?.threeClass?.acc3),
    },
    val: {
      accuracy: finiteOrNull(val.acc),
      netMean: finiteOrNull(val.netMean),
      samples: finiteOrNull(val.samples),
      highConfAccuracy: finiteOrNull(conf.valAccuracy),
      highConfCoverage: finiteOrNull(conf.valCoverage),
    },
    raw: null,
  }
}

function macroMetrics(sidecar) {
  const raw = asObject(sidecar?.metrics)
  if (!raw) return { test: null, val: null, raw: null }
  return {
    test: {
      accuracy: finiteOrNull(raw.overall_acc),
      netMean: finiteOrNull(raw.overall_net_mean),
      highConfAccuracy: finiteOrNull(raw.high_conf_acc),
      highConfCoverage: finiteOrNull(raw.high_conf_coverage),
      highConfNetMean: finiteOrNull(raw.high_conf_net_mean),
      tier10Accuracy: finiteOrNull(raw.tier10_acc),
      tier10Coverage: finiteOrNull(raw.tier10_coverage),
      tier20Accuracy: finiteOrNull(raw.tier20_acc),
      tier20Coverage: finiteOrNull(raw.tier20_coverage),
    },
    val: null,
    raw,
  }
}

function baseRecord(extra) {
  return {
    schemaVersion: 1,
    ...extra,
  }
}

/**
 * Import an isolated checkpoint + report/sidecar into the controlled store.
 *
 * body: {
 *   reportPath? | sidecarPath? | ckptPath? | version?  (version alone imports a scanned artifact)
 *   version?, sha256?/ckptSha256? (expected; mismatch rejected), copy?: boolean (default true), overwrite?: boolean,
 *   label?, sourceKind?: 'import'|'register'
 * }
 */
export function importModel({ stateRoot, env = process.env, roots = {}, body = {}, now = Date.now() } = {}) {
  const at = isoOf(now)
  const paths = statePaths(stateRoot)
  const input = asObject(body) ?? {}
  const audit = (phase, extra = {}) => { try { appendModelAudit(stateRoot, { action: 'import', phase, version: input.version ?? null, at, ...extra }) } catch { /* audit must not hide the result */ } }
  const fail = (code, error, extra = {}) => {
    audit('rejected', { code, error: String(error).slice(0, 300) })
    return { ok: false, code, error, ...extra }
  }

  let reportPath = normalizePathInput(input.reportPath ?? input.report)
  let sidecarPath = normalizePathInput(input.sidecarPath ?? input.sidecar)
  let ckptPath = normalizePathInput(input.ckptPath ?? input.ckpt)
  let report = null
  let sidecar = null
  let warnings = []
  let metaSource = 'provided'

  // Convenience: import by version from the scanned isolated artifacts.
  if (!reportPath && !sidecarPath && !ckptPath && input.version) {
    const version = String(input.version).trim()
    const runtime = fullmarketRuntime(env, roots)
    const fm = scanFullmarketEntries({ runtime }).find(item => item.version === version)
    if (fm) {
      reportPath = fm.reportPath
      ckptPath = fm.ckptPath
      metaSource = 'scan-fullmarket'
    } else {
      const macro = scanMacroEntries({ stateRoot, deploy: readDeployRaw(stateRoot) }).find(item => item.version === version)
      if (macro) {
        sidecarPath = macro.sidecarPath
        ckptPath = macro.ckptPath
        metaSource = 'scan-macro'
      }
    }
    if (!reportPath && !sidecarPath && !ckptPath) {
      return fail('not_found', `没有找到版本 ${version} 的隔离产物（fullmarket research 或 macro models）；请传 reportPath/sidecarPath/ckptPath`)
    }
  }

  // A generic `path`/`sourcePath` is classified by its JSON shape.
  const genericPath = normalizePathInput(input.sourcePath ?? input.path)
  if (genericPath && !reportPath && !sidecarPath) {
    if (genericPath.toLowerCase().endsWith('.json')) {
      const read = readMetaFile(genericPath)
      if (!read.ok) return fail(read.code, read.error)
      if (classifyMeta(read.value) === 'report') reportPath = genericPath
      else if (classifyMeta(read.value) === 'sidecar') sidecarPath = genericPath
      else return fail('unknown_artifact', `无法识别 ${genericPath} 是 fullmarket report 还是 macro sidecar`)
    } else if (genericPath.toLowerCase().endsWith('.pt')) {
      ckptPath = genericPath
    }
  }

  if (reportPath) {
    if (!existsSync(reportPath)) return fail('report_missing', `report 不存在：${reportPath}`)
    const read = readMetaFile(reportPath)
    if (!read.ok) return fail(read.code, read.error)
    report = read.value
  }
  if (sidecarPath) {
    if (!existsSync(sidecarPath)) return fail('sidecar_missing', `sidecar 不存在：${sidecarPath}`)
    const read = readMetaFile(sidecarPath)
    if (!read.ok) return fail(read.code, read.error)
    sidecar = read.value
  }
  if (report && !sidecar && classifyMeta(report) === 'sidecar') { sidecar = report; report = null; reportPath = null; sidecarPath = sidecarPath ?? reportPath }
  if (sidecar && !report && classifyMeta(sidecar) === 'report') { report = sidecar; sidecar = null; reportPath = reportPath ?? sidecarPath; sidecarPath = null }

  // Family + version metadata.
  let family = null
  let modelKind = null
  let metaVersion = null
  if (report) {
    family = 'fullmarket'
    modelKind = String(report.model ?? (report.featureContract === 'all' ? 'fullmarket_v3' : 'fullmarket'))
    metaVersion = report.version ?? null
  } else if (sidecar) {
    family = 'macro'
    modelKind = 'macro'
    metaVersion = sidecar.version ?? null
  } else if (ckptPath) {
    family = ['fullmarket', 'fullmarket_v3', 'v3'].includes(String(input.family ?? '')) ? 'fullmarket' : 'macro'
    modelKind = family === 'fullmarket' ? (String(input.family) === 'v3' ? 'fullmarket_v3' : 'fullmarket') : 'macro'
    warnings.push('仅导入 ckpt：没有 report/sidecar 元数据，阈值/feature contract 可能缺失')
  } else {
    return fail('artifact_required', 'import 需要 reportPath、sidecarPath 或 ckptPath（或只传已扫描产物的 version）')
  }

  const version = String(input.version ?? metaVersion ?? '').trim()
  if (!version) return fail('version_required', '无法确定模型版本（report/sidecar 缺少 version，且请求未提供 version）')
  if (!isSafeVersion(version)) return fail('bad_version', `版本名不合法：${version}（只允许字母数字 . _ -，且不能以 . 开头）`)
  if (input.version && metaVersion && String(input.version).trim() !== String(metaVersion).trim()) {
    return fail('version_mismatch', `请求 version=${input.version} 与产物 version=${metaVersion} 不一致`, { expected: metaVersion })
  }

  // Resolve checkpoint.
  if (!ckptPath && report && reportPath) ckptPath = resolveCkptForReport(report, reportPath)
  if (!ckptPath && sidecar && sidecarPath) ckptPath = resolveCkptForSidecar(version, sidecarPath, stateRoot)
  if (!ckptPath) return fail('ckpt_missing', '找不到 checkpoint：请传 ckptPath，或在 report/sidecar 旁放置同版本 .pt')
  if (!existsSync(ckptPath)) return fail('ckpt_missing', `checkpoint 不存在：${ckptPath}`)
  let ckptBytes = 0
  try { ckptBytes = fsModule.statSync(ckptPath).size } catch { return fail('ckpt_unreadable', `checkpoint 不可读：${ckptPath}`) }
  if (!(ckptBytes > 1024)) return fail('ckpt_too_small', `checkpoint 只有 ${ckptBytes} bytes，不是有效模型文件：${ckptPath}`)
  if (ckptBytes > MAX_IMPORT_BYTES) return fail('ckpt_too_large', `checkpoint ${ckptBytes} bytes 超过导入上限 ${MAX_IMPORT_BYTES}`)
  let sha256 = null
  try { sha256 = sha256File(ckptPath) } catch (error) { return fail('ckpt_unreadable', `无法读取 checkpoint 计算 sha256：${String(error?.message ?? error)}`) }
  const expectedSha = String(input.sha256 ?? input.ckptSha256 ?? input.expectedSha256 ?? '').trim().toLowerCase()
  if (expectedSha && expectedSha !== sha256) {
    return fail('sha256_mismatch', `checkpoint sha256 不匹配：期望 ${expectedSha}，实际 ${sha256}`, { expected: expectedSha, actual: sha256 })
  }

  // Field + feature-contract validation.
  let threshold = null
  let symbols = []
  let nAssets = null
  let profiles = ['4h', '8h', '12h', '24h']
  let profileKeys = ['4h|1', '8h|1', '12h|1', '24h|1']
  let featureSet = null
  let contract = null
  let label = null
  let architecture = null
  let paramCount = null
  let inputDim = null
  let universeHash = null
  let createdAt = null
  let parent = null
  let metrics = { test: null, val: null, raw: null }
  let attentionInfo = null
  let trainingInfo = null
  let evidenceInfo = null
  let targets = null
  let limitations = []
  let smoke = false

  if (family === 'fullmarket') {
    if (!FULLMARKET_MODELS.has(modelKind)) return fail('unsupported_family', `不支持的 fullmarket model 类型：${modelKind}（只支持 fullmarket / fullmarket_v3）`)
    if (report.ok === false) return fail('report_not_ok', '训练报告 ok=false，不导入')
    if (!report.featureSet || typeof report.featureSet !== 'string') return fail('bad_feature_set', 'report 缺少 featureSet（feature contract 校验失败）')
    if (report.featureContract !== undefined && report.featureContract !== null) {
      const c = String(report.featureContract).toLowerCase()
      if (!['all', 'market', 'full', 'base'].includes(c)) return fail('bad_feature_contract', `未知 featureContract=${report.featureContract}（支持 all/market/full/base）`)
      if (c === 'all') {
        const ev = report.features?.evidenceFeatureDim
        if (ev === undefined || ev === null || !Number.isFinite(Number(ev))) return fail('bad_feature_contract', 'featureContract=all 但 report.features.evidenceFeatureDim 缺失/非数字')
        if (!Array.isArray(report.features?.evidenceFeatures)) return fail('bad_feature_contract', 'featureContract=all 但 report.features.evidenceFeatures 缺失')
      }
    }
    if (!report.features || typeof report.features !== 'object') return fail('bad_feature_contract', 'report 缺少 features 描述（feature contract 校验失败）')
    if (!Array.isArray(report.features.assetFeatures) || !Array.isArray(report.features.marketFeatures)) return fail('bad_feature_contract', 'report.features 缺少 assetFeatures/marketFeatures 列表')
    const declaredSize = finiteOrNull(report.checkpoints?.ckptBytes)
    if (declaredSize !== null && declaredSize !== ckptBytes) warnings.push(`report.checkpoints.ckptBytes=${declaredSize} 与实际 ${ckptBytes} 不一致（可能被替换/截断）`)
    threshold = normalizeThreshold(report?.confidence?.threshold ?? report?.confidence?.tiers?.['20']?.threshold ?? input.threshold)
    if (threshold === null && input.threshold !== undefined) warnings.push('请求的 threshold 无效（需 0..0.5），已忽略')
    symbols = normalizeSymbols(report?.byAsset?.assets ?? report?.symbols ?? report?.universe ?? [])
    nAssets = finiteOrNull(report?.data?.nAssets) ?? symbols.length
    if (!symbols.length) warnings.push('report 缺少 byAsset/symbols；接入前需可用的 172 symbols（可能被阻断）')
    const rawProfiles = Array.isArray(report?.data?.profiles) ? report.data.profiles : report?.profiles
    profileKeys = profileKeysOf(rawProfiles)
    profiles = profilesOf(profileKeys)
    featureSet = report.featureSet
    contract = featureContractFor({ family: 'fullmarket', report })
    label = input.label || (modelKind === 'fullmarket_v3' ? `全市场 v3 统一模型 · ${version}` : `全市场统一模型 · ${version}`)
    architecture = report.architecture ?? null
    paramCount = finiteOrNull(report.paramCount ?? report.params)
    inputDim = finiteOrNull(report.features?.inputFeatureDim ?? report.data?.inputFeatureDim)
    universeHash = report.universeHash ?? null
    createdAt = report.createdAt ?? null
    metrics = fullmarketMetrics(report)
    attentionInfo = {
      enabled: contract?.attention === true || report?.crossAssetAttention === true || report?.attention?.implemented === true,
      type: contract?.attentionType ?? report?.attention?.type ?? null,
      note: report?.attentionNote ?? report?.attention?.not ?? null,
    }
    trainingInfo = {
      dataDir: report?.data?.dataDir ?? null,
      nAssets: finiteOrNull(report?.data?.nAssets),
      nBars1h: finiteOrNull(report?.data?.nBars1h),
      gridRange: report?.data?.gridRange ?? null,
      splits: report?.data?.splits ?? null,
    }
    evidenceInfo = {
      dim: finiteOrNull(contract?.evidenceDim ?? report?.evidence?.dim),
      available: report?.evidence?.available ?? report?.data?.evidenceAvailable ?? null,
      manifestHash: contract?.evidenceManifestHash ?? null,
      coverage: report?.evidence?.coverage ?? report?.data?.evidenceCoverage ?? null,
    }
    targets = report.targets ?? null
    limitations = Array.isArray(report.limitations) ? report.limitations.slice(0, 8).map(String) : []
    smoke = /smoke/i.test(version) || /smoke/i.test(basename(reportPath ?? '')) || (Number.isFinite(nAssets) && nAssets > 0 && nAssets < 172)
  } else {
    if (sidecar.featureSet !== undefined && sidecar.featureSet !== null && !MACRO_FEATURE_SETS.has(String(sidecar.featureSet))) {
      return fail('bad_feature_set', `未知 macro featureSet=${sidecar.featureSet}（支持 full/base/full-no-cn）`)
    }
    if (sidecar.featureContract !== undefined && sidecar.featureContract !== null && !['market', 'all', 'full', 'base'].includes(String(sidecar.featureContract).toLowerCase())) {
      return fail('bad_feature_contract', `未知 macro featureContract=${sidecar.featureContract}`)
    }
    const rawThreshold = sidecar.threshold
    if (rawThreshold !== undefined && rawThreshold !== null && normalizeThreshold(rawThreshold) === null) {
      return fail('bad_threshold', `sidecar threshold 无效：${rawThreshold}（需 0..0.5）`)
    }
    threshold = normalizeThreshold(input.threshold ?? sidecar.threshold)
    if (threshold === null) warnings.push('sidecar 缺少有效 threshold；接入会因缺少阈值被阻断')
    symbols = normalizeSymbols(sidecar.symbols)
    if (!symbols.length) {
      const deploy = readDeployRaw(stateRoot)
      if (deploy?.version === version) symbols = normalizeSymbols(deploy.symbols ?? deploy.universe ?? [])
    }
    if (!symbols.length) symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT']
    profileKeys = profileKeysOf(sidecar.profiles)
    profiles = profilesOf(profileKeys)
    featureSet = sidecar.featureSet ?? null
    contract = featureContractFor({ family: 'macro', featureSet, sidecar, inputDim: sidecar.inputDim })
    label = input.label || sidecar.label || version
    paramCount = finiteOrNull(sidecar.paramCount ?? sidecar.param_count)
    inputDim = finiteOrNull(sidecar.inputDim ?? sidecar.input_dim)
    createdAt = sidecar.createdAt ?? sidecar.created_at ?? null
    parent = sidecar.parent ?? null
    metrics = macroMetrics(sidecar)
  }

  // Copy vs reference.
  const copy = input.copy !== false
  let finalCkptPath = ckptPath
  let finalReportPath = reportPath
  let finalSidecarPath = sidecarPath
  const warningsOut = [...warnings]
  if (copy) {
    const destDir = join(paths.registryImports, version)
    try {
      mkdirSync(destDir, { recursive: true })
      finalCkptPath = join(destDir, basename(ckptPath))
      copyFileSync(ckptPath, finalCkptPath)
      if (reportPath) {
        finalReportPath = join(destDir, 'report.json')
        copyFileSync(reportPath, finalReportPath)
      }
      if (sidecarPath) {
        finalSidecarPath = join(destDir, 'sidecar.json')
        copyFileSync(sidecarPath, finalSidecarPath)
      }
    } catch (error) {
      return fail('copy_failed', `复制隔离产物到受控目录失败：${String(error?.message ?? error)}`)
    }
  }

  const record = baseRecord({
    version,
    family,
    modelKind,
    label,
    origin: copy ? 'copy' : 'reference',
    sourceKind: ['register', 'load'].includes(input.sourceKind) ? input.sourceKind : 'import',
    ckptPath: finalCkptPath,
    reportPath: finalReportPath ?? null,
    sidecarPath: finalSidecarPath ?? null,
    originalCkptPath: ckptPath,
    originalReportPath: reportPath ?? null,
    originalSidecarPath: sidecarPath ?? null,
    metaSource,
    sha256,
    ckptBytes,
    importedAt: at,
    symbols,
    symbolsCount: symbols.length,
    nAssets,
    threshold,
    thresholdTier: '20',
    profiles,
    profileKeys,
    featureSet,
    featureContract: contract,
    model: report?.model ?? null,
    architecture,
    paramCount,
    inputDim,
    universeHash,
    parent,
    createdAt,
    metrics,
    attentionInfo,
    trainingInfo,
    evidenceInfo,
    targets,
    limitations,
    smoke,
    warnings: warningsOut,
  })

  let registry
  try { registry = readRegistry(stateRoot) } catch (error) { return fail('registry_unreadable', String(error?.message ?? error)) }
  const existing = registry.models[version] ?? null
  if (existing && existing.sha256 === sha256 && resolve(String(existing.ckptPath ?? '')) === resolve(finalCkptPath)) {
    audit('ok', { code: 'already_registered', sha256, origin: copy ? 'copy' : 'reference' })
    return { ok: true, already_registered: true, version, model: existing, sha256, copied: copy, warnings: warningsOut, registryDir: paths.registryDir }
  }
  if (existing && input.overwrite !== true) {
    return fail('already_registered', `版本 ${version} 已在受控注册表中（sha256=${String(existing.sha256 ?? '').slice(0, 12)}…）；需要替换请传 overwrite:true`, { existing: { version, sha256: existing.sha256, origin: existing.origin, ckptPath: existing.ckptPath } })
  }
  registry.models[version] = record
  try {
    writeRegistry(stateRoot, registry)
  } catch (error) {
    return fail('registry_write_failed', `写入注册表失败：${String(error?.message ?? error)}`)
  }
  audit('ok', { version, family, sha256, origin: record.origin, copied: copy, warnings: warningsOut.length })
  return {
    ok: true,
    already_registered: false,
    version,
    family,
    modelKind,
    label,
    sha256,
    copied: copy,
    origin: record.origin,
    ckptPath: finalCkptPath,
    reportPath: finalReportPath ?? null,
    sidecarPath: finalSidecarPath ?? null,
    warnings: warningsOut,
    model: record,
    registryDir: paths.registryDir,
  }
}

function safeJobId(value) {
  const text = String(value ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100)
  return isSafeVersion(text) ? text : null
}

/**
 * Register either (a) a training-in-progress/failed job for display, or
 * (b) an already-trained external artifact (delegates to importModel).
 *
 * Training jobs NEVER auto-activate; `status:'ready'` without a path is
 * rejected because a model must go through import/validation first.
 */
export function registerArtifact({ stateRoot, env = process.env, roots = {}, body = {}, now = Date.now() } = {}) {
  const at = isoOf(now)
  const paths = statePaths(stateRoot)
  const input = asObject(body) ?? {}
  const statusRaw = String(input.status ?? input.state ?? '').trim().toLowerCase()
  const artifact = input.reportPath ?? input.report ?? input.sidecarPath ?? input.sidecar ?? input.ckptPath ?? input.ckpt ?? input.sourcePath ?? input.path ?? null
  const audit = (phase, extra = {}) => { try { appendModelAudit(stateRoot, { action: 'register', phase, id: input.id ?? null, version: input.version ?? null, at, ...extra }) } catch { /* ignore */ } }

  const remove = input.remove === true || ['archived', 'removed', 'deleted'].includes(statusRaw)
  if (remove) {
    const id = safeJobId(input.id ?? input.jobId ?? input.version)
    if (!id) return { ok: false, code: 'bad_id', error: 'remove 需要合法的 id/jobId/version' }
    const file = join(paths.registryTraining, `${id}.json`)
    let existed = false
    try { if (existsSync(file)) { unlinkSync(file); existed = true } } catch { /* ignore */ }
    audit('removed', { id, existed })
    return { ok: true, removed: existed, id }
  }

  // `{status:'ready', version}` without paths may reference a scanned isolated
  // artifact; importModel resolves it by version and validates everything.
  const wantsArtifact = Boolean(artifact) || (Boolean(input.version) && ['ready', 'trained'].includes(statusRaw))
  const trainingOnly = ['training', 'queued', 'running', 'failed', 'error', 'stopped', 'paused', 'pending'].includes(statusRaw)
  if (wantsArtifact && !trainingOnly) {
    const result = importModel({ stateRoot, env, roots, body: { ...input, sourceKind: 'register' }, now })
    audit(result.ok ? 'ok' : 'rejected', { code: result.code ?? null, version: result.version ?? input.version ?? null, artifact: true })
    if (!result.ok && result.code === 'not_found' && !artifact) {
      return { ok: false, code: 'artifact_required', error: `status=ready 需要 reportPath/sidecarPath/ckptPath，或 version 指向已扫描的隔离产物；未找到 ${input.version ?? '（空）'}` }
    }
    return { ...result, registered: 'artifact' }
  }
  if (!statusRaw) return { ok: false, code: 'bad_register', error: 'register 需要 reportPath/ckptPath（登记训练好的产物）或 status=training|failed|...（登记训练中任务）' }
  if (['ready', 'trained'].includes(statusRaw)) {
    if (!artifact) return { ok: false, code: 'artifact_required', error: 'status=ready 需要 reportPath/sidecarPath/ckptPath 并经过导入校验；训练中的任务只登记 training/failed' }
  }
  if (!trainingOnly && !['ready', 'trained'].includes(statusRaw)) {
    return { ok: false, code: 'bad_status', error: `不支持的 status=${statusRaw}（training|queued|running|failed|stopped|paused|ready）` }
  }
  const id = safeJobId(input.id ?? input.jobId ?? (input.version ? `external-${input.version}` : `external-${now}`))
  if (!id) return { ok: false, code: 'bad_id', error: 'id 不合法（只允许字母数字 . _ -）' }
  let existing = null
  try { existing = readJsonSafe(join(paths.registryTraining, `${id}.json`), null).value } catch { existing = null }
  const progressIn = asObject(input.progress) ?? input
  const progress = {}
  for (const key of ['epoch', 'epochs', 'totalEpochs', 'step', 'steps', 'percent', 'loss', 'valAcc', 'valLoss', 'valHighConfAcc', 'valHighConfCoverage', 'testAcc', 'elapsedSec', 'etaSec']) {
    const value = Number(progressIn?.[key])
    if (Number.isFinite(value)) progress[key] = value
  }
  if (progress.percent === undefined && Number.isFinite(Number(progress.epoch)) && Number.isFinite(Number(progress.totalEpochs ?? progress.epochs)) && Number(progress.totalEpochs ?? progress.epochs) > 0) {
    progress.percent = Math.max(0, Math.min(100, Math.round((Number(progress.epoch) / Number(progress.totalEpochs ?? progress.epochs)) * 1000) / 10))
  }
  const job = {
    schemaVersion: 1,
    id,
    kind: 'external-training',
    label: input.label ?? existing?.label ?? `外部训练 · ${input.version ?? id}`,
    version: input.version ?? existing?.version ?? null,
    family: input.family === 'fullmarket' || input.family === 'v3' ? 'fullmarket' : (input.family === 'macro' ? 'macro' : (existing?.family ?? null)),
    status: statusRaw === 'running' ? 'training' : statusRaw,
    progress,
    pid: Number.isFinite(Number(input.pid)) ? Number(input.pid) : (existing?.pid ?? null),
    startedAt: input.startedAt ?? existing?.startedAt ?? at,
    updatedAt: at,
    createdAt: existing?.createdAt ?? at,
    error: input.error ?? null,
    note: input.note ?? '外部/隔离训练：不会自动激活、不会改 deploy；训练产物请用 import 登记为模型后再确认接入',
    source: input.source ?? existing?.source ?? 'POST yuanxi/models/register',
  }
  try {
    writeJsonAtomic(join(paths.registryTraining, `${id}.json`), job)
  } catch (error) {
    audit('rejected', { id, code: 'write_failed' })
    return { ok: false, code: 'registry_write_failed', error: `写入训练任务登记失败：${String(error?.message ?? error)}` }
  }
  audit('ok', { id, status: job.status, training: true })
  return { ok: true, registered: 'training', id, job }
}
