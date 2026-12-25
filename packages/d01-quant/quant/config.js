/**
 * One settings file for everything the panel lets you change:
 * universe, exit policy, margin, fees, risk rules, LLM layer and API keys.
 *
 * `state/config.json` under the user's home is the single source of truth; the older
 * `trading.json` is migrated on first read so nothing is lost.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { stateDir } from './paths.js'
import { resolveControlConfig, toStoredControlConfig } from './yuanxi/arbitration.js'

const STATE_DIR = stateDir()
const FILE = join(STATE_DIR, 'config.json')
const LEGACY = join(STATE_DIR, 'trading.json')

export const DEFAULT_UNIVERSE = [
  'BTCUSDT', 'ETHUSDT',
  'NVDAUSDT', 'AAPLUSDT', 'MSFTUSDT', 'GOOGLUSDT', 'AMZNUSDT', 'METAUSDT',
  'TSLAUSDT', 'AMDUSDT', 'AVGOUSDT', 'MUUSDT', 'PLTRUSDT', 'COINUSDT', 'MSTRUSDT',
  'SPCXUSDT', 'SPYUSDT', 'QQQUSDT',
]

export const CONFIG_DEFAULTS = {
  configVersion: 11,
  // Portable data archive. Exchange keys stay in this file and are never exported.
  cloud: { repoPath: join(homedir(), 'D01-Cloud'), remote: 'git@github.com:AeolusJack/d01-cockpit-data.git', auto: true, lastExportAt: null, lastSnapshot: null, lastCommit: null, lastError: null },
  universe: DEFAULT_UNIVERSE,
  // Where this run's bankroll comes from: a typed number, or the wallet of the
  // exchange the orders actually go to. `useFraction` is how much of that
  // wallet we are willing to treat as risk capital.
  capital: { source: 'venue', venue: 'okx', manualUsd: 100000, useFraction: 1 },
  // 启动表单的默认值：可以按历史习惯一键覆盖（/d01/api/defaults/apply）。
  startGoals: { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 },
  // Extreme mode ignores profit/loss/trade-count boundaries and only stops on
  // time (or by hand). It exists to collect data, not to protect capital.
  mode: { extreme: false, extremeNote: null },
  // 'keep' | 'close'; trail moves the stop up once a position is in profit
  exitPolicy: { onStop: 'keep', allowFlip: false, trail: { enabled: true, beAtR: 1, trailAtR: 1.6, trailR: 0.8 } },
  margin: { mode: 'isolated', leverage: 2 },      // 逐仓 by default, 2x
  // Position sizing envelope. `margin.leverage` decides the multiplier; these
  // cap how much one symbol and the whole book may occupy. The engine scales
  // the risk budget by the tape's regime before applying them.
  sizing: { maxSymbolPct: 0.2, maxGrossPct: 1.5, minNotional: 25, maintenanceMarginRate: 0.005, positionMode: 'auto', singlePositionPct: 0.15, minPositionPct: 0.05, maxPositionPct: 0.30, maxVolumeParticipationPct: 0.0005, riskPerTrade: 0.01, smallBookRiskPct: 0.05, mediumBookRiskPct: 0.02, riskHardCapMult: 2, maxLeverage: 1.5, profitLockEnabled: true, profitLockTriggerPct: 20, profitLockRatioPct: 50, manualNotionalUsd: 0, minSinglePositionPct: 0.20, minSinglePositionUsd: 25, smallBookUsd: 100 },
  // 1.0.108: observed OKX taker fills were 5.0bps; slippage stays explicit.
  fees: { takerBps: 5, slippageBps: 2, fundingAware: true },
  risk: {
    maxPositions: 6, maxHeatPct: 8, maxPortfolioNotionalPct: 150, maxPerMarket: 8, maxSameSide: 10, maxFactorHeatPct: 4,
    // 1.0.124: 0 = no app-level minimum equity for live. The old default 5U
    // (and the old Math.max(1, ...) floor) blocked sub-1U live accounts; a
    // positive value still acts as an optional user opt-in minimum.
    cooldownMinutes: 20, freezeMinutes: 45, brainFreezeMinutes: 20, minLiveEquityUsd: 0,
    // 1.0.108: default negative action is freeze-new-entries, not repeated 50%
    // cuts (172 derisks drained winners). If derisk is explicitly chosen, the
    // engine gates it to one action per drawdown step / session and caps it.
    negative: { action: 'freeze', drawdownPct: 2.5, velocityPct: 1.2, fundingApr: 120, basisBps: 45, drawdownStepPct: 5, maxDeriskActions: 2, deriskCooldownMinutes: 60 },
    positive: { action: 'notify', givebackPct: 1.2, armPct: 1.5 },
  },
  // Time / pattern auxiliary playbook (advisory only; see quant/playbook.js).
  playbook: {
    usVolatileEnabled: true, usStartHour: 7.5, usSplitHour: 10.5, usEndHour: 11.5,
    usSizeMult: 0.7, usThresholdAddPct: 3, usStopWidenPct: 120, usChaseGuardAtr: 2,
    weekendModeEnabled: true, weekendSizeMult: 0.85, weekendRsiLow: 32, weekendRsiHigh: 68, weekendBoostPct: 5,
    volumeRetestEnabled: true, volumeSpikeMult: 1.8, volumeProxyAtr: 1.6, volumeRetestMinPct: 0.15, volumeRetestMaxPct: 1.2, volumeRetestBoostPct: 5,
  },
  // Long/short balance + hedge tilt + market allocation (crypto vs US/other).
  balance: {
    enabled: true, maxSideSharePct: 70, maxNetExposurePct: 60, minBalancePositions: 4,
    hedgeBoostPct: 5, hedgeSizeMultPct: 100,
    cryptoWeight: 1, usWeight: 1.1, otherWeight: 0.9,
    cryptoMaxSharePct: 70, usMaxSharePct: 70, otherMaxSharePct: 40,
  },
  // Stage/trend direction alignment (trendUp→long, trendDown→short; classicNet confirmation).
  trendAlign: { enabled: true, minClassic: 0.08, flatNonTrend: true, stopAtrMult: 1.5, target1R: 2.0, target2R: 3.0, hedgeEnabled: true, hedgeMax: 3, hedgeRsiHigh: 68, hedgeRsiLow: 32, hedgeConviction: 0.42 },
  // Forced-entry valve: don't wait forever; and one-sided book → small hedge leg.
  forcedEntry: { enabled: true, afterMinutes: 15, minPositions: 2, bothSides: true, sideMinPositions: 1, hedgeSizePct: 30, maxPriceUsd: 50, convictionBonus: 0.02 },
  // Rule library tuning: which built-in rules are off, and per-rule weight nudges.
  strategies: {
    disabled: [],
    weights: {},
    tuning: { stopMultiple: 1.35, targetMultiple: 2.1 },
  },
  // Strategy execution transform (spec 21.1 / 25.1). `normal` trades the signal
  // as-authored; `reverse` flips entry direction only (exits/holds/risk guards
  // stay intact); `shadow` is a research-lab comparison and is not applied to
  // the live book here. Remaining 25.1 fields (holding_policy, research_lab,
  // cost/risk-budget refs) are tracked in SPEC-GAPS.md, not yet wired.
  strategy_runtime: {
    transform_mode: 'normal',
    shadow_enabled: false,
    adaptive_enabled: false,
    holding_policy: {
      mode: 'strategy',
      max_hold_ms: null,
      cooldown_ms: null,
      warn_before_ms: null,
    },
  },
  llm: {
    enabled: false,
    intervalMin: 15,
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: null,
    model: 'deepseek-chat',
    // How opinionated the brain is allowed to be, in the operator's words.
    style: 'balanced',                              // 'balanced' | 'contrarian' | 'trend'
    // It may raise or lower the entry bar by at most this fraction.
    allowGate: true,
    gateRange: 0.2,
    // It may pause new entries (never close on its own) when the tape turns.
    allowFreeze: true,
    // It may lean on the trailing stop: tighter in a crowded tape.
    allowTrail: true,
    maxCallsPerHour: 6,
    maxTweak: 0.3,
    // 1.0.104 token windows / budget: all automatic LLM jobs share this daily
    // ceiling (recorded in state/llm-usage.json). Actors/news is batched once
    // per 60m and only for unseen headlines; Meta-Brain runs at most once/6h.
    dailyTokenBudget: 300000,
    actorScanMinutes: 60,
    metaEveryHours: 6,
    // Reasoning models spend most of the budget thinking before they answer; on
    // 900 tokens they returned an empty content and looked like a JSON failure.
    maxTokens: 16000,
    timeoutMs: 180000,
    fallbackModel: 'deepseek-chat',
    // Keep a trace of every verdict so a later review can ask "was the brain
    // right, and did we follow it". Off means the run leaves no files behind.
    keepAudit: true,
    auditMax: 200,
  },
  // YUANSHI model bridge. Disabled by default: when off, the classic combiner
  // and every existing execution path behave exactly as before. See
  // docs/YUANSHI-INTEGRATION.md for the data/forecast/outcome contract.
  yuanxi: {
    enabled: false,
    // 'yuanshi' = the single parameter-conditioned unified model family
    // (one weight set for every timeframe/horizon; versions are
    // `ys-unified-*`). 'mtf' = separately trained per-timeframe models.
    // 'ys' = frozen 1h-bar/8h-horizon 43-factor ensemble. 'rules' = classic
    // D-01 strategies only (no model calls). Legacy 'unified' is accepted as
    // an alias of 'yuanshi'.
    engine: 'yuanshi',
    // When a model engine (yuanshi/mtf/ys) produces no valid signal for the
    // slot: 'rules' hands control back to the classic D-01 combiner; 'flat'
    // keeps the model bridge in charge and lets stalePolicy flatten/hold.
    // Only a real "no signal" condition triggers this; a CPU-only service is
    // NOT a fallback reason (the service runs on CPU when CUDA is absent).
    autoFallback: true,
    fallbackEngine: 'rules',
    timeframe: '12h',
    horizonBars: 1,
    delaySec: 5,
    graceSec: 30,
    historyBars: null,
    // 'primary' lets the active YUANSHI model own direction/size for covered
    // crypto perps; 'advisory' only records and displays its forecasts.
    mode: 'primary',
    baseUrl: 'http://127.0.0.1:8787',
    token: null,
    // 'auto': paper uses Binance public data (matching paper marks), live
    // follows the armed execution venue. Explicit 'binance' / 'okx' pins it.
    venue: 'auto',
    // What to do with a covered symbol when no valid forecast exists:
    // 'flatten' closes it and blocks new entries; 'hold' keeps the old
    // position under its stops but blocks new entries.
    stalePolicy: 'flatten',
    prewindowMin: 58,
    settleDelayMin: 120,
    requestTimeoutMs: 7000,
    minAbsSize: 0,
    allowLateResearch: false,
    // null → display the service's own flags (authoritative). The model
    // service is started with --auto-train / --auto-promote; the cockpit does
    // not silently flip training policy from a settings save.
    autoTrainEnabled: null,
    autoPromote: null,
  },
  // Out-of-band push so a stop-loss never happens silently.
  notify: {
    enabled: false,
    on: ['stop-loss', 'take-profit', 'session-stop'],
    quietMs: 90000,
    timeoutMs: 8000,
    channels: [],
  },
  trading: {
    venue: 'okx',                                   // 'okx' | 'binance'
    mode: 'paper',
    liveEnabled: false,
    testnet: true,
    maxNotionalUsd: 500,
    apiKey: null,
    apiSecret: null,
    okx: { apiKey: null, apiSecret: null, passphrase: null, simulated: true },
  },
  memory: {
    // Private evolution memory. Core correction is on by default: a critical
    // pending audit blocks new entries, a caution state halves the risk budget.
    core: { enabled: true, blockOnCritical: true, cautionBias: 0.5 },
  },
  archive: {
    dir: null,                                      // null → quant/state/archive
    enabled: true,
    keepDays: 0,                                    // 0 → keep forever
  },
}

function ensureDir() {
  if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true })
}

function readRaw() {
  try {
    return JSON.parse(readFileSync(FILE, 'utf8'))
  } catch {
    return null
  }
}

function deepMerge(base, patch) {
  if (patch === null || patch === undefined) return base
  if (Array.isArray(base) || Array.isArray(patch)) return patch
  if (typeof base !== 'object' || typeof patch !== 'object') return patch
  const next = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    next[key] = key in base ? deepMerge(base[key], value) : value
  }
  return next
}

function writeRaw(value) {
  ensureDir()
  const tmp = `${FILE}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2))
  renameSync(tmp, FILE)
  return value
}

/** Migrate the legacy trading.json into config.trading once. */
function migrateLegacy(config) {
  if (existsSync(FILE)) return config
  let legacy = null
  try {
    legacy = JSON.parse(readFileSync(LEGACY, 'utf8'))
  } catch {
    legacy = null
  }
  if (!legacy) return config
  return { ...config, trading: { ...config.trading, ...legacy } }
}

