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
- 新增 tests/scenario-auto-risk-121.test.mjs 4 项；更新 120 文案断言；全量 JS **816 / 815 pass / 1 skip / 0 fail**。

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
# D-01 · 行情与量化驾驶舱

> 系统论文（1.0.92）：[D-01 Cockpit 量化交易系统与 YUANSHI-ONE 金融交易模型](docs/YUANSHI-ONE-PAPER.md) —— 设计原则、架构、实测证据、失败与局限的完整记录。

开发分支的纸面验收、兼容性与已知限制见[本机验收报告](docs/acceptance/2026-12-09.md)。

D-01 是 DeepSeek Harness 的一组量化插件：看盘、按纪律执行交易计划、盘面大脑、事件与经验演化，装进同一个驾驶舱；也可以通过 MCP 把读盘和纸面决策开放给外部 AI。

它全部在本地跑，Host 侧用 Node 标准库实现，浏览器侧只有一个打包产物。密钥、纸面账本和复盘数据都留在你自己的机器上。

除 DSH 插件外，仓库还提供 **macOS 独立应用** `D-01 Cockpit.app`，复用同一套 Host 与前端，双击即可打开。核心设计与交易逻辑见 [`docs/CORE-DESIGN.md`](docs/CORE-DESIGN.md)，打包细节见 [`docs/DESKTOP-APP.md`](docs/DESKTOP-APP.md)。

<img width="1200" height="800" alt="96e100f3-73b1-4957-a470-dcc8ee1dab97" src="https://github.com/user-attachments/assets/a263ef15-f947-438e-b286-4d8267bfa6d3" />
<img width="1200" height="800" alt="50927c2c-be90-40d4-8e56-12c85f51e3f4" src="https://github.com/user-attachments/assets/5760de86-026f-4997-a117-45a7ced44596" />

---

## 安装

仓库根目录的 `package.json` 就是组合包清单（`dsh.bundle`），把仓库地址直接交给 DSH 的插件管理器就能装。

**方式一：GitHub 地址（推荐）**

DSH 左侧「插件」→「添加插件」→ 粘贴：

```
https://github.com/AeolusJack/d01-suite
```

也可以直接对 Agent 说：用 `https://github.com/AeolusJack/d01-suite` 安装 D-01 组合包并启用。

装好后左侧栏会出现 **D-01 Cockpit · 量化** 一个入口，点进去是行情 + 量化的双屏；顶部可切换 驾驶舱 / 行情 / 量化 / 研究 / 智能体 五个视图。

**装完自检**

1. 左侧栏只有 **D-01 Cockpit · 量化** 一个入口；
2. 默认进入驾驶舱/量化，顶部可切换五个视图，运行状态和数据新鲜度常驻；
3. 右上角版本徽标显示当前版本，落后时会提示更新。

如果只想要其中一个面板，可以用 git 子目录安装：`git+https://github.com/AeolusJack/d01-suite.git#path:/packages/market-radar`（量化换成 `packages/d01-quant`）。

**方式二：本地目录**

插件管理器选「添加插件」→ 选择本仓库根目录，DSH 以链接方式安装，改完源码不用重装。适合自己改代码的场景。

**环境**

- DSH 1.x（Web GUI）
- Node ≥ 22.5（Host 的 SQLite 记忆依赖 `node:sqlite`）
- 两个子包都没有 npm 依赖，不需要 `pnpm install`
- 如果访问不到币安 / 东方财富 / 新浪，需要本机代理，见文末「网络与代理」

---

## macOS 独立应用

`apps/desktop/` 是 D-01 的 Electron 封装，不是第二套业务代码：

- 复用 `packages/d01-quant/index.js` 的 Host 路由、引擎、记忆；
- 复用根 `client.js` 的 Cockpit 前端；
- 仍然读写 `~/.dsh/d01-quant/state`，和 DSH 插件共享同一份账本；
- 单写者锁：DSH 里的 D-01 正在跑时，桌面应用只读。

```bash
cd apps/desktop
npm install
npm run start       # 开发
npm run dmg         # universal .app + DMG
```

产物在 `apps/desktop/dist/`。当前版本 **1.0.6**，支持 Intel 与 Apple Silicon，ad-hoc 签名、不公证。完整架构、启动链路、打包流水线、安全边界和验证清单见 [`docs/DESKTOP-APP.md`](docs/DESKTOP-APP.md)。

- **1.0.59 · 主动数据刷新（2026-12-18 17:08 本地）**：full live loop 现在每个边界强制刷新 1h perp+spot 上下文；`macro_daily/aux_daily/policy_daily/full_extra` 任一缺失或 >6h 时自动重建（19 基础 Yahoo/FNG/稳定币/hashrate/Federal Register → 额外 10 Yahoo + OI/多空/taker + DVOL BTC/ETH），force 正确传递；失败非致命用旧缓存、下一边界重试。实测 warmup `full_refresh`：`ctxTfs=[1h], refreshedDaily=true, refreshedFull=true`，但 4 个 1h perp 在批内失败 4 次（429/超时，旧缓存继续；下一边界重试），首轮重建+warmup 约 4 分钟；`macro_daily` 17:04:44、`full_extra` 17:06:28 已更新；loop 新 run pid 40192（09:02:13Z→12-25 09:02:13Z），warmup 656/176、eq 100,886.86、acc 59.15%、hc 66.39%@36.74%，下一 20:00 本地；实盘会话 runId 47df… 未变、0 订单/0 交易；首次自动微调预计在累计 ≥24 新 outcomes（约 12-19 12:00 本地前后，状态驱动）；**真实成交/滑点/手续费仍未回灌 experience**；7 天到期不自动续跑、应用需开着。

