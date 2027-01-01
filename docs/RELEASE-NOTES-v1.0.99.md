> **已被 1.0.100 取代（同窗 active、时间折/regime、校准上线、偏置 UI、champion pin）**

# D-01 Cockpit v1.0.99 — 多空偏置：验证集 Platt 校准 + 探索重启 + 反单边门控 + 偏置监控

2026-12-19 · Windows x64 · **1.0.99 取代 1.0.98（1.0.97 及更早保留；1.0.64 撤回）**。本版按"最优理论"直接改训练/校准/门控，而不是等时间自愈：**偏置已在候选层被显著改善并被量化；但候选仍未过收益/基线门控，active 仍是 r5，执行腿仍是 raw——没有为了"看起来改善"而放水上线。**

## 1. 为什么需要主动改（上一轮的回答）

实盘 r7–r10 的 7 天滚动窗口逐位相同（overall 49.00%、hc 45.09%、高置信 2,180 全部空头、对 alwaysDown 增量 0）；alwaysUp 55.29%。数据变多不会自动改掉先验偏置：active r5 被拒后不变，每轮又从 r5 小步 warm-start、同窗口同数据 → 复现同一局部最优；校准只做展示不回流训练。

本版四个机制一起上：

## 2. 验证集 Platt 校准（概率校准 / 先验修正）

- `eval.py` 新增 `fit_platt_binary` / `apply_platt_binary`：`p_cal = sigmoid(a·logit(raw_prob_up)+b)`，**只在 validation 上拟合**（y = ret>0；网格 a∈[0.45,1.8]、b∈[-1.2,1.2]，带轻 L2；a=1,b=0 为 identity，拟合差就退回 identity）；test 从不参与拟合。
- 方向、`confidence`、highConf 阈值、alwaysDown/alwaysUp 同批 edge 用校准后的 `prob_up`；3 类 argmax/confusion 仍用 raw 类概率；report 同时给 `bias.calibrationMetrics`（raw/calibrated Brier、ECE、meanProb）与完整 `calibration` 参数。
- `v3_train.py` 在 val 上拟合、对 val/test 应用、把 `calibration` 写进报告与 **checkpoint**；`live_v3.py` 推理读取 checkpoint 的 `calibration` 用同一 `a/b` 校准 `prob_up`，输出 `prob`=校准后、`rawProb`=原始；旧 checkpoint 无 calibration → 行为不变。这样评估与线上推理用同一校准，不会"评估校准了、上线没校准"。
- `one_train.py` ONE_RESULT 透出 `calibration`、`bias`；`one-gate` 读取。

## 3. 打破 warm-start 锁定：连续被拒后探索重启

`one-gate.explorationPlan` + `one-evolve`：
- 连续 ≥2 轮被拒后，不再原地从 active 小步微调：**循环起点**（previousActive → active → previousActive），逐轮加大 `epochs`（2→4）、`maxTrainBlocks`（160→…→400）、`lr`（2×→…，上限 0.0015）；仍走完整验证 + 全部 gate，**不降低任何晋级门槛**。
- r11/r12 实跑证明不再重复：r11 = 从 r4 重启动（2 ep/200 blocks/lr 4e-4），r12 = 从 r5 重启动（4 ep/360 blocks/lr 8e-4），两者指标/偏置不同；r8–r10 的"逐位相同"已结束。
- `status.lastExploration`、`evolution.jsonl` 的 `exploration` 记录起点/epochs/blocks/lr/cycle；`consecutiveRejects` 持久化（升级时从 evolution 尾部被拒轮数回填=5）。
- `l1` 限制：这里的"探索"是同一 7 天窗口内的不同起点/步幅；若窗口本身处于单边行情，仍可能连续被拒；下一层是 regime 分层/跨窗口验证（见 §6 未完成）。

## 4. 反单边门控 + 偏置监控

- `eval.py` 新增 `directionBias`：`predLongShare/predShortShare`、val/test 实际 up 基准率、`highConf.longCount/shortCount/longShare/shortShare`、高置信多/空各自准确率、raw/校准 Brier & ECE、meanProb。
- `one-gate` 新增（默认）：
  - 高置信做多占比 ≥ **15%**、做空占比 ≥ **15%**（全空/全多直接拒绝，即使准确率/edge 好看）；
  - 整体预测做多占比必须在 **[10%, 90%]**（方向分布塌缩拒绝）；
  - 缺失 `directionBias` 直接拒绝（不能只看绝对准确率）。
- 原有 same-row alwaysDown edge（hc Δacc≥0.1pp 且 CI 下界>0、overall CI 下界>0、扣费 net 不差于同批 alwaysDown 超过 0.02pp）、active 不退化、minNetMean、maxBaselineGap 等全部保留。
- 测试：`one-gate.test.mjs` 6 项（新增反单边、explorationPlan、接线）；Python `test_one_calibration.py` 3 项 + `test_one_split` 3 + `test_one_balance` 3 全过。全量 JS **752 tests / 751 pass / 1 skipped（Windows symlink 权限）/ 0 fail**。

## 5. 真实实验（隔离 + 自动 r11/r12）

**基线**：r7–r10（从 r5 原地小步、无校准）：overall 49.00%、hc 45.09%@2,180、高置信 **全空**、对 alwaysDown 增量 0、alwaysUp 55.29%、net −0.493%。

