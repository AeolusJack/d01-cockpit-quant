# YUANSHI 统一系统：全市场 · 全证据 · 自进化

> 2026-12-18 · 顶层设计 + 现状审计 + 落地路线。相关：[YUANSHI-ALL.md](YUANSHI-ALL.md)（v2 全量模型）· [fullmarket_REPORT.md](../data/yuanxi-macro/research/fullmarket_REPORT.md)（172 全市场首版）· [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md) · [RELEASE-NOTES-v1.0.61.md](RELEASE-NOTES-v1.0.61.md)。
>
> **状态声明**：2026-12-18 18:45 本地。全市场 v2（172 标的、1,673,224 行 1h、FullMarketNet 516,484 参数）已训练并诚实评估（test overall 0.5050，hc20 0.5187@25.6%，65% 未达，跑输 alwaysDown 0.5286）；D-01 provider 已通用化（deploy.symbols 172）；**尚未把全市场模型切到用户实盘**。统一证据层（Evidence Fabric）、全证据 v3 模型、自进化 v2 正在实现（task-43/44/45），本文是设计与审计基线，不是“已完成”的宣称。

## 1. 先说审计：事件、全球、命中/未命中，现在到底用了没有

**结论：**
- **全量模型（full v2 / fullmarket v2）完全没有用** events、world/global、scenario 命中/未命中、经验云、轨迹、笔记、方法、策略库、历史库、演化。它只用：K线量价、横截面/市场状态、宏观（Yahoo/政策/辅助）、中国历法 133、时间/FOMC、symbol/kind/profile 嵌入。
- **经典策略（engine=classic 的 16 个非覆盖标的）部分用了**：`world/events eventBias`（已确认事件的方向/概率/层/期限 → 资产情绪分）进入 classic `event` 贡献；`currentWorldScore`/`strategicScale` 影响 classic 风险倍率/开仓闸门；`memory_core`（`gateFor`）用 regime 级样本/胜率/约束/blocked 做 classic 门控；`memory`/`archive` 更多是记录/校准/UI。
- **命中/未命中标签**：UI 的「命中/未中」来自 `world-scenarios.json` 的 `scenario.outcome.result`（hit/miss）；`world/brain.js` 用它写 lesson/校准，`recordScenarioOutcome` 记录结果。**它没有进入全量模型的训练特征/标签，也没有进入经典 eventBias**（eventBias 用概率/方向，不用 hit/miss）。当前只有 11 条 scenario、1 条 hit、0 miss、10 待定 → 目前不具备训练统计意义上的“事件命中率模型”。
- **其它页签**：经验云（`memory_experiences` 3 条 candidate、`memory_core` 16 条；graph 216 nodes/992 edges）；轨迹（archive events 1305 / executions）；交易笔记（`archive/notes` 0 条）；方法/策略库（`archive/strategies`、`strategies` 提供方、coach/plan 历史）；历史库（archive sessions 3、trades 6 行）；演化（macro evolution accepted2/rejected1；`memory_experiments` 0、`memory_lineage` 5）；真实成交（orders/trades 仅数笔 AMZN；OKX fills/费用/滑点）——**这些都没有作为模型输入/训练标签**；部分只用于 classic 风控或 UI/记录。
- 事件数据本身：`world-events.json` **163 条**（全部 confirmed、**无 outcome**、仅 15 个 assets、sourceAt 全部 2026-12-18 当天；layer: liquidity 100 / geopolitics 32 / company 19 / policy 12）。所以即使今天硬接进模型，**历史覆盖几乎为零**，只能先做“当前状态特征 + mask + 向上积累 + 用价格计算 proxy outcome（明确标注）”，不能假装有多年事件训练样本。

> 所以你的感觉基本正确：**目前事件/全球/命中未命中没有进入模型**；经典策略只用了一部分事件情绪和世界风险分数。统一证据层要解决的就是这件事。

### 1.1 页签 → 数据资产 → 当前消费者（审计基线）

| 页签/来源 | 主要存储 | 当前量（2026-12-18 18:31） | 现在谁用 |
| --- | --- | --- | --- |
| 全球 | `world` 实时视图/score/profile/sector（state/缓存） | 当前快照；无历史序列 | classic `currentWorldScore/strategicScale`（风险倍率/闸门） |
| 事件 | `state/world-events.json` | 163 条，全 confirmed，无 outcome，15 assets，全为当天 | classic `eventBias`；模型 0 |
| 命中/未命中 | `state/world-scenarios.json` → `outcome.result` | 11 条：hit 1 / miss 0 / 待定 10 | UI/brain lesson/校准；模型 0；classic eventBias 0 |
| 轨迹 | `archive/events/*.jsonl`、`memory_events` | 1305 memory events；archive 50KB/天 | UI/复盘/经验捕获；模型 0 |
| 经验云 | `memory_experiences` 3、`memory_core` 16、graph 216/992、`memory_evidence` 68 | 稀疏、小样本 | classic `gateFor`（core 约束）；UI/记忆检索；模型 0 |
| 交易笔记 | `archive/notes/<yyyy-mm>.jsonl` | **0 条** | UI/方法沉淀；模型 0 |
| 方法/策略库 | `archive/strategies`、`strategies`/coach/plan history | 需 task-43 补齐精确量 | 策略执行/UI；模型 0 |
| 历史库 | `archive/sessions` 3、`trades` 6 行、`equity/events` | 很短（当天/演示） | 复盘/归档；模型 0 |
| 演化 | `yuanxi/macro/evolution.json` accepted2/rejected1；`memory_experiments` 0、`memory_lineage` 5；autotrain | 3 轮旧历史 | macro 门控/UI；模型 0 |
| 真实成交 | `orders.json`、`archive/trades`、OKX fills/费用/滑点 | AMZN 一开一平一开；0 closed trade | D-01 账本/风控；**未回灌模型/experience** |
| 中国术数/历法 | `chinese.py` 133 维 | 时间型、可覆盖任意标的 | **已用于 full/fullmarket v2** |
| 全市场量价/横截面/宏观 | fullmarket dataset | 172 标的、1.67M 1h bars、40 维市场状态 | 全市场 v2（已训练）；未实盘上线 |

## 2. 统一方法论（顶层）

**一句话：以“因果证据（Evidence）”为第一公民，以“特征契约（Feature Contract）”为系统边界，以“全市场一个共享模型 + 门控自进化”为决策核心，所有页签的数据先变成可审计的证据，再进入模型与进化。**

### 2.1 七层结构（L0–L6）

