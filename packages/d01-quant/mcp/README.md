# D-01 Quant — MCP server

一个 stdio MCP 服务器，把本地量化引擎的**读面 + Agent 控制面**暴露给外部 AI agent（Claude Code、DeepSeek Harness 等），遵循规格书 14.7 的 MCP 工具契约。

**安全边界**：任何工具都不会启动/停止会话、不会下单、不会改账户/交易状态。允许的写操作只有三类，且都受限：

- `d01_append_research_note` — 追加本地研究笔记，不碰仓位/配置/网络；
- `d01_request_control` / `d01_renew_control` / `d01_release_control` — 接管权的请求/续期/释放，**接管必须人类批准**，且环境仅 paper|replay；
- `d01_submit_brain_report` / `d01_submit_decision` — 提交报告/决策提案，本地校验 + 确定性风险门，**live 环境被拒绝，模型自报信心不换风险额度**。

它和网页面板读的是同一份本地状态（`~/.dsh/d01-quant/state`）。控制面租约持久化在 `~/.dsh/d01-quant/state/runtime.db`（SQLite WAL）。

## 启动

```bash
node packages/d01-quant/mcp/server.js
```

- 状态目录默认 `~/.dsh/d01-quant/state`；可用环境变量 `D01_STATE_DIR` 覆盖，指向与网页面板相同的目录。
- 协议：MCP over stdio，JSON-RPC 2.0，每行一条消息。实现 `initialize` / `notifications/initialized` / `tools/list` / `tools/call`。
- **Node ≥ 22.5**（控制面工具依赖 `node:sqlite`；读面工具在更低版本仍可用，控制面工具会报错）。

## 工具（27 个）

| 工具 | 说明 |
| --- | --- |
| `d01_get_capabilities` | 能力与权益契约（社区版） |
| `d01_get_status` | 会话 / 单写者锁 / 交易场所 / 归档统计 / 配置 |
| `d01_get_snapshot` | 最近一次盘面快照（缓存，不触发网络） |
| `d01_get_history` | 历史会话归档列表 |
| `d01_get_brain_report` | 盘面大脑最近判断记录 |
| `d01_list_strategies` | 内置策略目录 + 用户本地策略 |
| `d01_get_portfolio_summary` | 纸面账户汇总 |
| `d01_get_risk_budget` | 本地风险护栏（负/正收益动作、回撤速度阈值、策略禁用与变换） |
| `d01_build_context` | 为 LLM 组装盘面上下文文本 |
| `d01_list_events` | 本地事件日志 |
| `d01_get_signal_transform` | 信号 normal/reverse/shadow 变换（纯计算） |
| `d01_estimate_trading_cost` | 定点费用分解与净盈亏（纯计算） |
| `d01_run_backtest` | 给定 K 线跑向前推进回测（纯计算，支持 transformMode） |
| `d01_run_parameter_sweep` | 扫描 threshold 候选值，返回逐值统计表（纯计算，≤32） |
| `d01_run_paper` | 用真实纸面账簿回放 K 线（多持仓/真实手续费/移动止损，纯内存） |
| `d01_append_research_note` | 追加一条本地研究笔记 |
| `d01_get_control` | 查询当前控制权状态（native/待批准/活跃/暂停） |
| `d01_request_control` | 请求接管（生成待批准租约，需人类批准） |
| `d01_renew_control` | 续期活跃租约（心跳） |
| `d01_release_control` | 释放接管权，回到人类控制（进入 paused） |
| `d01_submit_brain_report` | 提交盘面大脑报告（本地持久化） |
| `d01_submit_decision` | 提交决策提案（仅 paper|replay，经风险门） |
| `d01_get_decision` | 按 proposal_id 查询一条已提交决策提案 |
| `d01_get_task` | 查询任务队列中的一个任务（含状态与结果） |
| `d01_claim_task` | 原子认领一个 pending 任务（记录认领人） |
| `d01_get_job` | 查询一个后台作业的状态与结果 |
| `d01_cancel_job` | 取消一个未完成的后台作业 |

## 接入 DSH

DSH 用配置-only bundle 连接已存在的 MCP server：插入 `@deepseek-ai/dsh-mcp-client`，`transport: stdio`，`command: node`，`args: ["<绝对路径>/packages/d01-quant/mcp/server.js"]`，`serverName: d01-quant`。连接成功后工具暴露为 `mcp__d01-quant__<tool>`。

## 测试

```bash
npm test            # 全套，含 tests/mcp.test.mjs（工具 + JSON-RPC framing + 控制面）
```
