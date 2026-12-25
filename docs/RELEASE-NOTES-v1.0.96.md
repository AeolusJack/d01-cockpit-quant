> **已被 1.0.97 取代（1.0.97 修复了本版列出的全部已知问题；见 RELEASE-NOTES-v1.0.97.md）**

# D-01 Cockpit v1.0.96 — 策略贡献归因与差异化调权 / 模型口径评估 / ONE 类别平衡实验 / 自动回滚监控 / 多窗口稳健性审计 / 工程稳健性

2026-12-19 · Windows x64 · **1.0.96 取代 1.0.95（1.0.94/…/1.0.63 保留；1.0.64 撤回）**。本次按用户优先级完成六项；所有新评估均给出数据、结论、限制与不做切换/不部署的理由。

## 1. 策略贡献归因：真实 contributions → position/trade/journal → 差异化权重

- 新模块 `packages/d01-quant/quant/attribution.js`：
  - `buildDecisionContributions`：保留每策略 `direction(-1/0/1)/strength/weight/score/reason`；仅方向非 0 的经典策略计入 contributor；模型腿 `yuanshi`、趋势腿 `trendAlign` 作为真实决策来源单独记录；`contributorIds` 不再输出"全量 8 策略"。
  - `computeTradeAttribution`：成交后按 `contributions.direction × tradeSide × (扣费后净收益 / 名义)` 给每条贡献算 `alignedReturn` 与 `aligned`（方向与实现盈亏一致）；**不是**按 `strategyIds` 归因。
  - `summarizeContributionAttribution`：按策略汇总 n、alignedRate、avgAlignedReturn、相对全策略平均的 relativeReturn。
- 数据链路：`engine.js` ensemble 后把 `contributions/ensemble` 写入 update；`paper.js` 开仓保存、平仓 trade 生成 `attribution`；`autotrain.js` journal 保存 `notional/contributions/ensemble/attribution`；`paper-run.js` 回放同样生成真实 contributions；`candidate-evaluation.js` 验证回放汇总真实归因并要求 **覆盖≥60%**（`attributionCoverage/attributionOk`）。
- `evolveFromJournal`：当 journal 中 ≥3 笔有 contributions 且总贡献观察 ≥6 时，按"贡献方向与实现盈亏一致"的相对表现对九类策略做**差异化**小步调整（相对全策略平均；单策略样本<5 不调；±8% 上限、0.65–1.58 边界、stepScale 缩减）；无贡献旧数据保留 legacy fallback；候选 `meta.attribution` 记录依据、各策略样本/对齐率/相对收益，`changes[].basis='contribution_direction_vs_realized_pnl'`。4/4 新测试通过（含"赢家上调、反向输家下调、不是同比例缩放"）。
- 现状：1.0.96 已安装上线；截至 13:01Z 实盘 journal 62 笔仍均为旧格式（1.0.96 之前已平仓），尚无新的已平仓交易；**新交易将自动带 contributions 与成交后归因**，下一笔平仓后触发首个真实贡献候选（当前候选仍为旧式同比例，等新数据生成）。这是部署时点事实，不是未实现。

## 2. 统一模型执行/展示口径：同一段独立数据对比三种口径，暂不切换

`scripts/eval-model-signal-options.mjs` + `docs/reports/model-signal-options-2026-12-19.md`。数据：656 条 warmup outcomes（旧 `ys-macro-20261218-081830`，4 币、164 横截面；`net` 已扣 0.16% 往返费）；r4 688 条 forecast 无到期 outcomes、与 warmup 零重叠；r4 raw highConf **0 long/252 short**。

- A raw highConf（n=241，raw conf 以 234L/7S 为主）：方向准确率 **66.4%**，扣费 mean net **+0.340%**，累计 +81.99%，同组 alwaysDown −0.593%（Δ+0.9pp）；槽均 +0.075%，累计 +12.35%，MDD 35.36%，Sharpe(4h/8h/12h/24h) 0.88/6.71/−2.60/1.10。
- B 横截面相对校准（top/bottom，n=328，50/50 多空）：准确率 **50.0%**，mean net **−0.106%**，累计 −34.90%，同组 alwaysDown +0.015%（Δ−0.1pp）；槽累计 −17.45%，MDD 21.30%，Sharpe −16.02/−7.33/+2.97/+1.54。
- C combined（rawHC 门槛，raw conf×相对强度）：准确率 66.8%，mean net +0.348%；与 A_conf 的净收益差 **0.0pp，95%CI −0.025%~+0.043%**（无增量）。
- 配对：A−B mean +0.4pp CI −0.168~+0.979；A−B 准确率 **+16.4pp CI +5.6~+25.8pp**（B 明显差）；各 profile 的 A−B mean CI 均跨 0。样本只有旧 warmup、4 币、highConf 以多头为主，**不能外推到 r4 的空头偏置**，但"没有证据支持此刻把执行腿换成 calibrated"。
- 决策：**执行保持 raw highConf；不把相对分位乘进模型强度；展示层继续用相对校准；先做类别平衡/先验校正重训，再统一口径**；预注册后续重评条件（r4/r5 到期 outcomes ≥100、≥2 周/≥2 regime；B/C 配对 mean CI 下界>0 且准确率不显著低于 A）。报告含完整 r4 分布（rawHC∩校准高 124、同向 123；rawHC 在中间 128；calHigh 新增 156）。

