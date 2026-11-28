# D-01 Quant — Read-only MCP server

一个 stdio MCP 服务器，把本地量化引擎的**只读**面暴露给外部 AI agent（Claude Code、DeepSeek Harness 等），遵循规格书 14.7 的 MCP 工具契约。

**只读**意味着：任何工具都不会启动/停止会话、不会下单、不会改账户/交易状态。唯一允许的写操作是追加一条本地研究笔记（`d01_append_research_note`）。它和网页面板读的是同一份本地状态（`~/.dsh/d01-quant/state`）。

## 启动

```bash
node packages/d01-quant/mcp/server.js
```

- 状态目录默认 `~/.dsh/d01-quant/state`；可用环境变量 `D01_STATE_DIR` 覆盖，指向与网页面板相同的目录。
- 协议：MCP over stdio，JSON-RPC 2.0，每行一条消息。实现 `initialize` / `notifications/initialized` / `tools/list` / `tools/call`。

## 工具（13 个）

| 工具 | 说明 |
| --- | --- |
| `d01_get_capabilities` | 能力与权益契约（社区版只读） |
| `d01_get_status` | 会话 / 单写者锁 / 交易场所 / 归档统计 / 配置 |
| `d01_get_snapshot` | 最近一次盘面快照（缓存，不触发网络） |
| `d01_get_history` | 历史会话归档列表 |
| `d01_get_brain_report` | 盘面大脑最近判断记录 |
| `d01_list_strategies` | 内置策略目录 + 用户本地策略 |
| `d01_get_portfolio_summary` | 纸面账户汇总 |
| `d01_build_context` | 为 LLM 组装盘面上下文文本 |
| `d01_list_events` | 本地事件日志 |
| `d01_get_signal_transform` | 信号 normal/reverse/shadow 变换（纯计算） |
| `d01_estimate_trading_cost` | 定点费用分解与净盈亏（纯计算） |
| `d01_run_backtest` | 给定 K 线跑向前推进回测（纯计算） |
| `d01_append_research_note` | 追加一条本地研究笔记（唯一写操作） |

## 接入 DSH

DSH 用配置-only bundle 连接已存在的 MCP server：插入 `@deepseek-ai/dsh-mcp-client`，`transport: stdio`，`command: node`，`args: ["<绝对路径>/packages/d01-quant/mcp/server.js"]`，`serverName: d01-quant`。连接成功后工具暴露为 `mcp__d01-quant__<tool>`。

## 测试

```bash
npm test            # 全套，含 tests/mcp.test.mjs（工具 + JSON-RPC framing）
```
