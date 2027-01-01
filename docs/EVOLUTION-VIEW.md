# 演化视图 v2：概念图、第三视角与训练/审计日志

> 2026-12-18 · 用户问“演化里面的第三视角和概念图是不是要按照最新逻辑更新”；本文记录 **后端 projection（`quant/evolution-view.js`）**、字段/接口与数据来源；UI 由 ui-dev（task-58）按同一 schema 渲染。原“六阶段概念图”和静态第三视角 SVG 的旧显示由新结构替代（旧 payload 保留兼容）。

## 1. 结论（先看这里）

- **概念图更新为 `yuanshi.evolution.v2`**：12 条 lane = 新 6 条（模型与接入 / 控制模式 / Evidence Fabric / 数据生命周期 / 决策链 / 双轨 paper·live）+ 原六阶段（市场输入 / 信号与决策 / 风险与执行 / 复盘 / 经验与验证 / 核心与进化）。节点带真实 count、空态、时间与来源；**只输出有真实 count 的边**，关系限定在 `based_on / produced / reviewed_by / governed_by / evaluated_by / retained_by / traced_by`。
- **第三视角不再是写死的 12 框静态图**：`thirdPerson` 返回 10 个可读层（data / models / control / evidence / memory / evolution / execution / retention / trace / trainingRoom）+ `currentState` + `whatToWatch`；全部从真实 state、模型 catalog、Evidence 审计、自进化报告、retention、trace 读取；缺数据返回空态/null，不伪造。**不再写死“4 币 / 100000 纸面”**。
- **原始决策轨迹不再默认铺开**：`rawLog` 给计数、最新 ≤20 条摘要、导出（脱敏 JSONL，最多 500 条）；训练/审计用途，普通页面只显示折叠入口/计数/摘要。**诚实说明：当前 trace 尚未进入 v3 训练特征**；v3 用的是 Evidence Fabric 的聚合 evidence/fills 等，trace 仅解释与审计辅助。
- **当前真实状态（审计时 2026-12-18 12:16Z 左右，随后续 state 动态变化）**：`engine=macro`、`controlMode=model_primary`、`autoFallback=false / fallbackEngine=flat / stalePolicy=flatten`；active `ys-macro-fullmarket-20261218-102343`（fullmarket v2，516,484 参数，paper）；universe 172；loop pid 6420、target paper、running；主纸面 session running、equity 5.9812、0 仓、账本 2 笔成交（session opens/trades=0）；实盘未启用（`liveEnabled=false`、`liveReady=false`）；dataNotes degraded 114 条；最近 300 条 trace 中 189 条 `data_degraded` blocked；evidence 8 组 73 维、1,300 条、尾段 14,104 格 mask 5.2%、最新快照 172 格 mask 55.2%、findings 10；自进化 3 轮 accepted 0 / rejected 3；v3 liveReady=true（5 个 v3 版本、3 个含 73 维证据；当前部署仍是 fullmarket v2，未自动切换）；训练队列 0 作业。**不把第三视角/概念图做成营销装饰：paper 被 data_degraded 阻断、evidence 稀疏、自进化 3 reject、v3 未验证/未切都如实显示。**

## 2. 接口与兼容

| 接口 | 说明 |
| --- | --- |
| `GET /d01/api/memory/concept?from=&to=` | **主入口**。旧 top-level `lanes/nodes/edges/totals/quality` 仍为旧六阶段（旧 UI 不回归）；新增 `concept`（=`conceptV2`）、`thirdPerson`、`rawLog`、`legacy`、`sources`。 |
| `GET /d01/api/memory/evolution?from=&to=` | 同一 payload 的别名（新 UI 可选）。 |
| `GET /d01/api/memory/decision-log?format=json|jsonl&limit=1..500` | 脱敏决策摘要导出（默认 json、limit 100，上限 500）；`format=jsonl` 返回 `{jsonl}` 字符串供 UI Blob 下载。**不是** `/memory/trace`。 |
| `GET /d01/api/memory/trace` | **保留不动**（某次 run 的决策链，旧 `决策轨迹` tab 的数据源）；新 UI 默认不再以它铺原始流。 |
| `GET /d01/api/world/strategy/traces` | **策略演化轨迹，保持原样**；不是本决策日志。 |

