> **已被 1.0.109 取代（在线自适应调权/反事实调止损止盈/真实权益自动停盘/12h 迟到/51603 冷却）**

# 1.0.108 — 止血 + 学会失败 + 打破 trial 死循环（数据依据版）

> 这一版不是“保证盈利”的版本，而是把 24h 实测数据里已经证实的失血点、错误统计、失忆与死循环一次修掉，并把不能证明的模型挡在实盘之外。

## 0. 先说清现状（2026-12-21 03:1x +08 实测）

| 账本 | 真实情况 |
|---|---|
| OKX 实盘真钱 | 权益约 **4.38U**；累计约 **-25.1%**（不是页面上的 -8.2%）；当前 3 个小仓 |
| 主账本（镜像 live） | 4.68U；310 条平仓事件里 **172 条是 `risk-derisk` 部分减仓**；完整回合 138（胜 15 / 负 68） |
| 500U 自动训练影子 | +10.22U（+2.04%），175 个完整回合，胜率 52.6%；但 **费用约 57U**，利润几乎全部来自经典多头 AAVE 等少数品种；t≈0.26、bootstrap 95%CI [-67.7,+87.1]，**统计上不显著** |
| 旧 UI 胜率 7.4% | 把 172 条 partial 减仓 + 2 位小数舍入（tiny 仓 PnL 被舍成 0.00）混进 310 条交易算出来的**假数字**；完整回合真实胜率约 31% |

**实盘亏、模拟微利的最大结构性原因（不是玄学）**：
1. **live 独有 risk-derisk 凌迟**：回撤≥2.5% 后每 15 分钟把所有持仓砍半，172 次；“target” 平均毛利只剩 +0.002U（paper +2.53U）。影子完全不执行 derisk，A/B 根本不可比。
2. **balance 数学死锁**：`maxSideSharePct=30 + maxNetExposurePct=10 + minBalancePositions=2 + 市场配额 5%`，2–3 个仓时多空两边同时超标 → **63/63 个信号被拦**；live 02:41、paper 18:19 后无新开仓，“展示不动”的直接原因。
3. **小账户风险预算 11.5%/笔、保证金占用 45–82%**；5x 杠杆下 3 个仓就吃满，接不到 AAVE/ALLO/APT 等盈利信号；39/174 开仓被最小手数拒绝（SPY/QQQ/O/CLUS），27/116 成交手数超计划 1.25 倍。
4. **止损/止盈 0.25% / 0.8R vs 往返成本约 0.13–0.15%**：盈亏平衡胜率约 78%，实际胜率 31%。
5. **ONE 无 edge 却 trial 上线**：r74 gate 12 条失败仍 trial；高置信 150/150 全空；交易用 12h 但 r74 的 12h 高置信 0 条；r61→r68→r69→r74 每 ~2h 被下一次 trial 覆盖，rollback 门槛 4h 永远到不了；`outcomes.jsonl` 自 12-18 起没有新行，回滚监控是瞎的。
6. **学习闭环断掉**：review 只在 session stop 生成且只看 recent 12（94 笔→说 12 笔）；当前轮 24h+ 无 review；23 条候选经验 12 条证伪后 1h 内删除，0 晋级；验证器忽略 `testSpec.regime`，把 regime 假设按全局策略判；`metrics.validation.validated` 结构性永远 0；经验从未进入交易。
7. **展示冻结**：进化/经验云首次加载后不轮询；经典卡只显示旧文件序前 5 个；`stale:55`/`watching` 幽灵字段；`accepted=24` 把 19 次 gate + 5 次 trial 混在一起；权重每 5 分钟写一条相同的 0.65/0.35 灌满 history。

## 1. 本轮修了什么

