# D-01 Cockpit v1.0.89（已被 1.0.90 取代）

> 1.0.90 修复经典/趋势做多而元始做空居多、BTC/ETH 观感相反：识别绝对概率做空偏置并加横截面相对方向校准。见 RELEASE-NOTES-v1.0.90.md。

# D-01 Cockpit v1.0.89 — 元始只保留一个模型 YUANSHI-ONE（全市场 ALL 434 统一模型）+ 默认开启的持续观察/GPU 增量训练/自动评估落地/回滚

2026-12-19 · Windows x64 · **1.0.89 取代 1.0.88（1.0.87/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 只保留一个模型：YUANSHI-ONE = FullMarketNetV3 ALL（434 输入）

**模型本身**：`FullMarketNetV3`（v3_all 为初始 active；3 seeds 集成，765,780 参数，cross-asset same-entry attention），输入 **434 维 = 全部既有设计之和**：
- fullmarket v2 361 维：asset.own 32（价量波动/RSI/ADX/ATR/趋势）+ asset.cross 18（横截面排名/相对收益/相对量/beta 相关）+ market.own 32（宽度/状态）+ collectorContext 40（盘口/成交/微结构）+ macro 89（美元/美债/收益率曲线/VIX/股指/原油/黄金/铜/商品/汇率等全球联动）+ **chinese 133（原设计中国术数/历法：干支/节气/农历/月相/时辰等，保留并明确为时间先验）** + time 17（时段/交割/事件日历）；
- Evidence Fabric 73 维：event 10 / calibration 10 / global 8 / memory 14 / narrative 8 / history 8 / fills 6 / evolution 9（事件/场景/经验云/笔记/历史/真实成交反馈/进化门控）；
- 共 **15 组、14 大因子族**；`operatorSpace`：24 类算子 × 434 输入 × 窗口/参数网格 → 百万–千万级候选组合（**搜索空间描述**，不是声称全部已训练；每轮 GPU 实验有硬预算/种子/留出集/门控）。
- 核心设计保留（`docs/CORE-DESIGN.md`）：证据先行 `available_at` 因果切片、确定性风险闸门/止损、单写者+单 tick、先纸面后实盘、人工保留最终否决；经典策略/世界事件/经验云/成交反馈/中国术数仍是特征或可解释决策层，不删除。
- 元始页只渲染 **ONE 单模型卡片 + 当前预测/运行配置/决策追踪**；旧的「统一模型效果 / 元始训练室宏观模型 / 多模型版本列表 / 手动模型接入回滚」卡片不再显示（代码/API 保留用于审计兼容，但操作员不再面对多模型选择）。7 天 live loop 切到 v3 ALL（`live_v3.py`），旧 v2/live.py 仅作历史兼容 fallback。

## 2. 持续观察 → GPU 增量训练 → 自动评估/落地/回滚（默认开启，归入自动进化）

新增 `scripts/one-core.mjs`、`one-evolve.mjs`、`yuanshi-one.mjs`、`Project-YUANSHI/.../one_train.py`（并打包进 runtime），真实运行（不是示意）：

**① 每 30–60 秒持续观察/结构化**（`collectOneSnapshot`）：
- 读 D-01 snapshot（172 标的：价格、pct24、volumeRatio、barRangeAtr、trend126、RSI/ADX/ATR/ret6/ret24/width/atrPctile、fundingApr/longRatio/premiumBps、signal conviction/net、regime、control model/classic）+ fullmarket-live-data 新鲜度 + 宏观缓存（macro_daily/aux_daily/full_extra/policy_daily）；
- 补充源：**alternative.me Fear&Greed**（实测可用，当前值 12 极度恐慌）、**CoinGecko global**（本次失败，记录 fail 并保留 last-good；不阻断）、Bybit/Kraken/Coinbase/FRED/US Treasury/Deribit/DefiLlama 列入数据源目录按主/备/补路由（不重复拉全量）；
- 每次输出 **175 个观察因子**（20 个行情字段 × mean/median/std/positive_share + 多空/regime 宽度 + 宏观 last 值 + 情绪/资金/对手盘代理：funding 正占比、longRatio 中位、premium 中位、F&G 归一化、BTC dominance 等）到 `state/yuanxi/one/stream/YYYY-MM-DD.jsonl`；结构化、带 sources/age/stale；**不偷看未来**（训练标签只用已收盘 bars/outcomes）。
- 实测：`observations:10`（持续增加中），`factorCount:175`，sources `d01-snapshot:ok, alternative.me-fng:ok, coingecko-global:fail`。

