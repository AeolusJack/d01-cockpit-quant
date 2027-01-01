> **已被 1.0.117 取代（训练与审计“模型无效”文案口径 + trace 去重/审计刷新修复；全量训练继续生效）**

# 1.0.116 — ONE 训练样本确实太少：改为全量训练数据 + 4 小时一轮

> 用户问：“每次训练的样本会不会太少？太少的话可以把周期拉长，然后用全量数据跑，比如拉长到 4 或 8 个小时训练。”

## 1. 排查：是的，ONE 每轮只用了约 4.8% 的训练块

看 12-24 第 212 轮（r212）真实训练日志/报告：
- 数据规模：`train=814,117` 行 / `8,404` 个训练块（K=32，172 标的，train 2025-01-04→2026-12-10）；val 14,448；test 10,836。
- 实际训练：`blocks: train 400/8404 (K=32)` — **只抽了 400 块 ≈ 4.8% 训练数据**；`epochs=4`、但 early stop 在 ep2；`trainElapsedSec=2.18s`；`dataElapsedSec=14.36s`；整轮 17.3s；**每 30 分钟一轮**（trainEveryMin=30）。
- 原因：`one config maxTrainBlocks=80`，探索周期把上限抬到 400（`Math.min(400, …)` 硬帽），`v3_train` 里 `max_train_blocks>0` 就只做均匀子抽样；`maxTrainBlocks=0` 才代表全量。
- 后果：每轮只见过极少训练块，GPU 训练只花 2 秒，连续多轮指标/候选高度重复（例如 r202–r205 候选指标相同），30 分钟一轮但信息量很小——你的判断是对的，**样本太少**。

## 2. 修复
- **全量训练数据**：`maxTrainBlocks=0` → `v3_train` 的 “0 = all”，每轮训练全部 **8,404/8,404 训练块**（814,117 行训练 split；val/test 保持原 holdout 不泄漏）。
- **探索分支不再把全量打回抽样**：`explorationPlan` 识别 `maxTrainBlocks=0` / `fullTrain=true`，普通轮、连续拒绝探索轮、r13t 重启动分支全部保持 `maxTrainBlocks=0`（旧代码 400 硬帽会把全量又降回 400 块）。旧 config（如 80/300）行为保持兼容；单测覆盖。
- **周期拉长到 4 小时**：`DEFAULT_ONE_CONFIG.trainEveryMin: 30 → 240`（4h/轮，一天 6 轮）；`epochs: 1 → 4`；`maxHours: 0.05 → 0.5h`（单轮安全上限，全量预计 1–3 分钟，足够充裕）；`valGroups=24` 不变；聚合/回滚监控、gate 门槛不变。
- `configureOne` 允许 `maxTrainBlocks=0`（表示全量）；`one-evolve` 日志显示 `blocks=ALL`；`one_train`/`v3_train` 继续用 `--max-train-blocks 0` 全量路径。
- 说明：**4h 是训练周期**（每 4 小时用全量数据跑一轮），不是单次连续训练 4 小时；全量 8,404 块在当前 GPU 上预计 ~1–3 分钟/轮，4h 留足新数据积累与验证/回滚观察，也不会空烧 GPU。用户若想 8h，只需把 `trainEveryMin` 调 480。

## 3. 验证
- 新增 `tests/full-data-116.test.mjs` 3 项：`maxTrainBlocks=0` 在 base/探索/r13t 分支均为全量（不被 400 帽打回）；默认 `trainEveryMin=240/epochs=4/maxHours=0.5/maxTrainBlocks=0`；`configureOne` 接受 0、`one_train` 收到 plan 的 blocks、日志显示 ALL、旧 config 兼容。
- 全量 JS：**799 tests / 798 pass / 1 skipped / 0 fail**。
- 部署后：通过 `/yuanxi/one/config` 设 `{trainEveryMin:240, maxTrainBlocks:0, epochs:4, maxHours:0.5}`；触发一轮 train-now 验证日志 `blocks: train 8404/8404`、训练耗时/下一轮时间（4h 后）；r206 trial 保持运行/回滚监控。

## 4. 发布后实测（1.0.116 已安装运行）
- 通过 `/yuanxi/one/config` 设置并返回：`trainEveryMin=240`、`maxTrainBlocks=0`（全量）、`epochs=4`、`maxHours=0.5`；ONE worker 已按新配置运行。
- 手动 train-now 的第 **213** 轮日志：
  - `blocks: train 8404/8404 (K=32)` — **全部 8,404 个训练块**（train split 814,117 行），不再 400/8404；
  - `seed 41 ep 1..3`（early stop ep3）；`trainElapsedSec=36.01s`，data 14.35s，整轮 51.02s（旧 400 块轮 2.18s 训练/17.3s 整轮）；
  - `nextTrainAt=2026-12-24T17:44:05Z`（本地 12-25 01:44，**4 小时后**）；`lastTrainAt=13:44:05Z`。
- 该轮 r213（从 active trial r206 warm-start）全量训练后指标反而差：acc 46.67% / hc 47.03% / net -0.42%，gate fail 且 hard-blocked（未进挑战者池）；**active 仍为 r206 trial**（未被覆盖），回滚监控继续收集。说明全量数据不是“自动变好”，gate/trial 仍在把关；下一轮 4h 后继续。
- 经典：仍为 `waiting=1`（cand_07af… 等 6h 验证，nextVerifyAt 19:35Z）；journal 6 笔保留。
