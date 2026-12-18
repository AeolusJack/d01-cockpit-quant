# D-01 Cockpit v1.0.61

2026-12-18 · Windows x64 安装版 · **逐品种拒单冷却 + AMZN 平掉按 10x 重开**

## 1. 逐品种拒单冷却（按用户要求）

问题：小账户 + 20 品种时，AVGO 等标的分配不足最小 0.01 手，OKX 拒单；D-01 每个 tick 对同一标的重新提交，日志/订单计数出现大量 intent→sent→rejected。

新增 `packages/d01-quant/quant/reject-cooldown.js`（仅对**非 reduceOnly 开仓单**生效）：

- **只冷却被拒的单一品种**：`state/reject-cooldowns.json` 以 `key`（如 `AVGOUSDT`）为键；AVGO 被冷却不会影响 AMZN/BTC 等任何其他标的。平仓/减仓永不看冷却。
- **时效**：默认 **10 分钟**（`config.rejectCooldownMin` 可调，0.5–120 分钟；默认 10）；到期自动删除记录并放行一次。再次被拒 → 再计一个 10 分钟。
- **条件变化即重置闸门**（`activeCooldown` 检查时自动清除并放行）：
  - **加了保证金 / 资金增加**：`available` 比被拒时增加 ≥ `max(0.05 USDT, 1%)`（存入保证金、或其他仓位释放保证金等）；
  - 新会话 `runId`、账户指纹变化；
  - 杠杆、保证金模式（isolated/cross）变化；
  - `sizing`、`risk`、`fees`、`capital`、`universe` 配置变化；
  - 计划数量桶（qty 2 位有效数字）变化（例如 gross-cap 释放后分配明显变大）。
  - **不会因 PnL 噪声/微小价格波动重置**：不把 equity/mark price 放进条件；available 只比较“有意义的增加”，微小漂移仍留在冷却。
- **成功开仓/任何成功下单**：清除该标的冷却。
- 与 `order-settlement.js submitProposal` 集成：开仓前先 reconcile→检查冷却→不满足条件直接跳过（**不写入 orders、不调用交易所**）；`ack.ok===false` 时写冷却（error 一并保存）。
- 不阻塞其他标的、不阻塞平仓；冷却只是开仓闸门，不影响主引擎/宏观 live/风控/会话。

### 测试

新增 `tests/reject-cooldown.test.mjs` 7 条：逐品种隔离；TTL 到期；保证金增加重置 vs 微小 PnL 不重置；杠杆/保证金模式/risk/sizing/universe/fees 变化重置；新会话/账户/计划数量桶变化重置；成功清除与可配置 TTL；落盘结构。`order-settlement`/`quant-toolbar` 原有 10 条继续通过 → 合计 **17/17**；`node --check` 通过。

## 2. 已执行：AMZN 旧仓平掉 → 按 10x 重开

- 17:47 左右 `/d01/api/close?key=AMZNUSDT`：市价平掉旧仓（long 0.03 @260.13 → exit **260.22**，`reduceOnly` 平仓单 filled；旧仓实际 3x 保证金结束）。
- 随后经典规则信号仍在（AMZN net≈0.2712、threshold 0.264，engine=classic），**17:48:12 自动重开**：AMZN-USDT-SWAP long **0.03 @260.18**。
- 新仓 OKX 实际：**leverage=10、marginMode=isolated、liquidationPrice=237.2562**；`available` 从 3.3808 变为 **5.1965**（释放旧 3x 的 2.6 U 保证金，新仓占用约 0.78 U）→ **真正按 10x**（不是旧仓的 3x）。
- 订单记录：平仓 `filled reduceOnly` @260.22；新开 `filled` @260.18（0.03 / qty 0.03444669 分配、OKX 张数取整后 0.03）；`opens=2`；余额约 **5.969 U**；未实现约 −0.001 U（mark≈260.15）。
- 全量 macro 仍只覆盖 4 个币；AMZN 是经典规则开的。量化池保持 20 个品种，默认杠杆 10x。

## 3. 当前状态（2026-12-18 17:55 本地）

- 实盘会话 `runId=47df0075-1b3c-416f-9c9d-9163cf1962a8` running；venue.live=true/shadow=false/simulated=false。
- 持仓仅 **AMZN-USDT-SWAP long 0.03 @260.18**，OKX `leverage=10`、强平 237.26、margin≈0.78 U；权益约 5.97 U；可用约 5.20 U。
- 全量 macro loop pid 40192（09:02:13Z→12-25 09:02:13Z）；下一 live 12:00Z（本地 20:00，grace→12:03Z）只覆盖 BTC/ETH/SOL/BNB；额外 16 个由经典规则交易。20x→10x、旧仓重开后，10x 风险仍高；账户约 6 U，可能亏损全部，不保证盈利。
- 20 品种 + 6 U 下，AVGO 等较大名义最小 0.01 手仍可能高于分配 → 被拒后进入 10 分钟冷却，不再每 tick 重试；到期/入金/杠杆或配置变化会自动重试。

## 4. 资产

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.61.exe` | 115,538,508 | `FEC505D32E4F0EEA72092D9667816CDBB1A0597CAAF625620959BCD04AAAD5B0` |
| `D-01-Cockpit-Setup-1.0.61.exe.blockmap` | 121,343 | `B81EF571139A38F720296E3B62131BE5908B4A214D665880828AD2E6498D55A0` |
| `latest.yml` | 356 | `42F9D76E05A2263FBEAD2C4A0BB3BD857BE94DEB665689C82B8AEDDEBBB7AC3B` |

1.0.61 安装后将用真实 AVGO 拒单验证冷却（见后续实测记录）；1.0.60/1.0.59/1.0.58 Release 保留。

## 5. 真实冷却触发记录（安装后）

- 1.0.61 于 17:52 左右静默安装并重启（PID 33208、CDP 9226；实盘会话 47df… 恢复、AMZN long 0.03 @260.18、OKX leverage=10、强平 237.256、available 5.1965）。
- 安装后 AVGO 信号回落到 flat（net 0.2422 < threshold 0.264），D-01 不再提交 AVGO 开仓，因此截至 17:54 没有新的真实拒单，state/reject-cooldowns.json 还没有记录；冷却的真实触发将在下一次开仓被拒时发生（可能是 20:00 宏观/经典信号；若高置信信号分配低于最小手数）。模块/集成已由 7 条单测 + 原 10 条覆盖；不是“未生效”，而是暂未遇到拒单。
- 期间 AMZN 新仓（10x）正常；opens=2（一平一开）；trades 计数未把 manual close 计入（余额已扣平仓/开仓手续费）。