export function loadConfig() {
  const raw = readRaw()
  if (!raw) {
    const fresh = writeRaw(CONFIG_DEFAULTS)
    return deepMerge(CONFIG_DEFAULTS, migrateLegacy(CONFIG_DEFAULTS).trading ? {} : {})
  }
  const merged = deepMerge(CONFIG_DEFAULTS, raw)
  // v1 shipped an A-share heavy default pool; v2 is contract-only (A-shares stay
  // available as analysis instruments but are no longer pre-selected).
  if ((raw.configVersion ?? 1) < 3) {
    merged.universe = DEFAULT_UNIVERSE
    merged.configVersion = 3
    try {
      writeRaw(merged)
    } catch {
      /* keep the in-memory migration even if the write fails */
    }
  }
  // v5 adds extreme mode and notification channels; v6 turns the old one-shot
  // LLM nudge into the in-run brain (style + gate/trail/freeze allowances).
  // The merge above already supplies the defaults; this only lifts the version.
  if ((raw.configVersion ?? 1) < 6) {
    merged.configVersion = 6
    try {
      writeRaw(merged)
    } catch {
      /* keep the in-memory migration even if the write fails */
    }
  }
  // v7 adds `capital`: sizing off the exchange wallet instead of a fixed 100k.
  if ((raw.configVersion ?? 1) < 7) {
    merged.configVersion = 7
    try {
      writeRaw(merged)
    } catch {
      /* keep the in-memory migration even if the write fails */
    }
  }
  // v8 raises the brain's token/timeout budget: reasoning models burned the old
  // 900 tokens on thinking and returned an empty content, which looked like a
  // JSON parse failure.
  if ((raw.configVersion ?? 1) < 8) {
    const llm = merged.llm ?? {}
    merged.llm = {
      ...llm,
      maxTokens: Math.max(16000, Number(llm.maxTokens) || 0),
      timeoutMs: Math.max(180000, Number(llm.timeoutMs) || 0),
      fallbackModel: llm.fallbackModel || 'deepseek-chat',
      dailyTokenBudget: Math.max(0, Number(llm.dailyTokenBudget ?? 300000) || 0),
      actorScanMinutes: Math.max(5, Number(llm.actorScanMinutes ?? 60) || 60),
      metaEveryHours: Math.max(1, Number(llm.metaEveryHours ?? 6) || 6),
    }
    merged.configVersion = 8
    try {
      writeRaw(merged)
    } catch {
      /* keep the in-memory migration even if the write fails */
    }
  }
  // v9 makes the brain's audit trail configurable: `keepAudit` off means a run
  // leaves no verdict files, `auditMax` caps how many stay on disk.
  if ((raw.configVersion ?? 1) < 9) {
    const llm = merged.llm ?? {}
    merged.llm = {
      ...llm,
      keepAudit: llm.keepAudit !== false,
      auditMax: Number(llm.auditMax) > 0 ? llm.auditMax : 200,
    }
    merged.configVersion = 9
    try {
      writeRaw(merged)
    } catch {
      /* keep the in-memory migration even if the write fails */
    }
  }
  // v10: reasoning models need room for reasoning_content before they emit JSON.
  if ((raw.configVersion ?? 1) < 10) {
    const llm = merged.llm ?? {}
    merged.llm = {
      ...llm,
      maxTokens: Math.max(16000, Number(llm.maxTokens) || 0),
      timeoutMs: Math.max(180000, Number(llm.timeoutMs) || 0),
      fallbackModel: llm.fallbackModel || 'deepseek-chat',
    }
    merged.configVersion = 10
    try {
      writeRaw(merged)
    } catch {
      /* keep the in-memory migration even if the write fails */
    }
  }
  // v11: remove the old 5U live minimum. Existing configs that still carry the
  // legacy default 5 are lifted to 0 (disabled); users can still opt into any
  // positive minimum explicitly afterwards.
  if ((raw.configVersion ?? 1) < 11) {
    if (Number(merged.risk?.minLiveEquityUsd) === 5) merged.risk.minLiveEquityUsd = 0
    merged.configVersion = 11
    try {
      writeRaw(merged)
    } catch {
      /* keep the in-memory migration even if the write fails */
    }
  }
  return merged
}

