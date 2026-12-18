# TRACE-LANGUAGE — 决策链的“人话翻译”规则与引擎

> task-56 · 版本 `trace-language.v1` · explain schema `d01.yuanxi.decision-explain.v1` · 2026-12-18
> 代码：[`packages/d01-quant/quant/yuanxi/explain.js`](../packages/d01-quant/quant/yuanxi/explain.js)（纯函数、无 fs/state/network）
> 接入：[`trace.js`](../packages/d01-quant/quant/yuanxi/trace.js) `traceView()`（additive）+ [`index.js`](../packages/d01-quant/index.js) `yuanxi/decision-explain`
> 测试：[`tests/yuanxi-trace-explain.test.mjs`](../tests/yuanxi-trace-explain.test.mjs)（27 条）+ 既有 `yuanxi-decision-trace.test.mjs`（8 条）
> 样例：`Project-YUANSHI/data/yuanxi-macro/trace-examples/`（真实 ring 只读样本 + `explain__*.json`；低置信/冷却等未出现在当前 ring 的场景由测试 fixture 覆盖）

## 0. 它解决什么

决策链（`decision-trace`）本身是给工程师看的：`model.probUp=0.44`、`confidence=0.0433`、`threshold=0.1433`、`classic.net=0.128`、`risk.blockReasons[0].code=data_degraded`、`cappedBy=gross-cap`…… 普通用户看不懂，也容易误读。**用户看到的“模型看空”有时其实只是行情数据降级被风控拦住了。**

本层把**同一份 trace 的真实数字**翻译成自然语言，并保持可核查：

- 输出分为：一句话结论 `headline` → 2–4 句解释 `summary` → 固定五步 `steps`（看到了什么 / 模型怎么判断 / 谁说了算 / 风险与仓位检查 / 最后做了什么）→ `verdict` / `whyNot` / `warnings` / `evidenceNote` / `glossary`。
- **不是新模型、不是 LLM**：`explain.js` 是确定性模板翻译（无网络、无生成式调用）。它不产生“内心独白”，只重述 trace 中已有的真实输入/输出/规则结果。
- **不替代原始 trace**：原始 `inputs/model/arbitration/risk/plan/execution/outputs/updates/attribution` 一字不删，仍可展开查看 JSON；每个 step 带 `refs`（如 `model.confidence`、`risk.blockReasons`、`execution.position`）指回原字段。
- **缺失不编造**：没有概率就不写上涨/下跌百分比；没有持仓就不编风险预算/止损；没有 attention 就明确说没有；未知 reasonCode / 因子按字面 humanize 并标注“未登记”，不猜含义。
- **概率不是保证**：说“上涨 44%”不说“会涨”；“达到门槛/高置信”只表示把握分过了线，不代表稳赚（glossary 与 `prob_not_certainty` 明确提示）。
- **不把数据/执行问题说成看空**：`data_degraded`、`risk_frozen`、`world_block`、`portfolio_block`、`order_rejected`、`cooldown`、`model_unavailable` 都有专门措辞——`不是模型看空`，并区分“模型方向”与“阻止交易的真实原因”。

## 1. 接入与 API

### 1.1 `GET /d01/api/yuanxi/decision-trace`（现有端点，additive）

新增可选查询参数：`locale=zh|en`（默认 `zh`）、`explain=all|current|0`（默认 `all`；`0` 关闭）。

当 `explain` 开启时，返回体在**原有字段之外**新增：

| 位置 | 内容 |
|---|---|
| `current.explain` | 当前 selected 标的的完整 explain 对象（无 current 则无） |
| `recent[i].explain` | 每条 recent ring 条目的完整 explain（ring 条目本身含 inputs/model/arbitration/risk/execution，可直接解释） |
| 顶层 `explain` | **轻量索引**（不重复完整对象）：`{version, schema, locale, generatedAt, currentId, currentKey, recent:[{id,key,label,action,actionLabel,headline,tone,reasonCode}]}` |

`explain=0` 时：现有字段与顺序完全不变，仅多一个顶层 `explain: null`；`current`/`recent[i]` 不带 `explain` 键。

> 现有 `decision-trace` 的 `current`/`recent`/`symbols`/`limits`/`retention`/`control`/`model`/`attribution` 等字段全部保持原样（既有 8 条 `yuanxi-decision-trace.test.mjs` 断言通过）。

### 1.2 `GET /d01/api/yuanxi/decision-explain?symbol=&limit=10&locale=zh|en`（新增，独立小端点）

同一套 `traceView + explainTrace`（不重复实现规则），只返回解释层：

```jsonc
{
  "ok": true,
  "schema": "d01.yuanxi.decision-explain.v1",
  "generatedAt": 1797594318954, "serverNow": 1797594318954,
  "locale": "zh",
  "selected": "AMZNUSDT",
  "current": { "id": "trc_…", "key": "AMZNUSDT", "label": "AMZN", "action": "hold", "reasonCode": "position_open", "ts": 1797594318954, "headline": "…", "explain": { /* 完整 explain */ } },
  "recent": [ { "id": "…", "key": "…", "label": "…", "action": "…", "reasonCode": "…", "ts": 0, "headline": "…", "explain": { } } ],
  "control": { }, "model": { }, "snapshot": { "ts": 0, "ageMs": 0, "stale": false },
  "limits": { "limit": 10, "returned": 2, "recentAvailable": 30 },
  "errors": []
}
```

- `limit` 默认 10、clamp 1–50（解释层比 trace 原始大，独立端点默认更小）；`symbol` 复用 trace 的语义（缺省=当前选中）。
- `decision-trace` 默认 `limit=50` 且 `explain=all` → 响应体增加约 100–200KB（每条约 2–4KB）；需要省流量用 `explain=0` 或走 `decision-explain`。解释计算是纯模板（50 条约几毫秒），不重复做推理/读盘（复用 `traceView` 结果）。

### 1.3 前端消费建议（task-58）

1. 判断 explain-ready：`trace.current?.explain?.version === 'trace-language.v1'`（或 `recent[i].explain?.version`）；无则用现有 fallback。
2. 默认展示：`headline`（大号）+ `verdict.label` 徽标（按 `tone` 着色：`ok/info/warn/bad`）+ `summary` + 3–5 条 `steps`（`title`/`text`；`refs` 可点开技术区）+ `whyNot` 列表 + `warnings`（`code/severity/text`）+ `evidenceNote` + `attributionNote` + 可点 glossary（用 `glossaryTerms` 下标查 `glossary`，每条 `{key,label,plain,technical}`）。
3. `warnings` 是对象数组 `[{code,severity,text}]`；同时提供 `warningTexts: string[]`。`severity`: `info|warn|critical`。重点样式：
   - `data_degraded`：黄色/橙色提示「数据问题，不是看空」——**不要**用“看空/做空/下跌”红色措辞；
   - `order_rejected` / `cooldown`：红色/橙色“没开成的原因”；
   - `evidence_zero` / `evidence_unverified` / `low_confidence`：中性信息（不是错误）；
   - `leverage_risk`：中性风险提示（10x 放大盈亏）。
