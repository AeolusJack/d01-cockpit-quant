# 全市场模型怎么选：v3ft_smoke / v3_all / 当前 active v2

> 2026-12-18 21:20 本地 · 直接回答“`ys-macro-v3ft_smoke-20261218-121932` 是最新最全的模型吗，效果如何”。
> 数据来自 `fullmarket-state/research/{v3ft_smoke,v3_all,fullmarket}_report.json` 与 D-01 catalog；测试集相同：2026-11-01→12-18，96,848 条；全部为 corrected tier 口径；**不保证未来、不构成收益承诺**。

## 一句话
`ys-macro-v3ft_smoke-20261218-121932` **是时间上最新的那个文件，也是和 v3_all 一样的“全特征 ALL 434 维 + attention”架构；但它不是“最全/正式训练”的模型，而是一次 1 seed / 3 epoch / 1200 blocks 的 warm-start 续训 smoke（试跑）**：被 catalog 标为 `smoke`、`canActivate.paper=false`、不用于接入。当前真正部署的仍是 **fullmarket v2（172 标的、361 维、无 evidence 73、无 cross-asset attention）**；v3 家族未激活。`v3_all` 才是完整的 3 seeds / 10 epochs / 3000 blocks 的全证据 v3 候选；`v3ft_smoke` 只是它的短续训子版本，用来验证“选基座继续训练 / `--init-from`”链路。

## 三者对比（同一 test 96,848）

| 模型 | 版本/状态 | 特征/架构 | 训练 | test acc | netMean | hc20（阈值） | 65% |
| --- | --- | --- | --- | ---: | ---: | --- | --- |
| **当前 active：fullmarket v2** `ys-macro-fullmarket-20261218-102343` | **当前部署**；paper；canActivate paper/live 条件满足（当前 liveEnabled=false） | 361 维（无 evidence 73，无 attention） | 正式 3 seeds；172 标的；516,484 参数 | 0.505028 | −0.001937 | 0.518696@25.60%（0.14327） | 未达 |
| **v3_all** `ys-macro-v3_all-20261218-104323` | 正式 v3 候选；`canActivate.paper=true`；未激活 | **ALL 434 = 361+73 evidence**；跨资产 same-entry attention；765,780 参数 | 3 seeds [41,42,43]；10 epochs / max 3000 blocks / patience 4；train 126.87s；9.07MB ckpt | 0.530636 | −0.000563 | 0.536218@26.63%（0.02777） | 未达 |
| **v3ft_smoke** `ys-macro-v3ft_smoke-20261218-121932` | **smoke / 试跑，不用于接入**（`canActivate.paper=false`）；v3_all 的 warm-start 子版本 | 同 ALL 434 / attention / 765,780 参数；输入 434 | **1 seed [41]；3 epochs；maxTrainBlocks 1200；train 6.84s；总 22.87s；3.0MB ckpt**；`parentVersion=v3_all` | **0.534921** | **−0.000502** | **0.539984@37.08%**（0.03224） | 未达 |
| 基线 alwaysDown | — | 永远做空 | — | 0.528612 | −0.000515 | — | — |
| 基线 alwaysUp / mom4 | — | — | — | 0.471388 / 0.481156 | — | — | — |

- **v3ft_smoke 的高置信数字看起来比 v3_all 好**（acc +0.43pp；hc20 +0.38pp；净收益 −0.000502 vs −0.000563，略好于 alwaysDown 的 −0.000515 但差距在噪声级）；但：
  1. 它只做了 **1 个 seed、3 epochs、1200 blocks、6.84 秒训练**，是 warm-start 链路验证，不是完整训练；`smoke` 标记、不可接入；
  2. 训练窗口相同（train ≤ 2026-09-30、val 10 月、test 11-01→12-18），**没有 walk-forward 多窗口 OOS、没有 gate 晋升**；自进化 3 窗口仍 0 accepted/3 rejected（候选跨窗口 std 0.0333、最差 0.4722）；
  3. test 期普跌：true flat 9.34%，pred flat 仅 2.16%；overall/hc 仍 **远未达 65%**；netMean 仍 **负**；高置信覆盖 37.08% 部分来自更低阈值 0.03224（v3_all 0.02777）与更高门槛覆盖率；不能把“覆盖更高/略高 acc”当作准确率或 edge；
  4. 训练时 evidence 仅尾段、train/val 全 mask0；live evidence 稀疏且 OOD（v3 的 evidence 增量未被验证）；`v3ft_smoke` 没有独立实盘/模拟成绩；
  5. `v3ft_smoke` 与 `v3_all` 的架构/特征相同（434 + attention + evidence 73）→ 若问“特征最全”，是 v3_all 家族；若问“最新文件”，是 smoke；若问“正式训练最全”，是 **v3_all**；若问“当前实际部署”，是 **v2**。
- **结论**：`v3ft_smoke` 不是“最新最全的可用模型”，只是最新的一次 smoke 续训验证；不要按名字/时间把它当 production 或最强模型。要体验 ALL 特征，选 `ys-macro-v3_all-20261218-104323` 先「用于模拟盘」（`canActivate.paper=true`），但必须知道它没有稳定 edge、证据稀疏；当前默认部署 v2 也是弱模型（test acc 0.5050）。自进化门控没有接受任何候选；没有模型达到 65%；不保证盈利。
- **为什么 v3ft_smoke 会出现在列表**：训练室“选基座继续训练”会产出一个新的隔离版本；smoke 是 service-dev 为验证 `v3_train.py --init-from` 跑的小规模续训；它出现在模型列表便于证明链路和 lineage（parent=v3_all），但 UI 说明明确“试跑模型（不用于接入）/仅用于验证链路”；`canActivate` 原因也拒绝。可以「移除」隐藏它（软隐藏，不删文件），之后用「加载模型」可恢复。
- **当前 paper**：active 是 v2，不是 v3/v3ft；12h 20 highConf → 6 个 paper 空单；纯 paper，真实 5.98U 空仓；paper 不盈利。要切 v3_all 仅建议先 paper，并按之前说明：v3 live 已可用但 evidence 5–6/8 组可用、OOD、无 edge；切模型前先停/确认，不用自动 live。
