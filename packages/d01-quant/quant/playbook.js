/**
 * Time / pattern auxiliary playbook (advisory layer, never overrides risk).
 *
 *  - US high-volatility window: default 07:30–11:30 America/New_York
 *    (07:30–10:30 "premarket", 10:30–11:30 "just after open" per user wording).
 *    During the window: smaller new size, higher conviction bar, wider stop and
 *    a chase guard (1h range/ATR too large → block that new entry; avoid V-sweep chasing).
 *  - Weekend range mode (crypto): RSI extremes get a mean-reversion bias boost;
 *    chasing the opposite side of an extreme is blocked; size slightly smaller.
 *  - 1h volume-spike + pullback-hold: a 1h volume spike (or range/ATR proxy when
 *    volume history is unavailable) followed by a pullback that holds EMA20 /
 *    the breakout bar open → conviction boost in that direction; a failed retest
 *    blocks chasing that direction.
 * All results are advisory inputs to entry conviction/size/stop; exits, risk
 * limits, manual close and profit-lock remain owned by their own layers.
 */
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d)
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

function parts(now, zone) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now)
  const get = t => fmt.find(p => p.type === t)?.value ?? ''
  const hour = Number(get('hour')) % 24
  const minute = Number(get('minute'))
  return { weekday: get('weekday'), minutes: hour * 60 + minute, localTime: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` }
}
function hourText(v) { const h = Math.floor(v); const m = Math.round((v - h) * 60); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` }

