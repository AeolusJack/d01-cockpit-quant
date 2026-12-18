# D-01 数据生命周期与保留治理（DATA-RETENTION）

> task-49（2026-12-18）。目标：高频、低长期价值的记录不再无限堆积/灌页面；关键的审计、训练、证据、模型契约、当前 run 数据**压缩保留、永不误删**；所有清理都先备份、可恢复、幂等、失败不阻塞交易。
>
> 代码：`packages/d01-quant/quant/retention.js`（新引擎）、`scripts/data-retention.mjs`（CLI）、`quant/memory/capture.js`（`market.snapshot` 采样）、`quant/archive.js`（旧 trades 的 `.gz` 读取回退）、`quant/data-lifecycle.js`（`storageStatus().retention`）、`packages/d01-quant/index.js`（自动调度 + API）、`packages/d01-quant/client.js`（CloudCard「存储与保留」摘要）。测试：`tests/data-retention.test.mjs`（10 条，隔离副本）。

## 1. 审计（默认 state，2026-12-18 19:14–19:23 本地，只读）

| 数据 | 现状 | 增长/特征 | 判定 |
|---|---|---|---|
| `memory.db` + WAL | 26.3–27.4MB + 4.1–4.2MB；`memory_events` 1,443→1,556 | **`market.snapshot` 1,229→1,333 行 = 23.6→27.8MB payload（≈19KB/行，~68 行/h ≈ 1.6MB/h）**；不治理 ~39MB/天、~1.2GB/30天 | **最大增长源，高频低价值** → 5min/状态变化采样 + >24h 归档 gz 后从热库删除 |
| 其它 memory 事件 | decision 154→~159（0.67MB）；execution.order 51；session/risk/review 少量 | 低 | **保留**（不归档不删） |
| memory 关键表 | evidence 88、scenarios 3、experiences 3、lineage 5、graph nodes 252/edges 1,208、core 18 | 低 | **保留**（retention 不触碰） |
| `archive/equity/*.jsonl` | 1,228→~1,287 行 / 146KB/天（每 tick 一条 ~120B） | ~146KB/天未压缩 → gz ~15–25KB/天 | 高频曲线 → warm 后 gz + rollup；30d TTL（有 rollup 才删） |
| `archive/events/*.jsonl` | 285→290 行 / 59KB/天（decision/watch 为主） | ~59KB/天 | 高频 → gz + rollup；30d TTL |
| `archive/trades` | 6 行 / 1.9KB（含 AMZN 成交） | 低 | **关键 → 永不删**；旧天可 gz（`tradesOf` 已支持 `.jsonl.gz` 回退） |
| `archive/sessions` / `notes` / `strategies` | 3 个 session ~80KB；notes/strategies 空 | 低 | **关键 → 不压缩不删** |
| `execution.json` | 54.5KB / 291→~299 事件（decision 154、order 45、config 28、cloud 27、yuanxi 16、venue 7、trade 6、session 3…；cap 400） | 有界但含旧轨迹 | 热保留最新 200 条；更旧且 >6h 按天 gz 到 `archive/execution/`，**不丢** |
| `orders.json` | 24KB / 14 单（11 rejected、3 filled；含 AMZN） | 500 cap | **关键 → 不改不删** |
| `world-events.json` | 326KB / 175→~176 条；`world-scenarios.json` 9.4KB/3 | dedupeKey 已有；持续增长 | world-events 热保留最新 120 条，旧按天 gz 到 `archive/world-events/`；**归档永不删**；scenarios 不改 |
| `messages.json` | 17KB / 37 条（items） | 低 | 热保留最新 100 条，旧 gz 到 `archive/messages/`；**只压缩不删** |
| `last-snapshot.json` | 161KB，每 tick 重写 | 不累积 | 只保留最新，**不归档原样** |
| `yuanxi/macro/live` 当前 run | forecasts 260KB/656、outcomes 306KB/656、experience 186KB/656、live/log 476KB/2,874 行；evolution 1.4KB、report 34.5KB | 当前 7 天 run 活跃 | **全保护不删**（forecasts/outcomes/experience/evolution/report/live 状态）；仅当 run 不再存活且 log 超阈值才轮转旧 log |
| `yuanxi/macro/run/log.jsonl` | 167KB/745 行（训练已结束） | — | >512KB 且 pid 不存活时：全量 gz 进 `archive/logs/` + 保留尾部 200 行；本次未到阈值 |
| `yuanxi/run/app-service.log` | 863KB（当前服务在写） | ~0.8MB/天 | 当前活跃日志：**仅报告，不原地截断**；轮转仅对非活跃日志 |
| `yuanxi/decision-traces.jsonl` | 新建（task-50 trace ring，≤300 条/24h，自管） | 有界 | **只统计/保护**（`tracks.decisionTraces`），retention 不裁剪、不压缩、不移动 |
| 模型/缓存/契约 | macro models 33.5MB、service/unified models、cache ~31MB、registry/report/evolution | 关键/可重建 | **不治理**（`tiers.models`/`tiers.cache` 仅统计） |