/**
 * 面板显示的是掩码（如 `***REMOVED***`），如果用户不改它、直接把整份配置回存，
 * 掩码就会覆盖真密钥——这正是「已配置却提示未配密钥」的根因。
 * 这里统一拦一道：空串、null、掩码一律视为「不要改动」。
 */
const SECRET_PATHS = [
  ['trading', 'apiKey'],
  ['trading', 'apiSecret'],
  ['trading', 'okx', 'apiKey'],
  ['trading', 'okx', 'apiSecret'],
  ['trading', 'okx', 'passphrase'],
  ['llm', 'apiKey'],
  ['yuanxi', 'token'],
]

export function isMasked(value) {
  if (typeof value !== 'string') return false
  return value.includes('•') || /^\*+$/.test(value)
}

function readAt(source, path) {
  return path.reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), source)
}

function writeAt(target, path, value) {
  let node = target
  for (const key of path.slice(0, -1)) {
    if (!node[key] || typeof node[key] !== 'object') node[key] = {}
    node = node[key]
  }
  node[path[path.length - 1]] = value
}

/** 保留旧密钥：把 patch 里被清空或被掩码污染的秘密字段还原成磁盘上的原值。 */
function guardSecrets(patch) {
  const base = loadConfig()
  for (const path of SECRET_PATHS) {
    const incoming = readAt(patch, path)
    if (incoming === undefined) continue
    const blank = incoming === null || incoming === '' || isMasked(incoming)
    if (!blank) continue
    const previous = readAt(base, path) ?? null
    if (previous === null) {
      // 本来就没有，删掉这个键，避免默认值把它写成 null 之外的东西
      writeAt(patch, path, null)
      continue
    }
    writeAt(patch, path, previous)
  }
  return patch
}

