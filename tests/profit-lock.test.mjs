import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { profitLockTarget } from '../packages/d01-quant/quant/profit-lock.js'

const shortPos = { entry: 100, side: 'short' }
const longPos = { entry: 100, side: 'long' }

test('profit lock trigger is leveraged/margin return (price move × leverage); higher leverage locks more margin profit', () => {
  // short at 10x, price falls 2% → +20% margin → trigger 20%, lock 50% → lock 10% margin → stop at 99 (1% below entry)
  const a = profitLockTarget({ position: shortPos, price: 98, leverage: 10, triggerPct: 20, ratioPct: 50 })
  assert.equal(a.triggered, true)
  assert.equal(a.peakPct, 20)
  assert.equal(a.lockedPct, 10)
  assert.ok(Math.abs(a.targetStop - 99) < 1e-9)
  // 20x: only 1% price fall = 20% margin → trigger; lock 10% margin → stop at 99.5
  const b = profitLockTarget({ position: shortPos, price: 99, leverage: 20, triggerPct: 20, ratioPct: 50 })
  assert.equal(b.triggered, true)
  assert.equal(b.peakPct, 20)
  assert.ok(Math.abs(b.targetStop - 99.5) < 1e-9)
  // same 2% move at 20x = 40% margin → lock 20% margin; stop at 99 (same price-level protection but 2x locked margin)
  const c = profitLockTarget({ position: shortPos, price: 98, leverage: 20, triggerPct: 20, ratioPct: 50 })
  assert.equal(c.peakPct, 40)
  assert.equal(c.lockedPct, 20)
  assert.ok(Math.abs(c.targetStop - 99) < 1e-9)
  // long at 10x, +2% → +20% margin → stop at 101
  const d = profitLockTarget({ position: longPos, price: 102, leverage: 10, triggerPct: 20, ratioPct: 50 })
  assert.equal(d.triggered, true)
  assert.ok(Math.abs(d.targetStop - 101) < 1e-9)
})

test('profit lock does not trigger before threshold; peak ratchets and never regresses', () => {
  const before = profitLockTarget({ position: shortPos, price: 99.5, leverage: 10, triggerPct: 20, ratioPct: 50 })
  assert.equal(before.triggered, false)
  assert.equal(before.targetStop, null)
  const peak = profitLockTarget({ position: { ...shortPos, profitLockPeakPct: 25 }, price: 99.8, leverage: 10, triggerPct: 20, ratioPct: 50 })
  assert.equal(peak.peakPct, 25) // peak kept even when price pulls back
  assert.equal(peak.triggered, true)
  assert.ok(Math.abs(peak.targetStop - 98.75) < 1e-9) // lock 12.5% margin / 10 = 1.25% price
})

test('profit lock is wired into paper.step per symbol + dials/API exist; live rows have manual close and aligned columns', () => {
  const paper = readFileSync(new URL('../packages/d01-quant/quant/paper.js', import.meta.url), 'utf8')
  const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  const policy = readFileSync(new URL('../packages/d01-quant/quant/sizing-policy.js', import.meta.url), 'utf8')
  assert.match(paper, /import \{ profitLockTarget \} from '\.\/profit-lock\.js'/)
  assert.match(paper, /const pl = sizing\?\.profitLock/)
  assert.match(paper, /position\.profitLockPeakPct = lock\.peakPct/)
  assert.match(paper, /mode: 'profit-lock'/)
  assert.match(paper, /if \(!position\.trail\) position\.trail = 'profit-lock'/)
  assert.match(policy, /sizing\.profitLock = \{/)
  assert.match(index, /profitLockEnabled/)
  assert.match(index, /profitLockTriggerPct/)
  assert.match(index, /profitLockRatioPct/)
  for (const id of ['profitLockEnabled', 'profitLockTriggerPct', 'profitLockRatioPct']) assert.match(client, new RegExp("id: '" + id + "'"))
  // live single-symbol manual close restored; paper keeps its per-row close.
  assert.match(client, /'data-live-close': row\.key/)
  assert.match(client, /closePositions\(row\.key\)/)
  assert.match(client, /data-live-positions/)
  // header + row use same grid string and numeric headers are right-aligned.
  assert.ok((client.match(/minmax\(66px,1\.1fr\) 26px 64px 66px 66px 40px 58px 98px 34px/g) ?? []).length >= 2, 'live header/row share one grid template')
  assert.match(client, /\[\['标的', 'left'\], \['方向', 'center'\], \['数量', 'right'\]/)
})
