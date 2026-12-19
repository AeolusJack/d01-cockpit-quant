# D-01 Cockpit v1.0.63

2026-12-18 · Windows x64 安装版 · **1.0.62 启动/安装路径热修 + 经典×模型协同控制 + 模型注册/一键接入 + Evidence Fabric/v3 结果**

> **1.0.62 已撤回**：1.0.62 安装后启动报 `SyntaxError: ... loops.mjs does not provide an export named 'waitFor'`（`index.js` 从 `loops.mjs` 导入，实际 `waitFor` 在 `util.mjs`），并且安装版下 `HARNESS_ROOT/PROJECT_YUANSHI_ROOT` 相对路径落到 `resources\Project-YUANSHI`，导致模型目录/激活能力在安装版里探测不到。**1.0.63 修复**：①`index.js` 的 `waitFor` 改从 `quant/models/util.mjs` 导入；②`util.mjs` 的 `HARNESS_ROOT` / `PROJECT_YUANSHI_ROOT` 改为按“环境变量 → 开发 sibling → `C:\deepseek-harness` → 安装包自带 `runtime/tools/yuanshi_macro`”探测真实存在的路径；`fullmarket` 使用该根定位 state/data/live.py/refresh.py。已在安装版实测：app 启动正常；`GET /d01/api/yuanxi/models` 列出 11 个模型（4 macro + fullmarket v2 + v3 系列 + smoke），fullmarket v2 `paper=true/live=true`，v3 明确“缺 live_v3.py”不可激活，`capabilities.fullmarket.ok=true`、`refresh.ok=true`；实盘会话恢复、AMZN 仓位未动。**1.0.62 的功能全部包含在本版。**

## 1. 经典 × 模型可配置协同控制（1.0.62 功能）

- 设置 →「交易与模型」新增「经典 × 模型 协同控制」；8 模式 + legacy：
  `classic_only` / `model_only` / `model_primary` / `model_primary_classic_aux` / `classic_primary_model_aux` / `blend` / `shadow_model` / `shadow_classic`；未配置/空/非法 → 旧 primary/advisory 行为逐字段不变（测试 deepEqual）。
- 可配：模型/经典权重、`agreeBoost`(1–1.5)、`conflictSize`(.05–1)、`conflictAction`(flat/reduce/model/classic)、`classicVetoConviction`、`modelVetoConfidence`、`modelPrimaryFallback`(classic/flat)、`auxPolicy`(ignore/veto)、`blendThreshold`(.24)、`modelLeadOnClassicFlat`(false)、`uncoveredPolicy`(classic/flat)。
- 仲裁只影响方向/conviction/size 乘数/是否开仓；ATR/止损/目标/plan/风控核/总敞口/冷却/订单结算/对账保留；`riskMultiplier` 仅乘 sizing.bias；`modelSize=effectiveSize`；有仓/stale 原语义由 `modelUpdatePolicy` 处理；aux 冲突 flat 默认只阻止新开仓、不强平已有仓（文档写清）。
- 需要经典评估的模式禁用 fastPath（172 全市场冷 tick 约 344 请求 @6 并发 ≈11.5–23s；建议先用 `model_only`/`shadow_classic`/`model_primary`+fallback flat，或调 `D01_BARS_CONCURRENCY`/降池）；旧 4 币默认仍完整 classic、不受影响。
- 图标：`docs/demo/30-control-modes.png`（设置 → 交易与模型 → 协同控制；当前仍 legacy，没改默认实盘配置）。

## 2. 模型注册表 + 「用于实盘 / 用于模拟盘」一键接入

