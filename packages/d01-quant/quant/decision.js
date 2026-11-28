/**
 * Decision summary (spec 14.6 / 17.4) — the deterministic "what is the machine
 * doing right now" readout.
 *
 * The brain and the rule engine both speak here, but this module only *records*
 * their latest output into one small, redacted snapshot field. It never places
 * an order, changes a gate or trusts a model's self-reported confidence as a
 * risk rating: confidence is quoted, the deterministic risk group comes from
 * `risk.js`, and the environment is always `paper` (live execution is off).
 *
 * Keeping this pure means the panel, the MCP tools and a future audit trail all
 * read the same shape.
 */

export const DECISION_ENVIRONMENT = 'paper'

/**
 * @param {object} input
 * @param {Array} input.instruments   evaluated instruments (engine output)
 * @param {object} input.summary      paper.summarise() output
 * @param {object} input.risk         risk.js assess() output
 * @param {{ enabled: boolean, last: object|null }} input.brain
 * @param {object} input.config       loaded config
 */
export function summarizeDecision({ instruments = [], summary = null, risk = null, brain = null, config = null } = {}) {
  const top = instruments
    .filter(item => item && item.kind !== 'index' && item.signal && item.signal.direction && item.signal.direction !== 'flat' && !item.signal.vetoed)
    .sort((a, b) => (b.signal?.conviction ?? 0) - (a.signal?.conviction ?? 0))
    .slice(0, 3)
    .map(item => ({
      key: item.key,
      label: item.label ?? item.key,
      direction: item.signal.direction,
      conviction: Number((item.signal.conviction ?? 0).toFixed(3)),
    }))
  return {
    at: Date.now(),
    environment: DECISION_ENVIRONMENT,
    stance: brain?.last?.stance ?? (brain?.enabled ? 'neutral' : 'quant-only'),
    conviction: Number((brain?.last?.conviction ?? 0).toFixed(3)),
    tape: brain?.last?.tape ?? null,
    note: brain?.last?.note ?? null,
    riskGroup: risk?.group ?? null,
    riskSummary: risk?.summary ?? null,
    equity: summary?.equity ?? null,
    pnl: summary?.pnl ?? null,
    pnlPct: summary?.pnlPct ?? null,
    openPositions: summary?.openPositions?.length ?? 0,
    topSignals: top,
    gate: Number(config?.paper?.threshold ?? 0.24),
  }
}