`GET /memory/concept` / `memory/evolution` / `memory/decision-log` 已加入只读路由白名单（只读实例也能取）；不写 state/不写 DB/不发命令。旧 UI 继续读 top-level 六阶段；新 UI 读 `concept` + `thirdPerson` + `rawLog`。

## 3. `concept` 字段

```jsonc
{
  "version": "yuanshi.evolution.v2",
  "schema": "d01.evolution.view.v2",
  "generatedAt": "2026-12-18T12:16:00.000Z",
  "range": { "from": 0, "to": 1797596160000 },
  "lanes": [
    { "id": "models", "label": "模型与接入", "summary": "当前部署模型、家族/版本、训练队列、全证据 v3 可用性", "note": "…", "count": 3, "empty": false, "i18nKey": "cockpit.evolution.v2.lane.models" }
  ],
  "nodes": [
    { "id": "n:model:active", "lane": "models", "kind": "model", "label": "当前部署模型",
      "count": 1, "unit": "count", "display": "1", "status": "ok", "empty": false,
      "desc": "ys-macro-fullmarket-20261218-102343 · fullmarket",
      "hint": "516484 参数 · 阈值 0.14326604", "updatedAt": "2026-12-18T12:16:01.000Z",
      "meta": { "version": "…", "family": "fullmarket", "paramCount": 516484, "threshold": 0.14326604, "featureSet": "market", "allEvidence": false } }
  ],
  "edges": [
    { "from": "n:trace:ring", "to": "n:control:mode", "relation": "governed_by", "label": "trace 受控制模式约束", "count": 300 }
  ],
  "legacyEdges": [
    { "from": "c:open", "to": "c:close", "relation": "持仓", "label": "持仓", "count": 1, "legacy": true }
  ],
  "totals": { "lanes": 12, "nodes": 35, "edges": 4, "legacyEdges": 0, "emptyNodes": 5 }
}
```

- **`lanes`**：`id,label,summary,note,count,empty,i18nKey`；`count` = 该 lane **有真实数据的节点数**（空节点仍列在 `nodes` 供空态，但不让 lane 变“非空”）；`empty` = 无真实节点。
- **`nodes`**：`id`（旧 `c:*`，新 `n:*`）、`lane`、`kind`、`label`、`count`、`unit`（`count|dims|bytes`，少数含 `groups` 语义以 `meta` 注）、`display`、`status`（`ok|warn|empty`）、`empty`、`desc`、`hint`、`updatedAt`、`meta`。旧节点保留 `filter/samples`，可供旧 UI 点开样本；新节点不伪造 `samples`。**空/未启用节点**（如 `n:model:training`、`n:track:live`、`n:control:fallback`）仍返回：`count:0, empty:true, status:'empty'`，UI 应显示空态而不是隐藏或当成 0 条样本。特殊单位：`n:life:*`、`c:core→n:life:hot` 边是 bytes；`n:evidence:group:*` 是维度（8 组合计 73），不是记录数；`n:evidence:records` 才是记录数（1,300）。
- **`edges`（新语义边，仅真实 count>0）**：`from,to,relation,label,count,(unit?)`；`relation` 枚举：
  - `based_on`：决策/模型基于模型或证据（如 `c:decision→n:model:active` 仅当最近 trace 有 `model.valid=true`；`n:model:v3→n:evidence:*` 仅当 v3 模型含 evidence；`n:model:active→n:evidence:*` 仅当当前部署真的用 evidence）；
  - `produced`：纸面账本产生平仓/开仓（`n:track:paper→c:close` count=账本 trades；`→c:open` count=session.opens，只有真实 >0 才有）；
  - `reviewed_by` / `retained_by`：如核心资产落在 hot（`c:core→n:life:hot`，count=hot bytes，`unit:'bytes'`，仅当 `c:core` 存在）；
  - `governed_by`：`n:trace:ring→n:control:mode`（count=最近样本中带 arbitration.mode 的 trace 数）；
  - `evaluated_by`：`n:model:v3→n:evo:rounds`（count=自进化轮数）；
  - `traced_by`：`c:decision→n:trace:ring`（count=trace 行数）。
  - **没有数据的边不输出**（例如当前 active fullmarket v2 不用 73 维 evidence，所以没有 `n:model:active→n:evidence:*`；model.valid 全 false 时没有 `c:decision→n:model:active`）。旧六阶段内部的旧关系边在 `legacyEdges`（`from,to,label,count`，中文关系如“触发/持仓/提炼”），供新 UI 以次要样式画原图；不在 `edges` 的枚举里混用。
