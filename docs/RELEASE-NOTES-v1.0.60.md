# D-01 Cockpit v1.0.60

2026-12-18 · Windows x64 安装版 · **杠杆同步修复**

## 为什么“改成 20x，实际开仓还是 3x”

- 用户在 **16:35:56Z** 启动实盘时会话配置为 `leverage=2`、`universe=BTC/ETH/SOL/BNB`；启动时 `okxApplySettings` **只对当时的 4 个品种**下发了 2x。
- 用户在 **16:47:32 本地**（config mtime）把 `margin.leverage` 改为 20，同时量化池变成 20 个品种（含美股合约 AMZN/TSLA/NVDA 等）。改杠杆只保存了 `config.json`；**没有自动调用 `venue/apply` 下发给 OKX**（执行事件里在 17:17 之前没有任何 `venue/apply`）。新加入的 AMZN 不在启动时的 4 个品种里，OKX 保持默认/旧杠杆 **3x**。
- **17:17:01 本地** AMZN 开多：OKX 实际 `leverage=3`、保证金约 2.6 U、强平价 175.71；D-01 本地账本按 config 写了 `leverage=20`、margin 0.39 U → **本地显示 20x、OKX 实际 3x**。
- AMZN 这笔**不是全量宏观模型开的**：`engine=macro` 只覆盖 BTC/ETH/SOL/BNB；量化池扩到 20 后，其余 16 个（含 AMZN 等美股合约）走的是**经典规则**（trend/capital/breakout/shock/funding/event/antiQuant）；这笔的 `strategyIds` 就是经典规则。宏观 full 的 live 仍要等 12:00Z（本地 20:00）边界。若只想让全量模型交易，应把量化池设回 4 个币；若保留 20 个，额外 16 个是经典规则，且 20x 风险高。

## 修复（1.0.60）

1. **开仓前强制同步 OKX 杠杆**：`venue-okx.js marketOrder` 在**非 reduceOnly 的开仓单**发出前，按当前 `config.margin.leverage`（并 cap 到 `spec.maxLever`）调用 `setLeverage(key, capped, mgnMode)`；失败则**不发送开仓单**并返回明确错误（避免本地/交易所杠杆不一致）；平仓/减仓不受影响，不会被杠杆同步阻塞。
2. **UI 保存杠杆/保证金模式后自动下发**：`client.js saveSettings` 在 live 且 `liveEnabled` 时，若保存了 `leverage`/`margin`，自动调用 `applyVenue()`（`/d01/api/venue/apply`）把当前量化池逐品种下发到 OKX；仍保留手动「下发到交易所」按钮。
3. **已立即执行**：17:34 本地调用 `/d01/api/venue/apply`，20/20 个品种返回 `ok=true, leverage=20`（含 AMZN）；随后 `venue/positions` 显示 AMZN 仓位的 `leverage=20`。
4. **旧仓的真实保证金不会追溯按 20x 重算**：`venue/apply` 后 OKX 仓位 `leverage` 字段已为 20，但 `available` 仍 3.3808 U（余额 5.9855 − 占用约 2.60 U = 7.8/3）、强平价仍 175.71 → **这笔旧仓经济上仍是 3x 保证金**。要真正按 20x 占用，需要**平掉旧仓后重开**（新开仓会走上面的开仓前同步，按 20x）。本次没有擅自平仓；是否平掉重开由用户决定。
5. 注意：`applySettings` 对每个品种 `setLeverage` 成功只代表**合约杠杆设置**已改；对已存在的逐仓仓位，保证金/强平不一定即时重算。以后改杠杆/量化池后，新开仓由 `marketOrder` 再同步；已有仓位建议手动平掉重开确认。

## 当前实况（2026-12-18 17:42 本地 / 09:42Z）

