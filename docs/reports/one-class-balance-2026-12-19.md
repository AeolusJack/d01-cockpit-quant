# ONE 类别平衡重训实验报告（2026-12-19）

> **1.0.97 补记**：本报告揭露的两个问题已修复并验证——① `--train-end/--val-start/...` 覆盖不到 `FMD.build_dataset()`：`v3_data.build_v3_dataset` 现把 `FMD.TRAIN_END/VAL_START/VAL_END/TEST_START` 显式传给 `build_dataset`（回归测试 `tests/test_one_split.py`）；自动训练默认改为 **7 天滚动 holdout**（train≤d-14、val d-13..d-7、test 最近 6 天；约 13,244 测试行/2,180 高置信行，避免 1 天 860 行的噪声），r6（1 天滚动）与 r7（7 天滚动）均被新门控拒绝、r5 保持 active。② `gateCandidate` 只看绝对值会放行 10 组中的 9 组：已抽出纯模块 `scripts/one-gate.mjs`，新增同批 alwaysDown 增量（hc20 Δacc≥0.1pp 且 95%CI 下界>0；overall Δacc CI 下界>0；扣费 net 不差于同批 alwaysDown 超过 0.02pp）与相对当前 active 不退化（overall/hc 降幅≤1pp、net 降幅≤0.05pp）的门槛，并把这些字段从 `one_train.py` 的 ONE_RESULT 透出；`r6/r7` 的拒绝原因与 4 条门控单测见 `tests/one-gate.test.mjs`。本报告主实验（固定 split 的 10 组）保留为发现该问题的证据；默认滚动 split 的复评意味着这些固定窗口数字不再直接代表未来自动训练，但不改变"类别平衡无增量、不上线"的结论。

**结论：类别平衡能力已实现，默认关闭；本轮 9 组类别平衡候选没有一组同时做到「highConf 相对 alwaysDown 有增量」和「扣费后 net 不恶化」。不建议把类别平衡设为自动训练默认，也不建议上线候选 checkpoint；r5（20:53 自动训练、legacy loss）保持 active，本实验未改动 active/deploy/config。**

背景数字：当前 r4 的 highConf20 准确率 53.27%、覆盖 28.6%，看着比 alwaysDown 的 52.27% 高约 1pp；但在 highConf20 选中的同一批行上，alwaysDown 也是 53.27%，配对增量严格为 0（该子集 28,382 行全部被模型判为看空）。r4 相对 alwaysDown 的真实增量在 overall 准确率（+0.47pp，95% CI +0.22~+0.70pp），但 overall 扣费后 netMean 反而低 2.3e-5（CI 含 0）。类别平衡没有改变这个格局，反而把 overall 和 net 拉低。

---

## 1 目的与改动范围

只做「类别平衡重训」这一项；不改 D-01 的 JS / engine / ensemble / UI / 版本 / 发布配置，不改 active / deploy / config，不提交 git。训练代码改动在 Project-YUANSHI 的 fullmarket 三个文件：

| 文件 | 改动 |
|---|---|
| `Project-YUANSHI/tools/yuanshi_macro/fullmarket/v3_train.py` | 新增 `--class-balance {none,class_weight,focal,class_weight_focal}`（默认 `none`）、`--class-weight-power`（默认 1.0）、`--class-weight-max`（默认 0）、`--focal-gamma`（默认 2.0）；新增 `compute_class_weights()`（从训练集 y3 统计）；`train_epoch_v3()` 支持加权 CE / focal / 加权 focal；`config.classBalance`、report 顶层 `classBalance`、ckpt `classBalance` 与 markdown 记录；默认路径仍调用原 `F.cross_entropy(..., weight=None)`，net 头 SmoothL1 不变 |
| `.../fullmarket/eval.py` | 新增 `paired_always_down_edge()`（同 test 行 alwaysDown 基线、准确率/净收益配对差、95% paired bootstrap CI、正态近似 p）；新增 `_regime_arrays()` 与 `regimes`（用因果 mom4 做 ex-ante regime 代理）；`baselines` 增加 `testWindow` / `sameTestSamples`；新增 `edgeVsAlwaysDown`（overall + hc10/20/30）、`labelBasis`（成本与标签口径）、`testWindow`；markdown 增加对应章节；`write_markdown_report` 渲染类别平衡配置 |
| `.../fullmarket/one_train.py` | 透传上述 4 个类别平衡参数（默认 `none`）；start 日志与 `ONE_RESULT` 带 `classBalance`、`highConfEdgeVsAlwaysDown` |
| `.../fullmarket/tests/test_one_balance.py` | 新增 3 个测试：类权重数学（power/cap/归一化）、配对增量已知数值、合成数据端到端（加权 focal 与 legacy 默认路径、report 字段、markdown）。已跑通 |
| `scripts/one-balance-reeval.py` | 用当前 eval.py 复评已有 ckpt（不训练、不写 active），给 r4 补 regime / edge 字段并和 r4 原报告核对 |
| `scripts/one-balance-experiment.md` | 复现说明（参数、命令、数据窗口、输出路径） |

D-01 侧只新增了 `scripts/one-balance-reeval.py`、`scripts/one-balance-experiment.md` 和本报告；没有改任何现有 JS / engine / UI / 版本 / 发布文件。Project-YUANSHI 侧只改 `v3_train.py`、`eval.py`、`one_train.py` 并新增一个测试文件。

---

## 2 方法

### 2.1 类别平衡损失

类别分布从**完整训练集** `ds.samples['train']['y3']` 统计（不是只统计每个 epoch 抽到的 token）：down **307,964（45.97%）**、flat **67,189（10.03%）**、up **294,701（43.99%）**，共 669,854。

权重公式（`class_weight` / `class_weight_focal`）：

```
w_c = min( (N / (K * n_c))^power , max_weight )      # K=3，n_c=训练集该类样本数；max_weight=0 表示不截断
w_c = w_c / mean(w_c)                                 # 仅对训练集出现的类归一，均值=1，保持 CE 量级
```

- `class_weight`：`L_ce = mean_i w[y_i] * (-log p_i[y_i])`
- `focal`：`L_ce = mean_i -(1 - p_t)^gamma * log(p_t)`，`p_t = p[y_i]`
- `class_weight_focal`：`L_ce = mean_i w[y_i] * -(1 - p_t)^gamma * log(p_t)`（类权重作为 per-class alpha）
- 总损失：`L = L_ce + 0.1 * SmoothL1(net_pred*100, (ret-0.0016)*100)`；net 项和权重不变。
- 默认 `--class-balance none`：`L_ce = CrossEntropy(3类)`，`weight=None`，`focalGamma=0`，与旧训练一致。

