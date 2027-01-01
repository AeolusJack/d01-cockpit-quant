# 1.0.126

- **训练持仓一直 0 笔修复**：启动后 session running、账本 487.96、171/172 行情 live、70 个方向候选、49 个合格（扣 extreme/风险规避/INIT），但 world.score=-0.6834 → strategicScale block=true → paper shadow 的 worldBlock OR 世界硬闸门 → blockAll=true → paper.step 跳过全部 updates（tick 仍在跑所以 lastShadow 正常）。修复：shadow 的 worldBlock 只看人工 world override (profile.blockOpen)；世界弱只取 ×0.6 风险折扣 min(profile.riskScale, strategicScale.scale)；保留门槛/风险规避/extreme/亏损保护/市场配额。实盘路径仍保留 worldScore<-0.6 禁新开（设计不变）。新增 snapshot.shadowTick.diag（worldScore/worldScale/worldBlock/worldScoreHardBlock/threshold/directional/eligible/opened/positions）便于诊断。
- 未改用户参数：forcedEntry.maxPriceUsd=0.000001 实际关掉了实盘强开阀（与训练盘无关），如需要可调回 50。
- 新增 tests/training-world-gate-126.test.mjs 2 项；更新 shadowTick 断言；全量 JS **829 / 828 pass / 1 skip / 0 fail**。

# 1.0.125

- **暂停持续进化真正生效**：旧 stop 只写 stop.flag/杀 worker，未置 config.enabled=false；/yuanxi/one/status（autoStart，页面每5s轮询）立刻重启 worker → 暂停不了。现 stop 先写 enabled=false+pausedAt、state=disabled、返回 paused:true；autoStart 只对 enabled!==false；UI 显示已暂停/启动持续进化；start 重新置 enabled=true 且沿用排定窗口。
- **1 天全量训练一次 & 跨重启保留**：trainEveryMin=1440；新增 one-core preservedNextTrainAt：保留未来 nextTrainAt / lastTrainAt+interval，只有首次或过期才用 firstTrainDelaySec(90s)，修复每次重启把 24h 窗口重置为 90s 后立即重训；one-evolve 启动/训练后按状态 nextTrainAt；元始 UI 新增 data-one-schedule（每 1 天（1440 分钟）· 上次 · 下次 · 重启不重置）。
- **性能治理（记忆库膨胀）**：实测 DB 740MB+WAL 562MB，RSS 2.4GB；memory_events 692MB（decision 53.8k×5.8KB=305MB；market.snapshot 811×345KB=273MB）；根因①快照采样状态全局单例，live/paper 交替 runId → 每 tick first_tick → 116快照/h + 6430 decision/h；②payload 冗余；③decision 无保留期；④WAL 无 checkpoint。修复：samplingByRun 按 run 独立5min；decision 15min/标的 心跳采样（方向翻转立即）；slimSnapshotInstruments/slimDecisionPayload（345KB→~25-30KB；5.8KB→~1-2KB）；prune 增加 keepDecisionDays；维护保留 snapshot 5d/decision 7d，保留 execution.order/review/经验；POST /memory/optimize + 每6h 自动 prune/compact/checkpoint + >250MB 且>24h 才 VACUUM；WAL autocheckpoint=200/journal_size_limit=64MB。
- 新增 tests/pause-perf-125.test.mjs 4 项；全量 JS **827 / 826 pass / 1 skip / 0 fail**。

# 1.0.124

- **放开实盘最低 5U/1U 门槛**：config 默认 risk.minLiveEquityUsd 0（不设最低），configVersion 11 迁移：旧配置仍为 5 的自动改 0；新增 quant/live-min.js liveEquityGate，index /live/account + /session liveGuard 与 engine liveEquityGuard 统一使用（min=0 永不 block；显式正数仍可选生效，不再 Math.max(1,...)）；reason 去掉充值≥$500 文案。
- **sub-1U 仓位**：portfolio.js equity<5U 时 minNotional=min(configuredMin, max(0.005, equity×0.05))；0.8U→0.04U 门槛/0.16U 目标，0.5U→0.10U，0.2U→0.04U，均不再 below-min-notional；5–20U 仍 0.25U、20–100U 0.5U、100U+ 正常。交易所自身的 minSz/最小名义仍由 venue 判定（app 无法放开）；现有杠杆/敞口/止损/回撤/核心审计/亏损保护均保留。
- 新增 tests/live-min-124.test.mjs 2 项；更新 1.0.108 守卫断言；全量 JS **823 / 822 pass / 1 skip / 0 fail**。

# 1.0.123

- **自动训练页两处账户数据统一**：/autotrain/status 之前用 loadState(paper).raw cash equity（未按 marks 重估，如 542.08）→ progress -1.9/-0.35%，而模拟盘会话卡用 buildDualView 的 marked equity（544.79）→ +0.81/+0.15%，两处不一致；训练持仓 openPositions 也取旧 checkpoint 的 lastPrice。新增 training-view.js `markedTrainingView(book, marks)`，/autotrain/status 的 trainingEquity、openPositions、progressOf 全部改用与 dual/session 相同的 paper 账本+marks；止盈止损自愈也用同一 marked equity。两卡显示同一训练账户权益/本轮盈亏/浮动盈亏。
- **浮动盈亏百分比展示 2 位小数**：训练持仓、运行台持仓表、账户持仓表三处 `unrealisedPct/pnlPct` 统一 `toFixed(2)`；存储与返回仍保留 4 位精度（如 1.1111），仅展示舍入，避免长小数挤占布局；金额仍 2 位。
- 新增 tests/training-sync-123.test.mjs 2 项；更新 autotrain-shadow 状态源断言；全量 JS **821 / 820 pass / 1 skip / 0 fail**。

# 1.0.122

- **重启训练后“本轮盈亏”修复**：root cause 是 dual buildDualView 的 `pnl = summary.pnl`（账本累计，equity−500=+45.13），UI 会话卡“本轮盈亏”优先读 track.pnl → 重启后仍显示上一轮 +45.13/+8.3%（实际本轮 +1.14/+0.21%）。现 `pnl = equity − session.baselineEquity`（当前 run），新增 lifetimePnl/累计；UI 优先 baseline 计算的 runPnl，历史累计单列为“历史轮次累计…（不计入本轮）”；trades/opens 用本 run（0/3），journalOffset=13 本轮 realized 从0。
- **开仓优先级/高风险仓位控制**：新增 asset-priority.js：score=流动性32%（24h成交额，市值代理）+上市天数13%+波动稳定性20%（1−ATR%/10）+主流20%+历史胜率/期望15%（memory_core，样本≥3）−meme 35分；tier core 1.0x / liquid 0.8x / mid 0.5x / high 0.22x / extreme 0（量<3M、上市<45天、ATR≥10% 或低量 meme<10M → blockOpen）；仓位乘数乘 sizing.bias（经典+元始模型共享）；updates 排序=balance.score+priority.score×0.01，高优先级先占有限仓位/市场配额；extreme 合入 live blockOpenForStep / shadow shadowBlocks；仍受核心闸门/亏损保护/敞口限制；snapshot 暴露 assetPriority，自动训练候选区新增优先级说明。
- 新增 tests/restart-priority-122.test.mjs 3 项；全量 JS **819 / 818 pass / 1 skip / 0 fail**。

# 1.0.121

- **世界剧本自动结算 + 历史对比预测**：新增 createdAt/baseline；autoSettleScenarios 按期限窗口（1–3月 24h / 6–12月 7d / 1年以上 30d）比较创建时→当前价格，自动判 命中/未中/无效（by:auto, price_followthrough；bullish 涨≥阈值=hit、跌≥阈值=miss、中间=flat；bearish 反向；neutral=flat 不计 Brier）；人工仍可覆盖。listScenarios 附 prediction：历史命中率/样本/assetDirection/expectedMoves；样本<5 明确写不足。触发：world 页刷新、记忆后台循环、自动结算按钮、POST /world/scenarios/auto-evaluate。
- **事件冲击**：eventShockFor 聚合 48h 内未结算、概率>50% 的已确认剧本（按标的、8h 半衰）；buildStrategyProfile 将其加入 direction/riskScale/threshold/weights 与 symbolBias(1+score×0.28)；engine 每 tick 现算 strategyProfileFromState → 经典策略与元始模型共享同一冲击后风险画像（风险预算/阈值/权重/标的 bias）；不改写模型原始预测，下一轮训练从 Evidence Fabric 吸收事件。世界页显示当前事件冲击。
- **风险规避型经验**：旧 normal-vs-mirror 对“暂停某状态/标的”假设不适用（镜像=反向做，不是不做），所以几乎全证伪——设计修正。新增 testSpec.intent=risk-avoid：去掉该 regime/symbol 子集后看最大回撤/总收益是否改善，且子集本身是亏损簇；有效→validated、非亏损簇→falsified、改善不足→expired；distillReview 从最差 regime/标的自动提候选，Meta prompt 支持 intent；core/gateFor 对 validated 风险规避经验暂停该标的/状态新开仓（quality risk_avoid，仅新开仓，现有仓位照止损止盈）；已验证规则长期保留，不要求每次触发。
- UI：世界页自动结算按钮/预测行/事件冲击摘要/说明；经验 legend 区分 alpha 与 risk-avoid，并说明验证通过后会暂停新开仓。
- 新增 tests/scenario-auto-risk-121.test.mjs 4 项；更新 120 文案断言。

# 1.0.120

- **时间长河数据修复**：训练盘 paper shadow 的开/平仓以前从未写入 memory_events（只写了 decisions/snapshots + live 主轨 orders）→ 12-24 opens/trades/pnl 全 0；现新增 capturePaperShadowOrders（execution-paper → execution.order，run 映射、去重、pnlNet），本次补录 23 条（12-21 三笔 close + 12-24 7 open/13 close）。
- **过滤委托意图 & 净盈亏**：旧 river 把 kind:order/action:null 的 entry/risk-derisk/target/stop/flip 意图算成开仓（12-19 虚报 2060 开仓，实际 29；12-20 3048→143；12-18 140→10；12-21 234→20）；现只统计真实成交；PnL 改为扣手续费/资金费的净额：12-24 +43.96U（autotrain 13 笔净 43.98；本轮 39.10 + 上轮 4.88；6 胜 7 负）。
- **连续日期/无采集**：旧河只显示有事件的天 → 12-22/23/25 消失；现连续 12-18..12-25 都显示，无事件天 observed:false 灰球“无采集”，summary 明说“当日无采集事件…不代表完整 0 笔成交”；captureGaps=[12-22,12-23,12-25]；12-25 无记录是因为训练 12-24 23:11 止盈停止 + live stopped，不是漏采；12-22/23 是 1.0.114 前训练决策未入库的历史缺口（不补造）。
- **UI**：开仓单不再显示“未平”（显示 —），平仓单显示净盈亏；表头“净盈亏(扣费)”；河说明与缺口提示。
- **经验/成长度说明**：候选=待机械验证队列（Meta Brain 只提出不晋级；自动验证后转 validated/falsified，候选 0↔N 正常）；已证伪=机械反例，保留 7 天作失败记忆；Meta 结果提示“待机械验证；提出≠晋级”；成长度读法说明；Lv4 归纳者/Lv6 沉淀者改为按“提出过的经验（含已证伪）”(proposed) 计，不再因证伪掉级；Lv5 标签改为“已验证/验证中的经验”；实测 3 条旧候选证伪后当前 candidate 2 / falsified 23。
- **世界剧本 命中/未中/无效**：系统只自动生成 #标签；命中/未中/无效只能人工点（hit=假设兑现、miss=证伪、flat=无效不计 Brier）；未结算 confirmed 剧本进入政策/人物拨盘、6–12月展望、标的 bias；结算后退出拨盘/bias，只留校准（Brier/命中率→reliability，样本≥10 才实质影响）与 Brain 复盘 lesson。修复旧 bug：已结算剧本仍继续计入 scenarioDials/symbolBias；新增 world-scenario-help 说明。
- 新增 tests/river-experience-120.test.mjs 2 项 + tests/world-outcome-120.test.mjs 1 项；全量 JS **812 / 811 pass / 1 skip / 0 fail**。

# 1.0.119

- **自动训练止盈后没停干净（根因）**：12-24 23:11:51 本地 paper shadow 达 +8% 止盈（peak 545.875 vs baseline 504.877 = +8.12%；最终 543.98 = +7.745%），session 自动 stopped/profit 并平掉 7 笔；但 shadow tick 只停了 session，autotrain 仍 enabled/running + openPositions 7 幽灵持仓；recordAutotrain 用的是平仓前 current；closePaperShadow 的 noteTrades 对已 stopped session 是 no-op，导致 session/review trades=0、止盈 7 笔没进 journal。UI 因此显示“训练中 · 模拟盘未运行”+ 训练持仓 7 笔。
- **修复**：新增 autoStopAutotrain（profit→passed/loss→failed/其它→stopped；enabled=false、stopReason/stoppedAt、openPositions=[]、history auto_stop、progress 状态）；shadow tick 捕获 closePaperShadow 返回的 closedOnStop 并入 events、重新 load ledger/summarise、重建 review、返回 stopReason；snapshot 在 shadow.stopped 时调用 autoStopAutotrain；closePaperShadow 在 session 已 stopped 时用 recordClosedTrades 记数；新增 finalizeTrades 历史修复；/autotrain/status 自愈旧卡死状态（补 journal、finalize trades、autoStop）；UI 文案改为“已达标 · 已止盈停止”/“● 已达标停止（止盈）”、空持仓说明已止盈清空，不再显示“训练中 · 模拟盘未运行”。
- 新增 tests/autotrain-autostop-119.test.mjs 3 项；全量 JS **808 / 807 pass / 1 skip / 0 fail**。

# 1.0.118

- **最优数据方案**：holdout 从 14 天压到 5 天（val 2 天 + test 3 天，train 到“今天-6 天”）；2026-12-24 起 trainEnd 12-10→12-18，立即多纳入 8 天 = +16,512 行 / +96 块（814,117→830,629 行；8,404→8,500 块）；之后每天 +~2,050 行 / +12 块。最近 8 天已进训练，只有最后 5 天留作 val/test（不泄漏）。
- **一天一轮**：trainEveryMin 240→1440（24h）；每天 UTC 跨日后第一轮 holdout 整体前移 1 天；不再同一天 6 轮重复训同一窗口。
- **全量学习率修正**：epochs 4→2、lr 2e-4→5e-5（lrMin 1e-5）、maxHours 0.5；全量 8,500 块 steps 约为旧 400 块的 10×，低 lr 避免 r213/r214 的退化；maxTrainBlocks=0 全量保持。
- **实验结论**：新 split 全量候选相对 active 同窗可到 55.08% vs 48.71%，但 5 个配方均为全空头/全多头，edge=0（全空=alwaysDown），被反塌缩 gate 正确拒绝；当前瓶颈是方向塌缩，不是样本量/间隔。未放宽 gate，未把单边当效果上线。
- 新增 tests/daily-recent-118.test.mjs 3 项；更新 full-data-116 默认断言；全量 JS **805 / 804 pass / 1 skip / 0 fail**。
- 下一步（需单独做）：方向平衡训练（横截面相对标签/方向平衡损失/权重锚定），否则每日全量轮仍会产出单边候选被 gate 拒绝。

# 1.0.117

- **“训练与审计 模型无效”口径修复**：不是前面 bug 后遗症/模型崩溃，而是 model.valid=false 的统一吓人标签 + 审计不刷新。r206 trial 13:31Z 中途上线，12h 时段 12:00Z 已开始，补出的判定 late/低置信 → 执行层无有效 raw 预测 → fallback flat；live loop 等下一 16:03Z 边界；校准视图高置信 70/172 仅展示不改执行。
- **标签说人话**：训练与审计行不再统一“模型无效”，改为“模型低置信（未达门槛）”/“模型无有效预测（等待/迟到/过期/版本）”/“模型无有效信号”；新增摘要 present X/Y · valid X · 高置信 X · fallback flat X · 低置信 X · 无有效预测 X 与口径说明（modelValid=false 不代表模型崩溃；校准 highConf 仅展示）。
- **审计刷新修复**：trace 去重键加入 model.valid/highConf/staleReason/fallback/reasonCode；状态或原因变化会追加新记录，不再卡在 13:32 的第一份 invalid 快照；rawLog 行增加 modelStaleReason/modelCovered，stats 增加 modelStaleReasons/lowConfidence/noValidForecast/modelNote。
- 新增 tests/audit-label-117.test.mjs 3 项；全量 JS **802 / 801 pass / 1 skip / 0 fail**。

# 1.0.116

- **ONE 改成全量训练数据 + 4 小时一轮**：排查 r212 实际只用了 400/8404 训练块（约 4.8%；train split 814,117 行；trainElapsed 2.18s；每 30min 一轮），训练样本确实太少。现在 maxTrainBlocks=0（v3_train 语义 0=all）→ 每轮全部 8404 块；explorationPlan 的普通/连续拒绝探索/r13t 重启动分支全部保持 0=all（旧代码 400 硬帽会打回抽样）；旧 config 80/300 兼容。
- 默认 trainEveryMin 30→240（4h/轮，一天 6 轮）、epochs 1→4、maxHours 0.05→0.5h 安全上限、maxTrainBlocks 100→0；val/test holdout 不变；gate/回滚监控不变。one-evolve 日志 blocks=ALL；configureOne 接受 maxTrainBlocks=0。
- 注：4h 是周期（每 4h 用全量数据跑一轮，预计 1–3 分钟）；想 8h 把 trainEveryMin 调 480 即可。
- 新增 tests/full-data-116.test.mjs 3 项；全量 JS **799 / 798 pass / 1 skip / 0 fail**。

# 1.0.115

- **经典自进化救活**：/autotrain/stop、/stop target=both、/close target=paper|both 等 tick 外平仓统一 journal 进 autotrain（在 stopAutotrain 禁用前），并触发候选生成；journal 为空时从 paper 账本 trades 回填（最多 200 笔、去重、按本轮开始时间设 journalOffset、记录 journalBackfilledAt）；小样本 bootstrap minContribSample=min(10,max(5,ceil(rows*0.6)))；验证状态区分 insufficient(样本<8) 与 rejected(样本够但跑输父代/压力/回撤/归因不达标) 并写 rejectionReason。
- **经典近失试验通道**：classicCumulative 增加 trialPromising（≥2 次滚动审计、去重窗口≥12、wins>losses、passRate≥40%、meanNetDiff>-40U/窗）→ probation trial 晋级 + 回滚监控；完整冠军仍需单次稳健性通过；负期望/巨亏仍不晋级。
- **ONE 解除死锁**：实盘周期 12h|1 改用硬底线（acc≥49%、hc≥50%、hcN≥50、netMean≥-0.15%、hit≥45%），不再因 acc 49.65/hit 46.45 把 hc58.6/net+0.029 的 r206 排除；onePickChallenger 不再硬过滤 liveProfileOk===true，优先 live-ok 再按 score/watched；oneShouldTrial 仍要求 watched≥2 且 rejects≥4；hard-blocked 仍不可入池；trial 由回滚监控评估。
- 排查数据：经典 60 候选=36 insufficient(实际 sample 8–23 但跑输父代)/12 rejected/12 superseded，最后候选 12-20 18:14，之后候选=0 因 journal 断粮；ONE 211 轮=19 pass/192 fail、连续拒绝 132、active r34（12-20）、4 个池候选 liveProfileOk 全 false 导致 no-pool-eligible-challenger。
- 新增 tests/evolution-deadlock-115.test.mjs 5 项；全量 JS **796 / 795 pass / 1 skip / 0 fail**。

# 1.0.114

- **历史库**：归档改为双轨（live 运行/收尾一次；dual 下 paper shadow 训练会话每 tick 归档），不再每 tick 覆盖已停止的旧 live；读取时按当前真正 running 的 live+shadow id 收尾旧行（stopped / stopReason=superseded / stoppedAt=最后更新），并回写 session 文件与 index。旧“运行中”行变已停止；当前训练会话 running 且权益/成交随 tick 更新。
- **盘面策略**：修复 transform_mode 被 ensemble 覆盖的真实 bug——新增 applyExecutionTransform 在 ensemble 之后执行（主轨+shadow）：反向翻转最终入场并镜像止损/止盈；影子清空新开仓方向。页面新增执行模式横幅、有效执行做多/做空/观望计数、每行“反多/反空/影子·不开新仓”有效方向；点芯片后立即 loadAll({tick:true}) 触发重算，不再等 60s。
- **认知盲区**：新增 captureTrainingTick——live 停止时以 paper shadow runId/environment=paper 写入采样 market.snapshot 与所有 active 做多/做空 decisions；认知盲区随训练从 4/5→5/5 并出现新 1/5，不再冻结。
- **轨迹**：在线自适应权重/tuning 真实变化时自动 saveTrace（自动与手动 learn-now），轨迹页新增“保存当前轨迹”并说明只有自适应/经典晋级/回滚/手动保存才入轨迹，普通 tick 不入。
- 新增 tests/transform-archive-memory-114.test.mjs 4 项；全量 JS **791 / 790 pass / 1 skip / 0 fail**。

# 1.0.113

- **运行台只渲染一个“阶段与信号”**：修复 DeskView 在实盘停止后 state.review 仍有值、网格里 SignalTable + 下一行 SignalTable 重复渲染的问题；第二处改为仅 paper-only（!state.venue?.live && state.review）。实盘+历史复盘 → 恰好一个。
- **修复实盘停止时训练盘完全不 tick（“等趋势”但永不开仓的真正原因）**：后台 60s 循环原来只看 live 会话，live=stopped(manual) 时提前 return，shadow tick 从未执行，paper-parallel/execution-paper/last-snapshot 2 天未更新。现在：liveRunning || (dualEnabled && paper session running) 都会 tick（shadow 分支只碰 paper 账本，绝不碰 live）；/autotrain/start 成功 0.7s 后立即 kick 一次 shadow tick；snapshot 暴露 shadowTick.lastAt，/autotrain/status 暴露 lastShadowTickAt/lastSnapshotAt。
- **自动训练新增“候选开仓（训练盘）”区**：显示已评估/做多/做空/观望数量、上次训练盘 tick、候选行（标的/方向/阶段/conviction/趋势对齐与经典净分/信号来源）；无候选时显示“全部观望或低于阈值，不会开仓”+最接近阈值观望（conviction≥0.18）+tick 时间；注明候选≠成交（仍需过闸门/风控/最小手数）。训练页自行轮询只读 snapshot?tick=0（live 停止时父级轮询空闲），候选/会话卡实时刷新。
- 训练提示按实际候选动态显示；运行台保持实盘；模拟盘只在自动训练；训练能力继续共用 config。全量 JS **787 / 786 pass / 1 skip / 0 fail**；新增 shadow-loop-candidates-113 与渲染测试。

# 1.0.112

- **运行台实盘保留（修 1.0.111 的过度隐藏）**：删除 paper-only 闸门；运行台始终渲染实盘侧（live 会话卡、运行控制、实盘账户/持仓、实盘信号/执行/风控）。实盘已停止也保留显示“实盘会话 / 已停止”和“启动量化”，绝不回退 paper。修复 active=true 被误当 running 的问题（停止的实盘卡不再显示运行中）。
- **模拟盘只在自动训练**：训练资金、训练盘会话（自动训练专属；dual=paper shadow、paper-only=paper 主账本）、训练持仓、训练成交、经典自适应都只在自动训练；运行台无 paper 权益/账本/runId/持仓/交易/启停入口/target=both/venue 切换/训练徽标。
- **恢复 dual 状态（已备份 state/pre-dual-restore-112/）**：当前 paper 训练账本（500U/6 仓/498.16U）整体迁入 paper shadow（paper-parallel/session-paper/execution-paper），训练继续；实盘主账本复位为真实钱包 4.37U flat、session stopped(manual)；config 恢复 mode=live/liveEnabled/parallelPaper=true，**不启动实盘**；minLiveEquityUsd=5 仍拦住 4.37U 真单。
- **训练能力通用**：自动训练页明确训练学到的权重/止损止盈/亏损保护与实盘共用同一 config；在线自适应写入的 weights（trend 1.0127/breakout 0.7864/reversion 1.0717/shock 1.0886 等）、trendAlign、失败记忆 32 条、亏损保护 5 标的+1 方向继续对实盘生效。
- 全量 JS **782 / 781 pass / 1 skip / 0 fail**；渲染测试覆盖“实盘已停止仍保留 live 卡/启动控制、不回退 paper；自动训练只 paper；运行台无 paper 数据/入口”。

