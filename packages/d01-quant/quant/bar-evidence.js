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
