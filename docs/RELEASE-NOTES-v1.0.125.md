> **已被 1.0.126 取代（训练盘不再被 worldScore<-0.6 硬闸门冻结；125 的暂停/每日窗口/性能治理继续生效）**

# 1.0.125 — 持续进化能真正暂停；每日一次（1440 分钟）训练窗口跨重启保留；记忆库膨胀/卡顿的性能治理

> 用户反馈：①“暂停持续进化”暂停不了；②训练间隔不是说了 1 天全量训练一次吗；③光标转圈，是哪里卡/数据积累性能问题吗。

## 1. 暂停不了 + 间隔被重置（同一根因）
- 旧 `stopOneEvolve()` 只写 `stop.flag` 并杀 worker，**没有把 `config.enabled` 置 false**；而 `/yuanxi/one/status`（元始页每 5s 轮询、`getOneStatus autoStart=true`）看到 `enabled=false` 才不自动启动。于是：杀进程 → 5 秒内 status 自动重启 worker → 用户看到“暂停不了”。
- 更糟的是 worker 每次启动都把 `nextTrainAt = now + firstTrainDelaySec(90s)`，所以每次“暂停→自动重启”都会把已排定的 24h 训练窗口重置为 90 秒后，表现为“间隔没改过来、还在频繁训练”（配置 `trainEveryMin` 实际已是 1440）。
- 修复：
  - `scripts/yuanshi-one.mjs stopOneEvolve`：**先把 `config.enabled=false`（记 pausedAt）**，再写 stop.flag/杀 worker；状态写 `state:'disabled', training:'idle', pid:null, stopReason:'paused-by-user'`；返回 `paused:true` + 明确 note。`getOneStatus` 的 autoStart 只对 `enabled !== false` 生效 → 真正保持暂停；UI 显示“已暂停/启动持续进化”。
  - `startOneEvolve`：重新置 enabled=true；不再立即训练，沿用已排定窗口。`/one/start`、`/one/train-now` 仍可用（train-now 显式立即训练一轮）。
  - `scripts/one-core.mjs` 新增 `preservedNextTrainAt()`：优先保留未来的 `nextTrainAt`，否则 `lastTrainAt + trainEveryMin`，只有首次/已过窗口才用 `firstTrainDelaySec`；`one-evolve.mjs` 启动时用它写入 nextTrainAt，训练结束后按状态里的 nextTrainAt 继续（不漂移）。
  - 元始 UI 显示：`训练节奏：每 1 天（1440 分钟）· 上次训练 … · 下次训练 … · 暂停/重启/自动恢复不重置已排定窗口（“立即训练一轮”除外）`（`data-one-schedule`），并把“每 1440 分钟”改成“每 1 天（1440 分钟）全量训练一次”。

## 2. 光标转圈 / 卡顿：确实是数据积累 + 采样/写入设计问题
实测（1.0.124，运行约 5.4h 后）：
- `memory.db` **740.4MB** + `memory.db-wal` **562.5MB**；主进程 RSS **~2.4GB**、累计 CPU ~5107s；`memory_events` **692MB**：`decision` 53.8k 行 × 平均 **5.8KB** = 304.6MB；`market.snapshot` 811 行 × 平均 **345KB** = 273.1MB。
- 最近 1 小时：**116 条 market.snapshot**（约每 31s 一条，正常应 5 分钟/run）、**6,430 条 decision**（172 标的 × 每 tick）、平均每小时写入约 40–50MB → 每天 ~1GB+。
- 接口耗时：`memory/river?days=30` **2.37s**（`json_extract` 要解析 811 个 345KB 大快照）、`world` **3.42s**（缓存 miss 时行情/新闻网络等待，非 DB；15s 缓存已有）、`memory/evolution` 618ms；主线程同步查询/序列化 2–3 秒时会忙到光标转圈；UI 轮询叠加时更明显。

### 根因
1. **快照采样状态是全局单例**：live 主轨与 paper-shadow 训练盘交替 tick，`snapshotSampling.runId` 每次都变 → 两边都判 `first_tick` → 每 tick 都写 345KB 快照（116/h）；训练盘每写一次快照还逐条写活跃标的 decision。
2. **payload 无裁剪**：快照把每标的 features/plan/tradePlan/4 条 contributions 全存；decision 存完整 signal(contributions)/reasoning/inputs/sparkTail。
3. **decision 没有保留期限**（`prune` 只删旧 snapshot/bars）；WAL 无自动 checkpoint 配置、旧 WAL 已 562MB 未回收。
4. 没有在线压缩/维护入口，DB 只增不减。

