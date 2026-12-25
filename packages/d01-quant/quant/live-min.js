/**
 * 1.0.124 live equity gate. The old default 5U minimum (and Math.max(1, ...))
 * prevented funded <1U live accounts from opening anything. Now 0 = disabled;
 * a positive configured value is an optional user-chosen minimum.
 */
export function liveEquityGate(equity, configured) {
  const minLiveEquityUsd = Math.max(0, Number(configured) || 0)
  const eq = Number(equity) || 0
  const blocked = minLiveEquityUsd > 0 && eq < minLiveEquityUsd
  return {
    minLiveEquityUsd,
    blocked,
    equity: eq,
    reason: blocked
      ? `实盘权益 ${eq.toFixed(2)}U < 最低可执行 ${minLiveEquityUsd}U：暂停实盘新开仓，已有仓位按止损/目标退出；把 risk.minLiveEquityUsd 设为 0 可关闭该门槛。`
      : null,
  }
}
