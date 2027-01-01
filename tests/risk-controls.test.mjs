import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PERP_DEFAULTS, sizeEntry } from '../packages/d01-quant/quant/portfolio.js'
import { controlEntryThreshold } from '../packages/d01-quant/quant/yuanxi/arbitration.js'

const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')
const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
const engine = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
const policy = readFileSync(new URL('../packages/d01-quant/quant/sizing-policy.js', import.meta.url), 'utf8')

const CRITICAL = ['maxPositions', 'maxHeatPct', 'maxPortfolioNotionalPct', 'maxPerMarket', 'maxSameSide', 'maxFactorHeatPct',
  'maxSymbolPct', 'maxGrossPct', 'maxLeverage', 'minNotional', 'leverage', 'entryThreshold',
  'negAction', 'negDrawdownPct', 'negVelocityPct', 'negFundingApr', 'negBasisBps', 'posAction', 'posGivebackPct', 'posArmPct',
  'cooldownMinutes', 'freezeMinutes', 'brainFreezeMinutes', 'riskPerTrade', 'smallBookRiskPct', 'mediumBookRiskPct',
  'riskHardCapMult', 'minPositionPct', 'maxPositionPct', 'maxVolumeParticipationPct', 'profitLockEnabled', 'profitLockTriggerPct', 'profitLockRatioPct']

test('risk/sizing control center exposes every limit as a manual dial with recommendation + hint + example', () => {
  for (const id of CRITICAL) assert.match(client, new RegExp("id: '" + id + "'"), `missing dial ${id}`)
  assert.match(client, /data-risk-controls/)
  assert.match(client, /data-risk-controls-save/)
  assert.match(client, /data-risk-controls-recommend/)
  assert.match(client, /影响：\$\{row\.hint\}/)
  assert.match(client, /例：\$\{row\.example\}/)
  assert.match(client, /推荐 \$\{row\.rec\}/)
  assert.match(client, /'data-control-number': row\.id/)
  assert.match(client, /controls\/apply/)
  assert.match(client, /下一 tick（≤约60秒）重新 loadConfig/)
  assert.match(client, /h\(RiskControlsPanel, \{ state \}\)/)
})

test('controls API keeps all limits in config and returns hot-effective metadata', () => {
  assert.match(index, /endpoint\('controls', async \(\) =>/)
  assert.match(index, /endpoint\('controls\/apply', async \(_url, req\) =>/)
  for (const key of ['maxPositions', 'maxHeatPct', 'maxPortfolioNotionalPct', 'maxPerMarket', 'maxSameSide', 'maxFactorHeatPct', 'cooldownMinutes', 'freezeMinutes', 'brainFreezeMinutes']) {
    assert.ok(index.includes(key), `controls/apply missing ${key}`)
  }
  for (const key of ['minPositionPct', 'maxPositionPct', 'maxVolumeParticipationPct', 'smallBookRiskPct', 'mediumBookRiskPct', 'riskHardCapMult', 'maxLeverage', 'entryThreshold']) {
    assert.ok(index.includes(key), `controls/apply missing ${key}`)
  }
  assert.match(index, /effective: 'next_tick'/)
  assert.match(index, /current = loadConfig\(\)/)
  assert.match(index, /saveConfig\(\{ risk,/)
  assert.match(index, /saveSizing\(sizing\)/)
})

test('engine reads the dialed limits each tick (no restart): maxPositions, cooldown/freeze, risk factors, entry threshold', () => {
  assert.match(policy, /sizing\.maxPositions = Math\.max\(1, Math\.min\(20, Math\.round\(Number\(config\?\.risk\?\.maxPositions \?\? 6\) \|\| 6\)\)\)/)
  assert.match(policy, /sizing\.limited|sizing\.maxLeverage = /)
  assert.match(policy, /sizing\.limits = \{ \.\.\.\(sizing\.limits \?\? \{\}\), maxPositions: sizing\.maxPositions \}/)
  assert.match(engine, /config:\s*\{ \.\.\.config, risk: \{ \.\.\.\(config\.risk \?\? \{\}\), maxPositions: sizing\.maxPositions \} \}/)
  assert.match(engine, /config\.risk\?\.cooldownMinutes \?\? 20/)
  assert.match(engine, /config\.risk\?\.freezeMinutes \?\? 45/)
  assert.match(engine, /config\.risk\?\.brainFreezeMinutes \?\? 20/)
  assert.match(engine, /loadConfig\(\)\?\.risk\?\.brainFreezeMinutes \?\? 20/)
  assert.match(engine, /const config = loadConfig\(\)/)
  // a changed config invalidates a stale run step but the next tick reloads it; save path does not stop a run
  assert.match(engine, /JSON\.stringify\(config\) === JSON\.stringify\(loadConfig\(\)\)/)
})

test('entry threshold dial; small book uses min-ratio floor over risk-hard-cap; large book risk-hard-cap still binds', () => {
  assert.equal(controlEntryThreshold({ mode: 'model_primary' }, 0.24), 0.24)
  assert.equal(controlEntryThreshold({ mode: 'model_primary', entryThreshold: 0.4 }, 0.24), 0.4)
  assert.equal(controlEntryThreshold({ mode: 'blend', blendThreshold: 0.3, entryThreshold: 0.5 }, 0.24), 0.5)

  const perp = { ...PERP_DEFAULTS, maxSymbolPct: 0.2, maxGrossPct: 1.5, minNotional: 25, smallBookRiskPct: 0.01, mediumBookRiskPct: 0.02, riskHardCapMult: 1 }
  // Small book (6U < smallBookUsd 100): fixed min ratio 20% = 1.2U wins; risk-hard cap is
  // lifted to at least the min target so a 6U book is not permanently skipped.
  const tight = sizeEntry({ equity: 6, price: 100, stopDistance: 20, leverage: 10, perp, positionMode: 'auto', liquidityUsd: 50e6 })
  assert.equal(tight.notional, 1.2)
  const looser = sizeEntry({ equity: 6, price: 100, stopDistance: 20, leverage: 10, perp: { ...perp, riskHardCapMult: 2 }, positionMode: 'auto', liquidityUsd: 50e6 })
  assert.equal(looser.notional, 1.2)
  // Large book (1000U): auto rec 8% = 80U target; 1% risk × 1 × (100/20)=50U hard cap binds.
  const largeTight = sizeEntry({ equity: 1000, price: 100, stopDistance: 20, leverage: 10, perp, positionMode: 'auto', liquidityUsd: 50e6 })
  assert.equal(largeTight.notional, 50)
  const largeLooser = sizeEntry({ equity: 1000, price: 100, stopDistance: 20, leverage: 10, perp: { ...perp, riskHardCapMult: 2 }, positionMode: 'auto', liquidityUsd: 50e6 })
  assert.equal(largeLooser.notional, 80) // hard cap 100U > target 80U
})
