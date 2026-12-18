# D-01 Cockpit v1.0.62（已撤回，请用 1.0.63）

> **此版本安装后无法启动**：waitFor 导入错误 + 安装版路径探测问题；已撤回，见 [RELEASE-NOTES-v1.0.63.md](RELEASE-NOTES-v1.0.63.md)。

# D-01 Cockpit v1.0.62

2026-12-18 · Windows x64 安装版 · **经典×模型可配置协同控制 + 隔离训练/模型注册表 + 一键“用于实盘/用于模拟盘” + 全证据 v3 / Evidence Fabric**

> **当前实盘没有自动切换**：安装 1.0.62 后默认仍是旧 full 4 币 + 16 classic（AMZN 0.03 @260.18、10x、强平 237.256；下一 20:00 本地边界旧 full）。新的「用于实盘/用于模拟盘」按钮由用户确认后触发；**v3 证据模型暂不可激活**（缺 `live_v3.py`）；全市场 v2（172 标的）已具备 paper/live 激活条件（需 refresh/loop + 安全确认；有持仓 live 必须 flatten）。**当前全市场模型无稳定 edge（见下），建议先 paper 验证，不要直接重仓实盘。**

## 1. 可配置的“经典策略 ↔ 量化模型”协同控制（task-46）

- 新增 `quant/yuanxi/arbitration.js`（纯函数）+ `CONTROL-MODES.md`；D-01 设置页新增独立「经典 × 模型 协同控制」区（中英；模式、权重/加成/否决/冲突/回退、当前生效摘要；保存走现有 config/save）。
- **8 模式 + legacy**：`classic_only`、`model_only`、`model_primary`、`model_primary_classic_aux`、`classic_primary_model_aux`、`blend`、`shadow_model`、`shadow_classic`；未配置/空/非法 → **legacy，旧 primary/advisory 逐字段不变**（测试 deepEqual）。
- 可配：`modelWeight/classicWeight`（blend 归一）、`agreeBoost`(1–1.5)、`conflictSize`(.05–1)、`conflictAction`(flat/reduce/model/classic)、`classicVetoConviction`、`modelVetoConfidence`、`modelPrimaryFallback`(classic/flat)、`auxPolicy`(ignore/veto)、`blendThreshold`(默认 .24)、`modelLeadOnClassicFlat`(默认 false)、`uncoveredPolicy`(classic/flat)；`controlMode` 平铺/`control.mode` 嵌套兼容。
- 仲裁只改方向/conviction/size 乘数/是否开仓；ATR/止损/目标/plan/风控核/总敞口/冷却/订单结算/对账全部保留；`modelSize=effectiveSize`；`riskMultiplier` 仅乘 sizing.bias。配置 control 后旧 provider 级 autoFallback 自动禁用，由各模式 fallback 接管。
- fastPath：需要经典的 5 个模式禁用/回退 classic（172 全市场约 344 请求 @6 并发 ≈11.5–23s 冷 tick；建议全市场先用 `model_only`/`shadow_classic`/`model_primary`+fallback flat；旧 4 币默认仍 classic、不受影响）。`autoFallback` 与 aux 冲突语义见 CONTROL-MODES.md。
- 测试：新增 16+4 条 + fastPath 2 条；全量 Node **580 tests / 579 pass / 1 fail**（唯一失败为既有 Windows symlink EPERM 的 `import-export.test.mjs`，与本次无关）。

## 2. 隔离训练、模型注册表、“用于实盘 / 用于模拟盘”按钮（task-47）

