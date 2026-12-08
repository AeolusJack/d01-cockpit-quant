# D-01 Cockpit · 量化 — Progress / 工作包进度

对应规格书（`D01_Cockpit_量化_统一实施规格书_v6.0_FINAL.md`）第 19.2 章工作包图与第 27 章 SDLC 门禁。
状态定义：`done` 已实现并提交 · `partial` 部分实现 · `gap` 未实现（见 SPEC-GAPS.md）。

| 工作包 | 规格章节 | 状态 | 说明 |
| --- | --- | --- | --- |
| BASE-01 / 02 / 03 | 13 | done | 上游 `AeolusJack/d01-suite` 组合包已按原样引入（三行插件 + shared client bundle） |
| BASE-LEGACY | 10.0 / 13 | done | 见 `baseline-audit.md` |
| STOP-FIX | 26.2 | done | 见 `legacy-defects.csv` STOP-001；commit `b8055d9` |
| LIBRARY-IO | 26.3 / 26.4 / 26.5 | done | 笔记/策略导入导出加固；commit `b8055d9` |
| LEGACY-REGRESSION | 26.6 / 27 | done | `node --test` 套件；commit `2103c7c` |
| DATA-QUALITY | 15.3 / 24.1 | done | 行情源新鲜度诊断（fresh/stale/unavailable）；commit `064c014` |
| ENTITLEMENT-RESERVE | 24.1 / 28.2 | done | 本地权益契约 `/api/capabilities`；commit `064c014` |
| RECOVERY | 16.3 / 16.4 | done | runtime 单写者锁（O_EXCL + PID 存活 + 心跳过期检测，崩溃偷锁）；`quant/runtime-lock.js` |
| HOST-DIST | 28.4 / 28.5 | done | 组合包可安装可自更新；`compatibility-matrix.json` 已补 |
| UPDATE-NATIVE | 28.3 | done | market-radar 面板内自更新（Git commit 固定 + 分支兜底） |
| STRATEGY-TRANSFORM | 21.1 / 21.2 | done | `transform_mode`（normal/reverse）已接入引擎；`backtest` 支持 `transformMode` 反向回放；影子对比入口在驾驶舱「研究」页 |
| LIFECYCLE | 21.3 | done | 纯模块 `quant/lifecycle.js` + 接入引擎的 `quant/holding-policy.js`（硬时限强平 + 到期前 `deadline-warning` IM 通知，可人工提前干预）；commit `d1b844e` |
| COST | 21.4 | partial | 纯模块 `quant/cost.js` + 测试（定点 PnL 报告）；`paper.js` 每笔平仓记录附加 `costs` 往返费用分解，`summarise()` 聚合成本报告 |
| MCP-READ / MCP-EXT | 14.7 | done | MCP stdio server（27 工具：读面（含风险护栏）+ 纯计算（回测/反向回放/参数扫描/真实账簿纸面回放/信号变换/成本估算）+ 研究笔记 + 控制面 + 提交/读取决策 + 任务/作业）；`mcp/server.js` + `mcp/tools.js` |
| AGENT-CONTROL | 14.5 / 14.11 | done | 租约状态机 `quant/control.js` + SQLite 持久层 `quant/agent-db.js`（10 表 WAL）+ ControlPlane 编排 `quant/agent-control.js`（request/approve/renew/release/expire/reset + snapshot/report/decision/task/job + 审计）+ 网页面板人工批准（Host `/d01/api/agent*` + 驾驶舱「智能体」页） |
| MODEL / PAPER-CORE | 14.3 / 14.6 | partial | Provider 契约校验 `quant/providers.js` + 测试（MarketSnapshot/BrainReport/DecisionProposal + 确定性 RiskGate 禁 live）；确定性决策摘要 `quant/decision.js` 已接入引擎快照（paper 环境 + 风险组 + 盘面大脑立场 + 顶部信号）；外部 Brain/Decision Provider 的 LLM 结构化接管未接入引擎 |
| RESEARCH-LAB | 22.4 / 25.1 | partial | 数据集 manifest `quant/dataset.js` + 测试（revision 派生、禁 look-ahead、reject 临时 K 线）；`/d01/api/backtest/compare` 正向/反向影子对比 + 驾驶舱「研究」页；`d01_run_paper` 真实账簿回放 `quant/paper-run.js`（多持仓/真实手续费/移动止损，纯内存）；事件回放（spec 22.4 第二入口）未实现 |
| COCKPIT-UI | 29 | done | 双屏驾驶舱 shell（可拖分屏 60/40 + 驾驶舱/行情/量化/研究/智能体视图切换 + 头部运行胶囊 + 数据新鲜度 + 实时信号条 + 布局持久化 + 窄屏自适应 + 社区入口）+ 侧栏去重（仅保留 D-01 Cockpit 单入口）；`packages/cockpit/client.js`；commit `d714eeb`/`d1b844e` |
| COMMUNITY-GROWTH | 28 | partial | 社区入口已实现（`COMMUNITY_LINK` 可配置，默认隐藏）；手动更新入口沿用 market-radar 面板内自更新（`update.js`） |
| ASSET | 21 / 22 | partial | P1 工作包，见 SPEC-GAPS.md（笔记/策略/历史已有基础视图，深视图与资产库 UI 未实现） |

