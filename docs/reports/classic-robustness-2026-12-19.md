# 经典策略验证的稳健性审计：12 个验证前窗口、5 档滑点、分层与多重比较

日期：2026-12-19 · 脚本：`scripts/audit-classic-robustness.mjs` · 模块：`packages/d01-quant/quant/world/validation-robustness.js` · 数据：`docs/reports/data/classic-robustness-2026-12-19.bars.json` · 机器可读结果：`docs/reports/classic-robustness-2026-12-19.json` · 结论：**首次 champion 的验证窗口改善不具稳健性：12 个验证前窗口门控 4/12、均值差 −211.44U/窗口、单侧置换 p=0.968、BH 校正后无幸存；列为"弱证据、继续观察"，不把 9 笔/4h 的改善当稳定 edge。**

> **1.0.97 补记（硬门控已接入）**：报告 §7 的建议已落地为代码硬门槛，而不再只是报告。`validation-robustness.robustnessGate()` 要求：验证前窗口 ≥8（默认审计 12）、均值差>0、v3 门控通过率≥50%、单侧精确置换 p<.05、master 族 BH q<.05 至少 1 个；`promoteCandidate()` 现在拒绝没有 `robustness.passed===true` 或审计 artifactHash 与落地权重/tuning 不一致的候选；`autoEvolveClassic` 在单窗口 `verified` 通过后先跑 12 窗口审计（`auditCandidateRobustness`，子进程，结果写 `state/robustness/<candidateId>.json` 与 `.bars.json`），通过才晋级，失败标 `rejected` 并写拒绝原因；审计网络/执行失败不晋级、下一轮重试。已装运行时的 `runtime-manifest` 含 `audit-classic-robustness.mjs`（9 个必需脚本）。首次 champion 是旧协议产物：保持 `weak_robustness_keep_on_probation`，不追认稳定 edge，也不追溯将其降为已证明有效；未来候选无法再走"单窗口 9 笔 → champion"路径。`robustnessGate` 对本次审计结果返回 `passed:false`（均值为负、4/12、p=.968、BH=0），单测见 `tests/robustness-and-model-eval.test.mjs`；`promoteCandidate` 无审计拒绝与 audit→promote 流程见 `tests/recovery-evolve.test.mjs`。

## 1. 为什么还要做这次审计

验证协议 v3（5m 六标的篮子、150 根预热 + 48 根=4h 前瞻、minTrades 5、净>父代、压力净>父代、回撤≤父代）把经典验证从"永远等不到"推进到"能真实晋级"；champion `cand_b38290e6a579193d6c5d013` 于 12:17:55Z 以 9 笔交易、净 −1189.68 对 −1258.42（+68.74U）、压力净 −1303.41 对 −1372.10（+68.69U）、回撤 0.36% 对 0.38% 通过。但这是一个 4 小时、9 笔交易的窗口；一天里 6 个标的可以切出多个 4h 窗口，单一窗口的"赢"完全可能是选择效应。审计的问题不是"再选一个窗口证明它对"，而是：**在验证窗口之前、没有参与选择的一串窗口上，它是否也更好？换滑点、换 regime、按多重比较校正后还站得住吗？**

审计在验证窗口之前取了 12 个连续、不重叠的 4h 窗口（grid：2026-12-16T19:25Z → 2026-12-19T07:55Z；选择窗口 07:55→11:55Z 单列作复现参考，不计入检验）。**这些窗口在 holdout 之前，属于 backtest 稳健性检查，不是新的样本外证据**；窗口共享标的、宏观环境和重叠的预热数据，p 值只具指示性。

## 2. 复现：先确认"回放就是当时验证的那段数据"

用新抓取的 6 标的 5m 数据重跑 v3 窗口：

| 指标 | 存储的 validation | 重放 | 一致 |
|---|---:|---:|---|
| challenger net | −1189.68 | −1189.68 | 是 |
| parent net | −1258.42 | −1258.42 | 是 |
| challenger stressed net | −1303.41 | −1303.41 | 是 |
| parent stressed net | −1372.10 | −1372.10 | 是 |
| datasetHash | 4b4bfdec… | 4b4bfdec… | 是 |

缓存交叉核对（net / parentNet / stressedNet / baselineStressedNet / drawdown / baselineDrawdown）全部相等；`candidate.validation` 的数字不是来的别处。审计期间 `configChanged=false`、`candidatesChanged=false`，快照状态始终 champion。