- **1.0.60 · 杠杆同步修复（2026-12-18 17:35 本地）**：现象：用户 16:47 把杠杆改为 20x、量化池扩到 20 品种；17:17 AMZN 开多时 OKX 实际 **3x**（保证金约 2.6 U、强平 175.71），本地账本却按 20x 记（margin 0.39）。原因：改杠杆只保存 config；启动时只对当时 4 个品种下发 2x；新加入的 AMZN 不在其中，OKX 保持默认 3x；且 AMZN **不是全量 macro 模型开的**（macro 只覆盖 BTC/ETH/SOL/BNB；其余 16 个由经典规则交易，`strategyIds` 为经典规则）。修复：`venue-okx.js marketOrder` 每笔**开仓前**按 config 杠杆（cap 到 spec.maxLever）调用 `setLeverage`，失败则该开仓单不发送；平仓/reduceOnly 不受影响；UI 保存 leverage/margin 后自动 `venue/apply`（live 时）。17:34 已执行 `/venue/apply`：20/20 品种 `ok=true, leverage=20`（含 AMZN），`venue/positions` 显示 AMZN `leverage=20`；但**旧仓保证金/强平不追溯**（available 仍 3.3808、liq 175.71，经济上仍 3x）——要真正 20x 需平掉旧仓重开（未擅自平仓，等用户决定）。当前实盘 running：runId 47df…，AMZN long 0.03 @260.13，mark≈260.4，+0.008 U，0 平仓交易/1 开仓；权益 5.983 U；下一 20:00 本地 full live 只覆盖 4 个币；20x 风险高。

- **1.0.61 · 逐品种拒单冷却 + AMZN 平掉按 10x 重开（2026-12-18 17:55 本地）**：① 冷却模块 `reject-cooldown.js`：只冷却被拒单一品种（`reject-cooldowns.json` 按 key；不阻塞其它标的/平仓）；默认 **10 分钟** TTL（`config.rejectCooldownMin` 可调 0.5–120）；**存入保证金/available 增加 ≥ max(0.05U,1%)、新会话/账户、杠杆/保证金模式、sizing/risk/fees/capital/universe、计划数量桶变化** 自动清除冷却并放行；PnL 微小漂移不重置；成功开仓清除；开仓前检查，拒单后写冷却，不再每 tick 重试。单测 7 条 + 原 10 条 = 17/17。② AMZN 旧仓 17:47 平掉 @260.22（reduceOnly filled），17:48:12 经典信号仍在 → 自动重开 long 0.03 @260.18，**OKX 实际 leverage=10、强平 237.256、margin≈0.78U（available 5.1965）**，非旧仓 3x。③ 1.0.61 已静默安装（server/shell/runtime 校验）、应用 PID 33208/CDP 9226；实盘会话 47df… running；1.0.61 安装后 AVGO 信号回落到 flat（net .2422 < .264），尚未出现新的真实拒单，**冷却真实触发待下一次拒单（可能在 20:00 宏观/经典信号）；单测已覆盖**。20 品种/10x 仍高风险，约 5.97U，可能全亏。
- **1.0.62 · 经典×模型可配置协同控制 + 模型注册/一键接入 + Evidence Fabric/v3（2026-12-18 19:04 本地）**：①设置新增「经典 × 模型 协同控制」：legacy + `classic_only / model_only / model_primary / model_primary_classic_aux / classic_primary_model_aux / blend / shadow_model / shadow_classic`；权重、agreeBoost、veto/冲突、fallback、blendThreshold、modelLeadOnClassicFlat 等可配；未配置时旧行为逐字段不变；仲裁只改方向/size/是否开仓，风控/ATR/止损/冷却/结算保留；需要经典的模式自动禁用 fastPath。②元始「模型与接入」：训练中/已训练隔离模型/当前 active；每个 ready 模型「用于实盘」「用于模拟盘」按钮 + 确认/风险/平仓；activate 强制 confirm、live 需 liveEnabled+OKX 实盘 key+simulated=false、有持仓 live 切换必须 flatten（live→paper 有实盘持仓也须 flatten）；失败自动回滚；rollback。旧 macro 4 币与全市场 v2 172 可切；**v3 系列缺 live_v3.py 只登记不可切（不假切）**；OUSDT 单字符 base 修复。③Evidence Fabric：8 组 73 维 `ev_*`（事件/命中校准/全球/记忆/叙述/历史/成交/演化），严格 available_at 因果；审计确认全量模型此前没用这些源，classic 仅 eventBias/worldScore/memory_core；当前事件 163 仅当天、场景 1 hit/0 miss、笔记 0、经验 3、真实成交 3 fills → evidence 历史 train/val 全 mask0、test 仅尾段 → **不宣称有效**。④v3 ALL（434 维、765,780 参数、真 same-entry cross-asset attention、2 层 Transformer/4 heads；K=24 训练、评估全 172；test 96,848）：overall **0.530636**、net −0.000563、hc20 0.536218@26.63%、hc10 0.535553@13.00%；v3_noev 0.528612（100% 做空）、noattn 0.529448、nochinese 0.527683；**65% 未达、无任何 run 净收益超过 alwaysDown(0.528612/−0.000515)**；v2 HC 更正：hc20 0.518696、hc10 0.536681、hc30 0.511550（overall/net 不变）→ **不宣称赚钱/越来越准**。⑤全市场 refresh.py 每 4h 增量 172 bars+tail+context（11:00Z 实测 28.75s/0 失败；tail 不进入边界 B 特征；12:00Z 本地 20:00 待实测）；⑥默认实盘未动：仍旧 full 4 币+16 classic、AMZN 0.03@260.18 10x、下一 20:00 旧 full；全市场模型无稳定 edge，建议先 paper；按钮由用户确认后才切。⑦自进化 v2（真实成交反馈/事件命中校准/全数据回放/walk-forward 门控/lineage）在收尾；详见 `docs/RELEASE-NOTES-v1.0.92.md`、`docs/YUANSHI-UNIFIED-SYSTEM.md`、`docs/MODEL-ACTIVATION.md`、`CONTROL-MODES.md`、`EVIDENCE-FABRIC.md`。测试：Node 580/579/1（旧 symlink）、模型 99/99、Python 201、bundle up to date。
## Windows 桌面应用