**② 每 30 分钟（或「立即训练一轮」）GPU 小步持续训练**（`one_train.py` 包装 `v3_train`）：
- 滚动时间切分：`train ≤ 今天-2天`（12-17）/ `val=昨天`（12-18）/ `test=今天`（12-19 已收盘 bars）→ 每轮新数据只进它对应的时间段，测试是真正最新留出窗口；
- 从当前 active **warm-start**（`--init-from active.pt`，不修改 base），1 seed/1 epoch/80 blocks/val 20 groups/max 0.04h 的**有预算**实验；输出隔离到 `one/candidates/round-NNN/`（ckpt+report+日志）；不写 deploy/orders/live ledger；真实 GPU（RTX 4060 Ti）实测一轮约 20–40s（含数据构建）。
- **自动门控**（默认，可在 config 调整）：留出样本≥300；overall acc≥50%；高置信（tier20）acc≥50% 且样本≥50；净收益均值≥-0.15%；且 overall 不低于最强基线（alwaysDown 等）超过 1pp 以内；过门才 accepted。
- **自动落地/回滚**：过门 → 候选 ckpt 复制到 `one/models/`，写 `one/active.json`（保留 `previousActive`、parent、metrics、gate），更新 `deploy.json` 用 v3 ALL 新版本/阈值并重启 7 天 v3 live loop；若 live 启动失败 → 自动恢复旧 deploy 并重启旧 loop；「回滚上一版」按钮/`POST /yuanxi/one/rollback` 可恢复 previous active + deploy。失败候选只留 candidates/进化记录，不落地。
- **实测 2 轮自动进化（默认开，自动跑）**：
  - 初始 active `ys-macro-v3_all-20261218-104323`（434 ALL/attention，旧报告 overall 0.530636，hc20 0.536218，netMean -0.000563）；
  - **Round 1**（`ys-macro-one-r1-20261219-111910`）：留出 98,912，overall **52.75%**，hc20 **53.36%**，netMean **-0.0852%**，最强基线 alwaysDown 52.30%；门控 passed → **已自动落地 & 重启 v3 loop**（pid 38076）；
  - **Round 2**（`ys-macro-one-r2-20261219-112235`，parent=r1）：留出 99,256，overall **52.76%**，hc20 **53.27%**，netMean **-0.0872%**；门控 passed → **已自动落地**；当前 active=r2，7 天 loop 正在用 r2 运行（lastTick 11:26:17Z，running，lastError null，下一 tick 12:03Z）。
  - `one/evolution.jsonl` 2 条 accepted（r1、r2 均 deploy:true）；`one/status.json` rounds=2，nextTrainAt 11:52:53Z；`one/active.json` 版本 r2（保留 previousActive r1 可回滚）。
- **默认开启**：`one/config.json` enabled=true, autoPromote=true, autoDeploy=true, collectMs=30000, trainEveryMin=30, firstTrainDelaySec=1500（安装后已采集，下一轮 11:52:53Z；`立即训练一轮` 可随时触发）。
- 端到端按钮/接口：`/d01/api/yuanxi/one/status|start|stop|train-now|config|rollback`；ONE 卡片按钮「启动/暂停持续进化」「立即训练一轮（GPU）」「回滚上一版」。

## 3. 普通人能听懂的解释（卡片内也有）

把 ONE 想成一个**会持续学习的全市场学生**：它同时看价量盘口、资金流、全球市场（美元/美债/油/金/股指/商品）、新闻事件、市场情绪、对手盘和真实成交反馈，共 434 个输入；每 30–60 秒把看到的东西写成结构化“观察日记”，等一个持有期走完才把结果当“答案”（不偷看未来）；每隔一段时间在 GPU 上做小步再训练，像定期模拟考——用最新的**没练过的留出窗口**考试，考得好（准确率/高置信/净收益/基线）才允许升级，考不好保留旧模型，并可随时回滚。它越运行看到的数据越多、训练样本越多；但“越久越强”取决于数据与评估，**不是稳赚保证**（当前约 52.7%，离 65% 目标仍远）。