### 修复（1.0.125）
- **采样按 run 独立**：`samplingByRun` Map + `samplingStateFor(runId)`；captureTick/captureTrainingTick 各用自己的 5 分钟窗口（state change 仍立即采样）；不再交替 first_tick。
- **decision 心跳采样**：默认每标的 **15 分钟** 一条（`config.memory.retention.decisionMinutes` 或 `D01_DECISION_SAMPLE_MINUTES` 可调，0=关闭采样），**方向翻转立即采集**；首 tick 全采。
- **payload 瘦身**：`slimSnapshotPayload`：快照 instruments 只留 key/label/market/kind/price/pct24/regime/regimeLabel/lastBarTs + signal{net,direction,conviction,baseNet,vetoed}（保留 audit/标签/决策所需，345KB → 约 25–30KB）；`slimDecisionPayload`：signal 只留数值摘要（不再带 contributions 大数组）、reasoning 最多 4 条且 reason 截 180 字、inputs 只留价格/regime/features/最近 K 线/来源，保留 features/plan/outputs/evidenceRefs（5.8KB → ~1–2KB）。
- **保留与维护**：`prune` 新增 `keepDecisionDays`（默认 14，维护任务用 7 天）；维护任务保留 snapshot 5 天、decision 7 天，`execution.order`/`review`/`experiences` 等不删；`memory_events` 旧行一次性压缩（meta `maintenance.payload_slim.v1` 防重复）；`PRAGMA wal_autocheckpoint=200`、`journal_size_limit=64MB`；维护时 `wal_checkpoint(TRUNCATE)` + 必要时 `VACUUM`。
- **入口/调度**：`POST /memory/optimize`（手动；默认 prune+compact+vacuum）；记忆后台循环每 6h 自动做 prune/compact/checkpoint，DB >250MB 且距上次 VACUUM >24h 才 VACUUM（避免频繁阻塞）。
- 仍保留完整 execution.order/review/经验/校准等关键历史；被压缩的是高频快照/决策的冗余字段，被清理的是过期的低频快照与 decision。

## 3. 测试 / 发布
- 新增 `tests/pause-perf-125.test.mjs` 4 项：
  - `preservedNextTrainAt`：未来 next 保留 / last+24h 推导 / 首次 90s / 过期窗口 90s；one-evolve 使用它；
  - ONE 暂停：临时 state 下 `stopOneEvolve` → config.enabled=false、state disabled、`getOneStatus(autoStart:true)` 不再 running；UI schedule 文案；
  - 采样/slim：run 独立采样不触发 first_tick；decision 15min 心跳/方向翻转/0 关闭；slim 后 decision/snapshot 大小显著下降且保留 features/plan/inputs(lastBar)/outputs/reasoning；
  - 维护：旧 snapshot/decision 被 prune、旧/新 payload 被压缩、execution.order 保留、meta 防重复、WAL 配置与 endpoint/调度接线。
- 全量 JS：**827 tests / 826 pass / 1 skipped / 0 fail**。

## 4. 实测（1.0.125 已安装运行，23:05–23:12）

### 暂停 / 每日窗口
- 启动/恢复后 `/yuanxi/one/status`：`running=true`、`trainEveryMin=1440`、`lastTrainAt=2026-12-25T15:03:12.738Z`、`nextTrainAt=2026-12-26T15:03:12.738Z`（正好 24h）。
- 点暂停（`POST /yuanxi/one/stop`）：`paused=true`，note“持续进化已暂停（不会自动重启）…”；**8s 后、12s 后**轮询仍 `running=false / state=disabled / enabled=false / pid=null`，`nextTrainAt` 仍是 12-26 15:03:12Z（未被自动重启，也没有立即重训）。
- 再点启动：`running=true`、新 pid 8716、**nextTrainAt 仍为 12-26 15:03:12Z**、lastTrainAt/lastRound(223) 不变 → 恢复不会重置每日窗口。

### 性能（优化前 → 优化后）
| 指标 | 优化前（1.0.124 运行 5.4h） | 1.0.125 优化后 |
|---|---|---|
| memory.db | 740.4MB | **306.4MB** |
| memory.db-wal | 562.5MB | **0.8MB** |
| 主进程 RSS | 2397MB | **917MB**（重启后并完成压缩） |
| decision payload | 53.8k × 5.8KB = 304.6MB | 53.8k × **3.0KB** = 156.1MB |
| market.snapshot | 811 × 345KB = 273.1MB | 819 × **45.8KB** = 36.6MB |
| 快照/decision 写入速率 | 116 快照/h、6430 decision/h | 采样修复后：每 run 5min（+状态变化）、每标的 15min（方向翻转立即），预计降至约 1/5–1/10 |
| memory/river?days=30 | 2370ms | **1384ms** |
| memory/evolution | 618ms | **276ms** |
| session | 310ms | **11ms** |
| world（15s 缓存 miss） | 3422ms | **2434ms**（主要是行情/新闻网络等待，不是 DB；15s 内命中缓存） |

- 一次性 `POST /memory/optimize`（本次由启动后维护自动执行）：`beforeMB=306.4 → afterMB=306.4 / vacuumed=true`（自动维护已先完成 prune+compact+VACUUM，所以手动再跑时 changed=0）；最终 DB 306.4MB + WAL 0.8MB，相比 1303MB 减少约 **76%**。
- 说明：光标转圈的主因是主线程同步的大查询/大序列化（river 解析 811 个 345KB 快照、2–3s 才返回；页面加载/轮询叠加时看似一直转）与 DB/WAL 膨胀、主进程 RSS 2.4GB；压缩+采样后 DB/WAL/RSS 与接口耗时明显下降。`world` 首次（或 15s 缓存过期）仍需等待外部行情/新闻，属于网络等待（最多约 7s deadline），不是数据积累导致；`memory/river` 仍约 1.4s（保留了完整按日重放），但不再 2–3s。
- 保留策略：snapshot 5 天、decision 7 天；execution.order/review/经验/校准/实验等关键历史不删（本次 prune 删除 0 条，所有收缩来自 payload 压缩与 WAL/VACUUM）。采样间隔可用 `D01_DECISION_SAMPLE_MINUTES` 或 `config.memory.retention.decisionMinutes` 调整（0=不采样）。