**r11（自动，探索 r4 + 2ep/200blk/lr4e-4 + Platt a=0.8,b=0.1）**
- overall 50.14%、hc **53.52%@2,739**、net −0.426%；高置信 **多 1,970 (71.9%) / 空 769 (28.1%)**；高置信多 acc 57.51%、空 acc 43.30%；predLong 41.3%（test up 55.3%）。
- 校准：Brier **0.25440→0.25001**、ECE **0.08446→0.05324**、meanProb 0.468→0.4997（test up 0.5529）。
- gate：高置信 edge/anti-bias 通过；**拒**于 净收益 −0.426% < −0.15%、未接近 alwaysUp 55.29%（候选 50.14%，差 5.15pp）、以及跨窗口 active 对比（overall −2.56pp、net −0.338pp）。

**r12（自动，探索 r5 + 4ep/360blk/lr8e-4 + Platt a=0.7,b=0.1）**
- overall 50.54%、hc **51.70%@2,555**、net −0.413%；高置信 **多 1,186 (46.4%) / 空 1,369 (53.6%)**（两侧接近平衡）；高置信多 acc 58.77%、空 acc 45.58%；predLong 43.8%。
- 校准：Brier **0.25543→0.25001**、ECE **0.09116→0.05481**、meanProb 0.4618→0.4981。
- gate：反单边通过；**拒**于 净收益 −0.413% < −0.15%、未接近 alwaysUp 55.29%（候选 50.54%，差 4.75pp）、active 跨窗口对比（overall −2.16pp、hc −1.51pp、net −0.325pp）。

**结论**：
1. **偏置确实被改善了**：从 r7–r10 的高置信全空 45.09%，到 r11 多 71.9%/空 28.1%、r12 多 46.4%/空 53.6%；Brier/ECE 均改善；不再出现"有效预测全做空"的候选。r12 的 hc 多空接近 50/50，predLong 43.8% vs 市场 up 55.3%（仍偏低但不再全空）。
2. **但还没到能上线的程度**：r11/r12 的 overall/hc 仍低于 alwaysUp 55.29%、扣费 net 仍为负、且比 active r5 的旧窗口指标差；gate 拒绝是正确的——不能为了"偏置好看"上线一个在上涨周跑输 alwaysUp、净收益更差的模型。
3. **active 仍 r5**；执行腿仍 raw highConf（全空）；展示层 1.0.98 的 35 多/35 空校准仍有效。没有把校准多头接进执行。
4. **下一步（§6）**：跨窗口 active 对比应改成同测试窗口评估 active checkpoint（当前 r11/r12 被 `active.metrics` 的旧窗口指标比较，存在窗口不可比；这次拒绝同时有 net/alwaysUp 的绝对理由，所以结论不变，但下一轮应修正）；regime 分层/多窗口验证；如果连续多轮被拒，进一步 turn to full retrain / class-prior loss / two-sided highConf 选择；等 r5/r11/r12 的到期 outcomes 后复核。

## 6. 未完成/限制（不掩盖）

- 未实现"active checkpoint 在同一 test 窗口重评"——当前 active 对比仍是跨窗口；这是 gate 的理论缺陷，需要下一版修（不改变本次拒绝结论）。
- 未把 `directionBias`/校准参数展示到 UI 模型卡（目前只在 report / status lastGate biasChecks / release notes；后续可加"偏置与校准"小卡）。
- 7 天滚动窗口仍单一 regime（本周 up 55.3%）；没有解决 regime 分层验证/训练；r11/r12 的 Brier/ECE 改善不等于跨 regime 稳定；下一轮需 ≥2 个 regime 的到期 outcomes 才能断言。
- 探索变体只在同一窗口换起点/步幅；若 gate 持续拒绝，active 可以长期保持 r5（这是安全行为，不是自动修复完成）。是否/何时 full retrain、class-prior 损失、two-sided highConf 配额，待更多轮次证据。
- 本次未改展示层 valid/covered 语义（1.0.98 保持）；未改回滚/一致性；runtime 仍 9 脚本；无真实回滚。

## 7. 资产 / 状态

- exe **116,279,768** / SHA-256 `EBC11042183BDC2DF18DDB15B7C616D5D0AEC63241EFF53BBB1913130454E657`
- blockmap 122,036 / `2513828471759AA7F21C88EF8E92C4677E69C52A7A5D8016DF4A54C6E37B21F8`
- latest `A211368A05C8087592BBA63975AD86D6720A9094915E272DF834F1AFD1E41699`；sha512 `PceIHPKIuE6OOu5jF6nP3Ed++7mPp6dr3MBQCSMQ6szFP4KuEI27JwfCLetfzpM/52D/YLY0b8z9wQhZmnyQzg==`；releaseDate `2026-12-19T14:08:13.151Z`；桌面/下载 1.0.99。
- 当前：D-01 1.0.99 app PID 28208 / CDP 9376；ONE worker PID 45316（已安装 runtime）；active r5；r11/r12 被拒；consecutiveRejects=7；下一次探索 r13（cycle 2，previousActive r4，epochs/blocks/lr 继续加大）；health ok、consistency ok/issues 0；回滚 classic holding/weak-evidence、ONE collecting；snapshot tickError null。
- 报告：`docs/reports/` 未新增（本轮以发布说明+实际报告 JSON `state/yuanxi/one/candidates/round-011/012` 为准）；论文补记 1.0.99 已加入。