4. `dataQuality` 单独给出 `{barsQuality, dataDegraded, note}`；`verdict.label` 在 data_degraded 时是「风控暂停（数据降级）」。
5. 语言：后端按 `locale` 只返回一种语言（zh 默认；`?locale=en` 英文）。切换语言重新请求即可；`TRANSLATION_RULES` 同时维护中英，英文不是逐字机翻（见 §5 规范）。
6. 原始技术视图：继续用现有 trace 五段/JSON 折叠；explain 不删任何原字段。
7. 列表页：`recent[i].explain.headline` + `tone`（或顶层 `explain.recent` 的轻量索引）。

## 2. `explain` 对象（最终字段）

```jsonc
{
  "version": "trace-language.v1",
  "schema": "d01.yuanxi.decision-explain.v1",
  "locale": "zh",                         // 单语言对象
  "traceId": "trc_…", "key": "BTCUSDT", "label": "BTC",
  "action": "blocked", "reasonCode": "data_degraded", "tone": "warn",
  "headline": "BTC 这次不交易：行情数据降级（degraded），风控暂停新开仓——不是模型看空。",
  "summary": "……", "plain": "同 summary（别名）",
  "steps": [                              // 固定 5 条，顺序 inputs→model→arbitration→risk→execution
    { "key": "inputs", "title": "看到了什么", "text": "……", "tone": "warn", "refs": ["inputs.price", "inputs.barsQuality", "…"] },
    { "key": "model", "title": "模型怎么判断", "text": "……", "tone": "warn", "refs": ["model.probUp", "model.confidence", "…"] },
    { "key": "arbitration", "title": "谁说了算", "text": "……", "tone": "info", "refs": ["arbitration.mode", "inputs.classic.topContributions", "…"] },
    { "key": "risk", "title": "风险与仓位检查", "text": "……", "tone": "warn", "refs": ["risk.blockReasons", "risk.riskBudget", "…"] },
    { "key": "execution", "title": "最后做了什么", "text": "……", "tone": "warn", "refs": ["outputs.action", "execution.order", "…"] }
  ],
  "verdict": { "action": "blocked", "label": "风控暂停（数据降级）", "plain": "这次不交易：数据降级、风控暂停新开仓；不是模型看空。", "tone": "warn" },
  "whyNot": ["不是模型看空：……", "就算模型或经典策略给出了方向，数据降级期间也不会开新仓……"],
  "warnings": [{ "code": "data_degraded", "severity": "warn", "text": "行情数据降级：风控暂停新开仓；不是模型看空。" }],
  "warningTexts": ["行情数据降级：风控暂停新开仓；不是模型看空。"],
  "evidenceNote": "……见 §6……",
  "attributionNote": "模型只输出概率/方向，没有可展示的注意力权重；这不是 LLM 的内心独白，也没有隐藏的生成式推理文本。",
  "glossary": [{ "key": "confidence", "label": "把握分", "plain": "……", "technical": "……" }],
  "glossaryTerms": ["confidence", "threshold", "…"],
  "dataQuality": { "barsQuality": "degraded", "dataDegraded": true, "note": "……" },
  "generatedAt": 1797596000000,
  "generatedAtIso": "2026-12-18T12:13:20.000Z",
  "meta": { "traceSchema": "d01.yuanxi.decision-trace.v1", "traceTs": 0, "live": true, "controlMode": "model_primary", "controlModeLabel": "模型为主（可回退经典）", "modelFamily": "fullmarket_v2", "modelFamilyLabel": "全市场 v2 模型", "modelVersion": "ys-macro-fullmarket-…", "hasPosition": false, "reasonKnown": true, "evidenceMode": "non_v3", "evidenceZero": null, "orderError": null },
  "attribution": { "kind": "auditable_io_chain_not_llm_cot", "modelOutputOnly": true, "attentionAvailable": false }
}
```

- `tone`/`severity` 取值：`ok`（清晰的开/持有）、`info`（中性/观望/等待）、`warn`（被风控/数据/冷却拦住）、`bad`（挂单被拒/失败）。`warnings[].severity` 允许 `info|warn|critical`（当前只发 `info`/`warn`；`critical` 预留给未来硬故障）。
- `whyNot`：`hold` 给“为什么不加仓/为什么不卖出”；`open` 给“为什么现在开”；`watch/skip/blocked/rejected/cooldown/waiting/close` 各给对应“为什么不开/为什么平仓”。未知 action 也至少 1 条。
- `glossary` 按本次 trace 实际出现的概念挑选（常见 8–20 条），不每次全量灌 26 条；`glossaryTerms = glossary.map(g => g.key)`。
- 纯模板，无随机、无时间依赖（除 `generatedAt` 与 `fmtClock` 使用运行环境本地时区展示冷却截止时间）。

## 3. 规则集 `TRANSLATION_RULES`（单一文案来源，`explain.js` 顶部）

结构：`{version, updatedAt, rawTraceSchema, locales, actions, reasonCodes, controlModes, factorReasons, factorIds, riskBlocks, evidenceGroups, evidenceGroupOrder, modelFamilies, glossary}`。每个条目中英并列（`{zh,en}`），改文案只改这里。

### 3.1 `actions`（9 + unknown）

| action | zh 标签 | tone | 人话 |
|---|---|---|---|
| open | 开仓 | ok | 新开了一笔仓位；接下来由止损/目标/退出规则管理，风险预算已锁定 |
| hold | 继续持有 | ok | 已有持仓继续拿着；不加仓不反手，除非触发止损/目标/退出规则 |
| watch | 观望 | info | 在看，但条件没到，先不动手 |
| skip | 跳过 | info | 这次不交易（条件不够/模型没信号）；不是看空 |
| blocked | 暂不交易（风控/数据拦住） | warn | 不是方向判断，而是规则/数据/风控不允许新开仓 |
| close | 已平仓 | info | 这笔仓位已经平掉 |
| rejected | 挂单被拒 | bad | 下单被交易所拒绝，没有成交、没有持仓变化 |
| cooldown | 冷却中 | warn | 拒单后暂时不再尝试；不是看空 |
| waiting | 等待 | info | 在等数据/预测/会话/订单回报；不是看多或看空 |