**安装版（推荐）**：`D-01-Cockpit-Setup-1.0.92.exe`（当前版本；116,213,883 字节，SHA-256 `4553350BEF4366E8E4E19F361F5918266D6CDCB8120C517F2E1B454DD92103E0`；见 [v1.0.92 Release](https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.92) 与 [RELEASE-NOTES-v1.0.92.md](docs/RELEASE-NOTES-v1.0.92.md)）。按用户安装到 `%LOCALAPPDATA%\Programs\`，无需管理员，创建桌面/开始菜单快捷方式。上一版 [v1.0.57 Release](https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.57)（以及 v1.0.56、v1.0.55、v1.0.54）保留，供手动重装/回滚。

- **应用内更新**：安装一次后，标题栏右上角的更新按钮会显示 `v1.0.64 · 已是最新` / `发现新版本 vX · 点击更新` / `正在下载 xx%` / `重启安装`；点击后自动下载并重启安装，不需要再下载 zip/解压。已装 1.0.60 可直接更新到 1.0.61（已实测：09:30:33 下载 → 09:30:34 installing `updater ready: current=1.0.60`；静默重装后发 CDP 9224（PID 1612）；`/health` cuda；7 天 loop/主纸面继续；详见 [RELEASE-NOTES-v1.0.92.md](docs/RELEASE-NOTES-v1.0.92.md)）；已装 1.0.58/1.0.57/1.0.56/1.0.55/1.0.54/1.0.53 也可经更新通道到 1.0.60。升级保留状态目录里的模型、缓存、纸面账本与配置。
- 旧版 Windows x64 便携包仍在 `apps/desktop/dist/`（`D-01 Cockpit-win32-x64/`、`D-01 Cockpit-1.0.51-win32-x64.zip`，约 144 MiB）；便携包不参与应用内更新。
- 应用自动探测/复用 `http://127.0.0.1:8787` 的 YUANSHI 服务；没有则用本机带 `torch`/`numpy` 的 Python 启动（随包 `runtime/yuanxi`，不内嵌 Python/torch，找不到时不阻塞开窗）。
- 与 DSH 插件共用状态根与账本（`D01_STATE_DIR`，默认 `~/.dsh/d01-quant`）；`YUANSHI_PYTHON` 指定 Python，`YUANSHI_DEVICE=cpu` 强制 CPU；单写者锁与只读语义不变。
- 应用只启动服务，不改 `yuanxi.engine`；统一模型训练/切换用仓库脚本或预置演示状态。1.0.54 起元始页有「运行与回退」控件与提示：默认优先 GPU + `engine=yuanshi`，无 CUDA 自动用 CPU（仍跑统一模型），模型无有效信号时按 `autoFallback`/`fallbackEngine` 回退经典规则（`rules`）或不开新仓（`flat`）；也可直接 `engine=rules`。矩阵、配置和提示见 [`docs/RUNTIME-COMPATIBILITY.md`](docs/RUNTIME-COMPATIBILITY.md)。
- 完整说明、打包、验证与限制见 [`docs/WINDOWS-APP.md`](docs/WINDOWS-APP.md)；演示流程见 [`docs/YUANSHI-DEMO.md`](docs/YUANSHI-DEMO.md)；发版步骤见 [`docs/RELEASING.md`](docs/RELEASING.md)；1.0.58 改动见 [`docs/RELEASE-NOTES-v1.0.92.md`](docs/RELEASE-NOTES-v1.0.92.md)；1.0.57 见 [`docs/RELEASE-NOTES-v1.0.57.md`](docs/RELEASE-NOTES-v1.0.57.md)；1.0.56 见 [`docs/RELEASE-NOTES-v1.0.56.md`](docs/RELEASE-NOTES-v1.0.56.md)；1.0.55 见 [`docs/RELEASE-NOTES-v1.0.55.md`](docs/RELEASE-NOTES-v1.0.55.md)；1.0.54 见 [`docs/RELEASE-NOTES-v1.0.54.md`](docs/RELEASE-NOTES-v1.0.54.md)。