```
L6 治理/可观测     版本、lineage、回滚、审计、权限、成本、告警、评估门
L5 自进化          walk-forward 重训、经验回放、真实成交反馈、事件命中校准、门控晋升/拒绝
L4 决策/执行       风险预算/总敞口/止损/冷却/订单结算/OKX 对账（D-01；保留）
L3 统一模型        一个共享参数 FullMarketNet（跨资产 attention + 多模态证据编码 + 中国术数）
L2 特征契约        Feature Registry：ALL 默认；分组、维度、缺失 mask、因果、coverage
L1 证据层          EvidenceRecord：available_at、事件→结果标签(命中/未命中/proxy)、经验/笔记/方法/策略/历史/演化/成交
L0 原始数据        行情/宏观/链上/事件/场景/记忆DB/archive/notes/订单/OKX fills/模型报告（只读原件 + 快照）
```

**核心原则**
1. **Causality first（时间因果）**：任何特征/标签必须有 `available_at_ms`；entry 时刻不可知的记录排除；hit/miss 只在 `outcome.at` 后可用；真实成交只在成交后用于反馈，不进入 entry 特征（防未来函数/泄漏）。
2. **One contract, many modalities**：一个模型、一个特征契约 `ALL`；不是“再训一个只做单一方面的模型”。以后训练默认 `--feature-contract all`（fullmarket + macro + chinese + time + evidence），旧 `base` 仅作复现/对照。
3. **Evidence before features**：先统一 `EvidenceRecord`（来源/时间/质量/概率/方向/文本/结果/lineage），再由算子生成组特征；不直接从 UI 文本硬编码。
4. **Missingness is honest**：稀疏/缺失 → 0 + mask + coverage 报告；小样本收缩（如事件命中率按层/actor/来源向 0.5 收缩）；不伪造历史、不把 1 条 hit 当统计证据。
5. **Learn → gate → deploy → observe → rollback**：自进化候选只有在**未见未来窗口**多指标（准确率、高置信净收益、校准、回撤/稳定性、样本量）达标才晋升；否则拒绝并保留；每个版本写 lineage 与可回滚。
6. **Complexity budget（系统工程）**：模型/特征/数据/算子/门控各自可单测；一个模块一个职责；默认保守失败（缺失用 mask、断网用缓存、异常不阻塞交易/平仓）；所有参数/阈值/数据版本可追溯；不在实盘路径上做研究性重计算。
7. **No guarantee, measurable claims**：目标是“越来越准、越来越稳”，但只能以滚动 OOS + 校准 + 真实成交滑点/费用 + 稳定性来验证；当前 v2 结果弱（overall .5050、hc20 .5187@25.6%、netMean −0.00194、65% 未达），不会凭空变强。

### 2.2 统一抽象（Evidence Fabric，task-43 落地）

| 抽象 | 定义 | 关键字段/接口 |
| --- | --- | --- |
| **EvidenceRecord** | 一条可审计证据（事件/场景/全球/经验/笔记/方法/策略/历史/演化/成交） | `id, source_tab, kind, entities(symbol/assets), event_ts_ms, available_at_ms, ingested_at_ms, horizon, direction, probability, quality, text, payload, provenance, dedupe_key, labels/outcome{result,resolved_at}, lineage, schema_version` |
| **Outcome/Label** | 证据的结果（官方 hit/miss、proxy、已实现盈亏、成交滑点） | `resolved_at` 必须 > `available_at`；未 resolved 不进标签；proxy 明确标注 |
| **FeatureGroup / Registry** | 一组因果特征及其维度/来源/缺失语义 | `group: fullmarket|macro|chinese|time|event|global|calibration|experience|notes|methods|strategies|history|evolution|fills`；`FEATURE_CONTRACT_VERSION`, `ALL` 必含清单，manifest/hash |
| **As-Of Builder** | 按 entry 时间切 evidence/特征 | `build(entry_ms, symbol, regime)`；未来记录不可见；幂等 |
| **ModelVersion/Lineage** | 一个 ckpt + 特征契约 + 数据版本 + 门控结果 | `version, contract_hash, data_manifest_hash, symbols, kinds, params, thresholds, metrics, parent_id, accepted/rejected` |
| **EvolutionRound** | 一次候选训练→验证→晋升/拒绝 | `round, before, candidate, holdout, metrics, reason, accepted, lineage` |
| **真实成交反馈** | D-01/OKX 成交与预测对齐 | `forecast/version, entry/exit, filledQty, avgPrice, fees, slippage, reason, pnl` |

**事件 hit/miss 的处理**：`world-scenarios` 的 `outcome.result` 作为**官方标签**（仅 outcome.at 后可用）；`world-events` 没有 outcome 的，用事件方向 × 该资产在明确窗口（如 intraday→4h、1-3m→24h、6-12m→7d）的后续收益生成 **`proxy_outcome`**（只在窗口结束后可用，标 `proxy:true`），按 layer/actor/source/horizon 统计命中率/Brier 并做小样本收缩；这些校准量作为模型/自进化的特征或样本权重，**不冒充官方命中率**。

### 2.3 模型 v3（task-44；在 v2 上扩展）

- **保留**：172 标的（crypto/stock/etf/commodity；含 RKLB/ORCL/…）；1h→4h/8h/12h/24h、seq_len 32；单标的 32 + 横截面 18 + 市场状态 32 + collector context 40 + 宏观 89 + **中国历法 133** + 时间 17；4 类 kind + symbol + profile 嵌入。
- **新增**：
  1. **Evidence encoder**：按 证据组（event / global / calibration / experience / notes / methods / strategies / history / evolution / real-fill）分组 MLP/attention pooling + missing mask；稀疏组小样本 gating；组覆盖写 manifest。
  2. **Cross-asset attention**：同一 entry 的多个标的 token 互相 attention（block attention over sampled assets；若显存/实现受限，明确报告采样方式/不能覆盖全 172 的局限），让“一起拉/一起砸/轮动”直接进模型，而不是只靠手工横截面特征。
  3. **多模态/文本**：笔记/方法/策略文本用离线可复现的 hash/tag/TF-IDF/BM25（或离线 embedding）+ 结构特征（启用、权重、历史命中）；不依赖外网 LLM；检索到的相似历史经验作为上下文向量。
  4. **真实成交反馈**（只训练/自进化，不泄漏 entry）：滑点、手续费、执行偏差、实际仓位、退出原因、净盈亏；作为样本权重/成本修正/门控指标。
  5. **默认 ALL 契约**：`--feature-contract all` 默认；fullmarket/macro/chinese/time/evidence 全部必含；不得静默丢组；`base` 仅用于复现 v2。