- **旧六阶段**：lane id 仍为 `market,decision,execution,review,experience,evolution`，节点 `c:*` 原样进入 `concept.nodes`；新节点可连到它们；旧顶层 `lanes/nodes/edges/totals/quality` 与 `legacy` 仍是旧结构，旧 UI 不会因新 lane/新边而崩。

## 4. 节点清单（lane → 节点 → 真实来源）

| lane | 新节点（id / 含义） | 来源与口径 |
| --- | --- | --- |
| models 模型与接入 | `n:model:active` 当前部署（count 1/0，meta version/family/paramCount/threshold/allEvidence）；`n:model:all` 模型总数（ready/archived/v3）；`n:model:v3` v3 模型数与含 73 维 evidence 数；`n:model:training` 训练队列（jobs/running；空态 0）；`n:model:external` 导入/注册数 | `buildModelCatalog`（deploy/registry/report/fullmarket 扫描）；v3 可用性来自 `capabilities.v3` |
| control 控制模式 | `n:control:mode`（`model_primary` 等，中文标签）；`n:control:engine`（engine/enabled/mode）；`n:control:fallback`（autoFallback/fallbackEngine/stalePolicy；关闭时为空节点，status warn）；`n:control:conflicts`（最近 trace 的 `arbitration.conflict != none`）；`n:control:flat`（最近 trace `fallback=flat` 数） | config + `yuanxi/arbitration` 控制模式表；trace 最近样本（≤500）；`CONTROL-MODES.md` 的 9 个 id（legacy + 8 模式） |
| evidence Evidence Fabric | 8 个 `n:evidence:group:<id>`（count=维度：calibration 10/event 10/evolution 9/fills 6/global 8/history 8/memory 14/narrative 8，合计 73）；`n:evidence:records`（1,300 条/24 种）；`n:evidence:tail`（尾段 14,104 格，mask 5.2%）；`n:evidence:findings`（10）；缺审计时 `n:evidence:missing` 空态 | `Project-YUANSHI/data/yuanxi-macro/evidence/audit.json`（`evidence_groups`、`records.by_kind`、`coverage.tail_since_2026_12_04`、`coverage.now`、`findings`） |
| lifecycle 数据生命周期 | `n:life:hot/warm/cold/archive/backup`（bytes；`unit:'bytes'`，display MB/KB）；`n:life:lastRun`（runs/时间/mode/errors/warnings/backup/archived 摘要）；缺失 → `n:life:missing` | `state/retention/status.json`（tiers/summary/backup/runs）；不改状态、不触发 retention |
| decisionChain 决策链 | `n:trace:ring`（count=全部 trace 行数、bytes、updatedAt）；`n:trace:explain`（带 title/reason/reasonCode）；`n:trace:blocked`（blocked/data_degraded） | `state/yuanxi/decision-traces.jsonl`；最近样本聚合（≤500）+ 最近 20 摘要 |
| dualTrack 双轨 | `n:track:paper`（count=账本 trades；meta equity/positions/trades/opens/sessionTrades/sessionStatus/runId/goals）；`n:track:live`（count=1 仅 liveEnabled，否则空态；meta mode/liveEnabled/liveReady/venue/reasons） | `state/paper.json`、`session`/`catalog.current.session`、`catalog.current.trading`；**只读，不启动/停止任何会话** |
| market/decision/execution/review/experience/evolution（旧） | 原 `c:*` 节点（`c:decision`、`c:open`、`c:close`…）；另在 evolution lane 增 `n:evo:rounds`（3）、`n:evo:rejected`（3）、`n:evo:lineage`（6 行） | `memory.db` 旧 `conceptGraph`（经 `conceptGraph(db)` 缓存）；自进化来自 `fullmarket-state/evolution/evolution_report.json` + `lineage.jsonl` |

