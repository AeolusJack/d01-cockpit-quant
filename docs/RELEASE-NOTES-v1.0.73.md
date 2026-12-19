# D-01 Cockpit v1.0.73（已被 1.0.74 取代）

> 1.0.74 增加时段/形态辅助层；1.0.73 的 live 逐标的平仓/列对齐/自动锁盈全部包含。见 RELEASE-NOTES-v1.0.74.md。

# D-01 Cockpit v1.0.73 — 实盘持仓逐标的「平」按钮恢复 + 列对齐修复 + 单标的自动锁盈（杠杆×实际幅度，止损棘轮）拨盘

2026-12-18 · Windows x64 · **1.0.73 取代 1.0.72（1.0.71/1.0.70/1.0.69/1.0.68/1.0.67/1.0.66/1.0.65/1.0.63 保留；1.0.64 撤回）**；包含 1.0.72 全部风控拨盘/对账修复。

## 1. 实盘每标的「平」按钮恢复

- 现象：live 的「实盘账户与持仓」表是独立 return，1.0.68 加的行内「平」按钮只在 paper 表里有；live 表只剩展示，没手动平仓入口（还因表格过宽，操作列被挤到横向滚动外）。
- 1.0.73：live 每行恢复 **`平`** 按钮（`data-live-close="KEY"`，title“手动平掉 KEY（实盘 reduceOnly；只平该标的）”），调用既有 `closePositions(key)` → `GET /d01/api/close?key=...` → 实盘 reduceOnly 平该标的；和 paper 的逐行「平」/全部平仓语义一致。**没有点它做测试**（会真平实盘仓），只验证 6 个按钮存在且可见。
- live 表重新排布为 9 列：**标的 / 方向 / 数量 / 开仓价 / 现价 / 杠杆 / 保证金 / 浮动盈亏（金额+%）/ 操作**；去掉独立「盈亏%」「强平价」列（百分比合进浮动盈亏；强平仍由交易所/风控管理），表格不再横向溢出，操作列在 1560 宽窗口可见（实测按钮 x=722、表格宽 717、scrollW=clientW=717）。
- 数据：live 的杠杆/保证金/止损/强平字段从 `stats.book.positions`（若无）回退 `stats.openPositions` / 交易所 remote；`RiskControlsPanel` 的持仓数/组合热度也用 openPositions/reconcile 回退（修复 1.0.72 初版 live 表显示 0 持仓/0 热度的回退缺陷）。

## 2. 列对齐

- 根因：表头与数据行虽用同一 grid 模板，但 live 表头全部左对齐、数值右对齐；方向/操作列也未居中 → 行列视觉错位。
- 修复：live 与 paper 两表：**表头数值列 right、方向/操作 center、标的 left**；数据行对应 right/center；同一列 header 与 row 共用同一 `gridTemplateColumns`；live 表 `minWidth` 去掉、缩到卡片内；paper 行方向居中、按钮 `justifySelf:center`。截图 `docs/demo/48-live-close-aligned-profits.png`。
- 实测 DOM：live 表 6 个 `data-live-close` 按钮全部 x=722、w=23 可见；scrollW=clientW=717（无隐藏列）。

## 3. 单标的自动锁盈（lev × 实际幅度；抬止损保住盈利）— 可选拨盘

- 新 `quant/profit-lock.js` + `paper.step` 每 tick 每标的执行（盈利仓才触发；亏损仓不动作；原有 trailing stop 保留，两者只收紧不放松）。
- **触发口径**：`保证金收益率 ≈ 有利价格幅度% × 杠杆`；`杠杆 × 实际幅度` 达阈值 → 触发（所以杠杆越大、同样价格幅度放大越多、越早达到同一保证金阈值）。
- **锁盈动作**：止损上移到 `entry × (1 ± (峰值保证金盈利% × 锁盈比例%) / 杠杆 / 100)`；**棘轮**：多单只升、空单只降，绝不放松原止损；峰值继续增长会继续抬；`profitLockPeakPct`/`profitLock`/`profitLockAt`/`profitLockedPct` 写入持仓；`profitLock` 触发时 `position.trail='profit-lock'`（若未设）→ 退出原因 `stop-profit-lock`；`trails` 日志 action=`profit-lock`（note 含保证金峰值/锁盈%/杠杆）。
- **拨盘（风控 & 仓位限制拨盘 → 单标的/风险预算，新增 3 项）**：
  - `sizing.profitLockEnabled`：`on`（默认，推荐） / `off`；关闭则完全不自动锁盈。
  - `sizing.profitLockTriggerPct`：触发阈值（保证金收益%，范围 5–100，推荐 **20**）。例：10x，价格有利 2% = 20% 保证金 → 触发；20x，价格有利 1% = 20% → 更早触发；同样 2% 实际幅度在 20x 是 40% 保证金。
  - `sizing.profitLockRatioPct`：锁盈比例（峰值保证金盈利%，范围 10–100，推荐 **50**）。例：峰值 20% 保证金×50% → 锁 10% 保证金；10x 止损抬到价格 +1%（空单下移 1%），峰 30% → 锁 15% → 止损抬到 +1.5%，不倒退；20x 同样锁 10% 保证金只需价格 +0.5%；同样 2% 幅度在 20x 是 40% 峰值→锁 20% 保证金（比 10x 多一倍）。
  - API `/controls/apply` 接受这三个字段（enabled 支持 true/'on'；trigger 5–100；ratio 10–100）；`applySizingPolicy` 注入 `sizing.profitLock`；`/controls` 可查；下一 tick 热生效（无需重启）；已有仓也按新阈值从下一 tick 开始跟踪（峰值从已有 `profitLockPeakPct` 起算，不会凭空补历史峰值）。默认开启 20% / 50%。
