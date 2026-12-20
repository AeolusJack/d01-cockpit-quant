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
# D-01 Cockpit

> System paper (v1.0.92, Chinese): [D-01 Cockpit Quantitative Trading System and YUANSHI-ONE Financial Trading Model](docs/YUANSHI-ONE-PAPER.md) — design principles, architecture, measured evidence, failures and limitations.

# D-01 · Market & Quant Cockpit

D-01 is a set of DeepSeek Harness quant plugins: market reading, disciplined execution, market brain, event and experience evolution, all in one cockpit. An MCP server opens the read side and the paper-trading decision flow to external AI.

Everything runs locally; the host side uses the Node standard library, and the browser side ships as one bundle. Keys, the paper ledger and review data stay on your machine.

Besides the DSH plugin, the repository also ships a **standalone macOS app** (`D-01 Cockpit.app`) that reuses the same host and UI. Core design and trading logic: [`docs/CORE-DESIGN.md`](docs/CORE-DESIGN.md); packaging: [`docs/DESKTOP-APP.md`](docs/DESKTOP-APP.md).

![Cockpit split screen](docs/images/market-radar-cn.png)

---

## Install

The repo root `package.json` is a bundle manifest (`dsh.bundle`), so you can point DSH's plugin manager straight at the repository.

**Option 1: GitHub URL (recommended)**

DSH → Plugins → Add plugin → paste:

```
https://github.com/AeolusJack/d01-suite
```

Or tell the Agent: install the D-01 bundle from `https://github.com/AeolusJack/d01-suite` and enable it.

After install you get one entry in the left sidebar, **D-01 Cockpit · 量化**. It opens to the market + quant split screen; the top bar switches between Cockpit / Market / Quant / Research / Agent.

**Self-check**

1. The left sidebar has exactly one entry: **D-01 Cockpit · 量化**;
2. It opens on Cockpit/Quant, the top bar switches five views, and run status / data freshness stay visible;
3. The version badge in the top-right shows the installed version and prompts when an update is available.

If you only want one panel, install the git sub-directory: `git+https://github.com/AeolusJack/d01-suite.git#path:/packages/market-radar` (or `packages/d01-quant`).

**Option 2: local directory**

Plugins → Add plugin → select this repository root. DSH installs it as a link, so source edits take effect without reinstalling.

**Environment**

- DSH 1.x (Web GUI)
- Node ≥ 22.5 (the SQLite memory host uses `node:sqlite`)
- No npm dependencies, no `pnpm install` needed
- A local proxy is required if Binance / Eastmoney / Sina are unreachable — see "Network and proxy" below

---

## Standalone macOS app

`apps/desktop/` is an Electron shell, not a second implementation:

- reuses the `packages/d01-quant/index.js` host routes, engine and memory;
- reuses the root `client.js` Cockpit UI;
- keeps using `~/.dsh/d01-quant/state`, shared with the DSH plugin;
- single-writer lock: while D-01 inside DSH is running, the app opens read-only.

```bash
cd apps/desktop
npm install
npm run start       # development
npm run dmg         # universal .app + DMG
```

Artifacts land in `apps/desktop/dist/`. Current version **1.0.6**, Intel + Apple Silicon,
ad-hoc signed and not notarized. Architecture, boot path, build pipeline, security
boundary and verification checklist: [`docs/DESKTOP-APP.md`](docs/DESKTOP-APP.md).

- **1.0.59 · active full-feature data refresh (2026-12-18 17:08 local)**: the full live loop now force-refreshes 1h perp+spot context every boundary; when any of `macro_daily/aux_daily/policy_daily/full_extra` is missing or older than 6h it rebuilds daily tables (19 Yahoo/FNG/stablecoins/hashrate/Federal Register) then full tables (10 extra Yahoo + OI/long-short/taker + BTC/ETH DVOL); force is propagated; failures are non-fatal (old cache kept, retry next boundary). Real warmup `full_refresh`: ctx 1h, daily+full rebuilt, but 4 1h perp requests failed inside the batch (429/timeout; old cache used; retried next boundary); first rebuild+warmup took ~4 min; loop run pid 40192 (09:02:13Z→12-25 09:02:13Z), warmup 656/176, equity 100,886.86, acc 59.15%, hc 66.39%@36.74%; next 20:00 local; live session runId 47df… unchanged, 0 orders/trades; first auto fine-tune expected after ≥24 new outcomes (~12-19 noon local, state-driven); **real fills/slippage/fees are still not fed into experience**; no auto-chain after 7 days; app must stay open.

