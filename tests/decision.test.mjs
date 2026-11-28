import { test } from 'node:test'
import assert from 'node:assert/strict'
import { summarizeDecision, DECISION_ENVIRONMENT } from '../packages/d01-quant/quant/decision.js'

function instrument(key, label, direction, conviction, vetoed = false, kind = 'perp') {
  return { key, label, kind, signal: { direction, conviction, vetoed } }
}

test('summarizeDecision is always paper and reports quant-only without a brain', () => {
  const decision = summarizeDecision({ instruments: [], summary: { equity: 100000, pnl: 0, pnlPct: 0, openPositions: [] }, risk: null, brain: { enabled: false, last: null }, config: {} })
  assert.equal(decision.environment, DECISION_ENVIRONMENT)
  assert.equal(decision.stance, 'quant-only')
  assert.equal(decision.conviction, 0)
  assert.deepEqual(decision.topSignals, [])
})

test('summarizeDecision picks the top 3 non-flat, non-vetoed, non-index signals', () => {
  const instruments = [
    instrument('BTC', 'BTC', 'long', 0.6),
    instrument('ETH', 'ETH', 'short', 0.5),
    instrument('SOL', 'SOL', 'long', 0.4),
    instrument('BNB', 'BNB', 'long', 0.3),
    instrument('XRP', 'XRP', 'long', 0.9, true), // vetoed → excluded
    instrument('SH000001', '上证', 'flat', 0.2, false, 'index'), // index → excluded
  ]
  const decision = summarizeDecision({ instruments, summary: null, risk: null, brain: { enabled: false, last: null }, config: {} })
  assert.equal(decision.topSignals.length, 3)
  assert.equal(decision.topSignals[0].key, 'BTC')
  assert.equal(decision.topSignals[0].direction, 'long')
  assert.ok(decision.topSignals.every(sig => sig.key !== 'XRP'))
  assert.ok(decision.topSignals.every(sig => sig.key !== 'SH000001'))
})

test('summarizeDecision quotes brain stance and conviction but keeps risk deterministic', () => {
  const decision = summarizeDecision({
    instruments: [],
    summary: { equity: 105000, pnl: 5000, pnlPct: 5, openPositions: [] },
    risk: { group: 'green', summary: 'healthy' },
    brain: { enabled: true, last: { stance: 'risk-on', conviction: 0.72, tape: '缩量反抽', note: 'n' } },
    config: {},
  })
  assert.equal(decision.stance, 'risk-on')
  assert.equal(decision.conviction, 0.72)
  assert.equal(decision.tape, '缩量反抽')
  assert.equal(decision.riskGroup, 'green')
  assert.equal(decision.pnlPct, 5)
})