export function evaluatePlaybook({ now = Date.now(), instruments = [], config = {} } = {}) {
  const cfg = config?.playbook ?? {}
  const usCfg = {
    enabled: cfg.usVolatileEnabled !== false,
    start: clamp(num(cfg.usStartHour, 7.5), 0, 23.75), split: clamp(num(cfg.usSplitHour, 10.5), 0, 23.75), end: clamp(num(cfg.usEndHour, 11.5), 0.25, 24),
    sizeMult: clamp(num(cfg.usSizeMult, 0.7), 0.2, 1.2), thresholdAdd: clamp(num(cfg.usThresholdAddPct, 3) / 100, 0, 0.2),
    stopWidenMult: clamp(num(cfg.usStopWidenPct, 120) / 100, 0.8, 2), chaseGuardAtr: clamp(num(cfg.usChaseGuardAtr, 2), 1, 5),
  }
  const usLocal = parts(now, 'America/New_York')
  const weekdayOk = !['Sat', 'Sun'].includes(usLocal.weekday)
  const usActive = usCfg.enabled && weekdayOk && usLocal.minutes >= usCfg.start * 60 && usLocal.minutes < usCfg.end * 60
  const usPhase = usActive ? (usLocal.minutes < usCfg.split * 60 ? 'premarket' : 'open') : null
  const us = {
    enabled: usCfg.enabled, zone: 'America/New_York', weekday: usLocal.weekday, localTime: usLocal.localTime,
    startHour: usCfg.start, splitHour: usCfg.split, endHour: usCfg.end, active: usActive, phase: usPhase,
    window: `${hourText(usCfg.start)}–${hourText(usCfg.end)} ET`, premarketWindow: `${hourText(usCfg.start)}–${hourText(usCfg.split)}` , openWindow: `${hourText(usCfg.split)}–${hourText(usCfg.end)}`,
    sizeMult: usCfg.sizeMult, thresholdAdd: usCfg.thresholdAdd, stopWidenMult: usCfg.stopWidenMult, chaseGuardAtr: usCfg.chaseGuardAtr,
    note: usActive
      ? (usPhase === 'premarket' ? '美股盘前高波动窗口：防上下 V 反扫 → 缩仓/提高门槛/放宽止损/不追大振幅单' : '美股开盘后高波动窗口（10:30–11:30）：防 V 反扫 → 缩仓/提高门槛/放宽止损/不追大振幅单')
      : (usCfg.enabled ? `不在美股高波动窗口（${hourText(usCfg.start)}–${hourText(usCfg.end)} ET）` : '美股高波动窗口已关闭'),
  }
  const wkCfg = {
    enabled: cfg.weekendModeEnabled !== false,
    sizeMult: clamp(num(cfg.weekendSizeMult, 0.85), 0.2, 1.2), rsiLow: clamp(num(cfg.weekendRsiLow, 32), 5, 50), rsiHigh: clamp(num(cfg.weekendRsiHigh, 68), 50, 95),
    boost: clamp(num(cfg.weekendBoostPct, 5) / 100, 0, 0.2),
  }
  const wkLocal = parts(now, 'Asia/Shanghai')
  const weekendNow = ['Sat', 'Sun'].includes(wkLocal.weekday)
  const wkActive = wkCfg.enabled && weekendNow
  const weekend = {
    enabled: wkCfg.enabled, zone: 'Asia/Shanghai', weekday: wkLocal.weekday, localTime: wkLocal.localTime, weekend: weekendNow, active: wkActive,
    sizeMult: wkCfg.sizeMult, rsiLow: wkCfg.rsiLow, rsiHigh: wkCfg.rsiHigh, boost: wkCfg.boost,
    note: wkActive
      ? `周末区间模式（crypto）：RSI≤${wkCfg.rsiLow} 偏多 / ≥${wkCfg.rsiHigh} 偏空；只做高抛低吸，不追极端方向突破`
      : (wkCfg.enabled ? '非周末：周末区间模式未启用' : '周末区间模式已关闭'),
  }
  const volCfg = {
    enabled: cfg.volumeRetestEnabled !== false,
    spikeMult: clamp(num(cfg.volumeSpikeMult, 1.8), 1, 5), proxyAtr: clamp(num(cfg.volumeProxyAtr, 1.6), 0.5, 4),
    minPullbackPct: clamp(num(cfg.volumeRetestMinPct, 0.15), 0, 3), maxPullbackPct: clamp(num(cfg.volumeRetestMaxPct, 1.2), 0.2, 6),
    boost: clamp(num(cfg.volumeRetestBoostPct, 5) / 100, 0, 0.2),
  }
  const volume = {
    enabled: volCfg.enabled, spikeMult: volCfg.spikeMult, proxyAtr: volCfg.proxyAtr, minPullbackPct: volCfg.minPullbackPct, maxPullbackPct: volCfg.maxPullbackPct, boost: volCfg.boost,
    note: volCfg.enabled ? `1h 放量（量比≥${volCfg.spikeMult}×；快照无量能历史时用振幅/ATR≥${volCfg.proxyAtr}× 代理）+ 回踩不破（回踩 ${volCfg.minPullbackPct}%–${volCfg.maxPullbackPct}% 且守住 EMA20/突破位）→ 信心中性加 ${volCfg.boost}；假回踩破位→不追` : '1h 放量回踩辅助已关闭',
  }

  const perSymbol = {}
  for (const item of Array.isArray(instruments) ? instruments : []) {
    const key = String(item?.key ?? '')
    if (!key) continue
    const f = item.features ?? {}
    const bar = item.lastBar ?? null
    const price = Number(item.price)
    const atr = Number(f.atr), ema20 = Number(f.ema20), rsi = Number.isFinite(Number(f.rsi)) ? Number(f.rsi) : null
    const volumeRatio = Number.isFinite(Number(item.volumeRatio)) ? Number(item.volumeRatio) : null
    const barRangeAtr = Number.isFinite(Number(item.barRangeAtr)) ? Number(item.barRangeAtr) : (bar && atr > 0 ? Number(((bar.high - bar.low) / atr).toFixed(2)) : null)
    const spikeVol = volumeRatio != null && volumeRatio >= volCfg.spikeMult
    const spike = volCfg.enabled && (spikeVol || (barRangeAtr != null && barRangeAtr >= volCfg.proxyAtr))
    const spikeProxy = spike && !spikeVol
    let retest = null
    if (volCfg.enabled && spike && bar && Number.isFinite(price) && ema20 > 0) {
      const bull = bar.close > bar.open
      const bear = bar.close < bar.open
      const pullbackPct = bull ? ((bar.high - price) / bar.high) * 100 : bear ? ((price - bar.low) / bar.low) * 100 : null
      const inBand = pullbackPct != null && pullbackPct >= volCfg.minPullbackPct && pullbackPct <= volCfg.maxPullbackPct
      if (bull && price < bar.close && inBand && price >= ema20 && price >= bar.open) retest = { direction: 'long', status: 'hold', pullbackPct: Number(pullbackPct.toFixed(3)), note: '1h 放量/急拉后回踩不破（守住 EMA20/突破位）→ 偏多辅助' }
      else if (bear && price > bar.close && inBand && price <= ema20 && price <= bar.open) retest = { direction: 'short', status: 'hold', pullbackPct: Number(pullbackPct.toFixed(3)), note: '1h 放量/急跌后反抽不破（压住 EMA20/跌破位）→ 偏空辅助' }
      else if (bull || bear) retest = { direction: bull ? 'long' : 'short', status: 'failed', pullbackPct: pullbackPct == null ? null : Number(pullbackPct.toFixed(3)), note: `${bull ? '放量上冲' : '放量下杀'}后的回踩/反抽未守住 → 不追该方向` }
    }
    let reversion = null
    if (wkActive && (item.market === 'crypto' || item.kind === 'crypto') && rsi != null) {
      const extreme = rsi >= wkCfg.rsiHigh ? 'high' : rsi <= wkCfg.rsiLow ? 'low' : null
      if (extreme) reversion = { desired: extreme === 'low' ? 'long' : 'short', extreme, rsi, note: extreme === 'low' ? `周末超卖（RSI ${rsi.toFixed(1)}≤${wkCfg.rsiLow}）→ 高抛低吸偏多` : `周末超买（RSI ${rsi.toFixed(1)}≥${wkCfg.rsiHigh}）→ 高抛低吸偏空` }
    }
    const chase = usActive && barRangeAtr != null && (barRangeAtr >= usCfg.chaseGuardAtr || (bar && atr > 0 && Math.abs(price - bar.open) / atr >= usCfg.chaseGuardAtr))
    perSymbol[key] = { market: item.market ?? null, rsi: rsi == null ? null : Number(rsi.toFixed(1)), volumeRatio: volumeRatio == null ? null : Number(volumeRatio.toFixed(2)), barRangeAtr, spike, spikeProxy, chase, retest, reversion, applied: null }
  }
  return {
    asOf: now, us, weekend, volume, perSymbol,
    notes: [us.note, weekend.note, volume.note],
    disclaimer: '辅助层仅影响新开仓（仓位/门槛/信心/止损宽度/追单拦截），不覆盖模型方向、不替代风控；已有持仓按原止损/锁盈管理。',
  }
}
