> **已被 1.0.122 取代（重启本轮盈亏修复 + 开仓优先级/高风险仓位控制；121 的自动结算/事件冲击/风险规避经验继续生效）**

# 1.0.121 — 世界剧本自动结算/历史对比/事件冲击（经典 + 元始模型共用风险画像）+ 风险规避型经验（不再只做正反镜像）

> 用户诉求：剧本要能自动判命中/未中/无效、按历史对比学习、新剧本出来就能判断对哪些标的有益/有害；事件出来后经典策略与元始模型都要被瞬时冲击。经验不能全是证伪；经验应该沉淀“规避风险/提高生存率”的稳定规则，而不是这次没触发就无效。

## 1. 世界剧本：自动结算 + 历史对比预测

### 自动结算（by:auto）
- 新剧本 `createdAt`、`baseline`（创建时受影响标的现价，由 /world/scenarios/save 从 lastGood 快照写入）落库。
- `autoSettleScenarios()`（world/scenario-learn.js）按期限窗口检查未结算 confirmed 剧本：
  - 1–3 月 → **24h**，6–12 月 → **7d**，1 年以上 → **30d**；
  - 比较创建时→当前价格（baseline 缺失时用 memory_events 里创建时点附近的 decision price；当前价用 lastGood / 最新 decision）；
  - 影响标的平均涨跌幅 vs 阈值：1–3 月 ±0.5%、6–12 月 ±2%、1 年以上 ±5%；
    - bullish：≥+阈值 → **hit 命中**；≤−阈值 → **miss 未中**；中间 → **flat 无效**；
    - bearish 反向；neutral → flat（无方向假设，不计 Brier）。
  - outcome 写 `{result, by:'auto', method:'price_followthrough', windowHours, thresholdPct, avgReturnPct, assetReturns, assetCount, baselineAt, evaluatedAt, note}`。
- 触发：world 页刷新（worldView）、记忆后台循环（每 15 分钟）、手动按钮“**自动结算/学习**”、POST `/world/scenarios/auto-evaluate`。
- 人工仍可点 命中/未中/无效 覆盖（by:'manual'）；自动结算只处理**没有 outcome** 的已确认剧本。

### 历史对比预测（新剧本立即有判断）
- `scenarioHistory()` 汇总已结算（hit/miss/flat）的分布：按 impact / kind 的命中/未中/无效 / 自动/人工样本；以及每个资产在同类 impact 下的历史平均涨跌。
- `listScenarios()` 给每条附 `prediction`：历史命中率/未中率、样本数、是否“偏命中/偏未中/样本不足”、`assetDirection`（对哪些标的偏多/偏空）、`expectedMoves`（同类历史平均涨跌）。
- UI 每条显示“历史对比预测：…（命中率 xx%，n=…）”与同类历史平均；样本<5 时明确写“历史样本不足（需≥5）”，不冒充判断。

## 2. 事件冲击：经典策略 + 元始模型都受瞬时影响

- `eventShockFor()`（world/event-shock.js）：48h 内、未结算、probability>50% 的已确认剧本，按影响标的聚合（8h 半衰，概率×2−1 为强度），输出每标的 `{score, direction, strength, reasons}` 与全市场 `aggregate`。
- `buildStrategyProfile({eventShock})`：事件冲击直接进入 **direction/风险倍率/入场阈值/策略权重**；每标的 `symbolBias` 乘 `(1 + score×0.28)`（clamp 0.55–1.6）；`eventShock` 摘要写进 profile/rationale。
- `strategyProfileFromState()` 每次 tick 现算（不再用缓存 `currentWorldProfile`），engine 两条路径（live、paper shadow）都使用它：
  - **经典策略**：weights.event/trend/breakout/reversion、threshold、riskScale、symbolBias 立即变化；
  - **元始模型**：共享同一 `sizing.bias` / `riskScale` / 事件策略权重 → 模型仓位的风险预算与名义大小立即受冲击；
  - **不改写模型原始预测**（避免伪造模型证据）；模型下一轮训练会从 Evidence Fabric 的 event/narrative/evolution 特征吸收事件。
- 世界页新增 `data-world-shock-summary`：“当前事件冲击：N 条未结算事件 · 聚合 x · 偏多 … · 偏空 …（作用于经典 + 元始模型共享风险画像）”。

## 3. 风险规避型经验（解决“全是证伪”的设计问题）

旧设计只做 normal-vs-mirror expectancy：对“暂停 X 状态/标的”这类**规避风险**假设，mirror 是反向做，不是“不做”；所以几乎全部被证伪——这确实是设计缺陷。

- 新增 `intent:'risk-avoid'`（`testSpec.claim:'risk_avoid'`）经验类型：
  - 检验：去掉该 regime/symbol 子集后，**最大回撤是否下降 / 总收益是否改善**；且子集本身必须是亏损簇（净收益<0 或低胜率负期望）；样本≥8 才判断；
  - 有效（回撤下降≥0.5pp 或总收益改善≥1pp）→ `validated`；不是亏损簇 → `falsified`（暂停无依据）；改善不足 → `expired`；样本不足 → 保留 candidate。
  - `compareRiskAvoid` + `backtest includeTrades` 提供逐笔；`experienceAutoOutcome` 支持“风险规避有效/无效”标签。
