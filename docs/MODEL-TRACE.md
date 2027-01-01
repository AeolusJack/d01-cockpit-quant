# 模型决策链 / 实时“思维链”后端 + 运行控制数据修复（task-50）

状态：已实现（后端 + API + 测试；UI 面板由 task-51/ui-dev 消费）。未 build/install/重启/commit/改默认 state。  
写范围：`packages/d01-quant/quant/yuanxi/trace.js`（新）、`quant/engine.js`、`quant/session.js`、`quant/config/execution/order-settlement` 只读调用、`packages/d01-quant/index.js`、`tests/yuanxi-decision-trace.test.mjs`、`tests/yuanxi-run-control.test.mjs`、`docs/MODEL-TRACE.md`。**未改 `client.js`（ui-dev）**；run-control 前端字段由 ui-dev 接（字段见 §5，已发 ui-dev/lead）。

---

## 1. 它是什么 / 不是什么（归因边界，必须如实展示）

**是**：一次模型判定的**可核查输入/输出/归因链**：
`输入摘要 → 模型原生输出 → 仲裁（task-46 真实 audit）→ 风控/计划 → 执行/成交/冷却 → 最终输出`。
每个数字/文本都能指到 D-01 的真实来源（快照 signal/plan、live forecast、orders.json、execution.json、reject-cooldowns.json、memory_core、world-events、paper.json、session.json、macro deploy/report）。

**不是**：
- **不是 LLM 内心独白 / 隐藏 chain-of-thought**。没有生成式“思考文本”；UI 文案建议用「决策链 / 可核查的输入输出链」，不要写“模型内心想法”。
- **没有 attention 权重**：
  - 旧 macro 4 币 / fullmarket v2：模型没有 attention 输出；
  - fullmarket v3：训练侧有 same-entry cross-asset attention（2 层 Transformer/4 heads），但 live forecasts/report **未导出权重**；D-01 运行时也拿不到；
  - 因此 trace 一律 `attention:{available:false, weights:null, reason:'not_supported_for_family'|'not_exported_in_live_forecasts'}`，**不伪造** heatmap/权重。
- **不造三分类概率**：macro/v2 的 live forecast 只有 `up` / `down` 二分类概率 → `probUp`/`probDown` 如实填，`probFlat=null`，`probSource:'binary_up_down'`；只有 signal/forecast 真带三分类字段才填 `probFlat` 并标 `trinary`。绝不 `1-up-down` 造 flat。
- **不造 evidence 覆盖数字**：D-01 状态里没有逐样本 train/val/test tail/sparse 覆盖；trace 只展示 feature contract 组维度（如 ALL 434 = 部分组 + evidenceDim 73，具体以 report 的 featureGroups 为准）与 report 若真有 `evidenceCoverage` 的摘要；否则 `available:false, coverage:null, coverageNote` 明确说明。不展示全量特征向量/逐特征值。
- **不展示密钥**：trace 不读取/不输出 token、apiKey、apiSecret、LLM key；测试断言 `SECRET_*` 不出现在响应 JSON。
- **legacy 不伪造仲裁数字**：没有 `item.control`（未配置 control mode）时 `arbitration.mode='legacy', legacy:true`，`agree/conflict/boost/classicVeto/modelVeto` 全为 `null`；只按旧 `signal.engine/direction` 标 `driver=model/classic/flat`。`classic` 未评估（fastPath）→ `inputs.classic=null`，不造经典分数。

---

## 2. 数据来源（字段 → 真实来源）

