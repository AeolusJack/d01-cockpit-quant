/**
 * Stage/trend alignment layer (direction fix for model_primary).
 *
 * User requirement: "上升趋势不该显示/做空，下降趋势不该显示/做多；不要全是空或空仓".
 * The 12h macro model can stay bearish for a whole 12h batch while the short-term
 * stage is trendUp; classicNet is usually positive in trendUp and negative in
 * trendDown but below the 0.24 classic entry bar. This layer:
 *   - trendUp   → direction long  (only if classicNet is same-side and >= minClassic)
 *   - trendDown → direction short (only if classicNet is same-side and <= -minClassic)
 *   - trend stage without classic confirmation → flat/观望 (never short in uptrend)
 *   - non-trend (shock/range/squeeze) → flat/观望 by default (optional off = keep model)
 * It builds an ATR stop / R-multiple target plan and a trend-strength conviction
 * (not a model probability). Applies to NEW entries only; existing positions are
 * not auto-reversed. All dials in config.trendAlign; hot-reload via /controls/apply.
 */
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d)
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

export function applyTrendAlign({ instruments = [], now = Date.now(), config = {} } = {}) {
  const cfg = config?.trendAlign ?? {}
  const enabled = cfg.enabled !== false
  const minClassic = clamp(num(cfg.minClassic, 0.08), 0, 0.5)
  const flatNonTrend = cfg.flatNonTrend !== false
  const stopAtrMult = clamp(num(cfg.stopAtrMult, 1.2), 0.5, 3)
  const target1R = clamp(num(cfg.target1R, 1.5), 0.8, 4)
  const target2R = clamp(num(cfg.target2R, 2.2), target1R, 6)
  const hedgeEnabled = cfg.hedgeEnabled !== false
  const hedgeMax = clamp(num(cfg.hedgeMax, 3), 1, 10)
  const hedgeRsiHigh = clamp(num(cfg.hedgeRsiHigh, 68), 50, 95)
  const hedgeRsiLow = clamp(num(cfg.hedgeRsiLow, 32), 5, 50)
  const hedgeConviction = clamp(num(cfg.hedgeConviction, 0.42), 0.24, 0.75)
  const byKey = {}
  let longCount = 0, shortCount = 0, flatCount = 0, overrides = 0, rawModelLong = 0, rawModelShort = 0
  for (const item of Array.isArray(instruments) ? instruments : []) {
    const rawDir = item?.signal?.direction ?? 'flat'
    if (rawDir === 'long') rawModelLong += 1
    else if (rawDir === 'short') rawModelShort += 1
    if (!enabled) continue
    const regime = item?.regime?.id ?? null
    const tdir = regime === 'trendUp' ? 'long' : regime === 'trendDown' ? 'short' : null
    const cn = Number(item?.control?.classicNet) || 0
    const adx = Math.max(0, Number(item?.features?.adx) || 0)
    const atr = Number(item?.features?.atr) || 0
    const price = Number(item?.price) || 0
    const aligned = Boolean(tdir && Math.sign(cn) === (tdir === 'long' ? 1 : -1) && Math.abs(cn) >= minClassic && atr > 0 && price > 0)
    let action = 'flat'
    let reason = ''
    if (aligned) {
      action = 'align'
      reason = `${regime} + 经典净分 ${cn >= 0 ? '+' : ''}${cn.toFixed(3)}（同向，|净分|≥${minClassic}）→ 趋势对齐${tdir === 'long' ? '做多' : '做空'}`
    } else if (tdir) {
      reason = `${regime} 但经典净分 ${cn >= 0 ? '+' : ''}${cn.toFixed(2)} 未同向或不足 ${minClassic} → 观望（不逆势）`
    } else if (flatNonTrend) {
      reason = `阶段 ${regime ?? '—'} 非趋势 → 观望`
    } else {
      continue // leave the model signal untouched
    }
    if (action === 'align') {
      const stopDistance = atr * stopAtrMult
      const dirSign = tdir === 'long' ? 1 : -1
      const stop = price - dirSign * stopDistance
      const target1 = price + dirSign * stopDistance * target1R
      const target2 = price + dirSign * stopDistance * target2R
      const conviction = Number(clamp(0.26 + 0.18 * Math.min(1, adx / 40) + 0.25 * Math.min(1, Math.abs(cn) / 0.2), 0.24, 0.75).toFixed(4))
      item.signal = {
        ...(item.signal ?? {}), originalDirection: rawDir, direction: tdir, conviction, net: tdir === 'long' ? conviction : -conviction,
        baseNet: item.signal?.baseNet ?? 0, engine: 'trend', modelNet: null, modelVersion: 'trend-align', vetoed: false,
      }
      item.plan = { entry: price, stop, target1, target2, stopDistance, stopDistancePct: stopDistance / price * 100, riskReward: target1R }
      item.tradePlan = {
        ...(item.tradePlan ?? {}), planId: `trend-align-${item.key}-${now}`, decisionId: `trend-align-${item.key}-${now}`,
        direction: tdir, entry: price, stop, target1, target2, stopDistance, stopDistancePct: stopDistance / price * 100, riskReward: target1R, purpose: 'trend-align',
      }
      item.control = { ...(item.control ?? {}), driver: 'trend', trendAligned: true, originalModelDirection: item.control?.modelDirection ?? rawDir }
      byKey[item.key] = { action, direction: tdir, conviction, regime: regime ?? null, classicNet: Number(cn.toFixed(3)), adx: Number(adx.toFixed(1)), ret24: item.features?.ret24 ?? null, rawDirection: rawDir, overrodeModel: rawDir !== tdir, reason, stop, target1, target2, stopDistance, stopDistancePct: Number((stopDistance / price * 100).toFixed(2)), target1R }
      if (tdir === 'long') longCount += 1; else shortCount += 1
      if (rawDir !== tdir) overrides += 1
    } else {
      item.signal = { ...(item.signal ?? {}), originalDirection: rawDir, direction: 'flat', conviction: 0, net: 0, engine: 'trend', modelNet: null, modelVersion: 'trend-align', vetoed: false }
      item.plan = null
      item.tradePlan = { ...(item.tradePlan ?? {}), direction: 'flat', planId: `trend-wait-${item.key}-${now}`, decisionId: `trend-wait-${item.key}-${now}`, purpose: 'trend-align-wait' }
      item.control = { ...(item.control ?? {}), driver: 'trend', trendAligned: false }
      byKey[item.key] = { action: 'flat', direction: 'flat', conviction: 0, regime: regime ?? null, classicNet: Number(cn.toFixed(3)), adx: Number(adx.toFixed(1)), ret24: item.features?.ret24 ?? null, rawDirection: rawDir, overrodeModel: false, reason }
      flatCount += 1
    }
    item.trendAlign = byKey[item.key]
  }
  // 方向均衡/对冲腿：避免“要么全多、要么全空”。若趋势对齐后只有一边，取少数
  // 对手盘作为有上限的 hedge（不是趋势主仓）：多头一边倒 → 取原模型为空的
  // 超买/高 RSI 标的做空对冲；空头一边倒 → 取超卖/低 RSI 标的做多对冲。
  // 对冲腿用 hedgeConviction（仅趋势强度，不是模型概率）与较小仓位（balance
  // hedgeSizeMult / 引擎 hedge 乘数），并带 ATR 止损/R 目标。
  const makeHedgePlan = (item, direction) => {
    const price = Number(item.price)
    const atr = Number(item?.features?.atr) || 0
    if (!(price > 0) || !(atr > 0)) return null
    const sign = direction === 'long' ? 1 : -1
    const stopDistance = atr * stopAtrMult
    const stop = price - sign * stopDistance
    const target1 = price + sign * stopDistance * target1R
    const target2 = price + sign * stopDistance * target2R
    return { stop, target1, target2, stopDistance, stopDistancePct: Number((stopDistance / price * 100).toFixed(2)) }
  }
  if (enabled && hedgeEnabled) {
    const aligned = instruments.filter(i => i.trendAlign?.action === 'align' && !i.trendAlign?.hedge)
    const longs = aligned.filter(i => i.trendAlign.direction === 'long').sort((a, b) => (Number(b.features?.rsi) || 0) - (Number(a.features?.rsi) || 0))
    const shorts = aligned.filter(i => i.trendAlign.direction === 'short').sort((a, b) => (Number(a.features?.rsi) || 0) - (Number(b.features?.rsi) || 0))
    let pick = []
    let hedgeDir = null
    if (shorts.length === 0 && longs.length >= 2) {
      hedgeDir = 'short'
      // 优先原模型也是空（真正的多空对冲），其次 RSI 最高（超买）
      pick = [...longs.filter(i => i.trendAlign.rawDirection === 'short'), ...longs.filter(i => i.trendAlign.rawDirection !== 'short')].slice(0, Math.min(hedgeMax, Math.max(1, Math.ceil(longs.length / 4))))
    } else if (longs.length === 0 && shorts.length >= 2) {
      hedgeDir = 'long'
      pick = [...shorts.filter(i => (Number(i.features?.rsi) || 99) <= hedgeRsiLow), ...shorts].slice(0, Math.min(hedgeMax, Math.max(1, Math.ceil(shorts.length / 4))))
    }
    for (const item of pick) {
      const plan = makeHedgePlan(item, hedgeDir)
      if (!plan) continue
      const sign = hedgeDir === 'long' ? 1 : -1
      item.signal = {
        ...(item.signal ?? {}), direction: hedgeDir, conviction: hedgeConviction, net: sign * hedgeConviction,
        engine: 'trend-hedge', originalDirection: item.trendAlign.rawDirection ?? item.signal?.originalDirection ?? hedgeDir,
        modelNet: null, modelVersion: 'trend-hedge', vetoed: false,
      }
      item.plan = { entry: Number(item.price), ...plan, riskReward: target1R }
      item.tradePlan = {
        ...(item.tradePlan ?? {}), planId: `hedge-${hedgeDir}-${item.key}-${now}`, decisionId: `hedge-${hedgeDir}-${item.key}-${now}`,
        direction: hedgeDir, entry: Number(item.price), ...plan, riskReward: target1R, purpose: 'trend-hedge',
      }
      const reason = hedgeDir === 'short'
        ? `对冲腿：多头一边倒（${longs.length} 多 / 0 空）→ ${item.trendAlign.rawDirection === 'short' ? '模型空 + ' : ''}RSI ${Number(item.features?.rsi ?? 0).toFixed(1)} 超买 → 小仓对冲做空`
        : `对冲腿：空头一边倒（0 多 / ${shorts.length} 空）→ RSI ${Number(item.features?.rsi ?? 0).toFixed(1)} 超卖 → 小仓对冲做多`
      item.trendAlign = {
        ...item.trendAlign, action: 'align', direction: hedgeDir, hedge: true, conviction: hedgeConviction,
        overrodeModel: (item.trendAlign.rawDirection ?? 'flat') !== hedgeDir, reason, ...plan,
      }
      byKey[item.key] = item.trendAlign
      if (hedgeDir === 'long') { longCount += 1; shortCount -= 1 } else { shortCount += 1; longCount -= 1 }
      overrides += 1
    }
  }
  return {
    enabled, minClassic, flatNonTrend, stopAtrMult, target1R, target2R, hedgeEnabled, hedgeMax, hedgeRsiHigh, hedgeRsiLow, hedgeConviction,
    longCount, shortCount, flatCount, overrides, rawModelLong, rawModelShort,
    note: enabled
      ? `阶段趋势对齐：trendUp→做多（需经典净分同向且≥${minClassic}）/ trendDown→做空（≤−${minClassic}）；趋势但经典未确认→观望；非趋势→${flatNonTrend ? '观望' : '保留模型'}。新开按趋势方向，旧仓不自动反手；止损 ${stopAtrMult}×ATR，目标 ${target1R}R / ${target2R}R；conviction 是趋势强度，不是模型概率。`
      : '阶段趋势对齐已关闭：方向仍由 control 模型/经典决定。',
    byKey,
  }
}
