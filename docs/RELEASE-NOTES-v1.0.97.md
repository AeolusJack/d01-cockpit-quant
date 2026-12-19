> **已被 1.0.98 取代（1.0.98 修复了 1.0.97 引入的校准视图 valid/highConf 不一致；其余 1.0.97 修复保留）**

# D-01 Cockpit v1.0.97 — 清掉上一版留下的全部问题：测试全绿、ONE 训练 split 修复与门控加固、经典稳健性硬门控、宏模型 valid 语义修复

2026-12-19 · Windows x64 · **1.0.97 取代 1.0.96（1.0.95 及更早保留；1.0.64 撤回）**。1.0.96 的发布说明列出的未完成项/已知失败，本版逐项处理；修复过程中新发现的问题也一并处理。

## 1. 全量回归：38 项失败 → 0 失败（750 tests：749 pass / 1 skip / 0 fail）

1.0.96 全量是 774 tests：736 pass / 38 fail。逐项处理：

- **31 项旧版 UI 布局测试**（`yuanxi-ui.test.mjs` 的 767–2991 行）：针对 1.0.89 起已移除的「统一模型效果 / 元始训练室 / 上线与 7 天模拟盘 / 模型版本 / 宏模型手动部署 / 模型与接入 / 模型管理」旧卡片；产品现为 ONE 单模型页，这些测试永久过时。**删除 31 个过时测试块**（约 100KB），保留该文件当前有效的 12 个（nav/status/poll/元始状态/当前复制字典/构建一致性/模型决策链渲染）。新增 `tests/yuanxi-one-ui-contract.test.mjs`（2 项）验证当前 ONE-only 页面（`◆ YUANSHI-ONE · 单一全市场持续进化模型`、当前预测）且旧组件 `UnifiedModelCard / YuanxiTrainingRoom / ModelAccess / ModelManagement` 不再存在；当前 ONE 控件/池/自进化/回滚 UI 另由 `yuanxi-one.test.mjs`、`yuanxi-control-ui.test.mjs`、`yuanxi-pool-ui.test.mjs`、`rollback-monitor.test.mjs`、`yuanxi-one-ui-contract.test.mjs` 覆盖。不是 skip 旧测试，而是按当前产品契约重写测试面。
- **`yuanxi-macro-fullmarket`（1 项真实 bug）**：横截面校准把 `row.valid = cal.high` 写回，导致 172 个全市场预测中 60% 的「被覆盖但相对低置信」行从 `valid:true` 变成 false，破坏 valid=覆盖 语义与 172 覆盖断言。已修复：`macro.js` 不再用 `cal.high` 覆盖 `row.valid`；可交易高置信仍由 `highConf`+`lowConfidence` 表达。`macro-calibration` / `macro-forecast-ui-values` / `yuanxi-macro-fullmarket` 8 项通过。
- **`fullmarket-paper-data`（1 项时间依赖）**：测试的 80 根快照 fixture 固定在 2026-12-18 12:00Z，`perpBars` 读真实墙钟，跨过 2h 后 stale，回落到 Binance 假标的 400。已在该用例内用当前整点时间重建 80 根新鲜快照并用同一 `wallNow` 断言 live；通过且不再随日期退化。
- **`yuanxi-macro-platform`（3 项过期断言）**：旧测试期望 v1 `live.py` argv（`--state-dir --days --warmup-days --evolve-every --min-experience…`），当前 live loop 是 `--loop --state-dir --ckpt --data-dir --threshold --days --interval --grace`；自动发现现在返回 `live_v3.py` 或 `live.py`。已按当前契约断言关键 flag 与「运行时保持原 argv」；15/15 通过。
- **`order-settlement`（1 项过期契约）**：当前有意行为是 OKX `orderStatus` 累计成交权威、fills 历史滞后时按累计 inferred 结算并标 `fillsInferred:true`（旧实现永远 unknown 卡住 recovery）。测试改为验证该 fallback 与 terminal 幂等；8/8 通过。
- **`import-export`（1 项平台限制）**：Windows 无 symlink 权限时 fixture 创建 EPERM；仅在该情况下 `t.skip('host cannot create symlinks')`，有权限环境仍真实检测符号链接。全量因此 1 skipped（不是失败）。

**最终全量：750 tests / 749 pass / 1 skipped / 0 fail / 0 cancelled**（`node --test` 全部 110 个 test 文件；日志 `C:\deepseek-harness\demo\full-tests4.out.txt`）。新增/修改的测试：one-gate 4、recovery-evolve 2、robustness-and-model-eval 5、yuanxi-one-ui-contract 2；`one_split` Python 3 项 + `test_one_balance` 3 项通过。