**增长估算（不治理 → 治理后）**
- memory：snapshot 按 ~68 行/h ≈ 39MB/天；5min 采样 ≈ 12 行/h ≈ 5.5MB/天（**~7× 降**，状态变化另加少量）；>24h 归档 gz（压缩 JSON 约 10–20%）后从热库删，30 天后仅在有 rollup 时丢明细。
- archive：equity+events ~205KB/天 → gz ~25–35KB/天 + rollup ~2–6KB/天；30 天 ~1–2MB。
- execution/orders/world/messages：受条数 cap 约束（~60–400KB 稳定）；logs/forecasts 当前 run ~0.5–1MB/天，旧 run log 轮转后归档。
- 按旧速率 30 天：memory +1.2GB、archive ~6MB、logs ~25MB；治理后 hot 预期 <10MB/天、30d archive ~1–2MB、logs 有界。

## 2. 分层与 TTL（默认值；`config.json` 的 `retention` 或 `memory.retention` 可覆盖，`resolveRetentionPolicy()`）

| 层 | 内容 | 默认策略 |
|---|---|---|
| **hot** | memory.snapshot 最近 24h；execution 最新 200；world-events 最新 120；messages 最新 100；last-snapshot 只最新；当前 run 全量；trace ring 自管 | 每 tick 只增量；snapshot 采样写入 |
| **warm** | 最近 `warmDays=2` 天的 archive 日明细保持 `.jsonl`（今日/昨日） | 明文，供 UI/审计/trace 实时读 |
| **cold** | 超过 `warmDays` 的日明细 → `.jsonl.gz`；`archive/rollup/daily-YYYY-MM-DD.json` + `hourly-YYYY-MM-DD.json` 保留 `rollupDays=90` 天 | gzip level 6；先校验行数一致再原子 rename；源文件才删 |
| **drop** | `coldDays=30` 的高频明细（**仅** `equity` / `events` / `execution` / `market-snapshots` 明细）且**该日 rollup 已存在/本次已写**才删；旧 rollup 超过 90 天删 | rollup 先落盘；关键目录永不进入 TTL |
| **budget** | `archiveBudgetMb=150` 软预算；超预算只裁「最旧且已有 rollup 的高频明细」（同上 4 类，按日/类型最旧优先），**不碰** trades/sessions/notes/strategies/world-events/messages/rollup | 压缩后实际字节再判定；备份含候选原件 |

**关键数据（永不删除；只可能 gz 压缩/归档）**：`orders.json`、`archive/trades`、成交/fills、`archive/sessions`、`notes`、`strategies`、`world-events` 归档 + `world-scenarios.json`、`messages` 归档、`experience`/`evolution`/`report`/当前 run（forecasts/outcomes/experience/live 状态）、memory `evidence`/`scenarios`/`experiences`/`experiments`/`lineage`/`graph`/`core`、模型/契约/模型 registry、`yuanxi/decision-traces.jsonl`。
关键集合在 `retention.js` 的 `DETAIL_KINDS[*].critical` 中显式标出；TTL/预算循环 `if (spec.critical) continue`。