- **1.0.60 · leverage sync fix (2026-12-18 17:35 local)**: user changed leverage to 20x at 16:47 and expanded the universe to 20 symbols; AMZN opened long at 17:17 while OKX actually had **3x** (margin ~2.6 U, liq 175.71) although the local book assumed 20x (margin 0.39). Cause: changing leverage only saved config; at session start only the then-4 symbols were set to 2x; newly added AMZN stayed at OKX default 3x; AMZN was **not opened by the full macro model** (macro covers only BTC/ETH/SOL/BNB; the other 16 use classic rules; `strategyIds` are classic). Fix: `venue-okx.js marketOrder` now calls `setLeverage` with config leverage (capped to spec.maxLever) **before every opening order**; if it fails the opening order is not sent; reduceOnly closes unaffected; UI auto-runs `venue/apply` after saving leverage/margin in live mode. `/venue/apply` was run at 17:34: 20/20 symbols `ok=true, leverage=20` including AMZN; `/venue/positions` now reports AMZN leverage=20; **but the existing position margin/liquidation is not retroactively recalculated** (available still 3.3808, liq 175.71 — economically still 3x); a true 20x needs close+reopen (not auto-closed; pending user). Live: runId 47df…, AMZN long 0.03 @260.13, mark ~260.4, +0.008 U, 0 closed trades / 1 open; equity 5.983 U; next 20:00 local full live covers only the 4 coins; 20x risk is high.

- **1.0.61 · per-symbol rejection cooldown + AMZN close/reopen at 10x (2026-12-18 17:55 local)**: (1) `reject-cooldown.js` cools only the rejected single symbol (`reject-cooldowns.json` keyed by symbol; never blocks other symbols or reduceOnly closes); default **10 min** TTL (`config.rejectCooldownMin`, 0.5–120); auto-reset when a deposit/increase in available ≥ max(0.05U,1%), new session/account, leverage/margin-mode, sizing/risk/fees/capital/universe, or the planned qty bucket changes; tiny PnL drift does not reset; successful open clears; checked before opening, recorded on rejection so no per-tick retry. 7 new unit tests + old 10 = 17/17. (2) AMZN old position closed at 17:47 @260.22 (reduceOnly filled), classic signal still valid → auto-reopened 17:48:12 long 0.03 @260.18; OKX actually leverage=10, liq 237.256, margin≈0.78U, available 5.1965 — true 10x. (3) 1.0.61 silently installed (server/shell/runtime verified), app PID 33208/CDP 9226; live session 47df… running; after install AVGO signal fell to flat (net .2422 < .264), so no new real rejection yet — real cooldown trigger awaits the next rejection (possibly 20:00 macro/classic); unit tests cover it. 20 symbols/10x is still high risk; equity ~5.97U, can lose all.
- **1.0.62 · configurable classic×model control + model registry/one-click activation + Evidence Fabric/v3** — 8 modes + weights/veto/boost/fallback; 用于实盘/用于模拟盘 buttons (confirm+flatten/rollback); old macro 4 & fullmarket v2 activatable, v3 registered only (no live_v3, not fake); v3_ALL test overall .530636, hc20 .536218@26.63%, net -.000563, 65% NOT reached, no run beats alwaysDown net; v2 HC corrected; evidence historical mask0/no claim; refresh/tail; default live unchanged. See docs/RELEASE-NOTES-v1.0.92.md.

## Windows desktop app

