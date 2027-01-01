# 1.0.126 — 训练持仓一直 0 笔：世界分数 < -0.6 的硬闸门误伤了 paper shadow 训练盘

> 用户反馈：刚才启动 Cockpit 后训练持仓一直 0 笔。

## 1. 根因（不是没候选，也不是数据/风控/仓位计算问题）
- 启动后自动训练会话正常：`paper-parallel` 账本 487.96U、run `17e69eeb`、`status=running`、`opens=0/trades=0`；172 个标的中 **171 个行情 live**（仅 INIT 缓存过期），`failures=0`；direction 候选 **70 个**（trendAlign long/short），其中闸门后仍有 **49 个合格候选**（扣除 extreme 33 个、风险规避 9 个、INIT degraded）。
- 但当时世界页/世界画像：`world.score = -0.6834`（偏空；风险偏好 -0.465、流动性 -1.135、宽度 -0.45、资金 -0.177）→ `profile.blockOpen=true`；`strategicScale(worldScore)` 对 `< -0.6` 返回 `{block:true, scale:0.6}`。
- `runPaperShadowTick()` 里 `worldBlock = Boolean(profile?.blockOpen) || strategicScale(worldScore).block` → **`blockAll=true`** → `paper.step` 对每个 updates 都 `continue` → 训练盘永远不成交（`shadowTick.lastAt` 仍在更新，所以看起来 tick 正常、只是持仓 0）。
- 对照复现：同一份 snapshot 用本地 shadow 逻辑、把 worldScore 置空（block=false）→ 立即开出 3 笔（AAOI/ALGO/BZ，各市场 1 笔，符合 `crypto/us/other` 5% 配额=1/市场的设置）；实际 API tick 46.8s 跑完仍是 0 笔且 `sessions.paper.opens=0` → 确认是 worldBlock 硬闸门。
- 设计问题：世界分数 `<-0.6` 时“暂停实盘新开仓”是实盘风险保护，但 **paper shadow 是训练/学习盘**，不该因宏观风险偏好弱而整段停止开仓；否则训练永远学不到风险期的行为，还表现为“启动后训练持仓一直 0”。

## 2. 修复（1.0.126）
- `engine.js runPaperShadowTick`：
  - `worldBlock = Boolean(profile?.blockOpen)` —— 训练盘只在**人工世界覆盖明确 blockOpen**（或 portfolio 风险 block）时停止新开仓；不再继承 `strategicScale(worldScore).block`。
  - `worldScale = Math.min(profile.riskScale, strategicScale(worldScore).scale)` —— 弱宏观仍按 **×0.6 风险折扣**执行（而不是完全停手）；autotrainRisk/portfolio/session/sniper 缩放照常叠加。
  - 保留所有其他闸门：门槛 0.24、风险规避经验（如 BTC/ETH/SOL/BNB 等 9 个）、assetPriority extreme 禁开、亏损保护、单市场配额、敞口/账户风控。
- **实盘路径不改**：实时 worldScore `<-0.6` 仍 `blockAll` 禁止新开实盘仓（`const worldBlock = ... || strategicScale(worldScore).block` 仍只在 live 分支）；训练盘与实盘的风险偏好解耦，是本次修复的核心。
- 诊断增强：`snapshot.shadowTick.diag` 记录 `{at, worldScore, worldScale, worldBlock, manualWorldBlock, worldScoreHardBlock, threshold, directional, eligible, opened, positions}`；以后“训练持仓 0”可直接看是候选不足、世界硬闸门还是其它 block。
- 顺带发现（未改用户配置）：`config.forcedEntry.maxPriceUsd = 0.000001` 使“强制开仓阀”挑不到标的（实盘 forcedEntry 等于被关掉）；它不参与 paper shadow，但若希望实盘在空仓一段时间后强制开 1 笔，应把该值调回正常（如 50）。本次未擅自改用户参数。

## 3. 测试 / 发布
- 新增 `tests/training-world-gate-126.test.mjs` 2 项：
  - `strategicScale(-0.6834)` 仍 `block:true, scale:0.6`（实盘硬拦），训练公式 `min(profile.riskScale, 0.6)=0.6`；shadow 使用 manual-only worldBlock + 新 worldScale；全文件仅保留 live 一处 `|| strategicScale(worldScore).block`；`lastShadowDiag`/snapshot diag 接线；
  - `blockAll = worldBlock || portfolio.block`、`blockOpen` 的 risk-avoid+extreme Set 与 entryThreshold 仍保留，诊断字段记录 eligible/opened。
- 全量 JS：**829 tests / 828 pass / 1 skipped / 0 fail**。

## 4. 实测（1.0.126 已安装运行）

- 启动后强制一次训练 tick（46.4s）：`snapshot.shadowTick.diag` →
  `worldScore=-0.6402`（仍低于 -0.6）、`worldScoreHardBlock=true`（实盘仍禁新开）、`worldScale=0.6`、`worldBlock=false`、`manualWorldBlock=false`、`threshold=0.24`、`directional=71`、`eligible=49`、**`opened=2`、`positions=2`**。
- `/session` paper shadow：`opens=2`、`positionsCount=2`、`running=true`、`equity=486.8204`、`progress.changePct=-0.233%`；`/autotrain/status`：`openPositions=2` → **XAUUSDT 多 0.2269 @3583.9、SUIUSDT 空 1450.85 @0.5599**；`progress.pnl=-1.14`、`trades=0`、`equity=486.82`。
- 即：训练盘已经不再被弱世界分数冻结；在 worldScore -0.64 的弱势行情里按 ×0.6 风险预算正常开了 2 笔（risk-avoid/extreme 仍挡住不可做的标的）；实盘 `<-0.6` 禁新开的设计保持不变。
- 运行节奏：训练 tick 约 46s（172 标的 + 模型/行情）；`lastShadowTickAt` 随之更新，训练持仓/浮盈在自动训练页刷新（页面每 5s 拉 `/autotrain/status` + `/snapshot`）。