**没有硬编码旧值**：4 币/宏观 100000 等旧常量不在 builder 中；universe/active/paper/loop/evidence/evolution 都来自实时 state。旧概念图里若有旧节点，按 `c:*` 实际数量显示；不额外保留“4 币”文字。

## 5. `thirdPerson` 字段

```jsonc
{
  "version": "yuanshi.evolution.v2",
  "generatedAt": "…",
  "summary": "系统当前：engine=macro，部署 ys-macro-fullmarket-…（fullmarket）；controlMode=model_primary…",
  "currentState": {
    "engine": "macro", "controlMode": "model_primary", "effectiveControlMode": "model_primary",
    "autoFallback": false, "fallbackEngine": "flat", "stalePolicy": "flatten",
    "tradingMode": "paper", "liveEnabled": false, "liveReady": false, "liveReasons": ["…"],
    "activeModel": { "version": "…", "family": "fullmarket", "featureSet": "market", "paramCount": 516484, "threshold": 0.14326604, "allEvidence": false },
    "activeLoop": { "alive": true, "pid": 6420, "kind": "fullmarket", "modelVersion": "…", "target": "paper", "ticks": 1, "nextTickAt": "2026-12-18T16:03:00.000Z", "lastError": null },
    "paper": { "equity": 5.9811823, "positions": 0, "trades": 2, "opens": 0, "sessionStatus": "running", "runId": "…", "goals": { "profitPct": 3, "lossPct": 2, "hours": 168, "maxTrades": 40 } },
    "data": { "universeCount": 172, "covered": 172, "degradedNotes": 114, "failedNotes": 0, "blockedTraces": 189 },
    "evidence": { "groups": 8, "dims": 73, "records": 1300, "tailCells": 14104, "tailMaskRate": 0.0520, "nowCells": 172, "nowMaskRate": 0.5525, "findings": 10, "activeModelUsesEvidence": false },
    "evolution": { "rounds": 3, "accepted": 0, "rejected": 3, "activeAfterRound": "ys-macro-v3_all-20261218-104323" },
    "trainingJobs": 0, "trainingRunning": 0,
    "v3": { "liveReady": true, "models": 5, "evidenceModels": 3, "reason": null },
    "modelCount": 11
  },
  "layers": [
    { "id": "data", "title": "全市场数据 / OKX", "titleKey": "cockpit.evolution.v2.layer.data", "role": "行情输入与覆盖",
      "status": "warn", "headline": "172 品种覆盖…", "metrics": [{ "label": "universe", "value": 172 }],
      "empty": false, "warnings": ["…"], "evidence": [{ "label": "…", "value": "…", "source": "last-snapshot + catalog.current" }] }
  ],
  "whatToWatch": [{ "id": "data_degraded", "severity": "error", "title": "数据降级阻断开仓", "detail": "…" }],
  "disclaimer": "第三视角只读展示当前系统…trace 仅用于解释与审计，尚未进入 v3 训练特征；65% 目标未达、不保证盈利。"
}
```

- **layers（固定顺序 10 个）**：`data`（全市场/OKX，universe、degraded notes、blocked traces）、`models`（active/家族/参数/阈值、v3 liveReady、训练队列）、`control`（engine/controlMode/fallback/conflicts/flat）、`evidence`（8 组 73 维、覆盖与 mask、findings、当前部署是否用 evidence）、`memory`（旧六阶段 totals/质量）、`evolution`（3 轮 accepted/rejected、lineage、activeAfterRound）、`execution`（paper 权益/仓位/成交/session + live 状态）、`retention`（tiers、lastRun、errors/warnings）、`trace`（trace 环、解释、blocked、model.valid）、`trainingRoom`（训练作业、自进化、v3）。每层字段：`id,title,titleKey,role,status:'ok'|'warn'|'error'|'empty'|'off',headline,metrics:[{label,value}],empty,warnings:string[],evidence:[{label,value,source}]`。
- **whatToWatch**（实时生成，当前含）：`data_degraded`（error；114 条 notes / 189 条 blocked）、`model_no_valid_signal`（warn；最近 300 条 trace model.valid 全 false：`model_unavailable`/`below_threshold`）、`evidence_not_used_by_active`（warn；active fullmarket v2 不用 73 维 evidence）、`evidence_sparse`（warn；尾段 mask 5.2%、快照 mask 55.2%、recent-only）、`evolution_rejected`（warn；3 轮 3 rejected）、`v3_live_ready_not_active`（info；v3 liveReady=true 但当前部署仍是 fullmarket v2，未自动切）、`live_disabled`（info；paper、无真实订单）、`training_idle`（info；训练队列 0）。条件不满足时该条不出现（例如 v3 未 ready 时改为 `v3_live_not_ready`）。
- **状态语义**：`warn` 是“需要知道但不等于故障”（数据降级、evidence 稀疏、门控拒绝）；`empty` 是缺数据/未启用；`error` 当前用于 data_degraded 阻断；`ok` 不是“模型有效/赚钱”，只是该项无异常。
- **i18n**：`titleKey` / `i18nKey` 为稳定 key（前缀 `cockpit.evolution.v2.layer.<id>` / `cockpit.evolution.v2.lane.<id>`）；`title/label/headline/warnings` 目前为中文直出，英文由 UI 用 key 映射（ui-dev 负责）。