**Installer (recommended):** `D-01-Cockpit-Setup-1.0.92.exe` (current version; 116,213,883 bytes, SHA-256 `4553350BEF4366E8E4E19F361F5918266D6CDCB8120C517F2E1B454DD92103E0`; see the [v1.0.56 release](https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.92) and [RELEASE-NOTES-v1.0.92.md](docs/RELEASE-NOTES-v1.0.92.md)). Per-user NSIS install under `%LOCALAPPDATA%\Programs\`, no admin, desktop/Start-menu shortcuts. The previous [v1.0.57 release](https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.57) (and v1.0.56, v1.0.55, v1.0.54) stays available for manual reinstall/rollback.

- **In-app updates:** after installing once, the update pill in the top-right title bar shows `v1.0.58 · up to date` / `new version vX · click to update` / `downloading xx%` / `restart to install`. Clicking downloads and restarts into the new version; models, cache, paper ledger and config in the state root are kept. No re-download/unzip is needed. Installed 1.0.56 updates directly to 1.0.57 (verified: 07:05:30–07:05:41 downloaded 100% → 07:05:42 installing → 07:05:52 restarted as 1.0.57, PID 33504 / CDG restart 38268; CUDA, `/health` and the 7-day live process were uninterrupted; see [RELEASE-NOTES-v1.0.92.md](docs/RELEASE-NOTES-v1.0.92.md)); installed 1.0.55/1.0.54/1.0.53 also reach 1.0.57 through the same channel. The older portable zip remains under `apps/desktop/dist/` and does not self-update.
- The app probes or reuses the YUANSHI service at `http://127.0.0.1:8787`; if absent it starts one with a local Python that has `torch`/`numpy` (bundled `runtime/yuanxi`; Python/torch are not bundled, and the window still opens if Python is missing).
- Shares the state root and ledger with the DSH plugin (`D01_STATE_DIR`, default `~/.dsh/d01-quant`); `YUANSHI_PYTHON` selects Python and `YUANSHI_DEVICE=cpu` forces CPU; the single-writer lock and read-only behavior are unchanged.
- The app only starts the service and does not change `yuanxi.engine`; train or switch the unified model with the repository scripts or a prepared demo state. Since 1.0.54 the 元始 tab has a "runtime & fallback" control and notices: GPU + `engine=yuanshi` by default, automatic CPU when there is no CUDA (the unified model still runs), and when the model has no valid signal it falls back to the classic rules (`rules`) or opens no new positions (`flat`) according to `autoFallback`/`fallbackEngine`; `engine=rules` selects the classic rules outright. Matrix, settings and notices: [`docs/RUNTIME-COMPATIBILITY.md`](docs/RUNTIME-COMPATIBILITY.md).
- Full notes, packaging, verification and limits: [`docs/WINDOWS-APP.md`](docs/WINDOWS-APP.md); demo: [`docs/YUANSHI-DEMO.md`](docs/YUANSHI-DEMO.md); release steps: [`docs/RELEASING.md`](docs/RELEASING.md); 1.0.58 changes: [`docs/RELEASE-NOTES-v1.0.92.md`](docs/RELEASE-NOTES-v1.0.92.md); 1.0.57 changes: [`docs/RELEASE-NOTES-v1.0.57.md`](docs/RELEASE-NOTES-v1.0.57.md); 1.0.56 changes: [`docs/RELEASE-NOTES-v1.0.56.md`](docs/RELEASE-NOTES-v1.0.56.md); 1.0.55 changes: [`docs/RELEASE-NOTES-v1.0.55.md`](docs/RELEASE-NOTES-v1.0.55.md); 1.0.54 changes: [`docs/RELEASE-NOTES-v1.0.54.md`](docs/RELEASE-NOTES-v1.0.54.md).

Release flow: bump `version` in `apps/desktop/package.json` → run `node build.mjs` in `apps/desktop` (refreshes `runtime/` and `runtime/yuanxi/`; `make-installer` does not run it) → run `node scripts/make-installer.mjs` → upload `dist-installer/D-01-Cockpit-Setup-<version>.exe`, its `.blockmap` and `latest.yml` to a new non-draft, non-prerelease GitHub Release. Full steps, checklist and troubleshooting: [`docs/RELEASING.md`](docs/RELEASING.md); mechanics: [`docs/WINDOWS-APP.md`](docs/WINDOWS-APP.md) sections 11–14.

---

## What you get

### Cockpit

Cockpit puts market, quant, market brain, events and experience under one top navigation. The run desk keeps status, equity, data freshness and the live entry signal visible. The legacy draggable split view is retained as a compatible layout inside Cockpit.

### D-01 Market

Three tabs — A-shares, crypto, futures — loaded on demand, refreshed every 30 s, paused while the page is hidden.

