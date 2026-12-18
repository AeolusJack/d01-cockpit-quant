# D-01 Cockpit v1.0.64（已被 1.0.65 取代）

> **全市场 v2「用于模拟盘/用于实盘」在 1.0.64 会失败**（deployFullmarket wrapper 漏传 entry）；1.0.65 修复并已完成 paper 切换。请用 [RELEASE-NOTES-v1.0.65.md](RELEASE-NOTES-v1.0.65.md)。1.0.64 的 UI/决策链/数据治理/lineage 修复仍包含在 1.0.65。

# D-01 Cockpit v1.0.64

2026-12-18 · Windows x64 安装版 · **运行控制修复（占位符/对齐/实时/已平仓计数）+ 实时“模型决策链·思维链” + 数据生命周期治理（5min 采样/压缩/rollup/TTL/备份）+ memory_lineage 膨胀根因修复**

> 1.0.63 仍保留；1.0.64 已安装运行（PID 40308、CDP 9243）。默认实盘未切换：旧 full 4 币 + 16 classic、AMZN 0.03 @260.18、10x、强平 237.256、旧 loop pid 40192；下一 20:00 旧 full。**没有自动 activate 新模型**。
> 本版先由 ui-dev 把 `run.goalLine` `{{profit}}` 改成 `{profit}`，实测发现 **DSH 的 `t()` 对单花括号也不插值**、页面仍显示 `{profit}`；lead 已改为显式 `t('run.goalLine').replace('{profit}', …)`（`coach.digest` 同样处理），真实 1.0.64 渲染为 **`目标 止盈 999% · 止损 50% · 周期 168h`**，无 raw 占位符；截图 `docs/demo/32-run-control-fixed.png`。

## 1. 运行控制修复 + 同类 UI 扫修（task-51）

- **占位符**：`run.goalLine` zh/en 显式填充（见上）；`coach.digest` 同样；全仓 `{{}}` 误用扫清（market-radar 自己的 `{{}}` renderer 保留）。
- **对齐**：运行控制卡重排为 responsive grid：顶部「本轮权益 / 本轮盈亏 / ●实时·更新于 HH:mm:ss」；指标行 `已运行 / 已平仓（含手动）/ 已开仓 / 持仓 / 累计盈亏`，**`?` 帮助符只在标签旁**（不再与 `0 / 99,999` 混排），数值右对齐、tabular-nums、单行省略；`已平仓（含手动）` 口径文案写清（本轮已平仓笔数，含手动平仓；不含仍在持仓的开仓）；止盈/止损进度独立两列；移动端 auto-fit。截图 32。
- **实时**：`elapsed` 用 `session.startedAt` + 客户端本地每秒秒表，按 `snapshot.serverNow/asOf` 到达时刻校准；运行中 **5s 轮询 `loadAll({tick:false})`**（不 `?tick=1` 拖慢 tick）；`loadAll` 结束按 session 状态重排定时器（修 start 后仍等 300s 定时器）；切页/visibility/focus 立即刷新；start/stop/mode 后立即刷新；旧响应 `refreshRevision` 丢弃；优先 `progress.trades/opens/positionsCount`、session 兜底；显示更新时刻。**实测**：19:34 截图 `2h 58m 05s / 168h`、`更新于 19:34:00`；19:40 `elapsedHours 3.07` 随 tick 更新。
- **已平仓计数**（与 task-50 联动）：`/close?key=` 手动平仓 while running → `trades +1`；tick 自动/风险部分平/晚到成交各计一次不双计；stop 后 flatten 不计；`trades` 计入 `maxTrades`；**`syncTrades` 历史欠账回填**：1.0.64 安装后首 tick 自动把本轮 AMZN 手动平仓补回 → **`trades=1, opens=2, positionsCount=1`**（此前 0/2；已实测）。progress/session 增 `startedAt/asOf/serverNow/elapsedHours/positionsCount/closedTrades`；`/snapshot` cache 用当前 session+paper 重算覆盖旧 progress；`/close`、`/session` fresh 投影。
- **同类扫修**：策略轨迹 `TrajectoryPage` 默认只渲染最近 **50 条**（`显示 50 / 共 N 条` + 展开全部；图表也只取 visible）；其余 `?` 帮助符在 label 行、空值不渲染 undefined/NaN（渲染 harness 测试）；`docs/UI-REVIEW.md` 记录问题/根因/修复/未做。工具栏/quant-ui/元始 UI 合跑 **50/50 pass**；全量 **614 tests / 613 pass / 1 fail**（唯一既有 Windows symlink EPERM `inspectBundle`；含 lineage 3 条）。

