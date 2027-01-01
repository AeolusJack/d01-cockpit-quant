/** 1.0.126: paper-shadow training is no longer hard-blocked by a weak world score; it keeps learning with the weak-tape risk discount. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { strategicScale } from '../packages/d01-quant/quant/world/index.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')

test('1.0.126 world score < -0.6 blocks live only; training uses ×0.6 risk discount and does not hard-block', () => {
  const weak = strategicScale(-0.6834)
  assert.equal(weak.block, true, 'worldScore -0.68 still hard-blocks NEW LIVE entries')
  assert.equal(weak.scale, 0.6, 'weak tape risk discount')
  // training formula: min(profile.riskScale, weak.scale) → 0.6; profile.blockOpen false (manual override off)
  assert.equal(Math.min(0.997, weak.scale), 0.6)
  const e = read('packages/d01-quant/quant/engine.js')
  // shadow path (first occurrence in runPaperShadowTick): no strategicScale(...).block OR
  const shadowStart = e.indexOf('export async function runPaperShadowTick')
  const shadowEnd = e.indexOf('export async function', shadowStart + 20)
  const shadow = e.slice(shadowStart, shadowEnd)
  assert.match(shadow, /const worldScale = Math\.min\(Number\(profile\?\.riskScale \?\? 1\) \|\| 1, strategicScale\(worldScore\)\.scale\)/)
  assert.match(shadow, /const worldBlock = Boolean\(profile\?\.blockOpen\)/)
  // exactly one hard world block remains in the file: the live path
  assert.equal([...e.matchAll(/const worldBlock = Boolean\(profile\?\.blockOpen\) \|\| strategicScale\(worldScore\)\.block/g)].length, 1)
  assert.match(shadow, /worldScoreHardBlock: strategicScale\(worldScore\)\.block/)
  assert.match(shadow, /lastShadowDiag = \{/)
  assert.match(e, /shadowTick: \{ lastAt: lastPaperShadowAt \|\| null, diag: lastShadowDiag \}/)
  // live path keeps the hard world block (risk-off = no new live entries); it is the
  // only occurrence and comes after the shadow path's manual-only worldBlock.
  const hardAt = e.indexOf('const worldBlock = Boolean(profile?.blockOpen) || strategicScale(worldScore).block')
  const shadowAt = e.indexOf('const worldBlock = Boolean(profile?.blockOpen)\n')
  assert.ok(hardAt > 0 && shadowAt > 0 && hardAt > shadowAt, 'live hard block after shadow manual-only block')
})

test('1.0.126 regression rationale: a weak-world tick previously set blockAll=true and skipped every paper.step update; now training still applies maxPositions/balance/gates', () => {
  const e = read('packages/d01-quant/quant/engine.js')
  // blockAll still respects manual world block + portfolio risk
  assert.match(e, /const blockAll = worldBlock \|\| portfolio\.block/)
  // paper.step still gets the same blockOpen Set (risk-avoid + extreme block) and threshold
  assert.match(e, /blockOpen: coreGate\.blockOpen === true \? true : new Set\(\[\.\.\.\(coreGate\.blockOpen \?\? \[\]\), \.\.\.shadowBlocks\]\), blockAll, proposals: null/)
  // the diagnostic records eligible vs opened for future "why 0 positions" checks
  assert.match(e, /eligible: updates\.filter\(u => \['long', 'short'\]\.includes\(u\.direction\) && u\.conviction >= entryThreshold/)
})
