> **已被 1.0.120 取代（时间长河数据/净盈亏/连续无采集 + 经验候选与成长度说明；119 的止盈自动停止修复继续生效）**

# 1.0.119 — 自动训练止盈自动停止：为什么“盈利达标后仍显示训练中 / 训练持仓还在”，以及修复

> 用户反馈：自动训练盈利达标止盈后，训练持仓还显示列表，自动训练显示“训练中 · 模拟盘未运行”，似乎没自动停止。

## 1. 根因（确实没有自动停干净，是两个 bug 叠加）

### 现场（2026-12-24 23:11:51 本地 / 15:11:51Z）
- `session-paper.json`：`status=stopped`、`stopReason=profit`、`stoppedAt=15:11:51Z`、`opens=7`、`positions={}`；review：`达到止盈目标`（peak 545.8751 vs baseline 504.877 = **+8.12%**；最终权益 543.9812 = +7.745%；pnl +39.10U）。
- `paper-parallel.json`：7 个持仓已在 `session-stop:profit` 全部平掉（trades 6→13），positions 0。
- 但 `autotrain.json`：`enabled=true / status=running`、`openPositions` 仍是旧的 7 笔、`progress.status=running`、`progress.trades=0`、`journal=6`；`trainingSessionRunning=false`。
- UI 头部条件 `train.enabled ? (sessionRunning ? '运行中' : '训练中 · 模拟盘未运行')` → 正好命中；训练持仓列表读的是 `autotrain.openPositions` → 显示 7 笔幽灵持仓。

### Bug 1：shadow tick 的止盈自动停止只停了 session，没停 autotrain
`runPaperShadowTick` 里 `markEquity()` 触发 `profit` 自动 `stop()`（session 变 stopped），随后 `closePaperShadow(['all'])` 平掉 7 笔；但：
- `markOutcome.stopped` 分支只 `closePaperShadow` + 记 review，**没有通知 autotrain**；
- `recordAutotrain` 在 tick 末尾仍用**平仓前的 `current`**（positions 7、trades 无新平仓、events 空）→ autotrain 继续保持 running、open 7，且没把这 7 笔止盈平仓写进 journal；
- 之后 shadow tick 因 `session.status !== running` 直接 skip，`lastShadowTickAt` 停在 23:11:51，状态永远卡住。

### Bug 2：目标停止的平仓计数丢失（0 / 7）
`closePaperShadow` 平仓后调用 `noteTrades(closed.length,'paper')`，但 `noteTrades` 对已 `stopped` 的 session 直接 return（因为 markEquity 已经把 session 停了）→ `session.trades=0`、`review.trades=0`、`opens=7`；止盈平掉的 7 笔既没进 session 计数，也没进 autotrain journal。

## 2. 修复

1. **`autoStopAutotrain(reason, {equity})`**（autotrain.js）：自动停止时 `enabled=false`、`status=passed`(profit)/`failed`(loss)/`stopped`、写 `stopReason`、`stoppedAt`，**清空 `openPositions`**，写 `lastDecision.action='auto_stop'` 与 history、推送消息；progress.status 随之为 passed/failed。
2. **shadow tick 正确捕获止盈平仓**（engine.js）：
   - `const closedOnStop = await closePaperShadow(['all'], 'session-stop:'+reason)` → 把这 7 笔 close 事件并入 `events`；
   - 重新 `current = paper.loadState('paper')`、重新 `summarise`，再 `buildReview/saveReview`（review.trades 正确）；
   - 返回 `stopReason` 与平仓后的 `positions/trades`；snapshot 的 `recordAutotrain` 因此收到真实 closes（journal 6→13）与空持仓，随后调用 `autoStopAutotrain(shadow.stopReason, {equity})`。
