> **已被 1.0.119 取代（自动训练止盈自动停止/训练持仓清空/历史卡死自愈；118 的数据与调度继续生效）**

# 1.0.118 — 最优数据方案：训练到“今天-6天” + 每日一轮全量 + 适合全量的学习率

> 用户诉求：每轮训练要有效果；14 天数据间隔太久；为什么最近几天不进训练；能不能用今天之前所有数据；不用一天训练很多次；一天一次，每天多 ~2,050 行 / 12 块也应产生变化。

## 1. 为什么之前留 14 天：不是不能，而是要留“没见过的考卷”

ONE 的 gate 用**未参与训练**的最近数据做测试，候选才能和 active 在同一批样本上公平比较；如果把今天之前所有数据都放进训练，测试集就在训练集里，准确率/edge 会虚高，trial/回滚也失去意义——那是**数据泄漏**，不是“效果”。

但原方案确实过度保守：**14 天 = 6 天 test + 7 天 val + 1 天缓冲**；val 7 天太长，train 截止到 14 天前，最近行情学不到。最优折中是**压到 5 天 holdout**：

- train：`2025-01-04` → **今天-6 天**（之前到 -14 天）
- val：今天-5 天 → 今天-4 天（**2 天**，之前 7 天）
- test：今天-3 天 → 数据末尾（**3 天**；2026-12-24 为 12-21..12-23）
- 中间无重叠、严格按时间切分；测试集仍足够：2026-12-24 实测 **4,644 样本 / 1,009 高置信 / 2 折 518+491 / 4 个 regime 桶 269–740**（gate 要求 ≥300 / ≥50 / 每折≥50 / 每桶≥100 → 全部满足）。

**立即收益（2026-12-24 实测）**：trainEnd 从 12-10 → **12-18**，训练集从 814,117 行 / 8,404 块 → **830,629 行 / 8,500 块**：多纳入 8 天 = **+16,512 行 / +96 块**（约 +2.0%）。之后每天再滚动 +1 天（约 +2,050 行 / +12 块）。

## 2. 调度：一天一轮，且每轮都有新数据

- `trainEveryMin: 240 → 1440`（**24h 一次**；不再同一天 6 轮重复训同一窗口）。
- 每轮按 UTC 日期滚动 holdout；每天 UTC 跨日后的第一轮：trainEnd +1 天、val/test 同步前移 1 天 → 每天新增 ~2,050 行 / 12 块。
- 同一窗口不再重复训练；`train-now` 仍可手动触发（用于验证/立即补跑），但自动排程一天一次。
- 例（UTC）：12-24 轮 train 12-11..12-18；12-25 轮 train 12-11..12-19（+~2,050 行 / +12 块），val 12-20..21，test 12-22..23。旧的最近 14 天里，现在最近 8 天已进入训练；只有最后 5 天留作 val/test，今天的数据要等约 6 天（2 天 val + 3 天 test + 1 天缓冲）后才进训练。

## 3. 训练配方：全量 8,500 块需要更低学习率

全量 8,500 块 × epochs 的 optimizer steps 是旧 400 块轮的 **~10 倍以上**；继续用 `lr=2e-4 / epochs=4` 会在旧窗口上出现 r213/r214 那种退化（acc 46.67%、hc 47.03%、net -0.42%）。本版调整：

- `epochs: 4 → 2`（early stop on val），`lr: 2e-4 → 5e-5`（lrMin 1e-5），`maxHours: 0.5` 安全上限。
- `maxTrainBlocks: 0` 保持全量；`valGroups: 24`。
- 探索轮（连续拒绝≥2）仍按原策略轮换 seed/classBalance 并 2× lr（从 5e-5 起），全量数据不变。

## 4. 5 个训练实验（12-24 实测，不碰线上 active/trial）

用新 5 天 holdout、全量 8,500 块，对比不同父代/学习率/采样（所有候选均未直接上线，仅离线评估）：

| 实验 | 父代 | 配方 | 测试 acc / hc / net | 结论 |
|---|---|---|---|---|
| expA | r206 | lr5e-5, 2ep, none | 55.08% / 61.45%@1009 / +0.283% | 表面大幅优于 active 同窗（48.71%/53.26%/-0.171%），但 **100% 空头**，等于 alwaysDown，edge=0 |
| expB | r206 | +class_weight_focal | 55.08% / 63.11%@976 / +0.283% | 同样全空头，被反塌缩拒绝 |
| expD | r206 | 1 epoch | 55.08% / 62.48%@1018 / +0.283% | 全空头 |
| expG | r34 | lr2e-4 + class_weight | 55.08% / 56.97%@3725 / +0.283% | 全空头 |
| expC | r34 | trainEnd 12-16, test 12-19..23 | 45.33% / 49.00% / -0.465% | 全多头，更差 |
| expF | r34 | trainEnd 12-15, test 12-18..23 | 49.19% / 50.03% / -0.204% | 全多头，且各折/多 regime 为负 |

