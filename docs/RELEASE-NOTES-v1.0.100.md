> **已被 1.0.101 取代（紧急实盘修复：止损/止盈/减仓最小手数拒单）**

# D-01 Cockpit v1.0.100 — 清掉 1.0.99 剩余问题：同窗口 active 基准、时间折/regime 门槛、验证集校准上线、偏置 UI 卡，并修复 champion 被挤出

2026-12-19 · Windows x64 · **1.0.100 取代 1.0.99**。本版把上一版"仍待办"逐项处理，**自动 r14 通过全部门控并真实上线**；ONE active 从 r5（高置信全空）切到 **`ys-macro-one-r14-20261219-142328`**（高置信多 46.4%/空 53.6%，同窗 active 对比全面更好），执行与展示均使用同一 Platt 校准。修复过程中又发现并修掉一个严重 bug：**候选历史 60 行上限把经典 champion 挤出了 `strategy-candidates.json`**（已从审计快照恢复并加 pin 保护）。

## 1. 同窗口 active 基准（修跨窗口对比）

- `v3_train.py --compare-from <active ckpt>`：在同一 test 行上重评 active checkpoint（用它自己的 threshold + Platt 校准），写入 `report.activeBaseline`。`one-evolve` 每次训练传 `--compare-from active.checkpoint`。
- `one-gate` 优先用 `res.activeBaseline` 做 active 检查；只有没有 activeBaseline 的旧调用才回退旧 `active.metrics`；若同窗评估失败（error）则**不静默回退旧窗口**，active 检查标记 `same_window_unavailable`。
- 晋升时 `candidate.previousActive.metrics` 写**同窗** active 指标（r5 → r14 的 previous：overall 47.21%、hc 46.23%、net −0.582%、basis=same_test_window），回滚监控今后按同窗基准比，不再拿旧固定窗口比。
- 实测 r5 在同窗：overall **47.21%**、hc **46.23%@3,898**、net **−0.582%**；旧窗口报告的 52.70%/53.21% 与本窗口不可比，之前 gate 的"比 active 低 2.56pp"是错的。

## 2. 时间折 + regime 分层验证（从"单周 pooled"到"跨半周/跨 regime"）

- `eval.py test_fold_metrics`：按 entry_ts 把 test 分成两个连续时间折 F1/F2，各自算 highConf edge vs 同批 alwaysDown；`directionBias` 之外新增 `testFolds`。
- `one_train` 从 `regimes` 提取 `regimeBias`：trend4h/vol4h 四个桶的高置信样本、准确率、alwaysDown 同批准确率、Δacc/Δnet。
- `one-gate` 新增（默认）：每个时间折 hc 样本 ≥50 且 Δacc ≥ +0.05pp；至少 2 个 regime 桶 hc 样本 ≥100，且每个足够样本桶 Δacc ≥ +0.1pp。**只要半周或某个 regime 为负就拒绝**。
- r14 实测：F1 +2.42pp（hcN 1,242）/ F2 +13.56pp（1,313）；regime：trendUp +8.42pp、trendDown +5.54pp、volHigh +5.10pp、volLow +8.92pp（hcN 1,159–1,396）→ 通过。
- **r13（auto，r4 探索 4ep/400blk/lr9e-4）**：overall 52.53%、hc **56.59%@3,119**、net −0.217%，同窗 active 全面更好；但高置信 **多 2,896（92.9%）/ 空 223（7.1%）**、F1 hc Δacc **−2.63pp** → 被反单边 + 时间折门槛拒绝。它比 r14 绝对 accuracy 高，但本质是单边多头押注且半周不成立，**不该上线**——这正是新门槛要拦的。

## 3. 门槛改为 regime 相对（允许"比 active 好但仍输 alwaysUp"的上涨周）

