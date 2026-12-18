/**
 * Offline fixtures for model registry / activation tests (task-47).
 * Creates a throw-away D-01 state root + isolated fullmarket state + seed
 * dataset + fake live/refresh scripts. Nothing here touches the real state,
 * the network, exchange keys or any process.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const MACRO_ACTIVE = 'ys-macro-20261218-081830'
export const MACRO_BASELINE = 'ys-macro-20261217-191405'
export const MACRO_FT = 'ys-macro-ft-20261218-064452'
export const MACRO_FT_OLD = 'ys-macro-ft-20261217-191516'
export const FULLMARKET_VERSION = 'ys-macro-fullmarket-20261218-102343'
export const FMSMOKE_VERSION = 'ys-macro-fmsmoke-20261218-101158'
export const V3_SMOKE_VERSION = 'ys-macro-v3smoke-20261218-103900'
export const V3_ALL_VERSION = 'ys-macro-v3all-20261218-104323'
export const V3_NOEV_VERSION = 'ys-macro-v3noev-20261218-103926'

export const FULLMARKET_THRESHOLD = 0.14326604
export const MACRO_THRESHOLD = 0.20618413

export function deepClone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

export function writeJson(file, value) {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2))
}

export function writeText(file, text) {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text)
}

export function fakeCkpt(file, size = 4096) {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, Buffer.alloc(size, 7))
}

/** 172 OKX-like keys, including the short OUSDT base that appears in real reports. */
export function fullmarketSymbols(count = 172) {
  const out = ['OUSDT']
  for (let i = out.length; i < count; i += 1) out.push(`TST${String(i).padStart(3, '0')}USDT`)
  return out
}

function featuresFor(evidenceDim) {
  const base = {
    assetFeatureDim: 50,
    marketFeatureDim: 311,
    inputFeatureDim: 361 + (Number.isFinite(Number(evidenceDim)) ? Number(evidenceDim) : 0),
    assetFeatures: Array.from({ length: 50 }, (_, i) => `asset_${i}`),
    marketFeatures: Array.from({ length: 311 }, (_, i) => `market_${i}`),
    featureGroups: { asset: 50, market: 311 },
  }
  if (evidenceDim === undefined) return base
  return { ...base, evidenceFeatureDim: evidenceDim, evidenceFeatures: Array.from({ length: evidenceDim }, (_, i) => `evidence_${i}`) }
}

function fullmarketReport({ version, model = 'fullmarket', featureContract, contractHash, evidenceDim, symbols, ckptPath, acc = 0.505028, threshold = FULLMARKET_THRESHOLD }) {
  const report = {
    ok: true,
    family: 'ys-macro',
    model,
    kind: 'research',
    featureSet: 'market',
    version,
    createdAt: '2026-12-18T10:23:43Z',
    architecture: model === 'fullmarket_v3' ? 'FullMarketNetV3(shared+cross-asset attention)' : 'FullMarketNet(shared)',
    paramCount: model === 'fullmarket_v3' ? 747060 : 516484,
    data: {
      nAssets: symbols.length,
      inputFeatureDim: 361 + (Number.isFinite(Number(evidenceDim)) ? Number(evidenceDim) : 0),
      profiles: ['4h|1', '8h|1', '12h|1', '24h|1'],
      universeHash: 'u-fixture',
      nBars1h: 1673224,
      gridRange: ['2025-01-04T08:00:00Z', '2026-12-18T09:00:00Z'],
      splits: {
        train: { n: 669854, assets: 167, dateRange: ['2025-01-04T08:00:00Z', '2026-09-30T20:00:00Z'] },
        val: { n: 62379, assets: 170, dateRange: ['2026-10-01T00:00:00Z', '2026-10-31T20:00:00Z'] },
        test: { n: 96848, assets: 172, dateRange: ['2026-11-01T00:00:00Z', '2026-12-18T04:00:00Z'] },
      },
    },
    features: featuresFor(evidenceDim),
    overall: {
      acc,
      netMean: -0.00193745,
      hitRateAfterCost: 0.458987,
      samples: 96848,
      highConfAcc: 0.512081,
      highConfCoverage: 0.255978,
      threeClass: { acc3: 0.463283 },
    },
    val: { acc: 0.502926, netMean: -0.0012562, samples: 62379 },
    confidence: {
      threshold,
      accuracy: 0.512081,
      coverage: 0.255978,
      samples: 24791,
      valAccuracy: 0.496313,
      valCoverage: 0.200003,
      tiers: { 20: { threshold } },
    },
    byAsset: { count: symbols.length, assets: symbols.map(key => ({ key, kind: 'crypto', samples: 10, acc: 0.5 })) },
    byKind: { crypto: { acc: 0.497473, netMean: -0.00238452, samples: 52833, assets: 94 } },
    fourCryptoSubset: { acc: 0.48545, samples: 2268 },
    targets: { targetAccuracy: 0.65, overallAccReached: false },
    limitations: ['研究模型，不保证盈利', 'test 期为 2026-11-01..12-18'],
    checkpoints: { ckpt: ckptPath, ckptBytes: 4096 },
    universeHashes: undefined,
    universeHash: 'u-fixture',
  }
  if (featureContract) {
    report.featureContract = featureContract
    report.contractVersion = 'v3'
    report.contractHash = contractHash
    if (Number(evidenceDim) > 0) {
      report.evidenceManifestHash = 'eee54b1c00e548848a9d923308a896225587362d'
      report.data.evidenceManifestHash = 'eee54b1c00e548848a9d923308a896225587362d'
      report.data.evidenceAvailable = true
      report.data.evidenceCoverage = { note: 'train/val sparse (fixture)' }
      report.attention = { implemented: model === 'fullmarket_v3', type: 'same-entry block cross-asset self-attention (fixture)' }
      report.evidence = { available: true, dim: Number(evidenceDim), coverage: { train: 0, val: 0, test: 0 } }
    }
  }
  return report
}

