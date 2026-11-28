/**
 * Circuit breaker + source-state classification for upstream market-data reads
 * (spec 15.4 / 15.5). Each source is tracked independently: consecutive
 * failures trip the breaker, which blocks further reads for a cooldown window,
 * then half-opens to allow a single probe that either closes or re-opens it.
 *
 * Pure and dependency-free so the policy is unit-testable in isolation.
 */

/** Consecutive failures before the breaker opens. */
export const CIRCUIT_THRESHOLD = 5
/** How long the breaker stays open (ms). */
export const CIRCUIT_COOLDOWN_MS = 60_000

/**
 * @returns {{ recordFailure, recordSuccess, isOpen, stateOf, snapshot }}
 *   recordFailure(sourceId, now?) / recordSuccess(sourceId, now?)
 *   isOpen(sourceId, now?) -> boolean (open, blocks reads)
 *   stateOf(sourceId, now?) -> { state: 'healthy'|'degraded'|'open'|'unknown', ... }
 *   snapshot(now?) -> stateOf for every tracked source
 */
export function createSourceState() {
  const sources = new Map()
  const get = (id) => {
    let source = sources.get(id)
    if (!source) {
      source = { consecutiveFailures: 0, lastFailureAt: 0, lastSuccessAt: 0, openedAt: 0 }
      sources.set(id, source)
    }
    return source
  }

  return {
    recordFailure(id, now = Date.now()) {
      const source = get(id)
      source.consecutiveFailures += 1
      source.lastFailureAt = now
      if (source.consecutiveFailures >= CIRCUIT_THRESHOLD) source.openedAt = now
    },
    recordSuccess(id, now = Date.now()) {
      const source = get(id)
      source.consecutiveFailures = 0
      source.lastSuccessAt = now
      source.openedAt = 0
    },
    isOpen(id, now = Date.now()) {
      const source = get(id)
      if (!source.openedAt) return false
      return now - source.openedAt < CIRCUIT_COOLDOWN_MS
    },
    stateOf(id, now = Date.now()) {
      const source = get(id)
      if (source.openedAt) {
        if (now - source.openedAt < CIRCUIT_COOLDOWN_MS) {
          return { state: 'open', openedAt: source.openedAt, consecutiveFailures: source.consecutiveFailures }
        }
        return { state: 'half-open', openedAt: source.openedAt, consecutiveFailures: source.consecutiveFailures }
      }
      if (source.consecutiveFailures > 0) {
        return { state: 'degraded', consecutiveFailures: source.consecutiveFailures }
      }
      if (source.lastSuccessAt) return { state: 'healthy', lastSuccessAt: source.lastSuccessAt }
      return { state: 'unknown' }
    },
    snapshot(now = Date.now()) {
      return [...sources.keys()].map((id) => ({ sourceId: id, ...this.stateOf(id, now) }))
    },
  }
}
