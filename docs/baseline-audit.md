# D-01 Cockpit · 量化 — Baseline Audit（P-0 基线审计）

对应规格书第 10.0 章「P-0 基线冻结」与第 13 章「D-01 上游真实能力与集成路径」。

## 1. 仓库与基线

- 仓库：`d01-suite`（本地 `D:\work-deepseek-harness\d01-suite`）
- 远端：`https://github.com/AeolusJack/d01-suite.git`，分支 `master`
- 基线 commit（重构开始前 HEAD）：`53a989b`
- 上游许可：MIT
- Node 运行时：v24.14.0（`check`/`test` 脚本实测通过）

## 2. 组合形态（三行插件）

`cordis.patch.yml` 注入三行，共享一个 npm 包：

| 行 id | 挂载 | 职责 |
| --- | --- | --- |
| `d01-suite` | host.js → client.js | 包级浏览器入口（裸名不可省） |
| `market-radar` | packages/market-radar/index.js | 行情面板（A 股 + 加密 + 宏观 + 美股） |
| `d01-quant` | packages/d01-quant/index.js | 量化面板（引擎 + 会话 + 导入导出） |

`client.js` 由 `node scripts/bundle-client.mjs` 生成（当前 287084 bytes），勿手改；改动仅落在 `packages/*/client.js` 源码后重建。

## 3. 状态与数据平面（13.2 / 16.1）

- 量化状态目录：`~/.dsh/d01-quant/state/`（可用 `D01_STATE_DIR` 覆盖），插件升级不丢状态（`b0e37a7`）。
- 归档目录：`config.archive.dir` 或 `<state>/archive/`。
- 行情缓存：`~/.dsh/d01-market-radar/cache/`（`D01_CACHE_DIR` 覆盖），last-good 6h TTL。
- 所有状态写均为 `tmp + rename` 原子写；SQLite/账务表在本免费版不落地（规格 5.1 条件分支）。

## 4. 上游数据源（13 / DATA-SOURCES.md）

- A 股：Eastmoney push2（指数/分时/行业/概念/龙头/涨跌停池）+ Sina + Tencent。
- 加密：Binance `data-api.binance.vision`（ticker/klines）+ CoinGecko + Coinlore + Alternative.me + DefiLlama。
- 美股/宏观：equity.js（Binance TradFi 期货）+ macro.js。

## 5. 基线缺陷与观察（审计时点）

详见 `legacy-defects.csv`。要点：

- **STOP-001**（已修复）：`session.stop()` 双重写 —— 第一次写 `status:'stopped'` 但无 history，第二次才写 history；`index.js` 的 stop 路由不幂等，重复 stop 会重复平仓记日志。
- **观测**：engine.js 已具备 tick 串行化（`tickChain`/`queued`/`MIN_TICK_GAP_MS`），历史「双 tick 并发写账」问题已在基线内修复。
- **观测**：importer/export 无大小上限、无符号链接检查、无策略静态校验（已加固）。

## 6. 已交付的最小 diff

所有改动保持「最小 diff、不删功能、不屏蔽异常、不清库」原则（规格 26.1）。