### 3.2 `reasonCodes`（trace.js 实际枚举 20 个 + 平仓 7 + stale 8 + 别名）

`trace.js` 实际会发出的 reasonCode：`entry, position_open, low_confidence, model_unavailable, no_forecast, awaiting_live, model_expired, version_mismatch, model_flat, classic_flat, below_threshold, blend_below_threshold, conflict_flat, not_executed, not_opened, order_pending, order_rejected, cooldown, session_not_running, other`；平仓：`manual_close, closed_stop_loss, closed_take_profit, closed_trail, closed_risk, closed_flip, closed_other`；block 码：`data_degraded, risk_frozen, world_block, portfolio_block, order_pending`；`staleReason`：`no_valid_forecast, low_confidence/lowConf, expired, version_mismatch, awaiting_live/upcoming, no_forecast, deploy_inactive, model_inactive, unsupported`。全部在 `reasonCodes` 有中英 `label` + `plain`；`lowConf→low_confidence`、`rejected→order_rejected`、`stale→model_unavailable`、`session_stopped→session_not_running`、`min_notional/min_lot→order_rejected` 等别名走 `lookupReason`；**未知 code 会被 humanise 并标注“未登记/Unregistered”，不编造含义**（`translateReasonCode` 返回 `known:false`）。

要点措辞（完整文案见 `explain.js`）：
- `data_degraded`：**“行情数据降级（degraded），风控暂停新开仓；不是模型看空”**；后果：只暂停新开仓，已有持仓仍由止损/目标管理。
- `risk_frozen` / `world_block` / `portfolio_block`：各自写清闸门 + “不是模型看空”。
- `model_unavailable`：按 `staleReason` 具体化（`no_valid_forecast` = 这一轮没有可用预测行；`version_mismatch` = 版本不一致旧信号不采用；`expired` = 过期）；**不是看空**。
- `low_confidence`：把握分 vs 门槛 + “把握不够，不是看空”。
- `order_rejected`：按 error 文本分类（最小手数/可用资金/价格精度/仓位只减仓/其他）；“被拒订单不会成交，所以没有持仓也没有这笔盈亏”。
- `cooldown`：冷却到 `HH:mm`（本地时间）、剩余秒数、原因；“期间不再尝试，避免连续被拒；不是看空”。
- `not_executed` / `not_opened`：信号达标但没成交/没持仓 → 指向执行日志 + 可能原因（最小手数/敞口/仓位上限/待回放/可用资金）。**不猜具体原因**，除非有 error/日志。

### 3.3 `controlModes`（9）

`legacy`（旧行为：模型覆盖的由模型、其余经典，无协同规则；**当前 1.0.65 之前的旧语义**）、`classic_only`、`model_only`、`model_primary`（模型为主，无效时按 `stalePolicy` 回退/空仓；**当前默认**）、`model_primary_classic_aux`、`classic_primary_model_aux`、`blend`（加权融合，冲突被权重压平）、`shadow_model`（经典执行、模型影子）、`shadow_classic`（模型执行、经典影子）。每条给出 `label`、`plain`（谁决定/怎么协同）、`who`。仲裁 step 另按实际 `arbitration.driver/agree/conflict/conflictAction/fallback/vetoed/riskMultiplier` 逐项人话化（如“同向一致，风险乘数 1.15x”“强反向冲突 → 空仓观望”“模型无效 → 空仓(stalePolicy)”），**只写 trace 里实际存在的值**。

### 3.4 `factorReasons` / `factorIds`

`topContributions` 以 `reason` 字符串为准（`trendRiding, pullbackToEma, noTrend, pressureOnLow, pressureOnHigh, breakoutVolume, breakout, insideRange, followInflow, followOutflow, noFlow, flowDivergent, calm, shockFollowThrough, capitulationBounce, confirmedEventBias, noEvent, longStopHuntReclaim, shortStopHuntReclaim, longTrapDistribution, shortSqueezeFade, blowoffFade, overboughtFade, oversoldFade, insideBands, rsiStretched, structureBroken, tooDeep, tooExtended, trendIgnoresReversion, noChan, noFreshPoint, noHuntPattern, balanced, customScore, noDerivatives, longsPaying, shortsPaying, openInterestSurge, fundingCrowded, momentum, volatility, liquidity` …），缺失/未知时按 `id`（`trend/breakout/reversion/shock/funding/event/capital/antiQuant/chan`）回退；都没有 → humanise + “未登记因子”。`translateFactor` 输出如：

- `趋势跟随说多（+0.76，最强）` / `趋势跟随说空（-0.70，最强）`
- `突破指标（靠近低点承压）说空（-0.26）`
- `冲击/事件（平静）（中性）`
- `资金跟随（资金流入）说多（+0.43）`
- `事件驱动（已确认事件偏向）说空（-0.36）`
- 英文：`Trend following leans short (-0.70, strongest)` / `Shock/event (calm) (neutral)`

方向永远取 contribution 的 `direction/side`，不因因子名硬定多空；分数保留 trace 的两位小数。

### 3.5 `riskBlocks`（block 码 + cappedBy + 拒单/资金检查）

`data_degraded, risk_frozen, world_block, portfolio_block, order_pending, riskMonitor, gross-cap, symbol-cap, symbol, min_notional, min_lot, min_lot_insufficient, available, insufficient_available, unknown`。`cappedBy` 的 `gross-cap/symbol-cap` 直接映射到“总敞口上限/单标的仓位上限”并保留原 code；未知 block 码 humanise + “未登记的限制项”，不编造含义。

### 3.6 `evidenceGroups`（8 组，与 Evidence Fabric 一致）

`event`(事件) / `calibration`(命中率校准) / `global`(全球/大盘环境) / `memory`(经验云/记忆/轨迹) / `narrative`(笔记/策略库/教练) / `history`(历史库) / `fills`(真实成交/滑点/手续费) / `evolution`(演化)。每组 `{label, what, coverageNote}`：**what**=“是什么/用在哪”，**coverageNote**=审计时（2026-12-18）的静态覆盖说明：