## 2. 贡献归因：实盘首个新平仓已带真实 contributions 与成交后归因

- 13:09:11Z ARXUSDT long 平仓：`contributions` **8 条**、`attribution` 4 条对齐/非对齐项、`contributors: ['trend','capital','breakout','yuanshi']`，pnl −3.04；`notional`/`ensemble` 同存。1.0.96 后新开的 ALLOUSDT 影子仓也带 8 条贡献与 `ensemble:short`。
- 贡献候选仍待更多平仓：`evolveFromJournal` 要 ≥3 笔有贡献 + 总贡献观察 ≥6 且单策略样本≥5 才调权；截至 13:32Z journal 67 笔中仅 1 笔贡献平仓（13:09 后无新平仓），故未生成真实贡献候选；旧 66 笔按 legacy fallback（不冒充）。这是数据积累节奏，不是链路故障；代码/回填/候选生成/相对归因单测仍全通过。

## 3. ONE 训练 rolling split 修复 + 默认 holdout 加宽

- **真实 bug**：`one_train.py` 设置 `dataset.TRAIN_END/VAL_START/VAL_END/TEST_START` 后调用 `v3_train.main()`，但 `v3_data.build_v3_dataset()` 调 `FMD.build_dataset(...)` 不传 split；`dataset.build_dataset` 默认参数在定义时绑定 → 实际一直用固定的 train≤2026-09-30 / val=10 月 / test≥11-01，而日志/覆盖统计声称 rolling。修复：`v3_data.py` 显式传 `train_end=FMD.TRAIN_END, val_start=FMD.VAL_START, val_end=FMD.VAL_END, test_start=FMD.TEST_START`；`_coverage` 原本就读 globals，现在二者一致。回归测试 `Project-YUANSHI/tools/yuanshi_macro/fullmarket/tests/test_one_split.py`（3 项：kwargs 捕获、one_train 设置、v3_data 显式传参）。
- **默认 holdout 加宽**：修复后 1 天 rolling（train≤d-2、val=d-1、test=d）只有 860 测试行 / 60 高置信行，r6 全指标被噪声拉崩（overall 45.35%、hc 35.00%、net −0.865%、highConf edge 0）。改为 **7 天滚动 holdout**（train≤d-14、val=d-13..d-7、test=最近 6 天；实际 13,244 测试行 / 2,180 高置信行），r7 结果 overall 49.00%、hc 45.09%、net −0.493%，仍被新门控拒绝；**r5 保持 active**（没有为了"让自动训练能上线"而放水）。1 天/7 天两次真实训练均已完成（`C:\deepseek-harness\repro\one-split-20261219\`），r6/r7 拒绝记录在 `candidates/round-006/007`。`one_train.py` docstring 与 `one-core` holdout 默认同步更新；下一次自动训练 14:01Z。
- 类别平衡实验（固定 split 的 10 组）保留为发现问题的证据，未改变"无 same-row 增量、不上线、默认 none"的结论；报告顶部补记 1.0.97 修复。

## 4. ONE 门控加固：旧门控会放行 9/10，现要求同批 alwaysDown 增量 + 相对 active 不退化

- 发现：旧 `gateCandidate` 只看 overall/hc 绝对值，10 组类平衡候选里 9 组（除 e3b300）都能过；而 r4/r5/多数候选的 highConf20 子集 100% 全空，`edgeVsAlwaysDown.highConf20.delta.acc` 严格为 0——53.27% 只是选行效应。
- 修复：抽出纯模块 **`scripts/one-gate.mjs`**（`DEFAULT_ONE_GATE`、`gateCandidate(res, config, active)`），`one-evolve` import 并在 `trainCycle` 传 `active`；`one_train.py` 的 ONE_RESULT 现在带 `overallEdgeVsAlwaysDown`、`highConfEdgeVsAlwaysDown`、`split`。
- 新增门槛（默认）：
  - 高置信相对同批 alwaysDown：`Δacc ≥ 0.1pp` 且 95%CI 下界 **> 0**；
  - overall 相对同批 alwaysDown：95%CI 下界 **> 0**；
  - 扣费后整体 net 不得比同批 alwaysDown 低超过 **0.02pp**；
  - 相对当前 active：overall 降幅 ≤1pp、高置信降幅 ≤1pp、净收益降幅 ≤0.05pp；
  - 原有 minSamples/minOverallAcc/minHighConfAcc/minHighConfSamples/minNetMean/maxBaselineGap 保留。缺 edge 字段直接拒绝（不能只看绝对准确率）。
- 结果：r6/r7 均被拒，拒绝原因明确列出 highConf Δacc 0.00pp、CI 下界 0.00pp、overall 低于 active 7.35pp 等；**r6/r7 不 promotion、不 deploy、r5 仍 active**。`tests/one-gate.test.mjs` 4 项：旧式"高置信 edge=0"候选全拒、cwf100g2 式 CI 含 0 拒、e3b300 式 overall/net 崩拒、真实正 edge + 不劣化 active 的合成候选通过、缺失/退化拒绝、接线/ONERESULT 字段/runtime 清单检查；`recovery-evolve` 增加"单窗口过但稳健性审计失败不得 promote"用例。

## 5. 经典 auto-promote 硬门控：单窗口 9 笔不再能成为 champion

- `validation-robustness.robustnessGate(result, {minWindows=8,minPassRate=.5,alpha=.05})`：要求 12 窗口审计（至少 8）、均值差>0、v3 门控通过率≥50%、单侧精确置换 p<.05、master 族 BH q<.05 幸存≥1。对 1.0.96 的首次 champion 审计结果返回 **passed:false**（均值 −211.44U/窗、4/12、p=.968、BH=0）。
- `strategy-evolve.setCandidateRobustness(id, verdict)` 写候选 `robustness`；失败 → status `rejected` + `rejectionReason`；通过 → `eligible`。`verifyCandidate` 在新 artifact 验证时清掉旧 robustness（同 artifact 缓存保留）。
- `promoteCandidate(id)` 新增硬校验：无 `robustness.passed===true` → 抛「候选缺少多窗口稳健性审计通过标记；单窗口 9 笔改善不能直接晋级 champion」；审计 artifactHash 与落地权重/tuning hash 不一致 → 抛「稳健性审计对象与落地对象不一致」；原有 validation/artifactHash/config 匹配检查保留。
- `classic-evolve.autoEvolveClassic`：在单窗口 `verified`/`eligible` 通过后先跑 `auditCandidateRobustness(candidate)`（子进程调用 `audit-classic-robustness.mjs --candidate id --windows 12 --out state/robustness/<id>.json --bars state/robustness/<id>.bars.json --refresh-bars`，带代理 env 回退；超时 180s）；通过才 `promote`，失败 `rejected` 并记 `robustnessRejected/robustnessFailures`，网络/审计执行错误不晋级并在下轮重试。结果写 `state/classic-evolve.json`，note 明确「多窗口稳健性审计」。
- 运行时：`audit-classic-robustness.mjs` 加入 `runtimeScripts` 与 `RUNTIME_REQUIRED`（**9 个必需脚本**）。已安装运行时实际执行 `...\resources\app\runtime\scripts\audit-classic-robustness.mjs --candidate cand_b382… --windows 12` 成功（exit 0），结果与仓库审计一致，`robustnessGate` 返回 passed:false：`验证前窗口 challenger 均值差 -211.44U/窗口 不 > 0；v3 门控通过率 33.3% < 50%（4/12）；单侧精确置换 p=0.968 未 < 0.05；BH 幸存 0`（`state/robustness/runtime-check.json`）。
- 首次 champion 仍按 `weak_robustness_keep_on_probation` 保留观察（上线后 9 笔、胜率 67%、笔均 +1.35U、回撤 0.10%，未触发回滚），不追认为稳定 edge；**未来候选不能再走单窗口路径**。测试：`robustness-and-model-eval.test.mjs` 5 项（含 gate/接线/promote 硬校验源码）；`recovery-evolve.test.mjs` 2 项（audit 通过才 promote；audit 失败绝不 promote）。

## 6. 其它一并处理

- **一致性检查误报（1.0.97 修复过程中发现）**：1.0.97 新门控让 r6/r7 被拒，`consistency-check` 原来的 `one_last_gate_failed` 只要 `status.lastGate.passed=false` 就报「当前 active 仍是该轮候选」——实际 active 仍是 r5、被拒候选没落地，这是正常状态。已改为：仅当被拒候选版本等于 active（或最近轮 accepted=true 却 gate=false）才报错；否则记 `one_last_gate_rejected_kept_active` 通过项。实测 `/evolution/consistency/tick` 返回 `ok:true / issues:[]`，含该通过项；`tests/consistency-engineering.test.mjs` 增加「rejected round + unchanged active 正常」「被拒候选变成 active 必须报错」断言。

- 宏模型 `valid` 语义修复（见 §1）：`valid` 表示「有原始预测/被覆盖」，可交易高置信用 `highConf`、`lowConfidence`、`tradable` 逻辑；不再让横截面校准把 172 覆盖里的 60% 变 invalid。
- `runtime-manifest` 9 项（新增 one-gate、audit-classic-robustness）；构建校验通过；安装器沿用 1.0.96 的旧进程检测/清理/产物校验；一致性 `/evolution/consistency/tick` 通过（当前 runtime、champion、ONE active=r5 均一致）。
- 自进化页回滚/一致性/加载/错误重试仍正常；`rollback-monitor` 保持 classic holding + weak-evidence、ONE collecting。
- 旧 `one-balance` 报告、robustness 报告已补 1.0.97 修复说明；论文补记 $1.0.97。
- 当前 live：1.0.97 PID 43520 / CDP 9376；ONE worker PID 46392 从**已安装 runtime** 启动（1.0.97）；active r5；r6/r7 拒绝；下一轮 14:01Z；实盘 10 仓、tickError:null、session running；经典 champion 继续 probation；一致性 ok。

## 7. 资产 / 状态

- exe **116,275,408** / SHA-256 `B0F2CD03E469B6DBEEAE1765AE4DB16D250B124FFAE40A0F2C6F4FE9B60B0C61`
- blockmap 121,972 / `1A6BF13F876CF78DF4986EF60817C0014B5B1D07355ADDE5A428521AF51B2B29`
- latest.yml `FD1886FCEDDC010AD5DC0FB3D9CA85B35930F60E71F53CD8E7C808D62884F4AF`；sha512 `Rmrt4xFvk3LM0k/uqCLj5OFuALSR8ajKerqwUmefQKq194n+TIV3JcrJg3K5ZpOlNMVxeHeX9gHF94FuXsxQ8w==`；releaseDate `2026-12-19T13:40:43.581Z`；桌面/下载 1.0.97；1.0.96/1.0.95 保留。
- 测试：750 tests / 749 pass / 1 skipped（Windows symlink 权限）/ 0 fail；Python ONE 6 项通过；全量日志在 `C:\deepseek-harness\demo\full-tests4.out.txt`。
- 报告：`docs/reports/one-class-balance-2026-12-19.md`、`docs/reports/classic-robustness-2026-12-19.md`（1.0.97 补记）；发布说明本文件；论文 `docs/YUANSHI-ONE-PAPER.md` 补记 1.0.97。

## 8. 仍待真实数据（非代码缺陷，明确不冒充）

- 贡献候选需 ≥3 笔带 contributions 的新平仓；截至 13:32Z 只有 13:09 ARX 一笔（8 贡献/4 对齐），所以尚无真实贡献候选。下一笔平仓会自动累计；代码路径已用真实 ARX 记录验证。
- 经典硬门控尚无"通过审计并晋级"的新候选可实测（需要 ≥5 笔新平仓→新候选→4h 窗口→审计）；它已用「首次 champion 审计结果 → passed:false」和注入/流程单测验证；运行时审计脚本已在已安装 runtime 真实跑通。
- 类别平衡未上线（无 same-row 增量）；r5 active；自动训练默认 none。
- 1 天/7 天 rolling 的 r6/r7 均被拒是**预期安全结果**，不是失败；r8（14:01Z）继续按 7 天滚动 + 新门控训练。7 天滚动是否长期能产生可晋级模型需更多轮；当前 r5 是 1.0.96 之前固定窗口训练的 active，仍保留 previousActive r4 可回滚。

## 9. 最后补记：真实贡献候选已生成 + 两个权重边界 bug

- **真实贡献候选 `cand_c86818721a4e03c1c4e38ff4`**（13:40:05Z，由真实 journal 的 4 笔贡献/12 条策略贡献经 `evolveFromJournal` 生成）：parent 1.6 / tuning 1.23,1.91；**trend 1.6→1.618、capital 1.6→1.618、shock 1.6→1.586**（按相对对齐收益正/负区分），tuning 1.23/1.91→1.15/1.79；`changes` 3 项 + `tuningChanges` 2 项；状态 candidate，等待 4h 验证 + 12 窗口稳健性审计，**不直接晋级**。
- **修复权重上限冲突**：旧上限 1.58 低于当前 champion 权重 1.6，导致所有“上调”被夹回 1.58（赢家反而降权，上调/下调结果相同）；上限改 **1.8**，保留 ±8% 单步与 0.65 下限。
- **补记 tuning 变化**：`changes` 只记策略权重，tuning 变化 1.23→1.15 被漏成 `changes=[]`；新增 `tuningChanges` 并在 reason 中分别计数；无权重也无 tuning 变化时不再创建候选。
- 贡献最低样本从 5 降为 **2**（用 confidence=n/20 缩小步幅；仅影响候选生成，不关晋级门）；此前 3 笔贡献候选（`cand_89c07cfb9ba…`，changes=[]，仅 tuning）已标 superseded。4/4 contribution 测试通过（含 bounds/tuningChanges）。
- 最终资产：exe 116,275,408 / B0F2CD03…0C61；blockmap 121,972；releaseDate 13:40:43Z。