/**
 * Notification channels are an array of objects, so `SECRET_PATHS` cannot reach
 * their keys. Merge them by id instead: a blank or masked key means "keep the
 * one already on disk", exactly like the trading keys.
 */
function guardChannelKeys(patch) {
  const incoming = patch?.notify?.channels
  if (!Array.isArray(incoming)) return patch
  const base = loadConfig()
  const previous = new Map((base.notify?.channels ?? []).map(channel => [channel.id, channel]))
  patch.notify.channels = incoming.map(channel => {
    const old = previous.get(channel?.id) ?? null
    const key = channel?.key
    const blank = key === undefined || key === null || key === '' || isMasked(key)
    // webhook 地址里常常自带 token（企业微信 key=、Bark 的路径段），
    // 面板显示的是掩码，回存时必须保留磁盘上的真地址，否则一次保存就把通道废掉。
    const url = channel?.url
    const keepUrl = url === undefined || url === null || url === '' || isMasked(url)
    return {
      ...channel,
      key: blank ? (old?.key ?? null) : key,
      url: keepUrl ? (old?.url ?? null) : url,
    }
  })
  return patch
}

/**
 * Replace the whole sizing block. deepMerge cannot delete nested keys, and the
 * plan editor needs to clear per-symbol bias/overrides for real.
 */
