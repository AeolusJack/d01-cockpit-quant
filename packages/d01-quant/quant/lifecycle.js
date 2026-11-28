/**
 * Position lifecycle — spec 21.3.
 *
 * A pure state machine for one position's life from entry signal through entry,
 * exit and cooldown, plus exit arbitration. It never touches the ledger: it is
 * a research/lab foundation (P1 LIFECYCLE), wired into the live engine later.
 *
 * Exit modes (spec 21.3):
 * - `strategy`        exit when the strategy emits an exit signal.
 * - `fixed_duration`  hard deadline = first fill + max_hold_ms; never extended
 *                     by an add-on fill.
 * - `bounded_duration` strategy exit, but capped by the hard deadline.
 * - `mixed`           min(strategy exit, hard deadline).
 * - `event_exit`      exit only on an external event.
 *
 * Exit arbitration priority (spec 21.3), highest wins:
 *   hard safety / risk reduction > hard deadline > user pre-approved protective
 *   rule > strategy ordinary exit > a new entry.
 */

export const LIFECYCLE_STATES = [
  'idle',
  'entry_pending',
  'open',
  'exit_due',
  'exit_pending',
  'exit_unknown',
  'exit_blocked',
  'closed_confirmed',
  'cooldown',
]

export const EXIT_MODES = ['strategy', 'fixed_duration', 'bounded_duration', 'mixed', 'event_exit']

/** Exit-arbitration priority: a higher number wins (spec 21.3). */
export const EXIT_PRIORITY = {
  hard_safety: 5,
  hard_deadline: 4,
  user_protective: 3,
  strategy: 2,
  new_entry: 1,
}

/**
 * Create an idle lifecycle record. Unknown fields are preserved verbatim so the
 * caller can attach workspace/environment/strategy ids without a schema change.
 */
export function createLifecycle(fields = {}) {
  return {
    lifecycle_state: 'idle',
    position_side: null,
    first_fill_at: null,
    initial_deadline_at: null,
    deadline_at: null,
    exit_reason: null,
    remaining_qty: null,
    revision: 1,
    updated_at: Date.now(),
    ...fields,
  }
}

function next(lifecycle, patch, now = Date.now()) {
  return { ...lifecycle, ...patch, revision: (lifecycle.revision ?? 1) + 1, updated_at: now }
}

function reject(lifecycle, action, now = Date.now()) {
  return { ok: false, error: `cannot ${action} from ${lifecycle.lifecycle_state}`, lifecycle }
}

/** Compute the hard deadline for a mode. `maxHoldMs` null => no hard deadline. */
export function computeDeadline(firstFillAt, maxHoldMs, mode = 'strategy') {
  if (mode === 'strategy' || mode === 'event_exit') return null
  if (maxHoldMs === null || maxHoldMs === undefined) return null
  return firstFillAt + maxHoldMs
}

/** An entry signal opens the intent. */
export function onEntrySignal(lifecycle, { now = Date.now() } = {}) {
  if (lifecycle.lifecycle_state !== 'idle') return reject(lifecycle, 'enter', now)
  return { ok: true, lifecycle: next(lifecycle, { lifecycle_state: 'entry_pending', exit_reason: null }, now) }
}

/**
 * First fill opens the position. The hard deadline is anchored to first_fill_at
 * and is NOT extended by later add-on fills (spec 21.3: 追加不延长硬截止).
 */
export function onFirstFill(lifecycle, { now = Date.now(), remainingQty = null, maxHoldMs = null, mode = 'strategy' } = {}) {
  if (!['entry_pending', 'idle'].includes(lifecycle.lifecycle_state)) {
    return reject(lifecycle, 'fill entry', now)
  }
  const firstFillAt = lifecycle.first_fill_at ?? now
  const deadline = computeDeadline(firstFillAt, maxHoldMs, mode)
  return {
    ok: true,
    lifecycle: next(lifecycle, {
      lifecycle_state: 'open',
      first_fill_at: firstFillAt,
      initial_deadline_at: lifecycle.initial_deadline_at ?? deadline,
      deadline_at: deadline,
      remaining_qty: remainingQty,
      exit_reason: null,
    }, now),
  }
}

