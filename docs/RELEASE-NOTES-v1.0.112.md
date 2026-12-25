> **已被 1.0.113 取代（运行台去重阶段与信号；训练盘 shadow tick 独立；自动训练候选开仓区）**

# 1.0.112 — 运行台实盘保留；模拟盘只在自动训练；训练能力与实盘通用

> 回应：“你把我运行台的实盘给弄没了。我的意思是实盘和模拟盘分开，实盘保留，训练好的能力是通用的。”

## 1. 上版问题

1.0.111 为了把模拟盘移出运行台，在 `DeskView` 里加了 **paper-only 闸门**：当 `trading.mode=paper` 时运行台整块换成“实盘未启用”，把用户要保留的 **实盘面板（实盘会话/账户/运行控制）也一起藏掉了**。这不对：要分开的是 **模拟盘数据/入口**，不是把实盘删掉。

## 2. 修复

### 2.1 运行台永久保留实盘
- **删除 paper-only 闸门**：运行台始终渲染实盘侧内容（live 会话卡、运行控制、实盘账户/持仓、实盘信号/执行/风控）。
- 实盘会话 **停止时也保留展示**：实盘卡显示“实盘会话 / 已停止”，运行台仍有“启动量化”等实盘控制，绝不回退显示 paper。
- 运行台不出现 paper 权益、paper 账本、paper runId、paper 持仓/交易、paper 启停/切换/`target=both`。
- 修复运行状态判断：`active` 只代表会话对象存在（停止的实盘仍 active:true），现在用 `running` / `session.status` 判断，停止的实盘卡不会误显示“运行中”。

### 2.2 模拟盘只在自动训练
- 自动训练页保留：训练资金、**训练盘会话（自动训练专属）**、训练持仓、训练成交、经典策略自适应。
- dual 时训练盘用 paper shadow（paper-parallel 账本）；训练盘会话卡/持仓/成交都只在自动训练出现。

### 2.3 实盘与训练盘状态恢复（本次操作，已备份）
当前配置被切到了 `mode=paper`，且 paper 主账本里装的是训练盘。为恢复“实盘保留 + 训练继续”：
- 把当前 paper 训练账本（500U 基准、6 个训练持仓、498.16U）**整体迁到 paper shadow**：`paper-parallel.json`、`session-paper.json`（running）、`execution-paper.json`；训练继续跑。
- 实盘主账本复位为 **真实钱包 4.37U、flat、基线 4.37U**；`session.json` 置为 **stopped(manual)**；不启动实盘、不借训练仓。
- 配置恢复 `trading.mode=live`、`liveEnabled=true`、`parallelPaper=true`（dual）；**不自动启动 live**；`minLiveEquityUsd=5` 继续生效（4.37U 低于闸门，即使手动启动实盘也不会新开真单）。
- 备份：`state/pre-dual-restore-112/`（迁移前文件）。迁移前 paper 训练账本/训练持仓已完整保留在 shadow。

### 2.4 训练好的能力通用
- 自动训练页明确提示：训练学到的 **权重 / 止损止盈 / 亏损保护与实盘共用同一套 config**。
- 在线自适应写入共享 `config.strategies.weights`（trend 1.0127、breakout 0.7864、reversion 1.0717、shock 1.0886 等）与 `trendAlign` 止损/止盈参数；失败记忆 32 条、亏损保护 5 标的+1 方向继续对实盘生效。这些是全局参数，不是训练盘私有。

## 3. 验证

- 全量 JS：**782 tests / 781 pass / 1 skipped / 0 fail**。
- 渲染测试更新：
  - 运行台（含“实盘已停止”场景）只渲染 live scope/live track；实盘卡停止状态真实为 false；不回退 paper；有“启动量化”；
  - 自动训练只渲染 paper scope/paper track；标题“训练盘会话（自动训练专属）”；无实盘 track；
  - 运行台无 `target=both`、无 paper venue 切换、无 AutotrainBadge。
- 实机：运行台显示 **实盘会话（已停止）+ 实盘账户/持仓（真实 OKX 4.37U flat）+ 启动量化**；自动训练显示 **训练盘 500U/498.16U、6 笔训练持仓、paper shadow 运行中**；无 paper 数据在运行台。live loop/ONE worker 运行（预测/训练），实盘会话 stopped(manual)，没有真实下单。