# 1.0.111

- **模拟盘真正移出运行台**：`DualSessionsCard` 改为单轨 + 显式 scope——运行台只渲染 `scope='live'`（只有实盘会话卡，不读 paper 数据）；自动训练只渲染 `scope='training'`（paper shadow 训练盘会话卡：paper-parallel 账本/runId/权益/盈亏/笔数/持仓）。
- **从运行台移除**：paper shadow 卡片与“paper+live 双轨”状态/文案；`同时开启模拟盘 target=both`（data-start-both 整块）；运行台 paper/live 切换 chips；运行台顶部 AutotrainBadge（训练徽标只属于自动训练）。运行台只显示实盘 live 会话/账户，最多一句“模拟盘在自动训练页签”的指引，不再出现任何 paper 数值/账本/runId/持仓。
- **自动训练集中所有模拟盘内容**：训练资金（保持/自定义/显式实盘基准）、训练盘会话卡、训练状态/风险、训练持仓（paper shadow openPositions）、训练成交 journal、经典自进化入口；文案去掉“与运行台并排/同一批影子仓/运行台双轨”，明确“模拟盘只在本页，运行台只做实盘”。后端 1.0.110 的训练/实盘隔离与自定义资金逻辑保持不变。
- 更新渲染/IA 测试：运行台只 live scope、无 paper track/target=both/paper venue 切换；自动训练只 paper scope、含 paper-parallel/权益/runId；无 sessions 仅等待态不伪造。全量 JS **782 / 781 pass / 1 skip / 0 fail**。

# 1.0.110

- **自动训练页严格 paper-only（修“实盘/模拟又搅在一起”）**：`/autotrain/start`、`/autotrain/session/start`、`/autotrain/stop` 统一只操作训练 account（dual→paper shadow；paper-only→paper 主账本；live-only 拒绝），**绝不再启动/停止 live 主会话或使用 live 主账本**。之前“开始训练”走旧 `/autotrain/start`：用 live 主账本权益 4.65U、启动 live 会话并忽略自定义资金；`/autotrain/session/start` 默认 `live` 又用实盘权益重置 shadow；`/autotrain/stop` 无 account 停的是 live；训练页 `sessionRunning` 读 live 会话 → 明明 shadow 在跑却提示“训练模拟盘未运行”。全部修正。
- **自定义训练资金真正生效**：训练页默认“保持当前训练资金”；选“自定义 U”后“开始训练/启动训练盘/应用资金并重启训练盘”都传 `capitalMode/capitalUsd`，只重置训练盘；`live` 模式必须显式选择，仅把真实钱包金额复制为训练盘基准、不动实盘；`startAutotrain` 保留 journal/history，不再每次开始清空经典学习证据。实测训练盘已恢复 **500U**、live 仍 stopped(manual)/flat/未动。
- **规律与验证 SQLite 报错修复**：`/memory/experience` 返回 `{ok,experience}`，前端 `loadExperience` 曾把 wrapper 当经验对象 → `ev.experience.id` undefined → 校验 POST 无 id → `getExperience(db, undefined)` 抛 `Provided value cannot be bound to SQLite parameter 1`。已解包 `data.experience ?? data`、校验 id；后端 validate/transition/detail 与端点加缺 id 守卫返回清晰错误。实测候选经验可正常详情/校验。
- **认知盲区不再固定 0/5**：认知覆盖改为覆盖 / **有决策场景（activeContexts）**；`unknown` 只列 **1..minSamples-1 条决策的活跃场景**（按 cases 高→低）并带 `key/instrument/minSamples`；0 决策 tick 场景只计入 `unseenContexts`、不进列表/分母；UI 显示“已定义/有决策/达到最小样本/未触及”，随新决策真实变化。
- 全量 JS **782 / 781 pass / 1 skip / 0 fail**；新增 `separation-learning-ui-110` 4 项。实测：训练盘 500U 自定义生效；live 会话/账户未动；`/autotrain/stop` 只停 shadow；经验详情/校验无 SQLite 错误；认知 metrics 不再有 0-case 主导的 0/5 列表。

# 1.0.109

- **在线自适应学习器（经典不再卡 1.6）**：新增 `quant/online-learner.js`；只用 **500U paper shadow 完整回合**学习；每笔平仓立即按归因盈亏调策略权重（赢加/亏减，1.2% 均值回归，0.65–1.80 硬边界，处理 id 持久化去重）。首轮 175 笔 shadow 试算：trend 1.6→1.07、breakout→0.78、capital→0.65、其余→~1.04–1.07；写入共享 config，未来 ~500U 实盘直接生效。
- **反事实推理调止损/止盈**：paper 记录每仓入场后 low/high 路径；完整平仓时回放 5 止损倍数 × 5 目标 R = 25 格净盈亏；累计 ≥5 笔带路径完整回合后，若最优格均值比当前参数附近高 ≥0.02U/笔，按 25% 小步写回共享 `trendAlign.stopAtrMult/target1R/target2R`（边界 0.75–2.5 / 1.0–3.5R / ≤5R）。`/learning/adaptive` 与自进化页“在线自适应”卡展示网格、最优格、每条历史。
- **止损百分比到点自动停盘**：live 的 markEquity/session baseline 改用真实交易所权益（reconcile equity / 真实钱包余额），loss 条件 = baseline 亏损或 peak→equity 回撤任一 ≥ lossPct；自动 stop 一律平仓并 `flattenRemainingLive()` 直接 reduceOnly 清交易所残留（手动 stop 同样清），不再“账本平了、真仓还在”。当前 MMT 残留已清。
- **12h 预测迟到修复**：`live.py` 启动时跳过已开始的 slot（不再 18:13 生成 12:00 slot 预测）；`macro.js` 拒绝 ts>entryMs+5min 的迟到行；**PIUSDT canceled 重试** 51603 取消进入拒单冷却。
- **5U 调试 / 500U 实盘**：`risk.minLiveEquityUsd=5`；4.38U 仍保护，5U 调试可交易，~500U 实盘直接通过；训练只学 shadow，不学 5U 调试单；共享权重/止损止盈/亏损保护/费率。
- 全量 JS **778 / 777 pass / 1 skip / 0 fail**；新增 `adaptive-stop-109` 3 项。仍未解决：ONE outcomes 生产化（4h 超时+门控替代）、镜像对账 0.30U、paper 资金费/最小手数/真实滑点模拟；反事实调参需 ≥5 笔新路径 shadow 完整回合（旧 175 笔无路径）。

# 1.0.108

- **先止血（真钱 4.38U）**：新增实盘最低可执行资金保护（默认 50U，低于则只禁止实盘新开仓，已有仓位照常止损/目标退出；500U 影子继续训练）。`risk.negative.action` 默认由反复 derisk 改为 **freeze**；显式 derisk 也只允许每个回撤台阶/每会话一次（默认 5pp、最多 2 次），彻底停掉 172 次每 15 分钟砍半。`balance` 的 30%/10%/min2/5% 死锁值被钳制并迁移为 70/60/4/70（63/63 信号被拦 → 解除）。默认关闭 flip、taker 5bps、stop 1.5ATR/target 2R/3R。
- **统计/学习修正**：partial 减仓（`risk-derisk/risk-lock`）不再当交易；新增 `trade-stats.js`，全成本/高精度 PnL，零 PnL 记 breakeven；`paper.summarise`、`buildReview`、`memory/metrics` 全部改为**完整回合**；review 用整轮 full trades（不再 recent 12）；运行中每 30min/每 8 笔生成周期复盘并落库自动蒸馏。
- **学会失败**：失败经验不再 1h 删除（保留 7 天）并写入 `failure-lessons.json`；新增 `loss-guards.json`：从主+影子完整回合聚合亏损标的/regime×方向，4h 内暂停（如 AEON 18 笔 -32.8U）；经验验证按 `testSpec.regime` 过滤；UI 新增失败记忆/亏损保护区。`autotrain` dual live 不再写 journal/调 riskScale；修复 200 条 journal 淘汰导致 offset 错位；risk 调整要求 6h/≥8 笔。
- **ONE 不再 trial 轮换**：实盘周期（12h|1）独立门控（acc≥50%、高置信≥50%、扣费净收益>0、命中率≥50%、样本≥300）；trial 期间禁止下一次 trial 覆盖；`previousActive/trial.baseline` 指最近安全非 trial；rollback-monitor 4h 超时无确认证据自动回安全基线。当前 r74 已回滚 r34。accepted 拆 gate/trial；ONE 卡明确 TRIAL（未过门控）与 holdout≠实盘。
- **经典/展示**：`classicCumulative` 按唯一 4h 窗口去重，不再把 6–8 个窗算成 36；pin rolled_back；清 stale/watching/robustnessFailures 幽灵；`/evolution/classic` active 优先/due 排序并带下次审计；self-evolve 权重只记真实变化，trialCap 不再灌 80 条同值；页面展示 10 个经典候选、trial 状态、失败记忆、30s 自动刷新；`/session` 明确 primary/live 两本账与 liveGuard；not_executed 写真实原因。
- **实测**：OKX 实盘 4.38U vs 镜像 4.68U；旧 7.4% 胜率是 172 条 partial+舍入污染，完整回合约 31%；500U 影子 +10.2U（+2.04%，t≈0.26 不显著，费用 57U，靠 AAVE 集中）；r74 gate 12 条失败仍 trial；outcomes 自 12-18 空；23 条候选经验 0 晋级后删光；review 94→12 笔。
- **测试**：全量 JS 775 / 774 pass / 1 skip / 0 fail；新增 `learning-profit-108` 7 项。未解决：ONE outcomes 生产化（以 4h 超时门控替代，未伪造）、live_v3 12h 预测迟到、实盘镜像对账差 0.30U、资金费、PIUSDT 取消重试。

# 1.0.107

- **挑战者梯（解决“被拒即死 / 永远观察”）**：硬安全照旧；近失进池，跨窗口/跨轮累积证据，证据足够先**试验性上线**（回滚监控保护），有次数上限、到点转正或退休。新增共享 `challenger-ladder.js`。
- **经典**：验证 6h/≥8 笔（v5）+ 冷却 3h；稳健性仍 12×4h×5滑点×分层/BH。近失（passRate≥33%且胜≥4，或胜≥6）→挑战者池，每 4h 以最新 4h 边界滚动重审、最多 4 次；任一次通过或 ≥2 次合并 mean>0、wins>losses、passRate≥50% → eligible→**trial 晋升**（probation，回滚监控）；耗尽→退休。旧 16 rejected 迁入 9 近失；已滚动重审 6 个（累计仍负，继续观察；next 15:55Z）。当前 12 等待/9 挑战者/0 eligible。修：审计 windows 被网格对象覆盖（→auditGrid+归一化）。
- **ONE**：探索轮换 class_weight/focal/class_weight_focal + seedBase + init 交替；`one_train.py --seed-base`；r62/r63 输出已不同（46.70/46.50、46.70/46.59）仍全空被硬拦。池：非退化近失；高置信全空但 overall 有真实 edge 可 trial（软），整体全空/训练失败/overall<49% 硬失败永不 trial。近 20 轮重复近失按轮数累积（r54–61 的 52.69/49.62 重复 7 轮，r61 watched=8）；**观察≥2 轮且（连拒≥4或历史种子）**才 trial，单次绝不 trial。修：r64 单次被 trial 已回滚 r34；rejects≥6 绕过 watched 的 bug 修复；rollback 改 activatedAt 导致历史种子误过滤改为近20轮；正常晋级清旧 trial。**r61 于 r67（12:09Z）trial 上线**（overall 52.69%、hc49.62% 全空、overall edge +6.76pp；同窗 active 49.66/49.31）；prev r34；self-evolve classic .65/model .35、trialCap=true；回滚监控跟踪——不是门控通过。
- 全量 JS 768/767/1(skip)/0；新增 evolution-accumulation-107 4 项。最终 exe 116,305,185 / SHA-256 29D2500955B9522E04E64899E8DBC2C68C2C245EA502EED668A4364BF86623DD；blockmap 121,978；桌面/下载 1.0.107；详见 RELEASE-NOTES-v1.0.107.md。
# 1.0.106

- **经典候选质量（按建议，不放宽稳健性）**：MIN_CONTRIB_SAMPLE 2→10；仅 relativeReturn>0 且 alignedRate≥50% 上调、亏损/错配下调；只取最强 1 上调+1 下调（原最多 5 项）；候选冷却 6h（原每批平仓都可新建，40/60 insufficient）。真实 journal 预演：shock 1.6→1.672（15 样本/aligned 53.3%）、capital 1.6→1.504（109 样本/aligned 25.7%）；trend/breakout 不再上调、event n=3 不调；changes 5→2；6h 内重复调用 skipped candidate-cooldown-6h。
- **验证 4h/5→12h/12**：policy forward-5m-basket-12h-v4（forwardBars 144）；稳健性审计网格保持 12×4h/minTrades 5，与验证窗口解耦（grid 198 bars vs selection 294 bars）。修复首次安装后审计 421 行崩溃（auditWindow 对 selection 误用 expectedBars 198 → windowBars 按 meta.isSelection）；修复后审计正常。
- **实测**：旧候选重验后 10+ 个通过单窗口的候选全部被稳健性拒绝（均值差 −80~−142U/窗口、通过率 33–50%、p 0.74–0.90、BH0）；当前 eligible0/candidate11/rejected46（insufficient30+robustness16）/rolledBack1/superseded2；promoted0；权重仍 1.6、tuning 1.35/2.1。首个新质量候选约 14:11Z（6h 冷却），12h 验证到次日约 02:11Z，再审计；不预告。
- 全量 JS 764/763/1(skip)/0；新增 strategy-quality-106 2 项。资产 exe 116,295,053 / SHA-256 7CDCBD5039E11478FAA6F4674A082A77699D1C893E6A0E1EE7B68EE36C148AD9；blockmap 121,991；桌面/下载 1.0.106；详见 RELEASE-NOTES-v1.0.106.md。


# 1.0.105

- **经典策略权重为何一直 1.6**：自动晋级 0（60 候选：等待 11 / 样本不足 40 / 稳健性拒绝 6 / 回滚 1 / 归并 2）；唯一一次是 12-19 12:17Z 人工晋级 cand_b382…，只改 tuning 1.35/2.1→1.23/1.91、权重仍 1.6，16:34Z 因回撤 7.24%≥6% 自动回滚。候选其实改过权重（33 种；最新 pending：trend→1.662、capital→1.538、shock→1.647、breakout→1.538、event→1.591；tuning→1.22/1.89），但 6 个到稳健性阶段全失败（均值差 −102~+16U/窗口；胜 3–5/12；通过率 8–25%；p 0.43–0.85；BH 0，m=73）。不放宽门槛。
- **本版透明化**：自进化页经典卡新增 生效权重（Settings 所见）/ 待验证候选拟改权重（只是提案）/ 最近稳健性拒绝原因；统计拆分 稳健性拒绝6 / 样本不足40 / 历史回滚1；修旧文案 0.65–1.8 / 样本<2。`selfEvolutionView().classic` 增 activeWeights、activeTuning、latestPending、lastRejected、rolledBackCount。未改权重公式/前瞻/稳健性门控。
- 全量 JS 762/761/1(skip)/0；新增 classic-transparency-105 2 项。资产 exe 116,294,004 / SHA-256 5EC8A602F2D75431F68523B7566648FD7B395C1D6B184DCC6B0034735E3D5546；blockmap 121,962；桌面/下载 1.0.105；详见 RELEASE-NOTES-v1.0.105.md。


# 1.0.104

- **进化/经验全自动，无需人工确认**：经验机械正反检验通过 → 自动晋级 validated（`auto-evolve`）并进入 memory_core；反向 → 自动 falsified；无差异 → expired；样本不足 → 重试，陈旧/不可回测自动清理。新增 15 分钟 `autoEvolveExperiences`、6h 窗口 `autoMetaPropose`、自动复盘 distill；UI 移除“人工确认晋级”，保留事后“标争议/证伪/归档”否决；`POST /memory/auto-evolve` 可立即触发。经典/ONE/自进化权重/新闻/政策剧本自动；仅实盘切换/强平与原始数据审计修正保留人工安全边界。
- **LLM token 窗口/预算**：token 账本 `state/llm-usage.json` + `GET /llm/usage`；默认 300k/日上限（请求前拦截）、actors 60min 窗口且只发未见标题（批量 20、maxTokens 4500、无新标题 0 调用）、Meta 6h 窗口/6000、brain 60min/1 次、audit 6000；实测 7 次/31,426 tokens，剩 268,574。
- **只留有用经验**：自动验证失败/陈旧/不可回测经验全部清理；当前 `memory_experiences=0`、经验图谱节点 0（无一条通过镜像检验，故不保留 candidate 充数）；旧 retention-backup 5→1（753MB→199MB），`backupKeep=1`；原始 memory_events 证据保留（验证/审计输入）。
- 全量 JS 760/759/1(skip)/0；新增 auto-evolution-104 4 项。资产 exe 116,292,711 / SHA-256 C3033E9849DCC7B0DCBC3EE9801272955BC40EB360DACBFF3778351C12ED321E；blockmap 121,948；桌面/下载 1.0.104；详见 RELEASE-NOTES-v1.0.104.md。


# 1.0.103

- **修复「两个量化窗口，一个只读要求接管写入」**：根因不是 DSH 另一个 D-01，而是 `classic-evolve.js auditCandidateRobustness()` 在桌面应用主进程用 `process.execPath`（D-01 Cockpit.exe）启动稳健性审计时没带 `ELECTRON_RUN_AS_NODE=1`，Electron 把审计脚本当入口又开了一个只读 GUI 窗口（43264/12736，父进程都是 writer 50268；命令行是 audit-classic-robustness.mjs；带 GPU/renderer）。文案硬编码「请求 DSH 内的 D-01 释放写锁」造成误解。
- **修复**：审计 env 强制 `ELECTRON_RUN_AS_NODE=1`（无窗口 Node 子进程）；`main.cjs` 加 `app.requestSingleInstanceLock()`，重复启动只聚焦已有窗口并退出（演示可用 `D01_ALLOW_MULTI_INSTANCE=1` 绕过）；接管文案改为「另一个 D-01 实例」；回归断言。
- **实测**：1.0.103 安装/重启后只有 1 个主窗口（writer 37864）；审计子进程无窗口运行并退出；再启动一次 exe（pid 41572）7 秒内退出，主窗口仍只有 37864；health ok、`/evolution/self` 200、ONE running r34/rounds 51、live loop 4 profiles/688 forecasts/12h error 消失；全量 JS 756/755/1(skip)/0。
- 资产：exe 116,286,834 / SHA-256 9520231BF6AF506AD23EFA8725C629E68E84305B4803804172EA8099950B4421；blockmap 122,039；桌面/下载 1.0.103；详见 RELEASE-NOTES-v1.0.103.md。


# 1.0.102

- **自进化页 423 Locked**：单写者锁交接期间只读 host 的 GET /evolution/self 不在 readOnlyViews 白名单 → 423；修复：白名单加入 evolution/self、yuanxi/one/status（写操作仍需 writer 锁）。当前 writer 50268，/evolution/self 200。
- **「当前周期 12h|1 不在部署 profiles（4h）」根因**：live.py run_loop 仅把当前到期 profile 传给 run_once_v3；04:03Z 只有 4h 到期 → build_deploy_v3 用收窄的 profiles_all=['4h|1'] 重写 deploy → profiles ['4h']/profileKeys ['4h|1']、只产 172 条 4h 预测（00:03Z 四到期时为 688 条）；status.profiles 被心跳写回 4 个但 profileKeys 仍 1 个。配置 12h|1 于是被宏引擎拒绝。
- **修复**：loop_sub_args 带 _all_profiles 完整集；live_v3.run_once_v3 用 deploy_profiles = _all_profiles or profiles_all 写 deploy 与 status 的 profiles/profileKeys；新增 test_one_live_profiles.py 3 项；Python 12 项通过，JS 756/755/1(skip)/0。
- **实测**：恢复 deploy profiles 4 个并重启 live loop；07:31:50Z tick：deploy/profileKeys/status slots 均 4 个、forecasts 688、highConf 238、lastError null；/yuanxi/status timeframe=12h、profile=12h|1、loopRunning=true、validSignals=70、error 消失；/evolution/self 200；health ok；ONE active r34/rounds 50；classic no_champion（12-19 16:34Z 自动回滚记录保留）。
- 资产：exe 116,286,216 / SHA-256 3C7E12A5E53ACBF8D13D2DEDDBA2CD9C9DF0DA7DF02D98209531F0AD68C86DC8；blockmap 122,057；桌面/下载 1.0.102；详见 RELEASE-NOTES-v1.0.102.md。


# 1.0.101

- **紧急实盘修复：止损/止盈/减仓平仓被最小手数拒单**。根因：实盘仓位 qty 浮点 0.09999999999999998 / 0.009999999999999997，`venue-okx floorTo` 向下取整成 0 张 → 「OKX 最小 0.1 张，当前分配不足」。修复前 rejected：stop NVDL 119 / MSTU 51 / MSTR 29；risk-derisk BTW 166 / INIT 8；entry SPY 6 / QQQ 3 / META 2 / O 1。止盈同走 reduceOnly→floor 路径，同样会受影响。
- **修复**：floorTo +1e-9 epsilon；roundContractLots 归一化 + reduce-only minLotClose（浮点全仓按预期整手；0.5 张部分减仓向上取最小手数 1 张；entry 仍拒绝 minLot>1.75×target 过大首单）；paper.js 止损/止盈在 barStart<openedAt 时不用整根 1h bar 高低点（只用 mark），避免开仓前价格误触发。
- **上线验证**：18:09:15Z NVDL stop filled 0.1 @11.54（−0.01U）；18:09:17Z MSTU stop filled 0.1 @4.984（−0.01U）；18:09:19Z BTW risk-derisk filled 1 @3.4142（+0.03U，0.5→1 生效）；18:10Z 持仓 6、equity 5.179、trades 87；不再有 0.0999999 拒单。
- **模拟盘 vs 实盘核对**：同 snapshot/信号/ensemble/paper.step 退出公式；但不同账本（影子 500U→538.53 +7.7%，142 笔 86 胜，realized +63.63；实盘 5.85→5.15 −12.0%/5.179；84–86 笔，48 笔 pnl=0，非零 3 胜 33 负，realized −0.47），影子不模拟 OKX 最小手数/拒单/对账/真实成交且没有 live playbook 保护；影子已实现前六全是加密 alt（AAVE+48.95/APT+16.90/ALLO+15.58/INIT+13.78/O+7.27/ALGO+4.96），高价美股 AMD/AMZN/AVGO/AAPL 是未实现小额的持仓。资金量→最小手数确实让高价标的首单在 5.85U 被跳过（SPY/QQQ/META 拒单；AMD/AAPL 未尝试），但没有 confidence 优先级队列；live 没做 AAVE/APT/ALLO/ALGO 主因是 500% 名义上限+对账/路径，不是最小手数。详见 RELEASE-NOTES 第 4 节。
- 全量 JS 756/755/1(Windows symlink skip)/0；资产 exe 116,285,678 / 3C6C10CD…8F5C；blockmap 122,070；桌面/下载 1.0.101；未做：交易所原生条件单/服务端止损、训练影子模拟 OKX 约束。