## 3. 类别平衡重训：能力与 8 个隔离候选实验，未达上线标准，默认仍 legacy

代码（Project-YUANSHI `v3_train.py` +104 / `eval.py` +253 / `one_train.py` +12；新测试 `test_one_balance.py`）：`--class-balance {none,class_weight,focal,class_weight_focal}`、class-weight power/max、focal gamma；默认 `none` 不改自动训练。eval 增加 `edgeVsAlwaysDown`（同测试行配对差/CI/p）、`regimes`（因果 mom4 代理 trendUp/Down、volHigh/Low，明确是代理）、`classBalance`。实验在 `C:\deepseek-harness\repro\one-balance-20261219\candidates` 隔离目录，未动 active/deploy/config。报告：`docs/reports/one-class-balance-2026-12-19.md`。

- 基线：r4 overall 52.7374%、hc20 53.2748%@28.60%、净 −0.08693%；r5（当前 active）52.6971%、53.2124%@28.71%、−0.08850%；alwaysDown 52.2679%、−0.084529%。
- 最好的类别平衡候选 bal-cw025（class_weight power=.25）：overall 52.5691%（低于 r4）、hc20 53.2794%@28.89%（比 r4 +0.005pp，噪声量级）、净 −0.09283%（更差）；对 alwaysDown overall Δ+0.3012pp（CI 0.000019~0.005824），**小于 r4 的 +0.4695pp**。cw100 51.93%、cwf 组合 51.66–51.88%、focal2 52.27%，更差；focal1 52.5993%/净 −0.09314%，仍不及 r4/r5。
- **关键发现：`edgeVsAlwaysDown.highConf20.delta.acc` 对 cw025/cw050/cw100cap12/focal1/focal2 等为 0**（cw100 +0.07pp、cwf 约 +0.04~+0.25pp 但 overall/net 更差）。highConf 53.27% 看着比全样本 alwaysDown 52.27% 高约 1pp，但这是选择效应——在 highConf 选中的同一批行上 alwaysDown 也是 53.27%。按"高置信相对 alwaysDown 有可重复增量"的目标，**当前高置信没有增量，类别平衡也没有制造出来**。
- 结论：不上线任何候选；r5 保持 active（legacy loss）；`--class-balance none` 保持默认；下一阶段试 logit prior adjustment/阈值后处理与按时间构成分层重加权，不把 overall 数字当目标。

## 4. 自动降级/回滚监控

新 `scripts/rollback-monitor.mjs` + `rollback-rules.mjs`（纯规则可测）；`state/rollback-monitor.json`；5 分钟调度 + `/evolution/rollback`、`/evolution/rollback/tick`；自进化页新增「自动回滚监控」卡 + 一致性行；时间线记录 holding/collecting/rollback。
- 经典：champion 上线后按后续 journal 交易（至少 6 笔或 ≥2h 且≥2 笔）比较上线前胜率/笔均，或训练账本已实现回撤≥6%，或 ≥8 笔且胜率<35%、笔均<0 → **自动恢复 champion.parent 的权重/tuning、标记 candidate 为 rolled_back、写 trace + history**。当前实测：上线后 9 笔、胜率 67%、笔均 +1.3522U、回撤 0.10%，**holding**；同时标注 `evidence: weak_robustness_keep_on_probation`（见 §5），不把验证窗口 9 笔改善当稳定 edge。
- ONE：active 上线后到期 outcomes 至少 30 条或 ≥4h 且≥10 条；比较 previousActive 的 overall/hc/netMean；超阈值（acc −3pp 且 hc 不升、hc −5pp 且 acc 不升、净 −0.15pp 且为负，或硬阈值 acc<50% 且 net<−0.3%）→ 调 `rollbackOneActive` 回滚并记录。当前 active r5（`ys-macro-one-r5-20261219-125337`）上线 0.1h、到期 outcomes 0 条 → **collecting**（4h/8h/12h/24h 持有期未到）。
- 单元/集成测试 4/4：规则、阈值、真实 temp state 下经典回滚恢复父代权重/tuning + candidate rolled_back + trace/history、ONE 注入 rollback 调用与记录；不因单笔/回溯窗口误触发。

## 5. 验证协议与多重比较：稳健性审计结果——弱证据、保留观察、不背书

