> **已被 1.0.114 取代（历史库收尾+双轨归档；盘面策略真实反向/影子；训练决策入记忆；自适应轨迹）**

# 1.0.113 — 运行台不再重复“阶段与信号”；自动训练显示候选；修复实盘停止时训练盘完全不 tick

> 回应：① 运行台出现两个“阶段与信号”；② 自动训练提示“正在等趋势；候选出现做多/做空才会开仓”，但没有候选展示区，等很久也不开仓。

## 1. 两个“阶段与信号”

**根因**：`DeskView` 在实盘模式下，网格里已渲染 `SignalTable`；当实盘被人工停止后 `state.review` 仍有值，下一行 `state.review ? h(SignalTable) : null` 又渲染了一遍，于是实盘复盘存在时出现两个“阶段与信号”。

**修复**：第二处条件改为 `!state.venue?.live && state.review`（仅 paper-only 的网格放 ReviewCard 时才需要补 SignalTable）。实盘无论是否有历史复盘，只渲染一个“阶段与信号”。新增渲染测试：live + review → 恰好 1 个。

## 2. 自动训练“等趋势”但无候选、长期不开仓

### 2.1 真正根因：实盘停止时 paper shadow 根本不 tick
`index.js` 后台 60s 循环原本：
```js
if (getSession().status !== 'running') return   // 只看 live
await quantSnapshot({ tick: true })             // 训练盘 shadow tick 在里面
```
而 1.0.112 的状态是 **live=stopped(manual) + dual 开启 + paper shadow 训练中**。结果：循环每次都提前 return，`runPaperShadowTick` 从未执行；`paper-parallel` / `execution-paper` / `last-snapshot` 停留在旧时间（实测旧快照为 12-21 22:57，2 天未更新）。因此：
- 没有新候选评估、没有开仓，也没有训练成交/journal；
- 页面只能一直显示“正在等趋势”；
- 候选数量其实是 0 条新数据，不是“没展示”。

**修复**：
- 循环条件改为：`liveRunning || (dualEnabled(loadConfig()) && getSession('paper').status === 'running')`。**live 停止时，只要 paper shadow 训练会话在跑，也每 60s tick 一次**（buildSnapshot 的 shadow 分支只写 paper 账本/会话，绝不动 live 账本/交易/venue）。
- `/autotrain/start` / `/session/start` 成功后 **0.7s 立即 kick 一次 shadow tick**，不用等 60s。
- snapshot 增加 `shadowTick.lastAt`；`/autotrain/status` 增加 `lastShadowTickAt`、`lastSnapshotAt`，UI 可看到“上次训练盘 tick”。
- 自动训练页打开时自行轮询只读 `snapshot?tick=0`（live 停止时父级 5s 轮询会空闲）；候选/训练盘会话卡随 tick 刷新。
- 训练页原“正在等趋势；候选出现做多/做空才会开仓”改为按实际候选数量提示（有候选：做多 X/做空 Y；无候选：全部观望/低于阈值，不会开仓）。

### 2.2 自动训练新增“候选开仓（训练盘）”区
以训练盘/实盘共用的同一份 `snapshot.instruments` 为准，展示：
- 摘要：已评估 N 个标的、做多 X / 做空 Y / 观望 Z、上次训练盘 tick 时间、盘面快照时间；
- 有候选：按 conviction 从高到低显示 标的 / 方向 / 阶段 / conviction / 趋势对齐与经典净分 / 信号来源说明（最多 24 条，标明总数）；
- 无候选：明确“当前没有做多/做空候选，不会开仓”，列出最接近阈值的观望标的与 conviction（≥0.18），以及 tick 时间；若尚未收到快照则提示模型/推理 loop 未产出；
- 说明“候选≠成交”：还需通过核心/playbook/亏损保护/最大持仓/热度/最小手数等闸门，避免把候选当成已成交。

## 3. 测试

- 新增 `tests/shadow-loop-candidates-113.test.mjs`：循环判定 `liveRunning || shadowRunning` 且位于 tick 之前；shadow tick 时间/立即 kick；候选区/无候选区/轮询/去重条件源码断言。
- `quant-ui-render.test.mjs` 新增：
  - 实盘 + review → 只渲染一个“阶段与信号”；
  - 自动训练有 1 多 1 空 1 观望时显示候选区（做多 1/做空 1/观望 1、AAVE/USDT、AAPL/USDT、tick 时间）；
  - 全观望时显示无候选原因、最接近阈值（NEAR/USDT）与 tick 时间。
- 全量 JS：**787 tests / 786 pass / 1 skipped / 0 fail**。

## 4. 发布时状态
- 当前配置 live + dual；实盘会话仍 `stopped(manual)`，真实 OKX ~4.37U flat、未下真单；训练盘 paper shadow 500U 基准运行中；发布后实测 shadow tick 恢复、候选区显示、运行台只有一个“阶段与信号”。
- 实盘保留在运行台；模拟盘只在自动训练；训练学到的权重/止损止盈/亏损保护继续与实盘共用 config。