### 2.1 rollup 格式（`archive/rollup/daily-YYYY-MM-DD.json`）
```json
{ "schema": "d01.retention.rollup.v1", "day": "2026-12-18", "generatedAt": "...",
  "equity": {"points": 1287, "open": 100000, "close": 5.98, "high": 100000, "low": 5.96, "pnl": -0.01, "pnlPct": -0.15},
  "trades": {"count": 6, "filled": 6, "opens": 4, "closes": 2, "volume": 27315.17, "fees": 16.38, "pnl": -4.15, "wins": 0, "losses": 1, "winRate": 0},
  "events": {"count": 290, "decisions": 159, "orders": 45, "trades": 0, "errors": 29, "byKind": {}, "byAction": {}, "byStatus": {}},
  "execution": {"count": 1, "byKind": {}, "byAction": {}, "byStatus": {}},
  "worldEvents": {"count": 9}, "messages": {"count": 30}, "snapshots": {"count": 6},
  "hourly": [{"hour": "2026-12-18T11", "equityOpen": 100, "equityClose": 104, "equityLow": 100, "equityHigh": 104, "points": 5, "trades": 2, "events": 4}],
  "sources": {"equity": 1287, "events": 290, "trades": 6, "execution": 1, "worldEvents": 9, "messages": 30, "snapshots": 6} }
```
- 日文件 day = archive 文件名（本地日 `dayStamp()`）；hourly bucket = UTC 小时（`ts` 的 UTC ISO 前 13 位）。`generatedAt` 不参与「是否需要重写」比较。
- **冻结规则**：某日高频明细被 TTL 删掉后，已有 rollup 保持冻结，不再用剩余 trades 等重算（避免丢 equity/events 统计）。
- `hourly-YYYY-MM-DD.json`：`{schema, day, hourly:[...]}`。

## 3. 采集降频（`memory/capture.js`）
- `market.snapshot` 默认 **5 分钟**或**状态变化**才写；`decision`/`execution.order`/`execution.trail`/`risk.action`/`session.*`/`review`/evidence/graph 照常写（采样只包裹 `insertTick`，不影响 `captureExecution`/`ensureScenario`/`captureReview`/lineage）。
- 判定（纯函数可测）：`shouldCaptureSnapshot(snapshot, now, state)`：
  1. 新 run / 进程重启后首 tick → `first_tick`（必写）；
  2. 状态指纹变化 → `state_changed`：run/status、frozen、**risk level**、**openPositions（key/side/qty）**、trades/wins/losses 计数、禁用策略、venue(live/paper)、session.extreme；**不含 equity/价格噪声**；
  3. 距上次写入 ≥ `snapshotSampleMinutes` → `interval`；
  4. 否则 `sampled`（跳过，返回 `snapshotCaptured:false, snapshotSample:'sampled'`）。
- 配置：`config.memory.retention.snapshotMinutes`（或 `config.retention.sample.snapshotMinutes`），env `D01_SNAPSHOT_SAMPLE_MINUTES`（`0` = 关闭采样恢复每 tick）；`onChange:false` 可只按时间采样。
- 可观测：`snapshotSamplingStats()` / `resetSnapshotSamplingForTests()`；`captureTick` 返回 `{captured, snapshotCaptured, snapshotSample}`。
- 生效条件：代码在仓库；**需 lead 重新 build/安装/重启后运行版才生效**（本次未重启/未 build）。重启前旧版继续每 tick 写 snapshot（retention 仍会在 >24h 后归档）。

## 4. CLI（`scripts/data-retention.mjs`）
```powershell
# 只读计划（默认；不写 status/不备份/不改文件；新目录也不会创建 .migrated）
node scripts/data-retention.mjs --dry-run [--state-dir DIR] [--now ISO|ms] [--json]
# 备份 + 执行（关键数据永不删；先 rollup/gz/归档，后删/裁）
node scripts/data-retention.mjs --apply   [--state-dir DIR] [--now ISO|ms] [--json] [--no-backup]
# 从备份恢复（建议先停 D-01；至少停止会写 memory.db 的进程）
node scripts/data-retention.mjs --restore <backupId> [--state-dir DIR] [--json]
```
- `--state-dir` 接受 **D-01 root**（含 `state/`，默认 `~/.dsh/d01-quant`，或 `D01_STATE_DIR`）**或**实际 state 目录（`…/d01-quant/state`，basename=`state` 或直接含 memory.db/archive）；CLI 规范化为 `D01_STATE_DIR` 后再动态 import（DB/paths 一致），并显式传 state 目录，**避免 dry-run 触发 legacy `.migrated` 写入**。
- 退出码：0 成功（含 noop）；1 失败/部分 errors（status 仍写、备份保留）；2 参数错误。`--json` stdout 输出 plan/result；人类可读输出走 stdout（apply 进度走 stderr）。
- `--restore`：按 manifest 原子恢复（Windows 上若目标被占用会退化为直接写并删 `-wal/-shm`）；**恢复前请停服务/关闭其它持有 memory.db 的进程**；恢复是数据回滚（被改/删的原文件回来），派生 gz/rollup 等额外文件保留（安全、可重建、不会造成数据丢失）。
- `--no-backup` 仅用于一次性/测试；默认必须备份。

