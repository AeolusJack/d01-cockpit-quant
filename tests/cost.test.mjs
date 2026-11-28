import test from 'node:test'
import assert from 'node:assert/strict'
import { d, str, costBreakdown, simulationReport } from '../packages/d01-quant/quant/cost.js'

test('d/str round-trip without float drift', () => {
  assert.equal(str(d('0.1')), '0.1')
  assert.equal(str(d('0.2')), '0.2')
  assert.equal(str(d('-12.3456789'), 8), '-12.3456789')
  assert.equal(str(d('100000')), '100000')
  // 0.1 + 0.2 in float is 0.30000000000000004; fixed-point keeps it exact.
  assert.equal(str(d('0.1') + d('0.2')), '0.3')
})

test('str rounds half-up to the requested precision', () => {
  assert.equal(str(d('1.23456789'), 2), '1.23')
  assert.equal(str(d('1.235'), 2), '1.24') // half-up
})

test('costBreakdown for a long round trip', () => {
  const b = costBreakdown({
    side: 'long',
    entryPrice: '100',
    exitPrice: '110',
    qty: '1',
    feeBps: 4,
    slippageBps: 2,
  })
  // notional in/out = 100/110. gross = +10.
  assert.equal(b.grossPnL, '10')
  // fee = (100 + 110) * 4/10000 = 0.084
  assert.equal(b.fee, '0.084')
  // slippage = (100 + 110) * 2/10000 = 0.042
  assert.equal(b.slippage, '0.042')
  // totalCost = 0.084 + 0.042 = 0.126
  assert.equal(b.totalCost, '0.126')
  // net = 10 - 0.126 = 9.874
  assert.equal(b.netPnL, '9.874')
})

test('costBreakdown for a short round trip', () => {
  const b = costBreakdown({
    side: 'short',
    entryPrice: '100',
    exitPrice: '90',
    qty: '2',
    feeBps: 0,
    slippageBps: 0,
  })
  // short gross = (100 - 90) * 2 = 20
  assert.equal(b.grossPnL, '20')
  assert.equal(b.netPnL, '20')
})

test('costBreakdown includes funding/borrow/tax/deviation', () => {
  const b = costBreakdown({
    side: 'long', entryPrice: '100', exitPrice: '100', qty: '1',
    feeBps: 0, slippageBps: 0,
    funding: '1.5', borrow: '0.25', tax: '0.1', executionDeviation: '0.05',
  })
  assert.equal(b.funding, '1.5')
  assert.equal(b.borrow, '0.25')
  assert.equal(b.tax, '0.1')
  assert.equal(b.deviation, '0.05')
  // totalCost = 1.5 + 0.25 + 0.1 + 0.05 = 1.9
  assert.equal(b.totalCost, '1.9')
  assert.equal(b.netPnL, '-1.9')
})

test('simulationReport aggregates the minimum spec 21.4 fields', () => {
  const report = simulationReport([
    { side: 'long', entryPrice: '100', exitPrice: '110', qty: '1', feeBps: 4, slippageBps: 2 },
    { side: 'short', entryPrice: '50', exitPrice: '45', qty: '2', feeBps: 4, slippageBps: 2 },
  ], { filled: 2, attempted: 3 })
  // gross = 10 + 10 = 20; turnover = 100 + 100 = 200
  assert.equal(report.grossPnL, '20')
  assert.equal(report.trades, 2)
  assert.equal(report.turnover, '200')
  assert.equal(report.maxExposure, '100')
  assert.equal(report.fillRate, 0.6667)
  assert.ok(Number(report.fee) > 0)
  assert.ok(Number(report.slippage) > 0)
  assert.equal(report.netPnL, String(Number(report.grossPnL) - Number(report.totalCost)))
})
