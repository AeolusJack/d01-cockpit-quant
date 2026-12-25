> **已被 1.0.123 取代（两处训练账户数据统一 + 浮盈百分比展示 2 位；122 的优先级/本轮盈亏语义继续生效）**

# 1.0.122 — 重启训练后“本轮盈亏”不再显示上一轮累计 + 开仓优先级/高风险山寨仓位控制

> 用户反馈：自动训练重启后，paper shadow 训练盘仍显示上一轮的本轮盈亏/盈利比例/数据；开仓应优先把握大的（流动性/市值/胜率/风险/主流），高风险山寨应控仓或不开，重点主流币与美股主流/热门合约。

## 1. 重启训练后仍显示上一轮盈亏：根因与修复

- 现场：12-25 15:32 重启训练，新 session `startedAt=15:32:46`、`baselineEquity=543.9812`、新 run `opens=3 / trades=0`、`autotrain journalOffset=13`（本轮 realized 0）、`progress.profitPct=-0.35%` 都正确；
- 但 `/session` 的 `sessions.paper.pnl` 用的是 **`summary.pnl`=账本累计**（equity 545.13 − 账本初始 500 = **+45.13U**），UI 会话卡“本轮盈亏”优先读 `track.pnl` → 显示 **+45.13 / +8.3%**（上一轮），而本轮实际是 **+1.14U / +0.21%**。
- 修复：
  - `dual.js activeTrack`：`pnl = summary.equity − session.baselineEquity`（当前 run），新增 `lifetimePnl = summary.pnl`、`baselineEquity`；`stats`/账本历史仍保留累计。
  - 自动训练会话卡：优先用 `equity − s.baselineEquity` 计算“本轮盈亏/比例”；若有历史累计差，额外标 `历史轮次累计 +45.13U（不计入本轮）`；`trades/opens` 仍是本 run（0/3）。
  - 重启仍保留 `autotrain.journal`（13 笔）用于经典学习，但 `journalOffset=13`，本轮 realized/trades 从 0 起；`history` 保留旧轮次复盘可追溯。
- 修复后（当前重启轮）：本轮盈亏 ≈ **+1.1U（+0.21%）**、本轮 0 笔已平/3 笔开仓；上一轮 +45.13 只作为“历史轮次累计”显示。

## 2. 开仓优先级与仓位权重（新增 asset-priority）

`quant/asset-priority.js`：每个标的综合评分 **0–100**：
- **流动性 32%**：24h 成交额（`universe.json.volume24hUsd`，作为市值/流动性代理，log 归一化）；
- **上市时间 13%**：listedDays/365（越新越谨慎）；
- **波动稳定性 20%**：`1 − ATR%/10`（高波动扣分）；
- **主流 20%**：显式 BTC/ETH/BNB/SOL/XRP/DOGE/ADA/AVAX/LINK/LTC/BCH/SUI/NEAR/APT/ARB/OP/UNI/ATOM/FIL/ETC/XLM/HBAR/TRX/AAVE/TAO + 美股大盘 NVDA/AAPL/MSFT/TSLA/AMZN/GOOGL/META/AMD/AVGO/TSM/COIN/MSTR/PLTR/INTC + SPY/QQQ/XAU/XAG；
- **历史胜率/期望 15%**：`memory_core` 的 winRate/expectancy（样本≥3 才用）；
- **meme 额外惩罚 −35 分**（PEPE/WIF/FLOKI/SHIB/BONK/TRUMP/FARTCOIN/PENGU… 即使成交额高也按高风险）。

**Tier 与仓位预算乘数**（乘到 `sizing.bias`，经典与元始模型共享同一 sizing）：
| tier | 条件 | 仓位乘数 |
|---|---|---|
| core | 显式主流/美股大盘/ETF，或量≥5亿&上市≥180天 | **1.0×** |
| liquid | 量≥5000万&上市≥150天 | 0.8× |
| mid | 量≥1000万&上市≥90天 | 0.5× |
| high | 其他（meme / 低流动性 / 高波动） | **0.22×** |
| extreme | 量<300万 或 上市<45天 或 ATR≥10% 或 低量 meme(<1000万) | **0（禁止新开仓，`blockOpen`）** |

