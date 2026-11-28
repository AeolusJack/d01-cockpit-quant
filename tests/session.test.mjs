/**
 * Regression tests for the run-control / session state machine.
 *
 * Locks in the spec 26.2 stop-semantics fixes: a `runId` epoch on every start,
 * an atomic single-write stop (no window where `status:'stopped'` exists without
 * its history row), and an idempotent stop.
 *
 * Every test runs against an isolated `D01_STATE_DIR`; the real user state under
 * `~/.dsh/d01-quant` is never touched.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-session-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const session = await import('../packages/d01-quant/quant/session.js')

const STATE_FILE = join(ROOT, 'state', 'session.json')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const GOALS = { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 40 }

test('start assigns a fresh runId epoch and resets counters', () => {
  const started = session.start({ ...GOALS, equity: 100000 })
  assert.equal(started.ok, true)
  assert.equal(started.session.status, 'running')
  assert.match(String(started.session.runId), UUID_RE)
  assert.equal(started.session.trades, 0)
  assert.equal(started.session.opens, 0)
  assert.equal(started.session.review, null)
  assert.equal(started.session.stopReason, null)
  session.stop('manual', 100000)
})

test('stop is atomic: one write carries status, stopReason AND the history row', () => {
  session.start({ ...GOALS, equity: 100000 })
  const before = session.getSession()
  const result = session.stop('test-stop', 100500)
  assert.equal(result.stopped, true)
  assert.equal(result.reason, 'test-stop')
  assert.match(String(result.runId), UUID_RE)

  // The on-disk file must be complete in a single read — this is the exact
  // window the old double-write left open (stopped, but no history row).
  const onDisk = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  assert.equal(onDisk.status, 'stopped')
  assert.equal(onDisk.stopReason, 'test-stop')
  assert.equal(onDisk.history.length, (before.history?.length ?? 0) + 1)
  const last = onDisk.history[onDisk.history.length - 1]
  assert.equal(last.reason, 'test-stop')
  assert.equal(last.runId, onDisk.runId)
})

test('stop is idempotent: a repeated stop is a no-op', () => {
  const result = session.stop('manual', 100500)
  assert.equal(result.stopped, false)
  assert.equal(session.getSession().status, 'stopped')
})

test('markEquity triggers a profit stop through the same path', () => {
  session.start({ ...GOALS, equity: 100000 })
  const result = session.markEquity(105000) // +5% > profitPct 3
  assert.equal(result.stopped, true)
  assert.equal(result.reason, 'profit')
  assert.equal(session.getSession().status, 'stopped')
})

test('runId changes on every restart, so a stale caller cannot revive a stopped run', () => {
  session.start({ ...GOALS, equity: 100000 })
  const first = session.getSession().runId
  session.stop('manual', 100000)
  session.start({ ...GOALS, equity: 100000 })
  const second = session.getSession().runId
  assert.notEqual(second, first)
  assert.match(String(second), UUID_RE)
  session.stop('manual', 100000)
})

test('state file lives outside the package and is created on demand', () => {
  assert.equal(existsSync(STATE_FILE), true)
})