- **评估**：严格时间切分（train≤2026-09-30 / val 2026-10 / test≥2026-11-01）、3 seeds、walk-forward；报告 overall/netMean/hc10/20/30、per-profile、crypto/stock/etf/commodity、4 币子集、月、基线（alwaysUp/Down/momentum）、v2 对照、证据组覆盖/消融；65% 是否达到如实写。**目前 v2 无 edge；v3 必须用真实数字说话，不得因“全证据”就默认更好。**

### 2.4 自进化 v2（task-45）

- **输入**：预测/结果/经验（macro+fullmarket）；真实成交/滑点/费用（D-01 archive/orders/OKX fills）；事件/场景 hit/miss & proxy；经验云（memory_experiences/core/graph/evidence）；笔记/方法/策略/历史/演化/lineage；轨迹/风险/退出原因；全部按 `available_at` 因果切片。
- **机制**：经验回放/加权（真实成交、重要失败、事件命中样本、近期/旧样本混合）；walk-forward 滚动重训（train→val→test，不随机打乱）；**门控晋升**（候选必须在未见未来窗口多指标优于当前：overall / 高置信净收益 / 校准 Brier/ECE / 回撤/最差窗口 / 样本量；否则拒绝并保留当前）；事件命中率校准；真实成交成本修正；版本/数据/契约 hash + lineage；自动写 `evolution_report.json`；回滚到任一旧版本。
- **“越来越准、越来越稳”如何验证**：滚动 OOS acc/netMean、hc20/hc10 acc@coverage、Brier/ECE、净值回撤/Sharpe（若可行）、跨窗口方差/最差窗口、真实成交滑点/费用；至少 2–3 个 walk-forward 窗口；报告每次晋升前后的真实变化（不保证单调）。**当前事件/笔记/经验/成交历史极少（1 hit、0 笔记、3 经验、6 行成交），自进化还无法靠它们显著提升；先把架构与因果/门控/回放做好，数据随时间积累。**
- **真实成交闭环**：D-01 纸面/实盘成交按 `version/symbol/entry/exit` 对齐预测→经验；滑点/费用/偏差写反馈集；用于成本修正/样本权重/门控评估；不进入 entry 特征；真实成交（OKX fills）持续进来后自动累积。

## 3. 数据现实与限制（必须写明）

- 全市场：**172 OKX**（crypto 94 / stock 64 / etf 8 / commodity 6）；**Binance fapi 418 IP ban（约 22:28Z 解封）→ 本轮 OKX-only，Binance-only 未纳入**；funding/OI/taker 未接（v1 缺省 mask）；股票/ETF 历史只有 2026-02 之后（RKLB 2026-05-12、ORCL 2026-03-11）；commodity 6 个；无法伪造 2025 股票历史。
- 事件/全球：world-events 163 仅 2026-12-18 当天、无 outcome；scenarios 11（1 hit/0 miss/10 待定）；global 无历史序列（只当前快照）；笔记 0；经验 3；archive 很短；演化 3 轮旧历史；真实成交仅 AMZN 一开一平一开。→ **Evidence 特征组当前多为稀疏/当前状态/冷启动；设计为 mask + 收缩 + 随积累增长**，不会宣称“证据层已带来提升”。
- 模型：v2 无稳定 edge；v3 需真实评估；65% 未达；net 仍负；单次 3 seeds 方差；不能保证赚钱；“越来越准/稳”是目标与验证框架，不是承诺。

## 2.5 可配置的“经典策略 ↔ 量化模型”协同控制（task-46）

**一个可配置的仲裁层（Arbitration）**代替“要么全经典、要么全模型”的二选一；每个标的的最终方向/大小/是否开仓由 `controlMode` 决定，**风控/总敞口/ATR/止损/冷却/订单结算仍由 D-01 原样执行**。配置在 D-01 设置「经典 × 模型 协同控制」中，可保存/回显当前生效模式；旧配置未设置 `controlMode` 时**完全沿用旧 `yuanxi.mode=primary/advisory` + autoFallback/fallbackEngine/stalePolicy 语义**（旧 4 币/旧 20 币不回归）。

| 模式 | 谁主导 | 行为 |
| --- | --- | --- |
| `classic_only` | 经典 | 全部走经典；模型只观察/记录，不影响方向/仓位 |
| `model_only` | 模型 | covered 只用模型；无有效/低置信/stale → 空仓/stalePolicy；非 covered 走经典（可配 flat） |
| `model_primary` | 模型 | 模型为主；模型无有效/低置信/stale 时按 `modelPrimaryFallback`（classic/flat，默认 classic）回退/空仓 |
| `model_primary_classic_aux` | 模型为主、经典辅助 | 同向→按 `agreeBoost` 放大；反向且经典 conviction≥`classicVetoConviction`→`conflictAction`（flat/reduce/model/classic）；经典无信号→模型照常；模型无效→回退 |
| `classic_primary_model_aux` | 经典为主、模型辅助 | 模型 highConf 同向→按 `agreeBoost` 放大；模型 highConf 反向→`conflictAction`（默认 flat/veto，可 reduce/classic）；模型低置信/stale→经典不变；经典无信号→`modelLeadOnClassicFlat` 控制是否让模型领跑 |
| `blend` | 两者加权 | `score = modelWeight*modelSigned + classicWeight*classicNet`；方向=sign；`blendThreshold` 最小 |score|；冲突/低于阈值→flat/回退；权重 0–1 归一化可配 |
| `shadow_model` / `shadow_classic` | 一方执行、另一方观察 | 模型只记录（经典执行）或经典只记录（模型执行），用于影子对照/逐步验证 |

**可配参数**：`controlMode`、`modelWeight`、`classicWeight`、`agreeBoost`（1.0–1.5）、`conflictSize`（0–1）、`conflictAction`（flat/reduce/model/classic）、`classicVetoConviction`、`modelVetoConfidence`、`modelPrimaryFallback`（classic/flat）、`modelLeadOnClassicFlat`、`blendThreshold`、`uncoveredPolicy`；“其他组合”由模式预设 + 权重/否决/加成/冲突处理/回退参数组合覆盖（`CONTROL-MODES.md` 给公式/矩阵/自定义方法）。
**性能**：`model_only`/`shadow_classic` 可用 fastPath；需要经典评估的模式（`classic_only`、`classic_aux`、`classic_primary_model_aux`、`blend`、`model_primary` fallback=classic 等）自动禁用/回退 fastPath，172 标的需 1h+1d bars（并发限流 6、1d TTL 300s、轮询/缓存；实测耗时见 FULLMARKET.md §9；首 tick 可能更慢）。
**边界**：仲裁不改 plan/ATR/entry/stop/target（来自经典或模型 plan/风控），只改方向/size/是否开仓；有仓/stale/风控/冷却仍原语义；`autoFallback=true` 且全部无信号可能整体回退 rules（旧语义；全市场要模型永不整体让位设 `autoFallback=false`）；`shadow_*` 只观察不影响执行。

