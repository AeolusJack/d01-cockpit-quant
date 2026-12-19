/** Pure rollback decision rules (no I/O; imported by rollback-monitor + tests). */
const num = (v, d = 0) => Number.isFinite(Number(v)) ? Number(v) : d
const ms = v => { if (Number.isFinite(Number(v))) return Number(v); const t = Date.parse(v); return Number.isFinite(t) ? t : NaN }
const round = (v, d = 4) => Number(Number(v).toFixed(d))

export const ROLLBACK_DEFAULTS = Object.freeze({
  classic: { minTrades: 6, minHours: 2, drawdownPct: 6, winRateDropPp: 0.15, avgDropAbs: 0.25, hardWinRate: 0.35, hardSamples: 8 },
  one: { minSamples: 30, minHours: 4, minSamplesByTime: 10, accDrop: 0.03, hcDrop: 0.05, netDrop: 0.0015, hardNetMean: -0.003, hardAcc: 0.50 },
})

function tradeStats(rows = []) {
  const n = rows.length
  if (!n) return { n: 0, wins: 0, winRate: null, avgPnl: null, sumPnl: 0, drawdownUsd: 0 }
  const pnls = rows.map(r => num(r.pnl))
  const sum = pnls.reduce((a, b) => a + b, 0)
  let cum = 0, peak = 0, dd = 0
  for (const p of pnls) { cum += p; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum) }
  return { n, wins: pnls.filter(x => x > 0).length, winRate: round(pnls.filter(x => x > 0).length / n, 4), avgPnl: round(sum / n, 4), sumPnl: round(sum, 4), drawdownUsd: round(dd, 4) }
}

/** Pure classic decision. `post`/`pre` are trade stats; `drawdownPct` is realised training-book DD since promotion. */
export function evaluateClassicRollback({ promotedAt, now = Date.now(), post, pre, drawdownPct = 0, thresholds = {} } = {}) {
  const t = { ...ROLLBACK_DEFAULTS.classic, ...(thresholds || {}) }
  const elapsedH = promotedAt ? Math.max(0, (now - ms(promotedAt)) / 3600000) : 0
  const base = { kind: 'classic', elapsedH: round(elapsedH, 2), post, pre, drawdownPct: round(drawdownPct, 2), thresholds: t }
  if (!promotedAt || !Number.isFinite(ms(promotedAt))) return { ...base, action: 'hold', status: 'no_champion', reason: '当前没有已落地的经典 champion；无需回滚监控。' }
  if (!(post?.n > 0)) return { ...base, action: 'hold', status: 'collecting', reason: `champion 上线后尚无已平仓交易（${elapsedH.toFixed(1)}h）；继续收集，至少 ${t.minTrades} 笔或 ${t.minHours}h 后再评估。` }
  if (drawdownPct >= t.drawdownPct && (post.n >= 1 && elapsedH >= 0.5)) {
    return { ...base, action: 'rollback', status: 'rolled_back', reason: `champion 上线后训练账本已实现回撤 ${drawdownPct.toFixed(2)}% ≥ 阈值 ${t.drawdownPct}%（${post.n} 笔、${elapsedH.toFixed(1)}h）→ 自动回滚到父代权重/tuning。` }
  }
  const enough = post.n >= t.minTrades || (elapsedH >= t.minHours && post.n >= 2)
  if (!enough) return { ...base, action: 'hold', status: 'collecting', reason: `champion 上线后已跟踪 ${post.n} 笔 / ${elapsedH.toFixed(1)}h，未达评估门槛（≥${t.minTrades} 笔或 ${t.minHours}h 且≥2 笔）；继续观察。` }
  const preWin = pre?.n >= 5 ? pre.winRate : 0.5
  const preAvg = pre?.n >= 5 ? pre.avgPnl : 0
  const winDrop = round(preWin - post.winRate, 4)
  const avgDrop = round(preAvg - post.avgPnl, 4)
  if (winDrop >= t.winRateDropPp && avgDrop >= t.avgDropAbs) {
    return { ...base, action: 'rollback', status: 'rolled_back', reason: `champion 后续 ${post.n} 笔胜率 ${(post.winRate * 100).toFixed(0)}%（上线前 ${(preWin * 100).toFixed(0)}%，下降 ${(winDrop * 100).toFixed(0)}pp）且笔均盈亏 ${post.avgPnl}U（上线前 ${preAvg}U，差 ${avgDrop}U）→ 显著差于父代，自动回滚。`, preWin: round(preWin, 4), postWin: post.winRate }
  }
  if (post.n >= t.hardSamples && post.avgPnl < 0 && post.winRate < t.hardWinRate) {
    return { ...base, action: 'rollback', status: 'rolled_back', reason: `champion 后续 ${post.n} 笔笔均 ${post.avgPnl}U、胜率 ${(post.winRate * 100).toFixed(0)}% < ${(t.hardWinRate * 100).toFixed(0)}% → 连续弱势，自动回滚。` }
  }
  return { ...base, action: 'hold', status: 'holding', reason: `champion 后续 ${post.n} 笔 / ${elapsedH.toFixed(1)}h：胜率 ${(post.winRate * 100).toFixed(0)}%（上线前 ${(preWin * 100).toFixed(0)}%），笔均 ${post.avgPnl}U（上线前 ${preAvg}U），回撤 ${drawdownPct.toFixed(2)}%；未触发回滚阈值，继续观察。` }
}

