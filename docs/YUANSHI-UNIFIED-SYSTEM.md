# YUANSHI 统一系统：全市场 · 全证据 · 自进化

> 2026-12-18 · 顶层设计 + 现状审计 + 落地路线。相关：[YUANSHI-ALL.md](YUANSHI-ALL.md)（v2 全量模型）· [fullmarket_REPORT.md](../data/yuanxi-macro/research/fullmarket_REPORT.md)（172 全市场首版）· [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md) · [RELEASE-NOTES-v1.0.61.md](RELEASE-NOTES-v1.0.61.md)。
>
> **状态声明**：2026-12-18 18:45 本地。全市场 v2（172 标的、1,673,224 行 1h、FullMarketNet 516,484 参数）已训练并诚实评估（test overall 0.5050，hc20 0.5121@25.6%，65% 未达，跑输 alwaysDown 0.5286）；D-01 provider 已通用化（deploy.symbols 172）；**尚未把全市场模型切到用户实盘**。统一证据层（Evidence Fabric）、全证据 v3 模型、自进化 v2 正在实现（task-43/44/45），本文是设计与审计基线，不是“已完成”的宣称。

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
7. **No guarantee, measurable claims**：目标是“越来越准、越来越稳”，但只能以滚动 OOS + 校准 + 真实成交滑点/费用 + 稳定性来验证；当前 v2 结果弱（overall .5050、hc20 .5121@25.6%、netMean −0.00194、65% 未达），不会凭空变强。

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

**验收口径**：每个阶段都必须有真实命令/计数/耗时/测试/OOS 指标；未达标如实写；不得把事件 1 条 hit、经验 3 条当“已学习”；不得把 65% 未达说成达成；不把未切实盘的模型说成已参与实盘；不把“经典用了 eventBias”说成全量模型用了。

## 5. 给用户的直接回答（当前）

- **事件**：classic 用了 `eventBias`（已确认事件→情绪）与 world 风险分数；**全量模型没用**。
- **全球**：classic 用 worldScore/strategicScale；**全量模型没用**；无历史序列。
- **命中/未命中**：来自 scenario outcome，只做 UI/lesson/校准；**模型/eventBias 没用**；当前 1 hit/0 miss/10 待定。
- **经验云/轨迹/笔记/方法/策略/历史/演化/真实成交**：**全量模型都没用**；部分 classic 用 memory_core；真实成交未回灌。
- **正在做的统一方案**：Evidence Fabric（统一证据/因果/算子/Registry）→ 全证据 v3（一个模型含全市场+中国术数+证据+跨资产 attention）→ 自进化 v2（全数据+真实成交+命中校准+walk-forward 门控）→ 全市场 live 接入；**尚未完成，不夸大**。
- **你现在可以做的**：继续使用/积累事件、场景 hit/miss、笔记、经验、真实成交；这些会被 Evidence Fabric 以 mask/coverage 方式承接；数据越多，模型/自进化的样本与校准才越有意义。实盘仍按你已开启的 1.0.61（4 币旧 full + 16 classic、AMZN 10x、约 6U）运行，未切换到全市场模型。
