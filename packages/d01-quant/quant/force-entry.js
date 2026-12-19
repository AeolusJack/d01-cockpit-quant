/**
 * Forced-entry valve + one-sided hedge.
 *
 * User requirement: don't wait forever for a "perfect" signal. When the live /
 * primary book has been below minPositions for afterMinutes (or the book is
 * one-sided while bothSides is on), force ONE controlled entry:
 *   - timeout: pick the best existing effective-direction candidate that is
 *     affordable (price ≤ maxPriceUsd); if none effective, use raw model dir;
 *   - one-sided hedge: if long-only → best raw-model-short / overbought cheap
 *     symbol as a small SHORT hedge (and short-only → long hedge, e.g. RSI low /
 *     classicNet positive); size is reduced to hedgeSizePct and it is NOT a
 *     trend-following main position.
 * It only raises conviction to just above the entry threshold and removes the
 * soft signal/balance blocks for the picked key. Hard gates (blockAll, recovery,
 * reconcile, maxPositions, freeze, heat/portfolio) remain in force; orders are
 * still subject to OKX lot/minNotional/available-margin and may be skipped.
 */
export const FORCE_DEFAULTS = { enabled: true, afterMinutes: 15, minPositions: 2, bothSides: true, sideMinPositions: 1, hedgeSizePct: 30, maxPriceUsd: 50, convictionBonus: 0.02 }

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0))

export function forceEntryPick({ updates = [], positions = [], now = Date.now(), sessionStartedAt = 0, entryThreshold = 0.24, config = {} } = {}) {
  const cfg = { ...FORCE_DEFAULTS, ...(config.forcedEntry ?? {}) }
  if (cfg.enabled === false) return null
  const maxPositions = Math.max(1, Math.round(Number(config.risk?.maxPositions ?? 6)))
  const total = positions.length
  if (total >= maxPositions) return null
  const longCount = positions.filter(p => p.side === 'long').length
  const shortCount = positions.filter(p => p.side === 'short').length
  const lastOpen = Math.max(Number(sessionStartedAt) || 0, ...positions.map(p => Number(p.openedAt) || 0))
  const timeoutDue = total < Math.max(1, Math.round(Number(cfg.minPositions) || 2)) && now - lastOpen >= Math.max(1, Number(cfg.afterMinutes) || 15) * 60000
  const sideDue = cfg.bothSides !== false && total >= Math.max(1, Math.round(Number(cfg.sideMinPositions) || 2)) && (longCount === 0 || shortCount === 0)
  if (!timeoutDue && !sideDue) return null
  const held = new Set(positions.map(p => p.key))
  const priceCap = Math.max(0.00000001, Number(cfg.maxPriceUsd) || 50)
  const candidates = (Array.isArray(updates) ? updates : []).filter(u => u?.key && !held.has(u.key) && Number(u.price) > 0)
  const affordable = c => Number(c.price) <= priceCap
  let pick = null
  let direction = null
  let kind = 'timeout'
  if (sideDue) {
    direction = longCount === 0 ? 'long' : shortCount === 0 ? 'short' : null
    if (direction) {
      // Prefer true opposite candidates (raw model / classic sign / effective dir).
      const opp = candidates.filter(c => {
        const raw = c.rawSignalDirection ?? c.modelDirection ?? 'flat'
        const cn = Number(c.classicNet) || 0
        if (c.direction === direction || raw === direction || c.modelDirection === direction) return true
        return direction === 'short' ? cn < 0 : cn > 0
      })
      const oppAffordable = opp.filter(affordable)
      // Trend-aligned hedge legs can be high-priced US names (MSFT/MSTR) whose
      // one-lot minimum is unaffordable on a small book (OKX rejected them).
      // If none of the opposite candidates are affordable, fall back to any
      // affordable raw-model/classic opposite candidate (usually a cheap alt).
      const fallbackOpp = candidates.filter(c => affordable(c) && (
        direction === 'short'
          ? ((c.rawSignalDirection ?? c.modelDirection) === 'short' || (Number(c.classicNet) || 0) < 0)
          : ((c.rawSignalDirection ?? c.modelDirection) === 'long' || (Number(c.classicNet) || 0) > 0)
      ))
      // Last resort for a one-sided hedge when the model has no raw opposite
      // signal (e.g. all raw model flat, only trend longs): use the best
      // affordable active candidate as a small mean-reversion hedge (short
      // against longs / long against shorts). Stop/targets are rebuilt for the
      // flipped side below.
      const pool = oppAffordable.length ? oppAffordable : (fallbackOpp.length ? fallbackOpp : candidates.filter(affordable))
      pool.sort((a, b) => (Number(b.conviction) || 0) - (Number(a.conviction) || 0) || Number(a.price) - Number(b.price))
      pick = pool[0] ?? null
      kind = 'hedge'
    }
  }
  if (!pick && timeoutDue) {
    const active = candidates.filter(c => c.direction && affordable(c)).sort((a, b) => (Number(b.conviction) || 0) - (Number(a.conviction) || 0))
    if (active.length) { pick = active[0]; direction = pick.direction; kind = 'timeout' }
    else {
      const raw = candidates.filter(c => affordable(c) && ['long', 'short'].includes(c.rawSignalDirection ?? c.modelDirection)).sort((a, b) => (Number(b.signalConviction ?? b.conviction ?? 0)) - (Number(a.signalConviction ?? a.conviction ?? 0)))
      if (raw.length) { pick = raw[0]; direction = pick.rawSignalDirection ?? pick.modelDirection; kind = 'timeout-raw' }
    }
  }
  if (!pick || !direction) return null
  const price = Number(pick.price)
  const atr = Math.max(0, Number(pick.atr) || 0)
  const sign = direction === 'long' ? 1 : -1
  // If force/hedge flips the side (e.g. a raw-model-short symbol that trend
  // alignment made long, now used as a SHORT hedge), the existing stop/targets
  // belong to the opposite direction — never reuse them (short with stop below
  // entry is invalid and paper.step silently skips the entry). Rebuild ATR plan.
  const sideFlipped = Boolean(pick.direction && pick.direction !== direction)
  let stop = sideFlipped ? 0 : Number(pick.stop)
  let target1 = sideFlipped ? 0 : Number(pick.target1)
  let target2 = sideFlipped ? 0 : Number(pick.target2)
  if (!(stop > 0) && atr > 0) {
    const dist = atr * 1.2
    stop = price - sign * dist
    target1 = price + sign * dist * 1.5
    target2 = price + sign * dist * 2.2
  }
  if (!(stop > 0) || !Number.isFinite(price)) return null
  const conviction = Math.min(0.6, Math.max(Number(pick.conviction) || 0, Number(entryThreshold) || 0.24) + clamp(cfg.convictionBonus, 0, 0.2))
  const minutes = Math.round((now - lastOpen) / 60000)
  return {
    key: pick.key, direction, kind, hedge: kind === 'hedge', conviction, stop,
    target1: target1 > 0 ? target1 : null, target2: target2 > 0 ? target2 : null,
    stopDistance: Math.abs(price - stop), price,
    reason: kind === 'hedge'
      ? `强制对冲阀门：${direction === 'short' ? '全多/偏多 → 小仓做空对冲' : '全空/偏空 → 小仓做多对冲'}（${pick.key}）`
      : `强制开仓阀门：${minutes} 分钟未达目标仓位 → 强制${direction === 'long' ? '做多' : '做空'}候选（${pick.key}）`,
    timeoutDue, sideDue,
  }
}