- 元始「模型与接入」卡：训练中 / 已训练隔离模型 / 当前 active；每个 ready 模型有「用于实盘」「用于模拟盘」按钮 + 确认弹窗（停会话/平仓/universe/controlMode/loop/风险）。旧「模型版本」与「部署/回退到此版本」保留。截图 `docs/demo/29-model-access.png`、`29b-model-access-buttons.png`。
- 当前安装版只读 catalog：**11 个模型**——旧 macro 4 个（081830 active / 191405 / ft-191516 / ft-064452）可 paper/live；**全市场 v2 `ys-macro-fullmarket-20261218-102343`（172 标的）可 paper/live**；v3_all/v3_noev/v3_all_noattn/v3_all_nochinese/v3smoke/fmsmoke 仅展示/不可切（v3 缺 `live_v3.py`；smoke 不接入），并给出原因，**不假切**；OUSDT 单字符 base 修复（172/172 covered）。
- 安全（后端硬约束）：activate/rollback 必须 `confirm===true`；live 需 `liveEnabled + OKX 实盘 key + simulated=false`；**D-01 记录有持仓时 live 必须 `flatten:true`，否则零变更拒绝**；**live→paper 且有实盘持仓也必须 flatten**；paper 持仓可留可平；顺序 stop session → stop old loop → flatten（closePaper reduceOnly + recover 轮询≤10s，未确认平完 `flatten_incomplete` 中止）→ deploy → config → 新 loop → start session → verify；任一步失败自动回滚 deploy/config/loop/session；写 audit/execution；rollback 恢复 previous（含旧 control/autoFallback/timeframe）。只检查 D-01 state 持仓，交易所手动仓位不在检查范围。
- **未在默认实盘执行任何 activate**；当前默认仍是旧 full 4 币 + 16 classic、AMZN 0.03 @260.18 10x、强平 237.256、旧 loop pid 40192、下一 20:00 旧 full。切换步骤见 [MODEL-ACTIVATION.md](MODEL-ACTIVATION.md)：先只读 `GET /d01/api/yuanxi/models` 核对；建议先「用于模拟盘」fullmarket v2；实盘需 flatten 并确认。
- 全市场 live 刷新：`fullmarket/refresh.py`（task-48）每 4h 增量 172 已收盘 1h bars + grid tail + 40 维 context；11:00:40Z 实测 28.75s/0 失败；**tail 只延伸网格，不进入边界 B 的 context/特征/预测（6 条测试 + 真实重算）**；`live.py --once` replay/08:03 实测 688 forecasts/highConf 124/errors []；12:00Z（20:00 本地）待真实联调；`--macro-state-dir` 不要传 `cache`（省略或 `fullmarket-state`）。
- 测试：Node 模型相关 100/100；全量 **581 tests / 580 pass / 1 fail**（唯旧 Windows symlink EPERM）；bundle up to date（933,079 chars）。

## 3. Evidence Fabric + v3 全证据模型（结果诚实）

- **Evidence Fabric（task-43）**：`evidence.v1` + 8 组 73 维 `ev_*`（event 10/calibration 10/global 8/memory 14/narrative 8/history 8/fills 6/evolution 9）；严格 `available_at` 因果（改未来事件/结果/笔记/成交/lineage 不影响过去；官方 hit/miss 仅 outcome.at 后；proxy 仅窗口收盘后）；小样本收缩；缺失 0+mask；91 tests；`EVIDENCE-FABRIC.md`、`data/yuanxi-macro/evidence/{audit.json,evidence_snapshot.jsonl,feature_manifest.json,global_snapshots.jsonl}`。
- **审计实证**：全量模型此前未用事件/全球/命中/经验/笔记/方法/策略/历史/演化/真实成交；classic 仅 `eventBias`/`worldScore`/`memory_core`；UI 命中/未中来自 `world-scenarios.outcome.result`，不进模型/eventBias。当前源：events 163（仅 12-18 当天、无 outcome、15 assets）、scenarios 11（hit1/miss0/pending10）、global 仅 1 快照、notes 0、experiences 3、archive trades 6 行、真实 fills 3、evolution 3 轮；**历史 evidence 仅 2026-12-04 后 82 个边界（train/val 全 0+mask0；test 尾段 calibration 28.8% 边界行；event/memory/history/evolution 最后 4 边界；global/narrative/fills 0）** → 当前**无法验证 evidence 预测增量**，只证明列+mask+契约+不泄漏。
- **v2 fullmarket 高置信数字更正**：`eval.tiers_report` 旧常数 pup=0.75 假设全做多 → 改为实际方向 `pup=P(up)+0.5P(flat)`；overall/netMean 不变；**v2 hc20 0.512081→0.518696@25.60%，hc10 0.517988→0.536681@13.20%，hc30 0.505162→0.511550@36.21%**；报告/ckpt/REPORT 已更正。
- **v3（ALL 默认，434 维；`FullMarketNetV3` 765,780 参数；真 same-entry cross-asset attention：2 层 TransformerEncoder、4 heads、d128、FFN256、key_padding_mask；训练 K=24 tokens/group、评估全 172、test 96,848/96,848；非全局图/非跨时间图）**：

| run | features | params | overall acc | netMean | hc10 | hc20 | hc30 | long/short | 耗时 |
| --- | --- | ---: | ---: | ---: | --- | --- | --- | --- | ---: |
| v2 fullmarket (corrected) | 361 | 516,484 | 0.505028 | −0.001937 | 0.536681@13.20% | 0.518696@25.60% | 0.511550@36.21% | 68,232/28,616 | — |
| v3_noev | 361 | 747,060 | 0.528612 | −0.000515 | 0.537437@15.65% | 0.538604@30.04% | 0.537392@43.15% | 0/96,848（全空） | 109.8s |
| **v3_ALL** | 434 | 765,780 | **0.530636** | −0.000563 | 0.535553@13.00% | 0.536218@26.63% | 0.536003@40.58% | 9,984/86,864 | 146.1s |
| v3_ALL no-attention | 434 | 500,820 | 0.529448 | −0.000572 | 0.551985@10.50% | 0.540817@28.93% | 0.536903@43.42% | 8,705/88,143 | 112.7s |
| v3_ALL no-chinese | 434 | 765,780 | 0.527683 | −0.000561 | 0.528636@15.67% | 0.531653@29.13% | 0.532543@41.20% | 6,298/90,550 | 138.1s |