## 3. 12 个验证前窗口（主假设：2bp 正常 / 4bp 压力，同 v3 门控）

| 窗口 | challenger net | parent net | 差（challenger−parent） | v3 门控 | 6 标的中 challenger 赢/输 |
|---|---:|---:|---:|---|---:|
| w01 | +84.52 | +409.45 | −324.93 | fail | 1/6 |
| w02 | −752.79 | −799.45 | +46.66 | PASS | 4/6 |
| w03 | +94.44 | +495.49 | −401.05 | fail | 1/6 |
| w04 | −274.54 | −193.86 | −80.68 | fail | 1/6 |
| w05 | −1857.25 | −947.16 | −910.09 | fail | 2/6 |
| w06 | −588.30 | −692.07 | +103.77 | PASS | 5/6 |
| w07 | −248.28 | −274.06 | +25.78 | PASS | 2/6 |
| w08 | −1059.28 | −1131.38 | +72.10 | PASS | 6/6 |
| w09 | +774.23 | +1296.80 | −522.57 | fail | 1/6 |
| w10 | −47.14 | −20.33 | −26.81 | fail | 0/6 |
| w11 | −1106.43 | −397.69 | −708.74 | fail | 1/6 |
| w12 | +460.93 | +271.67 | +189.26 | fail | 4/6 |

汇总（2bp）：均值 challenger −376.66 / parent −165.22，**均值差 −211.44U/窗口**，总差 **−2537.30U**；中位差 −53.75；最小 −910.09 / 最大 +189.26；净赢 5 / 输 7；**v3 门控通过 4/12（33.3%）**；压力腿只有 5/12 更好、回撤 8/12 不更差、交易数 11/12 够；challenger 平均交易 11.33 笔 vs parent 9.75 笔。challenger 的总净 −4519.89 对 parent −1982.59——两者都亏，但 challenger 在验证窗口之前的多数窗口亏得更多。

统计：
- 精确符号翻转置换（单侧 greater）：**p = 0.9680**（观察总差 −2537.3；两侧 p = 0.0645）；
- 符号检验（单侧 greater）：p = 0.8062（5 胜 7 负）；
- 配对 bootstrap 95%CI（按窗口重采样）：均值差 **[−418.95, −28.14]U/窗口**（整段为负）；
- 结论：**没有证据表明 challenger 在验证前窗口上优于 parent；点估计反而更差。**

## 4. 滑点敏感性

| 滑点（正常/压力） | 均值差 U/窗口 | 赢/输 | v3 门控通过 | 单侧 p | BH q | Bonferroni p |
|---|---:|---:|---:|---:|---:|---:|
| 0/0 bp | −193.97 | 5/12 | 4/12 | 0.9578 | 0.9751 | 1.0000 |
| 1/2 bp | −202.71 | 5/12 | 4/12 | 0.9639 | 0.9751 | 1.0000 |
| 2/4 bp（主假设） | −211.44 | 5/12 | 4/12 | 0.9680 | 0.9751 | 1.0000 |
| 4/8 bp | −228.89 | 5/12 | 1/12 | 0.9734 | 0.9751 | 1.0000 |
| 6/12 bp | −246.32 | 4/12 | 1/12 | 0.9751 | 0.9751 | 1.0000 |

结论：0bp 到 6bp，均值差始终为负；成本越重，门控通过从 4/12 降到 1/12；没有"某个滑点假设下才成立"的迹象。

## 5. 分层

- 按窗口 modal entry regime（2bp 回放成交）：**trendUp** 8 窗，均值差 −228.61，challenger 2 胜 6 负，门控 1/8；**trendDown** 4 窗，均值差 −177.11，3 胜 1 负，门控 3/4。两类 regime 的均值差都为负；trendDown 的样本只有 4 个窗口，不能单独宣称"下跌市有效"。
- 按 BTC 前景趋势：BTC trendUp 6 窗均值 −282.66（1/6 门控）；range 3 窗 −277.71（1/3）；BTC trendDown 3 窗 −2.75（2/3）。均值为负，没有稳定的 regime 依赖优势。
- 按 symbol 的 6 个分组已写入机器可读结果与脚本输出；6 个 symbol 的 symbol-family 检验 nominal p<.05 0 个、BH 0 个、Bonferroni 0 个（见下）。

## 6. 多重比较