export function saveSizing(sizing) {
  const current = loadConfig()
  const next = { ...current }
  if (sizing && typeof sizing === 'object' && Object.keys(sizing).length) next.sizing = sizing
  else delete next.sizing
  return writeRaw(next)
}

export function saveConfig(patch) {
  const guarded = guardChannelKeys(guardSecrets(patch))
  // "Classic × model" control: clamp/validate on every write path (UI route,
  // /yuanxi/config, scripts, direct saveConfig). Legacy: mode '' / absent.
  // The flat `controlMode` alias is folded into `control.mode` and cleared to
  // '' so a stale flat alias can never override a later control-object save.
  if (guarded && typeof guarded === 'object' && guarded.yuanxi && typeof guarded.yuanxi === 'object') {
    const yx = guarded.yuanxi
    const hasControl = yx.control !== undefined && yx.control !== null
    const flatMode = yx.controlMode !== undefined ? yx.controlMode : yx.control_mode
    const hasFlat = flatMode !== undefined
    if (hasControl || hasFlat) {
      const incoming = hasControl
        ? (typeof yx.control === 'object' && !Array.isArray(yx.control)
          ? yx.control
          : (typeof yx.control === 'string' ? { mode: yx.control } : {}))
        : {}
      const merged = {
        ...resolveControlConfig(loadConfig().yuanxi ?? {}),
        ...incoming,
        // A non-empty flat controlMode overrides the nested mode (activation
        // writes both with the same value). An empty flat value with a non-empty
        // nested mode (rollback restore: controlMode:'' + control.mode:<old>)
        // must not wipe the restored nested mode; only a bare controlMode:''
        // (no nested mode) clears control to legacy.
        ...(hasFlat && !(
          (flatMode === null || flatMode === undefined || String(flatMode).trim() === '')
          && typeof incoming.mode === 'string' && incoming.mode.trim() !== ''
        ) ? { mode: flatMode === null || flatMode === undefined ? '' : flatMode } : {}),
      }
      guarded.yuanxi = { ...yx, control: toStoredControlConfig({ control: merged }), controlMode: '', control_mode: '' }
    }
  }
  const next = deepMerge(loadConfig(), guarded)
  return writeRaw(next)
}

