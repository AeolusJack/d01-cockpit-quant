/**
 * YUANSHI-ONE — single model + continuous evolution core.
 *
 * ONE model = FullMarketNetV3 ALL (434 inputs = 361 fullmarket-v2 + 73 evidence,
 * cross-asset same-entry attention, 4 profiles 4h/8h/12h/24h, 172 assets).
 * It is the union of everything previously implemented as separate models:
 * fullmarket v2 (price/volume, cross-section, market state, collector context,
 * macro 89, Chinese calendar/almanac 133, time 17), Evidence Fabric (events,
 * calibration, global, memory/narrative/history/fills/evolution), plus the
 * classic strategies / risk gates / force valve / paper+live dual track stay as
 * the interpretable decision/risk layer (see docs/CORE-DESIGN.md).
 *
 * The continuous system has two loops:
 *  1) observe: every ~30-60s structure the market snapshot + global/sentiment/
 *     counterparty sources into a causal observation stream (one/stream/*.jsonl)
 *     — this is the "data air" the user asked for; closed bars/outcomes later
 *     become training samples (never future data).
 *  2) evolve: periodically warm-start fine-tune ONE on the newest rolling window
 *     (GPU), evaluate on the latest holdout, gate, and auto-land a candidate;
 *     old active is always kept for rollback (see one-evolve.mjs / one_train.py).
 */