| trace 字段 | 来源 | 说明 |
|---|---|---|
| `inputs.price/lastBar/features.atr/barsQuality` | `snapshot.instruments[].price/lastBar/features/dataQuality` | snapshot 为最后 tick；`tickTs/snapshotAgeMs` 标年龄 |
| `inputs.market.{regime,worldScore,worldScale,worldBlock,flow}` | `item.regime`, `snapshot.market.world/flow`, `snapshot.core.{worldScale,worldBlock}` | session phase 由 `world/session.js sessionInfo('us')` 现算 |
| `inputs.worldEvents` | `world/events.js listEvents()` + `eventBias(key)` | 仅 confirmed 且 assets 匹配的最近 3 条；`score/count/confirmed` 为事件 bias 摘要 |
| `inputs.memory` | `memory_core`（instrument+regime 精确优先，否则 `*`） | `samples/winRate/expectancy/quality/constraints/updatedAt`；无记录 `available:false` |
| `inputs.experiences` | `memory_experiences` 最近 3 + 总数 | 全局近期经验（不按 symbol 过滤；表结构无 per-symbol 列） |
| `inputs.notes` | `notes.js listNotes` 按 symbol/assets 匹配 | 最多 2 条、text 截断 120；`matched/total` |
| `inputs.featureContract/evidence` | `models/catalog.mjs featureContractFor` + `state/yuanxi/macro/{deploy,report}.json` | 组维度/inputDim/evidenceDim/contractHash；coverage 仅 report 有才填 |
| `inputs.classic` | `item.signal.{baseNet,contributions}`、`item.control.{classicNet,classicDirection,classicConviction}`、`item.features` | top3 经典 contributions（排除 model row）；fastPath=true → null |
| `inputs.fastPath` | `item.fastPath` | 1h-only 模型快路径；经典未跑 |
| `inputs.llm` | `snapshot.config.llm.enabled`, `signal.{vetoed,llmAdjust,llmAdjustIgnored}` | 仅记录开关/veto/adjust，不是 LLM 推理 |
| `model.*` | `snapshot.yuanxi.status.forecasts`（macro live view）优先，其次 `item.yuanxi`/`item.signal`/`signal.forecast` | `probUp/Down/Flat, confidence, threshold, highConf, direction, conviction, net, size, modelNet, entryMs, validUntilMs, modelVersion, predictionId`；缺就 null |
| `model.family` | deploy/report `modelFamily/modelKind/featureContract/evidenceDim` + status | `macro` / `fullmarket_v2` / `fullmarket_v3` / `mtf` / `ys` / null |
| `model.attention` | 家族/契约判断 | 见 §1，恒 `available:false` |
| `arbitration.*` | `item.control`（task-46 真实 audit）+ `snapshot.config.yuanxi.control` 的参数 | `mode/driver/engine/modelValid/modelDirection/modelConviction/modelSigned/classicNet/classicDirection/classicConviction/agree/conflict/conflictAction/riskMultiplier/effectiveSize/fallback/modelLead/vetoed/classicUsed/modelUsed`；再加 config 的 `agreeBoost/conflictSize/classicVetoConviction/modelVetoConfidence`，`score/weights` 来自 audit |
| `risk.*` | `snapshot.core.{portfolio,worldScale,worldBlock,sessionRisk,sniperRisk}`, `snapshot.risk`(assess), `snapshot.frozen/frozenBy`, `item.dataQuality`, `item.control.riskMultiplier`, `position.{riskBudget,cappedBy,planExplain,bias,leverage}`, `config.sizing.riskPerTrade/bias` | `riskBudget` 仅持仓有；无仓给 `riskBudgetSource:'unavailable'` + 明确标注的 `riskBudgetEstimate=equity×riskPerTrade×effectiveBias`；`cappedBy/planExplain` 仅成交后真实存在，未开仓为 null |
| `plan.*` | `item.plan`, `item.tradePlan.{planId,decisionId}`, `position.*` | 持仓时 entry/stop/target 用实际持仓；未开仓用 signal plan；`planExplain` 仅持仓有 |
| `execution.order` | `orders.json`（`recentOrders`）该 key 最新一单 | clientOrderId/status/side/qty/filledQty/avgPrice/price/fees/fee/fills≤3/error/reason/reduceOnly/venue/history；`fee` 为逐笔 fee 求和（有则）；`slippageBps` 为 `avgPrice` vs `price` 推导并标注为推导值 |
| `execution.events` | `execution.json`（`recentEvents(200)`）该 key 最近事件 | trade/order/decision/risk/llm；note 截断 140；最多 5（ring 3） |
| `execution.cooldown` | `reject-cooldowns.json`（`listCooldowns` 只读，算 remainingMs） | active 才有对象；未写/未过期 → null |
| `execution.position/positionSource` | 当前 `paper.loadState()` + snapshot marks（`lastPrice`） | **实时账本**，不是旧 snapshot stats；`openedAt < session.startedAt` → inherited |
| `execution.session/counts` | 当前 `session.json`（`getSession()`） | trades/closedTrades/opens/positionsCount/maxTrades；positionsCount=账本全部持仓（含 inherited） |
| `updates` | 由 action + 最新 trade 事件推导，标注 `derived:true` | open: opensDelta=1；close: tradesDelta=1、equityDelta=lastTrade.pnl；hold/其他 deltas=null 不猜 |