| 组 | 审计时覆盖（2026-12-18） |
|---|---|
| calibration | 最连续：2026-12-04 20:00Z 起 82 个 4h 边界（656 条 warmup 宏观经验） |
| event | 仅 2026-12-17 20:00Z 起 4 个 4h 边界 |
| memory | 4 个边界（轨迹/图）；core/经验在 4h 网格无值 |
| history | 4 个边界；仅 2 笔已平仓 |
| evolution | 4 个边界；7/9 维（lineage 等） |
| global | 只有当前快照（2026-12-18 10:34Z 起）；历史 4h 网格全 0 |
| fills | 4h 网格全 0；最早 fill 09:48Z 晚于网格末 08:00Z；now 才有值 |
| narrative | 当前几乎全 0（笔记 0、coach 0、自定义规则 0；仅策略配置 2 维在 now 有值） |

`coverageNote` 是**静态审计注记**，不代替运行时证据覆盖；`evidenceNote` 优先使用 trace/契约/实时 `evidenceCoverage`（见 §6）。

### 3.7 `modelFamilies`

`macro`（旧 4 币宏观；无 evidence；二分类）、`fullmarket_v2`（全市场 v2 / `market`/`base` 契约；无 evidence；二分类）、`fullmarket_v3`（ALL 契约；含 evidence 73 维；可三分类；attention 未导出）、`mtf`、`unified`、`unknown`。解析顺序：`family==='fullmarket_v3'` 或 `featureContract.name==='all'` 或 `allEvidence` 或 `evidenceDim>0` → v3；`macro`；`mtf`；`unified`；`market/fullmarket/fullmarket_v2` → v2；否则 unknown。Unknown 家族**不推断**用了什么特征（evidenceNote 写“无法确认”）。

### 3.8 `glossary`（26 条；每次按出现情况挑 8–20 条返回）

`probability, prob_up, prob_down, prob_flat, confidence, threshold, high_conf, net, conviction, threshold_classic, world_score, event_bias, atr, stop_distance, r_multiple, risk_budget, capped_by, leverage, evidence_mask, attention, data_degraded, control_mode, legacy, factor, evidence_zero, prob_not_certainty, model_family`。每条 `{label, plain, technical}`（technical 可省略，输出时回退 plain）。通俗口径示例：

- **把握分**：`confidence = |概率−50%|`，界面显示 0–100 分：`0.0433 → 4.3 分`；分数越高只代表方向更明确，不代表一定赚。
- **门槛**：把握分要超过这条线才算高置信；来自部署阈值（如 `0.1433 → 14.3 分`）。trace 无 `thresholdTier`，统一称“当前门槛（高置信档）”，不编造档位。
- **概率**：上涨 44% = 模型认为十次里大约四次多会涨，不是保证；二分类模型没有横盘概率（`probFlat=null` 不编造）。
- **net/conviction**：经典策略投票加权净分；正偏多/负偏空/接近 0 分歧；不等于胜率。
- **ATR**：近期平均波动，用来定止损距离；**止损距离** = |入场−止损|，括号给占入场价百分比；**R 倍数** = 目标距离 ÷ 止损距离。
- **风险预算**：这笔最多打算亏多少 U（到止损）；滑点/手续费/跳空可能更多；未开仓时只有估算 `riskBudgetEstimate`，不冒充真实值。
- **cappedBy**：仓位被哪个上限卡住（gross-cap 总敞口 / symbol-cap 单标的 / available 等）。
- **杠杆**：10x 放大盈亏约 10 倍；价格反向约 10% 理论上可亏掉保证金（未计费用），可能被强平。
- **evidence mask**：`mask=1` 有值、`mask=0` 缺失并填 0；mask=0 是“没有这条信息”，不是“中性/没影响”。
- **attention**：macro/v2 没有；v3 仅训练侧 same-entry cross-asset attention，live 未导出 → 本层永远写没有/不展示。
- **data_degraded**：小时线不完整/延迟或替代数据 → 风控暂停新开仓；不是看空。

## 4. 真实样例（用真实 ring 数据 / 真实字段值）

> 原始 trace 样例与对应 explain 已存 `Project-YUANSHI/data/yuanxi-macro/trace-examples/`；`explain__*.json` 为 zh/en 两种输出。D-01 默认 state 只读采样，未写默认 state。

### 4.1 AMZN `hold` / `position_open`（legacy，非 covered，真实 ring）

```
headline: AMZN 继续持有：已持有多单 0.03 个，当前没有新的反向信号；止损 258.84，目标 263.00。
verdict:  {action:"hold", label:"继续持有", plain:"已经持有这笔仓位，继续管理；不重复开仓。", tone:"ok"}
whyNot:   ["为什么不加仓：已经有多单持仓，再开一笔只会放大风险；本轮没有新的、足够强的同向入场信号。",
           "为什么不卖出：既没碰到止损也没到目标，也没有出现反向平仓信号；继续由止损/目标管理。"]
```
- `summary`：当前持有多单 0.03 个：入场 260.18，现价 260.32，浮动盈亏约 0.00 U；这只不在当前模型覆盖内，按旧行为由经典策略判断；经典净分 0.24 / 门槛 0.26 → 没到门槛；风险预算 0.3 U；10 倍杠杆；由止损 258.84（距入场约 0.52%）、目标 263.00（约 2.10 倍风险回报）管理。
- 仲裁 step：`旧行为（模型/经典各管一部分）… 这只不在模型覆盖内，由经典策略管理。经典这边：净分 0.24 / 门槛 0.26 → 没到门槛。因子前三：趋势跟随说多（+0.76，最强）；资金跟随（资金流入）说多（+0.43）；事件驱动（已确认事件偏向）说空（-0.36）。`
- 风险 step：`持仓：多单 0.03 个… 这笔按 0.3 U 的风险预算管理… 止损 258.84（距入场 1.34，约 0.52%）… 目标 263.00（约 2.10 倍风险回报）… 名义 7.81 U，10 倍杠杆。仓位被「总敞口上限」卡住（gross-cap）… ATR…约 0.9522（约价格的 0.37%）…`
- warnings：`[leverage_risk/info] 10 倍杠杆会同时放大盈亏：价格反向约 10% 就可能亏掉保证金（未计手续费/滑点），并可能被强制平仓。`
- evidenceNote（非 v3）：`当前运行的是宏观模型（旧 4 币）（特征契约：base）：Evidence Fabric 的 73 维… 没有进入这次模型判断… 经典规则确实会参考事件偏向（本次 1 条已确认事件，净偏向 -1.00）和世界分（0.32）；但这是规则输入/风控参考，不是模型学到的，也不等于 v3 证据层在起作用。模型只输出概率/方向，没有可展示的注意力权重；这不是 LLM 的内心独白…`

### 4.2 BTC `blocked` / `data_degraded`（当前 paper 被数据降级拦住；真实 ring）