## 提交历史（本仓自基线起）

| commit | 内容 |
| --- | --- |
| `b8055d9` | fix(quant): make stop reliable and harden import/export（stop 幂等 + runId + 导入导出加固 + CSV 公式注入防护） |
| `2103c7c` | test(quant): add regression suite for stop/import-export/config guards |
| `064c014` | feat(health): add local capability contract and source-quality diagnostics |
| `60869fb` | docs: add P0 baseline audit, defect register, traceability and runbook |
| `4e3c697` | feat(quant): add signal transform foundation (reverse/shadow) |
| `d90f529` | feat(quant): add position lifecycle state machine foundation |
| `35d20f9` | feat(quant): add cost engine foundation (fixed-point PnL report) |
| `a3cb710` | docs: track P1 foundation modules (transform/lifecycle/cost) |
| `f320b56` | docs: add compatibility-matrix.json (spec 28.4) |
| `8e1bc92` | feat(quant): wire strategy transform into the engine (normal/reverse) |
| `eb447c3` | docs: mark strategy transform wired |
| `f936a90` | feat(quant): add runtime single-writer lock with crash recovery |
| `4e1f23e` | feat(quant): add read-only MCP stdio server (9 tools) |
| `bf342ed` | feat(quant): add agent control lease state machine (spec 14.5) |
| `2287ff8` | feat(quant): add research-lab dataset manifest + provider contracts |
| `10757b2` | feat(mcp): add signal-transform and cost-estimate compute tools |
| `f07c1be` | docs(mcp): add read-only MCP server usage guide |
| `6cf1caf` | feat(quant): record round-trip cost breakdown on paper trades |
| `ec97ff4` | feat(market-radar): add per-source circuit breaker (spec 15.4/15.5) |
| `65ea993` | feat(mcp): add research backtest and note-append tools |
| `ed86f89` | feat(cockpit): add dual-screen cockpit shell composing markets + quant (spec 29) |
| `ad7e162` | docs: mark cockpit shell delivered (COCKPIT-UI done) |
| `a1dbad0` | feat(cockpit): persist layout, adaptive narrow layout, community entry |
| `d714eeb` | feat(cockpit): surface live quant signals alongside the market board |
| `43e91ef` | feat(quant): add agent SQLite persistence layer (spec 14.11) |
| `c0d719a` | feat(quant): add agent ControlPlane orchestrator (spec 14/17) |
| `d002ee4` | feat(mcp): add control-plane + submit tools (19 tools total) |
| `ff8eb57` | docs: mark MCP control-plane + agent control delivered |
| `315f54f` | feat(mcp): add task/job tools (claim/get/cancel, 23 tools total) |
| `b410336` | feat(agent): add web approval endpoints + cockpit agent view |
| `5a51d1b` | feat(mcp): add d01_get_decision + fix proposal_id persistence |
| `bfd9b93` | feat(research): add shadow comparison (normal vs reverse backtest) + cockpit research view |
| `55ea52f` | feat(mcp): add parameter sweep tool (25 tools total) |
| `c53cbe9` | feat(mcp): add risk-budget tool (26 tools total) |
| `fd45e4b` | docs+release: v2.0.0 — rewrite README/README.en/CHANGELOG with selling points |
| `d1b844e` | feat(quant): wire holding policy + decision summary + run_paper replay（27 tools；侧栏去重 + 快照 500 修复） |