本轮实际用到的权重（`power` 越大，flat 被抬得越高）：

| 配置 | down | flat | up | gamma |
|---|---:|---:|---:|---:|
| power=0.25 | 0.863494 | 1.263456 | 0.873050 | 0 |
| power=0.5 | 0.720604 | 1.542756 | 0.736640 | 0 |
| power=1.0 | 0.452587 | 2.074456 | 0.472956 | 0 |
| power=1.0，cap=1.2 | 0.810789 | 1.341932 | 0.847279 | 0 |
| focal γ=1 / γ=2 | — | — | — | 1 / 2 |

### 2.2 3 类标签与方向指标的关系

- 3 类标签 `y3`：`ret < -0.0016` → down(0)；`|ret| <= 0.0016` → flat(1)；`ret > +0.0016` → up(2)。flat 带宽度等于 16bps 成本。
- 方向指标：`pup = P(up) + 0.5 * P(flat)`；`long iff pup >= 0.5`，等价于 `P(up) >= P(down)`；`up` 真值 = `ret > 0`。**3 类 argmax 的 acc3 不是方向口径**，只作诊断。
- 因此类别平衡（尤其把 flat 权重抬到 1.5~2.1）会通过 `0.5*P(flat)` 改变 pup 与置信度 `|pup-0.5|`：flat 概率升高 → 方向更靠近 0.5 → 高置信阈值/覆盖/方向都会变。这也是为什么本报告不把 overall accuracy 或 acc3 单独当成功标准，而要看同 test 窗口的 highConf 与扣费后 net。
- `acc` 为方向准确率；`netMean = mean(sign * ret - 0.0016)`，已扣 16bps 往返成本；`alwaysDown` 的净收益 `= mean(-ret - 0.0016)`，`alwaysUp = mean(+ret - 0.0016)`。`eval.COST=0.0016` 与 `FMD.COST=0.0016`、`FLAT_BAND=0.0016` 一致（report `labelBasis.costConsistent=true`）。
- `hitRateAfterCost` 是 `sign*ret - 0.0016 > 0` 的样本占比；不是收益幅度。

### 2.3 评估口径

- **baseline 同 test**：`baselines.testWindow` 记录 `entry_ts` 起止与样本数；`sameTestSamples=true` 表示 alwaysUp / alwaysDown / trainMajority / momentum1h / momentum4h 每条基线的 samples 都等于 overall samples（99,256）。trainMajority 是训练集 3 类多数类 down，映射到方向后与 alwaysDown 相同。
- **highConf**：`|pup-0.5|` 在 val 上的 80/90/70 分位阈值（hc20 为主），同一阈值用于 test；hc20 覆盖不是固定 20%，随分布变化；`highConfAcc` 必须是「准确率 + 覆盖 + 样本数」一起读。
- **相对 alwaysDown 的增量**：在同一批 test 行上算 `d_i = model_i - alwaysDown_i`（逐行配对），报 `mean(d)` 与 95% 配对 bootstrap 百分位 CI（1,000 次重采样、seed 20261219）；另给正态近似双侧 p。**hc20 子集由模型置信度选出**，alwaysDown 只是同一批行上的方向基线（alwaysDown 自己不会选出这些行）。
- **分 regime**：dataset 样本没有现成 regime 字段。这里用**事前代理**：对每个 test 样本取 `mom4`（entry 时刻已知的过去 4h 收益，causal），按 `(profile, entry_ts)` 横截面聚合：
  - `trend4h`：横截面均值 > 0 → trendUp，否则 trendDown；
  - `vol4h`：横截面 std ≥ val 中位数（0.015736，按 372 个 val 分组统计）→ volHigh，否则 volLow；test 共 581 组；
  - 这不是官方宏观/波动率 regime 标签，只是可复现的 ex-ante 代理；hc20 在桶内仍用全局阈值，不重选。桶内 `alwaysDown` 是**同桶全部行**的基线；桶内 highConf 子集上没有单独算 alwaysDown（本轮未存该切片），所以「highConf 相对 alwaysDown」的严格配对增量只看 §4.2 的 overall / hc10 / hc20 / hc30 表，不把桶内模型 highConf 数值直接和桶内整体 alwaysDown 相减。
- 报告里的 `regimes` 字段（每个候选都有）含模型、highConf、alwaysDown、alwaysUp、`deltaVsAlwaysDown`（同桶全行）与样本数。

---

## 3 实验配置与数据窗口

**共同配置**（与 r4 一致，除损失外无变量）：`FullMarketNetV3 ALL`（Fa=50、Fm=311、Fe=73，输入 361+73，含 embeddings 434；params 765,780；cross-asset attention）；profiles `4h|1,8h|1,12h|1,24h|1`；`epochs=1, patience=1, seeds=1, seedBase=41, lr=2e-4, lrMin=2e-5, weightDecay=0.01, dropout=0.15, blockSize=32, batchBlocks=8, maxTrainBlocks=100, valGroups=24, maxHours=0.05, device=cuda`（RTX 4060 Ti）；warm-start 自 **active r4** `ys-macro-one-r4-20261219-122317.pt`（67/67 个 tensor 加载）。长训探针另设 `epochs=3, maxTrainBlocks=300`。

