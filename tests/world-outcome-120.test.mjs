/** 1.0.120: world-scenario 命中/未中/无效: settled scenarios leave active dials/biases; outcomes only feed calibration/Brain; UI explains who tags what. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

process.env.D01_STATE_DIR = mkdtempSync(join(tmpdir(), 'd01-world120-'))
const { saveScenario, listScenarios, scenarioDials, recordScenarioOutcome, scenarioCalibration } = await import('../packages/d01-quant/quant/world/scenarios.js')
const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')

test('1.0.120 world outcomes: 未结算 confirmed scenarios drive dials; 命中/未中 settle them out of dials; 无效 flat excluded from Brier', () => {
  const policy = saveScenario({ actor: '美联储', action: '降息', trigger: '点阵图降息两次', invalidation: '通胀反弹', probability: 0.9, impact: 'bullish', kind: 'policy', horizon: '1-3m' })
  const actor = saveScenario({ actor: '某官员', action: '加征关税', trigger: '正式签署', invalidation: '撤回', probability: 0.8, impact: 'bearish', kind: 'actor', horizon: '1-3m' })
  assert.equal(policy.outcome ?? null, null, 'saving does not label an outcome')
  assert.equal(policy.confirmed, true, 'auto-confirmed')
  assert.ok(policy.tags.includes('政策') && policy.tags.includes('偏多') && policy.tags.includes('1-3m'), 'tags auto-derived')
  let d = scenarioDials(listScenarios())
  assert.equal(d.confirmed, 2, 'two open hypotheses')
  assert.equal(d.resolved, 0)
  assert.ok(d.policy > 0 && d.actors < 0)

  recordScenarioOutcome(policy.id, 'hit')
  d = scenarioDials(listScenarios())
  assert.equal(d.confirmed, 1, 'hit scenario leaves active dials')
  assert.equal(d.resolved, 1)
  assert.equal(d.policy, null, 'resolved policy no longer contributes to policy dial')
  assert.ok(d.actors < 0)
  let cal = scenarioCalibration(listScenarios())
  assert.equal(cal.sample, 1)
  assert.equal(cal.accuracy, 1)

  recordScenarioOutcome(actor.id, 'miss')
  d = scenarioDials(listScenarios())
  assert.equal(d.confirmed, 0)
  assert.equal(d.resolved, 2)
  cal = scenarioCalibration(listScenarios())
  assert.equal(cal.sample, 2)
  assert.equal(cal.accuracy, 0.5)

  const flat = saveScenario({ actor: 'OPEC', action: '增产', trigger: '会议宣布增产', invalidation: '维持减产', probability: 0.5, impact: 'bearish', kind: 'policy', horizon: '1-3m' })
  recordScenarioOutcome(flat.id, 'flat')
  d = scenarioDials(listScenarios())
  assert.equal(d.confirmed, 0, 'flat also leaves active dials')
  assert.equal(d.resolved, 3)
  cal = scenarioCalibration(listScenarios())
  assert.equal(cal.sample, 2, 'flat/无效 is NOT scored in Brier/accuracy')
  assert.equal(cal.accuracy, 0.5)
  // bad verdict rejected (must be hit/miss/flat)
  assert.throws(() => recordScenarioOutcome(policy.id, 'maybe'), /hit \/ miss \/ flat/)
})

test('1.0.120 world UI + consumers: explanation of who tags & who uses; settled excluded from symbol bias; calibration reliability remains the live consumer', () => {
  const client = read('packages/d01-quant/client.js')
  assert.match(client, /'data-world-scenario-help': 'true'/)
  assert.match(client, /命中\/未中\/无效是人工结算标签（只有你点才写入，可改点修正；结算后退拨盘，留作校准\/复盘）/)
  assert.match(client, /未结算的已确认剧本进入政策\/人物拨盘、6–12 月政策展望与标的 bias/)
  assert.match(client, /#标签由系统按类型\/角色\/方向\/期限\/标的\/来源自动生成；命中\/未中\/无效可人工点击修正，也会由系统按期限窗口自动结算/)
  assert.match(client, /“无效”\(flat\) 表示事件没发生\/无法判定，不计入 Brier\/命中率/)
  assert.match(client, /已结算：\$\{item\.outcome\.result === 'hit' \? '命中'/)
  const sc = read('packages/d01-quant/quant/world/scenarios.js')
  assert.match(sc, /const allConfirmed = list\.filter\(item => item\.confirmed\)/)
  assert.match(sc, /const confirmed = allConfirmed\.filter\(item => !item\.outcome\)/)
  assert.match(sc, /resolved: allConfirmed\.length - confirmed\.length/)
  const profile = read('packages/d01-quant/quant/world/profile.js')
  assert.match(profile, /if \(!scenario\.confirmed \|\| scenario\.outcome\) continue/)
  assert.match(profile, /sample >= 10 \? clamp\(0\.5 \+ 0\.5 \* \(accuracy \?\? 0\.5\)/)
})