import { existsSync, mkdirSync, readFileSync, appendFileSync, statSync, copyFileSync, writeFileSync, renameSync, openSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { DEFAULT_ONE_GATE } from './one-gate.mjs'

export const ONE_VERSION = 'one-v3-all-20261219'
export const ONE_MODEL_VERSION = 'ys-macro-v3_all-20261218-104323'

export const FACTOR_GROUPS = [
  { id: 'asset.own', dims: 32, label: '单标的自身：价格/成交量/波动/趋势/RSI/ADX/ATR', family: '价量结构' },
  { id: 'asset.cross', dims: 18, label: '横截面相对：排名/相对收益/相对量/滚动beta与相关', family: '相对强弱' },
  { id: 'market.own', dims: 32, label: '全市场状态：宽度/涨跌比/资金/波动/风险偏好', family: '市场状态' },
  { id: 'collectorContext', dims: 40, label: '采集器上下文：盘口/成交/资金流/微结构/活跃度', family: '盘口与资金' },
  { id: 'macro', dims: 89, label: '全球宏观：美元/美债/收益率曲线/VIX/股指/原油/黄金/铜/商品/汇率等', family: '全球联动' },
  { id: 'chinese', dims: 133, label: '中国术数/历法：干支/节气/农历/月相/时辰等时间先验（原有设计保留）', family: '时间先验' },
  { id: 'time', dims: 17, label: '时间/事件：时段/交易时段/交割/宏观事件日历', family: '时间与事件' },
  { id: 'evidence.event', dims: 10, label: '事件证据：world-events/场景/事件命中未命中', family: '事件' },
  { id: 'evidence.calibration', dims: 10, label: '校准证据：预测历史校准/置信度分层', family: '校准' },
  { id: 'evidence.global', dims: 8, label: '全球证据：全球风险偏好/资金流/跨市场', family: '全球联动' },
  { id: 'evidence.memory', dims: 14, label: '经验/记忆：经验云/核心/图谱/证据', family: '经验与人性' },
  { id: 'evidence.narrative', dims: 8, label: '叙事/情绪：新闻/笔记/情绪代理', family: '情绪与叙事' },
  { id: 'evidence.history', dims: 8, label: '历史复现：相似场景/过往结果', family: '历史' },
  { id: 'evidence.fills', dims: 6, label: '真实成交反馈：滑点/费用/成交偏差', family: '执行反馈' },
  { id: 'evidence.evolution', dims: 9, label: '进化证据：版本/门控/候选表现/回滚', family: '自进化' },
]

export const MODEL_INPUT_DIM = 434
export const FACTOR_CATEGORIES = [...new Set(FACTOR_GROUPS.map(g => g.family))]
export const OPERATOR_SPACE = {
  operators: ['return', 'log_ratio', 'zscore', 'cross_section_rank', 'rolling_mean', 'rolling_std', 'rolling_corr', 'rolling_beta', 'lead_lag', 'decay_weight', 'regime_condition', 'threshold', 'interaction', 'ratio', 'imbalance', 'breadth', 'entropy', 'quantile', 'clip_tanh', 'sign', 'momentum_accel', 'vol_scaled', 'seasonal', 'residual'],
  note: '算子不是固定枚举：同一因子会按滚动窗/横截面/市场状态/交互项展开；自动搜索只更新候选，必须经过滚动留出评估门控才能落地。',
  searchSpace: '434 模型输入 × 24 类算子 × 窗口/参数网格 → 千万级候选组合；默认每轮只在 GPU 上做有预算的增量实验（max-hours/blocks），不把“全部组合”当成已训练。',
  maxExploration: '几百万–几千万组合只作为搜索空间描述；每轮实验有硬预算、固定随机种子、留出集与门控，失败可回滚。',
}

export const DATA_SOURCES = [
  { id: 'okx', role: 'primary', category: '行情/永续', note: '172 标的 1h bar、盘口/资金费率/持仓/多空比（fullmarket-live-data + D-01 采集）' },
  { id: 'binance-fapi', role: 'backup', category: '行情/衍生品', note: '永续 OI/多空账户比/top 持仓比/taker 买卖比（原有全量特征来源；限流时降级并记 mask）' },
  { id: 'bybit|kraken|coinbase', role: 'supplement', category: '行情备用', note: '现货/永续交叉校验与故障备用（不重复拉全量，按需）' },
  { id: 'yahoo-finance', role: 'primary', category: '全球资产', note: 'DXY/美债收益率/VIX/SPY/QQQ/黄金/原油/铜/半导体/全球指数等 30+ 日线' },
  { id: 'fred|us-treasury', role: 'supplement', category: '利率/宏观', note: 'FRED/美国财政部收益率曲线（作为 Yahoo 的备用/校正；不重复做主行情）' },
  { id: 'deribit', role: 'supplement', category: '期权情绪', note: 'BTC/ETH DVOL 波动率预期（原 fullmarket 衍生品证据）' },
  { id: 'alternative.me-fng', role: 'supplement', category: '情绪', note: '恐慌贪婪指数；采集失败用 last-good 并标注 stale' },
  { id: 'coingecko', role: 'supplement', category: '资金/市值', note: 'BTC 市占率/总市值/24h 成交；用于资金流与风险偏好代理' },
  { id: 'defillama', role: 'supplement', category: '链上/稳定币', note: '稳定币市值/链上 TVL 代理（原宏观特征；按需补充）' },
  { id: 'd01-memory|world|notes|fills', role: 'local', category: '人性/对手盘/成交', note: '世界事件/场景命中、经验云、笔记、策略/方法、真实成交反馈 → Evidence Fabric' },
]

export function onePaths(stateRoot = process.env.D01_STATE_DIR || join(homedir(), '.dsh', 'd01-quant')) {
  const state = join(stateRoot, 'state')
  const one = join(state, 'yuanxi', 'one')
  return {
    stateRoot, state, one, config: join(one, 'config.json'), active: join(one, 'active.json'), status: join(one, 'status.json'),
    lock: join(one, 'run.lock'), stop: join(one, 'stop.flag'), trigger: join(one, 'train.request'),
    evolution: join(one, 'evolution.jsonl'), collector: join(one, 'collector.json'), sourceCache: join(one, 'source-cache.json'),
    streamDir: join(one, 'stream'), modelsDir: join(one, 'models'), candidatesDir: join(one, 'candidates'), manifest: join(one, 'factor-manifest.json'),
    macro: join(state, 'yuanxi', 'macro'), deploy: join(state, 'yuanxi', 'macro', 'deploy.json'),
    liveStatus: join(state, 'yuanxi', 'macro', 'live', 'status.json'),
    snapshot: join(state, 'last-snapshot.json'),
  }
}

export const DEFAULT_ONE_CONFIG = {
  // 1.0.116: full-data (maxTrainBlocks=0 → v3_train "0 = all").
  // 1.0.118: one round PER DAY (1440min) after the UTC day rolls, with a much
  // shorter but still statistically valid holdout: train = all data before
  // today-6d; val = today-5d..today-4d (2 days); test = today-3d.. (3 days).
  // The old 14d gap wasted 7 days of val + 6 days of test; trainEnd now only
  // 6 days old, so recent regimes are learned ~8 days sooner and each daily
  // round gets +1 day (~2,050 rows / 12 blocks) instead of re-training the same
  // window several times a day. Full 8,500-block training has ~10x the steps
  // of the old 400-block rounds; lr is reduced 2e-4→5e-5 and epochs 4→2 so an
  // update is meaningful without the r213/r214 step-size collapse.
  enabled: true, autoPromote: true, autoDeploy: true, collectMs: 30000, trainEveryMin: 1440,
  firstTrainDelaySec: 90, maxTrainBlocks: 0, valGroups: 24, epochs: 2, maxHours: 0.5, lr: 0.00005,
  // val 2d + test 3d. 3-day test still gives ~4.6k samples / ~1k highConf /
  // 2 folds >=500 each / 4 regime buckets >=250 (verified on 2026-12-24).
  holdout: { trainEndDaysAgo: 6, valStartDaysAgo: 5, valEndDaysAgo: 4, testStartDaysAgo: 3 },
  // 1.0.97: same-row edge over alwaysDown + no regression vs active; see one-gate.mjs.
  gate: { ...DEFAULT_ONE_GATE },
}

export function readJsonSafe(file, fallback = null) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback }
}
export function writeJsonAtomic(file, value) {
  try { mkdirSync(dirname(file), { recursive: true }) } catch { /* ignore */ }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, JSON.stringify(value, null, 2))
  try { renameSync(tmp, file) } catch { try { writeFileSync(file, JSON.stringify(value, null, 2)); } catch { /* ignore */ } }
  return value
}
export function pidAlive(pid) {
  if (!Number.isFinite(Number(pid)) || Number(pid) <= 0) return false
  try { process.kill(Number(pid), 0); return true } catch { return false }
}
export function loadOneConfig(paths) {
  const saved = readJsonSafe(paths.config, {}) || {}
  return { ...DEFAULT_ONE_CONFIG, ...saved, holdout: { ...DEFAULT_ONE_CONFIG.holdout, ...(saved.holdout || {}) }, gate: { ...DEFAULT_ONE_CONFIG.gate, ...(saved.gate || {}) } }
}
/** UTC date strings for the rolling purged holdout (YYYY-MM-DD). */
export function oneHoldoutDates(config = {}, now = Date.now()) {
  const h = { trainEndDaysAgo: 6, valStartDaysAgo: 5, valEndDaysAgo: 4, testStartDaysAgo: 3, ...(config.holdout || {}) }
  const day = n => new Date(Number(now) - Number(n) * 86_400_000).toISOString().slice(0, 10)
  return {
    trainEnd: day(h.trainEndDaysAgo), valStart: day(h.valStartDaysAgo),
    valEnd: day(h.valEndDaysAgo), testStart: day(h.testStartDaysAgo),
  }
}
export function ensureOneInit(paths) {
  mkdirSync(paths.one, { recursive: true }); mkdirSync(paths.streamDir, { recursive: true }); mkdirSync(paths.modelsDir, { recursive: true }); mkdirSync(paths.candidatesDir, { recursive: true })
  if (!existsSync(paths.config)) writeJsonAtomic(paths.config, DEFAULT_ONE_CONFIG)
  if (!existsSync(paths.manifest)) writeJsonAtomic(paths.manifest, {
    model: 'YUANSHI-ONE / FullMarketNetV3 ALL', modelVersion: ONE_MODEL_VERSION, modelInputDim: MODEL_INPUT_DIM,
    factorGroups: FACTOR_GROUPS, factorCategories: FACTOR_CATEGORIES, operatorSpace: OPERATOR_SPACE, dataSources: DATA_SOURCES,
    preservedCore: ['证据先行（available_at 因果切片）', '确定性风险闸门/止损', '单写者+单tick', '先纸面后实盘', '人工保留最终否决权', '经典策略/中国术数/世界事件/经验云/成交反馈均保留为特征或决策层'],
    explain: '把 ONE 想成一个会持续学习的全市场学生：它同时看价量、盘口资金、全球市场（美元/美债/油/金/股指）、事件/情绪/对手盘/经验与真实成交反馈；每 30–60 秒把看到的东西写成结构化作息，等行情走完一个持有期后才把结果当答案；每轮只做小步再训练，像定期模拟考——考得好才允许升级，考不好保留旧模型并可回滚。',
  })
  if (!existsSync(paths.active)) {
    const ckpt = 'C:\\deepseek-harness\\fullmarket-state\\research\\v3_all_ckpt.pt'
    const report = readJsonSafe('C:\\deepseek-harness\\fullmarket-state\\research\\v3_all_report.json', {}) || {}
    const m = report.overall || {}
    writeJsonAtomic(paths.active, {
      version: ONE_MODEL_VERSION, checkpoint: ckpt, initial: true, parent: null, activatedAt: new Date().toISOString(),
      metrics: { overallAcc: m.acc ?? null, netMean: m.netMean ?? null, highConfAcc: m.highConfAcc ?? null, highConfCoverage: m.highConfCoverage ?? null, samples: m.samples ?? null },
      modelInputDim: MODEL_INPUT_DIM, architecture: 'FullMarketNetV3 ALL (434=361+73) + cross-asset attention', profiles: ['4h', '8h', '12h', '24h'], threshold: 0.02777398,
    })
  }
  return loadOneConfig(paths)
}

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null }
function median(a) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }
function mean(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null }
function sd(a) { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length) }
function pick(obj, path) { let v = obj; for (const p of path.split('.')) { if (v == null) return undefined; v = v[p] } return v }

