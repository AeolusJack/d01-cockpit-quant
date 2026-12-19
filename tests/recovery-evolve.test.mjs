import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { staleOrderIds, finalStates } from '../packages/d01-quant/quant/execution.js'
import { autoEvolveClassic } from '../packages/d01-quant/quant/classic-evolve.js'

test('stale unconfirmed orders: archive >10min only when no exchange position; filled/recent/remote-held are not orphaned', () => {
  const now = 1_000_000_000
  const orders = [
    { clientOrderId: 'old-unknown', key: 'INJUSDT', status: 'unknown', updatedAt: now - 12 * 3600_000 },
    { clientOrderId: 'old-pending', key: 'SOLUSDT', status: 'sent', updatedAt: now - 20 * 60_000 },
    { clientOrderId: 'filled', key: 'SOLUSDT', status: 'filled', updatedAt: now - 24 * 3600_000 },
    { clientOrderId: 'recent', key: 'INJUSDT', status: 'unknown', updatedAt: now - 60_000 },
    { clientOrderId: 'remote-held', key: 'BTCUSDT', status: 'unknown', updatedAt: now - 24 * 3600_000 },
  ]
  const ids = staleOrderIds(orders, { now, olderThanMs: 10 * 60_000, remoteKeys: new Set(['BTCUSDT']) })
  assert.deepEqual(ids.sort(), ['old-pending', 'old-unknown'])
  assert.equal(finalStates.has('orphan'), true)
})

test('classic auto-evolution: verifies due candidates and promotes only when validation.passed; errors retried, never promote failed', async () => {
  const calls = { verify: [], promote: [] }
  const rows = [
    { id: 'cand-a', status: 'candidate' },
    { id: 'cand-b', status: 'candidate' },
    { id: 'cand-c', status: 'candidate' },
    { id: 'eligible-d', status: 'eligible', validation: { passed: true } },
    { id: 'failed-e', status: 'candidate' },
  ]
  const out = await autoEvolveClassic({
    now: 123, enabled: true, persist: false,
    list: () => rows,
    verify: async id => {
      calls.verify.push(id)
      if (id === 'cand-a') return { passed: true }
      if (id === 'cand-c') throw new Error('独立验证窗口尚未结束')
      if (id === 'failed-e') { const e = new Error('insufficient'); e.code = 'fail'; throw e }
      return { passed: false }
    },
    promote: id => { calls.promote.push(id); return { id } },
  })
  assert.deepEqual(calls.verify, ['cand-a', 'cand-b', 'cand-c', 'failed-e'])
  assert.deepEqual(calls.promote, ['cand-a', 'eligible-d'])
  assert.equal(out.verified, 2) // a + b returned a verification result; c (window) / e (error) count as errors/retry
  assert.equal(out.promoted, 2)
  assert.equal(out.errors.length, 1, 'only real failure recorded; window-not-ended is normal')
  assert.equal(out.enabled, true)
})

test('wiring: recovery auto-orphan, paper-only not blocked, dual start clears stale, classic auto-evolve scheduler + shadow journaling + autotrain status', () => {
  const engine = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  const exec = readFileSync(new URL('../packages/d01-quant/quant/execution.js', import.meta.url), 'utf8')
  assert.match(exec, /const finalStates = new Set\(\['filled', 'rejected', 'expired', 'canceled', 'orphan'\]\)/)
  assert.match(exec, /export function resolveStaleOrders/)
  assert.match(exec, /export function staleOrderIds/)
  assert.match(engine, /resolveStaleOrders\(\{\s*\n\s*olderThanMs: 10 \* 60_000,/)
  assert.match(engine, /const relevant = info\.live\s*\n\s*\? pending\.filter/)
  assert.match(engine, /historyOnly: info\.live \? 0 : pending\.length/)
  assert.match(engine, /archive.*orphan|orphan-archived|历史未确认订单 \$\{archived\.length\} 笔已自动归档/)
  assert.match(index, /resolveStaleOrders\(\{ olderThanMs: 10 \* 60_000, remoteKeys: new Set\(livePositions\.positions\) \}\)/)
  assert.match(index, /autoEvolveClassic/)
  assert.match(index, /d01-quant: classic auto-evolve/)
  assert.match(index, /evolution: classicEvolutionStatus\(\)/)
  assert.match(index, /endpoint\('evolution\/classic'/)
  assert.match(engine, /source: venueInfo\(\)\.live \? 'live' : 'paper'/)
  assert.match(engine, /recordAutotrain\(\{\s*\n\s*equity: shadow\.equity, closed: shadow\.events \?\? \[\], trades: current\.trades \?\? \[\],\s*\n\s*openPositions: shadow\.positions \?\? Object\.values\(current\.positions \?\? \{\}\), source: 'paper'/)
  assert.match(engine, /events, positions: Object\.values\(current\.positions \?\? \{\}\), positionCount: Object\.keys\(current\.positions \?\? \{\}\)\.length/)
})
