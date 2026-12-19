/**
 * Per-symbol profit lock (auto ratchet).
 *
 * The trigger is measured in **leveraged/margin return** = favourable price move
 * (%) × leverage. So 2% favourable at 10x = 20% margin profit; at 20x the same
 * 20% trigger is reached after only 1% price move (leverage amplifies the gain).
 * Once reached, the stop is ratcheted to lock `ratioPct` of the PEAK leveraged
 * profit: stop price = entry × (1 ± lockedMarginPct / leverage / 100).
 * Higher leverage means more margin profit is locked for the same actual move;
 * the mapped stop price is entry ± (locked margin % / leverage).
 * Never lowers the existing stop; only returns a target for the caller.
 */
export function profitLockTarget({ position, price, leverage, triggerPct = 20, ratioPct = 50 } = {}) {
  const entry = Number(position?.entry)
  const px = Number(price)
  const lev = Math.max(1, Number(leverage ?? position?.leverage ?? 1) || 1)
  const sign = position?.side === 'long' ? 1 : position?.side === 'short' ? -1 : 0
  if (!(entry > 0) || !(px > 0) || !sign) return { peakPct: Number(position?.profitLockPeakPct) || 0, triggered: false, targetStop: null, lockedPct: 0, leverage: lev }
  const gainPct = ((px - entry) / entry) * sign * 100
  const peakPct = Math.max(Number(position?.profitLockPeakPct) || 0, gainPct * lev)
  const trig = Math.max(1, Math.min(300, Number(triggerPct) || 20))
  const ratio = Math.max(1, Math.min(100, Number(ratioPct) || 50))
  if (!(peakPct >= trig)) return { peakPct: Number(peakPct.toFixed(4)), triggered: false, targetStop: null, lockedPct: 0, leverage: lev }
  const lockedPct = peakPct * ratio / 100
  const targetStop = entry * (1 + sign * (lockedPct / lev) / 100)
  return { peakPct: Number(peakPct.toFixed(4)), triggered: true, targetStop, lockedPct: Number(lockedPct.toFixed(4)), leverage: lev, gainPct: Number(gainPct.toFixed(4)) }
}