# 1.0.100

- **剩余问题清零 + 真实上线**：同窗 active 基准（v3_train --compare-from；r5 同窗 47.21%/46.23%/−0.582% vs 旧窗口 52.70%/53.21%）、时间折 F1/F2 + trend4h/vol4h regime 高置信 edge 门槛、反单边（高置信多/空各≥15%、predLong 10–90%）、regime 相对门槛（minNetMean −0.5%、maxBaselineGap 5pp + 同窗 active + same-row edge + 折/regime）、自进化页「多空偏置与概率校准」卡（截图 69）。
- **auto r14 通过全部门控并上线**：active/deploy ys-macro-one-r14-20261219-142328（parent r5）；overall 50.54% vs 同窗 active 47.21%（+3.32pp）、hc 51.70%@2555 vs 46.23%（+5.47pp）、net −0.413% vs −0.582%（+0.169pp）；hc edge vs alwaysDown +8.14pp CI[5.56,10.84]、Δnet +0.112pp；高置信多 46.4%/空 53.6%；predLong 43.8%；Platt a=.7,b=.1；Brier .2554→.2500、ECE .0912→.0548；F1+2.42/F2+13.56pp；trendUp+8.42/trendDown+5.54/volHigh+5.10/volLow+8.92pp。live forecasts r14；valid 70=35多+35空；raw highConf 35/35；previousActive=r5 同窗指标；rollback collecting。
- **r13 被拒**：r4 探索 4ep/400blk/lr9e-4，overall 52.53/hc 56.59 更高，但高置信多 92.9%/空 7.1%、F1 −2.63pp → 反单边+时间折拦下；说明不是为 accuracy 放水。
- **修复 champion 被挤出**：贡献候选爆发使 60 行上限挤掉 classic champion → consistency/rollback no_champion；saveCandidates 永久 pin champion/eligible；从 robustness snapshot 重建 cand_b382…（artifactHash 0aa28e76…），一致性恢复 ok；classic holding/weak-evidence。
- 选择：Platt 校准（validation-only）先验修正；r5 验证过的重启动替代不可信的 scratch retrain；高置信双侧≥15% 表示配额替代改 top20 定义；full scratch retrain/class-prior loss/长 regime 仍待。
- **后续 r15 再次通过并上线**：active=r15 ys-macro-one-r15-20261219-143158（parent r14）；overall 50.66%、hc 51.32%@2611、net −0.4136%；高置信多 38.6%/空 61.4%；Platt a=.7,b=.05；F1+3.13/F2+11.74pp；regime +5.02~+8.22pp；previousActive=r14 同窗可回滚。
- 测试 JS 754/753/1(Windows symlink skip)/0、Python 9；资产 exe 116,284,793 / 96A0EB70…1C3F；blockmap 122,039；桌面/下载 1.0.100；完整见 docs/RELEASE-NOTES-v1.0.100.md。

# 1.0.99

- **多空偏置主动改善（候选层）**：① validation-only Platt 校准（sigmoid(a*logit(pup)+b)，a=.8/.7,b=.1；report+checkpoint+live_v3 同一校准；raw values 保留）；② 连续≥2轮被拒后探索重启（循环起点 previousActive→active，epochs 2→4、blocks 160→…→400、lr 2×）；③ 反单边门控（高置信多/空各≥15%、predLong 10–90%、缺 bias 拒绝）；④ directionBias 监控（多空份额/各自 acc、Brier/ECE/meanProb）。
- 自动 r11（探索 r4，2ep/200blk，Platt a=.8,b=.1）：overall 50.14%、hc 53.52%@2,739、net −0.426%；高置信多 71.9%/空28.1%（多acc 57.51/空43.30）；Brier .2544→.2500、ECE .0845→.0532。r12（探索 r5，4ep/360blk，a=.7,b=.1）：overall 50.54%、hc 51.70%@2,555、net −0.413%；多46.4%/空53.6%；Brier .2554→.2500、ECE .0912→.0548。**均被 gate 拒绝**（net<−0.15%、未近 alwaysUp 55.29%、active 跨窗口对比）；**active 仍 r5**，执行腿仍 raw；偏置从"全空"变"双侧"，但收益/基线仍不过关，不强行上线。
- 测试：one-gate 6（反单边/探索/接线）、Python calibration 3 + split 3 + balance 3、JS 全量 752 tests/751 pass/1 skip/0 fail。runtime 9 脚本；截图 68 仍适用；资产 exe 116,279,768 / EBC11042…E657；blockmap 122,036；桌面/下载 1.0.99；完整见 docs/RELEASE-NOTES-v1.0.99.md。
- 未完成：同窗口 active 重评（当前跨窗口对比有理论缺陷，但本次拒绝还有 net/alwaysUp 绝对理由）；regime 分层/多窗口；full retrain/class-prior loss/two-sided highConf 配额；偏置 UI 小卡；到期 outcomes。

# 1.0.98

- **修复「有效预测全是做空、做多失效/低置信」**：根因是 1.0.97 把校准视图的 `valid` 保留为 raw valid（raw highConf 全空），而 highConf/方向已被横截面校准覆盖：35 条高置信做多来自 raw 低置信行 → valid:false → 失效/低置信；valid:true 61 条全空。1.0.98 校准视图改回 `valid = cal.high`，新增 `covered`（172 行有原始预测）独立表达覆盖；`macro.validSignals` 改为视图有效数 70；raw* 与 `prep.signals` 执行腿不变。
- 实测 live r5：valid 70 = 35 多 + 35 空；highConf 70；covered 172；lowConfidence 102；UI「有效 70 / 共 172」，NVDA/XAU 等高置信做多显示有效，BTC/ETH 等中间做多仍「低置信 · 不交易」；截图 68。
- 边界：raw 模型短偏置仍在（raw highConf 61 全空），表里 35 条“有效做多”是相对校准展示/状态口径，不自动等于实盘多头；执行仍 raw（1.0.96 预注册决定），执行/展示统一仍待 r4/r5 到期 outcomes 证据。
- 测试：yuanxi-macro-fullmarket 改为校准语义（covered 172、valid/highConf 70=35 多+35 空、validSignals 70）；macro 相关 19 项通过；全量 750/749/1(Windows symlink skip)/0。
- 资产 exe 116,275,608 / 5C1E09CB…9E28；blockmap 121,999 / 411DC9B1…144；latest 81DFC48B…41AD；桌面/下载 1.0.98；论文补记 1.0.98；完整见 docs/RELEASE-NOTES-v1.0.98.md。

# 1.0.97

- **全量回归清零**：1.0.96 的 38 项失败→ **750 tests / 749 pass / 1 skipped / 0 fail**。删 31 项 1.0.89 起已删除旧 UI 布局测试，新增 ONE-only 契约测试；修 7 项：宏模型校准不再覆写 row.valid（172 覆盖语义）、fullmarket-paper-data 快照改墙钟（不再跨 2h 变 stale）、macro-platform 按当前 --loop live argv/live_v3、order-settlement 按累计成交 fillsInferred fallback、import-export 无 symlink 权限仅 skip。
- **ONE 训练 split 修复**：v3_data 显式传 FMD.TRAIN_END/VAL_START/VAL_END/TEST_START 给 build_dataset（之前默认参数定义时绑定，--train-end/--val-start 覆盖无效），test_one_split.py 3 项；默认改 7 天滚动 holdout（r6 1天 860行/60hc 被拒；r7 7天 13,244行/2,180hc，still rejected），r5 保持 active，next 14:01Z。
- **ONE 门控加固**：scripts/one-gate.mjs 纯模块；旧门控会放行 9/10 类平衡候选；新增 highConf 同批 alwaysDown Δacc≥0.1pp 且 95%CI 下界>0、overall Δacc CI 下界>0、扣费 net 相对 alwaysDown 容差 0.02pp、相对 active 不退化（overall/hc ≤1pp、net ≤0.05pp）；one_train ONE_RESULT 透出 overallEdge/highConfEdge/split；r6/r7 被拒；one-gate 4 项 + recovery 2 项。
- **经典硬门控**：validation-robustness.robustnessGate（≥8窗/均值>0/门控通过率≥50%/p<.05/BH≥1）+ promoteCandidate 强制 robustness.passed & artifactHash；autoEvolveClassic 单窗口通过后跑 12 窗口审计（子进程/state/robustness/<id>.json），失败 rejected、网络错误不晋级；runtime 9 脚本含 audit-classic-robustness；已安装 runtime 实跑审计 exit0，对首 champion 返回 passed:false（-211.44U/窗、4/12、p=.968、BH=0）；首 champion 继续 probation，不追认 edge。
- **真实贡献 + 边界修复**：13:40 真实贡献候选 cand_c86818721a4e03c1c4e38ff4（4笔贡献/12条；trend/capital 1.6→1.618、shock 1.6→1.586；tuning 1.23/1.91→1.15/1.79；changes 3 + tuningChanges 2；candidate 等 4h 验证+12窗审计）；修权重上限 1.58<1.6 导致赢家反被夹回 1.58（上限改1.8）；tuning变化漏记→tuningChanges；贡献最低样本 2（confidence=n/20）；旧无权重候选 superseded。
- 工程：runtime-manifest 9 项；已安装 worker 从 runtime 启动（PID 46392）；一致性 ok；回滚 classic holding+weak evidence、ONE collecting；实盘 tickError null、10 仓。
- 资产 exe 116,275,408 / B0F2CD03…0C61；blockmap 121,972 / 1A6BF13F…2B29；桌面/下载 1.0.97；论文补记 1.0.97；完整见 docs/RELEASE-NOTES-v1.0.97.md。

# 1.0.96

- **策略贡献归因**：`attribution.js`；engine→update.contributions/ensemble→paper position/trade attribution→autotrain journal→runPaper真实贡献→evaluateCandidate归因覆盖≥60%门控；`evolveFromJournal`按贡献方向×成交方向×扣费净收益/名义做相对归因，九类权重差异化小步调整（样本<5不调；±8%/0.65–1.58；legacy fallback）；4/4测试。1.0.96刚上线、journal 62笔旧格式，新平仓后生效。
- **模型口径评估**：`eval-model-signal-options.mjs`；656 warmup outcomes（旧模型、4币）：A raw highConf acc66.4%/net+0.340% vs B calibrated 50.0%/−0.106%；C无增量；A−B acc+16.4pp CI+5.6~+25.8。r4 raw highConf 0多/252空，与旧样本相反；**暂不切换执行（保持raw highConf）**，展示继续相对校准，等r4/r5到期≥100条再评；报告`docs/reports/model-signal-options-2026-12-19.md`。
- **ONE类别平衡**：v3_train/eval/one_train 加class_weight/focal/组合（默认none）；8隔离候选；r4 overall52.7374/hc53.2748/net−0.08693；r5 52.6971/53.2124/−0.08850；最佳cw025 52.5691/53.2794/−0.09283；**highConf 对同批alwaysDown增量=0（选择效应）**；不部署，r5 active，报告`docs/reports/one-class-balance-2026-12-19.md`。
- **自动回滚监控**：`rollback-monitor.mjs/rollback-rules.mjs`；经典后续≥6笔/≥2h+回撤≥6%等→恢复parent权重/tuning+rolled_back+trace；ONE到期outcomes≥30或≥4h→对比previousActive→rollbackOneActive；scheduler+`/evolution/rollback`；实测经典holding（9笔胜率67%笔均+1.35U回撤0.10%）+弱稳健性probation；ONE r5 collecting；4/4测试。
- **稳健性审计/多重比较**：12个验证前4h窗口：均值差−211.44U/窗（总−2537.30）、门控4/12、单侧p=.968、bootstrap CI[−418.95,−28.14]；0–6bp均负；分层无稳定优势；BH/Bonferroni幸存0；验证窗口+68.74U/9笔不能当稳定edge；champion标weak_robustness_keep_on_probation（不回溯单独回滚）；未来候选建议≥4前窗/2滑点/通过率≥50%/p<.05/BH q<.05；报告`docs/reports/classic-robustness-2026-12-19.md`；修paper.js TDZ。
- **工程**：全量774 tests：736 pass/38 fail（31旧版yuanxi-ui布局+其它既有/外部，见§6；0在新改模块）；runtime-manifest 7脚本sha256（构建校验通过）；make-installer旧进程检测/半成品清理/产物校验（本次自动停旧D-01、exe116MB）；`consistency-check` artifactHash验证对象=落地对象+ONE active=deploy=evolution+权重边界+runtime sha256→实测10项通过；自进化错误态含重试/loading、回滚+一致性UI；截图67。
- 资产 exe 116,256,049 / C0D00135…4CA8；桌面/下载1.0.96；论文补记1.0.96；提交见release。
# 1.0.95

- **实盘「仓位与资金目标」模式**：实盘账户与持仓里重做仓位拨盘，输入 目标资金利用率 / 持仓数量（不限或1–20）/ 单笔保证金范围（U）→ 自动解出并写入 sizing/risk/balance 全部相关拨盘；实时预览、不可行时拒绝并给出可达上限；`POST /d01/api/plan/goal`（dryRun 预览）。实测权益5.77U：占用12.3%→36.2%→**48.5%**（已用保证金2.795U、10笔，目标50%），新增META约0.72U保证金/7.16U名义；tickError:null/health running/reconcile remote10。目标模式单笔名义上限300%权益（使~1U保证金单笔可过OKX 0.01张最小合约；旧手动仍50%）；总名义硬限5×权益、maxPositions20、maxHeat25%、组合名义500%、侧集中度100%、净敞口300%、市场配额100%；不改杠杆/止损止盈/熔断/强制/已有持仓。求解器 `quant/goal-preset.js`；新测试 `goal-preset` 覆盖50%/25%/~1U三笔/上限拒绝/60%拒绝/L5可行/接线。
- **文案去AI味**：去掉「用人话/普通人话/说人话/摆烂/内心独白/全市场学生/模拟考/不偷看未来」等可见文案；元始模型说明改为产品语言；决策链解释改“可核查输入/输出/归因记录”；自进化页去掉“不因相反直接摆烂”；ensemble理由改“按加权胜方缩仓执行”。源码+built bundle已更新。
- **测试**：goal-preset + quant-view-isolation + portfolio + paper + ensemble-selfevolve + recovery-evolve + world + macro-calibration + macro-forecast-ui-values + yuanxi-one + risk-controls = **54/54** 通过；全量未重跑。
- 论文补记（1.0.95 资金目标模式）；截图65/66；资产 exe 116,222,279 / 11752B2E…C75E；桌面/下载1.0.95。
- **1.0.64 · 运行控制修复 + 实时“模型决策链·思维链” + 数据生命周期治理（2026-12-18 19:44 本地）**：①修 `run.goalLine` 占位符（DSH `t()` 不插值：`{{}}`/`{}` 都曾原样显示 → 显式 replace；实测 `目标 止盈 999% · 止损 50% · 周期 168h`）；运行控制重排 grid 对齐、`?` 只留标签旁、值右对齐等宽；实时 elapsed（startedAt+秒表+serverNow 校准）、5s 轮询 `tick:false`、切页/visibility/操作后即刷、旧响应丢弃、`更新于 HH:mm:ss`；**手动平仓 `trades` 修复**（`/close` running +1；首 tick `syncTrades` 回填历史：实测 `trades=1, opens=2, positions=1`）；策略轨迹默认 50 条上限；`UI-REVIEW.md`。②**实时模型决策链/思维链**：`GET /yuanxi/decision-trace`（五段：输入/模型/仲裁/风控计划/执行输出；真实来源；legacy 不编造；无 attention/无 LLM 内心独白/无三分类不伪造；ring ≤300/24h 仅摘要、meta 不落全量）；元始页「模型决策链 · 实时思维链」卡：选标的、5s、五步、只读 JSON、最近 20 ring、空/失败/无覆盖/历史单/冷却/拒单等 action/reason；截图 33/34；`MODEL-TRACE.md`。③**数据生命周期**：审计 memory.db 26MB+WAL、market.snapshot 1,229 行/23.6MB（~39MB/天）；5min/状态变化采样；hot/warm/cold、rollup、jsonl.gz、TTL（有 rollup 才删高频）、150MB 预算、备份/恢复、自动调度、存储摘要卡；默认 state 19:24 已 apply（execution 29、world 56 归档不丢、rollup 2 天、备份 32.8MB；关键数据未动）；`DATA-RETENTION.md`。④**memory_lineage 膨胀根因修复**：5 行 76MB + WAL 74MB（`{...existing.meta}` spread JSON 字符串→字符映射写放大）；`parseLineageMeta` 先 parse + 还原旧映射；修复默认 DB 116MB→32.5MB、WAL→0；回归 3/3；备份 `lineage-repair-20261218T113637Z` 保留。⑤默认实盘未切（legacy/旧 full 4 币+16 classic、AMZN 0.03@260.18 10x、旧 loop 40192、下一 20:00 旧 full）；未 activate 新模型。测试：全量 Node **614/613/1**（旧 symlink）、目标 72/72、lineage 3/3、Python 209；bundle up to date。详见 `docs/RELEASE-NOTES-v1.0.92.md`、`DATA-RETENTION.md`、`MODEL-TRACE.md`、`UI-REVIEW.md`。
# 1.0.63

- **1.0.62 启动/安装路径热修**：修 waitFor 错误导入（loops.mjs→util.mjs）；修安装版 HARNESS_ROOT/PROJECT_YUANSHI_ROOT 探测（环境变量/开发 sibling/C:\\deepseek-harness/安装包 runtime tools）→ 安装版 catalog 正常（11 模型、全市场 v2 paper/live 可切、v3 缺 live_v3 不可切、refresh capability ok）。1.0.62 撤回；其它同 1.0.62（协同控制/模型注册/一键接入/Evidence Fabric/v3/自进化全拒绝/refresh）。

# 1.0.62

- **经典×模型协同控制**：8 模式 + legacy（未配置旧行为不变）：classic_only/model_only/model_primary/model_primary_classic_aux/classic_primary_model_aux/blend/shadow_model/shadow_classic；权重/agreeBoost/否决/冲突/回退/blendThreshold/modelLead 可配；UI 设置；需要经典的模式禁 fastPath；风控/ATR/止损/结算保留。
- **隔离训练/模型注册表/一键接入**：模型与接入区列出训练中/已训练隔离/当前 active；「用于实盘」「用于模拟盘」按钮+确认；activate 强制 confirm、live 需 liveEnabled+OKX 实盘 key+simulated=false、有持仓必须 flatten（live→paper 有实盘持仓也须 flatten）；失败回滚；rollback；旧 macro 4 币 & 全市场 v2 172 可切；v3 仅登记不可切（无 live_v3.py，不假切）；OUSDT `{1,24}` 修复。
- **Evidence Fabric**：8 组 73 维（event/calibration/global/memory/narrative/history/fills/evolution）；evidence.v1；严格 available_at 因果；审计确认模型此前未用事件/全球/命中/经验/笔记/策略/历史/演化/真实成交；当前覆盖 sparse（events 163 仅当天/无 outcome；scenarios 1 hit；notes 0；experiences 3；fills 3）→ train/val 全 mask0、test 仅尾段，不宣称有效。
- **v3 全证据模型**：ALL 434 维、765,780 参数、same-entry cross-asset attention（2 层 Transformer/4 heads；训练 K=24、评估全 172）；test 96,848；v3_ALL overall .530636 / net −.000563 / hc20 .536218@26.63% / hc10 .535553@13.00%；v3_noev .528612（100% 空）、noattn .529448、nochinese .527683；**65% 未达、无 run 净收益超过 alwaysDown(.528612/−.000515)**；v2 HC 更正：hc20 .518696、hc10 .536681、hc30 .511550（overall/net 不变）；不宣称赚钱/越来越准。
- **全市场 live 刷新**：refresh.py 每 4h 增量 172 bars + tail + context；11:00Z 实测 28.75s/0 失败；tail 不进边界 B 特征；12:00Z（20:00 本地）待实测；v3 未接 live。
- 默认实盘未动（旧 full 4 币+16 classic、AMZN 0.03@260.18 10x、下一 20:00 旧 full）；建议先 paper 验证全市场模型。
- 测试：Node 580/579/1（旧 Windows symlink）、模型 99/99、Python 201、bundle up to date；文档 YUANSHI-UNIFIED-SYSTEM / MODEL-ACTIVATION / CONTROL-MODES / EVIDENCE-FABRIC / SELF-EVOLUTION。
# 1.0.61

- **逐品种拒单冷却 + AMZN 平掉按 10x 重开**：`reject-cooldown.js` 仅冷却被拒单一标的（`reject-cooldowns.json` 按 key；不阻塞其它标的/平仓）；默认 10 分钟 TTL（`config.rejectCooldownMin` 0.5–120 可调）；available 增加 ≥ max(0.05U,1%)（入金/释放保证金）、新会话/账户、杠杆/保证金模式/sizing/risk/fees/capital/universe、计划数量桶变化 → 自动重置放行；微小 PnL 不重置；成功开仓清除；拒单写冷却并跳过后续 tick。新单测 7 条 + 原 10 = 17/17。AMZN 旧仓 17:47 平掉 @260.22，17:48:12 经典信号仍在 → 自动重开 long 0.03 @260.18，OKX 实际 leverage=10、强平 237.256、margin≈0.78U、available 5.1965（真正 10x）。1.0.61 已静默安装（PID 33208/CDP 9226），实盘 47df… running；安装后 AVGO 转 flat 暂无新拒单，真实冷却触发待下一次（可能在 20:00）；20 品种/10x 高风险。
# 1.0.60

- **杠杆同步修复**：用户 16:47 改杠杆 20x/量化池 20 品种；17:17 AMZN 开多实际 OKX 3x（保证金 2.6U、强平 175.71），本地按 20x 记（0.39U）。原因：改杠杆只写 config，启动时只对当时 4 品种下发 2x；AMZN 不在其中，OKX 默认 3x；AMZN 由**经典规则**开（macro 只覆盖 4 个币）。修复：marketOrder 每笔开仓前 setLeverage(config leverage, cap spec.maxLever)，失败不发单；reduceOnly 不受影响；UI 保存杠杆后自动 enue/apply。17:34 已 apply 20/20 品种（含 AMZN）；OKX 仓位 leverage=20，但旧仓保证金/强平不追溯（available 3.38、liq 175.71 → 经济上仍 3x）；要真正 20x 需平掉重开（未擅自平仓）。当前实盘 runId 47df…，AMZN long 0.03@260.13，1 open/0 closed，权益 5.983U；下一 20:00 full live 仅 4 币。

# 1.0.59

- **主动数据刷新（full）**：每个边界刷新 1h perp+spot 上下文；macro/aux/policy/full_extra 任一缺失或 >6h 自动重建（19 基础 Yahoo/FNG/稳定币/hashrate/FR → 额外 10 Yahoo + OI/多空/taker/DVOL）；force 传递；失败非致命旧缓存继续。实测 warmup ull_refresh：刷新 daily+full，但 4 个 1h perp 批内失败（429/超时，下一边界重试），首轮重建+warmup 约 4 分钟；macro_daily 17:04:44、full_extra 17:06:28 更新。loop 新 run pid 40192（09:02:13Z→12-25 09:02:13Z），warmup 656/176/eq 100,886.86/acc 59.15%/hc 66.39%@36.74%（历史回放，非样本外/非 65%）；实盘会话 runId 47df… 未变、0 订单。首次自动微调约 24 个新 outcomes 后（约 12-19 中午，状态驱动）；真实成交/滑点/手续费仍未回灌；7 天不自动续跑。

# 1.0.58 · 2026-12-18（全量模型 v2 / 手动部署回退 / 设置入口 / 版本清理）