## 2.6 隔离训练、模型注册表与“用于实盘/用于模拟盘”一键接入（task-47/48）

- **训练隔离**：训练（旧 macro training room、全市场 `fullmarket-state`、v3）只写自己的隔离状态；**不自动改 deploy、不写默认 state、不切 loop/session、不碰实盘**；训练中模型仅展示进度，未 ready 不可激活。
- **模型注册表**：`state/yuanxi/model-registry/`（catalog）聚合：旧 macro 版本（`state/yuanxi/macro/models/*.json` sidecar）、隔离训练好的全市场/v3 产物（`fullmarket-state/research/*{report,ckpt}`，含 version/family/featureContract/symbols/threshold/metrics/contract hash/sha256/来源目录与 state 徽标）、训练中任务（macro run/status、可扩展 training manifest）。**每个模型显示：版本、family、特征契约（含 chinese/evidence 等组）、标的数、阈值、test 指标、来源/是否隔离、active/当前用于 paper/live、可激活状态/不可用原因。**
- **「用于模拟盘」按钮**：校验 ready → 停止当前会话（paper 可选平/保留）→ 停旧 loop → 导入/部署模型（旧 macro `deployMacro`；全市场写 `deploy.symbols`+启动 fullmarket live loop/refresh）→ 写 `config.yuanxi.engine='macro'`、`controlMode`（task-46；默认按当前/`model_primary`）、`universe=模型 symbols`（旧 4 / 全市场 172）、`trading.mode='paper'`、autoFallback/fallback → 启对应 loop → start paper session（初始资金/目标按当前 capital/默认 7 天；返回实际值）→ 核对 running；失败回滚 previous。
- **「用于实盘」按钮**：必须 liveEnabled + OKX 实盘 key 就绪 + simulated=false；**有持仓时必须 confirm+flatten**（先停会话并市价平仓；用户确认；绝不无确认平仓）→ 同上切换 `trading.mode='live'`、liveEnabled=true、venuе 实盘、`universe=model symbols`、controlMode、部署模型/loop → start live session（venue capital）→ 核对 running/reconcile；失败回滚 previous。**实盘切换是真实交易操作，需要 UI 二次确认/风险提示**；当前默认实盘（1.0.61，AMZN 10x）不会被本开发动作触动。
- **回退**：`previous` 记录 & `POST /d01/api/yuanxi/models/rollback` / 重新 activate 旧版本；旧「部署/回退到此版本」保留；每步写 audit/execution；模型/数据/契约 hash + lineage。
- **全市场 live 生产链路**：`fullmarket/live.py --loop --refresh-cmd`（service-dev task-41；once 已通）+ `fullmarket/refresh.py`（collector-dev task-48：每 4h 增量刷 172 bars/重建 context）→ 由 activation 启动；**在全市场刷新/loop 未生产就绪前，activate fullmarket 必须明确返回不可用原因，不假切**；旧 macro 4 币可先用现有 live loop。
- **UI**：元始「模型与接入」区：训练中（进度）→ 已训练/隔离模型 → 当前 active/paper/live；每个 ready 模型 `用于实盘`、`用于模拟盘`（active 也显示当前状态/可切）；点击确认弹窗（将停止会话/平仓/切模式/loop/universe/控制模式/风险）；旧 `部署/回退到此版本` 保留；172 模型分页/搜索/折叠（task-42 已做 forecast/池；模型区同样要能滚动/分页）；中英。

## 2.7 数据生命周期治理：高频记录不等于产品数据（task-49）

**问题**：`last-snapshot.json` 每 tick 重写（~155KB）；`memory_events` 1305 条里 1128 是 `market.snapshot`；`archive/equity` ~145KB/天、`archive/events` ~59KB/天；`execution.json`/`orders.json` 有上限但仍会滚动；`forecasts/warmup/outcomes/experience`、`run/log`、model-registry audit、messages、runtime.db 会长期增长。**全部展示既无意义又会撑爆页面/磁盘**。

**分层**（热→温→冷→聚合/丢弃）：

| 层 | 时间/规模 | 内容 | 展示/保留 |
| --- | --- | --- | --- |
| **hot** | 最近 ~24h / 200–500 条 | 当前快照、最近决策/订单/事件、当前 session 指标 | 页面实时显示；旧快照不归档原样，只留最新 |
| **warm** | ~7–14 天明细 | archive equity/events/trades、execution、run log、旧 forecasts | 按天 jsonl；页面只分页显示近期/最近 50；可查审计 |
| **cold** | 30–90 天 | 按天/小时 **rollup**（equity/交易数/胜率/盈亏/费用/错误/决策数/事件计数）+ `*.jsonl.gz` 压缩明细 | 页面只显示聚合/摘要；不铺原始每 tick 行 |
| **长期保留（压缩）** | 不删或年度 | orders/成交 fills/笔记/经验/演化/lineage/模型契约/事件/场景/证据快照/关键决策摘要 | 压缩保存，可审计/训练/回滚；不因 TTL 丢失 |

**规则/机制**：①**采集降频**：`market.snapshot` 类按“状态变化或 N 分钟/每 K tick”采样，不每 tick 入 `memory_events`；决策/执行/成交/风险/演化仍记；②**去重**：world/events 用 dedupeKey、trace ring 按 `(slotMs,key,action)`；③**rollup+压缩**：按天生成 `archive/rollup/YYYY-MM-DD.json`（hourly buckets），明细 `gzip`；④**预算/TTL**：hot 行数、单日 archive、总 archive 上限；超限先压缩/聚合，再裁最旧高频明细（关键数据例外）；⑤**备份/可恢复**：apply 前备份（`state/retention-backup/<ts>/`）；原子写/幂等/崩溃安全；⑥**展示原则**：页面只返回/渲染摘要/recent/分页；“演化决策轨迹/历史库/执行 trace”默认最近 50 + 聚合，不展示全量；⑦**调度**：启动/engine tick 按间隔（如每日/每小时，异步不阻塞交易）调用 retention；失败不影响 loop；⑧**可观测**：设置「数据与云」显示 hot/warm/cold/archive 大小、最近 compact、下次 due、策略；API 只给摘要，不列全量日志。

**边界**：retention 不删订单/成交/笔记/经验/演化/模型 lineage/事件/场景/证据快照/当前 run 的 warmup/outcomes/experience；压缩后的 gz 需仍可被 audit/evidence 读取（或保留 manifest/rollup）；不能因清理破坏当前 loop/训练/对账。**当前真实数据量小，但策略必须从架构上先立起来**；真实 `--apply` 需先 dry-run/备份并由 lead 确认。

