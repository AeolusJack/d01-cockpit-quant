import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { solveGoalPreset } from '../packages/d01-quant/quant/goal-preset.js'

const base = {
  equity: 5.81, leverage: 10, usedMargin: 0.72, openPositions: 4,
  sizing: { positionMode: 'manual', singlePositionPct: 0.3, minSinglePositionPct: 0.2, maxSymbolPct: 0.2, maxGrossPct: 2, maxLeverage: 3, minNotional: 25, singlePositionPct: 0.3 },
  risk: { maxPositions: 20, maxHeatPct: 17.5, maxPortfolioNotionalPct: 320, maxPerMarket: 15, maxSameSide: 10, maxFactorHeatPct: 6.5 },
  balance: { enabled: true, maxSideSharePct: 30, maxNetExposurePct: 10, minBalancePositions: 2, cryptoMaxSharePct: 5, usMaxSharePct: 5, otherMaxSharePct: 5 },
  goals: { utilizationPct: 50, positionLimit: null, perPositionMin: 0.2, perPositionMax: 0.3 },
}

test('goal preset: 50% utilization, unlimited count, per-position 0.20–0.30U solves to 10 × ~0.29U margin; caps/quotas relaxed within hard limits', () => {
  const r = solveGoalPreset(base)
  assert.equal(r.feasible, true)
  assert.equal(r.result.positions, 10)
  assert.ok(Math.abs(r.result.perPositionMarginUsd - 0.2905) < 0.002)
  assert.ok(Math.abs(r.result.perPositionNotionalUsd - 2.905) < 0.02)
  assert.equal(r.result.expectedUtilizationPct, 50)
  assert.ok(Math.abs(r.result.singlePositionPct - 0.5) < 1e-9)
  assert.equal(r.patch.sizing.positionMode, 'manual')
  assert.equal(r.patch.sizing.maxGrossPct, 5)
  assert.equal(r.patch.sizing.maxLeverage, 5)
  assert.equal(r.patch.sizing.maxSymbolPct, 1)
  assert.equal(r.patch.sizing.minSinglePositionPct, 0.05)
  assert.equal(r.patch.risk.maxPositions, 20)
  assert.equal(r.patch.risk.maxSameSide, 30)
  assert.equal(r.patch.risk.maxPerMarket, 30)
  assert.equal(r.patch.risk.maxHeatPct, 25)
  assert.equal(r.patch.risk.maxFactorHeatPct, 20)
  assert.equal(r.patch.risk.maxPortfolioNotionalPct, 500)
  assert.equal(r.patch.balance.maxSideSharePct, 100)
  assert.equal(r.patch.balance.maxNetExposurePct, 300)
  assert.equal(r.patch.balance.cryptoMaxSharePct, 100)
  assert.equal(r.patch.balance.usMaxSharePct, 100)
  assert.equal(r.patch.balance.otherMaxSharePct, 100)
  assert.ok(r.summary.join(' ').includes('50.0%'))
  assert.ok(r.summary.join(' ').includes('10 笔'))
  assert.ok(r.warnings.length > 0)
  assert.ok(r.changed.some(c => c.label === '单笔占权益'))
})

test('goal preset: 25% target needs 5 positions at the same per-position margin; per-position cap is respected', () => {
  const r = solveGoalPreset({ ...base, goals: { ...base.goals, utilizationPct: 25 } })
  assert.equal(r.feasible, true)
  assert.equal(r.result.positions, 5)
  assert.equal(r.result.expectedUtilizationPct, 25)
  assert.ok(Math.abs(r.result.perPositionMarginUsd - 0.2905) < 0.002)
  assert.ok(r.result.grossExposureMult <= 5)
  assert.equal(r.patch.risk.maxPortfolioNotionalPct, 250)
})

test('goal preset: position count limit can make the target infeasible — reports real max instead of silently loosening the limit', () => {
  const r = solveGoalPreset({ ...base, goals: { ...base.goals, positionLimit: 1 } })
  assert.equal(r.feasible, false)
  assert.equal(r.limits.maxUtilizationPct, 30) // 1 × 300% equity notional / 10x = 30% margin
  assert.match(r.error, /仓位上限 1 笔/)
  assert.equal(r.patch, undefined)
})

