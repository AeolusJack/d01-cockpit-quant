# D-01 Cockpit · 量化 — Spec Gaps（规格差距）

对应规格书第 26.1 章（遗留缺陷）与第 27 章（SDLC）之外，标注「已实现 vs P1 vs 不可行/暂缓」的差距。
诚实原则：P0 免费社区首发已完成核心项；P1 商业/专业研究为下一阶段；部分 P0 项因免费插件边界暂缓。

## 已实现（P0 核心）

- STOP-FIX：停止修复（runId 世代 + 原子单写 + 幂等 stop + tick 串行化加固）。
- LIBRARY-IO：笔记/策略库独立导入导出（大小上限、符号链接拒绝、条目上限、策略静态校验、原子提交）。
- LEGACY-REGRESSION：`node --test` 回归套件（177 项）。
- DATA-QUALITY：行情源新鲜度诊断 + 每源熔断器（`market-radar/source-state.js`，连续 5 次失败熔断 60s，half-open 探测；接入 `cached()` 与 `/health` 的 `breakers`）。
- ENTITLEMENT-RESERVE：本地权益契约 `/api/capabilities`。
- RECOVERY：runtime 单写者锁（O_EXCL + PID 存活 + 心跳过期检测，崩溃偷锁；`quant/runtime-lock.js`）。
- MCP-READ / MCP-EXT：MCP stdio server（23 工具：读面 + 纯计算 + 研究笔记 + 控制面 request/get/renew/release + 提交 brain_report/decision + 任务 get/claim + 作业 get/cancel；JSON-RPC 2.0 framing；`mcp/server.js` + `mcp/tools.js`）。
- AGENT-CONTROL：租约状态机 `quant/control.js` + SQLite 持久层 `quant/agent-db.js`（10 表 WAL）+ ControlPlane 编排 `quant/agent-control.js`（控制权生命周期 + snapshot/report/decision 校验 + 审计）。

## P1（未实现，下一阶段）

| 工作包 | 规格 | 差距 |
| --- | --- | --- |
| STRATEGY-TRANSFORM | 21.1 / 21.2 | `transform_mode`(normal/reverse) 已接入引擎；shadow/adaptive 留研究实验室 |
| LIFECYCLE | 21.3 | 已接入引擎：`quant/holding-policy.js` 硬时限强平（`max_hold_ms` 到期 `deadline` 强平）+ 到期前 `deadline-warning` IM 通知（`warn_before_ms` 或默认 10% 窗口，去重）；`notify` 新增 `deadline-warning` 渠道 kind；`config.strategy_runtime.holding_policy` 灵活可选 |
| COST | 21.4 | 纯模块 `quant/cost.js` 已交付并测试（定点 PnL 报告）；`paper.js` 已在每笔平仓记录附加 `costs` 往返费用分解（entry/exit 手续费+滑点+资金费+净PnL），`summarise()` 聚合为 `costs` 报告 |
| ASSET | 21 / 22 | 本地资产库 UI |
| MODEL / PAPER-CORE | 17 / 21 | Provider 契约校验 `quant/providers.js` 已交付并测试；确定性决策摘要 `quant/decision.js` 已接入引擎快照（`decision` 字段）；Brain/Decision/Model 的 LLM 结构化外部接管运行时未接入引擎 |
| AGENT-CONTROL | 14 | 已实现：租约状态机 + SQLite 持久层 + ControlPlane 编排 + 写 MCP 工具（request/get/renew/release/submit）+ **网页面板人工批准/拒绝/重置**（Host `/d01/api/agent*` 端点 + 驾驶舱「智能体」页） |
| RESEARCH-LAB | 22.4 | 数据集 manifest `quant/dataset.js` 已交付并测试（禁 look-ahead / reject 临时 K 线）；正向/反向影子对比（`/d01/api/backtest/compare` + 驾驶舱「研究」页）+ `d01_run_paper` 真实账簿回放（`quant/paper-run.js`，多持仓/真实手续费/移动止损/纯内存）已实现；事件回放（spec 22.4 第二入口）未实现 |
| MCP-EXT | 14.7 | 已实现控制面写工具 + 任务/作业工具 + 真实账簿纸面回放（request/get/renew/release/submit brain_report/submit_decision/get_decision/get_task/claim_task/get_job/cancel_job/run_paper，共 27 工具） |
| COCKPIT-UI | 29 | 双屏驾驶舱 shell 已交付（可拖分屏 60/40 + 驾驶舱/行情/量化/研究/智能体视图 + 头部运行胶囊 + 数据新鲜度 + 实时信号条 + 布局持久化 + 窄屏自适应 + 社区入口 + **侧栏去重仅保留 D-01 Cockpit 单入口**）；K 线逐点标注真实信号（深联动）未实现 |
| COMMUNITY-GROWTH | 28 | 社区入口已实现（`COMMUNITY_LINK` 可配置，默认隐藏）；手动更新沿用 market-radar 面板内自更新 |

## 暂缓（免费插件边界，非缺陷）

- **Agent 接管的完整闭环**：ControlPlane + MCP 请求侧 + 网页面板人工批准/拒绝/重置均已实现；剩余仅「接管后外部大脑/决策的 LLM 结构化实际执行接入引擎」（P1）。
- **事件回放 MCP 工具**：纸面核心执行（`run_paper`）已实现为真实账簿回放；「事件回放」（spec 22.4 第二入口，由调度器创建作业）尚未接入引擎。

## 诚实声明

规格书中 P1C（商业试用/授权）、P1B（Sovereign 离线买断）、P2（自适应/参数实验室/组合风险）均超出本免费社区仓库范围，未实现。
