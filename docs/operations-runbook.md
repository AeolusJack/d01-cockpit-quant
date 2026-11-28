# D-01 Cockpit · 量化 — Operations Runbook（运维手册）

对应规格书第 16 章（存储/启动/恢复）与第 24.1 章（系统健康）。

## 1. 数据与状态位置

| 项 | 路径 | 覆盖变量 |
| --- | --- | --- |
| 量化状态（session/config/paper/execution/trading） | `~/.dsh/d01-quant/state/` | `D01_STATE_DIR` |
| 归档（sessions/trades/equity/events/notes/strategies） | `config.archive.dir` 或 `<state>/archive/` | — |
| 行情 last-good 缓存 | `~/.dsh/d01-market-radar/cache/` | `D01_CACHE_DIR` |

升级/重装不会丢失状态：state 目录在插件包之外，且 `paths.js` 会从旧版包内 state 迁移。

## 2. 日常操作

- 开始一轮：量化面板「开始」→ 写 session `status=running` + `runId`。
- 停止：量化面板「停止」→ `POST /d01/api/stop`（幂等；`exitPolicy.onStop === 'close'` 时平掉纸面仓位）。
- 触发一次性引擎计算：`GET /d01/api/snapshot?tick=1`。
- 面板内更新：market-radar 面板「更新」（Git commit 固定；分支安装自动 remove→install→restore）。

## 3. 健康检查

- `GET /d01/api/health` → `{ok, build, session, runId, venue, config, archive, storage, cached, universe}`。
- `GET /market-radar/api/health` → `{ok, build, session, sources[]}`（sources 每源 `state: fresh|stale|unavailable` + `ageMs` + `ttlMs`）。
- `GET /d01/api/capabilities` / `GET /market-radar/api/capabilities` → 本地权益契约。

## 4. 导入导出

- 导出：量化面板「导出」→ `POST /d01/api/export`（manifest.json + jsonl/csv/md）。
- 导入：`POST /d01/api/import/inspect`（预检）→ `POST /d01/api/import`（dryRun 可预览）。
- 限制：单文件 ≤32MiB、单批 ≤128MiB、条目 ≤10000、拒绝符号链接/危险路径。
- 策略导入为静态校验（文件名白名单 + 须含 `export default`/`score`），不执行、不安装依赖、不加载 Host。

## 5. 故障排查

| 症状 | 排查 |
| --- | --- |
| 面板空白 | 看 `/market-radar/api/health` 的 sources state；上游全失败时走 last-good 缓存（6h） |
| 停止后仍成交 | 已修复（`b8055d9`）；确认版本 `≥1.7.0` 且 `npm run check` 通过 |
| 状态丢失 | 检查 `D01_STATE_DIR` 是否被改；`paths.js` migrate 只跑一次 |
| 密钥泄露 | `publicConfig()` 掩码；`GET /d01/api/keys` 仅回显掩码 |

## 6. 备份

归档目录整体可备份（纯 JSONL/JSON/Markdown）。恢复时放回 `archive.dir` 即可，`archiveStats()` 会重算。