- **排序**：保留原 `evaluateBalance` 的 conviction/市场权重/hedge 分数，再叠加 `priority.score × 0.01`；`updates.sort` 后 `paper.step` 先处理高优先级 → 当 maxPositions/市场配额/现金/敞口受限时，**先开把握大、主流、流动性好的**。
- **live 与 paper shadow 都生效**：两处都 `buildAssetPriority()`；allocation 乘 `sizing.bias`；extreme 加入 `assetBlocks`（live 合并进 `blockOpenForStep`，shadow 合并进 `shadowBlocks`）；仍受原核心闸门/亏损保护/敞口/杠杆/最小名义等约束。
- UI：自动训练“候选开仓”下新增 `data-asset-priority-note`：`开仓优先级（高→低）：BTC 91(core) > NVDA 88(core) > …` + 规则说明；snapshot 带 `assetPriority.top/counts/note`。
- 边界：市值字段当前用 24h 成交额+上市天数代理（universe 无市值字段）；历史胜率只在 memory_core 有样本≥3 时生效；亏损保护/核心风险规避仍可先于优先级阻止开仓。

## 3. 测试 / 发布
- 新增 `tests/restart-priority-122.test.mjs` 3 项：优先级/分档/仓位乘数/extreme 阻止（BTC/NVDA core，PEPE/WIF high/extreme，AKE mid，TINY/NEW/未知 extreme；评分排序；ATR≥10% extreme）；live+shadow 接线（priority 排序、bias 乘数、block sets、snapshot、UI 注释）；重启 PnL（dual `pnl=equity-baseline`、lifetime 分离、UI 优先 runPnl、历史累计单独标）。
- 全量 JS：**819 tests / 818 pass / 1 skipped / 0 fail**。

## 4. 实测（1.0.122 已安装运行）

- **重启本轮盈亏**：15:57–15:59 实机 API：`sessions.paper` → `equity=544.7884`、`baselineEquity=543.981218`、`pnl=+0.8072`（本轮，equity−baseline）、`lifetimePnl=+44.7884`（账本累计，旧 500 → 544.79）、`opens=3 / trades=0`；`autotrain.progress` → `pnl=-1.9 / profitPct=-0.35% / trades=0`（本 run，startEquity 543.98）。上一轮 +45.13 不再显示为“本轮盈亏”，只作为“历史轮次累计”提示；页面“本轮盈亏”按 `equity−baselineEquity` 计算。
- **开仓优先级**：单测实测分数（测试 universe）：`BTC 88 core / NVDA 82 core / AKE 38 mid / PEPE 18 high`；BTC/NVDA 1.0×、AKE 0.5×、PEPE/WIF 0.22×、TINY/NEW/未知 extreme=blockOpen；`buildAssetPriority` 读取 memory_core 历史 + universe 文件耗时约 **5ms**（4 个标的；172 标的同量级）。
- **live + shadow 接线**：两处 `buildAssetPriority` + allocation 乘 `sizing.bias` + priority 排序 + extreme block；snapshot 字段 `assetPriority` 在 live tick 或 shadow tick 后填充（训练 shadow tick 全量 172 标的评估约 3–4 分钟/次，为既有节奏；本次部署后首次 tick 尚在运行，单测/接线已覆盖；下一次 tick 后自动训练候选区出现“开仓优先级（高→低）：…”）。
- 已知边界：`sessions.paper.pnl` 语义从“账本累计”改为“本轮 run”；需要累计请读 `lifetimePnl` / `stats.pnl`（保留）。旧训练 `history` 与 `journalOffset` 保留用于追溯/学习；新 run 的 trades/opens/realized 从 0。市值当前用 24h 成交额+上市天数代理（universe 暂无市值字段）；extreme 只禁止**新开仓**，已有仓位仍按原止损/止盈管理；优先级不能绕过核心审计/风险规避 gate/敞口与杠杆上限。