`action` 判定优先级（`trace.js deriveOutcome`）：
1. 有持仓 → 本轮新开（`openedAt`/trade open 事件在 snapshot 附近）`open`；否则 `hold`（原因含止损/目标/信号方向）；
2. 最近 trade 事件为 close 且 ≤30min → `close`，`reasonCode` 按 `manual-close/stop-loss/take-profit/trail/risk-lock/flip/...` 映射；
3. 最新订单未终态 → `waiting(order_pending)`；最新订单 rejected/canceled/expired/unknown 且有 error → `rejected(order_rejected)`；
4. cooldown 活跃 → `cooldown`；
5. 会话非 running → `waiting(session_not_running)`；
6. 冻结/世界闸门/组合风险/风险监控 stop|freeze|derisk/数据降级/待回放 → `blocked`（`risk_frozen/world_block/portfolio_block/data_degraded/order_pending`）；
7. 模型 covered 但无有效信号 → 按 forecast.reason：`low_confidence→skip(low_confidence)`、`expired→skip(model_expired)`、`version_mismatch→skip(version_mismatch)`、`awaiting_live→waiting(awaiting_live)`、`no_forecast→waiting(no_forecast)`、`deploy_inactive/unsupported→blocked(model_unavailable)`；
8. 仲裁冲突/阈值：`blend below→skip(blend_below_threshold)`、`conflict strong/weak/aux_unavailable/veto→skip(conflict_flat)`、`classic_primary 经典 flat→skip(classic_flat)`、模型 flat→skip(model_flat)`、`classic_only/shadow_model 未达阈值→watch(below_threshold)`；
9. 信号达标（`|direction| long/short` + `conviction ≥ signal.threshold` + plan 存在）但无持仓：
   - 有最近 `not_executed` 决策 → `blocked(not_executed)`，reason 用执行日志原因；
   - 否则 → `blocked(not_opened)`，**诚实说明信号达标但账本无持仓/订单/成交**（可能最小手数/敞口/仓位上限/待回放），不冒充已开仓。
   
`reasonCode` 全集见 §3 示例/代码；UI 可按 code 做颜色/i18n，`reason` 为可直接显示的人话中文。

---

## 3. API

### `GET /d01/api/yuanxi/decision-trace`

Query：
- `symbol`（或 `key`）：可选；大小写不敏感；不传/`all` → 自动选（有持仓 → 有非 flat 信号 → 第一个）；响应 `selected` 返回实际标的。
- `limit`：recent 条数，默认 50，最大 200；ring 存储上限 300。
- `current=0`：可忽略（当前实现仍返回实时 current；只读/轻量）。

响应顶层：
```json
{
  "ok": true,
  "schema": "d01.yuanxi.decision-trace.v1",
  "generatedAt": 1766,
  "serverNow": 1766,
  "empty": false,
  "error": null,
  "message": null,
  "control": { "mode": "model_primary", "legacy": false, "label": "模型为主（可回退经典）", "labelEn": "Model primary (fallback)", "engine": "macro", "modelOwned": true },
  "model": { "activeVersion": "ys-macro-...", "family": "macro|fullmarket_v2|fullmarket_v3", "featureSet": "market|all|base", "featureContract": { "name": "all", "hash": "...", "version": null, "inputDim": 434, "evidenceDim": 73, "allEvidence": true, "groups": [{ "name": "market", "dim": 361 }, { "name": "evidence", "dim": 73 }] }, "threshold": 0.2, "coveredCount": 4, "signalsCount": 2, "stalePolicy": "flatten", "attention": { "available": false, "weights": null, "reason": "..." }, "attribution": "model_output_only" },
  "attribution": { "kind": "auditable_io_chain_not_llm_cot", "modelOutputOnly": true, "attentionAvailable": false, "notes": ["..."] },
  "snapshot": { "ts": 1766, "ageMs": 1234, "stale": false },
  "selected": "AMZNUSDT",
  "current": { "...Trace..." },
  "symbols": [{ "key": "AMZNUSDT", "label": "AMZN", "action": "hold", "reasonCode": "position_open", "direction": "long", "driver": "model", "engine": "yuanxi", "ts": 1766, "slotMs": 1765, "reason": "...", "hasPosition": true, "positionSide": "long", "confidence": 0.25, "threshold": 0.2, "controlMode": "model_primary", "lastTradePnl": null }],
  "recent": [{ "...Trace..." }],
  "limits": { "ringMax": 300, "maxLimit": 200, "limit": 50, "returned": 12, "symbols": 18, "current": 1, "ringStored": 12 },
  "retention": { "ringPath": "yuanxi/decision-traces.jsonl", "ringMax": 300, "maxAgeHours": 24, "stored": 12, "active": 12, "oldestAt": 1766, "newestAt": 1766, "managedBy": "trace-ring", "trackKey": "tracks.decisionTraces", "trackRetention": "hot-only; never trimmed or compressed by data-retention", "note": "..." },
  "errors": []
}
```

空态（无 snapshot）：`{ok:true, empty:true, error:null, message:'还没有盘面快照（等待首次 tick / last-snapshot.json 可读）', control, model, attribution, selected: requested|null, current:null, symbols:[], recent:[...ring(若 symbol 过滤)], limits, retention, errors}`。  
错误（路由 catch）：`{ok:false, schema, code:'trace_unavailable', error:'trace 不可用：...', generatedAt, serverNow, empty:true, control:null, model:null, attribution:null, selected:null, current:null, symbols:[], recent:[], limits, retention:null, errors:[...]}`。HTTP 仍 200 JSON（同现有 endpoint 风格）；内部单标的构建失败不会整体 500，会生成一条 `action:'waiting', reasonCode:'other'` 的错误 trace 并继续其他标的。  
指定不存在的 `symbol`：`ok:true, current:null, recent:[]（该 symbol）, selected: symbol, message:'当前快照没有 XXX...'`，`symbols` 仍返回全部。

### Trace 示例（节选；完整字段见实现/`tests/yuanxi-decision-trace.test.mjs`）
```json
{
  "schema": "d01.yuanxi.decision-trace.v1",
  "id": "trc_9b3c1d2e4f5a6b7c",
  "ts": 1766, "asOf": 1766, "tickTs": 1765, "snapshotAgeMs": 1000,
  "slotMs": 1764000000000, "profile": "12h|1",
  "key": "AMZNUSDT", "label": "AMZN", "market": "us", "kind": "perp",
  "action": "open", "reasonCode": "entry", "reason": "做多 AMZN：最终 conviction 0.60 ≥ 阈值 0.24；模型驱动（ys-macro-test）",
  "live": true,
  "inputs": {
    "price": 260.18,
    "lastBar": { "ts": 1765, "open": 259.5, "high": 261.2, "low": 258.4, "close": 260.18, "volume": 1234 },
    "barsQuality": "live",
    "market": { "regime": "trendUp", "regimeLabel": "趋势上行", "worldScore": 0.2, "worldScale": 1.15, "worldBlock": false, "session": { "market": "us", "phase": "open", "localTime": "10:00", "riskMult": 1, "thresholdMult": 0.9, "netMult": 1.05 }, "flow": { "score": 0.11, "breadth": 0.6, "side": "inflow", "sniperRisk": "低" }, "breadth": 0.6 },
    "worldEvents": { "score": 0.28, "count": 1, "confirmed": 1, "top": [{ "id": "ev_x", "title": "AMZN 财报超预期", "layer": "industry", "direction": "bullish", "probability": 0.7, "horizon": "1-3m", "confirmed": true }] },
    "memory": { "available": true, "regime": "trendUp", "exact": true, "samples": 12, "winRate": 0.58, "expectancy": 0.002, "quality": "ok", "constraints": ["控制单笔风险"], "updatedAt": 1765 },
    "experiences": { "total": 1, "recent": [{ "id": "exp_1", "title": "趋势回踩经验", "status": "validated", "updatedAt": 1765 }] },
    "notes": { "matched": 1, "total": 1, "recent": [{ "id": "note_1", "ts": 1765, "text": "AMZN 财报后趋势延续，但注意仓位。", "tags": ["test"] }] },
    "evidence": { "available": false, "source": "model_report_contract_only", "featureGroups": [{ "name": "market", "dim": 361 }, { "name": "evidence", "dim": 73 }], "evidenceDim": 73, "allEvidence": true, "inputDim": 434, "coverage": null, "coverageNote": "D-01 状态未持久化逐样本 evidence 覆盖...仅展示契约组维度/evidenceDim/report 可得摘要，不伪造覆盖数值。", "note": "..." },
    "featureContract": { "name": "all", "featureSet": "all", "hash": "abc123", "version": null, "inputDim": 434, "evidenceDim": 73, "allEvidence": true, "groups": [{ "name": "market", "dim": 361 }, { "name": "evidence", "dim": 73 }] },
    "classic": { "direction": "long", "conviction": 0.52, "net": 0.52, "threshold": 0.24, "regime": "trendUp", "topContributions": [{ "id": "trend", "family": "trend", "direction": 1, "side": "long", "score": 0.52, "weight": 1, "strength": 0.4, "reason": "trendRiding" }], "contributionsCount": 1 },
    "fastPath": false,
    "llm": { "enabled": false, "vetoed": false, "adjust": null, "adjustIgnored": null }
  },
  "model": { "present": true, "valid": true, "covered": true, "version": "ys-macro-test", "family": "fullmarket_v3", "predictionId": "macro_12h_test_AMZN", "direction": "long", "conviction": 0.6, "net": 0.6, "size": 0.45, "modelNet": 0.5, "confidence": 0.25, "threshold": 0.2, "highConf": true, "probUp": 0.7, "probDown": 0.3, "probFlat": null, "probSource": "binary_up_down", "entryMs": 1764000000000, "validUntilMs": 1764014400000, "stale": false, "staleReason": null, "attention": { "available": false, "weights": null, "reason": "not_exported_in_live_forecasts", "note": "..." }, "attribution": "model_output_only", "note": "..." },
  "arbitration": { "mode": "model_primary", "legacy": false, "engine": "yuanxi", "driver": "model", "classic": { "direction": "long", "conviction": 0.6, "net": 0.6, "threshold": 0.24 }, "model": { "direction": "long", "conviction": 0.6, "signed": 0.5, "modelNet": 0.5 }, "agree": "agree", "conflict": "none", "conflictAction": "flat", "agreeBoost": 1.2, "conflictSize": 0.5, "classicVetoConviction": 0.5, "modelVetoConfidence": 0, "riskMultiplier": 1.2, "effectiveSize": 0.54, "score": null, "weights": null, "fallback": null, "modelLead": false, "vetoed": false, "llmAdjust": null, "llmAdjustIgnored": null, "summary": "模型为主 + 经典辅助；模型驱动；同向一致，加成 ×1.20" },
  "risk": { "riskBudget": 800, "riskBudgetSource": "position", "riskBudgetEstimate": null, "riskPerTradePct": 1, "bias": 1.2, "configBias": 1, "riskMultiplier": 1.2, "effectiveBias": 1.2, "cappedBy": "symbol", "atr": 2.1, "leverage": 10, "portfolio": { "ok": true, "block": false, "scale": 1, "notional": 0, "notionalPct": 0, "heat": 0, "heatPct": 0, "limits": { "maxHeatPct": 8, "maxPortfolioNotionalPct": 150 }, "reasons": [] }, "world": { "score": 0.2, "scale": 1.15, "block": false, "blockReasons": [] }, "frozen": false, "frozenBy": null, "sessionRisk": 1, "sniperRisk": "低", "riskMonitor": { "group": "neutral", "level": "low", "action": "off", "summary": "未触发风险规则", "triggers": [] }, "blockReasons": [], "explain": ["..."] },
  "plan": { "present": true, "source": "position", "direction": "long", "entry": 260.18, "stop": 255.5, "target1": 267, "target2": 273, "stopDistance": 4.68, "atr": 2.1, "leverage": 10, "planId": "plan_test", "decisionId": "decision_test", "planSource": "bias", "explain": ["..."], "planExplain": ["..."], "reference": false, "note": "..." },
  "execution": { "session": { "runId": "run-trace-test", "status": "running", "startedAt": 1764000000000, "trades": 0, "closedTrades": 0, "opens": 1, "positionsCount": 1, "maxTrades": 40, "goals": { "profitPct": 3, "lossPct": 2, "hours": 24, "maxTrades": 40 }, "asOf": 1766, "serverNow": 1766 }, "position": { "side": "long", "qty": 0.03, "entry": 260.18, "lastPrice": 260.18, "mark": 260.18, "unrealised": 0, "pnl": 0, "stop": 255.5, "target1": 267, "openedAt": 1764000001000, "inherited": false, "riskBudget": 800, "cappedBy": "symbol", "planExplain": ["..."], "bias": 1.2 }, "positionSource": "this-run", "order": { "clientOrderId": "d01open1", "status": "filled", "side": "BUY", "qty": 0.03, "filledQty": 0.03, "avgPrice": 260.22, "price": 260.18, "fee": 0.0312, "slippageBps": 1.54, "fills": [{ "qty": 0.03, "price": 260.22, "fee": 0.0312, "currency": "USDT" }], "error": null, "reason": "entry", "reduceOnly": false }, "events": [{ "ts": 1765, "kind": "trade", "action": "open", "status": "filled", "price": 260.18, "qty": 0.03, "pnl": null, "reason": "regime:trendUp" }], "cooldown": null, "lastTrade": { "ts": 1765, "action": "open", "side": "long", "qty": 0.03, "price": 260.18, "pnl": null, "fee": 0.31, "reason": "regime:trendUp", "status": "filled" }, "counts": { "opens": 1, "trades": 0, "closedTrades": 0, "maxTrades": 40, "positionsCount": 1 }, "note": "..." },
  "outputs": { "action": "open", "direction": "long", "size": 0.45, "open": true, "orderStatus": "filled", "reasonCode": "entry", "reason": "做多 AMZN：..." },
  "updates": { "derived": true, "note": "...", "positionBefore": "flat", "positionAfter": "long", "positionChanged": true, "opensDelta": 1, "tradesDelta": null, "equityDelta": null },
  "attribution": { "kind": "auditable_io_chain_not_llm_cot", "modelOutputOnly": true, "attentionAvailable": false }
}
```
> 上例中 `risk.effectiveBias` 是“持仓 bias”或“config bias × riskMultiplier”；`riskBudgetEstimate` 只在未持仓时给、并明确是估算（实际 riskBudget 由 `paper.sizeEntry`/风险核在成交时决定）。

### Ring
- 文件：`<stateDir>/yuanxi/decision-traces.jsonl`（API 只暴露相对 `yuanxi/decision-traces.jsonl`，不暴露绝对用户路径）。
- 上限：**300 条 / 24h**（`TRACE_RING_MAX=300`, `TRACE_MAX_AGE_MS=24h`）；`readRing` 读取时按 `ts` 去重并 newest-first，超龄读时过滤（不改文件）；writer 每次 append 读旧 ring、裁到最新 300、清超龄并原子写 tmp+rename。
- 写入时机：**只在真实 tick 结束** `recordDecisionTraces(lastSnapshot)`（engine `buildSnapshot` 末尾 `if (tick)`，try/catch 不让 trace 失败影响交易）；`traceView`（GET）只读、不写 ring；测试断言 GET 后 ring 条数不变。
- 去重键：`(slotMs, profile, key, version, controlMode, action)` → `id='trc_'+sha1(...).slice(0,16)`；同一 slot 同一 action 重复 tick 不追加；action 变化（如 hold→close/open）或 slot 变化才新增。ring JSONL 每条是 §3 的 Trace（ring 记录时 `execution.events`≤3、`fills`≤2、无 history，body 略小）。
  - 注：`slotMs` 优先取模型 `entryMs`/`status.macro.slot`；无模型时取 15 分钟桶；`profile` 取 forecast/profile/`status.macro.profile`（如 `12h|1`）。`controlMode` 取 `item.control.mode` 否则 `'legacy'`；`version` 取 signal/yx/forecast 真实版本否则 null。
- 重启可读；损坏行跳过；文件不存在视为空。
- 保留协调（task-49/collector-dev，已落盘）：`state/yuanxi/decision-traces.jsonl*` 是 **trace-ring 自管 hot**；retention **不裁剪/不 gzip/不移走**，只在 `retentionStatus().tracks.decisionTraces`（及 hot 统计）反映：`{path:'yuanxi/decision-traces.jsonl', exists, bytes, rows, ringMax:300, maxAgeHours:24, managedBy:'trace-ring', retention:'hot-only; never trimmed or compressed by data-retention'}`。trace 响应 `retention` 自报 `{ringPath, ringMax, maxAgeHours, stored, active, oldestAt, newestAt, managedBy, trackKey:'tracks.decisionTraces', trackRetention, note}`（不依赖 retention 模块，读 API 不耦合）；UI 可同时读 `/storage/retention` 的 `tracks.decisionTraces` 与 trace 的 `retention`。

---

## 4. 运行控制数据修复（后端）

### 4.1 manual close → `session.trades`
根因：`/close` → `engine.closePaper` → `closeEverything` 只记录 trade 事件/平仓，**从未 `noteTrade()`**；tick 自动平仓在 `buildSnapshot` 的 `events` 循环里 `noteTrade()`，所以只有自动平仓会计数。
修复：
- `session.js` 新增 `noteTrades(count=1)` / `noteOpens(count=1)`：**只有 `status==='running'` 才写**；count≤0/停止 → no-op。
- `engine.closeEverything` 在实际 `closed.length` 笔平仓后 `noteTrades(closed.length)`；`closePaper` 走的正是它。
  - `/close?key=`（`manual-close`）running → `trades +1/笔`（paper、live 立即成交均适用；`open` 不变）。
  - `closeEverything` 只被 `closePaper` 与 tick 的 `session-stop` exitPolicy flatten 调用；**tick 自动平仓不经过它**（`paper.step` 的 `events` 循环 `noteTrade()`），因此不双计。
  - session stop 后 flatten（`/stop`、`/autotrain/stop`、activation/rollback）都是**先 `stopSession` 再 `closePaper`** → `noteTrades` no-op，**不计入本轮**（口径：本轮已平仓只统计 run 停止前/运行时发生的平仓；停止后的清理平仓不算）。
- live 异步成交：`submitProposal` 返回已成交 trade 时计入 `closed`；若挂单未立即成交，`trades` 等成交回报。下一 tick 开头的 `replayOrders(state)` 会结算 pending close/open，我们捕获 replay 前后 `state.trades.length` 与 `positions` 差异：`noteTrades(replayedClosed)` / `noteOpens(replayedOpened)`（同样仅 running 生效）——晚到的成交也只计一次（此后 `paper.step` 不会把它当新事件）。
- 风控减仓/落袋（risk `derisk`/`lock` 部分平仓）不经 `paper.step` 的 `events`、也不经 `closeEverything`：在 engine 的 risk 处置循环里按实际 `touched` 笔数 `noteTrades(touched)`（每笔成交一次，不双计）。tick 的 `paper.step` 全平/止损/止盈/trail/flip 仍在 `events` 循环 `noteTrade()` 一次。汇总：**本轮已平仓 = 手动 `/close` + tick 自动全平 + 风控部分平仓 + replay 晚到成交**；停止后 flatten 不计。
- **历史欠账修复（syncTrades，默认实盘下一轮 tick 生效）**：`session.js` 新增 `syncTrades(count)`（仅 running、只升不降、不动 opens）。`buildSnapshot` 在 `markEquity` 之前用当前账本重算：`closedThisRun = current.trades.filter(closedAt >= session.startedAt).length`；若 `closedThisRun > session.trades` → `syncTrades(closedThisRun)`。因此 task-50 之前手动平仓没计数的运行中 session（如当前 47df…：`paper.trades` 有 1 笔 `manual-close`，closedAt 1797587247400 ≥ startedAt 1797582956158，而 session.trades=0）在**新代码第一次 tick** 会恢复 `trades=1`、`opens=2`、`positionsCount=1`；因为放在 `markEquity` 前，恢复后的 trades 同一 tick 可触发 `maxTrades`。stop 后的 session 不会被改写；已正确计数的 live counter 不会被再叠加（只升到账本可证数，不双计）。
- 无 session / stopped / idle：`closePaper` 正常平仓，`noteTrades` no-op，不崩、不虚增。
- `trades` 口径 = **本轮已平仓笔数**（含手动 `/close`；不含开仓中；不含 stop 后 flatten）；`opens` = 本轮开仓次数（含已平/仍持有）；`positionsCount` = 当前账本全部持仓（含 inherited）；`inheritedPositions` = 本轮开始前已开的仍在持仓；`runPositionsCount = positionsCount - inheritedPositions`。  
- `maxTrades` 是**已平仓上限**：`session.markEquity` 在 `trades >= goals.maxTrades` 时以 `reason:'trades'` 停止（manual close 也计入，因此手动平仓也可能触发 trades 目标）；UI 文案可写“已平仓（含手动）/ 上限”。

### 4.2 progress / session 新字段（fresh，不陈旧）
`session.progressOf(session, equity, {positionsCount, inheritedPositions, now})` 返回（running 才有）：
```
{
  changePct, profitTargetPct, lossLimitPct, progressToProfit, progressToLoss, plannedHours, extreme,
  startedAt,        // = session.startedAt
  asOf, serverNow,  // = now（服务端毫秒，传入/本次计算时间）
  elapsedHours,     // = (now - startedAt)/3600000，现算
  trades, closedTrades, // 相等：本轮已平仓（含 manual）
  opens,
  positionsCount,   // 当前账本全部持仓
  inherited,        // 本轮开始前已有持仓数
  runPositionsCount,// = positionsCount - inherited（本轮开的仍持有）
  maxTrades
}
```
`session.sessionView(session, {positionsCount, inheritedPositions, now})` 保留原 session 全部字段并加：`closedTrades(=trades)`、`positionsCount`、`inheritedPositions`、`runPositionsCount`、`asOf`、`serverNow`（不写 session 文件，纯视图）。
- 当前场景（session startedAt 16:35:56、opens=2、手动平 1 笔、仍持 1 仓）修复后：`session.trades=1, closedTrades=1, opens=2, positionsCount=1, inherited=0, runPositionsCount=1, maxTrades=...`；`progress.trades=1`。默认实盘下一轮 tick 由 syncTrades 从 `paper.trades` 恢复；之后每次 snapshot/close 的 fresh 投影立即可见（无需重启/无需等历史回填前的手动操作）。
- `/snapshot`（`tick` 非 1 或非 writer 的 **cache / last-snapshot 路径**）不再原样返回缓存 progress：现在调用 `freshSessionView(now)` → engine `runControlView({now})`，用**当前 session + 当前 paper 账本 + 最新 marks** 重算 `session`、`progress`、`stats`，覆盖 cached 的旧值；`ts` 仍是最后 tick 的 snapshot 时间（新增顶层 `serverNow: now`、`sessionAsOf: now`；`progress.asOf/serverNow=now`）。这样即使 lastGood 是旧 session 的缓存，运行控制也不会停在旧 startedAt/100000/1.46h。
- `buildSnapshot`（tick）同样写 `session: sessionView(...)`、`progressOf(...)`（fresh now）、顶层 `serverNow`；`progress.inherited` 等与新口径一致。
- `/close` 响应：`{ok:true, trades:[...], stats, session(view), progress, serverNow}`（立即给 fresh 投影）；`/session` 响应新增 `{progress, serverNow}` 且 `session` 为 view、`stats` fresh（`equity` 字段保留）。`/snapshot` 无 cached 且非 writer 的等待态仍返回空 instruments + session + error（无 progress）。
- `/snapshot?tick=1` 仍走 `quantSnapshot({tick:true})`（原有序列化/防抖不变）。

---

## 5. 测试与验证

```powershell
$node = 'C:\Users\peng\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
& $node --test tests/yuanxi-decision-trace.test.mjs tests/yuanxi-run-control.test.mjs
& $node --test tests/*.test.mjs   # 全量（除旧 Windows symlink EPERM）
```

`tests/yuanxi-decision-trace.test.mjs`（8 tests）：
- legacy model primary open 全链路：真实 inputs（price/lastBar/regime/world/flow/events/memory/notes/experience/evidence/featureContract/classic/fastPath/llm）→ model（binary up/down、`probFlat=null`、confidence/threshold/highConf/version/family）→ legacy arbitration（不编造 conflict/boost）→ risk/plan/position/order/events/fills/fee/slippage/cooldown/counts/updates → attribution；断言密钥不泄漏、GET 不写 ring、ring 路径/上限。
- 无持仓达标但无执行记录 → `blocked/not_opened`；有 `not_executed` 决策 → `blocked/not_executed`（不冒充 open）。
- 控制矩阵：`model_primary_classic_aux` agree（riskMultiplier 1.2/effectiveSize .54）/冲突 flat；`blend` 低于阈值（score/weights/conflict）；`classic_primary_model_aux` 冲突 flat/agree（classic 驱动 + 加成）；`model_primary` fallback classic（model stale 仍经典驱动/回退、不 closeOnly）；`classic_only` 观察；`model_only` stale。
- forecast 状态：low_confidence / expired / version_mismatch / awaiting_live / no_forecast / deploy_inactive → action/reasonCode/staleReason，fastPath classic=null。
- 执行状态：cooldown、rejected/pending order、manual close（action close/trades=1/lastTrade/updates）、stopped session、frozen/world/portfolio/data blocks。
- ring：同键去重、action/slot 变化追加、cap 300、24h 读过滤、recent 过滤/limit、自动选 current、无效 symbol、空态；GET 不追加。
- 源码：index 路由/参数、engine tick hook、trace 只写一次 ring。

`tests/yuanxi-run-control.test.mjs`（5 tests）：
- `progressOf`/`sessionView` 新字段与默认（running/stopped/不写 session）。
- running manual close → trades+1、opens 不变、positionsCount/equity 一致；tick `paper.step` events + `noteTrade()` 一次 → trades+1；已平 key 再 closePaper 不重复；剩余持仓再 closePaper +1。
- stop 后 flatten（session-stop / model-activation）不计；无 session 不崩。
- manual close 计入 maxTrades → 下一次 `markEquity` 以 `trades` 停止。
- 旧 last-snapshot + 当前 session/paper → `runControlView` 的 progress 为 fresh（startedAt/asOf/serverNow/elapsedHours/trades/opens/positions/equity）；index 源码断言 `/snapshot` cache、`/close`、`/session` 用 fresh 投影，engine close/replay/events 计数点。

全量：571+ tests（含本任务 13 个新用例）除既有 Windows symlink `import-export.test.mjs` 外通过；`bundle-client --check` 由 ui-dev/activation-dev 的 client 改动决定（本任务不改 client）。**未对默认 state 做任何写入**（测试全部临时 `D01_STATE_DIR`）。

---

## 6. 限制 / 未做 / 风险

- **无 SSE/stream**：当前用 5s 轮询 `GET /yuanxi/decision-trace`（快照快、ring 读有缓存语义）；`/stream` 未做。
- **无 clear 端点**：ring 自管 300/24h，自动裁剪；如需手动清空可后加 POST（本次未做）。
- **不是每次 tick 都保留所有 172 标的的全历史**：ring 是按 slot/key/action 去重的最近 300 条摘要；`current` 实时给所有当前标的（`symbols` 摘要）但只对选中 symbol 返回完整 Trace（`current` 单条）；`recent` 默认 50 条（≤200）。
- **证据/注意力**：v3 attention 未导出（训练侧才有）；evidence 逐样本覆盖未在 D-01 持久化；trace 只给契约组维度/报告摘要，不展示全量向量。若未来 live 推理导出 attention/evidence coverage，可在此 schema 上增量填 `available:true/weights`，无需改 UI 结构。
- **`probFlat`**：macro/v2 是 up/down 二分类；只有支持三分类的模型才填；UI 不要把 null 当 0。
- **`riskBudget`/`cappedBy`/`planExplain`**：只有实际持仓才有真实值；未开仓 `riskBudgetEstimate` 是明确估算（equity×riskPerTrade×effectiveBias），实际值以成交后的 `paper.sizeEntry`/风险核为准。`slippageBps` 由 `avgPrice` vs 委托 `price` 推导（无逐笔基准时）；`fee` 由 fills 求和（若都有 fee）。
- **`updates`** 不是逐 tick diff：由最新 trade 事件/action 推导（`derived:true`）；无事件时 delta=null，不猜。
- **action 优先级**：例如持仓存在时 `hold` 优先于最近 close 事件（正常不会同时）；`newPosition` 以 `openedAt`/open 事件在 snapshot 附近判断，可能因 snapshot 间隔/迟到在边缘显示 `hold` 而非 `open`；`recent` ring 仍保留首次 open 的条目。
- **`blockReasons`** 覆盖 world/portfolio/frozen/risk monitor stop|freeze|derisk/data degraded/recovery blocked；paper.step 内部最小手数/仓位上限等未全部回传（`not_opened` reason 明确说“见执行日志/可能原因”，不编造具体数字）。若 `logDecision not_executed` 有记录，会优先展示其真实原因。
- **`session.trades` 与 maxTrades**：手动平仓计入 maxTrades（见 §4.1），可能让运行更早以 `trades` 结束；这是有意的口径（“已平仓”=本轮真实已平仓，含 manual），UI 文案需写清（ui-dev）。
- **live 异步平仓**：挂单未成交前仍以 position 存在；`trades` 等实际成交/replay 结算才 +1；不会因提交 intent 提前计数。
- **未真实网络/实盘联调**；默认实盘运行中 app/loop 未触碰；代码生效需 lead 按发布流程 build/install/重启（本轮未做）。
- 与 task-51 的 UI：本任务不改 client；ui-dev 需要按 §3/§4 字段接入；`client.js` 根 bundle 由 ui-dev/activation-dev 重建（我未动）。
- 与 task-49：ring 自管 hot；retention 不裁/不移/不压；`retentionStatus().tracks.decisionTraces` 字段由 collector-dev 提供（我 `retention` 自报字段见 §3）。

---

## 7. 给 lead 的联调/生效说明

1) 发布新 D-01 代码后（build/install/重启按既有流程，不在本任务内）：无需改 config；下一次 tick 末尾自动开始写 `state/yuanxi/decision-traces.jsonl`（首 tick 按 172 covered + 若干 action 追加；之后仅 action/slot 变化）。默认实盘状态/loop 不被本任务触碰。
2) 看 API：`GET /d01/api/yuanxi/decision-trace?symbol=AMZNUSDT&limit=50`；默认实盘 4 币+经典：`control.mode` 应为 `legacy`（若配置了 controlMode 则显示对应模式）、`model.family` 按 deploy/report 实际（旧 macro → `macro`）；`current/action` 由当前 paper/session/orders/cooldown 实时派生（manual close 后无需等 tick 就是 `close` + counts 最新）。
3) 运行控制：`/snapshot`（含 cache 路径）现在带 fresh `session/progress/stats/serverNow`；`/close` 立即回 fresh `session/progress`；`/session` 带 `progress`。默认实盘下一轮 tick/下一次轮询即生效；当前 AMZN 一平一开后应看到 `trades=1, opens=2, positionsCount=1`（若此前 trades=0 是旧版本计数缺失；新版本之后的手动平仓才 +1，历史那笔不会追溯）。历史的 0 不会自动补（`trades` 是计数器，不回填）；如确需补，需人工/迁移（本任务未做）。
4) UI（task-51）：按 `reasonCode` 着色/映射；`attention.available` 恒 false（页面写“无 attention 权重/不是 LLM 内心独白”）；`probFlat=null` 时显示“二分类 up/down，无 flat 概率”；`riskBudget=null` 显示“未开仓/成交后才有”而不是 0；`updates` 标注 derived。
5) 排障：若 trace 里 `errors:["memory: ..."]` 等，只是某输入源读取失败（其余字段照常）；`snapshot.stale=true`/`snapshotAgeMs` 大表示最后 tick 旧；`empty:true` 表示无 lastGood。ring 损坏行自动跳过；retention 不会动它。