**输出隔离**：所有候选写到 `C:\deepseek-harness\repro\one-balance-20261219\candidates\<tag>\`，`--no-copy`，不写 `state/yuanxi/one/candidates`，不写 active/deploy/config。

**数据窗口**：train **669,854**（2025-01-04T08:00Z..2026-09-30T20:00Z，167 标的）、val **62,379**（2026-10-01..2026-10-31，170 标的）、test **99,256**（2026-11-01T00:00Z..2026-12-19T08:00Z，172 标的）。test 与 r4 原报告同窗口。

**一个需要注意的既有事实**：`one_train.py` 会用 `--train-end/--val-start/--val-end/--test-start` 去改 `FMD.TRAIN_END` 等模块常量，但 `FMD.build_dataset()` 的默认参数在函数定义时就已绑定（`train_end=TRAIN_END` 等），`v3_data.build_v3_dataset()` 调用时又没有显式传 split；所以这些覆盖实际只影响 evidence 对齐，**base split 仍是 dataset.py 默认值**。r4 的 report `data.splitCfg` 也证实了这一点（trainEnd=2026-09-30、val=2026-10-01..10-31、testStart=2026-11-01），尽管 `one_train.py` 的 start 日志打印的是 `trainEnd=2026-12-17`。本轮所有候选与 r4 复评都使用同一组默认切分，对比是公平的；这个 split 覆盖失效的问题属于另一项，本轮未改（改它会改变自动训练的窗口，风险不在本项范围）。

**对照**：
- `r4`：原报告（20:23 本地 / 12:23Z 生成）+ 用当前 eval.py 重跑的 `r4-reeval`（同一 ckpt、同一 test 窗口、不重训；`C:\deepseek-harness\repro\one-balance-20261219\r4-reeval\`）。
- `r5`：20:53 本地（12:53Z）自动训练 worker 从 r4 warm-start 产生的 legacy-loss 对照（同 1 epoch/100 blocks 配置，未由本实验触发；报告在 `state\yuanxi\one\candidates\round-005\`）。自动训练现在 active=r5。r5 也经过新版 eval，带 `regimes` / `edgeVsAlwaysDown`。
- `ctrl-none-e3b300`：本实验自己跑的 legacy-loss 长训对照（3 epoch/300 blocks），用于区分「多训几步」与「类别平衡」的影响。

**r4 原报告与 r4 复评的小差异**：overall acc 0.527374 → 0.527404（+3.0e-5）、netMean -0.00086933 → -0.00086805、hc20 样本 28,383 → 28,382。变化来自 evidence 特征读的是实时 D-01 state（r4 训练在 20:23，复评在 21:00 左右，evidence 取值可能已更新；覆盖行数未变），也和推理数值差异混在一起，未进一步隔离。两者 highConf 相对 alwaysDown 的增量都是 0（见 §4.2），结论一致。下表主对照用 `r4-reeval`（同一新版 eval、同一当前 evidence 时点），并保留 r4 原报告数字核对。

**候选矩阵**（9 组类别平衡 + 1 组 legacy 长训对照）：

| tag | 损失 | 参数 | epochs / blocks |
|---|---|---|---:|
| `bal-cw025` | class_weight | power=0.25 | 1 / 100 |
| `bal-cw050` | class_weight | power=0.5 | 1 / 100 |
| `bal-cw100` | class_weight | power=1.0 | 1 / 100 |
| `bal-cw100cap12` | class_weight | power=1.0, max=1.2 | 1 / 100 |
| `bal-focal1` | focal | gamma=1.0 | 1 / 100 |
| `bal-focal2` | focal | gamma=2.0 | 1 / 100 |
| `bal-cwf050g2` | class_weight_focal | power=0.5, gamma=2.0 | 1 / 100 |
| `bal-cwf100g2` | class_weight_focal | power=1.0, gamma=2.0 | 1 / 100 |
| `bal-cwf050g2-e3b300` | class_weight_focal | power=0.5, gamma=2.0 | 3 / 300 |
| `ctrl-none-e3b300` | none | — | 3 / 300 |

---

## 4 结果

> acc 为比例（0.5274 = 52.74%）；netMean 为每笔平均收益比例（-0.000869 = -8.69bps），已扣 16bps 成本。`alwaysDown` 在同一 99,256 行上是 **acc 0.522679 / netMean -0.00084529**；`alwaysUp` 0.477321 / -0.00235471；`momentum1h` 0.488535 / -0.00195457；`momentum4h` 0.482167 / -0.00306105；`trainMajorityClass` = down（同 alwaysDown）。所有候选的 `baselines.sameTestSamples=true`。

### 4.1 overall / highConf / 扣费后净收益

| 模型 | 损失配置 | overall acc | overall netMean | hitAfterCost | acc3 | predFlat | hc20 acc@cov (n) | hc20 netMean |
|---|---|---:|---:|---:|---:|---:|---|---:|
| r4 原报告 | none | 0.527374 | -0.00086933 | 0.477926 | 0.478349 | 0.010921 | 0.532748@0.285958 (28,383) | -0.00120903 |
| **r4 复评** | none | **0.527404** | **-0.00086805** | 0.477956 | 0.478389 | 0.010891 | 0.532767@0.285947 (28,382) | -0.00121085 |
| **r5（active，自动对照）** | none | 0.526971 | -0.00088502 | 0.477543 | 0.478117 | 0.013732 | 0.532124@0.287126 (28,499) | -0.00117070 |
| bal-cw025 | cw p=.25 | 0.525691 | -0.00092832 | 0.476818 | 0.476777 | 0.031676 | 0.532794@0.288940 (28,679) | -0.00116547 |
| bal-cw050 | cw p=.5 | 0.522900 | -0.00105548 | 0.474309 | 0.473100 | 0.044380 | 0.532593@0.288557 (28,641) | -0.00120532 |
| bal-cw100 | cw p=1 | 0.519324 | -0.00121758 | 0.471417 | 0.467690 | 0.059150 | 0.531671@0.273575 (27,154) | -0.00136684 |
| bal-cw100cap12 | cw p=1, cap 1.2 | 0.525087 | -0.00095823 | 0.476233 | 0.475830 | 0.036320 | 0.532824@0.288829 (28,668) | -0.00116693 |
| bal-focal1 | focal γ=1 | 0.525993 | -0.00093143 | 0.476999 | 0.477251 | 0.015455 | 0.532768@0.288708 (28,656) | -0.00115255 |
| bal-focal2 | focal γ=2 | 0.522739 | -0.00104668 | 0.474037 | 0.474571 | 0.018619 | 0.532173@0.289977 (28,782) | -0.00114724 |
| bal-cwf050g2 | cw p=.5 + focal2 | 0.518780 | -0.00123709 | 0.470954 | 0.469241 | 0.046909 | 0.532207@0.271994 (26,997) | -0.00134653 |
| bal-cwf100g2 | cw p=1 + focal2 | 0.516563 | -0.00130081 | 0.469140 | 0.465513 | 0.057538 | 0.531279@0.257032 (25,512) | -0.00144027 |
| bal-cwf050g2-e3b300 | cw p=.5 + focal2, 3ep/300blk | 0.503254 | -0.00180877 | 0.457181 | 0.454532 | 0.062696 | 0.526737@0.154872 (15,372) | -0.00230302 |
| ctrl-none-e3b300 | none, 3ep/300blk | 0.526034 | -0.00091866 | 0.476858 | 0.477160 | 0.032371 | 0.532007@0.296828 (29,462) | -0.00110320 |

hc10 / hc30 的关键值（完整见 JSON `confidence.tiers`）：r4 复评 hc10 0.532791@0.151014（n=14,989，net -0.00258061）、hc30 0.531012@0.430614（n=42,741，net -0.00098263）；cw025 hc10 0.531003@0.151920（n=15,079，net -0.00248971）、hc30 0.531357@0.431017（n=42,781，net -0.00099603）；cw050 hc30 0.533142@0.386828（n=38,395，net -0.00101920）；cw100 hc30 0.532228@0.337158（n=33,465，net -0.00118099）；cwf100g2 hc30 0.530866@0.320696（n=31,831，net -0.00133702）；e3b300 hc10 0.526216@0.090695（n=9,002，net -0.00180274）、hc30 0.526110@0.229397（n=22,769，net -0.00184909）。

读法：**overall acc 最高的是 r4 复评 0.527404；所有类别平衡候选都低于 r4，也低于 r5（0.526971）**；最温和的 cw025 是 0.525691（比 r4 低 0.17pp），cw050 低 0.45pp，cw100 低 0.81pp，cwf100g2 低 1.08pp。**扣费后 overall netMean 全部为负**：r4 复评 -0.000868 最好，cw025 -0.000928，focal1 -0.000931，cw100cap12 -0.000958，cw050 -0.001055，focal2 -0.001047，其余更差；所有候选都没跑赢 alwaysDown 的 -0.000845。hc20 netMean 有几组略好于 r4（focal2 -0.001147、focal1 -0.001153、cw025 -0.001165 vs r4 -0.001211），但它们的高置信行几乎全是看空、相对 alwaysDown 的增量是 0（§4.2），这是高置信行选择不同造成的，不是增量。

### 4.2 相对 alwaysDown 的增量（同批行，配对；CI = 95% bootstrap，n=1,000）

| 模型 | overall Δacc [95% CI] | overall ΔnetMean [95% CI] | hc20 Δacc [95% CI] | hc20 ΔnetMean [95% CI] | hc20 上 alwaysDown acc / net | 旧自动门控 |
|---|---|---|---|---|---|---:|
| r4 复评 | +0.004725 [+0.002237, +0.007022] | -0.00002275 [-0.00008115, +0.00003933] | **0.000000 [0, 0]** | **0.00000000 [0, 0]** | 0.532767 / -0.00121085 | 通过 |
| r5（active） | +0.004292 [+0.001902, +0.006650] | -0.00003973 [-0.00010006, +0.00002028] | 0.000000 [0, 0] | 0.00000000 [0, 0] | 0.532124 / -0.00117070 | 通过 |
| bal-cw025 | +0.003012 [+0.000019, +0.005824] | -0.00008303 [-0.00017733, +0.00000647] | 0.000000 [0, 0] | 0.00000000 [0, 0] | 0.532794 / -0.00116547 | 通过 |
| bal-cw050 | +0.000222 [-0.003053, +0.003285] | -0.00021019 [-0.00031418, -0.00010216] | 0.000000 [0, 0] | 0.00000000 [0, 0] | 0.532593 / -0.00120532 | 通过 |
| bal-cw100 | -0.003355 [-0.006791, -0.000030] | -0.00037229 [-0.00049810, -0.00023818] | +0.000700 [-0.000922, +0.002394] | +0.00001352 [-0.00002179, +0.00004655] | 0.530971 / -0.00138036 | 通过 |
| bal-cw100cap12 | +0.002408 [-0.000606, +0.005280] | -0.00011294 [-0.00020891, -0.00001761] | 0.000000 [0, 0] | 0.00000000 [0, 0] | 0.532824 / -0.00116693 | 通过 |
| bal-focal1 | +0.003315 [+0.000412, +0.005925] | -0.00008614 [-0.00016911, -0.00000439] | 0.000000 [0, 0] | 0.00000000 [0, 0] | 0.532768 / -0.00115255 | 通过 |
| bal-focal2 | +0.000060 [-0.003255, +0.003095] | -0.00020139 [-0.00030770, -0.00009689] | 0.000000 [0, 0] | 0.00000000 [0, 0] | 0.532173 / -0.00114724 | 通过 |
| bal-cwf050g2 | -0.003899 [-0.007274, -0.000493] | -0.00039180 [-0.00052394, -0.00025696] | +0.000407 [-0.001259, +0.002222] | +0.00000598 [-0.00002841, +0.00004069] | 0.531800 / -0.00135251 | 通过 |
| bal-cwf100g2 | -0.006115 [-0.009656, -0.002568] | -0.00045552 [-0.00059322, -0.00031018] | +0.002548 [0.000000, +0.005409]（p=0.0644） | +0.00001993 [-0.00002835, +0.00007103] | 0.528732 / -0.00146020 | 通过 |
| bal-cwf050g2-e3b300 | -0.019425 [-0.024312, -0.014659] | -0.00096348 [-0.00122577, -0.00071226] | +0.026216 [+0.015288, +0.036690] | +0.00015603 [-0.00004641, +0.00035775] | 0.500520 / -0.00245905 | **不通过**（net、baseline gap） |
| ctrl-none-e3b300 | +0.003355 [+0.000836, +0.005964] | -0.00007337 [-0.00014656, +0.00000134] | -0.000136 [-0.000305, -0.000034] | -0.00000161 [-0.00000359, -0.00000026] | 0.532143 / -0.00110160 | 通过 |

关键读法：

1. **r4 复评的 hc10/hc20/hc30 三档，模型相对 alwaysDown 的 Δacc 和 ΔnetMean 全部严格为 0（CI 也是 [0,0]）。** 这不是四舍五入：bootstrap 的每行差都相同才会得到 [0,0]，即这些高置信子集里模型 100% 预测看空，与 alwaysDown 逐行一致。r5 同样三档全 0。**r4/r5 的 highConf 准确率没有相对 alwaysDown 的增量；高置信的价值只是选到了「更容易看空」的行。**
2. r4 的 `overall` 相对 alwaysDown 有 +0.47pp 的准确率增量（CI 正），但扣费后 netMean 增量 -2.3e-5（CI 含 0），即没有净收益增量。
3. 类别平衡候选里：
   - `cw025` / `focal1` 的 overall Δacc 仍为正（+0.30pp / +0.33pp，CI 下界刚过 0），但 overall ΔnetMean 都是负的（CI 上界 0 或略负），highConf 三档增量仍为 0。
   - `cw050` / `focal2` 的 overall Δacc 与 0 无差异（CI 含 0），ΔnetMean 显著为负，highConf 增量为 0。
   - `cw100` / `cwf050g2` overall 显著差于 alwaysDown（Δacc 和 Δnet 的 CI 均 <0）；`cwf100g2` 的 hc20 Δacc +0.25pp，但 CI 下界正好 0、p=0.064，hc20 Δnet CI 含 0，overall 显著更差。
   - `cwf100g2` 在 hc30 上确实出现了正增量（+0.66pp，CI +0.24~+1.09pp；Δnet +0.000078，CI +0.0000028~+0.000153）。这是本轮唯一在宽口径高置信层同时有方向与净收益正增量的组；但 hc30 的绝对 acc 0.530866 仍低于 r4 0.531012，hc30 net -0.001337 远差于 r4 -0.000983；hc20 覆盖从 28.6% 降到 25.7%，overall 掉到 0.516563、net -0.001301。**代价太大，不能作为上线理由。**
   - 长训探针 `cwf050g2-e3b300` 的 hc20 Δacc 达到 +2.62pp（CI +1.53~+3.67pp），但 hc20 覆盖只有 15.5%，hc20 acc 0.526737 / net -0.002303；overall 0.503254、net -0.001809，旧门控也过不了。同配置的 legacy 长训对照 `ctrl-none-e3b300` overall 0.526034、net -0.000919，hc20 Δacc -0.014pp。也就是说，在「多训 + 强类别平衡」下高置信层确实开始出现看多并跑赢 alwaysDown，但总体方向和净收益崩了；这是用整体退化换局部高置信增量，不可取。

### 4.3 分 regime（ex-ante 代理）

口径见 §2.3：`trend4h` = 同 (profile, entry_ts) 横截面 mom4 均值的符号；`vol4h` = 横截面 mom4 std 与 val 中位数 0.015736 比较（test 581 组）。`hc20` 为全局阈值；`alwaysDown` 为同桶全行基线；`Δ` 为同桶全行的 模型 − alwaysDown；桶内 highConf 与 alwaysDown 的配对差未单独计算（见 §2.3）。读数：acc 比例、netMean 每笔收益比例。

| 模型 | 代理 | 桶 | n | acc | netMean | hc20 acc@cov (n) | hc20 netMean | alwaysDown acc | alwaysDown netMean | Δacc vs AD | Δnet vs AD |
|---|---|---|---|---:|---:|---|---:|---:|---:|---:|---:|
| r4 复评 | trend4h | trendUp | 47,847 | 0.5447 | +0.000756 | 0.5591@0.2827 (13,525) | +0.002983 | 0.5421 | +0.000793 | +0.0026 | -0.000037 |
| r4 复评 | trend4h | trendDown | 51,409 | 0.5113 | -0.002379 | 0.5088@0.2890 (14,857) | -0.005029 | 0.5046 | -0.002370 | +0.0067 | -0.000009 |
| r4 复评 | vol4h | volHigh | 74,856 | 0.5230 | -0.001191 | 0.5286@0.2809 (21,028) | -0.001302 | 0.5229 | -0.001119 | +0.0001 | -0.000073 |
| r4 复评 | vol4h | volLow | 24,400 | 0.5408 | +0.000123 | 0.5447@0.3014 (7,354) | -0.000951 | 0.5220 | -0.000007 | +0.0189 | +0.000130 |
| r5 | trend4h | trendUp | 47,847 | 0.5441 | +0.000724 | 0.5583@0.2836 (13,569) | +0.003000 | 0.5421 | +0.000793 | +0.0020 | -0.000069 |
| r5 | trend4h | trendDown | 51,409 | 0.5110 | -0.002382 | 0.5083@0.2904 (14,930) | -0.004961 | 0.5046 | -0.002370 | +0.0064 | -0.000012 |
| r5 | vol4h | volHigh | 74,856 | 0.5227 | -0.001198 | 0.5280@0.2822 (21,121) | -0.001269 | 0.5229 | -0.001119 | -0.0002 | -0.000079 |
| r5 | vol4h | volLow | 24,400 | 0.5401 | +0.000074 | 0.5439@0.3024 (7,378) | -0.000891 | 0.5220 | -0.000007 | +0.0181 | +0.000081 |
| cw025 | trend4h | trendUp | 47,847 | 0.5414 | +0.000623 | 0.5586@0.2853 (13,649) | +0.002966 | 0.5421 | +0.000793 | -0.0007 | -0.000170 |
| cw025 | trend4h | trendDown | 51,409 | 0.5111 | -0.002372 | 0.5094@0.2924 (15,030) | -0.004918 | 0.5046 | -0.002370 | +0.0065 | -0.000002 |
| cw025 | vol4h | volHigh | 74,856 | 0.5211 | -0.001225 | 0.5292@0.2844 (21,290) | -0.001245 | 0.5229 | -0.001119 | -0.0018 | -0.000106 |
| cw025 | vol4h | volLow | 24,400 | 0.5397 | -0.000019 | 0.5432@0.3028 (7,389) | -0.000937 | 0.5220 | -0.000007 | +0.0177 | -0.000012 |
| cw050 | trend4h | trendUp | 47,847 | 0.5385 | +0.000522 | 0.5585@0.2847 (13,622) | +0.002916 | 0.5421 | +0.000793 | -0.0036 | -0.000271 |
| cw050 | trend4h | trendDown | 51,409 | 0.5084 | -0.002523 | 0.5091@0.2921 (15,019) | -0.004943 | 0.5046 | -0.002370 | +0.0038 | -0.000153 |
| cw050 | vol4h | volHigh | 74,856 | 0.5188 | -0.001291 | 0.5290@0.2844 (21,291) | -0.001261 | 0.5229 | -0.001119 | -0.0041 | -0.000173 |
| cw050 | vol4h | volLow | 24,400 | 0.5356 | -0.000332 | 0.5431@0.3012 (7,350) | -0.001045 | 0.5220 | -0.000007 | +0.0136 | -0.000325 |
| cw100 | trend4h | trendUp | 47,847 | 0.5326 | +0.000301 | 0.5571@0.2708 (12,959) | +0.002865 | 0.5421 | +0.000793 | -0.0096 | -0.000492 |
| cw100 | trend4h | trendDown | 51,409 | 0.5070 | -0.002631 | 0.5084@0.2761 (14,195) | -0.005230 | 0.5046 | -0.002370 | +0.0024 | -0.000261 |
| cw100 | vol4h | volHigh | 74,856 | 0.5154 | -0.001361 | 0.5263@0.2692 (20,152) | -0.001453 | 0.5229 | -0.001119 | -0.0075 | -0.000243 |
| cw100 | vol4h | volLow | 24,400 | 0.5314 | -0.000777 | 0.5470@0.2870 (7,002) | -0.001119 | 0.5220 | -0.000007 | +0.0094 | -0.000770 |
| cwf100g2 | trend4h | trendUp | 47,847 | 0.5292 | +0.000175 | 0.5555@0.2558 (12,240) | +0.002878 | 0.5421 | +0.000793 | -0.0130 | -0.000618 |
| cwf100g2 | trend4h | trendDown | 51,409 | 0.5048 | -0.002674 | 0.5090@0.2582 (13,272) | -0.005423 | 0.5046 | -0.002370 | +0.0003 | -0.000304 |
| cwf100g2 | vol4h | volHigh | 74,856 | 0.5127 | -0.001425 | 0.5246@0.2528 (18,923) | -0.001528 | 0.5229 | -0.001119 | -0.0102 | -0.000307 |
| cwf100g2 | vol4h | volLow | 24,400 | 0.5283 | -0.000919 | 0.5505@0.2700 (6,589) | -0.001190 | 0.5220 | -0.000007 | +0.0064 | -0.000912 |
| cwf050g2-e3b300 | trend4h | trendUp | 47,847 | 0.5057 | -0.000628 | 0.5426@0.1601 (7,658) | +0.002075 | 0.5421 | +0.000793 | -0.0365 | -0.001421 |
| cwf050g2-e3b300 | trend4h | trendDown | 51,409 | 0.5010 | -0.002907 | 0.5110@0.1501 (7,714) | -0.006649 | 0.5046 | -0.002370 | -0.0036 | -0.000537 |
| cwf050g2-e3b300 | vol4h | volHigh | 74,856 | 0.5001 | -0.001822 | 0.5141@0.1428 (10,690) | -0.002675 | 0.5229 | -0.001119 | -0.0228 | -0.000704 |
| cwf050g2-e3b300 | vol4h | volLow | 24,400 | 0.5130 | -0.001767 | 0.5555@0.1919 (4,682) | -0.001454 | 0.5220 | -0.000007 | -0.0090 | -0.001760 |
| ctrl-none-e3b300 | trend4h | trendUp | 47,847 | 0.5426 | +0.000669 | 0.5584@0.2935 (14,043) | +0.003141 | 0.5421 | +0.000793 | +0.0005 | -0.000124 |
| ctrl-none-e3b300 | trend4h | trendDown | 51,409 | 0.5106 | -0.002396 | 0.5079@0.2999 (15,419) | -0.004969 | 0.5046 | -0.002370 | +0.0060 | -0.000026 |
| ctrl-none-e3b300 | vol4h | volHigh | 74,856 | 0.5216 | -0.001230 | 0.5272@0.2902 (21,726) | -0.001411 | 0.5229 | -0.001119 | -0.0013 | -0.000111 |
| ctrl-none-e3b300 | vol4h | volLow | 24,400 | 0.5397 | +0.000035 | 0.5455@0.3170 (7,736) | -0.000240 | 0.5220 | -0.000007 | +0.0177 | +0.000042 |

（`bal-cwf050g2-e3b300` 与 `bal-cwf050g2` 的 1-epoch 版本、以及 `bal-cw100cap12`、`bal-focal1`、`bal-focal2` 的分 regime 数字在各自 `*_report.json` 与 `comparison-summary.json` 里，未全部展开。）

要点：

- **r4 复评在 trendUp 桶直接亏 net**：模型 +0.000756 vs alwaysDown +0.000793（-0.37bps），尽管 acc 高 0.26pp；trendDown 桶 acc 高 0.67pp 但 net 仍略差 0.000009；volHigh 桶 acc 基本持平、net 差 0.73bps；**只有 volLow 桶（24,400 行）有正 net 增量**：acc +1.89pp、net +1.30bps（模型 +0.000123 vs alwaysDown -0.000007）。r4 的超额收益基本来自低波动桶。
- **类别平衡候选把低波动桶的净收益优势削掉了**：cw025 volLow net -0.000019（vs alwaysDown -0.000007），cw050 -0.000332，cw100 -0.000777，cwf100g2 -0.000919；trendUp 桶 net 也从 r4 的 +0.000756 降到 cw025 +0.000623、cw050 +0.000522、cwf100g2 +0.000175。cw100 与 cwf100g2 在 trendUp / volHigh 的 acc、net 都显著变差（例如 cw100 trendUp acc 0.5326 vs alwaysDown 0.5421，-0.96pp；cwf100g2 volHigh acc -1.02pp）。
- 长训 + 强平衡（e3b300）在 volLow 的 hc20 acc 0.5555 看似高，但覆盖只有 19.2%，且该桶 overall net -0.001767（比 alwaysDown -0.000007 差 0.176pp），属于用大多数样本亏损换局部高置信准确率。
- 结论：分 regime 看，类别平衡没有在任何一个桶里稳定改善「acc + 扣费 net」；它主要让 trendUp / volHigh 的表现变差，并抹掉 volLow 的 net 优势。

### 4.4 分 kind / profile（简）

byKind（acc / netMean / n；n 对所有模型相同）：

| 模型 | crypto (54,149) | stock (37,184) | etf (4,437) | commodity (3,486) |
|---|---|---|---|---|
| r4 复评 | 0.5428 / -0.000253 | 0.5075 / -0.001615 | 0.5195 / -0.001552 | 0.5103 / -0.001577 |
| r5 | 0.5424 / -0.000259 | 0.5072 / -0.001644 | 0.5177 / -0.001612 | 0.5095 / -0.001594 |
| cw025 | 0.5378 / -0.000407 | 0.5113 / -0.001584 | 0.5188 / -0.001266 | 0.5000 / -0.001594 |
| cw050 | 0.5340 / -0.000563 | 0.5109 / -0.001648 | 0.5118 / -0.001533 | 0.4928 / -0.001781 |
| cw100cap12 | 0.5362 / -0.000475 | 0.5127 / -0.001534 | 0.5166 / -0.001432 | 0.4957 / -0.001712 |
| cwf100g2 | 0.5232 / -0.000977 | 0.5104 / -0.001688 | 0.5103 / -0.001503 | 0.4880 / -0.001945 |
| ctrl-none-e3b300 | 0.5382 / -0.000387 | 0.5109 / -0.001556 | 0.5184 / -0.001544 | 0.5083 / -0.001586 |

类别平衡的损失主要集中在 crypto（r4 0.5428 → cw050 0.5340、cwf100g2 0.5232）和 commodity（cw050 0.4928、cwf100g2 0.4880，均低于 0.5）；stock / etf 有小幅变化但不构成净改善。profile 方面 r4 的 4h 最弱（0.5256 / -0.001250，hc20 0.5322@0.1289），cw025 4h 降到 0.5203 / -0.001407；24h 在 r4 是唯一正 net 的 profile（0.5192 / +0.000751），cw025 24h 为 0.5232 / +0.000809，但整体仍被 4h / 8h 拖累。完整数值见各 report 与 `comparison-summary.json`。

### 4.5 训练耗时

| 项 | 数值 |
|---|---|
| 数据构建（每次重建 dataset，含 evidence） | 13.4–14.8s |
| 训练（1 seed、1 epoch、100 blocks × 32 tokens） | r4 1.38s；r5 1.45s；候选 1.20–1.49s（focal1 1.49s） |
| 训练（3 epoch、300 blocks） | 2.61s（balanced）/ 2.65s（legacy control） |
| report 内 elapsed（data + train + 全量 val/test 推理 + 新 eval） | 16.4–19.8s |
| 外部 wall（含进程启动、数据加载、收尾） | 约 20–24s |
| GPU | RTX 4060 Ti，峰值显存约 111MB（r4 报告） |

训练本身不是瓶颈；新增的 bootstrap CI 与 regime 统计让 eval 多花约 1–2s。所有候选均正常完成，没有 OOM / 超时 / 失败。

---

## 5 解读

1. **类别先验不是当前主要瓶颈**。训练集 y3 是 down 45.97% / flat 10.03% / up 43.99%，并非极端不平衡；把 flat 权重抬到 1.5–2.1 后，模型 predFlat 从 r4 的 1.09% 升到 2.8%–6.3%，predUp 从 13.8% 升到 17.4%–28.1%（长训 e3b300 到 53.6%），但方向准确率、hc20 准确率没有同步提升。相反 overall 下降、netMean 变差。这说明「把 down/up 的损失调平」并不能解决模型的高置信全空问题，反而削弱了原本有效的看空信号。
2. **r4/r5 的高置信本身没有方向增量**。模型在置信度最高的 10%/20%/30% 行上 100% 看空，所以 highConfAcc = 同批行 alwaysDown 的 acc（hc20 53.28% vs 全样本 alwaysDown 52.27% 的 1pp 差是选行效应）。按「highConf 相对 alwaysDown 有增量」这个标准，r4 是 0，r5 也是 0；类别平衡中除 cwf100g2（hc20 +0.25pp，p=0.064）和长训 e3b300（+2.62pp）外也都还是 0。**本轮没有证明类别平衡制造了高置信增量**；cwf100g2 的 hc30 +0.66pp（CI 正）是唯一值得记一笔的信号，但它以 overall 1.08pp、net 0.043pp 的退化为代价，且 hc30 绝对准确率仍低于 r4。
3. **r4 的 overall 准确率增量是真的，但扣费后没有净增量**：+0.47pp acc（CI +0.22~+0.70pp），overall netMean -0.000868 vs alwaysDown -0.000845（Δ -2.3e-5，CI 含 0）。按桶看，正 net 只在 volLow（+1.30bps/笔），trendUp / volHigh 都是负的。类别平衡把这个仅有的正 net 桶也拉低了（cw025 volLow -0.19bps，cw050 -3.32bps）。
4. **r5 对照说明退化不是「多训一步」造成的**：r5（legacy none、r4 warm-start、同配置）overall 0.526971 / net -0.000885，相比 r4 复评只是 -0.043pp / -0.0017pp（在 evidence 漂移与单次采样波动量级）；而 cw050 掉 -0.45pp / -0.019pp、cw100 掉 -0.81pp / -0.035pp。**类别平衡本身带来了额外退化**。长训 legacy 对照 `ctrl-none-e3b300`（0.526034 / -0.000919）也比多数平衡候选好，且高置信增量仍约为 0（hc20 -0.014pp，CI 负但极小），进一步说明问题不在训练步数。
5. **强平衡 + 长训会出现「局部高置信有增量、整体崩」**：e3b300 的 hc20 准确率增量 +2.62pp、CI 正，但覆盖从 28.6% 掉到 15.5%，overall 0.5033、net -0.001809；这是把模型推向更多看多/f lat 后，在高置信子集上过拟合到某些行情，代价是整体方向与净收益。这个结果不能用于上线，但提示：如果目标真是「高置信相对 alwaysDown 有增量」，需要在保持 overall/net 的前提下单独做置信度校准 / 阈值 / 方向判别，而不是全局类别加权。

---

## 6 是否建议上线 / 是否达到门控

**建议：不上线任何类别平衡候选；自动训练默认保持 `--class-balance none`；r5 保持 active。** 理由：

- 按本任务给出的优先级（highConf 相对 alwaysDown 要有增量、扣费后 net 不恶化），落成 4 条可核对的标准：
  1. highConf20 相对同批行 alwaysDown 的 Δacc 95% CI 下界 > 0；
  2. overall netMean 不差于 r4 复评（-0.00086805），hc20 netMean 不差于 r4（-0.00121085），且 overall netMean 不差于 alwaysDown（-0.00084529）；
  3. overall acc 不低于 r4 复评（0.527404）或至少不明显劣化（≤0.2pp），且不低于 alwaysDown（0.522679）；
  4. 分 regime 不出现方向性退化（至少 trendUp / volHigh / volLow 不出现明显负增量）。

  逐项看：**没有一组同时满足**。cw025 的 overall acc 0.525691（-0.17pp vs r4）、overall net -0.000928（差于 r4 与 alwaysDown）、hc20 Δacc=0；cw050 overall -0.45pp、net -0.001055、hc20 Δ=0；cw100 / cwf 更差；cwf100g2 只在 hc20 勉强正、hc30 正，但 overall -1.08pp、net -0.001301；e3b300 旧门控都不过。
- **现有自动门控（one-evolve.mjs `gateCandidate`）会放行 10 组候选里的 9 组**（除 e3b300 外，含 legacy 长训对照 ctrl-none-e3b300）：阈值是 minSamples 300、minOverallAcc 0.50、minHighConfAcc 0.50、minHighConfSamples 50、minNetMean -0.0015、maxBaselineGap 0.01。cw025/cw050/cw100/cw100cap12/focal1/focal2/cwf050g2/cwf100g2 全部满足这些数值门槛（cw100 net -0.001218 > -0.0015；baseline gap 最大 0.61pp < 1pp）。**这并不说明它们值得上线，只说明旧门控只看 overall/hc 绝对值，不看「高置信相对 alwaysDown 的增量」和「相对当前 active 是否退化」。** 如果未来要接类别平衡或其它 loss 改动，建议把本节 1–3 纳入门控（至少作为警告项），但这属于门控/发布策略变更，不在本轮范围，本轮没有改 `one-evolve.mjs` 或 config。
- 本轮没有改动 active/deploy/config。自动 worker 在 20:53 本地（12:53Z）按旧配置从 r4 训练出 r5 并自动过门/上线（`ys-macro-one-r5-20261219-125337`）；这是 worker 的既有行为，不是本实验触发，本实验也没有回滚或干预。所有候选只存在于 `C:\deepseek-harness\repro\one-balance-20261219\candidates\`。

---

## 7 局限与风险

- **单 seed、单窗口、多次比较**：1 seed、1 epoch、100 blocks（每 epoch 仅 100×32=3,200 个 token，约 0.5% 训练集）；9 组类别平衡配置是探索性扫参，没做 nested CV / 多重比较校正，任何「最好的候选」都带选择偏差；结论只对 2026-11-01..2026-12-19 的 test 窗口成立，不能外推到更早/更晚或实盘。
- **证据特征来自实时 state**：evidence 读 D-01 实时 state，r4 原报告（20:23）与复评（约 21:00）有 3e-5 acc 的漂移；候选之间也未必完全同一 evidence 快照（全部在 20:50–20:59 本地间跑）。差异量级远小于候选退化，但严格因果对比应固定 evidence 快照；当前无法从报告还原。
- **r4/r5 的 regime 对照依赖复评**：r4 原报告没有 `regimes`/`edgeVsAlwaysDown`；r4 复评是同一个 ckpt、同一 test 窗口、新 eval 的 post-hoc 结果，不是重新训练；它与 r4 原报告的 overall/hc 差 3e-5。r5 是自动训练在 20:53 产生的，和候选并非完全同步的 evidence 快照，但配置和 r4 相同、可作趋势参照。
- **regime 只是代理**：用因果 mom4 的横截面均值/离散度分桶，不是官方宏观/波动率 regime 标签；val 中位数作 vol 阈值、test 分布偏移会让桶大小变化（trendUp 47,847 / trendDown 51,409；volHigh 74,856 / volLow 24,400，volLow 只占 24.6%）；桶内 highConf 没有单独存 alwaysDown 行，严格增量只看总体/hc 档。
- **highConf 子集由模型自己选**：alwaysDown 在同批行上只是方向基线，不代表 alwaysDown 会选这些行；不同模型的 highConf 阈值/覆盖不同（hc20 覆盖 25.7%–29.7%），跨模型比较高置信 acc 必须同时看覆盖和 rows。
- **数据 split 覆盖失效**：`one_train.py` 的 `--train-end/--val-start/--val-end/--test-start` 实际不改变 base split（默认参数绑定）；r4、r5、本实验全部落在默认切分上（train ≤ 2026-09-30、val 2026-10、test ≥ 2026-11-01）。如果本意是滚动窗口（one_train 日志打印的是 `trainEnd=2026-12-17`），需要另修 `one_train.py`/`v3_data.py` 的传参并重新验证；这会改变自动训练行为，本轮未碰。
- **成本口径**：只有 16bps 固定往返成本 + flat 带 ±16bps；没有滑点、冲击、资金费、股票借券/融资成本、成交约束；netMean 是每笔等权平均而不是按仓位/资金加权的组合收益；hitRateAfterCost 只看正负，不看幅度。alwaysDown 的 netMean 是「每笔都做空」的算术平均，不是可实现组合（还需考虑做空可得性/成本）。
- **类别平衡只作用于 3 类 CE/focal**：没有改阈值、没有改置信度校准、没有做 logit prior adjustment、没有对 flat 单独做方向中性处理；power=0.5/1.0 的 flat 权重抬升会系统性改变 pup 与 highConf 选择。方向指标用 `P(up)+0.5P(flat)` 是既有口径，不是本轮新定义；`acc3` 与方向 acc 不是同一回事。
- **长训探针只是 3ep/300blk 一档**：不构成对「更多训练是否能救回来」的完整探索；`cwf050g2-e3b300` 的 hc20 +2.62pp 是在覆盖 15.5%、overall 50.33% 下的局部结果，不能当成方法有效。
- **D-01 侧其他模块未回归**：本轮只跑了 fullmarket 的 eval / v3 合成测试和新增测试；没有动 D-01 JS 单测/界面/paper runner，也没有重新跑 auto-deploy 集成流程。active 已被自动 worker 切到 r5，这是外部状态变化。

---

## 8 复现与输出路径

- 实验根目录：`C:\deepseek-harness\repro\one-balance-20261219\`
  - `candidates\<tag>\<tag>_report.json` / `_ckpt.pt` / `train.stdout.log` / `train.stderr.log`（9 组类别平衡 + `ctrl-none-e3b300`）
  - `r4-reeval\r4-reeval_report.json` / `_REPORT.md`（r4 复评）
  - `comparison-summary.json`（13 行：r4 原报告 / r4 复评 / r5 / 9 组平衡 / legacy 长训对照，含 overall、hc10/20/30、edge、CI、旧门控结果）
  - `run_candidates.ps1`（候选批量命令；`-TagList` 可只跑部分 tag）
- r4 原报告：`state\yuanxi\one\candidates\round-004\one-r4_report.json`；r5 自动报告：`state\yuanxi\one\candidates\round-005\one-r5_report.json`。
- r4 复评命令（不训练、不写 active）：

```powershell
cd C:\deepseek-harness\repos\d01-cockpit-quant
& 'C:\deepseek-harness\.venv\Scripts\python.exe' scripts\one-balance-reeval.py `
  --ckpt 'C:\Users\peng\.dsh\d01-quant\state\yuanxi\one\models\ys-macro-one-r4-20261219-122317.pt' `
  --out-dir 'C:\deepseek-harness\repro\one-balance-20261219\r4-reeval' --tag r4-reeval `
  --orig-report 'C:\Users\peng\.dsh\d01-quant\state\yuanxi\one\candidates\round-004\one-r4_report.json'
```

