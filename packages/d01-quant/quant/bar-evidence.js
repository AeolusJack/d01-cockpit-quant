// Hourly bar timestamps identify the start of the interval. Receipt time
// describes our retrieval and cannot establish when the venue last traded.
export function barEvidence(def, bar, quality, receivedAt) {
  const barStart = bar?.[0]
  const source = bar?.[6]?.source ?? null
  let reason = null
  if (!Number.isFinite(barStart) || !(bar?.[4] > 0)) reason = 'missing'
  else if (barStart > receivedAt || receivedAt - barStart >= 7200000) reason = 'stale-or-future'
  else if (def.market !== 'cn' && source !== 'binance-perp') reason = 'unverified-contract-source'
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
  return !venue.live || evidence.source === ({ binance: 'binance-perp', okx: 'okx-swap' })[venue.venue]
}