/** Read the D-01 snapshot and global/macro cache into a causal, structured observation. */
export async function collectOneSnapshot({ paths, now = Date.now(), liveDataDir = 'C:\\deepseek-harness\\fullmarket-live-data', macroStateDir = 'C:\\deepseek-harness\\fullmarket-state', fullmarketStateDir = 'C:\\deepseek-harness\\fullmarket-state', fetchOnline = true } = {}) {
  const snap = readJsonSafe(paths.snapshot, null)
  const instruments = Array.isArray(snap?.instruments) ? snap.instruments : []
  const fields = ['price', 'pct24', 'volumeRatio', 'barRangeAtr', 'trend126', 'features.rsi', 'features.adx', 'features.atrPct', 'features.ret6', 'features.ret24', 'features.widthPctile', 'features.atrPctile', 'extras.fundingApr', 'extras.longRatio', 'extras.premiumBps', 'signal.conviction', 'signal.net', 'regime.confidence', 'control.modelConviction', 'control.classicNet']
  const factors = {}
  for (const f of fields) {
    const vals = instruments.map(i => num(pick(i, f))).filter(v => v != null)
    if (!vals.length) continue
    factors[`obs.${f}.mean`] = mean(vals); factors[`obs.${f}.median`] = median(vals); factors[`obs.${f}.std`] = sd(vals); factors[`obs.${f}.positive_share`] = vals.filter(v => v > 0).length / vals.length
  }
  const dirs = { long: 0, short: 0, flat: 0 }
  const regimes = {}
  for (const i of instruments) {
    const d = i?.signal?.direction || 'flat'; if (dirs[d] != null) dirs[d] += 1
    const r = i?.regime?.id || 'unknown'; regimes[r] = (regimes[r] || 0) + 1
  }
  const n = Math.max(1, instruments.length)
  Object.assign(factors, {
    'obs.breadth.long_share': dirs.long / n, 'obs.breadth.short_share': dirs.short / n, 'obs.breadth.flat_share': dirs.flat / n,
    'obs.breadth.long_minus_short': (dirs.long - dirs.short) / n, 'obs.breadth.net_breadth': (dirs.long - dirs.short) / n,
    'obs.breadth.instrument_count': instruments.length,
    ...Object.fromEntries(Object.entries(regimes).map(([k, v]) => [`obs.regime.${k}.share`, v / n])),
  })
  // Global/macro cache (structured last values; names retained as provenance).
  const macroFactors = {}
  for (const fname of ['macro_daily.json', 'aux_daily.json', 'full_extra.json', 'policy_daily.json']) {
    for (const dir of [macroStateDir, join(macroStateDir, 'cache'), join(macroStateDir, 'fullmarket-state', 'cache')]) {
      const fp = join(dir, fname)
      if (!existsSync(fp)) continue
      const j = readJsonSafe(fp, null); if (!j) break
      let count = 0
      const walk = (v, key, depth) => {
        if (count >= 24 || depth > 4 || v == null) return
        if (Array.isArray(v)) { const last = num(v[v.length - 1]); if (last != null) { macroFactors[`macro.${fname.replace('.json', '')}.${key}.last`] = last; count += 1 } else if (v.length && typeof v[v.length - 1] === 'object') walk(v[v.length - 1], key, depth + 1); return }
        if (typeof v === 'object') { for (const [k, x] of Object.entries(v)) { if (count >= 24) break; walk(x, `${key}.${k}`, depth + 1) } return }
        const nv = num(v); if (nv != null) { macroFactors[`macro.${fname.replace('.json', '')}.${key}`] = nv; count += 1 }
      }
      walk(j, '', 0)
      break
    }
  }
  Object.assign(factors, macroFactors)
  // Online sentiment / global / capital-flow supplements with last-good fallback.
  const cache = readJsonSafe(paths.sourceCache, {}) || {}
  const sources = []
  let fng = cache.fng || null; let global = cache.global || null
  if (fetchOnline) {
    const fetchJson = async (url, ms = 2500) => {
      const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), ms)
      try { const r = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': 'D01-ONE/1.0' } }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return await r.json() } finally { clearTimeout(timer) }
    }
    try {
      const j = await fetchJson('https://api.alternative.me/fng/?limit=1')
      const x = j?.data?.[0]; if (x) { const v = num(x.value); if (v != null) { fng = { value: v, classification: x.value_classification ?? '', ts: Number(x.timestamp) * 1000 || now, source: 'alternative.me' }; sources.push({ id: 'alternative.me-fng', ok: true }) } }
      else sources.push({ id: 'alternative.me-fng', ok: false, error: 'empty' })
    } catch (e) { sources.push({ id: 'alternative.me-fng', ok: false, error: String(e?.message ?? e).slice(0, 80), stale: Boolean(cache.fng) }) }
    try {
      const j = await fetchJson('https://api.coingecko.com/api/v3/global')
      const d = j?.data; if (d) { global = { btcDominance: num(d.market_cap_percentage?.btc), ethDominance: num(d.market_cap_percentage?.eth), totalMarketCapUsd: num(d.total_market_cap?.usd), totalVolumeUsd: num(d.total_volume?.usd), marketCapChange24h: num(d.market_cap_change_percentage_24h_usd), ts: now, source: 'coingecko' }; sources.push({ id: 'coingecko-global', ok: true }) }
      else sources.push({ id: 'coingecko-global', ok: false, error: 'empty' })
    } catch (e) { sources.push({ id: 'coingecko-global', ok: false, error: String(e?.message ?? e).slice(0, 80), stale: Boolean(cache.global) }) }
  }
  if (fng) { factors['sentiment.fng.value'] = fng.value; factors['sentiment.fng.normalized'] = (fng.value - 50) / 50; factors['sentiment.fng.stale'] = fng.ts && now - fng.ts > 48 * 3600_000 ? 1 : 0 }
  if (global) { for (const [k, v] of Object.entries({ btc_dominance: global.btcDominance, eth_dominance: global.ethDominance, total_mcap: global.totalMarketCapUsd, total_volume: global.totalVolumeUsd, mcap_change_24h: global.marketCapChange24h })) { if (v != null) factors[`capital.${k}`] = v } }
  if (Object.keys(factors).length) { factors['counterparty.funding_positive_share'] = factors['obs.extras.fundingApr.positive_share'] ?? null; factors['counterparty.long_ratio_median'] = factors['obs.extras.longRatio.median'] ?? null; factors['flow.premium_median_bps'] = factors['obs.extras.premiumBps.median'] ?? null }
  const factorCount = Object.values(factors).filter(v => v != null).length
  const ts = new Date(now).toISOString()
  const observation = {
    schema: 'yuanxi.one.observation.v1', ts, tsMs: now, source: 'D-01 snapshot + global/macro cache + supplements',
    sources: [{ id: 'd01-snapshot', ok: Boolean(snap), ageMs: snap?.ts != null ? now - snap.ts : null }, ...sources],
    instrumentCount: instruments.length, factorCount, factors, global: { fng, market: global },
    freshness: { snapshotAgeMs: snap?.ts != null ? now - snap.ts : null, refresh: readJsonSafe(join(liveDataDir, 'refresh_status.json'), null)?.lastRunAt ?? null },
    trainingUse: 'observation archive for regime/context/audit; GPU labels come only from closed bars/outcomes (no look-ahead).',
  }
  return { observation, cache: { ...cache, fng, global, updatedAt: ts } }
}