/** 显式清除密钥（只在用户点「清除」时调用，避免空值被当成清空）。 */
const SECRET_FIELDS = {
  okxKey: ['trading', 'okx', 'apiKey'],
  okxSecret: ['trading', 'okx', 'apiSecret'],
  okxPassphrase: ['trading', 'okx', 'passphrase'],
  binanceKey: ['trading', 'apiKey'],
  binanceSecret: ['trading', 'apiSecret'],
  llmKey: ['llm', 'apiKey'],
}

export function clearSecrets(which = 'all') {
  const config = loadConfig()
  if (SECRET_FIELDS[which]) {
    writeAt(config, SECRET_FIELDS[which], null)
    return writeRaw(config)
  }
  const targets = which === 'all'
    ? SECRET_PATHS
    : SECRET_PATHS.filter(path => (which === 'okx' ? path[1] === 'okx' : which === 'binance' ? path[0] === 'trading' && path[1] !== 'okx' : path[0] === which))
  for (const path of targets) writeAt(config, path, null)
  return writeRaw(config)
}

export function resetConfig() {
  return writeRaw(CONFIG_DEFAULTS)
}

export function publicChannel(channel) {
  let url = null
  if (channel.url) {
    try { url = new URL(channel.url).origin + '/••••' } catch { url = '••••' }
  }
  return { ...channel, key: null, keyMask: channel.key ? '••••' : null, hasKey: Boolean(channel.key), url }
}