## 6. 原始决策轨迹与训练/审计日志

- **数据流**：`state/yuanxi/decision-traces.jsonl`（每行 `d01.yuanxi.decision-trace.v1`，含 inputs/model/arbitration/risk/plan/execution/outputs/attribution；现 300 行、约 1.9 MB）。它是决策解释/审计环，不是交易账本，也不是 v3 特征。
- **`rawLog`**（`/memory/concept` 内）：`{available, kind:'decision-traces.jsonl', pathHint:'state/yuanxi/decision-traces.jsonl', count, bytes, updatedAt, recentLimit:20, recent:[…最新 20 条摘要，新的在前], stats:{sampleSize, actions, reasons, dataDegraded, modelUnavailable, belowThreshold, blocked, modelValid, modelPresent, highConf, conflict, fallbackFlat, withExplain, modeMatched}, export:{url:'/d01/api/memory/decision-log?format=jsonl&limit=500', defaultLimit:100, maxLimit:500, formats:['jsonl','json'], note}, note}`。
- **摘要白名单**：`id,ts,at,key,label,market,kind,live,profile,slotMs,title,action,reasonCode,reason,modelVersion,modelFamily,modelPresent,modelValid,modelDirection,highConf,confidence,threshold,fallback,conflict,controlMode,driver,blocked,blockReasons,outputAction,orderStatus,outputReason,orders,explain`。**不含** `inputs` 全量特征/盘口、完整 `outputs`、持仓明细、密钥；导出再包 `schema:'d01.decision-trace.summary.v1'`、`redacted:true`。
- **UI 建议（ui-dev）**：`决策轨迹` tab 改成「训练与审计日志」折叠/入口：显示 `rawLog.count`、最近 ≤20 条摘要（时间 + title + reason）、导出按钮（fetch export.url → Blob 下载；或复制 `jsonl`）、说明 `rawLog.note`；默认不拉 `/memory/trace`、不渲染原始事件流。若保留旧「决策轨迹」可放高级/只读旧入口；`/world/strategy/traces` 是策略演化轨迹，不动。
- **训练诚实口径**：**当前 trace 尚未进入 v3 训练特征**；v3 使用 Evidence Fabric 的聚合 evidence（8 组 73 维，其中 `decision`、`fills` 等来自历史决策/成交的聚合）与训练数据；raw trace 只保留为解释/审计/未来训练素材。日志不是“已用于训练”，也不把 `rawLog` 说成“训练集”。

## 7. 数据来源与只读边界

