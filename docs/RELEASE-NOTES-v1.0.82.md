# D-01 Cockpit v1.0.82（已被 1.0.83 取代）

> 1.0.83 将自动训练训练持仓关联到 paper shadow 影子持仓。见 RELEASE-NOTES-v1.0.83.md。

# D-01 Cockpit v1.0.82 — 历史未确认订单自动归档解除阻断 + 真实双轨（live 主轨 + paper shadow 同时跑）+ 经典策略自动进化（验证/晋级全自动）

2026-12-19 · Windows x64 · **1.0.82 取代 1.0.81（1.0.80/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 启动检查 1 笔未确认历史订单（d010487512dc3394e3d891f523f6016f）不再阻断

- 根因：
  - 该订单是 **INJUSDT trend-align 空单入场**（runId 2d61…，02:22 左右旧 live run；orderId 4198267995666919425；`status:"unknown"`、`error:"缺少逐笔成交"`）。OKX `orderStatus` 显示有成交，但 `fills-history` 拿不到逐笔明细 → `refresh()` 每次抛“缺少逐笔成交” → replay 每次都把单重新标 `unknown` → `pendingOrders()` 永远非空 → `recovery.blocked=true`。
  - 且旧 `recoveryStatus()` 把**所有**未终态订单都算入阻断：即使后来切到 paper-only（liveEnabled=false、实盘 0 仓），也仍被这笔历史 live 单卡住；`/start?target=both` 的 pendingOrders 检查也会被它拒绝。
- 1.0.82 修复：
  - `execution.js`：`finalStates` 增加 `orphan`；新增 `staleOrderIds()`（纯函数）+ `resolveStaleOrders()`：**仅当订单超 10 分钟、且当前交易所该标的无持仓**时，自动归档为 `orphan`、`reservedNotional=0`、保留原始订单/审计、不纳入盈亏、解除阻断（不伪造成交/PnL）。仍持有仓位的标的不归档。
  - `recoveryStatus()`：live 且 reconcile.ok 时自动调用归档；**paper-only 不再被历史 live 订单阻断**（`historyOnly` 只展示数量）；只统计当前 live venue/account 的 pending；归档时写日志+消息。
  - `startBothTrack()` 在 pending 检查前先用实时持仓（账户 flat）自动归档超时未确认订单——不会被历史单卡住开双轨。
  - 本次实测：`d010…` → `status:"orphan"`、`reservedNotional:0`、`error:"历史未确认订单：超过 10 分钟且交易所无对应持仓；已自动归档解除阻断（保留审计，不纳入盈亏）"`；`pendingOrders=0`；`recovery:{stale:0,blocked:false}`；新开仓不再被它阻断（其它闸门/拨盘/frozen 仍按各自规则）。
  - 限制：若订单**超时但交易所仍有对应持仓**，不会自动归档（保持阻断/交核对）；若“缺少逐笔成交”但能确认有仓，需人工/对账处理；归档订单不计盈亏，仅审计。

## 2. 模拟盘 + 实盘同时运行（真实双轨，已开启）

- 用 `/start?target=both&confirm=1` 正式开启（历史单已自动归档、实盘 OKX 0 持仓、live readiness 通过）：
  - `config.trading`: **mode=live, liveEnabled=true, parallelPaper=true**；
  - `dual.enabled=true, parallelPaper=true, liveArmed=true, paperShadow=true`；同一 active 模型/loop/forecasts；两轨独立账本/会话/风险/计数；paper 不触真实资金；live 主轨 fresh session（baseline 5.85）；paper shadow 保留迁移的旧 paper run（`session-paper` runId 2d61…、opens 11 / trades 4；`paper-parallel` 7 持仓、equity 5.84）。
  - 实测：live session running（0 持仓、equity≈5.85）；paper shadow running（7 持仓、equity≈5.84）；`/snapshot.sessions.live` 与 `.paper` 均 running；live/account 与 paper 独立。
  - 之后每次 tick：live 按真实 OKX 下单/对账；paper shadow 用同一批 signals 在独立账本成交；两边互不串仓；同一 tick 内 paper shadow 失败不会影响 live。
  - 旧 paper 历史已迁移保留；双轨开启前实盘账户必须 flat（本次为 flat）；如实盘有仓会拒绝开启并提示先平仓；不会静默平仓。

## 3. 经典策略自动进化（不再等人工验证/晋级）