发布新版本：改 `apps/desktop/package.json` 的 `version` → 在 `apps/desktop` 先 `node build.mjs`（更新 runtime/、runtime/yuanxi/；`make-installer` 不会自动跑）→ `node scripts/make-installer.mjs` → 把 `dist-installer/` 的 `D-01-Cockpit-Setup-<version>.exe`、`.exe.blockmap`、`latest.yml` 上传到新的非 draft、非 prerelease GitHub Release。完整步骤、检查清单与常见失败见 [`docs/RELEASING.md`](docs/RELEASING.md)，机制细节见 [WINDOWS-APP.md](docs/WINDOWS-APP.md) 第 11–14 节。

---

## 装完得到

### 驾驶舱

驾驶舱把行情、量化、盘面大脑、事件与经验放进同一套顶部导航；运行台常驻本轮状态、权益、数据新鲜度和真实开仓信号。旧的双屏拖分布局作为兼容视图保留，可在驾驶舱内切换。

### D-01 行情

A股、币圈、合约三个页签，切页才拉数据，每 30 秒刷新一次，页面切走时暂停。

- **A股**：指数、板块热力（格子里放龙头）、涨跌分布、主力资金、涨幅/净流入榜、涨停梯队、领涨概念、涨跌归因。
- **币圈**：主流币、K 线（15m/1h/4h/1d）、恐慌贪婪、市值结构、市场广度、市值榜 TOP 20、异动榜。
- **合约**：14 只美股合约等权综合指数、大盘展望、板块强弱、全市场合约行情（含资金费率年化）、异动监测、单标的走势预测（入场/止损/目标/盈亏比/每万 U 手数）。

### D-01 量化

先声明这一轮的四条边界：止盈多少收工、止损多少收工、跑多久、最多几笔。点启动后引擎开始跑，到点自动停机并写复盘。

- **执行**：目标驱动的合约交易，持仓、权益、进度、信号、流水都在面板上；停止横幅会直接写出是哪条边界触发的。
- **移动止损**：浮盈 1R 抬到成本价，1.6R 后按 0.8R 跟随，默认开启，可在配置里改或关。
- **风险监控**：只在多个坏信号同时出现时停机；单项越线冻结开新仓 45 分钟。
- **盘面大脑**：跑起来后按间隔被动触发，只调四个旋钮（开仓门槛、暂停开新仓、移动止损松紧、单标的净分微调），碰不到仓位和杠杆，每次判断落盘可审计。所有 AI 判定统一走结构化 JSON 契约，16k 起步预算，支持 reasoning_content 提取与备用模型降级。
- **持仓生命周期**：超过设定的最长持仓时间会先发 IM 通知（微信/飞书/Telegram 等接入的渠道），给你人工干预的窗口；没有干预则到期强平。
- **演化与经验**：轨迹图、时间河、经验云、规律与认知盲区、经验验证；事件与剧本自动抽取、自动确认、人工删除干预。
- **研究实验室**：一次取数跑正向和反向两遍回测，并排对比；也支持 threshold 参数扫描。
- **成本**：每笔平仓记录往返手续费、滑点、资金费的定点分解，不靠毛盈亏自欺。

### AI 接管（MCP）

`packages/d01-quant/mcp/server.js` 是一个 stdio MCP 服务器，把量化引擎的读面、计算面和控制面暴露给外部 AI（Claude Code、DSH 等）。

- **读面**：能力、状态、快照、历史、大脑报告、策略、组合、风险护栏、上下文、事件
- **纯计算**：回测、参数扫描、信号变换、成本估算、纸面回放
- **控制面**：请求/续期/释放接管、提交大脑报告、提交/读取决策、认领任务、查询/取消作业
- **笔记**：追加研究笔记

27 个工具，启动方式：

```bash
node packages/d01-quant/mcp/server.js
```

工具名为 `mcp__d01-quant__<tool>`。接管走 `native → 待批准 → 活跃 → 暂停` 的租约状态机，必须人工批准；决策提交要过确定性风险门，`live` 环境一律拒绝，模型自报的信心换不来风险额度。安全边界见 [`packages/d01-quant/mcp/README.md`](packages/d01-quant/mcp/README.md)。

### YUANSHI 模型接入（可选）

D-01 通过独立运行的 YUANSHI 模型服务使用三类模型：`engine=yuanshi`（统一模型：一套 `538→384→192→3` 权重覆盖 8 个周期与持有期，默认；旧值 `engine=unified` 仍可读、归一化为 `yuanshi`）、`engine=mtf`（逐周期多周期模型族，legacy）与 `engine=ys`（43 因子、1 小时 bar、8 小时持有的三 seed 永续模型，legacy；预测到期后回传标签并训练挑战者）。另有 `engine=rules`：直接用 D-01 经典规则策略，不使用模型预测。服务只输出方向、预期收益、上下行风险与相对仓位；账户、风控、纸面账本与执行仍由 D-01 负责。