- **实盘启用（2026-12-18 16:35Z，用户配置 OKX 实盘密钥后）**：`venue/test` ok/env=live/simulated=false；OKX 实盘权益 5.9788 USDT、0 持仓；`capital.source=venue`、`trading.mode=live`、`liveEnabled=true`、`okx.simulated=false`、`shadow=false`、`engine=macro`；主纸面（runId 8c2c4dfb…，100,000 U、0 交易）16:35Z 手动停止并备份 `C:\deepseek-harness\pre-live-20261218`；**实盘会话 runId=47df0075-1b3c-416f-9c9d-9163cf1962a8 running**，goals `{profitPct:999, lossPct:50, hours:168, maxTrades:99999}`、baselineEquity 5.98、2x isolated、risk derisk；首 tick reconcile.ok=true/recovery.blocked=false、0 订单/0 交易/0 持仓；截至 16:37Z 无真实订单（full loop 新 run 08:25:39Z，下一 live 4h/8h 12:00Z 本地 20:00，grace→约 12:03Z；仅高置信 .20618413 才可能开仓）；小账户约 5.98 U，OKX 最小名义 BTC 4.46/ETH 1.43/SOL 0.55/BNB 4.32 U，BTC/BNB 可能被跳过/拒单；可能亏损全部，不保证盈利；实盘成交未回灌 experience。截图 27/28。

- 新增**全量模型 v2（YUANSHI-All）**并部署为当前 `engine=macro` 模型：`tools/yuanshi_macro/chinese.py` 提供 133 维确定性术数/历法特征（`cn_bazi 41`、`cn_liuren 26`、`cn_meihua 18`、`cn_ziwei 25`、`cn_qimen 8`、`cn_almanac 15`；六壬/梅花/紫微/奇门/八字为简化算法、不是完整排盘；**术数无科学证据**，只作日历/周期先验并做 no-cn 消融）；`data.py` 输入 **341 维** = base 102 + 上下文 45（1h/4h/8h/12h/24h×8+mask）+ 衍生品 17（Binance OI/多空账户比/top 多空持仓比/taker 买卖比、Deribit DVOL BTC/ETH；DVOL BNB/SOL 未抓到 0+mask）+ 额外宏观 30（^FVX/^TYX/HYG/UUP/EEM/IWM/XLF/XLK/GLD/SLV × ret1d/z60/mask）+ 术数 133，另静态 14；`full-no-cn` 208、`base` 116；`--feature-set base|full|full-no-cn|no-cn`、`--model-size base|full`。`--model-size full`：CNN 128→128→160 + MLP 384→192 → **440,354 参数**（base 137,122；no-cn 389,282）；full ckpt 可被 `live.py` 自动识别（featureSet/modelSize），base 兼容。首轮 `081120` 因黄历 4 个边界值 bug 废弃，修 `chinese.py` 后重训 `081830`。详见 `docs/YUANSHI-ALL.md`。
- 真实对照（同数据 2026-12-18 快照、4h/8h/12h/24h、3 seeds、epochs 80/patience 10/min-epochs 15、CUDA、早停）：base `081633`（116/137,122，53.6s/56ep）test 0.51155、netMean −0.002140、hc20 0.5446@22.39%、hc10 0.5442@11.95%；no-cn `081457`（208/389,282，91.9s/82ep）0.50875、−0.002243、hc20 0.5258@24.95%、hc10 0.5551@12.87%；**full `081830`（341/440,354，89.5s/58ep）0.51931、−0.001864、hc20 0.5410@28.80%、hc10 0.5649@15.63%**、hc30 0.5333@39.85%。full 逐 profile：4h .5303、8h .5191、12h .5123、24h .4710；base：.5061/.5191/.5291/.4879。**65% 未达**（overall 最高 .5193；hc20 最高仍是 base .5446；hc10 最高 .5649=full）；netMean 全负、低于 alwaysDown；**full 不是全面优**（hc20/hc30 base 略高、24h 更弱、train .881 过拟合更重、参数 3.2×）；no-cn 低于 full 只说明本组对照里术数块+容量有增量，**不能证明玄学有效**；单次 3-seed/早停轮数少，需复验。
- **手动部署/回退（1.0.58 实测）**：模型版本区宏观组 4 个（`ys-macro-20261218-081830` full active；`191405` baseline、`ft-064452`、`ft-191516` archived）；archived 行有「部署 / 回退到此版本」，调 `POST /d01/api/yuanxi/macro/deploy`（`{active:true, version, days:7, startLive:true, threshold}`）；**只有 deploy 路由，无单独 rollback**（回退=deploy 旧版本）；阈值按版本 sidecar 自动切换（full `.20618413`；base/ft `.1928419`；显式 threshold 优先；未知版本 `unknown_version`）；主引擎下一 tick 使用，运行中 loop 不重启；切版本后旧 slot 的旧版本 live 行被忽略（`version_mismatch`，灰显/flatten），新版本下一边界+grace 生效；loop 停止时 `startLive:true` 启动、`false` 只部署。真实操作：`ft-064452 → ft-191516 → full 081830`（pid 12580 不变、阈值 .1928419→.20618413）；之后因 full 需新 `live.py`，lead 手动停旧 loop（08:25:37Z）并起新 run（08:25:39Z，pid 42032，ends 2026-12-25T08:25:39Z，nextTick 12:03:00Z）——不是 deploy 行为。
- 当前运行（08:26Z 左右）：deploy full active、threshold .20618413；新 run pid 42032 running、lastError=null；**warmup 历史回放（且 full 训练见过部分段，非干净未来样本外）** 656/656、176 trades、equity 100,000→100,886.86（+0.89%）、overall 59.15%、高置信 66.39%@36.74%（241）、经验 656；**不能写成 65% 达标/未来准确率**；`evolution` accepted 2/rejected 1（3 轮）；下一 live 4h/8h 边界 12:00Z（本地 20:00，grace→约 12:03Z）。主纸面仍 running（100,000/0 仓/0 trades）；08:00Z 首 8 条 live（base ft）全部低于阈值 .1928419 → highConf 0/traded 0、未开仓（不是故障）；full 新 run 的 08:00Z slot 无 live 行 → 当前 `no_forecast`（灰）；下一 12:00Z 起 full 用 .20618413 生成 live，是否高置信/开仓未知，以 state 为准。**实盘仍未启用**：`trading.mode=paper`、无 OKX/Binance 密钥、`liveEnabled=false`、okx simulated、Binance testnet；无真实下单/盈亏。
- 界面与 bug：全局设置页新增「元始模型 / 元始训练室」区块 + 「打开元始」按钮（`data-open-yuanxi`；`view=yuanxi` + dispatch；UI 测试覆盖，未做实际设置页截图）；`packages/market-radar/client.js` 的 header `VersionChip` 移除（行情页 + 驾驶舱均不再显示 `v3.8.4`；顶栏应用版本 pill 保留；root bundle 版本仍 3.8.4 但不显示）；无 live/低置信/版本切换改灰显：`no_forecast`/`no_live_forecast`→「等待 live 预测」、`low_confidence`→「低置信 · 不交易」、`awaiting_live`→「等待 live」、`version_mismatch`→「版本切换中 · 等待下一边界」、`deploy_inactive`→「未上线」，真实 error 才红；切版本阈值/loader 按 sidecar；full ckpt 自动识别；黄历边界修复。
- 发版：桌面 **1.0.58** 已发布（latest；`D-01-Cockpit-Setup-1.0.58.exe` 115,531,955 字节，SHA-256 `7F7289A0FF1BCF2F1A39F403A47AC75A3FA43C3FB14EC8320F038DF939B2DDC4`；blockmap 121,343 / `27C398FA2F1453925C97474EBEF690F21230C43A4E1C959B3DC3994CB5ACA29B`；latest.yml 356 / `44B0EB56774719AE9753C93DBD2DE736AF26C56B9EEDBF9C0E572764061A038D`，sha512 `isW6X2zmVX7fQYvnTBlOy5qHPmuHRhOf0C9xLTaZpzdcVPQFnWSnepFGn9G/Ts16mho59fsTSgGS3KXI5b2k2A==`，size 115531955，releaseDate `2026-12-18T08:22:20.205Z`；旧 `v1.0.57` Release 保留）。**1.0.57→1.0.58 应用内更新已实测**：08:24:51 executing → 08:25:01 `updater ready: current=1.0.58`；安装 1.0.58；CDP 重启 PID 26588；`/health` cuda；7 天 loop/主纸面继续。
- 测试（lead 口径，以最终测试/CI 为准）：全量 Node **467/466 pass/1 fail**（旧 Windows symlink 环境）；YUANSHI UI **32/32**；macro-engine **10/10**；macro-platform **15/15**；scripts 6/6；quant-toolbar **2/2**；macro Python **30/30**（`test_chinese.py` 10 + 旧 20）。文档：新增 `docs/YUANSHI-ALL.md`、`docs/RELEASE-NOTES-v1.0.58.md`；更新 `YUANSHI-MACRO-LIVE/MACRO/UNIFIED/QUICKSTART/DEMO/INCIDENT/RELEASING/RUNTIME`、README/README.en；未改 `WINDOWS-APP.md`。

# 1.0.57 · 2026-12-18（元始宏观模型接入 D-01 主引擎 `engine=macro`）

- 新增主引擎 `engine=macro`：`packages/d01-quant/quant/yuanxi/macro.js`（`prepareMacro`、`macroStatusView`、`macroModelsForStatus`、`macroTargets`、`macroPaths`）只读 `state/yuanxi/macro/{deploy.json,report.json,live/forecasts.jsonl,live/status.json,models}`；**只吃 `source='live'` 的宏观 live 预测，warmup 永不进主交易信号**；只覆盖 BTC/ETH/SOL/BNB；仅 `highConf===true` 且 `confidence>=deploy.threshold`（当前 0.1928419）且 `deploy.active===true` 时生成信号；主引擎 `entryMs=slot`、宏观预测 `entryMs=slot−1ms`、`validUntilMs=slot+span+grace`；`size=sign×clamp(0.30+0.60×confidence,0.30,0.60)`、`conviction=convictionFromSize`、`net=±conviction`、`modelNet=±2×confidence`、`predictionId=macro_${tf}_${slot}_${symbol}`。无 live/非高置信 → covered 4、无 signal、`stalePolicy=flatten`；当前 `autoFallback=false`/`fallbackEngine=flat`，不回退 rules。`provider.js` 支持 `macro`；config 允许 `macro`；`manual refresh`/`start training`/`promote`/`reject` 对 macro 拒绝（由 deploy/微调门控管理）；`start-yuanshi-paper.ps1 -Engine macro`（保留 BOM、仍拒绝 live）、`yuanshi-control.mjs --engine macro`（不训练/不刷新/不启动 yuanxi_service）、runner macro tick 20s。
- 模型版本区：从只显示 unified registry 改为 **统一模型 + 宏观模型两组**；宏观组当前 `ys-macro-ft-20261218-064452`（active·当前部署）、`ys-macro-20261217-191405`（baseline archived）、`ys-macro-ft-20261217-191516`（archived），`kind:'macro'`，显示父版本/创建时间/profiles/门控；**无统一 promote/回退/拒绝按钮**；`engine=macro` 时统一效果卡隐藏，统一列表（3 个 `ys-unified-*`）仍显示。`ys-unified-20261217-171257` 仍是 unified active，但当前主 config 已切 `macro`，主引擎使用 deploy 指向的宏观模型（切回 `engine=yuanshi` 时 171257 仍可用）。
- 当前主 D-01 纸面已切到 macro 并运行：config `enabled=true, engine=macro, timeframe=4h, horizonBars=1, mode=primary, autoFallback=false, fallbackEngine=flat, stalePolicy=flatten`、`universe=[BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT]`、`capital.source=manual, manualUsd=100000, useFraction=1`、`trading.mode=paper`；paper 已 reset 为 100,000、无仓无交易（旧 paper 备份 `C:\deepseek-harness\pre-macro-main-20261218`）；session `runId=8c2c4dfb-d119-4b9f-adf8-55439c1a8dd9`、`status=running`、goals `{profitPct:999, lossPct:999, hours:168, maxTrades:99999}`；start≈07:06:30Z、ends≈2026-12-25T07:06Z；07:07:17 tick `engine=macro`、signals 0（未到 16:00 边界）。**纸面，不是实盘。** 下一 live 4h/8h 边界 2026-12-18T08:00Z（本地 16:00，grace→约 08:03Z），主纸面下一 tick 起使用；实际结果以 state 为准。
- 实盘：同一 `engine=macro`/同一部署模型路径已接（`trading.mode=live` 时走同一 adapter/风控/执行），但**当前没有真实下单**：`trading.mode=paper`、`config.trading.okx` 无 apiKey/secret/passphrase、`okx.simulated=true`、`liveEnabled=false`；`binance` 无 key、`testnet=true`。要真实下单需用户填 OKX API（交易权限、不要提现；或 Binance）、关闭模拟盘、启用实盘并切 `trading.mode=live`；venue/对账/最小下单由 lead 之后验证。不能写“实盘已启用/已用真钱/已赚钱”。
- 独立元始宏观模拟盘 7 天 loop 仍跑（pid 12580、running、ticks 48+、`lastError=null`、deploy `ft-20261218-064452`；当前快照 warmup 656/656/96 trades、eq 99,691.57（−0.31%）、acc 56.10%、hc 57.76%@17.68%（116）、经验 656；下一 live 边界 08:00Z）；1.0.56 首轮 656/656/149、93,410.26（−6.59%）与 `191405→ft-191516` 首轮微调为历史；06:44:22Z 修复 live 1ms 边界问题并重启新 run（ends 2026-12-25T06:44:22Z，见 `docs/INCIDENT-2026-12-18-MACRO-LIVE.md`）。微调晋升 → deploy 更新 → 主引擎下一 tick 用新版本；**主纸面/实盘真实成交、滑点、手续费未回灌 experience**（当前经验为独立 loop 同信号固定 1-bar 结果），真实反馈闭环未完成。65% 仍未达；warmup 是历史回放、当前为负收益；7 天最终未知；不保证盈利/越用越强。
- 发版：桌面 **1.0.57** 已发布（latest；`D-01-Cockpit-Setup-1.0.57.exe` 115,505,805 字节，SHA-256 `C4BA2B6C3B4F5F6DA45AFFC070F8C6458DEC4AE624A7A1F07725D3AB85850E8A`；blockmap 121,356 / `EBABEA31BEF9BC58502A92CFDCD4510688D6D5E2C543BC77576A8E238728193D`；latest.yml 356 / `0E1844B97729CC00256809BED072DDECECE6F040F218A4263826D1A5E79425FF`，sha512 `V1vgO5J8PzXKbsJgYPHgt0JNJtDKlbK6MXopGwcgqQI79JuWXorX7LddsPy19xtDSUg6JAVPW2+rRTmM39xCMQ==`，size 115505805，releaseDate `2026-12-18T07:04:09.139Z`；旧 `v1.0.56` Release 保留）。**1.0.56→1.0.57 应用内更新已实测**：07:05:30–07:05:41 下载 100% → 07:05:42 安装 → 07:05:52 `updater ready: current=1.0.57`（PID 33504，CDG 重启 38268；CUDA/health/7 天 live 未中断）。
- 测试（lead 口径，以最终测试/CI 为准）：`yuanxi-macro-engine` 7/7、`yuanxi-ui` 27/27、`yuanxi-scripts` 6/6、`yuanxi-macro-platform` 12/12、key suite 68/68；非 UI yuanxi 118/118；全量 Node 约 455/454 pass/1 fail（旧 Windows symlink 环境用例）；macro Python 20/20；bundle `client.js` `--check` up to date。文档：新增 `docs/RELEASE-NOTES-v1.0.57.md`；重写 `docs/YUANSHI-MACRO-LIVE.md`；README/README.en、QUICKSTART、UNIFIED、YUANSHI-MACRO、YUANSHI-DEMO、RELEASING、RUNTIME 与 `INCIDENT-2026-12-18-MACRO-LIVE.md` 顶部说明同步；未改 `WINDOWS-APP.md`。

# 1.0.56 · 2026-12-18（元始训练室：上线与 7 天模拟盘 / 门控微调自进化）

- 元始训练室新增「上线与 7 天模拟盘」（截图 `docs/demo/19-macro-live-7days.png`）：上线/下线、启动/停止模拟盘、手动微调；展示版本/阈值/profiles/上线时间、模拟盘状态/窗口/剩余时间/ticks/预测/结果/交易/持仓/权益/收益率/acc/高置信度/经验/自进化 rounds；轮询 `GET /d01/api/yuanxi/macro/status`。控制面 `POST /d01/api/yuanxi/macro/{deploy,live/start,live/stop,finetune}`；脚本 `yuanshi-macro-train.mjs deploy|live-start|live-stop|finetune|status`；训练器 `tools/yuanshi_macro/live.py`。**独立宏观研究模拟账户**（`state/yuanxi/macro/live/ledger.json`），不与主 D-01 `state/paper.json` 混用、不真实下单、不改变线上 171257/active map/主纸面；接主账本/forecast 是下一步，本轮未做。
- 真实 7 天 run（2026-12-17 19:14:52Z → 12-24 19:14:52Z；4h/8h/12h/24h、threshold 0.1928419、初始 100,000、30s tick、loop PID 35372）已启动并运行中：**warmup 历史回放** 656 forecasts / 656 outcomes / 149 笔模拟交易（0 持仓）；equity **100,000 → 93,410.26（−6.59%）**；overall acc **52.13%**；高置信 **51.96% @ 实际覆盖 31.10%（204）**（阈值取 val 20% 档，warmup 实际覆盖 31.1%）；经验 656。warmup 是历史回放、非未来样本外；live 交易截至 19:16Z 快照为 0 笔，下一 tick 20:03:00Z（20:00Z 边界+grace）；7 天最终结果未知，不能提前写收益/胜率。
- 门控微调（第一轮 19:15:14Z **ACCEPTED**）：holdout=最后 ≤128 条经验（不参与训练）；训练=其余经验+最近 512 条 test-safe replay（trainSamples 2048 / replay 1520）；候选=全部 seed 微调 AdamW lr 2e-4、1 epoch、batch 256、CE+0.1×SmoothL1；**beforeAcc 0.546875 → candidateAcc 0.695312；beforeNetMean −0.00049947 → +0.00479383**；保存 `models/ft-20261217-191516.pt`，deploy 切到 `ys-macro-ft-20261217-191516`，evolution rounds=1/accepted=1/rejected=0。自动条件：outcomes≥24 且自上次新增≥24 且距上次≥10min；手动随时。**holdout 仅 128 条、accepted ≠ 实盘更强、不保证越用越强；65% 仍未达**；诊断中 2 次退化候选被门控拒绝（0.7656→0.4375/0.7109）。
- 生命周期：`endsAt` 后 `done` 退出；`live/stop.flag` 优雅停止；`deploy.active=false` → paused（不新开仓、pending 仍结算、不退出）；**进程不保活**（休眠/重启/被杀不自动恢复），7 天后需重新上线/启动；新 run 重置本轮 live 账本/forecasts/outcomes/experience 并重新 warmup（evolution 保留），中断 pending 不续跑。模拟成交简化：entry/exit 用 bar 收盘、16bps、无滑点/资金费/杠杆、每笔 notional=入场权益×10%、最多 8 并发仓、权益只随平仓变化（不逐日盯市）。
- 发版：桌面 **1.0.56** 已发布（latest；`D-01-Cockpit-Setup-1.0.56.exe` 115,495,479 字节，SHA-256 `6D219D5019B4CC8FDCC31E972AB5B4DAED14958067ABA4BEB59D2D78D33F9300`；blockmap 121,381 / `39D29EE768E13526174B3EA6C7A19FC34AAF8FCDC771CC777662BACE1CFB9277`；latest.yml 356 / `E374C75FC50055F4E1A3EC682537DCE434CE5AC8296CCE12E8D45AF1B813124C`，sha512 `9AlGb5JPHrj6PbZLnfV55GXl3ro1gBtryJfsNFmM+bLHcOka0MahYcvMemlFX39FUKwPYGN/7cQMqZd8bX3Cew==`，size 115492059，releaseDate `2026-12-18T06:46:54.269Z`；旧 `v1.0.55` Release 保留）。**1.0.55 → 1.0.56 应用内更新已实测**：19:16:51 下载 100% → 19:16:53 安装 → 重启 1.0.56（PID 9500 / 重启后 18656；`/health` cuda/171257 保留；7 天 live 进程继续）。
- 测试：D-01 全量 Node **444 / 443 pass / 1 fail**（Windows symlink 环境）；YUANSHI UI **24/24**；macro platform **12/12**；macro Python **20/20**（`tools/yuanshi_macro/tests`：macro 10 + `test_live.py` 10）；quant-toolbar 1/1。1.0.55 的 CI 修复后 macOS 24 通过；1.0.56 最新 CI 由 lead 推送后看（以最终复核为准）。
- 文档：新增 `docs/YUANSHI-MACRO-LIVE.md`、`docs/RELEASE-NOTES-v1.0.56.md`；README/README.en、QUICKSTART、UNIFIED、YUANSHI-MACRO、YUANSHI-DEMO、RELEASING、RUNTIME 增加 1.0.56 与上线/模拟盘/微调入口；未改 `docs/WINDOWS-APP.md`。

# 1.0.55 · 2026-12-18（元始训练室 · 宏观增强模型 / 版本徽标清理）

- 元始页新增「元始训练室 · 宏观增强模型」（研究预览）：多源数据（K 线技术 24 + 加密/资金费/稳定币/算力 11 + 19 资产宏观 38 + Federal Register 政策 12 + 时间/事件 17 = 动态 102，另静态 14，`D=116`、`seq_len=32`）配 1D CNN + MLP（**137,122 参数**、三 seed、16bps 成本、train 60/val 20/test 20 + purge、train-only 标准化）。页面支持开始 4 小时长训（`--max-hours 4`，实际参数 `--device cuda --profiles 4h,8h,12h,24h --epochs 80 --patience 10 --min-epochs 15 --seeds 3 --online`）、快速验证、停止；展示阶段/epoch/耗时/ETA、train loss、val acc、高置信度 acc+覆盖、val_net、实时曲线、日志尾、数据覆盖、逐 profile、online 回放与限制。只写 `<状态根>/state/yuanxi/macro/`，**不改变线上 171257、不参与 paper**；控制面 `GET /d01/api/yuanxi/macro/status`、`POST /d01/api/yuanxi/macro/{start,stop}`、`scripts/yuanshi-macro-train.mjs start|status|stop`。
- 宏观研究真实结果（CUDA、RTX 4060 Ti、torch 2.6.0+cu124，峰值显存约 64MB；详见 `docs/YUANSHI-MACRO.md` 与 Project-YUANSHI `data/yuanxi-macro/RESULTS.md`）：**65% 未达到**。所有 run 的 test overall acc 0.492–0.524、20% 高置信度档 0.485–0.571、10% 档最高 0.586；`netMean` 全为负（约 −0.0016 到 −0.0023，低于 alwaysDown 基线 −0.00094）。当前默认 report（LB，`ys-macro-20261217-185017`，长周期 3 seeds、早停 62 epoch、37.7s）：overall 0.5172 / netMean −0.002347 / hc20 0.5478@21.4%（n=1,298）/ hc10 0.5581@10.2%；长训 LA（3×80ep、无早停、148.1s）：0.5190 / hc20 0.5308@20.4%；诊断最好 L24（单 seed 长周期）：0.5244 / hc20 0.5708@22.4% / hc10 0.5864@11.4%。train 0.62–0.74（LA≈0.91）vs val 0.51–0.53，过拟合/信号弱；1h 噪声大、24h test 仅 535。`--online` 为历史 walk-forward + 独立滚动 holdout 门控回放（LB 24 步 14/10，before 0.5172→after 0.5446 含 in-sample，walkForward 0.5328），**不是实盘/纸面反馈，“越用越强”不保证**；`model.pt` 未接 forecast/paper。
- 量化页工具栏去掉「设置」右侧的 `v3.8.4` 徽标（`packages/d01-quant/client.js` 不再渲染 `SuiteVersion`）；应用版本仍见标题栏/更新 pill 与安装版 FileVersion，DSH 插件自身版本不在该工具栏显示；`tests/quant-toolbar.test.mjs` 1/1。
- 发版：桌面 **1.0.55** 已发布（latest；`D-01-Cockpit-Setup-1.0.55.exe` 115,465,922 字节，SHA-256 `7A1925608F9F0390BF94F46E43E62E7F3D9ED157EC2FC669CCEA70BC1A9932B7`；blockmap 121,407 字节、`latest.yml` 356 字节；旧 `v1.0.54` 保留）。**1.0.54 → 1.0.55 应用内更新已实测**：18:52:18 下载 75% → 18:52:20 完成 → 18:52:21 安装 → 18:52:31 新进程 `updater ready: current=1.0.55`（PID 39844，FileVersion 1.0.55）；状态/CUDA 服务保留（最终核对见 WINDOWS-APP/本机日志）。同版本重建：第一次 1.0.55 构建（115,465,865 / `85E3C9ED…`）用于 1.0.54→1.0.55 实测；之后修复训练室“耗时 37680s / 4h”显示 bug 并重建最终版（115,465,922 / `7A192560…`、blockmap 121,407、latest.yml 356 / `D2F07247…`、releaseDate 18:54:09.088Z），替换 Release 三资产并本机静默重装；已装客户端不把同版本新二进制当更新。1.0.54 的 `engine=yuanshi`、运行回退、无 GPU 提示保留。
- 文档：新增 `docs/YUANSHI-MACRO.md`、`docs/RELEASE-NOTES-v1.0.55.md`；README/README.en、QUICKSTART、UNIFIED、DEMO、RELEASING 增加训练室/1.0.55 入口与当前版本；未改 `docs/WINDOWS-APP.md`（desktop-dev 负责）。