3. **止盈平仓也计数**（session.js + engine.js）：新增 `recordClosedTrades(count, account)`；`closePaperShadow` 发现 session 已 stopped 时用它（不再 no-op），同步 `session.trades` 与 `review.trades`；新增 `finalizeTrades` 用于历史修复（只增不减）。
4. **历史卡死状态自愈**（`/autotrain/status`，index.js）：若 `enabled=true && status=running && autoSession!==false && trainingSession.status!=='running'`：从 paper 账本取本轮 `closedAt>=startedAt` 的完整平仓（本次 7 笔）→ `recordAutotrain`（补 journal/清持仓/更新进度）→ `finalizeTrades(runClosed.length)`（session/review trades 7）→ `autoStopAutotrain(trainingSession.stopReason, {equity})`。打开/刷新自动训练页即自动修复，不需要手工改 JSON。
5. **UI 说人话**（client.js）：
   - 状态：`passed → 已达标 · 已止盈停止`、`failed → 已止损停止`；history `auto_stop → 自动停止`；
   - 自动训练页：`● 已达标停止（止盈）`（绿色，不再“训练中 · 模拟盘未运行”）；
   - 说明：`训练已达标并自动停止（止盈）；训练持仓已清空…live 主轨未受影响`；
   - 训练持仓为空时：`训练已达标并自动停止（止盈），当前无训练持仓；盈亏已结算进训练账本…`。

## 3. 修复后应有的真实状态（本次目标）

- `autotrain`：`enabled=false`、`status=passed`、`stopReason=profit`、`stoppedAt`、`openPositions=[]`、`journal=13`（6 旧 + 7 止盈平仓）、`progress.trades=7`、`progress.status=passed`；`trainingSession.status=stopped/profit`、`trades=7`、`opens=7`、`positions=0`、`review.trades=7`。
- 训练持仓列表为空；自动训练头部显示 `已达标 · 已止盈停止` / `● 已达标停止（止盈）`；不再出现“训练中 · 模拟盘未运行”。
- live 主轨未受影响（4.37U flat，stopped manual）；r206 trial/回滚监控不动；重新点“开始训练”才会开新一轮训练（`startAutotrain` 清 stopReason/stoppedAt/openPositions）。

## 4. 测试 / 发布
- 新增 `tests/autotrain-autostop-119.test.mjs` 3 项：`autoStopAutotrain`（passed/failed、清持仓、stopReason/stoppedAt、progress）、`recordClosedTrades/finalizeTrades`（0/7→7、review 同步、stopped 不被 noteTrades 改、只增不减）、wiring（shadow 捕获 closes/reload/autoStop；status 自愈；UI 文案）。
- 全量 JS：**808 tests / 807 pass / 1 skipped / 0 fail**。
- 部署后（GET `/autotrain/status` 触发自愈）实测：见下一节。

## 5. 部署后实测（1.0.119 已安装运行）

- 部署 1.0.119 后打开自动训练/刷新 `/autotrain/status`，历史卡死状态自愈成功（无需手改 JSON）：
  - `autotrain`：`enabled=false`、`status=passed`、`stopReason=profit`、`stoppedAt=2026-12-25T06:44:19Z`（修复落库时间）、`openPositions=0`、`journal=13`（6 旧 + 7 笔 `session-stop:profit` 平仓）、`progress.trades=7`、`realizedPnl=39.1`、`profitPct=7.75`、`equity=543.98`、`progress.status=passed`；
  - `trainingSession`：`status=stopped`、`stopReason=profit`、`trades=7`、`opens=7`、`positions=0`、`review.trades=7`；`lastDecision.action=auto_stop`、reason=`达到止盈目标，自动停止训练`；history 末尾 `auto_stop/passed`；
  - 实际止盈时点仍是 `2026-12-24T15:11:51Z`（本地 23:11）；`session.stoppedAt`/review 保留原时点；`autotrain.stoppedAt` 是本次自愈落库时间（旧数据在原时刻没写成功）。
- UI（自动训练页）实测：
  - 头部：`已达标 · 已止盈停止`；训练盘会话：`训练已达标停止（止盈）`；`● 已达标停止（止盈）`；
  - `训练持仓 0 笔`、`训练成交累计 13 笔（progress.trades=7 本轮）`；
  - `训练中 · 模拟盘未运行` = **false**；旧 `训练模拟盘未运行` 文案在训练页已消失；空持仓说明为“训练已达标并自动停止（止盈）；训练持仓已清空…live 主轨未受影响”。
- live 主轨未动（仍 stopped manual / 4.37U）；ONE 训练 worker 已重新启动；r206 trial / 回滚监控未受影响。重新“开始训练”才会开新一轮（startAutotrain 清 stopReason/stoppedAt/openPositions）。
- 全量 JS：**808 tests / 807 pass / 1 skipped / 0 fail**。