- 实盘会话 `runId=47df0075-1b3c-416f-9c9d-9163cf1962a8` running；`venue.live=true, shadow=false, simulated=false`；OKX 权益约 **5.984 USDT**、可用 3.3808、持仓 **AMZN-USDT-SWAP long 0.03 @260.13**（mark≈260.42；unrealised ≈ +0.009 U）；`opens=1, trades=0`（还没平仓结算）；`orderCount=4`。
- 全量 macro loop：pid **40192**，09:02:13Z→12-25 09:02:13Z；full `081830`/threshold .20618413；warmup 656/656/176；下一 live 12:00Z（本地 20:00，grace→约 12:03Z）；全量模型只覆盖 4 个币。
- 量化池：20 个品种（`BTC/ETH/SOL/BNB/NVDA/TSLA/SPCX/AAPL/META/MU/MSFT/GOOGL/AMD/AVGO/COIN/QQQ/PLTR/MSTR/AMZN/SPY`）——非 4 币品种由经典规则交易；用户如需 macro-only，请把量化池设回 4 个并处理已有 AMZN 仓。
- 杠杆：`config.margin.leverage=20, mode=isolated`；OKX 20 个品种已下发 20x（`venue/apply` 20/20 ok）。20x 下强制平仓/止损风险显著，账户很小（约 6 U）；可能亏损全部，不保证盈利。

## 资产与验证

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.60.exe` | 115,535,462 | `8114664F72F24E5433F4E3422A415BA4BBD9A803D039D963A9281C77D7EF0A5B` |
| `D-01-Cockpit-Setup-1.0.60.exe.blockmap` | 121,312 | `68418246B9FE3FAE8DC48E8C3CE0BBB01DD65A377E3DBCE71C3B4E203D3069BA` |
| `latest.yml` | 356 | `C777D6841A1F201C89597C2BAFCFB18AA1729266718EEF62F5563093712D1745` |

latest.yml sha512 `Sr/akV9crDD0hVQkfRUdwVllc/bJ4cxTrMEYu8xMk3tP7vdnpbdNwdjws0K+wAaX9SFE7EeJLcWhFvHLiZ/Xig==`，size 115535462，releaseDate `2026-12-18T09:29:32.696Z`。桌面/下载放最终 1.0.60；v1.0.59/v1.0.58 保留。

测试：`node --check` venue-okx/client 通过；`order-settlement` + `quant-toolbar` 10/10。`venue/apply` 真实 20/20 成功；开仓前同步需下一笔实际开仓验证（本版只改代码+下发，未额外下测试单）。

## 追加：用户决定保留 20 品种，默认杠杆改为 10x（2026-12-18 17:43 本地 / 09:43Z）

- 用户明确：**量化池保留 20 个品种**；**默认杠杆改为 10x**。已将 `margin={mode:'isolated', leverage:10}` 写入 config（universe 仍 20 个：BTC/ETH/SOL/BNB + NVDA/TSLA/SPCX/AAPL/META/MU/MSFT/GOOGL/AMD/AVGO/COIN/QQQ/PLTR/MSTR/AMZN/SPY）；随后 `/d01/api/venue/apply` → **20/20 个品种 `ok=true, leverage=10`**（含 AMZN）；`venue/positions` 的 AMZN 仓位 `leverage` 字段显示 10。
- **旧 AMZN 仓保证金仍不追溯**：`available` 仍 3.3808 U、强平 175.71（约 2.6 U 保证金，按 7.8/3）→ 经济上仍 3x；要真正 10x 需平掉重开（新开仓会走 1.0.60 开仓前 `setLeverage`，按 10x）。用户未明确要求平掉重开，因此**未平仓**。
- **20 品种 + 约 6 U 小账户的现实**：17:38–17:39 经典规则对 AVGO 连续尝试开仓 0.00301918 AVGO，被 OKX 以「最小 0.01 张（约 0.01 AVGO）当前分配不足」拒绝（非杠杆问题）；`orderCount` 增至 37，主要是被拒尝试，未成交/未扣保证金。当前仍只有 AMZN 一笔持仓。B 账户小，20 品种按风险预算/总敞口上限分配后，AVGO 等较大名义的最小张数不满足；要 20 品种都覆盖需入金或降低品种数/风险分散。D-01 当前会对被拒标的在后续 tick 重试（日志会看到重复 intent/sent/rejected），尚未加拒单冷却。
- 当前：实盘会话 `runId=47df0075…` running；权益约 5.980 U、可用 3.3808；AMZN long 0.03 @260.13、mark≈260.31、未实现约 +0.005 U；`opens=1/trades=0`；下一 full macro live 12:00Z（本地 20:00，grace→12:03Z）仍只覆盖 4 个币；额外 16 个走经典规则。