- **A-shares**: index cards, sector heat (leaders inside each box), advance/decline distribution, main-force flow, gain/net-inflow rankings, limit-up ladder, leading concepts, attribution.
- **Crypto**: majors, K-line (15m/1h/4h/1d), fear & greed, market cap structure, breadth, market-cap top 20, movers.
- **Futures**: equal-weight index of 14 US-stock perpetuals, market outlook, sector strength, full contract board (with annualized funding), movement monitor, single-symbol forecast (entry / stop / target / R:R / size per 10k U).

### D-01 Quant

Declare four boundaries for the round first: take-profit %, stop-loss %, duration, max trades. Press Start and the engine runs; it stops itself at the boundary, writes a review and suggests the next round.

- **Execution**: target-driven contract trading. Positions, equity, progress, signals and fill history are all on the panel; the stop banner names which boundary fired.
- **Trailing stop**: at 1R the stop moves to breakeven, then trails at 0.8R after 1.6R. On by default, configurable.
- **Risk monitor**: stops only when several bad signals coincide; a single breach freezes new entries for 45 minutes.
- **Market brain**: triggered passively while running, at a set interval, adjusting only four knobs (entry threshold, pause new entries, trailing tightness, per-symbol net-score nudge). It cannot touch positions or leverage, and every judgment is persisted and auditable.
- **Holding lifecycle**: positions older than the configured maximum send an IM notification first (WeCom / Feishu / Telegram and other connected channels) to give you a window to intervene; without intervention, they are force-closed at the deadline.
- **Evolution & experience**: trajectory graph, time river, experience cloud, rules and blind spots, experience validation; events and scenarios are auto-extracted, auto-confirmed and manually deletable.
- **Research lab**: one data fetch, two backtests — normal and reversed — compared side by side; also supports threshold parameter sweeps.
- **Costs**: every close records the round-trip fee, slippage and funding at fixed-point precision.

### Optional YUANSHI model bridge

D-01 uses three model families through a separately running YUANSHI model service: `engine=yuanshi` (one `538→384→192→3` network covering eight timeframes/horizons; default; old `engine=unified` is still read and normalised to `yuanshi`), `engine=mtf` (per-timeframe models; legacy) and `engine=ys` (the 43-factor, 1h-bar, 8h-horizon three-seed perps ensemble; legacy; matured outcomes flow back to train challengers). `engine=rules` selects D-01's classic rules and does not use model forecasts. The service only returns direction, expected return, upside/downside risk and relative size; accounts, risk, the paper ledger and execution stay in D-01.

