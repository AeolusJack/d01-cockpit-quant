/** 1.0.118: recent rolling holdout (trainEnd=today-6d, val 2d, test 3d) + once-daily full-data training. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { DEFAULT_ONE_CONFIG, oneHoldoutDates } from '../scripts/one-core.mjs'
import { explorationPlan } from '../scripts/one-gate.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')
const active = { version: 'r34', checkpoint: 'r34.pt', previousActive: { version: 'r33', checkpoint: 'r33.pt' } }

test('1.0.118 holdout: trainEnd=today-6d, val=today-5d..today-4d (2d), test=today-3d.. (3d); 8 more recent days in training than 14d gap', () => {
  const d = oneHoldoutDates(DEFAULT_ONE_CONFIG, Date.parse('2026-12-24T14:00:00Z'))
  assert.deepEqual(d, { trainEnd: '2026-12-18', valStart: '2026-12-19', valEnd: '2026-12-20', testStart: '2026-12-21' })
  const prev = oneHoldoutDates({ holdout: { trainEndDaysAgo: 14, valStartDaysAgo: 13, valEndDaysAgo: 7, testStartDaysAgo: 6 } }, Date.parse('2026-12-24T14:00:00Z'))
  assert.equal(prev.trainEnd, '2026-12-10')
  // next UTC day both roll forward one day (train grows +1 day; val/test slide, not accumulate)
  const next = oneHoldoutDates(DEFAULT_ONE_CONFIG, Date.parse('2026-12-25T14:00:00Z'))
  assert.deepEqual(next, { trainEnd: '2026-12-19', valStart: '2026-12-20', valEnd: '2026-12-21', testStart: '2026-12-22' })
  const hv = Object.values(d)
  assert.equal(hv.length, 4)
  // train < val < test (disjoint, chronological)
  assert.ok(d.trainEnd < d.valStart && d.valStart <= d.valEnd && d.valEnd < d.testStart)
})

test('1.0.118 once-daily full-data defaults + LR/epochs tuned for 8,500 blocks', () => {
  assert.equal(DEFAULT_ONE_CONFIG.trainEveryMin, 1440) // 24h, one round/day
  assert.equal(DEFAULT_ONE_CONFIG.trainEveryMin / 60, 24)
  assert.equal(DEFAULT_ONE_CONFIG.maxTrainBlocks, 0) // all blocks
  assert.equal(DEFAULT_ONE_CONFIG.epochs, 2) // was 4; full data has ~10x steps/epoch
  assert.equal(DEFAULT_ONE_CONFIG.lr, 0.00005) // was 2e-4; avoids r213/r214 collapse
  assert.equal(DEFAULT_ONE_CONFIG.maxHours, 0.5)
  assert.deepEqual(DEFAULT_ONE_CONFIG.holdout, { trainEndDaysAgo: 6, valStartDaysAgo: 5, valEndDaysAgo: 4, testStartDaysAgo: 3 })
})

test('1.0.118 exploration keeps full data + low base LR; source wires holdout args + config patch', () => {
  const cfg = { ...DEFAULT_ONE_CONFIG }
  const base = explorationPlan({ consecutiveRejects: 0, config: cfg, active })
  assert.equal(base.maxTrainBlocks, 0)
  assert.equal(base.epochs, 2)
  assert.equal(base.lr, 0.00005)
  const ex2 = explorationPlan({ consecutiveRejects: 2, config: cfg, active })
  assert.equal(ex2.maxTrainBlocks, 0, 'exploration still all blocks')
  assert.equal(ex2.lr, 0.0001, 'exploration doubles the lower base lr')
  const ev = read('scripts/one-evolve.mjs')
  assert.match(ev, /oneHoldoutDates/)
  assert.match(ev, /'--train-end', hd\.trainEnd, '--val-start', hd\.valStart, '--val-end', hd\.valEnd, '--test-start', hd\.testStart/)
  const y = read('scripts/yuanshi-one.mjs')
  assert.match(y, /'maxHours', 'lr'\]/)
  assert.match(y, /patch\.holdout && typeof patch\.holdout === 'object'/)
  assert.match(y, /h\.trainEndDaysAgo > h\.valStartDaysAgo && h\.valStartDaysAgo > h\.valEndDaysAgo/)
})
