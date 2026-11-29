/**
 * 周末插针反转（Weekend spike reversion）
 *
 * 周末美股关盘，币圈的承接会明显变薄：跌多了更容易被砸出针，涨多了也容易插上去。
 * 这条规则只在周末（UTC 周六/周日）出手，方向是「逆着插针」——深跌接反弹、急涨赌回落，
 * 平时权重为 0，不参与组合。
 *
 * 说明：
 * - 只用公开的 K 线与特征，不猜消息面；
 * - 阈值是保守的（偏离均值 1.2–1.5 个 ATR 才动），避免在正常波动里抢跑；
 * - 返回 strength 会随「偏离深度」放大，但上限 0.9，永远给风控留余地。
 */
export default {
  id: 'weekend-spike-reversion',
  name: { zh: '周末插针反转', en: 'Weekend spike reversion' },
  explain: {
    zh: '周末流动性薄，深跌接反弹、急涨赌回落；平时不出手',
    en: 'Thin weekend liquidity: buy deep wicks, fade sharp spikes; silent on weekdays',
  },
  family: 'reversion',
  weight: 1.25,
  affinity: { trendUp: 0.2, trendDown: 0.2, range: 0.8, squeeze: 1, shock: 0.6, squeezeUp: 1, squeezeDown: 1 },

  score(ctx) {
    const ts = Number(ctx?.ts) || Date.now()
    const day = new Date(ts).getUTCDay()
    const weekend = day === 0 || day === 6
    if (!weekend) return { direction: 0, strength: 0, reason: 'not-weekend' }

    const f = ctx?.features ?? {}
    const price = Number(f.price)
    const atr = Number(f.atr)
    const ema20 = Number(f.ema20)
    const rsi = Number.isFinite(Number(f.rsi)) ? Number(f.rsi) : 50
    const ret24 = Number(f.ret24)
    if (!(price > 0) || !(atr > 0) || !(ema20 > 0)) return { direction: 0, strength: 0, reason: 'no-features' }

    const dev = (price - ema20) / atr
    // 整体偏弱（24h 回撤）时更容易向下插针；强势时更容易向上插针。
    const weak = Number.isFinite(ret24) ? ret24 < 0 : false
    const strong = Number.isFinite(ret24) ? ret24 > 0 : false

    const deepDrop = weak ? -1.2 : -1.5
    const sharpPump = strong ? 1.2 : 1.5

    if (dev <= deepDrop && rsi <= 42) {
      const depth = Math.min(1, (Math.abs(dev) - Math.abs(deepDrop)) / 1.5)
      const oversold = Math.min(1, (45 - rsi) / 20)
      const strength = Math.max(0.3, Math.min(0.9, 0.35 + depth * 0.3 + oversold * 0.25))
      return {
        direction: 1,
        strength: Number(strength.toFixed(3)),
        reason: 'weekend-wick-long',
        note: `偏离 ${dev.toFixed(2)}ATR · RSI ${rsi.toFixed(0)} · ${weak ? '整体偏弱，接针' : '深跌接反弹'}`,
      }
    }

    if (dev >= sharpPump && rsi >= 58) {
      const depth = Math.min(1, (dev - sharpPump) / 1.5)
      const overbought = Math.min(1, (rsi - 55) / 20)
      const strength = Math.max(0.3, Math.min(0.9, 0.35 + depth * 0.3 + overbought * 0.25))
      return {
        direction: -1,
        strength: Number(strength.toFixed(3)),
        reason: 'weekend-wick-short',
        note: `偏离 +${dev.toFixed(2)}ATR · RSI ${rsi.toFixed(0)} · ${strong ? '整体偏强，赌回落' : '急涨赌回调'}`,
      }
    }

    return { direction: 0, strength: 0, reason: 'no-spike', note: `偏离 ${dev.toFixed(2)}ATR` }
  },
}
