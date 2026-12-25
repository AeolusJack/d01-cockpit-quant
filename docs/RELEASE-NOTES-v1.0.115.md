> **已被 1.0.116 取代（ONE 改为全量 8404 训练块 + 4h 周期；gates/trial 修复继续生效）**

# 1.0.115 — 经典自进化 & YUANSHI-ONE 长期“验证不过/被拒”的根因排查与修复

> 用户反馈：经典策略自进化和 ONE 模型自进化运行几天，要么验证未通过、要么被拒绝，怀疑设计或 bug。

## 0. 排查结论（不是“没跑”，是两条演化链各自卡死）

### 经典策略
- `classic-evolve.json`：`candidates=0 / waiting=0 / challengers=0 / eligible=0`，连续数天“本轮仅检查，无到期验证/审计”。
- `strategy-candidates.json` 60 条：**36 条 insufficient（实际 validation.sample 8–23，全部达到 minTrades=8！只是 net 输给父代，被错误标成 insufficient）**、12 rejected（验证过了但稳健性未过）、12 superseded。最后一条候选 12-20 18:14，之后**3.5 天没有新候选**。
- 根因 1 **journal 断粮**：候选只在 shadow tick 产生平仓事件时由 `recordAutotrain → evolveFromJournal` 生成；而 `/autotrain/stop`、手动平仓 `/close`、`/stop target=both` 的平仓发生在 tick 之外，从未写入 `autotrain.journal`。12-24 20:21 停止训练平掉 6 笔，journal 仍为 0；重启后没有新平仓 → 无学习样本 → 无候选 → 无验证/晋级，循环空转。
- 根因 2 **小样本门槛**：`evolveFromJournal` 固定 `MIN_CONTRIB_SAMPLE=10`；重启后只有 6 笔历史可恢复，每个策略贡献 n=6，永远不够，即使回填也生成不了候选。
- 根因 3 **晋级/试验门槛过严**：稳健性要求 meanNetDiff>0 且 passRate≥50% 且 permutation p<0.05 且 BH 存活；挑战者池累计试验仅在 mean>0 && wins>losses && passRate≥50% 时触发。多数近失（wins>losses、passRate 40% 左右、mean -20~-40U/窗）被永久退休，从未进入试验。

### YUANSHI-ONE
- 211 轮：19 次 gate pass（历史早期），192 次 fail；当前 active 仍是 12-20 19:31 的 **r34**；`consecutiveRejects=132`；r74 曾试验上线但被回滚；最近 r206–r211 全部 fail。
- 挑战者池 4 个（r206/207/208/210）全部 `liveProfileOk=false`；`lastTrialAttempt.reason="no-pool-eligible-challenger"`。
- 根因 **实盘周期闸门 + 池过滤死锁**：gate 要求实盘交易周期 `12h|1` 同时满足 `acc≥50%`、`highConfAcc≥50%`、`hcN≥50`、`netMean>0`、`hitRateAfterCost≥50%`；r206 实盘 hc **58.64%**、net **+0.029%**、acc 49.65%、hit 46.45% —— 只因 acc/hit 绝对值差一点被判 `liveProfileOk=false`；而 `onePickChallenger` 把 `liveProfileOk===true` 当**硬过滤**，池里全是 false → 永远选不出 challenger → 即使 watched 6 轮、连续拒绝 132 次也永远不能 trial。同时完整 gate 还要求 overall 显著跑赢 alwaysDown（CI 下界>0）、净收益差距≤0.02pp、高置信多空各≥15%、每个 fold/regime 都为正——在 alwaysDown≈50.8%/下跌周几乎不可达（候选约 49–50%），于是“要么验证不过、要么被拒”，演化为只训练不晋升。

## 1. 修复：经典策略

1. **平仓必入 journal**：`/autotrain/stop`、`/stop target=both`、`/close target=paper|both`、paper-only 主账本平仓在禁用 autotrain 之前统一调用 `journalTrainingClosed`（`recordAutotrain`），保留 journal/offset，并触发候选生成。
2. **journal 自愈**：`recordAutotrain` 在 `journal` 为空时从 paper 账本 `trades` 回填（最多 200 笔，去重）；回填时以本轮开始时间之前的平仓行数设 `journalOffset`，本轮进度仍从 0 起；记录 `journalBackfilledAt`。下次 shadow tick 实测可恢复 6 笔并触发 `evolveFromJournal`。
3. **小样本 bootstrap**：`minContribSample = min(10, max(5, ceil(rows*0.6)))`——6 笔时门槛为 5（仍小步、confidence=n/20 收缩）；20 笔以上仍为 10。`MIN_CONTRIB_SAMPLE=10` 常量保留。
4. **验证状态如实**：`insufficient` 仅用于 `sample < minTrades`；样本够但净收益/压力滑点/回撤/归因覆盖不达标 → `rejected` 并写 `rejectionReason`（不再把“8–23 笔跑输父代”误标为样本不足）。
5. **经典近失试验通道**：`classicCumulative` 增加 `trialPromising`：≥2 次滚动审计、去重窗口≥12、wins>losses、passRate≥40%、meanNetDiff>-40U/窗 → 允许 **probation/trial 晋级**（`promoteCandidate(...,{trial:true})`，写 probation + 自动回滚监控跟踪）；完整冠军仍需单次稳健性审计真正通过；不满足正期望或亏损过大的仍不晋级。