- **谁生成**：`distillReview` 从最差 regime / 最差标的（亏损簇）自动提出风险规避候选（标题“风险规避：…”）；Meta Brain prompt 允许并鼓励 `intent:'risk-avoid'`（可带 regime/side）。
- **怎么落地（真正提高生存率）**：`memory_core` 读取 validated 风险规避经验（`test_spec.intent='risk-avoid'`），写入约束“已验证风险规避经验：暂停该标的/状态新开仓”；`gateFor` 命中该约束 → `blockOpen`（`quality:'risk_avoid'`），只暂停**新开仓**，现有仓位仍按止损/止盈管理；core 也会给 caution/降风险。
- **不要求每次触发**：验证看结构性回撤/亏损簇（历史窗口），不是“这次没发生就无效”；已验证规则保留（7 天等清理只针对证伪/过期；validated 保留）；即使当前没触发，下次进入该标的/状态时 gate 仍会暂停新开仓。
- UI 经验说明更新：明确 alpha 类看正反镜像、风险规避类看去掉子集后回撤/亏损；说明已验证风险规避经验会暂停该标的/状态新开仓。

## 4. 测试 / 发布
- 新增 `tests/scenario-auto-risk-121.test.mjs` 4 项：自动结算（窗口、价格跟随、hit/miss/flat、人工覆盖、未到期不结算）；历史对比预测 + 事件冲击 + shared profile（direction/riskScale/symbolBias）; 风险规避 compareRiskAvoid/autoOutcome/gate block（regime scoped）+ 生成 wiring；UI/engine fresh profile/auto-evaluate wiring。
- 更新 `world-outcome-120`、`river-experience-120` 中随口径更新的文案断言。
- 全量 JS：**816 tests / 815 pass / 1 skipped / 0 fail**。

## 5. 部署后实测（1.0.121 已安装运行）

- **世界剧本自动结算已跑起来**：900 条 confirmed → 已结算 **148 条**（自动 **146**：命中 62 / 未中 75 / 无效 9；人工 2 命中）；未结算 752；到期待结算 467（缺创建时基准价/价格映射的旧剧本无法自动判，已安全跳过，不伪造）。
  - 自动样本：`美国政府·管制·bearish` → 创建时→现在 SPY +3.44% / QQQ +2.89% / BTC +7.71%，均值 +4.68% 与 bearish 相反 → `miss` 未中（by:auto, price_followthrough）；`assetReturns` 完整记录。
  - 历史预测：`美国政府·管制·bearish` 新剧本显示“偏未中（历史命中率 9%，n=79）· 同类历史平均：SPY +1.609% / QQQ +0.9% / BTC +8.033%”。
  - UI：自动结算按钮、`自动结算：累计 148 条（自动 146）· 命中 64 / 未中 75 / 无效 9 · 到期待结算 467`、`自动·价格跟随`、预测行、说明均已显示。
- **事件冲击已进共享画像**：当前 34 条未结算事件、聚合 **-0.03**；偏多 AUSDT/ETFUSDT/300USDT、偏空 NVDAUSDT/QQQUSDT/SOXXUSDT/CNYUSDT/BTCUSDT/SPYUSDT；`profile.eventShock` 进入 direction/riskScale/threshold/weights/symbolBias；`strategyProfileFromState()` 每 tick 现算，engine live + paper shadow 两条路径均使用（经典与元始模型共享风险预算/仓位 bias；模型原始预测不被改写）。世界页“当前事件冲击”摘要可见。
- **风险规避经验真实通过 1 条**：手动跑自动进化：attempted2 → **validated 1**（`风险规避：AKEUSDT 近期失败教训累积 80 次，是否应暂停新开仓`；22 笔净 -25.36%，最大回撤 32.24%→去掉后 0%，`风险规避有效`，已自动晋级生存规则）+ falsified 1；当前 **validated1 / falsified26 / expired1 / candidate1**；growth 升到 **Lv.5 检验者**（validated1、validatingPlus1）。
  - `memory_core` + `gateFor` 直读 validated 风险规避经验：即使标的不在 core 表也会 `blockOpen`（`quality:'risk_avoid'`，“已验证风险规避经验…暂停该标的/状态新开仓”）；regime-scoped 规则只暂停该状态、现有仓位照常管理；不要求每次触发。
  - UI：规律与验证显示“候选1 / 验证中0 / 已验证1”，`风险规避：AKEUSDT…` 行标“已验证”；legend 已解释 risk-avoid 检验与暂停新开仓。
- 全量 JS：**816 tests / 815 pass / 1 skipped / 0 fail**。
- 已知边界：1) 老剧本缺创建时基准/价格映射（到期待结算 467 条）不会自动判，需新剧本（保存时写 baseline）或人工；2) 历史预测 n≥5 才给“偏命中/偏未中”，否则明确样本不足；3) 事件冲击只作用未结算 48h 内事件，且不改写模型原始预测；4) 风险规避经验样本要求≥8 笔；symbol 级验证时“去掉后=空仓”属正常（该标的全部交易即风险子集）；5) auto-meta 可能按不同失败计数生成多条同 key 风险候选（会随验证收敛）。