- **结论**：所有 run **65% 未达**；**没有任何 run 在净收益上稳定超过 alwaysDown（0.528612 / netMean −0.000515）**；v3_ALL overall +0.20pp 但 netMean 更差、hc20 低于 noev；本 test 期普跌，noev 100% 空（=alwaysDown）、ALL 90.3% 空、v2 70.5% 多 → 差异主要是做空比例与噪声，**不能归因 evidence/attention/chinese 有效**；**不宣称赚钱或越来越准/稳**。v3 仅登记、不可激活。报告 `v3_ABLATION.md`、`v3_*_REPORT.md`、`fullmarket_REPORT.md`。
- **自进化 v2（task-45）**：真实 3 窗口 walk-forward（初始 incumbent=v3_all；候选=窗口 train 从零重训 v3 ALL；gate 6 指标需≥4 + 安全下限，仅看未见 holdout）：R1 3/6、R2 0/6、R3 3/6 → **0 accepted / 3 rejected**；active 保持 v3_all；候选跨窗口 std .0333 vs incumbent .0075、最差 .4722 vs .5280 → **“越来越准/稳”未验证**；gate 正确拒绝不稳定候选。真实成交冷启动：matched 11/11（real 6/paper 5），但真实成交全在 12-18 晚于 3 窗口 trainEnd → `fillsUsed=0`（严格因果；未来窗口才纳入）；事件校准：macro exp n=656 shrunk .5909/Brier .2466、event proxy n=3 shrunk .7143（不可宣传 71%）、scenario n=1 shrunk .6；notes/coach/custom/experiments 0。回滚机制测试通过（真实 run 全 reject 无 accepted 可回滚）；`evolution_state/active.json` 当前不应自动切 live。文档 `SELF-EVOLUTION.md`、`evolution_report.json`。测试 Python **209 tests OK**（evidence 91、v3 11、tail 6、evolution 8、旧 79 等）。
- 文档：[YUANSHI-UNIFIED-SYSTEM.md](YUANSHI-UNIFIED-SYSTEM.md)（统一方法论/审计/架构/路线；含 v2 更正/v3/消融）、[MODEL-ACTIVATION.md](MODEL-ACTIVATION.md)、[CONTROL-MODES.md](../packages/d01-quant/quant/yuanxi/CONTROL-MODES.md)、[FULLMARKET.md](../packages/d01-quant/quant/yuanxi/FULLMARKET.md)；YS：`EVIDENCE-FABRIC.md`、`SELF-EVOLUTION.md`、`v3_ABLATION.md`。

## 4. 资产与当前状态

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.63.exe` | 115,862,128 | `B91DA628CF0299199E5D3F69113D3D8E4109DA4BFD3D78B183ED24192AC3AD53` |
| `D-01-Cockpit-Setup-1.0.63.exe.blockmap` | 121,574 | `E61FB3F39F00E54E184459DD7C1C661102D7337C3C7B7C46A655AEA810118B48` |
| `latest.yml` | 356 | `D4761CC4917368B2CD88C6DBDB51D8F3C38E638B88C65E4DCBCA330D3614DC86` |

latest.yml sha512 `p0osp9hW52w47W1PeqKoizxeENfTL018NRQduP+Vj5BXqsveyYnPmJovwipWr8CO90zDJT2V3t/+W9kyz9ZlvA==`，size 115862128，releaseDate `2026-12-18T11:08:26.339Z`。桌面/下载已放最终 1.0.63；v1.0.62 已撤回（release/tag 删除）；v1.0.61 保留。**安装版 1.0.63 已实测运行（PID 27892、CDP 9236）；live session 47df… running；AMZN 0.03 @260.18 10x 未动；默认 config/deploy/loop 未改。**

**提交**：D-01 `74a22c6` / `f7dcb1d` / `df0c7e0` + 本版 hotfix/notes；YS `cbcfa3f`（Evidence Fabric/v3/refresh/evolution；v2 更正）。**测试**：Node 581/580/1（旧 Windows symlink）、模型 100/100、Python 209、bundle up to date。

**建议**：①全市场模型当前无稳定 edge，先「用于模拟盘」观察，不要直接重仓实盘；②v3 全证据模型只登记、缺 live_v3.py，待接入；③20:00 后看旧 full 的下一轮 live 与 refresh/loop（若切全市场 v2 后则看 `capabilities.fullmarket.refresh` / `live/status` / forecasts 172 行）；④真实成交/事件结果/笔记/经验继续积累，自进化要等未来窗口才自动纳入；不保证越来越准。
