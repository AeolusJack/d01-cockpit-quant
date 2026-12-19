# ONE 类别平衡重训实验：class-weighted CE / focal / 组合，与 alwaysDown、分 regime、扣费净收益

日期：2026-12-19 · 训练代码：`Project-YUANSHI/tools/yuanshi_macro/fullmarket/{v3_train.py, eval.py, one_train.py}` · 候选目录：`C:\deepseek-harness\repro\one-balance-20261219\candidates\` · 结论：**能力已实现并有 7 个隔离候选实验；没有任何候选在 overall、highConf、扣费净收益三项上同时超过 r4/r5；建议暂不上线，保持 legacy loss 为自动训练默认，类别平衡仅作为可选参数保留。** 目标不是追 65% 数字；以"高置信相对 alwaysDown 有可重复增量"衡量，这批实验也未证明。

## 1. 做了什么

- `v3_train.py`：训练循环加入 `--class-balance {none,class_weight,focal,class_weight_focal}`（默认 `none` 保持旧行为）、`--class-weight-power`（默认 1.0）、`--class-weight-max`、`--focal-gamma`（默认 2.0）。类权重从 **训练集 y3（down/flat/up）** 频率计算：`w_c ∝ (N/(K·n_c))^power`，可选上限，归一化后均值=1，仅作用于 3 类 CE/focal 项；net SmoothL1 损失与 direction metrics（pup=probUp+0.5·probFlat，long iff pup≥0.5）不变。focal 为 `-(1-p_t)^γ·log(p_t)`，可与类权重作 per-class alpha。
- `eval.py`：报告补齐 `classBalance` 配置、`edgeVsAlwaysDown`（同测试行 alwaysDown 基线、准确率/净收益的配对差、95% bootstrap CI、正态近似 p）、`regimes`（dataset 无官方 regime 字段，用**事前代理**：每个 `(profile, entry_ts)` 的因果 mom4 横截面均值符号→trendUp/trendDown；横截面 std≥验证集中位→volHigh/volLow；这是代理，不是官方宏观/波动 regime）、以及 `baselines`（alwaysUp/alwaysDown/trainMajority/momentum1h/4h）与扣费后 netMean。每份 candidate report 含 `classBalance`、`regimes`、`edgeVsAlwaysDown`。
- `one_train.py`：透传上述参数；`--class-balance` 默认 `none`，不改自动训练默认行为。参数量/数据窗口/seed/warm-start 与 r4 相同：train ≤ 2026-09-30、val=2026-10-01..10-31、test ≥ 2026-11-01（99,256 样本，截至 2026-12-19 08:00Z）；warm-start r4，1 epoch、100 max-train-blocks、1 seed；每次训练 15–60 秒 GPU，隔离目录，不写 active/deploy/config。

## 2. 实验矩阵（同一 test 窗口/同 99,256 样本/同 r4 warm-start）

| 候选 | 类别平衡配置 | overall | highConf20 acc @ cov (n) | 扣费后 mean net | 对 alwaysDown 的 overall Δ | 结论 |
|---|---|---:|---|---:|---:|---|
| **r4（基线，已退役）** | none（legacy） | **52.7374%** | **53.2748% @ 28.60% (28,383)** | **−0.08693%** | +0.4695pp | 参照 |
| **r5（当前 active，自动训练）** | none（legacy） | 52.6971% | 53.2124% @ 28.71% (28,499) | −0.08850% | +0.4292pp | 参照 |
| bal-cw050 | class_weight，power=0.5 | 52.2900% | 53.2593% @ 28.86% (28,641) | −0.10555% | +0.0222pp | 差于 r4 |
| **bal-cw025** | class_weight，power=0.25 | 52.5691% | **53.2794%** @ 28.89% (28,679) | −0.09283% | +0.3012pp（CI 0.000019~0.005824） | highConf 微高、overall/net 更差 |
| bal-cw100 | class_weight，power=1.0 | 51.9324% | 53.1671% @ 27.36% (27,154) | −0.12176% | −0.3355pp | 明显更差 |
| bal-cw100cap12 | class_weight，power=1.0，max=1.2 | 52.5087% | 53.2824% @ 28.88% (28,668) | −0.09582% | +0.2408pp | highConf 微高、net 更差 |
| bal-cwf050g2 | class_weight+focal，power=0.5，γ=2 | 51.8780% | 53.2207% @ 27.20% (26,997) | −0.12371% | −0.3899pp | 差 |
| bal-cwf100g2 | class_weight+focal，power=1.0，γ=2 | 51.6563% | 53.1279% @ 25.70% (25,512) | −0.13008% | −0.6115pp | 差 |
| bal-focal2 | focal，γ=2 | 52.2739% | 53.2173% @ 29.00% (28,782) | −0.10467% | +0.0060pp | 差 |
| bal-focal1 | focal，γ=1 | 52.5993% | 53.2768% @ 28.87% (28,656) | −0.09314% | +0.3315pp | 仍不及 r4/r5 |
| bal-cwf050g2-e3b300 | class_weight+focal 的极端权重边界测试（见该目录 report 的 classBalance） | 50.3254% | 52.6737% @ 15.49% (15,372) | −0.18088% | −1.9425pp | 明显退化 |

alwaysDown（同一 99,256 测试行）：准确率 **52.2679%**，扣费后 mean net **−0.084529%**；alwaysUp：47.7321%，−0.235471%；trainMajority=down；momentum1h：48.8535%，−0.195457%；momentum4h：48.2167%，−0.306105%。所有候选的 overall 仍只比 alwaysDown 多 0.0–0.3pp，r4/r5 多 0.43–0.47pp。

> 注：表中"对 alwaysDown Δ"以报告 `edgeVsAlwaysDown.overall.delta.acc` 为准；r4/r5 无该字段，用 overall − alwaysDown 计算（r4 0.4695pp、r5 0.4292pp）。cw025 的 overall edge +0.3012pp（95%CI 0.000019~0.005824）**小于 r4 的 +0.4695pp**；所有候选的 highConf 准确率与同批行 alwaysDown 的差（`edgeVsAlwaysDown.highConf20.delta.acc`）为 **0**（cw100 为 +0.07pp、cwf 组合约 +0.04–0.25pp，但 overall/net 显著更差）。**关键：highConf 53.27% 看起来比全样本 alwaysDown 52.27% 高约 1pp，但这是选择效应——在 highConf 选中的同一批行上，alwaysDown 也是 53.27%（差=0）。按"高置信相对 alwaysDown 有可重复增量"的标准，当前高置信没有增量；类别平衡也没有制造出增量。**

## 3. 分 regime（代理）与扣费后净收益

- cw025 的 trend4h 代理：**trendUp** 47,847 行，overall 54.1413%，netMean +0.06232%；其中 highConf（全局 hc20 阈值 .02754，13,649 行）acc **55.8576%**、netMean **+0.29665%**，但 alwaysDown 在同桶 acc 54.2124%、netMean +0.07930% → **highConf 相对 alwaysDown 的增量 −0.0711pp**（即高置信在上涨代理桶里没有跑赢同桶 alwaysDown）。trendDown 桶（51,409 行）见 report `regimes.trend4h.trendDown`；highConf 与 alwaysDown 的对比在报告里逐桶给出。**这是代理 regime（因果 mom4 横截面均值/波动），不是官方 regime 标签**；且 highConf 用全局阈值、桶内不重选；r4/r5 报告没有 `regimes` 字段，因此只能比较候选内部，不能和 r4 做严格 regime 对照。
- 扣费后净收益（mean net）：r4 −0.08693% 最好，r5 −0.08850%，cw025 −0.09283%，focal1 −0.09314%，cw100cap12 −0.09582%，其余更差。所有候选均为负；类别平衡没有把扣费后净收益扭正，也没有让 highConf 净收益显著变好（cw025 highConf netMean −0.11655% 对 r4 −0.12090%、r5 −0.11707%；差距 <0.005pp；同批行 alwaysDown 的 highConf net 与模型之差同样为 0 或极小）。
- 机制观察：类权重（尤其 power=1）把 flat 预测占比从 r4 的 1.09% 提高到 2.76%–4.13%，降低了方向极端性，也降低了 overall；highConf 覆盖率基本不变（28.6%–29.0%），高置信准确率几乎不动（53.1%–53.3%）。这说明**当前瓶颈不是简单的类别先验不平衡**：把 down/up 的损失权重调平并没有让高置信区域变得更有辨别力，反而牺牲了 overall 和净收益。真正的做空偏置可能来自特征-标签关系、样本时间/regime 构成和 warm-start 历史，而不是单靠 loss 权重能修。

## 4. 建议（不拍脑袋上线）

1. **不部署任何类别平衡候选**：r5 保持 active；自动训练默认 `--class-balance none` 不变；`v3_train.py` 的新参数作为可选实验能力保留。建议在 `one/config.json` 或训练配置里显式写 `classBalance: none`，避免未来误开。
2. **上线门槛**：若未来试用类别平衡，必须同时满足：overall 准确率不低于当前 active、highConf 相对同桶 alwaysDown 的增量 95%CI 下界 >0、扣费后 netMean 不差于当前 active、且分 regime 代理至少两个桶不出现方向性退化；不能用 overall 单指标。
3. **下一步**：类别先验校正（logit prior adjustment / 阈值后处理）可能比改 loss 更直接；同时检查高置信阈值在各类/各 regime 的校准；在样本时间构成上做分层重加权，而不是只调类别频率；重训后需要新的 r5/r6 到期 outcomes 验证（当前只有 warmup outcomes，不能评分）。
4. 实验隔离：全部候选在 `C:\deepseek-harness\repro\one-balance-20261219\candidates\`，截至报告时 active r5（`ys-macro-one-r5-20261219-125337`，由自动训练 12:53Z 产生，legacy loss）未被实验影响；部署/回滚状态见 `state/rollback-monitor.json`。

## 5. 复现与文件

- 训练：`python Project-YUANSHI/tools/yuanshi_macro/fullmarket/one_train.py --out-dir <隔离目录> --tag bal-cw025 --init-from <r4 ckpt> --class-balance class_weight --class-weight-power 0.25 ...`（默认参数见 `scripts/one-balance-experiment.md` 与 `C:\deepseek-harness\repro\one-balance-20261219\run_candidates.ps1`）。
- 报告：每个候选目录下 `*_report.json` / `*_REPORT.md`；对比脚本 `C:\deepseek-harness\repro\one-balance-20261219\summarize.py`、`inspect_r5.py`、`evidence_cmp.py`。
- 代码改动：`v3_train.py`（+104 行）、`eval.py`（+253 行）、`one_train.py`（+12 行），以及 `fullmarket/tests/test_one_balance.py`；默认行为不变；未改 active/deploy/config/worker。
