import { test } from 'node:test'
import assert from 'node:assert'
import {
  validateSnapshot,
  validateBrainReport,
  validateDecisionProposal,
  riskGate,
  DECISION_ENVIRONMENTS,
} from '../packages/d01-quant/quant/providers.js'

const snapshot = {
  snapshot_id: 's-1', as_of: 1000, observed_at: 1000, data_source: 'binance',
  environment: 'paper', instrument_id: 'BTCUSDT', sequence: 7, quality: 'fresh',
}

const brainReport = {
  report_id: 'r-1', snapshot_id: 's-1', producer: 'brain', created_at: 1000, valid_until: 2000,
}

const decision = {
  proposal_id: 'p-1', snapshot_id: 's-1', strategy_version: 'v3', environment: 'paper',
  intent: 'enter_long', created_at: 1000, valid_until: 2000,
}

test('validateSnapshot 通过合法快照', () => {
  assert.equal(validateSnapshot(snapshot).ok, true)
})

test('validateSnapshot 拒绝缺字段', () => {
  for (const field of ['snapshot_id', 'as_of', 'data_source', 'instrument_id', 'quality']) {
    const { ok, errors } = validateSnapshot({ ...snapshot, [field]: null })
    assert.equal(ok, false, `${field}`)
    assert.ok(errors.some(error => error.includes(field)))
  }
})

test('validateSnapshot 拒绝 stale_after 早于 observed_at', () => {
  const { ok, errors } = validateSnapshot({ ...snapshot, stale_after: 900 })
  assert.equal(ok, false)
  assert.ok(errors.some(error => error.includes('stale_after')))
})

test('validateBrainReport 通过合法报告并拒绝缺字段', () => {
  assert.equal(validateBrainReport(brainReport).ok, true)
  assert.equal(validateBrainReport({ ...brainReport, report_id: null }).ok, false)
  assert.equal(validateBrainReport({ ...brainReport, valid_until: 500 }).ok, false)
})

test('validateDecisionProposal 通过 paper/replay 并拒绝 live', () => {
  assert.equal(validateDecisionProposal(decision).ok, true)
  assert.equal(validateDecisionProposal({ ...decision, environment: 'replay' }).ok, true)
  const { ok, errors } = validateDecisionProposal({ ...decision, environment: 'live' })
  assert.equal(ok, false)
  assert.ok(errors.some(error => error.includes('live')))
})

test('DECISION_ENVIRONMENTS 只含 paper/replay', () => {
  assert.deepEqual(DECISION_ENVIRONMENTS, ['paper', 'replay'])
})

test('riskGate 允许合法的 paper 决策', () => {
  assert.equal(riskGate(decision, { now: 1500 }).ok, true)
})

test('riskGate 拒绝 live 环境', () => {
  const { ok, reason } = riskGate({ ...decision, environment: 'live' })
  assert.equal(ok, false)
  assert.match(reason, /live/)
})

test('riskGate 拒绝过期决策', () => {
  const { ok, reason } = riskGate(decision, { now: 3000 })
  assert.equal(ok, false)
  assert.match(reason, /过期/)
})

test('riskGate 拒绝形状非法的决策（不依赖模型自报信心）', () => {
  const { ok, reason } = riskGate({ proposal_id: 'p', intent: 'enter_long' })
  assert.equal(ok, false)
  assert.match(reason, /形状非法/)
})
