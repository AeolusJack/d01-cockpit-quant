// Hourly bar timestamps identify the start of the interval. Receipt time
// describes our retrieval and cannot establish when the venue last traded.
export function barEvidence(def, bar, quality, receivedAt) {
  const barStart = bar?.[0]
  const source = bar?.[6]?.source ?? null
  let reason = null
  if (!Number.isFinite(barStart) || !(bar?.[4] > 0)) reason = 'missing'
  else if (barStart > receivedAt || receivedAt - barStart >= 7200000) reason = 'stale-or-future'
  else if (def.market !== 'cn' && !['binance-perp', 'okx-swap'].includes(source)) reason = 'unverified-contract-source'
  const status = reason ? 'degraded' : quality
  return { instrumentId: def.key, source, timeframe: '1h', barStart, receivedAt,
    observedAt: null, availableAt: receivedAt, quality: status, reason, revision: 1,
    closed: Number.isFinite(barStart) && receivedAt >= barStart + 3600000 }
}

/** A cached snapshot can outlive the freshness classification at receipt. */
export function usableMark(item, venue, now = Date.now()) {
  const evidence = item?.evidence
  if (item?.dataQuality !== 'live' || !Number.isFinite(item.price) || item.price <= 0 || !Number.isFinite(evidence?.barStart)
      || evidence.barStart > now || now - evidence.barStart >= 7200000) return false
  // The operator may deliberately use Binance as the signal tape and execute
  // on OKX. Only require a known contract source; the venue adapter rejects
  // instruments OKX does not list.
  return ['binance-perp', 'okx-swap'].includes(evidence.source)
}

// The venue reports settlements. The annualized rate assumes the most recently
// observed interval and rate repeat. It is never an account cash movement.
export function fundingEvidence(symbol, rows, now = Date.now()) {
  if (!Array.isArray(rows) || rows.length !== 2 || !rows.every(r => r?.symbol === symbol)) return null
  const [a, b] = rows
  const at = Number(b.fundingTime)
  const interval = at - Number(a.fundingTime)
  const rate = b.fundingRate == null || b.fundingRate === '' ? NaN : Number(b.fundingRate)
  if (![at, interval, rate].every(Number.isFinite) || interval <= 0 || interval > 86410000 || at > now || now - at > interval * 1.5) return null
  return { symbol, source: 'binance-perp', at, intervalMs: interval, rate, kind: 'observed',
    annualizedPct: rate * 365 * 86400000 / interval * 100, annualizedKind: 'inferred' }
}