## 5. 备份 / 恢复 / 幂等 / 崩溃安全
- **备份**：`state/retention-backup/<UTC stamp>/`：
  - `files/<相对路径>`：本次计划会修改/删除/覆盖的现有文件（execution/world/messages、被压缩的原 `.jsonl`、被 TTL/预算删的明细、被轮转的 log、既有 rollup 目标、既有 gz 目标、若是预算威胁则全部高频明细原件）；
  - `files/memory.db`：**总是**做一次 `VACUUM INTO` 一致快照（包含已提交 WAL，等价 checkpoint 快照；不改动线上 DB）；
  - `manifest.json`：`schema, id, createdAt, files:[{path,bytes,sha256}], count, bytes`。
  - 保留最近 `backupKeep=5` 份（新备份成功后裁最旧）。
- **顺序**：backup → execution/world/messages 归档 → memory snapshot 归档（写 gz+校验+行数+gunzip 一致）→ 事务删除 DB 行 → 旧 log 轮转（全量 gz 先写）→ rollup 写盘 → 压缩旧日明细（写 gz+校验行数→rename→删原件）→ TTL（校验 rollup 存在）→ 预算裁剪 → status。
- **原子**：所有 JSON/gz 写 `*.tmp-<pid>-<ts>` 再 rename；gz 发布前 `gunzipSync` 校验文本一致/行数一致；DB 删除在 `BEGIN IMMEDIATE … COMMIT` 内（异常 ROLLBACK）；失败时归档 gz 已存在（安全）但旧行仍留。
- **幂等**：无动作时 `apply` 返回 `noop:true`、不新建备份、不改任何数据文件，只刷新 `retention/status.json`（`lastRunAt/nextDueAt/runs`）；重复 run 的 gz/rollup/detail hash 稳定。
- **损坏文件**：不可解析的 `execution.json`/`world-events.json`/`messages.json` → warning + 跳过、**绝不覆盖**；坏行 JSONL 跳过坏行后压缩/rollup；整体 apply 仍继续其它动作；结果 `errors`/`warnings` 分离（errors 才使 `ok:false`）。
- **并发**：`state/retention/run.lock`（pid+时间；15 分钟 stale 视为失效）；已锁时返回 `ok:false, error:'retention already running'`，不阻塞调用方。
- **恢复流程**：`restoreRetentionBackup({backup, stateDir})` / CLI `--restore <id>`；隔离测试验证：apply → 二次 noop → 损坏 execution.json → restore → manifest 内文件全部回到 apply 前 hash、memory.db 旧 snapshot 行恢复（6/6）、未知/路径穿越 backup id 返回 `ok:false`。

## 6. 自动调度（`index.js`）
- `retentionAutoTick()`：**启动后 20s** 首次 + 每 **30min** 检查一次（`setInterval(...).unref()`）；仅当 `now - lastRunMs >= autoIntervalHours(6h)` 或从未运行过才 `apply`（`backup:true`）；`try/catch` + 锁；任何失败只返回 `{ok:false,...}` 或忽略，**绝不抛到交易/loop**。
- 关闭：env `D01_RETENTION_AUTO=0` 或 `config.retention.auto=false`；`config.retention.autoIntervalHours` 可调。
- 手动：`POST /d01/api/storage/retention/run`（仅 apply；UI 按钮「立即整理（备份后压缩）」）。
- 首次部署提醒：下一次运行版启动 20s 后若距上次 `lastRun` 已 >6h 或从未 apply，会自动执行一次带备份的 apply。默认 state 当前由 lead 批准后已手动 apply（见 §8）。