| 数据 | 路径/调用 | 说明 |
| --- | --- | --- |
| 模型/部署/loop/session/trading | `buildModelCatalog({stateRoot,config})` | 读 `state/yuanxi/macro/deploy.json`、`models/`、`live/{run,status}.json`、`model-registry/`、fullmarket research、session/paper；无写 |
| 配置/控制模式 | `state/config.json`（`yuanxi.engine/controlMode/autoFallback/fallbackEngine/stalePolicy`） | controlMode 缺省 `legacy`；`n:control:mode` 仅当 engine 或显式 control 存在才非空 |
| trace | `state/yuanxi/decision-traces.jsonl` | count=全量行数；聚合仅最近 ≤500；recent=最新 ≤20；不修改 |
| 自进化 | `<fullmarket-state>/evolution/evolution_report.json`、`lineage.jsonl` | 取 rounds/promoted/gate/activeAfterRound；缺 → 空态 |
| Evidence | `Project-YUANSHI/data/yuanxi-macro/evidence/audit.json` | 由 Evidence Fabric 审计生成；本视图只读，不运行审计；路径可用 `YUANXI_EVIDENCE_AUDIT`/`roots` 覆盖 |
| retention | `state/retention/status.json` | tiers/summary/backup/errors；只读，不触发 run |
| 纸面/快照 | `state/paper.json`、`state/session.json`、`state/last-snapshot.json` | equity/positions/trades、session、dataNotes/universe；缺 → null/空态 |
| 旧六阶段 | `conceptGraph(mem(), {from,to})` | 原 `quant/memory/query.js` 投影（缓存写 `memory_concept_graph` 是既有行为）；builder 本身不写 |

只读保证：`buildEvolutionView`/`readDecisionLog` 不写 state、不启动/停止 loop、不改 deploy、不发订单；测试用临时目录校验构建/导出前后文件字节不变。`/memory/concept/rebuild` 仍是旧 POST（重建旧六阶段缓存），不触发新 projection 写入。**不改默认 state；本轮不启动/重启应用；不 commit。**

## 8. 旧六阶段 → 新体系映射

| 旧六阶段 | 新视角下仍是 | 与新节点/层的真实连接 |
| --- | --- | --- |
| 市场输入 | 行情/状态/时效的旧事件聚合（`c:snapshot`、`c:inst:*`、`c:regime:*`） | 数据层（`data`）补 universe/降级/trace blocked；不把旧 4 币当当前 universe |
| 信号与决策 | 旧决策/策略/大脑事件（`c:action:*`、`c:brain`） | `n:model:active`/`n:control:mode` 解释谁在决定；`c:decision→n:model:active` 仅当 model.valid；`c:decision→n:trace:ring` traced_by |
| 风险与执行 | 旧开平仓/风控动作（`c:open/c:close/c:win/c:loss/c:risk`） | `n:track:paper→c:open/c:close`（真实 paper 计数 >0 才有）；`n:track:live` 空态；`risk.blockReasons` 摘要进 trace |
| 复盘 | 旧 review 事件（`c:review`） | 记忆层（memory）与 trace 解释；Evidence 的 review 记录（1 条）在 evidence records 口径；当前没有新→旧复盘边，不硬造 |
| 经验与验证 | 旧经验状态机（`c:exp:*`、`c:experiment`） | 记忆层统计；自进化 `n:evo:*` 是模型候选门控，不等于经验晋级；两者不混为一条边 |
| 核心与进化 | 旧 core/audit/lineage 节点（`c:core/c:audit/c:version`） | `n:evo:rounds/rejected/lineage` 放在同一 lane（自进化 3 reject）；`c:core→n:life:hot` 表示核心资产存于 hot（memory.db）的只读关系 |

## 9. 空态 / 缺数据 / 限制

- 缺文件：`evidence` → `n:evidence:missing` + evidence layer `empty` + warning；`evolution` → 0 轮、layer `empty`；`retention` → `n:life:missing`；`trace` → 0、`rawLog.available:false`；`paper` → equity/positions/trades `null`、execution 层 `empty`；catalog 失败 → active null、models 空、`catalogError` 字段透传。**所有缺数据返回 null/0/empty，不编造。**
- `n:model:active` 等空节点会保留（`keepEmpty`）以便 UI 显示空态；lane 的 `count` 只数非空节点，`empty` 按非空节点判断。
- `model.valid` 当前全为 false：`n:control:flat` 300（最近样本）和 `data_degraded` 189 并存；`c:decision→n:model:active` 边不存在。不要误读成“模型在交易”。
- `paper.equity` 5.9812 是当前主纸面账本真实权益（reset/历史运行后的值），非初始 100000；`session.opens/trades` 与 `paper.trades` 是两个口径（本轮 session 0/0，账本 2 笔历史成交），文档/UI 都保留区分。
- Evidence coverage 是 recent-only（历史段几乎全 mask）；audit 是 10:48Z 快照，随审计时点变化；`now` 172 格 mask 55.2% 与 tail 14,104 格 mask 5.2% 口径不同，不能混用成单一“覆盖率”。
- v3 状态是动态：审计时 `v3.liveReady=true`（live_v3.py 已就绪），但 active 仍是 fullmarket v2、v3 未验证/未切换；旧版“未就绪”时走 `v3_live_not_ready`。不要写死。
- 旧 `conceptGraph` 的 `c:*` 来自 memory.db 事件；当前内存决策数为 0（新引擎的决策在 trace/evidence，不走旧 memory 事件），因此旧六阶段很多 lane 为空是真实的，不是丢数据；新 lane 负责当前链路。
- `edges` 只表达可由真实聚合支撑的关系；没有 `c:review`/`c:exp:*` 到新层的边（没有可靠连接数据），不画装饰线。旧六阶段内部关系在 `legacyEdges` 保留。
- 65% 目标未达、模型无 edge/不保证盈利；本视图不改变任何交易/训练行为，不做营销展示。
- 旧 UI 兼容：top-level 旧字段不变；若旧 UI 仍渲染新 `concept` 以外内容，可能看不到新 lane——需 ui-dev 的 task-58 更新；本轮不改 `client.js`/`cockpit/client.js`。

