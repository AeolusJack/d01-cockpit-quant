/** 1.0.116: ONE full-data training + 4h cadence (fix 400/8404 blocks every 30min under-sampling). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { explorationPlan } from '../scripts/one-gate.mjs'
import { DEFAULT_ONE_CONFIG } from '../scripts/one-core.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')
const active = { version: 'r34', checkpoint: 'r34.pt', previousActive: { version: 'r33', checkpoint: 'r33.pt' } }

test('1.0.116 ONE full-data: maxTrainBlocks=0 means ALL in base and every exploration branch (no 400 cap)', () => {
  const cfg = { epochs: 4, maxTrainBlocks: 0, lr: 0.0002 }
  const base = explorationPlan({ consecutiveRejects: 0, config: cfg, active })
  assert.equal(base.maxTrainBlocks, 0, 'normal round uses all 8,404 train blocks')
  assert.equal(base.epochs, 4)
  const ex = explorationPlan({ consecutiveRejects: 5, config: cfg, active })
  assert.equal(ex.explore, true)
  assert.equal(ex.maxTrainBlocks, 0, 'exploration preserves full data (old code capped at 400)')
  const special = explorationPlan({ consecutiveRejects: 8, config: cfg, active })
  assert.equal(special.maxTrainBlocks, 0, 'r13t restart also full data')
  const explicitFull = explorationPlan({ consecutiveRejects: 5, config: { epochs: 4, maxTrainBlocks: 80, fullTrain: true }, active })
  assert.equal(explicitFull.maxTrainBlocks, 0)
  // legacy configs without full-data mode keep the old bounded exploration behaviour
  const legacy = explorationPlan({ consecutiveRejects: 2, config: { epochs: 1, maxTrainBlocks: 80 }, active })
  assert.equal(legacy.maxTrainBlocks, 160)
})

test('1.0.116 full-data defaults survive 1.0.118 cadence change: all blocks, 0.5h safety cap; daily/2ep/5e-5 tuned in 118', () => {
  assert.equal(DEFAULT_ONE_CONFIG.trainEveryMin, 1440)
  assert.equal(DEFAULT_ONE_CONFIG.maxTrainBlocks, 0)
  assert.equal(DEFAULT_ONE_CONFIG.epochs, 2)
  assert.equal(DEFAULT_ONE_CONFIG.lr, 0.00005)
  assert.equal(DEFAULT_ONE_CONFIG.maxHours, 0.5)
})

test('1.0.116 wiring: configure accepts maxTrainBlocks=0; planned blocks passed to one_train; log shows ALL', () => {
  const y = read('scripts/yuanshi-one.mjs')
  const ev = read('scripts/one-evolve.mjs')
  const core = read('scripts/one-core.mjs')
  assert.match(y, /k === 'maxTrainBlocks' && Number\(patch\[k\]\) === 0/)
  assert.match(ev, /'--max-train-blocks', String\(plan\?\.maxTrainBlocks/)
  assert.match(ev, /plan\.maxTrainBlocks === 0 \? 'ALL' : plan\.maxTrainBlocks/)
  assert.match(ev, /trainEveryMin \|\| 30/)
  assert.match(core, /trainEveryMin: 1440/)
  assert.match(core, /maxTrainBlocks: 0/)
})
