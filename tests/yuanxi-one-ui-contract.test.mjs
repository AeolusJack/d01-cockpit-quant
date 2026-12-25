import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('current 元始 page is ONE-only: single YUANSHI-ONE model surface; obsolete unified/training-room/access components are gone', () => {
  const cockpit = read('../packages/cockpit/client.js')
  assert.match(cockpit, /◆ YUANSHI-ONE · 单一全市场持续进化模型/)
  assert.match(cockpit, /当前预测/)
  for (const legacy of ['UnifiedModelCard', 'UnifiedModelPanel', 'YuanxiTrainingRoom', 'ModelAccess', 'ModelManagement', 'TrainingRoom']) {
    assert.equal(cockpit.includes(legacy), false, `obsolete component ${legacy} must not be rendered by the ONE-only cockpit`)
  }
  // The old multi-card layout tests were removed in 1.0.97 because those cards
  // no longer exist. Current ONE UI coverage lives in yuanxi-one.test.mjs,
  // yuanxi-control-ui.test.mjs, yuanxi-pool-ui.test.mjs and the rollback tests.
  const one = read('../scripts/one-core.mjs')
  assert.match(one, /ONE_VERSION/)
  assert.match(cockpit, /cockpit\.yuanxi\.forecasts/)
})

test('built bundle is current for the ONE page + self-evolution cards (rollback/consistency/error retry) and ships no obsolete card titles as rendered components', () => {
  const built = read('../client.js')
  for (const needle of ['◆ YUANSHI-ONE · 单一全市场持续进化模型', 'data-rollback-monitor', 'data-consistency', 'data-selfevo-state', 'data-selfevo-retry']) {
    assert.ok(built.includes(needle), `built client.js missing ${needle}`)
  }
  const cockpit = read('../packages/cockpit/client.js')
  assert.equal(cockpit.includes('h(UnifiedModelCard'), false)
  assert.equal(cockpit.includes('h(YuanxiTrainingRoom'), false)
  assert.equal(cockpit.includes('h(ModelAccess'), false)
})
