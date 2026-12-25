> **已被 1.0.110 取代（自动训练严格 paper-only/自定义资金生效；经验详情校验修复；认知盲区动态化）**

# 1.0.109 — 在线自适应（每笔调权 + 反事实调止损/目标）+ 真实权益止损自动停盘

> 回应本轮要求：5U 实盘只是调试，训练用 500U paper shadow；**模拟学到的权重/止损止盈参数写入共享 config，未来 ~500U 实盘直接生效**；经典权重不再卡在 1.6，而是每完成一笔就看结果调参；止损百分比到点必须自动停盘并清掉真实仓位。

## 1. 经典策略不再死等稳健性审计：在线自适应学习器

新增 `quant/online-learner.js`，**只从 500U paper shadow 的完整回合学习**（不学 5U 实盘调试单），每次 shadow 平仓（引擎 tick 内）立即更新；15 分钟记忆循环再兜底补处理未学过的历史 shadow 单。

### 1.1 每笔完整回合调整经典策略权重（0.65–1.80 硬边界）
- 用 `trade.attribution`（真实贡献方向 × 实现盈亏）做策略权重梯度：**盈利** → 增加与交易方向一致的贡献策略权重；**亏损** → 降低它们；反向贡献按反号。
- 每一步先做 1.2% 向 1.0 的均值回归，再按衰减学习率 `0.13/√(1+step/30)` 更新；单笔贡献受 strength 份额约束；每笔都可能改动权重（亏损也会），不再半年不动。
- 处理过的 trade id 写入 `state/adaptive-policy.json`（最近 2000），重启/重复调用不会重复学习。
- 不是“用回测拟合未来”：只用已实现交易，小步、可回滚、有边界；这是与 6h 候选稳健性阶梯并行的**在线层**，不再被候选长期 0 晋级卡死。

**首轮对 175 笔真实 shadow 完整回合的离线试算**（本轮部署后实际执行）：
`trend 1.6→1.07 · breakout 1.6→0.78 · capital 1.6→0.65(触底) · shock/funding/event/antiQuant 1.6→~1.04 · reversion/chan 1.6→~1.07`；每个值都来自真实归因盈亏，而非手调。

### 1.2 每笔完整回合做“反事实推理”，自动调止损/止盈
- `paper.step` 给每个 shadow 持仓记录**入场后的 low/high 路径**；完整平仓时 `paper.counterfactualGrid` 用该路径回放 **5 个止损倍数 (0.75/1/1.25/1.5/2.0 × stopDistance) × 5 个目标 R (1/1.5/2/2.5/3.0R)** = **25 个当时情景的净盈亏**（同 entry/qty/费用/资金费；同一根 bar 同时触及止损与目标按保守先止损）。
- 交易写入 `counterfactual: {cells, best, actualNet, samples}`；学习者把每笔的 25 格累计成网格（`adaptive-policy.json.counterfactual.agg`），**至少 5 笔带路径的完整回合**后：
  - 找累计均值最优格；与当前参数附近格比较，只有均值高出 ≥0.02U/笔才动；
  - 向最优值小步移动 25%，写回共享 `config.trendAlign.stopAtrMult/target1R/target2R`；硬边界：stop 0.75–2.5、target1 1.0–3.5R、target2 ≤5R。
- 这意味着下一单实际使用的止损 ATR 倍数/目标 R 会根据“当时不同数值本来会赚多少”的累计证据改变，而不是固定 1.5/2/3；网格与最优值在 `/learning/adaptive` 与自进化页“在线自适应”卡中可见，每条历史带当时最优参数与净盈亏。

### 1.3 训练→实盘共享
- 学习者写的是引擎与实盘共用的 `state/config.json`：`strategies.weights`、`trendAlign` 同时作用于 live 与 shadow；亏损保护 `loss-guards.json` 也同时作用于两条轨。
- 学习输入**仅 500U shadow**（`paper-parallel.json` / shadow 事件）；5U 实盘调试单不参与学习、不污染参数。
- 未来 ~500U 实盘：`risk.minLiveEquityUsd` 默认 **5U**（5U 调试可交易；4.38U 仍会保护；500U 直接通过），同一份权重/止损止盈/亏损保护/费用/风险配置生效。