/**
 * Build one complete isolated fixture. Returns {root, stateRoot, roots, ...}
 * and a cleanup(). `roots` can be passed to buildModelCatalog / activateModel /
 * importModel / registerArtifact as the fullmarket path overrides.
 */
export function makeModelFixture({ withRefresh = true, withLive = true, withSeed = true, withMacroLive = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'd01-model-fixture-'))
  const stateRoot = join(root, 'd01-state')
  const macroDir = join(stateRoot, 'state', 'yuanxi', 'macro')
  const modelsDir = join(macroDir, 'models')
  mkdirSync(modelsDir, { recursive: true })
  const fmStateDir = join(root, 'fullmarket-state')
  const researchDir = join(fmStateDir, 'research')
  const seedDir = join(root, 'fullmarket-data')
  const liveDataDir = join(root, 'fullmarket-live-data')
  const projectDir = join(root, 'project-yuanshi')
  const livePy = join(projectDir, 'tools', 'yuanshi_macro', 'fullmarket', 'live.py')
  const refreshPy = join(projectDir, 'tools', 'yuanshi_macro', 'fullmarket', 'refresh.py')
  const v3LivePy = join(projectDir, 'tools', 'yuanshi_macro', 'fullmarket', 'live_v3.py')
  const macroLivePy = join(projectDir, 'tools', 'yuanshi_macro', 'live.py')
  mkdirSync(researchDir, { recursive: true })

  // ---- macro models: sidecars + checkpoints + deploy/report ---------------
  writeJson(join(macroDir, 'deploy.json'), {
    active: true,
    version: MACRO_ACTIVE,
    modelPath: `models/${MACRO_ACTIVE}.pt`,
    profiles: ['4h', '8h', '12h', '24h'],
    threshold: MACRO_THRESHOLD,
    thresholdTier: '20',
    initialCapital: 100000,
    startedAt: '2026-12-17T19:14:51.218Z',
    updatedAt: '2026-12-18T08:25:33.946Z',
    source: 'manual',
    days: 7,
  })
  writeJson(join(macroDir, 'report.json'), {
    version: MACRO_BASELINE,
    data: { profiles: ['4h|1', '8h|1', '12h|1', '24h|1'], symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'] },
    confidence: { threshold: 0.1928419 },
    createdAt: '2026-12-17T19:14:05Z',
  })
  writeJson(join(modelsDir, `${MACRO_ACTIVE}.json`), {
    version: MACRO_ACTIVE, label: '全量模型 v2 · 含中国术数', threshold: MACRO_THRESHOLD, thresholdTier: '20',
    featureSet: 'full', paramCount: 440354, inputDim: 341, profiles: ['4h', '8h', '12h', '24h'], parent: null,
    metrics: { overall_acc: 0.519307, overall_net_mean: -0.00186361, high_conf_acc: 0.540974, high_conf_coverage: 0.287954, tier10_acc: 0.564942, tier10_coverage: 0.156271 },
  })
  fakeCkpt(join(modelsDir, `${MACRO_ACTIVE}.pt`), 6000)
  writeJson(join(modelsDir, `${MACRO_BASELINE}.json`), {
    version: MACRO_BASELINE, label: '宏观 baseline · 116维', threshold: 0.1928419, featureSet: 'base',
    paramCount: 137122, inputDim: 116, profiles: ['4h', '8h', '12h', '24h'], parent: null,
    metrics: { overall_acc: 0.517162, overall_net_mean: -0.00234721, high_conf_acc: 0.547766, high_conf_coverage: 0.214191 },
  })
  fakeCkpt(join(modelsDir, 'model.pt'), 5500)
  writeJson(join(modelsDir, `${MACRO_FT}.json`), {
    version: MACRO_FT, label: '宏观微调 ft-064452 · 原部署', threshold: 0.1928419, featureSet: 'base',
    paramCount: 137122, inputDim: 116, profiles: ['4h', '8h', '12h', '24h'], parent: MACRO_FT_OLD, metrics: null,
  })
  fakeCkpt(join(modelsDir, 'ft-20261218-064452.pt'), 5600)
  writeJson(join(modelsDir, `${MACRO_FT_OLD}.json`), {
    version: MACRO_FT_OLD, label: '宏观微调 ft-191516', threshold: 0.1928419, featureSet: 'base',
    paramCount: 137122, inputDim: 116, profiles: ['4h', '8h', '12h', '24h'], parent: null, metrics: null,
  })
  fakeCkpt(join(modelsDir, 'ft-20261217-191516.pt'), 5600)
  writeJson(join(macroDir, 'live', 'status.json'), {
    ok: true, running: false, pid: 999999, state: 'stopped', modelVersion: MACRO_ACTIVE,
  })
  writeJson(join(macroDir, 'live', 'run.json'), { pid: 999999, startedAt: '2026-12-18T09:02:13Z', endsAt: '2026-12-25T09:02:13Z', days: 7, modelVersion: MACRO_ACTIVE })

  // ---- fullmarket isolated research artifacts ------------------------------
  const symbols = fullmarketSymbols(172)
  const reports = {
    fullmarket: join(researchDir, 'fullmarket_report.json'),
    fmsmoke: join(researchDir, 'fmsmoke_report.json'),
    v3smoke: join(researchDir, 'v3smoke_report.json'),
    v3all: join(researchDir, 'v3_all_report.json'),
    v3noev: join(researchDir, 'v3_noev_report.json'),
  }
  const ckpts = {
    fullmarket: join(researchDir, 'fullmarket_ckpt.pt'),
    fmsmoke: join(researchDir, 'fmsmoke_ckpt.pt'),
    v3smoke: join(researchDir, 'v3smoke_ckpt.pt'),
    v3all: join(researchDir, 'v3all_ckpt.pt'),
    v3noev: join(researchDir, 'v3noev_ckpt.pt'),
  }
  for (const ckpt of Object.values(ckpts)) fakeCkpt(ckpt, 6000)
  writeJson(reports.fullmarket, fullmarketReport({ version: FULLMARKET_VERSION, symbols, ckptPath: ckpts.fullmarket }))
  writeJson(reports.fmsmoke, fullmarketReport({ version: FMSMOKE_VERSION, symbols: fullmarketSymbols(43), ckptPath: ckpts.fmsmoke, acc: 0.483778, threshold: 0.03946411 }))
  writeJson(reports.v3smoke, fullmarketReport({ version: V3_SMOKE_VERSION, model: 'fullmarket_v3', featureContract: 'all', contractHash: 'abc123', evidenceDim: 0, symbols, ckptPath: ckpts.v3smoke, acc: 0.476448, threshold: 0.00955819 }))
  writeJson(reports.v3all, fullmarketReport({ version: V3_ALL_VERSION, model: 'fullmarket_v3', featureContract: 'all', contractHash: 'def456', evidenceDim: 73, symbols, ckptPath: ckpts.v3all, acc: 0.501, threshold: 0.02777398 }))
  writeJson(reports.v3noev, fullmarketReport({ version: V3_NOEV_VERSION, model: 'fullmarket_v3', featureContract: 'all', contractHash: '2afd', evidenceDim: 0, symbols, ckptPath: ckpts.v3noev, acc: 0.49, threshold: 0.02821009 }))

  // ---- seed dataset + fake scripts -----------------------------------------
  if (withSeed) {
    mkdirSync(join(seedDir, 'bars'), { recursive: true })
    writeText(join(seedDir, 'bars', 'AAA.npz'), 'fake-bars')
    writeJson(join(seedDir, 'universe.json'), { schema: 'fullmarket.universe.v1', counts: { selected: symbols.length }, symbols: symbols.map(key => ({ key })) })
    writeText(join(seedDir, 'market_context.npz'), 'fake-context')
  }
  if (withLive) writeText(livePy, '# fake fullmarket live.py for offline tests\n')
  if (withRefresh) writeText(refreshPy, '# fake fullmarket refresh.py for offline tests\n')
  if (withMacroLive) writeText(macroLivePy, '# fake macro live.py for offline tests\n')

  const roots = {
    fullmarketStateDir: fmStateDir,
    seedDataDir: seedDir,
    dataDir: liveDataDir,
    livePy,
    refreshPy,
    v3LivePy,
    macroLivePy,
    python: process.execPath,
  }

  const fixture = {
    root, stateRoot, roots,
    paths: {
      macroDir, modelsDir, researchDir, seedDir, liveDataDir, livePy, refreshPy, v3LivePy, macroLivePy,
      deploy: join(macroDir, 'deploy.json'), report: join(macroDir, 'report.json'),
      registryDir: join(stateRoot, 'state', 'yuanxi', 'model-registry'),
      registryFile: join(stateRoot, 'state', 'yuanxi', 'model-registry', 'registry.json'),
      registryImports: join(stateRoot, 'state', 'yuanxi', 'model-registry', 'imports'),
      registryTraining: join(stateRoot, 'state', 'yuanxi', 'model-registry', 'training'),
      registryHidden: join(stateRoot, 'state', 'yuanxi', 'model-registry', 'hidden.json'),
      registryLineage: join(stateRoot, 'state', 'yuanxi', 'model-registry', 'lineage.json'),
      registryRetrain: join(stateRoot, 'state', 'yuanxi', 'model-registry', 'retrain'),
      registryAutoState: join(stateRoot, 'state', 'yuanxi', 'model-registry', 'auto-train-state.json'),
      audit: join(stateRoot, 'state', 'yuanxi', 'model-registry', 'audit.jsonl'),
      paper: join(stateRoot, 'state', 'paper.json'),
      session: join(stateRoot, 'state', 'session.json'),
    },
    symbols,
    reports,
    ckpts,
    cleanup() { try { rmSync(root, { recursive: true, force: true }) } catch { /* best effort */ } },
  }
  return fixture
}