/** Pure ONE decision. `post` = matured outcomes for current active closed after activation. */
export function evaluateOneRollback({ active, outcomes = [], now = Date.now(), thresholds = {} } = {}) {
  const t = { ...ROLLBACK_DEFAULTS.one, ...(thresholds || {}) }
  const activatedAt = ms(active?.activatedAt)
  const elapsedH = Number.isFinite(activatedAt) ? Math.max(0, (now - activatedAt) / 3600000) : 0
  const prev = active?.previousActive?.metrics ?? null
  const post = (Array.isArray(outcomes) ? outcomes : []).filter(o => o && o.version === active?.version && ms(o.closedAt ?? o.exitMs) >= activatedAt)
  const n = post.length
  const acc = n ? post.filter(o => o.correct === true || (o.correct == null && Number(o.net) > 0)).length / n : null
  const hcRows = post.filter(o => o.highConf === true)
  const hcAcc = hcRows.length ? hcRows.filter(o => o.correct === true || (o.correct == null && Number(o.net) > 0)).length / hcRows.length : null
  const netMean = n ? post.reduce((s, o) => s + num(o.net), 0) / n : null
  const base = { kind: 'one', activeVersion: active?.version ?? null, previousVersion: active?.previousActive?.version ?? null, activatedAt: active?.activatedAt ?? null, elapsedH: round(elapsedH, 2), post: { n, acc: acc == null ? null : round(acc, 4), highConfSamples: hcRows.length, highConfAcc: hcAcc == null ? null : round(hcAcc, 4), netMean: netMean == null ? null : round(netMean, 6), sumNet: round(post.reduce((s, o) => s + num(o.net), 0), 6) }, previous: prev, thresholds: t }
  if (!active?.version) return { ...base, action: 'hold', status: 'no_active', reason: '没有 active ONE 模型；无需回滚监控。' }
  const enough = n >= t.minSamples || (elapsedH >= t.minHours && n >= t.minSamplesByTime)
  if (!enough) return { ...base, action: 'hold', status: 'collecting', reason: `ONE ${active.version} 上线后已有 ${n} 条到期 outcomes / ${elapsedH.toFixed(1)}h，未达评估门槛（≥${t.minSamples} 条或 ${t.minHours}h 且≥${t.minSamplesByTime} 条）；继续收集（4h/8h/12h/24h 持有期未到不会出现到期结果）。` }
  if (!prev) return { ...base, action: 'hold', status: 'holding', reason: `ONE ${active.version} 已有 ${n} 条到期 outcomes，但 previousActive 缺少指标，无法比较；保持观察。` }
  const accDrop = acc == null ? null : round(prev.overallAcc - acc, 4)
  const hcDrop = hcAcc == null ? null : round((prev.highConfAcc ?? 0) - hcAcc, 4)
  const netDrop = netMean == null ? null : round((prev.netMean ?? 0) - netMean, 6)
  if ((accDrop != null && accDrop >= t.accDrop && (hcDrop == null || hcDrop >= 0)) || (hcDrop != null && hcDrop >= t.hcDrop && (accDrop == null || accDrop >= 0))) {
    return { ...base, action: 'rollback', status: 'rolled_back', reason: `ONE ${active.version} 后续 ${n} 条到期 outcomes：overall ${(acc * 100).toFixed(2)}%（上一版 ${(prev.overallAcc * 100).toFixed(2)}%，下降 ${((accDrop ?? 0) * 100).toFixed(1)}pp）${hcAcc != null ? ` / 高置信 ${(hcAcc * 100).toFixed(2)}%（上一版 ${((prev.highConfAcc ?? 0) * 100).toFixed(2)}%）` : ''} → 显著差于上一版，自动回滚。` }
  }
  if (netDrop != null && netDrop >= t.netDrop && netMean < 0) {
    return { ...base, action: 'rollback', status: 'rolled_back', reason: `ONE ${active.version} 后续 ${n} 条到期 outcomes 净收益均值 ${(netMean * 100).toFixed(3)}%（上一版 ${((prev.netMean ?? 0) * 100).toFixed(3)}%，差 ${((netDrop) * 100).toFixed(3)}pp）→ 扣费后表现显著变差，自动回滚。` }
  }
  if (acc != null && acc < t.hardAcc && netMean != null && netMean < t.hardNetMean) {
    return { ...base, action: 'rollback', status: 'rolled_back', reason: `ONE ${active.version} 后续 ${n} 条到期 outcomes overall ${(acc * 100).toFixed(2)}% < ${(t.hardAcc * 100).toFixed(0)}%、净收益均值 ${(netMean * 100).toFixed(3)}% < ${(t.hardNetMean * 100).toFixed(2)}% → 触发硬阈值，自动回滚。` }
  }
  return { ...base, action: 'hold', status: 'holding', reason: `ONE ${active.version} 后续 ${n} 条到期 outcomes：overall ${(acc == null ? '—' : (acc * 100).toFixed(2) + '%')}（上一版 ${(prev.overallAcc * 100).toFixed(2)}%）、高置信 ${(hcAcc == null ? '—' : (hcAcc * 100).toFixed(2) + '%')}、净收益均值 ${(netMean == null ? '—' : (netMean * 100).toFixed(3) + '%')}；未触发回滚阈值，继续观察。` }
}

export { tradeStats, ms, round }