```
headline: BTC 这次不交易：行情数据降级（degraded），风控暂停新开仓——不是模型看空。
verdict:  {action:"blocked", label:"风控暂停（数据降级）", plain:"这次不交易：数据降级、风控暂停新开仓；不是模型看空。", tone:"warn"}
warnings: [{code:"data_degraded", severity:"warn", text:"行情数据降级：风控暂停新开仓；不是模型看空。"},
           {code:"model_unavailable", severity:"info", text:"模型这次没有有效预测（no_valid_forecast），没有可执行方向；这不是看空。"}]
whyNot:   ["不是模型看空：这次模型没有给出看空方向——它根本没有有效预测（no_valid_forecast）。真正原因是行情数据被标记为降级，风控不允许开新仓。",
           "就算模型或经典策略给出了方向，数据降级期间也不会开新仓；已有持仓仍由止损/目标照常管理。"]
```
- model step：`模型这次没有给出有效预测：这一轮没有可用的预测行（no_valid_forecast）。（门槛 14.3 分）所以没有可执行的方向——这不是看空。`——**没有编造 44%/37%**；如果模型确实有有效概率（例如另一条 fixture：上涨 35%、下跌 65%、方向偏空、达到门槛），则 model step 如实写，而 `whyNot` 仍写：`不是模型看空：这次模型没有给出看空方向（它给出的判断是上涨 35%、下跌 65%）。真正原因是行情数据被标记为降级…`。**即使模型偏空，阻止交易的原因仍然是数据/风控，不是“模型看空”。**
- risk step：`风控拦截——行情数据降级：交易用的小时线不完整/延迟或用了替代数据，暂停新开仓。这是数据问题，不是模型看空；已有持仓的止损/目标照常管理。 没有开仓，所以没有实际占用风险预算/仓位。`
- evidenceNote（v2）：73 维 evidence 未进入本次模型；经典规则参考 45(46) 条已确认事件、净偏向 -0.01(0.01)、世界分 0.32；不是模型学到的，也不是 v3 证据层；无 attention、非 LLM 独白。
- 英文 headline：`BTC is not trading this time: market data is degraded and risk has paused new entries — this is NOT a bearish model call.`

### 4.3 `skip` / `low_confidence`（三分类 v3；测试 fixture，字段按 trace.js 形状）

```
headline: BTC 这次不交易：模型认为上涨 44%、下跌 37%、横盘 19%；把握 4.3 分，低于 14.3 分门槛，把握不够，所以不出手。
model:    模型这次没有给出有效预测：模型把握不够（low_confidence），不交易。（原始 把握 4.3 分，门槛 14.3 分）所以没有可执行的方向——这不是看空。
whyNot:   为什么不开：把握 4.3 分，门槛 14.3 分，把握分低于门槛，模型不够确定，所以不交易。这不是看空。
          模型看到的是：上涨 44%、下跌 37%、横盘 19%；把握不够不等于看空，更不是做空信号。
warnings: [low_confidence/info] 模型把握不够（把握 4.3 分，门槛 14.3 分），所以不出手；不是看空。
```
> 若 `confidence` 未记录（只有 threshold），model step 写“（门槛 14.3 分）”，**不会**把门槛标成“原始把握”。二分类模型 headline 只写上涨/下跌，并注明“二分类：只有涨/跌，没有横盘概率”。

### 4.4 `rejected` / `order_rejected`（AVGO 最小手数；真实 ring）

```
headline: AVGO 这次没开成：最近一笔挂单被交易所拒绝（最小下单量不足）。
verdict:  {action:"rejected", label:"挂单被拒", tone:"bad"}
warnings: [data_degraded/warn] 行情数据降级：风控暂停新开仓；不是模型看空。
          [order_rejected/warn] 挂单被交易所拒绝（最小下单量不足）；没有成交，也不是模型看空。
          [model_unavailable/info] 模型这次没有有效预测（no_valid_forecast）；没有可执行方向；这不是看空。
whyNot:   为什么没开成：订单被交易所拒绝——最小下单量不足。被拒的订单不会成交，所以没有持仓、也没有这笔盈亏。
          另外当前行情数据降级，风控也已暂停新开仓——这是数据/风控问题，不是模型看空。
```
- summary：`…按风险预算分到的仓位太小，低于交易所要求的最小下单量（OKX 最小 0.01 张（约 0.0100 AVGO），当前分配不足）。没有成交就没有持仓，也不会产生这笔盈亏。`
- 英文不输出原始中文 error 文本（只给英文分类），避免中英混排；原始 error 仍在 trace `execution.order.error` 可查（`explain.meta.orderError` 也保留）。

### 4.5 `cooldown`（fixture；trace.js 的 `cooldown` 分支）

```
headline: AVGO 暂时不交易：上次挂单被拒（最小下单量不足），冷却到 20:15（还剩 120 秒），期间不再尝试。
verdict:  {action:"cooldown", label:"冷却中", tone:"warn"}
warnings: [cooldown/warn] 拒单冷却中：到 20:15 前不再尝试开新仓（还剩 120 秒）。
whyNot:   为什么还没开：上一次挂单被拒（最小下单量不足），现在处于冷却期，到 20:15 前不再尝试（还剩 120 秒）；立刻重试很可能还是被拒。这不是看空。
```
（`HH:mm` 为运行时本地时区；fixture 固定 `now` 时显示值随运行机器时区变化，测试只断言格式/剩余秒数。）

### 4.6 `v3` ALL 契约 + evidence zero（fixture；YS live_v3 的 `evidenceCoverage/evidenceMode` 契约）