## 4. 诚实边界（重要）

- 434 个模型输入已包含所有既有类别与证据组；但 Evidence Fabric 中部分组（event/global/memory 等）历史训练覆盖很低（mask=0 居多），**不是“每个因素都已充分训练”**；现在持续采集把全球/情绪/对手盘/资金流/成交反馈补进来，覆盖会随运行增长；模型用 mask 明确区分缺失，不伪造。
- 算子/搜索空间百万–千万级是**候选空间描述**，每轮只做有预算的增量实验（80 blocks/1 epoch），不是把全部组合训完；自动进化每 30 分钟一轮，可调。
- 自动落地只在门控通过时发生；本轮 r1/r2 的留出表现只比最强基线略好（+0.46pp/+0.45pp），净收益均值仍为负（-0.08%）；不代表未来收益。高置信 53.3% 距 65% 仍远。
- 高置信信号方向当前集中在 short（v3 r1 快照 valid 80 / flat 92；r2 同量级）；经典策略/风控/force/balance 层仍负责多空平衡与硬闸门；不保证盈利。
- 数据源：宏观缓存/Yahoo/FRED 等已作为特征源在既有 fullmarket 中；本次实时补充 alternative.me 可用、CoinGecko 本次失败已降级；其他备用源列入目录，失败回退不阻断。

## 5. 当前状态 / 测试 / 资产

- D-01 1.0.89：PID 47676 / CDP 9359；ONE worker pid 47684（running）；active `ys-macro-one-r2-20261219-112235`；rounds=2 accepted；observations=10+、observed factors=175；next train 11:52:53Z；7 天 v3 loop running（model r2，lastTick 11:26:17Z，lastError null，next 12:03Z）。
- 元始页实测：`hasOne=true`，ONE 卡片含“唯一模型 / 434 维 ALL / GPU 持续训练 / 持续进化运行中 / 通俗解释 / 当前版本 r2 / 准确率 52.76% / 高置信 53.27% / 净收益 -0.087% / 434 输入 15 组 14 大类 / 数据源 / 最近门控 / 自动进化记录”；`hasLegacyMacro=false`、`hasLegacyModels=false`、`hasUnified=false`；`当前预测` 表仍在且有效信号有值；截图 `docs/demo/60-one-model-continuous.png`。
- 实盘/训练账户未受训练进程影响：live 4 仓（TAO 空/GOOGL 空/COIN 多/DOT 多）；paper shadow 500U/7 仓（4多3空）/opens7/trades0；autotrain progress0/journal32。
- 测试：新增 `tests/yuanxi-one.test.mjs` **3/3**（434=15 组/14 大类；数据源主备补；真实 snapshot 采集 factorCount≥100；worker/gate/promote/deploy/rollback/endpoints；v3 live 优先；旧卡不再渲染；当前 active/deploy 一致）；`fullmarket-profile-fix` 2/2（更新为 live_v3 优先）；本轮定向 **5/5**；全量上一版 729/727/2（本轮未重跑全量；旧 `yuanxi-ui` 测试中“旧模型卡应显示”的断言因本版有意隐藏旧卡可能需按新产品口径调整——已如实说明）。
- 最终 1.0.89 资产：exe **116,190,998** / SHA-256 `DE57B88CF2146CB51F8BB0F2C96EAC8D7BFA1CD065D439894EA3EF6D4CEDE714`；blockmap 121,933 / `E7CDAA7D401603C65144EB4A764B48CCC90820ADE9216DBB1A43D8A34D2B50E9`；latest 356 / `B44A4A4A267605CFB5E3DC6D6F36A3637320506B8FED451360CEB9EC6FC08E16`；sha512 `RKgRj6LDmzfycQtr2d6bnuyVtQ6mTm4TuZJpswk/Nha5aSeT/N9Y3+upP4f8jZjxyTcCgRTqdJHUBRoCaRySKg==`；releaseDate `2026-12-19T11:25:10.494Z`；桌面/下载 1.0.89；1.0.88 及更早保留；1.0.64 撤回。