- 新增 `quant/models/{util,contracts,fullmarket,loops,catalog,registry,activation}.mjs`；受控 registry `state/yuanxi/model-registry/`（import/register/audit，sha256/字段/featureContract 校验；只读引用或复制）；**训练不自动改 deploy/loop/session**，训练中只展示。
- `GET /d01/api/yuanxi/models`：聚合旧 macro 版本（sidecars/pt）、隔离全市场 v2/v3 报告/ckpt（family、featureContract、symbols、threshold、metrics、来源/state、sha）、训练中任务、active/previous、当前 live/paper、`canActivate.paper/live` 与原因；`POST yuanxi/models/import|register|activate|rollback`。
- 元始「模型与接入」卡（`cockpit/client.js`）：训练中 / 已训练隔离模型 / 当前 active；每个 ready 模型 **「用于实盘」**、**「用于模拟盘」** 按钮 + 确认弹窗（停止会话、平仓、universe、controlMode、loop、风险提示）；旧「模型版本」卡与「部署/回退到此版本」保留；目录 5s/12s 轮询；中英。
- **activate 安全**（后端硬约束）：所有 activate/rollback 必须 `confirm===true`；live 必须 liveEnabled + OKX 实盘 key + simulated=false（不替你开 liveEnabled）；**D-01 记录有持仓时 live 切换必须 `flatten:true`**（否则 `positions_require_flatten` 零变更拒绝）；**live→paper 且有实盘持仓也必须 flatten**；paper 持仓可留可平；顺序 stop session→stop old loop→flatten（closePaper + reduceOnly + recover 轮询≤10s，未平完 `flatten_incomplete` 中止）→deploy→写 config→启动新 loop→start session→verify；任一步失败自动回滚 deploy/config/loop/session（`rolledBack`）；写 audit/execution；rollback 恢复 previous 控制模式/autoFallback/timeframe。**只检查 D-01 state 持仓，交易所手动仓位不在检查范围**；未在真实默认 state 执行切换（只读 catalog + 隔离测试）。
- 模型覆盖：旧 macro 4 币（active 081830 + archived baseline/ft）paper/live 可切；**全市场 v2 172** `ys-macro-fullmarket-20261218-102343` paper/live 可切（refresh.py+live.py+seed 齐全）；**v3_all/v3_noev/v3_noattn/v3_nochinese/v3smoke/fmsmoke 缺 `live_v3.py`/smoke 仅登记、不可激活（不假切）**；OUSDT 单字符 base 修复（`{1,24}`，172/172 covered）。
- 全市场 live 生产链路（task-48）：`fullmarket/refresh.py` 每 4h 增量补 172 标的已收盘 1h bars + grid tail + 重建 40 维因果 market_context；实测 11:00:40Z `--once` **28.75s**（172 请求/0 失败；latestClosed 10:00Z、tail 11:00Z in_progress；context 17,244×40）；12:00Z（20:00 本地）将 latestClosed=11:00Z/tail=12:00Z/context 到 12:00/ts4 含 12:00；`--at 08:00Z` 回放 + `live.py --once` 实测 688 forecasts/errors []；tail **不进入边界 B 的 context/特征/预测**（6 条 tail 不变性测试）；`--at` 仅回放用独立 out-dir。
- 测试：模型相关 **99/99**（registry 11、activation 24、loop 7、integration 4、coverage 1、config-compat 4、api 8、ui 40）；全量 580/579/1；bundle `--check` up to date（933,079 chars）。

## 3. 全证据层 Evidence Fabric + v3 全证据模型（task-43/44；结果诚实）