## 2. 修复：YUANSHI-ONE

1. **实盘周期闸门改为“硬底线 + 相对评估”**：`12h|1` 实盘周期要求 `samples≥300`、`hcN≥50`、`hc≥50%`、`acc≥49%`、`netMean≥-0.15%`、`hitRateAfterCost≥45%`；不再用 acc≥50/net>0/hit≥50 的绝对高墙一票否决。完整 gate 的 overall 基线/CI/fold/regime/反单边/active 对比全部保留——**完整晋级仍严格**，但不再把 r206 这类近失错误排除出试验池。
2. **解除池过滤死锁**：`onePickChallenger` 不再要求 `liveProfileOk===true`；只在非 hardBlocked、未 trialed、watched≥1 的池内候选中选，优先 liveProfileOk=true 再按 score/watched。`oneShouldTrial` 仍要求 watched≥2 且连续拒绝≥4；trial 上线继续由回滚监控（4h/30 outcomes）评估，失败自动回滚。
3. hard-blocked（整体方向塌缩、样本/高置信不足、acc<0.49 等）仍然永不进池/试验；不降低安全性，仅恢复“近失可被观察→试验→由真实结果决定去留”的设计意图。

## 3. 测试
- 新增 `tests/evolution-deadlock-115.test.mjs` 5 项：journal 回填/offset/小样本候选；经典 trial lane（wins>losses、passRate≥40%、mean>-40 可试验；负期望/亏损过大不可）；ONE live profile r206 不再被排除、真实塌缩仍被报；ONE pool 非退化 near-miss 可 trial、live-ok 优先、trialed/首见/未 watched 不可；stop/manual 记账顺序 & 源码 wiring。
- 全量 JS：**796 tests / 795 pass / 1 skipped / 0 fail**。

## 4. 发布后实测（1.0.115 已安装运行）
- **经典 journal 自愈生效**：1.0.115 首次 shadow tick 后 `autotrain.journal` 从 0 → **6 笔**（来自 paper 账本 6 笔 autotrain-stop 平仓），`journalOffset=6`（本轮进度仍为 0），`journalBackfilledAt=2026-12-24T13:30:34Z`；立即生成新候选 **`cand_07af6895b6b827d388e1ef65`**（1 个权重调整；`createdAt 13:30:34Z`）。
- 运行 `autoEvolveClassic` 后：`waiting=1`、`nextVerifyAt=2026-12-24T19:35:00Z`（本地 12-25 03:35，满 6h 独立前瞻窗口后自动验证）；不再“候选 0 / 永远只检查”。（旧 60 条仍按父代/策略版本为 superseded/rejected/insufficient 保留；新验证才用新的 insufficient/rejected 语义。）
- **ONE 试验性晋级真实发生**：手动 `train-now` 跑完第 **212** 轮（该轮自身仍 gate fail，未直接全量晋级）；随后池内 **r206**（watched 7 轮、连续拒绝 133）按近失试验通道上线：
  - `active`: `ys-macro-one-r206-20261224-122555`，`trial=true`，`since 2026-12-24T13:31:02Z`；
  - `previousActive`: `ys-macro-one-r34-20261219-234627`（安全基线）；
  - 原因：`近失挑战者 ... 已观察 7 轮（连续拒绝 133）；非退化（实盘周期未全过，按近失试验），进入试验性上线，由回滚监控跟踪`；
  - 回滚监控已接管：`rollback.one.status=collecting`，`action=hold`，0 条到期 outcomes / 0.0h（门槛 ≥30 条或 4h 且≥10 条）；`trialMaxHours=4`，不达标注定自动回滚 r34。
- 最终：live 仍 `stopped(manual)`、真实约 4.37U flat；训练盘 paper shadow 运行中（3 笔持仓）；ONE trial 运行中；经典新候选等待 6h 验证。
- 全量 JS：**796 tests / 795 pass / 1 skipped / 0 fail**。