`scripts/audit-classic-robustness.mjs` + `packages/d01-quant/quant/world/validation-robustness.js` + `scripts/finalize-robustness-verdict.mjs`；报告 `docs/reports/classic-robustness-2026-12-19.md`、原始结果 JSON、bars 数据、verdict。
- 先复现：存储 validation −1189.68/−1258.42/stressed −1303.41/−1372.10 与重放逐项一致，datasetHash 相同。
- 12 个**验证前**非重叠 4h 窗口（2026-12-16T19:25Z→12-19T07:55Z，6 标的 5m 篮子，150 预热 + 48 前瞻；主假设 2bp/压力 4bp）：均值差 **−211.44U/窗口**，总 **−2537.30U**，5 胜 7 负；v3 门控通过 **4/12（33.3%）**；单侧精确置换 **p=0.9680**（两侧 0.0645），符号检验 0.8062；bootstrap 95%CI **[−418.95, −28.14]U/窗口**（整段为负）。
- 滑点：0bp −193.97（4/12 通过）、1bp −202.71（4/12）、2bp −211.44（4/12）、4bp −228.89（1/12）、6bp −246.32（1/12）；没有某档滑点下成立。
- 分层：trendUp 8 窗均值 −228.61（1/8 门控）、trendDown 4 窗 −177.11（3/4）；BTC trendUp −282.66、range −277.71、trendDown −2.75；symbol 族 0 显著。
- 多重比较：窗口级 m=12 nominal p<.05 2 个；60 格网格 m=60 nominal 8 个（期望约 3）；master m=73 nominal 8 个；**BH q<.05 0、Bonferroni 0**；最小 nominal p=0.0156（grid:slip0:w08）q=0.2852。
- 结论：验证窗口 +68.74U/9 笔不能推广为稳定 edge；`state/classic-robustness.json` 判 `stable:false`（verdict weak_evidence_fail_robustness）；回滚监控把 champion 标为弱证据、继续按后续成交/回撤观察；**不因回溯窗口单独自动回滚当前 champion**（上线后 9 笔仍正常），也不给"稳健"背书。未来候选建议加：≥4 个验证前窗口、2 档滑点、门控通过率≥50%、均值差>0、单侧置换 p<.05、BH q<.05（或预先限定单一主检验）才允许 champion，否则只 probation。报告明确：窗口在 holdout 之前，非新样本外证据，窗口非独立。
- 附带修复：审计过程中发现并修复 `paper.js` 的 TDZ bug（`trade` 初始化器引用 `trade.costs`，所有平仓回放会 ReferenceError）；先算 `fullNetPnl/tradePnlPct` 局部变量再构造 trade；修复后 48 项相关测试通过。

## 6. 工程稳健性

- **全量回归**：`node --test` 全部 108 文件、**774 tests：736 pass / 38 fail**；38 项均不在本次改动模块：31 项 `yuanxi-ui` 旧版"统一模型/训练室/模型与接入"布局（1.0.89 起页面已改 ONE 单模型，测试未同步）、1 项 `import-export` Windows 临时目录 symlink EPERM、1 项 `fullmarket-paper-data` 外部 Binance Invalid symbol、1 项 `order-settlement` 测试环境 D01_STATE_DIR 语义、1 项 `yuanxi-macro-fullmarket` 旧断言、3 项 `yuanxi-macro-platform` 旧 live 参数断言；本次新增/修改的 goal/attribution/rollback/consistency/ensemble/robustness/model-eval 测试全部通过。诚实记录，不把 736 说成全绿。
- **运行时清单**：`apps/desktop/build.mjs` 复制 7 个必需脚本（one-core/one-evolve/yuanshi-one/self-evolve/rollback-monitor/rollback-rules/consistency-check）并生成 `runtime/runtime-manifest.json`（每脚本 sha256/bytes）；缺文件/空文件/哈希不符时构建或 `scripts/check-runtime-manifest.mjs` 失败（1.0.89 缺 one-*.mjs 的复现防线）；本次构建验证 7/7。
- **安装器**：`make-installer.mjs` 增加 D-01 进程检测（默认停止；`--keep-app` 则明确失败）、同版本半成品/旧 nsis payload 清理、构建后校验 exe>50MB、blockmap>10KB、latest.yml 版本匹配；本次构建自动检测/停止旧 D-01 并生成 116MB exe。
- **验证-落地一致性**：`scripts/consistency-check.mjs` 检查——champion validation.passed/当前 policy/`validation.artifactHash=champion.artifactHash=hash(weights,tuning)=hash(config)`；旧 champion 仅在 config 已匹配时回填 hash；ONE active.version=deploy.version、checkpoint 存在、最近 accepted evolution 轮匹配、previousActive 存在；协调权重 0.35–0.65 且和 1；运行时 manifest sha256；回滚状态。`promoteCandidate`/`verifyCandidate` 现写入并强制 `artifactHash`（不一致即拒绝 "验证对象与落地对象不一致"）。实测 `/evolution/consistency/tick` **ok:true，10 项检查通过（含运行时清单）**，champion/ONE 一致。
- **自进化空/错状态**：`SelfEvolutionView` 增加 `data-selfevo-state=loading|error`、错误文案 + 重试按钮；无 classic/model/rollback 数据时分别显示"未运行/0/等待首次调度"，不再把读取失败显示成"正在读取"；自进化时间线支持 rollback/consistency 事件、经典机制说明更新为真实贡献归因；新卡显示回滚监控 + 一致性检查结果。
- 新增测试：`contribution-attribution` 4、`rollback-monitor` 4、`consistency-engineering` 3、`robustness-and-model-eval` 3；加上既有相关测试均通过。