## 7. API / UI / 产品展示原则
- `GET /d01/api/storage/retention` → `retentionStatus()` 摘要：`lastRunAt, lastRun, nextDueAt, due, running, enabled, tiers{hot,warm,cold,archive,backup,models,cache,total}, archive{bytes,warmBytes,coldBytes,files,compressedFiles,rollupFiles,backupCount,backupBytes,latestBackup}, policy{...}, tracks{decisionTraces{path,exists,bytes,rows,ringMax,maxAgeHours,managedBy,retention}}, retention{title,summary,hotMb,archiveMb,coldMb,backupMb,lastRunAt,nextDueAt}, lastError`。**不返回明细文件/日志列表**。
- `POST /d01/api/storage/retention/run` → `runRetention({mode:'apply'})`（自动备份；无需参数；返回 status，含 `ok, summary, backup.id, errors, tiers`）。
- `GET /d01/api/storage/retention/backups` → 备份列表（id/createdAt/count/bytes），供运维/恢复指引。
- `GET /d01/api/storage/status` 现有字段全保留，**新增 `retention`**（上述摘要的完整对象；`storageStatus().retention`）。
- UI：`packages/d01-quant/client.js` 的「数据与云」`CloudCard` 内新增「**存储与保留**」卡片：热/归档/冷/备份/模型/缓存大小、最近整理、下次到期、自动开关、策略摘要（warm 天数、TTL、采样分钟、预算）、最近错误（若有）、「立即整理（备份后压缩）」「刷新存储摘要」两个按钮。**只展示聚合摘要，不列出原始日志/明细**；未触碰运行控制/思维链/trace 区域。注：源码改了，按约束**未 build**；需 lead/ui-dev 在打包时重新 bundle `client.js` 才会出现在运行版。
- 各页签展示原则（给 ui-dev/其它页签）：
  - 演化/轨迹/历史库：只展示 **最近 N 条 + 分页/按时间窗**，默认列表不要全量 dump；长曲线用 rollup（日/小时）而非逐 tick 明细。
  - 原始高频明细（equity tick、events decision、execution、world-events 全量、snapshots）只在审计/导出/详情按需加载；`/archive/trades` 等保持旧接口可用（gz 回退已加）。
  - trace ring 由 market-engine-dev 自管（≤300 条/24h），UI 只读 recent；retention 只在 `tracks.decisionTraces` 报字节/行数。
  - 云端导出/训练集继续使用 `data-lifecycle` 的 cold/training 路径；retention 的 `archive/rollup`、`archive/*.gz` 只是本地归档，不替代 cold 训练导出。

## 8. 验证与真实状态记录
- **测试**：`node --test tests/data-retention.test.mjs` → **10/10**；连同 `memory.test.mjs`/`data-lifecycle.test.mjs`/`memory-contract.test.mjs`/`memory-audit.test.mjs` 共 **41/41**。覆盖：dry-run 严格只读（含新目录不写 `.migrated`）、warm→gz + rollup 数值/行数、cold TTL 仅在有 rollup 时且仅高频（equity/events）、trades/world-events/messages 归档永不删、sessions/notes/strategies 不动、execution 29/world 56/messages 30 归档不丢（并集=原总数）、memory 旧 snapshot gz 归档后删除（旧 6 删、recent 3/decision 2/order 1 保留）、log 轮转（全量 gz 600 行 + 尾 20 行；活 pid 保护；app-service 仅报告）、备份含 memory.db、二次 apply noop/无新备份/hash 不变、restore 全量恢复、损坏 JSON 跳过且不覆盖、超预算只裁最旧高频 equity gz（trades/sessions/rollups 保留且最新明细保留）、采样（首 tick/状态变化/5min/新 run/env 覆盖）、CLI `--dry-run/--apply/--restore/--state-dir/--now/--json`、`tradesOf` gz 回退、`storageStatus().retention`、CloudCard 摘要/API 静态接线。
- **隔离副本**（默认 state 复制，含 memory.db 一致备份）：apply → execution 29/world 56 归档、2 天 rollup、备份含 memory.db（约 30MB）→ 二次 apply `noop:true`（0 动作/0 新备份/hash 不变）→ restore 后受影响/关键文件 hash 与 apply 前逐一相等、旧 snapshot 行恢复。
- **默认 state dry-run**（2026-12-18T11:23:24Z）：actionCount=3（execution 29 / world 56 / rollup 当日）；memory snapshots 归档 0（>24h 无）；compress/TTL/预算/log 轮转 0；archive 311,584B → 预计 ~338,806B；21 个关键文件 hash 不变、`retention*` 未创建。
- **默认 state apply（lead 批准后，2026-12-18T11:24:28Z / 19:24:28 本地）**：`exit 0, ok:true, errors:[], elapsed 119ms`；备份 **`retention-20261218T112428Z`**（`execution.json` 56,240B + `world-events.json` 328,571B + `memory.db` VACUUM INTO 32,448,512B；共 3 文件 32,833,323B）。执行：`execution.json` 29 条旧事件 → `archive/execution/{2026-12-17,2026-12-18}.jsonl.gz`（28+1；keep 271；56,240→51,487B）；`world-events.json` 56 条 → `archive/world-events/{2026-12-17,2026-12-18}.jsonl.gz`（47+9；keep 120；328,571→193,651B）；rollup 2 天（`daily/hourly-2026-12-17` 与 `2026-12-18`；今日：equity 1,345 点、trades 6、events 294、execution 1、worldEvents 9、hourly 10 桶；12-17：execution 28、worldEvents 47）。memory snapshot 归档 0 行（>24h 无）；compress/TTL/预算/log 轮转 0。archive **313,482→335,673B**。备份/派生：`archive/execution` 2 gz、`archive/world-events` 2 gz、`archive/rollup` 4 json。
  **apply 后核对（19:24:40–19:24:49，live loop 运行中）**：pid **40192** 存活；当前 session `47df0075-1b3c-416f-9c9d-9163cf196c2a` status=running（`session.json` hash 不变）；**AMZNUSDT long 0.03 仍在 openPositions**；`orders.json`（14 单）hash 不变；`world-scenarios.json`/`config.json`/`messages.json` hash 不变；`last-snapshot` ts 从 1797593060254 → 1797593080267 继续推进（loop 正常 tick；`paper.json` 随 tick 变化属正常）；`execution.json` 271 + 归档 29 = **300 条全保留**（apply 时比 dry-run 多 1 条新事件，未丢）；`world-events.json` 120 + 归档 56 = **176 条全保留**；memory.db：events 1,573（继续增长）、snapshots 1,349、decisions 163、execution.order 51、evidence 88、scenarios 3、lineage 5、experiences 3；最新 snapshot（39,968B payload）与 evidence（`bars:BTCUSDT:…`）可读；`retentionStatus()`：`lastRunAt=2026-12-18T11:24:28.081Z, nextDueAt=2026-12-18T17:24:28.081Z, due:false, running:false, lastError:null`，`tracks.decisionTraces` 存在=false（文件尚未落盘），备份列表 1 份。**未做**：`--restore` 实际回滚默认 state（保留备份供需要时 `node scripts/data-retention.mjs --restore retention-20261218T112428Z`）。