**说明**：
- 训练确实“有变化/有作用”：同窗口候选指标从 active 48.71% 提到 55.08%，但这是**全空头吃下跌段**，相对 alwaysDown 的 edge = 0，不是真本事；gate 的反单边规则（高置信多空各≥15%、overall 多空 10–90%）正确拒绝。
- 因此当前瓶颈**不再是样本量/数据间隔**，而是**模型方向塌缩（训练后全多或全空）**；在解决方向平衡之前，全量+短 holdout 的单轮候选仍会被 gate 拒绝，不会晋升。
- 我没有为了“过 gate”放宽反塌缩/edge 规则，也没有把全空头当有效效果上线。

## 5. 本次真正落地的改动

1. `one-core`: `trainEveryMin 1440`、`epochs 2`、`lr 5e-5`、`maxHours 0.5`、`maxTrainBlocks 0`；`holdout = {trainEndDaysAgo:6, valStartDaysAgo:5, valEndDaysAgo:4, testStartDaysAgo:3}`；新增 `oneHoldoutDates()` 纯函数（UTC 日期）。
2. `one-evolve`: 每轮把 `--train-end/--val-start/--val-end/--test-start` 传给 `one_train`（此前用 one_train 默认 14 天）；日志显示 split 日期。
3. `yuanshi-one.configureOne`: 支持改 `lr` 与 `holdout`（并校验 trainEnd>valStart>valEnd>testStart≥1，防切分重叠）。
4. `explorationPlan` 沿用 config.lr=5e-5（探索 2× 起）；全量 0=all 保持。
5. 新增 `tests/daily-recent-118.test.mjs` 3 项：holdout 日期/单调/滚动、1440/2ep/5e-5 默认、探索与 runTrainer/configure 接线；更新 116 测试里已过时的“4h/4ep”默认断言。
6. 全量 JS：**805 tests / 804 pass / 1 skipped / 0 fail**。

## 6. 发布后实测（1.0.118 已安装运行）

- 配置接口返回：`trainEveryMin=1440`、`epochs=2`、`lr=5e-5`、`maxHours=0.5`、`maxTrainBlocks=0`、`holdout={trainEndDaysAgo:6,valStartDaysAgo:5,valEndDaysAgo:4,testStartDaysAgo:3}`。
- 第 **215** 轮（新 split 首轮，手动 train-now）：
  - `blocks: train 8500/8500 (K=32)`、`val-eval 24/24`、`test 27`；
  - **split 已按新规则**：`trainEnd=2026-12-18`、`val 12-19..12-20`、`test 12-21..12-23 04:00`；train `2025-01-04..2026-12-18` = **830,629 行**（旧 814,117；+16,512），test **4,644 样本**；
  - 本轮因 `consecutiveRejects=2` 进入探索（stage0）：`class_weight`、seed48、lr **1e-4**（基础 lr 5e-5 的 2×）；epochs=2；train 24.68s、整轮 39.42s；
  - 候选 `ys-macro-one-r215-20261224-142236`：test acc **55.08%**、hc **58.72%@2241**、net **+0.283%**、hit 51.96%；同窗 active r206 = 48.71% / 53.26% / -0.171%；
  - 但 bias：`predLongShare=0`、`hcLong=0%/short=100%` → 全空头；`edge vs alwaysDown=0`；gate 拒绝（anti-collapse / edge），**未进池、active 仍 r206 trial**。
  - `nextTrainAt=2026-12-25T14:23:16Z`（本地 12-25 22:23，**24h 后**）；下一轮 trainEnd 将滚到 12-19，预计 +~2,050 行 / +12 块。
- 结论：数据/调度已按要求落地并验证；首个全量候选确实“发生了变化、也相对 active 提升”，但方向塌缩导致不是可晋级的真 edge。**下一个要解决的是方向平衡训练，不是继续缩短 holdout 或增加样本**；本版没有放松 gate 来制造“过”。
- 全量 JS：**805 tests / 804 pass / 1 skipped / 0 fail**。