## 2.8 模型决策透明：实时“决策链/思维链”（task-50/51）

**不是 LLM 的内心独白**；是**可核查的输入→模型输出→仲裁→风控/计划→执行**的关键数据链。每次模型判定都应有可展开的 trace；**只保留最近 N 条摘要 ring（≤300，去重/压缩/按 retention 裁剪），不保存全部历史过程/全量特征/日志**；实时面板 + 历史最近列表。

| 环节 | 展示的关键内容（真实来源；没有则 null/说明，不伪造） |
| --- | --- |
| **输入** | 价格/lastBar/数据质量；regime；worldScore/riskScale/block/session/flow；事件（该资产 confirmed 数/净方向/层/概率）；memory_core（samples/win_rate/expectancy/quality/constraints）；经验/notes（若存在）；Evidence 组/覆盖/featureContract（ALL 434：fullmarket+macro+chinese133+time+evidence73；当前证据稀疏如实说明）；经典信号（direction/conviction/net/top3 contributions） |
| **模型** | 模型版本/家族（macro full / fullmarket v2 / v3）、featureContract、三分类 `probUp/probDown/probFlat`、`confidence`、`threshold`、`highConf`、`direction`、`modelNet`、`modelSize`、`conviction`；**无 attention/归因就如实标 `model_output_only`/无**（v2/macro 无 cross-asset attention；v3 same-entry attention 权重尚未导出；不伪造“注意力”） |
| **仲裁** | controlMode（legacy/model_only/model_primary/classic_primary_model_aux/blend/...）、经典 vs 模型方向/分数、driver（model/classic/flat）、一致/冲突/加成/否决/riskMultiplier；按 `arbitration.js` 真实结果 |
| **风控/计划** | riskBudget、sizing/bias/riskMultiplier、cappedBy（gross/symbol cap）、ATR、entry/stop/target1/target2、leverage、planExplain、why skipped |
| **执行/输出** | action（open/hold/watch/skip/blocked/close/rejected/cooldown/waiting）、reason、order（clientOrderId/status/qty/filled/avgPrice/fees/slippage/error）、execution events、cooldown、持仓/opens/trades/equity 变化 |

**API**：`GET /d01/api/yuanxi/decision-trace?symbol=&limit=&current=1` → `{generatedAt, serverNow, control, model, current, recent, limits}`；实时读 snapshot/lastGood/forecast/orders/cooldowns；5s 轮询（可选 SSE）；响应限长、不暴露密钥/全量 feature；ring 落 `state/yuanxi/decision-traces*`，重启可读、失败忽略、不阻塞 tick。**UI**：元始/决策依据首屏「模型决策链 · 实时思维链」：选标的、5s 刷新、最近 ≤20/50 条、步骤条/折叠只读 JSON、空态/失败态、无 attention 说明、复制当前链；文案用“关键输入/输出与归因”而不是宣称读心。

## 2.9 UI 正确性/对齐/实时（task-51）

- 修 `run.goalLine` zh/en：`{{profit}}/{{loss}}/{{hours}}` → `{profit}/{loss}/{hours}`（DSH locale 单花括号；全仓扫其他 `{{}}` 误用；market-radar 自己的 `{{}}` renderer 保留）。
- 运行控制卡片：grid 对齐/数值右对齐等宽；`?` 帮助图标从数值行移到标签旁 info/title（不与 `0 / 99999` 混排）；中英一致；截图 `32-run-control-fixed.png`。
- **实时**：elapsed 用 `session.startedAt` + 客户端 now 每秒/5s 更新（服务端偏差用 snapshot.ts/now 校准）；运行中 5s 刷新 snapshot；切页/visibility 恢复刷新；session start/stop/mode/universe/control 变化后立即刷新；显示“更新于 HH:mm:ss”；不能停留在旧 session 的 100000/1.46h；权益/盈亏/opens/trades/持仓用最新；**`trades` 口径：本轮已平仓（含手动平仓，不含开仓中）**；后端修 manual close 计数（task-50）；`maxTrades` 显示 `x / N`。
- **同类扫修**：元始/模型接入/经验云/演化/历史库/策略库/轨迹等 `?` 混排、undefined/NaN/—、raw placeholder、全量高频列表→最近/分页/摘要（与 retention 对齐）；`docs/UI-REVIEW.md` 记录问题/根因/修复/截图/未做。

## 2.10 模型生命周期、训练室再训练与自动升级（task-52/53/58）

**模型列表不是一次性目录，而是可管理资产**：

- **移除（hide）**：从默认列表隐藏，不删除 ckpt/report/lineage/文件；不可隐藏 active/loop 使用中/被训练选为基座的模型（或提示先停用）；可恢复；audit。
- **加载（load）**：模型列表「加载模型」支持搜索 **被隐藏/被移除、单独训练、外部/独立模型**（report+ckpt 路径或注册产物）；恢复后回到列表并可被训练室选为基座；`GET models?includeHidden=1&q=`；来源徽标 active/loaded/hidden/external/standalone；文件只读引用/复制，不删原文件。
- **模型说明**：每个模型给人话 `description`：一句话定位、支持标的/资产类别（172 OKX 全市场 vs 4 币）、周期、特征契约（fullmarket+macro+chinese133+time+evidence73）、attention 有无、参数量、训练窗口/样本、阈值、evidence 覆盖、paper/live 可用性、适用控制模式、限制/风险与建议（先 paper；不保证）。**不营销、不把 v3 可用说成 v3 有效。**
- **选基座继续训练**：训练室选择已加载模型（macro/fullmarket v3/外部）为 base，`POST models/retrain` → 隔离新版本；macro 走既有 finetune/train；v3 走 `v3_train.py --init-from <base ckpt>`（warm-start；新 version 写 `parentVersion/initFrom`，不覆盖 base）；训练中/完成/失败/日志可查；完成后回模型列表，由门控决定是否晋升。训练数据来自最新全市场快照/D-01 经验证据；**当前 v3 evidence train/val=0 的诚实限制要在模型说明/训练报告显示**；手动策略权重/控制配置写入 run manifest，不假冒成“直接改 v3 权重”。
- **自动再训练/门控升级**：`yuanxi.autoTrain` 可配（默认关闭/建议只开 paper 门控）：触发（间隔/新数据/新成交/新笔记/经验/手动权重变更/手动按钮）→ 隔离 retrain → 与 incumbent 在未见 holdout/6 指标/样本安全下限门控 → accepted 才晋升（写 lineage/previous 可回滚），rejected 保留 incumbent；`autoPromote: off|paper|live`，**默认 off；建议 paper；live 必须显式确认，不静默平仓/切实盘**；失败/门控拒绝不影响当前模型/loop。**“越来越准/稳”不保证**：当前自进化 3 窗口全 reject；先跑通机制与记录，不能宣称已自动变强。
- **v3 接入**：实现 `fullmarket/live_v3.py`（434 维/evidence 实时或 zero-mask 如实/契约校验/输出同 D-01 forecast）后，`v3_all` 等可进入 paper/live 候选（仍先 paper；v3 无 edge/65% 未达）；`v3_noev`（evidenceDim 0 且 ALL）仍拒绝，smoke 拒绝；缺 live_v3 的旧版不再阻断已支持 v3 的安装。

