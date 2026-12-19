/**
 * task-56: plain-language decision explanation layer (explain.js).
 *
 * Pure unit tests over trace-shaped fixtures modelled on REAL ring entries
 * (AMZN hold/close, BTC blocked data_degraded, NVDA watch, AVGO rejected,
 * legacy/covered skip) plus fixtures for cases not present in the current ring
 * (lowConf, cooldown, open, world/frozen blocks, v3 evidence zero/partial).
 * No state is written; the real default state is never touched. The traceView
 * integration test uses an isolated D01_STATE_DIR.
 *
 * Run: node --test tests/yuanxi-trace-explain.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const NOW = 1797596000000 // 2026-12-18T12:13:20Z
const SLOT = 1797595200000
const E = await import('../packages/d01-quant/quant/yuanxi/explain.js')

// ---------------------------------------------------------------------------
// fixtures (deep-merged over a safe base; shapes mirror trace.js output)
// ---------------------------------------------------------------------------
const isObj = v => v != null && typeof v === 'object' && !Array.isArray(v)
function merge(a, b) {
  if (!isObj(a) || !isObj(b)) return b === undefined ? a : b
  const out = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = isObj(v) && isObj(a[k]) ? merge(a[k], v) : v
  return out
}

function baseTrace(over = {}) {
  const base = {
    schema: 'd01.yuanxi.decision-trace.v1', id: 'trc_test', ts: NOW, asOf: NOW, tickTs: NOW - 1000,
    snapshotAgeMs: 1000, slotMs: SLOT, profile: '4h|1', key: 'BTCUSDT', label: 'BTC', market: 'crypto', kind: 'perp',
    action: 'blocked', reasonCode: 'data_degraded', reason: '行情数据降级（degraded）', live: true,
    inputs: {
      price: 44495.9, lastBar: { ts: NOW - 60_000, open: 44400, high: 44600, low: 44300, close: 44495.9, volume: 100 },
      barsQuality: 'degraded',
      market: { regime: 'trendDown', regimeLabel: '趋势下行', worldScore: 0.3187, worldScale: 1.0113, worldBlock: false, flow: { score: 0.12, breadth: 0.65, side: '多头扩散', sniperRisk: '高' } },
      worldEvents: { score: -0.0116, count: 45, confirmed: 45, top: [{ id: 'ev1', title: '某事件', layer: 'liquidity', direction: 'neutral', probability: 0.6 }] },
      memory: { available: true, regime: 'trendDown', exact: true, samples: 18, winRate: null, expectancy: null, quality: 'ok', constraints: [] },
      experiences: { total: 3, recent: [{ id: 'e1', title: 't', status: 'candidate' }] },
      notes: { matched: 0, total: 0, recent: [] },
      evidence: { available: false, source: 'model_report_contract_only', featureGroups: null, evidenceDim: null, allEvidence: false, inputDim: null, coverage: null },
      featureContract: { name: 'market', featureSet: 'market', evidenceDim: null, allEvidence: false, inputDim: 434, groups: null },
      classic: { direction: 'flat', conviction: 0.128, net: 0.128, threshold: 0.264, regime: 'trendDown', topContributions: [] },
      fastPath: false, llm: { enabled: false, vetoed: false, adjust: null, adjustIgnored: null },
    },
    model: {
      present: true, valid: false, covered: true, version: null, family: 'market', predictionId: null,
      direction: 'flat', conviction: 0, net: null, size: null, modelNet: 0, confidence: null, threshold: 0.1433,
      highConf: null, probUp: null, probDown: null, probFlat: null, probSource: null, entryMs: SLOT, validUntilMs: null,
      stale: true, staleReason: 'no_valid_forecast', attention: { available: false, weights: null }, attribution: 'model_output_only',
    },
    arbitration: {
      mode: 'model_primary', legacy: false, engine: 'yuanxi', driver: 'flat',
      classic: { direction: null, conviction: null, net: null, threshold: null },
      model: { direction: 'flat', conviction: 0, signed: 0, modelNet: 0 },
      agree: null, conflict: 'none', conflictAction: 'flat', agreeBoost: 1, conflictSize: 0.5,
      classicVetoConviction: 0.5, modelVetoConfidence: 0, riskMultiplier: 1, effectiveSize: null, score: null,
      weights: null, fallback: 'flat', modelLead: false, vetoed: false, summary: '模型为主（可回退经典）；空仓观望；模型无效 → 空仓(stalePolicy)',
    },
    risk: {
      riskBudget: null, riskBudgetSource: 'unavailable', riskBudgetEstimate: 0.06, riskPerTradePct: 1, bias: null,
      configBias: 1, riskMultiplier: 1, effectiveBias: 1, cappedBy: null, atr: 447.93, leverage: 10,
      portfolio: { ok: true, block: false, scale: 1, notional: 0, notionalPct: 0, heat: 0, heatPct: 0, limits: {}, reasons: [] },
      world: { score: 0.3187, scale: 1.0113, block: false, blockReasons: [] }, frozen: false, frozenBy: null,
      sessionRisk: 0.8, sniperRisk: '高', riskMonitor: { group: 'neutral', level: 'low', action: 'off', summary: '未触发风险规则', triggers: [] },
      blockReasons: [{ code: 'data_degraded', reason: '行情数据降级（degraded）' }], explain: null,
    },
    plan: { present: false, source: 'none', direction: null, entry: null, stop: null, target1: null, target2: null, stopDistance: null, atr: 447.93, leverage: 10, planSource: null, explain: null, planExplain: null },
    execution: {
      session: { runId: 'run-test', status: 'running', startedAt: NOW - 3600_000, trades: 0, closedTrades: 0, opens: 0, positionsCount: 0, maxTrades: 40, goals: {}, asOf: NOW, serverNow: NOW },
      position: null, positionSource: null, order: null, events: [], cooldown: null, lastTrade: null,
      counts: { opens: 0, trades: 0, closedTrades: 0, maxTrades: 40, positionsCount: 0 },
    },
    outputs: { action: 'blocked', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'data_degraded', reason: '行情数据降级（degraded）' },
    updates: { derived: true, note: '未开仓', positionBefore: null, positionAfter: null, positionChanged: false, opensDelta: null, tradesDelta: null, equityDelta: null },
    attribution: { kind: 'auditable_io_chain_not_llm_cot', modelOutputOnly: true, attentionAvailable: false },
  }
  return merge(base, over)
}

const LONG_POSITION = {
  side: 'long', qty: 0.03, entry: 260.18, lastPrice: 260.32, mark: 260.32, unrealised: 0, pnl: 0,
  notional: 7.8054, margin: 0.78054, leverage: 10, stop: 258.838802, target1: 262.996516, target2: 264.968076,
  openedAt: NOW - 1800_000, inherited: false, riskBudget: 0.3, cappedBy: 'gross-cap',
  planExplain: '风险预算 0.3 U · 止损距离 7553.1205 · 手数 0.0344467 · 名义 8.96 U（10x） · 总敞口上限命中（上限 8.96 U）',
  bias: 1, planSource: 'auto', regime: 'trendUp',
}

const holdTrace = () => baseTrace({
  id: 'trc_hold', key: 'AMZNUSDT', label: 'AMZN', market: 'us', kind: 'perp', action: 'hold', reasonCode: 'position_open',
  reason: '已有多持仓（0.0300 @ 260.18），继续持有；止损 258.84 / 目标 263.00；信号方向=flat；未触发退出阈值，继续持有',
  inputs: {
    price: 260.32, barsQuality: 'live',
    market: { regime: 'trendUp', regimeLabel: '趋势上行', worldScore: 0.3187, flow: { score: 0.12, breadth: 0.65, side: '多头扩散' } },
    worldEvents: { score: -1, count: 1, confirmed: 1, top: [{ id: 'e', title: '欧盟拟收紧流媒体欧洲内容配额规定', layer: 'policy', direction: 'bearish', probability: 0.6 }] },
    memory: { available: true, regime: 'trendUp', exact: true, samples: 15, winRate: 0, expectancy: null, quality: 'ok', constraints: [] },
    featureContract: { name: 'base', evidenceDim: null, allEvidence: false },
    classic: { direction: 'flat', conviction: 0.242, net: 0.242, threshold: 0.264, topContributions: [
      { id: 'trend', family: 'trend', direction: 1, side: 'long', score: 0.758, weight: 1, strength: 0.6, reason: 'trendRiding' },
      { id: 'capital', family: 'flow', direction: 1, side: 'long', score: 0.429, weight: 1, strength: 0.5, reason: 'followInflow' },
      { id: 'event', family: 'event', direction: -1, side: 'short', score: -0.36, weight: 1, strength: 0.4, reason: 'confirmedEventBias' },
    ] },
  },
  model: { present: false, valid: false, covered: false, family: 'macro', direction: null, confidence: null, threshold: 0.2062, net: null, probUp: null, probDown: null, probFlat: null, stale: false, staleReason: null },
  arbitration: {
    mode: 'legacy', legacy: true, engine: 'classic', driver: 'flat',
    classic: { direction: 'flat', conviction: 0.242, net: 0.242, threshold: 0.264 }, model: { direction: null, conviction: null, signed: null, modelNet: null },
    agree: null, conflict: null, conflictAction: null, riskMultiplier: 1, effectiveSize: null, fallback: null,
    summary: '旧语义：非 covered 走经典执行（legacy）',
  },
  risk: {
    riskBudget: 0.3, riskBudgetSource: 'position', riskBudgetEstimate: null, bias: 1, effectiveBias: 1, riskMultiplier: 1,
    cappedBy: 'gross-cap', atr: 0.952184, leverage: 10, blockReasons: [],
    world: { score: 0.3187, scale: 1.0113, block: false, blockReasons: [] },
  },
  plan: { present: true, source: 'position', direction: 'long', entry: 260.18, stop: 258.838802, target1: 262.996516, target2: 264.968076, stopDistance: 1.341198, atr: 0.952184, leverage: 10, planSource: 'auto' },
  execution: {
    position: LONG_POSITION, positionSource: 'this-run', order: { clientOrderId: 'd01open', status: 'filled', side: 'BUY', qty: 0.03, filledQty: 0.03, avgPrice: 260.18, price: 260.18, fee: 0.0039, slippageBps: 0, fills: [] },
    lastTrade: { ts: NOW - 1800_000, action: 'open', side: 'long', qty: 0.03, price: 260.18, pnl: null, fee: 0.0039, reason: 'regime:trendUp', status: 'filled' },
    session: { runId: 'run-test', status: 'running', startedAt: NOW - 3600_000, trades: 1, closedTrades: 1, opens: 2, positionsCount: 1, maxTrades: 99999 },
    counts: { opens: 2, trades: 1, closedTrades: 1, maxTrades: 99999, positionsCount: 1 },
  },
  outputs: { action: 'hold', direction: 'long', size: null, open: false, orderStatus: 'filled', reasonCode: 'position_open', reason: 'hold' },
})

const watchTrace = () => baseTrace({
  id: 'trc_watch', key: 'NVDAUSDT', label: 'NVDA', market: 'us', action: 'watch', reasonCode: 'below_threshold',
  reason: '经典净分 0.13 / 阈值 0.26 未达入场门槛，观望',
  inputs: {
    price: 136.97, barsQuality: 'live', worldEvents: { score: -0.8589, count: 4, confirmed: 4, top: [] },
    memory: { available: false, note: 'memory_core 无该标的记录' }, featureContract: { name: 'base', evidenceDim: null, allEvidence: false },
    classic: { direction: 'flat', conviction: 0.128, net: 0.128, threshold: 0.264, regime: 'trendUp', topContributions: [
      { id: 'trend', direction: 1, side: 'long', score: 0.555, reason: 'trendRiding' },
      { id: 'capital', direction: 1, side: 'long', score: 0.507, reason: 'followInflow' },
      { id: 'event', direction: -1, side: 'short', score: -0.343, reason: 'confirmedEventBias' },
    ] },
  },
  model: { present: false, valid: false, covered: false, family: 'macro', direction: null, confidence: null, threshold: 0.2062, net: null, probUp: null, probDown: null, probFlat: null },
  arbitration: { mode: 'legacy', legacy: true, engine: 'classic', driver: 'flat', classic: { direction: 'flat', conviction: 0.128, net: 0.128, threshold: 0.264 }, model: { direction: null, conviction: null, signed: null, modelNet: null }, agree: null, conflict: null, conflictAction: null, riskMultiplier: 1, effectiveSize: null, fallback: null },
  risk: { riskBudget: null, riskBudgetEstimate: 0.06, atr: 1.3964, leverage: 10, blockReasons: [], world: { score: 0.3187, block: false, blockReasons: [] } },
  output: undefined,
  outputs: { action: 'watch', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'below_threshold', reason: 'below' },
})

const legacyCoveredTrace = () => baseTrace({
  id: 'trc_legacy', key: 'BTCUSDT', label: 'BTC', action: 'skip', reasonCode: 'model_unavailable', reason: '模型无有效信号（no_valid_forecast）',
  inputs: { barsQuality: 'live', featureContract: { name: 'base', evidenceDim: null, allEvidence: false }, classic: { direction: 'flat', conviction: 0.214, net: -0.214, threshold: 0.264, topContributions: [
    { id: 'trend', direction: -1, side: 'short', score: -0.7, reason: 'trendRiding' },
    { id: 'breakout', direction: -1, side: 'short', score: -0.262, reason: 'pressureOnLow' },
    { id: 'shock', direction: 0, side: null, score: 0, reason: 'calm' },
  ] } },
  model: { present: true, valid: false, covered: true, family: 'macro', direction: 'flat', conviction: 0.1819, confidence: null, threshold: 0.2062, net: null, stale: true, staleReason: 'no_valid_forecast', probUp: null, probDown: null, probFlat: null },
  arbitration: { mode: 'legacy', legacy: true, engine: 'yuanxi', driver: 'flat', classic: { direction: 'flat', conviction: 0.214, net: -0.214, threshold: 0.264 }, model: { direction: 'flat', conviction: 0.1819, signed: null, modelNet: null }, agree: null, conflict: null, conflictAction: null, riskMultiplier: 1, effectiveSize: null, fallback: null },
  risk: { riskBudget: null, riskBudgetEstimate: 0.06, atr: 447.93, leverage: 10, blockReasons: [], world: { score: 0.3187, block: false, blockReasons: [] } },
  outputs: { action: 'skip', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'model_unavailable', reason: 'no_valid_forecast' },
})

const rejectedTrace = () => baseTrace({
  id: 'trc_reject', key: 'AVGOUSDT', label: 'AVGO', market: 'us', action: 'rejected', reasonCode: 'order_rejected',
  reason: '订单 rejected：OKX 最小 0.01 张（约 0.0100 AVGO），当前分配不足（d01d72f0db00ad44db69cf974b098ada）',
  inputs: {
    price: 389.05, barsQuality: 'degraded', featureContract: { name: 'market', evidenceDim: null, allEvidence: false },
    classic: { direction: 'flat', conviction: 0.1028, net: 0.1028, threshold: 0.24, regime: 'shock', topContributions: [
      { id: 'capital', direction: 1, side: 'long', score: 0.372, reason: 'followInflow' },
      { id: 'breakout', direction: 1, side: 'long', score: 0.207, reason: 'breakoutVolume' },
      { id: 'trend', direction: 0, side: null, score: 0, reason: 'noTrend' },
    ] },
  },
  model: { present: true, valid: false, covered: true, family: 'market', direction: 'flat', confidence: null, threshold: 0.1433, net: null, stale: true, staleReason: 'no_valid_forecast', probUp: null, probDown: null, probFlat: null },
  arbitration: { mode: 'model_primary', legacy: false, engine: 'yuanxi', driver: 'flat', classic: { direction: 'flat', conviction: 0.1028, net: 0.1028, threshold: 0.24 }, model: { direction: 'flat', conviction: 0, signed: 0, modelNet: 0 }, agree: null, conflict: 'none', conflictAction: 'flat', riskMultiplier: 1, effectiveSize: null, score: null, fallback: 'flat', vetoed: false },
  risk: { riskBudget: null, riskBudgetEstimate: 0.06, atr: 19.3564, leverage: 10, blockReasons: [{ code: 'data_degraded', reason: '行情数据降级（degraded）' }], world: { score: 0.3187, block: false, blockReasons: [] } },
  execution: {
    position: null, order: { clientOrderId: 'd01d72f0db00ad44db69cf974b098ada', status: 'rejected', side: 'BUY', qty: 0.0100, filledQty: 0, avgPrice: null, price: 389.05, fee: null, error: 'OKX 最小 0.01 张（约 0.0100 AVGO），当前分配不足', reason: 'entry' },
    session: { runId: 'run-test', status: 'running', startedAt: NOW - 3600_000, trades: 0, opens: 0, positionsCount: 0, maxTrades: 40 },
  },
  outputs: { action: 'rejected', direction: 'flat', size: null, open: false, orderStatus: 'rejected', reasonCode: 'order_rejected', reason: 'rejected' },
})

function withModelValid(trace, over = {}) {
  const model = merge({
    present: true, valid: true, covered: true, family: 'market', version: 'ys-macro-fullmarket-test',
    direction: 'long', conviction: 0.25, net: 0.5, size: 0.03, modelNet: 0.5, confidence: 0.18, threshold: 0.1433,
    highConf: true, probUp: 0.68, probDown: 0.32, probFlat: null, probSource: 'binary_up_down', stale: false, staleReason: null,
  }, over)
  return merge(trace, { model })
}

// ---------------------------------------------------------------------------
// 1. rules table
// ---------------------------------------------------------------------------
const TRACE_ACTIONS = ['open', 'hold', 'watch', 'skip', 'blocked', 'close', 'rejected', 'cooldown', 'waiting']
const TRACE_REASON_CODES = [
  'entry', 'position_open', 'low_confidence', 'model_unavailable', 'no_forecast', 'awaiting_live', 'model_expired',
  'version_mismatch', 'model_flat', 'classic_flat', 'below_threshold', 'blend_below_threshold', 'conflict_flat',
  'not_executed', 'not_opened', 'order_pending', 'order_rejected', 'cooldown', 'session_not_running',
  'data_degraded', 'risk_frozen', 'world_block', 'portfolio_block', 'manual_close', 'closed_stop_loss',
  'closed_take_profit', 'closed_trail', 'closed_risk', 'closed_flip', 'closed_other', 'other',
]
const RING_REASONS = ['trendRiding', 'followInflow', 'insideRange', 'confirmedEventBias', 'calm', 'noTrend', 'pressureOnLow', 'pullbackToEma', 'capitulationBounce', 'pressureOnHigh', 'breakoutVolume', 'breakout']
const CONTROL_MODES = ['legacy', 'classic_only', 'model_only', 'model_primary', 'model_primary_classic_aux', 'classic_primary_model_aux', 'blend', 'shadow_model', 'shadow_classic']

test('rules: actions / reasonCodes / controlModes / factors / blocks / evidence / families / glossary are complete and bilingual', () => {
  const R = E.TRANSLATION_RULES
  assert.equal(R.version, 'trace-language.v1')
  assert.deepEqual([...R.locales].sort(), ['en', 'zh'])
  for (const a of TRACE_ACTIONS) {
    assert.ok(R.actions[a], `action ${a}`)
    for (const l of ['zh', 'en']) {
      assert.ok(R.actions[a].label[l] && R.actions[a].plain[l], `action ${a} ${l}`)
      assert.ok(['ok', 'info', 'warn', 'bad'].includes(R.actions[a].tone), `tone ${a}`)
    }
  }
  for (const c of TRACE_REASON_CODES) {
    assert.ok(R.reasonCodes[c], `reasonCode ${c}`)
    for (const l of ['zh', 'en']) assert.ok(R.reasonCodes[c].label[l] && R.reasonCodes[c].plain[l], `reason ${c} ${l}`)
  }
  // every reason code the current ring emits is covered (from real state audit 2026-12-18)
  for (const c of ['position_open', 'data_degraded', 'model_unavailable', 'below_threshold', 'order_rejected', 'closed_other']) assert.ok(R.reasonCodes[c], c)
  for (const m of CONTROL_MODES) {
    assert.ok(R.controlModes[m], `controlMode ${m}`)
    for (const l of ['zh', 'en']) assert.ok(R.controlModes[m].label[l] && R.controlModes[m].plain[l], `mode ${m} ${l}`)
  }
  for (const r of RING_REASONS) assert.ok(R.factorReasons[r], `factor reason ${r}`)
  const ids = ['trend', 'breakout', 'reversion', 'shock', 'funding', 'event', 'capital', 'antiQuant', 'chan']
  for (const i of ids) assert.ok(R.factorIds[i], `factor id ${i}`)
  for (const b of ['data_degraded', 'risk_frozen', 'world_block', 'portfolio_block', 'order_pending', 'gross-cap', 'symbol-cap', 'min_notional', 'min_lot', 'available']) {
    assert.ok(R.riskBlocks[b], `riskBlock ${b}`)
    for (const l of ['zh', 'en']) assert.ok(R.riskBlocks[b].label[l] && R.riskBlocks[b].plain[l], `block ${b} ${l}`)
  }
  assert.deepEqual(R.evidenceGroupOrder, ['event', 'calibration', 'global', 'memory', 'narrative', 'history', 'fills', 'evolution'])
  for (const g of R.evidenceGroupOrder) {
    assert.ok(R.evidenceGroups[g], `evidenceGroup ${g}`)
    for (const l of ['zh', 'en']) assert.ok(R.evidenceGroups[g].label[l] && R.evidenceGroups[g].what[l] && R.evidenceGroups[g].coverageNote[l], `evidence ${g} ${l}`)
  }
  for (const f of ['macro', 'fullmarket_v2', 'fullmarket_v3', 'mtf']) {
    assert.ok(R.modelFamilies[f], `family ${f}`)
    for (const l of ['zh', 'en']) assert.ok(R.modelFamilies[f].label[l] && R.modelFamilies[f].plain[l], `family ${f} ${l}`)
  }
  assert.equal(R.modelFamilies.fullmarket_v3.evidenceUsed, true)
  assert.equal(R.modelFamilies.fullmarket_v2.evidenceUsed, false)
  assert.equal(R.modelFamilies.macro.evidenceUsed, false)
  for (const k of ['probability', 'prob_up', 'prob_down', 'prob_flat', 'confidence', 'threshold', 'high_conf', 'net', 'conviction', 'threshold_classic', 'world_score', 'event_bias', 'atr', 'stop_distance', 'r_multiple', 'risk_budget', 'capped_by', 'leverage', 'evidence_mask', 'attention', 'data_degraded', 'control_mode', 'legacy', 'factor', 'evidence_zero', 'prob_not_certainty']) {
    assert.ok(R.glossary[k], `glossary ${k}`)
    for (const l of ['zh', 'en']) assert.ok(R.glossary[k].label[l] && R.glossary[k].plain[l], `glossary ${k} ${l}`)
  }
})

test('translate helpers: known, alias, unknown humanised (never invented)', () => {
  assert.equal(E.translateAction('hold', 'zh').label, '继续持有')
  assert.equal(E.translateAction('hold', 'en').label, 'Hold')
  assert.equal(E.translateAction('mystery_action', 'zh').known, false)
  assert.match(E.translateAction('mystery_action', 'en').label, /Mystery action/)
  assert.equal(E.translateReasonCode('position_open', 'zh').known, true)
  assert.equal(E.translateReasonCode('lowConf', 'zh').known, true, 'alias lowConf → low_confidence')
  assert.equal(E.translateReasonCode('lowConf', 'zh').label, E.translateReasonCode('low_confidence', 'zh').label)
  assert.equal(E.translateReasonCode('brand_new_code', 'zh').known, false)
  assert.match(E.translateReasonCode('brand_new_code', 'en').plain, /Unregistered reason code/)
  assert.match(E.translateReasonCode('brand_new_code', 'zh').plain, /不编造含义/)
  assert.equal(E.translateReasonCode('no_valid_forecast', 'zh').known, true)
  // factors: real ring shapes
  assert.equal(E.translateFactor({ id: 'trend', reason: 'trendRiding', direction: 1, side: 'long', score: 0.758 }, 'zh', { rank: 0 }), '趋势跟随说多（+0.76，最强）')
  assert.equal(E.translateFactor({ id: 'trend', reason: 'trendRiding', direction: -1, side: 'short', score: -0.7 }, 'zh', { rank: 0 }), '趋势跟随说空（-0.70，最强）')
  assert.equal(E.translateFactor({ id: 'shock', reason: 'calm', direction: 0, side: null, score: 0 }, 'zh'), '冲击/事件（平静）（中性）')
  assert.match(E.translateFactor({ id: 'trend', reason: 'trendRiding', direction: -1, side: 'short', score: -0.7 }, 'en', { rank: 0 }), /Trend following leans short \(-0\.70, strongest\)/)
  const unknown = E.translateFactor({ id: 'mysteryFactor', reason: 'warpDrive', direction: 1, side: 'long', score: 0.4 }, 'zh')
  assert.match(unknown, /未登记因子/)
  assert.match(unknown, /Warp Drive/)
  assert.doesNotMatch(unknown, /趋势|突破|资金/) // no fabricated meaning
  assert.match(E.translateFactor({ id: 'warpDrive' }, 'en'), /unregistered factor/)
  assert.match(E.translateFactor({}, 'zh'), /未命名因子/)
})

// ---------------------------------------------------------------------------
// 2. general invariants
// ---------------------------------------------------------------------------
const FIXTURES = [
  ['hold', holdTrace], ['watch', watchTrace], ['legacyCovered', legacyCoveredTrace], ['rejected', rejectedTrace],
]

function checkShape(ex, { locale = 'zh', label = 'trace' } = {}) {
  assert.equal(ex.version, 'trace-language.v1', label)
  assert.equal(ex.schema, 'd01.yuanxi.decision-explain.v1', label)
  assert.equal(ex.locale, locale, label)
  assert.ok(ex.headline && ex.headline.length > 8, `${label} headline`)
  assert.ok(ex.summary && ex.summary.length > 8, `${label} summary`)
  assert.equal(ex.plain, ex.summary, `${label} plain alias`)
  assert.ok(Array.isArray(ex.steps) && ex.steps.length === 5, `${label} 5 steps`)
  assert.deepEqual(ex.steps.map(s => s.key), ['inputs', 'model', 'arbitration', 'risk', 'execution'], `${label} step order`)
  for (const s of ex.steps) {
    assert.ok(s.title && s.text, `${label} step ${s.key} text`)
    assert.ok(['ok', 'info', 'warn', 'bad'].includes(s.tone), `${label} step tone`)
    assert.ok(Array.isArray(s.refs) && s.refs.length > 0, `${label} step refs`)
  }
  assert.ok(ex.verdict && ex.verdict.action && ex.verdict.label && ex.verdict.plain, `${label} verdict`)
  assert.ok(['ok', 'info', 'warn', 'bad'].includes(ex.verdict.tone), `${label} verdict tone`)
  assert.ok(Array.isArray(ex.whyNot), `${label} whyNot`)
  assert.ok(Array.isArray(ex.warnings), `${label} warnings`)
  for (const w of ex.warnings) {
    assert.ok(w.code && w.text, `${label} warning fields`)
    assert.ok(['info', 'warn', 'critical'].includes(w.severity), `${label} warning severity`)
  }
  assert.deepEqual(ex.warningTexts, ex.warnings.map(w => w.text), `${label} warningTexts`)
  assert.ok(ex.evidenceNote && ex.evidenceNote.length > 20, `${label} evidenceNote`)
    assert.match(ex.attributionNote, locale === 'en' ? /not an LLM inner monologue|attention|generative/i : /不包含生成式推理文本|注意力权重/, `${label} attributionNote`)
  assert.match(ex.attributionNote, locale === 'en' ? /attention/ : /注意力权重/, `${label} attention note`)
  assert.ok(Array.isArray(ex.glossary) && ex.glossary.length >= 8, `${label} glossary`)
  assert.deepEqual(ex.glossaryTerms, ex.glossary.map(g => g.key), `${label} glossaryTerms`)
  for (const g of ex.glossary) { assert.ok(g.key && g.label && g.plain && g.technical, `${label} glossary entry`) }
  assert.ok(ex.dataQuality && typeof ex.dataQuality.dataDegraded === 'boolean', `${label} dataQuality`)
  assert.equal(ex.generatedAt, NOW, `${label} generatedAt`)
  assert.ok(ex.meta && ex.meta.traceTs != null, `${label} meta`)
  // no broken interpolation anywhere in the whole object
  const raw = JSON.stringify(ex)
  assert.doesNotMatch(raw, /undefined|NaN|\[object Object\]/, `${label} broken token`)
  assert.doesNotMatch(raw, /null\s*%|null U|null 分|nullx/, `${label} null interpolation`)
  return ex
}

for (const [name, make] of FIXTURES) {
  test(`invariants (zh): ${name}`, () => {
    const ex = checkShape(E.explainTrace(make(), { locale: 'zh', now: NOW }), { locale: 'zh', label: name })
    assert.ok(ex.evidenceNote.includes('注意力权重'))
  })
  test(`invariants (en): ${name} — no CJK leaks, natural English`, () => {
    const ex = checkShape(E.explainTrace(make(), { locale: 'en', now: NOW }), { locale: 'en', label: name })
    const human = [ex.headline, ex.summary, ...ex.steps.map(s => `${s.title} ${s.text}`), ...ex.whyNot, ...ex.warnings.map(w => w.text), ex.evidenceNote, ex.attributionNote, ex.verdict.label, ex.verdict.plain, ...ex.glossary.map(g => `${g.label} ${g.plain} ${g.technical}`), ex.dataQuality.note].join('\n')
    assert.doesNotMatch(human, /[\u4e00-\u9fff]/, `${name} en has CJK`)
    assert.doesNotMatch(human, /undefined|NaN|null/)
  })
}

// ---------------------------------------------------------------------------
// 3. scenario-specific copy
// ---------------------------------------------------------------------------
test('hold AMZN: headline/summary answer "what now", keeps real numbers, explains why not add/sell', () => {
  const ex = E.explainTrace(holdTrace(), { locale: 'zh', now: NOW })
  assert.match(ex.headline, /AMZN 继续持有/)
  assert.match(ex.headline, /0\.03/)
  assert.match(ex.headline, /258\.84/)
  assert.match(ex.headline, /263\.00/)
  assert.equal(ex.action, 'hold')
  assert.equal(ex.verdict.tone, 'ok')
  assert.match(ex.summary, /入场 260\.18/)
  assert.match(ex.summary, /现价 260\.32/)
  assert.match(ex.summary, /风险预算 0\.3 U/)
  assert.match(ex.summary, /10 倍杠杆/)
  assert.match(ex.summary, /2\.10 倍风险回报/)
  const why = ex.whyNot.join('\n')
  assert.match(why, /为什么不加仓/)
  assert.match(why, /为什么不卖出/)
  // risk step carries the cappedBy and ATR in plain words; no cross-session mixing
  const riskTxt = ex.steps.find(s => s.key === 'risk').text
  assert.match(riskTxt, /总敞口上限/)
  assert.match(riskTxt, /gross-cap/)
  assert.match(riskTxt, /ATR/)
  assert.match(riskTxt, /0\.52%/)
  assert.match(riskTxt, /7\.81 U/)
  // leverage warning present (real risk, not hidden)
  const lev = ex.warnings.find(w => w.code === 'leverage_risk')
  assert.ok(lev, 'leverage warning')
  assert.match(lev.text, /10 倍杠杆/)
  // arbitration step: legacy explained + classic top3 in everyday words
  const arbTxt = ex.steps.find(s => s.key === 'arbitration').text
  assert.match(arbTxt, /旧行为/)
  assert.match(arbTxt, /趋势跟随说多（\+0\.76，最强）/)
  assert.match(arbTxt, /资金跟随（资金流入）说多（\+0\.43）/)
  assert.match(arbTxt, /事件驱动（已确认事件偏向）说空（-0\.36）/)
  // model step says not covered, not bearish
  const modelTxt = ex.steps.find(s => s.key === 'model').text
  assert.match(modelTxt, /不在当前模型的覆盖范围/)
  assert.match(modelTxt, /不是看空/)
  // non-v3 evidence boundary: 73 evidence dims not used; classic event bias is rule input only
  assert.match(ex.evidenceNote, /没有进入这次模型判断/)
  assert.match(ex.evidenceNote, /经典规则确实会参考事件偏向/)
  assert.doesNotMatch(ex.evidenceNote, /有效维度 0/)
  assert.equal(ex.warnings.some(w => w.code === 'evidence_zero'), false)
  assert.equal(ex.dataQuality.dataDegraded, false)
  // glossary terms relevant to a position
  for (const k of ['risk_budget', 'capped_by', 'leverage', 'stop_distance', 'r_multiple', 'atr', 'legacy', 'event_bias', 'world_score']) assert.ok(ex.glossaryTerms.includes(k), k)
})

test('blocked data_degraded (BTC): clearly NOT a bearish model call; no model bearishness invented', () => {
  const ex = E.explainTrace(baseTrace(), { locale: 'zh', now: NOW })
  assert.equal(ex.action, 'blocked')
  assert.equal(ex.reasonCode, 'data_degraded')
  assert.match(ex.headline, /BTC 这次不交易/)
  assert.match(ex.headline, /行情数据降级（degraded）/)
  assert.match(ex.headline, /风控暂停新开仓/)
  assert.match(ex.headline, /不是模型看空/)
  assert.match(ex.verdict.label, /数据降级/)
  assert.equal(ex.verdict.tone, 'warn')
  const dd = ex.warnings.find(w => w.code === 'data_degraded')
  assert.ok(dd && dd.severity === 'warn')
  assert.match(dd.text, /不是模型看空/)
  assert.equal(ex.warnings.some(w => w.severity === 'bad'), false)
  const why = ex.whyNot.join('\n')
  assert.match(why, /不是模型看空/)
  assert.match(why, /没有有效预测|没有给出/)
  assert.match(why, /数据降级期间也不会开新仓/)
  // model step must not fabricate probabilities when there is no valid forecast
  const modelTxt = ex.steps.find(s => s.key === 'model').text
  assert.match(modelTxt, /没有给出有效预测/)
  assert.doesNotMatch(modelTxt, /上涨 \d|下跌 \d/)
  assert.match(modelTxt, /不是看空/)
  // evidence boundary for v2: 73 evidence dims are not in this model
  assert.match(ex.evidenceNote, /Evidence Fabric 的 73 维/)
  assert.match(ex.evidenceNote, /没有进入这次模型判断/)
  assert.match(ex.evidenceNote, /经典规则确实会参考事件偏向/)
  assert.match(ex.evidenceNote, /45 条已确认事件/)
  assert.match(ex.evidenceNote, /不包含生成式推理文本|注意力权重/)
  assert.equal(ex.dataQuality.dataDegraded, true)
  assert.equal(ex.dataQuality.barsQuality, 'degraded')
  assert.equal(ex.meta.evidenceMode, 'non_v3')
  assert.equal(ex.meta.evidenceZero, null)
})

test('blocked data_degraded with a valid model: shows the model view but still says the block is data, not bearish', () => {
  const t = withModelValid(baseTrace(), { direction: 'short', probUp: 0.35, probDown: 0.65, confidence: 0.15, threshold: 0.1433, highConf: true, version: 'ys-macro-fullmarket-test' })
  const ex = E.explainTrace(t, { locale: 'zh', now: NOW })
  assert.match(ex.headline, /不是模型看空/)
  assert.match(ex.headline, /行情数据降级/)
  const modelTxt = ex.steps.find(s => s.key === 'model').text
  assert.match(modelTxt, /上涨 35%/)
  assert.match(modelTxt, /下跌 65%/)
  assert.match(modelTxt, /方向：偏空/)
  assert.match(modelTxt, /达到门槛/)
  const why = ex.whyNot.join('\n')
  assert.match(why, /它给出的判断是上涨 35%、下跌 65%/)
  assert.match(why, /不是模型看空/)
  assert.match(why, /真正原因是行情数据被标记为降级/)
  // still not presented as a short recommendation
  assert.equal(ex.verdict.tone, 'warn')
  assert.equal(ex.action, 'blocked')
})

test('lowConf (3-class v3, evidence zero): 44/37/19, 4.3 vs 14.3 points, not bearish; evidence zero disclosed', () => {
  const t = baseTrace({
    id: 'trc_lowconf', key: 'BTCUSDT', label: 'BTC', action: 'skip', reasonCode: 'low_confidence', reason: '模型低置信（confidence 0.04 / threshold 0.14），不交易',
    inputs: {
      barsQuality: 'live', price: 44495.9,
      evidence: {
        available: true, source: 'model_report_contract_only', evidenceDim: 73, allEvidence: true, inputDim: 434,
        coverage: { evidenceMode: 'zero-mask', availableRows: 0, groups: { event: { availableRows: 0 }, calibration: { availableRows: 0 }, global: { availableRows: 0 }, memory: { availableRows: 0 }, narrative: { availableRows: 0 }, history: { availableRows: 0 }, fills: { availableRows: 0 }, evolution: { availableRows: 0 } } },
      },
      featureContract: { name: 'all', featureSet: 'all', evidenceDim: 73, allEvidence: true, inputDim: 434, groups: [{ name: 'asset', dim: 50 }, { name: 'market', dim: 311 }, { name: 'evidence', dim: 73 }] },
      classic: { direction: null, conviction: null, net: null, threshold: null, topContributions: [] },
    },
    model: {
      present: true, valid: false, covered: true, family: 'fullmarket_v3', version: 'ys-macro-v3_all-test',
      direction: 'flat', conviction: 0, net: null, size: null, modelNet: 0, confidence: 0.0433, threshold: 0.1433,
      highConf: false, probUp: 0.44, probDown: 0.37, probFlat: 0.19, probSource: 'trinary', stale: true, staleReason: 'low_confidence',
    },
    arbitration: { mode: 'model_primary', legacy: false, driver: 'flat', classic: { direction: null, conviction: null, net: null, threshold: null }, model: { direction: 'flat', conviction: 0, signed: 0, modelNet: 0 }, agree: null, conflict: 'none', conflictAction: 'flat', riskMultiplier: 1, effectiveSize: null, fallback: 'flat', vetoed: false },
    risk: { blockReasons: [], riskBudget: null, riskBudgetEstimate: 0.06, atr: 447.93, leverage: 10, world: { score: 0.3187, block: false, blockReasons: [] } },
    outputs: { action: 'skip', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'low_confidence', reason: 'low confidence' },
  })
  const ex = E.explainTrace(t, { locale: 'zh', now: NOW })
  assert.match(ex.headline, /这次不交易/)
  assert.match(ex.headline, /上涨 44%/)
  assert.match(ex.headline, /下跌 37%/)
  assert.match(ex.headline, /横盘 19%/)
  assert.match(ex.headline, /4\.3 分/)
  assert.match(ex.headline, /14\.3 分/)
  assert.match(ex.headline, /把握不够/)
  const modelTxt = ex.steps.find(s => s.key === 'model').text
  assert.match(modelTxt, /把握 4\.3 分，门槛 14\.3 分/)
  assert.match(modelTxt, /把握不够/)
  assert.match(modelTxt, /不是看空/)
  const why = ex.whyNot.join('\n')
  assert.match(why, /把握 4\.3 分，门槛 14\.3 分/)
  assert.match(why, /不是看空/)
  const lc = ex.warnings.find(w => w.code === 'low_confidence')
  assert.ok(lc && lc.severity === 'info')
  // evidence zero: explicit, honest, and never "events/notes are working"
  assert.match(ex.evidenceNote, /有效维度 0/)
  assert.match(ex.evidenceNote, /73 维全部按缺失处理/)
  assert.match(ex.evidenceNote, /不能说事件\/笔记在起作用/)
  assert.match(ex.evidenceNote, /不是模型看空/)
  assert.match(ex.evidenceNote, /注意力权重/)
  assert.match(ex.evidenceNote, /不包含生成式推理文本|注意力权重/)
  const ez = ex.warnings.find(w => w.code === 'evidence_zero')
  assert.ok(ez && ez.severity === 'info')
  assert.match(ez.text, /不能把结果归因于它们/)
  assert.equal(ex.meta.evidenceMode, 'v3')
  assert.equal(ex.meta.evidenceZero, true)
  assert.equal(ex.meta.modelFamily, 'fullmarket_v3')
  for (const k of ['prob_flat', 'prob_up', 'prob_down', 'evidence_zero', 'threshold', 'confidence']) assert.ok(ex.glossaryTerms.includes(k), k)
  // english variant: natural, no CJK, same facts
  const en = E.explainTrace(t, { locale: 'en', now: NOW })
  assert.match(en.headline, /44% up/)
  assert.match(en.headline, /37% down/)
  assert.match(en.headline, /flat/i)
  assert.match(en.headline, /4\.3/)
  assert.match(en.headline, /14\.3/)
  assert.match(en.evidenceNote, /Effective evidence dimensions this time: 0/)
  assert.match(en.evidenceNote, /cannot say events or notes are having an effect/)
  assert.equal(en.meta.evidenceZero, true)
})

test('v3 partial evidence / unknown coverage: no over-claiming', () => {
  const partial = baseTrace({
    id: 'trc_v3p', key: 'BTCUSDT', label: 'BTC', action: 'skip', reasonCode: 'low_confidence',
    inputs: {
      barsQuality: 'live', price: 44495.9,
      evidence: {
        available: true, source: 'model_report', evidenceDim: 73, allEvidence: true, inputDim: 434,
        coverage: { groups: { calibration: { availableRows: 5, availableRowFrac: 0.06 }, event: { availableRows: 0 }, global: { availableRows: 0 }, memory: { availableRows: 0 }, narrative: { availableRows: 0 }, history: { availableRows: 0 }, fills: { availableRows: 0 }, evolution: { availableRows: 0 } } },
      },
      featureContract: { name: 'all', evidenceSet: 'all', evidenceDim: 73, allEvidence: true },
      classic: { direction: null, net: null, threshold: null, topContributions: [] },
    },
    model: { present: true, valid: true, covered: true, family: 'fullmarket_v3', version: 'ys-macro-v3_all-test', direction: 'long', conviction: 0.12, net: 0.2, size: 0.03, modelNet: 0.2, confidence: 0.12, threshold: 0.1433, highConf: false, probUp: 0.62, probDown: 0.25, probFlat: 0.13, probSource: 'trinary', stale: false, staleReason: null },
    arbitration: { mode: 'model_primary', legacy: false, driver: 'flat', classic: { direction: null, net: null, threshold: null }, model: { direction: 'long', conviction: 0.12, signed: 0.2, modelNet: 0.2 }, agree: null, conflict: 'none', conflictAction: 'flat', riskMultiplier: 1, effectiveSize: null, fallback: null, vetoed: false },
    risk: { blockReasons: [], riskBudgetEstimate: 0.06, atr: 447.93, leverage: 10, world: { score: 0.3187, block: false, blockReasons: [] } },
    outputs: { action: 'skip', direction: 'long', size: null, open: false, orderStatus: 'none', reasonCode: 'low_confidence', reason: 'low confidence' },
  })
  const ex = E.explainTrace(partial, { locale: 'zh', now: NOW })
  assert.match(ex.evidenceNote, /只有部分组有值/)
  assert.match(ex.evidenceNote, /校准/)
  assert.match(ex.evidenceNote, /其余组按缺失处理/)
  assert.match(ex.evidenceNote, /不能断言是哪条事件\/笔记在起作用/)
  assert.match(ex.evidenceNote, /Attention|注意力权重/)
  assert.equal(ex.warnings.some(w => w.code === 'evidence_zero'), false)
  assert.equal(ex.meta.evidenceZero, false)
  // headline: model is valid but below threshold → not bearish, still a skip
  assert.match(ex.headline, /上涨 62%/)
  assert.match(ex.headline, /低于门槛|把握不够/)

  const unknown = merge(partial, { inputs: { evidence: { available: true, source: 'model_report_contract_only', evidenceDim: 73, allEvidence: true, coverage: null } } })
  const ex2 = E.explainTrace(unknown, { locale: 'zh', now: NOW })
  assert.match(ex2.evidenceNote, /没有记录逐样本证据覆盖/)
  assert.match(ex2.evidenceNote, /不能把结果归因于事件或笔记/)
  assert.match(ex2.evidenceNote, /不包含生成式推理文本|注意力权重/)
  assert.ok(ex2.warnings.find(w => w.code === 'evidence_unverified'))
  // english unknown
  const ex2en = E.explainTrace(unknown, { locale: 'en', now: NOW })
  assert.match(ex2en.evidenceNote, /no per-sample evidence coverage was recorded/)
})

test('legacy model_unavailable (covered, valid=false): does not call it bearish; classic factors shown in plain words', () => {
  const ex = E.explainTrace(legacyCoveredTrace(), { locale: 'zh', now: NOW })
  assert.match(ex.headline, /这次不交易/)
  assert.match(ex.headline, /没有可用的模型预测行|没有给出有效预测/)
  assert.match(ex.headline, /不是看空/)
  assert.equal(ex.warnings.find(w => w.code === 'model_unavailable').severity, 'info')
  assert.equal(ex.warnings.some(w => w.code === 'order_rejected'), false)
  const arbTxt = ex.steps.find(s => s.key === 'arbitration').text
  assert.match(arbTxt, /旧行为/)
  assert.match(arbTxt, /这只在模型覆盖内，由模型单独执行/)
  assert.match(arbTxt, /趋势跟随说空（-0\.70，最强）/)
  assert.match(arbTxt, /突破指标（靠近低点承压）说空（-0\.26）/)
  assert.match(arbTxt, /冲击\/事件（平静）（中性）/)
  const why = ex.whyNot.join('\n')
  assert.doesNotMatch(why, /未登记的 reason code/)
  assert.match(why, /不是看空/)
  // macro family: no Evidence Fabric dims; does not claim evidence zero warning
  assert.equal(ex.meta.modelFamily, 'macro')
  assert.match(ex.evidenceNote, /没有进入这次模型判断/)
  assert.equal(ex.warnings.some(w => w.code === 'evidence_zero'), false)
})

test('rejected / minimum lot (AVGO): plain reason, raw error not dumped into english, cooldown not invented', () => {
  const ex = E.explainTrace(rejectedTrace(), { locale: 'zh', now: NOW })
  assert.equal(ex.action, 'rejected')
  assert.match(ex.headline, /AVGO 这次没开成/)
  assert.match(ex.headline, /最小下单量不足/)
  const rej = ex.warnings.find(w => w.code === 'order_rejected')
  assert.ok(rej && rej.severity === 'warn')
  assert.match(ex.summary, /没有成交就没有持仓/)
  assert.match(ex.summary, /最小下单量/)
  // data degraded is separately disclosed as a data/risk issue, not bearish
  assert.ok(ex.warnings.find(w => w.code === 'data_degraded'))
  assert.match(ex.whyNot.join('\n'), /不是模型看空/)
  const execTxt = ex.steps.find(s => s.key === 'execution').text
  assert.match(execTxt, /订单被交易所拒绝/)
  assert.match(execTxt, /最小下单量不足/)
  assert.match(execTxt, /没有成交/)
  assert.doesNotMatch(execTxt, /冷却/)
  // cooldown is only mentioned when actually present (none in this trace)
  assert.equal(ex.whyNot.join('\n').includes('冷却'), false)
  // english: no raw Chinese error text in human copy
  const en = E.explainTrace(rejectedTrace(), { locale: 'en', now: NOW })
  assert.match(en.headline, /did not open/)
  assert.match(en.headline, /minimum order size/)
  for (const s of [en.headline, en.summary, ...en.steps.map(x => x.text), ...en.whyNot, ...en.warnings.map(w => w.text), en.evidenceNote]) {
    assert.doesNotMatch(s, /[\u4e00-\u9fff]/)
  }
})

test('cooldown: explains the wait, the reason, the until-time and that it is not bearish', () => {
  const t = baseTrace({
    id: 'trc_cd', key: 'AVGOUSDT', label: 'AVGO', market: 'us', action: 'cooldown', reasonCode: 'cooldown', reason: '拒单冷却中（剩余 120s）：最小手数不足',
    inputs: { barsQuality: 'live', price: 389.05, featureContract: { name: 'market', evidenceDim: null, allEvidence: false }, classic: { direction: null, net: null, threshold: null, topContributions: [] } },
    model: { present: true, valid: false, covered: true, family: 'market', direction: 'flat', confidence: null, threshold: 0.1433, stale: true, staleReason: 'no_valid_forecast' },
    risk: { blockReasons: [], riskBudgetEstimate: 0.06, atr: 19.36, leverage: 10, world: { score: 0.3187, block: false, blockReasons: [] } },
    execution: {
      position: null, order: null, cooldown: { active: true, until: NOW + 120_000, remainingMs: 120_000, ttlMs: 600_000, error: 'OKX 最小 0.01 张（约 0.0100 AVGO），当前分配不足' },
      session: { runId: 'run-test', status: 'running', startedAt: NOW - 3600_000, trades: 0, opens: 0, positionsCount: 0, maxTrades: 40 },
    },
    outputs: { action: 'cooldown', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'cooldown', reason: 'cooldown' },
  })
  const ex = E.explainTrace(t, { locale: 'zh', now: NOW })
  assert.equal(ex.action, 'cooldown')
  assert.match(ex.headline, /上次挂单被拒/)
  assert.match(ex.headline, /冷却到 \d{2}:\d{2}/)
  assert.match(ex.headline, /还剩 120 秒/)
  assert.match(ex.headline, /期间不再尝试/)
  assert.match(ex.verdict.label, /冷却/)
  assert.equal(ex.verdict.tone, 'warn')
  const cd = ex.warnings.find(w => w.code === 'cooldown')
  assert.ok(cd && cd.severity === 'warn')
  assert.match(ex.whyNot.join('\n'), /冷却期/)
  assert.match(ex.whyNot.join('\n'), /不是看空|这不是看空/)
  assert.match(ex.steps.find(s => s.key === 'execution').text, /冷却中/)
  // no order_rejected warning: the rejected order itself is not the latest order here
  assert.equal(ex.warnings.some(w => w.code === 'order_rejected'), false)
})

test('open (model_primary): risk budget / notional / leverage / R multiple / cappedBy in plain words + leverage warning', () => {
  const t = baseTrace({
    id: 'trc_open', key: 'AMZNUSDT', label: 'AMZN', market: 'us', action: 'open', reasonCode: 'entry', reason: '做多 AMZN：最终 conviction 0.60 ≥ 阈值 0.24；模型驱动（ys-macro-fullmarket-test）',
    inputs: {
      price: 260.18, barsQuality: 'live', featureContract: { name: 'market', evidenceDim: null, allEvidence: false },
      classic: { direction: 'long', conviction: 0.3, net: 0.3, threshold: 0.24, regime: 'trendUp', topContributions: [{ id: 'trend', direction: 1, side: 'long', score: 0.6, reason: 'trendRiding' }] },
    },
    model: { present: true, valid: true, covered: true, family: 'market', version: 'ys-macro-fullmarket-test', direction: 'long', conviction: 0.6, net: 0.6, size: 0.03, modelNet: 0.6, confidence: 0.18, threshold: 0.1433, highConf: true, probUp: 0.68, probDown: 0.32, probFlat: null, probSource: 'binary_up_down', stale: false, staleReason: null },
    arbitration: { mode: 'model_primary', legacy: false, engine: 'yuanxi', driver: 'model', classic: { direction: 'long', conviction: 0.3, net: 0.3, threshold: 0.24 }, model: { direction: 'long', conviction: 0.6, signed: 0.6, modelNet: 0.6 }, agree: null, conflict: 'none', conflictAction: 'flat', riskMultiplier: 1, effectiveSize: 0.03, score: null, fallback: null, vetoed: false, modelLead: false },
    risk: { riskBudget: 0.3, riskBudgetSource: 'position', riskBudgetEstimate: null, bias: 1, effectiveBias: 1, riskMultiplier: 1, cappedBy: 'gross-cap', atr: 0.952184, leverage: 10, blockReasons: [], world: { score: 0.3187, block: false, blockReasons: [] } },
    plan: { present: true, source: 'position', direction: 'long', entry: 260.18, stop: 258.838802, target1: 262.996516, target2: 264.968076, stopDistance: 1.341198, atr: 0.952184, leverage: 10, planSource: 'auto' },
    execution: {
      position: LONG_POSITION, positionSource: 'this-run',
      order: { clientOrderId: 'd01open', status: 'filled', side: 'BUY', qty: 0.03, filledQty: 0.03, avgPrice: 260.18, price: 260.18, fee: 0.0039, slippageBps: 0, fills: [{ qty: 0.03, price: 260.18, fee: 0.0039 }] },
      lastTrade: { ts: NOW - 10_000, action: 'open', side: 'long', qty: 0.03, price: 260.18, pnl: null, reason: 'regime:trendUp' },
      session: { runId: 'run-test', status: 'running', startedAt: NOW - 3600_000, trades: 1, opens: 2, positionsCount: 1, maxTrades: 99999 },
    },
    outputs: { action: 'open', direction: 'long', size: 0.03, open: true, orderStatus: 'filled', reasonCode: 'entry', reason: 'entry' },
    updates: { derived: true, positionBefore: 'flat', positionAfter: 'long', positionChanged: true, opensDelta: 1, tradesDelta: null, equityDelta: null },
  })
  const ex = E.explainTrace(t, { locale: 'zh', now: NOW })
  assert.equal(ex.action, 'open')
  assert.equal(ex.verdict.tone, 'ok')
  assert.match(ex.headline, /AMZN 开仓/)
  assert.match(ex.headline, /做多 0\.03 个/)
  assert.match(ex.headline, /止损 258\.84/)
  assert.match(ex.headline, /约 0\.52%/)
  assert.match(ex.headline, /目标 263\.00/)
  assert.match(ex.headline, /2\.10 倍风险回报/)
  const modelTxt = ex.steps.find(s => s.key === 'model').text
  assert.match(modelTxt, /上涨 68%/)
  assert.match(modelTxt, /下跌 32%/)
  assert.match(modelTxt, /二分类/)
  assert.match(modelTxt, /把握 18\.0 分，门槛 14\.3 分/)
  assert.match(modelTxt, /达到门槛/)
  const arbTxt = ex.steps.find(s => s.key === 'arbitration').text
  assert.match(arbTxt, /控制模式：模型为主/)
  assert.match(arbTxt, /由模型主导/)
  const riskTxt = ex.steps.find(s => s.key === 'risk').text
  assert.match(riskTxt, /0\.3 U 的风险预算/)
  assert.match(riskTxt, /名义 7\.81 U/)
  assert.match(riskTxt, /10 倍杠杆/)
  assert.match(riskTxt, /2\.10 倍风险回报/)
  assert.match(riskTxt, /总敞口上限/)
  assert.match(riskTxt, /gross-cap/)
  const execTxt = ex.steps.find(s => s.key === 'execution').text
  assert.match(execTxt, /开仓订单已提交/)
  assert.match(execTxt, /已成交/)
  assert.match(execTxt, /本轮已开仓 2 笔/)
  assert.ok(ex.warnings.find(w => w.code === 'leverage_risk'))
  assert.match(ex.whyNot.join('\n'), /为什么现在开/)
  // real numbers are preserved in refs; raw trace still owned by caller
  assert.ok(ex.steps.find(s => s.key === 'risk').refs.includes('risk.riskBudget'))
})

test('close (stop-loss): explains what closed and why; no position claims', () => {
  const t = baseTrace({
    id: 'trc_close', key: 'AMZNUSDT', label: 'AMZN', market: 'us', action: 'close', reasonCode: 'closed_stop_loss', reason: '止损触发：AMZN 多 0.03 @ 258.84，已实现 -0.31 U（stop-loss）',
    inputs: { price: 258.84, barsQuality: 'live', featureContract: { name: 'market', evidenceDim: null, allEvidence: false }, classic: { direction: 'flat', net: 0.1, threshold: 0.24, topContributions: [] } },
    model: { present: true, valid: true, covered: true, family: 'market', version: 'ys-macro-fullmarket-test', direction: 'flat', conviction: 0.02, net: 0.04, size: null, modelNet: 0.04, confidence: 0.02, threshold: 0.1433, highConf: false, probUp: 0.52, probDown: 0.48, probFlat: null, probSource: 'binary_up_down', stale: false, staleReason: null },
    arbitration: { mode: 'model_primary', legacy: false, driver: 'flat', classic: { direction: 'flat', net: 0.1, threshold: 0.24 }, model: { direction: 'flat', conviction: 0.02, signed: 0.04, modelNet: 0.04 }, agree: null, conflict: 'none', conflictAction: 'flat', riskMultiplier: 1, effectiveSize: null, fallback: null, vetoed: false },
    risk: { riskBudget: null, riskBudgetEstimate: 0.06, atr: 0.95, leverage: 10, blockReasons: [], world: { score: 0.3187, block: false, blockReasons: [] } },
    execution: {
      position: null, order: null,
      lastTrade: { ts: NOW - 5000, action: 'close', side: 'long', qty: 0.03, price: 258.84, pnl: -0.31, fee: 0.01, reason: 'stop-loss', status: 'filled' },
      session: { runId: 'run-test', status: 'running', startedAt: NOW - 3600_000, trades: 2, opens: 1, positionsCount: 0, maxTrades: 40 },
    },
    outputs: { action: 'close', direction: 'flat', size: null, open: false, orderStatus: 'filled', reasonCode: 'closed_stop_loss', reason: 'close' },
    updates: { derived: true, positionBefore: 'long', positionAfter: 'flat', positionChanged: true, opensDelta: null, tradesDelta: 1, equityDelta: -0.31 },
  })
  const ex = E.explainTrace(t, { locale: 'zh', now: NOW })
  assert.equal(ex.action, 'close')
  assert.match(ex.headline, /AMZN 已平仓/)
  assert.match(ex.headline, /止损触发/)
  assert.match(ex.headline, /已实现 -0\.31 U/)
  assert.match(ex.summary, /现在没有持仓/)
  assert.match(ex.whyNot.join('\n'), /为什么平仓/)
  assert.match(ex.whyNot.join('\n'), /止损/)
  const execTxt = ex.steps.find(s => s.key === 'execution').text
  assert.match(execTxt, /已平仓（止损触发）/)
  assert.match(execTxt, /已实现盈亏 -0\.31 U/)
  assert.match(execTxt, /不再持有/)
  assert.equal(ex.warnings.some(w => w.code === 'leverage_risk'), false, 'no leverage warning without a position')
})

test('world_block / risk_frozen / portfolio_block / not_opened / not_executed: explain the gate, not a bearish call', () => {
  const wb = merge(baseTrace(), {
    id: 'trc_wb', action: 'blocked', reasonCode: 'world_block', inputs: { barsQuality: 'live', market: { worldScore: -0.74, worldBlock: true, regime: 'trendDown', regimeLabel: '趋势下行', flow: { score: -0.3, breadth: 0.35 } } },
    risk: { blockReasons: [{ code: 'world_block', reason: '世界模型闸门阻止开新仓（worldScore=-0.74）' }], world: { score: -0.74, scale: 0.6, block: true, blockReasons: ['worldBlock'] }, riskBudgetEstimate: 0.06, atr: 447.93, leverage: 10 },
    outputs: { action: 'blocked', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'world_block', reason: 'world_block' },
  })
  const exWb = E.explainTrace(wb, { locale: 'zh', now: NOW })
  assert.match(exWb.headline, /世界分偏弱（-0\.74）/)
  assert.match(exWb.headline, /不是模型看空/)
  assert.ok(exWb.warnings.find(w => w.code === 'world_block'))
  assert.match(exWb.whyNot.join('\n'), /不是模型看空/)

  const rf = merge(baseTrace(), {
    id: 'trc_rf', action: 'blocked', reasonCode: 'risk_frozen', inputs: { barsQuality: 'live' },
    risk: { blockReasons: [{ code: 'risk_frozen', reason: '风控/大脑冻结（risk），暂停新开仓' }], frozen: true, riskBudgetEstimate: 0.06, atr: 447.93, leverage: 10 },
    outputs: { action: 'blocked', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'risk_frozen', reason: 'risk_frozen' },
  })
  const exRf = E.explainTrace(rf, { locale: 'zh', now: NOW })
  assert.match(exRf.headline, /风控\/大脑冻结/)
  assert.match(exRf.headline, /不是模型看空/)
  assert.ok(exRf.warnings.find(w => w.code === 'risk_frozen'))

  const pb = merge(baseTrace(), {
    id: 'trc_pb', action: 'blocked', reasonCode: 'portfolio_block', inputs: { barsQuality: 'live' },
    risk: { blockReasons: [{ code: 'portfolio_block', reason: '组合风险：总敞口/持仓限制' }], portfolio: { ok: false, block: true, reasons: ['总敞口上限'] }, riskBudgetEstimate: 0.06, atr: 447.93, leverage: 10 },
    outputs: { action: 'blocked', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'portfolio_block', reason: 'portfolio_block' },
  })
  const exPb = E.explainTrace(pb, { locale: 'zh', now: NOW })
  assert.match(exPb.headline, /组合总敞口\/持仓限制/)
  assert.ok(exPb.warnings.find(w => w.code === 'portfolio_block'))

  const no = merge(baseTrace(), {
    id: 'trc_no', action: 'blocked', reasonCode: 'not_opened', inputs: { barsQuality: 'live' },
    risk: { blockReasons: [], riskBudgetEstimate: 0.06, atr: 447.93, leverage: 10 },
    outputs: { action: 'blocked', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'not_opened', reason: 'not_opened' },
  })
  const exNo = E.explainTrace(no, { locale: 'zh', now: NOW })
  assert.match(exNo.headline, /信号达标但没开成/)
  assert.match(exNo.whyNot.join('\n'), /最小手数|敞口\/仓位上限|待回放|可用资金/)
  assert.equal(exNo.warnings.some(w => w.code === 'data_degraded'), false)

  const ne = merge(baseTrace(), {
    id: 'trc_ne', action: 'blocked', reasonCode: 'not_executed', inputs: { barsQuality: 'live' },
    risk: { blockReasons: [], riskBudgetEstimate: 0.06, atr: 447.93, leverage: 10 },
    outputs: { action: 'blocked', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'not_executed', reason: 'not_executed' },
  })
  const exNe = E.explainTrace(ne, { locale: 'zh', now: NOW })
  assert.match(exNe.headline, /信号达标但没开成/)
  assert.match(exNe.whyNot.join('\n'), /执行日志/)
})

test('every remaining reason code / waiting state produces a sane explanation (no throw, no unregistered noise)', () => {
  const cases = [
    ['skip', 'model_expired', { model: { stale: true, staleReason: 'expired' } }],
    ['skip', 'version_mismatch', { model: { stale: true, staleReason: 'version_mismatch' } }],
    ['skip', 'model_flat', { model: { valid: true, direction: 'flat', probUp: 0.34, probDown: 0.33, probFlat: 0.33, probSource: 'trinary', confidence: 0.01, threshold: 0.1433, highConf: false, stale: false, staleReason: null, modelNet: 0 } }],
    ['skip', 'classic_flat', { model: { present: true, covered: true, valid: false, stale: true, staleReason: 'no_valid_forecast' } }],
    ['skip', 'blend_below_threshold', { arbitration: { mode: 'blend', legacy: false, driver: 'flat', conflict: 'below_threshold', score: 0.05, riskMultiplier: 1, fallback: null }, inputs: { barsQuality: 'live' } }],
    ['skip', 'conflict_flat', { arbitration: { mode: 'model_primary', legacy: false, driver: 'flat', conflict: 'strong', conflictAction: 'flat', riskMultiplier: 1, fallback: null }, inputs: { barsQuality: 'live' } }],
    ['waiting', 'awaiting_live', { model: { stale: true, staleReason: 'awaiting_live' }, inputs: { barsQuality: 'live' } }],
    ['waiting', 'no_forecast', { model: { stale: true, staleReason: 'no_forecast' }, inputs: { barsQuality: 'live' } }],
    ['waiting', 'order_pending', { inputs: { barsQuality: 'live' }, execution: { order: { clientOrderId: 'd01pend', status: 'pending', side: 'BUY', qty: 0.03, price: 260.18 } } }],
    ['waiting', 'session_not_running', { inputs: { barsQuality: 'live' }, execution: { session: { runId: 'run', status: 'stopped', startedAt: NOW - 3600_000, trades: 0, opens: 0, positionsCount: 0 } } }],
    ['watch', 'below_threshold', {}],
    ['waiting', 'other', { inputs: { barsQuality: 'live' } }],
  ]
  for (const [action, reasonCode, over] of cases) {
    for (const locale of ['zh', 'en']) {
      const t = merge(baseTrace(), { action, reasonCode, inputs: { barsQuality: 'live' }, risk: { blockReasons: [], riskBudgetEstimate: 0.06, atr: 447.93, leverage: 10, world: { score: 0.3187, block: false, blockReasons: [] } }, model: { present: true, valid: false, covered: true, family: 'market', stale: true, staleReason: 'no_valid_forecast' }, ...over })
      const ex = E.explainTrace(t, { locale, now: NOW })
      checkShape(ex, { locale, label: `${action}/${reasonCode}/${locale}` })
      const text = JSON.stringify(ex)
      assert.doesNotMatch(text, /未登记的 reason code|Unregistered reason code/, `${action}/${reasonCode}/${locale} should not hit unregistered reason`)
      assert.ok(ex.headline.length > 6)
      assert.ok(ex.whyNot.length >= 1, `${action}/${reasonCode} whyNot`)
      assert.equal(ex.action, action)
      assert.equal(ex.reasonCode, reasonCode)
    }
  }
})

test('unknown action / reason: humanised, labelled unregistered, never given a fabricated meaning', () => {
  const t = baseTrace({ action: 'mystery_action', reasonCode: 'brand_new_code', inputs: { barsQuality: 'live' }, risk: { blockReasons: [], riskBudgetEstimate: 0.06, atr: 10, leverage: 10, world: { score: 0.3, block: false, blockReasons: [] } } })
  const ex = E.explainTrace(t, { locale: 'zh', now: NOW })
  assert.equal(ex.action, 'mystery_action')
  assert.equal(ex.meta.reasonKnown, false)
  // the unknown action is humanised ("Mystery action"); the unknown reason is
  // disclosed in summary/whyNot as an unregistered code, never given a meaning
  assert.match(ex.headline, /Mystery action/)
  assert.match(`${ex.summary}\n${ex.whyNot.join('\n')}`, /Brand new code|brand new code/)
  assert.match(ex.whyNot.join('\n'), /不编造含义/)
  assert.equal(ex.verdict.label.length > 0, true)
  assert.doesNotMatch(JSON.stringify(ex), /undefined|NaN/)
  const en = E.explainTrace(t, { locale: 'en', now: NOW })
  assert.match(en.whyNot.join('\n'), /Unregistered reason code/)
})

test('missing / malformed trace does not throw (best-effort fallback)', () => {
  for (const bad of [null, undefined, {}, { action: 'hold' }, { action: 'blocked', reasonCode: 'data_degraded', inputs: null, model: null, risk: null, execution: null }]) {
    const ex = E.explainTrace(bad, { locale: 'zh', now: NOW })
    assert.equal(ex.version, 'trace-language.v1')
    assert.ok(ex.headline.length > 0)
    assert.equal(ex.steps.length, 5)
    assert.ok(Array.isArray(ex.warnings))
    assert.doesNotMatch(JSON.stringify(ex), /undefined|NaN|\[object Object\]/)
  }
})

// ---------------------------------------------------------------------------
// 4. attachExplanations / explainView (API helpers)
// ---------------------------------------------------------------------------
test('attachExplanations: current + every recent get explain; top-level index is compact; disabled leaves raw view', () => {
  const view = {
    ok: true, selected: 'AMZNUSDT', current: holdTrace(), recent: [rejectedTrace(), watchTrace()],
    control: { mode: 'model_primary' }, model: { family: 'market' }, snapshot: { ts: NOW }, errors: [],
  }
  const out = E.attachExplanations(view, { locale: 'zh', now: NOW })
  assert.equal(out.current.explain.version, 'trace-language.v1')
  assert.equal(out.current.explain.action, 'hold')
  assert.equal(out.recent.length, 2)
  assert.equal(out.recent[0].explain.action, 'rejected')
  assert.equal(out.recent[1].explain.action, 'watch')
  assert.equal(out.explain.version, 'trace-language.v1')
  assert.equal(out.explain.schema, 'd01.yuanxi.decision-explain.v1')
  assert.equal(out.explain.currentId, out.current.explain.traceId)
  assert.equal(out.explain.recent.length, 2)
  assert.equal(out.explain.recent[0].headline, out.recent[0].explain.headline)
  assert.equal(out.explain.recent[0].tone, 'bad')
  // top-level index is compact, not a duplicate of the full objects
  assert.ok(JSON.stringify(out.explain).length < JSON.stringify(out.current.explain).length * 2 + 200)
  // input view is not mutated
  assert.equal(view.current.explain, undefined)
  assert.equal(view.recent[0].explain, undefined)
  assert.equal(view.explain, undefined)
  // disabled
  const off = E.attachExplanations(view, { locale: 'zh', now: NOW, enabled: false })
  assert.equal(off.explain, null)
  assert.equal(off.current, view.current)
  assert.equal(off.current.explain, undefined)
  // english
  const en = E.attachExplanations(view, { locale: 'en', now: NOW })
  assert.equal(en.current.explain.locale, 'en')
  assert.match(en.current.explain.headline, /AMZN stays open/)
})

test('explainView: dedicated endpoint shape, limit clamp, current + recent', () => {
  const view = { ok: true, selected: 'AMZNUSDT', current: holdTrace(), recent: [rejectedTrace(), watchTrace(), holdTrace()], control: { mode: 'legacy' }, model: { family: 'macro' }, snapshot: { ts: NOW }, errors: ['x'] }
  const out = E.explainView(view, { locale: 'zh', limit: 2, now: NOW })
  assert.equal(out.ok, true)
  assert.equal(out.schema, 'd01.yuanxi.decision-explain.v1')
  assert.equal(out.locale, 'zh')
  assert.equal(out.selected, 'AMZNUSDT')
  assert.equal(out.current.key, 'AMZNUSDT')
  assert.equal(out.current.explain.version, 'trace-language.v1')
  assert.match(out.current.headline, /AMZN 继续持有/)
  assert.equal(out.recent.length, 2)
  assert.equal(out.recent[0].explain.version, 'trace-language.v1')
  assert.equal(out.recent[1].explain.version, 'trace-language.v1')
  assert.equal(out.limits.limit, 2)
  assert.equal(out.limits.returned, 2)
  assert.equal(out.limits.recentAvailable, 3)
  // limit clamped to 1..50
  assert.equal(E.explainView(view, { limit: 999, now: NOW }).limits.limit, 50)
  assert.equal(E.explainView(view, { limit: 0, now: NOW }).limits.limit, 10)
  // empty view
  const empty = E.explainView({ ok: false, current: null, recent: [], errors: ['e'] }, { now: NOW })
  assert.equal(empty.ok, false)
  assert.equal(empty.current, null)
  assert.deepEqual(empty.recent, [])
  // english
  const en = E.explainView(view, { locale: 'en', now: NOW })
  assert.equal(en.locale, 'en')
  assert.match(en.current.explain.headline, /stays open/)
})

// ---------------------------------------------------------------------------
// 5. traceView integration (isolated state; additive only)
// ---------------------------------------------------------------------------
test('traceView integration: current.explain + recent[].explain + top-level index; explain=0 leaves raw view', async () => {
  const ROOT = mkdtempSync(join(tmpdir(), 'd01-trace-explain-'))
  const prev = process.env.D01_STATE_DIR
  process.env.D01_STATE_DIR = ROOT
  try {
    const STATE = join(ROOT, 'state')
    mkdirSync(STATE, { recursive: true })
    const write = (rel, value) => { mkdirSync(join(STATE, rel, '..'), { recursive: true }); writeFileSync(join(STATE, rel), JSON.stringify(value)) }
    const now = Date.now()
    const slot = Math.floor(now / (4 * 3600_000)) * 4 * 3600_000
    write('session.json', { status: 'running', desired: 'running', runId: 'run-explain-test', startedAt: now - 3600_000, stoppedAt: null, goals: { profitTrades: 40 }, trades: 0, opens: 0, history: [] })
    write('paper.json', { version: 1, equity: 1000, cash: 1000, positions: {}, trades: [], curve: [] })
    write('execution.json', { events: [], updatedAt: now })
    write('orders.json', { orders: [], updatedAt: now })
    write('config.json', { yuanxi: { enabled: true, engine: 'macro', mode: 'primary', stalePolicy: 'flatten' }, sizing: { riskPerTrade: 0.01, bias: {} }, margin: { leverage: 10 }, llm: { enabled: false } })
    write('world-events.json', { events: [] })
    write('last-snapshot.json', { ts: now, instruments: [] })
    const traceMod = await import(`../packages/d01-quant/quant/yuanxi/trace.js?explain-test=${now}`)
    const snapshot = {
      ts: now, serverNow: now,
      config: { yuanxi: { enabled: true, engine: 'macro', mode: 'primary', stalePolicy: 'flatten', control: { mode: 'legacy' } }, sizing: { riskPerTrade: 0.01, bias: {} }, margin: { leverage: 10 }, llm: { enabled: false } },
      instruments: [{
        key: 'AMZNUSDT', label: 'AMZN', market: 'us', kind: 'perp', price: 260.18, pct24: 0.1,
        regime: { id: 'trendUp', tone: 'bull' }, features: { atr: 0.95, rsi: 55 }, dataQuality: 'live',
        lastBar: { ts: now - 60_000, open: 260, high: 261, low: 259, close: 260.18, volume: 10 },
        signal: { direction: 'flat', baseNet: 0.13, conviction: 0.13, threshold: 0.264, net: 0.13, engine: 'classic', contributions: [{ id: 'trend', family: 'trend', direction: 1, score: 0.55, reason: 'trendRiding' }] },
        yuanxi: { covered: false }, plan: null, reference: null, fastPath: false, tradePlan: null,
      }],
      stats: { equity: 1000 },
      market: { world: 0.2, flow: { score: 0.1, breadth: 0.6, side: 'inflow', sniperRisk: '低' } },
      core: { worldScale: 1.15, worldBlock: false, sessionRisk: 1, sniperRisk: '低', portfolio: { ok: true, block: false, scale: 1, notional: 0, notionalPct: 0, heat: 0, heatPct: 0, limits: {}, reasons: [] } },
      risk: { group: 'neutral', level: 'low', action: 'off', summary: '未触发风险规则', triggers: [] },
      llm: { enabled: false }, frozen: false, frozenBy: null, recovery: { blocked: false },
      yuanxi: { enabled: true, mode: 'primary', engine: 'macro', covered: [], signals: [], status: { engine: 'macro', activeVersion: 'ys-macro-test', config: { stalePolicy: 'flatten' }, macro: { slot, profile: '12h|1', threshold: 0.2 }, forecasts: [], models: [] } },
    }
    const view = traceMod.traceView({ snapshot, symbol: 'AMZNUSDT', now, limit: 5, locale: 'zh' })
    assert.equal(view.ok, true)
    assert.ok(view.current, 'current trace')
    assert.equal(view.current.explain.version, 'trace-language.v1')
    assert.equal(view.current.explain.schema, 'd01.yuanxi.decision-explain.v1')
    assert.equal(view.current.explain.key, 'AMZNUSDT')
    assert.match(view.current.explain.headline, /AMZN/)
    assert.equal(view.current.explain.steps.length, 5)
    // existing raw fields remain present/unchanged
    for (const k of ['inputs', 'model', 'arbitration', 'risk', 'plan', 'execution', 'outputs', 'updates', 'attribution']) assert.ok(view.current[k], `raw ${k} still present`)
    assert.equal(view.explain.version, 'trace-language.v1')
    assert.equal(view.explain.locale, 'zh')
    assert.equal(view.explain.currentId, view.current.explain.traceId)
    assert.ok(Array.isArray(view.explain.recent))
    // ring: record a tick then traceView must attach explain to recent entries too
    const rec = traceMod.recordDecisionTraces(snapshot, { now })
    assert.ok(rec.appended >= 1, 'ring appended')
    const view2 = traceMod.traceView({ snapshot, symbol: 'AMZNUSDT', now: now + 1000, limit: 5, locale: 'en' })
    assert.ok(view2.recent.length >= 1, 'recent ring entries returned')
    assert.equal(view2.recent[0].explain.version, 'trace-language.v1')
    assert.equal(view2.recent[0].explain.locale, 'en')
    assert.ok(view2.recent[0].explain.headline.length > 8)
    assert.equal(view2.explain.recent.length, view2.recent.length)
    assert.equal(view2.explain.recent[0].headline, view2.recent[0].explain.headline)
    // explain=0 disables: no explain on current/recent, top-level null; existing fields identical
    const off = traceMod.traceView({ snapshot, symbol: 'AMZNUSDT', now: now + 1000, limit: 5, explain: '0' })
    assert.equal(off.explain, null)
    assert.equal(off.current.explain, undefined)
    assert.equal(off.recent[0].explain, undefined)
    assert.equal(off.current.action, view.current.action)
    assert.equal(off.current.reasonCode, view.current.reasonCode)
    // default locale zh + default explain on
    const dflt = traceMod.traceView({ snapshot, symbol: 'AMZNUSDT', now: now + 1000, limit: 1 })
    assert.equal(dflt.current.explain.locale, 'zh')
    assert.equal(dflt.explain.locale, 'zh')
    // empty snapshot path still returns the explain index (recent may have ring rows)
    const empty = traceMod.traceView({ snapshot: null, now: now + 2000, limit: 5 })
    assert.equal(empty.empty, true)
    assert.equal(empty.current, null)
    assert.equal(empty.explain.version, 'trace-language.v1')
    assert.equal(empty.explain.currentId, null)
    // raw data is untouched by the explain layer (no fabricated attention)
    assert.equal(view.current.model.attention.available, false)
    assert.equal(view.current.model.attribution, 'model_output_only')
    assert.equal(view.current.attribution.kind, 'auditable_io_chain_not_llm_cot')

    // v3-like live run: forecast/status carries per-run evidenceCoverage/evidenceMode
    // (YS live_v3 contract) and deploy/report declare fullmarket_v3 / all. The trace
    // must surface it; explain must say "effective evidence dims 0", not claim events.
    write('yuanxi/macro/deploy.json', { active: true, version: 'ys-macro-v3-test', modelFamily: 'fullmarket', modelKind: 'fullmarket_v3', featureSet: 'all', featureContract: 'all', threshold: 0.1433, symbols: ['AMZNUSDT'] })
    write('yuanxi/macro/report.json', { ok: true, model: 'fullmarket_v3', featureSet: 'all', featureContract: 'all', features: { evidenceFeatureDim: 73, inputFeatureDim: 434, featureGroups: { asset: 50, market: 311, evidence: 73 } }, data: { inputFeatureDim: 434, featureGroups: { asset: 50, market: 311, evidence: 73 } } })
    const zeroCoverage = { evidenceMode: 'zero-mask', availableRows: 0, groups: { event: { availableRows: 0 }, calibration: { availableRows: 0 }, global: { availableRows: 0 }, memory: { availableRows: 0 }, narrative: { availableRows: 0 }, history: { availableRows: 0 }, fills: { availableRows: 0 }, evolution: { availableRows: 0 } } }
    const v3snap = merge(merge({}, snapshot), {
      yuanxi: {
        ...snapshot.yuanxi, covered: ['AMZNUSDT'],
        status: {
          ...snapshot.yuanxi.status, activeVersion: 'ys-macro-v3-test', engine: 'macro',
          forecasts: [{ key: 'AMZNUSDT', up: 0.44, down: 0.37, flat: 0.19, confidence: 0.0433, threshold: 0.1433, highConf: false, valid: false, direction: 'flat', reason: 'low_confidence', entryMs: slot, evidenceCoverage: zeroCoverage, evidenceMode: 'zero-mask' }],
          evidenceCoverage: zeroCoverage, evidenceMode: 'zero-mask',
        },
      },
      instruments: [{ ...snapshot.instruments[0], yuanxi: { covered: true, valid: false } }],
    })
    const v3view = traceMod.traceView({ snapshot: v3snap, symbol: 'AMZNUSDT', now: now + 3000, limit: 1 })
    assert.equal(v3view.current.model.family, 'fullmarket_v3', 'v3 family detected from deploy/report')
    assert.equal(v3view.current.inputs.evidence.available, true, 'per-run evidence coverage surfaced')
    assert.equal(v3view.current.inputs.evidence.source, 'per_run_forecast_or_status')
    assert.equal(v3view.current.inputs.evidence.evidenceMode, 'zero-mask')
    assert.equal(v3view.current.action, 'skip')
    assert.equal(v3view.current.reasonCode, 'low_confidence')
    assert.equal(v3view.current.explain.meta.evidenceMode, 'v3')
    assert.equal(v3view.current.explain.meta.evidenceZero, true)
    assert.match(v3view.current.explain.evidenceNote, /有效维度 0/)
    assert.match(v3view.current.explain.evidenceNote, /不能说事件\/笔记在起作用/)
    assert.match(v3view.current.explain.evidenceNote, /不是模型看空/)
    assert.ok(v3view.current.explain.warnings.find(w => w.code === 'evidence_zero'))
    // with evidenceCoverage absent again (same v3 deploy/report, forecasts cleared) the
    // raw evidence stays contract-only: explain must say coverage is UNKNOWN, not claim
    // zero and not claim events/notes are working.
    const v2again = traceMod.traceView({ snapshot: merge(snapshot, { yuanxi: { ...snapshot.yuanxi, covered: [], status: { ...snapshot.yuanxi.status, forecasts: [] } } }), symbol: 'AMZNUSDT', now: now + 4000, limit: 1 })
    assert.equal(v2again.current.inputs.evidence.coverage, null)
    assert.equal(v2again.current.inputs.evidence.available, false)
    assert.equal(v2again.current.explain.meta.evidenceMode, 'v3')
    assert.equal(v2again.current.explain.meta.evidenceZero, false)
    assert.match(v2again.current.explain.evidenceNote, /没有记录逐样本证据覆盖/)
    assert.match(v2again.current.explain.evidenceNote, /不能把结果归因于事件或笔记/)
    assert.equal(v2again.current.explain.warnings.some(w => w.code === 'evidence_zero'), false)
    assert.ok(v2again.current.explain.warnings.find(w => w.code === 'evidence_unverified'))
  } finally {
    if (prev === undefined) delete process.env.D01_STATE_DIR
    else process.env.D01_STATE_DIR = prev
    try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})