## 2. 模型决策透明：实时“决策链 / 思维链”（task-50/51）

- **新 API**：`GET /d01/api/yuanxi/decision-trace?symbol=AMZNUSDT&limit=50`（`symbol`/`key`；不传自动选有仓→非flat→第一；limit 默认 50 max 200）。Schema `d01.yuanxi.decision-trace.v1`；顶层 `{ok,schema,generatedAt,serverNow,empty,control,model,attribution,snapshot,selected,current,symbols,recent,limits,retention,errors}`。实时读 snapshot/lastGood/forecast/orders/cooldowns；`current` 单条 + `symbols` 全标的轻量摘要 + `recent` ring。
- **每 Trace 五段**（`docs/MODEL-TRACE.md` 完整字段/示例）：
  1. **inputs**：price/lastBar/barsQuality；market（regime/worldScore/worldScale/worldBlock/session/flow/breadth）；worldEvents（该资产 confirmed 数/净方向/层/概率）；memory_core（samples/win_rate/expectancy/quality/constraints）；experiences/notes（若有）；evidence（feature groups/evidenceDim/覆盖；无逐样本数据时诚实 `available:false, coverage:null, coverageNote`）；featureContract（ALL 434 组）；classic（direction/net/conviction/top3 contributions）；fastPath/llm。
  2. **model**：version/family（macro/fullmarket_v2/v3）/predictionId/probUp,probDown,probFlat/confidence/threshold/highConf/direction/conviction/net/size/modelNet/staleReason；**macro/v2 只有 up/down 二分类 → probFlat=null、probSource='binary_up_down'（不造三分类）**；无有效 forecast → `present=true, valid=false, reason=no_valid_forecast`；非 covered/legacy → `present=false`（不伪造概率）；**attention 恒 `available:false, weights:null`**（v2/macro 无；v3 same-entry attention 权重尚未导出，不伪造）。
  3. **arbitration**：来自 task-46 真实 `item.control`（controlMode/driver/engine/classic vs model/agree/conflict/conflictAction/agreeBoost/veto/riskMultiplier/fallback/modelLead/vetoed/summary）；legacy 无 control 时明确 `legacy:true`、不编 conflict/boost 数字。
  4. **risk / plan**：riskBudget（仅持仓）/riskBudgetEstimate（明确估算）/riskPerTradePct/bias/riskMultiplier/effectiveBias/ATR/leverage/portfolio/world/frozen/riskMonitor/blockReasons；plan entry/stop/target1/target2/stopDistance/ATR/planId/decisionId/explain。
  5. **execution / outputs / updates**：session/position/positionSource/order（orders.json 最新该 key 单）/events（≤5）/cooldown/lastTrade/counts；outputs action/direction/size/open/orderStatus/reasonCode/reason；updates positionBefore/After/opensDelta/tradesDelta（derived 标注，不猜）。action：`open|hold|watch|skip|blocked|close|rejected|cooldown|waiting`；reasonCode 完整枚举；未知回退后端人话 reason。
- **归因诚实**：`attribution.kind='auditable_io_chain_not_llm_cot'`；页面副标题逐字 **“可核查的输入/输出/归因链，不是 LLM 内心独白”**；无 LLM/生成式 CoT；不暴露密钥/完整 feature 向量；长值截断、`[redacted]` 脱敏；只读 JSON 可展开（截图 34）。→ 它展示的是**真实输入摘要 + 模型输出 + 仲裁/风控/执行结果**，不是伪造“内心独白”。
- **ring**：`state/yuanxi/decision-traces.jsonl`，**≤300 条 / 24h**，去重键 `(slotMs,profile,key,version,controlMode,action)`；仅 tick 末尾 append、GET 只读、失败忽略、重启可读；**只存关键摘要，不存全量历史/特征**；retention `tracks.decisionTraces` 只统计、不裁/不压/不移（hot-only）；UI 默认最近 20 条（最多 50）、可展开；更早历史不保留。**实测首 tick 写 21 条（20 标的 + 1）；ring 165KB/21 行**；不是每 tick 满量。
- **UI**：元始页顶部（runBanner 之后、统一/训练室之前）新增「**模型决策链 · 实时思维链**」卡：标的切换（`symbols` 支持 172）/5s 刷新/当前五步链（①输入→②模型→③仲裁→④风控/计划→⑤执行/输出）+ 可展开只读 JSON + 最近 ring（默认 20，>20 展开最多 50，点击当时链）。空态/失败态（保留旧数据+5s 重试）；模型段 `存在: 否（未覆盖/未参与）` 不伪造概率；最近订单标「可能为历史单」；旧行为/legacy 明示；无 attention 固定说明。截图 `33-trace-chain.png`、`34-trace-ring-json.png`。
- **当前真实观察（19:31–19:35，旧 full 4 币 + 16 classic/legacy）**：AMZN（非 covered）`hold` reason `position_open`；模型段“未覆盖/未参与”；经典 flat 0.237；风控 riskBudget 0.3、cappedBy gross-cap、ATR 0.94、entry 260.18/stop 258.838802/target 262.965516/263.968076；最近订单为 19:31:03 历史单；持仓 0.03 @260.18；执行事件 19:31:01 watch/near-threshold；ring 1/1 for AMZN（全局 21 条）。BTCUSDT covered but 11:35Z `present=true, valid=false, reason=no_valid_forecast`（旧 full loop 下一 12:00Z 边界才写新 live forecast；20:00 后应出现真实模型概率/方向；届时可验证）。**当前 UI 显示的是 legacy 真实链，不是模型参与；不把“有面板”说成“模型在实盘做决定”。**
- 测试：`yuanxi-decision-trace` 8 + `yuanxi-run-control` 6 + `quant-ui-render` 5 + `yuanxi-ui` 43；目标合跑 72/72；全量 614/613/1。文档：`MODEL-TRACE.md`、`UI-REVIEW.md`。