## 2.11 模拟盘与实盘同时开启并复用（task-54/58）

**用户诉求**：paper 与 live 应能同时开着，复用同一模型/loop/forecast，而不是一切 target 就停掉另一边/平掉另一边。

- **复用**：同一 active 模型、**同一个推理 loop 与 forecasts** 同时服务 paper 与 live；不启动第二个 loop、不重复 LLM/模型推理、不重复 refresh；engine tick 对同一批 signals 做两套账户执行（paper ledger + live venue）。
- **隔离**：两套 session/ledger/positions/equity/trades/opens/risk/stop/target/冷却/复盘/基线；paper 成交绝不写进 live orders/positions/venue；live 失败/拒单/冷却不影响 paper（除非全局数据/模型不可用/kill switch）；live 手动仓位/对账只对 live；paper 不动真实资金。
- **配置/会话**：paper、live 独立会话槽（建议 `sessions:{paper,live}` + 旧顶层 `session` 兼容；迁移旧 `session.json` 不丢历史）；`target` 支持 `paper|live|both`（或 live+parallelPaper）；默认不自动开 live；`both` 需显式确认，live 仍需 liveEnabled+keys+simulated=false；停/切/回滚/移除模型不误停另一轨；有持仓时 flatten 语义按账户分别确认。
- **UI**：运行控制/模型区显示 paper 与 live 两会话卡片（权益、盈亏、已运行、已平仓、已开仓、持仓、loop 状态、当前模型/controlMode）；「同时开启模拟盘」开关；单 paper / 单 live / 双轨 / idle 清晰；不假装双轨已实现（若后端只完成 live+parallel paper 要标真实差距）。
- **测试**：隔离 state+mock venue：单 paper/单 live 旧行为兼容；both 同 tick 两套订单/持仓隔离；拒单/冷却互不影响；liveEnabled=false → 仅 paper；停 paper 不影响 live；切模型/rollback 保留两轨；paper 不写 live orders。

## 2.12 决策链自然语言化（task-56/58）

**问题**：原 trace 五段（概率/阈值/net/ATR/basis…）对普通人太数学。**解决**：维护可扩展翻译规则 + 人话解释层；默认展示人话，技术五段/JSON 折叠可核查。

- **规则表**（`explain.js` / `TRACE-LANGUAGE.md`）：actions/reasonCodes/controlModes/factorReasons/riskBlocks/evidenceGroups/modelFamilies/glossary；未知 code 按模板 humanize，不硬造因果；规则带版本/维护说明（新增 reason 时补映射+测试）。
- **人话输出**：`headline/summary`（这只标的现在怎样、为什么开/不开/持有/被拒）+ `steps`（看到了什么/模型怎么想/仲裁/风控/计划/执行）+ `verdict` + `whyNot` + `warnings` + `evidenceNote` + `glossaryTerms`；中英双语；面向普通用户，先结论后原因；**重要警告单独突出**（如 `data_degraded` = 行情数据不合格/风控暂停，不是模型看空；拒单/最小手数/冷却；v3 evidence zero；模型未覆盖；legacy）。
- **数学→人话**：概率→“看涨/看跌/看不清 %”；confidence/threshold→“把握 4.3 分 vs 高置信门槛 14.3 分”；net/conviction→“经典策略偏空/分歧（净分）”；因子 top3→“趋势跟随说空（最强）、突破说空、事件冲击平静（中性）”；riskBudget/ATR/stop/leverage→“最多愿亏 0.3U，名义 8.96U，10x，止损距入场约 0.5%”；`model.present=false`→“这只不在模型覆盖（旧 4 币）；当前由经典/未参与”；`legacy`→“旧行为：4 币用模型，其余经典”；`model_primary`→“模型为主；模型没把握/数据不合格→空仓”。
- **诚实边界**：无 attention 权重就说明“模型只输出概率/方向，没有注意力权重；不是 LLM 内心独白”；二分类不造三分类；evidence coverage 0/zero-mask 明确“这次证据层未生效，不能说事件/笔记在起作用”；所有数字可回指 raw trace；不把概率写成确定、不保证盈利。
- **保留技术视图**：默认人话；可展开五段技术链/只读 JSON；API 增 `explain`（或独立 `/decision-explain`），不替代真实 trace。

## 2.13 演化第三视角/概念图 v2 与决策轨迹治理（task-57/58）

- **概念图 v2**：在旧六阶段（市场输入→决策→执行→复盘→经验→核心）上增加真实模块 lanes：模型与接入（active/家族/注册/隐藏/加载/再训练/门控）、控制模式（legacy+8 模式）、Evidence Fabric（8 组 73 维/覆盖/稀疏）、数据生命周期（hot/warm/cold、retention、rollup/gz/备份）、决策链（trace ring 计数/最近/explain）、双轨（paper/live 会话）；节点 `count/quality/updatedAt/empty`，边表示真实关系（based_on/produced/evaluated_by/retained_by/traced_by…），**无数据为 0/未启用，不造假边/假数**。
- **第三视角**：从真实 D-01 state/config/catalog/retention/trace 读 `layers`（数据→模型→控制→evidence→memory/evolution→execution/双轨→retention→trace→训练室）+ `currentState`（mode/active/loop/dataDegraded/equity）+ `whatToWatch`；**不硬编码旧 4 币/100000 纸面**；如实显示当前 paper 被 data_degraded 阻断、evidence 稀疏、自进化全 reject、v3 未验证。
- **决策轨迹**：普通页面不再铺原始事件流；`决策轨迹` 改为「训练与审计日志」入口：计数/最近 ≤20 摘要/导出（受权限与脱敏限制）/说明“原始轨迹默认只写日志，用于训练/审计；当前 trace 不直接进入 v3 训练特征，模型训练主要用成交/经验/证据/评估；不要把它冒充为训练已用”；存储走 retention hot/warm/cold（高频可 gz/rollup）；平台仍保留日志供排查与未来训练用。`EVOLUTION-VIEW.md` 写清阶段/边/来源/维护方式/诚实限制。