- **默认关闭**：`yuanxi.enabled=false`，未启用时旧策略与原账本行为不变；`advisory` 只记录与展示，`primary` 下被覆盖标的（BTC/ETH/SOL/BNB 永续）的方向由 active 模型决定。盘面大脑只保留 veto / freeze / trail，不能翻转方向或改变仓位。
- **一键脚本**：`scripts/yuanshi-unified-train.ps1` 一次训练 8 个 profile；`scripts/start-yuanshi-paper.ps1` 启动模型服务与无头纸面 runner（默认 `yuanshi` / `auto`：演示快照 171257 选 4h、17:26Z 复跑选 12h；持有 1 根），不会把 `trading.mode` 改成 `live`；`yuanshi-mtf-train.ps1` 与 `-Engine mtf|ys` 保留为 legacy；`-Engine rules` 走经典规则。统一模型默认用 GPU（CUDA，可用时；无 CUDA 自动用 CPU，仍跑统一模型），历史缓存在 `<状态根>/state/yuanxi/cache/bars`（首次约 60 秒、缓存命中约 29 秒）。runner 需要独占 runtime lock，`live` 下拒绝启动。
- **命名与回退**：引擎名 `yuanshi` 与模型版本 `ys-unified-*` 是两个命名；模型版本前缀、`kind:"unified"`、`/v1/unified/*`、`train-unified` 命令名不变。引擎默认 `yuanshi`、`autoFallback=true`、`fallbackEngine=rules`；模型无有效信号时回退经典规则，`flat` 不开新仓，`autoFallback:false` 不回退；恢复后自动切回模型。配置走元始页「运行与回退」或 `POST /d01/api/yuanxi/config` 的 `{engine, autoFallback, fallbackEngine}`。机器矩阵与常见问题见 [运行环境与回退](docs/RUNTIME-COMPATIBILITY.md)。
- **当前结果**：2026-12-17 17:13Z 演示快照下，统一模型 8 个 profile 中 **`4h`、`8h`、`12h` 通过验证门并 active**（`12h` acc≈0.5350、`val_net_mean`≈+2.85e−4；`4h`≈0.5174/+4.86e−5；`8h`≈0.5342/+8.14e−5），`3m/5m/15m/1h/24h` 为 `rejected`，不是可交易模型（24h 净收益转正但方向准确率 0.4932 < 0.50）。**过门集合不是固定的**：17:26Z 无 active 干净状态 + 旧缓存复跑得到 `ys-unified-20261217-172623`，仅 `12h`、`24h` 过门（4h/8h 本次未过），auto 选 12h。逐周期上下文版 MTF（legacy）只有 `12h` 过门；`ys` 永续模型 2026-11 至 12 的样本外研究为负。单次留出、15m/5m 仍需改进；默认不自动晋升、不自动开通实盘，不保证收益。
- **效果界面**：驾驶舱「元始」页新增「统一模型效果」：GPU/CPU、版本、架构、输入维度、8 周期表（准确率、`val_net_mean`、`val_loss`、验证样本、交易数、gate），点击周期看验证累计收益曲线、训练损失与低/高波动分桶。
- **元始训练室（1.0.55，研究预览）**：元始页新增「元始训练室 · 宏观增强模型」：多源宏观 + 1D CNN 研究模型，可开始 4 小时长训/快速验证/停止，实时看 epoch、loss、val acc、高置信度 acc+覆盖、逐 profile 与 online 回放。只写 `<状态根>/state/yuanxi/macro/`，**不改变线上 171257、不参与 paper**；**65% 目标未达到**（真实 test overall 0.492–0.524、20% 高置信档 0.485–0.571、10% 档最高 0.586、netMean 全负），详见 [YUANSHI-MACRO.md](docs/YUANSHI-MACRO.md)。
- **上线与 7 天模拟盘（1.0.56，独立研究账户）**：元始训练室可「上线模型并启动 7 天模拟盘」、下线/启动/停止、手动微调；模拟盘有自己的 `state/yuanxi/macro/live/ledger.json`，**不与主 D-01 纸面账本混用、不真实下单、不改变线上 171257**。真实 7 天 run（2026-12-17 19:14:52Z → 12-24 19:14:52Z）已启动：warmup 回放 656 预测/656 结果/149 笔模拟交易，权益 100,000→93,410.26（−6.59%），acc 52.13%，高置信 51.96%@31.10%（204）；首轮门控微调 ACCEPTED（holdout 128；0.5469→0.6953），部署切到 `ys-macro-ft-20261217-191516`。warmup 是历史回放、当前为负收益，7 天最终结果未知；进程不保活，7 天后需重新上线/启动。详见 [YUANSHI-MACRO-LIVE.md](docs/YUANSHI-MACRO-LIVE.md)。
- **主引擎 `engine=macro`（1.0.57）**：宏观模型已接成 D-01 主引擎；当前主 config：`enabled=true, engine=macro, timeframe=4h, horizonBars=1, mode=primary, autoFallback=false, fallbackEngine=flat, stalePolicy=flatten`，`universe=[BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT]`，`trading.mode=paper`；主纸面已 reset 为 100,000、无仓无交易、session running（约 07:06Z→12-25 07:06Z，goals 999/999/168h/99999）。主引擎**只吃 `source='live'` 的宏观 live 预测**（warmup 不进主交易信号），仅高置信（`highConf && confidence>=0.1928419`）且 `deploy.active` 才生成信号；下一 4h/8h 边界 2026-12-18T08:00Z（本地 16:00，grace→约 08:03Z），主纸面下一 tick 起使用，实际以 state 为准。**实盘未启用**：无交易所密钥、`trading.mode=paper`，没有真实下单；同一 `engine=macro` 已接实盘路径，但不能写成“已实盘/已赚钱”。模型版本区现显示统一 3 个 + 宏观组（当前部署 `ys-macro-ft-20261218-064452`；`191405` baseline archived、`ft-191516` archived）；`engine=macro` 时统一效果卡隐藏；宏观版本没有统一 promote，由部署/微调门控管理。**65% 仍未达**；warmup 是历史回放、独立模拟盘当前为负；7 天最终未知。详见 [YUANSHI-MACRO-LIVE.md](docs/YUANSHI-MACRO-LIVE.md)。- **全量模型 v2 与手动部署/回退（1.0.58）**：当前 `engine=macro` 部署 full `ys-macro-20261218-081830`（341 维、440,354 参数；含 133 维中国术数/历法、上下文 45、衍生品 17、额外宏观 30；详见 [YUANSHI-ALL](docs/YUANSHI-ALL.md)）。真实对照：full overall 0.5193 / hc10 0.5649@15.6% / netMean −0.001864；base 0.51155/0.5446；no-cn 0.50875/0.5258；**65% 未达、full 非全面优（hc20/hc30 base 略高、24h 更弱、过拟合更重）、术数无科学证据**。模型版本区宏观组 4 个（full active；`191405`/`ft-064452`/`ft-191516` archived），archived 行有「部署 / 回退到此版本」；回退=deploy 旧版本（无单独 rollback 路由），按 sidecar 自动切阈值（full .20618413；base/ft .1928419），主引擎下一 tick、loop 下一 live 边界生效，运行中 loop 不因 deploy 重启；full 需新 `live.py`（旧 loop 手动 stop/start）。当前 loop 新 run 08:25:39Z→12-25 08:25:39Z、pid 42032；warmup 历史回放 656/176、eq 100,886.86（+0.89%）、acc 59.15%、hc 66.39%@36.74%（241）——full 训练见过部分段，非干净未来样本外；evolution accepted 2/rejected 1。主纸面仍 100,000/0 交易；08:00Z 首 8 条 live 全部低于阈值（highConf 0/traded 0，不是故障）；下一 20:00 本地/12:00Z 边界 full 生效，是否开仓未知。**实盘仍未启用**（无密钥、paper、无真实下单）。行情/驾驶舱不再显示 `v3.8.4`；设置新增元始入口；无 live/低置信/版本切换改为灰显提示。
用法见 [YUANSHI 快速开始](docs/YUANSHI-QUICKSTART.md)；统一模型架构、真实结果、GPU/缓存/接口/界面见 [YUANSHI 统一模型](docs/YUANSHI-UNIFIED.md)；宏观增强研究模型见 [YUANSHI-MACRO](docs/YUANSHI-MACRO.md)；7 天模拟盘/微调见 [YUANSHI-MACRO-LIVE](docs/YUANSHI-MACRO-LIVE.md)；无 GPU/Mac/规则引擎/回退见 [运行环境与回退](docs/RUNTIME-COMPATIBILITY.md)；发版与安装版见 [发版手册](docs/RELEASING.md)、[1.0.58 Release 说明](docs/RELEASE-NOTES-v1.0.92.md)；演示见 [YUANSHI 演示](docs/YUANSHI-DEMO.md)；legacy 见 [YUANSHI 接入（ys）](docs/YUANSHI-INTEGRATION.md) 与 [YUANSHI 多周期（mtf）](docs/YUANSHI-MULTI-TIMEFRAME.md)。
- **实盘启用（2026-12-18 16:35Z，用户配置 OKX 实盘密钥后，覆盖上文“实盘未启用”）**：`venue/test` 实测 `ok=true, env=live, simulated=false`，OKX 实盘账户 **5.9788 USDT、0 持仓**；`capital.source='venue'`（不用 100,000 纸面本金）、`trading.mode='live'`、`liveEnabled=true`、`okx.simulated=false`、`shadow=false`、`engine=macro`。主纸面（runId `8c2c4dfb…`，100,000 U、0 交易）于 16:35Z 手动停止并备份 `C:\deepseek-harness\pre-live-20261218`；**实盘会话 `runId=47df0075-1b3c-416f-9c9d-9163cf1962a8` 已运行**（goals `{profitPct:999, lossPct:50, hours:168, maxTrades:99999}`，baselineEquity 5.98，约 16:35:56Z 起，7 天/-50% 上限；2x isolated 未改；risk derisk 仍在）；首 tick `reconcile.ok=true`、`recovery.blocked=false`、0 订单/0 交易。**截至 16:37Z 没有真实订单**：full 新 run（08:25:39Z 起）下一 live 4h/8h 边界 12:00Z（本地 20:00，grace→约 12:03Z）才生成，只有 `|p−0.5| ≥ 0.20618413` 且主引擎 tick 消费时才可能真实开仓；结果以 state/OKX 为准。**小账户提醒**：约 5.98 U、2x；OKX 最小名义约 BTC 4.46 / ETH 1.43 / SOL 0.55 / BNB 4.32 U，BTC/BNB 可能因分配不足被跳过/拒单，ETH/SOL 更可能成交；可能亏损全部 5.98 U，不保证盈利。实盘成交/滑点/手续费仍未回灌 experience。截图 `docs/demo/27-live-okx-session.png`、`28-live-yuanxi-full.png`。**以本条覆盖上文及 08:26Z 的“实盘未启用/主纸面仍运行”状态。**