### A. 先止血（实盘）
- **实盘小资金保护**：`risk.minLiveEquityUsd=50`。实盘权益 < 50U 时**只禁止实盘新开仓**，已有仓位仍按止损/目标/止盈退出；500U paper shadow 继续训练。`/live/account`、`/session` 暴露 `liveGuard` 原因；`not_executed` 明确写原因。
- **取消 live 独有的反复 derisk**：`risk.negative.action` 默认改 **freeze**（冻结新开仓，不减仓）；若显式选 derisk，则 `riskEpisodeGate` 只允许**每个回撤台阶/每会话一次**（默认 5pp 一档、最多 2 次、冷却 60min），回撤恢复到阈值一半以上才重新武装；绝不再每 15 分钟砍半。
- **解除 balance 死锁**：代码钳制 `maxSideSharePct≥60`、`maxNetExposurePct≥30`、`minBalancePositions≥4`、单市场配额≥25%，并把线上 config 的 30/10/2/5 迁移到 70/60/4；3 仓不再全部拦。
- **成本/盈亏比纠偏**：默认 `fees.takerBps=5`（OKX 实测 5.00bps）；`trendAlign` `stopAtrMult 1.5 / target1R 2.0 / target2R 3.0`（线上 config 同步迁移）；**默认关闭 flip**（`exitPolicy.allowFlip=false`）——paper 32 笔 flip 净 -8.45U。
- **小账户风控**：保留实盘保护；修改不会让 $4 账户继续以 11.5%/笔 + 高保证金开新仓。**未充值到 ≥$500 前，实盘只减不加**。

### B. 统计/复盘/自动训练（先把“命中率”算对）
- 新 `quant/trade-stats.js`：`isPartialClose`、`fullCloseTrades`、`tradeNet`（按 entry/exit/qty+costs 精确重算，兼容旧 2dp 数据与测试 fixture）、`summarizeTrades`（wins>0 / losses<0 / breakeven 单列，**不再把 0 当亏**）。
- `paper.summarise`：`trades/fullTrades/wins/losses/breakeven` 只算完整回合；`partialCloses/partialPnl` 单列；费用/换手覆盖全部现金流；`recentTrades` 只给完整回合；`byInstrument` 只用 full。`closePosition` 的 pnl/费用保留 4 位小数（不再把 tiny 仓抹成 0.00）。
- `buildReview`：用**整轮全部 full trades**（不再 recent 12）；含 wins/losses/breakeven、partial 单列、fees、bySide/bySymbol/byRegime/byStrategy；`reviewedAt/reviewKey/periodic` 字段，供周期复盘去重。
- **周期复盘**：主账本+影子每 30 分钟（或每 ≥8 个新完整回合）在运行中生成 interim review，不必等 64h 会话结束；`captureReview` 用 `reviewedAt` 作事件 key，不再被 run+start 覆盖；`auto-distill` 同时消费主/影子 review。
- `memory/metrics`：closes 只取完整回合；`closesIn` 排除 `risk-derisk/risk-lock`；PnL 用 `tradeNet`；`validation` 的 due=创建>1天的 cohort、resolved=有裁决、validated=通过；新增 falsified/expired 计数。`review coverage` 随周期复盘恢复。
- **autotrain 隔离**：dual 模式下 live 调用 `adjustRisk=false`，只镜像权益/持仓/峰值，**不写 journal、不跑回撤/目标/降 riskScale**；只有 paper shadow 调 risk，且要求 **6h 窗口 ≥8 笔完整回合**；`riskScale` 不再被单笔 -0.01U 砍。修复 200 条环形 journal 淘汰时 `journalOffset` 未左移（之前“当前训练”丢掉最老 32 条）。
- `not_executed` 原因补齐：balance block / 市场配额 / 亏损保护 / 实盘资金不足 / 强制入场被闸/持仓上限等，不再 233/233 全是“待核对”。