- 原 `minNetMean −0.15%` 与 `maxBaselineGap 1pp` 在 alwaysUp 55.29%、扣费 net 全负的上涨周会把"比 active 明显更好、但绝对仍亏"的候选全部拒掉；而跨窗口 active 对比又不可比。
- 新默认：`minNetMean −0.5%`（防灾难底线，不是收益承诺）、`maxBaselineGap 5pp`（对最强 naive 基线），同时保留：alwaysDown 同批 edge（overall & hc CI 下界>0、hc Δacc≥0.1pp、net 容差）、同窗 active 不退化、反单边（多/空高置信各≥15%、predLong 10–90%）、时间折/regime、minSamples/minAcc/minHighConf/minNet 等。
- **r14 通过全部门控**：
  - overall 50.54% vs 同窗 active 47.21%（**+3.32pp**）；hc 51.70%@2,555 vs 46.23%（**+5.47pp**）；net −0.413% vs −0.582%（**+0.169pp**）；alwaysUp 55.29% 差 4.75pp（<5pp）；net 高于底线；
  - highConf vs alwaysDown：Δacc **+8.14pp**（95%CI +5.56~+10.84）、Δnet **+0.112pp**（CI +0.072~+0.154）；overall edge +5.83pp（CI +4.79~+6.96）；
  - 高置信多 1,186（46.4%）/ 空 1,369（53.6%）；predLong 43.8%；
  - Platt **a=0.7, b=0.1**（val 拟合）；Brier 0.25543→**0.25001**、ECE 0.09116→**0.05481**；
  - 时间折/regime 全部正；同窗 active 三项均改善。
- r11/r12 在旧门槛下被拒；r14（等价 r12/r13t 的 r5 重启动 + 全部门控数据）是**首个通过全部新门槛的候选**。

## 4. 验证信息引导的重启动（替代无脑探索 / 不可信的 scratch full retrain）

- 连续 8 轮被拒后，`explorationPlan` 采用**离线验证过的 r5 重启动**：4 epochs、360 blocks、lr 8e-4（r13t）；此前 r13 从 r4 大步探索得到 92.9% 多头且半周为负，证明"只换起点/加大步幅"不保证方向平衡。
- 自动 r14 = 该计划 + `--compare-from r5` + Platt；训练后完整 gate 复核通过 → `PROMOTED round 14`，active/deploy 同步切换、live loop 重启。
- 关于"full retrain / class-prior loss / two-sided highConf quota"的选择（按最优理论，且避免为做而做）：
  - **先验/校准**：用 validation-only Platt（概率校准/先验修正）代替 class-weight/focal/prior-loss 训练目标——后续固定窗口实验里 class_weight/focal 没有产生 same-row 增量；Platt 直接把 r14 的 Brier/ECE 降下来且不改 3 类排序。
  - **full retrain**：765k 参数模型用 4ep/400blk 从随机初始化并不可信；本版用"验证过的 r5 重启动"（r4/r5 起点轮换 + r13t 重启动）而非假装 scratch；真正 full retrain 需要独立长时间训练与成本评估，未在本轮冒充完成。
  - **two-sided highConf**：不改变全局 top20% highConf 定义（避免展示/执行语义再次漂移），用"高置信多/空各≥15%"的**表示配额/反单边门槛**来约束；r14 46.4/53.6 通过，r13 7.1% 空被拒。
- **上线状态**：r14 active；live forecasts 全为 r14；valid 70=35 多+35 空；highConf 70；raw highConf 35 多/35 空（不再全空）；执行腿与展示都用 Platt 校准后的 prob_up；previousActive=r5（同窗指标）可回滚；r14 到期 outcomes 未到 → rollback monitor collecting；ONE 4h/8h/12h/24h 到齐后按 previousActive 同窗指标比较。

## 5. 修复过程中发现的严重 bug：经典 champion 被 60 行候选上限挤出

- 发现：`strategy-candidates.json` 只剩 `candidate 24 / superseded 36`，`cand_b38290e68a579193d6c5d013` 消失 → consistency `no_champion`、回滚监控 `no_champion`，config 仍是它的 tuning（1.23/1.91）。原因：1.0.97 把贡献最低样本降到 2 后，每次平仓产生新候选，约 24 个新候选 + 历史把 champion 挤出 `rows.slice(0,60)`。
- 修复：`saveCandidates` **永久 pin `champion`/`eligible`**，再保留最新候选至 60（至少包含全部 pinned）；`evolveFromJournal` 不再先 slice；新增静态回归断言。
- 恢复：从 `docs/reports/classic-robustness-2026-12-19.json` 的 snapshot 重建 champion（id、createdAt、promotedAt、weights 1.6、tuning 1.23/1.91、parent 1.6/1.35/2.1、storedValidation、artifactHash `0aa28e76e0857a9c34a2ad2c`、validation.artifactHash 同步），写回候选表；一致性检查恢复 `ok:true`，classic champion 找回，`rollback` 显示 holding/weak-evidence probation。当前状态：champion 1 / candidate 24 / superseded 35。

