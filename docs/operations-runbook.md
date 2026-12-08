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

## 开发验收与回退

- 源码回归使用 `node scripts/isolated-check.mjs`。它为测试进程设置临时 HOME 和纸面状态，清除继承的账户环境变量。桌面依赖按 apps/desktop/package-lock.json 安装，构建命令为 `node apps/desktop/build.mjs`。
- 已构建 runtime 的鉴权与健康探针使用 `node scripts/isolated-check.mjs --desktop`。持续采样使用 `node scripts/isolated-check.mjs --soak-minutes=120`。可将分钟数改为 1440 或 4320。输出每次 tick 的可用标的数、请求时长、会话状态和主进程 RSS。
- 交易所设置通过 `POST /d01/api/keys` 的 JSON body 保存，通用设置使用 `POST /d01/api/config/save`。两者均需要有效宿主会话或桌面窗口授权。旧客户端应与宿主同步升级。
- 私人研究工具使用显式 `D01_RESEARCH_DIR`。命令为 `node scripts/research-library.mjs preview FILE`、`import SOURCE FILE`、`revisions SOURCE`、`activate SOURCE REVISION`。检索、证伪说明与冲突内容留在本机。版本激活只移动指针。
- 六类记忆快照继续用 `node scripts/knowledge-migrate.mjs snapshot` 生成代际版本，`rollback GENERATION` 撤回最新一代。先在隔离副本演练。历史账本和记忆原件保留。
- 验收分支与默认分支分开。复查基线可使用 `git worktree add --detach ../d01-baseline-verify 76096687728537e080496d376623f6dadabdc77f`，在独立纸面数据目录运行。需要撤销共享分支的一次变更时使用 `git revert <commit>` 并重跑验收。降级前停止写入，未终结订单先核对。旧版本缺少新身份和风险保护，不能直接接管待处理订单。