- **Off by default**: `yuanxi.enabled=false`; `advisory` only records and displays forecasts, while `primary` lets the active model own direction for covered crypto perps (BTC/ETH/SOL/BNB). The market brain keeps veto / freeze / trail only and cannot flip the model.
- **Scripts**: `scripts/yuanshi-unified-train.ps1` trains all eight profiles in one run; `scripts/start-yuanshi-paper.ps1` starts the service and a headless paper runner (defaults: `yuanshi`, `auto` — 4h in the 171257 demo snapshot, 12h in the 17:26Z rerun — 1-bar horizon) and never changes `trading.mode` to `live`. `yuanshi-mtf-train.ps1` and `-Engine mtf|ys` remain legacy; `-Engine rules` selects the classic rules. The unified model uses the GPU by default (CUDA when available, automatic CPU when not — the unified model still runs on CPU; old `ys`/`mtf` stay on CPU) and caches history under `<state root>/state/yuanxi/cache/bars` (about 60 s first run, about 29 s on a cache hit). Runners refuse live mode and need the runtime lock.
- **Naming and fallback**: the engine name `yuanshi` and the model version `ys-unified-*` are separate names; the model version prefix, `kind:"unified"`, `/v1/unified/*` and the `train-unified` command are unchanged. Defaults: `engine=yuanshi`, `autoFallback=true`, `fallbackEngine=rules`. When the model has no valid signal, new entries fall back to the classic rules (`flat` opens no new positions; `autoFallback:false` does not fall back), and the model resumes automatically when a valid signal returns. Configure in the 元始 "runtime & fallback" controls or `POST /d01/api/yuanxi/config` with `{engine, autoFallback, fallbackEngine}`. Matrix and FAQ: [runtime compatibility](docs/RUNTIME-COMPATIBILITY.md).
- **Current status**: in the 2026-12-17 17:13Z demo snapshot, the unified model activated **`4h`, `8h` and `12h`** of eight profiles: `12h` acc≈0.5350 / `val_net_mean`≈+2.85e−4, `4h`≈0.5174/+4.86e−5, `8h`≈0.5342/+8.14e−5; `3m/5m/15m/1h/24h` are `rejected` and not tradable (24h has positive net but direction accuracy 0.4932 < 50%). **The passing set is not fixed**: a 17:26Z rerun from a clean state with no active model and a stale demo cache produced `ys-unified-20261217-172623` with only `12h` and `24h` passing (4h/8h failed this time) and `auto` picked 12h. The per-timeframe context MTF (legacy) passed only `12h`; the `ys` perps research result for Nov–Dec 2026 was negative. Single hold-out; 15m/5m still need work; auto-promotion and live trading are off; no return is promised.
- **Performance view**: the 元始 tab adds a "Unified model performance" card: GPU/CPU, version, architecture, input dim, an eight-timeframe table (accuracy, `val_net_mean`, `val_loss`, validation samples, trades, gate), and per-profile validation cumulative-return curve, training loss and low/high-volatility buckets.
- **Macro training room (1.0.55, research preview)**: the 元始 tab adds a "Macro training room · macro-enhanced model" card: a multi-source macro + 1D CNN research model with start-4h-train / quick-check / stop, live epoch, loss, val acc, high-confidence accuracy + coverage, per-profile table and online replay. It writes only `<state root>/state/yuanxi/macro/`, **does not change the online 171257 model or paper decisions**; **the 65% target was not reached** (real test overall 0.492–0.524, top-20% confidence 0.485–0.571, top-10% max 0.586, netMean all negative). See [YUANSHI-MACRO.md](docs/YUANSHI-MACRO.md).
- **Deploy & 7-day simulation account (1.0.56, separate research ledger)**: the macro training room can deploy the model and start a 7-day simulation, undeploy/start/stop it, and trigger a gated manual fine-tune. The simulation has its own `state/yuanxi/macro/live/ledger.json`; it is **not mixed with the main D-01 paper ledger, sends no real orders, and does not change the online 171257 model**. A real 7-day run is live (2026-12-17 19:14:52Z → 12-24 19:14:52Z): warmup replay produced 656 forecasts / 656 outcomes / 149 simulated trades, equity 100,000→93,410.26 (−6.59%), acc 52.13%, high-conf 51.96% @31.10% coverage (204); the first gated fine-tune was ACCEPTED (holdout 128; 0.5469→0.6953) and the deployed version moved to `ys-macro-ft-20261217-191516`. Warmup is historical replay and currently negative; the 7-day final result is unknown; the process does not self-restart and must be redeployed/restarted after 7 days. See [YUANSHI-MACRO-LIVE.md](docs/YUANSHI-MACRO-LIVE.md).
- **Main engine `engine=macro` (1.0.57)**: the macro model is now a D-01 main engine. Current main config: `enabled=true, engine=macro, timeframe=4h, horizonBars=1, mode=primary, autoFallback=false, fallbackEngine=flat, stalePolicy=flatten`; `universe=[BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT]`; `trading.mode=paper`. Main paper was reset to 100,000 with no positions/trades and a running session (about 07:06Z → 12-25 07:06Z; goals 999/999/168h/99999). The engine **only consumes macro live forecasts with `source='live'`** (warmup never becomes a main signal) and emits a signal only for high-confidence forecasts (`highConf && confidence>=0.1928419`) with `deploy.active`. Next 4h/8h boundary is 2026-12-18T08:00Z (16:00 local; grace to about 08:03Z); main paper consumes it on the following tick — actual results come from state. **Live trading is not enabled**: no exchange keys, `trading.mode=paper`, no real orders; the same `engine=macro` path is wired for live, but it must not be described as “live trading running/profitable”. The model-version area now shows the three unified models plus a macro group (deployed `ys-macro-ft-20261218-064452`; baseline `191405` archived, `ft-191516` archived); the unified effect card is hidden under `engine=macro`; macro versions have no unified promote button — deploy/fine-tune gate manages them. **65% is still not reached**; warmup is historical replay, the independent simulation is currently negative, and the 7-day final result is unknown. See [YUANSHI-MACRO-LIVE.md](docs/YUANSHI-MACRO-LIVE.md).- **Full model v2 and manual deploy/rollback (1.0.58)**: `engine=macro` now deploys the full `ys-macro-20261218-081830` (341 dims, 440,354 params; 133 Chinese calendrical/divination features, 45 multi-timeframe context, 17 derivatives, 30 extra macro; see [YUANSHI-ALL](docs/YUANSHI-ALL.md)). Real comparison: full overall 0.5193 / hc10 0.5649@15.6% / netMean −0.001864; base 0.51155/0.5446; no-cn 0.50875/0.5258; **65% is not reached, full is not uniformly better (base is slightly higher on hc20/hc30, full is weaker on 24h and more overfit), and the Chinese features have no scientific evidence**. The model-version area now lists four macro versions (full active; `191405`/`ft-064452`/`ft-191516` archived); archived rows offer “部署 / 回退到此版本”. Rollback is just deploying an old version (no separate rollback route); thresholds switch from the version sidecar (full .20618413; base/ft .1928419), the main engine uses it on the next tick and the loop on the next live boundary; a running loop is not restarted by deploy; full needs the new `live.py` (the old loop was manually stopped/started). Current loop run: 08:25:39Z→12-25 08:25:39Z, pid 42032; warmup is historical replay 656/176, equity 100,886.86 (+0.89%), acc 59.15%, hc 66.39%@36.74% (241) — full saw part of it during training, not a clean future out-of-sample result; evolution accepted 2 / rejected 1. Main paper remains 100,000 / 0 trades; the first 8 live forecasts at 08:00Z were all below threshold (highConf 0 / traded 0, not an error); the next 20:00 local / 12:00Z boundary is where full becomes effective — whether it opens a position is unknown. **Live trading is still not enabled** (no keys, paper, no real orders). The market/cockpit pages no longer show `v3.8.4`; Settings has a new 元始 entry; no-live/low-confidence/version-switch states are now grey notices rather than errors.
- **Live trading enabled (2026-12-18 16:35Z, after the user configured OKX live API keys — supersedes the earlier "live not enabled" state)**: `venue/test` -> `ok=true, env=live, simulated=false`; OKX real account **5.9788 USDT, 0 positions**. `capital.source='venue'` (actual equity, not the 100k paper capital), `trading.mode='live'`, `liveEnabled=true`, `okx.simulated=false`, `shadow=false`, `engine=macro`. The paper session (runId `8c2c4dfb…`, 100,000 U, 0 trades) was stopped manually at 16:35Z and backed up at `C:\deepseek-harness\pre-live-20261218`. **Live session `runId=47df0075-1b3c-416f-9c9d-9163cf1962a8` is running** with goals `{profitPct:999, lossPct:50, hours:168, maxTrades:99999}` (7 days, -50% stop; baselineEquity 5.98; 2x isolated unchanged; risk derisk active). First ticks: `reconcile.ok=true`, `recovery.blocked=false`, 0 orders / 0 trades / 0 positions. **No real order as of 16:37Z**: the full-model loop run (started 08:25:39Z, pid 42032) produces its next live 4h/8h forecast only at 12:00Z (20:00 local, grace ~12:03Z); the main engine can open only if `|p-0.5| >= 0.20618413` and the tick consumes it. **Small account warning**: ~5.98 U at 2x; OKX minimum notionals are about BTC 4.46 / ETH 1.43 / SOL 0.55 / BNB 4.32 U, so BTC/BNB may be skipped/rejected for insufficient allocation while ETH/SOL are more likely; the full 5.98 U can be lost; no profit guarantee. Real fills/slippage/fees are NOT fed back into experience yet. Screenshots `docs/demo/27-live-okx-session.png`, `28-live-yuanxi-full.png`.
Usage: [YUANSHI quick start](docs/YUANSHI-QUICKSTART.md) (Chinese) · [unified model](docs/YUANSHI-UNIFIED.md) · [macro research model](docs/YUANSHI-MACRO.md) · [7-day simulation & fine-tuning](docs/YUANSHI-MACRO-LIVE.md) · [runtime compatibility](docs/RUNTIME-COMPATIBILITY.md) · [releasing](docs/RELEASING.md) · [1.0.58 release notes](docs/RELEASE-NOTES-v1.0.92.md) · [demo](docs/YUANSHI-DEMO.md) · legacy: [`ys`](docs/YUANSHI-INTEGRATION.md), [multi-timeframe](docs/YUANSHI-MULTI-TIMEFRAME.md).

