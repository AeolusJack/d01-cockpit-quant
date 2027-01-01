/** 1.0.121: auto scenario settlement/historical prediction/event shock; risk-avoidance experience lane validated by drawdown & enforced as gate block. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-121-'))
process.env.D01_STATE_DIR = ROOT
const scen = await import('../packages/d01-quant/quant/world/scenarios.js')
const learn = await import('../packages/d01-quant/quant/world/scenario-learn.js')
const shockMod = await import('../packages/d01-quant/quant/world/event-shock.js')
const profileMod = await import('../packages/d01-quant/quant/world/profile.js')
const exp = await import('../packages/d01-quant/quant/memory/experiences.js')
const core = await import('../packages/d01-quant/quant/memory/core.js')
const { openMemoryDb } = await import('../packages/d01-quant/quant/memory/store.js')
const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')
const DAY = 86400000
const now = Date.now()

test('1.0.121 scenario auto-settlement: age/horizon window + price follow-through → auto hit/miss/flat; manual override still allowed', () => {
  const mk = (actor, action, impact, assets, createdAt) => scen.saveScenario({ actor, action, impact, assets, probability: 0.8, kind: 'policy', horizon: '1-3m', trigger: 't', invalidation: 'i', createdAt })
  const bull = mk('美联储', '降息', 'bullish', ['BTC'], now - 2 * DAY)
  const bear = mk('美国政府', '加关税', 'bearish', ['NVDA'], now - 2 * DAY)
  const neutral = mk('OPEC', '观望', 'neutral', ['XAU'], now - 2 * DAY)
  const young = mk('日本央行', '加息', 'bearish', ['JPY'], now - 30 * 60000)
  const priceAt = key => ({ price: key === 'BTCUSDT' ? 100 : key === 'NVDAUSDT' ? 100 : 100 })
  const priceNow = key => ({ price: key === 'BTCUSDT' ? 102 : key === 'NVDAUSDT' ? 103 : 100 })
  const r = learn.autoSettleScenarios({ now, priceAt, priceNow, force: false })
  assert.equal(r.evaluated, 3, 'three scenarios past 24h horizon; young one stays open')
  assert.equal(r.hit, 1); assert.equal(r.miss, 1); assert.equal(r.flat, 1)
  const rows = scen.listScenarios()
  const byId = Object.fromEntries(rows.map(x => [x.id, x]))
  assert.equal(byId[bull.id].outcome.result, 'hit')
  assert.equal(byId[bull.id].outcome.by, 'auto')
  assert.match(byId[bull.id].outcome.method, /price_followthrough/)
  assert.equal(byId[bear.id].outcome.result, 'miss', 'bearish +3% = miss')
  assert.equal(byId[neutral.id].outcome.result, 'flat')
  assert.equal(byId[young.id].outcome ?? null, null, '30min old stays unresolved')
  // manual override is still possible after auto settlement
  scen.recordScenarioOutcome(bear.id, 'hit')
  assert.equal(scen.listScenarios().find(x => x.id === bear.id).outcome.by, 'manual')
})

test('1.0.121 historical comparison: settled base rates give new scenarios an expected hit/miss + asset direction; event shock hits only recent open scenarios and changes shared profile', () => {
  const hist = []
  for (let i = 0; i < 7; i += 1) {
    const s = scen.saveScenario({ actor: '美联储', action: '降息', impact: 'bullish', assets: ['BTC'], probability: 0.8, kind: 'policy', horizon: '1-3m', trigger: 't', invalidation: 'i', createdAt: now - 30 * DAY })
    scen.recordScenarioOutcome(s.id, i < 5 ? 'hit' : 'miss', { by: 'auto', assetReturns: { BTCUSDT: i < 5 ? 1.5 : -1 } })
  }
  // old settled scenarios must NOT contribute to the forward event shock
  const fresh = scen.saveScenario({ actor: '美联储', action: '降息', impact: 'bullish', assets: ['BTC'], probability: 0.9, kind: 'policy', horizon: '1-3m', trigger: 't', invalidation: 'i', createdAt: now - 2 * 3600000 })
  const bearish = scen.saveScenario({ actor: '美国政府', action: '加关税', impact: 'bearish', assets: ['NVDA'], probability: 0.9, kind: 'policy', horizon: '1-3m', trigger: 't', invalidation: 'i', createdAt: now - 2 * 3600000 })
  const newItem = scen.saveScenario({ actor: '美联储', action: '降息', impact: 'bullish', assets: ['BTC'], probability: 0.8, kind: 'policy', horizon: '1-3m', trigger: 't', invalidation: 'i', createdAt: now })
  const rows = scen.listScenarios()
  const pred = rows.find(x => x.id === newItem.id).prediction
  assert.equal(pred.expected, 'hit')
  // 7 bullish + the earlier auto-settled bullish hit from test 1 → 6 hit / 1 miss
  assert.equal(pred.hitRate, 0.75)
  assert.equal(pred.sample, 8)
  assert.equal(pred.assetDirection.BTCUSDT, 1)
  assert.ok(pred.expectedMoves.BTCUSDT > 0, 'historical avg move for BTC bullish is carried')

  const shock = shockMod.eventShockFor({ scenarios: rows, now })
  assert.equal(shock.activeScenarios >= 3, true, 'settled old 7 + fresh bull/bear/new bull; only recent unresolved count')
  assert.ok(shock.keys.BTCUSDT.score > 0)
  assert.ok(shock.keys.NVDAUSDT.score < 0)
  assert.equal(shock.keys.BTCUSDT.direction, 'long')
  // shared profile: both classic & model consume riskScale/threshold/weights/symbolBias
  const prof = profileMod.buildStrategyProfile({
    worldScore: null, dials: [{ id: 'policy', value: 0 }, { id: 'actors', value: 0 }], calibration: { sample: 0, accuracy: null },
    notes: { value: null, total: 0, bull: 0, bear: 0 }, override: profileMod.DEFAULT_OVERRIDE, eventShock: shock,
  })
  assert.ok(prof.eventShock && prof.eventShock.aggregate !== 0)
  assert.ok(prof.symbolBias.BTCUSDT > 1, 'bullish shock boosts BTC sizing bias')
  assert.ok(prof.symbolBias.NVDAUSDT < 1, 'bearish shock cuts NVDA sizing bias')
  assert.ok(prof.direction > 0 || prof.direction !== 0, 'direction changes')
  assert.notEqual(prof.riskScale, 1)
  assert.ok(prof.rationale.some(x => x.includes('事件冲击')))
  const p2 = profileMod.strategyProfileFromState()
  assert.ok(p2.eventShock && Object.keys(p2.eventShock.keys ?? {}).length >= 1, 'engine fresh profile includes event shock')
  // settled scenarios no longer drive dials/symbolBias (1.0.120)
  assert.equal(scen.scenarioDials(rows).resolved >= 7, true)
})

test('1.0.121 risk-avoidance lane: compareRiskAvoid validates by drawdown/PNL after skipping; meta outcome; validated rule blocks new entries via memory core gate', () => {
  const trades = [
    ...Array.from({ length: 10 }, (_, i) => ({ side: 'long', regime: 'trendUp', pnl: -8 - (i % 3) })),
    ...Array.from({ length: 20 }, (_, i) => ({ side: 'long', regime: 'trendDown', pnl: 5 + (i % 2) })),
  ]
  const c = exp.compareRiskAvoid({ trades, regime: 'trendUp' })
  assert.equal(c.enough, true)
  assert.equal(c.verdict.label, '风险规避有效')
  assert.ok(c.ddCut > 0.5)
  assert.equal(exp.experienceAutoOutcome(c), 'validated')
  const good = exp.compareRiskAvoid({ trades: trades.map(t => t.regime === 'trendUp' ? { ...t, pnl: 6 } : t), regime: 'trendUp' })
  assert.equal(good.verdict.label, '风险规避无效')
  assert.equal(exp.experienceAutoOutcome(good), 'falsified')
  const plan = exp.validationPlan({ testSpec: { key: 'BTCUSDT', intent: 'risk-avoid', regime: 'trendUp' } })
  assert.equal(plan.intent, 'risk-avoid')
  assert.match(plan.checks.join(' '), /最大回撤/)
  // generation: distill negative regimes/symbols into risk-avoid candidates
  const src = read('packages/d01-quant/quant/memory/experiences.js')
  assert.match(src, /风险规避：\$\{worst\.regime\} 状态/)
  assert.match(src, /intent: 'risk-avoid', claim: 'risk_avoid'/)
  assert.match(src, /testSpec\.intent="risk-avoid"/)
  // durable failure lessons (count>=2) seed risk-avoid candidates when no fresh review loss cluster exists
  mkdirSync(join(ROOT, 'state'), { recursive: true })
  writeFileSync(join(ROOT, 'state', 'failure-lessons.json'), JSON.stringify({ schema: 'd01-failure-lessons/v1', lessons: [
    { title: 'ETHUSDT：当前方向被镜像打穿', count: 3, scope: { key: 'ETHUSDT' }, lesson: '避免顺势追单/加码' },
    { title: 'BTCUSDT：当前规则没有可验证优势', count: 2, scope: { key: 'BTCUSDT' }, lesson: '不要重仓' },
  ] }))
  // validated risk-avoid experience → memory_core constraint → gateFor block_open
  const db = openMemoryDb(join(ROOT, 'core.db'))
  const seeded = exp.proposeRiskAvoidCandidates({ db, now })
  assert.ok(seeded.created.length >= 1)
  assert.equal(seeded.created[0].testSpec.intent, 'risk-avoid')
  assert.match(seeded.created[0].title, /风险规避/)
  assert.ok(seeded.created[0].scope.key === 'ETHUSDT' || seeded.created[0].scope.key === 'BTCUSDT')
  const at = now
  db.prepare("INSERT INTO memory_events(event_id,type,schema_version,occurred_at,environment,instrument,regime,payload,created_at) VALUES (?,?,?,?,?,?,?,?,?)").run('d1', 'decision', 2, at, 'paper', 'BTCUSDT', 'trendUp', '{"price":100}', at)
  db.prepare("INSERT INTO memory_experiences(id,title,hypothesis,scope,status,metrics,test_spec,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)").run('exp:risk121', '风险规避：BTC trendUp', 'skip it', JSON.stringify({ key: 'BTCUSDT', regime: 'trendUp' }), 'validated', JSON.stringify({ expectancy: -8, netPnl: -12 }), JSON.stringify({ key: 'BTCUSDT', intent: 'risk-avoid', claim: 'risk_avoid' }), at, at)
  const built = core.structuredCore(db, { from: at - 3600000, to: at + 1000 })
  assert.ok(built.cells.some(cell => cell.riskAvoid === true && cell.constraints.some(x => x.includes('风险规避经验'))))
  const gate = core.gateFor([{ key: 'BTCUSDT', label: 'BTC', regime: { id: 'trendUp' } }], { db, config: { memory: { core: { enabled: true, blockOnCritical: true, cautionBias: 0.5 } } } })
  assert.equal(gate.blockOpen.has('BTCUSDT'), true, 'validated risk-avoid rule pauses new entries in that state')
  assert.ok(gate.gates.some(g => g.quality === 'risk_avoid' && /风险规避/.test(g.reason)))
  const other = core.gateFor([{ key: 'BTCUSDT', label: 'BTC', regime: { id: 'range' } }], { db, config: { memory: { core: { enabled: true, blockOnCritical: true, cautionBias: 0.5 } } } })
  assert.equal(other.blockOpen.has('BTCUSDT'), false, 'regime-scoped rule does not block other regimes')
  // validated risk-avoid rule must block even when the symbol has NO memory_core cell yet
  db.prepare("INSERT INTO memory_experiences(id,title,hypothesis,scope,status,metrics,test_spec,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)").run('exp:risk121b', '风险规避：AKEUSDT', 'skip it', JSON.stringify({ key: 'AKEUSDT' }), 'validated', '{}', JSON.stringify({ key: 'AKEUSDT', intent: 'risk-avoid' }), at, at)
  const direct = core.gateFor([{ key: 'AKEUSDT', label: 'AKE', regime: { id: 'range' } }], { db, config: { memory: { core: { enabled: true, blockOnCritical: true, cautionBias: 0.5 } } } })
  assert.equal(direct.blockOpen.has('AKEUSDT'), true, 'rule read directly from validated experiences, no core cell required')
  db.close()
})

test('1.0.121 UI: world auto-settle/prediction/event-shock help; risk-avoid legend; engine fresh profile', () => {
  const client = read('packages/d01-quant/client.js')
  assert.match(client, /'data-world-shock': 'true'/)
  assert.match(client, /自动结算\/学习/)
  assert.match(client, /'data-scenario-prediction': 'true'/)
  assert.match(client, /历史对比预测/)
  assert.match(client, /事件冲击：48h 内未结算、概率>50% 的剧本按 8h 半衰聚合到标的/)
  assert.match(client, /'data-world-shock-summary': 'true'/)
  assert.match(client, /风险规避经验（testSpec\.intent='risk-avoid'）是生存规则/)
  const engine = read('packages/d01-quant/quant/engine.js')
  assert.match(engine, /const profile = strategyProfileFromState\(\)/)
  assert.doesNotMatch(engine, /const profile = currentWorldProfile\(\) \?\? strategyProfileFromState\(\)/)
  const idx = read('packages/d01-quant/index.js')
  assert.match(idx, /endpoint\('world\/scenarios\/auto-evaluate'/)
  assert.match(idx, /autoSettleScenarios\(\{ instruments: snap\?\.instruments \?\? \[\], force: false \}\)/)
  assert.match(idx, /autoSettleScenarios\(\{ force: false \}\)/)
})