## 2. 止损百分比到了必须自动停盘（真钱口径）

**原 bug**：`markEquity` 只用 paper 镜像 4.68U；真实 OKX 4.37U 相对 5.10U 已 -14.3%（超过设置的 12% loss），paper 只显示 -8.3%，所以**没有自动停盘**；而且手动 stop 只平 tracked 账本，残留的真实仓（MMT short）仍在。

**1.0.109 修复**：
- `stopEquityFor({live, reconcileEquity, paperEquity})`：live 时用 **真实交易所权益**（`reconcileState.equity`）；`markEquity` 用真实权益；session 启动 live 时 baseline 也改为**真实钱包余额**（`/start`、`/start?target=both` 均取真实余额），不再用 paper 镜像。
- `session.markEquity` 的 loss 条件改为 **baseline 亏损 ≥ lossPct 或 peak→equity 回撤 ≥ lossPct** 任一触发；即使 baseline/peak 与真实有偏差，回撤条件也能在达到设置百分比时停盘。
- **自动 stop（loss/profit/time/trades）一律平仓**：不再受 `exitPolicy.onStop='keep'` 影响；`closeEverything` 平 tracked 仓后，`flattenRemainingLive()` 等 1.5s 查询交易所持仓，**reduceOnly 直接平掉残留**（lot residue/未跟踪成交/迟到结算），并写 `flatten-remaining` 事件与消息。实测会把“停盘”做成真 flat，而不是账本平、交易所还挂着。
- **手动 stop** 同样在 `closePaper` 后调用 `flattenRemainingLive`，返回 `leftover`；另有 `POST /d01/api/flatten-remaining` 用于专门清残留。
- 实盘 loss 自动停盘日志写 `stopEquity`、paper 值、平掉/强平数量；通知里显示停止基准。当前遗留的 MMT short 在本轮部署后已通过该机制清掉。

## 3. 同时修掉上一轮遗留的两项

- **12h 预测迟到**：`live.py` 的 loop 启动时曾把“已经开始了的当前 slot”当 due（18:13 重启仍生成 12:00 slot 的 12h 预测，迟到 6–8h）。改为 `slot >= started - grace_ms`：启动时跳过已开始很久的 slot，等下一个边界再预测；`macro.js` 新增 `lateGraceMs=15min`，任何 `ts > entryMs+5min` 的迟到预测直接拒绝（不再把 stale 行当当前信号）。新 loop 上线后 12h 预测按边界生成；旧迟到行不会再被交易。
- **PIUSDT 19 次 canceled 重试**：`order-settlement.js` 对 51603/“Order does not exist”取消（非 reduceOnly）调用 `noteRejection` 进入正常拒单冷却，不再每 30–90s 重试同一信号。

## 4. 验证与资产

- 新测试 `tests/adaptive-stop-109.test.mjs` 3 项：真实权益/peak drawdown 触发 loss stop；25 格反事实回放；赢/亏都调权、边界、去重、反事实最优驱动 target 移动。
- 全量 JS：**778 tests / 777 pass / 1 skipped / 0 fail**。
- 版本 1.0.109；发布资产/哈希见本轮最终报告。

## 5. 仍未解决（不伪装）
- `live_v3.py` 仍不写 **ONE outcomes**；ONE 仍用 4h 超时 + 12h 实盘周期门控 + 安全基线回滚。
- 实盘镜像 vs OKX 的 ~0.30U 对账差、paper 资金费覆盖、paper 无最小手数/真实滑点拒单模拟仍在；本轮已让**止损/停盘用真钱权益**并清残留，但没有重写 live 记账/成交撮合。
- shadow 的 175 笔历史交易没有记录路径（1.0.109 才开始记录），所以**反事实止损/目标调参需要至少 5 笔新 shadow 完整回合**后开始移动；权重学习已立即对历史 175 笔生效。