---

## 支持与交流

如果这套东西对你有用，欢迎点个 Star；有问题或者想交流策略，可以加飞书群。

- **GitHub**：https://github.com/AeolusJack/d01-suite
- **飞书交流群**（扫码加入）：

![飞书交流群](docs/images/feishu-group.png)

- **赞助**（USDT 链上，BEP20，最小 0.1 USDT）：

```
网络：BNB Smart Chain (BEP20)
地址：0xfE309e458bbd7227b41197Ea4Aa2E8BF8aEfb50F
```

![BiyaPay USDT](docs/images/biyapay-usdt.png)

---


## 版本与更新

- 版本号在仓库根 `package.json`（当前 `3.4.5`），macOS 应用版本在 `apps/desktop/package.json`（当前 `1.0.6`）；发布时打 `vX.Y.Z` 标签，历史见 [CHANGELOG.md](CHANGELOG.md)。
- 面板右上角徽标显示本机安装版本、GitHub 最新提交和该提交的版本号，落后时出现「更新」按钮。
- 更新走 DSH 插件管理器的 `updateBundle`，和插件管理器里的手动更新是同一条路径。第一次更新会把安装从跟随分支钉到具体 commit。
- 回退：把 spec 钉到目标 commit，如 `git+https://github.com/AeolusJack/d01-suite.git#<完整 commit>`。

