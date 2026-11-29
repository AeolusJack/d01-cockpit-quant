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
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

// --- resume after the runtime went away -------------------------------------

function rewrite(patch) {
  const raw = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  writeFileSync(STATE_FILE, JSON.stringify({ ...raw, ...patch }))
}

test('resume puts back a run the user asked for, keeping counters and baseline', () => {
  session.start({ ...GOALS, equity: 100000 })
  session.noteTrade()
  session.noteOpen()
  const before = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  // Simulate a process swap: the file still says the run was wanted, but the
  // status came back stopped because the old runtime died mid-flight.
  rewrite({ status: 'stopped', stoppedAt: Date.now(), stopReason: 'runtime-lost' })
  const resumed = session.resume('runtime-restart', 99000)
  assert.equal(resumed.ok, true)
  assert.equal(resumed.session.status, 'running')
  assert.equal(resumed.session.desired, 'running')
  assert.equal(resumed.session.trades, before.trades)
  assert.equal(resumed.session.opens, before.opens)
  assert.equal(resumed.session.baselineEquity, 100000)
  assert.equal(resumed.session.stopReason, null)
  assert.notEqual(resumed.session.runId, before.runId)
  assert.equal(resumed.session.resumeCount, 1)
  const last = resumed.session.history.at(-1)
  assert.equal(last.kind, 'resume')
  assert.equal(last.reason, 'runtime-restart')
  session.stop('manual', 99000)
})

test('resume refuses a run the user actually stopped', () => {
  session.start({ ...GOALS, equity: 100000 })
  session.stop('manual', 100000)
  const resumed = session.resume('runtime-restart', 100000)
  assert.equal(resumed.ok, false)
  assert.equal(resumed.error, 'not-requested')
  assert.equal(resumed.session.status, 'stopped')
})

test('a goal stop clears the intent, so a restart does not revive it', () => {
  session.start({ ...GOALS, profitPct: 0.01, lossPct: 50, hours: 24, maxTrades: 40, equity: 100 })
  const marked = session.markEquity(200)
  assert.equal(marked.stopped, true)
  assert.equal(marked.reason, 'profit')
  const resumed = session.resume('runtime-restart', 200)
  assert.equal(resumed.ok, false)
  assert.equal(resumed.error, 'not-requested')
})

test('resume is idempotent while the run is already live', () => {
  session.start({ ...GOALS, equity: 100000 })
  const again = session.resume('runtime-restart', 100000)
  assert.equal(again.ok, false)
  assert.equal(again.error, 'already running')
  session.stop('manual', 100000)
})

test('a session file written before `desired` existed infers its intent from status', () => {
  session.start({ ...GOALS, equity: 100000 })
  const raw = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  delete raw.desired
  writeFileSync(STATE_FILE, JSON.stringify(raw))
  assert.equal(session.getSession().desired, 'running')
  session.stop('manual', 100000)
  const stopped = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  delete stopped.desired
  writeFileSync(STATE_FILE, JSON.stringify(stopped))
  assert.equal(session.getSession().desired, 'stopped')
})