把窗口级（12 个 2bp 窗口）、滑点族（5 个假设）、regime 族（2）、BTC 趋势族（3）、symbol 族（6）以及 12 窗口 × 5 滑点的 60 个网格单元、73 项 master family 全部做精确置换 p 值，并在族内做 Benjamini–Hochberg FDR 与 Bonferroni：

| 族 | m | nominal p<.05 | BH q<.05 | Bonferroni p<.05 |
|---|---:|---:|---:|---:|
| 5 档滑点 | 5 | 0 | 0 | 0 |
| regime | 2 | 0 | 0 | 0 |
| BTC 趋势 | 3 | 0 | 0 | 0 |
| symbol | 6 | 0 | 0 | 0 |
| 2bp 窗口 | 12 | 2（w06 p=.0313、w08 p=.0156） | **0** | 0 |
| 12×5 网格 | 60 | 8（期望约 3 个） | **0** | 0 |
| master 族 | 73 | 8 | **0** | 0 |

- 最小 nominal p 是 `grid:slip0:w08`：p=0.0156，**q=0.2852，Bonferroni=1.0**；没有任何结果在校正后存活。
- 网格 60 个单元里 8 个 nominal p<.05，而全局原假设下期望约 3 个（60×0.05），属于多重比较下的假阳性量级；**不能拿其中两个窗口的 p=.0156/.0313 当"有效"**。
- 唯一"通过 v3 门控"的 4 个窗口里，w02/w06/w07/w08 的 nominal p 分别约 0.156/0.031/0.375/0.016（w06/w08 在 12 窗口族校正后不显著）；验证窗口的 +68.74 是**单窗口、9 笔、选择后的**数字，不构成稳定 edge。

## 7. 对当前 champion 与门控的建议

1. **当前 champion 不因验证窗口的 +68.74U 被当作稳定 edge**：审计结果已写入 `state/classic-robustness.json`（`stable:false`, `verdict:weak_evidence_fail_robustness`）。回滚监控把它标注为 **weak_robustness_keep_on_probation**：保留在实盘（上线后 7 笔、胜率 71%、笔均 +1.4643U、回撤 0.10%，截至 13:0xZ 未触发回滚），继续按后续 N 笔/回撤监控；若后续显著差于父代或回撤超 6% → 自动回滚。**不因回溯窗口单独自动回滚当前 champion**，但也不给"稳健"背书。
2. **未来 auto-promote 候选**应增加稳健性门槛（建议默认加入，而不再只靠单个 4h 窗口）：至少 4 个验证前 4h 窗口、2 档滑点（2bp/4bp）；要求门控通过率 ≥50%、均值差>0、单侧置换 p<0.05，并通过 BH（master 族 q<0.05）或预先限定单一主检验（不要事后从 60 格里挑）；否则只能进入 `probation/observation`，不得直接 champion。当前首次 champion 是既有协议下产生的；把该规则作为后续候选的默认门控。
3. **验证协议 v3 的超参数**（minTrades 5、6 标的、4h）本身可以保留，但要把单窗口结果降级为"证据的一部分"：单窗口只用于 `eligible`，多窗口/多滑点审计通过才 `champion`。这样"首次晋级"仍可发生，但"稳定 edge"需要更硬的证据。
4. **样本量与功效**：12 个窗口 × 约 10 笔 = 约 120 笔，仍不足以在噪声很大的 5m 经典策略上证明小优势；未来积累 ≥30 个非重叠窗口、不同市场阶段（尤其 trendDown / 高波动）后重跑本审计，并在结论里保留"窗口来自同一市场环境、非独立"的限制。
5. 本审计只做评估，没有改 active/config/candidates；`classic-robustness.json` 是只读分析结论，回滚监控只把其当证据标签。

## 8. 复现与文件

```powershell
$env:HTTPS_PROXY='http://127.0.0.1:7890'; $env:HTTP_PROXY='http://127.0.0.1:7890'
$node scripts\audit-classic-robustness.mjs
# 结果: docs/reports/classic-robustness-2026-12-19.json
#       docs/reports/data/classic-robustness-2026-12-19.bars.json
$node scripts\finalize-robustness-verdict.mjs
# 写入 state/classic-robustness.json，供 rollback monitor 读取
```
脚本与模块导出纯函数：`gateWindow`、`summarizeWindows`、`signPermutationPValue`、`signTestPValue`、`bootstrapMeanCI`、`bhAdjust`、`bonferroniAdjust`、`adjustTests`；可用 `--bars <file>` 离线复算（不重抓数据）。