---

## 设计要点

**看板按读盘顺序排，不按数据源排。** 板块强弱 → 龙头位置 → 资金方向 → 情绪水位 → 归因句子，所有区块共用一套视觉语言（涨红跌绿、板块热力、横向资金条、手写 SVG）。

**归因是算出来的。** 多空倾向分是加权截断值（−100…100），每个数字都出自同一份快照，图和解说不会对不上。公式见 [`packages/market-radar/docs/DETAIL.md`](packages/market-radar/docs/DETAIL.md)。

**量化的边界写进产品。** 一轮先声明四条边界，到点自动停机、写复盘、给下一轮建议；风险监控只在多个坏信号同时出现时停机。

**数据可信度优先。** 币圈行情 `Binance → OKX → Gate` 三级兜底，每个源独立熔断器（连续失败 5 次熔断 60 秒），断线时回上一份可用快照并标 `stale`；涨幅榜过滤微盘噪音，普涨日宁可不列，也不拿「跌最少的」凑数。


**执行安全与演化（3.6）。** 实盘订单先写账本再发单，clientOrderId 可追溯，市场单会做成交确认；入场镜像失败回滚模拟账本，平仓未确认则暂停新开仓并对账。行情质量只允许 `live` 数据开仓。演化改为 Champion–Challenger：小样本只生成候选，50 笔且 30% 样本外盈利才自动晋级。知识核心六类索引只读，经验晋级仍要人工确认。

---

## 网络与代理

Node 的 `fetch` 不读系统代理，插件自带探测：`MARKET_RADAR_PROXY` → `HTTPS_PROXY` → `ALL_PROXY` → `127.0.0.1:7897 / 7890 / 10809`。直连失败会自动改走代理并记住选择，`/market-radar/api/health` 能看到代理状态。

- `api.binance.com` 部分地区返回 451，行情统一走 `data-api.binance.vision`
- 没有代理也能用：先代理、再试直连，失败信息同时带两条链路的错误
- 上游短暂挂掉不会白屏：成功后落盘缓存 6 小时，失败返回 `200 + stale` 并标注年龄
- 东方财富需要 `Referer`，新浪需要 `Referer` + GB18030，Host 侧已处理

完整源清单见 [`docs/DATA-SOURCES.md`](docs/DATA-SOURCES.md)。

---

## 目录结构

```
d01-suite/
├── package.json               # 组合包清单：dsh.bundle.patch + dsh.client
├── cordis.patch.yml           # 三行插件：d01-suite / market-radar / quant
├── host.js                    # 裸行宿主：让 dsh.client 进入浏览器图谱
├── client.js                  # 浏览器包（生成物，不要手改）
├── scripts/bundle-client.mjs  # 生成器 + --check
├── scripts/yuanshi-*          # YUANSHI 服务/训练/纸面 runner 一键脚本与 yuanshi-control.mjs
├── icon.svg  locale/{zh,en}.json
├── README.md / README.en.md / CHANGELOG.md / LICENSE
├── compatibility-matrix.json  # DSH/Node/上游 commit 兼容矩阵
├── docs/                      # CORE-DESIGN / ARCHITECTURE / WINDOWS-APP / YUANSHI-* / PROGRESS ...
├── apps/desktop/              # macOS 独立应用（Electron + 复用 Host/Client）
├── tests/                     # 411 项回归测试
└── packages/
    ├── cockpit/               # 驾驶舱 Client 源（双屏 + 信号条 + 研究 + 智能体 + 关于）
    ├── market-radar/          # 面板「D-01 行情」
    │   ├── index.js           #   Host：路由/缓存/聚合/归因/熔断
    │   ├── source-state.js    #   每源熔断器
    │   ├── equity.js / macro.js / update.js / net.js
    │   └── client.js          #   Client 源
    └── d01-quant/             # 面板「D-01 量化」
        ├── index.js           #   Host：/d01/api/* 路由
        ├── assets/            #   飞书群 / 赞助二维码
        ├── client.js          #   Client 源
        ├── mcp/               #   MCP stdio 服务器（27 工具）
        └── quant/             #   引擎模块
            ├── yuanxi/        #   YUANSHI 外部模型桥：unified 统一模型 / ys 8h / mtf 多周期：采集/协议/缓存/学习（默认关闭）
            ├── engine.js / paper.js / risk.js / execution.js / archive.js
            ├── session.js / config.js / paths.js / runtime-lock.js
            ├── strategies.js / user.js / library.js / notes.js / export.js / importer.js
            ├── backtest.js / paper-run.js / signal-transform.js / lifecycle.js / holding-policy.js
            ├── cost.js / control.js / agent-db.js / agent-control.js / decision.js
            ├── dataset.js / providers.js / venue.js / venue-okx.js / llm.js / context.js
            └── ...
```