- **Evidence Fabric**：`tools/yuanshi_macro/evidence/`（schema/adapters/sources/features/registry/audit），`evidence.v1` 统一记录（available_at/event_ts/horizon/direction/probability/quality/text/payload/labels(hit/miss/proxy,resolved_at)/lineage）；**8 组 73 维** `ev_*`：event 10 / calibration 10 / global 8 / memory 14 / narrative 8 / history 8 / fills 6 / evolution 9；`EVIDENCE-FABRIC.md`、`data/yuanxi-macro/evidence/{audit.json,evidence_snapshot.jsonl,feature_manifest.json,global_snapshots.jsonl}`；测试 **91 条**（含因果证明：改未来事件/结果/笔记/成交/lineage 不影响过去；命中仅 outcome.at 后；真实 state 只读校验 sha 不变）。
- **审计结论（实证）**：事件/全球/命中未命中/经验云/笔记/方法/策略/历史/演化/真实成交**全量模型之前都没用**；classic 只用 `eventBias`（事件情绪）与 `worldScore`（风险倍率/闸门）及 `memory_core`（gateFor）；UI 命中/未中来自 `world-scenarios.outcome.result`，不进模型/eventBias。当前源极小：events 163（全当天、无 outcome、15 assets）、scenarios 11（1 hit/0 miss/10 pending）、global 仅 1 快照、notes 0、experiences 3、archive trades 6 行、fills 3、evolution 3 轮；**历史 test 的 evidence 仅尾段有值（train/val 全 0+mask0；test 尾段 calibration 28.8% 边界行；event/memory/history/evolution 最后 4 边界；global/narrative/fills 0）** → 当前**无法验证 evidence 的预测增量**，只能证明“列+mask+契约承接、不静默丢组、不泄漏、不造假”。
- **v3（ALL 契约默认）**：`ys-macro-all.v1`；fullmarket 361 + evidence 73 = **434** 维；`FullMarketNetV3` 共享参数 **765,780**；**真 cross-asset attention**：same-entry block attention（token=asset-CNN 320+symbol/kind emb+evidence MLP 48 → Linear128 → 2 层 TransformerEncoder 4 heads/d128/FFN256/key_padding_mask → attended+market CNN 192+profile emb 16 → MLP 384→192→3类+net；训练 K=24 tokens/group，评估全有效标的 up to 172；test 96,848/96,848；所有 token 监督）；不是全局 172 图/跨时间图。
- **结果（test 96,848，2026-11-01→12-18；3 seeds；全部 corrected tier 口径）**：

| run | features | params | overall acc | netMean | hc10 | hc20 | hc30 | long/short | 耗时 |
| --- | --- | ---: | ---: | ---: | --- | --- | --- | --- | ---: |
| v2 fullmarket (corrected) | 361 | 516,484 | 0.505028 | −0.001937 | 0.536681@13.20% | 0.518696@25.60% | 0.511550@36.21% | 68,232/28,616 | — |
| v3_noev | 361 | 747,060 | 0.528612 | −0.000515 | 0.537437@15.65% | 0.538604@30.04% | 0.537392@43.15% | 0/96,848（全空） | 109.8s |
| **v3_ALL** | 434 | 765,780 | **0.530636** | −0.000563 | 0.535553@13.00% | 0.536218@26.63% | 0.536003@40.58% | 9,984/86,864（90.3%空） | 146.1s |
| v3_ALL no-attention | 434 | 500,820 | 0.529448 | −0.000572 | 0.551985@10.50% | 0.540817@28.93% | 0.536903@43.42% | 8,705/88,143 | 112.7s |
| v3_ALL no-chinese | 434 | 765,780 | 0.527683 | −0.000561 | 0.528636@15.67% | 0.531653@29.13% | 0.532543@41.20% | 6,298/90,550 | 138.1s |

- **v2 高置信指标更正**：`fullmarket/eval.py tiers_report` 旧用常数 pup=0.75 假设全做多 → 高置信含做空时错；已修为实际方向 `pup=P(up)+0.5P(flat)`；overall/netMean 不变；**v2 hc20 0.5121→0.518696@25.60%，hc10 0.517988→0.536681@13.20%，hc30 0.505162→0.511550@36.21%**；报告/ckpt/REPORT 已更正。
- **诚实结论**：全部 run **65% 未达**；**没有任何 run 在净收益上稳定超过 alwaysDown（0.528612 / netMean −0.000515）**；v3_ALL overall +0.20pp 但 netMean 更差、hc20 低于 noev；attention/no-chinese 增益未被净收益证实；普跌 test 期导致方向混合主导（noev 100% 空、ALL 90.3% 空、v2 70.5% 多）；**不能宣称 evidence/attention/chinese 有效，不能宣称越来越准/稳或赚钱**。v3 仅登记，不可激活。报告：`data/yuanxi-macro/research/v3_ABLATION.md`、`v3_ALL_REPORT.md`、`v3_noev_REPORT.md` 等；`fullmarket_REPORT.md` 已更正。
- 测试：Python 全量 **201 tests OK**（evidence 91、v3 11、tail 6、eval 回归、旧 79 等）；v3 代码 `fullmarket/v3_{contract,data,model,train}.py`。
- 自进化 v2（task-45，service-dev 进行中）：真实成交/滑点/费用反馈、事件 hit/miss/proxy 因果校准、经验回放权重、walk-forward 多窗口门控晋升/拒绝、lineage、Brier/ECE/Sharpe/回撤/最差窗口；已有数据冷启动（真实成交/事件/笔记极少）→ 如实报告、不保证提升；`SELF-EVOLUTION.md`/`evolution_report.json` 以落盘为准（本版安装时可能仍在收尾）。