```
evidenceNote: 这次证据层有效维度 0：事件、校准、全球环境、经验/记忆、笔记/策略/教练、历史库、真实成交、演化这 73 维全部按缺失处理（值 0、mask=0），模型没有用到它们。所以不能说事件/笔记在起作用；这是证据积累不足，不是模型看空。模型只输出概率/方向，没有可展示的注意力权重；这不是 LLM 的内心独白，也没有隐藏的生成式推理文本。
warnings: [evidence_zero/info] 这次证据层有效维度 0：Evidence Fabric 全部按缺失处理（0+mask0），模型没有用到事件/笔记，不能把结果归因于它们。
meta: {evidenceMode:"v3", evidenceZero:true}
```
- **部分覆盖**（如仅 calibration 有值）：`这次证据层只有部分组有值——有值的组：命中率校准（…）。其余组按缺失处理（0+mask=0）。模型只输出概率/方向，没有导出注意力权重，所以我们不能断言是哪条事件/笔记在起作用。…`；不发 `evidence_zero`。
- **契约含 evidence 但运行时无覆盖**（coverage 缺失）：`…运行时没有记录逐样本证据覆盖，无法确认本次哪些组真正有值…不能把结果归因于事件或笔记。`；发 `evidence_unverified`。
- **非 v3（v2/macro）**：`当前运行的是全市场 v2 模型（特征契约：market）：Evidence Fabric 的 73 维…没有进入这次模型判断…`；**不发** evidence_zero（本就没用），也不说事件在起作用；经典事件偏向仅作为规则输入提及。
- 运行时覆盖来源（`trace.js` task-56 小改）：`report.evidenceCoverage`，或本轮 forecast/status 上的 `evidenceCoverage/evidenceMode`（YS `live_v3.py` 写；`trace.inputs.evidence.source` = `model_report` / `per_run_forecast_or_status` / `model_report_contract_only`）。**没有该字段时保持“未知”，不会伪造成 zero 或有效。**

### 4.7 `open`（model_primary；fixture）

```
headline: AMZN 开仓：做多 0.03 个，止损 258.84（距入场约 0.52%），目标 263.00（约 2.10 倍风险回报）。
verdict:  {action:"open", label:"开仓", tone:"ok"}
risk step: 持仓：多单 0.03 个，入场 260.18，现价 260.18… 这笔按 0.3 U 的风险预算管理——到止损大致亏这么多（滑点/手续费/跳空可能更多）。止损 258.84（距入场 1.34，约 0.52%）。目标 263.00（约 2.10 倍风险回报）。名义 7.81 U，10 倍杠杆。仓位被「总敞口上限」卡住（gross-cap）：这笔仓位撞到了账户总敞口上限…… ATR（近期平均波动）约 0.95（约价格的 0.37%），用来定止损距离。
warnings: [leverage_risk/info] …
```

### 4.8 `close`（如 AMZN 真实 ring `closed_other` / fixture 止损）

```
headline: AMZN 已平仓（模型/规则退出），已实现 0.01 U。            # 真实 ring（reason=model-flat/unavailable → closed_other）
或：      AMZN 已平仓（止损触发），已实现 -0.31 U。                 # fixture（stop-loss）
whyNot:   为什么平仓：止损触发。价格触及止损位，仓位被平掉以控制亏损。
execution: 已平仓（止损触发）：做多 0.03 个 @ 258.84，已实现盈亏 -0.31 U。平仓后不再持有这笔仓位。本轮已开仓 1 笔、已平仓 2 笔、当前持仓 0 个。
```

### 4.9 其它闸门 / 状态（fixture，均有对应测试）

- `world_block`：`世界分偏弱（-0.74），风控暂缓新开仓——不是模型看空`；`risk_frozen`：`风控/大脑冻结，暂停新开仓——不是模型看空`；`portfolio_block`：`组合总敞口/持仓限制已满，暂停新开仓——不是模型看空`。
- `not_opened` / `not_executed`：`信号达标但没开成` + 执行日志/可能原因（不猜具体是哪一个）。
- `version_mismatch`：`预测版本与当前运行版本不一致，旧信号不采用——不是看空`；`model_expired`：`预测已过期，不采用`；`awaiting_live/no_forecast`：等待状态；`session_not_running`：`只看不交易（stopped）`；`order_pending`：`订单已报出，等待成交/回报`；`model_flat/classic_flat/conflict_flat/blend_below_threshold` 均有对应人话（见 `reasonCodes`）。

## 5. 维护指南（新增 reason / factor / 术语 / 文案）

1. **新增一个 reasonCode**：
   - 在 `trace.js` 的 `deriveOutcome`/`blockReasonsFor` 新增 code；
   - 在 `TRANSLATION_RULES.reasonCodes` 加 `{label:{zh,en}, plain:{zh,en}}`（若需专用 headline/summary/whyNot 文案，在 `buildHeadline`/`buildSummary`/`buildWhyNot` 加一个分支；否则自动落到通用“这次不交易：{plain}”/“为什么不开：{plain}”，这也算“不编造”的安全默认）；
   - 若是 block 码，同时在 `riskBlocks` 加条目（`buildRisk` 的 humanise fallback 不会崩，但会有“未登记”提示）；
   - 在 `tests/yuanxi-trace-explain.test.mjs` 的 `TRACE_REASON_CODES`/fixture 列表加一条，并确保中英输出没有 `undefined`/未登记噪声。
2. **新增 staleReason**：加到 `reasonCodes`（如 `no_valid_forecast` 等），并在 `describeModel` 的 `staleMap` 加中英描述；`low_confidence/lowConf/expired/version_mismatch/awaiting_live/upcoming/no_forecast/deploy_inactive/model_inactive/unsupported` 已有；未登记 staleReason 会回退为 `没有有效预测（<value>）`，不会崩。
3. **新增经典因子**：优先在 `factorReasons` 加 `reason` 字符串 → 中英短语；没有稳定 reason 时在 `factorIds` 加 id；都没有会走 `humanise + 未登记因子`。**不要按因子名硬编码多空方向**（方向取 `direction/side`）。
4. **新增 cappedBy / 风控限制**：加到 `riskBlocks`（`label/plain`）；`cappedBy` 的值原样保留在括号里便于核查。
5. **新增术语**：加到 `glossary`，并在 `selectGlossary` 按出现条件 `add(key)`；`glossary` 输出 `{key,label,plain,technical}`。`plain` 必须是普通人能懂的一句话，`technical` 才放公式/字段。
6. **改 evidence 组**：Evidence Fabric 8 组名/维度是契约（`EVIDENCE_FABRIC.md`/`feature_manifest.json`）；`evidenceGroups` 的 `what/coverageNote` 随审计更新（`coverageNote` 是静态注记，注明审计日）。如果组名变了要同步 `evidenceGroupOrder`、`evidenceSummary`（按实际组名列出）、`tests` 和 `EVIDENCE-FABRIC.md`。
7. **新增模型家族**：`TRANSLATION_RULES.modelFamilies` 加 `{label, plain, evidenceUsed, attention}`，并更新 `resolveFamily` 的识别规则（v3 判定优先看 `allEvidence/evidenceDim/contract=all`）。
8. **版本**：文案字段语义变化才 bump `EXPLAIN_VERSION`；只增补 reason/factor 可保持 `trace-language.v1` 但更新 `TRANSLATION_RULES.updatedAt` 与本文。`EXPLAIN_SCHEMA` 在字段增删时 bump（UI 以 `version` 判 ready）。
9. **禁止**：在解释层引用 trace 不存在的数字/概率/注意力/原因；禁止从 `reason` 文本猜一个 code（用 `reasonCode` 字段、`staleReason`、`order.error`、`blockReasons` 这些结构化字段）；禁止把 `data_degraded` 写成“看空”；禁止在英文文案里混入 trace 的原始中文（regimeLabel/flow.side/事件标题/原始 error 文本等——英文只用 `REGIME_EN`、score 符号、英文分类措辞）。