/** Append one observation; retains ~7 days / bounded file size. */
export async function collectAndStore({ paths, ...opts } = {}) {
  ensureOneInit(paths)
  const { observation, cache } = await collectOneSnapshot({ paths, ...opts })
  const day = observation.ts.slice(0, 10)
  const file = join(paths.streamDir, `${day}.jsonl`)
  appendFileSync(file, JSON.stringify(observation) + '\n')
  writeJsonAtomic(paths.sourceCache, cache)
  const prev = readJsonSafe(paths.collector, {}) || {}
  const collector = { ...prev, lastCollectAt: observation.ts, lastCollectMs: Date.now(), observations: (prev.observations || 0) + 1, factorCount: observation.factorCount, snapshotAgeMs: observation.freshness.snapshotAgeMs, sources: observation.sources, global: observation.global, lastFile: file }
  writeJsonAtomic(paths.collector, collector)
  return { observation, collector }
}

export function readEvolution(paths, limit = 12) {
  try {
    return readFileSync(paths.evolution, 'utf8').trim().split('\n').filter(Boolean).slice(-limit).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  } catch { return [] }
}

export function oneStatusView(stateRoot) {
  const paths = onePaths(stateRoot)
  const config = existsSync(paths.config) ? loadOneConfig(paths) : DEFAULT_ONE_CONFIG
  const active = readJsonSafe(paths.active, null)
  const status = readJsonSafe(paths.status, {}) || {}
  const collector = readJsonSafe(paths.collector, {}) || {}
  const alive = pidAlive(status.pid)
  return {
    ok: true, model: 'YUANSHI-ONE', modelVersion: active?.version ?? ONE_MODEL_VERSION, modelInputDim: MODEL_INPUT_DIM,
    architecture: active?.architecture ?? 'FullMarketNetV3 ALL (434=361+73) + cross-asset attention', profiles: active?.profiles ?? ['4h', '8h', '12h', '24h'], threshold: active?.threshold ?? null,
    factorGroups: FACTOR_GROUPS, factorCategories: FACTOR_CATEGORIES, operatorSpace: OPERATOR_SPACE, dataSources: DATA_SOURCES,
    config, enabled: config.enabled !== false, running: alive && status.state === 'running', pid: alive ? status.pid : null,
    state: alive ? (status.state ?? 'running') : (config.enabled === false ? 'disabled' : 'stopped'), active,
    collector: { lastCollectAt: collector.lastCollectAt ?? null, observations: collector.observations ?? 0, factorCount: collector.factorCount ?? null, snapshotAgeMs: collector.snapshotAgeMs ?? null, sources: collector.sources ?? [], global: collector.global ?? null },
    training: { state: status.training ?? 'idle', lastTrainAt: status.lastTrainAt ?? null, nextTrainAt: status.nextTrainAt ?? null, lastRound: status.lastRound ?? null, lastError: status.lastError ?? null, lastGate: status.lastGate ?? null, lastResult: status.lastResult ?? null, startedAt: status.startedAt ?? null, rounds: status.rounds ?? 0 },
    evolution: readEvolution(paths, 12),
    liveLoop: (() => { const ls = readJsonSafe(paths.liveStatus, null); return ls ? { running: Boolean(ls.running), state: ls.state ?? null, lastTickAt: ls.lastTickAt ?? null, lastError: ls.lastError ?? null, modelVersion: ls.modelVersion ?? null } : null })(),
    explain: 'ONE 是一个“会持续学习的全市场学生”：把价量、盘口资金、全球市场、事件/情绪/对手盘/经验与成交反馈统一成 434 个输入；每 30–60 秒观察并结构化存档，等持有期走完才把结果当答案；定期在 GPU 上小步再训练，用最新留出窗口评估，过门才自动升级并保留旧版回滚。它不是稳赚保证；越运行数据越多，是否变强以滚动评估为准。',
    note: '单一模型：FullMarketNetV3 ALL（434 = 全市场 v2 361 + 证据 73；含 attention / 中国术数 / 全球宏观 / 事件 / 经验 / 成交反馈）；其它历史模型不再作为可选模型展示。核心设计（证据先行、风险闸门、单写者/tick、纸面优先、人工最终否决、经典策略层）保留。',
    updatedAt: new Date().toISOString(),
  }
}