- 现状/缺口：`autotrain` 在每批平仓后调用 `evolveFromJournal`（≥5 笔 journal → 生成 weights/tuning 候选）；但 `verifyCandidate`（独立验证窗口结束后评估）与 `promoteCandidate`（更新 `config.strategies` 权重/调参）此前只能手动触发 → 候选永远停在 candidate，经典策略不会自动变准。
- 1.0.82 新增 `quant/classic-evolve.js`：
  - `autoEvolveClassic()`：扫描候选 → 状态 `candidate` 的调用 `verifyCandidate(id)`（窗口未结束会安静重试）；`validation.passed===true` 的自动 `promoteCandidate(id)`（写入 strategies weights/tuning；`eligible` 但未晋级者重试）；失败/数据源错误记录并下次重试；**只有 validation.passed=true 才晋级**，不晋级失败候选；不改风控/止损/active YUANSHI 模型。
  - 调度：app 启动 15s 后一次 + **每 5 分钟**自动跑（`d01-quant: classic auto-evolve` effect）；状态写 `state/classic-evolve.json`；`/d01/api/autotrain/status.evolution` 与 `/d01/api/evolution/classic` 可看（at/checked/verified/promoted/candidates/errors/note/history）。
  - **两轨都喂经典进化**：live 主轨平仓记录（source live/paper 修正为按 `venueInfo().live` 判断，不再用 simulated 误判）；paper shadow 平仓事件（`shadow.events`，source `paper`）也记入 autotrain.journal；`evolveFromJournal` 按 strategyIds 统计权重/调参 → 候选 → 自动验证/晋级。这样模拟盘与实盘的开单积累都会用于经典策略进化。
  - 当前：`autotrain` enabled/running（从 06:01 UTC 起）；双轨刚开启，journal 目前 0（需 ≥5 笔平仓才产生候选，≥50 样本才调 tuning；独立验证窗口结束才 verify）→ 自动进化状态 `暂无经典策略候选（需 ≥5 笔已平仓交易才开始进化）`；scheduler 已运行（at 06:11:43Z），会自动重试。不会立刻变准/不保证盈利；依赖足够样本、独立验证通过、数据源可用（Binance fapi 418 时验证会重试）。
  - 注意：`autotrain` 是风险教练（riskScale/回撤/达标），经典进化是 weights/tuning；两者自动跑；不会绕过样本/验证直接把策略改成“越来越准”。

## 4. 当前状态 / 修复 bug 备份

- 1.0.82 安装运行：PID 41276 / CDP 9325；live mode、liveEnabled=true、parallelPaper=true；dual enabled；live running（0 仓、5.85）；paper shadow running（7 仓、5.84）；recovery blocked=false；pendingOrders=0；旧 INJ 单 orphan；frozen=false；`tickError:null`；快照约 14s 前；autotrain running/journal 0；evolution scheduler 已跑。
- 当前拨盘仍是你上次的极端值：balance maxSide30/maxNet10/minBal2/hedgeBoost0/hedgeSize30%/weights0.1/市场占比5%/caps1；trendAlign minClassic0/stop0.5/target0.8/0.8；sizing manual30%/minSinglePct.20/minSingleUsd0/smallBookUsd10/manual0；止盈止损/锁盈等其它未动。它们会继续拦新开或影响大小（例如 1 仓就可能被净敞口/单边拦住）；**1.0.82 我没有重置**。要放开按限额面板建议调回（或告诉我恢复推荐值）。
- 未激活 v3/未开自动再训练（YUANSHI 服务仍 --no-auto-train --no-auto-promote；v3 无 edge/65% 未达不变）；本次“自动进化”是经典策略 weights/tuning 的自动验证/晋级，不是 v3；不保证盈利。
- 之前修复保留：快照播放/作用域（playbook/balance/trendAlign）、净敞口建仓期 grace、单标的仓位最小比例/手数取整。

## 5. 测试 / 资产

- 新增 `tests/recovery-evolve.test.mjs` **3/3**（超时未确认订单仅在无交易所持仓时归档；filled/recent/remote-held 不归档；classic auto-evolve 只晋级 validation.passed，窗口未结束静默重试，错误重试；recovery/startBoth/dual/evolution/shadow journaling 接线）；全量 **729 tests / 727 pass / 2 fail**（唯一既有 Windows symlink `inspectBundle`；`fullmarket-paper-data` 因 Binance fapi 418 IP banned 外部限流）；recovery-evolve 定向 3/3；bundle 1,212,049 chars（client 未改，仅服务端）。
- 最终 1.0.82 资产（含 persist 修复/清理后重建）：exe **116,155,116** / SHA-256 `C55D43B3460AF94937E1141973F2FBD0BDAEF11542932E0BA4BCDDB0C7E9EC20`；blockmap 121,842 / `F7A33BBF5FCEE526FF5D49502E07E927347BCD2EFB7840BAD8F07ECB07200533`；latest 356 / `1C932BB5688074806A63D11286B43B0985F98689787296DAC5E317B3B0FA0595`；sha512 `jcSMxxeiMXKAv4lBkG4EofrSwL1/3qbtZ5ILYGj7JOaixFkPrueRL/OFgFo7mMVu9zkyfGCmbRMF457nH4CPRw==`；releaseDate `2026-12-19T06:10:56.763Z`；桌面/下载 1.0.82；1.0.81 及更早保留；1.0.64 撤回。
- 截图：无新增（后端/状态变化为主）；此前 54/55 可参考。
