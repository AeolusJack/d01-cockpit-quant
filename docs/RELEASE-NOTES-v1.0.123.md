> **已被 1.0.124 取代（实盘最低5U/1U门槛放开 + sub-1U 仓位；123 的两处数据统一/浮盈2位继续生效）**

# 1.0.123 — 自动训练页两处账户数据统一（同一 marked 权益/本轮盈亏/浮动盈亏）+ 浮动盈亏百分比展示仅保留 2 位小数

> 用户反馈：自动训练页签里“模拟盘（paper shadow 训练盘）”卡片与“自动训练”区域的数据不同步；浮动盈亏的百分比太长、挤占显示，展示保留 2 位即可（存储仍保留精度）。

## 1. 两处数据为什么不一致（根因）
- “模拟盘（paper shadow 训练盘）”会话卡来自 `buildDualView`：`summarise(paper 账本, 当前 marks)` → **按最新价重估**的权益（示例 544.79U）与 run PnL（= equity − 本轮 baselineEquity）。
- “自动训练”区域的 `/autotrain/status` 却用 `loadState('paper').equity` 的 **原始现金权益**（示例 542.08U；浮动盈亏未重估）→ `progressOf(state, 542.08)` 得出 -1.9U / -0.35%；而会话卡显示 +0.81U / +0.15%，两处自然对不上。
- 训练持仓 `openPositions` 也取自 autotrain 上次 checkpoint 的旧 `lastPrice/unrealisedPct`，不是当前 marks；同时训练持仓表把 `unrealisedPct` 原样插值，出现一长串小数。

## 2. 修复
- 新增 `quant/training-view.js` `markedTrainingView(book, marks)`：用与 `buildDualView` **相同的 paper 账本 + 相同 marks** 计算 `equity`、`openPositions[].lastPrice/unrealised/unrealisedPct`；存储/返回仍保留 4 位精度（如 1.1111）。
- `/autotrain/status`：
  - `trainingBook = account !== null ? loadState(account) : loadState()`；`trainingEquity = markedTraining.equity`（不再用 raw cash）；
  - `openPositions = markedTraining.openPositions`（按当前 marks 重算浮盈）；
  - `progress: progressOf(state, trainingEquity)` → `progress.equity / pnl / profitPct` 与模拟盘会话卡同源；
  - 止盈/止损自愈结算也使用同一 marked trainingEquity。
- 两处卡片现在显示同一组数：**训练账户权益 = 模拟盘会话权益；本轮盈亏 = equity − baselineEquity；浮动盈亏 = 当前 marks 重估**。
- 百分比展示统一 **`toFixed(2)`**（不动存储）：
  - 训练持仓“浮动盈亏”：`+1.23 (+0.45%)`；`unrealisedPct` 仍保存 4 位；
  - 运行台/训练盘的持仓表三处 `unrealisedPct` / `pnlPct` 展示均已改为 2 位；金额仍 2 位；不再出现长小数撑开列宽。
- 本轮盈亏金额/百分比仍按 run baseline；历史累计只作为“历史轮次累计（不计入本轮）”单列，不混入本轮。

## 3. 测试 / 发布
- 新增 `tests/training-sync-123.test.mjs` 2 项：
  - `markedTrainingView`：多/空持仓按 marks 重估，权益=raw cash+浮盈、与 `summarise` 一致；浮盈与 `summarise` 一致；高精度百分比存 4 位（1.1111）；
  - 接线：`/autotrain/status` 使用 `markedTrainingView` 的 equity + openPositions + progress；三处浮动盈亏 % 渲染必须 `toFixed(2)`，禁止原始插值。
- 全量 JS：**821 tests / 820 pass / 1 skipped / 0 fail**。

## 4. 实测（1.0.123 已安装运行）

- **两处数据已一致**（16:17–16:18 实机验证，自动训练页）：
  - `/autotrain/status`：`trainingEquity=545.6568`、`progress.equity=545.66`、`pnl=+1.68`、`profitPct=+0.31%`、`open=4`；
  - `/session` paper shadow：`equity=545.6568`、`pnl=+1.6756`（=545.6568−baseline 543.9812）、`opens=4/trades=0`；
  - 页面自动训练卡：`本轮净盈亏 +1.68 / +0.31% · 权益 545.66 / 起始 543.98`；模拟盘卡：`权益 545.66 · 本轮盈亏 +1.68 (+0.31%) · 已开仓 4 · 已平仓 0` → 完全一致。
  - 训练持仓（按当前 marks 重估）：`+8.34 (+0.92%)`、`-4.54 (-0.50%)`、`-0.03 (-0.00%)`；检查所有训练持仓行 `hasLongFloat=false`；`unrealisedPct` 仍按 4 位精度存储/返回（如 1.1111 单测）。
- **1.0.122 优先级实机补齐**：本次 tick 完成后 snapshot 已有 `assetPriority`：`BTCUSDT 89(core) > ETHUSDT 89(core) > SOLUSDT 87(core) > NVDAUSDT 85(core) > XAUUSDT 85(core) > XRPUSDT 82(core)`；172 标的：core 40 / liquid 19 / mid 28 / high 52 / extreme 33；自动训练候选区显示“开仓优先级（高→低）”。训练持仓 4 笔（含 AAPL/AEON/ALGO 等）。