test('goal preset: a ~1U-margin per-position range reaches 50% with 3 positions (300% equity notional cap, gross 5×)', () => {
  const r = solveGoalPreset({ ...base, goals: { utilizationPct: 50, positionLimit: null, perPositionMin: 0.8, perPositionMax: 1.2 } })
  assert.equal(r.feasible, true)
  assert.equal(r.result.positions, 3)
  assert.ok(Math.abs(r.result.perPositionMarginUsd - 0.968) < 0.002)
  assert.ok(Math.abs(r.result.perPositionNotionalUsd - 9.68) < 0.03)
  assert.ok(r.result.singlePositionPct > 1.5 && r.result.singlePositionPct < 1.72)
  assert.equal(r.result.grossExposureMult, 5)
  assert.equal(r.patch.risk.maxPortfolioNotionalPct, 500)
  assert.equal(r.patch.sizing.maxGrossPct, 5)
})

test('goal preset: per-position range too low cannot reach 50% with 20 positions; reports max achievable', () => {
  const r = solveGoalPreset({ ...base, goals: { utilizationPct: 50, positionLimit: null, perPositionMin: 0.02, perPositionMax: 0.05 } })
  assert.equal(r.feasible, false)
  assert.ok(r.limits.maxUtilizationPct <= 17.3 && r.limits.maxUtilizationPct >= 17.1)
  assert.match(r.error, /至少需要 \d+ 笔/)
})

test('goal preset: 60% at 10x exceeds the 5× gross cap (max 50%) and is refused; at 5x it is feasible', () => {
  const no = solveGoalPreset({ ...base, goals: { ...base.goals, utilizationPct: 60, perPositionMin: 0.2, perPositionMax: 0.5 } })
  assert.equal(no.feasible, false)
  assert.equal(no.limits.maxUtilizationPct, 50)
  assert.match(no.error, /最高只能做到约 50%/)
  const yes = solveGoalPreset({ ...base, leverage: 5, goals: { ...base.goals, utilizationPct: 60, perPositionMin: 0.2, perPositionMax: 0.8 } })
  assert.equal(yes.feasible, true)
  assert.equal(yes.result.expectedUtilizationPct, 60)
  assert.equal(yes.result.positions, 5)
  assert.ok(Math.abs(yes.result.singlePositionPct - 0.6) < 0.001)
})

test('goal preset wiring: /plan/goal endpoint uses solver + saveConfig, UI has goal controls/preview, AI-flavored copy removed', () => {
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  assert.match(index, /import \{ solveGoalPreset \} from '\.\/quant\/goal-preset\.js'/)
  assert.match(index, /endpoint\('plan\/goal'/)
  assert.match(index, /if \(body\?\.dryRun === true\) return \{ ok: true, dryRun: true, feasible: plan\.feasible/)
  assert.match(index, /saveConfig\(\{ sizing: plan\.patch\.sizing, risk: plan\.patch\.risk, balance: plan\.patch\.balance \}\)/)
  const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')
  for (const attr of ['data-goal-preset', 'data-goal-utilization', 'data-goal-positions', 'data-goal-permin', 'data-goal-permax', 'data-goal-preview', 'data-goal-apply', 'data-goal-msg', 'data-live-utilization', 'data-live-used-margin']) assert.ok(client.includes(attr), attr)
  assert.match(client, /postJson\('plan\/goal', \{ dryRun: true, goals: goalPayload\(\) \}\)/)
  assert.match(client, /postJson\('plan\/goal', \{ goals: goalPayload\(\) \}\)/)
  assert.match(client, /const sizingDial = \(\(\) => \{/)
  assert.match(client, /eqNow \* 3 \/ levNow/)
  assert.match(client, /eqNow \* \(goalPreset === 'steady' \? 0\.08 : 0\.14\)/)
  const cockpit = readFileSync(new URL('../packages/cockpit/client.js', import.meta.url), 'utf8')
  for (const [name, src] of [['d01 client', client], ['cockpit client', cockpit]]) {
    for (const bad of ['用人话', '普通人话', '说人话', '摆烂', '内心独白', '模拟考', '会持续学习的全市场学生', '不偷看未来']) assert.ok(!src.includes(bad), `${name} still contains: ${bad}`)
  }
  const explain = readFileSync(new URL('../packages/d01-quant/quant/yuanxi/explain.js', import.meta.url), 'utf8')
  assert.ok(!explain.includes('内心独白'))
})
