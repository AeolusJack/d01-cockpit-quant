/**
 * Holding policy (spec 21.3) — the "when do we force a position to leave" rule.
 *
 * The strategy rules answer *whether* to be in a market; this module answers
 * *how long a position may stay*. Two behaviours, both deterministic and local:
 *
 *   1. Hard deadline. Once a position passes its configured max hold, it is
 *      force-closed at the next live tick. The deadline is anchored to the
 *      first fill (`openedAt`); topping up a winner never extends it.
 *   2. Pre-deadline warning. Shortly before the deadline the engine fires one
 *      out-of-band notification (IM / webhook) so the operator can intervene.
 *      If nothing intervenes, the forced close stands.
 *
 * This is a pure module: it reads position objects, returns what should close
 * and what should warn, and never touches the book, the network or the clock
 * beyond the `now` it is given.
 */

export const HOLDING_POLICY_DEFAULTS = {
  // strategy | fixed_duration | bounded_duration | mixed | event_exit.
  // Only the deadline behaviour is enforced here; the richer modes are kept as
  // config surface for future work.
  mode: 'strategy',
  // null = disabled: positions live until the strategy closes them.
  max_hold_ms: null,
  // Reserved: minimum gap between a deadline close and re-entering the same
  // instrument. Not enforced by the engine yet (see SPEC-GAPS).
  cooldown_ms: null,
  // How early to warn before the deadline. null = 10% of max_hold_ms.
  warn_before_ms: null,
}

/** Absolute deadline timestamp for a position, or null if the policy is off. */
export function deadlineOf(position, policy = {}) {
  const maxMs = Number(policy?.max_hold_ms)
  const openedAt = Number(position?.openedAt ?? 0)
  if (!(maxMs > 0) || !(openedAt > 0)) return null
  return openedAt + maxMs
}

/** True when the policy actually forces exits (not just a stored intent). */
export function holdingEnabled(policy = {}) {
  return Number(policy?.max_hold_ms) > 0
}

/**
 * Split the open positions into "close now" and "warn now".
 *
 * @param {Array<{ key: string, label?: string, side?: string, openedAt?: number }>} positions
 * @param {object} policy  the strategy_runtime.holding_policy config
 * @param {number} [now]  evaluation timestamp (default Date.now())
 * @returns {{ close: object[], warn: object[] }}
 */
export function evaluateHolding(positions = [], policy = {}, now = Date.now()) {
  const close = []
  const warn = []
  const maxMs = Number(policy?.max_hold_ms ?? 0)
  if (!(maxMs > 0)) return { close, warn }
  const explicit = Number(policy?.warn_before_ms)
  const warnBefore = explicit > 0 ? explicit : Math.round(maxMs * 0.1)
  for (const position of positions) {
    const deadline = deadlineOf(position, policy)
    if (!deadline) continue
    const remainingMs = deadline - now
    const heldMs = now - Number(position.openedAt ?? 0)
    const item = {
      key: position.key,
      label: position.label ?? position.key,
      side: position.side ?? null,
      deadline,
      heldMs,
      remainingMs,
    }
    if (remainingMs <= 0) close.push(item)
    else if (remainingMs <= warnBefore) warn.push(item)
  }
  return { close, warn }
}