## 7. 运行状态 / 资产

- D-01 1.0.96 PID 46488 / CDP 9375；ONE worker 运行；active `ys-macro-one-r5-20261219-125337`（自动训练 R5，legacy loss；next train ~21:23 本地）；ONE 一致性通过（active=deploy=r5，previousActive r4）。
- 实盘：equity 约 5.77U，已用保证金约 2.8U，**资金占用 48.6%**（目标 50%；10 笔）；tickError:null；session running。经典 champion 在 probation（弱稳健性+后续 9 笔正常）；ONE collecting。
- 协调权重：classic 0.4354 / model 0.5646（0.35–0.65 边界、和 1；每次小步、向 0.5 收缩）。
- 测试：本轮新增/定向均通过；全量 774/736/38（见 §6）。
- 资产：exe **116,256,049** / SHA-256 `C0D001354C58D4EA29CC21A2D4839F7167CAEE0871D7ACAFEB37662B64684CA8`；blockmap 121,967 / `4409DD7F995AF55B14D7EE21F40D27577F268C1A900AD09280D1BED1CA1F7FDC`；latest 356 / `57FBE2325158BDC8B8401C03D3FBF3B042B2BBC7082A1BCEDDD9579999895D08`；sha512 `4+hvkX785vrWBScBzxJ/P/qq3UI1Is4lLvP+/1hhj3EbYqhOY3KSeqO9PmpFNDVfUGnMRkeyokcaBStIqiD2dw==`；releaseDate `2026-12-19T12:58:12.010Z`；桌面/下载 1.0.96；1.0.95 及更早保留；1.0.64 撤回。
- 报告：`docs/reports/model-signal-options-2026-12-19.md`、`docs/reports/classic-robustness-2026-12-19.md`、`docs/reports/one-class-balance-2026-12-19.md`；截图 `docs/demo/67-self-evolution-rollback-consistency.png`。

## 8. 边界与未完成

- 贡献归因代码已上线，但截至 13:01Z 没有新平仓，真实贡献候选尚未生成；下一笔平仓后自动生效（旧 journal 走 legacy fallback）。
- 类别平衡只验证了一轮隔离实验（同 test 窗口、同一 warm-start）；"无增量"是这个窗口的结论，不是永久否定；未上线。
- 稳健性审计 12 个窗口在 holdout 之前、共享市场环境、非独立；p 值仅指示；BH 未幸存，无法证明稳定 edge；未来需积累 ≥30 窗口与更多 regime 再审计。
- 回滚监控已上线但未发生实际回滚；规则与回滚执行用 temp state + 注入测试覆盖；ONE 到期 outcomes 需等 4h/8h/12h/24h。
- 未实现自动把"多窗口稳健性"作为未来 auto-promote 的硬门控（目前是 verdict/回滚监控弱证据标注 + 报告建议）；建议下一步把 `audit` 接入候选晋级前流程。
- 全量 38 项已知失败未在本次修复（多为旧 UI 测试/环境，见 §6）。
- 类别平衡实验的完整版报告（`docs/reports/one-class-balance-2026-12-19.md`，10 组候选 + r4 复评）还指出两个既有问题：`one_train.py` 的 `--train-end/--val-start/...` 覆盖不到 `FMD.build_dataset()`（默认参数在定义时绑定），实际按 dataset.py 默认切分（train≤2026-09-30、val=10 月、test=11-01..12-19 08:00Z；日志里的 trainEnd=12-17 不生效）；现有 `gateCandidate` 会放行 10 组中的 9 组（只看绝对值，不要求高置信相对 alwaysDown 增量/相对 active 不退化）。本轮未改这两处，建议作为后续门控/训练窗口修复项。r4 复评与 r4 原报告差 3e-5 acc（实时 evidence 状态变化），主对照以 r4 复评 52.7404% 为准；hc20 相对同批 alwaysDown 增量 r4/r5/多数候选均严格为 0。