### AI takeover (MCP)

`packages/d01-quant/mcp/server.js` is a stdio MCP server that exposes the quant engine's read, compute and control surfaces to external AI (Claude Code, DSH, etc.).

- **Read**: capabilities, status, snapshot, history, brain report, strategies, portfolio, risk guards, context, events
- **Compute**: backtest, parameter sweep, signal transform, cost estimate, paper replay
- **Control**: request / renew / release takeover, submit brain report, submit / read decision, claim task, get / cancel job
- **Notes**: append research notes

27 tools. Run it with:

```bash
node packages/d01-quant/mcp/server.js
```

Tools are named `mcp__d01-quant__<tool>`. Takeover follows a `native → pending approval → active → paused` lease state machine and always requires human approval; decisions pass a deterministic risk gate, `live` is always rejected, and a model's self-reported confidence never buys risk budget. See [`packages/d01-quant/mcp/README.md`](packages/d01-quant/mcp/README.md) for the safety boundary.

---

## Support & community

If this is useful to you, a Star is appreciated. Questions and strategy talk are welcome in the Feishu group.

- **GitHub**: https://github.com/AeolusJack/d01-suite
- **Feishu group** (scan to join):

![Feishu group](docs/images/feishu-group.png)

- **Sponsor** (USDT on-chain, BEP20, minimum 0.1 USDT):

