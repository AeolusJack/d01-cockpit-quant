# D-01 Cockpit v1.0.72（已被 1.0.73 取代）

> 1.0.73 恢复实盘逐标的平仓、列对齐、自动锁盈；1.0.72 的风控拨盘/对账账本修复全部包含。见 RELEASE-NOTES-v1.0.73.md。

# D-01 Cockpit v1.0.72 — 风控/仓位限制全部可调拨盘（30 项，手动 + 推荐 + 说明/例子 + 下一 tick 热生效）+ 实盘对账平仓账本修复

2026-12-18 · Windows x64 · **1.0.72 取代 1.0.71（1.0.70/1.0.69/1.0.68/1.0.67/1.0.66/1.0.65/1.0.63 保留；1.0.64 撤回）**；包含 1.0.71 全部修复。

## 1. 用户要求：这些限制全部做成可调拨盘，人为能干预；有推荐但必须能手动；说明/影响/例子；实时生效

- 新增全宽 **「风控 & 仓位限制拨盘」**（量化 → 运行台 → 账户与持仓下方，paper/live 都显示，默认展开可折叠；`data-risk-controls`）。**30 项**滑杆 + 数字框，每项有 **推荐值**、**影响说明**、**简单例子**；`填入推荐值（不自动保存）` 只改草稿；`保存并热生效` 才写配置；`data-control-row` / `data-control-input` / `data-control-number` 可核对。
- 覆盖（完整表/公式/例子见 `docs/RISK-CONTROLS.md`；截图 `docs/demo/47-risk-control-center.png`）：
  - **组合闸门**：`maxPositions`、`maxHeatPct`、`maxPortfolioNotionalPct`、`maxPerMarket`、`maxSameSide`、`maxFactorHeatPct`、`maxSymbolPct`、`maxGrossPct`、`maxLeverage`、`minNotional`、`leverage`（逐仓）、`entryThreshold`（模型入场 conviction，model_primary/blend；模型自身高置信阈值仍来自模型报告，另属模型）。
  - **风控触发/动作**：`negative.action`（derisk/freeze/notify/stop）、回撤/3bar速度/资金费/基差阈值、`positive.action`（notify/lock/freeze/stop）、回吐/启动阈值、`cooldownMinutes`、`freezeMinutes`、`brainFreezeMinutes`。
  - **单标的/风险预算**：`riskPerTrade`、`smallBookRiskPct`、`mediumBookRiskPct`、`riskHardCapMult`、`minPositionPct`（减仓保留下限）、`maxPositionPct`、`maxVolumeParticipationPct`；原有「仓位拨盘」（auto/manual、5–40%）保留在账户卡，live 也显示。
- **后端真接线（不是只改 UI）**：
  - `GET /d01/api/controls` 返回当前 `risk/sizing/leverage/entryThreshold` + recommended；`POST /d01/api/controls/apply` 校验/clamp 全部字段 → `saveConfig({risk, margin})`、`saveSizing(sizing)`、`yuanxi.control.entryThreshold`，`logEvent kind=controls`；不停止当前 run。
  - `paper.step` 的 maxPositions / maxLeverage 真正从 `sizing` 读取；`applySizingPolicy` 注入 `maxPositions/maxLeverage/limits.maxPositions`；`engine` 的 `portfolioRisk` 用有效 `maxPositions`；`sizeEntry` 支持 `smallBookRiskPct / mediumBookRiskPct / riskHardCapMult`；`controlEntryThreshold` 读 `control.entryThreshold`；`engine` 的 cooldown/freeze/brainFreeze 从 `config.risk.*Minutes` 读取（原来硬编码 20/45/20 分钟）；`assessRisk/portfolioRisk/entryRoom` 本来就读 config 每 tick。
  - **实时生效**：`engine buildSnapshot` 每 tick `const config = loadConfig()`（session loop 60s）；保存后下一 tick 用新值，无需重启/重开仓、不自动平已有仓、不自动加仓；已开始冻结倒计时不追溯；`entryThreshold`/`maxPositions`/`leverage` 只影响下一次入场判断。
- **实测热生效（CDP 9287，live）**：live 5 仓、热 8.4% > 8% 被 `portfolio_block` 拦；通过 controls 把 `maxHeatPct` 8→**7.5** → 下一 tick 决策链 TAO reason 从 `8.4% > 8%` 变为 **`8.4% > 7.5%`**（tickTs 1797603404756）；再恢复 **8** → 后续 tick reason 为 **`10.68% > 8%`**（tickTs 1797603989305）；`/controls` 确认 maxHeatPct=8、`positionMode=manual / singlePositionPct=0.3`（用户手动 30%）未被覆盖。即：手动改 → 下一 tick 真按新值计算，非仅保存显示。
- 测试：新增 `tests/risk-controls.test.mjs` 4/4（30 项存在 + 推荐/说明/例子 + UI/API 源 + maxPositions/cooldown/freeze/brain/entryThreshold 热接线 + 风控硬上限/小账户地板计算）；`tests/quant-view-isolation` 3/3；全量 **702 tests / 700 pass / 2 fail**（唯一代码无关：既有 Windows symlink `inspectBundle`；`fullmarket-paper-data` 因 Binance fapi 返回 418 `IP banned` 外部限流，非本次改动）；bundle up to date（1,173,139 chars）。

## 2. 顺带修复：实盘对账平仓导致 `pnl/equity=null` → 「账本格式异常」