## 6. 证据归因诚实边界（`evidenceNote` / `attributionNote`）

`evidenceNote` 每次必有，按模型契约分三支：

1. **v3 / ALL 或任何 evidenceDim>0**：
   - 运行时覆盖为 zero（`evidenceMode='zero-mask'` / `availableRows=0` / 各组 0）：`这次证据层有效维度 0：… 73 维全部按缺失处理（值 0、mask=0），模型没有用到它们。所以不能说事件/笔记在起作用；这是证据积累不足，不是模型看空。…`
   - 部分组有值：列出有值的组 + “其余组按缺失处理（0+mask=0）”；“模型只输出概率/方向，没有导出注意力权重，不能断言是哪条事件/笔记在起作用”。
   - 无运行时覆盖：`契约包含 … 维，但运行时没有记录逐样本证据覆盖，无法确认本次哪些组真正有值…不能把结果归因于事件或笔记`；发 `evidence_unverified`。
2. **非 v3（v2/market/base、macro、mtf）**：`Evidence Fabric 的 73 维没有进入这次模型判断；模型用行情/横截面/宏观/时间等特征`；若 classic 有事件偏向：`经典规则确实会参考事件偏向（N 条已确认事件，净偏向 X）和世界分（Y）；但这是规则输入/风控参考，不是模型学到的，也不等于 v3 证据层在起作用`。**不发 evidence_zero**。
3. **unknown 家族**：`无法确认 Evidence Fabric 73 维是否进入本次判断；不对“事件/笔记是否起作用”下结论`。

`attributionNote` 每次必有：`模型只输出概率/方向，没有可展示的注意力权重；这不是 LLM 的内心独白，也没有隐藏的生成式推理文本。`（EN 对应句）。`evidenceNote` 末尾也带同句；`attribution` 对象保留 `kind='auditable_io_chain_not_llm_cot', modelOutputOnly:true, attentionAvailable:false`。

**Attention**：macro/v2 无 attention；v3 只有训练侧 same-entry cross-asset attention，live forecasts/report 未导出 → 永远 `attention.available=false`、`weights=null`；解释层不展示、不暗示、不编造权重，也不把任何因子/事件说成“模型注意力”。

**证据覆盖事实**（2026-12-18 审计）：历史 4h 网格 4311×172 中只有 82 个边界（2026-12-04 20:00Z 起）有 calibration（656 条 warmup 宏观经验）；event/memory/history/evolution 仅 12-17 20:00Z 起 4 个边界；global 仅当前快照（10:34:38Z 起）；fills 4h 网格 0（09:48Z 后才有）；notes/coach/自定义规则 0。**所以现在说“事件/笔记/经验在起作用”基本都不成立**；v3 即便上线，多数样本 evidence 也会是 0+mask。详见 `tools/yuanshi_macro/evidence/EVIDENCE-FABRIC.md` 与 `data/yuanxi-macro/evidence/audit.json`。

## 7. 文案规范（改/加文案时）

**要**：
- 先说结论（现在发生了什么/为什么），再给数字；数字保留 trace 的精度（价格 2 位/小币动态、概率百分比、把握分 1 位、净分 2 位），不四舍五入成另一个数。
- 把“数字 → 含义 → 对你的影响”连起来：`把握 4.3 分 vs 门槛 14.3 分 → 低于门槛 → 所以不出手`；`风险预算 0.3 U → 到止损大致亏这么多`。
- 明确区分：模型方向 / 经典方向 / 谁决定（control mode）/ 风控或数据闸门 / 执行结果。用户问“为什么不开”时，先回答真正起作用的那个原因。
- 风险提示不省略：杠杆、概率不是保证、高置信≠稳赚、未开仓不编造止损/仓位、止损可能被滑点/跳空打穿。
- 英文自然：`stays out`、`not a bearish call`、`confidence 4.3 vs threshold 14.3`、`the exchange rejected the order`；不用中式长串定语/堆砌术语；不出现中文。
- 中英同一事实：数字、方向、原因、边界一致。

**不要**：
- 不说“会涨/会跌/稳赚/必涨/抄底/梭哈”；概率只陈述为估计。
- 不把风控/数据/拒单/冷却/模型不可用写成“模型看空/趋势转空/建议做空”；必须显式 `不是模型看空/not a bearish call`（当 `data_degraded` 等非方向原因阻止时）。
- 不把“没达到门槛”说成“看空”；`watch`/`skip` 是“不够强/不够确定/在等”，不是方向。
- 不编造不存在的字段（概率、attention、隐藏思维链、未记录的原因、未开仓的 riskBudget/止损）；缺失就省略或写“—/未记录”。
- 不把 v2/macro 的经典事件偏向/世界分说成“模型用了事件”；不把 v3 的零覆盖说成“事件/笔记在起作用”。
- 不把 `evidenceMode` 未知当 zero，也不把 zero 当有效；不确定就说不确定。
- 不在人话文本里堆字段名（`riskMultiplier`、`blockReasons`、`cappedBy` 等只能在括号/技术区/refs 里）；普通用户读不懂。
- 不修改/删除原始 trace；不覆盖 `reason`（原始中文）字段；explain 只是新增层。

## 8. 测试与验证

```powershell
cd C:\deepseek-harness\repos\d01-cockpit-quant
node --test tests\yuanxi-trace-explain.test.mjs tests\yuanxi-decision-trace.test.mjs
# 27 + 8 = 35 tests, 0 fail（2026-12-18 实测）
```