## 3. 数据生命周期治理（task-49）+ memory_lineage 膨胀根因修复（lead）

**审计（默认 state，19:14–19:20）**：memory.db 26.3MB+WAL 4.1MB；`memory_events` 1,443 中 **market.snapshot 1,229 行 / 23.61MB payload（~19KB/行，~68 行/h，~39MB/天 → 30 天 1.2GB）**；archive equity 146KB/天（1,228 行）、events 59KB/天（285 行）；execution 54.5KB/291 事件；world-events 326KB/175；models/cache ~62MB（关键，不治理）。
**已实现**：
- **采样**：`market.snapshot` 默认 **5 分钟** 或 **状态变化/首 tick** 才写（`memory/capture.js`；env `D01_SNAPSHOT_SAMPLE_MINUTES` / `config.memory.retention.snapshotMinutes` 可调/关）；decision/execution/order/risk/session/evidence 照常。1.0.64 安装后首 tick 已启用（实测快照不再每 tick 写入；DB 稳定；WAL 2.3MB）。
- **分层**：hot（memory.snapshot 近 24h；execution 最新 200；world-events 120；messages 100）→ warm（近 2 天 `.jsonl`；>2 天按天 `.jsonl.gz`）→ cold（日/小时 **rollup** `archive/rollup/{daily,hourly}-YYYY-MM-DD.json`：equity/交易/事件/执行/快照计数；rollup 先落盘再允许 TTL）→ 高频明细 30 天后仅当 rollup 存在才删，rollup 保留 90 天；**关键永不删**：orders.json、archive/trades（旧天可 gz）、sessions、notes、strategies、world-events/scenarios 归档、memory evidence/scenarios/lineage/experiments/core、experience/evolution/report/当前 run、模型/contract、`yuanxi/decision-traces.jsonl`（trace ring 自管）。
- **预算**：archive 软预算 150MB；超限只裁最旧且已有 rollup 的高频明细（equity/events/execution/world-events/market-snapshots），不碰关键。
- **备份/恢复**：apply 前 `state/retention-backup/retention-<UTC>/`（含 memory.db VACUUM INTO 一致快照 + manifest sha256；保留 5 份）；`--restore <id>`；隔离副本 apply→二次 noop→restore 实测；损坏 JSON 跳过不崩；dry-run 零写入；CLI `scripts/data-retention.mjs --dry-run|--apply|--restore`；自动调度（启动 20s 后 + 每 30min 检查，距 lastRun≥6h 才 apply；`D01_RETENTION_AUTO=0`/config 可关；失败不阻塞交易）；`GET storage/retention`、`POST storage/retention/run`、`GET storage/retention/backups`；设置「数据与云」增「**存储与保留**」摘要（hot/warm/cold/archive/备份字节、上次整理、下次到期、策略、`立即整理（备份后压缩）`；不列全部日志）。
- **默认 state 已 apply（19:24:28 本地，备份 `retention-20261218T112428Z`，32.8MB）**：execution 29 条旧事件→gz、world-events 56 条→gz（**归档不删，全 300/176 保留**）；rollup 2 天（equity 1,345 点、trades 6、events 294）；archive 313KB→336KB；**orders/AMZN/trades/sessions/notes/experience/lineage/当前 run/evidence 未动**；执行时 pid 40192 存活、session running、AMZN 仓位在；下一次自动/手动 apply 会归档 >24h 的 snapshot（最早 snapshot 01:13 本地 → 明日 01:13 后；默认 24h 热保留）；`lastRunAt 11:24:28Z / nextDueAt 17:24:28Z`。
- **⚠ memory_lineage 膨胀根因修复**：审计发现 `memory.db` 在 1.0.64 首 tick 后一度 **110.7MB + WAL 74.7MB**；DB 分析显示 **memory_lineage 仅 5 行却占 76.6MB**。根因：`recordRunVersion` 对 `existing.meta`（SQLite 里是 JSON **字符串**）做 `{...existing.meta}` → 变成 `{0:'{',1:'"',...}` 字符映射，每次重启/TTL 更新把多 MB blob 写回；下一轮再扩散。**修复**：`parseLineageMeta` 先 JSON.parse 再合并，且能识别/还原旧字符映射；已备份并修复默认 state 5 行（`retention-backup/lineage-repair-20261218T113637Z/`，116MB），`VACUUM` 后 **memory.db 116MB→32.5MB、WAL 74.7MB→0**；重启后新 tick 行仍为小 JSON（~119B–3KB），`memory.db` 32.5MB、WAL 2.3MB。新增回归 `tests/yuanxi-lineage-meta.test.mjs` **3/3**（重复 run 小 meta/lastRunId 更新；旧字符映射修复；损坏容错）。**这是“高频/重复写放大”类问题，不是靠删数据解决；根因已修 + 旧数据可恢复 + 备份保留。**
- 文档：`docs/DATA-RETENTION.md`（审计/增长/分层/rollup/采样/CLI/备份恢复/真实 apply 记录/风险/未做）。测试 `data-retention.test.mjs` 10/10 + memory/data-lifecycle/memory-contract/memory-audit 41/41。
- **限制/未做**：`memory.snapshot` 单行因新 snapshot 字段约 40KB（5min 采样 ≈ 11.5MB/天；>24h 自动归档并从 DB 删除后热库 ~≤12MB）；首次 snapshot 归档要等 >24h（明日 01:13 后）；当前自动调度要等 1.0.64 安装后计时（已生效）；`retention-backup` 当前含 32.8MB + 116MB lineage 修复备份（可后续压缩/保留 N 份策略）；云导出/跨进程停服编排/在线 app-service 日志轮转未做。

