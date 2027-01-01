import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'd01-world-'))
process.env.D01_STATE_DIR = root
const { saveScenario, listScenarios, removeScenario, scenarioDials, recordScenarioOutcome, scenarioCalibration } = await import('../packages/d01-quant/quant/world/scenarios.js')
const { strategicScale, outlookFor } = await import('../packages/d01-quant/quant/world/index.js')
const { adjustRiskForWorld } = await import('../packages/d01-quant/quant/engine.js')
const { seasonalView, eventCalendar } = await import('../packages/d01-quant/quant/world/calendar.js')
const { evolveFromJournal, strategyProfile, saveTrace, listTraces, rollbackTrace, matchStrategy } = await import('../packages/d01-quant/quant/world/strategy-evolve.js')

test('scenario requires a falsifiable trigger and invalidation', () => {
  assert.throws(() => saveScenario({ actor: '美联储', action: '降息', trigger: '', invalidation: '' }), /trigger/)
})

test('scenarios auto-confirm and enter the dials immediately', () => {
  const item = saveScenario({ actor: 'OPEC', action: '减产', trigger: '会议声明减产', invalidation: '会议无减产', probability: 0.9, impact: 'bullish', kind: 'policy', confirmed: false })
  const dials = scenarioDials(listScenarios())
  assert.equal(dials.confirmed, 1)
  assert.ok(dials.policy > 0)
  assert.ok(item.tags.includes('自动') === false)
  removeScenario(item.id)
})

test('confirmed policy and actor scenarios produce signed dials', () => {
  const policy = saveScenario({ actor: '美联储', action: '降息', trigger: '点阵图降息两次', invalidation: '通胀反弹', probability: 0.8, impact: 'bullish', kind: 'policy', confirmed: true })
  saveScenario({ actor: '某官员', action: '加关税', trigger: '正式签署', invalidation: '撤回', probability: 0.7, impact: 'bearish', kind: 'actor', confirmed: true })
  const dials = scenarioDials(listScenarios())
  assert.ok(dials.policy > 0)
  assert.ok(dials.actors < 0)
  assert.equal(dials.confirmed, 2)
  removeScenario(policy.id)
  assert.equal(listScenarios().length, 1)
})

test('world score maps to strategic risk budget', () => {
  assert.deepEqual(strategicScale(null), { scale: 1, block: false })
  assert.deepEqual(strategicScale(0.5), { scale: 1.15, block: false })
  assert.deepEqual(strategicScale(-0.3), { scale: 0.6, block: false })
  assert.deepEqual(strategicScale(-0.7), { scale: 0.6, block: true })
})

test('outlook turns dials into horizons and invalidation', () => {
  const mixed = outlookFor({ risk: 0.4, breadth: 0.3, trend126: -0.5, policy: null })
  assert.equal(mixed.short.direction, '偏多')
  assert.equal(mixed.long.direction, '偏空')
  assert.equal(mixed.long.features.valuation, null)
  assert.equal(mixed.long.coverage, 1 / 3)
  assert.ok(mixed.invalidation.length >= 2)
  assert.equal(outlookFor({ risk: 1 }).long.direction, '未知')
  assert.equal(outlookFor({}).short.direction, '未知')
})

test('confirmed scenario outcomes produce Brier and accuracy', () => {
  const a = saveScenario({ actor: '美联储', action: '降息', trigger: '点阵图', invalidation: '通胀反弹', probability: 0.8, impact: 'bullish', confirmed: true })
  const b = saveScenario({ actor: 'OPEC', action: '减产', trigger: '会议', invalidation: '无减产', probability: 0.8, impact: 'bullish', confirmed: true })
  recordScenarioOutcome(a.id, 'hit')
  recordScenarioOutcome(b.id, 'miss')
  const calibration = scenarioCalibration(listScenarios())
  assert.equal(calibration.sample, 2)
  assert.equal(calibration.accuracy, 0.5)
  assert.ok(calibration.brier > 0.3 && calibration.brier < 0.35)
})

test('engine risk sizing follows the world score', () => {
  assert.equal(adjustRiskForWorld(100, 0.5), 115)
  assert.equal(adjustRiskForWorld(100, -0.3), 60)
  assert.equal(adjustRiskForWorld(100, null), 100)
  assert.equal(adjustRiskForWorld(100, 0), 100)
})

test('A-share spring window is positive in late February', () => {
  const view = seasonalView(new Date(2026, 1, 20))
  assert.ok(view.byMarket.cn.score > 0)
  assert.ok(view.byMarket.cn.rows.some(row => row.name === '春季躁动'))
})

test('calendar surfaces the Two Sessions within 60 days', () => {
  const events = eventCalendar(new Date(2026, 1, 20), 60)
  assert.ok(events.some(event => event.name === '中国两会'))
})

