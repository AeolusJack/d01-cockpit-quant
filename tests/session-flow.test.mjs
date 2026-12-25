import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd01-session-'))
process.env.D01_STATE_DIR = dir
const { sessionInfo } = await import('../packages/d01-quant/quant/world/session.js')
const { flowView } = await import('../packages/d01-quant/quant/world/flow.js')
const { autoConfirmDrafts } = await import('../packages/d01-quant/quant/world/actors.js')

test('US session phases and multipliers', () => {
  const premarket = sessionInfo('us', new Date('2026-12-01T14:00:00Z')) // 09:00 ET
  assert.equal(premarket.phase, 'premarket')
  assert.equal(premarket.thresholdMult, 1.1)
  const open = sessionInfo('us', new Date('2026-12-01T15:00:00Z')) // 10:00 ET
  assert.equal(open.phase, 'open')
  const weekend = sessionInfo('us', new Date('2026-12-05T15:00:00Z'))
  assert.equal(weekend.phase, 'weekend')
  assert.equal(weekend.riskMult, 0.5)
})

test('big-money proxy reads breadth and leaders', () => {
  const view = flowView({ instruments: [
    { key: 'A', pct: 2, quote: { turnover: 100 } },
    { key: 'B', pct: 1, quote: { turnover: 80 } },
    { key: 'C', pct: -1, quote: { turnover: 20 } },
  ] })
  assert.equal(view.breadth, 0.667)
  assert.equal(view.side, '多头主导')
  assert.ok(view.score > 0)
  assert.equal(view.leaders[0].key, 'A')
})

test('big-money proxy accepts engine pct24 snapshots', () => {
  const view = flowView({ instruments: [
    { key: 'A', pct24: 2, extras: { pricePct: 2 } },
    { key: 'B', pct24: 1, extras: { pricePct: 1 } },
    { key: 'C', pct24: -1, extras: { pricePct: -1 } },
  ] })
  assert.equal(view.breadth, 0.667)
  assert.equal(view.bigMoney, null)
  assert.equal(view.side, '多头扩散')
  assert.ok(view.score > 0)
})

test('high-influence drafts auto-confirm after 4 hours', () => {
  const created = new Date(Date.now() - 5 * 3600000).toISOString()
  fs.mkdirSync(path.join(dir, 'state'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'state', 'world-drafts.json'), JSON.stringify({ items: [{
    id: 'dr_auto', kind: 'policy', actor: '美联储', action: '意外加息', probability: 0.8,
    horizon: '1-3m', impact: 'bearish', assets: ['BTC'], trigger: 'FOMC', invalidation: '通胀回落',
    source: 'test', createdAt: created, confidence: 80,
  }] }))
  const result = autoConfirmDrafts()
  assert.equal(result.confirmed.length, 1)
  const scenarios = JSON.parse(fs.readFileSync(path.join(dir, 'state', 'world-scenarios.json'), 'utf8'))
  const item = Array.isArray(scenarios) ? scenarios[0] : (scenarios.scenarios ?? scenarios.items)[0]
  assert.equal(item.confirmedBy, 'auto')
  assert.match(item.autoRule, /影响力/)
})
