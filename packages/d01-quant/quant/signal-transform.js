/**
 * Signal transform — spec 21.1 / 21.2.
 *
 * Turns one canonical strategy signal into zero, one or two *effective* signals
 * according to a transform mode:
 *
 * - `normal`   pass the signal through unchanged.
 * - `reverse`  flip the entry direction of an open signal (enter_long ↔
 *              enter_short). Non-entry kinds (exit_owned / hold / cancel /
 *              risk_reduce) are never reversed: a "reverse" strategy must still
 *              respect its own exits, holds and risk-reduction guards.
 * - `shadow`   emit the original signal *and*, for entry kinds, a reversed twin
 *              with a distinct signal id, so both directions can be compared on
 *              the same data.
 * - `adaptive` is a P2 capability and is not enabled here; it is treated as
 *              `normal` (spec 21.1 keeps adaptive off by default).
 *
 * The transformer is pure: it never touches state, network or the ledger. It is
 * a research/lab foundation; wiring it into the live engine is tracked in
 * SPEC-GAPS.md (P1 STRATEGY-TRANSFORM).
 */

/** Canonical signal kinds (spec 21.1). */
export const SIGNAL_KINDS = ['enter_long', 'enter_short', 'exit_owned', 'hold', 'cancel', 'risk_reduce']

/** Kinds that open (or would open) a position and can therefore be reversed. */
export const ENTRY_KINDS = ['enter_long', 'enter_short']

/** Supported transform modes. */
export const TRANSFORM_MODES = ['normal', 'reverse', 'shadow']

export function isEntryKind(kind) {
  return ENTRY_KINDS.includes(kind)
}

/** Flip an entry direction; non-entry kinds are returned unchanged. */
export function reverseKind(kind) {
  if (kind === 'enter_long') return 'enter_short'
  if (kind === 'enter_short') return 'enter_long'
  return kind
}

/**
 * Flip the engine's own direction vocabulary (`long` / `short` / `flat`).
 * `flat` is not an entry and is returned unchanged; anything unknown is too.
 */
export function reverseDirection(direction) {
  if (direction === 'long') return 'short'
  if (direction === 'short') return 'long'
  return direction
}

/**
 * Transform one canonical signal.
 *
 * @param {object} signal - canonical signal (spec 21.1). Must carry a `kind`.
 * @param {object} [opts]
 * @param {'normal'|'reverse'|'shadow'} [opts.mode='normal']
 * @param {number|string} [opts.revision=1] - transform revision, bumped on each
 *   config change so a downstream consumer can reject stale outputs.
 * @returns {{ ok: true, signals: object[] } | { ok: false, error: string }}
 */
export function transformSignal(signal, { mode = 'normal', revision = 1 } = {}) {
  if (!signal || typeof signal !== 'object' || Array.isArray(signal)) {
    return { ok: false, error: 'INVALID_SIGNAL' }
  }
  const kind = signal.kind
  if (typeof kind !== 'string' || !SIGNAL_KINDS.includes(kind)) {
    return { ok: false, error: `UNKNOWN_KIND:${String(kind)}` }
  }
  const transformMode = TRANSFORM_MODES.includes(mode) ? mode : 'normal'
  const base = {
    transform_mode: transformMode,
    transform_revision: revision,
  }

  if (transformMode === 'normal') {
    return {
      ok: true,
      signals: [{ ...signal, ...base, effective_kind: kind, original_signal_id: null, reversed: false }],
    }
  }

  const reversible = isEntryKind(kind)

  if (transformMode === 'reverse') {
    return {
      ok: true,
      signals: [{
        ...signal,
        ...base,
        effective_kind: reversible ? reverseKind(kind) : kind,
        original_signal_id: reversible ? (signal.signal_id ?? null) : null,
        reversed: reversible,
      }],
    }
  }

  // shadow: original always; reversed twin only for entry kinds.
  const signals = [{
    ...signal,
    ...base,
    effective_kind: kind,
    original_signal_id: null,
    reversed: false,
  }]
  if (reversible) {
    signals.push({
      ...signal,
      ...base,
      signal_id: `${signal.signal_id ?? ''}::rev`,
      effective_kind: reverseKind(kind),
      original_signal_id: signal.signal_id ?? null,
      reversed: true,
    })
  }
  return { ok: true, signals }
}

/** Transform a list of signals, flattening the outputs. */
export function transformSignals(signals, opts) {
  const outputs = []
  const errors = []
  for (const signal of signals) {
    const result = transformSignal(signal, opts)
    if (result.ok) outputs.push(...result.signals)
    else errors.push(result.error)
  }
  return { signals: outputs, errors }
}
