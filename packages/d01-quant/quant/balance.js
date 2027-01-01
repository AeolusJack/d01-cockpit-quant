/**
 * Long/short balance + hedge tilt + market allocation (crypto vs US/other).
 *
 * Advisory/allocative layer applied on top of the model signals after the
 * time/pattern playbook and before entries:
 *  - cap same-side share and net directional exposure when the book is already
 *    one-sided → block further same-side entries, boost opposite-side (hedge)
 *    conviction/size; never invents an opposite signal: if no opposite signal
 *    exists, the book simply stops adding to the crowded side.
 *  - market weights rank candidates by conviction × weight (crypto/us/other);
 *    per-market max share caps over-concentration (a hedge may exceed the cap
 *    because it reduces directional risk).
 * Only affects new entries; exits/risk/profit-lock/manual-close untouched.
 */
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d)
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

export function evaluateBalance({ updates = [], openPositions = [], prices = {}, equity = 0, config = {} } = {}) {
  const cfg = config?.balance ?? {}
  const enabled = cfg.enabled !== false
  // 1.0.108: with maxSideSharePct=30 + minBalancePositions=2 any 2-3 position
  // book is mathematically locked (33/67 or 50/50 both >=30%). Clamp to a
  // feasible policy: side share at least 60%, net at least 30%, build-up grace
  // until 4 positions, per-market cap at least 25% (was floor 5% = 1 slot at
  // maxPositions=20, which blocked every market after its first symbol).
  const maxSideSharePct = clamp(num(cfg.maxSideSharePct, 70), 60, 100)
  const maxNetExposurePct = clamp(num(cfg.maxNetExposurePct, 60), 30, 300)
  const minBalancePositions = Math.max(4, Math.min(20, Math.round(num(cfg.minBalancePositions, 4))))
  const hedgeBoostPct = clamp(num(cfg.hedgeBoostPct, 5), 0, 30)
  const hedgeSizeMultPct = clamp(num(cfg.hedgeSizeMultPct, 100), 30, 200)
  const weights = { crypto: clamp(num(cfg.cryptoWeight, 1), 0.1, 3), us: clamp(num(cfg.usWeight, 1.1), 0.1, 3), other: clamp(num(cfg.otherWeight, 0.9), 0.1, 3) }
  const caps = { crypto: clamp(num(cfg.cryptoMaxSharePct, 70), 25, 100), us: clamp(num(cfg.usMaxSharePct, 70), 25, 100), other: clamp(num(cfg.otherMaxSharePct, 40), 25, 100) }
  const maxPositions = Math.max(1, Math.min(30, Math.round(num(config?.risk?.maxPositions, 6))))
  const marketCaps = { crypto: Math.max(1, Math.floor(maxPositions * caps.crypto / 100)), us: Math.max(1, Math.floor(maxPositions * caps.us / 100)), other: Math.max(1, Math.floor(maxPositions * caps.other / 100)) }

  const open = (Array.isArray(openPositions) ? openPositions : []).filter(Boolean).map(p => {
    const mark = Number(prices?.[p.key] ?? p.lastPrice ?? p.entry) || 0
    const notional = Math.abs((Number(p.qty) || 0) * mark)
    return { ...p, market: p.market === 'crypto' || p.market === 'us' ? p.market : 'other', mark, notional }
  })
  const total = open.length
  const longCount = open.filter(p => p.side === 'long').length
  const shortCount = open.filter(p => p.side === 'short').length
  const longNotional = open.filter(p => p.side === 'long').reduce((s, p) => s + p.notional, 0)
  const shortNotional = open.filter(p => p.side === 'short').reduce((s, p) => s + p.notional, 0)
  const netNotional = longNotional - shortNotional
  const eq = Number(equity) > 0 ? Number(equity) : 0
  const netExposurePct = eq > 0 ? Number(((netNotional / eq) * 100).toFixed(1)) : 0
  const dominantSide = total === 0 || Math.abs(netNotional) < 1e-9 ? null : netNotional > 0 ? 'long' : 'short'
  const marketCounts = { crypto: 0, us: 0, other: 0 }
  for (const p of open) marketCounts[p.market] = (marketCounts[p.market] ?? 0) + 1

  const perSymbol = {}
  for (const update of Array.isArray(updates) ? updates : []) {
    if (!update?.key || !update.direction) continue
    const market = update.market === 'crypto' || update.market === 'us' ? update.market : 'other'
    const weight = weights[market] ?? weights.other
    const hedge = Boolean(dominantSide && total > 0 && update.direction !== dominantSide)
    const sameDominant = Boolean(dominantSide && total > 0 && update.direction === dominantSide)
    let delta = 0
    let sizeMult = 1
    let block = null
    if (enabled && total > 0) {
      if (hedge) {
        delta += hedgeBoostPct / 100
        sizeMult = hedgeSizeMultPct / 100
      }
      // Build-up grace: while the book has fewer than minBalancePositions, a
      // single manual 30% position already exceeds a 10-60% net cap; do NOT let
      // the cap strangle a one-position book. Once the book is built, enforce
      // both net exposure and side share. (This is why 1 position / net 24.7%
      // must not be reported as "over 10% limit" when minBalancePositions=4.)
      if (total >= minBalancePositions) {
        if (sameDominant && Math.abs(netExposurePct) >= maxNetExposurePct) block = 'balance_net_exposure'
        const sameCount = open.filter(p => p.side === update.direction).length
        if (!block && sameCount / total * 100 >= maxSideSharePct) block = 'balance_side_share'
      }
      // Per-market cap; a hedge may exceed the market cap (it reduces net risk).
      if (!block && !hedge && (marketCounts[market] ?? 0) >= marketCaps[market]) block = 'market_quota'
    }
    perSymbol[update.key] = {
      market, weight: Number(weight.toFixed(2)), isHedge: hedge, sameDominant,
      score: Number((Number(update.conviction || 0) * weight * (hedge ? 1 + hedgeBoostPct / 100 : 1)).toFixed(4)),
      convictionDelta: Number(delta.toFixed(3)), sizeMult: Number(sizeMult.toFixed(3)), block,
    }
  }
  return {
    enabled, total, longCount, shortCount, longNotional: Number(longNotional.toFixed(2)), shortNotional: Number(shortNotional.toFixed(2)),
    netNotional: Number(netNotional.toFixed(2)), netExposurePct, dominantSide,
    maxSideSharePct, maxNetExposurePct, minBalancePositions, hedgeBoostPct, hedgeSizeMultPct,
    sideSharePct: { long: total ? Number((longCount / total * 100).toFixed(1)) : 0, short: total ? Number((shortCount / total * 100).toFixed(1)) : 0 },
    weights, marketShareCaps: caps, marketCaps, marketCounts, perSymbol,
    note: total === 0
      ? '空仓建仓：按 conviction×市场权重 排序；开仓过程中会动态限制同向/单市场过度集中。'
      : `${dominantSide === 'short' ? '净空' : dominantSide === 'long' ? '净多' : '多空均衡'} ${Math.abs(netExposurePct).toFixed(1)}%（上限 ${maxNetExposurePct}%）· 多 ${longCount}/空 ${shortCount}（单边占比上限 ${maxSideSharePct}%）· 市场 crypto ${marketCounts.crypto}/${marketCaps.crypto} · us ${marketCounts.us}/${marketCaps.us} · other ${marketCounts.other}/${marketCaps.other}；同向过度集中会被拦，反向（对冲）信号获信心 +${hedgeBoostPct / 100} 与仓位×${hedgeSizeMultPct / 100}，不凭空造反向信号。`,
    disclaimer: '多空/市场均衡是对冲与分散辅助，不是保证对冲有效；相关性会在极端行情升高；只影响新开仓。',
  }
}