/** Minimal config object shaped like quant/config.js defaults (no secrets). */
export function baseConfig(overrides = {}) {
  const base = {
    configVersion: 9,
    universe: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'],
    capital: { source: 'venue', venue: 'okx', manualUsd: 100000, useFraction: 1 },
    startGoals: { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 },
    margin: { mode: 'isolated', leverage: 10 },
    strategy_runtime: { transform_mode: 'normal' },
    trading: {
      venue: 'okx', mode: 'paper', liveEnabled: false, testnet: true,
      okx: { apiKey: null, apiSecret: null, passphrase: null, simulated: true },
    },
    yuanxi: {
      enabled: false, engine: 'yuanshi', mode: 'primary', autoFallback: true, fallbackEngine: 'rules',
      timeframe: '12h', horizonBars: 1, stalePolicy: 'flatten', control: { mode: '' },
    },
  }
  return mergeDeep(base, overrides)
}

export function armedLiveConfig(overrides = {}) {
  return baseConfig(mergeDeep({
    trading: {
      mode: 'live', liveEnabled: true,
      okx: { apiKey: 'test-okx-key', apiSecret: 'test-okx-secret', passphrase: 'test-passphrase', simulated: false },
    },
  }, overrides))
}

export function mergeDeep(base, patch) {
  if (patch === null || patch === undefined) return base
  if (Array.isArray(base) || Array.isArray(patch)) return patch
  if (typeof base !== 'object' || typeof patch !== 'object') return patch
  const out = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    out[key] = key in base ? mergeDeep(base[key], value) : value
  }
  return out
}
