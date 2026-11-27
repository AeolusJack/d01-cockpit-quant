/**
 * Your own trading rules.
 *
 * Edit this file, save it, and the running engine picks it up on the next tick —
 * no restart, no rebuild. Each rule is a plain object:
 *
 *   {
 *     id: 'myRule',              // stable id, used for logging and affinity
 *     family: 'custom',          // grouping label shown in the UI
 *     name: 'Break of prior high after a funding flush',
 *     explain: '一句话说明：这条规则在什么情况下看多/看空，以及为什么。',
 *     affinity: { trendUp: 0.8, range: 0.3 },   // optional per-regime trust (0..1)
 *     score(ctx) {               // return { direction, strength, reason }
 *       // ctx.features: price, ema20, ema50, ema200, rsi, atr, atrPct, adx,
 *       //               bb {upper, mid, lower}, donchian {upper, lower},
 *       //               volRatio, ret1, ret6, ret24, widthPctile, atrPctile
 *       // ctx.candles:  [{ ts, open, high, low, close, volume }] oldest → newest
 *       // ctx.regime:   { id, confidence, tone }
 *       // ctx.extras:   { fundingApr, longRatio, pricePct } for perps, else undefined
 *       // ctx.chan:     { points: [{ type, price, ts }], trend, centers } for A-shares
 *       // direction: 1 long, -1 short, 0 abstain. strength: 0..1
 *       return { direction: 0, strength: 0, reason: 'stub' }
 *     },
 *   }
 *
 * Tips
 * - Return direction 0 when the setup is not there; abstaining costs nothing.
 * - Keep strength honest: 0.3 means "weak hint", 0.8 means "I would size up".
 * - Set affinity per regime so your rule only speaks in the phases it belongs to.
 */

/** @type {Array<{id: string, family?: string, name: string, explain: string, affinity?: Record<string, number>, score: (ctx: any) => {direction: number, strength: number, reason: string}}}> */
const strategies = [
  // Example 1 — a funding-flush reversal. Uncomment to activate.
  // {
  //   id: 'fundingFlush',
  //   family: 'custom',
  //   name: 'Funding flush reversal',
  //   explain: '资金费率极端为正且价格已回落时，多头拥挤正在出清，短线做多。',
  //   affinity: { range: 0.7, shock: 0.9, trendDown: 0.2 },
  //   score(ctx) {
  //     const apr = ctx.extras?.fundingApr
  //     if (!Number.isFinite(apr) || apr < 80) return { direction: 0, strength: 0, reason: 'no extreme funding' }
  //     if ((ctx.features.ret6 ?? 0) > -1) return { direction: 0, strength: 0, reason: 'not flushed yet' }
  //     return { direction: 1, strength: 0.55, reason: `funding ${apr.toFixed(0)}% APR while price flushed` }
  //   },
  // },

  // Example 2 — a simple opening-range breakout for US perps.
  // {
  //   id: 'orbVwap',
  //   family: 'custom',
  //   name: 'Gap hold continuation',
  //   explain: '跳空高开后不回补、且在 20 日均线上方，跟随突破方向。',
  //   affinity: { trendUp: 0.9, squeeze: 0.6 },
  //   score(ctx) {
  //     const last = ctx.candles[ctx.candles.length - 1]
  //     const prev = ctx.candles[ctx.candles.length - 2]
  //     if (!last || !prev) return { direction: 0, strength: 0, reason: 'no bars' }
  //     const gap = (last.open / prev.close - 1) * 100
  //     if (gap < 1.2) return { direction: 0, strength: 0, reason: 'no gap' }
  //     if (last.close < last.open) return { direction: 0, strength: 0, reason: 'gap faded' }
  //     return { direction: 1, strength: 0.6, reason: `gap ${gap.toFixed(2)}% held` }
  //   },
  // },
]

export default strategies