- **边界**：保证金收益率是价格×杠杆的简化（未扣手续费/资金费/滑点）；止损单可能被跳空/滑点穿价，锁定的是“止损价对应的保证金盈利”而非保证成交价；极端行情可能无法锁住；不是盈利承诺；若要更稳可调低 trigger/调高 ratio，但更容易被回撤扫出；要更宽可调高 trigger/调低 ratio（锁得少）。

## 4. 当前真实状态（1.0.73，22:36 本地）

- 安装运行 1.0.73：PID 12664、CDP 9291；live、liveEnabled=true、OKX simulated=false、fullmarket v2、12h、control=model_primary。
- 真实 OKX **6 个空单（6/6，maxPositions=6 已满）**：FLOKI 100000（开仓 0.00001532，新；约 1.53U）、EIGEN 24（0.07328，1.76U）、ICP 0.2（1.438）、FARTCOIN 3（0.067312）、ETHFI 1（0.3734）、DOT 1（0.5639）；权益≈5.99U；`opens=6 / trades=1 / partialCloses=3`；`frozen=false`；`risk.negative.action=derisk`。
- 拨盘当前：`maxHeatPct=15.5`（你在 UI 调高了；当前热≈10.68% ≤15.5 → 热度闸门不再拦；**maxPositions 6/6 现在是当前瓶颈**，第 7 个被拒）；`profitLockEnabled=true, profitLockTriggerPct=20, profitLockRatioPct=50`；`positionMode=manual, singlePositionPct=.30`（你设的 30%）；`maxPositions=6`、`maxPortfolioNotionalPct=150`、`maxPerMarket=8`、`maxSameSide=10`、`maxFactorHeatPct=4`、`minPositionPct=.05`、`riskHardTrade` 默认（riskPerTrade .01、smallBookRiskPct .05、mediumBookRiskPct .02、riskHardCapMult 2）、`maxSymbolPct=.20`、`maxGrossPct=1.50`、`maxLeverage=1.5`、`minNotional=25`、`leverage=10`、`entryThreshold=.24`、`cooldownMinutes=20`、`freezeMinutes=45`。
- 说明：FLOKI 与 EIGEN 是 live loop 按你当前设置开的，不是测试脚本下单；**我没有点击任何“平”按钮、没有手动平/开仓**；验证只检查按钮存在/可见 + 截图。FLOKI 行杠杆/保证金暂时显示“—”是因为新仓还没进入下一轮 stats.book/openPositions（交易所 remote 已有；下一 tick 补齐；数据用 remote 兜底）。
- 对账平仓账本修复（1.0.72）仍生效：`/snapshot` 200，paper equity 5.99；原始坏账本备份 `paper-corrupt-20261218-2218.json`。

## 5. 测试 / 资产

- 新增 `tests/profit-lock.test.mjs` **3/3**（10x/20x 杠杆触发、锁盈止损价、棘轮峰值不回退、多空方向、paper/API/UI 接线、live 行内 `平` 按钮 + 同 grid 模板）；`tests/risk-controls.test.mjs` 更新含 3 个锁盈拨盘 **7/7**；`tests/ledger-repair.test.mjs` 2/2；`tests/position-sizing-policy.test.mjs` 5/5；`quant-view-isolation` 3/3。**最终全量 705 tests / 703 pass / 2 fail**：唯一既有 Windows symlink `inspectBundle`；`fullmarket-paper-data` 因 Binance fapi 418 IP banned 外部限流（非本次改动；需等封禁解除）。bundle up to date（1,174,934 chars）。
- 资产（最终 1.0.73 重建）：exe 116,115,212 / `E0739BE976593FA1C957291C51EBF8B541DACCEABDAD63F94D6CE649307071E3`；blockmap 121,812 / `107A4E530758CAF52A99BE05BC69F8555FCA1EEBAC7CDF2DB96C6C5637ED9C13`；latest 356 / `29E80B887F897D9187E40741FC73CC77D7257BF5236A073FFB6EF2AD9564EB6B`；sha512 `ZwVX/BesjhyXOzXFPjGvJXvnoBiG0URiRKCOBAWLENqwJBHPEKS7oR5Xd4uOjULaN/Qh3WIZ8W/PRJo6vqqoQg==`；releaseDate `2026-12-18T14:33:52.562Z`；桌面/下载 1.0.73；1.0.72 及更早保留。
- 限制：锁盈未扣费用/资金费/滑点、止损可能跳空穿价，不保证盈利；`平` 按钮只验证存在/可见未真实点击（避免平你真实仓）；FLOKI 新仓统计下轮补齐；全量 705/703/2（symlink + Binance 418 外部限流）。
