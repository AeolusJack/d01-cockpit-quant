# D-01 Cockpit v1.0.83（已被 1.0.84 取代）

> 1.0.84 修复实盘不开仓（取整/结算/对账根因）、强制开仓阀门、多空对冲、训练启动资金。见 RELEASE-NOTES-v1.0.84.md。

# D-01 Cockpit v1.0.83 — 自动训练「训练持仓」直接关联 paper shadow 影子持仓（同一批仓、实时价/浮盈亏/止损/止盈）；双轨下训练权益=影子权益

2026-12-19 · Windows x64 · **1.0.83 取代 1.0.82（1.0.81/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 你指出的关联 & 原因

- 双轨开启后：live 主轨空仓（0 仓、5.85U）；**paper shadow 有 7 个影子持仓**（AVGO、AMD、AMZN、BNB、BTC、COIN、DOT，paper-parallel 账本、equity 5.84U）。但「自动训练 → 训练持仓」显示 **0 笔**：
  - 自动训练的 `openPositions` 之前只由主轨（live 主轨）的 `recordAutotrain` 写入；双轨里主轨是 live、0 仓，而 shadow 的平仓只在有 events 时才 journal → `autotrain.openPositions=[]`；
  - `/autotrain/status` 的 progress equity 用的是主轨 `loadState().equity`（live 5.85），不是 shadow 的 5.84；
  - 训练面板 `TrainingView` 在 sessionRunning 时只读 `train.openPositions`，同时用 `liveFor(position)` 去 live 持仓里找标记 → 即使有影子仓也会对不上价/PnL。
- 你说得对：**自动训练就是训练盘/模拟盘，训练持仓应当直接显示影子（paper shadow）持仓**，两者同源。

## 2. 1.0.83 修复：训练持仓 = paper shadow 同一批仓

- `runPaperShadowTick` 返回 `positions`（当前 shadow 持仓）；engine 在**每个 shadow tick**都调用 `recordAutotrain({equity: shadow.equity, closed: shadow.events ?? [], openPositions: shadow.positions, source:'paper'})`（不再只在有平仓时调用）→ `autotrain.openPositions` 始终等于影子持仓；journal 仍是双轨（live + paper shadow）平仓都记。
- `recordAutotrain` 持仓映射补全：`price = lastPrice/price/entry`；**`unrealised` / `unrealisedPct` 由 lastPrice vs entry × qty × 方向实时计算**（paper state 的 unrealised 常为 0，之前训练持仓会显示 +0.00）；`takeProfit = takeProfit ?? target1`；`source:'paper'`。
- `/autotrain/status`：
  - 双轨时 **`trainingEquity = paper shadow equity`（5.84）**、`trainingSource:"paper-shadow"`；progress 按影子权益算；
  - `openPositions` = 影子 7 仓（含现价/止损/止盈/浮盈亏）；`journal` 仍双轨累计；`evolution` 状态保留。
- 训练页 `TrainingView`：
  - 双轨时 `positions = train.openPositions`（shadow 7 仓），**不再拿 live 持仓覆盖**（`shadowTraining` 时 `liveFor = {}`）；
  - 标题提示改为：`训练持仓 — 当前 7 笔；影子/模拟训练持仓 = 运行台双轨里的 paper shadow 同一批仓（paper-parallel 账本），不是 live 主轨仓位；现价、止损、止盈、浮动盈亏实时刷新`。
- 实测（1.0.83）：`/autotrain/status` → `trainingSource:"paper-shadow"`、`trainingEquity:5.84047`、`openPositions` 7 笔：AVGO long 390.37→390.68 `+0.00139`、AMD 512.8→513.1 `+0.00103`、AMZN 267.13→267.25 `+0.00079`、BNB 453.32→452.8 `-0.00201`、BTC 47055.9→46909 `-0.00547`、COIN 96.63→96.56 `-0.00127`、DOT 0.5917→0.5931 `+0.00275`（均含 stop/takeProfit）；训练页实际显示“训练持仓 当前 7 笔 … 影子/模拟训练持仓 = … paper shadow 同一批仓”，列出 AVGO 等 7 个标的。
- 截图：`docs/demo/56-training-shadow-positions.png`。
- 注意：训练持仓=影子（paper shadow）仓，不是 live 主轨；live 主轨自己的持仓仍在运行台「实盘账户与持仓」；两轨独立。`autotrain.journal` 当前仍 0 条（尚无平仓），进化仍需 ≥5 笔平仓才起候选。

## 3. 当前状态（06:19Z 本地 14:19）

- 1.0.83：PID 8940 / CDP 9329；live mode、liveEnabled=true、parallelPaper=true；双轨 running（live 0 仓 / 5.85；paper shadow 7 仓 / 5.84）；recovery 无阻断（旧 INJ 单 orphan、pending0）；`tickError:null`；autotrain running；classic auto-evolve 调度已跑（at 06:19:52Z），暂无候选（需 ≥5 平仓）。
- 自动训练权益/持仓已切到 shadow（5.84 / 7 仓）；训练页显示影子持仓；运行台 paper shadow 仍是同一批仓。
- 拨盘仍为你上次的极端值（未重置）：balance maxSide30/maxNet10/minBal2/hedgeBoost0/hedgeSize30%/weights0.1/市场占比5%/caps1；trendAlign minClassic0/stop0.5/target0.8；sizing manual30%/minSinglePct.20/minSingleUsd0/smallBookUsd10。它们只影响新开/仓位，不影响训练持仓展示；paper shadow 已按这些设置跑出 7 仓。
- 未激活 v3/未开自动再训练；不保证盈利。

## 4. 测试 / 资产

- 新增 `tests/autotrain-shadow.test.mjs` **3/3**（shadow 每 tick 记录 equity/positions；lastPrice→price/unrealised/takeProfit 映射；/autotrain/status trainingSource/trainingEquity；TrainingView 影子持仓提示与不 overlay live）；`recovery-evolve` 更新后 **3/3**；其余同一版套件（上一版全量 729/727/2，本轮仅服务端/展示小改 + 定向 6/6；未重跑全量）。
- 最终 1.0.83 资产：exe **116,155,782** / SHA-256 `09618F6605A152F4AF347D7ED341763677D943F09E9F2AB9E0063A5023473DA1`；blockmap 121,921 / `7F2903C38E57FD2AFD356B6EFCC415200EF8803CFE5B1F454048808C27E0E877`；latest 356 / `EB18A963D31FE6C0AE5980134EBCD7F21B9C34070C806F82E202C87BD69B358D`；sha512 `r3cpmMbEIJedwcDIvYhWXU5JBJzrO4qLp19hxOdp0WecRMxWaO82cJft79JRGjNor+rnmz8q+94wouhHDSwN2A==`；releaseDate `2026-12-19T06:19:06.493Z`；桌面/下载 1.0.83；1.0.82 及更早保留；1.0.64 撤回。