### C. 失败经验/经验命中：从 0 到可见、可用
- **新 `memory/failure-lessons.js`**：持久化 `state/failure-lessons.json`（去重、计数、14 天窗口、上限 120）+ `state/loss-guards.json`（4h 有效）。
  - 证伪/过期经验在删除前先写成**失败教训**（scope/regime/证据/Δ期望/样本）；`autoEvolveExperiences` 默认 `failedKeepHours=168`（7 天），expired 不再当轮无条件删；`auto-evolve` 结果返回 `failureLessons`。
  - 从主+影子**完整回合**（非 partial）聚合亏损标的/regime/方向 → 失败记忆 + **亏损保护**：例如 AEON 18 笔 -32.8U；引擎每 tick 读取，暂停已知亏损标的和 `regime×方向`（默认 4h，自动过期）。
  - 失败记忆进入 `/memory/evolution`、`/memory/summary`、`/memory/failure-lessons` 与 UI “失败记忆与亏损保护”区；`failureLessonsPromptText` 可供 coach/brain 注入。
- **经验验证开始真的按假设测**：`backtest` 返回 `byRegime`；`validateExperience` 在 `testSpec.regime` 存在时只比较该 regime 的正反期望；修复 `distillReview` 把“总 pnl”当“平均每笔”的错误，生成**具体 regime / 盈利标的**候选（最多 4 条）并 12h 去重；亏损簇不再伪装成“可验证正向经验”，而是进入失败记忆。
- 现在失败经验**保留 7 天**（可在失败记忆长期留存），不再“证伪即删、0 经验”。

### D. ONE：不再用失败 trial 覆盖 active
- **实盘周期门控**：`one-gate` 新增 `liveProfileCheck`——必须 `config.yuanxi.timeframe` 对应 profile（当前 `12h|1`）独立满足样本≥300、acc≥50%、hc≥50%、hc 样本≥50、**扣费后净收益>0**、扣费命中率≥50%；`one_train.py` 输出每个 profile 的指标。r74/r81 的 12h hc 47.6%、net -0.11% → 不再具备上线资格。
- **trial 锁**：`one-evolve` 在 `active.trial` 期间不再 trial 覆盖；下一轮只把候选入池/拒绝，`lastTrial` 只记真实 trial，`lastTrialAttempt` 另列；`consecutiveRejects` 不再因 trial 成功清零而让下一轮回到同分布 warm-start 重复。
- **trial 基线/回滚**：trial 的 `previousActive` 与 `trial.baseline` 指向**最近的安全非 trial**（不是上一个 trial）；`rollbackOneActive` 恢复 baseline。`rollback-monitor` 增加 **4h 超时保守回滚**（无到期 outcomes/确认证据 → 回安全基线），并在版本变化/trial 开始/超时时写 history；不再出现“trial 永远等不到 4h 就被覆盖”。
- **当前 r74 已人工回滚到 r34**（最后一个 gate 通过的安全基线），之后 trial 不再覆盖；只有 12h profile 真正过门控的候选才可能上线/试跑。
- 计数/展示：evolution round 加 `promotion: gate|trial|none`、`gatePassed`；`self-evolve` 拆 `gateAccepted / trialPromoted / rejected`；ONE 卡/自进化页明确 “TRIAL（未过门控）”“候选 holdout 指标≠实盘”“最近 gate 不是 active 的 gate”。
- 说明：`live_v3` 仍未产出新的 ONE outcomes；本版**不伪造 outcomes**，改用 4h 超时 + 实盘周期门控 + 人工回滚保证安全。outcomes 生产化仍是已知缺口（见 §4）。

