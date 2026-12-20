> **已被 1.0.108 取代（止血/学会失败/ONE trial 锁/统计口径；见 RELEASE-NOTES-v1.0.108.md）**

# D-01 Cockpit v1.0.107 — 挑战者梯：失败不一次否决、跨轮/跨窗累积证据、试验性上线（带权重封顶与自动回滚）

2026-12-20 · Windows x64 · **1.0.107 取代 1.0.106**。解决“ONE 连续 27 轮被拒 / 经典 11 个候选一直观察中 → 永远进化不了”的结构性问题：**单次快照不再直接判死**。近失候选进入挑战者池；经典按最新窗口滚动重审、同一悬案跨 2+ 次审计累积证据；ONE 的历史重复近失按轮数累积证据；证据足够后**试验性上线**（回滚监控保护，ONE 试验期组合权重封顶 model≤35% / classic≥65%）。同时修掉实测发现的 4 个 bug：审计 `windows` 字段被网格对象覆盖、ONE 连续拒绝绕过“至少观察 2 轮”、历史种子用回滚后 `activatedAt` 误过滤、正常晋级继承旧 trial 标记。

## 1. 为什么之前卡死

- **ONE**：27 连拒；探索只变 init/epochs/lr，`one_train.py` 写死 `seed-base 41`、无类别平衡 → 每轮复现同一组指标（r54==r57==r60：overall 52.69%/高置信 49.62% 且高置信 100% 全空；r56==r59 46.24%/43.22%）。门控正确拦截全空高置信（选择效应，不是 edge），但**没有任何池/累积/试验机制**，被拒即丢。r62/63 用 focal/class_weight_focal 后仍 46.7% 全空，被硬拦。
- **经典**：11 个候选等 12h 窗口；此前 16 个 rejected 是“一次稳健性失败即死”；40 个 insufficient；即使近失（如 23b9：8/12 窗胜、passRate 50%，均值 −35U）也永远退休。没有“当下低、下一窗可能高”的第二次机会；12h 验证 + 6h 冷却也太慢。
- **本次发现并修复的实现 bug**：`auditCandidateRobustness` 把 `robustnessGate.windows`（数字 12）覆盖成 `result.windows`（网格对象）→ `classicCumulative` 全部判 incomplete，池无法累积；ONE `oneShouldTrial` 在连续拒绝≥6 时绕过 `minWatchedRounds`，导致只观察 1 轮的 r64（49.12%/48.24%，低于 active）被试验上线；rollback 把 r34 的 `activatedAt` 改成新时间，历史种子用 `activatedAt` 过滤会排除 r54–61；正常晋级从 active 展开时继承旧 `trial` 标记。

## 2. 方案：Challenger Ladder（`quant/world/challenger-ladder.js`）

**原则：硬安全照旧；软失败不判死；跨窗口/跨轮累积；试验上线可回滚；有上限、不永久观察。**

### 经典
- 验证：**6h / ≥8 笔**（`forward-5m-basket-6h-v5`，forwardBars 72），候选冷却 **3h**（原 6h）；稳健性仍是 **12×4h×5 滑点×分层/BH** 硬面板（4h 网格不变）。
- 审计失败分类：`mean < −180U/窗` 或过弱 → 直接退休；**近失**（`passRate≥33% 且 wins≥4`，或 `wins≥6`）→ `challenger` 池；`nextAuditAt = now+4h`。
- 池内滚动重审：anchor 取最新完成的 4h 边界 → 包含新行情窗口；最多 **4 次**审计；每次记录 attempts（windows/mean/wins/losses/passRate/permutationP/BH）。
- 晋级规则：任一审计通过 → 正常晋级；或 **≥2 次审计合并**：平均差 >0、wins>losses、passRate≥50% → `eligible`，`promoteCandidate({trial:true})` **试验性 champion**（`probation.trial=true`，trace 写明挑战者池累积证据；回滚监控跟踪），否则耗尽/连续弱 → `rejected`（retired）。
- 旧 16 个 rejected 中 **9 个近失自动迁入池**（`seeded=9`，2 分钟后首审）。实测 11:49Z 迁入；11:55Z 滚动重审 6 个：如 23b9 累计 2 次 24 窗、wins 15/losses 9、均值 −51.95U/窗；6ae 13/11、−81.67；dc −112.15；仍负 → 继续观察，不晋级；下一轮 15:55Z。**不是永远观察：4 次后或转正/或退休。**
- 当前（12:0xZ）12 个等待、9 个挑战者、0 eligible；旧候选最早 12:17Z 起陆续到 6h 验证（新候选亦在生成）。

