/**
 * 顺势回踩（Trend pullback）
 *
 * 只在趋势里做，而且是「等」出来的机会：方向由 20/50 日均线定，回踩 20 日线
 * 不破、动能重新抬头才给多/空；跌破 50 日线、动能走坏、横盘或急跌就明确不做。
 *
 * 契约：score(ctx) → { direction, strength, reason, note? }
 *   direction  1 偏多 / -1 偏空 / 0 没意见
 *   strength   0..1，最终会乘上规则权重和所在阶段的亲和度
 *   reason     给面板显示的一句话
 *
 * ctx 可用：features{price,rsi,adx,atr,atrPct,ema20,ema50,ret6,ret24,...}、
 * candles（[时间, 开, 高, 低, 收, 量]，最多 400 根）、regime{id,tone}、extras。
 */
const clamp = (value, low, high) => Math.min(high, Math.max(low, value))

/** 本地算一条 RSI，用来判断「回踩之后动能有没有回头」。 */
function rsiOf(closes, period = 14) {
  if (closes.length <= period) return null
  let gain = 0
  let loss = 0
  for (let i = closes.length - period; i < closes.length; i += 1) {
    const delta = closes[i] - closes[i - 1]
    if (delta >= 0) gain += delta
    else loss -= delta
  }
  if (loss === 0) return 100
  const rs = gain / loss
  return 100 - 100 / (1 + rs)
}

export default {
  id: 'trend-pullback',
  name: { zh: '顺势回踩', en: 'Trend pullback' },
  explain: {
    zh: '趋势里等回踩 20 日线不破、动能重新转强才顺势进；跌破 50 日线或动能走坏就不做。',
    en: 'Follow the trend only after a pullback to the 20-EMA holds and momentum turns back up.',
  },
  family: 'trend',
  weight: 1,
  affinity: { trendUp: 1, trendDown: 1, range: 0.1, squeeze: 0.25, shock: 0 },

  score(ctx) {
    const f = ctx?.features ?? {}
    const candles = Array.isArray(ctx?.candles) ? ctx.candles : []
    const lastClose = candles.at(-1)?.[4]
    const price = Number.isFinite(Number(f.price)) ? Number(f.price) : Number(lastClose)
    const ema20 = Number(f.ema20)
    const ema50 = Number(f.ema50)
    if (!candles.length || !Number.isFinite(price) || !Number.isFinite(ema20) || !Number.isFinite(ema50)) {
      return { direction: 0, strength: 0, reason: 'no-data' }
    }

    const regimeId = ctx?.regime?.id ?? 'range'
    const atr = Number(f.atr) > 0 ? Number(f.atr) : Math.max(price * 0.004, 1e-9)
    const adx = Number.isFinite(Number(f.adx)) ? Number(f.adx) : 0
    const rsi = Number.isFinite(Number(f.rsi)) ? Number(f.rsi) : 50

    // 1) 大方向：结构不对就不参与
    if (regimeId === 'shock') return { direction: 0, strength: 0, reason: 'shock' }
    const up = ema20 > ema50 && price > ema50 * 0.998
    const down = ema20 < ema50 && price < ema50 * 1.002
    if (!up && !down) return { direction: 0, strength: 0.1, reason: 'no-trend' }
    // 20/50 线黏在一起就是横盘，别把震荡当趋势
    if (Math.abs(ema20 - ema50) < atr * 0.6) return { direction: 0, strength: 0.1, reason: 'no-trend' }
    if (adx < 16) return { direction: 0, strength: 0.15, reason: 'weak-trend' }

    // 2) 回踩：最近 10 根必须真碰到过 20 日线，且没有效跌破 50 日线
    const look = candles.slice(-10)
    const lows = look.map(row => Number(row[3])).filter(Number.isFinite)
    const highs = look.map(row => Number(row[2])).filter(Number.isFinite)
    if (!lows.length || !highs.length) return { direction: 0, strength: 0, reason: 'no-data' }
    const low = Math.min(...lows)
    const high = Math.max(...highs)

    const nearEma20 = up
      ? low <= ema20 + atr * 0.55
      : high >= ema20 - atr * 0.55
    const brokeAgainst = up
      ? low < ema50 - atr * 0.8
      : high > ema50 + atr * 0.8
    if (brokeAgainst) return { direction: 0, strength: 0.1, reason: 'trend-broken' }
    if (!nearEma20) return { direction: 0, strength: 0.15, reason: 'no-pullback' }

    // 3) 动能：回踩时 RSI 要落在中性区，并且现在开始回头
    const closes = candles.map(row => Number(row[4])).filter(Number.isFinite)
    const rsiNow = rsiOf(closes) ?? rsi
    const rsiBefore = rsiOf(closes.slice(0, -2)) ?? rsiNow
    const turningUp = rsiNow > rsiBefore + 0.4
    const turningDown = rsiNow < rsiBefore - 0.4
    const demand = up ? rsi >= 34 && rsi <= 62 : rsi >= 38 && rsi <= 66
    if (!demand) return { direction: 0, strength: 0.2, reason: 'momentum-off' }

    // 4) 不追高/不追空：离 20 日线太远说明这波已经走完一截
    const stretch = (price - ema20) / atr
    if (up && stretch > 1.3) return { direction: 0, strength: 0.15, reason: 'over-extended' }
    if (down && stretch < -1.3) return { direction: 0, strength: 0.15, reason: 'over-extended' }

    // 5) 触发：收盘重新站回 20 日线那一侧 + 动能回头
    const reclaimed = up ? price >= ema20 * 0.999 : price <= ema20 * 1.001
    if (!reclaimed) return { direction: 0, strength: 0.2, reason: 'waiting-reclaim' }
    if (up && !turningUp) return { direction: 0, strength: 0.2, reason: 'waiting-momentum' }
    if (down && !turningDown) return { direction: 0, strength: 0.2, reason: 'waiting-momentum' }

    // 强度用质量打分，别一律顶格：趋势越顺、回踩越贴、动能回得越干脆，才越敢下
    const trendQ = clamp((adx - 16) / 24, 0, 1)
    const depthQ = clamp(Math.abs(low - ema20) / (atr * 0.8), 0, 1)
    const momentumQ = clamp((up ? rsiNow - rsiBefore : rsiBefore - rsiNow) / 4, 0, 1)
    const quality = trendQ * 0.4 + depthQ * 0.3 + momentumQ * 0.3
    const strength = clamp(0.3 + quality * 0.5, 0.25, 0.85)

    return {
      direction: up ? 1 : -1,
      strength,
      reason: up ? 'trend-pullback-long' : 'trend-pullback-short',
      note: `ADX ${adx.toFixed(0)} · RSI ${rsiNow.toFixed(0)}→${(up ? '+' : '-')} · 距20线 ${stretch.toFixed(2)}ATR`,
    }
  },
}