/** Public view: secrets are replaced by a masked label plus boolean flags, never echoed back in full. */
export function publicConfig() {
  const config = loadConfig()
  const mask = value => (value ? `${String(value).slice(0, 4)}••••${String(value).slice(-4)}` : null)
  const okx = config.trading.okx ?? {}
  return {
    ...config,
    notify: { ...config.notify, channels: (config.notify?.channels ?? []).map(publicChannel) },
    trading: {
      ...config.trading,
      apiKey: null,
      apiSecret: null,
      keyMask: config.trading.apiKey ? mask(config.trading.apiKey) : null,
      hasKeys: Boolean(config.trading.apiKey && config.trading.apiSecret),
      has: {
        apiKey: Boolean(config.trading.apiKey),
        apiSecret: Boolean(config.trading.apiSecret),
      },
      okx: {
        ...okx,
        apiKey: null,
        apiSecret: null,
        passphrase: null,
        keyMask: okx.apiKey ? mask(okx.apiKey) : null,
        hasKeys: Boolean(okx.apiKey && okx.apiSecret && okx.passphrase),
        has: {
          apiKey: Boolean(okx.apiKey),
          apiSecret: Boolean(okx.apiSecret),
          passphrase: Boolean(okx.passphrase),
        },
        missing: [
          okx.apiKey ? null : 'apiKey',
          okx.apiSecret ? null : 'apiSecret',
          okx.passphrase ? null : 'passphrase',
        ].filter(Boolean),
      },
    },
    llm: {
      ...config.llm,
      apiKey: null,
      keyMask: config.llm.apiKey ? mask(config.llm.apiKey) : null,
      hasKey: Boolean(config.llm.apiKey),
    },
    yuanxi: (() => {
      const yx = config.yuanxi ?? {}
      const token = process.env.D01_YUANXI_TOKEN || yx.token || null
      return {
        ...yx,
        token: null,
        tokenMask: token ? mask(token) : null,
        hasToken: Boolean(token),
      }
    })(),
  }
}

/** Internal helper: real secrets for signing, preferring the environment. */
export function secretsOf(config = loadConfig()) {
  const okx = config.trading?.okx ?? {}
  return {
    key: process.env.D01_BINANCE_KEY || process.env.MARKET_RADAR_BINANCE_KEY || config.trading?.apiKey || null,
    secret: process.env.D01_BINANCE_SECRET || process.env.MARKET_RADAR_BINANCE_SECRET || config.trading?.apiSecret || null,
    okxKey: process.env.D01_OKX_KEY || okx.apiKey || null,
    okxSecret: process.env.D01_OKX_SECRET || okx.apiSecret || null,
    okxPassphrase: process.env.D01_OKX_PASSPHRASE || okx.passphrase || null,
  }
}

/** Which venue the keys belong to, and whether that venue is ready. */
export function venueOf(config = loadConfig()) {
  const secrets = secretsOf(config)
  const venue = config.trading?.venue === 'binance' ? 'binance' : 'okx'
  const ready = venue === 'okx'
    ? Boolean(secrets.okxKey && secrets.okxSecret && secrets.okxPassphrase)
    : Boolean(secrets.key && secrets.secret)
  return { venue, ready, mode: config.trading?.mode ?? 'paper', liveEnabled: Boolean(config.trading?.liveEnabled) }
}

export function universeOf(config = loadConfig()) {
  const list = Array.isArray(config.universe) ? config.universe.filter(Boolean) : []
  return list.length ? list : DEFAULT_UNIVERSE
}