`yuanxi-trace-explain.test.mjs` 覆盖：
- 规则表完整性（9 actions、全部 trace reason codes + 平仓/stale、9 control modes、ring 实际 factor reasons、risk blocks、8 evidence groups、4+ model families、26 glossary；中英双语）；
- `translateAction/ReasonCode/Factor`：已知/别名（`lowConf`→`low_confidence`）/未知 humanize + “未登记/不编造”；未知因子不硬造含义；
- 通用不变量（每条 fixture × zh/en）：schema/version、固定 5 steps 顺序与 refs、verdict、whyNot、warnings 结构 + warningTexts、attributionNote（无 attention/非 LLM）、glossary/glossaryTerms、dataQuality、无 `undefined/NaN/[object Object]`、**英文无中文泄漏**；
- 场景：AMZN hold（数字/止损/目标/风险预算/杠杆/gross-cap/ATR/R 倍数/因子前三/旧行为/非 v3 evidence）；BTC blocked data_degraded（不是看空、不编造概率；有有效模型时仍归因数据/风控）；lowConf 三分类（44/37/19、4.3 vs 14.3 分、不是看空、evidence zero）；v3 部分覆盖/未知覆盖（不越界归因）；legacy covered `model_unavailable`；AVGO 最小手数拒单（英文不泄原始中文、冷却不凭空出现）；cooldown（until/剩余秒/不是看空）；open（riskBudget/notional/杠杆/R 倍数/cappedBy/leverage warning/二分类）；close 止损；world_block/risk_frozen/portfolio_block/not_executed/not_opened；其余 reason/waiting 全量循环；未知 action+reason；null/畸形 trace 不崩；
- `attachExplanations`/`explainView`：current+recent 全带 explain、顶层索引轻量、不改输入、disabled、limit clamp、empty；
- `traceView` 集成（隔离 `D01_STATE_DIR` + 临时 state）：`current.explain`/`recent[].explain`/顶层 `explain`、`explain=0` 关闭且原字段不变、默认 zh、empty snapshot；**v3 场景**（deploy/report v3 + forecast/status 带 `evidenceCoverage/evidenceMode=zero-mask`）→ `inputs.evidence.source='per_run_forecast_or_status'`、`explain.meta.evidenceZero=true`、`evidenceNote` 有效维度 0、`evidence_zero` warning；无 coverage 时回退“未知覆盖”并发 `evidence_unverified`（不伪造 zero）。

既有回归：`yuanxi-decision-trace.test.mjs` 8/8 通过（`traceView` 新增字段为 additive；`explain=0` 时 `current/recent` 结构不变）。全量 node tests 由 lead 在合并后统一跑（本机默认 state 正在被 loop 写入，未用于写入测试）。

## 9. 限制 / 未做

- 解释层是**模板**，不是语义理解：它能把 trace 里的数字/原因说清楚，但不会“推理出 trace 没记录的东西”（例如没有记录的最小手数具体数值、未导出的 attention、未记录的逐样本 evidence 覆盖）。
- `evidenceNote` 的零/部分覆盖依赖运行时 `evidenceCoverage` 的字段形状（`groups.*.availableRows/maskedCells/available/ratio`、`availableRows`、`evidenceMode`、`zeroMask` 等）；不同版本的 live_v3 输出若字段名不同会落到“未知覆盖”（诚实但不够具体）——需要 YS 侧保持 `evidenceMode/evidenceCoverage` 契约（task-52）并在 D-01 侧透传（trace.js 已读取 forecast/status 的 `evidenceCoverage/evidenceMode`）。
- `coverageNote` 是 2026-12-18 的静态审计注记；随时间积累会过时，需随 `audit.json` 更新（`evidenceNote` 优先用运行时覆盖）。
- 当前真实 ring 里没有 `low_confidence`（collector-dev task-55 落地后会有）、没有 `cooldown`、没有 `open` 样本；这些由 fixture 测试覆盖，真实样例生成后建议补进 `trace-examples/` 并抽查文案。
- 英文文案是人工维护的对照规则（非机翻），但未做母语审校；如 docs/UI 发现生硬可只改 `TRANSLATION_RULES` 的 `en` 字段。
- `fmtClock` 用运行环境本地时区（冷却“到 HH:mm”）；跨时区用户看到的是自己机器的本地时间，不标注时区。
- 未改 UI/client（task-58 由 ui-dev 接）；未改 `trace.js` 的 trace 构建/仲裁/ring 逻辑（只加 explain 包裹与 per-run evidence 覆盖读取）；未改默认 state、未 build/install/重启/commit。
- `decision-explain` 端点与 `decision-trace` 的 `locale/explain` 参数已接入 `index.js`；若 market-engine-dev 的双轨改动同时改到同一区域，以最终合并为准（接口/字段不变）。

## 10. 给 ui-dev 的最小接入清单

- 端点：`GET /d01/api/yuanxi/decision-trace?symbol=AMZNUSDT&limit=20&locale=zh` → `current.explain`（完整）；`recent[i].explain`；顶层 `explain` 轻量索引。或 `GET /d01/api/yuanxi/decision-explain?symbol=AMZNUSDT&limit=10&locale=zh` → `{current:{headline,explain},recent:[{headline,explain}],...}`。
- 字段：`headline / summary(=plain) / steps[{key,title,text,tone,refs}] / verdict{action,label,plain,tone} / whyNot[] / warnings[{code,severity,text}] + warningTexts[] / evidenceNote / attributionNote / glossary[{key,label,plain,technical}] + glossaryTerms[] / dataQuality{barsQuality,dataDegraded,note} / meta{…} / attribution{…}`。
- 技术折叠：原始 trace 的 `inputs/model/arbitration/risk/plan/execution/outputs/updates` 原样保留；`steps[].refs` 可直接映射到技术区字段。
- 重点样式：`data_degraded` 醒目但按“数据/风控问题，不是看空”用 warn 色（不红/不做空措辞）；`order_rejected`/`cooldown` 红/橙；`evidence_zero`/`evidence_unverified`/`low_confidence` 中性提示；`leverage_risk` 中性风险提示。
- 语言：切换 `locale=zh|en` 重新请求；explain-ready 判断 `explain?.version === 'trace-language.v1'`；未就绪走现有 fallback。
- 真实样例：`Project-YUANSHI/data/yuanxi-macro/trace-examples/explain__*.json`（zh/en；含 hold/blocked/watch/rejected/skip/legacy/live BTC blocked/live AMZN close）。

## 11. 变更记录

- 2026-12-18 · `trace-language.v1` / `decision-explain.v1`：首版。actions 9、reasonCodes 全量 + stale/别名、controlModes 9、factorReasons 42 + factorIds 13、riskBlocks 15、evidenceGroups 8、modelFamilies 6、glossary 26；`explainTrace` 固定 5 步 + headline/summary/verdict/whyNot/warnings/evidenceNote/attributionNote/glossary/dataQuality/meta；`traceView` additive 接入（current/recent/顶层）；`decision-explain` 端点；真实 ring 样例 + 27 条测试；`EVIDENCE-FABRIC.md` 覆盖事实引用。