```
Network: BNB Smart Chain (BEP20)
Address: 0xfE309e458bbd7227b41197Ea4Aa2E8BF8aEfb50F
```

![BiyaPay USDT](docs/images/biyapay-usdt.png)

---

## Screens

**A-shares: sector heat, leaders, flow, sentiment, attribution**

![A-shares tab](docs/images/market-radar-cn.png)

**Crypto: majors, K-line, sentiment, market-cap board, movers**

![Crypto tab](docs/images/market-radar-crypto.png)

**Futures: composite index, sector strength, funding, forecast**

![Futures tab](docs/images/market-radar-equity.png)

**Quant: target, run, auto-stop, review**

![Quant panel](docs/images/d01-quant.png)

---

## Version and updates

- The version lives in the root `package.json` (currently `3.4.5`); the macOS app version lives in `apps/desktop/package.json` (currently `1.0.6`). Releases are tagged `vX.Y.Z`, history in [CHANGELOG.md](CHANGELOG.md).
- The badge in the panel's top-right shows the locally installed version, the latest GitHub commit and that commit's `package.json` version. When behind, an Update button appears.
- Update goes through DSH's `updateBundle`, the same path as manual updates in the plugin manager. The first update pins the install from the branch to a specific commit.
- Roll back by pinning the spec to that commit: `git+https://github.com/AeolusJack/d01-suite.git#<full commit>`.

---

## Design notes

**The board is ordered by how you read the market, not by data source.** Sector strength → leader position → flow direction → sentiment → attribution. Every block shares one visual language (red-up/green-down, sector heat, horizontal flow bars, hand-written SVG).

**Attribution is computed.** The sentiment score is a weighted, clipped value (−100…100); every number comes from the same snapshot, so the chart and the explanation cannot contradict each other. Formula in [`packages/market-radar/docs/DETAIL.md`](packages/market-radar/docs/DETAIL.md).

**Quant is about knowing when to stop.** Each round declares four boundaries and stops itself at them, writing a review and next-round suggestions. The risk monitor stops only when several bad signals coincide.

**Data credibility first.** Crypto uses a three-level fallback (`Binance → OKX → Gate`) with an independent circuit breaker per source (5 consecutive failures → 60 s open), replays the last good snapshot and marks it `stale` on disconnect. The gainers board filters micro-cap noise; on broad up days it shows nothing rather than padding with the smallest losers.

---

## Network and proxy

Node's `fetch` ignores the system proxy, so the plugin probes: `MARKET_RADAR_PROXY` → `HTTPS_PROXY` → `ALL_PROXY` → `127.0.0.1:7897 / 7890 / 10809`. It falls back automatically and remembers the choice; `/market-radar/api/health` shows the proxy state.

- `api.binance.com` returns 451 in some regions; market data goes through `data-api.binance.vision`
- Works without a proxy too: try proxy first, then direct, and report both errors
- A short upstream outage does not blank the page: successful responses are cached for 6 hours and served as `200 + stale` with an age label
- Eastmoney needs `Referer`, Sina needs `Referer` + GB18030 — handled on the Host side

