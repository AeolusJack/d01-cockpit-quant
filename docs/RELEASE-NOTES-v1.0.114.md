> **已被 1.0.115 取代（经典 journal 自愈/小样本/试验通道；ONE 实盘周期与池过滤死锁修复）**

# 1.0.114 — 历史库/盘面策略/认知盲区/轨迹 四处“数据不动”的根因修复

> 回应：① 历史库几天前已停止的会话仍显示“运行中”，历史数据也不更新；② 盘面策略点正向/反向/影子内容不变；③ 规律与验证的认知盲区固定 4/5、没有变化；④ 轨迹页签很少新增。

## 1. 历史库：旧会话一直“运行中”+ 没新训练记录

**根因（两个）**
1. 归档只记录 live 主轨：`recordSession` 每 tick 用 `snapshot.session`（实盘）写归档。实盘早停（12-21 14:57）后，每个 tick 仍在重复覆盖这条**已停止的旧 live 会话**；paper shadow 训练会话从未归档 → 历史库看不到新训练，旧行也不会更新。
2. 旧归档行的 `status: running / stoppedAt:null` 从没被收尾：被新会话取代、训练重启/停止但没走完整复盘时，历史库永远显示“运行中”。

**修复**
- **归档双轨**：live 主轨只在 running 或“已停止但归档仍标记 running”时写一次（不再每 tick 覆盖旧停止会话）；dual 下 paper shadow 训练会话每 tick 归档（独立会话 id、shadow 权益/盈亏/曲线/成交事件）。
- **读取时收尾**：`/archive`、`/archive/session` 传入当前真正 running 的 live+paper session id；`reconcileArchive` 把其余仍标记 running 的旧行改为 `stopped`、`stoppedAt=最后更新时间`、`stopReason=superseded`（已被新会话取代），并回写 session 文件与 index。当前训练/实盘 running 行不受影响。
- 归档原因补 `superseded / autotrain-stop / autotrain-restart` 中文文案。历史库现在：旧行显示“已停止/已被新会话取代”；当前训练会话显示“运行中”，权益/盈亏/成交随 tick 更新。

## 2. 盘面策略：正向/反向/影子内容不变（真实逻辑 bug）

**根因**
- `transform_mode` 在 engine 里只作用于**最早**的 `direction = entryDirection(...)`；之后 trendAlign 与 classic×model ensemble 又覆盖了 `update.direction`。所以默认 ensemble 开启时，**反向/影子对实际开仓完全无效**。
- 盘面策略页只显示 `item.signal.direction`（原始信号）和 `item.plan`，从不展示执行模式后的有效方向；点模式也没有立即 tick，只能等 60s 循环 → 看起来完全没变化。

**修复**
- 新增 `applyExecutionTransform(updates, transformMode)` 在 **ensemble 之后**执行，主轨与 shadow 两条路径都调用：
  - 正向：保持最终方向；
  - 反向：把最终入场方向 long↔short，并将止损/止盈按新方向镜像（反向后 short 止损在入场上方、目标在下方）；
  - 影子：新开仓方向置空（不开新仓），已有仓位仍按止损/止盈/风控管理。
- 盘面策略页：
  - 增加模式横幅 `当前执行模式：正向/反向/影子…`、**有效执行：做多 X / 做空 Y / 观望 Z**、原始信号计数；
  - 表格“判定（信号→执行）”列显示有效方向：`反多/反空`（下注原信号）、`影子 · 不开新仓`；每行带 `data-effective-direction`；
  - 点击芯片保存配置后**立即 `loadAll({tick:true})`** 触发一次重算+tick，表格即时变化，不等 60s。
- 修复后“反向”会真实反转 shadow/主轨入场；“影子”会停止新开仓（不是只改个标签）。

## 3. 认知盲区一直 4/5：训练决策从未写入记忆

**根因**：`captureTick(snapshot)` 只用 `snapshot.session`（live 主轨）；live 停止后 `active=false` → 直接 `captured:0`。paper shadow 的决策/成交用的是独立日志，不会进入 memory DB。内存库自 12-21 起没有新决策，认知盲区当然永远同一批 4/5；覆盖率/经验也不会变。