## 测试

`npm test`（`node --test "tests/*.test.mjs"`）覆盖：session 停止状态机、config 密钥掩码、导入导出（公式注入/符号链接/条目上限/策略静态校验）、策略变换、持仓生命周期、成本引擎、runtime 单写者锁、MCP 工具（读面 + 回测执行/反向回放/参数扫描 + 真实账簿纸面回放 + 风险护栏 + 研究笔记 + 控制面 + 提交/读取决策 + 任务认领 + 作业取消）+ JSON-RPC framing、Agent 接管租约状态机、SQLite 持久层、ControlPlane 编排、数据集 manifest、Provider 契约与 RiskGate、paper 往返费用分解、行情源熔断器、持仓策略（到期强平 + 到期前预警）、决策摘要、真实账簿回放。当前 177 项全绿。

## 2026-12-08 本机纸面验收

从 `c8a6f4f` 的 264 项测试开始。Node 24.22.3 下最终运行 `npm run check`、`npm test`（273 项通过，0 跳过）和 `node apps/desktop/build.mjs`。桌面测试使用临时 HOME、独立 D01_STATE_DIR 和空凭据，启动前核对 mode=paper、liveEnabled=false、okx.simulated=true。

- 最终 runtime 的 localhost Host 用 1,000 U 手动本金启动，实际拉到 BTCUSDT、ETHUSDT 的 Binance 永续行情，完成 tick 后停止。此次实时信号没有开仓，交易所订单计数为 0。`/session` 返回 stopped 和权益 1,000 U。Electron 加载了两行行情。[运行台截图](images/paper-runtime-verification.png)
- 同批 BTC 小时线有 299 根已收盘，预热 120 根，实际回放 179 根，纸面平仓 7 笔，模型手续费与滑点合计 1.51 U。回放没有历史资金费账单。
- fake venue 覆盖丢失回执、部分开平仓、重复回放、成交明细与累计数量不符，以及撤销、拒绝、过期后的释放。恢复以本地 clientOrderId 查询，按成交 ID、价格和数量核对；有成交的报告须能取得完整明细。旧待定订单缺少原持仓模板或环境标识时继续阻止新开仓。当前每次查询最多读取 OKX 100 条或 Binance 1,000 条成交，超出回执覆盖范围时保持待核对。
- 中短期使用风险偏好和宽度，长期使用 126 根日线方向、长期政策剧本与估值覆盖。验收约定用 SPX 未来 60 天和 270 天的观察值评分，中性带分别为 ±2% 和 ±5%。同方向的命中率只统计互不重叠窗口，缺少基准观测或样本时显示未知。ETF 净流和清算金额目前缺源。换算资金费和配置滑点属于模型估计。
- 组合按标的所在市场作为默认因子，可由 risk.factors 指定。相关性至少需要 24 个时间对齐的小时收益率，共享止损风险默认最多占权益 4%。这些是预算假设。
- 知识快照通过 `node scripts/knowledge-migrate.mjs snapshot` 显式生成；`node scripts/knowledge-migrate.mjs rollback <generation>` 回滚指定的最新一代。六类记录分别存表，旧写入路径继续工作。隔离数据实际生成第 1、2 代，并从第 2 代回滚至第 1 代。`/d01/api/knowledge/snapshot?category=facts&generation=1` 支持按代分页读取。该迁移是时间点副本，跨 SQLite 与 JSON 源的严格一致快照需在源停止写入时制作。