## 4. 资产 / 状态 / 提交

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.64.exe` | 115,916,641 | `3E97B3487F655A748F5ABD605635019941B61A51AB246D6F9079B7A7B0BCF22D` |
| `D-01-Cockpit-Setup-1.0.64.exe.blockmap` | 121,651 | `83C53C690AA4B869562824A36E8B60C1B90CD066E07E8491C5A7AC4C78FDC4A7` |
| `latest.yml` | 356 | `FDE26936630C317DA5951F5856B9FB0D94FCCFE2D61169B76DBAE9A220149DF3` |

latest.yml sha512 `5dnSXOwk9G2zOM3CDqn6eCxTyB6EiAjOP1j3z5ndxiupbT9c1UdxKnT2qvT9c9FKsGF4AVTHD/QZh/ujFKCuRg==`，size 115916641，releaseDate `2026-12-18T11:38:31.534Z`。桌面/下载放 1.0.64；1.0.63 保留。
**当前运行**：1.0.64 安装版 PID 40308、CDP 9243；live session `47df…` running；`trades=1, opens=2, positionsCount=1`；AMZN long 0.03 @260.18、强平 237.256、10x；equity≈5.97；旧 loop pid 40192；下一 **12:03Z（20:00 本地）** 旧 full。默认 **config/deploy/controlMode 未变**（legacy、universe 20、leverage 10、deploy 081830）；未 activate 任何模型；全市场 v2/v3 等按钮保持之前能力；v3 仍不可切。
**测试**：全量 Node **614 tests / 613 pass / 1 fail**（仅旧 Windows symlink `inspectBundle`）；目标 72/72；lineage 3/3；Python 209（未改）；bundle `--check` up to date。**提交**：D-01 见本版 commit；YS `cbcfa3f`（未变）。
**下一步**：20:00 后旧 full 写入新 forecast → 观察 BTC/ETH/SOL/BNB 的 trace 是否出现真实模型概率/方向与 legacy（或你切换后的 control）仲裁；若切入全市场 v2 或 control 模式，trace 会显示 model_only/model_primary/blend 等真实仲裁。继续积累真实成交/事件结果/笔记/经验；retention 明日 01:13 后首次归档旧 snapshot；不保证盈利/越来越准。