**修复**
- 新增 `captureTrainingTick(snapshot, shadowSession)`：以 shadow runId / `environment=paper` 写入采样 `market.snapshot`，并为每个 active 做多/做空候选写入 `decision`（含 regime、conviction、方向、证据、track=paper-shadow）。
- engine 在 dual shadow running 时每 tick 调用；采样沿用 `shouldCaptureSnapshot`（首 tick/状态变化/周期）。
- 结果：认知盲区按真实训练决策累计，4/5 会变 5/5 并离开盲区列表，新的 1/5 场景进入；覆盖率/经验随训练推进。

## 4. 轨迹页签：策略轨迹很少新增

**根因**：顶层“轨迹”是**策略轨迹**（权重/止损止盈/计划快照），只在经典晋级/回滚/手动保存时记录；1.0.109 的在线自适应改权重/趋势止损止盈并没有调用 `saveTrace`，所以权重在变、轨迹不动。

**修复**
- 在线自适应真实发生权重/tuning 变化时自动 `saveTrace`（engine 自动学习 + 手动 learn-now 两处），source=`adaptive`，原因写明处理笔数/权重/tuning；
- “轨迹”页新增**保存当前轨迹**按钮（POST `world/strategy/trace`），并明确说明：在线自适应/经典晋级/自动回滚/手动保存时记录，普通 tick 不入轨迹。保存后立即刷新列表。

## 5. 测试
- 新增 `tests/transform-archive-memory-114.test.mjs` 4 项：
  - transform：reverse 翻转并镜像止损止盈、shadow 置空、normal 不变；
  - archive：stale running 行收尾为 stopped/superseded、active running 保留、文件/index 同步；
  - memory：captureTrainingTick 写入 shadow decisions 且 environment=paper；预置 4 条 ETHUSDT|trendUp 后训练 tick 令其 5/5 离开 unknown、SOLUSDT 1/5 进入；
  - UI/API wiring。
- 全量 JS：**791 tests / 790 pass / 1 skipped / 0 fail**。

## 6. 发布后实测（1.0.114 已安装运行）
- **历史库**（16 条会话）：最新 `12/24 20:22 运行中`（当前 shadow 训练，权益/盈亏随 tick 更新）；`12/21 22:22`、`12/19 00:29`、`12/18 20:05` 等原 running 旧行显示 **已停止 / 已被新会话取代（历史记录自动收尾）**；`12/21 22:57` 实盘手动停止行保持已停止。不再有“几天前还在运行”的假状态。
- **盘面策略**（当前 normal/正向，chips 已改为 正向/反向/影子）：正向 `有效执行 做多 75 / 做空 10 / 观望 87`（原始相同）；切反向 `做多 10 / 做空 75 / 观望 87`；切影子 `做多 0 / 做空 0 / 观望 172`，每行显示 `反多/反空` 或 `影子·不开新仓`；点击即触发 `loadAll({tick:true})`，不再等 60s。反向/影子的最终入场变换已由 engine 单元测试覆盖。
- **认知盲区 / 记忆**：live 停止下 shadow tick 写入 83 条 training decisions（runId=当前 shadow，environment=paper）；memory DB mtime 更新；当前 `已定义 398 · 有决策 346 · 达到最小样本 257 · 未触及 52`，盲区列表按最近决策时间排序，实测出现 `XAUUSDT trendUp 2/5 @20:48`、`XAGUSDT 2/5`、`LABUSDT 4/5`、`ALGOUSDT 1/5` 等混合进度，不再清一色 4/5；4/5 上下文在收到训练决策后达到 5/5 并离开列表（单测验证）。
- **轨迹**：轨迹页新增可点击“保存当前轨迹”，实测点击后从 `显示 4 / 共 4 条` → `显示 5 / 共 5 条`，最新一条为手动保存的权重/止损止盈/计划；在线自适应权重/tuning 真实变化时自动 `saveTrace`（source=adaptive）。普通 tick 不写策略轨迹，页面已注明。
- 最终状态：`trading.mode=live + parallelPaper`，实盘会话 `stopped(manual)`、真实约 4.37U flat；训练盘 paper shadow 运行中（当前 3 笔训练持仓），live loop/ONE worker 运行；实盘未下单。
