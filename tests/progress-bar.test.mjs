import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')

test('run 距止盈/距止损 progress bars are 0..1 fractions: 0.20%/23% ≈ 0.87% width, not 87%/clamped 100%', () => {
  // ProgressBar maps value (0..1) to width% by multiplying by 100.
  assert.match(client, /function ProgressBar\(\{ value, color, label \}\)/)
  assert.match(client, /width: `\$\{\(Math\.max\(0, Math\.min\(1, value\)\) \* 100\)\.toFixed\(1\)\}%`/)
  // Live progress must be changePct / goal (a fraction), NOT multiplied by 100.
  assert.match(client, /const liveProgressToProfit = tpGoal > 0 \? Math\.max\(0, Math\.min\(1, changePct \/ tpGoal\)\)/)
  assert.match(client, /const liveProgressToLoss = slGoal > 0 \? Math\.max\(0, Math\.min\(1, -changePct \/ slGoal\)\)/)
  assert.doesNotMatch(client, /liveProgressToProfit = .*\* 100/)
  assert.doesNotMatch(client, /liveProgressToLoss = .*\* 100/)
  // Numeric sanity: 0.20% / 23% → 0.0087 (≈1% bar), 0.20% / 12% loss side → 0.
  const changePct = 0.20, tpGoal = 23, slGoal = 12
  const up = Math.max(0, Math.min(1, changePct / tpGoal))
  const down = Math.max(0, Math.min(1, -changePct / slGoal))
  assert.ok(Math.abs(up - 0.0087) < 0.0001)
  assert.equal(down, 0)
  assert.equal((up * 100).toFixed(1), '0.9')
})
