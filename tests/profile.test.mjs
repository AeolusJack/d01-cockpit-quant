// 世界拨盘 → 运行台策略画像：自动、人工扰动、校准、阻断。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'd01-profile-'))
process.env.D01_STATE_DIR = dir
const { buildStrategyProfile, DEFAULT_OVERRIDE } = await import('../packages/d01-quant/quant/world/profile.js')

test('neutral profile keeps default risk and threshold', () => {
  const p = buildStrategyProfile({ worldScore: 0, dials: [], calibration: { sample: 0 }, override: DEFAULT_OVERRIDE })
  assert.equal(p.direction, 0)
  assert.equal(p.riskScale, 1)
  assert.equal(p.threshold, 0.24)
  assert.equal(p.blockOpen, false)
})

test('human disturbance changes direction, risk and threshold', () => {
  const p = buildStrategyProfile({
    worldScore: 0,
    dials: [],
    calibration: { sample: 0 },
    override: { ...DEFAULT_OVERRIDE, enabled: true, direction: 0.8, riskScale: 1.2, thresholdDelta: -0.02 },
  })
  assert.ok(p.direction > 0.5)
  assert.ok(p.riskScale > 1)
  assert.ok(p.threshold < 0.24)
  assert.equal(p.mode, 'manual')
})

test('human can block new entries and set per-symbol bias', () => {
  const p = buildStrategyProfile({
    worldScore: 0,
    dials: [],
    calibration: { sample: 0 },
    override: { ...DEFAULT_OVERRIDE, enabled: true, blockOpen: true, symbolBias: { BTC: 0.5 } },
  })
  assert.equal(p.blockOpen, true)
  assert.equal(p.symbolBias.BTC, 0.5)
})

test('negative world score reduces risk and raises threshold', () => {
  const p = buildStrategyProfile({ worldScore: -0.8, dials: [], calibration: { sample: 20, accuracy: 0.8 }, override: DEFAULT_OVERRIDE })
  assert.ok(p.riskScale < 1)
  assert.ok(p.threshold > 0.24)
  assert.ok(p.rationale.length >= 3)
})

test.after(() => rmSync(dir, { recursive: true, force: true }))