/** Add-on fill: updates remaining quantity but must not push the deadline. */
export function onAddFill(lifecycle, { remainingQty = null, now = Date.now() } = {}) {
  if (lifecycle.lifecycle_state !== 'open') return reject(lifecycle, 'add to', now)
  return { ok: true, lifecycle: next(lifecycle, { remaining_qty: remainingQty }, now) }
}

/** A deadline was hit: the position becomes exit-due. */
export function onExitDue(lifecycle, { reason = 'hard_deadline', now = Date.now() } = {}) {
  if (lifecycle.lifecycle_state !== 'open') return reject(lifecycle, 'mark exit-due', now)
  return { ok: true, lifecycle: next(lifecycle, { lifecycle_state: 'exit_due', exit_reason: reason }, now) }
}

/** The exit order was submitted. */
export function onExitSent(lifecycle, { now = Date.now() } = {}) {
  if (!['exit_due', 'open'].includes(lifecycle.lifecycle_state)) return reject(lifecycle, 'submit exit', now)
  return { ok: true, lifecycle: next(lifecycle, { lifecycle_state: 'exit_pending' }, now) }
}

/** A fill closed the position. */
export function onClosed(lifecycle, { now = Date.now(), remainingQty = 0 } = {}) {
  if (!['exit_pending', 'exit_unknown', 'exit_due', 'open'].includes(lifecycle.lifecycle_state)) {
    return reject(lifecycle, 'confirm close', now)
  }
  const remaining = remainingQty ?? lifecycle.remaining_qty
  const closed = remaining === 0 || remaining === null
  return {
    ok: true,
    lifecycle: next(lifecycle, {
      lifecycle_state: closed ? 'closed_confirmed' : 'open',
      remaining_qty: remaining,
    }, now),
  }
}

/** Exit order rejected: unknown (retryable) vs blocked (cannot exit). */
export function onExitRejected(lifecycle, { blocked = false, now = Date.now() } = {}) {
  if (lifecycle.lifecycle_state !== 'exit_pending') return reject(lifecycle, 'reject exit', now)
  return { ok: true, lifecycle: next(lifecycle, { lifecycle_state: blocked ? 'exit_blocked' : 'exit_unknown' }, now) }
}

/** Reconcile an unknown exit: still open, or actually filled. */
export function reconcile(lifecycle, { stillOpen, now = Date.now(), remainingQty = null } = {}) {
  if (lifecycle.lifecycle_state !== 'exit_unknown') return reject(lifecycle, 'reconcile', now)
  if (stillOpen) {
    return { ok: true, lifecycle: next(lifecycle, { lifecycle_state: 'open' }, now) }
  }
  return onClosed(lifecycle, { now, remainingQty: remainingQty ?? 0 })
}

/** Cooldown elapsed after a confirmed close. */
export function onCooldownElapsed(lifecycle, { now = Date.now() } = {}) {
  if (lifecycle.lifecycle_state !== 'cooldown') return reject(lifecycle, 'leave cooldown', now)
  return { ok: true, lifecycle: next(lifecycle, { lifecycle_state: 'idle' }, now) }
}

/** Enter cooldown after a confirmed close. */
export function onCooldown(lifecycle, { now = Date.now() } = {}) {
  if (lifecycle.lifecycle_state !== 'closed_confirmed') return reject(lifecycle, 'enter cooldown', now)
  return { ok: true, lifecycle: next(lifecycle, { lifecycle_state: 'cooldown' }, now) }
}

/**
 * Resolve competing exit intents by arbitration priority (spec 21.3).
 * @param {Array<{ reason: string, priority: number }>} intents
 * @returns {object|null} the winning intent, or null for an empty list.
 */
export function resolveExit(intents = []) {
  let winner = null
  for (const intent of intents) {
    if (!winner || (intent.priority ?? 0) > (winner.priority ?? 0)) winner = intent
  }
  return winner
}
