import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LIFECYCLE_STATES,
  EXIT_MODES,
  EXIT_PRIORITY,
  createLifecycle,
  computeDeadline,
  onEntrySignal,
  onFirstFill,
  onAddFill,
  onExitDue,
  onExitSent,
  onClosed,
  onExitRejected,
  reconcile,
  onCooldown,
  onCooldownElapsed,
  resolveExit,
} from '../packages/d01-quant/quant/lifecycle.js'

test('createLifecycle starts idle with revision 1', () => {
  const lc = createLifecycle({ instrument_id: 'BTCUSDT', workspace_id: 'ws-1' })
  assert.equal(lc.lifecycle_state, 'idle')
  assert.equal(lc.revision, 1)
  assert.equal(lc.instrument_id, 'BTCUSDT')
})

test('entry signal moves idle -> entry_pending', () => {
  const { ok, lifecycle } = onEntrySignal(createLifecycle(), { now: 100 })
  assert.equal(ok, true)
  assert.equal(lifecycle.lifecycle_state, 'entry_pending')
  assert.equal(lifecycle.revision, 2)
  assert.equal(lifecycle.updated_at, 100)
})

test('entry signal is rejected unless idle', () => {
  const lc = onEntrySignal(createLifecycle()).lifecycle
  const result = onEntrySignal(lc)
  assert.equal(result.ok, false)
  assert.match(result.error, /cannot enter from entry_pending/)
})

test('fixed_duration anchors the hard deadline to first fill', () => {
  const lc = createLifecycle()
  const entered = onEntrySignal(lc, { now: 1000 }).lifecycle
  const { lifecycle } = onFirstFill(entered, { now: 5000, maxHoldMs: 60000, mode: 'fixed_duration' })
  assert.equal(lifecycle.lifecycle_state, 'open')
  assert.equal(lifecycle.first_fill_at, 5000)
  assert.equal(lifecycle.deadline_at, 65000)
  assert.equal(lifecycle.initial_deadline_at, 65000)
})

test('add-on fill does not extend the hard deadline', () => {
  const lc = createLifecycle()
  const entered = onEntrySignal(lc, { now: 0 }).lifecycle
  const filled = onFirstFill(entered, { now: 1000, maxHoldMs: 60000, mode: 'bounded_duration' }).lifecycle
  const added = onAddFill(filled, { now: 50000, remainingQty: 2 }).lifecycle
  assert.equal(added.deadline_at, 61000) // unchanged from first fill, not 110000
  assert.equal(added.remaining_qty, 2)
})

test('strategy mode has no hard deadline', () => {
  assert.equal(computeDeadline(1000, 60000, 'strategy'), null)
  assert.equal(computeDeadline(1000, 60000, 'event_exit'), null)
  assert.equal(computeDeadline(1000, 60000, 'fixed_duration'), 61000)
})

test('exit-due -> exit_pending -> closed_confirmed -> cooldown -> idle', () => {
  const lc = createLifecycle()
  let s = onEntrySignal(lc).lifecycle
  s = onFirstFill(s, { now: 0, maxHoldMs: 1000, mode: 'fixed_duration' }).lifecycle
  s = onExitDue(s, { reason: 'hard_deadline' }).lifecycle
  assert.equal(s.lifecycle_state, 'exit_due')
  assert.equal(s.exit_reason, 'hard_deadline')
  s = onExitSent(s).lifecycle
  assert.equal(s.lifecycle_state, 'exit_pending')
  s = onClosed(s, { remainingQty: 0 }).lifecycle
  assert.equal(s.lifecycle_state, 'closed_confirmed')
  s = onCooldown(s).lifecycle
  assert.equal(s.lifecycle_state, 'cooldown')
  s = onCooldownElapsed(s).lifecycle
  assert.equal(s.lifecycle_state, 'idle')
})

test('exit rejection can go unknown or blocked', () => {
  const lc = createLifecycle()
  let s = onEntrySignal(lc).lifecycle
  s = onFirstFill(s, { now: 0 }).lifecycle
  s = onExitSent(s).lifecycle
  const unknown = onExitRejected(s, { blocked: false }).lifecycle
  assert.equal(unknown.lifecycle_state, 'exit_unknown')
  const blocked = onExitRejected(s, { blocked: true }).lifecycle
  assert.equal(blocked.lifecycle_state, 'exit_blocked')
})

test('reconcile an unknown exit: still open vs filled', () => {
  const lc = createLifecycle()
  let s = onEntrySignal(lc).lifecycle
  s = onFirstFill(s, { now: 0 }).lifecycle
  s = onExitSent(s).lifecycle
  s = onExitRejected(s, { blocked: false }).lifecycle
  const open = reconcile(s, { stillOpen: true }).lifecycle
  assert.equal(open.lifecycle_state, 'open')
  const closed = reconcile(s, { stillOpen: false }).lifecycle
  assert.equal(closed.lifecycle_state, 'closed_confirmed')
})

test('resolveExit picks the highest priority intent', () => {
  const winner = resolveExit([
    { reason: 'new_entry', priority: EXIT_PRIORITY.new_entry },
    { reason: 'strategy', priority: EXIT_PRIORITY.strategy },
    { reason: 'hard_deadline', priority: EXIT_PRIORITY.hard_deadline },
  ])
  assert.equal(winner.reason, 'hard_deadline')
  assert.equal(resolveExit([]), null)
  assert.equal(resolveExit([{ reason: 'risk', priority: EXIT_PRIORITY.hard_safety }]).reason, 'risk')
})

test('exit priority ordering matches spec 21.3', () => {
  assert.ok(EXIT_PRIORITY.hard_safety > EXIT_PRIORITY.hard_deadline)
  assert.ok(EXIT_PRIORITY.hard_deadline > EXIT_PRIORITY.user_protective)
  assert.ok(EXIT_PRIORITY.user_protective > EXIT_PRIORITY.strategy)
  assert.ok(EXIT_PRIORITY.strategy > EXIT_PRIORITY.new_entry)
})