### E. 经典 / 自进化展示
- **重叠窗口去重**：`classicCumulative` 对新审计（带 `windowDiffs/windowPass/windowStarts`）按唯一 4h 窗口起点合并，`distinctWindows` 才作数；旧无明细 attempts 不计入 pooled 证据（不再 6–8 个窗口说成 36）。
- `strategy-evolve`：pin `rolled_back`，历史回滚不再被 60 条上限挤掉；`auditAttempt` 保存 per-window 明细。
- `classic-evolve`：初始化 `stale=0/watching=[]/robustnessFailures=[]` 清幽灵；`note` 写下次审计/验证时间与本轮“仅检查、无到期”说明；history 保留 200；`/evolution/classic` 按 active 优先、challenger 按 due 排序，带 attempts/nextAuditAt。
- `self-evolve`：只有真实数值变化或 trialCap 状态切换才写权重 history，连续重复去重；`mode='trial-cap-classic-heavy'` + `targetMode`；rollback history 取最近多类事件并排序；`weightsHistory` 不再 80 条同值。
- 页面：经典卡展示 10 个（不再只 5 个）；ONE 卡/自进化卡显示 trial/previous/实际 active 指标；回滚说明更新；`/memory/evolution` 30s 自动刷新；失败记忆/亏损保护区；`/session` 明确 primary/live 两本账与 `liveGuard`。

## 2. 测试/资产

- 全量 JS：**775 tests / 774 pass / 1 skipped / 0 fail**；新增 `tests/learning-profit-108.test.mjs` 7 项（partial 分离、review 全量、balance 死锁、失败记忆/亏损保护、经典去重、safer defaults）。
- 版本 1.0.108；构建/安装/发布资产见 `docs/RELEASE-NOTES-v1.0.108.md` 与本轮最终报告。

## 3. 给用户的下一步（不另开一轮，就在当前运行策略内）
1. **先不要充值/继续实盘**：`liveGuard` 已在 4.38U 时阻止新开仓；让已有 3 仓按止损/目标退出；把 500U 影子当成唯一训练场。
2. 观察 1–2h：`/session` 的 `stats.trades` 应只缓慢增加完整回合，`partialCloses` 不再暴涨；`/api/memory/summary` 的 `failureLessons`、`lossGuards` 应有内容；`/memory/evolution` 应出现新周期 review（30min 一条）。
3. 若仍要继续实盘：至少充值到 **≥$500**，并把 `risk.minLiveEquityUsd` 调到你能承受的规模；当前配置在 500U 下每笔风险约 1–2%、单笔名义约 50%。
4. 策略层面：**不要指望当前 ONE 或经典立刻转正**。目前 shadow 的 +2% 不显著、依赖 AAVE 单品种；我们已用亏损保护剔除 AEON 等亏损簇、关闭 flip、提高目标到 2R/成本 5bps、解除 balance 死锁。等 300+ 独立完整回合后再判断是否有可复制 edge。

## 4. 仍未解决 / 必须诚实说明
- **ONE outcomes 生产化**：`live_v3.py` 仍不写 `outcomes.jsonl`；本版用 4h 超时+门控+人工回滚替代；若要真正按模型预测结果回滚，需补 live_v3 的到期 outcome reconciler（下一步最高优先）。
- **经典权重 1.6 仍未变**：不是缓存，是 0 个候选通过稳健性审计；去重后不会再因重叠证据误晋级，但也可能更久没有新权重。当前盈利改善来自成本/风险/亏损保护/去死锁，不来自经典权重变化。
- **shadow 仍无 live 滑点/最小手数/拒单；paper 仍计 mark 价**；真实 A/B 需等 balance/risk 修复后再跑 ≥300 笔。
- **资金费**：paper 仍只对 BTC/ETH 等有 fundingApr 的标的计提，CAP/CLUS 长持资金费未计入；live 也无 OKX funding bill 对账。
- **实盘台账 vs OKX 差 ~0.30U**（4.68 vs 4.38）：入场取整超买（1.72×）、平仓滑点、5bps 实际费率尚未完全反映到镜像账本；本版没重写 live 记账/对账。
- **ONE 12h 预测迟到中位 11.8h**：`live_v3` 仍会写晚到预测；本版用 12h 门控挡住模型上线，但没有修 live_v3 的产出时机。
- **order-settlement PIUSDT 19 次取消重试**：未修；liveGuard 生效后不会下新单，但充值/恢复实盘前需修。