# 1.0.54 · 2026-12-18（桌面应用 / engine=yuanshi / 运行回退）

- 统一模型引擎的配置名改为 `yuanshi`（旧 `engine=unified` 仍可读，D-01 归一化为 `yuanshi`）；模型版本前缀 `ys-unified-*`、`kind:"unified"`、`/v1/unified/*`、`yuanshi-unified-train.ps1`/`train-unified` 与 `unified/` 状态目录不变。`config.json` 出厂默认改为 `enabled=false`、`engine=yuanshi`；`start-yuanshi-paper.ps1` 默认 `-Engine yuanshi`（`unified` 别名仍接受），`-Engine` 支持 `yuanshi|mtf|ys|rules`。元始页/脚本/文档按“引擎 yuanshi + 统一模型版本 ys-unified-…”展示，不再出现两个 `unified` 并列。
- 元始页新增「运行与回退」控件和提示条：显示当前引擎、设备（GPU/CPU）、是否自动回退与回退方向；提示无 CUDA 已用 CPU、强制 CPU、规则引擎、已回退 rules/flat、自动回退已关闭等。新增 `yuanxi.autoFallback`（默认 `true`）、`yuanxi.fallbackEngine`（默认 `rules`，可选 `flat`）与 `engine=rules`（经典 D-01 规则，不使用模型）。模型引擎无有效信号（服务不可用/无 active 模型/无有效预测等）时按配置回退；模型恢复后自动切回；`autoFallback:false` 不回退、保持不开新仓。配置走元始页或 `POST /d01/api/yuanxi/config` 的 `{engine, autoFallback, fallbackEngine}`。
- 运行环境：默认 `YUANSHI_DEVICE=auto`（有可用 CUDA 用 GPU，否则 CPU；`cpu` 强制 CPU，`cuda` 要求 GPU）；无 GPU 仍跑统一模型（CPU，较慢），不会自动切规则；旧 `ys`/`mtf` 仍 CPU。macOS 没有 1.0.54 Windows 安装版，用 DSH 插件或仓库 `.sh` 脚本 + CPU 版 torch。新增 `docs/RUNTIME-COMPATIBILITY.md` 记录场景矩阵、`/health` 字段、提示、回退边界与常见问题。
- 发版文档：新增 `docs/RELEASING.md`（桌面版本/模型版本/引擎名的关系；`D-01-Cockpit-Setup-<version>.exe` + `.blockmap` + `latest.yml`；`build.mjs` → `make-installer.mjs`；GitHub Release/latest、缓存/代理、未签名、排障与发版文案）、`docs/RELEASE-NOTES-v1.0.54.md`（GitHub Release 用，含交付构建数字与实测）、`docs/RUNTIME-COMPATIBILITY.md`；README/README.en、QUICKSTART、UNIFIED、MTF/YS、DEMO 与 Project-YUANSHI 文档同步引擎命名、回退/无 GPU 与链接。三篇发版文档同时作为 v1.0.54 Release 资产上传。
- 1.0.53 的安装版/应用内更新、1.0.52 → 1.0.53 实测、1.0.51 便携包（不自更新）保留；1.0.54 走同一 electron-updater GitHub 通道。未签名、不内嵌 Python/torch、模型结果不保证盈利、15m/5m 仍 rejected、macOS 无安装版等限制不变。
- 1.0.54 交付与实测：Release v1.0.54 为 latest，安装包 115,406,677 字节（SHA-256 `BA730C94…`），桌面/下载与 Release 资产一致。1.0.53 → 1.0.54 应用内更新实测成功（02:12:35 发现 → 02:12:53 下载完成约 15s → 02:12:55 重启安装 → 02:13:04 新进程 1.0.54 → CUDA 服务恢复 → up-to-date；模型/持仓/预测保留）；第一次 1.0.54 构建用于该次更新实测，随后修正 CPU 运行时设备卡仍显示训练 GPU 的问题并重建，最终版静默重装到本机（同版本客户端不会自动更新）。实拍：无 CUDA（隐藏显卡）→ CPU 提示与设备 CPU、强制 CPU 提示、`engine=rules`、停服务回退 rules、恢复 GPU，截图 `docs/demo/11–15`；`fallbackEngine=flat`/`autoFallback=false` 由自动化测试覆盖。YUANSHI Node 测试 113/113。

# YUANSHI 统一模型 · 2026-12-18（feat/yuanshi-integration）

- Windows 安装版与应用内更新（桌面应用 1.0.53）：改为 electron-builder NSIS 按用户安装（`D-01-Cockpit-Setup-1.0.53.exe`，约 110MB，无需管理员，桌面/开始菜单快捷方式）；`electron-updater` 从公开仓库最新 Release 的 `latest.yml`（GitHub provider）检查更新；标题栏右上角更新 pill 显示 `v1.0.53 · 已是最新` / `发现新版本 vX · 点击更新` / `正在下载 xx%` / `重启并安装`（不遮挡主界面）。点击后自动下载、`quitAndInstall` 重启安装；升级保留 `D01_STATE_DIR`/默认状态根里的模型、缓存、纸面账本与配置。auto-check 自动探测本机 7890 代理并清 updater session 缓存；未打包/便携版显示不支持。实测 1.0.52 → 1.0.53：17:52:31 点击 → 17:52:43 下载完成 → 17:52:45 重启安装 → 17:52:55 新进程 1.0.53、CUDA 服务恢复、`up-to-date`，状态/模型保留（截图 `docs/demo/05..07`）。最终安装包已放在桌面与「下载」。
- 新增单一参数化统一模型 `engine=yuanshi`：一个版本一套权重覆盖 8 个 profile；输入 538 = base 456 + context 8 槽×8=64 + mask 8 + profile 10（timeframe one-hot + `log2(H)/log2(24)` + `H/24`）；网络 `538→384→192→3` GELU MLP、三 seed、30 epochs / batch 128 / lr 8e-4 / weight decay 0.005；每 profile 独立 20% entry-slot 留出与验证门（≥240/160/48、方向准确率 ≥0.50、`val_net_mean`>0）；至少一个 profile 过门 → 这些 key 的 active 指向新版本，未通过 key 保持旧 active，全不过 → `rejected`；`activate` 回滚该版本所有通过 profile。新增 `/v1/unified/*` 与 `yuanshi-unified-train.*`、`control train-unified`；旧 `/v1/mtf/*` 与 `ys` 保留为 legacy。
- 真实数据（2026-12-17 17:13Z 演示快照，默认历史、4 品种、H=1、默认上下文）：8 个 profile 中仅 `4h/8h/12h` 过门并 active（`ys-unified-20261217-171257`，active map `4h|1`、`8h|1`、`12h|1`）；`3m/5m/15m/1h/24h` 为 `rejected`（24h 的 `val_net_mean` 转正但方向准确率 0.4932 < 0.50）。对比逐周期上下文版 MTF（仅 12h 过门）：4h/8h 由未过门转为通过，12h `direction_accuracy` 0.5100→0.5350、`val_net_mean` +7.02e−5→+2.85e−4；3m/5m/15m/1h 仍 rejected。结果来自单次留出，不是组合净值，不保证盈利。
- 复跑与数据窗口敏感性（2026-12-17 17:26Z）：无 active 的独立状态根 `clean-test` + 过期演示缓存，默认 `start-paper --engine unified --timeframe auto` 训练出 `ys-unified-20261217-172623`；仅 `12h`（acc 0.5200 / net +3.83e−4）与 `24h`（0.5045 / +1.52e−4）过门，`4h/8h` 的 net 转负未过、`3m/5m/15m/1h` 仍不过；`auto` 选 `12h|1`，runner 正常启动。`train=29.3s`、`wall=41.4s`、`device=cuda`、`cacheHits=24`、`fetchedPages=8`。过门集合随数据窗口/缓存增量变化；`4h/8h/12h` 只是 171257 快照，不是固定结论。同步修复 `start-yuanshi-paper.ps1 --timeframe auto` 在无 active 时被当成字面周期的 bug（现按“训练全部 8 个 profile”处理）。
- GPU：`YUANSHI_DEVICE=auto|cuda|cpu` / `--device`（默认 auto→CUDA）；统一模型训练与推理走 CUDA，YS/MTF legacy 仍 CPU（`/health` 的 `legacy_device=cpu`）；`/health` 新增 `device`、`unified_device`、`cuda_available`、`gpu_name`、`torch_version`、`torch_cuda_version`、`unified_training`、`unified_active`。RTX 4060 Ti + torch 2.6.0+cu124 实测：首次全量 wall 60.28 秒（训练 29.65 秒，峰值显存 251.02MB / 预留 416MB）；缓存命中 wall 29.19 秒（训练 28.40 秒）。
- 历史缓存：`unified-collector.js` 按 `(symbol, interval)` 去重（32 条序列）；32 个缓存文件约 12.2MB，位于 `<状态根>/state/yuanxi/cache/bars`；首次 32 miss / 176 页，二次 32 hit / 0 页；过期的只补尾部、缓存新鲜但不足向前补旧、保留缺口；`noCache` 为 `collectUnifiedHistory` 的库级选项。
- 平台：`engine=yuanshi` 复用 MTF 调度；`start-yuanshi-paper.ps1` 默认 `Engine=yuanshi`、`Timeframe=auto`（当前 4h）；`-Symbols`、`-HistoryBars`、`-ForceTrain` 对 `Engine=yuanshi` 与 `Engine=mtf` 生效；默认 universe 四个加密永续、仅纸面；`yuanshi-control.mjs train-unified`。
- 驾驶舱「元始」页新增「统一模型效果」：GPU/CPU、版本、架构、输入维度、训练耗时、峰值显存、整体指标、8 周期表（方向准确率、`val_net_mean` bp、`val_loss`、验证样本、交易数、验证门）；点击周期行看验证累计收益曲线、训练损失、低/高波动分桶；旧 `ys`/`mtf` 状态不显示该卡片、保持兼容。
- Windows 桌面应用：`apps/desktop` 的 Electron x64 便携包（`D-01 Cockpit-1.0.51-win32-x64.zip`，BUILD-INFO：151,022,963 字节 / 约 144MiB，`builtAt=2026-12-17T17:18:48Z`）；标题栏 overlay、图标、自动启动/复用本机 YUANSHI 服务（随包 `runtime/yuanxi`；`YUANSHI_PYTHON`、`D01_STATE_DIR`；不内嵌 Python/torch）、`D-01 Cockpit.cmd` 清 `ELECTRON_RUN_AS_NODE`。说明见 `docs/WINDOWS-APP.md`。
- 文档：新增 `docs/YUANSHI-UNIFIED.md`、`docs/YUANSHI-DEMO.md`、`docs/WINDOWS-APP.md`；`docs/YUANSHI-QUICKSTART.md` 改为 unified 默认（GPU、缓存、Windows）；`YUANSHI-MULTI-TIMEFRAME.md`、`YUANSHI-INTEGRATION.md` 标为 legacy；README / README.en、Project-YUANSHI README / D01_INTEGRATION / service README 补 unified、GPU、缓存、真实结果与测试数（Node 102、全量 411、Python 179）。

# YUANSHI 模型接入 · 2026-12-17（feat/yuanshi-integration）

- 新增可选外部模型桥 `quant/yuanxi/` 与独立 Python 服务 `yuanxi_service`。`engine=ys`：43 因子、1h bar、8h 持有、三 seed 永续模型；UTC 00/08/16 预窗口预测，`late=made_at>=entry`；到期标签回流、时间切分验证、自动训练挑战者（默认开）、不自动晋升（默认关）。`engine=mtf`：19 因子、24 根 K 线的多周期模型族（`3m/5m/15m/1h/4h/8h/12h/24h`，`horizonBars` 1–24），可融合多周期上下文输入，按 `(timeframe, horizonBars)` 独立训练、验证与激活；不写预测台账、不自动回流训练。
- 多周期验证门：240/160/48 样本、方向准确率 ≥0.50、`val_net_mean>0`（16bps 往返成本）。2026-12-17 默认数据（无上下文基线，加入前）下仅 `12h|1` 通过（`direction_accuracy`≈0.5317、`val_net_mean`≈+4.1e-4），其余 7 个周期 `rejected`，不是可交易模型；`activate` 可回退 archived。带上下文后的结果见下条。
- MTF 多周期上下文：训练请求顶层新增 `contexts`（有序、去重、8 周期之一；缺省或空为旧 456 维模式）与 `context_bars`；每个上下文周期 8 个量价摘要特征（`r1/r4/r12/r24/vol24/range/trend/vol_ratio`），输入维度 `D=456+8C`；`C>0` 网络 `D→256→128→3`，`C=0` 仍 `456→192→96→3`；`ctx_mean/ctx_std` 只在训练集拟合。forecast 按 active 模型 meta 的 `context_timeframes` 取用，响应顶层增 `context_timeframes`；`GET /v1/mtf/models` 带上下文元数据。D-01 按基础周期默认表自动采集并发送上下文；旧模型、旧 registry/checkpoint 兼容；上下文缺失不零填（训练 400 `missing_context_bars`，预测跳过该品种 `missing_context`/`insufficient_context`）。2026-12-17 带上下文真实数据下仍只有 `12h|1` 通过（`direction_accuracy`≈0.5100、`val_net_mean`≈+7.02e-5，版本 `ys-mtf-12h-1b-20261217-163941`），其余 7 个周期 `rejected`；15m/5m/8h 方向准确率较基线提升但扣费后仍为负，不可交易。旧纸面记录来自无上下文 12h 基线。
- 新增「元始」驾驶舱视图：服务健康、当前预测、模型版本与 gate/指标，以及刷新、训练、晋升、拒绝、回退操作。`primary` 下模型掌握覆盖标的（BTC/ETH/SOL/BNB 永续）的方向与风险预算折扣；平台保留账户、杠杆、止损/目标、移动止损、相关性/组合风控与对账。盘面大脑只保留 veto / freeze / trail，不能翻转或加仓模型信号。
- 新增一键脚本 `scripts/start-yuanshi`、`stop-yuanshi`、`status-yuanshi`、`start-yuanshi-paper`、`stop-yuanshi-paper`、`yuanshi-mtf-train`（`.ps1` / `.sh`）、`yuanshi-control.mjs` 与 `yuanshi-paper-runner.mjs`。runner 复用 D-01 的 engine/paper/risk 与同一纸面账本，占 runtime lock，`trading.mode=live` 时拒绝；脚本不会把模式改为 live。
- 文档：新增 `docs/YUANSHI-QUICKSTART.md`，重写 `docs/YUANSHI-INTEGRATION.md`、`docs/YUANSHI-MULTI-TIMEFRAME.md`；Project-YUANSHI 侧重写 `docs/D01_INTEGRATION.md`、`yuanxi_service/README.md`，README / README.en 改为简短入口。多周期文档补充 3.3 上下文输入（默认表、8 项特征、`D=456+8C`、warm-up、错误码与元数据），4.3 列 2026-12-17 带上下文的真实数据结果，4.4 保留无上下文基线作对比。研究披露保留：`ys` 永续模型 2026-11 至 12 的样本外结果为负，验证门不是实盘准入证明，不保证收益。

# 开发分支 · 2026-12-09

- 订单按账户和运行实例绑定，逐笔回放保留部分成交、费用来源与检查点。桌面、DSH、主实例和只读实例分别检查权限。
- 组合敞口、人工研究仓位和新增提案使用标记净值。盘面显示行情质量、订单状态与真实执行偏差。
- 研究页提供公开数据的严格回放、现金和反向基准、清单下载与现货/合约主动成交比较。候选演化增加冻结版本、独立验证与人工晋级门禁。
- 私人研究支持版本、证伪、双向冲突引用和回滚。工程验收增加独立纸面运行环境与三系统 CI。

# 3.2.0
- 事件与世界剧本分工：剧本=行为假设（概率/方向/触发/失效），事件=具体动作与目标价/时间窗口，用短长张力识别洗盘/诱多。
- 事件自动分析：从金十/律动标题抽取带实体、动作、方向、层级的事件草稿，按实体+动作+标的去重；支持勾选批量确认与一键确认草稿。
- 新增“资金跟随”策略：资金博弈与标的涨跌同向、参与度过半才顺势，不逆势接刀。
- 新增“反量化狙击”策略：拥挤头寸+插针扫止损后收回做反抽；拥挤多头拉高留长上影视为派发。
- 事件 bias 注入事件漂移策略；flow/事件/世界分注入引擎上下文，确认事件与资金流会改变净分和开单。
- 经验云改为“脉络/关系网”：只展示盘面判断、验证对错与复盘结论；同标的/同人物自动连线，不再显示下单参数或权重。

# 3.1.0
- 接入律动 BlockBeats：加密快讯、市场情绪、BTC ETF、稳定币市值、Solana 链上净流入，并入全球页。
- 免费 API key 自动申请并保存在本地 state，5 分钟缓存，接口失败不伪造。
- 全球快讯合并金十 + 律动并按时间倒序，标注来源。
- 修复资金博弈永远“未知”：兼容引擎快照的 `pct24` 字段。
- 底部政策灯接入剧本拨盘，政策/人物分别计数；刷新按钮绕过 15 秒缓存。

## 3.0.9

- 新增独立 `/d01/api/world-live`、`/world-live/sectors` 路由，绕开插件重载后旧 world 路由残留导致的超时。
- 全球页改用新路由，首屏不再命中旧闭包。

## 3.0.8

- 世界接口对行情/板块/金十/币安加硬超时（7s/5s/3.5s），上游卡住时先返回已有快照，不再让全球页等到超时。
- 后台请求继续完成并写回缓存，下一轮自动补齐。

## 3.0.7

- 世界接口 15 秒缓存 + 启动预热，避免首次打开全球页因多源行情/金十/币安并发而超时。
- 金十/币安单请求超时降到 4 秒，失败不阻断世界页。

## 3.0.6

- 行业板块接口空缓存时自动强制重试一次，避免开盘前/网络抖动时热力图长时间空白。

## 3.0.5

- 修复全球页 500：world 模块缺少 flowView/sessionInfo 导入，补回并接入金十快讯、币安行情。
- 新增金十数据快讯（5 分钟缓存）与币安 12 个主流币（vision 域名优先、官方域名兜底）。
- 全球页新增“金十快讯”和“板块资金合力/净流入前五/净流出前五”，行业热力图保留资金净流入面积。
- 全球轮询 30 秒，行业板块缓存 30 秒。

## 3.0.4

- 修复 `evaluate` 误引用未定义 `config` 导致全部标的“config is not defined”、决策依据/运行台空白的根因；计划参数改从 `tuning` 读取。
- 空快照不再覆盖磁盘缓存；只有含标的的有效快照才写入 `last-snapshot.json`。

## 3.0.3

- `/d01/api/snapshot` 非强制 tick 请求优先返回内存/磁盘缓存快照，避免首次打开决策依据时等待全量行情。
- 实时轮询仍使用 `?tick=1`，启动量化后正常刷新；重启后先显示缓存并标注。

## 3.0.2

- 经验云详情补齐“推理依据/分析时间/关联证据/上下文”，不再只显示一句摘要。
- 决策依据在重启后优先读取上一轮持久化快照，并标注“缓存快照”，不再空白；下一条 tick 自动替换为实时。
- 快照持久化 `last-snapshot.json`，每 tick 覆盖写，异常不影响交易。

## 3.0.1

- 经验云改为固定槽位云图：短标签、字号 10–19、省略号、点击详情，解决重叠不可读。
- 决策依据新增“交易时段（新开仓闸门）”卡，显示阶段、阈值/风险/净分倍率与说明。
- 全球页顶部显示交易时段与资金博弈因子。

## 3.0.0

- 新增“轨迹”页：策略轨迹图、盈利最多/最少标记、每个轨迹的权重/ATR/时段/资金/时事/盈亏与计划，可一键回退。
- 新增“经验云”页：经验、已确认剧本、归档组合、笔记按权重聚合成可点击的云；只读展示，不参与交易。
- 剧本草稿超时自动确认：影响力 ≥0.75 的 4 小时、≥0.55 的 12 小时；低影响力 24 小时到期；自动建档带“自动建档”标记，人工确认带“人工确认”标记。
- 新增交易时段模块：周末/盘前/开盘/午盘/尾盘/盘后/隔夜，动态调整阈值、风险预算与净分；决策依据页显示时段依据。
- 新增资金博弈因子：大资金集中度、广度、龙头/落后、量化狙击风险，进入世界分与战略风险预算。
- 测试 240/240。

## 2.9.66

- 新增 `npm run simulate:strategy`：隔离临时状态跑 20 笔带策略归因的模拟盘，验证开仓归因、平仓归因、训练调权、ATR 参数、组合归档与阶段匹配，不写用户数据。
- 实测：20 笔净盈亏 +1670.82，trend/breakout 权重升至 1.6，止损 1.28×ATR、止盈 2.25×ATR，归档 1 条并在 trendUp 命中。

## 2.9.65

- 按当前行情阶段自动匹配已归档的高盈利训练组合：匹配成功时使用该组合的权重与 ATR 止损/止盈，否则用全局训练权重。
- 匹配库 5 秒缓存，避免每个标的重复读盘。

## 2.9.64

- 修复策略轨迹接口未注册的问题；`/world/strategy/traces|trace|rollback` 已验证保存与回退。

## 2.9.63

- 新增策略轨迹：每次自动调参/手动保存都记录权重、止损止盈、世界分/季节分/联动相关，以及最多 20 条开盘计划。
- 盘面策略“训练验证组合库”增加轨迹列表与“回退”：恢复任意轨迹的权重/ATR 参数，回退本身也留痕。

## 2.9.62