test('small samples with no weight/tuning change do not create a no-op candidate (1.0.97)', () => {
  const journal = Array.from({ length: 6 }, (_, index) => ({ pnl: 20, strategyIds: ['trend'], regime: 'trendUp', at: `2026-11-3${index}` }))
  const before = strategyProfile().weights.trend
  const result = evolveFromJournal({ journal })
  assert.equal(result.weights?.trend, undefined)
  assert.equal(result.candidate, undefined, 'no weight and no tuning delta → no candidate')
  assert.match(String(result.skipped ?? ''), /no-op/)
  assert.equal(strategyProfile().weights.trend, before)
})

test('60 profitable incumbent trades cannot validate or promote a challenger', () => {
  const journal = Array.from({ length: 60 }, (_, index) => ({ pnl: 25, strategyIds: ['trend'], regime: 'trendUp', at: new Date(Date.UTC(2026, 0, 1 + index)).toISOString() }))
  const result = evolveFromJournal({ journal })
  assert.equal(result.candidate.status, 'candidate')
  assert.equal(result.candidate.validationSample, 0)
  assert.ok(result.candidate.weights.trend > 1)
  assert.equal(strategyProfile().weights.trend, undefined)
  assert.equal(evolveFromJournal({ journal }).candidate.id, result.candidate.id)
})

test('strategy trace records plans and can roll back', () => {
  const trace = saveTrace({ reason: 'test', plans: [{ key: 'BTCUSDT', net: 0.3 }] })
  assert.ok(listTraces().some(item => item.id === trace.id))
  const restored = rollbackTrace(trace.id)
  assert.equal(restored.id, trace.id)
})

test('a profitable archived combination matches its regime', () => {
  writeFileSync(join(root, 'strategy-profiles.json'), JSON.stringify({ library: [{ approved: true, conditions: { regimes: { trendUp: 20 } }, winRate: 60 }] }))
  const matched = matchStrategy('trendUp')
  assert.ok(matched)
  assert.ok(matched.conditions.regimes.trendUp >= 1)
  assert.equal(matchStrategy('squeeze'), null)
})

test('venue CVD requires 24 consecutive completed hourly quote-volume observations', async () => {
  const { hourlyFlow } = await import('../packages/d01-quant/quant/bars.js')
  const hour = 3600000
  const rows = Array.from({ length: 25 }, (_, i) => [i * hour, 1, 1, 1, 1, 1, { source: 'binance-perp', quote: 40, buy: 30 }])
  const tape = hourlyFlow(rows, 24 * hour + 3000)
  assert.equal(tape.cvd, 480)
  assert.equal(tape.turnover, 960)
  rows[5][6].source = 'binance-spot'
  assert.equal(hourlyFlow(rows, 24 * hour + 3000), null)
  assert.equal(hourlyFlow(rows, 33 * hour), null)
})

test('60 and 270 day calls mature independently without overwriting the initial prediction', async () => {
  const { openMemoryDb } = await import('../packages/d01-quant/quant/memory/store.js')
  const { scoreOutlook } = await import('../packages/d01-quant/quant/world/forecast-history.js')
  const db = openMemoryDb(':memory:')
  const forecast = () => outlookFor({ risk: 1, breadth: 1, trend126: -1 })
  const run = (day, price) => scoreOutlook(db, forecast(), { price, source: 'eastmoney' }, day * 86400000)
  try {
    run(1, 100)
    run(1, 300)
    const short = run(61, 110)
    assert.equal(short.short.validation.accuracy, 1)
    assert.equal(short.long.validation.sample, 0)
    const mature = run(271, 90)
    assert.equal(mature.long.validation.accuracy, 1)
    assert.equal(mature.short.validation.sample, 1)
  } finally { db.close() }
})

test('frozen challenger requires complete unseen venue tape; identical strategies cannot outperform', async () => {
  const { evaluateCandidate, evaluationWindow, evaluationPolicy } = await import('../packages/d01-quant/quant/world/candidate-evaluation.js')
  const candidate = { createdAt: new Date(1700000000000).toISOString(), parent: {}, weights: {}, fees: { takerBps: 4, slippageBps: 2 } }
  const { from, end } = evaluationWindow(candidate)
  const n = evaluationPolicy.warmup + evaluationPolicy.forwardBars
  const fixture = {}
  for (const key of evaluationPolicy.keys) {
    fixture[key] = Array.from({ length: n }, (_,i) => [from+i*evaluationPolicy.barMs,100,102,98,100,10,{source:'binance-perp'}])
  }
  assert.throws(() => evaluateCandidate(candidate, fixture, end-1))
  const incomplete = { ...fixture, BTCUSDT: fixture.BTCUSDT.slice(1) }
  assert.throws(() => evaluateCandidate(candidate, incomplete, end))
  const result = evaluateCandidate(candidate, fixture,end)
  assert.equal(result.net,result.parentNet)
  assert.equal(result.passed,false)
  assert.equal(result.keys.length, evaluationPolicy.keys.length)
  assert.equal(result.sample >= 5, false)
})