### YUANSHI-ONE
- **探索多样性**：`explorationPlan` 4 周期轮换 `class_weight` / `focal` / `class_weight_focal` / `class_weight`，`seedBase` 每轮变化（41+(stage×13+7)%89），init 在 previousActive/active 间交替；`one_train.py` 新增 `--seed-base` 并透传 class-balance/focal 参数。r62 focal/106、r63 class_weight_focal/119 确实产生不同输出（46.70/46.50 与 46.70/46.59），仍全空被硬拦 — 但不再复现同一候选。
- **挑战者池**（`one/challengers.json`）：非退化近失（均值、总体 ≥49%、高置信 ≥47%、高置信样本≥50、整体预测不塌缩、baseline 差≤7pp、不劣于 active 超阈）入池；**高置信子集全空但 overall 有真实 edge、整体预测不塌缩** 视为软失败（可试验、不可直接过门）；**整体全空/全多、训练失败、样本不足、缺失基线、整体低于 49%** 等为硬失败，永不进池/不试验。
- **跨轮累积**：池内每轮 +1 `watchedRounds`；历史 rejected 轮次按指标签名分组（近 20 轮内、overall edge CI 下界 >0、非退化非灾难）— 同一近失重复 7 轮 → `watchedRounds=7+1`。**观察≥2 轮且连续拒绝≥4 轮**才可 trial（历史种子已有多轮证据，可直接 trial）；单次出现绝不 trial（修复 r64 绕过）。
- **试验性上线**：选池中 score 最优、非 trialed；`promote` 为 **trial**：`active.trial` 记录 watched/source/baseVersion/score；`previousActive` 保留 r34；**组合权重封顶 model≤35% / classic≥65%**（`self-evolve.json trialCap=true`），回滚监控按 ONE 规则跟踪，一 breach 自动回 r34；trial 失败/回滚的候选标记 trialed，不无限重试；正常晋级清掉旧 trial 标记。
- **实测**：r64（49.12%/48.24%，单次出现）曾被旧逻辑 trial → 已用 `/yuanxi/one/rollback` 回滚 r34（11:58Z），修守卫后不再发生；r61（overall **52.69%**、高置信 **49.62%**、高置信全空但 overall 对 alwaysDown **+6.76pp**，CI [5.70,7.78]；同窗 active r34 49.66%/49.31%，net −0.23% vs −0.38%）作为历史重复 7 轮的最好挑战者，在 **r67（12:09Z）trial 上线**，watched=8、score .52391；`self-evolve.json` = classic .65 / model .35、`trialCap=true`；previousActive r34。**注意：它不是“门控通过”，是累积证据 + 权重封顶 + 回滚保护的试验性上线；若后续表现差，自动回 r34。**
- 当前 active：`ys-macro-one-r61-20261220-111759`（trial）；r34 保留为 previousActive；rollback monitor 持续跟踪。

## 3. 测试 / 资产 / 当前

- 全量 JS：**768 / 767 pass / 1 skipped（Windows symlink）/ 0 fail**（`full-tests20.out.txt`）；新增 `evolution-accumulation-107.test.mjs` 4 项（经典近失→池→滚动累积→trial 集成；ONE 评估/池/观察≥2轮；历史/守卫接线；ONE 训练 seed/class pass-through）；更新 one-gate/classic/recovery/strategy-quality/robustness 断言。
- 资产（最终）：exe **116,305,185** / SHA-256 `29D2500955B9522E04E64899E8DBC2C68C2C245EA502EED668A4364BF86623DD`；blockmap 121,978 / `839BD420F34A77F74B07BBECAF928F961DD7C7699CF0F69FBDCF6C6F8CB2C562`；latest `35B36901AD0465F08A6AB256B8A217B87B5A3C93F8AD83BB1E20AEF4BABD1023`；sha512 `gkYmG4LtCuAL0bvEbrU06d7Kn3MeVD2NZRiOGziU/cPwgRSmsQLrV37A/wZUgyYq5FjY996bqcs3gbth4qX76g==`；releaseDate `2026-12-20T12:07:09.647Z`；桌面/下载 1.0.107。
- 当前：app PID **51496**（CDP 9396，唯一窗口）；ONE worker 39208（rounds 67）；live loop 27784；health ok；active r61（trial，prev r34）；self-evolve classic .65/model .35 trialCap；经典：9 挑战者、12 等待、0 eligible；下一次经典滚动审计 15:55Z，旧候选 12:17Z 起验证；ONE 下一次自动训练约 12:47Z（也可 train.request 触发）。
- **仍未做/边界**：ONE r61 是试验上线不是门控通过；高置信全空的风险由 35% 权重封顶 + 回滚监控兜底。经典尚无 trial 转正（累计仍负）；但 9 个近失不再死、按窗口累积。实际后续是否转正/回滚交由数据；不伪造。