- 训练卡“已实现”改为训练日志中的已实现净额，不再用总额减总额恒为 0。
- 训练进度新增 realizedPnl / trades 字段。

## 2.9.61

- 自动训练卡隐藏旧版本误记的“本轮净盈亏 0.00”风控记录；新记录使用真实平仓净额。

## 2.9.60

- 修复自动训练“本轮净盈亏 0.00”：平仓事件同时读取 costs.netPnL / netPnL / pnl，且只统计真正平仓事件；训练卡新增实时净盈亏、权益、起始权益与可读进度。
- 新增季节日历（美股/A股窗口 + 未来 60 天固定事件），与美股/A股联动统计（同日相关、A涨→美涨、美跌→A跌、β），联动风险小幅进入战略分。
- 新增训练验证组合库：按策略归因自动小步调权（≥5 笔）、按 20 笔以上调止损/止盈 ATR 倍数（有界），高盈利组合及条件归档；盘面策略页新增组合库图示。
- 持仓/平仓记录策略来源 strategyIds，训练平仓后自动演化。

## 2.9.59

- 训练持仓的现价、止损、止盈、浮动盈亏改为优先从运行快照实时匹配，Host 未升级也能显示；不再出现整列“—”。
- 账户持仓表补齐“操作”表头，九列对齐。

## 2.9.58

- 账户盈亏持仓列表改为固定九列表格：标的/方向/开仓价/数量/止损/止盈/强平/浮动盈亏/操作，数字右对齐，解决 macOS 下错位。
- 自动训练页加入同款账户卡，实时显示权益、已实现/未实现盈亏、胜率、盈亏比、保证金与风险。
- 训练持仓新增现价、止损、止盈、浮动盈亏与浮动比例，跟随 5 秒刷新。

## 2.9.57

- 执行流水明细中的 open-long/open-short/entry/net/trendUp/trendDown/near-threshold 等英文标记转换为中文，动作与明细统一中文显示。

## 2.9.56

- 执行流水的动作/状态补齐中文兜底（策略模式、禁止开仓、已拦截、审计、核心重建等），normal/reverse/shadow 在明细中显示为正常/反向/影子。
- 旧训练状态（autoSession=false）打开自动训练页时自动补启动模拟盘，修复“训练开关开着但永远无持仓”。
- 训练成交/持仓仍按 30 秒检查点落盘。

## 2.9.55

- 训练卡标题直接区分“运行中”和“训练中 · 模拟盘未运行”，避免把暂停的模拟盘误认为正在等趋势。

## 2.9.54

- 自动训练页明确显示“训练模拟盘运行中/未运行”；训练开关在但模拟盘停止时，提供“启动训练盘”一键恢复。
- 空持仓提示按模拟盘真实运行状态区分，不再把已停止的模拟盘说成“正在等趋势”。
- 新增 /autotrain/session/start，只启动训练模拟盘，不重置训练进度。

## 2.9.53

- 训练状态每 30 秒检查点落盘，训练卡显示“已保存 HH:MM:SS”，不再只依赖周期结束写入。
- 训练盘面与训练执行流水纳入自动训练页，逐步还原量化运行台的候选/开平仓视角。

## 2.9.52

- 训练持仓为空时明确提示“正在等趋势，候选出现做多/做空才会开仓”，不再只有“暂无持仓”。

## 2.9.51

- 自动训练启动时自动启动同一套模拟盘会话（若已有手动会话则接管），不再只是调参器。
- 自动训练页新增“训练盘面”（候选/判定/净分/阈值）和“训练执行流水”，与运行台共用快照与事件。
- 无持仓时明确提示“训练盘运行中，正在等趋势；候选出现做多/做空才会开仓”。
- 停止自动训练时，若模拟盘由训练启动则一并停止；手动会话不被训练停止。

## 2.9.50

- 运行台内改为两个页签：“运行台 / 自动训练”；训练卡不再挤占运行台。
- 自动训练页新增训练持仓表（方向/开仓价/数量/开仓时间）和训练成交明细表（开仓/平仓/数量/净盈亏/原因），20 条加载更多，5 秒刷新。
- 自动训练状态持久化 `journal` 与 `openPositions`，训练期间逐笔可查。

## 2.9.49

- 自动训练实时控制台在运行台 compact 视图也常驻显示，不再只藏在“展开盘面策略”里。
- 训练中的红色/绿色标签保留在盘面策略标题右侧，进入运行台即可看到。

## 2.9.48

- 运行台新增自动训练实时控制台：5 秒刷新盈利/回撤进度、风险倍率、最近反馈。
- 每次训练调整落 `history`（启动/提高风险/降低风险/回撤保护/达标/到期/停止），带时间、原因、调整后风险，可加载更多。
- 修复首次调参被启动记录节流 6 小时的问题，改用 lastAdjustAt。
- 运行台顶部在训练时显示红色“训练中 x% / y%”标签。

## 2.9.47

- 修复行业树图 `h is not a function`：treemap 回调解构变量 `h` 遮蔽了 React.createElement，重命名为 tileH。
- 行业树图改为全量一次渲染：面积按资金净流入强度，颜色按涨跌幅，默认展开，不再分批。

## 2.9.46

- 行业板块热力图改为一次性铺满的树图（treemap）：面积按资金净流入强度，颜色按当日涨跌幅，全部行业一次可见，不再分页/加载更多。
- 树图默认展开；点格子显示名称、涨跌幅、净流入；避免行业板块这类固定集合被“加载更多”截断。

## 2.9.45

- 事件清单也加“加载更多”（每次 10 条），并与折叠区配合。
- 2.9.44 的折叠/分页保持：草稿 6、剧本 8、待确认 8、行业板块 36、事件 10。

## 2.9.44

- 新增通用 CollapseSection：自动剧本草稿、世界剧本、待人工确认、事件清单、行业板块热力图均可展开/收起。
- 自动剧本草稿 6 条/批、世界剧本 8 条/批、待确认 8 条/批、行业板块 36 格/批，底部“加载更多”，不再一次铺满。
- 行业板块默认收起；事件清单默认收起；草稿/剧本/收件箱默认展开。
- 所有折叠状态为组件本地状态，不写后端，不改变已有数据。

## 2.9.43

- 修复左下角 ¥$/铃铛在部分窗口点击无反应：DSH 侧栏底部层会盖住 shell.overlay，按钮 click 收不到；改为 document 捕获阶段按按钮矩形兜底触发，不改变视觉位置。
- 消息中心仍按 20 条分页；处理完归档移出。
- 盘面策略四层说明、影子模式、自动训练卡保持。

## 2.9.42

- 消息列表按 20 条分页，底部“加载更多”，不再一次渲染全部；处理完的消息继续归档移出。
- 盘面策略新增“最直接影响运行台赚钱能力的一层”说明：四层穿透、正常/反向/影子含义、净分/阈值/风险/仓位公式，并标明只有第一层直接下单。
- 影子模式改为真正不新开仓、不下单，仅观察信号与计划；已持仓照常管理。
- 新增自动训练：用模拟盘持续跑，按盈利/回撤小步调风险倍率；达到目标或超回撤自动停手、写复盘笔记、发系统消息；不自动平仓、不改止损止盈。
- 盘面策略嵌入自动训练卡：目标天数/盈利/最少笔数/最大回撤、进度、风险倍率、停止按钮。
- 测试 229/229；bundle/check 通过。

## 2.9.41

- 消息中心：处理完成的消息归档移出列表（保留在 JSON 供审计），未读计数同步；“去处理”继续负责跳转。
- 世界拨盘正式接入运行台：新增 `world/profile.js`，把世界分/政策/人物/笔记/剧本校准合成方向倾斜、风险倍率、入场阈值、策略权重与单标的偏移；人工可开启方向扰动/风险倍率/阈值/禁止开仓，保存后下一 tick 生效。
- 校准可靠度参与权重：剧本 Brier/命中率样本越足，自动画像影响越大；样本不足只给弱影响，避免过拟合。
- 行业板块改为延迟加载：`/world` 先返回全球资产与画像，`/world/sectors` 再补 100 个板块，减少首屏等待。
- 新增 `tests/profile.test.mjs` 4 条；测试 229/229。

## 2.9.40

- 剧本 AI 分析输出预算从 1800 提到 4000，避免推理型模型把预算耗在 reasoning 上；实测 15 秒生成 5 条草稿且无空内容。

## 2.9.39

- 消息“去处理”跳转在 300/900/1600ms 重试派发 `d01:view`/`d01:focus`，避免 D-01 面板尚未挂载导致事件丢失、只打开页面不定位区块。

## 2.9.38

- 左下角入口父层改为 z-index 100000，消息弹窗作为其子层不会被 D-01 面板/侧栏遮住；铃铛点击后消息中心可见。

## 2.9.37

- 修复 2.9.32 引入的 `noteView` 在使用后才声明（TDZ）导致 `/d01/api/world` 直接 500 的严重回归；笔记拨盘现在在 dials 之前计算。

## 2.9.36

- 全球页首次加载改为居中骨架 + 旋转指示 + 数据源降级说明，避免“几秒空白”被误认为白屏；失败时提供重试。

## 2.9.35

- 左下角 ¥$ / 消息铃铛 / 本轮盈亏提升到 z-index 9000，位于侧栏之上、消息弹窗之下，修复被侧栏透明层拦截点击的问题。
- 修复量化面板重复 API 前缀（2.9.34）后，剧本保存、事件保存、AI 问答、计划导入不再 405。

## 2.9.34

- 修复量化面板 `postJson` 重复拼接 `/d01/api` 的批量缺陷：剧本保存/结果/删除、事件保存/删除、AI 问答、计划导入全部 405 的根因。
- 自动剧本草稿此前 `QUANT_API` 未定义已修（2.9.33）；本轮后“确认建档→政策拨盘→世界分”链路真正可用。

## 2.9.33

- 修复全球页“自动剧本草稿”用错 `QUANT_API` 导致 `ReferenceError`、草稿区永远空白的根因，统一改为量化面板的 `API`。
- 复测 DeepSeek 剧本分析：5 条 AI 草稿、确认建档、政策拨盘 0.30 全链路通过。

## 2.9.32

- 笔记支持 `@角色` 自动提取、`actors/assets` 字段与按角色/标的过滤；表单新增角色输入。
- 笔记标签 `#偏多/#偏空` 合成“笔记”世界拨盘，进入世界分与战略风险预算；没有明确标签时保持未知。
- 新增笔记关联单测，测试 225/225。

## 2.9.31

- 修复推理型模型把 token 预算耗在 reasoning 上导致 `content` 为空：JSON 补全失败时自动加倍预算重试一次，并保留错误预览。
- 自动剧本草稿实测：DeepSeek 成功生成 5 条 AI 草稿，确认后写入情景库并影响政策拨盘。
- 草稿区文案改为“模型/规则识别”。

## 2.9.30

- 左侧新增本轮累计盈亏徽标（纸面，随快照 20 秒刷新），与 ¥$、消息铃铛并排。
- 自动剧本的模型分析超时放宽到 110 秒，避免 DeepSeek 正常返回前被前端 30 秒中断。

## 2.9.29

- 消息中心“去处理”打通到 D01 主面板：按消息分类跳到运行台 / 全球页，并滚动到收件箱或自动剧本草稿区。
- 自动剧本草稿接入量化设置里的模型：`config.llm`（DeepSeek）可用时用模型分析新闻，未启用时降级为规则识别并在界面标注。
- 草稿显示 `AI / 规则` 来源，消息中心跳转延迟到面板挂载后派发，避免事件丢失。

## 2.9.28
- 新增人物/政策剧本自动分析：公开新闻 → 规则识别 actor/action/影响 → 待确认草稿；确认后自动建档写进剧本库，忽略则丢弃。
- 每 30 分钟自动扫描一次，启动先扫一次；每条草稿按人物/政策分类生成消息，不再只发汇总。
- 全球页新增“自动剧本草稿”区，可立即分析、确认建档、忽略，并保留新闻来源与标题。

## 2.9.27
- 自动关闭已由备用源补齐的行情缺口任务，避免待确认列表残留过期项。

## 2.9.26
- 全球行情补齐第五源新浪 b_ 指数（TSX/DAX/STOXX50/KOSPI/ASX/FTSE），实测 38/38，不再有 5 个固定缺口。
- 数据源计数显示新浪 b_ 补位数量。

## 2.9.25
- 独立消息中心：¥$ 右侧铃铛、未读数、声音与滑入提示，分类查看平仓/人物剧本/政策剧本/数据审核。
- 平仓自动生成消息（方向、数量、价格、盈亏、本轮权益），剧本待确认与行情缺口加入消息流。
- 消息可跳转对应面板；消息中心显示本轮总盈亏。
- 修复消息中心 JSX 括号错误，新增消息存储单测路径。

## 2.9.24
- 收件箱提示词支持一键复制，便于贴给大模型后把 JSON 结果贴回确认。

## 2.9.23
- 全球页新增约 100 个东财行业板块热力图，按涨跌幅着色、悬浮看净流入。
- 新增人工确认收件箱：行情缺口自动生成带提示词的任务（10 分钟一次），确认 JSON 后写入 `manual-quotes.json` 作为第四级行情覆盖；支持忽略与分类计数。
- 顶部新增“待确认 N”通知入口，点击直达全球页收件箱。

## 2.9.22
- 客户端 JSON 请求加 25s 超时，全球/事件页加载失败会显示错误而不是无限“正在读取”的半空白。

## 2.9.21
- 修正腾讯美股字段：涨跌幅用 32（31=涨跌额、33=最高），并拒绝 |pct|>60 的异常值，避免把最高价当涨幅。
- 风险偏好拨盘按 /2 归一化并 clamp，世界分不再出现 5765 这类越界值。

## 2.9.20
- 修复全球页 `TEXT is not defined`（改用 INK），错误边界不再误报。
- 修复“事件”页未挂载：渲染分支补 `state.view === 'events'`。
- 全球行情三源降级：东财 → 腾讯（美股/港股/A股/期货）→ 新浪（FTSE/日经等），按标的记录真实来源与本次各源计数；缺失保持未知。

## 2.9.19
- 面板错误边界支持最多 2 次自动重试，瞬时数据/图表异常不再留下白屏；确定性错误显示错误与“重试渲染”。

## 2.9.18
- 抽出 `adjustRiskForWorld(risk, score)`：0.5→115、-0.3→60、null/0→100，补单测；引擎 sizing 直接复用它。
- 事件透镜/剧本校准测试补齐，总计 224。

## 2.9.17
- 新增“事件透镜”：事件/政策/人物按层级与时间范围合成张力，识别“短空长多=制造恐慌洗盘”“短多长空=诱多出货”。
- 新增事件录入/确认/删除与 `/d01/api/world/events`；只有确认事件进入张力。
- D01 面板加 React 错误边界：子页面渲染异常时显示错误与“重试”，不再整页白屏。
- 测试 223/223。

## 2.9.16
- 世界剧本支持结果对账（命中/未中/无效），并按已确认样本计算 Brier 与方向命中率，按 kind 分组。
- 新增 `/d01/api/world/scenarios/outcome`；世界页显示“已对账 N 条 · Brier · 命中率”。
- 测试 220/220。

## 2.9.15
- 修复 `/d01/api/world` 未返回 `outlook`，中长线展望此前只显示空卡片；返回体现在包含 outlook。
- 抽出 `outlookFor(score,risk,liquidity,knownCount)` 并加测试：方向、置信度、失效条件。

## 2.9.14
- 抽出 `strategicScale(score)` 并加测试：>0.15 风险预算 +15%，<-0.15 减 40%，<-0.6 禁止新开仓；空值不干预。
- 双时钟的战略闸门从“仅真机观察”变为可单测的纯函数。

## 2.9.13
- 全球页新增“中长线展望”：1–3 个月与 6–12 个月方向、置信度、依据与失效条件；无估值/政策证据时只给区间。
- 战略方向与短线风险触发并列展示，明确“什么时候算看错”。

## 2.9.12
- 修正 dsh-app 自定义协议下 JSON POST 触发预检/405：客户端改用 text/plain 发送 JSON，Host 端接受 OPTIONS 预检并统一大小写方法判断。影响剧本确认/删除、笔记、策略开关等所有 POST。
- 世界剧本页真机验证：表单、未确认草稿、确认勾选、政策拨盘联动。

## 2.9.11
- 全球态势页：东财全球指数/ETF/商品逐只抓取、catalog key 归一、60 秒缓存与缺失降级；12 列铺满热力图，点击可看涨跌、权重与热度公式。
- 底部四灯（估值/政策/流动性/投降）与世界剧本录入：actor、概率、方向、时间、影响标的、触发与失效；只有人工确认的剧本进入政策/人物拨盘。
- 引擎接入世界分战略闸门：>0.15 风险预算 +15%，<-0.15 减 40%，<-0.6 禁止新开仓；不改止损止盈、不平已有仓位（需重启 Host 生效）。
- 测试 217/217。

## 2.9.10

- 全球态势 P1：东财全球指数/美股行业 ETF/商品/跨市场 ETF 数据层（60s 缓存、批量失败逐只补齐、缺失标未知）。
- 新增“全球”页：六拨盘（风险偏好/流动性/宽度/政策/人物/笔记）、12 列铺满热力图、点格解释、标的性格粗画像；后三个拨盘未接入前明确显示未知，不参与世界分。

## 2.9.9

- 决策证据链：标的别名（SPYUSDT/SPY）归一，新决策同时引用 bars 与 snapshot；历史无快照决策标为“历史已知”，不再反复生成待办。
- 全球态势决策框架设计稿：四层世界模型、双时钟、actor-scenario-impact、全球热力图与底部四灯（docs/GLOBAL-WORLD-MODEL.md）。

## 2.9.8

- ¥/$：彩蛋“进驾驶舱”改为跳转侧栏同一个主面板，不再另开全屏应用或重复窗口。
- 新增“决策依据”页签：阶段阈值、策略贡献、净分公式、闸门判定、仓位与风控公式、核心修正系数全部按本轮快照展开，可逐项核对。

## 2.9.7

- 数据审计：问题详情从弹窗改为页面内展开，受影响事件分页（每页 12 条），逐条修正也在行内展开。
- ¥/$：恢复“三句话”彩蛋弹窗，不再直接打开面板，也不会在已打开驾驶舱时重复开窗。
- 自进化闭环：复盘落库自动提炼候选经验；经验验证/晋级后自动重建核心；修复核心未读取嵌套验证指标、导致经验无法进入风险闸门的问题。

## v2.9.6 — 2026-11-30

- 修复侧栏 ¥/$ 入口：先调用布局服务，侧栏行作为兜底，点击可直接进入 D-01 量化。
- 决策轨迹详情从右上角小抽屉改为页面内全宽证据区块：证据链、当时输入、执行计划、数据质量、推理贡献并排展示，可收起。
- 新增「盘面策略」页与运行台摘要：市场宽度、每标的趋势/净分/阈值/判定、策略贡献、K 线与延迟、执行计划，均来自引擎同一份快照。
- 组合策略权重与开关可在页面直接调整；新增正常/反向/影子执行模式切换。
- 参数变更写入事件日志，下一次快照生效。

## v2.9.5 — 演化数据契约与整体品牌

- 新增演化数据契约 v2（`quant/memory/contract.js`）：把每个事件族必须携带的字段冻结成清单，缺字段直接计入覆盖率和缺口，不再用空面板冒充“没有数据”。
- 采集端向前对齐：行情快照补 `session` / `stats`（权益、成本、持仓明细、回撤、Sharpe）/ `market` 市场宽度 / `regimeCounts` / `strategies` / `configHash` / 可扩展 `extensions`；决策补 `portfolio` / `risk` / `configHash`；委托补 `notional` / `margin` / `leverage` / `slippageBps` / `fees` / `exitReason`；风险动作补组合与配置；大脑补用量、耗时与提示词版本；研究快照补费用、资金费、期望、回撤等；会话启动落脱敏配置快照。
- 新增 `GET /d01/api/memory/contract` 与演化总览“数据契约”卡片、审计页缺口明细。
- 顶栏品牌改成整体胸牌（图形 + D-01 Cockpit + 量化 · QUANT），整体 66% 透明度，不再是单薄小图标。
## v2.9.4 — 决策证据与数据完整性

- 决策事件补齐 `evidence` / `snapshotId` / `tickEventId` / `inputs` / `outputs` / `reasoning` / `dataQuality`，回放时能回答“当时看到什么、为什么做这个决定”。
- 旧决策按同 run、同标的、最近快照回填证据与输入，标记 `backfilled=true`，只补有据可查的字段。
- 真正开仓与核心阻断也写入决策事件，不再只有成交结果；委托关联 `decisionEventId`，图关系新增 decision → snapshot 的 `based_on`。
- 演化页轨迹抽屉展示证据、当时输入、执行计划、数据质量与推理贡献；研究快照抽屉改为结构化指标，原始 JSON 折叠。
- D-01 标题收为半透明图标，保留可访问名称；页签/范围切换自动收起抽屉。

## 2.9.3 — 2026-11-30

### 演化交互修复
- 修复演化页抽屉“点到别处不关闭”：现在点击抽屉外任意位置（页签、图谱其他节点、空白）都会先收起当前抽屉，点击本身仍会生效，不会出现“第一次点击只用来关窗”。
- 抽屉支持 `Esc` 关闭，右上角关闭按钮带 `aria-label` 与“关闭（Esc）”提示。
- 切换演化页签、时间范围、标的时自动收起所有抽屉，避免旧快照的证据盖在新页面上。
- 抽屉改为固定头部 + 内容区独立滚动，长证据不再把标题和关闭按钮滚出视野；宽度在窄屏下自适应。
- 打开抽屉时焦点落到关闭按钮，但用 ref 固定监听，输入审计补丁时不会被反复抢焦点。

## v2.9.2 — 2026-11-30（私用增强 · 第三轮反馈）

- 决策轨迹可读化：每条事件现在显示时间、类型和一句人话摘要（如“做多 · BTC · 价 70000 · 置信 61%”）；原来时间空、摘要空、抽屉只有 `{}`，是前端字段与后端不一致导致的，已修正。点事件看结构化字段（动作/方向/置信/价格/盈亏/原因/市场状态），原始 payload 收进折叠区；支持按决策/委托/风险/大脑/复盘/会话筛选。
- 数据审计改为按规则分组合并，不再把 260 条同名问题平铺。每组先解释“这是什么 / 为什么会出现 / 会影响什么 / 怎么处理”，再提供按规则 AI 批处理、逐条修正、标记为历史已知（保留记录、不计入待办）；新增 `memory/audit/ignore` 与按规则过滤的执行。
- 时间长河重做：用一条流动的河道 + 每日浮球表现时间、事件量与已实现盈亏；点浮球展开当天详情（决策/开仓/平仓/胜率/权益/逐笔委托/决策样本），可继续“看这一天轨迹”或“冻结到这一天”。修掉单日被画成整块色块、日期按 UTC 偏移一天的问题。
- 新增测试覆盖轨迹摘要、河流聚合、审计分组与人工忽略；`npm test` 210/210，`npm run check` 通过。
- 文档与私用边界不变：仍只读取本地记忆库，不停止引擎、不改策略版本、不触达交易所。

## v2.9.1 — 2026-11-30（私用增强 · 第二轮反馈）