## 4. 落地路线（task 编号）

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| P0 | 全市场数据 172 + v2 模型/评估/隔离 live once + D-01 provider 通用化（deploy.symbols/control） | ✅ 已完成（v2 数字诚实；未切实盘） |
| P1 | **Evidence Fabric**（审计矩阵 + schema/adapters/因果特征/Feature Registry；事件 hit/miss/proxy、经验/笔记/方法/策略/历史/演化/成交） | 🔄 task-43 evidence-dev |
| P2 | **全证据 v3**：ALL 契约 + evidence encoder + cross-asset attention + 训练/评估（对比 v2/基线/消融） | ⏳ task-44（等 P1 接口） |
| P3 | **自进化 v2**：全数据回放/walk-forward/门控/真实成交/命中校准/lineage/漂移；真实回放验证 | ⏳ task-45（等 P1/P2） |
| P4 | D-01 172 标的性能（并发限流/covered 快速路径）+ UI 分页/池搜索 + 根 client bundle | 🔄 task-42 market-engine-dev |
| P5 | 全市场 live loop 真实刷新（每边界 172 bars+context）与安全切流/回退；paper→live 验证 | ⏳ 待做（task-41 once 已有；未切默认） |
| P6 | 文档/介绍（本文扩充为正式说明）、发布、实测报告、回滚 | 进行中 |
| P7 | **经典×模型协同控制**（7 模式+权重/否决/加成/冲突/回退；配置 UI；默认旧行为兼容） | 🔄 task-46 market-engine-dev |
| P8 | **隔离训练 + 模型注册表 + 一键「用于实盘/用于模拟盘」**（导入/部署/切换会话/loop/模式/universe、确认+flatten、回滚、UI） | 🔄 task-47 activation-dev |
| P9 | **全市场 live 数据刷新**（每 4h 增量 172 bars + context） | 🔄 task-48 collector-dev |
| P10 | **数据生命周期治理**：高频降频/去重/rollup/gzip/TTL/容量/备份 + 存储摘要（hot/warm/cold；不展示全量高频） | 🔄 task-49 collector-dev |
| P11 | **模型决策透明**：实时“决策链/思维链”后端 trace + 最近 N 条 ring + 运行控制数据修复（manual close 计数/实时进度） | 🔄 task-50 market-engine-dev |
| P12 | **UI 修复与透明面板**：占位符/对齐/实时/同类扫修 + 实时决策链面板；截图/UI-REVIEW | 🔄 task-51 ui-dev |

**验收口径**：每个阶段都必须有真实命令/计数/耗时/测试/OOS 指标；未达标如实写；不得把事件 1 条 hit、经验 3 条当“已学习”；不得把 65% 未达说成达成；不把未切实盘的模型说成已参与实盘；不把“经典用了 eventBias”说成全量模型用了。

## 5. 给用户的直接回答（当前）

- **事件**：classic 用了 `eventBias`（已确认事件→情绪）与 world 风险分数；**全量模型没用**。
- **全球**：classic 用 worldScore/strategicScale；**全量模型没用**；无历史序列。
- **命中/未命中**：来自 scenario outcome，只做 UI/lesson/校准；**模型/eventBias 没用**；当前 1 hit/0 miss/10 待定。
- **经验云/轨迹/笔记/方法/策略/历史/演化/真实成交**：**全量模型都没用**；部分 classic 用 memory_core；真实成交未回灌。
- **正在做的统一方案**：Evidence Fabric（统一证据/因果/算子/Registry）→ 全证据 v3（一个模型含全市场+中国术数+证据+跨资产 attention）→ 自进化 v2（全数据+真实成交+命中校准+walk-forward 门控）→ 全市场 live 接入；**尚未完成，不夸大**。
- **你现在可以做的**：继续使用/积累事件、场景 hit/miss、笔记、经验、真实成交；这些会被 Evidence Fabric 以 mask/coverage 方式承接；数据越多，模型/自进化的样本与校准才越有意义。实盘仍按你已开启的 1.0.61（4 币旧 full + 16 classic、AMZN 10x、约 6U）运行，未切换到全市场模型。

## 7. 2026-12-18 18:52 更新：v3 首轮 + evidence 覆盖 + v2 HC 更正

### 7.1 v2 fullmarket 高置信指标更正（重要）

`fullmarket/eval.py::tiers_report` 旧实现高置信子集 acc/netMean 用了常数 `pup=0.75`（假设全做多），当高置信含做空时错误；已修为实际方向 `pup=P(up)+0.5P(flat)`。**overall acc / netMean / hit / 3类 / per-profile / per-kind / per-asset / byMonth / 基线不变**，仅高置信数字更正：

| v2 fullmarket (172, corrected) | 旧错误值 | 更正 |
| --- | --- | --- |
| overall acc | 0.505028 | 0.505028（不变） |
| netMean | −0.001937 | −0.001937（不变） |
| hc20 | 0.512081@25.60% | **0.518696@25.60%** |
| hc10 | 0.517988@13.20% | **0.536681@13.20%** |
| hc30 | 0.505162@36.21% | **0.511550@36.21%** |

`fullmarket_report.json` / ckpt metrics / REPORT.md / data 副本已重写并追加更正说明；本文其它处旧数字以本节为准（文本替换只覆盖了主要处）。

### 7.2 v3 首轮（真实 172，同 split/test 96,848；3 seeds；`v3_*` 报告）

| run | features | params | overall acc | netMean | hc10 | hc20 | hc30 | 预测分布 |
| --- | --- | ---: | ---: | ---: | --- | --- | --- | --- |
| v2 fullmarket (corrected) | 361 | 516,484 | 0.505028 | −0.001937 | 0.536681@13.20% | 0.518696@25.60% | 0.511550@36.21% | long 68,232 / short 28,616 |
| **v3_noev**（attention 消融，无 evidence） | 361 | 747,060 | 0.528612 | −0.000515 | 0.537437@15.65% | 0.538604@30.04% | 0.537392@43.15% | **0 long / 96,848 short（全部做空）** |
| **v3_ALL**（ALL+attention+evidence 73） | **434** | **765,780** | **0.530636** | **−0.000563** | **0.535553@13.00%** | **0.536218@26.63%** | **0.536003@40.58%** | 9,984 long / 86,864 short（90.3% 空） |

