import test from 'node:test'
import assert from 'node:assert/strict'
import { combine } from '../packages/d01-quant/quant/strategies.js'

// A minimal context good enough for the built-in rules to run: no candles, no
// extras, a flat regime. The point of these tests is the custom-rule boundary.
const ctx = () => ({
  features: {
    price: 100, rsi: 50, adx: 18, atr: 1, atrPct: 0.5, ema20: 100, ema50: 100,
    ret1: 0, ret6: 0, ret24: 0, bbWidthPct: 1, donchWidthPct: 1, volumeZ: 0,
    widthPctile: 50, atrPctile: 50, bbWidthPctile: 50, closes: [],
  },
  candles: [],
  regime: { id: 'range', confidence: 0.5, tone: 'neutral', features: {} },
  extras: null,
  chan: null,
})

const run = (extra) => combine(ctx(), { threshold: 0.24, extra, disabled: [], weights: {} })

test('a custom rule returning a bare number does not break the engine', () => {
  const out = run([{ id: 'good-one', family: 'custom', custom: true, score: () => 1 }])
  assert.equal(Array.isArray(out.contributions), true)
  assert.equal(Number.isFinite(out.net), true)
  const entry = out.contributions.find((c) => c.id === 'good-one')
  assert.ok(entry, 'the rule should still be counted')
  assert.equal(entry.direction, 1)
  assert.equal(entry.strength, 1)
})

test('a custom rule that throws is skipped, not fatal', () => {
  const out = run([{ id: 'boom', family: 'custom', custom: true, score: () => { throw new Error('nope') } }])
  assert.equal(out.contributions.some((c) => c.id === 'boom'), false)
  assert.equal(Number.isFinite(out.net), true)
})

test('half-filled objects are normalised', () => {
  const out = run([
    { id: 'only-strength', family: 'custom', custom: true, score: () => ({ strength: -0.5 }) },
    { id: 'only-direction', family: 'custom', custom: true, score: () => ({ direction: 1 }) },
    { id: 'garbage', family: 'custom', custom: true, score: () => ({ reason: 'nothing useful' }) },
  ])
  const strength = out.contributions.find((c) => c.id === 'only-strength')
  const direction = out.contributions.find((c) => c.id === 'only-direction')
  assert.ok(strength && direction)
  assert.equal(strength.direction, -1)
  assert.equal(direction.strength, 1)
  assert.equal(out.contributions.some((c) => c.id === 'garbage'), false)
})

test('NaN and empty results are ignored', () => {
  const out = run([
    { id: 'nan', family: 'custom', custom: true, score: () => Number.NaN },
    { id: 'empty', family: 'custom', custom: true, score: () => null },
  ])
  assert.equal(out.contributions.some((c) => c.id === 'nan'), false)
  assert.equal(out.contributions.some((c) => c.id === 'empty'), false)
  assert.equal(Number.isFinite(out.net), true)
})