- 单条候选命令模板（完整参数与 9 组清单见 `scripts/one-balance-experiment.md`）：

```powershell
& 'C:\deepseek-harness\.venv\Scripts\python.exe' `
  'C:\deepseek-harness\repos\Project-YUANSHI\tools\yuanshi_macro\fullmarket\one_train.py' `
  --out-dir 'C:\deepseek-harness\repro\one-balance-20261219\candidates\bal-cw050' --tag bal-cw050 `
  --init-from 'C:\Users\peng\.dsh\d01-quant\state\yuanxi\one\models\ys-macro-one-r4-20261219-122317.pt' `
  --data-dir 'C:\deepseek-harness\fullmarket-live-data' --state-dir 'C:\deepseek-harness\fullmarket-state' `
  --evidence-state-dir 'C:\Users\peng\.dsh\d01-quant\state' `
  --epochs 1 --max-train-blocks 100 --val-groups 24 --max-hours 0.05 --lr 2e-4 --device cuda `
  --class-balance class_weight --class-weight-power 0.5
```

- 复评/汇总命令不碰 GPU 训练；`one_train.py` 每轮只写 `--out-dir`（本实验都在 repro 下，且 `--no-copy`）。若需清理，只删 `repro\one-balance-20261219\`；代码改动、测试与本报告保留。
- 本报告写入前，目标路径已有一份 20:57 的中间草稿（记 7 组候选、并称 r4/r5 无 regime 字段）；本版按完整数据重写，修正为 9 组平衡 + 1 组 legacy 长训对照，并补入 r4 复评的 regime / 配对增量（r5 自动报告本身已有 regime 字段）。
