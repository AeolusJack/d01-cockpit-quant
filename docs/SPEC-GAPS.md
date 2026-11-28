# D-01 Cockpit · 量化 — Spec Gaps（规格差距）

对应规格书第 26.1 章（遗留缺陷）与第 27 章（SDLC）之外，标注「已实现 vs P1 vs 不可行/暂缓」的差距。
诚实原则：P0 免费社区首发已完成核心项；P1 商业/专业研究为下一阶段；部分 P0 项因免费插件边界暂缓。

## 已实现（P0 核心）

- STOP-FIX：停止修复（runId 世代 + 原子单写 + 幂等 stop + tick 串行化加固）。
- LIBRARY-IO：笔记/策略库独立导入导出（大小上限、符号链接拒绝、条目上限、策略静态校验、原子提交）。
- LEGACY-REGRESSION：`node --test` 回归套件（16 项）。
- DATA-QUALITY：行情源新鲜度诊断。
- ENTITLEMENT-RESERVE：本地权益契约 `/api/capabilities`。

## P1（未实现，下一阶段）

| 工作包 | 规格 | 差距 |
| --- | --- | --- |
| STRATEGY-TRANSFORM | 21.1 / 21.2 | `transform_mode`(normal/reverse) 已接入引擎；shadow/adaptive 留研究实验室 |
| LIFECYCLE | 21.3 | 纯模块 `quant/lifecycle.js` 已交付并测试；未接入引擎 |
| COST | 21.4 | 纯模块 `quant/cost.js` 已交付并测试（定点 PnL 报告）；未接入引擎 |
| ASSET | 21 / 22 | 本地资产库 UI |
| MODEL / PAPER-CORE | 17 / 21 | Provider 契约（Brain/Decision/Model）与纸面核心 |
| AGENT-CONTROL | 14 | Agent 接管（租约状态机 / MCP tools / ControlPlane） |
| RESEARCH-LAB | 22.4 | 回测/回放/影子对比 + 数据集 manifest |
| MCP-READ / MCP-EXT | 14.7 | 23 + 12 只读/扩展 MCP 工具 |
| COCKPIT-UI | 29 | 原生驾驶舱单/双屏 |
| COMMUNITY-GROWTH | 28 | 社区入口 / 手动更新 / compatibility-matrix.json |

## 暂缓（免费插件边界，非缺陷）

- **Runtime 单写者进程锁**（15.1 / 16.1）：需要 `proper-lockfile` 或 OS 级文件锁，跨平台行为差异大，风险高于收益；当前以「单实例 + 原子写 + 串行 tick」缓解，未引入新依赖。
- **SQLite runtime.db / MCP bridge**：免费组合包内建 MCP server 超出 DSH web 插件边界，列为 P1。
- **compatibility-matrix.json**：规格 28.4 要求；依赖发布流水线签名，未在代码内落地。

## 诚实声明

规格书中 P1C（商业试用/授权）、P1B（Sovereign 离线买断）、P2（自适应/参数实验室/组合风险）均超出本免费社区仓库范围，未实现。
