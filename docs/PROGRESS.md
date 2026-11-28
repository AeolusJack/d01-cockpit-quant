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
| RECOVERY | 16.3 / 16.4 | partial | 已有启动恢复/原子写/单写者；runtime 进程锁暂缓（见 SPEC-GAPS） |
| HOST-DIST | 28.4 / 28.5 | partial | 组合包可安装可自更新；compatibility-matrix.json 未补（gap） |
| UPDATE-NATIVE | 28.3 | done | market-radar 面板内自更新（Git commit 固定 + 分支兜底） |
| STRATEGY-TRANSFORM | 21.1 / 21.2 | done | `transform_mode`（normal/reverse）已接入引擎；shadow 留研究实验室 |
| LIFECYCLE | 21.3 | partial | 纯模块 `quant/lifecycle.js` + 测试（状态机 + 退出仲裁）；未接入引擎 |
| COST | 21.4 | partial | 纯模块 `quant/cost.js` + 测试（定点 PnL 报告）；未接入引擎 |
| MCP-READ | 14.7 | gap | 只读 MCP 未实现（P1） |
| COCKPIT-UI | 29 | gap | 原生驾驶舱 UI 未实现（P1） |
| COMMUNITY-GROWTH | 28 | gap | 社区入口未实现（P1） |
| ASSET / MODEL / PAPER-CORE / AGENT-CONTROL / RESEARCH-LAB / MCP-EXT | 21 / 22 / 24 | gap | P1 工作包，见 SPEC-GAPS.md |

## 提交历史（本仓自基线起）

| commit | 内容 |
| --- | --- |
| `b8055d9` | fix(quant): make stop reliable and harden import/export（stop 幂等 + runId + 导入导出加固 + CSV 公式注入防护） |
| `2103c7c` | test(quant): add regression suite for stop/import-export/config guards |
| `064c014` | feat(health): add local capability contract and source-quality diagnostics |
| `60869fb` | docs: add P0 baseline audit, defect register, traceability and runbook |
| `4e3c697` | feat(quant): add signal transform foundation (reverse/shadow) |
| （生命周期/成本引擎） | feat(quant): add position lifecycle + cost engine foundations |
| `8e1bc92` | feat(quant): wire strategy transform into the engine (normal/reverse) |

## 测试

`npm test`（`node --test "tests/*.test.mjs"`）覆盖：session 停止状态机、config 密钥掩码、导入导出（公式注入/符号链接/条目上限/策略静态校验）。当前 16 项全绿。