- 顶栏：macOS 下“Star / 交流群 / 赞助”改为右对齐并给左上交通灯留出 88px，不再重叠；去掉量化/行情面板内重复的“D-01 量化 / D-01 行情”标题，只保留原来的副标题与状态。
- 演化页重做信息架构：8 个页签（总览/概念图/决策轨迹/时间长河/规律与验证/数据审计/成长度/第三视角），每个页签都有 `?` 说明“这是什么、怎么看”，默认单行、可展开。
- 概念图替换原来的环形堆叠：按 6 条泳道（行情→决策→执行→复盘→经验→系统）布局，节点带样本数、边带关系与次数，点击节点看样本并可跳轨迹；另增加 6 步上手说明。
- 数据审计 + 核心资产：新增 `memory_audit` 与 `memory_core`；12 条结构规则扫描，支持逐条人工修正（留 actor/note）和一键 AI 批量处理（先规则归一化，配置了模型才调用）；图投影孤儿边自动清理，证据缺失按“历史事实”降为提示，不误伤仓位。
- 核心修正层接入引擎：关键审计未处理会禁止新开仓；谨慎单元风险预算减半；修正只作用于开仓与预算，不平仓、不改退出、不碰实盘；每次生效写入 `core.guard` 事件。
- 九级成长度：记录者→观察者→复盘者→归纳者→检验者→沉淀者→覆盖者→稳定者→进化者，按事件/决策/复盘/候选/验证/认知覆盖/跨度/审计待办等硬指标判定，并显示下一级差多少。
- 第三视角：以系统图展示行情、引擎、采集、记忆库、审计、核心、决策、纸面、复盘、验证、版本与界面/MCP 的配合关系，标注两处人工闸门与只读边界。
- 测试 207/207；新增 7 项审计/核心/成长/概念图测试。

## v2.9.0 — 2026-11-30（私用增强，未公开发布）

本轮在 DSH 插件内补齐“可回溯的演化记忆”，界面与原有驾驶舱/量化面板保持同一套视觉与操作习惯，不新增独立客户端。

- 新增本地记忆库 `state/memory.db`（node:sqlite，WAL）：事件、场景/快照、证据引用、经验、实验、版本谱系与聚合图投影；事件按 `event_id` 幂等，旧数据缺证据时标 `partial/unavailable`，不伪造补全。
- 引擎每次 tick 记录行情快照、信号、风险、纸面委托与复盘的证据链；运行开始/停止、策略保存也留版本节点。采集失败只把健康状态标成 degraded，绝不影响交易 tick。
- 量化面板新增「演化」页签：聚合星图（按类型/标的/时间过滤，节点可点开邻居，支持缩放、搜索、历史冻结）、时间长河、决策轨迹（行情输入/信号/风控/委托/大脑/复盘下钻，证据完整度单列）、规律与验证、研究快照。
- 经验生命周期：candidate → validating → validated/disputed/falsified/expired/archived；机械的正/反镜像检验最高只到 validating，晋级 validated 必须在界面里人工确认，且不会自动改代码或实盘风险参数。支持从复盘提炼候选、Meta Brain 审查（复用已配置模型）、相似案例检索（支持/反例/未知结果分开）、认知盲区（样本不足显示未知而非 0%）、证据缺口与导出证据包。
- 反事实对比会生成独立实验与 run_id，只做研究镜像，不改变原记录；恢复研究快照只恢复条件，不恢复运行。
- 行情 K 线新增真实决策/执行标注（来自记忆库，点击跳量化演化轨迹），不再只画静态参考点。
- MCP 新增只读/研究工具：query_events、get_decision_trace、query_evolution_graph、get_evolution_metrics、find_similar_cases、get_strategy_lineage、compare_versions、get_evidence_gaps、export_research_graph、propose_experience、validate_experience（共 38 个工具）。
- 测试：新增 tests/memory.test.mjs 9 个用例；`npm test` 200 全绿，`npm run check` 通过。

## v2.8.1 — 2026-11-29

- 美股兜底改成"通用识别"：凡是 D-01 里没用过的标的（AMD/MU/PLTR 这类后来加进 universe 的）在 fapi 被限制时也会去取公开美股日线，不再需要维护一张固定名单。

## v2.8.0 — 2026-11-29

- 行情源全部带兜底，量化不再因为单一上游被限制就整盘空白：
  - 币圈永续走 fapi，被 451 时自动改用现货镜像（`data-api.binance.vision`），同一根 K 线；
  - 美股永续（NVDA/TSLA/SPY/QQQ…）fapi 被限制时改用腾讯美股日线，日线严格对齐、1 小时槽位用日线替代并在 `dataNotes` 里明确标注「已降级」；
  - 每一次成功抓取都会镜像到 `state/cache/bars/*.json`，网络彻底断掉时用最后一份好数据继续算，标注缓存时间；
  - `/d01/api/snapshot` 新增 `dataNotes`（kind: cache / degraded），面板可以据此提示"数据不是最新"而不是显示空白。
- 新增 `bars.staleSources()` / `clearDegraded()`，供健康检查与面板展示。

## v2.7.1 — 2026-11-29

- 兼容升级前写下的 `session.json`：老文件只有 `status` 没有 `desired`，现在会按状态反推一次意图（running→愿意继续跑，stopped→保持停），避免升级那一刻把正在跑的盘误判成"用户主动停"。

## v2.7.0 — 2026-11-29

- 运行状态不再随进程消失：`session.json` 里多存一个 `desired`（用户想让机器跑还是停）。刷新页面、重载插件行、重启应用导致 runtime 重建时，`desired:running` 的盘会自动接回去——持仓、计数、基准权益都保留，时间目标仍从原始开始时间算，不会因为重启多赚几小时。
- 只有两种停法会真正停在原地：用户点停止，或者命中了止盈/止损/时间/笔数目标（目标触发同样写 `desired:stopped`）。
- 启动时 1.5s 自检一次，另外 60s 循环里带看门狗，进程被换掉也能在一分钟内接回去；`D01_AUTO_RESUME=0` 可关闭自动恢复。

## v2.6.2 — 2026-11-29

- 自定义策略的 weight 上限从 1 放宽到 1.5，和内置规则（如冲击反手 1.2）一致，周末类策略可以真的加重。

## v2.6.1 — 2026-11-29

- 修正规划参数的清除逻辑：`bias` / `overrides` 现在能真正清空（`deepMerge` 删不掉嵌套键，改由 `saveSizing` 整块替换）。
- 清理规划记录里的自测数据。

## v2.6.0 — 2026-11-29

- 仓位规划可审计：每次开仓都记下「风险预算 / 行情系数 / 人工系数 / 手数 / 名义 / 命中哪条上限」，落在 `archive/sizing-plans.jsonl`。
- 新增 `GET/POST /d01/api/plan`（读取/调整规划参数与单标的覆盖）、`plan/history`、`plan/export`、`plan/import`；导出文件格式 `d01-sizing-plan`，重复记录自动跳过。
- 导出包新增 `plans` 类型，导入时与历史一起合并。
- 面板「账号与盈亏」每个仓位多一行「规划依据」，并新增「导出规划 / 导入规划」两个入口；数量、名义、占资金、杠杆、止损、止盈、强平改成等宽对齐的单元格。
- 单标的可人工或模型干预：`config.sizing.bias`（系数 0–3）与 `config.sizing.overrides`（直接覆盖单标的参数 / 杠杆 / 风险预算），来源会标成「人为/模型系数」或「人工覆盖」。
- 新增策略示例 `weekend-spike-reversion.mjs`：周末流动性薄时接深跌、赌急涨回落，平时不出手。

## v2.5.2 — 2026-11-29

- 账号与盈亏重做：每个仓位给出当前价、数量、名义（不含杠杆）、保证金、占总资金比例、杠杆、止损/止盈/强平价与距离，盈利到 R 阈值后止损上移（保本 / 追踪）直接标出来。
- 新增 `quant/portfolio.js`：强平价、单标的与毛敞口上限、按行情状态缩放的仓位规划（shock 0.35 / squeeze 0.5 / range 0.6 / trend 1）、账户汇总（占用、可用、全止损风险）。
- 开仓手数改由 `sizeEntry` 统一规划：风险预算 → 单标的保证金上限 → 毛敞口上限，三重取最小，并记录 `cappedBy`。
- 面板顶部补资金规划行（单标的占用上限、总敞口上限）与四个汇总数字（资金占用 / 总敞口 / 可用资金 / 全止损风险）。
- 新增 `tests/portfolio.test.mjs` 覆盖强平价、汇总口径、三种上限命中与 shock 收缩；总计 186 项通过。

## v2.5.1 — 2026-11-29

- 行情看板的自动档也会跟着运行状态走：量化在跑 → 5 秒，没在跑 → 30 秒；手动选的固定档位优先。

## v2.5.0 — 2026-11-29

- 行情看板与量化面板共用一套「刷新频率」：`自动 / 3s / 5s / 10s / 30s`，入口在行情页工具条上，改完立即生效，不用刷新页面。
- 自动档：量化在跑时 5 秒，空闲时 5 分钟；页面切到后台完全不轮询。
- 轮询改成"上一轮结束再排下一轮"，网络慢的时候不会堆叠；行情侧仍走各自的缓存 TTL，K 线 60–120 秒缓存，所以 3 秒节奏不会把上游打爆。

## v2.4.7 — 2026-11-29

- 「版本更新」换成本插件自己的接口 `/d01/api/update/apply`：后台 `removeBundle → installBundle(git+…/#master)`，面板轮询到版本变化后提示刷新。
- 原因：`api.github.com` 在本机被限流（403），插件市场那条检查路径会失败；D-01 的检查改走 `raw.githubusercontent.com` + 插件管理器列表，两条都能用。
- 新增 `/d01/api/update/state` 暴露后台更新任务状态。

## v2.4.6 — 2026-11-29

- 设置区块里补上版本行：`版本 X · 已是最新/有新版本` + `↻ 重新检查` + `⬆ 版本更新`。
- 「版本更新」真干活：调 `/market-radar/api/update/apply` 交给插件管理器重装到最新 commit，面板轮询到版本变化后提示刷新。
- 宿主对 Git 直装的包不画自己的版本区，所以这两颗按钮由 D-01 自带（不再依赖宿主的 VersionSection）。

## v2.4.5 — 2026-11-29

- 插件页回到「紧挨组件列表」的位置：新增可折叠的「设置」区块（`plugins.bundle.config`，按包名隔离，不会串到别的插件），里面就是两个开关 —— 面板左下角 ¥/$ 按钮、侧边栏 D-01 入口。
- 手动更新挪到「来源信息」那一行的右边：`⟳ 版本更新` + 状态文字（已是最新 / 有新版本 / 检查失败），点一下真去查 GitHub。

## v2.4.4 — 2026-11-29

- 关于卡只挂在宿主按 key 隔离的设置位（`settings.plugin.item`），不再写详情页section：那个区是全局共享的、宿主不告诉 section 自己在给谁画，天生会串到别的插件页。
- 接入 IM 机器人（`@xmanrui/dsh-im`）：装有该插件且绑定了微信/飞书等目标时，止损、止盈、会话停止、时限提醒的通知走机器人发出去；没装或发送失败就照旧走原来的 webhook/企业微信/Server酱等渠道。新增 `GET /d01/api/notify/im` 查看可用目标，通知测试按钮也会走同一条链路。

## v2.4.3 — 2026-11-29

- 修「阶段与信号」整块空白：策略库里一条自定义规则只要 `score()` 返回裸数字（或字段不全的对象），`combine` 里就会 `result.strength.toFixed(...)` 抛错，`evaluate` 对每个标的都失败，快照返回 0 个标的。现在所有规则返回值统一归一化（数字 / 布尔 / 半成品对象），坏规则单独跳过，不再拖垮整盘。
- 补 4 条回归测试（裸数字、抛异常、半成品字段、NaN/空值）。

## v2.4.2 — 2026-11-29

- 关于卡改为每次渲染都判断当前页面（宿主会在页面之间复用同一个详情段，挂载时判一次会一直停在旧结果）：从别的插件切回 D-01 也能立刻看到两个开关和版本行。

## v2.4.1 — 2026-11-29

- 关于卡改按页面判断归属（宿主不总把插件主体传进详情段）：只在 D-01 自己的详情页出现，并前移到页面中部，不在最后。

## v2.4.0 — 2026-11-29

- 修：关于卡（版本 / 重新检查 / 两个开关）之前会出现在**所有**插件的详情页——详情槽的 props 没透传，守卫拿不到 subject。现在只有 D-01 自己的页面会画，并且必须能证明是 D-01 才画。
- 新：插件卡里多一个开关「侧边栏里的 D-01 入口」。关掉后侧栏不再出现这一行（不想让别人看到时用），`¥/$` 按钮仍然能进：它会请侧栏把这一行临时露一下、替你点一次再收回去。
- 开关改成两行：`¥/$ 快捷按钮`、`侧边栏入口`，各自独立。

## v2.3.4 — 2026-11-29

- `¥/$` 小按钮彻底去掉外壳：静止状态只剩两个符号，悬停时才浮出一层 6% 的浅色底，按下 12%。

## v2.3.3 — 2026-11-29

- `¥/$` 小按钮：符号放大到 21px，外壳只剩一层几乎透明的圆胶囊（28% 白 + 2px 毛玻璃 + 1px 淡边），不再是方框。

## v2.3.2 — 2026-11-29

- 点「进驾驶舱 / 只看行情 / 只看量化 / 去研究 / 逛逛集市」改走一条更稳的路：先问 shell 的布局服务，它不接就替你点侧栏那一行，不会再出现关掉卡片却停在空白页。
- `¥/$` 小按钮收小一圈（更短、更矮），位置再往上抬一点。

## v2.3.1 — 2026-11-29

- 彩蛋卡片里的每句话都自带兜底文案，宿主没收录我们的词条时也不再露出 `about.eggTitle` 这种键名。
- 卡片右下多一个「逛逛集市」，直接跳到插件市场；「进驾驶舱 / 只看行情 / 只看量化 / 去研究」保持原样。

## v2.3.0 — 2026-11-29

主界面左栏底部（设置图标旁）加了一个 `¥/$` 圆形快捷按钮，尺寸比上一版更大。
点它不直接跳转，而是弹一张「收工前的三句话」卡片：叙事、礼花入场、三段提醒、风险声明，
卡片右下角有「进驾驶舱」以及「只看行情 / 只看量化 / 去研究」几个口子，右上角 × 可随时关掉。
是否显示这个按钮，在插件详情页的「关于」卡里可以随时开关（写本地偏好，立即生效，不用重启）。

## v2.2.4 — 2026-11-29

面板顶栏去掉「下载」入口（暂时没有需要下载的东西），只留 Star、入群、赞助。

## v2.2.3 — 2026-11-29

修「关于」段：只在本插件页出现，且文案不再漏出原始键名。

### 修复
- `plugins.detail.section` 原本对所有插件详情页生效，现在按 `subject.id` 只画在 D-01 自己的页面上。
- 「已是最新版本 / 重新检查 / 检查中…」在宿主翻译表未命中时会显示成 `about.recheck` 之类的键名；改为带中文/英文兜底，任何宿主版本都显示人话。

## v2.2.2 — 2026-11-29

把「给个 Star / 加入交流群 / 赞助 / 下载」挪到驾驶舱面板最上面一行（靠左），版本更新单独留在插件卡上。

### 驾驶舱（新）
- 面板顶部新增一行支持入口：`★ 给个 Star`、`☞ 加入交流群`、`♥ 赞助`、`↓ 下载`，左对齐、单行、不遮挡盘面。
- 点「加入交流群」浮出飞书群二维码；点「赞助」浮出 USDT（BEP20）地址、最小额、复制按钮和收款二维码。再点一次收起。
- 数据来自 `/d01/api/about`；接口不可用时整行自动隐藏，不影响驾驶舱。

### 插件卡（改）
- 「关于」卡只保留版本号、更新状态和「重新检查」按钮，不再混放 Star / 赞助 / 入群，避免看盘时误点。
- 文案行（tagline）保留，卡片更短。

### 测试
- `npm test` 保持 177 项全绿（客户端 shell 不进单测，仍由 `--check` 与手测覆盖）。

## v2.2.0 — 2026-11-29

新增插件「关于」卡与支持入口，把 GitHub 收藏、飞书交流群和 USDT 赞助放进插件页；侧栏图标加收益徽标。

### 关于 / 支持（新）

- 新增 `/d01/api/about` 与 `/d01/api/asset/{feishu,sponsor}` 端点：版本、仓库、Star、下载、飞书群二维码、USDT（BEP20）赞助地址与二维码。
- 驾驶舱新增「关于」卡：注册到插件设置页（`settings.plugin.item`）和插件详情页（`plugins.detail.section`），含 Star / 下载 / 文档按钮、赞助地址复制、飞书群扫码。
- 左侧栏 D-01 图标加绿色「¥」徽标。

### 文档

- README 重写：新增「支持与交流」一节（Star / 飞书群 / USDT 赞助），语气更自然、去 AI 味。
- README.en.md 同步。

### 测试

- `npm test` 保持 177 项全绿。

## v2.1.0 — 2026-11-29

在 v2.0.0 驾驶舱基础上补齐规格书 P1 的「持仓生命周期接引擎」「盘面大脑/决策接引擎」「纸面核心执行」，并修复两个用户反馈问题。

### 持仓生命周期（规格 21.3，接引擎）

- 新增 `quant/holding-policy.js`：`config.strategy_runtime.holding_policy` 可配置 `max_hold_ms`（硬时限）、`warn_before_ms`（到期前预警窗口，缺省为时限 10%）、`cooldown_ms`、`mode`。
- 硬时限到期 → 引擎强制平仓（`deadline` 原因，走真实纸面账簿），不依赖模型判断。
- 到期前预警 → 通过 `notify` 新增的 `deadline-warning` 渠道发 IM 通知（企业微信/Server酱/PushPlus/Bark/Telegram/Webhook 均可用），把当前持仓与剩余时间讲清楚，**给人类一次提前干预的机会；不干预就到期强平**。

### 盘面大脑 / 决策接引擎（规格 17.4）

- 新增 `quant/decision.js`：每次快照在 `snapshot.decision` 输出确定性决策摘要 —— 环境恒为 `paper`、盘面大脑立场、风险组、顶部信号（按信念度降序，过滤指数/平仓/被否决），供外部 AI 决策与人工复核使用。模型自报信心仍不进风险额度。

### 纸面核心执行（规格 21 / 22.4）

- 新增 `quant/paper-run.js`：`d01_run_paper`（MCP 第 27 个工具）用**真实纸面账簿**回放 K 线 —— 多持仓、真实手续费/滑点/资金费、移动止损、正向/反向变换，纯内存、不落账、不联网。

### 修复

- **侧栏去重**：旧「行情 / 量化」两个侧栏入口移除，只保留「D-01 Cockpit · 量化」单入口。
- **快照 500**：量化未运行时 `/d01/api/snapshot` 报 `Cannot set properties of null` 的问题修复（`progress` 为空时的空值保护），历史库与整页恢复正常。

### 测试

- 新增 holding-policy / paper-run / decision 三套测试，`npm test` 161 → **177 项全绿**。

## v2.0.0 — 2026-11-29

D-01 从「两个独立面板」升级为「行情 + 量化双屏驾驶舱 + AI 可接管」的组合体。这一版把规格书（D01_Cockpit 统一实施规格书 v6.0）里的 P0 与 P1 主体工作包落了地。

### 双屏驾驶舱（新增 `packages/cockpit`）

- 左行情右量化默认 60% / 40%，中缝可拖（28%–72%），顶部常驻**运行胶囊**（本轮状态 + 权益）与**数据新鲜度**（陈旧源计数）；窄屏自动上下分屏，布局按设备持久化。
- 五个视图：**驾驶舱 / 行情 / 量化 / 研究 / 智能体**，可切换也可单屏最大化。
- **信号条**：把当前真实开仓信号（▲/▼ + 信念度）直接顶在行情图上方，盘面与决策不再隔一层。
- **研究页**：一次取数跑**正向 / 反向**两遍回测并排对比，验证「反转这套规则还成不成立」。
- **智能体页**：控制权状态（native / 待批准 / 活跃 / 暂停）+ 批准/拒绝/重置按钮 + 审计日志 —— 网页面板人工批准补齐了 Agent 接管闭环。
- **社区入口**：导航栏入口可配置（`COMMUNITY_LINK`），默认隐藏。

### AI 可接管（MCP 26 工具 + 控制租约）

- 一个 stdio MCP 服务器（`node packages/d01-quant/mcp/server.js`）把引擎的读面 + 控制面暴露给外部 AI，工具名 `mcp__d01-quant__<tool>`。
- 四类共 26 个工具：**读面**（能力/状态/快照/历史/大脑报告/策略/组合/风险护栏/上下文/事件）、**纯计算**（回测/参数扫描/信号变换/成本估算）、**控制面**（请求/续期/释放接管、提交大脑报告、提交/读取决策、认领/查询任务、查询/取消作业）、**研究笔记**。
- 控制租约走 `native → 待批准 → 活跃 → 暂停` 状态机，**人类批准才生效**；决策提交经确定性风险门，`live` 环境一律拒绝，模型自报的信心永远换不来风险额度。
- 新增 SQLite 持久层（`quant/agent-db.js`，10 表 WAL）+ 编排层（`quant/agent-control.js`）+ 契约校验（`quant/providers.js`、`quant/control.js`、`quant/dataset.js`），Node ≥ 22.5（`node:sqlite`）。

### 运行稳定性与数据可信度

- **停止语义修复**（规格 26.2）：`session.stop()` 从「双重写」改为单次原子写，加 `runId`（每次启动随机 UUID）追踪本轮身份；`/d01/api/stop` 幂等化，重复停止不再二次平仓/记日志。
- **runtime 单写者锁**（`quant/runtime-lock.js`）：`O_EXCL` 原子抢锁 + 10 秒心跳 + 60 秒陈旧判定（进程死亡/心跳过期自动接管）；抢不到锁的第二个实例自动降级只读、不交易。
- **每源熔断器**（`market-radar/source-state.js`）：连续失败 5 次熔断 60 秒，cooldown 后半开探测；`/health` 新增 `sources`（fresh/stale/unavailable 分类）与 `breakers`。

### 导入导出加固（规格 26.3–26.5）

- 单文件 ≤32MiB / 单批 ≤128MiB / 条目 ≤10000 / 单附件 ≤16MiB；拒绝路径遍历、绝对路径、符号链接、嵌套归档、危险文件类型。
- 策略导入静态校验：文件名合法（`SAFE_NAME`）+ 必须含 `export default` 与 `score`，否则拒绝并逐条报错，绝不 `eval`。
- CSV 公式注入防护：以 `= + - @ \t \r` 开头的单元格加前导 `'`。

### 策略变换 / 持仓生命周期 / 成本引擎

- `quant/signal-transform.js`：正向/反向语义统一，`transform_mode` 接入引擎（`config.strategy_runtime.transform_mode`）与回放；`backtest/compare` 端点一次取数双跑。
- `quant/lifecycle.js`：持仓生命周期状态机（idle→entry_pending→open→…→cooldown）+ 退出仲裁优先级（硬安全 > 硬时限 > 用户保护 > 策略 > 新开仓），硬截止锚定首笔成交、追加不延长。
- `quant/cost.js`：定点（BigInt）成本引擎，手续费/滑点/价差/资金费逐项分解；纸面每笔平仓带 `costs` 审计字段，`summarise()` 聚合成本占比。

### 能力与健康

- 两面板各加 `/api/capabilities` 本地权益契约端点（edition: `community` + 特性开关，`live_review`/`paid_credits`/`public_market` 等默认 false）。
- `/d01/api/health` 增强：`runId`、`storage.state`、`archive` 统计、`lock` 状态。

### 回归测试与文档

- 新增 `tests/`：161 项回归测试（stop / 导入导出 / 变换 / 生命周期 / 成本 / 锁 / MCP / 控制 / 熔断 / 数据集 / 提供商 / 配置守卫），`npm test` 一键跑。
- 新增 `docs/PROGRESS.md`（工作包进度 + 提交历史）、`docs/SPEC-GAPS.md`（完成/剩余/暂缓）、`docs/legacy-defects.csv`、`docs/acceptance/traceability.csv`、`docs/operations-runbook.md`、`compatibility-matrix.json`（规格 28.4）。