Full source list in [`docs/DATA-SOURCES.md`](docs/DATA-SOURCES.md).

---

## Layout

```
d01-suite/
├── package.json               # bundle manifest: dsh.bundle.patch + dsh.client
├── cordis.patch.yml           # three plugin rows: d01-suite / market-radar / quant
├── host.js                    # bare row host: lets dsh.client enter the browser graph
├── client.js                  # generated browser bundle (do not edit)
├── scripts/bundle-client.mjs  # generator + --check
├── scripts/yuanshi-*          # YUANSHI service / training / paper-runner wrappers + yuanshi-control.mjs
├── icon.svg  locale/{zh,en}.json
├── README.md / README.en.md / CHANGELOG.md / LICENSE
├── compatibility-matrix.json  # DSH/Node/upstream commit matrix
├── docs/                      # CORE-DESIGN / ARCHITECTURE / WINDOWS-APP / YUANSHI-* / PROGRESS ...
├── apps/desktop/              # standalone macOS app (Electron, reuses host/UI)
├── tests/                     # 411 regression tests
└── packages/
    ├── cockpit/               # cockpit client source (split screen, signal strip, research, agent, about)
    ├── market-radar/          # panel "D-01 Market"
    │   ├── index.js           #   host: routes/cache/aggregation/attribution/breakers
    │   ├── source-state.js    #   per-source circuit breaker
    │   ├── equity.js / macro.js / update.js / net.js
    │   └── client.js          #   client source
    └── d01-quant/             # panel "D-01 Quant"
        ├── index.js           #   host: /d01/api/* routes
        ├── assets/            #   Feishu group / sponsor QR codes
        ├── client.js          #   client source
        ├── mcp/               #   MCP stdio server (27 tools)
        └── quant/             #   engine modules
            ├── yuanxi/        #   YUANSHI bridge: unified / ys 8h / mtf multi-timeframe; collect / protocol / cache / learning (off by default)
            ├── engine.js / paper.js / risk.js / execution.js / archive.js
            ├── session.js / config.js / paths.js / runtime-lock.js
            ├── strategies.js / user.js / library.js / notes.js / export.js / importer.js
            ├── backtest.js / paper-run.js / signal-transform.js / lifecycle.js / holding-policy.js
            ├── cost.js / control.js / agent-db.js / agent-control.js / decision.js
            ├── dataset.js / providers.js / venue.js / venue-okx.js / llm.js / context.js
            └── ...
```

Runtime state lives in the user home directory at `~/.dsh/d01-quant/state/` (override with `D01_STATE_DIR`), never in the plugin directory — upgrades and reinstalls do not lose keys, the paper ledger or a running round. The archive directory (default: `archive/` under the state directory) holds history, notes, strategy source and exports.

---

## Development

- Host side has no build: edit `packages/*/index.js`, reload the plugin row;
- The browser side is one artifact: edit `packages/<pkg>/client.js` → `node scripts/bundle-client.mjs` → wait for Client HMR;
- Checks: `npm run check` (bundle --check + node --check) + `npm test` (411 tests);
- Debug endpoints (read-only, anonymous): `/market-radar/api/health|caps`, `/d01/api/health|snapshot|session|execution|catalog|archive|about|caps`;
- Release: bump `package.json` `version`, update `CHANGELOG.md`, commit, `git tag vX.Y.Z && git push --tags`, write the GitHub release notes.

---

## Boundaries and disclaimer

- Market data comes from public endpoints, read-only. No account, position or login state is touched, and no API key is needed.
- Live ordering on the quant side uses your own exchange key; risk and compliance are your responsibility. The key only needs contract-trading permission — do not enable withdrawals.
- Attribution and forecasts are rule-based factor weighting, not statistical fitting and not news/fundamentals. They describe relative positioning and risk parameters, not a return promise, and are not investment advice.
- Pre-IPO contracts (OPENAI / ANTHROPIC / OURA / MOONSHOT) have no listed equity to compare against, so basis and funding are more prone to distortion.
- The eastmoney limit-up pool only has same-day data on trading days; on holidays it returns the previous trading day.

## License

[MIT](LICENSE) © 2026 AeolusJack

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