### 风险 / 限制 / 未做
- **运行版未更新**：本次按约束不 build/install/重启；采样（5min）与 UI 摘要/自动调度/新 API 需 lead 重新打包安装后生效；但 CLI 可立即对默认 state 使用（已 apply 一次）。
- **memory.db 并发**：`--apply` 的 snapshot 归档/删除在单独进程对 WAL DB 操作（busy_timeout 5s）；若线上写入锁冲突会记 error 并保留旧数据（下次再试），不会半删；`VACUUM` 为 best-effort（失败不影响已归档/已删）。
- **restore 的 memory.db**：请在停服/无其它写入者时执行；运行中 Windows 可能无法 rename 覆盖，会退化直接写并删 `-wal/-shm`，可能与线上连接不一致（CLI 测试是独立进程；单测先 `closeMemoryDb`）。其它 JSON/归档文件恢复是原子的。
- **retention 已 apply 后，`/archive/equity/<old>.jsonl` 变 `.gz`**：现有 archive reader（tradesOf）已回退 gz；equity/events 没有旧 reader；若新增 reader 请用 gzip 兼容或优先读 rollup。备份恢复会还原 plain 文件（gz 仍存在时优先 plain）。
- **模型/缓存不治理**（关键/可重建）；`data-lifecycle` 旧冷存（`D01_COLD_DIR` events/features/training/manifest）仍由其 `maintain` 管理，retention 不删除它；两者策略并存（旧 cold 90d/14d；新 archive rollup TTL 30d）。
- **预算按 archive 目录字节**（含 rollup/trades/sessions）；只裁剪有 rollup 的高频明细；若关键数据本身超过预算不会误删关键（只会保留并报告，需人工调预算/迁移）。
- **未做**：云端上传/导出策略、模型文件清理、UI 高频列表分页改造（建议已给 ui-dev）、跨进程 DB 锁/停服编排、Windows 服务日志在线轮转（app-service 仅报告）。`rollup` 的 day 是 archive 本地日、hourly 桶是 UTC 小时（跨时区展示需注意）。
- **回滚**：`--restore <backupId>` 恢复备份内文件（含 memory.db）；如需完全回到 apply 前目录状态，另需手动删除本次新增的 gz/rollup（不影响数据安全）。