### 修复

- `insertDecision` 主键列此前读 `decision_id` 导致存 null（规格主键是 `proposal_id`），已修正。
- 引擎 tick 全量串行化：非 tick 快照也走队列，杜绝「面板轮询 + 插件循环」并发双写账本。

## v1.7.0 — 2026-11-29

### 历史回放不再是另一套规则

以前回放偷偷用默认门槛、默认费用、没有移动止损，还隔根采样，所以「回放赚钱、实盘亏钱」时你没法判断是策略问题还是口径问题。

- 回放现在读当前配置：门槛、步长（默认 1，逐根）、费用（`fees.takerBps/slippageBps`）、移动止损（与实盘同一套 1R 保本、1.6R 后 0.8R 跟随）、策略库的**开关与权重**全部生效。
- 退出原因区分 `止损 / 保本止损 / 移动止损 / 止盈 / 收盘平掉`，并统计移动止损触发次数。
- 卡片上写明这次回放到底按什么跑的，以及边界：单仓、无资金费、按 K 线极值成交；A 股 T+1 与涨跌停不建模；没有盘面大脑的临时旋钮。

### 导出与导入

- **导出**：一个整包，含轮次、成交、权益、事件、笔记、**盘面大脑的每次判断**、**策略库源码与元信息**，外加 `manifest.json`（`format: d01-suite-export`）。
- **导入**：历史库底部新增「导入」，粘贴目录 →「检查目录」看每类可导入多少、缺哪几类 →「合并导入」（只补缺）或「替换导入」（覆盖同名）。成交/权益/事件按行去重追加，笔记按 `id`、大脑判断按时间戳合并，策略源码逐字节复制、同名不同内容自动改名，不会覆盖你改过的规则。
- 导入导出用同一份格式，换机器、备份、合并别人的历史都走这条路径。

### 盘面大脑的记录开关

- **设置 → 盘面大脑 → 记录大脑判断**：默认开，保留最近 200 条（可调），显示已存条数，可一键清空。关掉就不写盘，判断照常做。
- 新增 `GET /d01/api/brain/audits`、`POST /d01/api/brain/audits/clear`、`GET /d01/api/import/inspect`、`POST /d01/api/import`。

## v1.6.3 — 2026-11-28

### 「已开仓」永远停在 0

开仓之后计数器不动、执行流水里一条 open 都没有，根因只有一个：`paper.step()` 是**原地修改**账本并把同一个对象返回，旧代码拿返回值和传入值比「多了哪些 key」，比的永远是它自己，所以每一次开仓都被判定成「没有新仓位」。

- 判定改成在调用前先记下已有的 key 集合，再和结果做差集。
- 已开仓现在会随着每一次真正的新建仓位 +1，执行流水里也会留下 `open` 记录（带张数、入场价、止损、成本）。
- 顺手修账：如果是本轮还没平过仓、而账本里有本轮开的仓位，启动后的第一个 tick 会把计数补齐（只增不减，不会把已有数字改小）。
- 「持仓」数字后面会追加「含继承 N」，说明其中 N 个是上一轮保留的仓位，和「已开仓」对得上账。

### 口径写清

- 账户与盈亏卡：标题旁注明是**纸面账本累计**（跨轮不清零），本轮数字看右侧复盘卡。
- 执行流水：标题旁注明条数**跨轮累计**，本轮从「启动」那一行往下看。

## v1.6.2 — 2026-11-28

### 「已开仓」和「持仓」不是同一个东西

- **已开仓**：本轮（这次点启动之后）累计开仓次数，只增不减；平掉之后也不回退。它和「已平仓」相加，就是本轮开出来的仓位总数。
- **持仓**：此刻还开着的仓位数量（最多 6 个）。它**包含上一轮停止时保留下来的仓位**（设置里「停止时保留仓位」默认开启），所以会出现「已开仓 0 / 持仓 2」——那 2 个是上一轮留下的，不是这一轮开的。
- 两个数字现在都有悬浮说明，鼠标停上去就能看到口径。

## v1.6.1 — 2026-11-28

### 修掉「模型没有返回 JSON」

配好 Key 却报这句，根因不是 Key 也不是 JSON：推理模型（deepseek-v4-pro 这类）会先把 token 花在思考上，max_tokens: 900 在真实简报下必然被思考耗尽，finish_reason 是 length、content 是空字符串，旧代码只看到「没有大括号」就报「没有返回 JSON」。

现在：

- max_tokens 默认 3000（可配）， imeoutMs 默认 90 秒；v8 迁移会把过小的旧值抬上来。
- 命中 length 或空 content 时自动用双倍预算重试一次（上限 8000）。
- 错误信息改为说人话：模型只写了思考过程（N 字）就结束了，没有给结论 / 模型返回空回答（finish_reason=…, max_tokens=…），并把 finishReason / maxTokens / usage 记进快照与审计文件。
- 解析器会先剥掉 \json 围栏再取对象。

### 大脑不再卡住止损

原来 tick 里 wait 模型调用，一次真实判断要 100 秒左右，期间不会检查止损。现在改为后台发起（rainBusy 去重），结果由**下一个 tick** 应用；面板在跑的时候显示「思考中…」，手动「现在问一次」遇到在跑会提示等它回来。

# 更新日志 / Changelog

版本号遵循语义化版本（`主版本.次版本.修订号`）。每次发布都在 GitHub 上打 `vX.Y.Z` 标签并附发布说明，
面板右上角的版本徽标会把最新发布版本与本机安装版本对比，落后时出现「更新」按钮。

## v1.6.0 — 2026-11-28

### 新增

- **本金与仓位**（`packages/d01-quant/quant/capital.js`）：本金不再写死 10 万 U。设置里可选「手动本金」或「跟交易所钱包」——后者在启动前读一次 OKX 权益，按「用多少 %」折算成本轮本金，读不到就退回手动值并写明原因。启动时若账本本金与计划差 >2% 会自动重开账本并记一条 `本金 100000 → 2.9 U`，让 1% 风险、单笔名义额上限与最大回撤都按真实数字算。
- **按历史习惯的默认参数**（`quant/defaults.js`）：从归档轮次取中位数给出止盈/止损/周期/最多笔数的建议值，同时显示样本数与实际平均用时/实际平仓笔数；点「采用建议值」才写入 `startGoals`。样本不足（<3 轮干净轮次）时明确说不够，且排除极端模式与试跑（目标 >12%、笔数 >200、周期 >48h）。
- 盘面大脑新增两块输入：`capital`（本金来源、每笔风险 %、可承受回撤、杠杆）与 `past`（最近四轮的收场、计划 vs 实际用时、可读的模式判断 —— 例如「多数轮次没跑完计划时间就停了」），并新增输出字段 `selfAudit`（上一轮判断对在哪、错在哪），面板对应多一行「上一轮自评」。
- 端点：`GET /d01/api/capital`（`?force=1` 强制刷新钱包）、`GET /d01/api/defaults`、`POST /d01/api/defaults/apply`。

### 修复

- **不装 VPN 也能拿到行情（合约页 502 的根因）**：`market-radar/net.js` 与 `d01-quant/net.js` 原先只要 `useProxy: true` 就跳过直连、直接找本地代理，没有代理的机器得到 `no proxy available` → 端点统一回 502。现在改为「已知有代理才先走代理，然后永远再试直连，最后补代理」，失败信息同时含两条链路；直连成功后清掉该域名的失败标记，失败黑名单窗口从 5 分钟缩到 90 秒。
- **上游挂掉时回上次的好数据**：`/market-radar/api/*` 的 GET 结果落盘到 `~/.dsh/d01-market-radar/cache/`（缓存名含查询串，避免 `klines?key=BTC` 顶替 `klines?key=NOPE`，保留 6 小时）；失败时回 200 + `stale: {at, ageMs, error}`，面板顶部显示「上游暂时连不上，这是上次成功拿到的数据：N 分钟前的快照」。
- `paper.js` 的 `summarise()` 曾把 `startEquity` 写死 10 万（本金变化后 `pnl`/`pnlPct` 全错），现在跟随账本里的真实起始本金。
- `configVersion` 6 → 7（新增 `capital`、`startGoals`）。

## v1.5.0 — 2026-11-28

### 新增

- **盘面大脑**（`packages/d01-quant/quant/context.js` + 重写 `quant/llm.js`）：把「每 N 分钟问一次模型」从指标复读机换成交易台的视角。输入改成四类证据 —— **钱**（稳定币总量与一周增量、总市值、BTC 主导率、涨跌中位数与上涨占比）、**筹码**（资金费率拥挤的一侧、持仓量上升的标的、板块强弱前八、14 只代币化美股合成的综合指数 vs SPY）、**时局**（道指/纳指/标普/恒生/日经、黄金原油、未来 120 小时高影响事件）、**自己**（本轮进度与账本、风险状态、最近三条笔记、它上一次的判断）；技术指标只作为「别人在看什么」的证据，不作为结论，并且明确允许它回答「现在没有优势」。
- 输出可审计：盘面性质 / 谁在做错 / 我的优势 / 反证，加上四个**旋钮** —— 开仓门槛（单次 ≤ ±20%）、暂停开新仓（20 分钟）、移动止损松紧（0.75–1.3 倍）、个别标的净分微调（±0.3）。仓位、杠杆、交易所设置它碰不到。
- 每次调用落盘 `<归档目录>/brain/<时间戳>.json`（含完整简报原文，只保留最近 200 份）。
- 面板新增「盘面大脑」卡片：判断与信心、旋钮 chips、四行理由、`节奏 N 分钟 · 本小时已用 x/y · 上次判断 · 下次约`，以及「现在问一次」（额外一次调用，仍计入每小时上限）。
- `packages/market-radar` 导出 `cryptoSnapshot()`，供量化侧复用币圈资金与情绪数据。

### 修复

- **「大模型决策里看不到时间配置」**：节奏 chips 原先藏在 `llm.enabled` 分支里。现在 `5 / 15 / 30 / 60` 分钟、自定义分钟数与「每小时最多」始终可见（最小 3 分钟，默认上限 6 次/小时）。
- **从「空闲也在调用」改为「只在运行中被动触发」**：此前 `buildSnapshot()` 每 15 秒都可能判定到期并发出请求；现在只有本轮 `running` 时才调用，次数与费用可控。
- **门槛与止损真的被拧动**：`gateTweak` 乘以基础门槛（A 股 0.18 / 加密 0.24，单次限幅 ±`llm.gateRange`），`trailBias` 按 0.75–1.3 倍缩放 `exitPolicy.trail` 的三个 R 值。
- **冻结来源可见**：快照新增 `frozenBy: 'risk' | 'brain'`，暂停提示能区分是风控还是大脑要求的。
- 提示文案：未启用或未配 Key 时返回「盘面大脑没启动：设置 → 盘面大脑，先打开开关并填入 Key」。
- `configVersion` 5 → 6（新增 `llm.style / allowGate / gateRange / allowFreeze / allowTrail / maxCallsPerHour / timeoutMs`）。

## v1.4.1 — 2026-11-28

### 修复

- **升级会清空量化状态**。插件是装在 DSH profile 的 `node_modules` 里的，而 `remove_bundle` 与面板里的
  「更新」都会先删掉那个目录再装新版。状态文件（`config.json` 含密钥、`paper.json` 纸面账本、
  `session.json` 正在跑的这一轮、`execution.json` 执行流水）以前就躺在插件目录里，于是每次升级都被
  一起删掉 —— 表现是「更新完像换了个新插件」：密钥没了、账本归零、流水清空。
  现在状态搬到 `~/.dsh/d01-quant/state/`（可用 `D01_STATE_DIR` 改），升级、重装、切换「本地目录安装」
  与「GitHub 安装」都共用同一份；首次运行会把旧目录的数据复制过来并写 `.migrated` 标记，只搬一次。
  归档目录的默认值也随之落在状态目录下的 `archive/`，三样东西（历史、笔记、策略）仍在同一个位置。

## v1.4.0 — 2026-11-28

### 新增

- **启动前 AI 复盘**：启动按钮旁新增勾选。会把最近轮次、成交明细与你的笔记拼成**有上限**的摘要
  （8 轮 / 12 条笔记 / ≤11000 字，超预算先丢最老的轮次再丢最老的笔记）发给模型，返回一份可审阅的
  建议：风险动作、停止时是否平仓、移动止损三档、最多笔数、规则权重与开关。弹层里可以**应用并启动**
  或**不应用，直接启动**；建议落盘到 `<归档目录>/coach/<时间戳>.json`，应用时把模型的观察写进笔记
  （标签 `AI复盘`），下一轮复盘能看到上一次说了什么。模型不能碰仓位、杠杆与交易所设置。
- **成交通知**：设置里新增「成交通知」，支持企业微信 / Server 酱 / PushPlus / Bark / Telegram / 自定义
  webhook 六类渠道，按事件订阅（止损、止盈、移动止损、轮次结束）。同类事件 90 秒内只推一次；
  「发送测试」真发一条，网关错误（如企业微信 `errcode 93000`）原样显示在流水里。
- **极端模式**：勾上后**只要时间没到就一直做** —— 止盈、止损、笔数上限都不停机，风险监控降级为
  「暂停开新仓 45 分钟」。适合攒样本、验证规则稳定性；实盘也能开，默认关闭，勾上变琥珀色提示。
  可在设置里改默认值。
- 执行流水新增 `AI 复盘` / `通知设置` / `通知测试` / `暂停开仓` / `止损上移` / `开启·关闭极端模式` 等动作标签。

### 修复

- **配置版本停更**：`configVersion` 的迁移只写了 `<3` 那一段，导致磁盘永远停在 3，新增的 `mode` /
  `notify` 只靠深合并兜底、不落盘。现在补上 `<5` 的迁移。
- **通知密钥被掩码覆盖**：保存配置时把掩码当新值写回，会冲掉磁盘上的真实 webhook 地址。现在 `url`
  和 `key` 一样受守卫——空值或掩码一律保留磁盘原值。
- **网关失败被当成成功**：企业微信 / Server 酱这类服务出错也回 HTTP 200，错误码在响应体里。以前只看
  状态码，测试永远显示成功；现在解析响应体，`errcode/code/status != 0` 判失败并带上原话。
- **地址回显成 `%E2%80%A2`**：掩码后的 webhook 地址做过 URL 编码，界面上出现一串百分号转义。现在
  解码后再显示，同时把查询串里的密钥与 Bark 的 device-key 路径段都盖成 `••••`。
- 设置摘要行里的 `settings.fee` / `settings.pool` / `settings.llm` 三个键没翻译，直接露在界面上；
  `account.mdd` 拼写错误导致「最大回撤」显示成 key。已补齐并加了一个 i18n 缺口自检脚本。

## v1.3.2 — 2026-11-27

### 修复

- **版本检查不再谎报「已是最新」**。`net.js` 的 `cached()` 在刷新失败时会静默返回旧值——对行情是对的，
  对版本检查是错的：GitHub 抖一下，徽标就永远停在旧答案上，用户永远看不到更新提示。现在版本检查
  用自己的缓存，刷新失败时既保留上一次结果、也把错误带出来（`staleError`）。
- 面板打开/点刷新时带 `force=1`，绕过服务端 5 分钟的 commit 缓存，真正去 GitHub 问一次。

## v1.3.1 — 2026-11-27

### 修复

- **运行台「笔数」不动的真因：并发 tick**。面板每 15 秒带 `?tick=1` 拉一次快照，插件自己还有
  60 秒循环，多个面板/多标签页同时打开时会有两三个 tick 同时执行。它们读同一份账面、各自算完再
  写回去，后写的把先写的覆盖掉 —— 平仓计数器被反复冲回 0（面板上看着「笔数没有变化」），同一笔
  平仓还会被记两条。现在引擎把 tick 排进队列串行执行，并且 1.5 秒内的重复请求复用上一次结果。
- **笔数改成看得懂的两栏**：`已平仓 5 / 20`（只算平掉的来回，也就是卡上限的那个数）+
  `已开仓 0`（本轮开过多少次），「已平仓」旁边有 `?` 悬停说明。以前只有一栏「笔数」，开仓后要等
  第一次平仓才会动，看起来像坏了。

### 说明

- 无需改配置；升级后开一轮新交易即可看到两栏都在动。

## v1.3.0 — 2026-11-27

### 新增

- **交易笔记**：面板新增「笔记」页签，记录碎片化的心得、计划、复盘、错误与观察；带类型、标签、
  可选标的，支持搜索/筛选/编辑/删除。存成 `<归档目录>/notes/yyyy-mm.jsonl`，与量化历史数据、
  自定义策略共用同一个归档目录设置。
- **导出到本机**：笔记页与历史库页都有导出按钮，把 sessions / trades / equity / events / notes
  写成 JSONL + CSV + Markdown，落到 `<归档目录>/exports/<时间戳>/`，面板显示完整路径。
- **策略库（插拔式规则）**：新增「策略库」页签。内置 7 条与自定义规则统一管理，可逐条开关、
  把权重调到 0–2；「新增规则」里写 `.mjs`（或用模板起步），保存时立即加载验证、失败回滚。
  一条规则 = 一个文件，放在 `<归档目录>/strategies/`，支持热加载与逐文件报错。
- **运行中展示策略组合**：每个标的行可展开看当前 tick 真实投票的规则与有效权重；复盘新增
  「这一轮真正在投票的是哪几条」，按命中次数排序。
- **保本与移动止损**（`exitPolicy.trail`，默认开启）：浮盈 1R 抬到成本价，1.6R 后按 0.8R 跟随；
  触发时流水写明 `stop-breakeven` / `stop-trail`。
- **文档**：[`docs/STRATEGY-AUTHORING.md`](docs/STRATEGY-AUTHORING.md) 写清规则契约、合成数学、
  `ctx` 字段、自测步骤，并附一段可直接发给 AI 的生成指令。

### 修复

- **「运行一段时间后莫名自动停止」**：以前风险监控的任意单项负向越线就会结束整轮（回撤 2%、
  3 个 tick 内跌 1.2%、费率年化 120%、基差 45bp、阶段翻转任一命中即停）。现在单项越线改为
  **冻结开新仓 45 分钟**（持仓照常按自身止损/目标管理），两个及以上不同触发器同时越线才停机；
  停止横幅写明触发者，不再出现「不知道谁让它停的」。
- **「最多笔数」被算成成交笔数**：开仓也计一笔，于是 40 笔上限约等于 20 个来回。现在只统计
  已平仓笔数。
- 停止原因文案补齐 `risk-negative` / `risk-positive` / `*-single` / `trades` 的中文说明。
- 移除遗留的 `@local/d01-quant` 旧插件行（它与新的组合包抢同一套 `/d01/api/*` 路由，会让新接口
  404）。

## v1.2.3 — 2026-11-27

### 文档

- README（中/英）补「钉住 commit」的说明：为什么第一次点更新会多走一步、怎么回退到旧版本、三种安装形态的区别。

## v1.2.2 — 2026-11-27

### 修复

- **从仓库地址安装后点「更新」会失败**：DSH 插件管理器只允许替换「注册表安装」或「钉到完整
  commit 的 Git 安装」，而直接粘贴 `https://github.com/AeolusJack/d01-suite` 得到的是跟随分支的
  `github:AeolusJack/d01-suite`，于是更新被拒（`d01-suite is installed neither from a registry under
  its own name nor from a Git commit`）。面板现在遇到这种情况会自己走「移除 → 按 commit 重装 →
  失败则装回原 spec」的同样流程：第一次点更新顺带把安装钉到具体 commit，之后都走快速路径。
- 更新失败时把诊断原文写进 `last.error`，面板显示「更新失败」而不是静默停在「更新中」。

## v1.2.1 — 2026-11-27

### 新增

- **量化面板也有版本徽标**：`D-01 量化` 头部显示同一个版本号，落后时同样出现「更新」按钮；
  更新成功后自动刷新页面。只装了量化这一个面板时（`#path:/packages/d01-quant`），拿不到
  行情面板的更新接口，徽标自动隐藏而不是报错。

### 说明

- 两个面板共用一份浏览器产物（`client.js`），所以版本只有一处：根清单的 `version`。

## v1.2.0 — 2026-11-27

### 新增

- **面板内一键更新**：行情面板右上角显示当前版本（如 `v1.2.0`），检测到 GitHub 上有更新时变成
  `v1.3.0 可更新 · 更新`，点一下就交给 DSH 插件管理器重装，不需要离开面板、也不需要敲命令。
- **合约行情多源兜底**：`Binance → OKX → Gate.io` 三级自动降级。Binance 的合约接口在部分地区不可达
  （以前会整页 502），现在自动切到 OKX / Gate.io 的公开永续行情，主流币永续照常显示；
  代币化美股（TRADIFI）与持仓量历史只有 Binance 提供，缺失时面板会明确说明。
- `MARKET_RADAR_PERPS=okx,gate` 环境变量可指定优先源，跳过探测顺序。

### 修复

- 「合约」页在无法访问 `fapi.binance.com` 的机器上整体 502：根因是合约数据全部走 `useProxy: true`
  的代理链（没有代理就直接抛错），现在改为按源顺序直连/代理各自尝试并降级。
- `fmtMoney` 在小额资金上抹掉小数（`7.39 U` 显示成 `7 U`）。
- 跌幅榜把「涨得最少」当成下跌（普涨日出现 +0.33% 的"跌幅"）。
- 市值榜 TOP 20 里封装币（STETH / WBTC / WETH）与原币重复占位，把真正的龙头挤出榜单。

### 文档

- 新增 `docs/DATA-SOURCES.md` 的多源兜底表与单位陷阱说明；`docs/ARCHITECTURE.md` 补版本与更新链路。

## v1.1.0 — 2026-11-27

### 新增

- 仓库根目录本身成为可安装的 DSH 组合包：`https://github.com/AeolusJack/d01-suite` 可直接装，
  三行插件（`d01-suite` 宿主行 + `d01-suite/market-radar` + `d01-suite/quant`）共用一份浏览器产物。

### 修复

- 包清单 `description` 乱码、`files`/`exports` 漏项。
- 东财 push2 中断时 A 股页只剩指数：新增腾讯 / 新浪两级兜底，并在面板上说明已切换到备用源。

## v1.0.0 — 2026-11-27

首个公开版本：D-01 行情（A 股 / 币圈 / 合约三页签）与 D-01 量化（五态自适应 + 七套规则 + 纸面/实盘双轨）。

### 2.9.0 本机验证补充

- 已在真实 DSH 进程验证：插件加载 2.9.0、原纸面会话自动恢复、tick 持续入库、轨迹/图/度量/缺口/时间长河/K 线标注接口、经验生命周期与反事实、研究导出。
- 修复：`compareVersions` 误读 `backtest` 结果结构导致样本恒为 0（冷启动首次校验报 insufficient）；现按扁平字段统计，重跑得到真实正反差异。
- 页面视觉验收因本机 Host 配对登录未自动化执行，标记 NOT_RUN；人工步骤见 `docs/PRIVATE-EVOLUTION.md`。

### 1.4 paper-only 模式（当前 config.trading.mode=paper）也一样
- 运行台不再用 paper 主账本渲染 RunCard/AccountCard/SignalTable/ExecutionTable/风险面板；改为显示 **“实盘未启用 · 当前 paper-only 模拟模式”** 的明确闸门 + “前往自动训练 →” 按钮，不显示/不启动任何模拟盘数据。
- 自动训练使用 paper 主账本（训练资金/会话/持仓/成交），会话卡标题“训练盘会话（自动训练专属）”、标签“模拟盘（paper 训练盘）”；dual 时则是“模拟盘（paper shadow 训练盘）”。
- 因此无论 live+parallel 还是 paper-only，**模拟盘都只在自动训练页签出现**；运行台不会出现模拟盘的权益/账本/runId/持仓/交易/启动按钮。