## 10. 维护方式（新增模块时）

1. **新 lane**：在 `LANE_DEFS` 加定义（id/label/summary），在 builder 里 `add({id:'n:...',lane,kind,label,count,...})`；`empty` 由非空节点自动计算；不要直接往 lane 里写假 count。
2. **新节点**：`add({... keepEmpty:true })` 若需要空态；`count` 用真实数字；字节用 `unit:'bytes'`；维度用 `unit:'dims'`；`meta` 放结构化来源；`status:'warn'` 仅用于注意项；`updatedAt` 用真实 ISO 时间。
3. **新边**：用 `edge(from,to,relation,count,label)`，relation 必须是 7 个枚举之一；只有两端节点存在且 count>0 才输出；没有真实聚合就不加边；旧式中文关系留 `legacyEdges`。
4. **新第三视角层**：在 `LAYER_IDS`/`layers` 增加对象并补 `titleKey`、`metrics`、`warnings`、`evidence`；同时进 `currentState`/`whatToWatch`（仅当条件成立）；保持 10 层顺序，若增层同步本文与 UI/i18n。
5. **原始日志**：保持 `sanitizeTraceRecord` 白名单；任何新字段先确认不含完整特征/持仓/密钥；导出上限 500；`recent` 上限 20；不把 trace 写成训练已用。
6. **更新测试**：`tests/evolution-view.test.mjs` fixture 覆盖新 lane/节点/边、空态、无硬编码、rawLog 脱敏、只读；全量 `node --test`（排除旧 Windows symlink 环境用例）再跑。
7. **真实审计**：改完用隔离 state/只读真实 state 核对 `buildEvolutionView` 输出与 `state` 是否一致；不要为测试改默认 state。

## 11. 验证与文件

- 代码：`packages/d01-quant/quant/evolution-view.js`（builder/白名单/导出）；`packages/d01-quant/index.js` 接线路由；`tests/evolution-view.test.mjs` 6/6（concept v2、thirdPerson、rawLog 脱敏/导出、缺文件空态、只读、来源/文案）。
- 实测（只读真实 state）：`concept.lanes=12`、`nodes=35`、`edges=4`（`trace→control governed_by`、`v3→evidence tail/records based_on`、`v3→evo rounds evaluated_by`）；`thirdPerson.layers=10`；`whatToWatch` 8 条（data_degraded/model_no_valid_signal/evidence_not_used_by_active/evidence_sparse/v3_live_ready_not_active/evolution_rejected/live_disabled/training_idle）；`rawLog.count=300`、recent 20；导出 `limit=3` 返回 3 条脱敏摘要。数字随 state 变化，以接口返回为准。
- 未做/依赖：本轮**未改 UI**（`client.js`/`cockpit/client.js` 的 tabs/第三视角/日志折叠由 ui-dev task-58）；未截图演化新页；未切 v3/live；未改默认 state/loop；未 build/install/重启/commit。旧 `memory/concept/rebuild` 只重建旧六阶段缓存，不会重建本 projection（本 projection 每次实时只读构建）。