- 复现（22:18 本地）：你在 OKX 侧平掉 EIGEN 后，D-01 `reconcile` 自动平掉账面 EIGEN：`engine` 调 `paper.closePosition(..., costs={takerBps:0,slippageBps:0})`，但 `closePosition` 读的是 `costs.feeBps` → undefined → `exitCost=NaN` → `pnl=NaN` → `state.equity=NaN` → JSON 写为 `null`（`equity:null`, `peakEquity:null`, EIGEN trade `pnl:null`）→ 下次 `loadState` 抛 `账本格式异常`，`/snapshot` 500、loop 卡住；不是拨盘/热改造成的（发生在热测之前）。
- 1.0.72 修复：
  - `engine` reconcile 关闭改传 `{ feeBps: 0, takerBps: 0, slippageBps: 0 }`；
  - `paper.closePosition` 接受 `feeBps` 或 `takerBps`，缺省 0；对非有限 price/entry/qty 返回 null（不写坏账本）；
  - `paper.loadState` **自愈**：旧式 `equity` 非有限（含 null）时，用 `startEquity + finite trade pnl` 推出权益、补 `cash/peakEquity`，写回并标 `repairedAt/repairReason`；不再让 loop 被坏账本卡死。
- 实测：当前 `paper.json` 已自愈 `equity 5.99, peak 6, repairedAt 1797603866282`，`/snapshot` 200；loop 恢复 tick。原始坏文件备份 `C:\deepseek-harness\paper-corrupt-20261218-2218.json`。新增 `tests/ledger-repair.test.mjs` 2/2（`{takerBps:0}` 不再 NaN；engine 传 feeBps；loadState 自愈源断言）。
- **说明**：约 22:18 的对账平仓是交易所侧 EIGEN 被平引起的自动对账；随后 22:26 左右在恢复 maxHeatPct=8 后的下一 tick，live 按你当前**手动 30%** 新开了 **EIGEN 24 张（≈1.76U 名义，10x 保证金≈0.18U）**；不是测试脚本直接下单，是 live loop 正常行为；随后组合热度 10.68% > 8% 再次拦截新开。请知悉。

## 3. 当前真实状态（1.0.72，22:27 本地）

- 安装运行 1.0.72：PID 29248、CDP 9287；live、liveEnabled=true、OKX simulated=false、fullmarket v2、timeframe 12h、control=model_primary、loop 6420/33888（未停）。
- 真实 OKX：**5 个空单**：DOT 1（0.5639）、ETHFI 1（0.3734）、FARTCOIN 3（0.067312；曾部分减仓）、ICP 0.2（1.438；曾部分减仓）、**EIGEN 24（0.07328，新开 1.76U，手动 30% 目标）**；权益≈5.99U；session `opens=6 / trades=1 / partialCloses=3 / positions=5`；`frozen=false`；`risk.negative.action=derisk`（3 个 regimeFlip）；组合止损热 **≈10.68% > 8%** → 新开被 `portfolio_block` 拦；减仓受 `minPositionPct=5%` 限制（部分剩余 <0.30U 跳过）。
- 配置：`sizing.positionMode=manual`、`singlePositionPct=0.30`（用户设置，本面板不覆盖）；`risk.maxPositions=6`、`maxHeatPct=8`、`maxPortfolioNotionalPct=150`、`maxPerMarket=8`、`maxSameSide=10`、`maxFactorHeatPct=4`、`cooldownMinutes=20`、`freezeMinutes=45`、`brainFreezeMinutes=20`；`negative.action=derisk` 等默认；`sizing` 其余默认（minPositionPct .05、maxPositionPct .30、riskPerTrade .01、smallBookRiskPct .05、mediumBookRiskPct .02、riskHardCapMult 2、maxSymbolPct .20、maxGrossPct 1.50、minNotional 25、maxLeverage 1.5、maxVolumeParticipationPct .0005）；`margin.leverage=10`；`entryThreshold=.24`。
- 要放行新开：把 `maxHeatPct` 调高到 > 当前热度（10.68%，例 11–12%）或先降低热度（减/平仓、等止损/止盈）；但调高=允许更高总止损风险；当前 30% 手动仓位每仓 ≈1.79U 名义；请自己决定。`maxPositions=6` 仍不是瓶颈（现 5/6）。未激活 v3；v3 无 edge/65% 未达不变；不保证盈利。
- **风险提示**：本页面/接口不保证盈利；把限制放宽/调低阈值会增加亏损与强平风险；热生效下一 tick（通常 ≤60s），极端情况下如果该 tick 数据源卡住会顺延。

## 4. 资产 / 测试

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.72.exe` | 116,112,356 | `B383AA342C341EAA9F8783E28CD96DCBADC811B4AF4CE66A802FAB6474CF3939` |
| `D-01-Cockpit-Setup-1.0.72.exe.blockmap` | 121,857 | `A944B8CD11A995C64FB2BFEE4C7FA064D47B583B85E6E18D3EB5266AD3B7B098` |
| `latest.yml` | 356 | `F52697ABE464EF8573ADB0C87903EA537B6BFE552193B114A9DD20FF787C242B` |

latest.yml sha512 `pbpySCHod3b9I/X9BpJ/7S4aBW8K1lQIoF2QEeZ2FUyWT/+2riu08OHBP0P2TCsc2pG89RK9AzFCo8dPjS+Xrg==`，size 116112356，releaseDate `2026-12-18T14:23:54.870Z`；桌面/下载 1.0.72；1.0.71/1.0.70/1.0.69/1.0.68/1.0.67/1.0.66/1.0.65/1.0.63 保留；1.0.64 撤回。
**限制**：模型自身高置信阈值/模型权重不在本轮拨盘；手动/自动目标仍用上方「仓位拨盘」；热生效粒度=下一 tick（约 60s），非同步同 tick；`cooldownMinutes` 的值从下一次风险动作评估起用；已开始的冻结倒计时不追溯；新开/已有仓不受本次拨盘保存自动 resize；已发生的 EIGEN 对账/新开 EIGEN 是 live 行为；Binance 418 是外部限流影响一个 paper-data 测试；不保证盈利。