## 4. 当前实盘/默认配置（未自动切换）

- 默认实盘仍 1.0.61 原状态：`mode=live`、`liveEnabled=true`、`engine=macro`、`legacy control`（controlMode 空）、universe 20、leverage 10、deploy `ys-macro-20261218-081830`（4 币，无 symbols）；AMZN long 0.03 @260.18、强平 237.256；旧 full macro loop pid 40192、下一 12:03Z（本地 20:00）边界。**安装 1.0.62 不会切换模型/交易模式/平仓**。
- 新按钮就绪后：`GET /d01/api/yuanxi/models` 只读核对 → 建议先「用于模拟盘」fullmarket v2（172）或旧 macro；实盘切换会停止当前会话并要求 flatten（先平 AMZN）→ 切模型/universe/loop/session；失败回滚；rollback 可回旧 full 4 币。**v3 暂不可切；fullmarket v2 无稳定 edge，先 paper/小仓**。
- 数据/覆盖限制：Binance fapi 418（OKX-only 172；Binance-only 未纳入）；股票/ETF 仅 2026-02 后上市历史（RKLB 2026-05-12、ORCL 2026-03-11）；funding/OI/taker v1 未接；事件仅当天 163、scenarios 1 hit/0 miss、notes 0、经验 3、真实成交 3 fills；global 无历史；这些是冷启动事实，随积累增长；Evidence Fabric 已按 mask/收缩承接；不伪造。
- 文档：[YUANSHI-UNIFIED-SYSTEM.md](YUANSHI-UNIFIED-SYSTEM.md)（统一方法论/审计/架构/v3/路线）、[MODEL-ACTIVATION.md](MODEL-ACTIVATION.md)（注册表/激活/安全/切换步骤）、[CONTROL-MODES.md](../packages/d01-quant/quant/yuanxi/CONTROL-MODES.md)、[EVIDENCE-FABRIC.md](../tools/yuanshi_macro/evidence/EVIDENCE-FABRIC.md)（YS 仓库）、[FULLMARKET.md](../packages/d01-quant/quant/yuanxi/FULLMARKET.md)。

## 5. 资产

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.62.exe` | 115,859,209 | `BAA76DAF8276E586DC2EAB9A008E9425AF62F963A6B8FE3443A2EC6BB24539BC` |
| `D-01-Cockpit-Setup-1.0.62.exe.blockmap` | 121,557 | `FCB2E238BA80DFE06EA02DDAE9472CE3A8EB2E21FBD8F6EFE76F5F547FE5B22B` |
| `latest.yml` | 356 | `3A186B4832BE0A11FB64E982F433D22AF83EFCDB70F6D0845048F47A57A74955` |

latest.yml sha512 `4G2CcvtoIHUQQkaQksWgdZDINGtWhSF6KTAC1BuTeCVcjonsFMs/EDLAh2NfGszZGLTIY3D3xxRtJi0csn0ezA==`，size 115859209，releaseDate `2026-12-18T11:04:04.642Z`。桌面/下载放最终 1.0.62；1.0.61 保留。

**提交**：D-01 `74a22c6`（control+models+UI+docs；本轮后续提交 docs/release）；YS 见本版提交（evidence/v3/refresh/evolution）。**测试**：Node 580/579/1（旧 Windows symlink）；模型 99/99；Python 201；bundle up to date。