- v3_ALL：version `ys-macro-v3_all-20261218-104323`，3 seeds，146.06s（data 13.86s、train 126.87s）；**65% overall/hc 均未达**；acc3 0.4831；baselines alwaysDown 0.528612/−0.000515、alwaysUp 0.471388、mom4 0.481156。
- v3_ALL byKind：crypto 0.549884 / stock 0.506256 / etf 0.516301 / commodity 0.509994；4 币子集 0.536155（n=2,268）；8h 0.5368 / 12h 0.5315 / 24h 0.5257 / 4h 0.5281。
- **诚实解读**：v3_ALL 相对 alwaysDown overall +0.20pp，但 netMean 略差于 alwaysDown、hc20 低于 v3_noev；本 test 期普跌，v3_noev 学成 **100% 做空**、v3_ALL 90.3% 做空 → 所谓“提升”很大程度是方向混合比例变化（0%→10.3% 做多）+ 参数/正则，**不能归因于 evidence 信息有效**。v3 相比 v2 overall +2.56pp，主要来自 attention/新模型容量与做空偏置；**仍无稳定 edge**；不能宣称赚钱或较准。
- **cross-asset attention 真实现**：same-entry block attention（token=asset-CNN+symbol/kind+evidence；2 层 TransformerEncoder、4 heads、d_model128、FFN256、pre-padding mask；训练 K=24 tokens/group，评估每组全部有效标的，test 96,848/96,848 覆盖；所有 token 监督）；**不是全局 172 节点图、不是跨时间/跨市场图**；v2 横截面/市场状态仍保留。
- 消融（v3_all_noattn / v3_all_nochinese）服务侧追加中；报告 `v3_ABLATION.md`。
- **Evidence 实际覆盖**（audit 10:48Z；`data/yuanxi-macro/evidence/audit.json`）：全 4h 网格 4311×172 中仅 **82 个边界（2026-12-04 20:00Z→12-18 08:00Z）**有 evidence；train/val 实际 test 前全为 0+mask0；test 尾段 calibration 14,104 cells（28.8% test 边界行）、event 41、memory 16、history/evolution 各 688；**global / narrative / fills 0**（global 首快照 10:34:38Z、fill 最早 09:48Z 都晚于 test 末边界 08:00Z）。v3_ALL 的 73 维 evidence **train/val 全 0**、test 仅尾段 → **当前不足以验证 evidence 的预测增量**；只能证明“列+mask+contract 已承接、不静默丢组、缺失不造假、不泄漏”。事件 proxy 仅 3 resolved（全 intraday 4h，shrunk≈0.714，不能宣传 71% 准确率）；scenario 1 hit/0 miss；notes 0；experiences 3；fills 3；这些是冷启动事实，随积累增长。
- **v3 未被激活**：`activation` 运行时探测 v3 缺 `live_v3.py`（当前 fullmarket live.py 只支持 v2 的 361 维），故 v3（ALL/noev/smoke）仅登记展示、`canActivate=false`，不会假切；v2 (172的 361 维) 支持「用于实盘/用于模拟盘」（全市场刷新/loop + 激活流程 task-47/48）；v3 的 live 推理待下一步接入（需要 v3 contract/evidence 特征 + ckpt 的 inference loop）。
- **下一步**：task-45 自进化 v2（真实成交反馈/事件命中校准/全数据回放/walk-forward 门控/lineage）；v3 live 推理（evidence 特征实时构建 + ALL ckpt + 激活）；等数据积累（事件/场景结果/笔记/经验/真实成交/全局快照）后再评估增量；不要用“v3 ALL 比 alwaysDown +0.2pp”宣传有效。

### 7.3 v3 消融（task-44 完成；`data/yuanxi-macro/research/v3_ABLATION.md`）

| run | features | params | overall acc | netMean | hc10 | hc20 | hc30 | long/short | 耗时 |
| --- | --- | ---: | ---: | ---: | --- | --- | --- | --- | ---: |
| v2 fullmarket (corrected) | 361 | 516,484 | 0.505028 | −0.001937 | 0.536681@13.20% | 0.518696@25.60% | 0.511550@36.21% | 68,232/28,616 | — |
| v3_noev | 361 | 747,060 | 0.528612 | −0.000515 | 0.537437@15.65% | 0.538604@30.04% | 0.537392@43.15% | 0/96,848（全空） | 109.8s |
| **v3_ALL** | 434 | 765,780 | **0.530636** | −0.000563 | 0.535553@13.00% | 0.536218@26.63% | 0.536003@40.58% | 9,984/86,864（90.3%空） | 146.1s |
| v3_ALL no-attention | 434 | 500,820 | 0.529448 | −0.000572 | **0.551985@10.50%** | **0.540817@28.93%** | 0.536903@43.42% | 8,705/88,143 | 112.7s |
| v3_ALL no-chinese | 434 | 765,780 | 0.527683 | −0.000561 | 0.528636@15.67% | 0.531653@29.13% | 0.532543@41.20% | 6,298/90,550 | 138.1s |

- 所有 run 均远未达 65%；**没有任何 run 在净收益上稳定超过 alwaysDown（0.528612 / netMean −0.000515）**：ALL overall +0.20pp 但 netMean 更差；no-attention hc10/hc20 最高（.5520@10.5% / .5408@28.9%）但 overall/netMean 更低、参数仅 500k（attention 增益未被净收益证实，差异噪声级）；no-chinese overall 最低但 netMean 接近 → 不能强结论“chinese 有效/无效”。
- **方向混合主导**：本 test 期普跌；noev 100% 空（=alwaysDown）；ALL 90.3% 空；noattn 91.0% 空；nochinese 93.5% 空；v2 70.5% 多。各 run overall 差异主要来自做空比例与少数做多样本，不是已证实的 alpha。
- **evidence 增量不可验证**：train/val 0；test 尾段仅 calibration 28.8% 边界行、event/memory/history/evolution 最后 4 边界、global/narrative/fills 0；不能归因 evidence。**不宣称“越来越准/稳”**；多窗口验证见 task-45 自进化（如实报告；已有数据大概率无显著改进）。
- **v3 live 推理未接**：activation 探测到无 `live_v3.py`，v3 仅登记展示、不可激活（不假切）；全市场 v2（361 维）可激活（激活/刷新/loop 已具备）；v3 的 inference（434 维/evidence 实时构建）待下一步；旧 full 4 币/全市场 v2 仍可按按钮切换（默认实盘未动）。
- 训练/测试：v3 测试 11 条 + tail 6 条 + eval 回归；Python 全量 **201 tests OK（57s）**；Node 557/556/1（旧 Windows symlink）由 task-46 报；task-45 自进化 v2 进行中（真实成交/事件命中校准/walk-forward 门控/lineage/真实回放；不保证提升）。