运行时状态在用户主目录 `~/.dsh/d01-quant/state/`（可用 `D01_STATE_DIR` 改），不在插件目录里，升级或重装不会丢密钥、纸面账本和正在跑的一轮。归档目录（默认状态目录下 `archive/`）统一放历史、笔记、策略源码和导出结果。

---

## 开发

- Host 侧没有构建：改 `packages/*/index.js` 后重载插件行；
- 浏览器侧共用一个产物：改 `packages/<pkg>/client.js` → `node scripts/bundle-client.mjs` → 等 Client HMR 更新；
- 桌面应用：`cd apps/desktop && node build.mjs`，再 `npm run dmg`；
- 自检：`npm run check`（bundle --check + node --check）+ `npm test`（411 项）；
- 调试接口（只读、匿名）：`/market-radar/api/health|caps`、`/d01/api/health|snapshot|session|execution|catalog|archive|about|caps`；
- 发版：改 `package.json` 的 `version` + 写 `CHANGELOG.md` → 提交 → `git tag vX.Y.Z && git push --tags` → GitHub 按标签写发布说明。

---

## 边界与免责

- 行情来自公开接口，只读，不碰任何账号、持仓或登录态，也不需要 API key。
- 量化实盘下单用你自己的交易所密钥，风险和合规责任由使用者承担。密钥只需要合约交易权限，不要开提现。
- 归因和预测是规则化因子加权，不做统计拟合、不含新闻财报，给的是当下多空力量的相对位置和风控参数，不是收益承诺，也不构成投资建议。
- Pre-IPO 合约（OPENAI / ANTHROPIC / OURA / MOONSHOT）没有公开股票对照，基差和费率更容易失真。
- 东财涨停池只在交易日有当日数据，节假日返回上一交易日。

## License

[MIT](LICENSE) © 2026 AeolusJack

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)


## 数据目录与外接盘

默认状态目录是 `~/.dsh/d01-quant/state`。退出应用后可将整个 `~/.dsh/d01-quant` 移到外接盘，并用 `D01_STATE_DIR=/Volumes/…/d01-quant` 启动。数据库启用 WAL/缓存/分页读取，汇总不扫描全库；归档在 `archive/`，可随目录整体迁移。


## 热数据与冷数据

数据不是全部塞进工作库。D-01 现在把数据分成两层：

- **热数据**：`~/.dsh/d01-quant/state/`，供运行台、决策、复盘、自动训练和实盘账户使用。默认硬上限 5 GB；行情快照保留 14 天，决策/轨迹/执行/复盘等结构事件保留 90 天。
- **冷数据**：默认 `~/.dsh/d01-quant/cold/`，也可用 `D01_COLD_DIR` 放到外接盘。冷数据不做上限，存放压缩后的历史原始事件、市场特征和训练集。
- **沉淀/归类/抽取**：整理热数据时，原始事件压缩为 `cold/events/*.jsonl.gz`；`market.snapshot` 同时抽取为紧凑的 `cold/features/*.jsonl.gz`（价格、涨跌、regime、信号净分、RSI/ADX/ATR/ret6/ret24、策略贡献）；`cold/manifest.json` 记录每批文件、行数、时间范围和 SHA-256。
- **训练接口**：设置 → 数据与云 → “导出训练集”，或 `POST /d01/api/storage/training/export`，把冷特征合并为 `cold/training/dataset-*.jsonl.gz`。这只是数据集，不会自动改实盘模型权重。
- **整理入口**：设置 → 数据与云 → “整理热数据”，或 `POST /d01/api/storage/maintain`，行情快照默认保留 14 天，决策/轨迹/执行/复盘等结构事件默认保留 90 天；更早数据归档并按 5 GB 热上限继续迁移；归档并校验 manifest 后才从热库删除，随后 `VACUUM` 收缩数据库。

冷数据只读、可迁移；热数据可以丢弃或重建投影，但不会在没有成功写入冷库和 manifest 之前删除。

### 1.4 paper-only 模式（当前 config.trading.mode=paper）也一样
- 运行台不再用 paper 主账本渲染 RunCard/AccountCard/SignalTable/ExecutionTable/风险面板；改为显示 **“实盘未启用 · 当前 paper-only 模拟模式”** 的明确闸门 + “前往自动训练 →” 按钮，不显示/不启动任何模拟盘数据。
- 自动训练使用 paper 主账本（训练资金/会话/持仓/成交），会话卡标题“训练盘会话（自动训练专属）”、标签“模拟盘（paper 训练盘）”；dual 时则是“模拟盘（paper shadow 训练盘）”。
- 因此无论 live+parallel 还是 paper-only，**模拟盘都只在自动训练页签出现**；运行台不会出现模拟盘的权益/账本/runId/持仓/交易/启动按钮。
