> **已被 1.0.112 取代（运行台恢复并保留实盘；模拟盘只在自动训练；恢复 dual 状态）**

# 1.0.111 — 模拟盘真正移出运行台，只保留在自动训练页签

> 1.0.110 修了后端训练/实盘隔离与自定义资金，但前端仍把 **paper shadow 双轨卡片**留在运行台：`DualSessionsCard` 一次渲染 paper+live 两轨，运行台还有“同时开启模拟盘（target=both）”、paper/live 切换、训练徽标。本版把模拟盘的所有 UI 与入口从运行台移走，只留在自动训练。

## 1. 改动

### 1.1 运行台 = 实盘专属
- `DualSessionsCard` 改成 **单轨、显式 scope**：
  - 运行台只渲染 `scope="live"` → **只显示实盘会话卡**（equity/PnL/elapsed/trades/opens/positions/runId；不读取 paper 数据）。
  - 自动训练只渲染 `scope="training"` → **paper shadow 训练盘会话卡**（paper-parallel 账本、训练 runId、权益/盈亏/笔数/持仓）。
- 从运行台 **移除**：
  - paper shadow 卡片与“paper + live 双轨”状态/文案；
  - `同时开启模拟盘（target=both）` 按钮（`data-start-both` 整块）；
  - 运行台运行中/空闲状态的 **paper / live 切换 chips**（`switchVenue` 入口）；
  - 运行台顶部 **AutotrainBadge**（训练徽标只属于自动训练）。
- 运行台文案明确“运行台只做实盘 live；模拟盘/训练盘请到「自动训练」”。卡片底部只保留一句指引，不再出现任何 paper 权益/账本/runId/持仓/交易。

### 1.2 自动训练 = 模拟盘/训练盘专属
- 在自动训练页顶部（AutotrainCard 之后）渲染 **训练盘会话（paper shadow · 自动训练专属）**：这是原运行台那张 paper track 的迁移版，数据来自 `snapshot.sessions.paper`（paper-parallel 账本）。
- 自动训练页现在集中：
  - 训练资金（保持当前/自定义 U/以实盘资金重置训练盘，仅写训练盘）；
  - 训练盘会话卡；
  - 训练状态/进度/风险；
  - 训练持仓（paper shadow 的 `train.openPositions`）；
  - 训练成交明细（journal）；
  - 经典策略自进化（在线自适应/反事实调参在“自进化”页，可从训练页跳转）。
- 文案去掉“与运行台并排区块/同一批影子仓/运行台双轨”等旧说法：明确 **模拟盘只在本页，运行台只显示实盘主会话/实盘账户**。

### 1.3 行为不变
- 自动训练启停/自定义资金仍只操作训练 account（paper shadow / paper-only），不触碰 live 会话/账户；`/autotrain/*` 后端隔离沿用 1.0.110。
- 运行台只负责实盘：`RunCard/AccountCard/ExecutionTable` 等继续使用 live 主轨；模拟盘不再在运行台出现或可被误启动。


### 1.4 paper-only 模式（当前 config.trading.mode=paper）也一样
- 运行台不再用 paper 主账本渲染 RunCard/AccountCard/SignalTable/ExecutionTable/风险面板；改为显示 **“实盘未启用 · 当前 paper-only 模拟模式”** 的明确闸门 + “前往自动训练 →” 按钮，不显示/不启动任何模拟盘数据。
- 自动训练使用 paper 主账本（训练资金/会话/持仓/成交），会话卡标题“训练盘会话（自动训练专属）”、标签“模拟盘（paper 训练盘）”；dual 时则是“模拟盘（paper shadow 训练盘）”。
- 因此无论 live+parallel 还是 paper-only，**模拟盘都只在自动训练页签出现**；运行台不会出现模拟盘的权益/账本/runId/持仓/交易/启动按钮。

## 2. 测试与验证

- 更新 `quant-ui-render.test.mjs`：新渲染断言“运行台只渲染 live scope/live track、无 paper 数据、无 target=both/paper venue 切换；切到自动训练只渲染 paper scope/paper track、含 paper-parallel/100,050/paper-1；无 sessions 时仅等待态不伪造”；保留运行台 live 停止/启动/刷新与 5s 轮询测试。
- 更新 `autotrain-progress-ia.test.mjs`：运行台 `DualSessionsCard scope='live'`、无 `AutotrainBadge`/`data-open-training`/`data-start-both`；自动训练 `DualSessionsCard scope='training'`；组件不混两轨。
- 更新 `autotrain-shadow.test.mjs` 文案断言。
- 全量 JS：**782 tests / 781 pass / 1 skipped / 0 fail**。
- 实机验证：运行台不再出现模拟盘会话/权益/交易/切换/双轨按钮；自动训练显示训练模拟盘运行中、500U、paper shadow 会话卡（runId/权益/持仓/成交）与训练持仓/成交；live 仍 stopped(manual)、flat，未启动。

## 3. 资产/状态
- 1.0.111；当前训练盘 500U paper shadow 运行中；live 会话 stopped(manual)、live 账户未动；ONE active r34、worker 运行；自适应权重与失败记忆保持。发布哈希见最终报告。