/**
 * 1.0.125: next scheduled training time that survives worker restarts/pause.
 * Keep a future stored nextTrainAt or lastTrainAt + trainEveryMin; only use
 * firstTrainDelaySec for a first-ever run or when the schedule is already past.
 */
export function preservedNextTrainAt({ priorNextAt = null, priorLastTrainAt = null, trainEveryMin = 1440, firstTrainDelaySec = 90, now = Date.now() } = {}) {
  const everyMs = Math.max(1, Number(trainEveryMin || 30)) * 60_000
  const prevNext = Date.parse(priorNextAt || '') || 0
  const prevLast = Date.parse(priorLastTrainAt || '') || 0
  const dueFromLast = prevLast ? prevLast + everyMs : 0
  const firstAt = now + Math.max(10, Number(firstTrainDelaySec || 90)) * 1000
  const nextAt = Math.max(firstAt, prevNext > now ? prevNext : 0, dueFromLast > now ? dueFromLast : 0)
  return { nextAt, everyMs, preserved: prevNext > now || dueFromLast > now, source: prevNext > now ? 'stored_next' : dueFromLast > now ? 'last_plus_interval' : 'first_delay' }
}

export { readFileSync, existsSync, copyFileSync, mkdirSync, statSync, readdirSync, writeFileSync, appendFileSync }
