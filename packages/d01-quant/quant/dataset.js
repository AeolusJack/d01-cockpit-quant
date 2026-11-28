// Research-lab dataset manifest + replay safety (spec 22.4 / 25.1, P1 foundation).
//
// Pure module: defines the dataset contract for backtest / event replay / paper
// comparison, and enforces the two hard safety invariants that can never be
// relaxed — no look-ahead and reject-ambiguous-bar.

export const AMBIGUOUS_BAR_POLICY = 'reject'
export const REPLAY_CLOCK_MODE = 'virtual'

export const REQUIRED_FIELDS = ['dataset_id', 'source', 'coverage', 'bar_resolution', 'content_hash']

export const ADJUSTMENT_POLICIES = ['none', 'split', 'split_dividend']

export function createDatasetManifest(fields = {}) {
  const manifest = {
    dataset_id: fields.datasetId ?? null,
    revision: fields.revision ?? null,
    content_hash: fields.contentHash ?? null,
    source: fields.source ?? null,
    market_calendar_revision: fields.marketCalendarRevision ?? null,
    coverage: fields.coverage ?? null, // { start, end, instruments }
    bar_resolution: fields.barResolution ?? null,
    missing_ranges: fields.missingRanges ?? [],
    adjustment_policy: fields.adjustmentPolicy ?? 'none',
    entitlement: fields.entitlement ?? {},
    ambiguous_bar_policy: fields.ambiguousBarPolicy ?? AMBIGUOUS_BAR_POLICY,
    replay_clock: fields.replayClock ?? REPLAY_CLOCK_MODE,
    generated_at: fields.generatedAt ?? Date.now(),
  }
  // Revision defaults to the content hash prefix so a changed dataset can never
  // silently keep its old revision (spec 25.1: require_dataset_revision).
  if (manifest.content_hash && !manifest.revision) manifest.revision = String(manifest.content_hash).slice(0, 12)
  const check = validateDatasetManifest(manifest)
  return { ok: check.ok, manifest, errors: check.errors }
}

export function validateDatasetManifest(manifest) {
  const errors = []
  if (!manifest) return { ok: false, errors: ['manifest 缺失'] }
  for (const field of REQUIRED_FIELDS) {
    const value = manifest[field]
    if (value === null || value === undefined || value === '') errors.push(`缺少必填字段: ${field}`)
  }
  if (manifest.coverage) {
    const { start, end } = manifest.coverage
    if (start && end && end < start) errors.push('coverage.end 早于 coverage.start')
  }
  if (manifest.ambiguous_bar_policy !== AMBIGUOUS_BAR_POLICY) {
    errors.push(`ambiguous_bar_policy 必须为 '${AMBIGUOUS_BAR_POLICY}'，禁止其他取值`)
  }
  if (manifest.adjustment_policy && !ADJUSTMENT_POLICIES.includes(manifest.adjustment_policy)) {
    errors.push(`未知 adjustment_policy: ${manifest.adjustment_policy}`)
  }
  return { ok: errors.length === 0, errors }
}

/** No future-data leak: the dataset coverage must not extend past `asOf`. */
export function checkNoLookahead(manifest, { asOf } = {}) {
  const errors = []
  const end = manifest?.coverage?.end
  if (asOf !== undefined && asOf !== null && end && end > asOf) {
    errors.push(`数据集覆盖到 ${end}，超出回溯时点 ${asOf}，禁止未来数据泄漏`)
  }
  return { ok: errors.length === 0, errors }
}

/** A still-forming (provisional) K-line is ambiguous inside replay. */
export function isProvisionalBar(bar) {
  return bar?.is_final === false
}

/** Drop ambiguous bars under the reject policy (spec 25.1: allow_lookahead=false). */
export function filterReplayBars(bars, { ambiguousBarPolicy = AMBIGUOUS_BAR_POLICY } = {}) {
  const kept = []
  const rejected = []
  for (const bar of bars ?? []) {
    if (ambiguousBarPolicy === AMBIGUOUS_BAR_POLICY && isProvisionalBar(bar)) rejected.push(bar)
    else kept.push(bar)
  }
  return { bars: kept, rejected, rejectedCount: rejected.length }
}