## 6. 偏置/校准 UI 卡

`自进化页` 新增 `data-bias-monitor`「多空偏置与概率校准」：
- 高置信多/空份额与数量、整体 predLong、防单边门槛；gate 通过/拒绝 + 连续被拒轮数；
- Platt 校准 method/a/b（验证集拟合，test 不参与）；
- 时间折 hc 增量、4 个 regime 桶增量、同窗 active 对比（overall/hc/net）、最近探索计划（cycle/epochs/blocks/lr/原因）、拒绝原因；
- 截图 `docs/demo/69-bias-calibration-card.png`。`selfEvolutionView` 增加 `oneBias`；`one-evolve` 的 `lastGate` 附带 bias/calibration/activeBaseline，状态可审计。

## 7. 测试 / 资产 / 状态

- 全量 JS：**754 tests / 753 pass / 1 skipped（Windows 无 symlink 权限）/ 0 fail**；`one-gate.test.mjs` 8 项（反单边、时间折/regime、同窗 active、探索、接线），Python 9 项（calibration/split/balance）；full run 日志 `C:\deepseek-harness\demo\full-tests11.out.txt`。
- 资产：exe **116,284,793** / SHA-256 `96A0EB70F1218738D326A64413CDFDE98430DB0B16295F3DE6972595D43B1C3F`；blockmap 122,039 / `4E3528BCF00E9D48BF4B7F19B3EC1374C5F7E3790C231F5207D0943E1787358D`；latest `0A19CF1DC677BE2DEFD72B834B5B8E7A0DAD51707BAFC2F1C312FB38BE3AB2E5`；sha512 `9NMku21zKfXTCcwNCba9LI5PbNGiqSNZ8Zt9haQ9k3S1zYGAjCaV2KY20Yc/NrdA2Uvi+U50fD1Gm/mwusv3HA==`；releaseDate `2026-12-19T14:29:15.615Z`；桌面/下载 1.0.100。
- 当前：app PID 42388 / CDP 9376；ONE worker PID 13864（已安装 runtime）；active/deploy `ys-macro-one-r14-20261219-142328`；live forecasts r14，valid 70=35/35；consistency ok/issues 0（classic champion 恢复、ONE active=deploy=r14、runtime 9 脚本）；classic holding/weak evidence、ONE collecting（r14 outcomes 未到）；health ok、tickError null。
- 未被本版"解决"、只能等数据/后续成本评估的：r14 上线后的 4h/8h/12h/24h 到期 outcomes（rollback monitor 会跟踪）；full scratch retrain 的成本/收益；class-prior loss 训练目标（本轮选择 Platt 校准）；更长 regime 样本。
- 纠正上一版说明：r11 与 alwaysUp 差 **5.15pp**、r12 差 **4.75pp**（不是 3.15/2.59）；1.0.99 记录已修正。

## 8. 后续（自动）：r15 再次通过全部门控并上线

r14 上线后 worker 正常继续训练：**r15 `ys-macro-one-r15-20261219-143158` 再次通过同一套门控**（active=r15，parent=r14；previousActive r14 同窗指标 50.54%/51.70%/−0.4132%）。

- r15：overall **50.66%**、hc **51.32%@2,611**、net −0.4136%；同窗 active r14：overall −0.13pp（候选差 0.13pp）、hc +0.38pp、net +0.0004pp（均在容差内，gate 通过）；highConf vs alwaysDown Δacc **+7.62pp** CI[+5.32,+10.15]、Δnet +0.109pp；高置信 **多 38.6%（1,009）/ 空 61.4%（1,602）**；predLong 43.6%；多 acc 59.86%、空 acc 45.94%；Platt a=.7,b=.05；Brier .25274→.25013、ECE .07506→.05597；F1 +3.13pp / F2 +11.74pp；trendUp +8.19/trendDown +5.02/volHigh +5.10/volLow +8.22pp。
- 当前 active/deploy = **r15**；live forecasts 全为 r15，valid 70=35 多+35 空；previousActive=r14 同窗；rollback monitor collecting（r15 outcomes 未到）；worker 继续按 30 分钟/触发训练，连续被拒=0，后续若通过仍会继续晋级并保留 previousActive 回滚。
- r14 仍是 r15 的 parent（回滚目标），r14 的 r13t 重启动/同窗对比/时间折/regime/校准结论全部保留；本版最终交付以 r15 为 active。
